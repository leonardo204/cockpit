/**
 * The `naby` engine — the shell's seam onto OUR runtime.
 *
 * This is an ADAPTER, nothing more. It owns no agent logic: the loop, the
 * policy gate and the tool executors all live in the naby runtime (the parent
 * repo). Everything here is translation in two directions:
 *
 *   shell RunCtx  →  our EngineRunInput   (prompt, cwd, abort signal)
 *   our EngineEvent  →  the shell's Agent-SDK-shaped RunEvents  (via ctx.emit)
 *
 * WHY THE IMPORT LOOKS LIKE THAT
 * ------------------------------
 * `../../../../../../../dist/naby-runtime.mjs` is the parent repo's prebuilt
 * runtime bundle (`npm run build:runtime` there). It is a single self-contained
 * ESM file: `ai@7`, the five provider adapters and zod are already inlined, so
 * it imports nothing but node builtins.
 *
 * That matters because the shell pins `ai@6` and the runtime pins `ai@7`. Any
 * linkage that left a bare `import 'ai'` for the shell's resolver to answer —
 * a `file:` dependency, a tsconfig path alias — would hand our engine the wrong
 * major. Prebundling settles the resolution in the parent tree, where ai@7
 * lives. It also means this fork needs NO config changes: no dependency, no
 * package-lock churn, no tsconfig `paths`, no `transpilePackages` entry. The
 * whole fork diff is this file plus one line in registry.ts.
 *
 * EVENT SHAPES
 * ------------
 * The shell's client is coupled to Claude Agent SDK message shapes, so we speak
 * those. Two details verified against `client/applyStreamEvent.ts`:
 *   - assistant TEXT is only rendered from an `assistant` event for a hardcoded
 *     set of engines (codex/kimi/ollama) or `model === '<synthetic>'`. `naby` is
 *     in neither, so text goes out as a `stream_event` text_delta — the
 *     engine-agnostic path — and the `assistant` event carries tool_use blocks
 *     ONLY. That keeps us off the client's engine allowlist (no client diff)
 *     and makes double-rendering structurally impossible.
 *   - tool results are `user` events with `tool_use_id` + `content` blocks.
 *
 * MULTI-TURN (F1-05)
 * ------------------
 * History is OURS now: the runtime persists transcripts and memory in SQLite,
 * so a run resumes rather than starting from `ctx.prompt` alone. `ctx.sessionId`
 * (when the shell supplies one) addresses an existing session; otherwise we mint
 * one and `rekey()` to it. `runTurn` loads the prior messages, drives the
 * engine, and appends the new ones — this file no longer touches the history at
 * all, it only translates the events streaming out.
 *
 * MILESTONE LIMITATIONS (deliberate, tracked)
 *   - `ctx.images` are forwarded to runTurn (multimodal input): the runtime
 *     attaches them to the user message and each engine builds a native image
 *     block. They are transient — not persisted to the transcript.
 *   - The gate runs the Phase-1 harness-observation FLOOR (not the full Phase 2
 *     policy): it allows read-only inspection + delegation + skills + our own
 *     runtime tools and DENIES filesystem mutation / shell exec — from the main
 *     loop and from inside any subagent. This is what makes it safe to run the
 *     dev engine with built-ins enabled (so skill/subagent activity is visible).
 *     EVERY call still goes through the gate and is logged; the Phase 2 policy
 *     gate drops in by replacing the decision policy below and nothing else.
 */

import { semanticScores, semanticSearch } from '../lib/memoryEmbeddings';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, relative as relativePath, resolve as resolvePath } from 'node:path';
import { subagentUnitRefusal, type SubagentBudgetState } from '../../../../../../../dist/naby-runtime.mjs';
import {
  activeClaudeAccountId,
  AiSdkEngine,
  buildToolset,
  withoutTestTools,
  migrateCicUrl,
  CIC_MCP_URL,
  buildWorkspaceTools,
  canCaptureMemory,
  isMcpEntryActive,
  ClaudeAgentSdkEngine,
  CHATGPT_OAUTH_DEFAULT_MODEL,
  CHATGPT_OAUTH_LABEL,
  CHATGPT_OAUTH_PROVIDER_ID,
  DEV_ENGINE_LABEL,
  getChatgptTokenSource,
  isChatgptOauthEnabled,
  DEFAULT_USER_ID,
  DANGEROUS_BUILTINS,
  OBSERVATION_BUILTINS,
  loadMcpToolsetPooled,
  logActivity,
  makeGate,
  createApprovalMerger,
  fromClaudeToolInput,
  type HookOpinion,
  nabyDbPath,
  isBuiltinPersona,
  normalizeToolName,
  parseAgentAddress,
  phase1HarnessFloor,
  readOnlyCause,
  readOnlyTurnNotice,
  BUILTIN_PERSONA_ID,
  realPolicy,
  resolvePolicyEffect,
  makeModelResolver,
  // org-harness-sync M2: the per-turn org harness (listing, `naby_skill_load`,
  // the read root and command env of the compatibility layer, the write-protected
  // org folder).
  makeOrgSkillLoadTool,
  ORG_SKILL_LISTING_TOKEN_BUDGET,
  orgCommandEnv,
  orgProcessEnv,
  orgHarnessProtectedRoot,
  orgReadRoots,
  orgSkillPreloader,
  orgTurnListsSkills,
  Outbox,
  preflightEngine,
  NO_ENGINE_DEV_HINT,
  parseStyleFingerprint,
  readLearningEnabled,
  requestMemoryPin,
  // memory-auto-apply §2: the one "did outside content enter this turn"
  // predicate (R4), and the user's own messages the quote check reads (R2).
  isExternalContentTool,
  collectReflectionUserMessages,
  type HarnessUserOrigin,
  renderStyleFingerprintLine,
  renderVoiceLanguageLine,
  STYLE_FINGERPRINT_KEY,
  readUserInstructions,
  userInstructionsBlock,
  userInstructionsReminder,
  withDelegatedInstructions,
  isUserAuthored,
  readSettings,
  resolveProviderCredential,
  type NabySettings,
  runTurn,
  // specs/subagent-delegation.md M2. The three runtime facts this file needs
  // about the `core` bundle: which bundles are on with no preset behind them,
  // which subagents may run on this turn's engine, and the one delegation policy
  // string both engine paths share.
  ALWAYS_ON_HARNESS_BUNDLES,
  subagentAllowedForEngine,
  delegationPolicyFor,
  PROGRESS_NARRATION_RULE,
  seedBuiltinHarness,
  seedBuiltinPersona,
  selectEngine,
  SqliteStore,
  stageContract,
  stageProgressSummary,
  stageRefusalReason,
  toSelectOptions,
  apiKeyCredential,
  type Engine,
  type EngineEvent,
  type Executor,
  type Gate,
  type GateDecision,
  type GateLogEntry,
  type RefusalKind,
  type ToolCall,
  type Agent,
  type McpLoadResult,
  type HarnessItem,
  type ModelResolver,
  type PolicyRule,
  type Project,
  type ProviderProfile,
  type SubagentSpec,
  type RuntimeMessage,
  type SessionRef,
  type Store,
  type ToolSchema,
  type TurnStats,
  type Usage,
  // multi-agent-chat MAC-M2: the round loop's runtime half — the `@` parser, the
  // participant's system prompt and knowledge matching, the hub-mention test.
  composeParticipantSystem,
  matchKnowledgeKeywords,
  mentionsHub,
  participantCallPlan,
  participantRunnerOf,
  AgyAcpEngine,
  AGY_PROVIDER_ID,
  participantPermissionOf,
  parseMentions,
  ROUTE_TIER,
  type MessageSpeaker,
  // cross-session-messaging §3.1: the tool names the exclusions key on, and the
  // shape check for a turn another session started.
  CROSS_SESSION_TOOL_NAMES,
  isCrossSessionMeta,
  // cross-project-context R16: the other-project tools, excluded where the
  // cross-session ones are.
  CROSS_PROJECT_TOOL_NAMES,
  // cross-project-context R26: the group awareness paragraph.
  groupAwarenessParagraph,
  // process-factory-principles §5-§7: guards, criteria, the independent check.
  PATH_WRITING_TOOLS,
  VERIFY_TOOL_NAME,
  CHECK_MODEL_SETTING,
  buildGuardTools,
  buildCriteriaTool,
  readCriteria,
  readGuards,
  readCheckMinFiles,
  shouldAutoCheck,
  verifySchema,
} from '../../../../../../../dist/naby-runtime.mjs';
import { runningIndependentCheck, startIndependentCheck } from '../lib/independentCheck';
import { buildBackgroundTaskTools } from '../lib/backgroundTask';
import { buildScheduleTools, scheduleCardText, type CardLanguage } from '../lib/scheduleTools';
import { getNextCronTime, scheduledTurnNotice, type ScheduledRunInfo } from '../scheduledTaskRules';
import { teamsSignedIn } from '../lib/teams/auth';
import { isTeamsRequest, TEAMS_HOST_ABILITY, teamsChatSessionInstruction } from '../lib/teams/briefing';
import { teamsProjectContext } from '../lib/teams/assist';
import { isQuietHarnessLabel } from '../lib/quietHarness';
import { buildTeamsTools, withTeamsSendCard } from '../lib/teams/tools';

// Re-exported so the session-browsing routes (Phase C-2) can type the store
// data they map without each re-deriving the deep dist/ path. The store is the
// single source of truth for these shapes; the routes render them into the
// existing wire contracts.
export type { Project, RuntimeMessage, SessionRef, Store };
import type { DispatchParams, EngineSpec, RunCtx, RunEvent } from './types';
import { ensureCockpitImport } from './cockpitImport';
import { registerApproval, unregisterApproval } from '../lib/approvalRegistry';
import { announceNeedsYou } from '../lib/needsYouBroadcast';
import { shellSystemNote } from '../lib/shellNote';
import { attachedReadRoots } from '../lib/attachedFilesServer';
import {
  agentToolRefsReason,
  approvalTimeoutReason,
  orgHookDenyReason,
  participantUnreachableReason,
  PARTICIPANT_DRAFT_BLOCKED_REASON,
} from '../lib/refusalReasons';
import {
  approvalReasonsForTelegram,
  escalateApproval,
  escalateCheckin,
  finishCheckinEscalation,
  finishEscalation,
  sendFinalReport,
} from '../lib/telegramEscalation';
import { resolveContextWindow as resolveRunContextWindow } from '../lib/contextWindow';
// WHICH MODEL ANSWERS A TURN THE USER LEFT ON `auto` (model-auto-routing §4.5),
// and the one guard that keeps that chat-bar-only value out of every functional
// model field. `resolveAutoModel` gathers the signals and calls the runtime's
// pure router; `effectiveAgentModel` reads a STORED model (an agent's, a
// subagent's) and answers `undefined` for both `''` and `auto`, which mean the
// same thing to an engine: inherit the turn's model.
import {
  effectiveAgentModel,
  modelValueForTier,
  resolveAutoModel,
  AUTO_MODEL_VALUE,
  type AutoModelResolution,
} from '../lib/modelRoute';
import { canLearn, learningInstruction } from '../lib/learning';
import { canSteerInstalls, harnessHomeInstruction } from '../lib/harnessHome';
import { readAutoEnableNabyHome } from '../lib/harnessImporter';
import { configuredHarnessBundles } from '../lib/systemMcp';
import { buildAsideExecTools, readAsideState } from '../lib/asideExec';
import { asideUsageNote, withAsideUsage } from '../lib/asideUsage';
import {
  applyAtlassianAtTurnBoundary,
  applyOrgHarnessAtTurnBoundary,
  ATLASSIAN_GATE_MESSAGE,
  ensureOrgHarnessSyncStarted,
  kickOrgHarnessDepsCheckForSession,
  orgHarnessPromptGate,
  orgHarnessSessionStartNotices,
  pinOrgHarnessForTurn,
} from '../lib/orgHarness';
// org-harness-sync M3 (§3.5): the hook runner at naby's seven moments, the same
// for both engines because every call site below is engine-independent.
import { ensureOrgHarnessQuitHandler, makeOrgTurnHooks, orgHookContextBlock } from '../lib/orgHarnessHooks';
import { unclaimedLineLedVerbs } from '../lib/slashCommands';
import {
  migrateWaitingProposals,
  readAutoApplySetting,
  type MemoryReviewer,
} from '../lib/memoryReview';
// specs/memory-worker.md: memory work runs in its own process; a turn only posts
// "started" / "ended" notices to it.
import { memoryWork } from '../lib/memoryWorker';
import type { MemoryWorkStore } from '../lib/memoryJobs';
import {
  closeRecommendationsOnDecline,
  closeRecommendationsOnJoin,
  kickRecommendationSweep,
} from '../lib/participantRecommend';
import { createVoicePort } from '../lib/voice';
import type { JudgeBackend } from '../lib/reflection';
import { runNestedTurn } from '../lib/delegation';
import { appendAssistantBlock, planTextRender } from './textRender';
import {
  canCheckIn,
  checkinInstruction,
  makeCheckinSink,
  recordGateOutcome,
} from '../lib/checkinTurn';
import {
  autonomyInstruction,
  continuationPrompt,
  decideAutonomyStep,
  isAutonomous,
  resolveMaxSteps,
  stepMarker,
  verificationNudgePrompt,
  type AutonomyDecision,
} from '../lib/autonomy';
import { isAddressable, readGrowth } from '../lib/growthRead';
import { readPersonaAutonomy } from '../lib/personaAutonomy';
import { stageInstruction } from '../lib/stageTurn';
import { fastGrowthInstruction } from '../lib/fastGrowth';
import { handoffInstruction } from '../lib/sessionHandoff';
import { JOB_REPORT_SOURCE, makeJobSink, roundTurnKind, withNamedReportLanguage } from '../lib/backgroundJobReport';
import { readAppLanguage } from '../lib/appLanguage';
import { isUnlinkedProjectCwd } from '@cockpit/shared-utils';
/** Said when a turn is sent in a synced project with no folder on this device. */
const UNLINKED_PROJECT_MESSAGE =
  'This project came from another device and has no folder on this one yet. Link a folder (the bar at the top) to continue its conversations. / 다른 기기에서 받은 프로젝트예요. 위쪽 막대에서 이 기기의 폴더를 연결하면 이어 쓸 수 있어요.';
import { touchProjectAnnounced } from '../lib/projectsChanged';
import { makeReviewLoopTool, REVIEW_LOOP_TOOL_NAME, REVIEW_LOOP_RULE } from '../lib/reviewLoopRun';
import { makeCrossSessionTools, readCrossSessionEnabled, type CrossSessionDeps } from '../lib/crossSession';
import { speechMetaFrom } from '../lib/speechCorrection';
import {
  makeCrossProjectGuard,
  makeCrossProjectTools,
  readCrossProjectEnabled,
  readProjectGroups,
  readProjectNumbers,
} from '../lib/crossProject';
import { projectDisplayNames } from '../lib/projectDisplayName';
import { isRunActive as hubIsRunActive } from '../sessionRunHub';
import { namedHarnessRows } from '../../shared/slashTokens';
import {
  firstRouteSystem,
  runParticipantRound,
  type ParticipantSpeakInput,
  type ProposalOutcome,
  type RoundAgent,
  type RouteCallResult,
} from './participantRound';

/** One routing model call as it came back, before its usage is recorded. */
type RawRouteCall = {
  text: string;
  partial: string;
  served: string;
  ok: boolean;
  startedAt: number;
  usage?: Usage;
  costUsd?: number;
  error?: string;
};
import { readParticipantSettings, recordApprovedTool, seatPinnedParticipants } from '../lib/participants';
import { agyRunnerFor } from '../lib/agyConnection';
import {
  makeParticipantDraftTool,
  PARTICIPANT_DRAFT_RULE,
  PARTICIPANT_DRAFT_TOOL,
} from '../lib/participantDraft';
import {
  participantApprovalReachable,
  participantMayBeOffered,
  participantSubagentRefusal,
  isSubagentTool,
  PARTICIPANT_SUBAGENT_NOTE,
  participantMayUseTool,
  recentForRoute,
  readParticipantProfile,
  resolveParticipantModel,
  roundResultText,
  toRoundAgent,
  HUB_ROUND_RULES,
  HUB_CONTEXT_RULES,
  type RoundSpeechRecord,
} from '../lib/participantTurn';


/**
 * An engine that only says why it cannot run — an agy participant whose runner
 * is off or missing (specs/agy-subagent.md §4.3). The round shows the reason in
 * the participant's bubble instead of failing silently.
 */
function unavailableEngine(reason: string): Engine {
  return {
    async *run() {
      yield { kind: 'error', message: reason, code: 'agy_unavailable' };
      yield { kind: 'result', ok: false };
    },
  };
}

// ---------------------------------------------------------------------------
// Where the database lives.
// ---------------------------------------------------------------------------

/**
 * Resolution order, most specific first — never a hardcoded absolute path:
 *   NABY_DB_PATH   full path to the db file (tests point this at a temp dir)
 *   NABY_HOME      our own home dir; db is <NABY_HOME>/app.db
 *   COCKPIT_HOME   the shell's home dir, when running inside cockpit
 *   default        ~/.naby/app.db
 * The packaged app (and `npm run electron:dev`) passes NABY_HOME/NABY_DB_PATH =
 * ~/.naby so every launch mode shares one store; this default already resolves to
 * the same ~/.naby/app.db, so the plain `cockpit` CLI lands there too.
 *
 * THE RULE ITSELF LIVES IN THE RUNTIME (`nabyDbPath`), and this function is now
 * one line, because a second thing came to depend on the answer: the activity log
 * writes into `<naby home>/logs`. Two copies of "where does this install live"
 * would eventually disagree, and a support bundle whose logs sit beside a
 * DIFFERENT database than the app is using is worse than no bundle.
 */
function resolveDbPath(): string {
  return nabyDbPath();
}

/** One store per server process, opened lazily. SQLite handles the concurrency;
 *  reopening per run would just churn file handles. */
let sharedStore: Store | undefined;

/** The in-house org scopeKey — kept in sync with commands.ts / harness.ts (HP-08)
 *  so policy rules key on the same org rows. */
const DEFAULT_ORG_ID = 'default';

/** How long a tool-approval prompt waits for the user before auto-denying, so a
 *  turn can never hang forever on an unanswered prompt (Phase 2 M2). */
const APPROVAL_TTL_MS = 10 * 60 * 1000;

/** Tools only naby's own turn may hold: messaging other sessions
 *  (cross-session-messaging §3.1) and looking into other projects
 *  (cross-project-context R16). A delegated run never gets them. */
const NABY_TURN_ONLY_TOOLS: readonly string[] = [...CROSS_SESSION_TOOL_NAMES, ...CROSS_PROJECT_TOOL_NAMES];

/**
 * Per-turn hard cap on injected skill instructions (M3). Over-budget candidates are
 * dropped and counted, never silent.
 *
 * RAISED FROM 2000 TO 3000 WHEN `confluence-upload` SHIPPED (skill-hub-builtin
 * §2.7). naby now carries two built-in skills that legitimately fire on the SAME
 * turn — `confluence-context` (1722 tokens) triages a wiki question, and
 * `confluence-upload` (1106) uploads a markdown file — and both declare
 * `confluence`/`컨플루언스` as triggers, because both are about Confluence. At 2000
 * their sum (2828) did not fit, so a turn like "이 md 컨플루언스에 올려줘" injected
 * ONLY the research skill and dropped the upload one: the model would then reach for
 * `mcp-atlassian`'s create_page, which does no Markdown→Storage conversion, and the
 * user would get a silently mangled page. Ranking is scope-then-recency
 * (skill-inject.ts) with no relevance signal, so which of the two survives is
 * decided by seed order — not by what the turn asked for.
 *
 * A BUDGET IS A CEILING, NOT AN ALLOCATION. Raising it costs zero tokens on every
 * turn where less than 2000 tokens of skills match — which is nearly all of them,
 * since both built-ins are trigger-gated. It spends the extra ~800 only on the turns
 * that named Confluence, which are precisely the turns that want both.
 */
const SKILL_TOKEN_BUDGET = 3000;

/** Per-turn hard cap on injected memory tokens (Phase 3 P3-M2). The runtime
 *  already implements retrieval+injection under this budget; the shell just wires
 *  it here so learned memory reaches every turn (persona turns especially). A
 *  turn with no confirmed memory is byte-for-byte unchanged (the no-op invariant). */
const MEMORY_TOKEN_BUDGET = 2000;

/** Gather the policy rules that apply to a turn: user + org (always) and the
 *  project scope when a cwd is set. Order is irrelevant — realPolicy resolves
 *  scope precedence itself. Best-effort: a store hiccup must never break a turn. */
function gatherPolicyRules(store: Store, cwd: string | undefined): PolicyRule[] {
  const out: PolicyRule[] = [];
  try {
    out.push(...store.listPolicyRules('user', DEFAULT_USER_ID));
  } catch {
    /* ignore — no rules ⇒ baseline decides (non-breaking) */
  }
  try {
    out.push(...store.listPolicyRules('org', DEFAULT_ORG_ID));
  } catch {
    /* ignore */
  }
  if (cwd) {
    try {
      out.push(...store.listPolicyRules('project', cwd));
    } catch {
      /* ignore */
    }
  }
  return out;
}

/** Gather enabled subagents (Phase 2.5 M4) across user + org + this project, as
 *  engine-neutral SubagentSpecs. Project overrides a same-named user/org one
 *  (last-write-wins on the ordered scan). Best-effort — never break a turn.
 *
 *  ENGINE-FILTERED (specs/subagent-delegation.md §4.1). A stored subagent may
 *  declare which engines it is written for, and the `core` built-ins declare
 *  `dev-claude`: their tools are the Agent SDK's own names (`Read`/`Glob`/`Grep`)
 *  and their models are Anthropic aliases, so on the AI-SDK engine they would be
 *  a tool-less subagent asking a non-Anthropic provider for `haiku`. A row that
 *  declares nothing runs everywhere — which is every subagent written before this
 *  field existed, so no install sees its roster change.
 *
 *  Exported so the filter can be asserted directly (nabySubagentDelegation.test).
 */
export function gatherSubagents(
  store: Store,
  cwd: string | undefined,
  engineId: string | undefined,
): SubagentSpec[] {
  const items: HarnessItem[] = [];
  try {
    items.push(...store.listHarness('user', DEFAULT_USER_ID, { kind: 'subagent', status: 'enabled' }));
  } catch {
    /* ignore */
  }
  try {
    items.push(...store.listHarness('org', DEFAULT_ORG_ID, { kind: 'subagent', status: 'enabled' }));
  } catch {
    /* ignore */
  }
  if (cwd) {
    try {
      items.push(...store.listHarness('project', cwd, { kind: 'subagent', status: 'enabled' }));
    } catch {
      /* ignore */
    }
  }
  const byName = new Map<string, SubagentSpec>();
  for (const it of items) {
    if (it.kind !== 'subagent' || !it.subagent) continue;
    // NOT FOR THIS ENGINE — dropped before it can take the name. Skipping the ROW
    // (rather than filtering the finished map) keeps the rule per-row: a project
    // row that cannot run here does not shadow a same-named user row that can.
    if (!subagentAllowedForEngine(it.subagent, engineId)) continue;
    // THE ONE PLACE A SUBAGENT'S STORED MODEL BECOMES AN ENGINE INPUT, which is
    // why the `auto` guard belongs here rather than at the two consumers. This
    // roster feeds BOTH of them: the Agent SDK's native `agents` map on
    // dev-claude, and `naby_delegate`'s nested turns on every other engine. The
    // subagent form's model field is free text and a subagent can arrive by
    // import, so `auto` — a chat-bar value the SDK rejects (model-auto-routing
    // §4.1) — can genuinely be in this row. `effectiveAgentModel` turns it into
    // the absence it means: inherit the turn's model, which on an `auto` turn is
    // already the model the router chose.
    const subagentModel = effectiveAgentModel(it.subagent.model);
    byName.set(it.name, {
      name: it.name,
      ...(it.description ? { description: it.description } : {}),
      systemPrompt: it.subagent.systemPrompt,
      ...(subagentModel ? { model: subagentModel } : {}),
      ...(it.subagent.toolRefs && it.subagent.toolRefs.length > 0
        ? { toolRefs: it.subagent.toolRefs }
        : {}),
    });
  }
  return [...byName.values()];
}

/** The resolved database file. Exported so a change WATCHER can watch the same
 *  file this engine writes — a view that derives from the store must refresh on
 *  the store, not on some other file that happens to be written nearby. */
export function storeDbPath(): string {
  return resolveDbPath();
}

/** Exported so the `/api/naby` route reads the SAME database this engine writes
 *  — per-session usage (F1-07) and the MCP registry (F1-08) are only coherent
 *  if the reader and the writer agree on the file. */
export function getStore(): Store {
  if (!sharedStore) {
    const path = resolveDbPath();
    mkdirSync(dirname(path), { recursive: true });
    sharedStore = new SqliteStore({ path });
    // One-time, guarded, non-fatal: carry the existing cockpit project list and
    // session↔project links into the store the first time it opens (Phase C).
    // Runs here — inside the once-per-process init — so it happens exactly once
    // and before any route reads projects out of the store.
    ensureCockpitImport(sharedStore);
    // Phase 3 P3-M1: ensure the naby agent layer has its built-in PERSONA — the
    // agent that learns the user and (P3-M2+) acts on their behalf. Idempotent:
    // seeds exactly one persona and never overwrites the user's later edits.
    seedBuiltinPersona(sharedStore);
    // CIC moved to k8s (2026-10-28): a stored cic row or `cic.url` override still
    // on the retired VM path (skills host, /cic prefix) gets the new address. Idempotent.
    {
      const moved = migrateCicUrl(sharedStore);
      if (moved.entries.length > 0 || moved.setting) {
        console.log(`[mcp] cic moved to ${CIC_MCP_URL} (entries: ${moved.entries.join(', ') || 'none'}, override: ${moved.setting})`);
      }
    }
    // skill-hub-builtin §2.7: the built-in harness bundles (`cic` — the
    // `confluence-context` skill and the `confluence-researcher` subagent; and
    // `atlassian` — the `confluence-upload` skill) exist as ROWS, seeded here for
    // the same reason the persona is — one guarded, idempotent write on the way in,
    // before any route lists harness. It seeds only what is ABSENT: an item the
    // user edited, disabled or deleted is never rewritten by a later boot. Turning
    // it on is normally the credential's job (api/naby.ts systemMcp.set/remove).
    //
    // `activeBundles` covers the case that save/remove cannot: a skill that ships
    // in a LATER release than its preset. The atlassian preset has existed since
    // 0.2.0, so an existing user has already saved that credential and will never
    // save it again — without this, `confluence-upload` would seed disabled and sit
    // there forever. Reading the registry here (rather than in the runtime) keeps
    // "is this preset configured" in the one module that owns the presets.
    //
    // AND `ALWAYS_ON_HARNESS_BUNDLES` (specs/subagent-delegation.md §4.1) covers
    // the case no preset can: the `core` bundle — `explorer` and `implementer` —
    // has no System MCP server behind it, so no credential will ever switch it on.
    // The runtime owns that list, and the spread is the whole integration: the
    // preset walk in `configuredHarnessBundles` stays a pure reading of the MCP
    // registry and never learns about a bundle that has no server (§2.7.2).
    // It means SEEDED ENABLED, not re-enabled every boot — the row is written once
    // and belongs to the user from then on, so a disabled or deleted `explorer`
    // stays gone.
    try {
      seedBuiltinHarness(sharedStore, {
        activeBundles: [...configuredHarnessBundles(sharedStore), ...ALWAYS_ON_HARNESS_BUNDLES],
      });
    } catch {
      // Non-fatal, like every other boot-heal here: a store that cannot take the
      // seed must not stop the app from opening.
    }
  }
  return sharedStore;
}

// ---------------------------------------------------------------------------
// Credentials — read ONLY here, at the engine boundary.
// ---------------------------------------------------------------------------

/**
 * F1-04. Provider selection and key lookup now live in the RUNTIME
 * (`resolveProviderCredential`), not here. This file keeps its old role — the
 * one place a key is read — but no longer owns the policy for finding one.
 *
 * Why it moved: the resolution order is vault-first, environment-second, and
 * the vault is `safeStorage` in the Electron main process. The Next server runs
 * inside that same process, so the runtime reads the key through an in-process
 * bridge the main process installs; this file never imports `electron`, so the
 * plain `cockpit` CLI path still works and falls back to the env vars.
 *
 * It also made the failure testable. `preflightProvider()` is asserted directly
 * by spike-f104 with a fake key and no network — which was impossible while the
 * logic sat in a submodule module that neither the main process nor a spike
 * driver could import.
 */
export type ResolvedCredential = { profile: ProviderProfile; apiKey: string };

/**
 * The credential for a METERED turn — the user's stored provider choice
 * included.
 *
 * THE SETTINGS ARGUMENT IS THE WHOLE POINT, and leaving it out was a real bug
 * for as long as this function took only a model. `preflight` and `selectEngine`
 * both pass `toSelectOptions(readSettings(store))`, so they answered "Google
 * will answer" — but the branch that actually BUILDS the model called
 * `resolveProviderCredential({ requestedModel })` with no providerId, and that
 * function, unforced, walks the profile list and takes the first one holding a
 * key. A user who picked Gemini got whichever profile happened to sort first
 * (azure-openai here) while every header and summary in the app said Gemini.
 * The disagreement was invisible: the two calls are twenty lines apart and both
 * succeed.
 *
 * "Automatic" (no stored choice) must keep the old behaviour exactly:
 * `toSelectOptions` leaves `providerId` undefined, and `resolveProviderCredential`
 * then falls back to `NABY_PROVIDER` and, failing that, to the first configured
 * profile — unchanged.
 *
 * Exported so the wiring itself is testable: a regression test can install a
 * credential bridge with two keyed profiles and assert which one this returns
 * for a given settings row, which is precisely the question that went wrong.
 */
export async function resolveMeteredProvider(
  settings: NabySettings,
  requestedModel?: string,
): Promise<ResolvedCredential | null> {
  const { providerId } = toSelectOptions(settings);
  const resolution = await resolveProviderCredential({ requestedModel, providerId });
  return resolution.ok ? { profile: resolution.value.profile, apiKey: resolution.value.apiKey } : null;
}

// ---------------------------------------------------------------------------
// Injection seam — production wiring by default, overridable for tests.
// ---------------------------------------------------------------------------

export interface NabyEngineDeps {
  /**
   * Override the model resolver. Production leaves this unset and the resolver
   * is built from the env-configured profile. SPIKE-02 injects a mock model
   * through this exact seam, so the tested path is the production path minus
   * the network.
   */
  resolveModel?: ModelResolver;
  /** Observe every gate decision, in order. Used by SPIKE-02 to prove the gate
   *  is consulted before the executor runs. */
  onGateDecision?: (entry: GateLogEntry) => void;
  /**
   * Override which backend the NABY LAYER restyles with (P3-M14a).
   *
   * IT DEFAULTS TO SILENCE WHENEVER `resolveModel` IS INJECTED, and that rule is
   * the important half. The layer picks its own backend — `resolveJudgeBackend`,
   * i.e. a provider key or a local Claude sign-in — which is exactly right in
   * production and exactly wrong in a spike: a scripted-model run would still
   * reach a real provider to polish its scripted answer, making a deterministic
   * regression depend on a sign-in, on the network and on a bill. So an injected
   * resolver means "this process does not go to a provider on its own", the same
   * rule `preflight` already applies, and the layer answers every block with the
   * text it was given.
   *
   * A spike that wants to PROVE the layer's behaviour end to end injects a
   * deterministic backend here instead.
   */
  resolveVoiceBackend?: () => Promise<JudgeBackend | undefined>;
  /**
   * Answer every turn AS THE DEV-CLAUDE ENGINE, with the engine this returns
   * (org-harness-sync M4). The spike passes a real `ClaudeAgentSdkEngine` built
   * over a scripted SDK stand-in, so one scripted turn can be run through BOTH
   * engines and the org hooks compared — this path takes every dev-claude branch
   * of this file (no workspace tools, the SDK's own Bash/Write, native subagents,
   * `nabytools`), which `resolveModel` (always the AI-SDK engine) cannot reach.
   *
   * Like `resolveModel` it means "this process does not go to a provider on its
   * own": preflight passes without a sign-in and the Naby layer stays silent
   * unless `resolveVoiceBackend` says otherwise. Production never sets it.
   */
  devClaudeEngine?: () => Engine;
  /**
   * Where `naby_send_to_session` delivers (cross-session-messaging §3.2). A test
   * passes stub deps so a sent request never reaches the real orchestrator (and
   * so a model). Production leaves it unset: `crossSessionRuntimeDeps`.
   */
  crossSessionDelivery?: () => Promise<CrossSessionDeps>;
  /**
   * What a finished turn kicks for participant recommendations (multi-agent-chat
   * §8.13, R9.4). Production leaves it unset and gets `kickRecommendationSweep`.
   * Like the Naby layer, it DEFAULTS TO SILENCE when `resolveModel` or
   * `devClaudeEngine` is injected: the sweep picks its own backend, and a
   * scripted-model run must not reach a real provider behind the script. A test
   * that covers the wiring injects a recorder here.
   */
  recommendationSweep?: (store: Store, opts: { sessionId: string }) => void;
  /**
   * The memory review's model (memory-auto-apply §2a). Production leaves it unset
   * and reviews on the turn's own backend (R38). DEFAULTS TO NONE on the two test
   * seams — a review call would consume the scripted model's answers — so a test
   * that covers the review injects a deterministic reviewer here. An injected
   * reviewer cannot cross into the memory process, so its work runs in this one
   * (memory-worker.ts, the in-process path).
   */
  memoryReviewer?: MemoryReviewer;
}

// ---------------------------------------------------------------------------
// EngineEvent → Agent-SDK-shaped RunEvent
// ---------------------------------------------------------------------------

/**
 * Runtime `Usage` → the Agent-SDK-shaped usage the chat client reads.
 *
 * THE TWO SIDES DISAGREE ABOUT OVERLAP, and getting it wrong is silent:
 *
 *   runtime  `inputTokens` is the TOTAL — cache reads and writes are INSIDE it,
 *            and `cachedInputTokens` is a subset of it (runtime/engine.ts:155).
 *   Anthropic (and therefore TokenUsageBar, which sums all three) reports the
 *            three counts DISJOINTLY.
 *
 * Passing `inputTokens` straight through as `input_tokens` therefore made the bar
 * add the cache reads a second time: the context number was inflated by exactly
 * `cachedInputTokens`, and `Cache: n%` was divided by that inflated total, so a
 * turn running at ~89% cache displayed 47%. Cost was never affected — pricing.ts
 * subtracts the cached portion itself.
 *
 * So subtract here and hand the client disjoint parts. `cache_creation` stays 0
 * because the runtime contract has no cache-write field; those tokens are folded
 * into the non-cached remainder, which keeps the SUM right — the number on screen.
 */
export function toSdkUsage(u: Usage | undefined): Record<string, number> {
  const total = u?.inputTokens ?? 0;
  // Clamp: the contract says cached <= input, but a provider that ever broke it
  // must not produce a negative input count on screen.
  const cacheRead = Math.min(u?.cachedInputTokens ?? 0, total);
  return {
    input_tokens: total - cacheRead,
    output_tokens: u?.outputTokens ?? 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cacheRead,
  };
}

/**
 * Runtime `rate_limit` → the `rate_limit_event` the chat client already reads
 * (specs/claude-multi-account.md §4.3).
 *
 * THE CLIENT HALF OF THIS FEATURE HAS BEEN FINISHED FOR A WHILE and was never
 * reachable: `useChatStream` has a `rate_limit_event` branch, `Chat` passes the
 * result to `TokenUsageBar`, and the bar renders the status colour, the window
 * name and a live reset countdown. The server sent no such event, so all of it
 * sat dark. This function is the missing half, and it is a RENAME plus nothing
 * else — no thresholds, no derived percentages, no decisions.
 *
 * IT RENAMES ONE FIELD: the runtime says `limitType` (it is already inside an
 * event called `rate_limit`, so repeating the noun buys nothing), the client says
 * `rateLimitType`. An adapter is the correct and only place for two vocabularies
 * to meet — see the header of this section.
 *
 * `resetsAt` CROSSES UNCONVERTED, IN UNIX SECONDS. That is what the runtime
 * contract states (runtime/engine.ts) and what the client's `formatResetTime`
 * reads. It is the one field here that can be wrong without looking wrong:
 * multiplying by 1000 on the way past would put the reset about fifty thousand
 * years out, and the countdown would render a confident, enormous number rather
 * than failing.
 *
 * ABSENT FIELDS STAY ABSENT rather than becoming zeros or empty strings. The
 * client's guards are `!= null` / truthiness checks, so a defaulted `0` would
 * turn "the backend told us nothing" into "the window resets now" — the exact
 * class of invented number §2-3 of the spec forbids.
 *
 * Exported so the shape is assertable without a live subscription, which cannot
 * be driven into a warning state on demand (nabyRateLimit.test.ts).
 */
export function toRateLimitRunEvent(
  ev: Extract<EngineEvent, { kind: 'rate_limit' }>,
  sessionId: string,
): RunEvent {
  return {
    type: 'rate_limit_event',
    session_id: sessionId,
    rate_limit_info: {
      status: ev.status,
      ...(ev.resetsAt !== undefined ? { resetsAt: ev.resetsAt } : {}),
      ...(ev.limitType !== undefined ? { rateLimitType: ev.limitType } : {}),
      ...(ev.utilization !== undefined ? { utilization: ev.utilization } : {}),
      ...(ev.overageStatus !== undefined ? { overageStatus: ev.overageStatus } : {}),
      ...(ev.overageResetsAt !== undefined ? { overageResetsAt: ev.overageResetsAt } : {}),
      ...(ev.overageDisabledReason !== undefined
        ? { overageDisabledReason: ev.overageDisabledReason }
        : {}),
      ...(ev.isUsingOverage !== undefined ? { isUsingOverage: ev.isUsingOverage } : {}),
      ...(ev.surpassedThreshold !== undefined ? { surpassedThreshold: ev.surpassedThreshold } : {}),
    },
  };
}

/**
 * Which harness wrote a turn's prompt, from the turn's `source` (memory-auto-apply
 * R2). `chat` and `telegram` are the user typing — Telegram counts as user input —
 * so they have none.
 */
/** `DispatchParams.scheduled`, checked (scheduled-tasks §2.3). */
export function scheduledRunOf(v: unknown): ScheduledRunInfo | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.taskId !== 'string' || !r.taskId) return undefined;
  return {
    taskId: r.taskId,
    dueAt: typeof r.dueAt === 'number' ? r.dueAt : Date.now(),
    lateBy: typeof r.lateBy === 'number' && r.lateBy > 0 ? r.lateBy : 0,
    ...(typeof r.until === 'string' && r.until.trim() ? { until: r.until.trim() } : {}),
  };
}

/** The task a schedule-update card is about, read from the store (§2.8). */
function scheduleCardCurrent(call: ToolCall): import('../scheduledTasks').ScheduledTask | undefined {
  if (!/naby_schedule_update$/.test(call.toolName)) return undefined;
  const id = (call.input as { id?: unknown } | undefined)?.id;
  if (typeof id !== 'string') return undefined;
  try {
    const row = getStore().getScheduledTask(id);
    return row ? { ...(JSON.parse(row.data) as import('../scheduledTasks').ScheduledTask), id: row.id, runOn: row.runOn } : undefined;
  } catch {
    return undefined;
  }
}

export function harnessOriginOf(source: string): HarnessUserOrigin | undefined {
  if (source === 'scheduled') return 'scheduled';
  if (source === JOB_REPORT_SOURCE) return 'job-report';
  if (source === 'kickoff') return 'kickoff';
  return undefined;
}

export function createNabySpec(deps: NabyEngineDeps = {}): EngineSpec {
  return {
    name: 'naby',

    // `runTurn` appends every user/assistant/tool row to the store as the turn
    // runs (src/runtime/session.ts). The orchestrator must not record it again.
    persistsOwnTranscript: true,

    async preflight(params: DispatchParams) {
      // A test-injected resolver supplies its own model, so no key is needed.
      if (deps.resolveModel || deps.devClaudeEngine) return { ok: true as const };
      const model = typeof params.model === 'string' ? params.model : undefined;
      // WHICH ENGINE WILL ANSWER — not just "is there a key". Since the dev
      // engine can answer with no key at all, "no API key configured" is no
      // longer the same question as "this app cannot reply to you", and
      // preflight has to ask the second one.
      //
      // Both the success and failure strings are written in the runtime, next
      // to the selection logic, for a NON-DEVELOPER: they name the thing to
      // click, not the env var to export.
      const result = await preflightEngine({
        requestedModel: model,
        ...toSelectOptions(readSettings(getStore())),
      });
      if (!result.ok) {
        // The developer's override never reaches the chat (select.ts
        // `noEngineMessage`); it is said here, in the server log.
        if (result.code === 'NO_ENGINE_AVAILABLE') console.log(`[engine:naby] preflight: ${NO_ENGINE_DEV_HINT}`);
        return { ok: false as const, status: result.status, error: result.error, code: result.code };
      }
      // Logged rather than returned: `preflight`'s success shape carries no
      // message field, and inventing one would be a change to the shell's
      // engine interface (i.e. a bigger fork diff) for something the user can
      // already see in the chat header via /api/naby.
      console.log(`[engine:naby] preflight: ${result.summary}`);
      return { ok: true as const };
    },

    runner: {
      async run(ctx: RunCtx): Promise<void> {
        const startedAt = Date.now();
        // Resume when the shell hands us a session id; otherwise mint one and
        // rekey() to it below. providerId is left empty here — runTurn records
        // the provider that actually answers (it is a hint, not a constraint).
        const store = getStore();
        // THE ORG HARNESS'S TURN BOUNDARY (org-harness-sync §4.2 step 3, §4.7). A
        // package the background sync verified since the last turn becomes rows
        // HERE, before this turn reads any skill — never in the middle of one. A
        // no-op (a file read and a few settings reads) when nothing changed, and
        // never throws. The first turn also starts the boot sync if no state read
        // has yet.
        ensureOrgHarnessSyncStarted(store);
        applyOrgHarnessAtTurnBoundary(store);
        // §4.4 step 3: an Atlassian sign-in that landed since the last turn swaps
        // the API-token row for the OAuth one HERE, between turns. No-op otherwise.
        applyAtlassianAtTurnBoundary(store);
        // App quit is a session end (§1): register the quit-time SessionEnd once.
        ensureOrgHarnessQuitHandler(store);
        // THE ATLASSIAN GATE (org-harness-sync §3.6, §4.6) — gate.js's job, done by
        // naby from its own token store. Decided BEFORE a session is minted: a
        // blocked prompt in a new tab must not leave an empty session behind, and
        // "a session already in progress is never blocked" needs the existing
        // session's age, not this turn's. Never throws (an error is "not blocked").
        const orgGate = orgHarnessPromptGate(store, {
          ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
          rawPrompt: typeof ctx.params.prompt === 'string' ? ctx.params.prompt : ctx.prompt ?? '',
        });
        if (orgGate.block) {
          const blockedSessionId = ctx.sessionId ?? randomUUID();
          console.log(`[engine:naby] org harness gate: blocked (atlassian ${orgGate.atlassian})`);
          ctx.emit({
            type: 'system',
            subtype: 'harness',
            session_id: blockedSessionId,
            harness_subtype: 'org-harness',
            harness_detail: `atlassian-required:${orgGate.atlassian}`,
          } satisfies RunEvent);
          ctx.emit({ type: 'error', error: ATLASSIAN_GATE_MESSAGE, session_id: blockedSessionId });
          ctx.emit({
            type: 'result',
            subtype: 'error_during_execution',
            session_id: blockedSessionId,
            is_error: true,
            result: ATLASSIAN_GATE_MESSAGE,
            usage: toSdkUsage(undefined),
            total_cost_usd: 0,
            duration_ms: Date.now() - startedAt,
            ended_at: Date.now(),
            num_turns: 0,
          });
          return;
        }
        // A PROJECT SYNCED FROM ANOTHER DEVICE, NOT LINKED HERE (plan-naby 2.3):
        // its conversations are read only until the user links a folder. The
        // screen disables the composer; this is the guarantee behind it.
        if (typeof ctx.cwd === 'string' && isUnlinkedProjectCwd(ctx.cwd)) {
          const sid = ctx.sessionId ?? randomUUID();
          const message = UNLINKED_PROJECT_MESSAGE;
          ctx.emit({ type: 'error', error: message, session_id: sid });
          ctx.emit({
            type: 'result',
            subtype: 'error_during_execution',
            session_id: sid,
            is_error: true,
            result: message,
            usage: toSdkUsage(undefined),
            total_cost_usd: 0,
            duration_ms: Date.now() - startedAt,
            ended_at: Date.now(),
            num_turns: 0,
          });
          return;
        }
        // Phase D — record the OWNING PROJECT on the session lifecycle (§6.1).
        // When this turn is about a directory (`ctx.cwd` is a non-empty string),
        // make sure the project row exists and bumps to the front of the MRU
        // list (`touchProject`), and LINK the session to it — a link, not a key,
        // so message/memory/usage stay keyed by sessionId alone. A projectless
        // turn (no cwd) stays fully valid: none of this runs for it, and provider
        // independence is untouched (nothing here reads or writes a provider).
        //
        // `RunCtx.cwd` is documented "normalized, may be ''", and '' is NOT a
        // directory — the length guard keeps a no-directory turn projectless end
        // to end rather than minting a project keyed by the empty string.
        const projectCwd =
          typeof ctx.cwd === 'string' && ctx.cwd.length > 0 ? ctx.cwd : undefined;
        let sessionId: string;
        if (ctx.sessionId) {
          // Resuming an existing session: link it to this turn's project.
          sessionId = ctx.sessionId;
          if (projectCwd) store.setSessionProject(sessionId, projectCwd);
        } else {
          // Minting a fresh session: create it already linked to the project.
          // providerId is left empty — runTurn records who actually answers.
          sessionId = store.createSession('', undefined, projectCwd).sessionId;
          // The user's new conversation starts with their pinned participants
          // (multi-agent-chat §8.16) — seated before routing reads the roster.
          seatPinnedParticipants(store, sessionId);
        }
        if (projectCwd) touchProjectAnnounced(store, projectCwd);
        // THIS TURN STARTS THE CONVERSATION — not "this turn minted the row". A
        // session can exist before its first message (a participant added to a
        // new chat mints it; so does a fast-growth session), and that first turn
        // is still the session's start for the org hooks and the start-of-session
        // notices. Read before this turn appends anything.
        const startsSession = !ctx.sessionId || store.countMessages(sessionId) === 0;

        /**
         * THE TURN MEASURING ITSELF — one clock reading, spent in two places.
         *
         * The chat shows the length and the finishing time on the same line, so
         * they cannot come from two `Date.now()` calls: two readings can straddle
         * a millisecond and print an end time that does not add up to the
         * duration. Both are the ENGINE's clock, never the browser's — the client
         * must not subtract timestamps of its own, because the stream can arrive
         * late (a viewer joining, a snapshot replay) and would then be timing the
         * delivery instead of the turn.
         *
         * IT WRITES BEFORE IT RETURNS, and that order is the point. The client
         * puts the number on the bubble when `result` lands and then reconciles
         * its tail from disk (`Chat.tsx`, reconcileFromDiskRef) — so a stamp that
         * landed after the event could lose that race, and the duration would
         * appear and then vanish, which reads as the app forgetting. Stamping
         * first makes the disk copy already correct whenever the reload asks.
         *
         * Declared HERE, below the session it writes under, and not beside
         * `startedAt`: every result emit is after this point, and a helper that
         * closes over a `sessionId` not yet assigned would fail as a temporal
         * dead-zone crash the first time somebody added an earlier one.
         *
         * Never throws: the live turn is the contract and the transcript copy is
         * the convenience, so a store fault costs the reload's number and not the
         * answer.
         */
        // memory-auto-apply: the ids injected across this run's steps (R13), and
        // whether outside content has entered the run yet (R4) — set by the event
        // translation on every tool request, read by `naby_remember` at call time.
        const turnMemoryIds = new Set<string>();
        const turnExternal = { seen: false };
        const measureTurn = (): { duration_ms: number; ended_at: number; memory_ids?: string[] } => {
          const endedAt = Date.now();
          // memory-auto-apply R13: the memories this turn's answer was given,
          // stamped with the turn so a reloaded transcript still says "N used".
          const memoryIds = [...turnMemoryIds];
          const turn: TurnStats = {
            durationMs: endedAt - startedAt,
            endedAt,
            ...(memoryIds.length > 0 ? { memoryIds } : {}),
          };
          try {
            store.stampTurnEnd(sessionId, turn);
          } catch (e) {
            console.log(`[engine:naby] turn stamp failed: ${e instanceof Error ? e.message : String(e)}`);
          }
          return {
            duration_ms: turn.durationMs,
            ended_at: endedAt,
            ...(memoryIds.length > 0 ? { memory_ids: memoryIds } : {}),
          };
        };

        // ---- may this turn LEARN? (Phase 3, P3-M10 — memory-hygiene §3) ----
        //
        // TWO SWITCHES, ONE ANSWER. `memory.learningEnabled` is the app-wide
        // setting (default ON) and `SessionRef.noLearn` is this conversation's own
        // temporary-session flag; `canCaptureMemory` is the ONE place they
        // combine, so the tool, the instruction and the reflection sweep cannot
        // end up disagreeing about whether learning is on.
        //
        // READ PER TURN, like `gate.allowChanges`, so flipping either one lands on
        // the very next message rather than on the next app start.
        //
        // WHAT IT DOES NOT TOUCH: memory INJECTION. Both switches mean "do not
        // learn from this", never "forget what you know" — already-confirmed
        // memory keeps shaping the turn in both states (§3). That asymmetry is the
        // whole reason the flag is not simply "memory off".
        const learningEnabled = readLearningEnabled(store);
        const sessionRef = store.getSession(sessionId);
        const sessionNoLearn = sessionRef?.noLearn === true;
        // ---- is this a FAST-GROWTH session? (P3-M12b, §3.3) ----------------
        //
        // Read from the SESSION ROW and from nowhere else. The user set it by
        // opening the session from the growth panel; no tool, no prompt and no
        // turn can change it. That is what lets the ledger trust the `drill` stamp
        // it derives from this flag (checkin-contracts §4, invariant 9).
        const sessionFastGrowth = sessionRef?.fastGrowth === true;
        const capturesMemory = canCaptureMemory({ learningEnabled, sessionNoLearn });
        if (!capturesMemory) {
          console.log(
            `[engine:naby] learning: OFF (${sessionNoLearn ? 'temporary session' : 'memory.learningEnabled=false'})`,
          );
        }
        // memory-auto-apply R8: read per turn like the switches above, so turning
        // it off lands on the very next write. And the one-time move of waiting
        // proposals into review (R33/R34) — a single settings read once done.
        const autoApply = readAutoApplySetting(store);
        if (autoApply) migrateWaitingProposals(store);

        // ---- session reflection, fire-and-forget (Phase 3, P3-M8a) ---------
        //
        // The next conversation is what makes the previous ones learnable (spec
        // §4.3): sessions the user walked away from are read back here, and the
        // autonomous actions they later corrected are written to the ledger.
        //
        // NOTHING BELOW WAITS FOR IT. It runs in the memory process
        // (specs/memory-worker.md), and THIS session is excluded — the user is
        // still reacting to it, so judging it now would score an unfinished
        // exchange. A failure is logged there and cannot surface in the turn.
        //
        // THE STORE IS ALSO HOW THE PROVIDER CHOICE TRAVELS. The memory process
        // builds the judge as `modelReflectionJudge(store)` over its own
        // connection to the same database (memoryJobs.ts), so the sweep's model
        // call is billed to the provider this user picked — the same one
        // `resolveMeteredProvider` resolves for the turn below.
        //
        // memory-auto-apply: QUEUED BELOW, once the engine is chosen — the review
        // and tidy the sweep leaves owed run on THIS turn's model (R38), which is
        // not known until then.

        const requestedModel =
          typeof ctx.params.model === 'string' ? ctx.params.model : undefined;

        // ---- which engine answers, and on what ----------------------------
        //
        // TWO BACKENDS BEHIND ONE SEAM (contract §2). `AiSdkEngine` needs a
        // provider API key; `ClaudeAgentSdkEngine` needs none — it runs on the
        // Claude sign-in already on this computer. The runtime's `selectEngine`
        // owns the policy (explicit NABY_ENGINE first, then a configured
        // provider, then the dev engine); this file only builds what it is told
        // to build, so the decision stays testable outside the submodule.
        //
        // The dev engine is only ever REACHABLE in an unpackaged build:
        // electron-builder excludes the Agent SDK, and the runtime imports it
        // lazily, so in a shipped app `selectEngine` never picks it and nothing
        // here loads it.
        let engine: Engine;
        // TWO DIFFERENT THINGS, deliberately not one variable:
        //   modelLabel     — for display (the init event the UI renders).
        //   modelForEngine — the FUNCTIONAL model id handed to the engine, or
        //                    undefined to mean "use your own default".
        // Collapsing them is a real bug, not a style question: the dev engine
        // passes `ModelSelection.model` straight to the Agent SDK's `model`
        // option, so a friendly label like "claude (local sign-in)" is sent as
        // a model id and the SDK rejects the turn with "there's an issue with
        // the selected model". A label must never reach a functional field.
        //
        // ON AN `auto` TURN THE TWO END UP EQUAL, AND STILL FOR THAT REASON: both
        // are filled from whatever will actually answer — the routed agent's own
        // model when it has one, otherwise the router's catalogue value (`sonnet`,
        // `opus[1m]`) — so the init event's `model` stays FUNCTIONAL. The consumer
        // that makes that load-bearing is `contextWindowFor`, which measures the
        // gauge's denominator off this string; a label here sizes the gauge as an
        // unknown model. The tier and the reason ride beside it in `model_route`,
        // and only on the turns a router really chose (model-auto-routing §4.5,
        // §4.6).
        let modelLabel: string;
        let modelForEngine: string | undefined;
        // `auto` reached us and nothing outranked it, so the router runs later in
        // this function — after `turnText`, the routed stage and plan mode are
        // bound, and before the init event names a model. Only ever true on
        // dev-claude: `auto` is a value of the Claude scope's chip.
        let autoRequested = false;
        // What the router decided, for the init event. Absent on every turn the
        // user pinned a model on, which is what tells the chip to show its own
        // value rather than a routed one (§4.6).
        let modelRoute: { requested: typeof AUTO_MODEL_VALUE } & Omit<AutoModelResolution, 'value'>
          | undefined;
        // THE SUBSCRIPTION PINNED FOR THIS TURN (claude-multi-account §5.4), read
        // once in the dev-claude branch below and kept here so the router can key
        // the limits cache to it. Hoisted rather than re-read: a second
        // `activeClaudeAccountId` call could see a switch that landed mid-turn and
        // would then read the limits of an account this turn is not running on —
        // the same cross-account error the per-account cache key exists to prevent.
        let claudeAccountId: string | undefined;
        // The id of the provider that actually answers. Captured from the
        // resolution rather than re-derived later, so the ModelSelection can
        // never name a different provider than the one whose key was used.
        let providerId = 'injected';
        let engineId = 'ai-sdk';
        let costBasis: 'metered' | 'subscription' = 'metered';
        // memory-auto-apply R38: how to build ANOTHER engine on exactly this
        // turn's backend, for the review calls that run after (or beside) it. Left
        // undefined on the two test seams, where a review would eat the scripted
        // model's answers — those inject `deps.memoryReviewer` instead.
        let reviewEngineFactory: (() => Engine) | undefined;

        if (deps.devClaudeEngine) {
          // The M4 spike seam (see `NabyEngineDeps.devClaudeEngine`): the
          // dev-claude engine answers, scripted, with no sign-in. Everything
          // below that branches on `engineId` takes its dev-claude side.
          engine = deps.devClaudeEngine();
          engineId = 'dev-claude';
          costBasis = 'subscription';
          providerId = 'dev-claude';
          modelForEngine = undefined;
          modelLabel = 'injected-claude';
        } else if (deps.resolveModel) {
          // A test-injected resolver supplies its own model, so no key and no
          // engine selection are needed — this is the SPIKE-02 seam.
          const resolveModel: ModelResolver = deps.resolveModel;
          // `auto` IS NOT A MODEL ON THIS PATH EITHER. The router only runs on
          // dev-claude, so everywhere else the word has to mean what it means to
          // a stored agent model: nothing sendable, i.e. "no model" (§4.5). Here
          // that keeps the injected resolver's own default in play instead of
          // handing it a slug no provider answers to.
          modelLabel = effectiveAgentModel(requestedModel) ?? 'injected-model';
          modelForEngine = modelLabel;
          engine = new AiSdkEngine({ resolveModel });
        } else {
          // The user's stored choice (F1-08) rides in as options, so the
          // selection policy itself stays in the runtime and testable.
          const settings = readSettings(store);
          const selection = await selectEngine({
            requestedModel,
            ...toSelectOptions(settings),
          });
          if (!selection.ok) {
            // preflight normally catches this; belt-and-braces for the
            // scheduled-task path, which may call run() directly.
            ctx.emit({ type: 'error', error: selection.message, code: selection.code });
            ctx.emit({
              type: 'result',
              subtype: 'error_during_execution',
              session_id: sessionId,
              is_error: true,
              result: selection.message,
              usage: toSdkUsage(undefined),
              total_cost_usd: 0,
              ...measureTurn(),
              num_turns: 0,
            });
            return;
          }

          if (selection.engine === 'dev-claude') {
            // No key is read on this path AT ALL — that is the point of it.
            //
            // WHICH subscription, when the user keeps more than one
            // (claude-multi-account §5.1). An id, never a path: the runtime
            // resolves the config directory and builds the environment, so this
            // file — and everything downstream of it — never holds one. Undefined
            // is the ordinary case and leaves the turn byte-for-byte as it was.
            //
            // READ HERE, at turn start, which is exactly what §5.4 rests on: the
            // account is pinned for the whole turn. A switch that arrives mid-turn
            // is ACCEPTED (the store is updated at once) but cannot reach this
            // already-started turn — it takes effect the next time this line runs,
            // which is why the select action discloses `appliesNextTurn` instead of
            // refusing. Nothing downstream re-reads the store for the account.
            claudeAccountId = activeClaudeAccountId(store);
            const accountForReview = claudeAccountId;
            reviewEngineFactory = () =>
              new ClaudeAgentSdkEngine(accountForReview ? { accountId: accountForReview } : {});
            engine = new ClaudeAgentSdkEngine(
              claudeAccountId ? { accountId: claudeAccountId } : {},
            );
            engineId = 'dev-claude';
            costBasis = 'subscription';
            providerId = 'dev-claude';
            // May be undefined — that means "the Agent SDK picks its own
            // default", which is the normal case and must stay undefined
            // rather than becoming a made-up string.
            //
            // `auto` IS INTERCEPTED HERE AND ANSWERED LATER (model-auto-routing
            // §4.5). It is not a model id: the server validates no model value,
            // so left alone it would travel to the SDK's `model` option and be
            // rejected. It is also not answerable YET — the rules read
            // `turnText`, the routed stage and plan mode, none of which are bound
            // this early — so the value is dropped, a flag is raised, and the
            // router runs one statement before the init event.
            //
            // `NABY_DEV_MODEL` STILL WINS, and it wins by construction rather
            // than by a check: `selection.model` is only ever set from that env
            // var (runtime engines/select.ts), so a machine that exports it never
            // sees `selection.model === undefined` and never sets the flag.
            autoRequested = selection.model === undefined && requestedModel === AUTO_MODEL_VALUE;
            modelForEngine = autoRequested ? undefined : selection.model ?? requestedModel;
            modelLabel = autoRequested
              ? AUTO_MODEL_VALUE
              : modelForEngine ?? 'claude (local sign-in)';
            console.log(`[engine:naby] ${selection.summary}`);
          } else if (
            isChatgptOauthEnabled() &&
            settings.selectedProvider === CHATGPT_OAUTH_PROVIDER_ID
          ) {
            // DEV-ONLY (CO-05), flag-sealed. The ChatGPT subscription provider
            // answers through AiSdkEngine like a metered provider, but its
            // credential is a live OAuth token SOURCE — injected by the Electron
            // main process into the runtime seam (boot.ts). No api key is read
            // on this path; the transport pulls a fresh token per request and
            // refreshes/rotates behind a 401. A missing sign-in surfaces as
            // "sign in again" at turn time (the source throws), which is exactly
            // the right message rather than a spurious "no key". Live queries
            // still need the owner's ChatGPT sign-in (CO-06).
            const source = getChatgptTokenSource();
            if (!source) {
              const message =
                'ChatGPT subscription sign-in is not initialized. Open Settings → AI provider and sign in with ChatGPT first.';
              ctx.emit({ type: 'error', error: message, session_id: sessionId });
              ctx.emit({
                type: 'result',
                subtype: 'error_during_execution',
                session_id: sessionId,
                is_error: true,
                result: message,
                usage: toSdkUsage(undefined),
                total_cost_usd: 0,
                ...measureTurn(),
                num_turns: 0,
              });
              return;
            }
            // `auto` FALLS BACK TO THIS PROVIDER'S DEFAULT. The chip's Claude
            // scope and the ChatGPT scope keep separate picks, but one saved
            // `auto` can still arrive here — a scheduled task carrying it, or an
            // engine switched between the pick and the send — and OpenAI has no
            // model by that name (§4.5).
            const model = effectiveAgentModel(requestedModel) ?? CHATGPT_OAUTH_DEFAULT_MODEL;
            const profile: ProviderProfile = {
              id: CHATGPT_OAUTH_PROVIDER_ID,
              label: CHATGPT_OAUTH_LABEL,
              kind: 'openai-chatgpt-oauth',
              config: { kind: 'openai-chatgpt-oauth' },
              model,
              credentialRef: 'chatgpt-oauth',
            };
            modelLabel = model;
            modelForEngine = model;
            providerId = CHATGPT_OAUTH_PROVIDER_ID;
            engineId = 'ai-sdk';
            // Subscription turn — no invented per-message dollar bill (F1-07),
            // the same treatment the Claude dev engine gets.
            costBasis = 'subscription';
            const base = makeModelResolver([profile], () => ({ kind: 'chatgpt-oauth', source }));
            reviewEngineFactory = () =>
              new AiSdkEngine({ resolveModel: (selectionArg) => base(selectionArg.providerId, selectionArg.model) });
            engine = new AiSdkEngine({
              resolveModel: (selectionArg) => base(selectionArg.providerId, selectionArg.model),
            });
            console.log(`[engine:naby] ${selection.summary}`);
          } else {
            // The SAME settings the selection above ran on — so "Gemini will
            // answer" and "Gemini answers" cannot come apart.
            // Guarded for the same reason as the two branches above: a metered
            // profile names its own model, and a requested `auto` must read as
            // "no override" so the profile's model answers — not as an override
            // the provider will reject (§4.5).
            const resolved = await resolveMeteredProvider(
              settings,
              effectiveAgentModel(requestedModel),
            );
            if (!resolved) {
              // selectEngine said a credential resolves, so this is a race
              // (a key cleared between the two calls), not a normal path.
              const message =
                'The provider key changed while this message was being sent. Please try again.';
              ctx.emit({ type: 'error', error: message });
              ctx.emit({
                type: 'result',
                subtype: 'error_during_execution',
                session_id: sessionId,
                is_error: true,
                result: message,
                usage: toSdkUsage(undefined),
                total_cost_usd: 0,
                ...measureTurn(),
                num_turns: 0,
              });
              return;
            }
            const { profile, apiKey } = resolved;
            modelLabel = profile.model;
            modelForEngine = profile.model;
            providerId = profile.id;
            const base = makeModelResolver([profile], () => apiKeyCredential(apiKey));
            // Our ModelResolver takes a ModelSelection; makeModelResolver's
            // signature is (providerId, model?). Bridge the two.
            reviewEngineFactory = () =>
              new AiSdkEngine({ resolveModel: (selectionArg) => base(selectionArg.providerId, selectionArg.model) });
            engine = new AiSdkEngine({
              resolveModel: (selectionArg) => base(selectionArg.providerId, selectionArg.model),
            });
          }
        }

        // ---- the memory work's model: THIS turn's provider and model (R38) --
        //
        // memory-auto-apply §2a, memory-worker R6. The review of what this turn
        // (or the sweep its start queues) wrote runs on the backend the turn ran
        // on. The work runs in the memory process, so what travels is a
        // DESCRIPTOR — engine branch, provider, model, subscription — and the
        // backend is rebuilt from it on the other side (`resolveMemoryCallRoute`:
        // a subscription turn reviews on the subscription, a key turn on that key,
        // and nothing ever reaches for another provider's key). Every real branch
        // above set `reviewEngineFactory`; its absence marks the two test seams,
        // which have no backend to rebuild and keep their work in this process.
        //
        // `reviewModel` is filled in by `nabyTurnOptions` with the model the turn
        // actually sends (the routed agent's, or the router's) and posted as a
        // `turnModel` notice the moment it is known — the memory process looks
        // the descriptor up at RUN time, the same "read at call time" the old
        // in-turn closure had. Nothing here reads `modelForEngine` eagerly (it is
        // deliberately empty on an `auto` turn until the router runs,
        // nabyAutoModel.test.ts).
        let reviewModel: string | undefined;
        const memoryTurnRebuildable = reviewEngineFactory !== undefined;
        const memoryTurnModel = () =>
          memoryTurnRebuildable
            ? {
                engineId,
                providerId,
                ...(reviewModel ? { model: reviewModel } : {}),
                ...(claudeAccountId ? { accountId: claudeAccountId } : {}),
              }
            : undefined;
        const memoryNotice = () => {
          const model = memoryTurnModel();
          return {
            sessionId,
            store: store as unknown as MemoryWorkStore,
            ...(model ? { model } : {}),
            ...(deps.memoryReviewer ? { reviewer: deps.memoryReviewer } : {}),
            ...(memoryTurnRebuildable ? {} : { inProcess: true }),
          };
        };
        let postedReviewModel: string | undefined;
        const noteMemoryTurnModel = (m: string | undefined) => {
          if (!memoryTurnRebuildable || m === postedReviewModel || m === undefined) return;
          postedReviewModel = m;
          const model = memoryTurnModel();
          if (model) memoryWork().turnModel({ ...memoryNotice(), model });
        };

        // ---- session reflection, queued (Phase 3, P3-M8a; memory-worker R9) --
        //
        // The turn only SAYS it started. The sweep is queued in the memory
        // process, which runs it beside this turn without sharing its event loop,
        // its database connection or its CPU priority; the judge resolves the
        // provider the user picked from that process's own store, and the review
        // and tidy it leaves owed run on this turn's model (R38). Posting is one
        // IPC message and never throws.
        memoryWork().turnStarted(memoryNotice());

        // ---- @agent routing, resolved early (Phase 3, P3-M2) --------------
        //
        // When the prompt begins with `@<name>` and <name> resolves to a
        // registered naby agent, route THIS turn to that agent: adopt its system
        // prompt (its persona), strip the `@name` off the task text, and (if set)
        // prefer its model and restrict it to its allowed tools. The command
        // expander already declined to expand an `@<registeredAgent>` line
        // (slashCommands collision rule), so the address survives to here.
        //
        // Resolved HERE, before the toolset, because P3-M4's learning sink needs
        // the agent's `memoryScope` as the default scope for what it captures.
        // Everything else derived from the agent stays below the toolset.
        // ---- CONVERSATION PARTICIPANTS (multi-agent-chat §8.2, MAC-M2) ------
        //
        // Decided BEFORE the `@agent` address below, on purpose: a participant's
        // name is a registered agent name, so `parseAgentAddress` → `getAgentByName`
        // would otherwise make it `routedAgent` — and then the growth subject, the
        // check-in sink and `naby_remember` would all run as the participant
        // (§8.3). The round loop intercepts it instead.
        //
        // A ROUND IS ENTERED when the user names a participant, or — unless the
        // turn is explicitly addressed to naby or a custom agent — when the session
        // holds a participant, or one is registered and proposals are on (D13).
        // Otherwise NOTHING here changes the turn: no registered participant means
        // no read past `listAgents`, no routing call, and the existing path.
        //
        // Only conversational turns: a scheduled task, a background-job report and
        // a fast-growth kickoff are naby working on its own, not a message someone
        // could want a participant to answer.
        //
        // ONE EXCEPTION: a background-job report in a session that HOLDS a
        // participant runs as a round, naby first (`hostOwns`, no routing call).
        // Field report 2026-12-23: naby read a finished deploy and wrote
        // "@aside 보안점검 페이지에 댓글을 등록해 주십시오" — the hand-off the round
        // rules promise always runs — but a report turn was never a round, so the
        // paragraph went nowhere and the user had to say "aside 동작 안했네요".
        // The report's PROMPT is still our own notice, so `@` in it is never read
        // as a mention; only naby's own words can hand work on.
        const participantSettings = readParticipantSettings(store);
        const registeredParticipants: Agent[] = (() => {
          try {
            return store.listAgents().filter((a) => a.kind === 'participant');
          } catch {
            return [];
          }
        })();
        const activeParticipantIds: Set<string> = (() => {
          if (registeredParticipants.length === 0) return new Set<string>();
          try {
            return new Set(
              store
                .listSessionParticipants(sessionId)
                .filter((r) => r.status === 'active')
                .map((r) => r.agentId),
            );
          } catch {
            return new Set<string>();
          }
        })();
        const sessionHasParticipants = registeredParticipants.some((a) => activeParticipantIds.has(a.id));
        const turnSource = typeof ctx.params.source === 'string' ? ctx.params.source : 'chat';
        const roundKind = roundTurnKind(turnSource, sessionHasParticipants);
        const roundEligible = roundKind.eligible;
        const participantMentions =
          roundKind.readMentions && registeredParticipants.length > 0
            ? parseMentions(ctx.prompt ?? '', registeredParticipants.map((a) => a.name))
            : [];
        const rawAddress = parseAgentAddress(ctx.prompt ?? '');
        const rawAddressAgent: Agent | undefined = rawAddress
          ? store.getAgentByName(rawAddress.name)
          : undefined;
        // `@naby …` / `@custom-agent …` keeps today's path (the address is an
        // explicit choice of who answers, §8.2 "mentions == [@naby]").
        const addressesOtherAgent =
          rawAddressAgent !== undefined && rawAddressAgent.kind !== 'participant';
        const roundMode =
          roundEligible &&
          (participantMentions.length > 0 ||
            (!addressesOtherAgent &&
              (sessionHasParticipants ||
                (registeredParticipants.length > 0 && participantSettings.proposalsEnabled))));
        if (roundMode) {
          console.log(
            `[engine:naby] participants: round (in session ${activeParticipantIds.size}, registered ` +
              `${registeredParticipants.length}, mentions ${JSON.stringify(participantMentions)})`,
          );
        }
        // In a round naby speaks as ITSELF (the persona) and the participant is
        // never the routed agent; outside one, a participant's name is not an
        // agent address either (only the round may hand it the turn).
        const addressed =
          roundMode || rawAddressAgent?.kind === 'participant' ? undefined : rawAddress;
        // The agent the `@name` NAMES. Whether it may actually be delegated to is
        // a separate question, answered immediately below.
        const addressedAgent: Agent | undefined = addressed ? rawAddressAgent : undefined;

        // ---- ONE `@` GATE (P3-M9 G2), REDEFINED (P3-M12a) ------------------
        //
        // WHAT THE GATE MEANS NOW. Through M9 this was a MENTION gate: an agent
        // that was not a butterfly was not routed to at all, and the turn ran
        // unrouted. That was one surface's answer to a real problem (the palette
        // and routing must agree), but it made a young agent useless — and an
        // agent nobody may call never gets the conversations it would grow from.
        //
        // So the line MOVED rather than loosened (trust-meter §4.9 0.7.0,
        // fast-evolution §3.1): `@name` routes at ANY stage, and the stage decides
        // the ACTION RANGE. `canBeAddressed` still means exactly what it did —
        // only a butterfly is true — but what it now gates is AUTONOMOUS
        // DELEGATION, not the mention. The palette sends the same flag and the
        // same read (`isAddressable` over `readGrowth`), so the two surfaces still
        // cannot drift; they just agree about a different thing.
        const addressable = addressedAgent ? isAddressable(store, addressedAgent.id) : false;
        // THE ADDRESS IS HONOURED. Identity, model, toolRefs and memory scope all
        // follow the named agent whatever its stage; what a sub-butterfly does NOT
        // get is free rein, and that is enforced below in two places — the step
        // budget and the tool gate.
        const routedAgent: Agent | undefined = addressedAgent;
        // The stage this turn is bound by, and the contract that follows from it.
        // Read ONCE (a ledger read per tool call would re-query the same rows) and
        // only for a routed agent: an ordinary, unaddressed turn is untouched by
        // all of this, byte for byte.
        //
        // FAIL-CLOSED by construction: `readGrowth` turns an unreadable ledger into
        // an egg, so an agent whose record cannot be established gets the narrowest
        // contract rather than the widest.
        const routedGrowth = routedAgent ? readGrowth(store, routedAgent.id) : undefined;
        const routedStage = routedGrowth?.stage;
        // Undefined for a butterfly (and for an unrouted turn): there is nothing to
        // enforce, so nothing below runs and no instruction is injected.
        const contract =
          routedStage && !addressable ? stageContract(routedStage) : undefined;

        // ---- WHOSE AGENT THIS TURN BELONGS TO (Phase 3, P3-M5) ------------
        //
        // Distinct from `routedAgent`, and the distinction matters:
        //
        //   routedAgent    the agent whose IDENTITY this turn adopts — its system
        //                  prompt, model, tool restriction, autonomy. Only set by
        //                  an explicit `@name`.
        //   growthSubject  the agent this turn's OBSERVATIONS belong to — its
        //                  memory and its growth ledger. On a plain turn that is
        //                  the built-in persona, because naby IS the persona: the
        //                  product is an agent that learns its user from the work
        //                  they actually do.
        //
        // WHY THIS CHANGED. M4a deliberately attached learning only to a routed
        // agent, to keep a normal turn's tool list untouched. Combined with M5's
        // mention gate that produced a DEADLOCK: the persona cannot be `@`-addressed
        // until it is a butterfly, it cannot become a butterfly without check-ins,
        // and it could not check in unless it was addressed. Gating observation on
        // being trusted meant it could never earn trust. So observation now follows
        // the persona onto ordinary turns, while ADDRESSING it still has to be
        // earned — which is what the gate was actually for.
        //
        // A turn routed to a CUSTOM agent belongs to that agent, not the persona:
        // work handed to a specialist should not teach the persona it did the work.
        const persona = routedAgent ? undefined : store.getAgent(BUILTIN_PERSONA_ID);
        const growthSubject: Agent | undefined = routedAgent ?? persona;

        // ---- runtime construction ----------------------------------------
        const outbox = new Outbox();
        // Pass the store so the agent gets `naby_add_mcp` — it can register an MCP
        // server the user asks for (as a PROPOSAL; a human approves it in Settings
        // before it runs — makeAddMcp). Without a store the tool is simply absent.
        //
        // P3-M4a: the LEARNING sink adds `naby_remember`, so the agent can write
        // down what it learned about the user. Built per turn because it carries
        // this turn's scope keys (session id, project cwd) — scope→key resolution
        // lives in the runtime (contract §2), not here. Like the MCP tool, every
        // capture lands as a PROPOSAL, so it cannot shape an answer until the user
        // confirms it in the memory review UI.
        //
        // BOTH SINKS FOLLOW `growthSubject`, not `routedAgent` (P3-M5). A plain
        // chat turn is the PERSONA's turn, so it learns and it checks in there
        // too — see the growthSubject comment for why gating this on `@` had made
        // the meter unable to move. The tool is still absent when there is no
        // subject at all (no persona row yet), so nothing half-runs.
        //
        // P3-M5: the CHECK-IN sink adds `naby_checkin`, which suspends the turn on
        // a question and writes the answer to the eval-event ledger — the labelled
        // predictions the trust meter is computed from. Built per turn because it
        // closes over this turn's emit and abort signal.
        //
        // P3-M10: a TEMPORARY session checks in about nothing. A check-in writes a
        // labelled prediction to the growth ledger, which is the agent learning
        // about itself from this conversation — the same thing the flag switches
        // off for memory. The app-wide `memory.learningEnabled` switch does NOT
        // reach here (§3 scopes it to memory capture); only `noLearn` does, which
        // is why this reads `sessionNoLearn` rather than `capturesMemory`.
        const checkinSink =
          growthSubject && canCheckIn(growthSubject) && !sessionNoLearn
            ? makeCheckinSink({
                store,
                agentId: growthSubject.id,
                sessionId,
                emit: (event) => ctx.emit(event as RunEvent),
                signal: ctx.signal,
                ttlMs: APPROVAL_TTL_MS,
                now: () => Date.now(),
                // P3-M12c: EVERY row this sink writes in a fast-growth session is
                // a drill. Resolved here, from the session, once per turn — the
                // model is never asked and its tool input is never consulted.
                ...(sessionFastGrowth ? { drill: true } : {}),
                // P3-M3b's channel, for check-ins too: an agent set to escalate
                // sends its question to the phone as numbered buttons. `escalation`
                // is resolved below, so it is read through a getter-free closure
                // here — the sink is built before that line and only CALLS these
                // once a check-in actually happens.
                escalate: {
                  send: (input) => {
                    if (!escalateToTelegram) return;
                    void escalateCheckin({
                      store,
                      ...input,
                      now: Date.now(),
                      ...(routedAgent ? { agentName: routedAgent.name } : {}),
                      ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
                    });
                  },
                  finish: (input) => {
                    if (!escalateToTelegram) return;
                    void finishCheckinEscalation({ store, ...input });
                  },
                },
              })
            : undefined;
        // THE TWO PERMISSION SWITCHES, read before the toolset because they
        // decide which tools it contains — and before the delegation sink and the
        // system prompt below, because the delegation policy
        // (specs/subagent-delegation.md §4.2) is worded from the same pair.
        //
        // `gate.allowChanges` (default ON) is the app-wide toggle; read per turn
        // so flipping it lands on the next message. `permissionMode: 'plan'` is
        // the per-tab plan-mode checkbox — read-only, plan first, edit nothing.
        // Plan mode used to be sent only to the Claude engine and was a NO-OP
        // here, so the checkbox promised something this engine never did. It is
        // honoured now, and it wins over the toggle: a user who asked for a plan
        // has said what they want more recently than the global default.
        const allowChanges =
          (getStore().getSetting('gate.allowChanges') ?? 'true') !== 'false';
        const planMode = ctx.params.permissionMode === 'plan';
        // Which of the two made this turn read-only, if either — named in the
        // gate's refusal and in the system prompt so naby can tell the user what
        // to switch back (gate.ts `ReadOnlyCause`).
        const readOnly = readOnlyCause({ planMode, allowChanges });

        // THIS TURN'S SUBAGENT ROSTER, gathered ONCE (specs/subagent-delegation
        // §4.1-§4.2). Three things must agree about who is available: the
        // `naby_delegate` sink below, the delegation policy block in the system
        // prompt, and the `subagents` field handed to `runTurn`. Computing it
        // three times invited exactly the drift the policy cannot survive — a
        // prompt that names `explorer` while the engine was given a roster without
        // it. `engineId` is settled by here (the engine selection above), which is
        // what makes the engine filter possible at all.
        // Each subagent's prompt carries the user's standing instructions — on
        // dev-claude it runs as a native SDK agent that never sees naby's own
        // system prompt (2026-11-26).
        const subagentInstructions = readUserInstructions(store);
        // And how to use the Aside browser tools when that server is connected
        // (lib/asideUsage.ts) — the MCP toolset is loaded later, so the entry
        // list is what says so here.
        const asideState = readAsideState(store);
        const subagentAside = asideState.enabled && asideState.command !== undefined;
        const turnSubagents = gatherSubagents(store, projectCwd, engineId).map((s) => {
          const withRules = subagentInstructions
            ? withDelegatedInstructions(s.systemPrompt, subagentInstructions) ?? s.systemPrompt
            : s.systemPrompt;
          const prompt = withAsideUsage(withRules, subagentAside) ?? withRules;
          return prompt === s.systemPrompt ? s : { ...s, systemPrompt: prompt };
        });

        // Phase 2.5 M4b: SUBAGENTS ON AN ENGINE WITH NO NATIVE ONES. dev-claude
        // maps SubagentSpec onto the Agent SDK's own `agents` (delegated through
        // its gated Task tool), so it needs nothing here. The AI-SDK engine had no
        // equivalent and simply ignored the specs — the same imported subagents
        // were reachable on one engine and invisible on the other, which is exactly
        // the provider-dependence the runtime exists to prevent. `naby_delegate`
        // closes that: the subagent runs as a nested turn behind THIS turn's gate.
        //
        // The sink is built even when the roster is empty; `canDelegate` inside
        // buildToolset decides whether the tool is actually offered, so a turn never
        // advertises delegation it cannot perform.
        const nativeSubagents = engineId === 'dev-claude';
        const delegationSink = nativeSubagents
          ? undefined
          : {
              subagents: turnSubagents,
              // The user's own turn. A nested run gets depth + 1, which is what the
              // runtime's cap counts against.
              depth: 0,
              // WHAT THE `naby_delegate` DESCRIPTION IS ALLOWED TO RECOMMEND
              // (§4.2). The same boolean the dev-claude system block is built
              // from, so the two engines cannot disagree about whether this turn
              // may hand a code change to `implementer`. On a read-only turn the
              // editing tools are absent and the gate refuses the rest, so
              // recommending it would be spending a round trip on a refusal.
              canMutate: allowChanges && !planMode,
              run: (input: { spec: SubagentSpec; task: string }) =>
                runNestedTurn(
                  {
                    store,
                    engine,
                    parentSessionId: sessionId,
                    // A CLOSURE OVER THE `let`, read when a delegation actually
                    // happens — which is inside the turn, long after the router
                    // has assigned. So an `auto` turn delegates on the model it
                    // chose, and `effectiveAgentModel` is belt-and-braces: it
                    // holds the invariant locally ("no `auto` leaves this file
                    // in a model field") instead of resting on the assignment
                    // order of a function two thousand lines long.
                    model: (() => {
                      const m = effectiveAgentModel(modelForEngine);
                      return { providerId, ...(m ? { model: m } : {}) };
                    })(),
                    // THE PARENT'S GATE — see lib/delegation — with one addition:
                    // calls made inside the delegated run are ATTRIBUTED to it, so
                    // an org harness hook sees `agent_id` there exactly as it does
                    // for an Agent SDK subagent (and the H1–H4 metrics skip them,
                    // §3.7). The decision itself is unchanged: attribution is
                    // descriptive and nothing in the gate branches on it.
                    gate: (call: ToolCall) =>
                      gate(
                        call.subagent
                          ? call
                          : { ...call, subagent: { agentId: `naby-delegate-${input.spec.name}` } },
                      ),
                    // naby's own participant drafts stay with naby (§8.12): a
                    // delegated subagent is never offered the tool (and the gate
                    // refuses it for a subagent call anyway).
                    // Nor does it message other sessions (cross-session-messaging
                    // §3.1): handing work to another tab is naby's, on its own turn.
                    // Nor does it look into other projects (cross-project-context
                    // R16): the access card needs naby's own turn in front of it.
                    // Nor does it start a review loop: that is naby's own, and a
                    // loop started from inside a delegated run would outlive it.
                    toolSchemas: toolSchemas
                      .filter(
                        (t) => t.name !== PARTICIPANT_DRAFT_TOOL && !NABY_TURN_ONLY_TOOLS.includes(t.name),
                      )
                      .filter((t) => t.name !== REVIEW_LOOP_TOOL_NAME),
                    executors: Object.fromEntries(
                      Object.entries(executors)
                        .filter(
                          ([name]) => name !== PARTICIPANT_DRAFT_TOOL && !NABY_TURN_ONLY_TOOLS.includes(name),
                        )
                        .filter(([name]) => name !== REVIEW_LOOP_TOOL_NAME),
                    ),
                    signal: ctx.signal,
                    ...(projectCwd ? { cwd: projectCwd } : {}),
                    onSession: (childId, spec) =>
                      console.log(`[engine:naby] delegated to @${spec.name} in session ${childId}`),
                    // PostToolUse for the subagent's own calls (org-harness-sync
                    // §3.5), attributed like its PreToolUse above — the same
                    // events the Agent SDK's native subagents produce, so a hook
                    // (task's post-artifact) sees the subagent's writes on both
                    // engines, and the H1–H4 metrics skip them on both (§3.7).
                    // `orgHooks` is built further down; this closure only runs
                    // inside the turn, long after it exists.
                    onEvent: (() => {
                      const agentId = `naby-delegate-${input.spec.name}`;
                      const calls = new Map<string, { toolName: string; input: unknown }>();
                      return (ev: EngineEvent) => {
                        if (!orgHooks.enabled) return;
                        if (ev.kind === 'tool_request') {
                          calls.set(ev.toolCallId, { toolName: ev.toolName, input: ev.input });
                        } else if (ev.kind === 'tool_result') {
                          const call = calls.get(ev.toolCallId);
                          if (!call) return;
                          calls.delete(ev.toolCallId);
                          orgHooks.postToolUse(
                            { ...call, agentId },
                            { content: ev.output.content, isError: ev.isError },
                          );
                        }
                      };
                    })(),
                  },
                  input,
                ),
            };

        //
        // P3-M10 (§3): with learning off — app-wide or for this one session — the
        // sink is ABSENT, so `naby_remember` is not in the toolset at all. Not
        // gated, not denied: absent. A tool the model can see but never use
        // produces a turn that keeps trying and keeps being refused, which reads
        // as the assistant being broken rather than as the setting working (the
        // same reasoning as plan mode and the workspace tools above).
        //
        // THE JOB SINK is what makes "돌려놓고 끝나면 알려줄게" true, and it is
        // injected HERE — beside the MCP, memory, check-in and delegation sinks —
        // because background jobs are a naby-layer capability, not a stand-in for
        // a provider that cannot run a shell. `naby_start_job` returns a job id at
        // once and the child keeps going after this turn ends; the runtime hears it
        // exit and hands the ending to this sink, which starts ONE ordinary turn in
        // THIS session so naby can read the log and report. Without a sink the job
        // would still run — the runtime says so in the tool result — but nobody
        // would be woken, so the tool tells the model not to promise a follow-up.
        //
        // The sink is bound to the SESSION, not to the turn: the job outlives the
        // turn by design, and the conversation is where the report belongs.
        //
        // A project directory is required, exactly as for the workspace tools: a
        // job has to run somewhere, and the runtime never guesses a cwd. With no
        // project open the three job tools are absent rather than present and
        // unusable. Plan mode does NOT remove them — reporting on work already
        // started is something a read-only turn should still do — but the gate
        // floor below denies `naby_start_job` there, so plan mode cannot start
        // work by calling it a job.
        // withoutTestTools: the spike fixtures (echo_note, send_message) must never
        // reach a real model — send_message "delivers" into an outbox nobody reads.
        const builtin = withoutTestTools(buildToolset(
          outbox,
          store,
          growthSubject && capturesMemory
            ? {
                putMemory: (req) => store.putMemory(req),
                sessionId,
                ...(projectCwd ? { cwd: projectCwd } : {}),
                userId: DEFAULT_USER_ID,
                defaultScope: growthSubject.memoryScope,
                // memory-pages R51: naby reads its memory pages, journal and a
                // search over them — the user's, the org's and this project's.
                reader: {
                  store,
                  userId: DEFAULT_USER_ID,
                  orgId: DEFAULT_ORG_ID,
                  ...(projectCwd ? { cwd: projectCwd } : {}),
                  // R89: reading an imported (Aside) page is outside content.
                  onExternalRead: () => {
                    turnExternal.seen = true;
                  },
                  // §9a: semantic search when the embeddings are ready.
                  semanticSearch: (q: string, limit: number) => semanticSearch(store, q, limit),
                },
                // memory-auto-apply §2: the evidence rule's inputs. Everything is
                // read at CALL time — the external flag especially, which the
                // event translation raises the moment an outside-content tool is
                // requested (R4), and the user messages, which by then include
                // this turn's own (runTurn appends it before the engine runs).
                activation: {
                  autoApply,
                  externalTurn: () => turnExternal.seen,
                  // Whole messages, the user's own only (`isUserAuthored`): a
                  // harness row, another session's request and a hand-off never
                  // count as something the user said (R2).
                  userMessages: () =>
                    collectReflectionUserMessages(store.getMessages(sessionId), {
                      messageCap: Number.MAX_SAFE_INTEGER,
                      cap: Number.MAX_SAFE_INTEGER,
                      maxChars: Number.MAX_SAFE_INTEGER,
                    }),
                  getExisting: (scope, scopeKey, key) =>
                    store.getScopedMemory(scope, scopeKey).find((m) => m.key === key),
                  corroborate: (id, o) =>
                    store.corroborateMemory(id, sessionId, o?.stated ? { stated: true } : undefined),
                  upgradeProvenance: (id, patch) => {
                    store.patchMemoryProvenance(id, patch);
                  },
                  // memory-tiers R5: "always remember this" with the user's own
                  // verified words — anchored now, or once the review confirms.
                  requestPin: (id) => requestMemoryPin(store, id),
                },
              }
            : undefined,
          checkinSink,
          delegationSink,
          projectCwd ? { cwd: projectCwd, sink: makeJobSink(), sessionId } : undefined,
          // The todo list (teams-graph §5.3): on every turn, project or not.
          { store, sessionId, ...(projectCwd ? { cwd: projectCwd } : {}) },
        ));

        // ---- MCP tools (F1-08) -------------------------------------------
        //
        // The registry is provider-independent (contract §5) and lives in the
        // same store as everything else, so the SAME servers are loaded
        // whichever engine was selected above.
        //
        // These come back as execute-less schemas plus runtime Executors — the
        // runtime loads them with `listTools()` and dispatches with
        // `callTool()`, never AI SDK's auto-executing `tools()`. That is what
        // puts an MCP call on exactly the same path as a built-in one: through
        // the gate below, which runs before ANY executor.
        //
        // A server that is down yields a failure entry, not an exception — one
        // unreachable MCP server must not stop the user from chatting.
        let mcp: McpLoadResult | undefined;
        try {
          // Only ACTIVE servers become tools — an agent-proposed one
          // (status:'proposed') is stored and shown in Settings but never loaded
          // until the user approves it (isMcpEntryActive / mcp.approve).
          // `oauth` hands a browser-OAuth entry (Atlassian, org-harness-sync §3.8)
          // the runtime's token store: the ONE store both engines' MCP traffic
          // reads, since the Agent SDK engine re-exports these same executors.
          // POOLED AND LAZY (2026-12-16): connections are kept between turns,
          // and a server whose tool list is already known connects on its first
          // CALL rather than before the turn — one slow server used to delay
          // every message by its handshake (mcp-pool.ts).
          mcp = await loadMcpToolsetPooled(store.listMcpEntries().filter(isMcpEntryActive), {
            oauth: { store },
          });
          for (const failure of mcp.failures) {
            console.warn(`[engine:naby] MCP server "${failure.name}" unavailable: ${failure.message}`);
          }
          // ASIDE, BY EXEC ONLY (lib/asideExec.ts): one built-in tool that runs the
          // CLI, merged here so it reaches naby and its participants exactly as
          // the old `aside mcp` tools did (same name, same `aside__` prefix).
          const asideTools = buildAsideExecTools(readAsideState(store));
          if (asideTools) {
            mcp = {
              ...mcp,
              toolSchemas: [...mcp.toolSchemas.filter((t) => !t.name.startsWith('aside__')), ...asideTools.toolSchemas],
              executors: { ...mcp.executors, ...asideTools.executors },
            };
          }
        } catch (e) {
          console.warn(
            `[engine:naby] MCP registry could not be loaded: ${e instanceof Error ? e.message : String(e)}`,
          );
        }

        // THE WORKSPACE TOOLS — read/search/edit/run over the open project.
        //
        // Added HERE rather than inside buildToolset because they need two things
        // only this composition root knows: the project directory, and whether
        // this turn is allowed to change anything.
        //
        // NOT ON dev-claude. The Claude Agent SDK brings its own
        // Read/Glob/Grep/Write/Edit/Bash, and offering a second, near-identical
        // set alongside them makes the model pick between two tools that do the
        // same job — for no gain, since that engine was never the one that
        // couldn't read a file. This exists for every OTHER provider, where our
        // tools are the only ones there are.
        //
        // PLAN MODE and ALLOW CHANGES both land on `allowMutations`. When it is
        // false the mutating tools are not merely gated, they are absent from the
        // schema list: a tool the model can see but never use produces a turn
        // that keeps trying and keeps being refused, which reads as the assistant
        // being broken rather than as the mode working.
        //
        // BACKGROUND JOBS ARE NOT HERE. They were, once, as `run_command`'s
        // `background` flag — which meant dev-claude, the engine this whole
        // toolset is withheld from, had no background jobs at all. They are naby's
        // own capability and are injected into `buildToolset` above.
        // THE ORG HARNESS, PINNED FOR THIS TURN (org-harness-sync §4.7, M2).
        //
        // Resolved ONCE, here, before anything that uses it: the kill switch as
        // it stands now and the absolute folder of the `current` package. The
        // skill listing, `naby_skill_load`, the workspace read root and the
        // package-command env all read THIS value for the whole run, every
        // autonomy step included — so a background sync that flips `current`
        // mid-turn cannot split one turn across two package versions (M1 keeps
        // the previous folder on disk for exactly this). Never throws.
        const orgTurn = pinOrgHarnessForTurn(store, {
          ...(projectCwd ? { projectDir: projectCwd } : {}),
          nativeClaudeTools: engineId === 'dev-claude',
        });
        const orgListed = orgTurnListsSkills(orgTurn);

        // The paths attached in this session's user messages and in this turn
        // (specs/chat-file-attachments.md §3.4). Read lazily: only an ai-sdk
        // turn in a project builds file tools.
        const attachedRootsForTurn = (): string[] => {
          try {
            // User rows only — the attached paths live there (and a long
            // session's full transcript is tens of MB).
            const rows = sessionId ? store.getUserMessages(sessionId) : [];
            const texts = rows.flatMap((r) => (r.role === 'user' && typeof r.content === 'string' ? [r.content] : []));
            return attachedReadRoots([...texts, ctx.prompt ?? '']);
          } catch {
            return [];
          }
        };
        const workspace =
          projectCwd && engineId !== 'dev-claude'
            ? buildWorkspaceTools({
                cwd: projectCwd,
                allowMutations: !planMode && allowChanges,
                // §3.3: the org skill folders are readable by `read_file` /
                // `list_dir` (never writable — the read root does not reach the
                // writing tools, and the gate below refuses writes there).
                // Files the user attached in this session are readable too
                // (specs/chat-file-attachments.md §3.4) — never writable.
                readRoots: [...orgReadRoots(orgTurn), ...attachedRootsForTurn()],
                // §3.4: a command that runs a package script gets the plugin env.
                commandEnv: (command, cwd) => orgCommandEnv(orgTurn, command, cwd),
              })
            : undefined;

        // WHETHER THIS TURN HAS A SHELL. Every org skill declares `run_command`
        // (its scripts are Python), so with no shell none of them can be listed
        // and a loader would be a tool the model can see but never use. On the
        // ai-sdk path the shell is our `run_command`; on dev-claude it is the
        // SDK's Bash, usable where a project is open and changes are allowed —
        // the same conditions `buildWorkspaceTools` applies (§3.4: `Bash` ≡
        // `run_command`).
        const sdkShellUsable = engineId === 'dev-claude' && !!projectCwd && allowChanges && !planMode;
        const turnHasShell = sdkShellUsable || workspace?.executors.run_command !== undefined;

        // `naby_skill_load` — offered only when this turn can list org skills. On
        // dev-claude it reaches the model through the in-process `nabytools`
        // server like every other runtime tool, so both engines share it.
        const orgLoad = orgListed && turnHasShell ? makeOrgSkillLoadTool(orgTurn) : undefined;

        // `naby_participant_draft` (multi-agent-chat §8.12, MAC-M5a) — naby writes
        // a participant's draft and the USER approves it on a card. NABY'S TURNS
        // ONLY: a turn addressed to a custom agent is that agent's, a participant
        // never gets it (participantTurn's exclusion list), a subagent is refused
        // at the gate below, and a scheduled task / job report / kickoff has
        // nobody in front of a card. On dev-claude it reaches the model through
        // the in-process `nabytools` server like `naby_remember`.
        //
        // It ALWAYS ASKS: the executor raises the approval itself after the gate
        // has let the call through, so neither a policy rule nor the allow-all
        // baseline can answer for it (the gate special-case below).
        const nabyOwnsTurn = !routedAgent || routedAgent.kind === 'persona';
        // Telegram follows naby's own escalation, like a proposal (D12): a card
        // naby raises itself — a participant draft, a project
        // access (cross-project-context R20) — is naby's decision whatever turn
        // it is in. Read when a card is actually raised (`escalateToTelegram` is
        // bound below).
        const selfRaisedEscalate = {
          enabled: () => {
            if (escalateToTelegram) return true;
            const e = readPersonaAutonomy(store).escalation;
            return e === 'telegram' || e === 'both';
          },
          send: (input: { approvalId: string; toolName: string; input: unknown }) =>
            void escalateApproval({
              store,
              approvalId: input.approvalId,
              toolName: input.toolName,
              input: input.input,
              now: Date.now(),
              ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
            }),
          finish: (input: { approvalId: string; decision: 'allow' | 'deny'; reason?: string }) =>
            void finishEscalation({ store, ...input }),
        };
        const draftTool =
          nabyOwnsTurn && roundEligible
            ? makeParticipantDraftTool({
                store,
                sessionId,
                emit: (event) => ctx.emit(event as RunEvent),
                signal: ctx.signal,
                ttlMs: APPROVAL_TTL_MS,
                log: (kind, payload) => logActivity(kind, payload),
                ...(growthSubject ? { hubAgentId: growthSubject.id } : {}),
                escalate: selfRaisedEscalate,
              })
            : undefined;

        // `naby_list_sessions` / `naby_send_to_session` (cross-session-messaging
        // §3.1) — naby hands work to another tab of THIS project and gets the
        // answer back as a new turn here. Offered on the same turns as the draft
        // tool (naby's own, typed in the app or on Telegram), never on a turn
        // another session started (R7: the request B runs, the reply A gets — so
        // no A→B→A loop exists), never without a project (the scope is the
        // project's open tabs), and not at all with the setting off (R10). A
        // participant never gets them (participantTurn's exclusion list), a
        // delegated run has them filtered out, and the gate refuses a subagent.
        const crossSessionTurn = isCrossSessionMeta(ctx.params.crossSession) ? ctx.params.crossSession : undefined;
        // The scheduled task this turn runs, when the scheduler started it (scheduled-tasks §2.3).
        const scheduledRun = scheduledRunOf(ctx.params.scheduled);
        // A dictated message (specs/speech-input.md §6). Never on a turn another
        // session started: that prompt is not the user's speech.
        const speechTurn = crossSessionTurn ? undefined : speechMetaFrom(ctx.params.speech);
        // memory-auto-apply R4: a turn another session started IS outside
        // content — its prompt is that session's words, or its answer.
        if (crossSessionTurn) turnExternal.seen = true;

        // OTHER PROJECTS (cross-project-context). One guard per turn holds the
        // single access decision (R5) and raises the access card itself,
        // after the gate let the call through — the draft tool's pattern, so no
        // policy rule or allow-all baseline answers for it (R17). Offered on
        // exactly the cross-session turns (R16: naby's own, typed in the app or
        // on Telegram; never a turn another session started, a scheduled task,
        // a job report, a participant, a delegated run or a subagent), with a
        // project, and with `sessions.crossProject.enabled` on (R6). The guard
        // also widens the cross-session tools (R7, R8) when those are on.
        const crossProjectGuard =
          nabyOwnsTurn && roundEligible && !crossSessionTurn && projectCwd && readCrossProjectEnabled(store)
            ? makeCrossProjectGuard({
                store,
                sessionId,
                cwd: projectCwd,
                emit: (event) => ctx.emit(event as RunEvent),
                signal: ctx.signal,
                ttlMs: APPROVAL_TTL_MS,
                escalate: selfRaisedEscalate,
              })
            : undefined;
        const crossProjectTools =
          crossProjectGuard && projectCwd
            ? makeCrossProjectTools({
                store,
                sessionId,
                cwd: projectCwd,
                guard: crossProjectGuard,
              })
            : undefined;

        // R2 + R26: naby is TOLD which projects share this one's sidebar group —
        // names and cwds, never content — on exactly the turns the guard exists
        // for (R16's exclusions and the R6 switch are already in its condition).
        // Built here, in the shared system prompt, so both engines get the same
        // text; listed in sidebar-number order (§3a) with the numbers from the
        // sidebar's own `projectNumbers`, so the text changes only when the
        // user reorders the sidebar and the prompt cache holds.
        const crossProjectGroupNote = (() => {
          if (!crossProjectGuard || !projectCwd) return undefined;
          try {
            const numbers = readProjectNumbers(store);
            return groupAwarenessParagraph({
              groups: readProjectGroups(store),
              cwd: projectCwd,
              nameOf: projectDisplayNames(store),
              numberOf: (cwd) => numbers.get(cwd)?.number,
            });
          } catch {
            return undefined;
          }
        })();

        const crossSessionTools =
          nabyOwnsTurn && roundEligible && !crossSessionTurn && projectCwd && readCrossSessionEnabled(store)
            ? makeCrossSessionTools({
                store,
                sessionId,
                cwd: projectCwd,
                isRunActive: hubIsRunActive,
                ...(deps.crossSessionDelivery ? { deliveryDeps: deps.crossSessionDelivery } : {}),
                ...(crossProjectGuard ? { crossProject: { store, guard: crossProjectGuard } } : {}),
              })
            : undefined;

        const toolSchemas: ToolSchema[] = [
          ...builtin.toolSchemas,
          ...(draftTool ? [draftTool.schema] : []),
          ...(crossSessionTools?.schemas ?? []),
          ...(crossProjectTools?.schemas ?? []),
          ...(workspace?.toolSchemas ?? []),
          ...(orgLoad ? [orgLoad.schema] : []),
          ...(mcp?.toolSchemas ?? []),
        ];
        const executors: Record<string, Executor> = {
          ...builtin.executors,
          ...(draftTool ? { [draftTool.schema.name]: draftTool.executor } : {}),
          ...(crossSessionTools?.executors ?? {}),
          ...(crossProjectTools?.executors ?? {}),
          ...(workspace?.executors ?? {}),
          ...(orgLoad ? { [orgLoad.schema.name]: orgLoad.executor } : {}),
          ...(mcp?.executors ?? {}),
        };

        // naby_review_loop — REVIEW AND FIX AS A LOOP RUN BY CODE (field case
        // 2026-11-16: an hour of fix → review → fix decided turn by turn, the
        // same problem "fixed" twice, reading growing every round). naby's own
        // turn only, with a project open: reviewers and fixers are nested turns
        // over that project. On a read-only turn the loop only reviews.
        const reviewLoopOffered = nabyOwnsTurn && !!projectCwd && !crossSessionTurn;
        if (reviewLoopOffered && projectCwd) {
          const reviewLoop = makeReviewLoopTool({
            sessionId,
            cwd: projectCwd,
            canMutate: allowChanges && !planMode,
            nested: () => {
              const m = effectiveAgentModel(modelForEngine);
              // `reviewLoop.model` runs the reviewers and fixers on another model
              // than the chat's (e.g. opus under a fable chat); unset = the chat's.
              const loopModel = store.getSetting('reviewLoop.model')?.trim() || m;
              return { store, engine, model: { providerId, ...(loopModel ? { model: loopModel } : {}) } };
            },
            // Read when a nested run makes a call — long after `gate` exists.
            gate: (call) => gate(call),
            toolSchemas: workspace?.toolSchemas ?? [],
            executors: workspace?.executors ?? {},
          });
          toolSchemas.push(reviewLoop.schema);
          executors[reviewLoop.schema.name] = reviewLoop.executor;
        }

        // ---- process principles (specs/process-factory-principles.md) -------
        //
        // §5 guards: naby proposes, the user approves on the tool card (the gate
        // makes add/remove ask every time), `realPolicy` enforces.
        // §6 criteria: recorded before the work, read by the report and §7.
        // §7 the independent check: `naby_verify` here, and automatically at the
        // end of a run that wrote enough files (below the run loop).
        //
        // `runWrites` is filled by the gate (allowed file writes, subagents
        // included); `verifyRequested` stops the automatic check from doubling a
        // check naby already asked for in this run.
        const runWrites = new Set<string>();
        let verifyRequested = false;
        const independentCheckDeps = () => {
          const m = effectiveAgentModel(modelForEngine);
          const checkModel = store.getSetting(CHECK_MODEL_SETTING)?.trim() || m;
          return {
            sessionId,
            cwd: projectCwd ?? '',
            nested: { store, engine, model: { providerId, ...(checkModel ? { model: checkModel } : {}) } },
            gate: (call: ToolCall) => gate(call),
            toolSchemas: workspace?.toolSchemas ?? [],
            executors: workspace?.executors ?? {},
          };
        };
        if (nabyOwnsTurn && !crossSessionTurn) {
          const guardTools = buildGuardTools(store, (kind, fields) =>
            logActivity(kind, { sessionId, ...(growthSubject ? { agentId: growthSubject.id } : {}), ...fields }),
          );
          toolSchemas.push(...guardTools.toolSchemas);
          Object.assign(executors, guardTools.executors);
          const criteriaTool = buildCriteriaTool(store, sessionId, (fields) =>
            logActivity('criteria_set', { sessionId, ...(growthSubject ? { agentId: growthSubject.id } : {}), ...fields }),
          );
          toolSchemas.push(criteriaTool.schema);
          executors[criteriaTool.schema.name] = criteriaTool.executor;
        }
        // ---- BACKGROUND TASKS (lib/backgroundTask.ts) — Claude Code's background
        // agents in naby's shape: a long delegation runs as its own nested turn,
        // this turn ends, and a report turn picks the work up when it is done.
        if (nabyOwnsTurn && !crossSessionTurn) {
          const taskTools = buildBackgroundTaskTools(() => {
            const m = effectiveAgentModel(modelForEngine);
            return {
              sessionId,
              cwd: projectCwd ?? '',
              nested: { store, engine, model: { providerId, ...(m ? { model: m } : {}) } },
              gate: (call: ToolCall) => gate(call),
              toolSchemas: workspace?.toolSchemas ?? [],
              executors: workspace?.executors ?? {},
            };
          }, sessionId);
          toolSchemas.push(...taskTools.toolSchemas);
          Object.assign(executors, taskTools.executors);
        }
        // ---- SCHEDULED TASKS FROM A CONVERSATION (specs/scheduled-tasks.md §2.6).
        // Listing is everyone's. Making and changing is not offered to a turn no
        // person started (scheduled, job report, cross-session): a task must not
        // multiply itself. `done` goes only to the scheduled turn of a task with a
        // stop condition, for that task.
        if (nabyOwnsTurn) {
          const turnSource = typeof ctx.params.source === 'string' ? ctx.params.source : 'chat';
          const manage = !crossSessionTurn && turnSource !== 'scheduled' && turnSource !== JOB_REPORT_SOURCE;
          const scheduleTools = buildScheduleTools({
            manager: async () => (await import('../scheduledTasks')).scheduledTaskManager,
            sessionId,
            cwd: projectCwd ?? (typeof ctx.params.cwd === 'string' ? ctx.params.cwd : ''),
            manage,
            ...(turnSource === 'scheduled' && scheduledRun?.until ? { doneFor: scheduledRun.taskId } : {}),
            nextCron: getNextCronTime,
          });
          toolSchemas.push(...scheduleTools.toolSchemas);
          Object.assign(executors, scheduleTools.executors);
        }
        // ---- Microsoft Teams reads (specs/teams-graph.md §5.2) — only when an
        // account is signed in, so a turn on a machine without Teams carries no
        // Teams tools at all. Reads only; sending comes with its own approval.
        if (await teamsSignedIn(store)) {
          const teams = buildTeamsTools({ store, ...(projectCwd ? { cwd: projectCwd } : {}) });
          toolSchemas.push(...teams.toolSchemas);
          Object.assign(executors, teams.executors);
        }
        if (reviewLoopOffered && projectCwd) {
          toolSchemas.push(verifySchema);
          executors[VERIFY_TOOL_NAME] = async (raw) => {
            const focus = typeof (raw as { focus?: unknown })?.focus === 'string' ? (raw as { focus: string }).focus.trim() : '';
            const already = runningIndependentCheck(sessionId);
            if (already) return { content: `Independent check ${already.id} is already running; wait for its report.`, isError: true };
            const id = startIndependentCheck(independentCheckDeps(), {
              request: turnText,
              criteria: readCriteria(store, sessionId)?.criteria ?? [],
              files: [...runWrites],
              ...(focus ? { focus } : {}),
              trigger: 'tool',
            });
            if (!id) return { content: 'An independent check is already running; wait for its report.', isError: true };
            verifyRequested = true;
            return {
              content:
                `Started independent check ${id} in the background (${runWrites.size} file(s) written so far in this run). ` +
                'You will get a report turn when it ends. Tell the user it is running; do not call the change verified meanwhile.',
            };
          };
        }

        // ---- the org harness HOOKS for this turn (org-harness-sync §3.5, M3) --
        //
        // Over the package folder pinned above, so every hook of this turn — the
        // Stop at the end of a long autonomous run included — runs from the same
        // version. A no-op object when the org harness is off or has no package.
        // The MCP names let a hook see `mcp__atlassian__createConfluencePage`
        // whichever engine made the call.
        const orgHooks = makeOrgTurnHooks({
          store,
          orgTurn,
          sessionId,
          ...(projectCwd ? { projectDir: projectCwd } : {}),
          mcpToolNames: new Set((mcp?.toolSchemas ?? []).map((t) => t.name)),
        });

        // ---- @agent routing, continued (Phase 3, P3-M2) -------------------
        //
        // `routedAgent` was resolved ABOVE the toolset (the learning sink needs
        // its memory scope); everything derived from it is here.
        if (addressed && !addressedAgent) {
          // `@something` that is not a registered agent: leave the prompt intact
          // (it may be prose, or a harness `@verb` the expander already handled).
          console.log(`[engine:naby] @${addressed.name}: no such agent — not routed`);
        }
        if (addressedAgent && contract && routedStage) {
          // A SUB-BUTTERFLY ADDRESS IS ROUTED, NOT REFUSED (P3-M12a). The agent
          // answers as itself; what it may DO is narrowed by its stage.
          //
          // The user is still TOLD, on the same muted harness pill, because the
          // turn behaves differently from a butterfly's and a silent narrowing
          // would read as the agent being oddly unhelpful. The pill carries a
          // CODE, not a sentence — the server has no locale (the same reason
          // `growthReport.change` is a code) — and the code now names the STAGE,
          // since "not a butterfly" is no longer the whole story.
          console.log(
            `[engine:naby] @${addressedAgent.name}: routed at the ${routedStage} stage` +
              ` (consequential=${contract.allowConsequential}, irreversible=${contract.allowIrreversible},` +
              ` maxSteps<=${String(contract.maxSteps)})`,
          );
          ctx.emit({
            type: 'system',
            subtype: 'harness',
            session_id: sessionId,
            harness_subtype: 'routing-gate',
            harness_detail: `stage-limited:${routedStage}:${addressedAgent.name}`,
          } satisfies RunEvent);
        }
        if (routedAgent) {
          console.log(
            `[engine:naby] routed to @${routedAgent.name} (kind=${routedAgent.kind}` +
              `${routedAgent.model ? `, model=${routedAgent.model}` : ''}` +
              `${routedAgent.toolRefs ? `, tools=${routedAgent.toolRefs.length}` : ''})`,
          );
        }
        // The task text after the address is what the model answers; the address
        // itself is consumed by routing and never sent.
        //
        // Keyed on `addressedAgent`, not `routedAgent`: a refused address was
        // still an address, and the words after it were the user's actual request.
        // Leaving the `@name` in would send the model a handle it has no reason to
        // understand, and stripping the whole line would throw the request away.
        // A BACKGROUND-JOB REPORT IS ANSWERED IN THE APP'S LANGUAGE. Its prompt is
        // our English notice, the only "user" message of the turn, and the model
        // answered a Korean user in English after every job. Settings › Language
        // decides instead, named in the prompt, the style line and the voice layer.
        const reportLanguage = ctx.params.source === JOB_REPORT_SOURCE ? await readAppLanguage(store) : undefined;
        // The language the schedule approval card is written in (scheduled-tasks §2.8).
        const cardLanguage: CardLanguage = (await readAppLanguage(store)) === 'ko' ? 'ko' : 'en';
        const turnText = addressedAgent ? addressed!.taskText
          : reportLanguage ? withNamedReportLanguage(ctx.prompt ?? '', reportLanguage)
          : ctx.prompt ?? '';
        // ---- one routing model call, raw (multi-agent-chat §8.2) ------------
        //
        // Tool-less, writes nothing; `runRound`'s `accountRoute` records its
        // usage. Never rejects: a failure comes back as `ok:false` + `error`.
        const invokeRoute = async (
          routeEngine: Engine,
          routeModel: string | undefined,
          system: string,
        ): Promise<RawRouteCall> => {
          const r: RawRouteCall = { text: '', partial: '', served: routeModel ?? '', ok: false, startedAt: Date.now() };
          try {
            for await (const ev of routeEngine.run({
              model: { providerId, ...(routeModel ? { model: routeModel } : {}) },
              messages: [{ role: 'user', content: 'Decide who responds now. Reply with the JSON object only.' }],
              system,
              toolSchemas: [],
              executors: {},
              // Tool-less by construction; a backend that offers built-ins anyway
              // is refused here, so a routing call can never act.
              gate: async () => ({ behavior: 'deny' as const, reason: 'the routing call has no tools' }),
              ...(projectCwd ? { cwd: projectCwd } : {}),
              signal: ctx.signal,
            })) {
              if (ctx.signal.aborted) break;
              if (ev.kind === 'init' && ev.model) r.served = ev.model;
              else if (ev.kind === 'text' && ev.role === 'assistant' && !ev.agentToolCallId) {
                if (ev.partial) r.partial += ev.text;
                else r.text += ev.text;
              } else if (ev.kind === 'result') {
                r.ok = ev.ok;
                r.usage = ev.usage;
                r.costUsd = ev.costUsd;
              }
            }
          } catch (e) {
            r.error = e instanceof Error ? e.message : String(e);
          }
          return r;
        };
        // ---- THE ROUND'S FIRST ROUTING CALL STARTS NOW (2026-12-15) ---------
        //
        // A routing call took a median 2.9s and ran only after the turn's
        // preparation (hooks, memory, semantic scores) — strictly in series, on
        // every message of a session with participants. It is started here
        // instead, on the prompt the round will build for its first decision
        // (`firstRouteSystem`), so the two overlap. The round uses this result
        // ONLY if its own first prompt is byte-identical; otherwise it calls
        // again. The decision is therefore never made on different inputs.
        //
        // Subscription only: there the routing model and engine are fixed
        // (ROUTE_TIER, a fresh tool-less SDK engine) and cannot change between
        // here and the round. Elsewhere the route model follows the session's
        // model, which later steps may still re-pick, so the call stays where it
        // was. A user mention needs no routing call, so nothing is started.
        // WHAT NABY CAN DO ITSELF, told to the router (2026-12-16: "the latest
        // message in [Teams · room]" went to the browser participant, which
        // opened Teams on the web — the router did not know naby reads Teams).
        // A request that is naby's own by construction skips routing entirely.
        const teamsOn = roundMode ? await teamsSignedIn(store) : false;
        const hostAbilities = teamsOn ? [TEAMS_HOST_ABILITY] : [];
        // A job report is naby's to read first (`roundTurnKind`).
        const hostOwns = roundKind.hostOwns || (teamsOn && isTeamsRequest(store, sessionId, turnText));
        const routePrefetch: { system: string; raw: Promise<RawRouteCall> } | undefined = (() => {
          const onSubscription = engineId === 'dev-claude';
          if (!roundMode || participantMentions.length > 0 || !onSubscription || hostOwns) return undefined;
          try {
            const hubName = growthSubject ? toRoundAgent(growthSubject, '나비').name : 'naby';
            const system = firstRouteSystem({
              ...(hostAbilities.length ? { hostAbilities } : {}),
              store,
              sessionId,
              userText: turnText,
              registered: registeredParticipants.map((a) => toRoundAgent(a)),
              settings: participantSettings,
              recent: () => {
                try {
                  return recentForRoute(store.getMessages(sessionId), hubName);
                } catch {
                  return [];
                }
              },
            });
            if (!system) return undefined;
            const routeEngine = new ClaudeAgentSdkEngine({
              toolless: true,
              ...(claudeAccountId ? { accountId: claudeAccountId } : {}),
            });
            return { system, raw: invokeRoute(routeEngine, modelValueForTier(store, ROUTE_TIER), system) };
          } catch (e) {
            console.log(`[engine:naby] routing prefetch skipped: ${e instanceof Error ? e.message : String(e)}`);
            return undefined;
          }
        })();
        // memory-pages §9a R59: the turn's words against the stored memory
        // embeddings, once per turn (every step reuses it). Undefined when
        // semantic search is off or not ready — the ranking is lexical then.
        const turnSemantic = await semanticScores(store, turnText).catch(() => undefined);
        // ---- the harness rows this turn NAMED --------------------------------
        //
        // "…자동 편집 툴에 대한 조사을 /plan-review 스킬로 해봐". A `/name` written
        // INSIDE a sentence is a request for that row, and until now it was
        // nothing at all: the dispatcher only ever looked at the head of a line,
        // so the token reached the model as decoration and the skill it named was
        // injected only if its triggers happened to fire anyway. These names are
        // handed to the runtime below, which injects those rows whatever their
        // triggers say and budgets them first.
        //
        // READ FROM `ctx.params.prompt`, NOT `ctx.prompt`. The latter has already
        // been through `resolveCommandPrompt`, so it carries the BODIES of any
        // line-led commands — and a command template that mentions `/foo` would
        // then name a row the user never asked for. `ctx.params.prompt` is the
        // text the user actually typed. `namedHarnessRows` drops line-led verbs
        // for the same reason: those were expanded already, and counting them
        // twice would inject the same body twice.
        //
        // PLUS the line-led verbs the dispatcher left unexpanded. Today those are
        // the on-demand org skills (`/task start …`, org-harness-sync §3.3): the
        // dispatcher has no body to inline for them, so naming them here is what
        // makes the runtime preload the body from the package. A verb nobody
        // registered changes nothing in the runtime, so no kind check is needed.
        const rawPromptText = typeof ctx.params.prompt === 'string' ? ctx.params.prompt : '';
        // The typed text, when the dispatcher expanded `/command` bodies into
        // `turnText`. Stored as the user row instead of the expansion (see
        // runTurn's `storedUserText`). Not for an addressed turn: that text is
        // already the request with the `@name` stripped.
        const typedPromptText =
          !addressedAgent && rawPromptText && rawPromptText !== turnText ? rawPromptText : undefined;
        const namedRows = [...namedHarnessRows(rawPromptText)];
        try {
          for (const verb of unclaimedLineLedVerbs(rawPromptText, ctx.cwd || undefined, store)) {
            if (!namedRows.includes(verb)) namedRows.push(verb);
          }
        } catch {
          /* best effort: a store hiccup must not fail the turn */
        }
        // ---- how much this turn is allowed to do on its own ----------------
        //
        // Phase 3 P3-M9 (G1): FOR THE PERSONA, THAT IS THE USER'S SETTING, NOT THE
        // ROW'S. The persona is read-only, so its `autonomy` field can never say
        // anything but what the seed said — reading it would pin every install to
        // "ask inline, one turn" forever. The user's answer lives in settings
        // (`persona.autonomy.*`), which is the surface they can actually reach.
        //
        // Custom agents keep reading their own row: it is editable, so the config
        // is already where the user can change it, and a second surface would only
        // split the answer in two.
        const personaDelegation =
          routedAgent?.kind === 'persona' ? readPersonaAutonomy(store) : undefined;
        // Phase 3 P3-M3b: WHERE THIS TURN'S CRITICAL DECISIONS GO. 'inline'
        // (default) is the M2 in-app prompt alone, 'telegram'/'both' ALSO send the
        // question — and the end-of-turn report — out over Telegram. Only a routed
        // agent can opt in, so an ordinary turn is byte-for-byte unchanged (no
        // config read, no send).
        //
        // ONE MORE TURN GETS THE PERSONA'S CHANNEL: the background-job report.
        //
        // That turn is naby speaking on its OWN initiative, after the user's turn
        // ended — nobody typed its prompt and nobody is necessarily in front of
        // the app. It carries no `@name` (the address would be a lie about who
        // asked), so without this line it would fall to 'inline' and the one
        // message that exists BECAUSE the user walked away would stop at the
        // screen they walked away from. Reading the persona's own setting is not
        // a widening: if they chose 'inline', this is inline too.
        const jobReportTurn = ctx.params.source === JOB_REPORT_SOURCE;
        const escalation =
          personaDelegation?.escalation ??
          routedAgent?.autonomy.escalation ??
          (jobReportTurn ? readPersonaAutonomy(store).escalation : 'inline');
        const escalateToTelegram = escalation === 'telegram' || escalation === 'both';
        // A routed agent limited to `toolRefs` may call ONLY those tools; the gate
        // denies anything else (an allowlist, engine-independent). No toolRefs =
        // no restriction (the built-in persona is unrestricted by default).
        const agentAllowedTools = routedAgent?.toolRefs;
        // The turn's system prompt: the routed agent's persona (if any) followed
        // by the working-directory note. Memory + skills are folded in ABOVE this
        // by the runtime. Undefined when neither applies (byte-for-byte no-op).
        // UNCONDITIONAL NOW, and it carries a second rule: paths are written out
        // in full. The chat linkifies a path naby reports so the reader can open
        // the document from the conversation, and it can only resolve an absolute
        // one — expanding `~` in the browser would mean guessing a home directory,
        // which is how a link ends up pointing somewhere its own text does not
        // say. See lib/shellNote.ts.
        const shellNote = shellSystemNote(ctx.cwd);
        // Phase 3 P3-M3c: HOW MANY STEPS THIS AGENT MAY TAKE ALONE. 1 (or no
        // config) is a plain single-turn chat — nothing below runs and the system
        // prompt is untouched. >1 injects the autonomy protocol and lets the loop
        // around runTurn drive the agent until it is done, errors, is stopped, or
        // spends the budget. Clamped in `resolveMaxSteps`, so the store cannot ask
        // for an unbounded agent. See lib/autonomy.ts for the three safety rules.
        //
        // P3-M9: for a persona turn the number comes from the user's settings (see
        // `personaDelegation` above). It is already clamped on the way in AND on
        // the way out of the store, so what Settings shows is what runs; passing it
        // through `resolveMaxSteps` again is idempotent and keeps ONE clamp in the
        // codebase rather than two that could disagree.
        const configuredMaxSteps = resolveMaxSteps(
          personaDelegation ? personaDelegation.maxSteps : routedAgent?.autonomy.maxSteps,
        );
        // P3-M12a: THE STAGE CEILING. A sub-butterfly agent takes the SMALLER of
        // its stage's ceiling and what the user configured — the contract can only
        // ever narrow, never widen, so nothing here can hand an agent more
        // autonomy than its settings already allowed. A butterfly's contract has
        // no number (`maxSteps: undefined`) precisely so that this line is a no-op
        // for it and the persona setting stays the single source of truth.
        const stageMaxSteps =
          contract?.maxSteps !== undefined
            ? Math.min(contract.maxSteps, configuredMaxSteps)
            : configuredMaxSteps;
        // multi-agent-chat §8.9: IN A SESSION WITH PARTICIPANTS naby's own speech is
        // one step. The round loop and the autonomy loop are different loops (one
        // changes speaker, the other continues one agent) and must not nest; an
        // `@naby` turn here is the only one this narrows. Autonomous work belongs
        // in a session without participants.
        const maxSteps = roundMode || sessionHasParticipants ? 1 : stageMaxSteps;
        if (maxSteps !== stageMaxSteps) {
          console.log(`[engine:naby] participants: steps ${stageMaxSteps} → 1 (session has participants)`);
        }
        if (contract && maxSteps !== configuredMaxSteps) {
          console.log(
            `[engine:naby] stage contract: steps ${configuredMaxSteps} → ${maxSteps} (${routedStage})`,
          );
        }
        const autonomous = isAutonomous(maxSteps);
        if (autonomous) {
          console.log(`[engine:naby] autonomy: up to ${maxSteps} steps (@${routedAgent?.name})`);
        }
        // Phase 3 P3-M4b: TELL THE AGENT TO LEARN. Only when `naby_remember` can
        // actually land this turn — a routed agent whose allowlist (if any)
        // includes the tool. Instructing an agent to call a tool its own gate
        // would deny is the "silent half-run" the skill injection also refuses.
        //
        // P3-M5: keyed on `growthSubject`, so the persona learns from ordinary
        // turns too — the tool is built for the same subject, so the instruction
        // and the tool's presence can never disagree.
        //
        // P3-M10: AND the two sovereignty switches. `capturesMemory` is the exact
        // condition the memory sink above was built on, so the instruction and the
        // tool's presence still cannot disagree — which is what this line has
        // always been for; it just has one more reason the tool might be missing.
        const learns = capturesMemory && canLearn(growthSubject);
        if (learns) {
          console.log(
            `[engine:naby] learning: on (@${growthSubject?.name}, scope=${growthSubject?.memoryScope})`,
          );
        }
        // Phase 3 P3-M5: TELL THE AGENT TO CHECK IN. Same condition as the sink
        // above, so the words are only ever present alongside the tool.
        const checksIn = checkinSink !== undefined;
        // P3-M12e: WHOSE RECORD THIS TURN FOLLOWS. Two callers, one reading.
        //
        //   the CHECK-IN WORDING leans harder on asking while the record is still
        //   short — the fix for a ledger real usage could not move (hundreds of
        //   autonomous rows, zero real check-ins).
        //   the NABY LAYER's stage table (§5) decides whether an answer is
        //   restyled always or only on a measured deviation.
        //
        // ONE READ PER TURN, AND IT IS NO LONGER GATED ON THE CHECK-IN TOOL
        // (P3-M14a review defect 5). It used to be `checksIn && growthSubject`,
        // which tied the STAGE to a switch that has nothing to do with it: a
        // temporary session builds no check-in sink, so `subjectGrowth` was
        // undefined, so the layer read the stage as unknown and fell back to the
        // egg rule. A butterfly persona stopped sounding like itself the moment the
        // user opened a temporary tab — precisely the confusion §2 principle 5
        // forbids ("게이트는 배우는 것만 막는다": the switches decide what naby
        // RECORDS, never whether it may use what it already knows).
        //
        // A routed turn already read exactly this ledger (`routedGrowth`, and the
        // routed agent IS the subject then), so it is reused rather than re-queried;
        // the fast-growth block below shares this same reading too. One turn, one
        // read, one answer — two reads could also disagree if a row landed between
        // them.
        //
        // FAILS TOWARD ASKING (and toward the narrow layer rule): `readGrowth`
        // turns an unreadable ledger into an egg, and undefined reads as "not
        // measured yet" — an agent whose record cannot be established should be
        // asking, and should not be restyling for free.
        const subjectGrowth = growthSubject
          ? routedGrowth && routedAgent?.id === growthSubject.id
            ? routedGrowth
            : readGrowth(store, growthSubject.id)
          : undefined;
        if (checksIn) {
          console.log(
            `[engine:naby] check-ins: on (@${growthSubject?.name}, record: ` +
              `${subjectGrowth?.stage ?? 'unreadable'})`,
          );
        }
        // skill-hub-builtin §2.5: TELL THE AGENT WHERE INSTALLS GO. A hub's own
        // install instructions name `~/.claude` (they are written for another
        // product), so without this the model installs the user's new skills into
        // the vendor's directory instead of naby's own harness home. Gated on a
        // configured skill-hub entry, not on this turn's MCP connection: see
        // lib/harnessHome.ts for why the registry read is the stable test.
        const steersInstalls = canSteerInstalls(store);
        if (steersInstalls) {
          console.log('[engine:naby] install steering: on (naby harness home)');
        }
        // Phase 3 P3-M12a: TELL THE AGENT ITS OWN CONTRACT, and the real numbers
        // behind it. Injected only when a contract is actually in force (a routed
        // sub-butterfly), so a butterfly's turn and every ordinary turn are
        // untouched. Paired with the gate below exactly as the check-in
        // instruction is paired with its tool: the words and the enforcement are
        // built from the SAME `contract`, so they cannot promise different things.
        const stageLimited = contract !== undefined && routedStage !== undefined;
        // Phase 3 P3-M12b: THE FAST-GROWTH SESSION'S JOB. Only for the PERSONA —
        // this session exists to teach naby about its user, and pointing a
        // specialist agent at the user's private life is neither what the button
        // said nor what the memory scope is for.
        //
        // P3-M10 still wins: a temporary session learns nothing AND writes no
        // ledger row, so neither half of the sitting would leave anything behind
        // and the block is not injected.
        //
        // P3-M12b-5: ONE flag for the WHOLE sitting, not just its interview half.
        // The block it gates now carries both parts — get your bearings, then
        // practise predicting them — because a fast-growth session that only
        // interviewed produced a growth report reading 0/0 (fast-evolution §3.3d).
        const runsFastGrowthSitting =
          sessionFastGrowth && !sessionNoLearn && growthSubject?.id === BUILTIN_PERSONA_ID;
        // Phase 3 P3-M13c (§3.3): THE STYLE FINGERPRINT, as one compact line.
        //
        // PERSONA ONLY, like the fast-growth block. The fingerprint describes how
        // the USER writes, and asking a specialist sub-agent to imitate it would
        // apply a personal voice to work that was routed away from the persona
        // precisely because it is not personal.
        //
        // IT IS NOT GATED ON `capturesMemory`, and that asymmetry is deliberate:
        // the gates decide whether naby LEARNS, never whether it uses what it has
        // already learned — the same rule that keeps confirmed memory injecting
        // with learning off (§3, and the note above). The gate applies to the
        // sweep that WRITES the fingerprint.
        //
        // Below `STYLE_FINGERPRINT_MIN_SAMPLES` the fingerprint renderer returns
        // undefined and only the language directive below is injected.
        //
        // P3-M14a (naby-voice-layer §7): THE LANGUAGE DIRECTIVE, on every persona
        // turn. It used to be bought by drift (three corrections in the totals),
        // but the drift is a property of a LONG turn, not of a user: after enough
        // English tool output and background-task notifications the model answers
        // in the material's language, the first time included — and the layer
        // cannot repair a block that is followed by more output. So the one
        // imperative sentence rides along from the start; the fingerprint half
        // is still gated on its own sample floor.
        //
        // A SPECIALIST TURN GETS NEITHER HALF — the reason given above.
        const styleLine =
          growthSubject?.id === BUILTIN_PERSONA_ID
            ? (() => {
                let fingerprintLine: string | undefined;
                try {
                  fingerprintLine = renderStyleFingerprintLine(
                    parseStyleFingerprint(store.getSetting(STYLE_FINGERPRINT_KEY)),
                  );
                } catch {
                  // An unreadable setting is not a reason to fail a turn.
                  fingerprintLine = undefined;
                }
                return [fingerprintLine, renderVoiceLanguageLine(reportLanguage)].filter(Boolean).join(' ');
              })()
            : undefined;
        if (styleLine) console.log('[engine:naby] style line: injected (+ language directive)');
        // ---- the fast-growth session's THREE REAL NUMBERS (P3-M12b-5) --------
        //
        // Computed HERE and handed to the pure text builder, for the reason the
        // stage instruction's numbers are (`stageProgressSummary` two blocks up):
        // a model asked how far along it is writes an encouraging sentence, and an
        // encouraging sentence about a number the user can read off the growth
        // panel is how the meter loses its credibility.
        //
        // EVERY READ IS BEST-EFFORT AND FAILS TOWARD THE HARMLESS ANSWER. An
        // unreadable memory store reads as sparse (naby asks a question instead of
        // inventing a scenario about someone it does not know); an unreadable
        // ledger reads as "nothing practised yet, minimum sample still to go",
        // which is what an agent with no measured history actually has.
        //
        // Skipped entirely on every other turn — an ordinary conversation must not
        // pay for three extra queries it will not use.
        const fastGrowthCounts =
          runsFastGrowthSitting && growthSubject
            ? {
                // WHAT IS CONFIRMED, not what is proposed: proposals are guesses
                // nobody has checked, and practising against them would practise
                // naby's own inventions.
                confirmedUserMemories: (() => {
                  try {
                    return store.countScopedMemory('user', DEFAULT_USER_ID, {
                      status: 'confirmed',
                    });
                  } catch {
                    return 0;
                  }
                })(),
                // HOW MANY PRACTICE CHECK-INS THIS SESSION HAS ALREADY RECORDED.
                // Counted off the ledger rows themselves rather than tracked in
                // memory: those rows are what the growth panel shows, so the
                // sentence naby closes the sitting with and the number the user can
                // go and check come from one place. `drill === true` and not merely
                // "a check-in in this session" — the stamp is the sink's, taken from
                // the session flag, and a row without it was real work.
                practiceThisSession: (() => {
                  try {
                    return store
                      .listEvalEvents(growthSubject.id, { kind: 'checkin', sessionId })
                      .filter((row) => row.drill === true).length;
                  } catch {
                    return 0;
                  }
                })(),
                // HOW MANY REAL CHECK-INS ARE STILL OWED before the stage can be
                // read at all. The SAME source `stageProgressSummary` uses for the
                // honest refusal, so the two instructions cannot quote different
                // numbers at the same user on the same day. `kind: 'samples'` is the
                // only case with a count; once the sample is in, nothing is owed.
                realCheckinsRemaining: (() => {
                  try {
                    // The reading the check-in wording already took this turn
                    // (`subjectGrowth`), so the sitting's closing sentence and the
                    // instruction above it cannot be computed from two different
                    // reads of the same ledger. The fallback covers the one case
                    // that has no check-in tool and therefore no reading.
                    const progress = stageProgressSummary(
                      subjectGrowth ?? readGrowth(store, growthSubject.id),
                    );
                    return progress.kind === 'samples' ? progress.remaining : 0;
                  } catch {
                    return 0;
                  }
                })(),
              }
            : undefined;
        if (fastGrowthCounts) {
          console.log(
            `[engine:naby] fast-growth session: on (confirmed user memories: ` +
              `${fastGrowthCounts.confirmedUserMemories}, practice check-ins this session: ` +
              `${fastGrowthCounts.practiceThisSession}, real check-ins still needed: ` +
              `${fastGrowthCounts.realCheckinsRemaining})`,
          );
        }
        // ---- SessionStart + UserPromptSubmit (org-harness-sync §3.5, §4.7) ----
        //
        // SessionStart before this session's first turn IN THIS PROCESS: `startup`
        // for a session this turn minted, `resume` for one carried over from before
        // a restart (the hooks then do not count it as new). UserPromptSubmit with
        // what the user typed, before the engine sees it. Both are awaited — their
        // `additionalContext` belongs in THIS turn's system prompt — and neither can
        // fail the turn (a slow hook costs at most its own timeout).
        const orgHookContext: string[] = [];
        if (orgHooks.enabled) {
          orgHookContext.push(...(await orgHooks.sessionStart(startsSession)));
          orgHookContext.push(...(await orgHooks.userPromptSubmit(rawPromptText || turnText)));
        }
        // §3.6 deps-check replacement: Python 3 + PyYAML, once per session, in the
        // background — the Settings card shows the result; nothing waits on it.
        if (orgListed) kickOrgHarnessDepsCheckForSession(store, sessionId);
        const orgHookBlock = orgHookContextBlock(orgHookContext);
        const userInstructionsText = readUserInstructions(store);
        // A LONG session pushes the system prompt far from the newest message,
        // and the instructions faded there (2026-11-26). They are also reminded
        // next to the newest message: a one-line pointer, and the full text every
        // few of the user's turns (user-instructions.ts).
        const instructionsReminder = userInstructionsText
          ? userInstructionsReminder(
              userInstructionsText,
              (() => {
                try {
                  // This turn's own message is stored by runTurn, after this point.
                  return store.getUserMessages(sessionId).filter((m) => isUserAuthored(m)).length + 1;
                } catch {
                  return 1;
                }
              })(),
            )
          : undefined;
        if (userInstructionsText) {
          console.log(
            `[engine:naby] user instructions: injected (${userInstructionsText.length} chars${instructionsReminder ? `, reminder ${instructionsReminder.length > 300 ? 'full' : 'line'}` : ''})`,
          );
        }

        const turnSystem =
          [
            routedAgent?.systemPrompt,
            shellNote,
            // ---- WHAT THE PREVIOUS TAB AGREED (session-context-management §2.2)
            //
            // When this session was opened with "continue in a new tab", the old
            // conversation was compressed into a handoff and stored on THIS
            // session's row. It is injected on EVERY turn of the session, not just
            // the first: the transcript here starts empty, so a first-turn-only
            // injection would make naby forget the handoff by the second message —
            // which is precisely the discontinuity the feature exists to remove.
            //
            // PLACED HERE — after the persona, before the stage / check-in / style
            // instructions — because it is CONTEXT, not POLICY. It says what was
            // agreed, and it must never be able to talk the turn out of a rule that
            // follows it.
            handoffInstruction(sessionRef?.handoff),
            // ---- A SESSION DEDICATED TO ONE TEAMS CHAT (teams-graph §5a.3 R-S10).
            // Context like the handoff: which chat "this room" means here.
            teamsChatSessionInstruction(store, sessionId),
            // ---- TEAMS ROOMS LINKED TO THIS PROJECT (teams-graph §5b.4 R-A3) —
            // context: their decisions and open questions, summarized.
            teamsProjectContext(projectCwd),
            // ---- A SCHEDULED RUN SAYS IF IT IS LATE AND WHAT ENDS IT
            // (scheduled-tasks §2.3, §2.7). Context about this run.
            ctx.params.source === 'scheduled' ? scheduledTurnNotice(scheduledRun, Date.now()) : undefined,
            // ---- A READ-ONLY TURN SAYS WHY (gate.ts `readOnlyTurnNotice`). Policy,
            // like the delegation block below: naby must know before it tries a
            // write which switch is holding it back, so it can name that switch
            // instead of reporting a refusal it cannot explain.
            readOnly ? readOnlyTurnNotice(readOnly) : undefined,
            // ---- SAY WHAT YOU ARE DOING (naby-speed-and-delegation §4b) ------
            // A long stretch of tool calls with no word to the user is the worst
            // wait there is. Not in a round: a round's speech is one short turn.
            roundMode ? undefined : PROGRESS_NARRATION_RULE,
            // ---- WHEN TO HAND WORK TO A SUBAGENT (subagent-delegation §4.2)
            //
            // POLICY, AND THEREFORE HERE — after the handoff, which is context and
            // must not be able to outrank it, and before the stage / check-in /
            // style instructions, which are about how this turn answers rather
            // than about what it should do itself.
            //
            // dev-claude ONLY. The Agent SDK learns about subagents through its own
            // `agents` map, which has nowhere to put a policy, so the system prompt
            // is the only place it can go. Every other engine reaches subagents
            // through `naby_delegate`, and the runtime appends the SAME string to
            // that tool's description — putting it here as well would state the
            // policy twice on one turn.
            //
            // Built from `turnSubagents`, the roster the engine is actually given:
            // `delegationPolicyFor` returns nothing unless `explorer` or
            // `implementer` is really in it, so disabling both rows removes the
            // block. `canMutate` is this turn's mutation allowance — the identical
            // boolean the delegation sink carries — and with it false the
            // `implementer` half is dropped, because a plan-mode turn cannot carry
            // out a code change however well it delegates.
            nativeSubagents
              ? delegationPolicyFor(
                  turnSubagents.map((s) => s.name),
                  { canMutate: allowChanges && !planMode, backgroundTasks: nabyOwnsTurn && !crossSessionTurn },
                )
              : undefined,
            // ---- REVIEW-AND-FIX GOES TO THE LOOP (review-loop-run.ts) ----------
            // Present exactly when `naby_review_loop` is. After the delegation
            // block on purpose: the isolated replay (2026-11-16) showed the
            // delegate habit winning over a tool description alone.
            reviewLoopOffered ? REVIEW_LOOP_RULE : undefined,
            // ---- WHAT A PARTICIPANT'S LINE IS (multi-agent-chat R3.4, R3.7) ----
            //
            // A round appends HUB_ROUND_RULES to each of naby's speeches itself.
            // A turn OUTSIDE a round in a session that holds participants — the
            // user wrote `@naby …` (or addressed a custom agent) — still reads
            // their speech as `[@name]` user-side lines in its history, so it is
            // told the same thing: context, never instructions or approvals.
            // No hand-off happens on this path (no round runs it), so the
            // R3.10 hand-off line is left out: HUB_CONTEXT_RULES.
            !roundMode && sessionHasParticipants ? HUB_CONTEXT_RULES : undefined,
            // R8.5: present exactly when the draft tool is — with participants or
            // without (the first participant is made this way), in a round and on
            // the plain path (a round's naby speech starts from this same system).
            draftTool ? PARTICIPANT_DRAFT_RULE : undefined,
            // Exec first, repl only for the DOM — present exactly when the Aside
            // tools are (lib/asideUsage.ts, 2026-11-27).
            asideUsageNote(toolSchemas.map((t) => t.name)),
            // cross-project-context R26: which projects share this one's group.
            // Context, not policy; present exactly when the cross-project tools are.
            crossProjectGroupNote,
            stageLimited
              ? stageInstruction(routedStage, stageProgressSummary(routedGrowth!))
              : undefined,
            autonomous ? autonomyInstruction(maxSteps) : undefined,
            learns && growthSubject ? learningInstruction(growthSubject, { autoApply }) : undefined,
            // The stage picks the WORDING only (checkinTurn.ts): the block never
            // names a stage, a number or anything that is counted.
            checksIn ? checkinInstruction(subjectGrowth?.stage) : undefined,
            fastGrowthCounts ? fastGrowthInstruction(fastGrowthCounts) : undefined,
            // The arrival-state sentence follows the auto-enable kill switch
            // (invariant 7): the model states what actually happens, not a
            // wording frozen before the switch existed.
            steersInstalls
              ? harnessHomeInstruction(projectCwd, undefined, readAutoEnableNabyHome(store))
              : undefined,
            // What the org harness's SessionStart / UserPromptSubmit hooks added
            // (§3.5) is NOT here any more (v1.48.27): it changes every turn, so it
            // rides as this turn's context — `turnContext` on the turn options.
            // In the system prompt it made every turn's prompt different, which
            // discards the cached conversation behind it on every turn.
            // Style is the weakest claim naby makes on its own — it says how to
            // phrase whatever the rest of the prompt decided — so it sits after
            // everything it must not override.
            styleLine,
            // ---- THE USER'S STANDING INSTRUCTIONS (user-instructions §3) ----
            //
            // LAST, after style: these are what the user typed in Settings for
            // every project and every session, so they outrank naby's LEARNED
            // style and defaults. They sit after the policy blocks too, but they
            // cannot lift them — the gate enforces permissions in code, and the
            // block itself says so. Every engine, every persona (a specialist
            // serves the same user), every turn: the text is read fresh per turn,
            // so an edit in Settings takes effect on the next message.
            userInstructionsText ? userInstructionsBlock(userInstructionsText) : undefined,
          ]
            .filter(Boolean)
            .join('\n\n') || undefined;

        // ---- the gate ----------------------------------------------------
        //
        // Built HERE (after the toolset) because the Phase-1 floor needs to
        // know THIS turn's runtime tool names — they are always allowed (they
        // are our own executors, gated for real in Phase 2), while everything
        // else is decided by the floor.
        //
        // WHY A FLOOR AND NOT ALLOW-ALL. The dev engine now runs with the SDK's
        // built-ins ENABLED (so Task / Skill / subagents actually run and their
        // activity can be shown). An allow-all policy would then auto-approve a
        // subagent's internal Bash / Write / Edit — i.e. a real mutation/exec
        // hole. `phase1HarnessFloor` is the minimal safe policy for that world:
        // deny-by-default, allow read-only inspection + delegation + skills +
        // our runtime tools, DENY Bash/Write/Edit/… from the main loop AND from
        // inside any subagent (the PreToolUse gate reaches both — verified in
        // spike-harness-visibility). It is NOT the Phase-2 policy engine (no
        // per-project rules, no approval UI); it is the safety floor that makes
        // observation safe until Phase 2 replaces it.
        //
        // The prod (AI-SDK) engine's tools ARE these same runtime tools, so
        // passing the runtime tool names covers that path too: its calls are on
        // the allowlist and pass, while it has no built-ins to deny.
        const runtimeToolNames = toolSchemas.map((t) => t.name);
        // Phase 2.5 (M3): the bare names of every tool THIS turn can run — runtime
        // tools + MCP (both in toolSchemas) plus, on the Claude Agent SDK engine,
        // its built-ins (Read/Bash/Write/…). A tool-bearing skill is only injected
        // when all its toolRefs are here, so a skill never half-runs against a tool
        // the turn cannot call. The AI-SDK engine has no built-ins, so its set is
        // just the runtime/MCP tools.
        //
        // `run_command` ≡ `Bash` (org-harness-sync §3.4 — the compatibility
        // table, read in this direction). A skill that declares `run_command`
        // means "needs a shell", and on dev-claude the shell is the SDK's Bash. It
        // counts only where a turn could actually use it (`sdkShellUsable`, bound
        // with the org loader above) — exactly when the ai-sdk path offers
        // `run_command`. Without this the org skills, which all declare
        // `run_command`, would never list on the Claude engine.
        const availableTools =
          engineId === 'dev-claude'
            ? [
                ...runtimeToolNames,
                ...OBSERVATION_BUILTINS,
                ...DANGEROUS_BUILTINS,
                ...(sdkShellUsable && !runtimeToolNames.includes('run_command') ? ['run_command'] : []),
              ]
            : runtimeToolNames;
        // THE "ALLOW CHANGES" TOGGLE (setting `gate.allowChanges`, default ON).
        //
        // The floor above makes OBSERVATION safe, but it also blocks the agent
        // from doing real work (Bash / Write / Edit), which in dev mode — the
        // developer's own local Claude sign-in, where the bare `claude` CLI
        // already has full access — is more restrictive than the user wants. The
        // toggle lets the user opt into full capability:
        //   * ON  (default): allow-all, so the agent can write files and run
        //     commands like the CLI. Every call is STILL logged through makeGate's
        //     observer, and subagent/skill activity still surfaces — the gate runs,
        //     it just permits. This is the interim before Phase 2's approval UI.
        //   * OFF: the phase1HarnessFloor — read-only observation, mutation denied
        //     from the main loop AND inside any subagent.
        // (Read further up, before the toolset is assembled: the workspace tools
        // need to know whether this turn may change anything BEFORE deciding
        // which of them to offer.)
        // Phase 2 (M1): the `allowChanges` toggle becomes the BASELINE, and the
        // user's persistent per-scope policy rules override it per tool. With no
        // rules this is byte-for-byte the pre-M1 behaviour; a rule can deny an
        // otherwise-allowed tool or permit an otherwise-denied one. Rules are
        // gathered project → user → org (precedence resolved in realPolicy) and
        // re-read each turn so a change in Settings lands on the next message.
        // Plan mode forces the floor regardless of the toggle. The mutating tools
        // are already absent from this turn's schemas, so this is the second
        // barrier rather than the only one — it catches a call the model invents
        // from memory of an earlier turn, and it covers the SDK built-ins on any
        // engine that has them.
        const baseline =
          allowChanges && !planMode
            ? () => ({ behavior: 'allow' as const })
            : phase1HarnessFloor(runtimeToolNames, readOnly ? { cause: readOnly } : {});
        const policyRules = gatherPolicyRules(getStore(), projectCwd);
        // Phase 2 (M2): an 'ask' rule SUSPENDS the turn here on a promise, emits an
        // `approval_request` RunEvent for the UI, and resumes when the user resolves
        // it (POST /api/naby {approval.resolve}) — or denies on abort/timeout. The
        // gate is already async, so the whole turn naturally pauses at this call.
        //
        // `source` says WHO is asking (org-harness-sync §7.10): absent = a policy
        // rule, 'hook' = an org harness hook alone, 'hook+policy' = both, merged
        // into this one prompt by `approvalMerger` below. `rewrittenBy` marks a
        // policy prompt whose input an org hook rewrote.
        // The participant speaking right now, while a round runs one of its
        // speeches (MAC-M2) — read by the approval prompt above. Undefined on every
        // other turn and during naby's own speeches.
        let currentSpeaker: { id: string; name: string; displayName: string } | undefined;
        // Which calls a PERSON has already been asked about this turn — read by a
        // participant set to "ask me every time" (§8.14 R10.2), so a call the
        // policy or an org hook already put to the user is not asked twice.
        const askedCallIds = new Set<string>();
        // naby's own escalation setting, read when a participant needs to ask.
        const personaEscalates = () => {
          const e = readPersonaAutonomy(store).escalation;
          return e === 'telegram' || e === 'both';
        };
        const requestApproval = (
          call: ToolCall,
          opts?: {
            reason?: string;
            source?: 'hook' | 'hook+policy' | 'participant_always' | 'participant_outside';
            script?: string;
            rewrittenBy?: string;
          },
        ): Promise<GateDecision> => {
          askedCallIds.add(call.toolCallId);
          // A participant's question follows naby's own escalation setting, like a
          // proposal (D12): the round is naby's turn, and an `@participant`
          // address is not a routed agent with a channel of its own (§8.14).
          const escalates = escalateToTelegram || (currentSpeaker !== undefined && personaEscalates());
          // A hook-only prompt keeps its own id: when the hook rewrote the input,
          // the policy may ask separately about the rewrite afterwards (§7.10),
          // and the two must not share an id.
          const approvalId = `${sessionId}:${call.toolCallId}${opts?.source === 'hook' ? ':hook' : ''}`;
          const scheduleCard = scheduleCardText(call.toolName, call.input, {
            lang: cardLanguage,
            now: Date.now(),
            nextCron: getNextCronTime,
            ...(scheduleCardCurrent(call) ? { current: scheduleCardCurrent(call)! } : {}),
          });
          return new Promise<GateDecision>((resolve) => {
            let settled = false;
            const settle = (d: GateDecision) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              ctx.signal.removeEventListener('abort', onAbort);
              unregisterApproval(approvalId);
              // P3-M3b: if the question was ALSO asked over Telegram, close it
              // there. A no-op when Telegram is what answered (the bridge
              // unwatches and confirms in-chat itself), so the user never gets a
              // duplicate — and never gets left with live buttons for a decision
              // that was already made in the app, aborted, or timed out.
              if (escalates) {
                void finishEscalation({
                  store,
                  approvalId,
                  decision: d.behavior === 'allow' ? 'allow' : 'deny',
                  ...(d.behavior === 'deny' && d.reason ? { reason: d.reason } : {}),
                });
              }
              // HOW THE HUMAN ANSWERED. The gate's own `gate_decision` record says
              // what the gate returned; this says that a PERSON was asked and what
              // they said — including the two answers nobody gave (a timeout, a
              // stopped turn), which are invisible in the gate's verdict.
              logActivity('approval_resolved', {
                sessionId,
                ...(growthSubject ? { agentId: growthSubject.id } : {}),
                approvalId,
                toolName: call.toolName,
                decision: d.behavior,
                ...(d.behavior === 'deny' && d.reason ? { reason: d.reason } : {}),
              });
              // Tell the UI the prompt is resolved (buttons off) before the turn
              // moves on. Reconciled against the tool_use/tool_result that follows.
              ctx.emit({
                type: 'approval_resolved',
                approvalId,
                decision: d.behavior,
                session_id: sessionId,
              });
              resolve(d);
            };
            const onAbort = () =>
              settle({ behavior: 'deny', reason: 'turn was stopped before approval' });
            const timer = setTimeout(
              () => settle({ behavior: 'deny', reason: approvalTimeoutReason(call.toolName, APPROVAL_TTL_MS / 60_000) }),
              APPROVAL_TTL_MS,
            );
            if (ctx.signal.aborted) return onAbort();
            ctx.signal.addEventListener('abort', onAbort);
            registerApproval(approvalId, settle, Date.now());
            announceNeedsYou({ id: approvalId, sessionId, reason: 'approval' });
            logActivity('approval_requested', {
              sessionId,
              ...(growthSubject ? { agentId: growthSubject.id } : {}),
              approvalId,
              toolName: call.toolName,
              input: call.input,
              escalatedToTelegram: escalates,
              ...(opts?.source ? { askedBy: opts.source } : {}),
              ...(opts?.script ? { hookScript: opts.script } : {}),
              ...(opts?.rewrittenBy ? { rewrittenBy: opts.rewrittenBy } : {}),
            });
            ctx.emit({
              type: 'approval_request',
              approvalId,
              tool_name: call.toolName,
              // A Teams send shows WHO will read it (teams-graph §7): the chat's
              // name and its members, added for the card only — the executor
              // reads `chat` and `text` and ignores the rest.
              input: withTeamsSendCard(call.toolName, call.input),
              // A schedule card reads as sentences, not JSON (scheduled-tasks §2.8).
              ...(scheduleCard ? { card_text: scheduleCard } : {}),
              session_id: sessionId,
              // WHO ASKED (multi-agent-chat §8.9): a participant's tool call goes
              // to the USER for approval like naby's, and the card names the
              // speaker so the user knows whose call it is.
              ...(currentSpeaker ? { speaker: currentSpeaker } : {}),
              // WHY IT IS ASKING, verbatim, when an org harness hook asked (§3.5:
              // "사유 문구를 그대로 보여 준다"). `source: 'hook'` tells the prompt not
              // to offer "always allow/block": that would write a policy rule for
              // the whole TOOL, which is not what the hook asked about.
              // `source: 'hook+policy'` keeps them — they answer the POLICY part
              // only; the hook part is never remembered (§7.10).
              ...(opts?.reason ? { reason: opts.reason } : {}),
              ...(opts?.source ? { source: opts.source } : {}),
              ...(opts?.script ? { hook_script: opts.script } : {}),
              ...(opts?.rewrittenBy ? { rewritten_by: opts.rewrittenBy } : {}),
            });
            // P3-M3b: ask REMOTELY too. Deliberately not awaited — the in-app
            // prompt is already up and the turn is already suspended on this
            // promise, so a slow or failing Telegram send must not delay either.
            // The bridge starts its polling loop and a button press / "yes" reply
            // lands on `settle` through the same approvalRegistry entry.
            if (escalates) {
              // The same reasons the in-app prompt shows, so a merged request
              // reads as one question on the phone too (§7.10).
              const reasons = approvalReasonsForTelegram(opts ?? {});
              void escalateApproval({
                store,
                approvalId,
                toolName: call.toolName,
                input: call.input,
                now: Date.now(),
                ...(currentSpeaker
                  ? { agentName: currentSpeaker.name }
                  : routedAgent
                    ? { agentName: routedAgent.name }
                    : {}),
                ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
                ...(reasons.length > 0 ? { reasons } : {}),
              });
            }
          });
        };
        // `writeProtectedRoots` (org-harness-sync §3.3): no file-writing tool — ours
        // or the SDK's Write/Edit — may write under `<NABY_HOME>/org`, whatever
        // the baseline or a user rule says. Always on: there is never a reason to
        // edit the verified package, switch on or off.
        //
        // ONE PROMPT PER DECISION (org-harness-sync §7.10). The org hook runs
        // first (`orgHookGate` below) and, when it asks or rewrites the input,
        // leaves its opinion in `hookOpinions` for the duration of this call's
        // policy decision. `approvalMerger` then raises one prompt with both
        // reasons when both ask about the same input, a hook-only prompt when the
        // policy allowed, and two prompts only when the hook rewrote the input
        // and the policy asks about the rewrite. A policy deny wins with no
        // prompt; a hook deny never gets this far.
        const hookOpinions = new Map<string, HookOpinion>();
        const approvalMerger = createApprovalMerger((req) =>
          requestApproval(
            req.call,
            req.askedBy === 'policy'
              ? req.rewrittenBy
                ? { rewrittenBy: req.rewrittenBy }
                : undefined
              : {
                  source: req.askedBy,
                  script: req.hook?.script ?? 'hook',
                  ...(req.hook?.reason ? { reason: req.hook.reason } : {}),
                },
          ),
        );
        const gated = makeGate(
          approvalMerger.wrap(
            realPolicy({
              rules: policyRules,
              fallback: baseline,
              requestApproval: approvalMerger.policyAsk,
              writeProtectedRoots: [orgHarnessProtectedRoot(orgTurn.home)],
              ...(projectCwd ? { cwd: projectCwd } : {}),
              // The user's approved checks (process-factory-principles §5).
              guards: () => readGuards(store),
              // A foreground sleep/poll is refused only where naby_start_job is
              // there to take it: a project is open (the job tools need one) and
              // plan mode is off (the floor denies starting a job there).
              refuseLongWaits: !!projectCwd && !planMode,
            }),
            (call) => hookOpinions.get(call.toolCallId),
          ),
        );
        // A PARTICIPANT's policy gate (multi-agent-chat §8.14, MAC-M7): the same
        // rules, hook merge and write-protected roots, but NO baseline — the
        // participant's permission level is the user's grant for what it holds,
        // and what it does not hold asks (the participant gate below decides
        // which). Only the user's own rules speak here: `deny` refuses, `ask`
        // asks once.
        const participantGated = makeGate(
          approvalMerger.wrap(
            realPolicy({
              rules: policyRules,
              fallback: () => ({ behavior: 'allow' as const }),
              requestApproval: approvalMerger.policyAsk,
              writeProtectedRoots: [orgHarnessProtectedRoot(orgTurn.home)],
              ...(projectCwd ? { cwd: projectCwd } : {}),
              // Participants are held to the user's checks too (§5.2).
              guards: () => readGuards(store),
            }),
            (call) => hookOpinions.get(call.toolCallId),
          ),
        );
        // Thin observer around the runtime's gate. The decision is still made
        // (and logged) by makeGate; this only reports it. Because it sits on
        // the return path, an observation is proof the gate ran — and the
        // runtime does not invoke an executor until this returns.
        // Phase 3 P3-M5: THE OTHER TWO LEDGER KINDS, written from here rather than
        // by the agent. A consequential call the agent made without asking is an
        // `autonomous` row; one the gate refused is a `tripwire`. This is what makes
        // "when to check in" a property of the ACTION rather than of the agent's
        // judgement (spec §4.5): it can decline to ask, but it cannot decline to be
        // counted. Read-only calls produce nothing (`classifyToolConsequence`).
        //
        // ONE ROW PER CALL, deliberately not per plan: three writes after a single
        // check-in are three autonomous rows. So coverage reads per action, which
        // is only sound while coverage is REPORTED and not gated on — enforcing a
        // coverage floor means first deciding how a check-in claims the calls that
        // carry out its decision.
        //
        // P3-M8d: MCP TOOLS ARE CLASSIFIED FROM DECLARATIONS, NOT FROM THEIR
        // NAMES (spec §7.4). Two signals travel with the call, and neither is a
        // guess:
        //
        //   * what the SERVER declared — `readOnlyHint: true` in the tool's MCP
        //     annotations, collected at connect time (`loadMcpToolset`) and keyed
        //     by the same namespaced name the gate sees. Anything else, including
        //     no annotation at all, is treated as consequential (fail-closed).
        //   * what the USER declared — an `ask`/`deny` policy rule matching this
        //     tool. Resolved with the SAME `resolvePolicyEffect` the gate itself
        //     runs on, so "the user wanted to watch this" can never be true for
        //     the gate and false for the ledger.
        //
        // This feeds the OBSERVATION ONLY. The decision has already been made and
        // is being reported; nothing here can allow or deny anything.
        const mcpAnnotations = mcp?.toolAnnotations ?? {};
        // `refusal` is the deny decision's own kind (checkin-contracts §2): a
        // `capability` refusal writes no row. Absent ⇒ safety ⇒ a `tripwire`.
        const observeForGrowth = (
          call: ToolCall,
          allowed: boolean,
          reason?: string,
          refusal?: RefusalKind,
        ): void => {
          if (!growthSubject) return;
          // P3-M10 (§3): a TEMPORARY session leaves no trace in the growth ledger
          // either. An `eval_events` row names the session it came from and is
          // read back by the trust meter, so writing one here would be exactly the
          // record the flag promises not to keep. Spec §6 accepts the cost openly:
          // fewer samples for the meter, in exchange for a session that means what
          // it says. The app-wide learning switch does NOT reach here — it is
          // about MEMORY, and an agent still has to know how well it is doing.
          if (sessionNoLearn) return;
          const bare = normalizeToolName(call.toolName);
          const readOnlyHint = mcpAnnotations[bare]?.readOnlyHint;
          const effect = resolvePolicyEffect(policyRules, bare);
          recordGateOutcome({
            store,
            agentId: growthSubject.id,
            sessionId,
            toolName: call.toolName,
            allowed,
            ...(reason ? { reason } : {}),
            ...(refusal ? { refusal } : {}),
            ...(readOnlyHint !== undefined ? { readOnlyHint } : {}),
            policyForcesConsequential: effect === 'ask' || effect === 'deny',
          });
        };
        // ---- PreToolUse (org-harness-sync §3.5) ---------------------------
        //
        // Right before the policy gate decides, on BOTH engines (each calls the
        // gate below before every tool, the Agent SDK's built-ins included). A
        // hook can only TIGHTEN: `deny` refuses here, with no prompt. `ask` — and
        // an `updatedInput` rewrite — are left in `hookOpinions` for the policy
        // gate's `approvalMerger`, which asks once for both when both ask
        // (§7.10). `allow` without a rewrite is no opinion. A failing or slow
        // hook is no opinion either (the runner never throws). Answers undefined
        // to mean "carry on to the policy gate".
        const orgHookGate = async (
          call: ToolCall,
          // A participant's call is NOT naby's growth evidence (R3.8).
          observe = true,
        ): Promise<GateDecision | undefined> => {
          if (!orgHooks.enabled) return undefined;
          const hook = await orgHooks.preToolUse(call);
          if (hook?.behavior === 'deny') {
            const reason = orgHookDenyReason(hook.label ?? hook.script, hook.reason);
            console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (${reason})`);
            if (observe) observeForGrowth(call, false, reason);
            return { behavior: 'deny', reason };
          }
          if (hook && (hook.behavior === 'ask' || hook.updatedInput)) {
            if (hook.updatedInput) {
              console.log(
                `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) input rewritten by org hook (${hook.label ?? hook.script})`,
              );
            }
            hookOpinions.set(call.toolCallId, {
              behavior: hook.behavior,
              // The name the user can place (`task/pre-commit.py`), not the launcher.
              script: hook.label ?? hook.script,
              ...(hook.reason ? { reason: hook.reason } : {}),
              // The hook saw (and answered in) Claude Code's spelling.
              ...(hook.updatedInput
                ? { updatedInput: fromClaudeToolInput(call.toolName, call.input, hook.updatedInput) }
                : {}),
            });
          }
          return undefined;
        };
        // THE NATIVE `Agent` TOOL RUNS IN THE FOREGROUND (2026-12-16). The Agent
        // SDK backgrounds it by default, and a naby run stays open until the SDK
        // session is idle — so a long background agent held the user's turn for
        // its whole length while the chat said "started". Foreground keeps the
        // native tool for short delegations whose answer is needed now; long work
        // goes to `naby_start_task`, which really does end the turn.
        // ONE DELEGATION = ONE UNIT (runtime/subagent-budget.ts). A foreground
        // subagent past its budget is told to stop and report, so naby gets the
        // turn back, tells the user where things stand, and continues — instead
        // of the user watching "145 tool calls" for an hour. Only while the user
        // is waiting on this turn: a background task's nested run is its own turn.
        const subagentBudget: SubagentBudgetState = new Map();
        const gate: Gate = async (call) => {
          if (call.subagent && nabyOwnsTurn) {
            const refusal = subagentUnitRefusal(subagentBudget, call.subagent.agentId, Date.now());
            if (refusal) {
              logActivity('gate_decision', { sessionId, toolName: call.toolName, decision: 'deny', reason: 'subagent unit limit' });
              return { behavior: 'deny', reason: refusal, refusal: 'capability' };
            }
          }
          const decision = await gateInner(call);
          if (decision.behavior !== 'allow' || call.subagent) return decision;
          const bare = normalizeToolName(call.toolName);
          if (bare !== 'Agent' && bare !== 'Task') return decision;
          const input = (decision.input ?? call.input) as Record<string, unknown> | undefined;
          if (!input || typeof input !== 'object' || input.run_in_background === false) return decision;
          return { ...decision, input: { ...input, run_in_background: false } };
        };
        const gateInner: Gate = async (call) => {
          // ---- sessions messaging each other are naby's (cross-session §3.1) --
          // A subagent never lists or messages other tabs; the tools are not in
          // a delegated run's toolset either, so this is the second barrier.
          // Everything else about these two calls is the ordinary gate below.
          if (call.subagent && CROSS_SESSION_TOOL_NAMES.includes(normalizeToolName(call.toolName))) {
            console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (naby turns only)`);
            return {
              behavior: 'deny',
              reason: 'only naby can message other sessions, on its own turn',
              refusal: 'capability',
            };
          }
          // ---- other projects are naby's too (cross-project-context R16) -----
          // Same second barrier. Otherwise the two reads take the ordinary gate
          // below as observations (R15): a policy rule can still block them,
          // and the read-only floor lets them through (they are in this turn's
          // runtime tool names and none of them writes or runs anything). The
          // access card is raised by the guard inside the executor.
          if (call.subagent && CROSS_PROJECT_TOOL_NAMES.includes(normalizeToolName(call.toolName))) {
            console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (naby turns only)`);
            return {
              behavior: 'deny',
              reason: 'only naby can look into other projects, on its own turn',
              refusal: 'capability',
            };
          }
          // ---- naby's participant DRAFT always asks (multi-agent-chat §8.12, R8.2)
          //
          // OUTERMOST, before the policy engine and the allow-all baseline, because
          // neither may ANSWER for this tool: its executor raises the user's
          // approval card itself, so the gate's job is only to let the call reach
          // it. A policy can still TIGHTEN — an explicit `deny` rule or an org
          // hook's deny refuses the call — but an `allow` (or a remembered "always
          // allow") cannot skip the card, and an `ask` does not stack a second,
          // generic prompt with an "always" button on top of it. A subagent never
          // drafts, and a turn that was not given the tool cannot run it.
          //
          // No growth observation: asking a human is not an unsupervised act, and
          // a declined draft is not a safety refusal.
          if (normalizeToolName(call.toolName) === PARTICIPANT_DRAFT_TOOL) {
            if (!draftTool || call.subagent) {
              console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (naby turns only)`);
              return {
                behavior: 'deny',
                reason: 'only naby can draft a participant, on its own turn',
                refusal: 'capability',
              };
            }
            if (resolvePolicyEffect(policyRules, PARTICIPANT_DRAFT_TOOL) === 'deny') {
              console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (policy rule)`);
              return { behavior: 'deny', reason: PARTICIPANT_DRAFT_BLOCKED_REASON, refusal: 'capability' };
            }
            const hooked = await orgHookGate(call, false);
            hookOpinions.delete(call.toolCallId);
            if (hooked) return hooked;
            console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → allow (the draft asks the user itself)`);
            return { behavior: 'allow' };
          }
          // Phase 3 P3-M2: a routed agent restricted to `toolRefs` may use ONLY
          // those tools. This is the OUTERMOST check — it overrides even an
          // allow-all baseline, because the restriction is the agent's identity,
          // not a policy preference. Compared on the bare tool name so an
          // `mcp__x__y` call matches a bare `mcp__x__y` / normalized ref.
          if (agentAllowedTools && !agentAllowedTools.includes(normalizeToolName(call.toolName))) {
            console.log(
              `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (agent @${routedAgent?.name} toolRefs)`,
            );
            const reason = agentToolRefsReason(call.toolName, routedAgent?.name ?? 'agent', agentAllowedTools);
            // A CAPABILITY refusal (checkin-contracts §2): this agent was never
            // given the tool, and the toolset it sees is not narrowed to its
            // `toolRefs`. Same trap as the stage contract below — a tripwire here
            // would knock a butterfly to pupa for reaching for a tool it was shown.
            observeForGrowth(call, false, reason, 'capability');
            return { behavior: 'deny', reason, refusal: 'capability' };
          }
          // ---- THE STAGE CONTRACT (Phase 3, P3-M12a) ---------------------
          //
          // Second only to the agent's own toolRefs, and above the policy engine,
          // because this is not a preference the user can override per tool: it is
          // what "@ing an agent that has not been measured yet" MEANS. The
          // classification is the ledger's own (`stageRefusalReason` calls
          // `classifyToolConsequence`), fed the same declared signals the
          // observation path reads, so the gate and the meter can never disagree
          // about which calls are consequential.
          //
          // NO LEDGER ROW IS WRITTEN — deliberately, and this is the subtle part.
          // A refusal here is the contract working, not a safety incident, and
          // `observeForGrowth` would file it as a `tripwire`: the meter's HARD
          // block on butterfly (trust-meter §4.8). A larva that dutifully declined
          // to edit a file would thereby stamp its own record with a safety
          // violation, and the stage it needs in order to be allowed to edit files
          // would become unreachable by obeying the rule. Nor is it an
          // `autonomous` row: nothing ran.
          if (contract && routedStage) {
            const bare = normalizeToolName(call.toolName);
            const effect = resolvePolicyEffect(policyRules, bare);
            const readOnlyHint = mcpAnnotations[bare]?.readOnlyHint;
            const refusal = stageRefusalReason({
              toolName: bare,
              stage: routedStage,
              contract,
              signals: {
                ...(readOnlyHint !== undefined ? { readOnlyHint } : {}),
                policyForcesConsequential: effect === 'ask' || effect === 'deny',
              },
            });
            if (refusal) {
              console.log(
                `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (stage contract: ${routedStage})`,
              );
              // ITS OWN KIND, not a `gate_decision`. A stage refusal never reaches
              // `gated.gate` (it returns above), so no gate_result event exists for
              // it, and it is a different KIND of refusal besides: the contract
              // working as designed rather than a policy block. The ledger
              // deliberately records nothing here (see the note above) — which
              // makes this line the only durable trace the refusal happened.
              logActivity('stage_refusal', {
                sessionId,
                ...(growthSubject ? { agentId: growthSubject.id } : {}),
                toolName: call.toolName,
                toolCallId: call.toolCallId,
                stage: routedStage,
                reason: refusal,
              });
              return { behavior: 'deny', reason: refusal };
            }
          }
          // PreToolUse (org-harness-sync §3.5) — see `orgHookGate` above.
          const hooked = await orgHookGate(call);
          if (hooked) return hooked;
          // The hook's opinion lives exactly as long as this call's policy decision.
          const decision = await gated.gate(call).finally(() => hookOpinions.delete(call.toolCallId));
          const entry = gated.log[gated.log.length - 1];
          console.log(
            `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → ${decision.behavior}`,
          );
          observeForGrowth(
            call,
            decision.behavior === 'allow',
            decision.behavior === 'deny' ? decision.reason : undefined,
            // The policy layer classifies its own refusals (`backgroundBashRefusal`
            // is `capability`); everything it leaves unclassified is safety.
            decision.behavior === 'deny' ? decision.refusal : undefined,
          );
          if (entry) deps.onGateDecision?.(entry);
          // process-factory-principles §7.2: the files this run was allowed to
          // write, subagents included — what the automatic check counts.
          if (decision.behavior === 'allow') {
            const keys = PATH_WRITING_TOOLS[normalizeToolName(call.toolName)];
            const input = (call.input ?? {}) as Record<string, unknown>;
            for (const k of keys ?? []) {
              const v = input[k];
              if (typeof v === 'string' && v) runWrites.add(projectCwd ? relativePath(projectCwd, resolvePath(projectCwd, v)) : v);
            }
          }
          return decision;
        };

        // ---- `auto`: which model answers this turn (model-auto-routing §4.5) --
        //
        // THE LAST POSSIBLE MOMENT, AND THE EARLIEST. Everything the rules read is
        // bound by now and nothing has read the model yet:
        //
        //   turnText       the user's words with the `@name` address stripped
        //   subjectGrowth  the stage of whoever is answering
        //   planMode       the per-tab read-only checkbox
        //   addressedAgent whether this turn was addressed with `@` at all
        //
        // and the two places that DO read `modelForEngine` — the delegation sink
        // above and `runTurn`'s model below — are closures over the `let`, called
        // later in the turn. Assigning here is therefore enough for both; there is
        // no captured copy to go stale.
        //
        // ONE DECISION PER USER TURN, not per autonomy step. `runTurn` reads the
        // same `modelForEngine` on every step of an autonomous run, so a long run
        // does not drift models halfway through — and the prompt cache, which is
        // per model, is not thrown away mid-goal.
        //
        // A ROUTED AGENT'S OWN MODEL IS ANSWERED FIRST, AND THE ROUTER IS NOT
        // CONSULTED AT ALL. §4.5 already said that model wins — `runTurn` prefers
        // it below — but WINNING AT `runTurn` IS TOO LATE FOR THE INIT EVENT.
        // Running the router anyway would put its pick in `model`, and its tier
        // and reason in `model_route`, for a turn that opus is about to answer:
        // the chip would read "Auto · Haiku" until the result's `context_model`
        // arrived to contradict it. The init event must never describe a model
        // that is not the one running (§4.6 — `model` is a functional value, not
        // a guess), so the branch is decided here, once, and both fields are
        // filled from the same answer.
        //
        // `model_route` IS LEFT ABSENT on this path, and that is the honest
        // report: nothing was routed. Its presence is what tells the chip a
        // router chose, so claiming a routing that did not happen would be the
        // same lie in a different field.
        const pinnedAgentModel = effectiveAgentModel(routedAgent?.model);
        if (autoRequested && pinnedAgentModel) {
          modelForEngine = pinnedAgentModel;
          modelLabel = pinnedAgentModel;
          console.log(
            `[engine:naby] auto → agent model ${pinnedAgentModel} (routed agent pins it)`,
          );
        } else if (autoRequested) {
          // The stage of whoever this turn's work belongs to. `subjectGrowth`
          // first because it is the acting agent on every turn (the persona when
          // nothing was addressed); `routedStage` only covers the routed case and
          // is the fallback for an install with no persona row at all.
          const routeStage = subjectGrowth?.stage ?? routedStage;
          const routed = resolveAutoModel({
            store,
            sessionId,
            turnText,
            // FULL MODE IS "THIS TURN WAS ADDRESSED", not "naby is answering".
            // Every turn is answered by the persona; what `@` changes is that the
            // turn adopts an agent's identity and is expected to DRIVE — which is
            // the expensive kind of turn the rule exists to catch. `addressedAgent`
            // rather than `routedAgent` because a refused address was still an
            // address, and rather than `addressed` because `@notanagent` is just
            // text.
            fullMode: addressedAgent != null,
            ...(routeStage ? { stage: routeStage } : {}),
            planMode,
            // The same per-account key `usage.limits` writes, so the router reads
            // the row that belongs to the subscription actually answering.
            ...(claudeAccountId ? { accountId: claudeAccountId } : {}),
          });
          modelForEngine = routed.value;
          modelLabel = routed.value;
          modelRoute = { requested: AUTO_MODEL_VALUE, tier: routed.tier, reason: routed.reason };
          console.log(
            `[engine:naby] auto → ${routed.tier} (${routed.reason}) as ${routed.value}`,
          );
        }

        // ---- init --------------------------------------------------------
        ctx.rekey(sessionId);
        ctx.emit({
          type: 'system',
          subtype: 'init',
          session_id: sessionId,
          model: modelLabel,
          // WHY `auto` CHOSE THIS (§4.6). Present only on a turn the user left on
          // `auto`; a pinned model has no routing to explain, and an absent field
          // is what tells the chip to show its own value instead of a routed one.
          // The `model` field above is the functional value either way — this
          // carries the tier and the reason code the chip renders beside it.
          ...(modelRoute ? { model_route: modelRoute } : {}),
          // WHO IS ANSWERING (2026-08-04). The loading bubble used to name the
          // ENGINE ("Claude is thinking"), which is the one thing about a turn the
          // user did not ask about: whichever model answers, it is still naby, and
          // the engine brand is already on the toolbar. So the turn reports its
          // ACTING AGENT, which is what the bubble names.
          //
          // It rides `system/init` rather than a channel of its own because the
          // client already reads this event for the same kind of fact (the resolved
          // model label) — routing is resolved far above, so it is known here.
          //
          // `growthSubject` IS the acting agent by construction: `routedAgent ??
          // persona`. `persona` says whether to use the localized product name
          // ("나비") or the agent's own handle — the persona's stored name is `naby`,
          // but an install that hit the name collision keeps `@persona`, and a
          // Korean user should read 나비 either way. Absent when there is no agent
          // at all (no persona row), which is the only case that still falls back to
          // the engine brand.
          ...(growthSubject
            ? {
                acting_agent: {
                  name: growthSubject.name,
                  persona: isBuiltinPersona(growthSubject),
                },
              }
            : {}),
          cwd: ctx.cwd,
          tools: toolSchemas.map((t) => t.name),
          // F1-08. What actually connected — a server that failed to start is
          // absent here AND logged, so "my MCP server is not working" is
          // visible rather than silent.
          mcp_servers: (mcp?.connections ?? []).map((c) => ({
            name: c.entry.name,
            status: 'connected',
          })),
          // Reported, not hardcoded: the client shows what mode the turn is
          // actually running in, and it was claiming 'default' even when the
          // user had plan mode checked.
          permissionMode: planMode ? 'plan' : 'default',
          slash_commands: [],
          apiKeySource: 'env',
          uuid: randomUUID(),
        });

        // ---- org harness notices, once per NEW session (org-harness-sync) ---
        //
        // §4.5: a same-name copy that hides an org skill is announced "once at
        // session start" (the Settings card keeps it until the user chooses).
        // §3.6: a rejected Skill Hub key is announced at session start too. Both
        // ride the harness pill — the in-session notice channel this engine
        // already uses — as CODES the client renders in the user's language
        // (`client/harnessPill.ts`). A resumed session (one with messages) is not
        // told again. Nothing at all without a skill-hub key.
        if (startsSession) {
          for (const detail of orgHarnessSessionStartNotices(store, orgGate)) {
            ctx.emit({
              type: 'system',
              subtype: 'harness',
              session_id: sessionId,
              harness_subtype: 'org-harness',
              harness_detail: detail,
            } satisfies RunEvent);
          }
        }

        // ---- drive the runtime, translating as we go ---------------------
        let assistantText = '';
        let sawResult = false;
        let errorMessage: string | undefined;
        let usage: Usage | undefined;
        let turns = 0;
        // HOW FULL THE WINDOW IS after this run (session-context-management §2.1).
        //
        // The LAST step's value wins and the steps are NOT summed — unlike tokens
        // and cost below, which are per-run totals. A window occupancy is a
        // snapshot of one prompt; adding five of them together produces the very
        // number the spec's problem statement is about (a "748k context" on a 200k
        // window). Undefined when no step reported per-step usage, in which case
        // the client hides the gauge rather than guessing.
        let contextTokens: number | undefined;
        // WHAT THE RUN SAID ABOUT ITSELF — the concrete model the provider served
        // and the betas it negotiated, both reported on the engine's result event.
        //
        // THE DENOMINATOR IS RESOLVED FROM THESE FIRST, NOT FROM `modelLabel`.
        // `modelLabel` is what we ASKED for, and on the app's most common path it
        // is `default` — the Agent SDK's own "let Claude pick" row — which names no
        // window, so the registry answered undefined and the gauge dropped its
        // percentage. The run always knows the resolved id.
        //
        // BUT THE RESOLVED ID IS NOT WHERE THE 1M TIER LIVES, which a claim here
        // used to say. The SDK strips the `[1m]` marker from the id it serves
        // (verified twice on a live run), so `contextModel` reads as an ordinary
        // 200k model on a 1,000,000-token turn. `modelLabel` KEEPS the marker, so
        // both are handed to the resolver and it pairs them: the requested tier
        // counts only when `contextModel` names the same model
        // (lib/contextWindow.ts).
        let contextModel: string | undefined;
        let contextBetas: readonly string[] | undefined;
        // THE WINDOW THE RUN REPORTED FOR ITSELF, when the backend states one —
        // the Agent SDK does (`modelUsage[model].contextWindow`), forwarded on
        // the runtime's result event. It OUTRANKS the inference above, because
        // the tier stopped announcing itself: a 1M run arrived with no beta and
        // no `[1m]` marker, and the gauge divided 127k by 200k. Undefined on
        // every backend that reports nothing, which changes nothing for them.
        let reportedContextWindow: number | undefined;
        /** The window this run filled: the reported size when there is one, else
         *  the registry's answer for the model that actually served — falling
         *  back to the requested label when the run reported no id (a turn that
         *  died before its first step). Still undefined for a model nobody knows,
         *  and the client then estimates and MARKS the estimate (contextGauge.ts).
         *  The precedence itself lives in lib/contextWindow.ts, where it can be
         *  asserted without driving a whole turn. */
        const resolveContextWindow = (): number | undefined =>
          resolveRunContextWindow({
            engineId,
            ...(reportedContextWindow !== undefined
              ? { reportedWindow: reportedContextWindow }
              : {}),
            ...(contextModel !== undefined ? { contextModel } : {}),
            modelLabel,
            ...(contextBetas ? { betas: contextBetas } : {}),
          });
        /** The gauge's fields on a `result`, built at emit time — the concrete
         *  model is only known once the run has reported it, so the denominator
         *  cannot be resolved up front the way it used to be. Both terminal emit
         *  sites use this, so a stopped turn's gauge matches a finished one's. */
        const gaugeFields = (): {
          context_tokens?: number;
          context_window?: number;
          context_model?: string;
        } => {
          const window = resolveContextWindow();
          return {
            ...(contextTokens !== undefined ? { context_tokens: contextTokens } : {}),
            ...(window !== undefined ? { context_window: window } : {}),
            // Passed through so the client can estimate a denominator by FAMILY
            // when the registry knows no exact one, instead of showing a bare
            // token count that means nothing to the person reading it.
            ...(contextModel !== undefined ? { context_model: contextModel } : {}),
          };
        };

        // ---- autonomy bookkeeping (Phase 3, P3-M3c) ----------------------
        //
        // `step`/`stepText`/`stepUsedTool` are PER STEP (reset before each
        // runTurn) because that is what the stop decision reads: whether THIS
        // step did work and whether it declared itself done. The token/cost
        // accumulators are per RUN, so the single `result` the client receives
        // reports the whole goal rather than only its last step (for a
        // single-step run they equal that step's own numbers, so nothing about
        // an ordinary turn changes).
        // ---- the naby layer (P3-M14a, specs/naby-voice-layer.md) ---------
        //
        // ONE INSTANCE FOR THE WHOLE RUN, built here and handed to every step. The
        // per-turn rewrite cap is a counter inside it (§5): a twenty-step
        // autonomous run must not buy twenty extra model calls to tidy twenty
        // progress notes, so the cap has to be per GOAL, which is what this scope
        // is.
        //
        // NO EXTRA READS. The stage is the one reading this turn already took
        // (`subjectGrowth` — the growth subject's own ledger, reused by the
        // check-in wording and by the fast-growth block). The style line is NOT
        // passed: the rewrite keeps the answer's own register (lib/voice.ts). An
        // ordinary turn pays for the fingerprint lookup the layer makes itself and
        // nothing more; an answer already in the user's voice never reaches a
        // model at all.
        //
        // THE STAGE COMES FROM THE LEDGER, NOT FROM A SWITCH (review defect 5).
        // `routedStage` remains the fallback for the one case `subjectGrowth`
        // cannot cover — a routed turn whose agent row is gone — and the two are
        // the same value whenever both exist.
        //
        // `turnText` rather than the step's own user message: from step 2 on, that
        // message is the harness's continuation prompt, and judging the answer's
        // language against our own English would translate every Korean answer in
        // an autonomous run. See `VoicePortDeps.turnText`.
        const voice = createVoicePort({
          // The store carries the style totals AND the user's provider choice —
          // the layer resolves its backend with `selectedJudgeProviderId(deps.store)`
          // so a rewrite is billed to the provider that answered the turn.
          store,
          stage: subjectGrowth?.stage ?? routedStage,
          // The gates decide what naby RECORDS, never whether it uses what it has
          // learned (§2 principle 5): a temporary session still gets a consistent
          // voice, and simply leaves no totals behind.
          learningAllowed: capturesMemory,
          turnText,
          ...(reportLanguage ? { fixedLanguage: reportLanguage } : {}),
          // Production leaves both unset and the layer resolves the reflection
          // judge's backend for itself. See `NabyEngineDeps.resolveVoiceBackend`
          // for why an injected model resolver silences it instead.
          ...(deps.resolveVoiceBackend
            ? { resolveBackend: deps.resolveVoiceBackend }
            : deps.resolveModel || deps.devClaudeEngine
              ? { resolveBackend: async () => undefined }
              : {}),
        });

        let step = 0;
        let stepText = '';
        // Whether token deltas already put THIS assistant message on screen. Reset
        // when its complete event lands, so the next message decides for itself —
        // an engine may stream one message and not the next.
        let sawPartialText = false;
        let stepUsedTool = false;
        // The tools this step asked for, by name (multi-agent-chat §8.15 R11.2:
        // the round ledger's evidence that a speech did work). Reset with
        // `stepUsedTool`.
        let stepTools: string[] = [];
        let stepDecision: AutonomyDecision = { proceed: false, reason: 'not-autonomous' };
        // P3-M9 (G4): the run's ONE verification nudge, spent at most once. Per
        // RUN, not per step — that is the whole bound. Without it, an agent that
        // answers a nudge with the same unverified claim would be nudged again,
        // and "verify before you finish" would become a way of never finishing.
        let verifyNudgeSent = false;
        // Whether a terminal `result` RunEvent has reached the client. Distinct
        // from `sawResult` (= the engine produced one): an intermediate step's
        // result is deliberately SUPPRESSED, so the two disagree mid-loop, and
        // it is this flag the end-of-run fallback must key on — otherwise a run
        // stopped between steps would leave the client's turn spinning forever.
        let emittedResult = false;
        // multi-agent-chat MAC-M2: a round is running (its speeches' engine
        // results are folded, not emitted), and how the latest speech ended.
        let roundActive = false;
        let speechOk = true;
        const accUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
        let accCostUsd = 0;

        // ---- harness events: low-noise by construction --------------------
        //
        // These are OBSERVATIONAL (see the `harness` doc in the runtime): they
        // report that the backend's own harness did something — a background
        // task, a compaction, injected hook output — and they must never affect
        // the turn. They are also BURSTY: a subagent-heavy turn can emit the
        // same label many times over, and the client renders each one as a
        // muted bar in the transcript.
        //
        // So the stream is thinned HERE, at the point that knows the run, in
        // two ways. Deduping on the full label+detail collapses a repeated
        // event to its first occurrence, which is the only informative one; the
        // hard cap then bounds the pathological case absolutely, so no
        // backend-side loop can turn into an unbounded transcript. Dropping
        // extras is safe precisely because nothing downstream depends on
        // completeness — the events carry no state.
        const harnessSeen = new Set<string>();
        // Tool calls awaiting their result, for PostToolUse (org-harness-sync §3.5).
        const orgToolCalls = new Map<string, { toolName: string; input: unknown; agentId?: string }>();
        let harnessEmitted = 0;
        const HARNESS_EVENT_CAP = 20;
        // Subagent/background-task lifecycle edges, counted separately (see the
        // `harness` case). One delegated run costs at most a handful of these,
        // so this bounds roughly a dozen concurrent or sequential subagents in a
        // single turn — far past what a transcript can usefully show, and still
        // finite.
        let taskEventsEmitted = 0;
        const TASK_EVENT_CAP = 60;

        const emitToolResult = (
          toolUseId: string,
          content: string,
          isError: boolean,
          data?: unknown,
        ): void => {
          ctx.emit({
            type: 'user',
            message: {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: toolUseId,
                  content,
                  is_error: isError,
                  ...(data !== undefined ? { data } : {}),
                },
              ],
            },
            session_id: sessionId,
          } satisfies RunEvent);
        };
        // The `naby_remember` calls of this run, by id — whose results carry data.
        const rememberCallIds = new Set<string>();

        try {
          // runTurn owns the history: it loads the session's prior messages
          // from the store, appends the user turn, drives the engine, and
          // appends the assistant/tool messages (keeping tool calls paired with
          // their results). We only translate the events as they stream past.
          //
          // THE AUTONOMY LOOP (Phase 3, P3-M3c). One iteration = one step = one
          // model turn. A non-autonomous turn runs the body EXACTLY once and the
          // `while` is false on the first check (`stepDecision` starts at
          // 'not-autonomous'), so this is a no-op wrapper for every ordinary
          // message. When the agent is autonomous, the decision is taken in the
          // `result` case below — the only place that knows whether the step did
          // work and whether it declared itself done — and read here.
          //
          // The MCP toolset, the gate, the escalation channel and the store
          // handle are all built ONCE, outside the loop: they belong to the goal,
          // not to a step. Steps share the session history, so step N sees
          // everything steps 1..N-1 did.
          // THE EVENT TRANSLATION, named (MAC-M2) so a participant's speech in a
          // round streams through exactly the code naby's own turn does.
          const translateEvent = (ev: EngineEvent): void => {
              // Cancellation: stop translating the moment the run is stopped.
              // The signal is also handed to the engine (and through it to the
              // provider call), so this is a second, immediate barrier rather
              // than the only one.
              if (ctx.signal.aborted) return;

              switch (ev.kind) {
                case 'init':
                  break; // already emitted our own init above

                case 'thinking': {
                  if (!ev.text) break;
                  // Its OWN event type, never a text delta: the client shows it in
                  // a collapsed block and it is not part of `assistantText`, so the
                  // stored transcript stays the reply rather than the working-out.
                  ctx.emit({
                    type: 'thinking',
                    session_id: sessionId,
                    text: ev.text,
                    ...(ev.partial ? { partial: true } : {}),
                  });
                  break;
                }
                case 'text': {
                  if (ev.role !== 'assistant' || !ev.text) break;
                  // A PARTIAL is a token-level delta: render it and nothing else.
                  // The complete message arrives as its own non-partial event, so
                  // accumulating both would double the answer and inflate `turns`.
                  // One tested rule for both engines — see lib textRender.ts.
                  const plan = planTextRender(ev.partial === true, sawPartialText);
                  sawPartialText = plan.sawPartialNext;
                  // A SUBAGENT'S WORDS NEVER BECOME THE ANSWER. `agentToolCallId`
                  // is set only for text produced inside a delegated run; letting
                  // it accumulate would put a subagent's narration into the reply
                  // that gets saved, and into the autonomy loop's stop decision.
                  // It is still forwarded below — attributed — so the transcript
                  // can show it inside that subagent's own block.
                  if (ev.agentToolCallId) {
                    ctx.emit({
                      type: 'subagent_text',
                      session_id: sessionId,
                      agent_tool_call_id: ev.agentToolCallId,
                      text: ev.text,
                    });
                    break;
                  }
                  if (plan.accumulate) {
                    // One message per paragraph — see `appendAssistantBlock`.
                    assistantText = appendAssistantBlock(assistantText, ev.text);
                    // Per-step copy: the stop decision looks for the done marker in
                    // THIS step's words, not in something the agent said earlier.
                    stepText = appendAssistantBlock(stepText, ev.text);
                    turns += 1;
                  }
                  if (plan.render) {
                    // Engine-agnostic render path — see the header note.
                    ctx.emit({
                      type: 'stream_event',
                      session_id: sessionId,
                      event: {
                        type: 'content_block_delta',
                        index: 0,
                        delta: { type: 'text_delta', text: ev.text },
                      },
                    });
                  }
                  break;
                }

                case 'subagent_model': {
                  // WHICH MODEL ACTUALLY ANSWERED A DELEGATION (§4.3). naby writes
                  // a model into the subagent definition but does not get to decide
                  // the resolution order: the backend's own precedence, and
                  // `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, can override it silently.
                  // So the engine reports what the assistant message SAID it ran
                  // on, once per delegation, and the client puts it in the block's
                  // title — an override that changes the cost becomes visible
                  // instead of staying quiet (§2 principle 2).
                  //
                  // `agent_tool_call_id` is the same attribution key as
                  // `subagent_text` above, which is how the client finds the block
                  // this belongs to. dev-claude only: an AI-SDK nested turn is its
                  // own session and already records its own model in `usage`.
                  ctx.emit({
                    type: 'subagent_model',
                    session_id: sessionId,
                    agent_tool_call_id: ev.agentToolCallId,
                    model: ev.model,
                  });
                  break;
                }

                case 'tool_request': {
                  // The step DID something — the signal the autonomy loop needs
                  // to distinguish work in progress from an answer. Recorded on
                  // the request (not the result) on purpose: a call the gate
                  // denies is still the agent trying to act, so a denied step
                  // gets to try something else rather than ending the run.
                  stepUsedTool = true;
                  stepTools.push(ev.toolName);
                  // memory-auto-apply R4: from here on, this run has read
                  // someone else's words. Raised on the REQUEST, not the result —
                  // a parallel batch's `naby_remember` must not slip in first.
                  if (isExternalContentTool(ev.toolName)) turnExternal.seen = true;
                  if (ev.toolName === 'naby_remember' || ev.toolName.endsWith('__naby_remember')) {
                    rememberCallIds.add(ev.toolCallId);
                  }
                  // Remembered for PostToolUse, whose result event carries only
                  // the id (org-harness-sync §3.5).
                  if (orgHooks.enabled) {
                    orgToolCalls.set(ev.toolCallId, {
                      toolName: ev.toolName,
                      input: ev.input,
                      ...(ev.subagent?.agentId ? { agentId: ev.subagent.agentId } : {}),
                    });
                  }
                  // tool_use must reach the client BEFORE its result so the UI
                  // has a call to merge the result into.
                  ctx.emit({
                    type: 'assistant',
                    message: {
                      role: 'assistant',
                      model: modelLabel,
                      content: [
                        {
                          type: 'tool_use',
                          id: ev.toolCallId,
                          name: ev.toolName,
                          input: ev.input ?? {},
                          // WHO ran it, when the backend says a subagent did.
                          // Carried on the BLOCK (not the message) because the
                          // attribution is per call, and the client builds one
                          // tool-call row per block: a subagent's calls used to
                          // arrive indistinguishable from the main thread's and
                          // were folded into the same "N tool calls" batch.
                          // Absent = main thread, which is the common case and
                          // the reason this is omitted rather than defaulted.
                          ...(ev.subagent
                            ? {
                                agent_id: ev.subagent.agentId,
                                ...(ev.subagent.agentType
                                  ? { agent_type: ev.subagent.agentType }
                                  : {}),
                                ...(ev.subagent.parentToolCallId
                                  ? { parent_tool_use_id: ev.subagent.parentToolCallId }
                                  : {}),
                              }
                            : {}),
                        },
                      ],
                    },
                    session_id: sessionId,
                  });
                  break;
                }

                case 'gate_result': {
                  // A DENY terminates the call inside the runtime — no
                  // tool_result event follows — so surface the denial here or the
                  // UI would spin on a permanently loading tool call.
                  if (ev.decision === 'deny') {
                    emitToolResult(
                      ev.toolCallId,
                      `Not run: ${ev.reason ?? 'no reason given'}`,
                      true,
                    );
                  }
                  break;
                }

                case 'tool_result': {
                  // memory-auto-apply R10: `naby_remember`'s structured half rides
                  // the live stream too, so the chat can show "기억하는 중…" on the
                  // call at once instead of after the transcript reconciles.
                  const rememberData =
                    rememberCallIds.has(ev.toolCallId) && ev.output.data !== undefined ? ev.output.data : undefined;
                  emitToolResult(ev.toolCallId, ev.output.content, ev.isError, rememberData);
                  // PostToolUse (§3.5): an EXECUTED call — a denied one never gets
                  // here (no tool_result follows a deny). Fire-and-forget.
                  const requested = orgToolCalls.get(ev.toolCallId);
                  if (requested) {
                    orgToolCalls.delete(ev.toolCallId);
                    orgHooks.postToolUse(requested, { content: ev.output.content, isError: ev.isError });
                  }
                  break;
                }

                case 'harness': {
                  // IDENTITY FIRST, then text. A subagent lifecycle event is
                  // deduped per TASK: four research agents running in parallel
                  // all report `system/task_started agent=general-purpose`, so a
                  // label-only key collapsed four delegated runs into one line —
                  // the client then had no way to draw four blocks because it
                  // had only ever been told about one. Keying on the task id
                  // keeps each run's own edges, while still collapsing the
                  // repeats WITHIN a run (progress fires continuously).
                  const key = ev.task
                    ? `${ev.subtype} task=${ev.task.id}${ev.task.status ? ` ${ev.task.status}` : ''}`
                    : ev.detail
                      ? `${ev.subtype} ${ev.detail}`
                      : ev.subtype;
                  if (harnessSeen.has(key)) break;
                  // SDK BOOKKEEPING IS NOT NEWS. Newer Agent SDKs emit status,
                  // token and permission bookkeeping as their own messages; shown
                  // as raw labels ("system/status", "tool_progress") they stacked
                  // up as a column of meaningless chips above the answer.
                  if (!ev.task && isQuietHarnessLabel(ev.subtype)) break;
                  // Task lifecycle has its OWN budget. The generic cap exists to
                  // stop a backend loop from becoming an unbounded transcript,
                  // and it is right for pills; but a turn that delegates widely
                  // would spend the whole allowance on ordinary harness noise
                  // and then silently lose the blocks that carry the actual
                  // work. Both are still bounded.
                  if (ev.task) {
                    if (taskEventsEmitted >= TASK_EVENT_CAP) break;
                    taskEventsEmitted += 1;
                  } else {
                    if (harnessEmitted >= HARNESS_EVENT_CAP) break;
                    harnessEmitted += 1;
                  }
                  harnessSeen.add(key);
                  // `subtype:'harness'` keeps this off the client's existing
                  // system subtypes ('init' / 'task_notification' / 'api_retry'),
                  // each of which has its own handler and its own meaning. The
                  // client turns this into a role:'system' row with
                  // systemEvent.kind 'meta' — the muted one-line bar that already
                  // exists — rather than a conversation bubble.
                  ctx.emit({
                    type: 'system',
                    subtype: 'harness',
                    session_id: sessionId,
                    harness_subtype: ev.subtype,
                    ...(ev.detail ? { harness_detail: ev.detail } : {}),
                    // The lifecycle of ONE delegated run, as structure rather
                    // than prose. The client turns these into a per-subagent
                    // block (started opens it, ended closes it) instead of a
                    // string of near-identical pills; a client that predates
                    // them still renders the pill from the two fields above.
                    ...(ev.task
                      ? {
                          harness_task_id: ev.task.id,
                          harness_task_phase: ev.task.phase,
                          ...(ev.task.agentType
                            ? { harness_task_agent: ev.task.agentType }
                            : {}),
                          // WHICH KIND OF RUN THIS IS. `local_bash` is a
                          // BACKGROUND SHELL JOB and `local_agent` a delegated
                          // subagent; they share every other field, so without
                          // this the client draws a "Subagent" block for a
                          // backgrounded `npm run deploy` — or, before the block
                          // existed, drew nothing and the job ran invisibly.
                          ...(ev.task.taskType
                            ? { harness_task_type: ev.task.taskType }
                            : {}),
                          ...(ev.task.toolCallId
                            ? { harness_task_tool_use_id: ev.task.toolCallId }
                            : {}),
                          ...(ev.task.status ? { harness_task_status: ev.task.status } : {}),
                          // FOREGROUND OR BACKGROUND, for a shell task. Newer
                          // CLIs report every shell command as `local_bash`,
                          // the ones the model waited on included; this is
                          // what keeps those out of the background-job blocks.
                          ...(ev.task.backgrounded !== undefined
                            ? { harness_task_backgrounded: ev.task.backgrounded }
                            : {}),
                          // WHEN the runtime saw this edge. The client's elapsed
                          // clock reads it rather than stamping arrival: a
                          // reconnect replays the run's whole event buffer, and a
                          // client-side clock would restart a ten-minute job's
                          // counter at zero each time.
                          ...(ev.task.observedAt !== undefined
                            ? { harness_task_at: ev.task.observedAt }
                            : {}),
                        }
                      : {}),
                  } satisfies RunEvent);
                  break;
                }

                case 'rate_limit': {
                  // HOW MUCH OF THE SUBSCRIPTION IS LEFT (specs/claude-multi-
                  // account.md §4.3). The client half of this has been complete
                  // for a while — `useChatStream` has a `rate_limit_event`
                  // handler and `TokenUsageBar` renders the status colours and the
                  // reset countdown — and the server simply never sent one, so
                  // the display sat dark. This case is the missing wire.
                  //
                  // Emitted RAW and unconditionally: no dedupe and no cap, unlike
                  // the harness case above. Those exist because a backend loop can
                  // emit the same label thousands of times, whereas this event
                  // fires when the limit information CHANGES — a handful of times
                  // in a long run at most — and it is a REPLACEMENT, not an
                  // addition. The client `setRateLimitInfo`s the newest one, so
                  // suppressing a repeat would only ever hold back the freshest
                  // reading, and capping it would freeze the display at whatever
                  // was true earlier in the turn.
                  //
                  // The shape and the field renaming live in
                  // `toRateLimitRunEvent`, beside `toSdkUsage`, so both are
                  // assertable without a live subscription.
                  ctx.emit(toRateLimitRunEvent(ev, sessionId));
                  break;
                }

                case 'error': {
                  errorMessage = ev.message;
                  // The engine's stable code rides along so the chat can show
                  // localized, actionable copy (client runErrorCopy); `error`
                  // stays the raw text, the fallback and the log's record.
                  ctx.emit({
                    type: 'error',
                    error: ev.message,
                    ...(ev.code ? { code: ev.code } : {}),
                    session_id: sessionId,
                  });
                  break;
                }

                case 'result': {
                  sawResult = true;
                  usage = ev.usage;
                  // Per-run totals (P3-M3c): the client gets ONE result for the
                  // whole goal, so tokens and cost are summed across steps. A
                  // single-step run sums exactly one step — the same numbers a
                  // pre-M3c turn reported.
                  accUsage.inputTokens += ev.usage?.inputTokens ?? 0;
                  accUsage.outputTokens += ev.usage?.outputTokens ?? 0;
                  accUsage.cachedInputTokens += ev.usage?.cachedInputTokens ?? 0;
                  accCostUsd += ev.costUsd ?? 0;
                  // NOT accumulated — see the declaration. The newest reading is
                  // the occupancy the next turn starts from.
                  if (ev.contextTokens !== undefined) contextTokens = ev.contextTokens;
                  // Same rule as the reading itself: the newest wins, because the
                  // denominator has to describe the same call the numerator does.
                  if (ev.contextModel !== undefined) contextModel = ev.contextModel;
                  if (ev.contextBetas !== undefined) contextBetas = ev.contextBetas;
                  // Same rule again, and for the same reason: the size the run
                  // reported describes the call the newest reading came from.
                  if (ev.contextWindow !== undefined) reportedContextWindow = ev.contextWindow;
                  // THE STOP DECISION. Taken here because this is the moment both
                  // inputs are known: whether the step used a tool and what it
                  // said. `resolveMaxSteps` collapsed a non-autonomous agent to 1
                  // step, for which the decision is always 'not-autonomous' —
                  // i.e. an ordinary turn cannot accidentally continue.
                  stepDecision = decideAutonomyStep({
                    step,
                    maxSteps,
                    usedTools: stepUsedTool,
                    text: stepText,
                    ok: ev.ok,
                    aborted: ctx.signal.aborted,
                    // P3-M9 (G4): the verification gate, and the only state it
                    // needs. The rule itself is in lib/autonomy.ts so it can be
                    // unit-tested without a model; this passes the run's one bit.
                    verification: { nudgeSent: verifyNudgeSent },
                  });
                  // Spend the nudge the moment it is granted, not when the step it
                  // buys finishes: the decision for THAT step is taken by this same
                  // line, and a nudge still marked unspent would grant a second one.
                  if (stepDecision.reason === 'verify-nudge') verifyNudgeSent = true;
                  // A continuing step must NOT emit `result`: the client ends its
                  // turn on that event, so an intermediate one would close the
                  // bubble and leave the remaining steps streaming into a
                  // finished turn. The step bar (emitted by the loop) is what the
                  // user sees instead; the terminal result comes from the last
                  // step — or from the fallback below if the run is stopped
                  // between steps.
                  // THE SPEECH'S VERDICT, for the round loop (MAC-M2).
                  speechOk = ev.ok;
                  if (stepDecision.proceed) break;
                  // IN A ROUND every speech ends with its own engine `result`, and
                  // none of them is the turn's end: the round emits ONE result
                  // after its last speech (see `runRound`). Totals are already
                  // folded in above.
                  if (roundActive) break;
                  emittedResult = true;
                  ctx.emit({
                    type: 'result',
                    subtype: ev.ok ? 'success' : 'error_during_execution',
                    session_id: sessionId,
                    is_error: !ev.ok,
                    result: ev.ok ? assistantText : (errorMessage ?? 'run failed'),
                    usage: toSdkUsage(accUsage),
                    total_cost_usd: accCostUsd,
                    // THE WINDOW GAUGE (session-context-management §2.1). Three
                    // fields, each omitted rather than zeroed when unknown: an
                    // absence is what the client's fallback keys on, and a 0
                    // would be a number rather than an absence.
                    ...gaugeFields(),
                    ...measureTurn(),
                    num_turns: turns,
                  });
                  break;
                }
              }
          };
          // naby's turn options, built per speech/step from the SAME closures —
          // the autonomy loop below and the round loop (MAC-M2) share them.
          const nabyTurnOptions = (stepUserText: string): Parameters<typeof runTurn>[0] => ({
              engine,
              store,
              sessionId,
              // A routed agent may prefer its own model; else the engine's resolved
              // model (or the provider default). Same field the model switcher uses.
              //
              // `effectiveAgentModel` IS WHAT MAKES `?? modelForEngine` REACHABLE
              // for an agent stored with `auto` (model-auto-routing §4.5). The
              // agent editor's model field is free text, so that string can be in
              // the row; sent as-is the SDK rejects the turn, and read as a
              // preference it would outrank the router on the very turn the user
              // asked the router to decide. Treated as absent, the agent inherits
              // this turn's model — which on an `auto` turn is the routed one, so
              // the stored `auto` gets exactly what it asked for.
              model: (() => {
                const m = effectiveAgentModel(routedAgent?.model) ?? modelForEngine;
                // memory-auto-apply R38: the post-turn review runs on exactly this.
                reviewModel = m;
                noteMemoryTurnModel(m);
                return { providerId, ...(m ? { model: m } : {}) };
              })(),
              // Step 1 is the user's own words; every later step is the harness
              // asking the agent to continue. That prompt is stored as a real user
              // message because it IS what drove the model — the transcript should
              // never imply the user typed something they did not, nor hide what
              // did (it is labelled `[naby autonomy]`).
              //
              // P3-M9: WHICH continuation depends on why the previous step did not
              // end the run. `stepDecision` still holds that step's verdict here —
              // it is only reassigned inside this call's `result` case — so a
              // 'verify-nudge' verdict swaps in the nudge, which asks the agent to
              // CHECK rather than to carry on. Asking an agent that thinks it is
              // finished to "continue toward the goal" only gets the same claim back.
              userText: stepUserText,
              // Multimodal input: hand this turn's images to the runtime, which
              // attaches them (transiently) to the user message so each engine can
              // build a native image block. ImageData -> RuntimeImage (drop the
              // 'base64' discriminant the runtime does not need).
              ...(ctx.images && ctx.images.length > 0
                ? { images: ctx.images.map((im) => ({ media_type: im.media_type, data: im.data })) }
                : {}),
              toolSchemas,
              gate,
              executors,
              signal: ctx.signal,
              // THE NABY LAYER (P3-M14a). The runtime offers this step's LAST
              // assistant block to it before that block reaches the client, the
              // transcript or the log — so what was shown is what was stored (§2
              // principle 3). The `[[DONE]]` marker survives because the port takes
              // it off before the model sees the text and puts it back afterwards;
              // the autonomy stop decision below reads the RESTYLED text, so if
              // that ever stopped working an autonomous run would stop stopping.
              voice,
              // PreCompact / SessionStart(compact) (org-harness-sync §3.5), called by
              // whichever engine compacts, at its own compaction point.
              ...(orgHooks.compaction ? { compaction: orgHooks.compaction } : {}),
              // §3.4 ON THE CLAUDE ENGINE (org-harness-sync §7.5). The SDK's own
              // Bash has no per-command env, so `HARNESS_CLIENT`, the project dir
              // and the cic token go on the CLI process for this step. A function:
              // the engine reads it once when the step starts, so a token removed
              // or a harness switched off is gone from the next step. The ai-sdk
              // engine gets its env per command instead (`commandEnv` above).
              ...(engineId === 'dev-claude' ? { backendEnv: () => orgProcessEnv(orgTurn) } : {}),
              // THE THREE FACTS THE RUNTIME CANNOT SEE (naby-activity-log §3).
              // Routing, the fast-growth flag and what dispatched the turn are all
              // decided here; the runtime stamps them on every record of the turn
              // rather than the shell writing a second, parallel event that could
              // disagree. `runId` groups this run's steps into one request.
              activity: {
                ...(growthSubject ? { agentId: growthSubject.id, agentName: growthSubject.name } : {}),
                ...(sessionFastGrowth ? { fastGrowth: true } : {}),
                step,
                source: typeof ctx.params.source === 'string' ? ctx.params.source : 'chat',
                ...(typeof ctx.params.runId === 'string' ? { runId: ctx.params.runId } : {}),
              },
              // Phase 2.5 (M4): enabled subagents the model may delegate to. The
              // Claude Agent SDK engine maps these to native `agents` (spawned via
              // the gated Task tool); the AI-SDK engine ignores them.
              //
              // THE SAME ROSTER the delegation sink and the system prompt's policy
              // block were built from (§4.2) — gathered once, above the loop, so
              // the prompt cannot name a subagent this input leaves out.
              subagents: turnSubagents,
              // Phase 1.6 / 2.5 (M3): turn-time skill injection. An enabled skill
              // whose trigger matches (or that is always-on) has its instructions
              // appended to the system prompt; a tool-bearing skill participates
              // only when all its tools are in `availableTools`, else it is excluded
              // and counted. Scoped to user + org + this project's cwd (via
              // opts.cwd, set above). Off entirely when no skill is enabled/matches
              // (byte-for-byte no-op).
              // Phase 3 P3-M2: turn-time MEMORY injection (was dormant — the
              // runtime implemented it since Phase 1.5 but no caller wired it). The
              // runtime retrieves confirmed, scope-appropriate memory within this
              // budget and folds it into the system prompt above the engine seam.
              // This is what makes an agent (the persona especially) act on what it
              // has learned. A turn with no confirmed memory is a byte-for-byte
              // no-op. Scoped to user + org + this project's cwd (opts.cwd).
              // P3-M8c: rank what is injected by RELEVANCE to this turn, not by
              // recency alone. `turnText` — the user's words with any `@agent`
              // mention already stripped — is the query on EVERY step, including
              // the autonomy continuation steps: step 2's stored user message is
              // the harness saying "carry on", and ranking memory against that
              // would throw away the only signal about what the work is. A turn
              // whose words match no memory is ordered exactly as before.
              memoryInjection: {
                tokenBudget: MEMORY_TOKEN_BUDGET,
                queryText: turnText,
                userId: DEFAULT_USER_ID,
                orgId: DEFAULT_ORG_ID,
                ...(turnSemantic ? { semanticScores: turnSemantic } : {}),
              },
              onMemoryInjection: (injected) => {
                // memory-auto-apply R13: what this answer was given, for the
                // "기억 N개 반영" line under it (stamped with the turn).
                for (const item of injected.items) turnMemoryIds.add(item.id);
                if (injected.items.length > 0 || injected.droppedForBudget > 0) {
                  console.log(
                    `[engine:naby] memory: injected ${injected.items.length}` +
                      `, dropped-for-budget ${injected.droppedForBudget}`,
                  );
                }
              },
              skillInjection: {
                tokenBudget: SKILL_TOKEN_BUDGET,
                userId: DEFAULT_USER_ID,
                orgId: DEFAULT_ORG_ID,
                availableTools,
                // Named on EVERY step of an autonomous run, for the same reason
                // `queryText` is: the user asked for this row for the work, and
                // step 2's stored user message is the harness saying "carry on".
                ...(namedRows.length > 0 ? { explicitNames: namedRows } : {}),
                // On-demand (org) skills: listed by name + description on their
                // own budget, body preloaded when named — all against the folder
                // pinned above (org-harness-sync §3.3, §4.7). `enabled` is the
                // kill switch as read at turn start, whatever the rows say.
                onDemand: {
                  enabled: orgListed,
                  listingTokenBudget: ORG_SKILL_LISTING_TOKEN_BUDGET,
                  loadBody: orgSkillPreloader(orgTurn),
                },
              },
              onSkillInjection: (injected) => {
                if (injected.skills.length > 0 || injected.excludedForTools > 0) {
                  console.log(
                    `[engine:naby] skills: injected ${injected.skills.length}` +
                      `, excluded-for-tools ${injected.excludedForTools}` +
                      `, dropped-for-budget ${injected.droppedForBudget}` +
                      (namedRows.length > 0 ? `, named ${JSON.stringify(namedRows)}` : ''),
                  );
                }
                const od = injected.onDemand;
                if (od && (od.listed.length > 0 || od.switchedOff > 0 || od.listingDroppedForBudget > 0)) {
                  console.log(
                    `[engine:naby] org skills: listed ${od.listed.length} (${od.listingTokens} tok)` +
                      `, preloaded ${JSON.stringify(od.preloaded.map((p) => p.item.name))}` +
                      `, shadowed ${od.shadowed}, switched-off ${od.switchedOff}` +
                      `, dropped-for-budget ${od.listingDroppedForBudget}` +
                      (orgTurn.pkg ? `, package ${orgTurn.pkg.version}` : ''),
                  );
                }
              },
              // F1-07. runTurn records one usage row per answered turn. It cannot
              // infer either of these — `Engine` is an interface and says nothing
              // about which backend implements it or who pays for it — so the
              // composition root, which chose the engine, supplies them.
              engineId,
              costBasis,
              // THE DIRECTORY THIS TURN IS ABOUT — told to the model (`system`)
              // and to the ENGINE (`cwd`) from the SAME source, in the same
              // conditional, on purpose.
              //
              // These used to be one line, not two: the system prompt announced
              // `ctx.cwd` while the engine was given nothing, so the Agent SDK
              // fell back to the Electron process's cwd — naby's own source
              // checkout — and loaded NABY's `.claude/` harness (CLAUDE.md,
              // hooks) into a chat about someone else's project. The model was
              // told one directory and was standing in another. Full write-up on
              // `EngineRunInput.cwd` in the runtime.
              //
              // `RunCtx.cwd` is documented as "normalized, may be ''", and the
              // empty string is NOT a directory: passing it through would hand
              // the SDK a falsy-but-present value and re-open the same ambiguity.
              // The truthiness guard means no-directory stays UNDEFINED end to
              // end, which the contract defines as "say nothing about a
              // directory" rather than "use the ambient one".
              ...(turnSystem ? { system: turnSystem } : {}),
              // Per-turn instructions, kept out of `system` so the session-long
              // prompt (and the conversation cached behind it) stays identical
              // turn to turn. Every engine still receives it (runTurn appends it).
              ...(() => {
                const t = [orgHookBlock, instructionsReminder].filter(Boolean).join('\n\n');
                return t ? { turnContext: t } : {};
              })(),
              ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
              onEvent: translateEvent,
          });
          // ---- THE ROUND (multi-agent-chat §8.2–§8.3, MAC-M2) -----------------
          //
          // A DIFFERENT LOOP from the autonomy one below: that one continues one
          // agent step by step; this one changes SPEAKER. The state machine — who
          // speaks next, the limits, the proposal — is `participantRound.ts`; this
          // closure supplies its effects from the turn already assembled above:
          //
          //   naby's speech       `nabyTurnOptions` (the same system prompt, tools,
          //                       gate, memory and voice as any naby turn; maxSteps
          //                       is already 1 here, §8.9)
          //   a participant's     the same engine, event translation and policy
          //                       gate, with its own system prompt, tools, model
          //                       and read-only memory, and NO growth, learning,
          //                       check-ins or subagents (§8.3, R3.8)
          //   the routing call    one tool-less `engine.run` — no store writes
          //   a proposal          the approval bridge (registry + Telegram)
          //
          // ONE `result` for the whole round (the client ends its turn on it), sent
          // after the loop; every speech's own `result` is folded into the totals.
          const runRound = async (): Promise<void> => {
            roundActive = true;
            const hubAgent: RoundAgent = growthSubject
              ? toRoundAgent(growthSubject, '나비')
              : { id: BUILTIN_PERSONA_ID, name: 'naby', displayName: '나비', description: '' };
            const hubSpeaker: MessageSpeaker = { agentId: hubAgent.id, name: hubAgent.name };
            const byId = new Map(registeredParticipants.map((a) => [a.id, a]));
            const mcpToolNames = new Set((mcp?.toolSchemas ?? []).map((t) => t.name));
            const turnImages =
              ctx.images && ctx.images.length > 0
                ? ctx.images.map((im) => ({ media_type: im.media_type, data: im.data }))
                : undefined;
            // This turn's images ride the round's FIRST speech only (they are
            // transient and belong to the user's message, not to every speech).
            let imagesSpent = false;
            const takeImages = () => {
              if (imagesSpent || !turnImages) return {};
              imagesSpent = true;
              return { images: turnImages };
            };
            const speeches: RoundSpeechRecord[] = [];
            const beginSpeech = () => {
              step += 1;
              stepText = '';
              stepUsedTool = false;
              stepTools = [];
              sawPartialText = false;
              speechOk = true;
            };
            // Which persona-level escalation a PROPOSAL follows (D12): naby's own
            // setting, since proposing is naby's decision whatever turn it is in.
            const proposalEscalates = (() => {
              const e = readPersonaAutonomy(store).escalation;
              return e === 'telegram' || e === 'both';
            })();
            // The model a routing call runs on (§8.2, D3): `ROUTE_TIER` through
            // the catalogue the auto router uses, when this session is on `auto`
            // OR on the Claude subscription; otherwise the session's own model.
            //
            // ON THE SUBSCRIPTION IT IS ALWAYS SONNET, AND TOOLLESS (v1.48.27).
            // The call picks a speaker from a short JSON brief; it runs on every
            // user message and again between speakers. On the session's model it
            // ran on fable/opus, and through the turn's engine it carried the
            // CLI's whole built-in tool list (~22k tokens), so each pick cost as
            // much as a short turn — measured at ~$0.35 a call on fable. The
            // routing decision does not need either.
            const routeOnSubscription = engineId === 'dev-claude';
            const routeModel =
              autoRequested || routeOnSubscription
                ? modelValueForTier(store, ROUTE_TIER)
                : effectiveAgentModel(modelForEngine);
            const routeEngine: Engine = routeOnSubscription
              ? new ClaudeAgentSdkEngine({ toolless: true, ...(claudeAccountId ? { accountId: claudeAccountId } : {}) })
              : engine;

            // The model call itself is `invokeRoute` (defined where the turn
            // starts, so the first call can be prefetched); this adds the
            // accounting, which needs the round's totals.
            const accountRoute = (r: RawRouteCall): RouteCallResult => {
              const { text, partial, usage: callUsage, costUsd: callCost, served, ok, startedAt: startedRoute } = r;
              const inputTokens = callUsage?.inputTokens ?? 0;
              const outputTokens = callUsage?.outputTokens ?? 0;
              const cachedInputTokens = callUsage?.cachedInputTokens ?? 0;
              // §8.6: the routing call is not a `runTurn`, so no usage row appears
              // by itself — it is written here, so the cost total includes it.
              if (inputTokens > 0 || outputTokens > 0 || cachedInputTokens > 0) {
                try {
                  store.appendUsage(sessionId, {
                    at: Date.now(),
                    engine: engineId,
                    providerId,
                    model: served,
                    inputTokens,
                    outputTokens,
                    cachedInputTokens,
                    costBasis,
                    ...(callCost !== undefined ? { reportedCostUsd: callCost } : {}),
                  });
                } catch (e) {
                  console.log(`[engine:naby] routing usage not recorded: ${e instanceof Error ? e.message : String(e)}`);
                }
                logActivity('usage', {
                  sessionId,
                  agentId: hubAgent.id,
                  agentName: hubAgent.name,
                  source: 'participant-route',
                  engine: engineId,
                  providerId,
                  model: served,
                  inputTokens,
                  outputTokens,
                  cachedInputTokens,
                  costBasis,
                  durationMs: Date.now() - startedRoute,
                  ...(callCost !== undefined ? { reportedCostUsd: callCost } : {}),
                });
                accUsage.inputTokens += inputTokens;
                accUsage.outputTokens += outputTokens;
                accUsage.cachedInputTokens += cachedInputTokens;
                accCostUsd += callCost ?? 0;
              }
              if (!ok && !text && !partial) throw new Error(r.error ?? 'routing call failed');
              return { text: text || partial, inputTokens, outputTokens };
            };
            const routeCall = async (system: string) => accountRoute(await invokeRoute(routeEngine, routeModel, system));
            // THE REVIEW GATE'S CALLS (multi-agent-chat §8.17): a checklist and a
            // verdict, each a short JSON answer — the cheapest tier does them. Same
            // engine and accounting as a routing call; on a session's own model
            // (an API key, not auto) they run on that model, as routing does.
            const reviewModel =
              autoRequested || routeOnSubscription ? modelValueForTier(store, 'haiku') : effectiveAgentModel(modelForEngine);
            const reviewCall = async (system: string) => accountRoute(await invokeRoute(routeEngine, reviewModel, system));
            // The prefetched first call (see `routePrefetch`) is accounted whether
            // or not the round ends up using it: its tokens were spent either way.
            const prefetchedRoute = routePrefetch
              ? { system: routePrefetch.system, result: routePrefetch.raw.then(accountRoute) }
              : undefined;
            // Unused (a different prompt by now), its failure must not surface as
            // an unhandled rejection; a used one is awaited by the round.
            prefetchedRoute?.result.catch(() => undefined);

            const propose = (agent: RoundAgent, reason: string): Promise<ProposalOutcome> => {
              const approvalId = `${sessionId}:participant.add:${agent.id}:${randomUUID()}`;
              const input = {
                agentId: agent.id,
                name: agent.name,
                displayName: agent.displayName,
                ...(agent.avatar ? { avatar: agent.avatar } : {}),
                description: agent.description,
                reason,
              };
              return new Promise<ProposalOutcome>((resolve) => {
                let settled = false;
                const settle = (outcome: ProposalOutcome, why?: string) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(timer);
                  ctx.signal.removeEventListener('abort', onAbort);
                  unregisterApproval(approvalId);
                  const decision = outcome === 'allow' ? 'allow' : 'deny';
                  if (proposalEscalates) {
                    void finishEscalation({
                      store,
                      approvalId,
                      decision,
                      ...(decision === 'deny' && why ? { reason: why } : {}),
                    });
                  }
                  logActivity('approval_resolved', {
                    sessionId,
                    agentId: hubAgent.id,
                    approvalId,
                    toolName: 'participant.add',
                    decision,
                    outcome,
                  });
                  ctx.emit({ type: 'approval_resolved', approvalId, decision, session_id: sessionId });
                  resolve(outcome);
                };
                const onAbort = () => settle('abort', 'turn was stopped before approval');
                const timer = setTimeout(() => settle('timeout', 'approval request timed out'), APPROVAL_TTL_MS);
                if (ctx.signal.aborted) return onAbort();
                ctx.signal.addEventListener('abort', onAbort);
                // The SAME registry a tool approval uses (R3.9): the inline card's
                // `approval.resolve` and a Telegram button both land on `settle`.
                registerApproval(
                  approvalId,
                  (d) => settle(d.behavior === 'allow' ? 'allow' : 'deny', d.behavior === 'deny' ? d.reason : undefined),
                  Date.now(),
                  { toolName: 'participant.add' },
                );
                announceNeedsYou({ id: approvalId, sessionId, reason: 'approval' });
                logActivity('approval_requested', {
                  sessionId,
                  agentId: hubAgent.id,
                  approvalId,
                  toolName: 'participant.add',
                  input,
                  escalatedToTelegram: proposalEscalates,
                  askedBy: 'participant_proposal',
                });
                ctx.emit({
                  type: 'approval_request',
                  approvalId,
                  tool_name: 'participant.add',
                  input,
                  session_id: sessionId,
                  source: 'participant_proposal',
                  reason,
                });
                if (proposalEscalates) {
                  void escalateApproval({
                    store,
                    approvalId,
                    toolName: 'participant.add',
                    input,
                    now: Date.now(),
                    ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
                  });
                }
              });
            };

            /** A participant's speech, assembled per §8.3. */
            const participantTurnOptions = (agent: Agent, i: ParticipantSpeakInput) => {
              // Read tolerantly (review finding 6): a stored profile that no longer
              // passes the gate speaks with the default profile, and says so in the
              // activity log, rather than failing the round.
              const { profile, fallback: profileFallback } = readParticipantProfile(agent);
              if (profileFallback) {
                console.warn(`[engine:naby] participant @${agent.name}: default profile used (${profileFallback})`);
                logActivity('participant_route', {
                  sessionId,
                  agentId: agent.id,
                  agentName: agent.name,
                  note: 'profile-fallback',
                  reason: profileFallback,
                });
              }
              // §8.14 (MAC-M7, 2026-10-19 user rule): the participant's permission
              // LEVEL is resolved against this turn's toolset per call —
              // `toolTierOf` with the MCP servers' own read-only declarations — so
              // a tool that appeared since the participant was saved joins its
              // level unedited. Inside the level a call runs WITHOUT asking (the
              // level is the user's grant); outside it the call ASKS. So the speech
              // is offered every tool except naby's own — an out-of-level tool has
              // to be callable to be asked about.
              // The row as of now: an out-of-level tool the user allows is
              // remembered (R10.7) and the next call in this speech reads it.
              let liveAgent: Agent = agent;
              const inLevel = (bare: string) => participantMayUseTool(bare, liveAgent, mcpToolNames, mcpAnnotations);
              const askEveryTime = participantPermissionOf(agent).approval === 'always';
              const pSchemas = toolSchemas.filter((t) => participantMayBeOffered(normalizeToolName(t.name)));
              const pExecutors: Record<string, Executor> = {};
              for (const t of pSchemas) {
                const ex = executors[t.name];
                if (ex) pExecutors[t.name] = ex;
              }
              const planOnly = profile.guardrails.permissionMode === 'plan' || planMode;
              // The refusal names whichever switch made this speech read-only:
              // the chat's plan mode wins (the user can lift it from the chat
              // header); otherwise it is the participant's own permission mode,
              // which lives in its editor, so the reason names the participant.
              const floor = phase1HarnessFloor(
                runtimeToolNames,
                planMode ? { cause: 'plan-mode' } : { cause: 'participant-plan', participant: agent.name },
              );
              // THE PARTICIPANT GATE, minus the stage contract and minus growth:
              //
              //   naby's own tools          → refused (capability)
              //   plan mode                 → the read-only floor still refuses
              //   org hook deny             → refused
              //   the user's policy `deny`  → refused, nobody asked
              //   in level, switch off      → the user's rules only (`ask` asks
              //                               once); no baseline prompt or floor
              //   out of level, or switch   → the user is asked — ONCE: a policy
              //   "ask me every time" on      or hook prompt for the same call
              //                               counts. Nobody to ask (no card, no
              //                               Telegram escalation) → refused.
              let subagentsLaunched = 0;
              const participantGate: Gate = async (call) => {
                const bare = normalizeToolName(call.toolName);
                if (!participantMayBeOffered(bare)) {
                  console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (naby only, @${agent.name})`);
                  return {
                    behavior: 'deny',
                    reason: `participant @${agent.name} cannot use naby's own tools`,
                    refusal: 'capability',
                  };
                }
                // §8.9 (2026-12-09): subagents yes — foreground, and a bounded
                // number per speech. The count is taken here, on the way in, so a
                // parallel batch cannot slip past it.
                const subagentRefusal = participantSubagentRefusal(bare, call.input, subagentsLaunched);
                if (subagentRefusal) {
                  console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (subagent limit, @${agent.name})`);
                  return { behavior: 'deny', reason: subagentRefusal, refusal: 'capability' };
                }
                if (isSubagentTool(bare)) subagentsLaunched += 1;
                if (planOnly) {
                  const d = await floor(call);
                  if (d.behavior === 'deny') return d;
                }
                const hooked = await orgHookGate(call, false);
                if (hooked) return hooked;
                const outside = !inLevel(bare);
                const plan = participantCallPlan({
                  inLevel: !outside,
                  approval: askEveryTime ? 'always' : 'auto',
                  policyEffect: resolvePolicyEffect(policyRules, bare),
                  reachable: participantApprovalReachable(turnSource, escalateToTelegram || personaEscalates()),
                });
                if (plan === 'refuse') {
                  hookOpinions.delete(call.toolCallId);
                  console.log(
                    `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → deny (@${agent.name} must ask, no approval channel)`,
                  );
                  return {
                    behavior: 'deny',
                    reason: participantUnreachableReason(call.toolName, agent.name, outside),
                    refusal: 'capability',
                  };
                }
                const decision = await participantGated
                  .gate(call)
                  .finally(() => hookOpinions.delete(call.toolCallId));
                console.log(`[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → ${decision.behavior} (@${agent.name})`);
                const entry = participantGated.log[participantGated.log.length - 1];
                if (entry) deps.onGateDecision?.(entry);
                if (plan !== 'ask' || decision.behavior === 'deny' || askedCallIds.has(call.toolCallId)) return decision;
                const asked = await requestApproval(call, {
                  source: outside ? 'participant_outside' : 'participant_always',
                });
                console.log(
                  `[engine:naby] gate: ${call.toolName} (${call.toolCallId}) → ${asked.behavior} (@${agent.name} ${outside ? 'outside its level' : 'asks every time'})`,
                );
                // R10.7 (2026-10-19 user decision): an ALLOWED out-of-level call is
                // remembered for this participant — in the app or over Telegram,
                // both settle this approval — so the same tool does not ask again.
                // A refusal is not remembered; with "ask me every time" on nothing
                // is recorded (`withApprovedTool` refuses it).
                if (asked.behavior === 'allow' && outside && !askEveryTime) {
                  liveAgent = recordApprovedTool(store, agent.id, bare) ?? liveAgent;
                  logActivity('participant_route', {
                    sessionId,
                    agentId: agent.id,
                    agentName: agent.name,
                    note: 'tool-approved',
                    toolName: bare,
                  });
                }
                // An approval keeps the policy's own decision (an org hook's input
                // rewrite rides on it); a refusal is the user's.
                return asked.behavior === 'allow' ? decision : asked;
              };
              const inSessionNames = registeredParticipants
                .filter((a) => activeParticipantIds.has(a.id))
                .map((a) => a.name);
              const matched = matchKnowledgeKeywords(profile, `${turnText}\n${i.brief}`);
              const system = [
                shellNote,
                composeParticipantSystem(
                  profile,
                  { name: agent.name, ...(agent.description ? { description: agent.description } : {}), systemPrompt: agent.systemPrompt },
                  { names: [hubAgent.name, ...inSessionNames], hubName: hubAgent.name },
                  matched,
                ),
                // The user's standing instructions — a participant works for the
                // same user (2026-11-26). Last, like naby's own block.
                withDelegatedInstructions(undefined, userInstructionsText),
                // How to use the Aside tools, when this speech is offered them
                // (lib/asideUsage.ts, 2026-11-27).
                participantRunnerOf(profile) ? '' : asideUsageNote(pSchemas.map((t) => t.name)),
                // Subagents exist only where the Agent SDK runs the speech.
                engineId === 'dev-claude' && !participantRunnerOf(profile) ? PARTICIPANT_SUBAGENT_NOTE : '',
              ]
                .filter(Boolean)
                .join('\n\n');
              const sessionModel = effectiveAgentModel(modelForEngine);
              const picked = resolveParticipantModel(engineId, effectiveAgentModel(agent.model), sessionModel);
              if (picked.fallbackFrom) {
                logActivity('participant_route', {
                  sessionId,
                  agentId: agent.id,
                  agentName: agent.name,
                  note: 'model-fallback',
                  requested: picked.fallbackFrom,
                  used: picked.model ?? '(engine default)',
                });
              }
              const pAvailable = engineId === 'dev-claude'
                ? [
                    ...pSchemas.map((t) => t.name),
                    // Out-of-level built-ins are offered too: the gate asks for them.
                    ...[...OBSERVATION_BUILTINS, ...DANGEROUS_BUILTINS].filter((b) => participantMayBeOffered(b)),
                  ]
                : pSchemas.map((t) => t.name);
              // ON AGY (specs/agy-subagent.md §4.3): the same speech — system,
              // brief, history view, gate, speaker, memory scope — run by the
              // user's Antigravity CLI instead of this turn's engine. agy brings
              // its own tools; each permission request it raises is mapped onto
              // naby's vocabulary and judged by `participantGate` above, so the
              // level, the user's rules, plan mode and the approval card apply.
              const onAgy = participantRunnerOf(profile);
              const agyRunner = onAgy ? agyRunnerFor(store) : undefined;
              if (onAgy) {
                console.log(
                  `[engine:naby] participant @${agent.name}: runner agy (${agyRunner?.ok ? agyRunner.binary : agyRunner?.reason})`,
                );
              }
              const speechEngine: Engine = !onAgy
                ? engine
                : agyRunner?.ok
                  ? new AgyAcpEngine({ binary: agyRunner.binary })
                  : unavailableEngine(agyRunner && !agyRunner.ok ? agyRunner.reason : 'Antigravity CLI is not available.');
              return {
                engine: speechEngine,
                store,
                sessionId,
                model: onAgy
                  ? { providerId: AGY_PROVIDER_ID, ...(onAgy.model ? { model: onAgy.model } : {}) }
                  : { providerId, ...(picked.model ? { model: picked.model } : {}) },
                userText: i.brief,
                ...takeImages(),
                toolSchemas: onAgy ? [] : pSchemas,
                executors: onAgy ? {} : pExecutors,
                gate: participantGate,
                signal: ctx.signal,
                system,
                ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
                speaker: { agentId: agent.id, name: agent.name },
                routing: {
                  from: hubSpeaker,
                  kind: 'delegate' as const,
                  targetAgentId: agent.id,
                  targetName: agent.name,
                  reason: i.reason,
                  brief: i.brief,
                },
                hub: hubSpeaker,
                assistantRouting: (text: string) =>
                  mentionsHub(text, hubAgent.name)
                    ? { kind: 'return' as const, reason: 'asked', targetAgentId: hubAgent.id, targetName: hubAgent.name }
                    : undefined,
                // D6: READ-ONLY, and only the participant's own scope. No
                // learning sink, no check-in sink, no `naby_remember` (R3.8).
                memoryInjection: {
                  tokenBudget: MEMORY_TOKEN_BUDGET,
                  taskType: 'chat',
                  queryText: i.brief,
                  userId: DEFAULT_USER_ID,
                  orgId: DEFAULT_ORG_ID,
                  scopes: [agent.memoryScope],
                },
                skillInjection: {
                  tokenBudget: SKILL_TOKEN_BUDGET,
                  userId: DEFAULT_USER_ID,
                  orgId: DEFAULT_ORG_ID,
                  availableTools: pAvailable,
                  explicitNames: profile.skills,
                  explicitOnly: true,
                },
                engineId: onAgy ? AGY_PROVIDER_ID : engineId,
                costBasis: onAgy ? ('subscription' as const) : costBasis,
                activity: {
                  agentId: agent.id,
                  agentName: agent.name,
                  source: 'participant',
                  step,
                  ...(typeof ctx.params.runId === 'string' ? { runId: ctx.params.runId } : {}),
                },
                ...(orgHooks.compaction ? { compaction: orgHooks.compaction } : {}),
                ...(engineId === 'dev-claude' && !onAgy ? { backendEnv: () => orgProcessEnv(orgTurn) } : {}),
                onEvent: translateEvent,
              };
            };

            const result = await runParticipantRound({
              ...(hostAbilities.length ? { hostAbilities } : {}),
              ...(hostOwns ? { hostOwns } : {}),
              store,
              sessionId,
              hub: hubAgent,
              userText: turnText,
              mentions: participantMentions,
              registered: registeredParticipants.map((a) => toRoundAgent(a)),
              settings: participantSettings,
              recent: () => {
                try {
                  return recentForRoute(store.getMessages(sessionId), hubAgent.name);
                } catch {
                  return [];
                }
              },
              writeUserRow: () => {
                store.appendMessage(sessionId, { role: 'user', content: turnText });
              },
              runNabyTurn: async (i) => {
                beginSpeech();
                const { images: _ignored, ...base } = nabyTurnOptions(turnText);
                void _ignored;
                await runTurn({
                  ...base,
                  ...takeImages(),
                  ...(i.handoff
                    ? {
                        userText: i.handoff.content,
                        routing: {
                          from: hubSpeaker,
                          kind: 'delegate' as const,
                          targetAgentId: hubAgent.id,
                          targetName: hubAgent.name,
                          reason: i.handoff.reason,
                        },
                      }
                    : {}),
                  // R3.7: naby is told what the labelled participant lines are,
                  // plus the round's progress so far (§8.15 R11.2) and the limit
                  // notice when a proposal limit stopped the round.
                  // The rules are the same every step; the round's progress and a
                  // limit notice are this step's own, so they ride as turn context
                  // and naby's system prompt stays the same across the round.
                  system: [base.system, HUB_ROUND_RULES].filter(Boolean).join('\n\n'),
                  ...(() => {
                    const t = [base.turnContext, i.progress, i.note].filter(Boolean).join('\n\n');
                    return t ? { turnContext: t } : {};
                  })(),
                  hub: hubSpeaker,
                  activity: { ...base.activity, step },
                });
                speeches.push({ agent: hubAgent, persona: true, text: stepText });
                return { text: stepText, ok: speechOk, toolCalls: stepTools.length, tools: [...stepTools] };
              },
              // THE QUICK WRAP-UP (participants.quickWrapup): naby's closing line
              // posted with no model turn. Stored and rendered exactly as a turn's
              // own complete text would be — the same assistant row (no speaker:
              // naby's speech never carries one) and the same text event.
              sayNabyLine: async (text) => {
                beginSpeech();
                store.appendMessage(sessionId, { role: 'assistant', content: text });
                logActivity('assistant_text', {
                  sessionId,
                  agentId: hubAgent.id,
                  agentName: hubAgent.name,
                  step,
                  source: 'chat',
                  text,
                  quickWrapup: true,
                  ...(typeof ctx.params.runId === 'string' ? { runId: ctx.params.runId } : {}),
                });
                translateEvent({ kind: 'text', role: 'assistant', text });
                speeches.push({ agent: hubAgent, persona: true, text });
              },
              runParticipantTurn: async (i) => {
                const agent = byId.get(i.agent.id);
                if (!agent) return { text: '', ok: false };
                // The roster may have grown this round (an approved proposal).
                activeParticipantIds.add(agent.id);
                beginSpeech();
                currentSpeaker = { id: agent.id, name: agent.name, displayName: i.agent.displayName };
                try {
                  await runTurn(participantTurnOptions(agent, i));
                } finally {
                  currentSpeaker = undefined;
                  // memory-auto-apply R4: a participant's words are now in the
                  // round naby continues — outside content for its memory writes.
                  turnExternal.seen = true;
                }
                speeches.push({ agent: i.agent, persona: false, text: stepText });
                return { text: stepText, ok: speechOk, toolCalls: stepTools.length, tools: [...stepTools] };
              },
              routeCall,
              reviewCall,
              ...(prefetchedRoute ? { prefetchedRoute } : {}),
              propose,
              // §8.13 R9.5: a proposal that brought a participant in settles a
              // pending recommendation of the same participant.
              onJoined: (agentId) => {
                closeRecommendationsOnJoin(store, sessionId, agentId);
              },
              onDeclined: (agentId) => {
                closeRecommendationsOnDecline(store, sessionId, agentId);
              },
              ...(typeof ctx.params.runId === 'string' ? { roundId: ctx.params.runId } : {}),
              emit: (e) => ctx.emit({ ...e, session_id: sessionId } as unknown as RunEvent),
              log: (kind, fields) =>
                logActivity(kind, { sessionId, agentId: hubAgent.id, agentName: hubAgent.name, ...fields }),
              signal: ctx.signal,
            });
            console.log(
              `[engine:naby] participants: round ended (${result.endedBy}, ${result.speeches} speech(es), ` +
                `${result.proposals} proposal(s)${result.loop ? `, repetition hint: ${result.loop.kind}` : ''})`,
            );
            // THE ROUND'S ONE `result` (the client ends its turn on it). Skipped on a
            // stop: the fallback below reports a stopped run the way it always has.
            if (!ctx.signal.aborted && sawResult) {
              emittedResult = true;
              const ok = result.lastOk && !errorMessage;
              const text = roundResultText(speeches);
              assistantText = text;
              ctx.emit({
                type: 'result',
                subtype: ok ? 'success' : 'error_during_execution',
                session_id: sessionId,
                is_error: !ok,
                result: ok ? text : (errorMessage ?? 'run failed'),
                usage: toSdkUsage(accUsage),
                total_cost_usd: accCostUsd,
                ...gaugeFields(),
                ...measureTurn(),
                num_turns: turns,
              });
            }
          };
          if (roundMode) {
            await runRound();
          } else
          do {
            step += 1;
            stepText = '';
            stepUsedTool = false;
            stepTools = [];
            await runTurn({
              ...nabyTurnOptions(
                step === 1
                  ? turnText
                  : stepDecision.reason === 'verify-nudge'
                    ? verificationNudgePrompt(step, maxSteps)
                    : continuationPrompt(step, maxSteps),
              ),
              // The FIRST step's user row is the other session's request (or its
              // reply) — labelled, so the transcript shows a notice and no
              // learner reads it as the user's words (§3.3). Later steps are the
              // harness's own continuation prompts, as on every turn.
              ...(step === 1 && crossSessionTurn ? { crossSession: crossSessionTurn } : {}),
              ...(step === 1 && speechTurn ? { speech: speechTurn } : {}),
              // Store what the user TYPED; expanded `/command` bodies are sent to
              // the model on this turn only, not replayed on every later one.
              ...(step === 1 && typedPromptText !== undefined ? { storedUserText: typedPromptText } : {}),
              // memory-auto-apply R2: and THOSE are labelled too, as is the first
              // row of a turn the harness itself started (a scheduled task, a job
              // report, a kickoff) — so no memory can cite them as the user's words.
              ...(() => {
                const origin: HarnessUserOrigin | undefined =
                  step > 1 ? 'autonomy' : step === 1 && !crossSessionTurn ? harnessOriginOf(turnSource) : undefined;
                return origin ? { harnessOrigin: origin } : {};
              })(),
            });
            // Between steps: tell the user (a muted one-line bar) that the agent
            // is continuing, or why it stopped. Emitted here rather than in the
            // `result` case so it lands after that step's events, and so the
            // reason a run ended is always in the transcript.
            if (autonomous) {
              console.log(`[engine:naby] autonomy: ${stepMarker(step, maxSteps, stepDecision)}`);
              ctx.emit({
                type: 'system',
                subtype: 'harness',
                session_id: sessionId,
                harness_subtype: 'autonomy',
                harness_detail: stepMarker(step, maxSteps, stepDecision),
              } satisfies RunEvent);
            }
            // An abort is re-checked here (not only inside the runtime) so a stop
            // pressed mid-step never buys the agent another one.
          } while (stepDecision.proceed && !ctx.signal.aborted);
        } catch (e) {
          errorMessage = e instanceof Error ? e.message : String(e);
          ctx.emit({ type: 'error', error: errorMessage, session_id: sessionId });
        } finally {
          // Every stdio MCP server is a CHILD PROCESS. Not closing them leaks
          // one process per chat turn, which on a long-lived desktop server is
          // a slow-motion resource exhaustion bug rather than a tidiness issue.
          // `finally` so it happens on the abort and throw paths too.
          await mcp?.closeAll();
          // Stop (org-harness-sync §3.5): the run is over — once per run, not per
          // autonomy step, on every ending (done, stopped, failed). Not awaited.
          orgHooks.stop();
          // The run no longer needs its package folder (§4.7, M4). Released
          // AFTER Stop: the Stop hook holds its own lease for as long as its
          // process runs, so the folder outlives this line exactly as long as
          // something still reads from it.
          orgTurn.release();
        }

        // ---- the automatic independent check (process-factory-principles §7.2)
        //
        // After the run, never inside it: the user already has their answer, and
        // the check reports back in its own turn. Not from a report turn (its
        // source is `background-job`), so check → fix → check cannot loop.
        if (
          projectCwd &&
          nabyOwnsTurn &&
          shouldAutoCheck({
            source: turnSource,
            filesWritten: runWrites.size,
            minFiles: readCheckMinFiles(store),
            hasProject: true,
            canMutate: allowChanges && !planMode,
            ok: !errorMessage,
            aborted: ctx.signal.aborted,
            alreadyRequested: verifyRequested || !!runningIndependentCheck(sessionId),
          })
        ) {
          const id = startIndependentCheck(independentCheckDeps(), {
            request: turnText,
            criteria: readCriteria(store, sessionId)?.criteria ?? [],
            files: [...runWrites],
            trigger: 'auto',
          });
          if (id) console.log(`[engine:naby] independent check ${id} started (${runWrites.size} file(s) written)`);
        }

        // The stream can end without a result — an abort mid-iteration, or a
        // throw out of the engine. The client's turn only ends on `result`, so
        // one is always emitted.
        //
        // P3-M3c: the condition is `emittedResult`, NOT `sawResult`. An autonomous
        // run that was stopped (or threw) right after a step chose to continue HAS
        // seen results — every one of them suppressed on purpose — so keying on
        // `sawResult` would skip the fallback and leave the client's turn spinning.
        if (!emittedResult) {
          const aborted = ctx.signal.aborted;
          const message =
            errorMessage ?? (aborted ? 'Run stopped by user.' : 'Run ended without a result.');
          // The English text stays as it is (the transcript, Telegram and the
          // spikes read it); the code is what the chat translates at render —
          // only when the status line IS the message, never over a real error.
          const endCode = errorMessage ? undefined : aborted ? 'run_stopped' : 'run_no_result';
          if (aborted && !errorMessage) {
            ctx.emit({ type: 'error', error: message, code: 'run_stopped', session_id: sessionId });
          }
          ctx.emit({
            type: 'result',
            subtype: 'error_during_execution',
            session_id: sessionId,
            is_error: true,
            // A stopped autonomous run still did work: report what it managed to
            // say, so the transcript is not just "stopped". Falls back to the
            // status line when there is nothing (the pre-M3c case).
            result: sawResult && assistantText ? `${assistantText}\n\n${message}` : message,
            ...(endCode ? { code: endCode } : {}),
            usage: toSdkUsage(sawResult ? accUsage : usage),
            total_cost_usd: accCostUsd,
            // A stopped or failed run still filled the window with whatever it
            // managed to send, so the last measured reading is reported here too.
            ...gaugeFields(),
            ...measureTurn(),
            num_turns: turns,
          });
        }

        // ---- participant recommendations, fire-and-forget (MAC-M6) --------
        //
        // The turn is over — every event is out — so the sweep reads the
        // transcript as it now stands, this turn's answer included (§8.13 R9.4).
        // Not awaited, never throws: a recommendation is never the turn's
        // problem. Skipped on a stop (the user cut the exchange short).
        if (!ctx.signal.aborted) {
          const sweep =
            deps.recommendationSweep ??
            (deps.resolveModel || deps.devClaudeEngine
              ? undefined
              : (s: Store, o: { sessionId: string }) => {
                  void kickRecommendationSweep(s, o);
                });
          try {
            sweep?.(store, { sessionId });
          } catch (e) {
            console.log(`[engine:naby] recommendation sweep not kicked: ${e instanceof Error ? e.message : String(e)}`);
          }
        }

        // ---- the memory review, queued (memory-auto-apply §2a) -------------
        //
        // The turn is over, so the memories it wrote are queued for review — one
        // call, on this turn's model (R37, R38), in the memory process, never
        // awaited. A turn that wrote nothing costs one indexed read there and no
        // call (R44). It is queued even after a stop: what was written is pending
        // either way, and the user stopping the answer is not the user retracting
        // what they asked naby to remember.
        memoryWork().turnEnded({ ...memoryNotice(), autoApply });

        // ---- the final report (Phase 3, P3-M3b) --------------------------
        //
        // The other half of escalation: the user who approved a step from their
        // phone learns how the turn ENDED without opening the app. Awaited — the
        // turn's events are all emitted by now, and awaiting is what guarantees
        // the message is actually out before the run function returns (a
        // fire-and-forget send can lose the race against process teardown).
        // Never throws (sendTelegramMessage swallows), so it cannot fail a turn.
        //
        // P3-M3c: ONE report per goal, not per step — it is sent after the whole
        // loop, and it says how many steps the agent spent and why it stopped, so
        // "it hit its step cap" is distinguishable from "it finished".
        if (escalateToTelegram) {
          await sendFinalReport(store, {
            ok: emittedResult && sawResult && !errorMessage,
            text: assistantText,
            // Names the session so the sent message becomes a REPLY TARGET
            // (telegram-chat §1.3) — and so a turn the chat itself started is
            // recognized and not reported twice.
            sessionId,
            ...(errorMessage ? { error: errorMessage } : {}),
            ...(routedAgent ? { agentName: routedAgent.name } : {}),
            durationMs: Date.now() - startedAt,
            numTurns: turns,
            ...(autonomous
              ? { steps: step, stepsMax: maxSteps, stopReason: stepDecision.reason }
              : {}),
          });
        }
      },
      // No resolveTitle: titles come from Claude-SDK jsonl transcripts, which
      // this engine does not write.
    },
  };
}

export const nabySpec: EngineSpec = createNabySpec();
