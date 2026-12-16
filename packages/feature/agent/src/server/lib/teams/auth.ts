// packages/feature/agent/src/server/lib/teams/auth.ts
//
// SIGNING IN TO MICROSOFT FOR TEAMS (specs/teams-graph.md §3).
//
// MSAL Node's PublicClientApplication, interactive sign-in in the system browser
// with a loopback redirect (http://localhost:<any port> — Entra ignores the port
// for localhost), then silent refresh on the refresh token `offline_access`
// gives us.
//
// WHERE THE TOKENS LIVE. Not in a file and not in app.db: the serialized MSAL
// cache goes into the desktop app's credential vault (electron/credentials.ts,
// Electron safeStorage — Keychain / DPAPI / libsecret). `safeStorage` exists
// only in Electron's main process; the Next server runs INSIDE that process, so
// electron/boot.ts installs a small host object on `globalThis` and this module
// looks for it. No host means this is not the desktop app (a browser-only
// `server.mjs`), and Teams answers "desktop app only" rather than falling back
// to somewhere weaker. The same reason `@azure/msal-node-extensions` is not used:
// it is a native module per platform, and the vault already does the job.
//
// ONE SIGN-IN AT A TIME, TRACKED ON globalThis. The interactive call holds a
// loopback server open until the browser comes back, which can be minutes, so
// the HTTP action that starts it returns at once and the settings screen polls
// `teamsStatus`. The state is pinned to globalThis for the same reason the
// approval registry is: Next may load this module in more than one realm.

import type { AccountInfo, AuthenticationResult, ICachePlugin, TokenCacheContext } from '@azure/msal-node';
import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { authorityFor, readTeamsConfig, TEAMS_SCOPES, type TeamsAppConfig } from './config';

/** What electron/boot.ts installs. Every member is required: a partial host
 *  is treated as no host. */
export interface TeamsHost {
  readCache(): Promise<string | null>;
  /** Throws when the machine has no secure store (the vault refuses). */
  writeCache(serialized: string): Promise<void>;
  clearCache(): void;
  secure(): boolean;
  openExternal(url: string): Promise<void>;
  /** Raise the "missed Teams message" OS banner (§8.2). Optional: an older
   *  desktop build without it simply has no banners. */
  notify?(label: string, locale: 'ko' | 'en'): void;
}

type G = typeof globalThis & {
  __nabyTeamsHost?: Partial<TeamsHost>;
  __nabyTeamsAuth?: TeamsAuthState;
};

export function teamsHost(): TeamsHost | undefined {
  const h = (globalThis as G).__nabyTeamsHost;
  if (!h) return undefined;
  const keys: (keyof TeamsHost)[] = ['readCache', 'writeCache', 'clearCache', 'secure', 'openExternal'];
  return keys.every((k) => typeof h[k] === 'function') ? (h as TeamsHost) : undefined;
}

export type TeamsSignInPhase = 'idle' | 'signing-in' | 'error';

interface TeamsAuthState {
  phase: TeamsSignInPhase;
  /** Cached "is an account signed in", for the per-turn tool registration. */
  signedIn?: { at: number; value: boolean };
  error?: string;
  startedAt?: number;
  /** The code to type at the verification page, during a device-code sign-in. */
  deviceCode?: { userCode: string; verificationUri: string; expiresAt: number };
  /** Scopes the last token actually carried — what the tenant really granted. */
  grantedScopes?: string[];
  /** One PCA per (clientId, tenantId); rebuilt when the settings change. */
  pca?: { key: string; app: PcaLike };
}

function state(): TeamsAuthState {
  const g = globalThis as G;
  return (g.__nabyTeamsAuth ??= { phase: 'idle' });
}

/** The slice of PublicClientApplication this module uses — so a test can hand
 *  in a fake without a network. */
export interface PcaLike {
  acquireTokenInteractive(req: {
    scopes: string[];
    openBrowser: (url: string) => Promise<void>;
    successTemplate?: string;
    errorTemplate?: string;
    prompt?: string;
  }): Promise<AuthenticationResult>;
  acquireTokenSilent(req: { scopes: string[]; account: AccountInfo }): Promise<AuthenticationResult>;
  /** The fallback when the browser loopback cannot work (§3.1). */
  acquireTokenByDeviceCode(req: {
    scopes: string[];
    deviceCodeCallback: (r: { userCode: string; verificationUri: string; expiresIn: number; message: string }) => void;
  }): Promise<AuthenticationResult | null>;
  getAllAccounts(): Promise<AccountInfo[]>;
  getTokenCache(): { removeAccount(account: AccountInfo): Promise<void> };
}

export type PcaFactory = (config: TeamsAppConfig, cachePlugin: ICachePlugin) => Promise<PcaLike>;

const defaultFactory: PcaFactory = async (config, cachePlugin) => {
  const { PublicClientApplication } = await import('@azure/msal-node');
  return new PublicClientApplication({
    auth: { clientId: config.clientId, authority: authorityFor(config.tenantId) },
    cache: { cachePlugin },
    // No logger: MSAL's verbose output carries account names, and the default
    // level is quiet enough.
  }) as unknown as PcaLike;
};

let factory: PcaFactory = defaultFactory;

/** Tests only. */
export function setTeamsPcaFactoryForTests(f: PcaFactory | undefined): void {
  factory = f ?? defaultFactory;
  resetTeamsAuthForTests();
}

export function resetTeamsAuthForTests(): void {
  (globalThis as G).__nabyTeamsAuth = { phase: 'idle' };
}

/** MSAL's cache, read from and written to the vault around every access. */
export function vaultCachePlugin(host: TeamsHost): ICachePlugin {
  return {
    async beforeCacheAccess(ctx: TokenCacheContext): Promise<void> {
      const data = await host.readCache();
      if (data) ctx.tokenCache.deserialize(data);
    },
    async afterCacheAccess(ctx: TokenCacheContext): Promise<void> {
      if (ctx.cacheHasChanged) await host.writeCache(ctx.tokenCache.serialize());
    },
  };
}

async function pcaFor(store: Pick<Store, 'getSetting'>, host: TeamsHost): Promise<PcaLike> {
  const config = readTeamsConfig(store);
  const key = `${config.clientId}/${config.tenantId}`;
  const st = state();
  if (st.pca?.key === key) return st.pca.app;
  const app = await factory(config, vaultCachePlugin(host));
  st.pca = { key, app };
  return app;
}

/** How long an abandoned browser sign-in is waited for. */
export const TEAMS_SIGNIN_TIMEOUT_MS = 5 * 60_000;

const SUCCESS_HTML =
  '<!doctype html><meta charset="utf-8"><title>naby</title>' +
  '<body style="font-family:system-ui;padding:48px;text-align:center">' +
  '<h2>naby에 Teams가 연결됐어요</h2><p>이 창은 닫아도 돼요. · Teams is connected to naby. You can close this window.</p></body>';
const ERROR_HTML =
  '<!doctype html><meta charset="utf-8"><title>naby</title>' +
  '<body style="font-family:system-ui;padding:48px;text-align:center">' +
  '<h2>Teams 연결에 실패했어요</h2><p>naby 설정 화면에서 다시 시도해 주세요. · Sign-in failed. Try again from naby settings.</p></body>';

export interface TeamsStatus {
  /** False when this is not the desktop app (no vault host). */
  available: boolean;
  /** False when the vault would refuse (no secure store on this machine). */
  secure: boolean;
  phase: TeamsSignInPhase;
  error?: string;
  account?: { username: string; name?: string };
  grantedScopes?: string[];
  deviceCode?: { userCode: string; verificationUri: string; expiresAt: number };
  config: TeamsAppConfig;
}

export async function teamsStatus(store: Pick<Store, 'getSetting'>): Promise<TeamsStatus> {
  const config = readTeamsConfig(store);
  const host = teamsHost();
  const st = state();
  if (!host) return { available: false, secure: false, phase: 'idle', config };
  let account: AccountInfo | undefined;
  try {
    account = (await (await pcaFor(store, host)).getAllAccounts())[0];
  } catch {
    account = undefined;
  }
  return {
    available: true,
    secure: host.secure(),
    phase: st.phase,
    ...(st.error ? { error: st.error } : {}),
    ...(account ? { account: { username: account.username, ...(account.name ? { name: account.name } : {}) } } : {}),
    ...(st.grantedScopes ? { grantedScopes: st.grantedScopes } : {}),
    ...(st.phase === 'signing-in' && st.deviceCode ? { deviceCode: st.deviceCode } : {}),
    config,
  };
}

function errText(err: unknown): string {
  const e = err as { errorCode?: string; errorMessage?: string; message?: string };
  const code = e?.errorCode ? `${e.errorCode}: ` : '';
  const msg = (e?.errorMessage || e?.message || String(err)).split('\n')[0]!.slice(0, 300);
  return `${code}${msg}`;
}

/**
 * Start the browser sign-in. Returns at once; poll `teamsStatus` for the end.
 * A second call while one is running is a no-op that says so.
 */
export async function startTeamsLogin(
  store: Pick<Store, 'getSetting'>,
  opts: { method?: 'browser' | 'device' } = {},
): Promise<{ ok: true; started: boolean } | { ok: false; error: string }> {
  const host = teamsHost();
  if (!host) return { ok: false, error: 'Teams sign-in works only in the naby desktop app.' };
  if (!host.secure()) {
    return { ok: false, error: 'This computer has no secure credential store, so the Teams sign-in cannot be kept safely.' };
  }
  const st = state();
  if (st.phase === 'signing-in' && st.startedAt && Date.now() - st.startedAt < TEAMS_SIGNIN_TIMEOUT_MS) {
    return { ok: true, started: false };
  }
  const pca = await pcaFor(store, host);
  st.phase = 'signing-in';
  delete st.error;
  st.startedAt = Date.now();
  const startedAt = st.startedAt;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The ${opts.method === 'device' ? 'code' : 'browser'} sign-in was not finished within ${opts.method === 'device' ? 15 : 5} minutes.`)),
      opts.method === 'device' ? 15 * 60_000 : TEAMS_SIGNIN_TIMEOUT_MS,
    );
    timer.unref?.();
  });
  delete st.deviceCode;
  // The device-code path (§3.1): for a machine where the browser cannot reach
  // the loopback port. The user types a code on Microsoft's page, on any device.
  const acquire =
    opts.method === 'device'
      ? pca.acquireTokenByDeviceCode({
          scopes: [...TEAMS_SCOPES],
          deviceCodeCallback: (r) => {
            if (state().startedAt !== startedAt) return;
            st.deviceCode = { userCode: r.userCode, verificationUri: r.verificationUri, expiresAt: Date.now() + r.expiresIn * 1000 };
          },
        })
      : pca.acquireTokenInteractive({
          scopes: [...TEAMS_SCOPES],
          openBrowser: (url) => host.openExternal(url),
          successTemplate: SUCCESS_HTML,
          errorTemplate: ERROR_HTML,
          prompt: 'select_account',
        });
  void Promise.race([acquire, timeout])
    .then((result) => {
      if (state().startedAt !== startedAt) return;
      delete st.deviceCode;
      if (!result) throw new Error('The sign-in returned no account.');
      st.phase = 'idle';
      st.grantedScopes = result.scopes;
      st.signedIn = { at: Date.now(), value: true };
    })
    .catch((err: unknown) => {
      if (state().startedAt !== startedAt) return;
      delete st.deviceCode;
      st.phase = 'error';
      st.error = errText(err);
    })
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
  return { ok: true, started: true };
}

const SIGNED_IN_TTL_MS = 60_000;

/**
 * Whether a Teams account is signed in, cached for a minute: every naby turn
 * asks (to decide whether the Teams tools exist), and the honest answer needs a
 * vault decrypt. Sign-in and sign-out reset it.
 */
export async function teamsSignedIn(store: Pick<Store, 'getSetting'>): Promise<boolean> {
  const host = teamsHost();
  if (!host) return false;
  const st = state();
  if (st.signedIn && Date.now() - st.signedIn.at < SIGNED_IN_TTL_MS) return st.signedIn.value;
  let value = false;
  try {
    value = (await (await pcaFor(store, host)).getAllAccounts()).length > 0;
  } catch {
    value = false;
  }
  st.signedIn = { at: Date.now(), value };
  return value;
}

export class TeamsAuthError extends Error {
  constructor(
    readonly code: 'unavailable' | 'signed-out' | 'relogin',
    message: string,
  ) {
    super(message);
    this.name = 'TeamsAuthError';
  }
}

/**
 * A fresh access token for Graph, silently. Never opens a browser: a refresh
 * that needs the user becomes `relogin`, and the caller (a background check,
 * a tool) reports it rather than popping a window on its own.
 */
export async function getTeamsAccessToken(store: Pick<Store, 'getSetting'>): Promise<string> {
  const host = teamsHost();
  if (!host) throw new TeamsAuthError('unavailable', 'Teams works only in the naby desktop app.');
  const pca = await pcaFor(store, host);
  const account = (await pca.getAllAccounts())[0];
  if (!account) throw new TeamsAuthError('signed-out', 'Teams is not connected. Sign in from Settings → Connections.');
  try {
    const result = await pca.acquireTokenSilent({ scopes: [...TEAMS_SCOPES], account });
    state().grantedScopes = result.scopes;
    return result.accessToken;
  } catch (err) {
    const name = (err as { name?: string })?.name ?? '';
    const code = (err as { errorCode?: string })?.errorCode ?? '';
    if (name === 'InteractionRequiredAuthError' || /interaction_required|invalid_grant|consent_required|login_required/.test(code)) {
      throw new TeamsAuthError('relogin', 'The Teams sign-in has expired. Sign in again from Settings → Connections.');
    }
    throw err;
  }
}

/** Sign out: drop the accounts from MSAL and the cache from the vault. */
export async function teamsLogout(store: Pick<Store, 'getSetting'>): Promise<{ ok: true } | { ok: false; error: string }> {
  const host = teamsHost();
  if (!host) return { ok: false, error: 'Teams works only in the naby desktop app.' };
  try {
    const pca = await pcaFor(store, host);
    for (const account of await pca.getAllAccounts()) {
      await pca.getTokenCache().removeAccount(account);
    }
  } catch {
    // The vault clear below is what actually forgets the tokens.
  }
  host.clearCache();
  const st = state();
  st.phase = 'idle';
  delete st.error;
  delete st.grantedScopes;
  delete st.startedAt;
  delete st.pca;
  st.signedIn = { at: Date.now(), value: false };
  return { ok: true };
}
