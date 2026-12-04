// packages/feature/agent/src/server/lib/orgHarness.ts
//
// THE SHELL SIDE OF THE ORG HARNESS (specs/org-harness-sync.md, M1).
//
// The runtime (`src/runtime/org-harness.ts`) owns every rule: package sync,
// activation, row reconciliation, the §4.5 choices, the §4.8 switch. This file
// owns only what the runtime deliberately does not know:
//
//   * WHICH KEY. The Skill Hub key is the token of the System MCP preset that
//     declares `ownsOrgHarnessKey` (lib/systemMcp.ts). The runtime never reads the
//     MCP registry; this module reads it and hands the key over.
//   * WHEN. A background pass after startup (§4.2), a pass when the key is saved
//     or removed (§3.6 "a changed key is re-checked immediately"), and the cheap
//     turn-boundary apply the engine calls before a turn assembles (§4.7).
//   * THE NETWORK. `fetch` is the global one unless a test installs a fake.
//
// NO NETWORK IN TESTS. `NABY_ORG_HARNESS_SYNC=0` (set by vitest.setup.ts) stops
// every background pass before it starts. Tests drive `syncOrgHarnessNow` with an
// injected fetch instead, so the wiring is covered without touching Skill Hub.
//
// THE SIX-HOUR RE-CHECK (§3.1, M4). `ensureOrgHarnessSyncStarted` starts the
// runtime's jittered clock (`startOrgHarnessRecheck`) next to the boot kick, in
// this long-lived server realm. Each tick is the same pass as the boot one —
// single-flight with it and with "check now" — and is skipped while the org
// harness is switched off by the developer escape hatch `NABY_ORG_HARNESS=0`
// or background passes are disabled (`NABY_ORG_HARNESS_SYNC=0`). Neither is
// user-facing: the org harness is mandatory and Settings has no switch (§4.8). A tick never
// blocks a turn: rows land at the next turn boundary when a run is active.

import { refreshOrgMemoryPages } from './orgMemoryPages';
import {
  ackOrgUpdateNotice,
  applyAtlassianOAuthSwapIfDue,
  applyOrgHarnessIfDue,
  applyOrgHarnessMcpIfDue,
  atlassianMcpUrl,
  ATLASSIAN_MCP_SERVER_NAME,
  atlassianRowShape,
  checkOrgHarnessDeps,
  DAY_MS,
  evaluateOrgAtlassianGate,
  keepUserCopy,
  mcpOAuthStatus,
  nabyHomeDir,
  orgGateBlockFrom,
  ORG_GATE_ENV_SWITCH,
  orgHarnessOnState,
  pendingOrgUpdateNotice,
  pinOrgHarnessTurn,
  readAtlassianMigrationReport,
  currentLegacyAtlassianToolRefs,
  type AtlassianLegacyRef,
  readCurrentOrgPackage,
  readMcpOAuthRecord,
  readOrgDeps,
  readOrgHarnessState,
  readOrgHarnessStatus,
  readOrgHookConfig,
  runOrgHarnessSync,
  startOrgHarnessRecheck,
  unsupportedOrgHooks,
  useOrgVersion,
  type AtlassianMigrationReport,
  type AtlassianRowShape,
  type McpOAuthFetch,
  type McpOAuthStatus,
  type OrgDepsState,
  type OrgGateVerdict,
  type OrgHarnessActionResult,
  type OrgHarnessApplyResult,
  type OrgHarnessContext,
  type OrgHarnessFetch,
  type OrgHarnessRecheck,
  type OrgHarnessState,
  type OrgHarnessSyncReport,
  type OrgHarnessTurn,
  type OrgUpdateNotice,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { anyRunActive } from '../sessionRunHub';
import {
  cancelServerOAuthLogin,
  clearServerOAuthLastError,
  serverOAuthLastError,
  serverOAuthLoginPending,
  startServerOAuthLogin,
} from './mcpOAuthLogin';
import { CIC_SERVER_NAME, findSystemMcpPreset, orgHarnessKeyPreset } from './systemMcp';

/** Turns the BACKGROUND passes off (tests, CI; not user-facing). Not the kill
 *  switch: that is `NABY_ORG_HARNESS=0` (runtime, developer/test escape hatch),
 *  which turns the org harness itself off. */
export const ORG_HARNESS_SYNC_ENV = 'NABY_ORG_HARNESS_SYNC';

/** How long after the first request the boot pass starts — long enough that the
 *  first window paint and session restore never wait on it (§4.2). */
const BOOT_DELAY_MS = 1500;

let fetchOverride: OrgHarnessFetch | undefined;

/** Test seam: install a fake Skill Hub. `undefined` restores the global fetch. */
export function setOrgHarnessFetch(fn: OrgHarnessFetch | undefined): void {
  fetchOverride = fn;
}

function currentFetch(): OrgHarnessFetch | undefined {
  if (fetchOverride) return fetchOverride;
  return typeof globalThis.fetch === 'function' ? (globalThis.fetch as OrgHarnessFetch) : undefined;
}

/**
 * The Skill Hub key, or undefined when no skill-hub preset is configured.
 *
 * A `proposed` entry does not count. That status means an AGENT wrote the
 * server through `naby_add_mcp` and a human has not approved it yet; the org
 * harness arrives enabled and (from M3) runs hooks, so an unapproved credential
 * must not be what switches it on.
 */
export function readOrgHarnessKey(store: Pick<Store, 'listMcpEntries'>): string | undefined {
  const preset = orgHarnessKeyPreset();
  if (!preset) return undefined;
  const entry = store.listMcpEntries().find((e) => e.name === preset.name);
  if (!entry || entry.status === 'proposed') return undefined;
  const token = preset.readStoredFields(entry).token?.trim();
  return token ? token : undefined;
}

/**
 * The cic preset's token, or undefined when it is not configured (§3.4: scripts
 * get `CLAUDE_PLUGIN_OPTION_CIC_TOKEN` only "if set"). Same reading rule as the
 * Skill Hub key — an agent-proposed entry does not count.
 */
export function readOrgCicToken(store: Pick<Store, 'listMcpEntries'>): string | undefined {
  const preset = findSystemMcpPreset(CIC_SERVER_NAME);
  if (!preset) return undefined;
  const entry = store.listMcpEntries().find((e) => e.name === preset.name);
  if (!entry || entry.status === 'proposed') return undefined;
  const token = preset.readStoredFields(entry).token?.trim();
  return token ? token : undefined;
}

/** Everything the runtime needs, resolved here once. */
export function orgHarnessContext(
  store: Pick<Store, 'listMcpEntries'>,
  env: Record<string, string | undefined> = process.env,
): OrgHarnessContext {
  const apiKey = readOrgHarnessKey(store);
  return { home: nabyHomeDir(), env, ...(apiKey ? { apiKey } : {}) };
}

let inflight: Promise<OrgHarnessSyncReport> | undefined;

/**
 * One full pass now: activation → package → rows. Single-flight. The rows are
 * applied only when no turn is running (`anyRunActive`); otherwise the next turn
 * boundary applies them (§4.2 step 3).
 */
export function syncOrgHarnessNow(
  store: Store,
  opts: { applyNow?: boolean } = {},
): Promise<OrgHarnessSyncReport> {
  if (inflight) return inflight;
  const fetch = currentFetch();
  const ctx = orgHarnessContext(store);
  if (!fetch) {
    // No fetch at all (very old embedded Node): still reconcile what is on disk.
    const apply = applyOrgHarnessIfDue(store, ctx);
    applyOrgHarnessMcp(store, ctx);
    return Promise.resolve({ apply });
  }
  const p = runOrgHarnessSync(store, {
    ...ctx,
    fetch,
    applyNow: opts.applyNow ?? !anyRunActive(),
  }).then((r) => {
    // The rows were applied in this pass, so the addresses go with them.
    if (r.apply) applyOrgHarnessMcp(store, ctx);
    // memory-pages §7.4: the package's memory pages follow the same version.
    refreshOrgMemoryPages(store);
    return r;
  });
  inflight = p.finally(() => {
    inflight = undefined;
  });
  return inflight;
}

function backgroundDisabled(): boolean {
  return (process.env[ORG_HARNESS_SYNC_ENV] ?? '').trim() === '0';
}

/**
 * Fire-and-forget pass. A no-op without a key (no network at all, §4.3) and
 * when background passes are disabled. Never throws, never rejects.
 */
export function kickOrgHarnessSync(store: Store): void {
  void backgroundPass(store);
}

/** The pass behind `kickOrgHarnessSync` and the re-check clock. Resolves when it
 *  is over (the clock waits for it before scheduling the next tick); never rejects. */
function backgroundPass(store: Store): Promise<void> {
  let ctx: OrgHarnessContext;
  try {
    ctx = orgHarnessContext(store);
  } catch {
    return Promise.resolve();
  }
  if (!ctx.apiKey) {
    // Key removed: no network, but the rows still have to switch off (§4.3).
    // Local and synchronous, so it runs even where background passes are off.
    try {
      applyOrgHarnessIfDue(store, ctx);
    } catch {
      /* best effort */
    }
    return Promise.resolve();
  }
  if (backgroundDisabled()) return Promise.resolve();
  return syncOrgHarnessNow(store)
    .then((r) => {
      const pkg = r.package;
      if (pkg && pkg.outcome !== 'current') {
        console.log(
          `[org-harness] package ${pkg.outcome}${pkg.current ? ` (current ${pkg.current})` : ''}` +
            (pkg.detail ? `: ${pkg.detail}` : ''),
        );
      }
      if (r.skipped === 'unauthorized') console.log('[org-harness] Skill Hub rejected the key; org harness is off');
    })
    .catch((e) => {
      console.warn(`[org-harness] sync failed: ${e instanceof Error ? e.message : String(e)}`);
    });
}

let started = false;
let recheck: OrgHarnessRecheck | undefined;

/**
 * Whether a re-check tick should run at all (§3.1 "skipped when off"). Off by
 * the developer escape hatch `NABY_ORG_HARNESS=0` ⇒ skip: a switched-off harness
 * does not phone home. There is no Settings toggle to consult — the org harness
 * is mandatory (§4.8). No key, or a key Skill Hub rejected ⇒ run: the pass is
 * then local only, or is exactly the once-a-day re-ask that may lift the
 * rejection.
 */
export function orgHarnessRecheckDue(store: Store): boolean {
  if (backgroundDisabled()) return false;
  try {
    const state = orgHarnessOnState(store, orgHarnessContext(store));
    return state.on || state.reason !== 'env-off';
  } catch {
    return false;
  }
}

/**
 * The boot pass, once per process (§3.1 "on app start", §4.2 "after the window
 * is up"), and the six-hour re-check after it (§3.1, M4). Called from the first
 * state read and the first turn — whichever comes first — so both run in the
 * same Next realm as the engine that applies rows.
 */
export function ensureOrgHarnessSyncStarted(store: Store): void {
  if (started || backgroundDisabled()) return;
  started = true;
  const timer = setTimeout(() => kickOrgHarnessSync(store), BOOT_DELAY_MS);
  timer.unref?.();
  recheck = startOrgHarnessRecheck({
    run: () => backgroundPass(store),
    shouldRun: () => orgHarnessRecheckDue(store),
  });
}

/** The running re-check clock, if any (tests, diagnostics). */
export function orgHarnessRecheckClock(): OrgHarnessRecheck | undefined {
  return recheck;
}

/**
 * The package's MCP addresses (§3.10) — applied wherever the rows are. Never
 * throws: a turn must not fail because an address could not be reconciled.
 */
function applyOrgHarnessMcp(store: Store, ctx: OrgHarnessContext): void {
  try {
    const r = applyOrgHarnessMcpIfDue(store, ctx);
    for (const c of r.changed) {
      console.log(`[org-harness] mcp ${c.name}: ${c.from} -> ${c.to}${c.relogin ? ' (sign in again)' : ''}`);
    }
  } catch (e) {
    console.warn(`[org-harness] mcp apply skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The turn-boundary apply (§4.2 step 3, §4.7). Cheap when nothing changed (one
 * small file read and a few settings reads); never throws — a turn must not fail
 * because the org harness could not reconcile.
 */
export function applyOrgHarnessAtTurnBoundary(store: Store): OrgHarnessApplyResult | undefined {
  try {
    const ctx = orgHarnessContext(store);
    const result = applyOrgHarnessIfDue(store, ctx);
    applyOrgHarnessMcp(store, ctx);
    if (result.ran === 'full') {
      console.log(
        `[org-harness] applied ${result.on ? `v${result.version ?? '-'}` : `off (${result.offReason})`}` +
          ` added=${result.added.length} updated=${result.updated.length}` +
          ` withdrawn=${result.withdrawn.length} revived=${result.revived.length}` +
          ` switched=${result.switched.length} notices=${result.notices.length}`,
      );
    }
    return result;
  } catch (e) {
    console.warn(`[org-harness] apply skipped: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

/**
 * THE ORG HARNESS PINNED FOR ONE TURN (org-harness-sync §4.7, M2). Called once,
 * right after the turn-boundary apply and before the toolset is built: the
 * switch and the package folder it resolves are what the listing, every
 * `naby_skill_load` and every package command of this turn use — including every
 * step of an autonomous run. Never throws; an error is an "off" turn.
 *
 * The cic token is read lazily (only when a package command actually runs), so
 * it is never resolved on a turn that does not use it.
 */
export function pinOrgHarnessForTurn(
  store: Store,
  opts: { projectDir?: string; nativeClaudeTools: boolean },
): OrgHarnessTurn {
  let ctx: OrgHarnessContext;
  try {
    ctx = orgHarnessContext(store);
  } catch {
    ctx = { home: nabyHomeDir(), env: process.env };
  }
  return pinOrgHarnessTurn(store, {
    ...ctx,
    nativeClaudeTools: opts.nativeClaudeTools,
    ...(opts.projectDir ? { projectDir: opts.projectDir } : {}),
    readCicToken: () => readOrgCicToken(store),
  });
}

/**
 * What a NEW session is told once, as harness pills on its first turn (§4.5
 * "the notice shows once at session start", §3.6 "a rejected key is announced at
 * session start", §4.4 step 2 and §4.6 for Atlassian). Codes, not sentences: the
 * server has no locale, and the client renders them (`client/harnessPill.ts`).
 * Empty when there is nothing to say.
 *
 *   `atlassian-migrate`       the API-token row is still in use: log in once (§4.4)
 *   `atlassian-grace:<days>`  not signed in; new sessions are blocked in N days (§4.6)
 *   `atlassian-relogin`       the sign-in expired; log in again
 *
 * `gate` is this turn's gate verdict (the grace days come from it).
 */
export function orgHarnessSessionStartNotices(store: Store, gate?: OrgGateVerdict): string[] {
  let state: OrgHarnessState;
  try {
    state = readOrgHarnessState(store, orgHarnessContext(store));
  } catch {
    return [];
  }
  const out: string[] = [];
  if (state.configured && state.auth === 'unauthorized') out.push('unauthorized');
  if (state.on) {
    for (const n of state.copyNotices) out.push(`copy-notice:${n.name}:${n.copy}`);
  }
  try {
    const status = mcpOAuthStatus(store, ATLASSIAN_MCP_SERVER_NAME);
    if (atlassianRowShape(store) === 'legacy' && status !== 'connected') out.push('atlassian-migrate');
    if (gate && !gate.block && gate.why === 'grace' && gate.graceDaysLeft !== undefined) {
      out.push(`atlassian-grace:${gate.graceDaysLeft}`);
    } else if (status === 'relogin' && atlassianRowShape(store) === 'oauth') {
      out.push('atlassian-relogin');
    }
  } catch {
    /* notices are best effort */
  }
  return out;
}

// -- the Atlassian gate (§3.6, §4.6) -------------------------------------------

/**
 * The gate for one prompt. Runs BEFORE the turn mints a session, so the session's
 * creation time is the existing session's (undefined for a new one). Never
 * throws: an error reads as "not blocked" — a broken gate must not lock anyone
 * out of the app.
 */
export function orgHarnessPromptGate(
  store: Store,
  args: { sessionId?: string; rawPrompt?: string; now?: number },
): OrgGateVerdict {
  const fallback: OrgGateVerdict = { block: false, why: 'off', atlassian: 'none' };
  try {
    const ctx = orgHarnessContext(store);
    const on = orgHarnessOnState(store, ctx).on;
    const pkg = on ? readCurrentOrgPackage(ctx.home) : undefined;
    const verb = /^\s*\/([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(args.rawPrompt ?? '')?.[1]?.toLowerCase();
    const namesOrgSkill = verb !== undefined && (pkg?.skills ?? []).some((sk) => sk.name.toLowerCase() === verb);
    const session = args.sessionId ? store.getSession(args.sessionId) : undefined;
    return evaluateOrgAtlassianGate(store, {
      on,
      packagePresent: pkg !== undefined,
      env: process.env,
      ...(args.now !== undefined ? { now: args.now } : {}),
      ...(session ? { sessionCreatedAt: session.createdAt } : {}),
      ...(args.rawPrompt !== undefined ? { rawPrompt: args.rawPrompt } : {}),
      namesOrgSkill,
      hasPriorSessions: () => store.listSessions().length > 0,
    });
  } catch (e) {
    console.warn(`[org-harness] gate skipped: ${e instanceof Error ? e.message : String(e)}`);
    return fallback;
  }
}

/** The blocked prompt's answer — English, like every other server-side refusal;
 *  the harness pill beside it carries the localized sentence. */
export const ATLASSIAN_GATE_MESSAGE =
  'The org harness needs an Atlassian sign-in before it can take prompts. ' +
  'Open Settings → Harness → Org harness and choose "Log in to Atlassian", then send your message again.';

/** Kick the Python/PyYAML check (§3.6) without waiting. */
export function kickOrgHarnessDepsCheck(store: Store): void {
  void checkOrgHarnessDeps(store).catch(() => undefined);
}

const depsCheckedSessions = new Set<string>();
/** The same, once per session in this process ("at session start", §3.6). */
export function kickOrgHarnessDepsCheckForSession(store: Store, sessionId: string): void {
  if (depsCheckedSessions.has(sessionId)) return;
  depsCheckedSessions.add(sessionId);
  kickOrgHarnessDepsCheck(store);
}

// -- Atlassian browser sign-in (§3.8) -----------------------------------------

let atlassianFetch: McpOAuthFetch | undefined;
/** Test seam: a fake Atlassian. `undefined` restores the global fetch. */
export function setAtlassianOAuthFetch(fn: McpOAuthFetch | undefined): void {
  atlassianFetch = fn;
}
let atlassianServerUrl: string | undefined;
/** Test seam: point the login at a fake server. */
export function setAtlassianOAuthServerUrl(url: string | undefined): void {
  atlassianServerUrl = url;
}

/**
 * Start a browser sign-in. Returns the authorization URL — the CLIENT opens it
 * (in the app, `window.open` lands in the OS browser through the window-open
 * handler). A second start cancels the first. When the callback lands, the
 * API-token row is swapped right away if no turn is running, otherwise at the
 * next turn boundary (§4.4 step 3).
 *
 * The pending sign-in and its last error live in the per-server manager
 * (mcpOAuthLogin.ts, mcp-oauth-catalog §4.1) that every browser-OAuth server
 * shares; only the swap after it is Atlassian's own.
 */
export async function startAtlassianLogin(
  store: Store,
): Promise<{ ok: true; authorizationUrl: string } | { ok: false; error: string }> {
  return startServerOAuthLogin(store, {
    server: ATLASSIAN_MCP_SERVER_NAME,
    serverUrl: atlassianServerUrl ?? atlassianMcpUrl(store),
    ...(atlassianFetch ? { fetch: atlassianFetch } : {}),
    onSuccess: () => {
      if (!anyRunActive()) applyAtlassianAtTurnBoundary(store);
    },
  });
}

export function cancelAtlassianLogin(): void {
  cancelServerOAuthLogin(ATLASSIAN_MCP_SERVER_NAME);
}

/** §4.4 step 3 at a turn boundary. Never throws. */
export function applyAtlassianAtTurnBoundary(store: Store): AtlassianMigrationReport | undefined {
  try {
    const report = applyAtlassianOAuthSwapIfDue(store);
    if (report) {
      console.log(
        `[atlassian] switched to OAuth (was ${report.from}); confluence-upload ${report.confluenceUpload}` +
          `, legacy tool refs ${report.legacyRefs.length}`,
      );
    }
    return report;
  } catch (e) {
    console.warn(`[atlassian] swap skipped: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

/** What the Settings card shows about Atlassian. No token, no client secret. */
export type AtlassianView = {
  status: McpOAuthStatus;
  row: AtlassianRowShape;
  loginPending: boolean;
  lastLoginError?: string;
  /** epoch ms of the last browser sign-in. */
  loggedInAt?: number;
  migration?: AtlassianMigrationReport;
  /** Rules and harness rows naming a tool the current Atlassian server does not
   *  have, counted now (org-harness-sync §3.10) — not the swap's one-time count. */
  legacyRefs: AtlassianLegacyRef[];
  /** Days until new sessions are blocked, while the gate is in its grace. */
  graceDaysLeft?: number;
  /** The gate is blocking new sessions now. */
  blocking: boolean;
};

export function readAtlassianView(store: Store, now = Date.now()): AtlassianView {
  const status = mcpOAuthStatus(store, ATLASSIAN_MCP_SERVER_NAME);
  const rec = readMcpOAuthRecord(store, ATLASSIAN_MCP_SERVER_NAME);
  const blockFrom = orgGateBlockFrom(store);
  const notReady = status !== 'connected';
  const migration = readAtlassianMigrationReport(store);
  const lastLoginError = serverOAuthLastError(ATLASSIAN_MCP_SERVER_NAME);
  let legacyRefs: AtlassianLegacyRef[] = [];
  try {
    legacyRefs = currentLegacyAtlassianToolRefs(store);
  } catch (e) {
    console.warn(`[atlassian] legacy tool scan skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    status,
    row: atlassianRowShape(store),
    loginPending: serverOAuthLoginPending(ATLASSIAN_MCP_SERVER_NAME),
    ...(lastLoginError ? { lastLoginError } : {}),
    ...(rec?.loggedInAt !== undefined ? { loggedInAt: rec.loggedInAt } : {}),
    ...(migration ? { migration } : {}),
    legacyRefs,
    ...(notReady && blockFrom !== undefined && now < blockFrom
      ? { graceDaysLeft: Math.max(1, Math.ceil((blockFrom - now) / DAY_MS)) }
      : {}),
    blocking: notReady && blockFrom !== undefined && now >= blockFrom,
  };
}

/** The org harness card's whole state: the runtime's, plus what M3 adds. */
export type OrgHarnessStateView = OrgHarnessState & {
  atlassian: AtlassianView;
  deps: OrgDepsState | null;
  /** Hooks in the current package naby does not run (§3.5). */
  unsupportedHooks: { event: string; script: string; why: string }[];
};

// -- what the HTTP actions call ----------------------------------------------

export function orgHarnessState(store: Store): OrgHarnessStateView {
  const ctx = orgHarnessContext(store);
  const base = readOrgHarnessState(store, ctx);
  let unsupportedHooks: OrgHarnessStateView['unsupportedHooks'] = [];
  try {
    const pkg = readCurrentOrgPackage(ctx.home);
    if (pkg) unsupportedHooks = unsupportedOrgHooks(readOrgHookConfig(pkg.dir));
  } catch {
    unsupportedHooks = [];
  }
  return {
    ...base,
    atlassian: readAtlassianView(store),
    deps: readOrgDeps(store) ?? null,
    unsupportedHooks,
  };
}

// -- the chat status bar and the update popup (§3.1, §3.10 of the spec) --------

/**
 * What the status bar under the chat composer needs, and nothing else — the
 * poller asks for this every minute from every open project, so it reads a few
 * settings and the `current` pointer, never hooks.json and never a row list.
 * No key, no token, no URL.
 */
export type ConnectionsStatus = {
  atlassian: {
    status: McpOAuthStatus;
    row: AtlassianRowShape;
    loginPending: boolean;
    /** Why the last browser sign-in failed (the same text the Settings card
     *  shows); absent after a success or a cancel. */
    lastLoginError?: string;
    /** The org harness's Atlassian gate applies now: the org harness is on, a
     *  package is installed and `HARNESS_GATE=0` is not set (§3.6). */
    required: boolean;
    /** New sessions are blocked now (only ever true when `required`). */
    blocking: boolean;
    graceDaysLeft?: number;
  };
  skillHub: {
    /** A Skill Hub key is configured (§4.3). */
    configured: boolean;
    on: boolean;
    offReason?: OrgHarnessState['offReason'];
    auth: OrgHarnessState['auth'];
    /** The installed package version, if any. */
    version?: string;
    lastSync?: { at: number; outcome: string };
    /** A pass (boot, re-check, "check now") is running now — the bar shows the
     *  first download as in progress (amber), not as failed (red). */
    syncing: boolean;
  };
};

export function readConnectionsStatus(store: Store, now = Date.now()): ConnectionsStatus {
  const ctx = orgHarnessContext(store);
  const base = readOrgHarnessStatus(store, ctx);
  const a = readAtlassianView(store, now);
  const required =
    base.on && base.version !== undefined && (process.env[ORG_GATE_ENV_SWITCH] ?? '').trim() !== '0';
  return {
    atlassian: {
      status: a.status,
      row: a.row,
      loginPending: a.loginPending,
      ...(a.lastLoginError ? { lastLoginError: a.lastLoginError } : {}),
      required,
      blocking: required && a.blocking,
      ...(required && a.graceDaysLeft !== undefined ? { graceDaysLeft: a.graceDaysLeft } : {}),
    },
    skillHub: {
      configured: base.configured,
      on: base.on,
      ...(base.offReason ? { offReason: base.offReason } : {}),
      auth: base.auth,
      ...(base.version ? { version: base.version } : {}),
      ...(base.lastSync ? { lastSync: { at: base.lastSync.at, outcome: base.lastSync.outcome } } : {}),
      syncing: inflight !== undefined,
    },
  };
}

/** The pending update notice alone — what the global-state push carries. Never
 *  throws: a push must not fail over a notice. */
export function readPendingOrgUpdate(store: Store): OrgUpdateNotice | undefined {
  try {
    return pendingOrgUpdateNotice(store);
  } catch {
    return undefined;
  }
}

/** The popup was dismissed in some window: mark that version seen. */
export function ackOrgHarnessUpdate(store: Store, version: string): boolean {
  return ackOrgUpdateNotice(store, version);
}

export function orgHarnessUseOrgVersion(store: Store, name: string): OrgHarnessActionResult {
  return useOrgVersion(store, name, orgHarnessContext(store));
}

export function orgHarnessKeepUserCopy(store: Store, name: string): OrgHarnessActionResult {
  return keepUserCopy(store, name, orgHarnessContext(store));
}

/** Test-only: forget that the boot pass started. */
export function resetOrgHarnessBootForTests(): void {
  started = false;
  recheck?.stop();
  recheck = undefined;
  inflight = undefined;
  cancelAtlassianLogin();
  clearServerOAuthLastError(ATLASSIAN_MCP_SERVER_NAME);
}
