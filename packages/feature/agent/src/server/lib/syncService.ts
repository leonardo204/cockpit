/**
 * DEVICE SYNC — SIGN-IN AND DEVICE REGISTRATION, SERVER SIDE (plan-naby 2.2).
 *
 * The protocol and the crypto are the runtime's (`sync.*`); this module keeps
 * the state a screen walks through and talks to the main process's vault
 * (`globalThis.__nabySyncHost`, electron/sync-auth.ts).
 *
 * WHAT NEVER LEAVES THIS MODULE: tokens, the device private key, the device
 * secret and the data keys. Status answers carry the account e-mail, this
 * device's name and a phase. Two values are shown on purpose, and only to the
 * desktop window: the recovery code (until the user confirms they stored it)
 * and an approval code (for ten minutes, while another device is joining).
 *
 * WHERE IT WORKS: only in the desktop app (the vault exists only there), only
 * when the vault is truly encrypted, and — until release (plan-naby 2.5) —
 * only with the preview switch on.
 */
import { sync } from '../../../../../../../dist/naby-runtime.mjs';
import type { Store } from '../../../../../../../dist/naby-runtime.mjs';

type SyncHost = {
  secure(): boolean;
  insecureReason(): string | null;
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  clear(): void;
  openExternal(url: string): Promise<void>;
  deviceName(): string;
  platform(): string;
};

type Secrets = sync.SyncSecrets;

export type SyncPhase =
  | 'off'
  | 'unavailable'
  | 'signed-out'
  | 'relogin'
  | 'unreachable'
  | 'no-account'
  | 'recovery-code'
  | 'unregistered'
  | 'pending'
  | 'active'
  | 'revoked';

export type SyncStatus = {
  /** The preview switch is on; without it the settings screen hides the section. */
  preview: boolean;
  phase: SyncPhase;
  reason?: string;
  email?: string;
  deviceName?: string;
  deviceId?: string;
  /** Shown until the user confirms it is stored (desktop window only). */
  recoveryCode?: string;
  /** This device typed a registration code and waits for its approver. */
  awaitingApproval?: boolean;
  /** The last sync pass on this device, while the app has been running. */
  lastRun?: SyncRunSummary;
};

export type SyncDeviceRow = {
  id: string;
  name: string;
  platform: string;
  status: 'pending' | 'active' | 'revoked';
  lastSyncAt: string | null;
  thisDevice: boolean;
  /** The new device has typed the code (only meaningful while pending). */
  codeEntered: boolean;
  /** While approving: the code to show, and until when. */
  approvalCode?: string;
  approvalExpiresAt?: number;
};

export const SYNC_PREVIEW_SETTING = 'labs.deviceSync';
const APPROVAL_TTL_MS = 10 * 60_000;

type State = {
  pairingCode?: string;
  approvals: Map<string, { code: string; expiresAt: number }>;
  relogin?: boolean;
  keeper?: sync.TokenKeeper;
};
// On globalThis: the route and the engine may be bundled apart.
const state: State = ((globalThis as { __nabySyncState?: State }).__nabySyncState ??= { approvals: new Map() });

const host = (): SyncHost | undefined => (globalThis as { __nabySyncHost?: SyncHost }).__nabySyncHost;

/**
 * The contract's issuer and resource, or a local Skill Hub for development
 * (plan-naby 2.5 step 1): `NABY_SYNC_ISSUER=http://127.0.0.1:54390`, and
 * `NABY_SYNC_RESOURCE` when the resource is not `<issuer>/api/naby`. The API
 * base is always `<resource>/v1`.
 */
export function syncConfig(env: NodeJS.ProcessEnv = process.env): sync.SyncOAuthConfig {
  const issuer = env.NABY_SYNC_ISSUER?.replace(/\/+$/, '');
  const resource = env.NABY_SYNC_RESOURCE?.replace(/\/+$/, '');
  if (!issuer && !resource) return sync.SKILL_HUB_SYNC;
  const iss = issuer ?? sync.SKILL_HUB_SYNC.issuer;
  const res = resource ?? (issuer ? `${issuer}/api/naby` : sync.SKILL_HUB_SYNC.resource);
  return { ...sync.SKILL_HUB_SYNC, issuer: iss, resource: res, apiBase: `${res}/v1` };
}

const nodeFetch: sync.SyncFetch = async (url, init) => {
  const res = await fetch(url, init);
  return { status: res.status, headers: { get: (n: string) => res.headers.get(n) }, text: () => res.text() };
};

export function syncPreviewOn(store: Pick<Store, 'getSetting'>, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NABY_SYNC_PREVIEW === '1' || store.getSetting(SYNC_PREVIEW_SETTING) === 'on';
}

async function load(): Promise<Secrets> {
  const raw = await host()!.read();
  if (!raw) return { v: 1 };
  try {
    return JSON.parse(raw) as Secrets;
  } catch {
    return { v: 1 };
  }
}
async function save(s: Secrets): Promise<void> {
  await host()!.write(JSON.stringify(s));
}

function keeper(): sync.TokenKeeper {
  state.keeper ??= new sync.TokenKeeper({
    fetch: nodeFetch,
    cfg: syncConfig(),
    load: async () => (await load()).tokens,
    save: async (t) => {
      const s = await load();
      s.tokens = t;
      await save(s);
    },
    onRelogin: async () => {
      const s = await load();
      delete s.tokens;
      await save(s);
      state.relogin = true;
    },
  });
  return state.keeper;
}

export function syncClient(): sync.SyncClient {
  return new sync.SyncClient({
    baseUrl: syncConfig().apiBase,
    fetch: nodeFetch,
    getToken: () => keeper().accessToken(),
    refreshToken: async () => {
      try {
        await keeper().refresh();
        return true;
      } catch {
        return false;
      }
    },
  });
}

function unavailable(preview: boolean): SyncStatus | undefined {
  if (!preview) return { preview, phase: 'off' };
  const h = host();
  if (!h) return { preview, phase: 'unavailable', reason: 'desktop-only' };
  if (!h.secure()) return { preview, phase: 'unavailable', reason: 'insecure' };
  return undefined;
}

/**
 * Where this device stands. `forWindow` adds the recovery code while it still
 * has to be shown — only ever true for a request from the desktop window.
 */
export async function syncStatus(store: Pick<Store, 'getSetting'>, forWindow: boolean): Promise<SyncStatus> {
  const preview = syncPreviewOn(store);
  const off = unavailable(preview);
  if (off) return off;
  const h = host()!;
  const s = await load();
  const base = {
    preview,
    deviceName: h.deviceName(),
    ...(s.email ? { email: s.email } : {}),
    ...(s.device ? { deviceId: s.device.id } : {}),
  };
  if (s.setup && s.device?.status === 'active') {
    return { ...base, phase: 'recovery-code', ...(forWindow ? { recoveryCode: sync.formatCode(s.setup.recoveryCode) } : {}) };
  }
  if (!s.tokens) return { ...base, phase: state.relogin ? 'relogin' : 'signed-out' };
  if (s.revokedAt && !s.device) return { ...base, phase: 'revoked' };
  if (s.device?.status === 'active' && s.keys) return { ...base, phase: 'active', ...(lastSyncRun() ? { lastRun: lastSyncRun()! } : {}) };
  if (s.device?.status === 'pending') return { ...base, phase: 'pending', ...(state.pairingCode ? { awaitingApproval: true } : {}) };
  try {
    const acct = await syncClient().account();
    if (acct.device?.status === 'revoked') return { ...base, phase: 'revoked' };
    return { ...base, phase: acct.exists ? 'unregistered' : 'no-account' };
  } catch (e) {
    if (e instanceof sync.SyncAuthError && e.kind === 'relogin') return { ...base, phase: 'relogin' };
    return { ...base, phase: 'unreachable' };
  }
}

function need(): SyncHost {
  const h = host();
  if (!h) throw new Error('device sync is available only in the desktop app');
  if (!h.secure()) throw new Error('this computer has no secure credential store');
  return h;
}

/** Sign in in the browser; a device signed in before resumes without approval. */
export async function syncLogin(): Promise<void> {
  const h = need();
  const tokens = await sync.loopbackLogin({ fetch: nodeFetch, cfg: syncConfig(), openBrowser: (u) => h.openExternal(u) });
  const s = await load();
  s.tokens = tokens;
  await save(s); // saved before anything else uses them
  state.relogin = false;
  state.keeper = undefined;
  const client = syncClient();
  const acct = await client.account();
  s.userId = acct.user_id;
  s.email = acct.email;
  if (s.device && s.device.status !== 'pending') {
    try {
      const r = await client.resumeDevice(s.device.id, s.device.secret);
      s.device.status = r.status === 'active' ? 'active' : 'pending';
    } catch (e) {
      // Removed by another device (410 device_revoked) or unknown to the
      // server: the device and its keys are dropped — they no longer open
      // anything new — and a removal is SAID, not shown as a fresh device.
      // Local conversations stay.
      if (e instanceof sync.SyncApiError && (e.action === 'stop' || e.action === 'register')) {
        if (e.code === 'device_revoked') s.revokedAt = Date.now();
        delete s.device;
        delete s.keys;
      } else throw e;
    }
  }
  await save(s);
}

/** First device: make the account; the recovery code is shown until confirmed. */
export async function syncSetupFirst(): Promise<void> {
  const h = need();
  const s = await load();
  s.setup = sync.prepareFirstDevice(s.setup);
  await save(s); // the code survives a crash before the account exists
  const made = await sync.createFirstDevice(syncClient(), s.setup, { name: h.deviceName(), platform: h.platform() });
  s.userId = made.userId;
  s.device = made.device;
  s.keys = made.keys;
  await save(s);
}

export async function syncConfirmRecovery(): Promise<void> {
  need();
  const s = await load();
  delete s.setup;
  await save(s);
}

/** A new device asks to join; an existing device approves it. */
export async function syncRequestDevice(): Promise<void> {
  const h = need();
  const s = await load();
  const client = syncClient();
  s.userId ??= (await client.account()).user_id;
  s.device = await sync.requestDevice(client, { name: h.deviceName(), platform: h.platform() });
  delete s.revokedAt;
  await save(s);
}

export async function syncEnterCode(code: string): Promise<void> {
  need();
  const s = await load();
  await sync.submitPairingCode(syncClient(), s, code);
  state.pairingCode = sync.normalizeCode(code);
}

/** The new device checks for its approval; true once it holds the keys. */
export async function syncCheckPairing(): Promise<boolean> {
  need();
  if (!state.pairingCode) throw new Error('enter the registration code first');
  const s = await load();
  try {
    s.keys = await sync.receiveApproval(syncClient(), s, state.pairingCode);
  } catch (e) {
    if (e instanceof sync.SyncDeviceError && e.kind === 'waiting') return false;
    throw e;
  }
  s.device!.status = 'active';
  await save(s);
  state.pairingCode = undefined;
  return true;
}

export async function syncRecover(recoveryCode: string): Promise<void> {
  const h = need();
  const s = await load();
  const client = syncClient();
  s.userId ??= (await client.account()).user_id;
  if (!s.device) {
    s.device = await sync.requestDevice(client, { name: h.deviceName(), platform: h.platform() });
    await save(s);
  }
  s.keys = await sync.recoverDevice(client, s, recoveryCode);
  s.device.status = 'active';
  await save(s);
}

export async function syncDevices(): Promise<SyncDeviceRow[]> {
  need();
  const s = await load();
  const now = Date.now();
  const list = (await syncClient().devices()).devices;
  return list.map((d) => {
    const a = state.approvals.get(d.id);
    const live = a && a.expiresAt > now ? a : undefined;
    return {
      id: d.id,
      name: d.name,
      platform: d.platform,
      status: d.status,
      lastSyncAt: d.last_sync_at,
      thisDevice: d.id === s.device?.id,
      codeEntered: !!d.proof,
      ...(live ? { approvalCode: sync.formatCode(live.code), approvalExpiresAt: live.expiresAt } : {}),
    };
  });
}

/** Approving: a fresh code to show on this device for ten minutes. */
export async function syncApproveStart(deviceId: string): Promise<{ code: string; expiresAt: number }> {
  need();
  const code = sync.newRegistrationCode();
  const expiresAt = Date.now() + APPROVAL_TTL_MS;
  state.approvals.set(deviceId, { code, expiresAt });
  return { code: sync.formatCode(code), expiresAt };
}

/** Approving: finish once the new device has typed the code. */
export async function syncApproveCheck(deviceId: string): Promise<'approved' | 'waiting' | 'expired'> {
  need();
  const a = state.approvals.get(deviceId);
  if (!a || a.expiresAt <= Date.now()) {
    state.approvals.delete(deviceId);
    return 'expired';
  }
  try {
    await sync.approveDevice(syncClient(), await load(), deviceId, a.code);
  } catch (e) {
    if (e instanceof sync.SyncDeviceError && e.kind === 'waiting') return 'waiting';
    throw e;
  }
  state.approvals.delete(deviceId);
  return 'approved';
}

export async function syncRevoke(deviceId: string): Promise<void> {
  need();
  const s = await load();
  s.keys = await sync.revokeDevice(syncClient(), s, deviceId);
  await save(s);
}

/** Sign out: the token goes, the device and its keys stay (signing in resumes). */
export async function syncSignOut(): Promise<void> {
  need();
  try {
    await syncClient().signOut();
  } catch {
    /* offline: the local sign-out still happens */
  }
  const s = await load();
  delete s.tokens;
  await save(s);
  state.keeper = undefined;
  state.relogin = false;
}

/** A failure as one short code the screen can word; never a token or key. */
export function syncErrorCode(e: unknown): string {
  if (e instanceof sync.SyncAuthError) return `auth:${e.kind}`;
  if (e instanceof sync.SyncDeviceError) return `device:${e.kind}`;
  if (e instanceof sync.SyncApiError) return `api:${e.code}`;
  if (e instanceof sync.SyncCryptoError) return 'device:tampered';
  return 'failed';
}

// ===========================================================================
// Running a sync pass (plan-naby 2.3). The automatic schedule is 2.4.
// ===========================================================================

import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import {
  mergeSavedGroups,
  mergeSavedProjectOrder,
  orderProjects,
  parseStoredGroups,
  parseStoredProjectOrder,
  PROJECT_GROUPS_SETTING_KEY,
  PROJECT_ORDER_SETTING_KEY,
  serializeGroups,
  serializeProjectOrder,
  SETTINGS_FILE,
} from '@cockpit/shared-utils';
import { createChatProjectDir, isChatOnlyProject } from './chatProjects';
import { teamsProjectCwd } from './teams/briefing';
import { announceProjectsChanged } from './projectsChanged';
import { announceProjectSessionsChanged } from './crossSession';
import { isRunActive, isRunPending } from '../sessionRunHub';
import { createSyncGit, projectsBase, type SyncGit } from './syncGit';

const run = promisify(execFile);

type SyncCapableStore = Store & sync.SyncStore;

export type SyncRunSummary = {
  at: number;
  received: number;
  sent: number;
  forked: number;
  deferred: number;
  error?: string;
  quotaExceeded?: boolean;
  /** The server's Retry-After (429, 503), in ms. */
  retryAfterMs?: number;
  /** Git projects whose code is not in step here (plan-naby 2.3b). */
  code?: sync.CodeReport[];
  /** Received git projects that could not be cloned, and why. */
  cloneFailed?: { commonId: string; title?: string; error: string }[];
  /** Received git projects being cloned now. */
  cloning?: string[];
};

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await run('git', ['-C', cwd, ...args], { timeout: 5000 });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

/** The UI language, for the title of a split-off conversation. Korean unless English is chosen. */
function prefersEnglish(): boolean {
  try {
    return (JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')) as { language?: string }).language === 'en';
  } catch {
    return false;
  }
}

// The code through git (plan-naby 2.3b). One per process: the fetch clock and
// the clones in flight outlive a pass. A finished clone wakes a pass to link it
// (imported lazily: the scheduler imports this module).
const syncGitHolder = globalThis as { __nabySyncGit?: SyncGit };
function syncGit(): SyncGit {
  return (syncGitHolder.__nabySyncGit ??= createSyncGit({
    base: () => projectsBase(SETTINGS_FILE),
    normalize: (u) => sync.normalizeGitRemote(u),
    onCloned: () => void import('./syncScheduler').then((m) => m.wakeSync()).catch(() => {}),
  }));
}

/** What the runner asks of this app: runs, folders, git, the sidebar's format. */
export function syncEnv(store: Store): sync.SyncEnv {
  const teams = teamsProjectCwd();
  const gitCache = new Map<string, Promise<{ remote: string; relPath: string; branch?: string } | undefined>>();
  const gitInfo = (cwd: string) => {
    if (sync.isPlaceholderCwd(cwd)) return Promise.resolve(undefined);
    let p = gitCache.get(cwd);
    if (!p) {
      p = (async () => {
        const remote = await git(cwd, ['remote', 'get-url', 'origin']);
        if (!remote) return undefined;
        const relPath = (await git(cwd, ['rev-parse', '--show-prefix'])) ?? '';
        const branch = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
        return { remote, relPath, ...(branch && branch !== 'HEAD' ? { branch } : {}) };
      })();
      gitCache.set(cwd, p);
    }
    return p;
  };
  return {
    isRunning: (id) => isRunActive(id) || isRunPending(id),
    projectInfo: (cwd) => ({ excluded: cwd === teams, chatOnly: cwd !== teams && isChatOnlyProject(cwd) }),
    gitInfo,
    // Exactly one local folder of the same repository and path: link it. None or
    // several: leave the project unlinked and let the user pick (§5.5).
    findGitFolder: async (norm, relPath) => {
      const rel = relPath.replace(/\/+$/, '');
      const matches: string[] = [];
      for (const p of store.listProjects()) {
        const g = await gitInfo(p.cwd);
        if (g && sync.normalizeGitRemote(g.remote) === norm && g.relPath.replace(/\/+$/, '') === rel) matches.push(p.cwd);
      }
      return matches.length === 1 ? matches[0] : undefined;
    },
    createChatFolder: (title) => createChatProjectDir(title ?? 'chat'),
    cloneGitProject: (req) => syncGit().clone(req),
    gitCheck: (cwd, o) =>
      syncGit().check(cwd, {
        fetchNow: o.fetchNow,
        // A turn in this project may be editing files: no pull under it.
        busy: store.listSessionsByProject(cwd).some((r) => isRunActive(r.sessionId) || isRunPending(r.sessionId)),
      }),
    forkTitle: (title) =>
      prefersEnglish() ? `${title ?? 'Conversation'} (continued on another device)` : `${title ?? '대화'} (다른 기기에서 이어 쓴 대화)`,
    readLayout: () => {
      const known = store.listProjects().map((p) => p.cwd);
      const order = orderProjects(
        store.listProjects(),
        parseStoredProjectOrder(store.getSetting(PROJECT_ORDER_SETTING_KEY)),
      ).map((p) => p.cwd).filter((c) => c !== teams);
      const groups = parseStoredGroups(store.getSetting(PROJECT_GROUPS_SETTING_KEY), known).map((g) => ({
        id: g.id,
        name: g.name,
        collapsed: g.collapsed,
        cwds: g.cwds.filter((c) => c !== teams),
      }));
      return { order, groups };
    },
    writeLayout: (l) => {
      const known = store.listProjects().map((p) => p.cwd);
      store.setSetting(
        PROJECT_ORDER_SETTING_KEY,
        serializeProjectOrder(mergeSavedProjectOrder(l.order, parseStoredProjectOrder(store.getSetting(PROJECT_ORDER_SETTING_KEY)), known)),
      );
      store.setSetting(
        PROJECT_GROUPS_SETTING_KEY,
        serializeGroups(mergeSavedGroups(l.groups, parseStoredGroups(store.getSetting(PROJECT_GROUPS_SETTING_KEY), known), l.order, known)),
      );
    },
  };
}

type RunState = { running?: Promise<SyncRunSummary>; last?: SyncRunSummary };
const runState: RunState = ((globalThis as { __nabySyncRun?: RunState }).__nabySyncRun ??= {});

export function lastSyncRun(): SyncRunSummary | undefined {
  return runState.last;
}

/** One sync pass now; a pass already running is joined, not doubled. */
export function syncRunNow(store: Store, onProgress?: (done: number, total: number) => void): Promise<SyncRunSummary> {
  runState.running ??= doRun(store as SyncCapableStore, onProgress).finally(() => {
    runState.running = undefined;
  });
  return runState.running;
}

async function doRun(store: SyncCapableStore, onProgress?: (done: number, total: number) => void): Promise<SyncRunSummary> {
  need();
  const s = await load();
  if (!s.tokens || !s.userId || !s.keys || s.device?.status !== 'active') throw new Error('this device is not registered for sync');
  const client = syncClient();
  const env = syncEnv(store);
  const runner = (keys: string) =>
    new sync.SyncRunner({ store, client, keys: sync.parseKeyBundle(keys), userId: s.userId!, env, ...(onProgress ? { onProgress } : {}) });
  let summary: SyncRunSummary;
  try {
    let report = await runner(s.keys).runOnce();
    if (report.staleKey) {
      // Another device removed one and rotated the keys: take them, go again.
      s.keys = await sync.refreshKeys(client, s);
      await save(s);
      report = await runner(s.keys).runOnce();
    }
    if (report.projectsChanged) announceProjectsChanged();
    for (const cwd of report.changedCwds) announceProjectSessionsChanged(cwd);
    summary = {
      at: Date.now(),
      received: report.received,
      sent: report.sent,
      forked: report.forked.length,
      deferred: report.deferred,
      ...(report.quotaExceeded ? { quotaExceeded: true } : {}),
      ...(report.code.length ? { code: report.code } : {}),
      ...(report.cloneFailed.length ? { cloneFailed: report.cloneFailed } : {}),
      ...(report.cloning.length ? { cloning: report.cloning } : {}),
    };
  } catch (e) {
    if (e instanceof sync.SyncApiError && e.code === 'device_revoked') {
      s.revokedAt = Date.now();
      delete s.device;
      delete s.keys;
      await save(s);
    }
    summary = {
      at: Date.now(),
      received: 0,
      sent: 0,
      forked: 0,
      deferred: 0,
      error: syncErrorCode(e),
      ...(e instanceof sync.SyncApiError && e.retryAfterMs ? { retryAfterMs: e.retryAfterMs } : {}),
    };
  }
  runState.last = summary;
  return summary;
}

/** Give a received project its folder on this device; its conversations become writable. */
export function syncLinkFolder(store: Store, commonId: string, folder: string): void {
  need();
  sync.linkProjectFolder(store as SyncCapableStore, commonId, folder);
  announceProjectsChanged();
  announceProjectSessionsChanged(folder);
}

/** The common id behind a placeholder project folder, for the link action. */
export function commonIdOfPlaceholder(cwd: string): string | undefined {
  return sync.isPlaceholderCwd(cwd) ? cwd.slice('naby-sync:'.length) : undefined;
}

/**
 * Whether this device is registered for sync — and so keeps a conversation
 * when its tab closes, and sends the user's deletes (plan-naby 2.4). Mirrored
 * into app.db (`sync_meta.deletes`) from the vault's device state, so the
 * project-state route can read it without the vault. Stays on while signed
 * out (the device is still registered) and with automatic sync off.
 */
export function syncKeepsClosedSessions(store: Store): boolean {
  const s = store as unknown as { syncGetMeta?: (k: string) => string | undefined };
  return s.syncGetMeta?.('deletes') === 'on';
}

export async function syncMirrorRegistration(store: Store): Promise<void> {
  const h = host();
  const s = store as unknown as { syncGetMeta?: (k: string) => string | undefined; syncSetMeta?: (k: string, v: string | undefined) => void };
  if (!s.syncSetMeta) return;
  let on = false;
  if (h) {
    const secrets = await load();
    on = secrets.device?.status === 'active' && !!secrets.keys;
  }
  const now = s.syncGetMeta?.('deletes') === 'on';
  if (on !== now) s.syncSetMeta('deletes', on ? 'on' : undefined);
}

/** Conversations changed here and not yet sent (the status line's count). */
export async function syncPendingCount(store: Store): Promise<number> {
  const s = await load();
  if (!s.keys || !s.userId) return 0;
  const runner = new sync.SyncRunner({
    store: store as SyncCapableStore,
    client: syncClient(),
    keys: sync.parseKeyBundle(s.keys),
    userId: s.userId,
    env: syncEnv(store),
  });
  return runner.pendingCount();
}

// ---- settings: projects, storage, the whole account (plan-naby 2.4) ----------

export type SyncProjectRow = {
  commonId: string;
  title: string;
  cwd?: string;
  enabled: boolean;
  /** No folder here yet. */
  unlinked: boolean;
  chatOnly: boolean;
  /** The code (plan-naby 2.3b), from the last pass: absent when in step. */
  code?: { dirty: number; ahead: number; behind: number; pulled?: number; blocked?: 'dirty' | 'diverged' | 'no-upstream' | 'fetch-failed' };
  cloning?: boolean;
  cloneError?: string;
};

function codeOf(last: SyncRunSummary | undefined, commonId: string): Pick<SyncProjectRow, 'code' | 'cloning' | 'cloneError'> {
  if (!last) return {};
  const c = last.code?.find((x) => x.commonId === commonId);
  const failed = last.cloneFailed?.find((x) => x.commonId === commonId);
  return {
    ...(c ? { code: { dirty: c.dirty, ahead: c.ahead, behind: c.behind, ...(c.pulled ? { pulled: c.pulled } : {}), ...(c.blocked ? { blocked: c.blocked } : {}) } } : {}),
    ...(last.cloning?.includes(commonId) ? { cloning: true } : {}),
    ...(failed ? { cloneError: failed.error } : {}),
  };
}

/** The projects sync knows, for the per-project switches. The Teams project is never listed: it never syncs. */
export async function syncProjects(store: Store): Promise<SyncProjectRow[]> {
  const s = store as SyncCapableStore;
  // Local projects get their ids first, so they can be switched off before the
  // first upload (plan-naby 2.4).
  const secrets = host() ? await load() : undefined;
  if (secrets?.keys && secrets.userId) {
    await new sync.SyncRunner({ store: s, client: syncClient(), keys: sync.parseKeyBundle(secrets.keys), userId: secrets.userId, env: syncEnv(store) }).prepareProjects();
  }
  const titles = new Map(store.listProjects().map((p) => [p.cwd, p.title]));
  const last = lastSyncRun();
  return s
    .syncListProjects()
    .filter((r) => !r.dismissed)
    .map((r) => {
      const cwd = r.localCwd;
      const ph = sync.placeholderCwd(r.commonId);
      return {
        commonId: r.commonId,
        title: (cwd ? titles.get(cwd) : titles.get(ph)) ?? r.title ?? (cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd : r.commonId),
        ...(cwd ? { cwd } : {}),
        enabled: r.enabled,
        unlinked: !cwd,
        chatOnly: r.chatOnly,
        ...codeOf(last, r.commonId),
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

export function syncSetProject(store: Store, commonId: string, enabled: boolean, deleteServerData: boolean): void {
  need();
  sync.setProjectSync(store as SyncCapableStore, commonId, enabled, deleteServerData);
}

export async function syncStorage(): Promise<{ usedBytes: number; quotaBytes: number }> {
  need();
  const a = await syncClient().account();
  return { usedBytes: a.used_bytes ?? 0, quotaBytes: a.quota_bytes ?? 0 };
}

/**
 * Delete everything this account keeps on the server. Every device's own data
 * stays; the other devices are told the account is gone and stop. This device
 * forgets its registration; signing up again starts a new account with new keys.
 */
export async function syncDeleteAccount(store: Store): Promise<void> {
  need();
  await syncClient().deleteAccount();
  const s = await load();
  delete s.device;
  delete s.keys;
  delete s.setup;
  await save(s);
  const ss = store as SyncCapableStore;
  ss.syncTransaction(() => {
    ss.syncResetState();
    for (const k of ['cursor', 'epoch', 'deferred', 'gc', 'purge', 'deletes']) ss.syncSetMeta(k, undefined);
  });
}
