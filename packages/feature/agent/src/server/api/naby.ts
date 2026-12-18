/**
 * `/api/naby` — the runtime's own configuration + reporting surface.
 *
 * WHY AN HTTP ROUTE AND NOT MORE IPC
 * ----------------------------------
 * F1-04 put credentials on the Electron IPC bridge, and that was right: a key is
 * a secret, `safeStorage` lives in the main process, and the renderer must never
 * have a read path to it.
 *
 * NOTHING HERE IS A SECRET. Per-session token counts (F1-07) and the MCP
 * registry (F1-08) are ordinary application data owned by the RUNTIME, and the
 * runtime lives in this Next server, not in main. Routing them through IPC would
 * mean main proxying calls into a store it does not own, and would widen the
 * preload bridge — the one surface F1-04's design says to keep as narrow as
 * possible — for data that has no reason to be privileged.
 *
 * So the split is by SENSITIVITY, not by convenience:
 *   window.naby.credentials / providers  →  IPC, main, secrets
 *   /api/naby                            →  HTTP, this server, no secrets
 *
 * NO KEY MATERIAL CROSSES THIS FILE. `readNabyState` reports which provider is
 * selected and whether a credential RESOLVES; it never reads, returns, or logs
 * the credential itself. MCP entries can carry `env`/`headers` that a user may
 * have put a token in, so those two fields are REDACTED on the way out (see
 * `redactEntry`) — the UI shows that a header exists and its name, never its
 * value.
 */

import { touchProjectAnnounced } from '../lib/projectsChanged';
import { ASIDE_EXEC_TOOL, forgetAside, readAsideState, setAsideEnabled } from '../lib/asideExec';
import { buildHarnessMap, setMcpEnabled, setParticipantConnection, type HarnessMap } from '../lib/harnessMap';
import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import {
  addClaudeAccount,
  applyBuiltinHarnessActivation,
  claudeLoginForAccount,
  claudeLogoutForAccount,
  describeClaudeAccounts,
  describeClaudeLoginForAccount,
  logActivity,
  getRemoteAccessBridge,
  principalOf,
  deviceOf,
  removeClaudeAccount,
  resetClaudeLoginCache,
  setActiveClaudeAccount,
  verifyClaudeAccount,
  activeClaudeAccountId,
  isClaudeAccountId,
  listClaudeAccounts,
  type ClaudeAccountsDescription,
  getCredentialBridge,
  isClaudeAgentSdkAvailable,
  loadMcpToolset,
  clearMcpOAuth,
  readSettings,
  resolveProviderCredential,
  selectEngine,
  summarizeSessionUsage,
  toSelectOptions,
  validateMcpEntry,
  writeSettings,
  CHATGPT_OAUTH_DEFAULT_MODEL,
  CHATGPT_OAUTH_LABEL,
  CHATGPT_OAUTH_PROVIDER_ID,
  getChatgptOauthBridge,
  getChatgptTokenSource,
  isChatgptOauthEnabled,
  DEFAULT_USER_ID,
  BUILTIN_PERSONA_ID,
  parseAgentSidecar,
  probeClaudeModels,
  claudeAgentSdkVersion,
  // WHAT THE SHELL ENVIRONMENT IS DOING TO THE ENGINE (subagent-delegation §4.4).
  // Pure, and it never returns token material: the two credential variables are
  // reported as present and nothing more.
  engineEnvironmentNotes,
  type EngineEnvNote,
  listGoogleModels,
  type ClaudeModelInfo,
  // -- the plan-usage chip (5-hour / 7-day) ---------------------------------
  // Two sources and the rule for combining them. `probeClaudeUsage` asks the
  // Agent SDK through the session naby authenticated (per-account correct by
  // construction); `readClaudeCliUsage` reads Claude Code's own already-fetched
  // cache AND refuses to hand it over unless it provably belongs to the same
  // account. `mergeSubscriptionUsage` keeps whichever window reports less left.
  probeClaudeUsage,
  readClaudeCliUsage,
  mergeSubscriptionUsage,
  SUBSCRIPTION_USAGE_TTL_MS,
  SUBSCRIPTION_USAGE_MAX_STALE_MS,
  type SubscriptionUsage,
  type ClaudeCliUsageReason,
  BOOTSTRAP_DONE_KEY,
  BOOTSTRAP_QUESTIONS,
  answersToMemory,
  parseStyleFingerprint,
  readLearningEnabled,
  STYLE_FINGERPRINT_KEY,
  readUserInstructions,
  writeUserInstructions,
  USER_INSTRUCTIONS_MAX_CHARS,
  STYLE_FINGERPRINT_MIN_SAMPLES,
  type StyleFingerprint,
  shouldOfferBootstrap,
  writeLearningEnabled,
  CLAUDE_CLI_MISSING_HEADLINE,
  type ClaudeInstallHelp,
  type ClaudeLoginAccount,
  type McpEntry,
  type Store,
  type HarnessScope,
  type PolicyEffect,
  type PolicyRule,
  type Agent,
  type AgentInput,
  type AgentKind,
  type AgentEscalation,
  type MemoryScope,
  type RemoteDevice,
  type RequestPrincipal,
} from '../../../../../../../dist/naby-runtime.mjs';
import { getStore } from '../engines/naby';
// "Is anything running anywhere" — the one question the account switch has to ask
// before it may change which subscription answers (claude-multi-account §5.4).
import { anyRunActive } from '../sessionRunHub';
import { approvalMayRemember, resolveApproval, type ApprovalExtras } from '../lib/approvalRegistry';
import { resolveCheckin } from '../lib/checkinRegistry';
import { userDeclinedReason } from '../lib/refusalReasons';
import { growthReport, type GrowthReport } from '../lib/growthRead';
import { safeLearningReport, type LearningReport } from '../lib/learningRead';
import {
  modelReflectionJudge,
  runReflectionSweep,
  type ReflectionSweepResult,
} from '../lib/reflection';
import { correctSpeechTranscript, type SpeechCorrectionResult } from '../lib/speechCorrection';
import { readSpeechSettings, writeSpeechSettings, type SpeechSettings } from '../lib/speechSettings';
// THE TWO SETTINGS-ROW PARSERS, moved out so the model router can read the same
// rows from the engine side without importing this route (model-auto-routing
// §4.5). This file is still their only writer; see the re-export below for why
// the names are also still reachable at `./naby`.
import {
  isClaudeModel,
  modelCacheKey,
  readModelCache,
  readUsageCache,
  usageCacheState,
  writeUsageCache,
  type ModelCatalog,
  type UsageCacheEntry,
} from '../lib/usageCache';
import { exportAgent } from '../lib/agentExport';
import {
  applyImportDecisions,
  decodeImportBytes,
  exportParticipant,
  exportParticipantBundle,
  IMPORTABLE_FORMATS,
  participantToolCatalog,
  participantToolTiers,
  participantToolsByLevel,
  planParticipantImport,
  readDecisions,
} from '../lib/participantImport';
import { applyAgentImport } from '../lib/agentImport';
import type {
  AgentExportResult,
  AgentImportPlan,
  AgentImportReport,
  ImportFormat,
  ImportLoss,
  ImportPlan,
  ParticipantExportResult,
  ParticipantExportReport,
  AgyStatus,
  AgyTestResult,
  Todo,
} from '../../../../../../../dist/naby-runtime.mjs';
import { getTeamsAccessToken, startTeamsLogin, teamsLogout, teamsStatus, type TeamsStatus } from '../lib/teams/auth';
import { writeTeamsConfig } from '../lib/teams/config';
import { probeTeams, type TeamsProbe } from '../lib/teams/graph';
import { recentChats, type ChatSummary } from '../lib/teams/chats';
import { setChatWatched } from '../lib/teams/watch';
import { previewTeamsWipe, wipeTeamsData, type TeamsWipePreview } from '../lib/teams/wipe';
import { todoDetail, type TodoDetail } from '../lib/todoDetail';
import {
  checkMissedTeamsMessages,
  readTeamsNotifyPrefs,
  teamsWatchStatus,
  writeTeamsNotifyPrefs,
  type TeamsCheckResult,
  type TeamsNotifyPrefs,
} from '../lib/teams/watcher';
import {
  briefingCron,
  briefingPrompt,
  draftWithChatTag,
  ensureTeamsBriefingSession,
  ensureTeamsChatSession,
  parseBriefingCron,
  teamsAskPrompt,
  TEAMS_BRIEFING_TASK_KEY,
  TEAMS_PANEL_SCREEN,
  type BriefingSchedule,
} from '../lib/teams/briefing';
import { allChannels, type ChannelSummary } from '../lib/teams/channels';
import { searchTeams } from '../lib/teams/search';
import { fullBackfillStates, readRetentionDays, startFullBackfill, stopKeepAll, syncRoom, syncWatchedRooms, TEAMS_RETENTION_KEY } from '../lib/teams/sync';
import { teamsDb, teamsDbExists, teamsDbFileBytes, type RoomItem } from '../lib/teams/db';
import { readWatchedChats } from '../lib/teams/watch';
import { readAppLanguage } from '../lib/appLanguage';
import { announceProjectSessionsChanged } from '../lib/crossSession';
import { AUTONOMY_STEP_CAP, resolveMaxSteps } from '../lib/autonomy';
import {
  readPersonaAutonomy,
  writePersonaAutonomy,
  type PersonaAutonomy,
} from '../lib/personaAutonomy';
import {
  addParticipantToSession,
  isParticipant,
  listParticipantsWithCounts,
  putParticipant,
  parseParticipantSettingsInput,
  readParticipantSettings,
  seatPinnedParticipants,
  sessionRoster,
  setParticipantPinned,
  uniqueCopyName,
  writeParticipantSettings,
  type ParticipantSettings,
  type ParticipantView,
} from '../lib/participants';
import { readCrossSessionEnabled, writeCrossSessionEnabled } from '../lib/crossSession';
import { writeUiLanguage } from '../lib/appLanguage';
import { agyStatus, readAgySettings, runAgyTest, writeAgySettings, type AgySettings } from '../lib/agyConnection';
import {
  listCrossProjectApprovals,
  readCrossProjectEnabled,
  removeCrossProjectApprovalPair,
  writeCrossProjectEnabled,
  type CrossProjectApprovalRow,
} from '../lib/crossProject';
import {
  closeRecommendation,
  pendingRecommendationViews,
  type RecommendationView,
} from '../lib/participantRecommend';
import {
  readTelegramConfig,
  writeTelegramConfig,
  redactToken,
  isTelegramReady,
  sendTelegramMessage,
  detectChatId,
  type TelegramConfig,
} from '../lib/telegram';
import {
  ensureListener,
  pauseTelegramListener,
  registerTelegramCommands,
  resetBotCommandRegistration,
  resumeTelegramListener,
  stopTelegramListener,
  telegramListenerDiagnostics,
  type TelegramListenerDiagnostics,
} from '../lib/telegramEscalation';
import {
  findSystemMcpPreset,
  launcherPresets,
  mergeSystemMcpFields,
  readPresetUrl,
  readSystemMcpStatus,
  type SystemMcpPreset,
  type SystemMcpStatus,
} from '../lib/systemMcp';
import { resolveCommandPath } from '../lib/commandPath';

/**
 * Does each launcher preset's CLI resolve on this machine (skill-hub-builtin
 * §2.8)? Asked only by the actions that need the answer — `systemMcp.check` and
 * a launcher preset's own set/remove — never by the GET, because a resolution can
 * cost a login shell and the GET runs on every Settings open.
 */
async function resolveLauncherClis(
  presets: readonly SystemMcpPreset[],
): Promise<Record<string, boolean>> {
  const out: Record<string, boolean> = {};
  for (const preset of presets) {
    if (!preset.launcher) continue;
    out[preset.name] = (await resolveCommandPath(preset.launcher)) !== null;
  }
  return out;
}
// THE ORG HARNESS (specs/org-harness-sync.md, M1). The rules live in the runtime;
// this lib resolves the Skill Hub key from the preset registry and owns the
// background pass. Nothing it returns carries the key or the metrics token.
import {
  ackOrgHarnessUpdate,
  cancelAtlassianLogin,
  ensureOrgHarnessSyncStarted,
  kickOrgHarnessSync,
  orgHarnessKeepUserCopy,
  orgHarnessState,
  orgHarnessUseOrgVersion,
  readConnectionsStatus,
  startAtlassianLogin,
  syncOrgHarnessNow,
  type ConnectionsStatus,
  type OrgHarnessStateView,
} from '../lib/orgHarness';
// BROWSER SIGN-IN FOR ANY REMOTE MCP (specs/mcp-oauth-catalog.md): quick connect,
// the URL check of the add form, and the per-row sign-in. Status words only —
// no token, no client id crosses this route.
import {
  cancelMcpOAuthAction,
  disconnectMcpOAuthAction,
  forgetMcpServer,
  isPresetName,
  probeMcpOAuthAction,
  readMcpOAuthStatusView,
  startMcpOAuthAction,
  type McpOAuthStatusView,
} from '../lib/mcpOAuthServers';
// The key a user-supplied session rename lives under. IMPORTED rather than
// respelled here: it is what the recent-session list reads and what the v1.6.0
// rename writes, and a second copy of the string would be a second source of
// truth for what a session is called — the exact failure `recentSessions` was
// written to end.
import { customTitleKey } from '../state/recentSessions';
import {
  runSessionDraftAction,
  type SessionDraftActionBody,
  type SessionDraftView,
} from '../lib/sessionDrafts';
// The opening turn of a fast-growth session (§3.3b). It loads the engine lazily
// inside itself, so importing it here costs this route nothing at request time.
import { startFastGrowthKickoff } from '../lib/fastGrowthKickoff';
import { continueSessionInNewTab } from '../lib/sessionHandoff';
import { modelHandoffSummarizer } from '../lib/handoffSummary';
// The chat link's rebind (session-context-management §2.2). Pure over the store —
// no poll loop, no network — so importing it here costs nothing.
import { repointLink } from '../lib/telegramChat';

/** How much of a client-supplied session title is kept. A name is a row in a
 *  list, not a description; anything past this is a paragraph in a sidebar. */
const FAST_GROWTH_TITLE_MAX = 60;

// The store is opened on demand and the MCP test path spawns child processes,
// so this must run on the node runtime and must never be statically rendered.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ---------------------------------------------------------------------------
// Model switcher persistence (shell-side, no runtime-bundle change)
// ---------------------------------------------------------------------------
//
// The bottom-bar ModelSwitcher persists its pick under a per-engine SCOPE, using
// the generic setting store directly (the same escape hatch `gate.allowChanges`
// uses), so it never needs a new key in the runtime's typed `writeSettings`. The
// scope is 'dev-claude' for the Claude subscription, the ChatGPT provider id for
// the dev ChatGPT subscription, and the Google provider id for Gemini.
//
// WHAT A SCOPE MEANS, unchanged by the Google addition: the pick is stored under
// `model.selected:<scope>:session:<id>` per session, plus `model.selected:<scope>`
// as the app-wide DEFAULT a brand-new chat starts from (the last pick made
// anywhere). A session that has an id reads only its own key, so picking a model
// in one chat never moves another. The client also threads the pick into each
// turn's payload; these rows are the durable copies that survive a reload.
//
// WHY GOOGLE JOINS THEM AND THE OTHER METERED PROVIDERS DO NOT. The rule was
// "a metered provider's model is a profile setting, not a per-turn pick", and
// it holds wherever a key means ONE model. A Google key opens the whole Gemini
// catalogue at once (`models.list` provider:'google' enumerates it), so "which
// model" is a live choice there in exactly the way it is for a subscription —
// while an Azure key addresses one deployment and Anthropic/OpenAI profiles
// name the one model the user configured.

/** The engine scopes that expose a per-turn model pick. Mirrors modelCatalog.ts. */
const GOOGLE_PROVIDER_ID = 'google';
const MODEL_SCOPES: readonly string[] = [
  'dev-claude',
  CHATGPT_OAUTH_PROVIDER_ID,
  GOOGLE_PROVIDER_ID,
];

/** The setting key a scope's picked model lives under. */
function modelSettingKey(scope: string): string {
  return `model.selected:${scope}`;
}

/**
 * PER-SESSION PICKS. The app-wide key above is now only the DEFAULT a new chat
 * starts from (the last model the user picked anywhere). Once a session has an
 * id, its own pick lives here and nothing another session does can move it —
 * users with several chats open on different models saw every chat follow the
 * last pick. Session ids are opaque; only a conservative charset is accepted so
 * a crafted id cannot address some other setting row.
 */
const SESSION_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
function sessionModelSettingKey(scope: string, sessionId: string): string {
  return `model.selected:${scope}:session:${sessionId}`;
}

/** Read every persisted model pick (absent scope = no pick). */
function readSelectedModels(store: { getSetting(k: string): string | undefined }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const scope of MODEL_SCOPES) {
    const v = store.getSetting(modelSettingKey(scope))?.trim();
    if (v) out[scope] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

/**
 * An MCP entry as it is safe to hand the renderer.
 *
 * `env` (stdio) and `headers` (http/sse) are exactly where a user puts an API
 * token for the MCP server, so their VALUES never leave this process. The KEYS
 * are kept, because "which headers are set" is what the user needs to see to
 * confirm they configured the thing correctly, and a key name is not a secret.
 */
type RedactedMcpEntry = Omit<McpEntry, 'env' | 'headers'> & {
  envKeys?: string[];
  headerKeys?: string[];
};

function redactEntry(entry: McpEntry): RedactedMcpEntry {
  if (entry.transport === 'stdio') {
    const { env, ...rest } = entry;
    return env && Object.keys(env).length > 0 ? { ...rest, envKeys: Object.keys(env) } : rest;
  }
  const { headers, ...rest } = entry;
  return headers && Object.keys(headers).length > 0
    ? { ...rest, headerKeys: Object.keys(headers) }
    : rest;
}

// ---------------------------------------------------------------------------
// "Does this server actually work" — ONE implementation
// ---------------------------------------------------------------------------

/**
 * Connect one configured MCP server and list its tools, then close.
 *
 * The same code path a real turn takes (`loadMcpToolset`), so a green answer here
 * means what a turn would find. It deliberately does not CALL anything:
 * connecting is safe, invoking is the thing the gate exists to mediate.
 *
 * Both `mcp.test` and `systemMcp.test` go through this. A second copy for the
 * presets would be a second thing to keep in step with the loader — and the two
 * would drift on exactly the day the connect semantics changed.
 */
type McpProbeResult =
  | { ok: true; toolCount: number; toolNames: string[] }
  | { ok: false; error: string };

async function probeMcpServer(
  store: Pick<Store, 'listMcpEntries' | 'getSetting' | 'setSetting'>,
  name: string,
): Promise<McpProbeResult> {
  const entry = store.listMcpEntries().find((e) => e.name === name);
  if (!entry) return { ok: false, error: `no MCP server named "${name}"` };
  // The same token store a turn uses (org-harness-sync §3.8): a browser-OAuth
  // entry is probed with the signed-in user's token, and a missing sign-in is
  // reported as such rather than as a 401.
  const load = await loadMcpToolset([entry], { oauth: { store } });
  try {
    const failure = load.failures[0];
    if (failure) return { ok: false, error: failure.message };
    return {
      ok: true,
      toolCount: load.toolSchemas.length,
      toolNames: load.toolSchemas.map((t) => t.name),
    };
  } finally {
    await load.closeAll();
  }
}

// ---------------------------------------------------------------------------
// CO-06 — the DEV-ONLY ChatGPT subscription sign-in, over HTTP (not IPC)
// ---------------------------------------------------------------------------

/**
 * The ChatGPT sign-in status the GET reports, the exact HTTP MIRROR of what the
 * preload `window.naby.chatgptOauth.status()` bridge used to answer over IPC.
 *
 * WHY IT MOVED TO THE SERVER. The chat bottom bar renders inside the project
 * IFRAME, where `window.naby` does not exist — so the IPC-based chip could never
 * even read its status there and thus never appeared. This block lets the chip
 * read status the SAME way `claudeLogin` (above) does: a plain `/api/naby` fetch,
 * which works identically in the iframe. `available` is the dev seal; the rest is
 * read from the vault through the in-process account bridge the Electron main
 * process installs at boot (electron/boot.ts, `installChatgptOauthBridge`).
 *
 * NO TOKEN MATERIAL. `email`/`accountId` are identity LABELS from the JWT; the
 * access/refresh tokens never leave the main process.
 */
export type ChatgptLoginState = {
  /** The dev seal (`isChatgptOauthEnabled()`). Open by default in every launch
   *  (electron/main.ts); false only when the environment shut it explicitly, or
   *  under a plain shell server nobody opened it for — the chip renders nothing
   *  then. */
  available: boolean;
  signedIn: boolean;
  email: string | null;
  accountId: string | null;
};

async function readChatgptLogin(): Promise<ChatgptLoginState> {
  // Same gate as the dedicated sign-in card and `describeProviders`. With the
  // flag off there is nothing to sign in.
  if (!isChatgptOauthEnabled()) {
    return { available: false, signedIn: false, email: null, accountId: null };
  }
  // The vault lives in the main process; the account bridge is the in-process
  // seam it installs (boot.ts). Absent under a plain browser dev server / before
  // boot wired it — report available-but-signed-out rather than fail.
  const bridge = getChatgptOauthBridge();
  if (!bridge) return { available: true, signedIn: false, email: null, accountId: null };
  try {
    const s = await bridge.status();
    return { available: true, signedIn: s.signedIn, email: s.email, accountId: s.accountId };
  } catch {
    // A failed probe keeps the chip in a safe signed-out state; the send path
    // surfaces any real failure with a clearer message than a dot could.
    return { available: true, signedIn: false, email: null, accountId: null };
  }
}

// ---------------------------------------------------------------------------
// GET — what is answering, what it has cost, what MCP servers exist
// ---------------------------------------------------------------------------

export async function readNabyState(
  sessionId: string | null,
  /** Bypass the runtime's 10s login-status cache. Set by an explicit user
   *  "Re-check" only — a user who has just run `claude login` in a terminal must
   *  not be shown a stale answer, but ordinary polls must not defeat the cache
   *  that keeps this off the filesystem. */
  opts: { recheckLogin?: boolean } = {},
): Promise<{
  engine: {
    ok: boolean;
    /** 'dev-claude' | 'ai-sdk' when ok. */
    id?: string;
    /** 'metered' | 'subscription' when ok. */
    costBasis?: string;
    /** The sentence explaining which engine answers, or why none can. */
    summary: string;
  };
  settings: { enginePreference?: string; selectedProvider?: string };
  /** Whether the dev engine exists in THIS build. The UI must not offer a
   *  choice that cannot work — in a packaged app the Agent SDK is excluded. */
  devEngineAvailable: boolean;
  /** Whether the LOCAL Claude sign-in the dev engine runs on is present and
   *  usable — the answer of `claude auth status`, run by the runtime against a
   *  de-shimmed `claude` binary. NOT A SECRET: the CLI reports identity LABELS
   *  (email, org name, plan) and a status word, never token material. */
  claudeLogin: {
    status: string;
    summary: string;
    remedy: string | null;
    cliFound: boolean;
    checkedAt: number;
    relevant: boolean;
    /** WHICH account is signed in. `email`/`orgName` are the REAL identity from
     *  `claude auth status` (the credential file has neither); `null` when signed
     *  out/unknown. Labels only, no secret material. */
    account: ClaudeLoginAccount | null;
    /** HOW TO INSTALL Claude Code on THIS machine, present only when no `claude`
     *  executable was found (`cliFound:false`). The runtime computes it from the
     *  official setup page so the settings UI can render a link and copy buttons
     *  rather than telling the user to "install it" and stopping there. Nothing
     *  here is machine-specific beyond the platform: a docs URL and commands. */
    installHelp: ClaudeInstallHelp | null;
  };
  /** WHICH ENGINE-BEHAVIOUR ENVIRONMENT VARIABLES ARE SET on the machine running
   *  naby (subagent-delegation §4.4), and what each one changes. naby never reads
   *  these to DECIDE anything — it writes the model it wants into the subagent
   *  definition (§2 principle 1) — but the backend is a child process that
   *  inherits this environment, so a `CLAUDE_CODE_SUBAGENT_MODEL` left in a shell
   *  profile silently changes what every delegation runs on. Listing them is how
   *  that stops being silent.
   *
   *  ONLY VARIABLES THAT ARE SET are returned, and the list is empty on a clean
   *  machine — the settings screen then draws nothing. NOT SECRET: the two
   *  credential variables are reported with the literal value `set`, never their
   *  contents, because a token on a settings screen is a token in every
   *  screenshot of it. The client never reads the environment itself. */
  engineEnv: EngineEnvNote[];
  /** MORE THAN ONE CLAUDE SUBSCRIPTION (claude-multi-account §5): the accounts
   *  naby keeps, which one answers turns, and whether this computer can keep them
   *  apart at all. IDS AND LABELS ONLY — the config directory each account lives
   *  in never crosses this boundary (§5.6), because a path that reaches a client
   *  is a path some later endpoint accepts back. Read from the store; no process
   *  is spawned on this path. */
  claudeAccounts: ClaudeAccountsDescription;
  /** CO-06 — the DEV-ONLY ChatGPT subscription sign-in, the HTTP mirror of the
   *  former preload bridge so the chat bottom-bar chip works inside the iframe.
   *  `available` is the dev seal; `signedIn`/`email` come from the vault via the
   *  in-process account bridge. Labels only, never token material. */
  chatgptLogin: ChatgptLoginState;
  /** The app-wide "Allow changes" gate policy (setting `gate.allowChanges`).
   *  `true` (the default when unset) = the agent may edit files / run commands;
   *  `false` = read-only observation. Not a secret. */
  gate: { allowChanges: boolean };
  /** Configured providers, for the selection UI. NO SECRETS: `ready` is the
   *  result of a credential resolution, never the credential. */
  providers: { id: string; label: string; model: string; ready: boolean }[];
  /** The bottom-bar ModelSwitcher's persisted pick per engine SCOPE ('dev-claude'
   *  for the Claude subscription, the ChatGPT provider id for the dev ChatGPT
   *  subscription). A scope is absent when the user has picked nothing (the
   *  engine's own default answers). A model slug is not a secret. */
  selectedModels: Record<string, string>;
  usage: ReturnType<typeof summarizeSessionUsage> | null;
  mcp: RedactedMcpEntry[];
  /** The BUILT-IN presets' connection state, keyed by preset name
   *  (skill-hub-builtin §2.2). Their entries are also present in `mcp` above —
   *  this is the same row read through the one function that answers "is this
   *  connected", so the dedicated System MCP rows and the general list can never
   *  disagree. Nothing here can carry a secret: the shape is a boolean, a status
   *  word, and the values of the fields explicitly marked non-secret. */
  systemMcp: Record<string, SystemMcpStatus>;
  /** THE ORG HARNESS (org-harness-sync §4.3, §4.5, §4.8): whether a Skill Hub key
   *  is configured, whether it is on and why not, the package on disk, the rows,
   *  and the pending same-name-copy notices. Labels and states only — the key,
   *  its hash and the metrics token never appear here. */
  orgHarness: OrgHarnessStateView;
  /** BROWSER-OAUTH ROWS AND QUICK CONNECT (mcp-oauth-catalog §3.1, §3.3): per
   *  OAuth row `{status, pending, lastError}`, and per quick-connect entry its
   *  state and whether its name is taken by another row. No token. */
  mcpOAuth: McpOAuthStatusView;
}> {
  const store = getStore();
  // The first state read after startup schedules the background sync (§4.2):
  // the window is up by the time anyone asks for state, and it runs in the same
  // realm as the engine that applies the rows. Idempotent, no-op in tests.
  ensureOrgHarnessSyncStarted(store);
  const settings = readSettings(store);
  const selection = await selectEngine(toSelectOptions(settings));

  // Profiles come from the credential bridge the Electron main process installs
  // (F1-04). It is absent under the plain CLI / browser dev server, which is not
  // an error — there is simply nothing to choose between, and the UI says so.
  const bridge = getCredentialBridge();
  const profiles = bridge ? await bridge.listProfiles() : [];
  const providers = await Promise.all(
    profiles.map(async (p) => {
      // `ready` asks "would a turn on this provider start" by running the SAME
      // resolution a turn runs. It returns a boolean; the key it looked at
      // never leaves resolveProviderCredential.
      const resolution = await resolveProviderCredential({ providerId: p.id });
      return { id: p.id, label: p.label, model: p.model, ready: resolution.ok };
    }),
  );

  // CO-05 — the DEV-ONLY ChatGPT subscription provider is not a stored credential
  // profile (it authenticates by OAuth, not an API key), so it never comes back
  // from `listProfiles()` above. Surface it here so the selection UIs that read
  // this GET — the header EngineSwitcher and the chip's own label/engine-name
  // derivation — can see the provider that a signed-in owner has just chosen.
  //
  // SEAL-GATED: added only when the dev seal is open (`isChatgptOauthEnabled`).
  // With the seal closed — every official/packaged build — it is absent, exactly
  // like the dedicated sign-in card, so it never appears anywhere in a shipped
  // app. `ready` reflects that the vault-backed token SOURCE was installed at
  // boot (the mechanism exists); the header refines selectability against the
  // authoritative `chatgptOauth.status().signedIn` from the preload bridge, the
  // one place that knows whether the owner is actually signed in right now.
  if (isChatgptOauthEnabled()) {
    providers.push({
      id: CHATGPT_OAUTH_PROVIDER_ID,
      label: CHATGPT_OAUTH_LABEL,
      // The engine's default subscription model when the turn requests none.
      model: CHATGPT_OAUTH_DEFAULT_MODEL,
      ready: getChatgptTokenSource() != null,
    });
  }

  return {
    devEngineAvailable: isClaudeAgentSdkAvailable(),
    // Runs `claude auth status` (against a de-shimmed binary) and is cached 10s
    // in the runtime, so ordinary polls do not spawn a process — only a forced
    // re-check (a user action or the post-login poll) bypasses the cache.
    // ABOUT THE ACCOUNT THAT ACTUALLY ANSWERS. With a second Claude account
    // selected, reading the machine's default sign-in here would put one identity
    // in the chip while the turns spent another. This reads the SELECTED account's
    // identity so the chip names whoever will answer the next turn — which, right
    // after a mid-turn switch, is deliberately the new account while the in-flight
    // turn still spends the old one (the §5.4 lag the UI discloses). The id goes
    // in, the runtime resolves the namespace; with none selected this is the
    // original call.
    claudeLogin: await describeClaudeLoginForAccount(
      activeClaudeAccountId(store),
      opts.recheckLogin ? { force: true } : {},
    ),
    // The account list is a settings read, so it rides along with every poll at
    // no cost. The identity of each row is refreshed only when the user (or the
    // post-login poll) asks — `claude-account.verify` — because refreshing three
    // accounts on every GET would be three processes per poll.
    claudeAccounts: describeClaudeAccounts(store),
    // The process environment, read HERE and nowhere else on this path, and passed
    // EXPLICITLY so the seam is visible: the function defaults to `process.env`,
    // but naming it keeps "what is read" at the call site where a reviewer looking
    // for environment reads will find it (and lets a test state its own
    // environment). Cheap — a table walk over a dozen names, no I/O, no process.
    engineEnv: engineEnvironmentNotes(process.env),
    // CO-06 — read from the vault through the in-process account bridge (the exact
    // sibling of claudeLogin's `claude auth status` read). Seal-gated inside.
    chatgptLogin: await readChatgptLogin(),
    // The gate policy is a single global setting. Default ON (allow) when unset —
    // the same default the engine applies, kept in one place here so the UI and
    // the engine can never disagree about what "unset" means.
    gate: { allowChanges: (store.getSetting('gate.allowChanges') ?? 'true') !== 'false' },
    // The bottom-bar model picks, one per engine scope. Persisted shell-side via
    // the generic setting store (the `gate.allowChanges` precedent) so it needs
    // no runtime-bundle change; read here for the two scopes that expose a
    // per-turn model choice — the Claude subscription and the dev ChatGPT one.
    selectedModels: readSelectedModels(store),
    providers,
    engine: selection.ok
      ? {
          ok: true,
          id: selection.engine,
          costBasis: selection.costBasis,
          summary: selection.summary,
        }
      : { ok: false, summary: selection.message },
    settings,
    // No session yet (a brand-new tab) is not an error — it is "nothing has
    // been spent", which the UI renders as an empty state rather than a crash.
    usage: sessionId ? summarizeSessionUsage(store, sessionId) : null,
    mcp: store.listMcpEntries().map(redactEntry),
    systemMcp: readSystemMcpStatus(store),
    orgHarness: orgHarnessState(store),
    mcpOAuth: readMcpOAuthStatusView(store),
  };
}

// ---------------------------------------------------------------------------
// POST — the mutations (F1-08 CRUD + provider selection)
// ---------------------------------------------------------------------------

export type NabyAction =
  | { action: 'settings.set'; enginePreference?: string; selectedProvider?: string }
  // Teams (teams-graph §3): connection status, app ids, sign-in, sign-out, first-login probe.
  | { action: 'teams.status' }
  | { action: 'teams.config.set'; clientId?: string; tenantId?: string }
  | { action: 'teams.login'; method?: 'browser' | 'device' }
  | { action: 'teams.logout'; wipe?: boolean }
  | { action: 'teams.wipe.preview' }
  | { action: 'teams.chatSession.open'; chatId: string; chatName: string }
  | { action: 'teams.channels' }
  | { action: 'teams.search'; query: string; roomIds?: string[] }
  | { action: 'teams.storage' }
  | { action: 'teams.storage.clear'; scope: 'room' | 'older' | 'all'; roomId?: string; olderThanDays?: number }
  | { action: 'teams.note.get'; roomId: string }
  | { action: 'teams.note.item.set'; roomId: string; itemId: string; state: 'wrong' | 'done' | 'open' }
  | { action: 'teams.storage.set'; retentionDays: number }
  | { action: 'teams.backfill'; roomId: string }
  | { action: 'teams.sync.now' }
  | { action: 'teams.keepAll'; roomId: string; keep: boolean }
  | { action: 'teams.briefing.schedule.get' }
  | { action: 'teams.briefing.schedule.set'; enabled: boolean; time?: string; weekdaysOnly?: boolean }
  | { action: 'teams.probe' }
  | { action: 'teams.chats' }
  | { action: 'teams.briefing.open'; chatName?: string }
  | { action: 'teams.notify.get' }
  | { action: 'teams.notify.set'; enabled?: boolean; intervalMin?: number; delayMin?: number; oneOnOne?: boolean; mentions?: boolean; watched?: boolean }
  | { action: 'teams.notify.check' }
  | { action: 'teams.watch.set'; chatId: string; name: string; watched: boolean }
  | { action: 'teams.ask'; kind: 'summary' | 'reply' | 'todos' | 'catchup' | 'search' | 'note'; chatId?: string; name?: string; language?: string; query?: string }
  // The todo list (teams-graph §5.3) — the sidebar's "Todos" popover.
  | { action: 'todos.list'; status?: 'open' | 'done' | 'all'; limit?: number }
  | { action: 'todos.add'; title: string; note?: string; dueAt?: string; projectCwd?: string }
  | { action: 'todos.update'; id: string; status?: 'open' | 'done' | 'dropped'; title?: string; note?: string | null; dueAt?: string | null }
  | { action: 'todos.delete'; id: string }
  | { action: 'todos.detail'; id: string }
  | { action: 'todos.history'; limit?: number }
  | { action: 'gate.set'; allowChanges: boolean }
  // The bottom-bar ModelSwitcher's pick for one engine scope. `model` '' clears it.
  // With `sessionId`, the pick is pinned to that session (and also becomes the
  // default for new chats); without it, only the new-chat default is written.
  | { action: 'model.set'; providerId: string; model: string; sessionId?: string }
  // One session's pick for a scope, or '' when the session has none yet.
  | { action: 'model.get'; providerId: string; sessionId: string }
  | { action: 'claude.login'; email?: string; console?: boolean }
  | { action: 'claude.logout' }
  // MORE THAN ONE CLAUDE SUBSCRIPTION (claude-multi-account §5), shaped after the
  // two actions above because they are the same operations with one difference:
  // WHICH namespace the CLI is pointed at. Every one of them takes an opaque
  // account id and never a path (§5.6).
  //
  //   add     make a namespace, prove the machine keeps namespaces apart, then
  //           start the browser sign-in in it. Does not wait for the user.
  //   verify  ask `claude auth status` in one account's namespace and store what
  //           it says. Also the post-add poll.
  //   select  which account answers turns. GLOBAL, not per session (§5.5), and
  //           REFUSED while any turn is in flight (§5.4).
  //   remove  logout in that namespace FIRST, then delete it.
  | { action: 'claude-account.add'; email?: string; console?: boolean }
  | { action: 'claude-account.verify'; accountId: string }
  | { action: 'claude-account.select'; accountId: string }
  | { action: 'claude-account.remove'; accountId: string }
  // CO-06 — the DEV-ONLY ChatGPT sign-in, mirroring `claude.login`/`claude.logout`.
  | { action: 'chatgpt-oauth.signin' }
  | { action: 'chatgpt-oauth.signout' }
  | { action: 'mcp.upsert'; entry: unknown }
  | { action: 'mcp.remove'; name: string }
  // Approve an agent-proposed MCP server (status:'proposed' -> 'enabled'). A
  // human-only action — the HITL step that lets a credential-bearing, agent-added
  // server actually run. Status-only: it re-reads the STORED entry (secrets
  // intact) so approval never needs the redacted UI to resend them.
  | { action: 'mcp.approve'; name: string }
  | { action: 'mcp.test'; name: string }
  // The BUILT-IN System MCP presets (skill-hub-builtin §2.2). SECRETS ONLY EVER
  // TRAVEL INWARDS: `set` takes the typed values and the SERVER assembles the
  // whole entry from the registry (transport, url/command, header and env names),
  // so the client never has to know — or echo back — anything but what the user
  // typed. Every response is a redacted status; no reply on this route contains a
  // secret field's value.
  //
  // `preset` is a registry name ('skill-hub', 'atlassian'), and `fields` is keyed
  // by the preset's own field ids. A blank value on a configured preset means
  // "keep the stored one" — the merge happens server-side, where the stored
  // secret actually is.
  | { action: 'systemMcp.set'; preset: string; fields?: Record<string, string> }
  | { action: 'systemMcp.test'; preset: string }
  | { action: 'systemMcp.remove'; preset: string }
  // Re-resolve the local CLI of every launcher preset (or just `preset`) and
  // answer the status with `cli` filled in — the card's "check again" (§2.8).
  | { action: 'systemMcp.check'; preset?: string }
  // THE ORG HARNESS (org-harness-sync M1). `get` is the state the GET also carries;
  // `set` is the Settings switch (§4.8 — off disables the org rows and gives back
  // any copy the user set aside, on restores exactly that); `sync` runs one pass
  // now (activation + package + rows) for a "check now" button; the last two are
  // the §4.5 choices for a same-name copy, keyed by skill name.
  | { action: 'orgHarness.get' }
  | { action: 'orgHarness.sync' }
  | { action: 'orgHarness.useOrgVersion'; name: string }
  | { action: 'orgHarness.keepUserCopy'; name: string }
  // ATLASSIAN BROWSER SIGN-IN (org-harness-sync §3.8, M3). `login` starts the
  // loopback listener and answers with the authorization URL for the client to
  // open; the client then polls `orgHarness.get` until `atlassian.loginPending`
  // clears. `cancelLogin` closes the listener.
  | { action: 'atlassian.login' }
  | { action: 'atlassian.cancelLogin' }
  // BROWSER SIGN-IN FOR ANY REMOTE MCP (mcp-oauth-catalog §4.1). `probe` is the
  // add form's URL check and stores nothing; `login` answers with the
  // authorization URL and writes the row ONLY after the sign-in succeeds
  // (`url` defaults to the quick-connect URL for a catalog name;
  // `resourceMetadataUrl` is what a probe found; `replace` = the edit form of
  // that very row); `disconnect` removes the row and the sign-in; `status` is the
  // login button's 2 s poll. System MCP preset names are refused by all of them.
  | { action: 'mcpOAuth.probe'; url: string; transport?: 'http' | 'sse' }
  | {
      action: 'mcpOAuth.login';
      server: string;
      url?: string;
      transport?: 'http' | 'sse';
      resourceMetadataUrl?: string;
      replace?: boolean;
    }
  | { action: 'mcpOAuth.cancel'; server: string }
  | { action: 'mcpOAuth.disconnect'; server: string }
  | { action: 'mcpOAuth.status' }
  // THE CHAT STATUS BAR AND THE UPDATE POPUP (org-harness-sync §3.1, §3.9).
  // `status.connections` is the poller's light read: Atlassian and Skill Hub
  // status words — no rows, no secrets. `orgHarness.ackUpdate` marks the popup
  // for `version` seen in every window; the popup itself rides the global-state
  // push (`orgUpdate`), not this reply.
  | { action: 'status.connections' }
  | { action: 'orgHarness.ackUpdate'; version: string }
  // Phase 2 (M1) tool-execution policy rules. `scopeKey` is optional for the
  // user scope (server-defaulted); required (a cwd) for project.
  | { action: 'policy.list'; scope?: string; scopeKey?: string }
  | { action: 'policy.put'; scope?: string; scopeKey?: string; toolPattern: string; effect: string }
  | { action: 'policy.remove'; id: string }
  // Phase 2 (M2) — resolve a pending tool-approval prompt, settling the paused
  // turn. `remember` persists a matching policy rule so future calls skip the
  // prompt (scope/scopeKey/toolPattern describe the rule to write).
  | {
      action: 'approval.resolve';
      approvalId: string;
      decision: string;
      remember?: boolean;
      scope?: string;
      scopeKey?: string;
      toolPattern?: string;
      /** multi-agent-chat §8.12 (R8.3): the fields the user corrected on naby's
       *  participant draft card, and whether to add it to this conversation.
       *  Read only by a draft (`participant.create` / `participant.update`). */
      edits?: { name?: unknown; displayName?: unknown; description?: unknown; avatar?: unknown; color?: unknown };
      addToSession?: boolean;
      /** cross-project-context R3: the access card's "always allow". Read only
       *  by that card (`cross_project.access`). */
      always?: boolean;
    }
  // Phase 3 (P3-M1) — the naby agent layer (built-in persona + custom agents),
  // addressed by `@`. `agent.put` upserts (omit `id` to create a custom agent,
  // supply one to edit); the built-in persona is editable but never deletable.
  | { action: 'agent.list' }
  | {
      action: 'agent.put';
      id?: string;
      name: string;
      kind?: string;
      description?: string;
      systemPrompt: string;
      model?: string;
      toolRefs?: string[];
      memoryScope?: string;
      escalation?: string;
      maxSteps?: number;
    }
  | { action: 'agent.remove'; id: string }
  // Phase 3 (P3-M9, G1) — HOW MUCH THE USER DELEGATES TO THE BUILT-IN PERSONA.
  // Not `agent.put` and deliberately not on the agent row: the persona is
  // read-only, and this is the user's setting about the delegation rather than a
  // property of the agent's identity (see lib/personaAutonomy.ts). `set` takes
  // either field on its own, clamps `maxSteps`, and answers with what was kept.
  | { action: 'personaAutonomy.get' }
  | { action: 'personaAutonomy.set'; escalation?: string; maxSteps?: number }
  // multi-agent-chat MAC-M1 (§8.4) — CONVERSATION PARTICIPANTS. A separate family
  // from `agent.*` because `agent.put` forces kind='custom' and has no profile.
  // `participant.*` manages the registry; `session.participants.*` one session's
  // roster (naby is always in it and never stored); `participants.get/set` the
  // five settings keys (lib/participants.ts owns keys, defaults and clamp).
  | { action: 'participant.list' }
  | {
      action: 'participant.put';
      id?: string;
      name: string;
      description?: string;
      instructions: string;
      model?: string;
      toolRefs?: string[];
      memoryScope?: string;
      profile?: unknown;
    }
  | { action: 'participant.remove'; id: string }
  // The harness map (specs/harness-map.md): one read, and the two edits the map
  // adds — a participant's MCP/skill link, and an MCP server on/off.
  | { action: 'harnessMap.get'; cwd?: string }
  | { action: 'participant.connect'; id: string; kind: 'mcp' | 'skill'; name: string; connected: boolean; cwd?: string }
  | { action: 'mcp.setEnabled'; name: string; enabled: boolean }
  | { action: 'participant.duplicate'; id: string }
  // MAC-M4 (agent-import-adapters §2–§5). `import` is TWO-STEP like
  // `agent.import`: without `apply` it parses and reports (writes nothing); with
  // `apply: true` it parses again against the machine as it is NOW, applies the
  // user's `decisions` (handle, display name, description) and writes a
  // participant. `format` forces an adapter; absent = detected. `export` is the
  // `.md` + sidecar v2 pair (agent.export stays v1); `exportBundle` the zip.
  | {
      action: 'participant.import';
      format?: string;
      fileName: string;
      bytesBase64: string;
      apply?: boolean;
      decisions?: { name?: string; displayName?: string; description?: string };
      cwd?: string;
    }
  | { action: 'participant.export'; id: string }
  | { action: 'participant.exportBundle'; ids: string[] }
  // The tools a participant can be granted on this machine (the editor's chips,
  // and what `participant.import` keeps). Built by the turn's own builders.
  // `tiers` maps each to its permission tier (§8.14).
  | { action: 'tools.list' }
  | { action: 'session.participants.list'; sessionId: string }
  | { action: 'session.participants.add'; sessionId?: string; agentId: string; cwd?: string }
  | { action: 'session.participants.remove'; sessionId: string; agentId: string }
  // device-handoff DH-3 (R11–R18): the session's composer draft, shared by
  // every screen. `screen` is the writer's screen key (malformed → `app`).
  | SessionDraftActionBody
  // MAC-M6 (§8.13) — naby's background RECOMMENDATIONS for a session. `list`
  // returns the pending ones (by session, or the one `id` Settings was opened
  // on); `dismiss` throws one away for good in that session; `accept` closes it
  // after the client has saved (`participant.put`) and/or added
  // (`session.participants.add`) — `agentId` names the participant a `new`
  // draft became.
  | { action: 'session.recommendations.list'; sessionId?: string; id?: string }
  | { action: 'session.recommendations.dismiss'; id: string }
  | { action: 'session.recommendations.accept'; id: string; agentId?: string }
  | { action: 'participants.get' }
  // multi-agent-chat §8.16 — pin a participant so every NEW session starts with
  // it. One list for the chat's `+` menu and Settings; answers with the settings
  // (`pinned` included).
  | { action: 'participants.pin'; agentId: string; pinned: boolean }
  // specs/agy-subagent.md §4.1–4.2 — the Antigravity CLI connection card. `get`
  // returns the binary path and the status (cached a minute unless `refresh`);
  // `set` changes the path; `test` runs the three-step connection test
  // (`reply: false` stops before the one small model turn).
  // The language the UI resolved to (Settings › Language may be 'auto', which
  // only the browser can resolve) — read by background jobs that write in the
  // user's language (multi-agent-chat §8.13 R9.8).
  | { action: 'app.language'; language: string }
  | { action: 'agy.get'; refresh?: boolean }
  | { action: 'agy.set'; binaryPath?: string }
  | { action: 'agy.test'; reply?: boolean }
  | {
      action: 'participants.set';
      proposalsEnabled?: boolean;
      maxPerSession?: number;
      showRouting?: boolean;
      recommendationsEnabled?: boolean;
    }
  // Phase 3 (P3-M3) — the Telegram escalation channel config. `get` returns the
  // config with the token REDACTED; `set` persists (a token '' is left unchanged
  // so the redacted UI never wipes it); `test` sends a live message.
  | { action: 'telegram.get' }
  | {
      action: 'telegram.set';
      enabled?: boolean;
      botToken?: string;
      chatId?: string;
      /** telegram-chat §8.1 — unknown values leave the stored mode untouched. */
      syncMode?: 'manual' | 'always';
    }
  | { action: 'telegram.test' }
  // Auto-detect the chat id from the naby bot's latest message (the user messages
  // their dedicated naby bot once, then this fills the chat id in).
  | { action: 'telegram.detectChat' }
  // Phase 3 (P3-M5) — the butterfly trust meter. `growth.get` is the reading the
  // Settings panel renders (stage, gauge, the axes, the regression reason and the
  // per-task-type breakdown); `checkin.resolve` settles a paused check-in the way
  // `approval.resolve` settles a paused tool approval.
  // `cwd` (P3-M8c) only widens the LEARNING block, which counts project-scope
  // memory when the panel is open on a project. The trust reading is per agent
  // and ignores it — growth must not depend on which folder is open.
  | { action: 'growth.get'; agentId?: string; cwd?: string }
  // Phase 3 (P3-M8a/M8b) — run the session-reflection sweep on demand. Normally a
  // turn kicks it fire-and-forget; this is the manual/test entry point (spec
  // §4.3). `excludeSessionId` skips a session that is still live. The result
  // carries both halves: ledger marks and memory proposals/promotions.
  | { action: 'reflection.run'; excludeSessionId?: string }
  // Voice input (specs/speech-input.md §5): correct one dictated message with
  // Haiku before it is sent. Never fails — answers the dictated text on any error.
  | { action: 'speech.correct'; text: string; sessionId?: string; cwd?: string }
  // Settings › 음성 (specs/speech-input.md §8). `patch` is partial; bad fields are ignored.
  | { action: 'speech.settings.get' }
  | { action: 'speech.settings.set'; patch: Record<string, unknown> }
  // Phase 3 (P3-M6) — package a grown agent for another environment. READ-ONLY:
  // it returns the two files' contents and a report of what was dropped, and
  // writes nothing. The user sees the report and decides whether to save.
  | { action: 'agent.export'; agentId: string; cwd?: string }
  // Phase 3 (P3-M7) — bring an agent in. TWO PHASES: without `apply` it only
  // parses and reports (writes nothing), so the user sees what a foreign file
  // carries before it lands. `trustLedger` is their answer to "is this your own
  // export?" — the only thing that lets the imported growth record count.
  | { action: 'agent.import'; sidecar: string; apply?: boolean; trustLedger?: boolean }
  // Phase 1.5 (P15-07) — the cold-start interview. `bootstrap.get` says whether to
  // offer it and what to ask; `bootstrap.save` writes the answers as CONFIRMED
  // user-tier memory (the user typed them, which is what that tier means).
  // `dismiss` closes it for good without storing anything.
  // WHICH MODELS THIS ACCOUNT ACTUALLY HAS. The chat bar's list used to be a
  // constant, so it went stale the day a new model shipped and naby had to be
  // rebuilt to name one. `models.list` returns the cached answer (and probes when
  // the cache is empty or old); `refresh: true` always probes.
  //
  // `provider` picks the catalogue, and defaults to Claude so every existing
  // caller keeps its meaning:
  //   absent / 'claude'  the local sign-in, asked through the Agent SDK — what
  //                      THIS plan is entitled to, which is strictly better than
  //                      any list we could maintain.
  //   'google'           the Gemini catalogue, asked over HTTP with the stored
  //                      key. THE KEY IS READ SERVER-SIDE and never returned;
  //                      the answer is a list of model ids.
  | { action: 'models.list'; refresh?: boolean; provider?: string }
  // HOW MUCH OF THE SUBSCRIPTION IS LEFT, ASKED RATHER THAN WAITED FOR.
  //
  // The status bar already reacted to `rate_limit_event`, but that is a PUSH: it
  // arrives mid-turn, describes ONE window, and on most turns never arrives at
  // all. This action answers the question the bar is actually asked — "how much
  // have I got left, right now, in both windows" — before the user has run
  // anything. Both paths are kept; see the case body for how they differ.
  //
  // SAFE TO CALL ON ANY NATURAL EVENT (a mount, a turn finishing). The one-minute
  // floor is enforced HERE, server-side, against a per-account cache, so a caller
  // that asks more often gets a store read and no source is touched. `refresh`
  // bypasses the cache and is for an explicit user action only — never a timer.
  | { action: 'usage.limits'; refresh?: boolean }
  | { action: 'bootstrap.get' }
  | { action: 'bootstrap.save'; answers?: Record<string, string>; dismiss?: boolean }
  | { action: 'checkin.resolve'; checkinId: string; chosen: number; correction?: string }
  // -- P3-M10 (memory-hygiene §3) — the two sovereignty switches -------------
  //
  // The app-wide "learn from my conversations" setting. It rides /api/naby
  // rather than /api/memory because it is a SETTING, like `gate.allowChanges`,
  // and because /api/memory is the review surface for memory ROWS — a switch
  // that decides whether rows are ever written is a different kind of thing.
  | { action: 'learning.get' }
  | { action: 'learning.set'; enabled: boolean }
  // cross-session-messaging R10: naby may hand work to another tab (default ON).
  | { action: 'crossSession.get' }
  | { action: 'crossSession.set'; enabled: boolean }
  // cross-project-context R6: naby may look into other projects (default ON).
  // `get` also returns the permanent "always allow" pairs (R18a), and
  // `removeApproval` deletes one — the next access asks again.
  | { action: 'crossProject.get' }
  | { action: 'crossProject.set'; enabled: boolean }
  | { action: 'crossProject.removeApproval'; from: string; to: string }
  // P3-M13c (§3.3): READ-ONLY. The style fingerprint is counted from the user's
  // own messages by the reflection sweep and has no setter at all — there is
  // nothing here for a person to configure, only something for them to SEE. It
  // rides /api/naby rather than /api/memory for the same reason the learning
  // switch does: it is a setting, and /api/memory is the surface for memory ROWS.
  | { action: 'style.get' }
  | { action: 'instructions.get' }
  | { action: 'instructions.set'; text: string }
  // The per-session temporary flag, toggled from the tab context menu. `list`
  // exists so the tab bar can mark every affected tab from ONE request rather
  // than asking per tab as tabs open.
  | { action: 'session.noLearn.list' }
  | { action: 'session.noLearn.set'; sessionId: string; noLearn: boolean }
  // -- P3-M12b (fast-evolution §3.3) — the fast-growth session ---------------
  //
  // `create` is what the growth panel's button calls: it mints a session that is
  // ALREADY marked, so the flag is never absent for the session's first turn (a
  // create-then-toggle round trip would leave a window in which the opening
  // check-in was scored as real work). `set` exists for the same reason
  // `session.noLearn.set` does — a session that already exists can be marked.
  //
  // NOTHING THE MODEL CAN REACH. Both are HTTP actions the UI calls on a click;
  // no tool exposes them. That is the invariant the drill discount rests on
  // (checkin-contracts §4, invariant 9).
  | { action: 'session.fastGrowth.create'; cwd?: string; title?: string; kickoff?: string }
  | { action: 'session.fastGrowth.set'; sessionId: string; fastGrowth: boolean }
  // -- session-context-management §2.2 — continue in a new tab ---------------
  //
  // The window filled up. This compresses the conversation into a handoff, mints
  // a session carrying it, and answers with its id so the client can open a tab
  // there (the same OpenProject path the fast-growth session uses).
  //
  // IT NEVER FAILS FOR WANT OF A SUMMARY. A machine with no engine configured
  // gets a new session with no handoff — the empty new tab it would have had
  // anyway — rather than a refusal to continue.
  | { action: 'session.continueInNewTab'; sessionId: string; cwd?: string; title?: string }
  // -- remote-access R14 — the paired-device list over HTTP ------------------
  //
  // A REMOTE screen has no preload bridge, yet a lost phone has to be cut off
  // from the home PC. These read and revoke through the bridge main installs
  // (runtime/remote-access.ts); pairing is NOT here — a pair code is minted
  // only from the desktop window (R8). `whoami` answers which principal the
  // main process stamped on this request, so a screen can tell it is remote.
  | { action: 'remoteAccess.devices' }
  | { action: 'remoteAccess.revokeDevice'; id: string }
  | { action: 'remoteAccess.revokeAll' }
  | { action: 'remoteAccess.whoami' }
  | { action: 'remoteAccess.pair' };

/** What the HTTP layer knows about the request beyond its body. */
export type NabyActionContext = {
  /** Stamped by the embedded server's guard; undefined under `node server.mjs`. */
  principal?: RequestPrincipal;
  /** The paired device behind a `remote` request (remote-access R8a). */
  deviceId?: string;
};

export type NabyActionResult =
  | {
      ok: true;
      message?: string;
      /** `harnessMap.get` (specs/harness-map.md). */
      harnessMap?: HarnessMap;
      /** `teams.status` (teams-graph §3.3). */
      teams?: TeamsStatus;
      /** `teams.chats` (teams-graph §5a.3). */
      teamsChats?: ChatSummary[];
      /** `teams.chatSession.open`: the chat's own session. */
      teamsChatSession?: { sessionId: string; cwd: string };
      /** `teams.note.*` (teams-graph §5b): a room note for the panel. */
      teamsNote?: { items: RoomItem[]; userNote?: string; notedUntil?: string };
      /** `teams.search` (teams-graph §5c.5): hits without a model. */
      teamsSearch?: { mode: string; hits: { roomId: string; roomName: string; at: string; sender: string; text: string; webUrl?: string }[] };
      /** `teams.storage*` / `teams.backfill` / `teams.sync.now`: what is stored (§5c.5). */
      teamsStorage?: {
        retentionDays: number;
        rooms: {
          roomId: string;
          name: string;
          count: number;
          oldest: string | null;
          keepAll: boolean;
          bytes: number;
          external: number;
          backfill?: { state: string; fetched: number; error?: string };
        }[];
        total: number;
        chunks: { total: number; embedded: number } | null;
        /** The store's size on disk (file + WAL). */
        fileBytes: number;
        /** Rooms still holding data although no longer watched. */
        unwatched: { roomId: string; name: string; count: number; bytes: number }[];
      };
      /** `teams.storage.clear`: how many messages were removed. */
      cleared?: number;
      /** `teams.channels`: every channel of the user's teams. */
      teamsChannels?: ChannelSummary[];
      /** `teams.briefing.schedule.*` (teams-graph §5.4). */
      teamsBriefingSchedule?: BriefingSchedule;
      /** `teams.wipe.preview` / `teams.logout` with wipe: what is (or was) deleted. */
      teamsWipe?: TeamsWipePreview;
      /** `teams.notify.*` (teams-graph §6): the missed-message settings and the last check. */
      teamsNotify?: { prefs: TeamsNotifyPrefs; last?: ReturnType<typeof teamsWatchStatus>; check?: TeamsCheckResult };
      /** `teams.briefing.open`: the Teams project's briefing session. */
      teamsBriefing?: { sessionId: string; cwd: string };
      /** `teams.ask`: where the turn runs, so the screen can switch to it. */
      teamsAsk?: { sessionId: string; cwd: string };
      /** `teams.probe` (named apart from `mcpOAuth.probe`'s `probe`). */
      teamsProbe?: TeamsProbe;
      /** `todos.list` (teams-graph §5.3). */
      todos?: Todo[];
      /** `todos.add` / `todos.update`. */
      todo?: Todo;
      /** `todos.delete`. */
      deleted?: boolean;
      /** `todos.detail`: the todo, its history and where it came from. */
      todoDetail?: TodoDetail;
      /** `session.draft.*` (device-handoff R11): the draft after the call. */
      draft?: SessionDraftView | null;
      /** `agy.get` / `agy.set` (agy-subagent §4.1). */
      agy?: { settings: AgySettings; status: AgyStatus };
      /** `agy.test` (agy-subagent §4.2). */
      agyTest?: AgyTestResult;
      /** `model.get`: the session's pick ('' = engine default or none). */
      model?: string;
      /** `model.get`: whether the session has its own row at all. */
      pinned?: boolean;
      tools?: string[];
      /** `tools.list` (§8.14): each tool's permission tier, and each level's tools. */
      tiers?: Record<string, 'read' | 'write' | 'elevated'>;
      levels?: Record<'none' | 'read' | 'write' | 'elevated' | 'all', string[]>;
      allowChanges?: boolean;
      removed?: boolean;
      /** `claude.login`: the flow was launched — the UI must now poll status. */
      started?: boolean;
      /** `remoteAccess.*` (remote-access R14): the paired devices after the call. */
      remoteDevices?: RemoteDevice[];
      /** `remoteAccess.revokeDevice` / `revokeAll`: how many were cut off. */
      revoked?: number;
      /** `remoteAccess.whoami`: the principal main stamped (absent outside the app). */
      principal?: RequestPrincipal;
      /** `remoteAccess.pair` (R8a): a pairing another device can use. */
      pairOffer?: { url: string; shortCode: string; expiresAt: number; qrSvg: string };
      /** `claude.login`: the exact command, as a copy-paste fallback for a
       *  headless machine where no browser can open. */
      command?: string;
      /** `claude-account.*`: the account block as it now stands, so the settings
       *  screen redraws from the reply instead of racing its own next GET. Same
       *  shape as the GET's block — ids and labels, never a path. */
      claudeAccounts?: ClaudeAccountsDescription;
      /** `claude-account.add`: the id of the account that was just created. The
       *  UI polls `claude-account.verify` with it until the browser flow lands. */
      accountId?: string;
      /** `claude-account.select`: whether a turn was running when the switch was
       *  applied (§5.4). The switch is ALWAYS applied; this is disclosure — the UI
       *  shows a non-error info line that the new account answers next turn — not a
       *  refusal. False for a no-op re-select of the already-active account. */
      appliesNextTurn?: boolean;
      /** `claude-account.remove`: whether `claude auth logout` succeeded in that
       *  namespace before the folder was deleted. The removal is a success either
       *  way; this is what lets the UI say so honestly. */
      loggedOut?: boolean;
      /** `chatgpt-oauth.signin`/`signout`: the fresh sign-in status once the flow
       *  resolves, so the chip updates without waiting for the next GET poll
       *  (mirrors the old preload bridge, which resolved with the new status). */
      chatgpt?: ChatgptLoginState;
      /** `systemMcp.*`: every preset's connection state after the operation — the
       *  ONLY thing these actions ever answer with. Booleans, status words and
       *  the non-secret field values; no URL, no header name, never a secret.
       *  The WHOLE map rather than the one preset that changed, so a UI showing
       *  several rows refreshes them all from one reply. */
      systemMcp?: Record<string, SystemMcpStatus>;
      /** `orgHarness.*`: the org harness state after the operation. */
      orgHarness?: OrgHarnessStateView;
      /** `status.connections`: what the chat status bar draws. Status words and
       *  versions only. */
      connections?: ConnectionsStatus;
      /** `orgHarness.ackUpdate`: whether the named version's notice was marked
       *  seen now (false: already seen, or not the current notice). */
      acked?: boolean;
      /** `atlassian.login`, `mcpOAuth.login`: the authorization URL the CLIENT
       *  opens in the system browser (empty when the sign-in completed without one). */
      authorizationUrl?: string;
      /** `mcpOAuth.*`: every browser-OAuth row's and quick-connect entry's state
       *  after the operation. Status words only. */
      mcpOAuth?: McpOAuthStatusView;
      /** `mcpOAuth.probe`: the verdict (mcp-oauth-catalog §3.2). */
      probe?: {
        verdict: 'open' | 'oauth' | 'no-registration' | 'unreachable';
        status?: number;
        error?: string;
        resourceMetadataUrl?: string;
      };
      /** `orgHarness.useOrgVersion`: ids of the copies that were set aside. */
      changed?: string[];
      /** `orgHarness.sync`: what the pass did, minus anything secret. */
      orgHarnessSync?: {
        skipped?: string;
        activation?: string;
        package?: string;
        version?: string;
        applied?: string;
      };
      /** `systemMcp.test`: how many tools the server offered on connect. The
       *  number is the whole point of the test — "connected" without it does not
       *  tell the user whether their credentials reach a populated server. */
      toolCount?: number;
      /** `systemMcp.test`: the namespaced tool names, for the curious. */
      toolNames?: string[];
      /** `policy.*`: the scope's rules after the operation. */
      rules?: PolicyRule[];
      /** `approval.resolve`: whether a pending prompt was actually settled (false
       *  if it had already timed out / the turn was gone). */
      resolved?: boolean;
      /** `agent.*`: the full agent list after the operation (persona first). */
      agents?: Agent[];
      /** `agent.put`: the agent that was created/updated. */
      agent?: Agent;
      /** `participant.*`: every participant with its active-session count.
       *  `session.participants.*`: the session's ACTIVE participants joined with
       *  their agent rows (naby is reported separately in `naby`). */
      participants?: ParticipantView[];
      /** `participant.put` / `participant.duplicate`: the row written. */
      participant?: Agent;
      /** `session.participants.*`: the hub, always in the roster (R2.1). */
      naby?: { id: string; name: string };
      /** `session.participants.list` and `session.recommendations.*`: the
       *  session's PENDING recommendations (§8.13). */
      recommendations?: RecommendationView[];
      /** `participants.get`/`set`: the five settings as now stored (clamped). */
      participantSettings?: ParticipantSettings;
      /** `personaAutonomy.get`/`set`: the persona delegation settings as they now
       *  stand — already clamped, so the UI renders the effective values rather
       *  than the ones it asked for. */
      personaAutonomy?: PersonaAutonomy;
      /** The ceiling `maxSteps` is clamped to, shipped with the settings so the UI
       *  states the limit instead of letting the user discover it. */
      autonomyStepCap?: number;
      /** `telegram.get`: current config with the token REDACTED (never the secret). */
      telegram?: {
        enabled: boolean;
        botTokenRedacted: string;
        chatId: string;
        /** telegram-chat §8: `manual` (escalations only) or `always` (mirror every turn). */
        syncMode: 'manual' | 'always';
        ready: boolean;
        /** The always-on listener's own health — is a loop alive, when did a poll
         *  last come back, is it wedged. Shipped with the config because "the bot
         *  went quiet" is answered by the LOOP's state, not by the settings: a
         *  perfectly valid config with a stalled poll looks identical to a
         *  working one from everywhere else. */
        listener?: TelegramListenerDiagnostics;
      };
      /** `telegram.detectChat`: the chat id discovered from the bot's latest message. */
      chatId?: string;
      /** `growth.get`: the full trust-meter reading for one agent. */
      growth?: GrowthReport;
      /** `growth.get` (P3-M8c): what the agent has LEARNED — counts of confirmed
       *  and pending facts, corroboration, kinds of work seen, last reflection.
       *  A SEPARATE field from `growth` on purpose: none of it enters the
       *  butterfly gate (continuous-learning §6.3), and keeping it out of
       *  `GrowthReport` is what stops it drifting into the meter. */
      learning?: LearningReport;
      /** `reflection.run`: what the sweep did — sessions read, ledger rows marked
       *  `correctedAfter`, verdicts the validator threw out, and (P3-M8b) memory
       *  rows proposed, candidates refused, and proposals the consolidation step
       *  auto-confirmed. */
      reflection?: ReflectionSweepResult;
      /** `speech.correct` (specs/speech-input.md §5.7). */
      speech?: SpeechCorrectionResult;
      /** `speech.settings.*` (specs/speech-input.md §8). */
      speechSettings?: SpeechSettings;
      /** `learning.get`/`set` (P3-M10): whether new memory may be captured at all.
       *  Injection is unaffected either way — see memory-hygiene §3. */
      learningEnabled?: boolean;
      crossSessionEnabled?: boolean;
      crossProjectEnabled?: boolean;
      /** `crossProject.get` / `removeApproval` (cross-project-context R18a). */
      crossProjectApprovals?: CrossProjectApprovalRow[];
      /** `style.get` (P3-M13c): the counted writing profile, or null when there
       *  is not one yet. */
      style?: StyleFingerprint | null;
      /** How many user messages a fingerprint needs before it shapes a turn —
       *  sent rather than duplicated client-side, for the same reason
       *  `corroborationThreshold` is (a hardcoded number in a sentence goes wrong
       *  silently the day the constant is tuned). */
      styleMinSamples?: number;
      /** `instructions.get` / `set` (user-instructions §4): the standing
       *  instructions as stored, and the character cap the editor enforces. */
      instructions?: string;
      instructionsMaxChars?: number;
      /** `session.noLearn.set`: the flag as it now stands. */
      noLearn?: boolean;
      /** `session.noLearn.list`: every session currently marked temporary, so the
       *  tab bar can badge them in one pass. */
      noLearnSessions?: string[];
      /** `session.fastGrowth.set`/`create`: the flag as it now stands. */
      fastGrowth?: boolean;
      /** `session.fastGrowth.create`: the session that was minted, so the client
       *  can open it (or tell the user where to find it). */
      sessionId?: string;
      /** `session.continueInNewTab`: whether a handoff summary was actually stored
       *  on the new session. False is a SUCCESS — the tab opens either way (§2.2);
       *  it only says the continuation starts cold. */
      handoff?: boolean;
      /** `session.continueInNewTab`: the project the new session is linked to —
       *  the requested one, or the SOURCE session's when the request carried none.
       *  The client navigates on it, so a tab with no cwd of its own can still
       *  open the continuation. */
      cwd?: string;
      /** `session.fastGrowth.create`: the name the session was given, echoed back
       *  so the client renders what was actually stored rather than what it asked
       *  for (they differ when the request carried no title, or an over-long one). */
      title?: string;
      /** `agent.export`: both files' contents plus what was left out. */
      export?: AgentExportResult;
      /** `participant.export`: the `.md` + sidecar v2 pair and its report. */
      participantExport?: ParticipantExportResult;
      /** `participant.exportBundle`: one zip (base64) of several participants. */
      participantBundle?: {
        fileName: string;
        base64: string;
        manifest: { formatVersion: number; exportedAt: number; agents: string[] };
        reports: Record<string, ParticipantExportReport>;
      };
      /** `participant.import`: the plan (preview), and what landed (apply). */
      participantImport?: {
        format: ImportFormat;
        agent: ImportPlan['agent'];
        losses: ImportLoss[];
        warnings: string[];
        report: ImportPlan['report'];
        applied: boolean;
      };
      /** `models.list`: the live model catalog for the catalogue that was asked
       *  for. Exactly one of `claude` / `google` is present — the other was not
       *  probed, which is different from "probed and empty" and is why the absent
       *  one is absent rather than an empty array. NO SECRET: model ids only. */
      models?: {
        claude?: ClaudeModelInfo[];
        /** Gemini model ids, `models/` prefix already stripped. */
        google?: string[];
        /** epoch ms the list was fetched, or 0 when it has never succeeded. */
        fetchedAt: number;
        /** True when this list came from the cache rather than a fresh probe. False
         *  with an empty list means the probe failed and nothing was cached. */
        cached: boolean;
      };
      /**
       * `usage.limits`: the account's plan windows, or null.
       *
       * NULL IS A FIRST-CLASS ANSWER AND THE CLIENT RENDERS IT AS NOTHING. It
       * means any of: no Agent SDK on this machine, not on a plan (an API-key /
       * Bedrock / Vertex account has no windows at all), the experimental usage
       * method has been renamed or removed by an SDK bump, both sources failed,
       * or what was cached is now past the staleness ceiling. None of those is an
       * error the chat header should render, and none of them is a zero.
       */
      usage?: {
        limits: SubscriptionUsage | null;
        /** epoch ms this reading was taken, or 0 when nothing has ever succeeded.
         *  Sent so the client can age the tooltip rather than presenting a
         *  possibly-stale number as though it were live. */
        fetchedAt: number;
        /** True when this came from the cache rather than a fresh look. */
        cached: boolean;
        /** WHICH SOURCES ARE BEHIND THIS NUMBER. Shown in the tooltip: a merged
         *  reading and a single-source reading are different claims and should
         *  not look identical. */
        sources: ('sdk' | 'cli')[];
        /** Why the CLI-side reading was or was not used — including
         *  `different-account`, which is the multi-account refusal and the one a
         *  confused user most needs to be able to see. */
        cliReason: ClaudeCliUsageReason;
      };
      /** `bootstrap.get`/`save`: whether to offer the interview and what happened. */
      bootstrap?: {
        offer: boolean;
        questions: typeof BOOTSTRAP_QUESTIONS;
        /** Answers already stored, so the form opens pre-filled rather than blank. */
        existing: Record<string, string>;
        stored?: number;
        skipped?: Array<{ id: string; reason: string }>;
      };
      /** `agent.import`: what the file carries (preview) and what landed (apply). */
      import?: {
        report: AgentImportReport;
        origin: AgentImportPlan['origin'];
        applied: boolean;
        ledgerWritten?: number;
      };
    }
  | {
      ok: false;
      /** Always English, always present: it is what a log, a script or a client
       *  with no dictionary reads. */
      error: string;
      /** An i18n key the UI should prefer over `error` when it has one
       *  (`systemMcp.*` refusals — a missing field, a bad email, a missing uvx).
       *  The English text stays authoritative; this only makes it readable. */
      errorKey?: string;
      /** The field id `errorKey` refers to, so the UI can name it with the
       *  field's own translated label instead of the server guessing a language. */
      errorField?: string;
      /** `claude.login`: how to install Claude Code, when the refusal was "there
       *  is none on this computer". Absent for every other failure — a spawn that
       *  broke for another reason is not fixed by installing anything. */
      installHelp?: ClaudeInstallHelp;
      /** The first sentence of `error`, for a UI with no room for the rest.
       *  Sent only alongside `installHelp`, since that is the one refusal whose
       *  full text is a paragraph. */
      errorHeadline?: string;
      /** `systemMcp.set` refused for a missing local CLI (§2.8): the status, with
       *  `cli.found: false`, so the card can show its install guidance. */
      systemMcp?: Record<string, SystemMcpStatus>;
    };

/**
 * WHICH CATALOGUES `models.list` CAN ANSWER FOR.
 *
 * Two providers ask the same question — "which models may I use" — of two very
 * different places: Claude asks the local sign-in through the Agent SDK, Google
 * asks its own HTTP catalogue with the stored key. Everything AROUND that probe
 * is identical (a settings-row cache, a day's TTL, an explicit refresh, and a
 * failure that falls back to the cache rather than emptying a picker), so it is
 * written once and parameterised by this name rather than copied.
 *
 * THE NAME, THE KEY AND THE PARSER NOW LIVE IN `../lib/usageCache` (model-auto-
 * routing §4.5): the model router reads the same Claude row at turn start, from
 * `engines/naby.ts`, and an engine must not import an API route to borrow a
 * parser. What stayed here is everything about DECIDING TO PROBE — the TTL,
 * `claudeModelCacheIsFresh` and `writeModelCache` — because only a route can
 * probe, and a turn must never spawn a CLI to choose a model.
 */

/** How long a probed list is trusted before another probe is worth it. A day: new
 *  models do not ship hourly, and the user has an explicit refresh either way. */
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a cached CLAUDE model list may still be served without probing.
 *
 * TWO RULES, ANSWERING TWO DIFFERENT QUESTIONS.
 *
 *   1. THE TTL asks "might a new model have shipped since?" — a day, because they
 *      do not ship hourly and there is an explicit refresh either way.
 *   2. THE SDK VERSION asks "is the thing that PRODUCES this list still the same
 *      one?" The list is reported by the CLI bundled inside the Agent SDK, and its
 *      names move with the package: one release called an alias "Sonnet 4.6", the
 *      next called the same alias "Sonnet 5". An app upgrade replaces that CLI
 *      under a cache the TTL still considers fresh, so without this rule an
 *      upgraded app went on naming last version's models for up to a day — which
 *      is precisely the staleness the live probe exists to prevent.
 *
 * A row written before this stamp existed has `sdk: null` and is therefore stale
 * ONCE: the probe it forces writes the stamp, and the next read is a hit again.
 * That is the migration, and it costs one probe per install.
 *
 * `sdk === null` means we could not tell which SDK would answer (unresolvable, or
 * an unreadable manifest). Then the TTL is the only rule, exactly as before.
 *
 * Extracted rather than inlined so it can be asserted without spawning a CLI —
 * the same reason `tabOrder` and `contextBannerReveal` are their own functions.
 */
export function claudeModelCacheIsFresh(
  cached: { fetchedAt: number; sdk: string | null; models: unknown[] } | null,
  now: number,
  sdk: string | null,
): boolean {
  if (cached === null || cached.models.length === 0) return false;
  if (now - cached.fetchedAt >= MODEL_CACHE_TTL_MS) return false;
  return sdk === null || cached.sdk === sdk;
}

const isModelId = (row: unknown): row is string => typeof row === 'string' && row.length > 0;

/** Persist a probe. An unwritable cache costs a probe next time, nothing more —
 *  which is why this swallows rather than failing the request that produced it. */
function writeModelCache(
  store: { setSetting(k: string, v: string): void },
  catalog: ModelCatalog,
  fetchedAt: number,
  models: unknown[],
  /** The Agent SDK version this list came from. Claude only — Google's catalogue
   *  is an HTTP endpoint and has no local version to move. */
  sdk?: string | null,
): void {
  try {
    store.setSetting(
      modelCacheKey(catalog),
      JSON.stringify({ fetchedAt, ...(sdk ? { sdk } : {}), [catalog]: models }),
    );
  } catch {
    /* see above */
  }
}

/**
 * THE USAGE CACHE PARSERS LIVE IN `../lib/usageCache` NOW (model-auto-routing
 * §4.5), and are re-exported here because this route is still their only WRITER
 * and because two suites address them at this name
 * (`usageLimitsTranscript.test.ts`). Moving them was forced by a second reader:
 * the model router reads `usage.limits.cache.<accountId>` at turn start from
 * `engines/naby.ts`, and there is no import edge from an engine to an API route.
 */
export {
  readUsageCache,
  usageCacheState,
  writeUsageCache,
  type UsageCacheEntry,
} from '../lib/usageCache';

/** The in-house org scopeKey — kept in sync with the engine's gatherPolicyRules. */
const DEFAULT_POLICY_ORG_ID = 'default';

/** Resolve a policy action's scope + scopeKey. `user`/`org` are server-defaulted;
 *  `project` requires a cwd. Mirrors how harness/commands key their scopes. */
function resolvePolicyScope(
  scope: string | undefined,
  scopeKey: string | undefined,
): { ok: true; scope: HarnessScope; scopeKey: string } | { ok: false; error: string } {
  const s = scope ?? 'user';
  if (s === 'user') return { ok: true, scope: 'user', scopeKey: DEFAULT_USER_ID };
  if (s === 'org') return { ok: true, scope: 'org', scopeKey: DEFAULT_POLICY_ORG_ID };
  if (s === 'project') {
    if (!scopeKey) return { ok: false, error: 'project scope needs a scopeKey (cwd)' };
    return { ok: true, scope: 'project', scopeKey };
  }
  return { ok: false, error: `unknown scope '${s}'` };
}

/** The hub every session roster starts with (multi-agent-chat R2.1): the built-in
 *  persona, under whatever handle it holds on this install (`@naby`, or `@persona`
 *  on one whose seed name was taken). */
/** The draft-card extras of an `approval.resolve` body (multi-agent-chat
 *  §8.12): only the five editable fields, only as strings, and a boolean
 *  `addToSession`. Undefined when the body carries neither. */
function approvalExtrasFrom(body: { edits?: unknown; addToSession?: unknown; always?: unknown }): ApprovalExtras | undefined {
  const out: ApprovalExtras = {};
  if (body.edits && typeof body.edits === 'object' && !Array.isArray(body.edits)) {
    const e = body.edits as Record<string, unknown>;
    const edits: NonNullable<ApprovalExtras['edits']> = {};
    for (const k of ['name', 'displayName', 'description', 'avatar', 'color'] as const) {
      if (typeof e[k] === 'string') edits[k] = e[k] as string;
    }
    if (Object.keys(edits).length > 0) out.edits = edits;
  }
  if (typeof body.addToSession === 'boolean') out.addToSession = body.addToSession;
  if (body.always === true) out.always = true;
  return Object.keys(out).length > 0 ? out : undefined;
}

function hubOf(store: Pick<Store, 'getAgent'>): { id: string; name: string } {
  const persona = store.getAgent(BUILTIN_PERSONA_ID);
  return { id: BUILTIN_PERSONA_ID, name: persona?.name ?? 'naby' };
}

export async function runNabyAction(body: NabyAction, ctx: NabyActionContext = {}): Promise<NabyActionResult> {
  // Answered before the store opens: none of them touches app.db from here.
  if (body.action === 'remoteAccess.pair') return runRemotePairAction(ctx);
  const remote = runRemoteAccessAction(body, ctx);
  if (remote) return remote;

  const store = getStore();

  switch (body.action) {
    // -- Teams (teams-graph §3) ---------------------------------------------
    case 'teams.status':
      return { ok: true, teams: await teamsStatus(store) };
    case 'teams.config.set': {
      const r = writeTeamsConfig(store, {
        ...(typeof body.clientId === 'string' ? { clientId: body.clientId } : {}),
        ...(typeof body.tenantId === 'string' ? { tenantId: body.tenantId } : {}),
      });
      if (!r.ok) return r;
      return { ok: true, teams: await teamsStatus(store) };
    }
    case 'teams.login': {
      const r = await startTeamsLogin(store, { method: body.method === 'device' ? 'device' : 'browser' });
      return r.ok ? { ok: true, started: r.started } : r;
    }
    case 'teams.logout': {
      const out = await teamsLogout(store);
      if (!out.ok || body.wipe !== true) return out;
      const briefingTask = store.getSetting(TEAMS_BRIEFING_TASK_KEY);
      if (briefingTask) {
        const { scheduledTaskManager } = await import('../scheduledTasks');
        await scheduledTaskManager.deleteTask(briefingTask).catch(() => false);
      }
      const wiped = wipeTeamsData(store);
      return { ok: true, teamsWipe: wiped };
    }
    case 'teams.search': {
      if (typeof body.query !== 'string' || !body.query.trim()) return { ok: false, error: 'query is required' };
      try {
        const r = await searchTeams({ query: body.query.trim(), ...(Array.isArray(body.roomIds) && body.roomIds.length ? { roomIds: body.roomIds } : {}), limit: 15 });
        return {
          ok: true,
          teamsSearch: {
            mode: r.mode,
            hits: r.hits.map((h) => ({
              roomId: h.roomId,
              roomName: h.roomName,
              at: h.message.createdAt,
              sender: h.message.senderName ?? '',
              text: h.message.text.slice(0, 300),
              ...(h.message.webUrl ? { webUrl: h.message.webUrl } : {}),
            })),
          },
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.note.get':
    case 'teams.note.item.set': {
      if (typeof body.roomId !== 'string' || !readWatchedChats(store).some((w) => w.id === body.roomId)) {
        return { ok: false, error: 'not a watched room' };
      }
      if (!teamsDbExists()) return { ok: true, teamsNote: { items: [] } };
      const db = teamsDb();
      if (body.action === 'teams.note.item.set') {
        const item = db.roomItems(body.roomId).find((i) => i.id === body.itemId);
        if (!item || !['wrong', 'done', 'open'].includes(body.state)) return { ok: false, error: 'no such item' };
        db.putRoomItem({ ...item, state: body.state, updatedAt: new Date().toISOString() });
      }
      const room = db.getRoom(body.roomId);
      return {
        ok: true,
        teamsNote: {
          items: db.roomItems(body.roomId).filter((i) => i.state !== 'wrong'),
          ...(room?.userNote ? { userNote: room.userNote } : {}),
          ...(room?.notedUntil ? { notedUntil: room.notedUntil } : {}),
        },
      };
    }
    case 'teams.keepAll': {
      const w = readWatchedChats(store).find((x) => x.id === body.roomId);
      if (!w) return { ok: false, error: 'not a watched room' };
      if (body.keep === false) stopKeepAll(w.id, w.name);
      else startFullBackfill(store, w);
      return { ok: true, teamsStorage: teamsStorageView(store) };
    }
    case 'teams.storage.clear': {
      // Settings > Teams > Storage: clear the search index — one room, what is
      // older than N days, or all of it — and give the space back. The sign-in,
      // the watched rooms and the room notes stay.
      try {
        if (!teamsDbExists()) return { ok: true, teamsStorage: teamsStorageView(store), cleared: 0 };
        const db = teamsDb();
        let cleared = 0;
        if (body.scope === 'room' && typeof body.roomId === 'string' && body.roomId) cleared = db.clearIndex({ roomId: body.roomId });
        else if (body.scope === 'older') {
          const days = Math.round(Number(body.olderThanDays));
          if (!(days >= 1 && days <= 3650)) return { ok: false, error: 'olderThanDays must be 1..3650' };
          cleared = db.clearIndex({ beforeIso: new Date(Date.now() - days * 86_400_000).toISOString() });
        } else if (body.scope === 'all') cleared = db.clearIndex({});
        else return { ok: false, error: 'scope must be room, older or all' };
        db.compact();
        return { ok: true, teamsStorage: teamsStorageView(store), cleared };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.storage':
    case 'teams.storage.set':
    case 'teams.backfill':
    case 'teams.sync.now': {
      try {
        if (body.action === 'teams.storage.set') {
          const n = Math.round(Number(body.retentionDays));
          if (!(n >= 30 && n <= 365)) return { ok: false, error: 'retentionDays must be 30..365' };
          store.setSetting(TEAMS_RETENTION_KEY, String(n));
        }
        if (body.action === 'teams.backfill') {
          const w = readWatchedChats(store).find((x) => x.id === body.roomId);
          if (!w) return { ok: false, error: 'not a watched room' };
          await syncRoom(store, w, { backfillDays: 30 });
        }
        if (body.action === 'teams.sync.now') await syncWatchedRooms(store, { force: true });
        return { ok: true, teamsStorage: teamsStorageView(store) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.chatSession.open': {
      if (typeof body.chatId !== 'string' || !body.chatId || typeof body.chatName !== 'string') {
        return { ok: false, error: 'chatId and chatName are required' };
      }
      const where = ensureTeamsChatSession(store, { id: body.chatId, name: body.chatName }, { announce: announceProjectSessionsChanged });
      return { ok: true, teamsChatSession: { sessionId: where.sessionId, cwd: where.cwd } };
    }
    case 'teams.channels': {
      try {
        return { ok: true, teamsChannels: await allChannels(store) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.briefing.schedule.get': {
      const { scheduledTaskManager } = await import('../scheduledTasks');
      const id = store.getSetting(TEAMS_BRIEFING_TASK_KEY);
      const task = id ? (await scheduledTaskManager.getTasks()).find((x) => x.id === id) : undefined;
      const parsed = parseBriefingCron(task?.cron);
      return {
        ok: true,
        teamsBriefingSchedule: { enabled: !!task && !task.paused, time: parsed?.time ?? '09:00', weekdaysOnly: parsed?.weekdaysOnly ?? true },
      };
    }
    case 'teams.briefing.schedule.set': {
      const { scheduledTaskManager, getNextCronTime } = await import('../scheduledTasks');
      const sched: BriefingSchedule = {
        enabled: body.enabled === true,
        time: typeof body.time === 'string' && /^\d{1,2}:\d{2}$/.test(body.time) ? body.time : '09:00',
        weekdaysOnly: body.weekdaysOnly !== false,
      };
      const existingId = store.getSetting(TEAMS_BRIEFING_TASK_KEY);
      const existing = existingId ? (await scheduledTaskManager.getTasks()).find((x) => x.id === existingId) : undefined;
      if (!sched.enabled) {
        if (existing) await scheduledTaskManager.deleteTask(existing.id);
        store.setSetting(TEAMS_BRIEFING_TASK_KEY, '');
        return { ok: true, teamsBriefingSchedule: sched };
      }
      const where = ensureTeamsBriefingSession(store, { announce: announceProjectSessionsChanged });
      const cron = briefingCron(sched);
      const message = briefingPrompt(await readAppLanguage(store));
      if (existing) {
        await scheduledTaskManager.updateTask(existing.id, {
          cron,
          message,
          cwd: where.cwd,
          sessionId: where.sessionId,
          tabId: where.sessionId,
          paused: false,
          nextFireTime: getNextCronTime(cron),
        });
      } else {
        const task = await scheduledTaskManager.addTask({
          id: `teams-briefing-${Date.now().toString(36)}`,
          cwd: where.cwd,
          tabId: where.sessionId,
          sessionId: where.sessionId,
          engine: 'naby',
          message,
          type: 'cron',
          cron,
          nextFireTime: getNextCronTime(cron),
          paused: false,
          createdAt: Date.now(),
        });
        store.setSetting(TEAMS_BRIEFING_TASK_KEY, task.id);
      }
      return { ok: true, teamsBriefingSchedule: sched };
    }
    case 'teams.wipe.preview':
      return { ok: true, teamsWipe: previewTeamsWipe(store) };
    case 'teams.chats': {
      try {
        return { ok: true, teamsChats: await recentChats(store) };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.notify.get':
      return { ok: true, teamsNotify: { prefs: readTeamsNotifyPrefs(store), last: teamsWatchStatus() } };
    case 'teams.notify.set': {
      writeTeamsNotifyPrefs(store, {
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.intervalMin === 'number' ? { intervalMin: body.intervalMin } : {}),
        ...(typeof body.delayMin === 'number' ? { delayMin: body.delayMin } : {}),
        ...(typeof body.oneOnOne === 'boolean' ? { oneOnOne: body.oneOnOne } : {}),
        ...(typeof body.mentions === 'boolean' ? { mentions: body.mentions } : {}),
        ...(typeof body.watched === 'boolean' ? { watched: body.watched } : {}),
      });
      return { ok: true, teamsNotify: { prefs: readTeamsNotifyPrefs(store), last: teamsWatchStatus() } };
    }
    case 'teams.notify.check': {
      try {
        const check = await checkMissedTeamsMessages(store);
        return { ok: true, teamsNotify: { prefs: readTeamsNotifyPrefs(store), check } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case 'teams.briefing.open': {
      const where = ensureTeamsBriefingSession(store, { announce: announceProjectSessionsChanged });
      // A double-clicked chat lands in the composer as a tag (teams-graph §5a.3).
      if (typeof body.chatName === 'string' && body.chatName.trim()) {
        const before = store.getSessionDraft(where.sessionId);
        runSessionDraftAction(store, {
          action: 'session.draft.set',
          sessionId: where.sessionId,
          text: draftWithChatTag(before?.text, body.chatName.trim()),
          files: before?.files ?? [],
          screen: TEAMS_PANEL_SCREEN,
        });
      }
      return { ok: true, teamsBriefing: { sessionId: where.sessionId, cwd: where.cwd } };
    }
    case 'teams.watch.set': {
      if (typeof body.chatId !== 'string' || !body.chatId || typeof body.name !== 'string') {
        return { ok: false, error: 'chatId and name are required' };
      }
      const r = setChatWatched(store, { id: body.chatId, name: body.name }, body.watched === true);
      return r.ok ? { ok: true } : r;
    }
    case 'teams.ask': {
      const kinds = ['summary', 'reply', 'todos', 'catchup', 'search', 'note'] as const;
      if (!kinds.includes(body.kind)) return { ok: false, error: 'unknown kind' };
      if (body.kind === 'search' && (typeof body.query !== 'string' || !body.query.trim())) return { ok: false, error: 'query is required' };
      if (['summary', 'reply', 'todos'].includes(body.kind) && (typeof body.chatId !== 'string' || !body.chatId)) {
        return { ok: false, error: 'chatId is required' };
      }
      const where = ensureTeamsBriefingSession(store, { announce: announceProjectSessionsChanged });
      const prompt = teamsAskPrompt(
        body.kind,
        body.chatId ? { id: body.chatId, name: typeof body.name === 'string' && body.name ? body.name : body.chatId } : undefined,
        typeof body.language === 'string' && body.language.toLowerCase().startsWith('ko') ? 'ko' : 'en',
        typeof body.query === 'string' ? body.query : undefined,
      );
      const [{ dispatchChat }, { nabySpec }] = await Promise.all([
        import('../engines/orchestrator'),
        import('../engines/naby'),
      ]);
      const outcome = await dispatchChat(nabySpec, {
        source: 'teams-panel',
        prompt,
        sessionId: where.sessionId,
        cwd: where.cwd,
        engine: 'naby',
      });
      if (!outcome.ok) {
        return {
          ok: false,
          error: outcome.status === 409 ? 'The Teams briefing session is still answering. Try again when it finishes.' : (outcome.error ?? 'could not start'),
        };
      }
      return { ok: true, teamsAsk: { sessionId: where.sessionId, cwd: where.cwd } };
    }
    case 'teams.probe': {
      try {
        const teamsProbe = await probeTeams({ token: () => getTeamsAccessToken(store) });
        return { ok: true, teamsProbe };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    // -- the todo list (teams-graph §5.3) -----------------------------------
    case 'todos.list': {
      const status = body.status === 'done' || body.status === 'all' ? body.status : 'open';
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(500, Math.floor(body.limit)) : 200;
      return { ok: true, todos: store.listTodos({ status, limit }) };
    }
    case 'todos.add': {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) return { ok: false, error: 'title is required' };
      const { todo } = store.addTodo({
        actor: 'user',
        title,
        ...(typeof body.note === 'string' && body.note.trim() ? { note: body.note } : {}),
        ...(typeof body.dueAt === 'string' && body.dueAt ? { dueAt: body.dueAt } : {}),
        ...(typeof body.projectCwd === 'string' && body.projectCwd ? { projectCwd: body.projectCwd } : {}),
        sourceKind: 'manual',
      });
      return { ok: true, todo };
    }
    case 'todos.update': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const status = body.status === 'open' || body.status === 'done' || body.status === 'dropped' ? body.status : undefined;
      const todo = store.updateTodo(body.id, {
        actor: 'user',
        ...(status ? { status } : {}),
        ...(typeof body.title === 'string' ? { title: body.title } : {}),
        ...(body.note === null || typeof body.note === 'string' ? { note: body.note } : {}),
        ...(body.dueAt === null || typeof body.dueAt === 'string' ? { dueAt: body.dueAt || null } : {}),
      });
      return todo ? { ok: true, todo } : { ok: false, error: 'no such todo' };
    }
    case 'todos.delete': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      return { ok: true, deleted: store.deleteTodo(body.id, 'user') };
    }
    case 'todos.detail': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const d = todoDetail(store, body.id);
      return d ? { ok: true, todoDetail: d } : { ok: false, error: 'no such todo' };
    }
    case 'todos.history': {
      // Finished and dropped todos, most recently closed first.
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(500, Math.floor(body.limit)) : 100;
      const closed = store
        .listTodos({ status: 'all', limit: 100_000 })
        .filter((t) => t.status !== 'open')
        .sort((a, b) => (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt))
        .slice(0, limit);
      return { ok: true, todos: closed };
    }

    case 'settings.set': {
      // An empty string is a deliberate CLEAR (back to automatic) — see
      // runtime/settings.ts — so it is passed through rather than filtered out.
      writeSettings(store, {
        ...(body.enginePreference !== undefined
          ? { enginePreference: body.enginePreference }
          : {}),
        ...(body.selectedProvider !== undefined
          ? { selectedProvider: body.selectedProvider }
          : {}),
      });
      return { ok: true };
    }

    case 'gate.set': {
      // THE "ALLOW CHANGES" TOGGLE. Stored as a string ('true'/'false') because
      // that is the store's setting shape and exactly what the engine reads per
      // turn (`getSetting('gate.allowChanges')`). One writer, one reader, one
      // encoding — so a flip here takes effect on the very next message.
      if (typeof body.allowChanges !== 'boolean') {
        return { ok: false, error: 'allowChanges must be a boolean' };
      }
      store.setSetting('gate.allowChanges', body.allowChanges ? 'true' : 'false');
      return { ok: true, allowChanges: body.allowChanges };
    }

    // -- P3-M10 (memory-hygiene §3): the sovereignty switches ---------------

    case 'learning.get':
      return { ok: true, learningEnabled: readLearningEnabled(store) };

    case 'style.get': {
      // An absent or unreadable fingerprint answers `null`, not an error: "naby
      // has not worked out how you write yet" is a normal state on every fresh
      // install, and the panel renders it as a sentence rather than a failure.
      const fingerprint = parseStyleFingerprint(store.getSetting(STYLE_FINGERPRINT_KEY));
      return {
        ok: true,
        style: fingerprint ?? null,
        styleMinSamples: STYLE_FINGERPRINT_MIN_SAMPLES,
      };
    }

    // -- the user's standing instructions (specs/user-instructions.md) ------

    case 'instructions.get':
      return {
        ok: true,
        instructions: readUserInstructions(store),
        instructionsMaxChars: USER_INSTRUCTIONS_MAX_CHARS,
      };

    case 'instructions.set': {
      // Refused, never truncated: a rule cut off at the cap would look saved
      // while not being in force. The turn reads the setting fresh, so the next
      // message already follows what was saved here.
      const res = writeUserInstructions(store, body.text);
      if (!res.ok) {
        return {
          ok: false,
          error:
            res.error === 'too-long'
              ? `instructions exceed ${USER_INSTRUCTIONS_MAX_CHARS} characters`
              : 'text must be a string',
        };
      }
      return { ok: true, instructions: res.text, instructionsMaxChars: USER_INSTRUCTIONS_MAX_CHARS };
    }

    case 'learning.set': {
      // STRICTLY boolean, like `autoConfirm.set` and for the mirror reason: a
      // malformed request must not be able to silently turn learning OFF, which
      // would look exactly like an agent that had stopped working.
      if (typeof body.enabled !== 'boolean') {
        return { ok: false, error: 'enabled must be a boolean' };
      }
      writeLearningEnabled(store, body.enabled);
      return { ok: true, learningEnabled: body.enabled };
    }

    case 'crossSession.get':
      return { ok: true, crossSessionEnabled: readCrossSessionEnabled(store) };

    case 'crossSession.set': {
      // Strictly boolean, like `learning.set`: a malformed request must not be
      // able to flip the switch either way.
      if (typeof body.enabled !== 'boolean') {
        return { ok: false, error: 'enabled must be a boolean' };
      }
      writeCrossSessionEnabled(store, body.enabled);
      return { ok: true, crossSessionEnabled: body.enabled };
    }

    case 'crossProject.get':
      return {
        ok: true,
        crossProjectEnabled: readCrossProjectEnabled(store),
        crossProjectApprovals: listCrossProjectApprovals(store),
      };

    case 'crossProject.removeApproval': {
      if (typeof body.from !== 'string' || !body.from || typeof body.to !== 'string' || !body.to) {
        return { ok: false, error: 'from and to are required' };
      }
      const removed = removeCrossProjectApprovalPair(store, body.from, body.to);
      return { ok: true, removed, crossProjectApprovals: listCrossProjectApprovals(store) };
    }

    case 'crossProject.set': {
      // Strictly boolean, like `crossSession.set`.
      if (typeof body.enabled !== 'boolean') {
        return { ok: false, error: 'enabled must be a boolean' };
      }
      writeCrossProjectEnabled(store, body.enabled);
      return { ok: true, crossProjectEnabled: body.enabled };
    }

    case 'session.noLearn.list':
      return {
        ok: true,
        noLearnSessions: store
          .listSessions()
          .filter((s) => s.noLearn === true)
          .map((s) => s.sessionId),
      };

    case 'session.noLearn.set': {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId is required' };
      }
      if (typeof body.noLearn !== 'boolean') {
        return { ok: false, error: 'noLearn must be a boolean' };
      }
      store.setSessionNoLearn(body.sessionId, body.noLearn);
      return { ok: true, noLearn: body.noLearn };
    }

    // -- P3-M12b: the fast-growth session ---------------------------------

    case 'session.fastGrowth.create': {
      // Minted ALREADY MARKED, not marked afterwards: the engine reads the flag
      // once at the top of a turn, so a session created plain and flagged a
      // moment later could run its first turn as ordinary work — and that turn is
      // exactly the one the button was pressed for.
      //
      // The provider is left empty, as everywhere else a session is minted: the
      // turn that answers records who actually did (it is a hint, not a key).
      const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : undefined;
      // IT IS NAMED AT BIRTH, in BOTH places a name can live.
      //
      // The session used to be minted untitled, so the session list derived its
      // title the ordinary way — from the first user message — and the one
      // conversation the user had just deliberately created looked exactly like
      // every other one in the list. They could not find it, twice.
      //
      // `title` on the row is what the project session browser reads
      // (`deriveTitle`, which prefers it over the first message), and
      // `session.customTitle.*` is what the RECENT list reads and what the v1.6.0
      // rename writes. Auto-titling never overwrites either — nothing updates
      // `sessions.title` after insert, and the custom title wins over a derived
      // one by construction — so this survives the first turn rather than being
      // replaced by it.
      //
      // THE WORDS COME FROM THE CLIENT because this server has no locale (the
      // same reason harness pills carry codes and not sentences). A request
      // without one still gets a name, in English, rather than an empty title
      // that would put the bug straight back.
      const title =
        typeof body.title === 'string' && body.title.trim()
          ? body.title.trim().slice(0, FAST_GROWTH_TITLE_MAX)
          : 'Fast-growth session';
      const ref = store.createSession('', title, cwd);
      store.setSessionFastGrowth(ref.sessionId, true);
      store.setSetting(customTitleKey(ref.sessionId), title);
      // ---- AND NABY OPENS ITS MOUTH (§3.3b) ------------------------------
      //
      // The user pressed a button whose whole promise is that naby asks the
      // questions, arrived at an EMPTY conversation, and had to type "시작"
      // to find out what was expected of them. So one ordinary turn is fired
      // into the session it just minted, through the same orchestrator every
      // other turn uses — the greeting is in the transcript (or streaming into
      // it) by the time the tab opens.
      //
      // NOT AWAITED, ON PURPOSE. This response is what the client navigates on;
      // blocking it on a model call would trade an empty tab for a frozen
      // button. The run is detached anyway, and the tab tails it live. Every
      // failure inside is logged and swallowed — a kickoff that could fail the
      // creation would mean a machine with no engine configured cannot make a
      // fast-growth session at all.
      //
      // ONLY HERE. `session.fastGrowth.set` marks a conversation that already
      // exists and may already be mid-thread; an opening question dropped into
      // it would interrupt the user rather than greet them.
      void startFastGrowthKickoff({
        store,
        sessionId: ref.sessionId,
        ...(cwd ? { cwd } : {}),
        // The words travel from the client for the same reason the title does:
        // this server has no locale. Absent = the English default.
        ...(typeof body.kickoff === 'string' && body.kickoff.trim()
          ? { text: body.kickoff }
          : {}),
      });
      return { ok: true, sessionId: ref.sessionId, fastGrowth: true, title };
    }

    case 'session.continueInNewTab': {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId is required' };
      }
      const outcome = await continueSessionInNewTab(
        {
          store,
          // The store rides in twice on purpose: the flow reads and writes
          // sessions with it, and the summariser reads the user's provider choice
          // from it so its model call is billed where the user aimed it.
          summarize: modelHandoffSummarizer(store),
          // The name lands in BOTH places a name can live, exactly as the
          // fast-growth session's does — `sessions.title` for the project browser
          // and the custom-title setting for the Recent list and the tab bar.
          setCustomTitle: (sessionId, title) => store.setSetting(customTitleKey(sessionId), title),
          // The two bindings that name a session id from OUTSIDE the store. Both
          // are passed as seams (see `ContinueDeps`) so the flow's own tests never
          // touch a bot link or the scheduled-task file.
          //
          // A no-op on most machines: `repointLink` only moves a link that names
          // the old session, and the rebind only touches tasks bound to it.
          rebindTelegramLink: (fromId, toId) => void repointLink(store, fromId, toId),
          // IMPORTED LAZILY, exactly as the engine modules are: /api/naby is
          // imported by every settings request, and scheduledTasks drags in the
          // orchestrator and the run hub behind it.
          rebindScheduledTasks: async (fromId, toId) => {
            const { scheduledTaskManager } = await import('../scheduledTasks');
            await scheduledTaskManager.rebindSession(fromId, toId);
          },
        },
        {
          sessionId: body.sessionId,
          ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd } : {}),
          // THE WORDS TRAVEL FROM THE CLIENT because this server has no locale —
          // the same reason the fast-growth title does. An absent one falls back
          // to an English "Continued — …".
          ...(typeof body.title === 'string' && body.title.trim()
            ? { title: body.title }
            : {}),
        },
      );
      if (!outcome.ok) return { ok: false, error: outcome.error };
      console.log(
        `[handoff] continued session ${body.sessionId} into ${outcome.sessionId}` +
          (outcome.handoff ? ' with a handoff' : ` without one (${outcome.reason ?? 'unknown'})`) +
          ` (carried: ${outcome.carried.memoryKeys} memory key(s)` +
          `${outcome.carried.noLearn ? ', no-learn' : ''}` +
          `${outcome.carried.planMode ? ', plan mode' : ''}` +
          `${outcome.carried.failed.length ? `; failed: ${outcome.carried.failed.join(', ')}` : ''})`,
      );
      return {
        ok: true,
        sessionId: outcome.sessionId,
        title: outcome.title,
        handoff: outcome.handoff,
        // THE PROJECT THE TAB OPENS IN. Echoed rather than assumed by the client:
        // when the request carried no cwd the flow fell back to the SOURCE
        // session's project, and that is the only place the client can learn it.
        ...(outcome.cwd ? { cwd: outcome.cwd } : {}),
      };
    }

    case 'session.fastGrowth.set': {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId is required' };
      }
      if (typeof body.fastGrowth !== 'boolean') {
        return { ok: false, error: 'fastGrowth must be a boolean' };
      }
      store.setSessionFastGrowth(body.sessionId, body.fastGrowth);
      return { ok: true, fastGrowth: body.fastGrowth };
    }

    case 'policy.list': {
      const r = resolvePolicyScope(body.scope, body.scopeKey);
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, rules: store.listPolicyRules(r.scope, r.scopeKey) };
    }

    case 'policy.put': {
      const r = resolvePolicyScope(body.scope, body.scopeKey);
      if (!r.ok) return { ok: false, error: r.error };
      const pattern = typeof body.toolPattern === 'string' ? body.toolPattern.trim() : '';
      if (!pattern) return { ok: false, error: 'toolPattern is required' };
      if (body.effect !== 'allow' && body.effect !== 'deny' && body.effect !== 'ask') {
        return { ok: false, error: "effect must be 'allow', 'deny', or 'ask'" };
      }
      store.putPolicyRule({
        scope: r.scope,
        scopeKey: r.scopeKey,
        toolPattern: pattern,
        effect: body.effect as PolicyEffect,
      });
      return { ok: true, rules: store.listPolicyRules(r.scope, r.scopeKey) };
    }

    case 'policy.remove': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      store.removePolicyRule(body.id);
      return { ok: true };
    }

    case 'agent.list': {
      return { ok: true, agents: store.listAgents() };
    }

    case 'agent.put': {
      // THE BUILT-IN PERSONA IS READ-ONLY (user decision, 2026-07-30). Refused
      // HERE as well as in the store, for two different reasons: the store throw
      // is the invariant (nothing can get past it), and this is the ANSWER — a
      // sentence the panel can show, rather than a driver's error text leaking
      // into a toast. Both spellings of the attempt are caught: the well-known id,
      // and any id that happens to name a persona row.
      const targetId = typeof body.id === 'string' && body.id ? body.id : '';
      const targetKind = targetId ? store.getAgent(targetId)?.kind : undefined;
      if (targetId === BUILTIN_PERSONA_ID || targetKind === 'persona' || body.kind === 'persona') {
        return { ok: false, error: 'the built-in persona is read-only and cannot be edited' };
      }
      // A participant row is edited through `participant.put` (multi-agent-chat
      // §8.4). Saving it here would rewrite it as kind='custom' and drop its
      // profile — the Settings list shows every kind, so this is reachable.
      if (targetKind === 'participant') {
        return { ok: false, error: 'this agent is a conversation participant; edit it with participant.put' };
      }

      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return { ok: false, error: 'name is required' };
      // The name is the @-routing handle — it must address unambiguously, so no
      // whitespace (a turn line is parsed as `@name <rest>`).
      if (/\s/.test(name)) return { ok: false, error: 'name cannot contain spaces' };
      const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt.trim() : '';
      if (!systemPrompt) return { ok: false, error: 'systemPrompt is required' };

      // Every agent this route writes is 'custom' — unconditionally, now that the
      // persona is refused above. Only `seedBuiltinPersona` mints kind='persona',
      // and it does not come through here.
      const kind: AgentKind = 'custom';

      const memoryScope: MemoryScope =
        body.memoryScope === 'session' ||
        body.memoryScope === 'project' ||
        body.memoryScope === 'user' ||
        body.memoryScope === 'org'
          ? body.memoryScope
          : 'user';

      const escalation: AgentEscalation =
        body.escalation === 'telegram' || body.escalation === 'both' || body.escalation === 'inline'
          ? body.escalation
          : 'inline';

      const input: AgentInput = {
        ...(typeof body.id === 'string' && body.id ? { id: body.id } : {}),
        name,
        kind,
        ...(typeof body.description === 'string' && body.description.trim()
          ? { description: body.description.trim() }
          : {}),
        systemPrompt,
        ...(typeof body.model === 'string' && body.model.trim() ? { model: body.model.trim() } : {}),
        // An update that does not MENTION toolRefs keeps the row's allowlist.
        // `putAgent` replaces the whole row, and the Settings editor has no
        // toolRefs field — so before this, saving an imported agent unchanged
        // silently erased its restriction and WIDENED it to every tool. Widening
        // an agent's tools has to be a deliberate request (send the field), never
        // the side effect of editing its description.
        ...(Array.isArray(body.toolRefs)
          ? { toolRefs: body.toolRefs.filter((r) => typeof r === 'string') }
          : targetId && store.getAgent(targetId)?.toolRefs
            ? { toolRefs: store.getAgent(targetId)!.toolRefs! }
            : {}),
        memoryScope,
        autonomy: {
          escalation,
          // P3-M3c: store the step budget ALREADY CLAMPED (same `resolveMaxSteps`
          // the loop applies), so the value the user sees after saving is the
          // value that will actually run — a stored 999 next to a UI that says
          // "hard cap 20" would be a lie. 1 (or absent) means autonomy off, which
          // is the field's absence rather than a stored 1.
          ...(typeof body.maxSteps === 'number' && resolveMaxSteps(body.maxSteps) > 1
            ? { maxSteps: resolveMaxSteps(body.maxSteps) }
            : {}),
        },
      };

      try {
        const agent = store.putAgent(input);
        return { ok: true, agent, agents: store.listAgents() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }

    case 'agent.remove': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      // The store no-ops a persona delete (undeletable); reflect that to the UI so
      // it never shows a "removed" persona.
      store.removeAgent(body.id);
      return { ok: true, agents: store.listAgents() };
    }

    // Phase 3 (P3-M9, G1) — the persona's DELEGATION settings. Read and written
    // through lib/personaAutonomy, which owns the keys, the defaults and the
    // clamp; this route only validates what came off the wire.
    case 'personaAutonomy.get': {
      return {
        ok: true,
        personaAutonomy: readPersonaAutonomy(store),
        autonomyStepCap: AUTONOMY_STEP_CAP,
      };
    }

    case 'personaAutonomy.set': {
      // Both fields are optional — a save from one control must not reset the
      // other — but a field that IS present has to be usable. Rejecting here
      // rather than coercing means a UI bug surfaces as an error the user can
      // report, not as a setting that quietly became something else.
      if (body.escalation !== undefined) {
        if (
          body.escalation !== 'inline' &&
          body.escalation !== 'telegram' &&
          body.escalation !== 'both'
        ) {
          return { ok: false, error: "escalation must be 'inline', 'telegram', or 'both'" };
        }
      }
      if (body.maxSteps !== undefined && !Number.isFinite(body.maxSteps)) {
        return { ok: false, error: 'maxSteps must be a number' };
      }
      return {
        ok: true,
        personaAutonomy: writePersonaAutonomy(store, {
          ...(body.escalation !== undefined ? { escalation: body.escalation } : {}),
          ...(body.maxSteps !== undefined ? { maxSteps: body.maxSteps } : {}),
        }),
        autonomyStepCap: AUTONOMY_STEP_CAP,
      };
    }

    // -- conversation participants (multi-agent-chat MAC-M1, §8.4) -----------

    case 'participant.list': {
      return { ok: true, participants: listParticipantsWithCounts(store) };
    }

    case 'participant.put': {
      // The ONE write path (lib/participants.ts) — naby's approved drafts land
      // there too (multi-agent-chat §8.12, R8.4).
      const put = putParticipant(store, body);
      if (!put.ok) return { ok: false, error: put.error };
      return { ok: true, participant: put.participant, participants: listParticipantsWithCounts(store) };
    }

    case 'harnessMap.get': {
      return { ok: true, harnessMap: buildHarnessMap(store, typeof body.cwd === 'string' && body.cwd ? body.cwd : undefined) };
    }

    case 'participant.connect': {
      const r = setParticipantConnection(store, body, typeof body.cwd === 'string' && body.cwd ? body.cwd : undefined);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    case 'mcp.setEnabled': {
      const r = setMcpEnabled(store, body);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    case 'participant.remove': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const target = store.getAgent(body.id);
      if (!target) return { ok: true, participants: listParticipantsWithCounts(store) };
      if (!isParticipant(target)) {
        return { ok: false, error: 'only a conversation participant can be removed here' };
      }
      // The store takes the participant's session rows with it (§8.1), and the
      // pin goes too (§8.16).
      store.removeAgent(target.id);
      setParticipantPinned(store, target.id, false);
      return { ok: true, participants: listParticipantsWithCounts(store) };
    }

    case 'participant.duplicate': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const source = store.getAgent(body.id);
      if (!isParticipant(source)) {
        return { ok: false, error: 'only a conversation participant can be duplicated' };
      }
      // Case-insensitive, as the store's name rule is: `X-copy` is taken by `x-copy`.
      const takenNames = new Set(store.listAgents().map((a) => a.name.toLowerCase()));
      const name = uniqueCopyName(source.name, (n) => takenNames.has(n.toLowerCase()));
      try {
        const participant = store.putAgent({
          name,
          kind: 'participant',
          ...(source.description !== undefined ? { description: source.description } : {}),
          systemPrompt: source.systemPrompt,
          ...(source.model !== undefined ? { model: source.model } : {}),
          toolRefs: source.toolRefs ?? [],
          memoryScope: source.memoryScope,
          autonomy: { escalation: 'inline' },
          ...(source.profile !== undefined ? { profile: source.profile } : {}),
        });
        return { ok: true, participant, participants: listParticipantsWithCounts(store) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }

    // MAC-M4 — bring a participant in from a file (agent-import-adapters §2–§4).
    // The runtime decides everything about the file; this reads the machine,
    // applies the user's decisions and writes. Preview and apply parse the SAME
    // bytes twice on purpose: the apply must see the names and tools as they are
    // at the moment of writing, not as they were when the preview was drawn.
    case 'participant.import': {
      const fileName = typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim() : '';
      if (!fileName) return { ok: false, error: 'fileName is required' };
      const decoded = decodeImportBytes(body.bytesBase64);
      if (!decoded.ok) return { ok: false, error: decoded.error };
      let format: ImportFormat | undefined;
      if (body.format !== undefined && body.format !== '') {
        if (!IMPORTABLE_FORMATS.includes(body.format as ImportFormat)) {
          return { ok: false, error: `unknown format '${String(body.format)}'` };
        }
        format = body.format as ImportFormat;
      }
      const parsed = planParticipantImport(store, {
        fileName,
        bytes: decoded.bytes,
        ...(format ? { format } : {}),
        ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd } : {}),
        now: Date.now(),
      });
      if (!parsed.ok) {
        return { ok: false, error: parsed.problems.join('; '), errorKey: 'participantImport.problem' };
      }
      const { plan } = parsed;
      const view = (applied: boolean, agent: ImportPlan['agent'] = plan.agent) => ({
        format: plan.format,
        agent,
        losses: plan.losses,
        warnings: plan.warnings,
        report: plan.report,
        applied,
      });
      // PREVIEW: report and stop. Nothing is written.
      if (body.apply !== true) return { ok: true, participantImport: view(false) };

      const decided = applyImportDecisions(plan, readDecisions(body.decisions), store);
      if (!decided.ok) return { ok: false, error: decided.error };
      try {
        const participant = store.putAgent(decided.agent);
        return {
          ok: true,
          participant,
          participants: listParticipantsWithCounts(store),
          participantImport: view(true, decided.agent),
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }

    case 'participant.export': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const target = store.getAgent(body.id);
      if (!isParticipant(target)) return { ok: false, error: 'only a conversation participant can be exported here' };
      try {
        return { ok: true, participantExport: exportParticipant(target, Date.now()) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }

    case 'participant.exportBundle': {
      if (!Array.isArray(body.ids) || body.ids.length === 0) return { ok: false, error: 'ids is required' };
      const agents: Agent[] = [];
      for (const id of body.ids) {
        const a = typeof id === 'string' ? store.getAgent(id) : undefined;
        if (!isParticipant(a)) return { ok: false, error: `not a conversation participant: ${String(id)}` };
        agents.push(a);
      }
      return { ok: true, participantBundle: exportParticipantBundle(agents, Date.now()) };
    }

    case 'tools.list': {
      // `tiers` / `levels` (§8.14): each tool's permission tier, and the tools
      // each level includes — resolved here so the editor never judges a tool.
      return {
        ok: true,
        tools: participantToolCatalog(),
        tiers: participantToolTiers(),
        levels: participantToolsByLevel(),
      };
    }

    case 'session.participants.list': {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId is required' };
      }
      // A pin is a default seat (§8.16): a session made before the pin — here
      // or in another project — gets its pinned participants the first time
      // the chat reads it. One the user took out of this session stays out.
      if (store.getSession(body.sessionId)) seatPinnedParticipants(store, body.sessionId);
      // The roster reads its recommendation chips in the same request (§8.13).
      return {
        ok: true,
        naby: hubOf(store),
        participants: sessionRoster(store, body.sessionId),
        recommendations: pendingRecommendationViews(store, body.sessionId),
      };
    }

    // -- participant recommendations (multi-agent-chat MAC-M6, §8.13) ---------

    case 'session.recommendations.list': {
      if (typeof body.id === 'string' && body.id) {
        // Settings opened on ONE recommendation (`recommendation:<id>`): it does
        // not know the session, so the row says it.
        const rec = store.getParticipantRecommendation(body.id);
        if (!rec || rec.status !== 'pending') return { ok: true, recommendations: [] };
        return {
          ok: true,
          recommendations: pendingRecommendationViews(store, rec.sessionId).filter((r) => r.id === rec.id),
        };
      }
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId or id is required' };
      }
      return { ok: true, recommendations: pendingRecommendationViews(store, body.sessionId) };
    }

    case 'session.recommendations.dismiss':
    case 'session.recommendations.accept': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const accepting = body.action === 'session.recommendations.accept';
      const extra: Record<string, unknown> = {};
      if (accepting && 'agentId' in body && body.agentId !== undefined) {
        if (typeof body.agentId !== 'string' || !body.agentId) return { ok: false, error: 'agentId must be a string' };
        if (!isParticipant(store.getAgent(body.agentId))) {
          return { ok: false, error: `not a conversation participant: ${body.agentId}` };
        }
        extra.savedAgentId = body.agentId;
      }
      const closed = closeRecommendation(store, body.id, accepting ? 'accepted' : 'dismissed', extra);
      if (!closed.ok) return { ok: false, error: closed.error };
      return { ok: true, recommendations: pendingRecommendationViews(store, closed.recommendation.sessionId) };
    }

    case 'session.participants.add': {
      if (typeof body.agentId !== 'string' || !body.agentId) {
        return { ok: false, error: 'agentId is required' };
      }
      // A CHAT THAT HAS NOT SENT ITS FIRST MESSAGE has no session yet (the first
      // turn mints it). Adding a participant there used to be refused, so the
      // roster could not be set up before the conversation started. Without a
      // `sessionId` the session is minted here — the same way the first turn and
      // `session.fastGrowth.create` mint one — and returned, and the chat sends
      // its first message into it, so that turn already sees the participant.
      let sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : undefined;
      let minted = false;
      if (!sessionId) {
        if (body.sessionId !== undefined && body.sessionId !== null && body.sessionId !== '') {
          return { ok: false, error: 'sessionId must be a string' };
        }
        // Checked before minting, so a refused add leaves no empty session behind.
        if (!isParticipant(store.getAgent(body.agentId))) {
          return { ok: false, error: 'only a conversation participant can join a session' };
        }
        const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : undefined;
        sessionId = store.createSession('', undefined, cwd).sessionId;
        if (cwd) touchProjectAnnounced(store, cwd);
        minted = true;
      }
      // The cap check and the upsert are shared with naby's approved drafts.
      const added = addParticipantToSession(store, sessionId, body.agentId, 'user');
      if (!added.ok) {
        if (minted) store.deleteSession(sessionId);
        return { ok: false, error: added.error };
      }
      // A session minted here is the user's new conversation: the pinned
      // participants join it too (§8.16), after the one the user picked.
      if (minted) seatPinnedParticipants(store, sessionId);
      return {
        ok: true,
        naby: hubOf(store),
        participants: sessionRoster(store, sessionId),
        ...(minted ? { sessionId } : {}),
      };
    }

    case 'session.participants.remove': {
      if (typeof body.sessionId !== 'string' || !body.sessionId) {
        return { ok: false, error: 'sessionId is required' };
      }
      if (typeof body.agentId !== 'string' || !body.agentId) {
        return { ok: false, error: 'agentId is required' };
      }
      // naby is always in the roster and cannot be taken out (R2.1).
      if (body.agentId === BUILTIN_PERSONA_ID || store.getAgent(body.agentId)?.kind === 'persona') {
        return { ok: false, error: 'naby is always in the conversation and cannot be removed' };
      }
      store.removeSessionParticipant(body.sessionId, body.agentId);
      return { ok: true, naby: hubOf(store), participants: sessionRoster(store, body.sessionId) };
    }

    case 'session.draft.get':
    case 'session.draft.set':
    case 'session.draft.clear':
      return runSessionDraftAction(store, body);

    case 'participants.get': {
      return { ok: true, participantSettings: readParticipantSettings(store) };
    }

    case 'participants.pin': {
      if (typeof body.agentId !== 'string' || !body.agentId) return { ok: false, error: 'agentId is required' };
      if (typeof body.pinned !== 'boolean') return { ok: false, error: 'pinned must be a boolean' };
      // Unpinning is always allowed (it may name a participant since deleted);
      // only a real participant can be pinned.
      if (body.pinned && !isParticipant(store.getAgent(body.agentId))) {
        return { ok: false, error: `not a conversation participant: ${body.agentId}` };
      }
      setParticipantPinned(store, body.agentId, body.pinned);
      return { ok: true, participantSettings: readParticipantSettings(store) };
    }

    case 'app.language': {
      if (!writeUiLanguage(store, body.language)) return { ok: false, error: "language must be 'ko' or 'en'" };
      return { ok: true };
    }

    case 'agy.get': {
      const status = await agyStatus(store, { refresh: body.refresh === true });
      return { ok: true, agy: { settings: readAgySettings(store), status } };
    }

    case 'agy.set': {
      if (body.binaryPath !== undefined && typeof body.binaryPath !== 'string') {
        return { ok: false, error: 'binaryPath must be a string' };
      }
      const settings = writeAgySettings(store, typeof body.binaryPath === 'string' ? { binaryPath: body.binaryPath } : {});
      const status = await agyStatus(store, { refresh: typeof body.binaryPath === 'string' });
      return { ok: true, agy: { settings, status } };
    }

    case 'agy.test': {
      return { ok: true, agyTest: await runAgyTest(store, { reply: body.reply !== false }) };
    }

    case 'participants.set': {
      const parsed = parseParticipantSettingsInput(body as unknown as Record<string, unknown>);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      return { ok: true, participantSettings: writeParticipantSettings(store, parsed.input) };
    }

    case 'telegram.get': {
      const cfg = readTelegramConfig(store);
      return {
        ok: true,
        telegram: {
          enabled: cfg.enabled,
          botTokenRedacted: redactToken(cfg.botToken),
          chatId: cfg.chatId,
          syncMode: cfg.syncMode,
          ready: isTelegramReady(cfg),
          listener: telegramListenerDiagnostics(),
        },
      };
    }

    case 'telegram.set': {
      const patch: Partial<TelegramConfig> = {};
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
      // A blank token from the redacted UI means "unchanged" — never wipe a stored
      // secret because the form showed a mask. A non-blank value replaces it.
      if (typeof body.botToken === 'string' && body.botToken.trim()) patch.botToken = body.botToken.trim();
      if (typeof body.chatId === 'string') patch.chatId = body.chatId.trim();
      // Delivery mode (telegram-chat §8.1). Only the two known values are
      // accepted; anything else leaves the stored mode untouched.
      if (body.syncMode === 'always' || body.syncMode === 'manual') patch.syncMode = body.syncMode;
      // A NEW TOKEN IS A NEW BOT: its command menu is empty until we publish one,
      // so the once-per-process guard has to be lifted here or the menu would
      // only appear after a restart.
      if (patch.botToken) resetBotCommandRegistration();
      writeTelegramConfig(store, patch);
      const cfg = readTelegramConfig(store);
      // Saving is what turns two-way chat ON (telegram-chat §5): the loop runs
      // whenever the config can chat, so it starts here rather than waiting for
      // an escalation that may never come. Both calls are best-effort and neither
      // is awaited — Settings must answer at once.
      if (isTelegramReady(cfg)) {
        void registerTelegramCommands(store);
        ensureListener(store);
      } else {
        // Disabled or half-configured: the loop notices on its next iteration and
        // exits (it re-reads the config every pass), so nothing to do here.
        stopTelegramListener();
      }
      return {
        ok: true,
        telegram: {
          enabled: cfg.enabled,
          botTokenRedacted: redactToken(cfg.botToken),
          chatId: cfg.chatId,
          syncMode: cfg.syncMode,
          ready: isTelegramReady(cfg),
        },
      };
    }

    case 'telegram.test': {
      const cfg = readTelegramConfig(store);
      if (!cfg.botToken || !cfg.chatId) {
        return { ok: false, error: 'Set a bot token and chat id first.' };
      }
      const sent = await sendTelegramMessage(cfg, '🤖 naby test — Telegram is connected.');
      return sent.ok ? { ok: true } : { ok: false, error: sent.error };
    }

    case 'telegram.detectChat': {
      const cfg = readTelegramConfig(store);
      // ONE getUpdates PER BOT (telegram-chat §5). Detect calls getUpdates too,
      // and with the listener promoted to always-on the two would collide with a
      // 409 — which reads to the user as "Detect is broken". So the loop hands
      // the slot over for the length of the call and takes it back after. The
      // shared watermark already prevents a double interpretation of whatever
      // Detect consumes.
      await pauseTelegramListener();
      try {
        const found = await detectChatId(cfg);
        if (!found.ok) return { ok: false, error: found.error };
        // Persist it so the next get/test uses it, and echo it to the UI.
        writeTelegramConfig(store, { chatId: found.chatId });
        return { ok: true, chatId: found.chatId };
      } finally {
        resumeTelegramListener(store);
      }
    }

    case 'approval.resolve': {
      if (typeof body.approvalId !== 'string' || !body.approvalId) {
        return { ok: false, error: 'approvalId is required' };
      }
      if (body.decision !== 'allow' && body.decision !== 'deny') {
        return { ok: false, error: "decision must be 'allow' or 'deny'" };
      }
      const gateDecision =
        body.decision === 'allow'
          ? ({ behavior: 'allow' } as const)
          : ({ behavior: 'deny', reason: userDeclinedReason('app') } as const);
      // Asked BEFORE resolving: the registry forgets the entry on resolve.
      const pattern = typeof body.toolPattern === 'string' ? body.toolPattern.trim() : '';
      const mayRemember = approvalMayRemember(body.approvalId, pattern);
      // A draft's corrections travel with the answer; the draft's executor
      // re-validates them before anything is written (R8.3). Only string fields
      // of the five editable ones are passed on.
      const extras = approvalExtrasFrom(body);
      const resolved = resolveApproval(body.approvalId, gateDecision, extras);
      // Remember: persist a rule so this tool no longer prompts in that scope.
      // NEVER for a participant proposal (multi-agent-chat §8.2) or a participant
      // draft (§8.12, R8.2): those are decisions about one participant, not a
      // tool policy, and a draft always asks.
      if (body.remember && pattern && mayRemember) {
        const r = resolvePolicyScope(body.scope, body.scopeKey);
        if (r.ok) {
          store.putPolicyRule({
            scope: r.scope,
            scopeKey: r.scopeKey,
            toolPattern: pattern,
            effect: body.decision,
          });
        }
      }
      return { ok: true, resolved };
    }

    // Phase 3 (P3-M5) — settle a paused check-in with the option the user picked.
    // Shaped like `approval.resolve` and for the same reason: the turn is
    // suspended in another request's promise, and this is what wakes it.
    case 'checkin.resolve': {
      if (typeof body.checkinId !== 'string' || !body.checkinId) {
        return { ok: false, error: 'checkinId is required' };
      }
      // -1 means "the user answered in their own words" and REQUIRES those words:
      // resolving with neither an index nor text would hand the agent an empty
      // decision, which is worse than the prompt having timed out.
      const chosen = typeof body.chosen === 'number' ? Math.trunc(body.chosen) : NaN;
      if (Number.isNaN(chosen) || chosen < -1) {
        return { ok: false, error: 'chosen must be an option index, or -1 with a correction' };
      }
      const correction = typeof body.correction === 'string' ? body.correction.trim() : '';
      if (chosen === -1 && !correction) {
        return { ok: false, error: 'a free-text answer needs `correction`' };
      }
      const resolved = resolveCheckin(body.checkinId, {
        chosen,
        ...(correction ? { correction } : {}),
      });
      return { ok: true, resolved };
    }

    // Phase 3 (P3-M5) — the trust-meter reading. Defaults to the built-in persona,
    // which is the agent the Settings panel is about; an `agentId` reads a custom
    // agent instead. Never throws on an empty ledger: an unmeasured agent reads as
    // an egg, which is the honest answer rather than an error.
    case 'growth.get': {
      const agentId = typeof body.agentId === 'string' && body.agentId ? body.agentId : BUILTIN_PERSONA_ID;
      const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : undefined;
      return {
        ok: true,
        growth: growthReport(store, agentId),
        // P3-M8c: shipped alongside, never folded in. `safeLearningReport`
        // swallows its own failures so a learning count can never be the reason
        // the trust meter fails to render.
        learning: safeLearningReport(store, agentId, { ...(cwd ? { cwd } : {}) }),
      };
    }

    // Phase 3 (P3-M8a) — run a reflection sweep NOW, rather than waiting for the
    // next turn to kick one (spec §4.3). Exists for tests and for a user who wants
    // the ledger brought up to date on demand; it takes the same path the engine's
    // fire-and-forget trigger takes, so there is one sweep implementation.
    //
    // Awaited here, unlike the engine's trigger: an on-demand caller asked for the
    // counts, so returning before the work is done would report zeros.
    case 'speech.correct': {
      if (typeof body.text !== 'string') return { ok: false, error: 'text is required' };
      // A dictated message is at most two minutes of speech; anything far longer
      // did not come from the recorder.
      if (body.text.length > 4_000) {
        return { ok: true, speech: { text: body.text, status: 'skipped', reason: 'too long' } };
      }
      const speech = await correctSpeechTranscript(
        {
          text: body.text,
          ...(typeof body.sessionId === 'string' && body.sessionId ? { sessionId: body.sessionId } : {}),
          ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd } : {}),
        },
        { store },
      );
      return { ok: true, speech };
    }

    case 'speech.settings.get':
      return { ok: true, speechSettings: readSpeechSettings(store) };

    case 'speech.settings.set': {
      if (!body.patch || typeof body.patch !== 'object' || Array.isArray(body.patch)) {
        return { ok: false, error: 'patch must be an object' };
      }
      return { ok: true, speechSettings: writeSpeechSettings(store, body.patch) };
    }

    case 'reflection.run': {
      // The judge gets the store for the same reason `kickReflectionSweep` hands
      // its default one the store: the sweep must bill the provider the user
      // picked, not whichever profile holds the first key.
      const sweep = await runReflectionSweep(store, modelReflectionJudge(store), {
        ...(typeof body.excludeSessionId === 'string' && body.excludeSessionId
          ? { excludeSessionId: body.excludeSessionId }
          : {}),
      });
      return { ok: true, reflection: sweep };
    }

    // Phase 3 (P3-M6) — build the export pair. Nothing is written and nothing
    // leaves the machine here: the client shows the report first and only then
    // offers to save, because "it exported fine" is not informed consent about
    // a file containing what naby learned about its user.
    case 'agent.export': {
      if (typeof body.agentId !== 'string' || !body.agentId) {
        return { ok: false, error: 'agentId is required' };
      }
      const target = store.getAgent(body.agentId);
      if (!target) return { ok: false, error: 'no such agent' };
      return {
        ok: true,
        export: exportAgent(store, target, {
          ...(typeof body.cwd === 'string' && body.cwd ? { cwd: body.cwd } : {}),
          now: Date.now(),
        }),
      };
    }

    // Phase 3 (P3-M7) — parse a sidecar, and only write when told to. The parse
    // is where every trust rule lives (runtime `agent-import.ts`); this decides
    // nothing about the file's contents, it just reports and then applies.
    case 'agent.import': {
      if (typeof body.sidecar !== 'string' || !body.sidecar.trim()) {
        return { ok: false, error: 'sidecar is required' };
      }
      const parsed = parseAgentSidecar(body.sidecar, {
        trustLedger: body.trustLedger === true,
        // Read fresh so a name minted between the preview and the apply is still
        // seen — the rename has to be right at the moment of writing.
        existingNames: store.listAgents().map((a) => a.name),
        now: Date.now(),
      });
      if (!parsed.ok) {
        // A participant export is sidecar v2, which this (custom-agent) path
        // refuses by design (agent-import-adapters §5). Say where it does go.
        let version: unknown;
        try {
          version = (JSON.parse(body.sidecar) as { formatVersion?: unknown }).formatVersion;
        } catch {
          version = undefined;
        }
        if (typeof version === 'number' && version > 1) {
          return {
            ok: false,
            error: `${parsed.problems.join('; ')} — if this is a participant file, use Import in Settings › naby › Participants`,
            errorKey: 'agentImport.useParticipantImport',
          };
        }
        return { ok: false, error: parsed.problems.join('; ') };
      }

      // PREVIEW: report and stop. Nothing is written, so the user can decline
      // after seeing what a colleague's file actually contains.
      if (body.apply !== true) {
        return {
          ok: true,
          import: { report: parsed.plan.report, origin: parsed.plan.origin, applied: false },
        };
      }

      const outcome = applyAgentImport(store, parsed.plan);
      return {
        ok: true,
        agents: store.listAgents(),
        agent: outcome.agent,
        import: {
          report: parsed.plan.report,
          origin: parsed.plan.origin,
          applied: true,
          ledgerWritten: outcome.ledgerWritten,
        },
      };
    }

    // The live model catalog. Cached in settings because a probe is not free:
    // Claude's spawns the CLI (~1.6s measured), Google's is a network round trip.
    // Neither is something to pay on every render of a chat header or a settings
    // screen.
    case 'models.list': {
      if (body.provider === GOOGLE_PROVIDER_ID) {
        const cached = readModelCache(
          store.getSetting(modelCacheKey('google')),
          'google',
          isModelId,
        );
        const fresh =
          cached !== null &&
          Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS &&
          cached.models.length > 0;
        if (fresh && body.refresh !== true) {
          return {
            ok: true,
            models: { google: cached!.models, fetchedAt: cached!.fetchedAt, cached: true },
          };
        }
        /** Whatever is cached — the answer for every failure below. A stale list
         *  beats an empty picker, and the settings form still takes a typed id. */
        const fallback = (): NabyActionResult => {
          const have = cached?.models ?? [];
          return {
            ok: true,
            models: { google: have, fetchedAt: cached?.fetchedAt ?? 0, cached: have.length > 0 },
          };
        };
        // THE KEY IS READ HERE, IN THE SERVER, AND GOES NO FURTHER. This is the
        // same resolution a turn runs; the secret is handed to the runtime's
        // catalogue call and what comes back — and what this route returns — is a
        // list of model ids. A user with no Google key saved simply gets the
        // fallback, which is why this never becomes an error the settings screen
        // has to render.
        const resolution = await resolveProviderCredential({ providerId: GOOGLE_PROVIDER_ID });
        if (!resolution.ok) return fallback();
        const probed = await listGoogleModels({ apiKey: resolution.value.apiKey });
        // `undefined` = could not ask (offline, refused, timed out). `[]` = asked
        // and nothing qualifies, which is also no reason to throw away a list that
        // worked yesterday.
        if (!probed || probed.length === 0) return fallback();
        const fetchedAt = Date.now();
        writeModelCache(store, 'google', fetchedAt, probed);
        return { ok: true, models: { google: probed, fetchedAt, cached: false } };
      }

      const cached = readModelCache(
        store.getSetting(modelCacheKey('claude')),
        'claude',
        isClaudeModel,
      );
      // WHICH SDK WOULD ANSWER A PROBE RIGHT NOW — the second half of the
      // freshness rule, alongside the TTL. See `claudeModelCacheIsFresh`.
      const sdk = claudeAgentSdkVersion();
      const fresh = claudeModelCacheIsFresh(cached, Date.now(), sdk);
      if (fresh && body.refresh !== true) {
        return { ok: true, models: { claude: cached!.models, fetchedAt: cached!.fetchedAt, cached: true } };
      }
      const probed = await probeClaudeModels();
      if (!probed) {
        // Not signed in, SDK absent, or the CLI did not answer in time. Hand back
        // whatever was cached rather than nothing: a stale list beats an empty
        // picker, and the client's own fallback covers a cold cache. `cached` is
        // only true when there is genuinely something cached — reporting a cache
        // hit for an empty list would be a small lie the client cannot check.
        const have = cached?.models ?? [];
        return {
          ok: true,
          models: { claude: have, fetchedAt: cached?.fetchedAt ?? 0, cached: have.length > 0 },
        };
      }
      const fetchedAt = Date.now();
      writeModelCache(store, 'claude', fetchedAt, probed, sdk);
      return { ok: true, models: { claude: probed, fetchedAt, cached: false } };
    }

    /**
     * HOW MUCH OF THE PLAN IS LEFT — both windows, on demand, best-effort.
     *
     * ── WHAT IT DOES NOT DO ──────────────────────────────────────────────────
     * IT WRITES NOTHING TO THE TRANSCRIPT, and that is structural rather than
     * careful: this is an HTTP action, not an `EngineEvent`, so it never enters
     * `runTurn`'s stream and cannot reach the fold in runtime/session.ts that
     * mints `RuntimeMessage`s. The rule it is respecting is the one written at
     * length beside the `rate_limit` case there — an account's billing state must
     * not go into a transcript that has to replay on an engine with no
     * subscription. The only thing this case touches is one settings row holding
     * its own cache. `usageLimitsTranscript.test.ts` pins that.
     *
     * IT NEVER BRANCHES ANYTHING. No turn is shortened, no run is stopped, no
     * model is downgraded because a window is full. It is for telling the user.
     *
     * ── THE TWO SOURCES ──────────────────────────────────────────────────────
     *   sdk  `probeClaudeUsage` — the Agent SDK's usage query, asked over an idle
     *        prompt that spends no tokens. PRIMARY: it goes through the session
     *        naby itself authenticated, so it is correct for the account this app
     *        is using even when that is one of several isolated ones.
     *   cli  `readClaudeCliUsage` — Claude Code's own status-line cache. Reads no
     *        credential and makes no network call, and REFUSES to answer unless
     *        it provably describes the same account (see that module's header;
     *        `~/.claude` can be a different subscription entirely).
     *
     * The merge keeps, per window, whichever reading has LESS LEFT. The failure
     * is asymmetric — a user told 5% when the truth is 84% loses a long run —
     * so the tie-break is too.
     *
     * ── EVERY FAILURE ENDS IN A NUMBER WE ACTUALLY HAVE, OR IN NOTHING ───────
     * Neither source answering does NOT fall back to the cache indefinitely: past
     * `SUBSCRIPTION_USAGE_MAX_STALE_MS` the cached reading stops being served and
     * the bar goes quiet. Serving a frozen percentage forever is the exact defect
     * that made `.hud_cache` unusable as a lone source, and it would be no less a
     * defect for being our own cache.
     */
    case 'usage.limits': {
      // PER ACCOUNT. A single shared cache row would show one subscription's
      // numbers under another's name for up to fifteen minutes after a switch —
      // which is the same cross-account error the merge guard exists to prevent,
      // arriving by a different route.
      const accountId = activeClaudeAccountId(store);
      const cacheKey = `usage.limits.cache.${accountId ?? 'default'}`;
      const cached = readUsageCache(store.getSetting(cacheKey));
      const now = Date.now();
      const state = usageCacheState(cached, now, body.refresh === true);

      // Inside the TTL: answer from the row and touch nothing. This is the branch
      // that makes the client's "ask on every turn end" free.
      if (state === 'fresh' && cached) return { ok: true, usage: { ...cached, cached: true } };

      /** What to answer when a look fails: the last good reading while it is
       *  still young enough to BE a reading, otherwise silence. Silence is
       *  `limits: null` — never a zero, and `fetchedAt: 0` so the client cannot
       *  age a reading that does not exist. */
      const fallback = (): NabyActionResult => {
        if (state === 'stale-usable' && cached) return { ok: true, usage: { ...cached, cached: true } };
        return {
          ok: true,
          usage: { limits: null, fetchedAt: 0, cached: false, sources: [], cliReason: 'no-cache' },
        };
      };

      // Both sources are consulted every time, and INDEPENDENTLY: the CLI read is
      // a local file, so it costs nothing and must not be skipped just because
      // the SDK answered — the whole point is that the pessimistic one wins.
      const sdkUsage = await probeClaudeUsage(accountId ? { accountId } : {});
      const cli = readClaudeCliUsage({ ...(accountId ? { accountId } : {}), now });
      // `sdkUsage` FIRST: it is the preferred source on a tie, being the one that
      // is per-account correct by construction.
      const limits = mergeSubscriptionUsage(sdkUsage, cli.usage);
      if (!limits) return fallback();

      const sources: ('sdk' | 'cli')[] = [
        ...(sdkUsage ? (['sdk'] as const) : []),
        ...(cli.usage ? (['cli'] as const) : []),
      ];
      const fresh = { limits, fetchedAt: now, sources, cliReason: cli.reason };
      writeUsageCache(store, cacheKey, fresh);
      return { ok: true, usage: { ...fresh, cached: false } };
    }

    // Phase 1.5 (P15-07) — cold start. Read-only.
    case 'bootstrap.get': {
      const existingRows = store.getScopedMemory('user', DEFAULT_USER_ID);
      const existing: Record<string, string> = {};
      for (const q of BOOTSTRAP_QUESTIONS) {
        const row = existingRows.find((m) => m.key === q.id);
        if (row) existing[q.id] = row.value;
      }
      return {
        ok: true,
        bootstrap: {
          offer: shouldOfferBootstrap({
            doneFlag: store.getSetting(BOOTSTRAP_DONE_KEY),
            existingKeys: Object.keys(existing),
          }),
          questions: BOOTSTRAP_QUESTIONS,
          existing,
        },
      };
    }

    // Writes the answers, then records the interview as done EITHER WAY: a user
    // who answered one question and a user who dismissed it both mean "stop
    // asking", and re-offering a form someone closed is how a first run turns
    // annoying.
    case 'bootstrap.save': {
      let stored = 0;
      let skipped: Array<{ id: string; reason: string }> = [];
      if (!body.dismiss && body.answers && typeof body.answers === 'object') {
        const plan = answersToMemory(body.answers as Record<string, string>, {
          userId: DEFAULT_USER_ID,
          now: Date.now(),
        });
        skipped = plan.skipped;
        for (const write of plan.writes) {
          try {
            store.putMemory(write);
            stored += 1;
          } catch (e) {
            // A gate refusal is information, not a crash — and there is no reason
            // one bad answer should lose the others.
            skipped.push({ id: write.key, reason: e instanceof Error ? e.message : String(e) });
          }
        }
      }
      store.setSetting(BOOTSTRAP_DONE_KEY, 'true');
      return {
        ok: true,
        bootstrap: {
          offer: false,
          questions: BOOTSTRAP_QUESTIONS,
          existing: {},
          stored,
          skipped,
        },
      };
    }

    case 'model.set': {
      // THE BOTTOM-BAR MODEL PICK for one engine scope. Stored under a per-scope
      // key so switching engines never carries a model onto an engine that lacks
      // it; the client also threads the pick into the turn payload, so this is the
      // durable copy that survives a reload. An unknown scope is rejected rather
      // than silently written — only the two engines with a per-turn choice.
      if (typeof body.providerId !== 'string' || !MODEL_SCOPES.includes(body.providerId)) {
        return { ok: false, error: `unknown model scope "${String(body.providerId)}"` };
      }
      if (typeof body.model !== 'string') {
        return { ok: false, error: 'model must be a string' };
      }
      if (body.sessionId !== undefined) {
        if (typeof body.sessionId !== 'string' || !SESSION_ID_RE.test(body.sessionId)) {
          return { ok: false, error: 'invalid sessionId' };
        }
        // The session's own copy: this is what makes the pick independent.
        store.setSetting(sessionModelSettingKey(body.providerId, body.sessionId), body.model);
      }
      // '' clears the pick (back to the engine default); the store keeps '' and
      // readSelectedModels trims it out, so an absent scope reads as "no pick".
      // Written on every pick so the NEXT new chat starts from the latest choice;
      // existing sessions read their own key and are not affected by it.
      store.setSetting(modelSettingKey(body.providerId), body.model);
      return { ok: true };
    }

    case 'model.get': {
      if (typeof body.providerId !== 'string' || !MODEL_SCOPES.includes(body.providerId)) {
        return { ok: false, error: `unknown model scope "${String(body.providerId)}"` };
      }
      if (typeof body.sessionId !== 'string' || !SESSION_ID_RE.test(body.sessionId)) {
        return { ok: false, error: 'invalid sessionId' };
      }
      // `pinned` distinguishes "this session chose the engine default ('')" from
      // "this session has never been pinned" — the client pins the latter.
      const raw = store.getSetting(sessionModelSettingKey(body.providerId, body.sessionId));
      return { ok: true, model: raw?.trim() ?? '', pinned: raw !== undefined };
    }

    case 'claude.login': {
      // Kick off the interactive browser OAuth by spawning `claude auth login`
      // (detached — the runtime does not block on the user). Returns promptly
      // with `started:true`; the UI then polls status (force re-check) until the
      // sign-in lands. `command` is the copy-paste fallback for a headless box.
      //
      // IN THE SELECTED ACCOUNT'S NAMESPACE, when there is one: the chip that
      // offers this button is describing that account (see readNabyState), so
      // signing in anywhere else would fix nothing the user can see.
      const result = claudeLoginForAccount(activeClaudeAccountId(store), {
        ...(typeof body.email === 'string' ? { email: body.email } : {}),
        ...(typeof body.console === 'boolean' ? { console: body.console } : {}),
      });
      // A refusal because there is NO CLI carries install instructions; pass them
      // through so the UI can offer the command instead of only the complaint.
      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          // The short form travels BESIDE the long one, not instead of it. The
          // chat chip renders a failure in a small amber span where four
          // sentences read as a wall; the settings card has room for all of it.
          // Both come from the runtime so neither is a second wording.
          ...(result.installHelp
            ? { installHelp: result.installHelp, errorHeadline: CLAUDE_CLI_MISSING_HEADLINE }
            : {}),
        };
      }
      return { ok: true, started: true, command: result.command };
    }

    case 'claude.logout': {
      // Sign out of the LOCAL Claude dev sign-in by running `claude auth logout`
      // (a clean CLI logout — the runtime resolves a de-shimmed binary and owns
      // the safety; see `claudeLogout`). No secret crosses this boundary. The
      // runtime resets its login cache, so the next GET (or the UI's explicit
      // re-check) reports signed-out immediately rather than a 10s-stale answer.
      //
      // Of the SELECTED account when there is one — the same namespace the chip
      // is describing. The account itself is kept: this is "sign out", not
      // "remove", so the folder and the row survive and a later sign-in lands
      // back in the same place.
      const result = await claudeLogoutForAccount(activeClaudeAccountId(store));
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, removed: result.removed };
    }

    // -- more than one Claude subscription (claude-multi-account §5) ----------
    //
    // The runtime owns every one of these: it mints the id, resolves the folder,
    // builds the environment, and runs the same `claude auth` CLI the single
    // account path runs. This file only decides WHEN they may happen — which is
    // where §5.4's refusal and §5.5's activity line live, because both are
    // policy about the app's state rather than about an account.

    case 'claude-account.add': {
      // Creates the namespace, probes isolation, and spawns the browser flow —
      // and cleans up after itself on every failure, so a refusal leaves no row.
      const result = await addClaudeAccount(store, {
        ...(typeof body.email === 'string' ? { email: body.email } : {}),
        ...(typeof body.console === 'boolean' ? { console: body.console } : {}),
      });
      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          // §5.3 — the machine cannot keep sign-ins apart. The verdict is already
          // stored, so the account block in this reply says `supported:false` and
          // the screen puts the feature away.
          ...(result.isolationBroken ? { errorKey: 'claudeAccounts.notIsolated' } : {}),
          ...(result.installHelp
            ? { installHelp: result.installHelp, errorHeadline: CLAUDE_CLI_MISSING_HEADLINE }
            : {}),
        };
      }
      return {
        ok: true,
        started: true,
        accountId: result.accountId,
        command: result.command,
        claudeAccounts: describeClaudeAccounts(store),
      };
    }

    case 'claude-account.verify': {
      if (!isClaudeAccountId(body.accountId)) {
        return { ok: false, error: 'accountId is required' };
      }
      const result = await verifyClaudeAccount(store, body.accountId);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, claudeAccounts: describeClaudeAccounts(store) };
    }

    case 'claude-account.select': {
      // '' is a real choice: "use the one sign-in this computer has", which is
      // how a user gets back to single-account behaviour without deleting
      // anything.
      const wanted = typeof body.accountId === 'string' ? body.accountId.trim() : '';
      if (wanted && !listClaudeAccounts(store).some((a) => a.id === wanted)) {
        return { ok: false, error: 'unknown account' };
      }
      // §5.4 — ACCEPT THE SWITCH, EVEN MID-TURN, AND DISCLOSE THE LAG. The
      // environment is fixed into the child process at turn start (engines/naby.ts
      // pins `activeClaudeAccountId` there), so a running turn keeps spending the
      // account it began on. Refusing the switch until it finished only made the
      // user wait; instead the selection always lands and, when a turn is running,
      // the reply carries `appliesNextTurn` so the UI can say the new account
      // answers from the NEXT turn. The disagreement is a stated fact, not a lie.
      let appliesNextTurn = false;
      if (activeClaudeAccountId(store) !== (wanted || undefined)) {
        // Computed only for a switch that actually happens: a re-click on the
        // already-active row must not announce a lag for a change that did not.
        appliesNextTurn = anyRunActive();
        setActiveClaudeAccount(store, wanted || null);
        // The next status read must not be answered from the previous account's
        // ten-second-old entry.
        resetClaudeLoginCache();
        // §5.5 — the only durable record of WHICH account's limits a conversation
        // spent. The id and the email, and deliberately NOT the config directory:
        // the activity log is a file people read, grep and attach to bug reports.
        const chosen = listClaudeAccounts(store).find((a) => a.id === wanted);
        logActivity('setting_change', {
          setting: 'claude.activeAccount',
          accountId: wanted || null,
          email: chosen?.email ?? null,
        });
      }
      return { ok: true, appliesNextTurn, claudeAccounts: describeClaudeAccounts(store) };
    }

    case 'claude-account.remove': {
      if (!isClaudeAccountId(body.accountId)) {
        return { ok: false, error: 'accountId is required' };
      }
      // §5.4 — REMOVE STILL REFUSES MID-TURN, and here the reason is SAFETY, not
      // honesty: removing the active account logs it out of its namespace and
      // rmSync's the directory out from under a child process that is still
      // running as that account. A switch is now accepted (only its effect is
      // deferred), but a removal cannot be — so it keeps its own message, distinct
      // from the switch copy, which no longer talks about switching at all.
      if (activeClaudeAccountId(store) === body.accountId && anyRunActive()) {
        return {
          ok: false,
          error: 'An answer is still being written. Wait for it to finish, then remove this account.',
          errorKey: 'claudeAccounts.busyRemove',
        };
      }
      const result = await removeClaudeAccount(store, body.accountId);
      if (!result.ok) return { ok: false, error: result.error };
      if (result.wasActive) {
        logActivity('setting_change', {
          setting: 'claude.activeAccount',
          accountId: null,
          email: null,
        });
      }
      return {
        ok: true,
        removed: true,
        loggedOut: result.loggedOut,
        claudeAccounts: describeClaudeAccounts(store),
      };
    }

    case 'chatgpt-oauth.signin': {
      // The HTTP mirror of `chatgpt-oauth:signin` (the old IPC channel). Runs the
      // browser PKCE flow on the main side through the in-process account bridge
      // and resolves with LABELS only once the token set is stored in the vault.
      // Seal-gated exactly like the Claude actions: refused when the flag is off.
      if (!isChatgptOauthEnabled()) {
        return { ok: false, error: 'ChatGPT subscription sign-in is a dev-only, flag-sealed feature.' };
      }
      const bridge = getChatgptOauthBridge();
      if (!bridge) {
        return { ok: false, error: 'ChatGPT subscription sign-in is not available in this build.' };
      }
      try {
        const s = await bridge.signIn();
        return {
          ok: true,
          chatgpt: { available: true, signedIn: s.signedIn, email: s.email, accountId: s.accountId },
        };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Could not sign in.' };
      }
    }

    case 'chatgpt-oauth.signout': {
      // Clear the stored token set (idempotent). No secret crosses this boundary.
      // With the seal closed there is nothing stored — report signed-out cleanly.
      if (!isChatgptOauthEnabled()) {
        return { ok: true, chatgpt: { available: false, signedIn: false, email: null, accountId: null } };
      }
      const bridge = getChatgptOauthBridge();
      if (bridge) {
        try {
          await bridge.signOut();
        } catch {
          // A failed clear leaves the vault as-is; the next GET corrects the chip.
        }
      }
      return { ok: true, chatgpt: { available: true, signedIn: false, email: null, accountId: null } };
    }

    case 'mcp.upsert': {
      const problems = validateMcpEntry(body.entry);
      if (problems.length > 0) return { ok: false, error: problems.join('; ') };
      const incoming = body.entry as McpEntry;
      // A BROWSER-OAUTH ROW IS SIGNED IN TO, NOT SAVED (mcp-oauth-catalog §3.1,
      // §3.3). Writing one here would create a row before its sign-in; editing one
      // here could move its stored tokens to another URL or strip `auth`. The
      // tokens are keyed by the name, so the row is changed only by a sign-in
      // (`mcpOAuth.login`) or removed.
      const stored = store.listMcpEntries().find((e) => e.name === incoming.name);
      if (
        (incoming.transport !== 'stdio' && incoming.auth === 'oauth') ||
        (stored && stored.transport !== 'stdio' && stored.auth === 'oauth')
      ) {
        return {
          ok: false,
          error: `"${incoming.name}" signs in through the browser; use its log-in button, or remove it and add it again`,
          errorKey: 'mcpOAuth.oauthRowLocked',
        };
      }
      store.upsertMcpEntry(incoming);
      return { ok: true };
    }

    case 'mcp.remove': {
      if (typeof body.name !== 'string' || !body.name) {
        return { ok: false, error: 'name is required' };
      }
      // The sign-in goes with the row (mcp-oauth-catalog §3.3): the tokens are
      // keyed by name, and a token left behind would quietly sign in a later row
      // that reused it. A preset's sign-in belongs to `systemMcp.remove`.
      if (isPresetName(body.name)) store.removeMcpEntry(body.name);
      else forgetMcpServer(store, body.name);
      return { ok: true };
    }

    case 'mcp.approve': {
      // THE HITL STEP. Flip an agent-proposed server to active. Reads the stored
      // entry (secrets intact, server-side) and rewrites only its status, so the
      // redacted UI never has to round-trip the env/headers it cannot see. Reject
      // is just `mcp.remove`.
      if (typeof body.name !== 'string' || !body.name) {
        return { ok: false, error: 'name is required' };
      }
      const stored = store.listMcpEntries().find((e) => e.name === body.name);
      if (!stored) return { ok: false, error: `no MCP server named "${body.name}"` };
      store.upsertMcpEntry({ ...stored, status: 'enabled' });
      return { ok: true };
    }

    case 'mcp.test': {
      // Connect, list, close — see `probeMcpServer`. This case owns only the
      // SENTENCE; the connecting is shared with `systemMcp.test` so the two can
      // never come to mean different things.
      const probe = await probeMcpServer(store, body.name);
      if (!probe.ok) return { ok: false, error: probe.error };
      return {
        ok: true,
        message: `Connected. ${probe.toolCount} tool(s) available, each of which will go through the approval gate.`,
        tools: probe.toolNames,
      };
    }

    // -----------------------------------------------------------------------
    // The BUILT-IN System MCP presets (skill-hub-builtin §2.2)
    // -----------------------------------------------------------------------
    //
    // WHY THESE EXIST AT ALL, given `mcp.upsert` could store the same rows: the
    // client would then have to know the URL or the command, the transport, and
    // the header/env names, and would have to SEND a block containing the secret —
    // which is the one thing `redactEntry` refuses to hand back, so the UI could
    // never show or preserve what it had just written. Assembling server-side from
    // the registry means secrets move in exactly one direction and the user types
    // exactly what only they can know.
    //
    // THREE CASES, NO PER-PRESET BRANCHING. Everything specific to a server lives
    // in lib/systemMcp.ts; adding a third preset changes nothing here.

    case 'systemMcp.set': {
      const preset = findSystemMcpPreset(body.preset);
      if (!preset) return { ok: false, error: `unknown system MCP preset "${body.preset}"` };
      // A BROWSER-OAUTH preset is not saved, it is signed in to (`atlassian.login`).
      // Building its row here would also replace a still-working API-token row
      // before the user has logged in, which §4.4 forbids.
      if (preset.oauth) {
        return {
          ok: false,
          error: `"${preset.name}" signs in through the browser; use the log-in button`,
          errorKey: 'systemMcp.oauthUseLogin',
        };
      }

      // Only strings, only declared field ids — `mergeSystemMcpFields` drops the
      // rest, so a client cannot smuggle an extra key into a built entry.
      const incoming: Record<string, string> = {};
      for (const [key, value] of Object.entries(body.fields ?? {})) {
        if (typeof value === 'string') incoming[key] = value;
      }

      // BLANK MEANS KEEP. A secret has no way back out to the client, so its box
      // is empty every time the form opens; rebuilding from the typed values
      // alone would wipe the token whenever the user edited anything else.
      const existing = store.listMcpEntries().find((e) => e.name === preset.name);
      const fields = mergeSystemMcpFields(preset, existing, incoming);

      // The launcher's absolute path is resolved HERE, at save time, while the
      // user is still looking at the form (skill-hub-builtin §2.1). A stored bare
      // `uvx` works in dev and ENOENTs in the packaged app, where the child
      // process inherits a PATH with no user bin directories on it.
      let commandPath: string | undefined;
      const cli: Record<string, boolean> = {};
      if (preset.launcher) {
        commandPath = (await resolveCommandPath(preset.launcher)) ?? undefined;
        cli[preset.name] = commandPath !== undefined;
      }

      // The URL override is read HERE, not inside the pure builder, so the policy
      // ("settings win, otherwise the built-in URL") lives on the server side of
      // the boundary and the builder stays a function of its arguments.
      const built = preset.build(fields, {
        url: readPresetUrl(store, preset),
        commandPath,
        platform: process.platform,
        comSpec: process.env.ComSpec,
      });
      if (!built.ok) {
        return {
          ok: false,
          error: built.error,
          ...(built.errorKey ? { errorKey: built.errorKey } : {}),
          ...(built.errorField ? { errorField: built.errorField } : {}),
          // A launcher preset refused for a missing CLI: the status says so, so
          // the card can switch to its install guidance without a second call.
          ...(preset.launcher ? { systemMcp: readSystemMcpStatus(store, { cli }) } : {}),
        };
      }

      // Validated like any other entry — the thing most likely to be wrong is a
      // hand-edited URL override, and a malformed URL should be an error the user
      // can read rather than a connect failure later.
      // EXEC ONLY (aside, 2026-12-18): connecting turns the setting on and keeps
      // the CLI path found just now. No `mcp_servers` row (lib/asideExec.ts).
      if (preset.execOnly) {
        setAsideEnabled(store, true, commandPath);
        return { ok: true, systemMcp: readSystemMcpStatus(store, { cli }) };
      }

      const problems = validateMcpEntry(built.entry);
      if (problems.length > 0) return { ok: false, error: problems.join('; ') };

      store.upsertMcpEntry(built.entry);

      // THE CREDENTIAL IS THE SWITCH for a preset that owns a built-in harness
      // bundle (skill-hub-builtin §2.7). `cic` ships with a skill and a subagent
      // that can do nothing without it — the subagent's only tools are `cic__*` —
      // so they are seeded disabled and come alive here, at the moment the user
      // proves they have access. No per-preset branching: the registry says whether
      // there is a bundle, and the runtime decides what may be flipped (it refuses
      // to touch anything the user has moved by hand since the last automatic
      // write, which is why re-saving a token never re-enables a skill somebody
      // deliberately turned off).
      if (preset.harnessBundle) {
        try {
          applyBuiltinHarnessActivation(store, preset.harnessBundle, true);
        } catch {
          // Never fail the save over the bundle: the server IS connected, and the
          // user can still enable the two items by hand in Settings.
        }
      }

      // SAVING THE SKILL HUB KEY IS THE ORG HARNESS'S INSTALL STEP (§3.6, §4.3).
      // A new or changed key is checked right away (activation is per key hash),
      // in the background so the save answers immediately.
      if (preset.ownsOrgHarnessKey) kickOrgHarnessSync(store);

      // The status, and only the status. The secrets are now in the store and
      // have no way back out through this route.
      return { ok: true, systemMcp: readSystemMcpStatus(store, { cli }) };
    }

    case 'systemMcp.test': {
      // The same one-shot connect `mcp.test` runs, named for the preset so the
      // client does not have to know the registry name.
      const preset = findSystemMcpPreset(body.preset);
      if (!preset) return { ok: false, error: `unknown system MCP preset "${body.preset}"` };
      // An exec-only preset has no server to connect to; its one tool is there
      // whenever it is on and its CLI was found.
      if (preset.execOnly) {
        const aside = readAsideState(store);
        if (!aside.enabled || !aside.command) return { ok: false, error: `"${preset.name}" is not connected` };
        return { ok: true, toolCount: 1, toolNames: [ASIDE_EXEC_TOOL], systemMcp: readSystemMcpStatus(store) };
      }
      const probe = await probeMcpServer(store, preset.name);
      if (!probe.ok) return { ok: false, error: probe.error };
      return {
        ok: true,
        toolCount: probe.toolCount,
        toolNames: probe.toolNames,
        systemMcp: readSystemMcpStatus(store),
      };
    }

    case 'systemMcp.remove': {
      const preset = findSystemMcpPreset(body.preset);
      if (!preset) return { ok: false, error: `unknown system MCP preset "${body.preset}"` };
      // Idempotent, like `mcp.remove`: removing a server that is not there is the
      // state the caller asked for, not an error.
      store.removeMcpEntry(preset.name);
      // Exec only: disconnecting is turning the setting off.
      if (preset.execOnly) forgetAside(store);
      // A browser-OAuth preset's sign-in goes with it: removing the server is
      // "disconnect", and a token kept behind would quietly reconnect a later row.
      if (preset.oauth) {
        cancelAtlassianLogin();
        clearMcpOAuth(store, preset.name);
      }
      // The other half of the switch. Without this a removed cic would leave a
      // skill that still fires and a subagent that still runs — with no tools, so
      // every triggered turn would end in "I could not research Confluence". The
      // items are disabled, not deleted: reconnecting brings them back, and a user
      // who enabled them by hand keeps them (the runtime only touches what its own
      // last write left behind).
      if (preset.harnessBundle) {
        try {
          applyBuiltinHarnessActivation(store, preset.harnessBundle, false);
        } catch {
          /* removing the server is what was asked for; the bundle is best-effort */
        }
      }
      // No key, no org harness: the rows switch off (not deleted) at once.
      if (preset.ownsOrgHarnessKey) kickOrgHarnessSync(store);
      // A launcher preset goes back to "ready" or "CLI missing" — which one is
      // a fresh question, since the CLI may have been uninstalled meanwhile.
      const cli = preset.launcher ? await resolveLauncherClis([preset]) : {};
      return { ok: true, systemMcp: readSystemMcpStatus(store, { cli }) };
    }

    case 'systemMcp.check': {
      // "Check again" after installing the CLI. Nothing is written: the entry
      // still appears only when the user presses Connect (§2.8).
      let presets = launcherPresets();
      if (body.preset !== undefined) {
        const preset = findSystemMcpPreset(body.preset);
        if (!preset) return { ok: false, error: `unknown system MCP preset "${body.preset}"` };
        presets = [preset];
      }
      const cli = await resolveLauncherClis(presets);
      return { ok: true, systemMcp: readSystemMcpStatus(store, { cli }) };
    }

    // -- the org harness (org-harness-sync M1) ------------------------------
    // There is no 'orgHarness.set': the org harness is mandatory and has no user
    // off switch (org-harness-sync §4.8, 2026-10-12). An old client that still
    // sends it gets 'unknown action'.

    case 'orgHarness.get':
      return { ok: true, orgHarness: orgHarnessState(store) };

    case 'orgHarness.sync': {
      const report = await syncOrgHarnessNow(store);
      const pkg = report.package;
      return {
        ok: true,
        orgHarnessSync: {
          ...(report.skipped ? { skipped: report.skipped } : {}),
          ...(report.activation ? { activation: report.activation.status } : {}),
          ...(pkg ? { package: pkg.outcome } : {}),
          ...(pkg?.current ? { version: pkg.current } : {}),
          ...(report.apply ? { applied: report.apply.ran } : {}),
        },
        orgHarness: orgHarnessState(store),
      };
    }

    case 'atlassian.login': {
      const started = await startAtlassianLogin(store);
      if (!started.ok) return { ok: false, error: started.error };
      return { ok: true, authorizationUrl: started.authorizationUrl, orgHarness: orgHarnessState(store) };
    }

    case 'atlassian.cancelLogin':
      cancelAtlassianLogin();
      return { ok: true, orgHarness: orgHarnessState(store) };

    // -- browser sign-in for any remote MCP (mcp-oauth-catalog §4.1) ---------
    // The rules live in lib/mcpOAuthServers.ts; these cases only route.

    case 'mcpOAuth.probe': {
      const r = await probeMcpOAuthAction(body);
      if (!r.ok) return r;
      const p = r.probe;
      return {
        ok: true,
        probe: {
          verdict: p.verdict,
          ...(p.status !== undefined ? { status: p.status } : {}),
          ...(p.error ? { error: p.error } : {}),
          ...(p.resourceMetadataUrl ? { resourceMetadataUrl: p.resourceMetadataUrl } : {}),
        },
      };
    }

    case 'mcpOAuth.login': {
      const r = await startMcpOAuthAction(store, body);
      if (!r.ok) return r;
      return { ok: true, authorizationUrl: r.authorizationUrl, mcpOAuth: readMcpOAuthStatusView(store) };
    }

    case 'mcpOAuth.cancel': {
      const r = cancelMcpOAuthAction(body);
      if (!r.ok) return r;
      return { ok: true, mcpOAuth: readMcpOAuthStatusView(store) };
    }

    case 'mcpOAuth.disconnect': {
      const r = disconnectMcpOAuthAction(store, body);
      if (!r.ok) return r;
      return { ok: true, mcpOAuth: readMcpOAuthStatusView(store) };
    }

    case 'mcpOAuth.status':
      return { ok: true, mcpOAuth: readMcpOAuthStatusView(store) };

    case 'status.connections':
      // The first read of the app also starts the boot pass, like the GET does.
      ensureOrgHarnessSyncStarted(store);
      return { ok: true, connections: readConnectionsStatus(store) };

    case 'orgHarness.ackUpdate': {
      if (typeof body.version !== 'string' || body.version.trim().length === 0) {
        return { ok: false, error: 'version is required' };
      }
      return { ok: true, acked: ackOrgHarnessUpdate(store, body.version.trim()) };
    }

    case 'orgHarness.useOrgVersion':
    case 'orgHarness.keepUserCopy': {
      if (typeof body.name !== 'string' || body.name.trim().length === 0) {
        return { ok: false, error: 'name is required' };
      }
      const name = body.name.trim();
      const result =
        body.action === 'orgHarness.useOrgVersion'
          ? orgHarnessUseOrgVersion(store, name)
          : orgHarnessKeepUserCopy(store, name);
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, changed: result.changed, orgHarness: orgHarnessState(store) };
    }

    default:
      return { ok: false, error: 'unknown action' };
  }
}

/**
 * remote-access R14. Undefined when `body` is not a remote-access action.
 *
 * With no bridge installed (`node server.mjs`, tests, remote access never set
 * up) the list is empty and a revoke cuts nothing off. A `public` request — the
 * manifest exemption — never gets here in practice, but is refused regardless:
 * it carried no token.
 */
export function runRemoteAccessAction(body: NabyAction, ctx: NabyActionContext): NabyActionResult | undefined {
  switch (body.action) {
    case 'remoteAccess.whoami':
      return { ok: true, ...(ctx.principal ? { principal: ctx.principal } : {}) };
    case 'remoteAccess.devices':
    case 'remoteAccess.revokeDevice':
    case 'remoteAccess.revokeAll': {
      if (ctx.principal === 'public') return { ok: false, error: 'not allowed' };
      const bridge = getRemoteAccessBridge();
      let revoked: number | undefined;
      if (body.action === 'remoteAccess.revokeDevice') {
        if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id must be a non-empty string' };
        revoked = bridge?.revokeDevice(body.id) ? 1 : 0;
      } else if (body.action === 'remoteAccess.revokeAll') {
        revoked = bridge?.revokeAllDevices() ?? 0;
      }
      return {
        ok: true,
        remoteDevices: bridge?.listDevices() ?? [],
        ...(revoked !== undefined ? { revoked } : {}),
      };
    }
    default:
      return undefined;
  }
}

/**
 * remote-access R8a. A paired REMOTE device mints a pairing for another device,
 * so a home PC can be paired from a phone after hours. Only a `remote` request
 * with a device id may ask: the office window has its own IPC path, a same-PC
 * browser is not a remote device, and `public` carried no token.
 */
export async function runRemotePairAction(ctx: NabyActionContext): Promise<NabyActionResult> {
  if (ctx.principal !== 'remote' || !ctx.deviceId) return { ok: false, error: 'not allowed' };
  const bridge = getRemoteAccessBridge();
  if (!bridge) return { ok: false, error: 'remote access is not available' };
  try {
    const pairOffer = await bridge.pairDevice({ deviceId: ctx.deviceId });
    return { ok: true, pairOffer };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Next.js mount points
// ---------------------------------------------------------------------------

export const GET = handler((request) =>
  Effect.gen(function* () {
    const params = new URL(request.url).searchParams;
    const sessionId = params.get('sessionId');
    const state = yield* Effect.promise(() =>
      readNabyState(sessionId, { recheckLogin: params.get('recheckLogin') === '1' }),
    );
    return ok(state);
  })
);

export const POST = handler((request) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(request)) as NabyAction;
    const result = yield* Effect.promise(() =>
      runNabyAction(body, { principal: principalOf(request.headers), deviceId: deviceOf(request.headers) }),
    );
    if (!result.ok) {
      // `errorKey`/`errorField` ride along when the refusal has a translation
      // (a missing preset field, a bad email, a missing uvx). They are hints, not
      // a replacement: `error` is always the English truth, and a client without
      // a dictionary reads that.
      return new Response(
        JSON.stringify({
          error: result.error,
          ...(result.errorKey ? { errorKey: result.errorKey } : {}),
          ...(result.errorField ? { errorField: result.errorField } : {}),
        }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
    return ok(result);
  })
);

/** What Teams keeps on this machine, for Settings → Connections → Teams (§5c.5). */
function teamsStorageView(store: { getSetting(k: string): string | undefined }) {
  const watched = readWatchedChats(store);
  const exists = teamsDbExists();
  const db = exists ? teamsDb() : undefined;
  const stats = new Map((db?.roomStats() ?? []).map((r) => [r.roomId, r]));
  const bytes = db?.roomBytes() ?? new Map<string, number>();
  const watchedIds = new Set(watched.map((w) => w.id));
  let chunks: { total: number; embedded: number } | null = null;
  if (db) {
    // The embedded count is per model; any model id with vectors counts here.
    const total = db.chunkStats('').total;
    const embedded = db.embeddedChunkCount();
    chunks = { total, embedded };
  }
  return {
    retentionDays: readRetentionDays(store),
    rooms: watched.map((w) => {
      const room = db?.getRoom(w.id);
      const bf = fullBackfillStates()[w.id];
      return {
        roomId: w.id,
        name: w.name,
        count: stats.get(w.id)?.count ?? 0,
        oldest: stats.get(w.id)?.oldest ?? null,
        keepAll: room?.keepAll === true,
        bytes: bytes.get(w.id) ?? 0,
        external: (room?.members ?? []).filter((m) => m.external).length,
        ...(bf ? { backfill: { state: bf.state, fetched: bf.fetched, ...(bf.error ? { error: bf.error } : {}) } } : {}),
      };
    }),
    total: db?.countMessages() ?? 0,
    chunks,
    // On disk, and the rooms still holding data although no longer watched.
    fileBytes: exists ? teamsDbFileBytes() : 0,
    unwatched: (db?.storedRooms() ?? [])
      .filter((r) => !watchedIds.has(r.roomId))
      .map((r) => ({ roomId: r.roomId, name: r.name, count: stats.get(r.roomId)?.count ?? 0, bytes: bytes.get(r.roomId) ?? 0 })),
  };
}
