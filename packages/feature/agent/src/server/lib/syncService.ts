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
  if (s.device?.status === 'active' && s.keys) return { ...base, phase: 'active' };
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
