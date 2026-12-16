import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getTeamsAccessToken,
  resetTeamsAuthForTests,
  setTeamsPcaFactoryForTests,
  startTeamsLogin,
  TeamsAuthError,
  teamsLogout,
  teamsStatus,
  vaultCachePlugin,
  type PcaLike,
  type TeamsHost,
} from './auth';
import { isGuid, readTeamsConfig, TEAMS_DEFAULT_CLIENT_ID, TEAMS_SCOPES, writeTeamsConfig } from './config';
import { graphList, graphRequest, GraphError, isChatUnread, probeTeams, retryDelayMs, type FetchLike } from './graph';

function settings(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string) => void m.set(k, v) };
}

function fakeHost(over: Partial<TeamsHost> = {}): TeamsHost & { cache: string | null; opened: string[] } {
  const h: TeamsHost & { cache: string | null; opened: string[] } = {
    cache: null as string | null,
    opened: [] as string[],
    readCache: async (): Promise<string | null> => h.cache,
    writeCache: async (s: string) => {
      h.cache = s;
    },
    clearCache: () => {
      h.cache = null;
    },
    secure: () => true,
    openExternal: async (url: string) => {
      h.opened.push(url);
    },
    ...over,
  };
  return h;
}

const account = { homeAccountId: 'h', environment: 'e', tenantId: 't', username: 'me@example.com', localAccountId: 'l', name: '홍길동' };

function fakePca(opts: { silent?: () => Promise<unknown>; interactive?: () => Promise<unknown> } = {}) {
  const accounts: (typeof account)[] = [];
  const calls: { scopes: string[]; prompt?: string }[] = [];
  const pca: PcaLike = {
    acquireTokenInteractive: async (req) => {
      calls.push({ scopes: req.scopes, ...(req.prompt ? { prompt: req.prompt } : {}) });
      await req.openBrowser('https://login.microsoftonline.com/x/oauth2/v2.0/authorize');
      const r = opts.interactive ? await opts.interactive() : { accessToken: 'tok', scopes: ['Chat.Read', 'ChannelMessage.Read.All'] };
      accounts.push(account);
      return r as never;
    },
    acquireTokenSilent: async () => (opts.silent ? opts.silent() : { accessToken: 'silent-tok', scopes: ['Chat.Read'] }) as never,
    acquireTokenByDeviceCode: async (req) => {
      calls.push({ scopes: req.scopes, prompt: 'device' });
      req.deviceCodeCallback({ userCode: 'ABCD-1234', verificationUri: 'https://microsoft.com/devicelogin', expiresIn: 900, message: '' });
      await new Promise((r) => setTimeout(r, 5));
      accounts.push(account);
      return { accessToken: 'dev', scopes: ['Chat.Read'] } as never;
    },
    getAllAccounts: async () => [...accounts] as never,
    getTokenCache: () => ({ removeAccount: async () => void accounts.splice(0) }),
  };
  return { pca, calls, accounts };
}

const g = globalThis as { __nabyTeamsHost?: unknown };

describe('Teams config (teams-graph §2, §3.3)', () => {
  it('defaults to the registered app and refuses a non-GUID', () => {
    const s = settings();
    expect(readTeamsConfig(s)).toMatchObject({ clientId: TEAMS_DEFAULT_CLIENT_ID, isDefault: true });
    expect(writeTeamsConfig(s, { clientId: 'not-a-guid' }).ok).toBe(false);
    const other = '11111111-2222-3333-4444-555555555555';
    expect(writeTeamsConfig(s, { clientId: other }).ok).toBe(true);
    expect(readTeamsConfig(s)).toMatchObject({ clientId: other, isDefault: false });
    expect(writeTeamsConfig(s, { clientId: '' }).ok).toBe(true);
    expect(readTeamsConfig(s).clientId).toBe(TEAMS_DEFAULT_CLIENT_ID);
    expect(isGuid(TEAMS_DEFAULT_CLIENT_ID)).toBe(true);
  });

  it('asks only for the consented scopes', () => {
    expect([...TEAMS_SCOPES].sort()).toEqual(
      ['Channel.ReadBasic.All', 'ChannelMessage.Read.All', 'Chat.Read', 'ChatMessage.Send', 'Team.ReadBasic.All', 'User.Read', 'offline_access'].sort(),
    );
  });
});

describe('Teams sign-in (teams-graph §3)', () => {
  beforeEach(() => {
    resetTeamsAuthForTests();
  });
  afterEach(() => {
    delete g.__nabyTeamsHost;
    setTeamsPcaFactoryForTests(undefined);
  });

  it('is unavailable without the desktop host', async () => {
    const s = settings();
    expect((await teamsStatus(s)).available).toBe(false);
    expect((await startTeamsLogin(s)).ok).toBe(false);
    await expect(getTeamsAccessToken(s)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('refuses to sign in on a machine with no secure store', async () => {
    g.__nabyTeamsHost = fakeHost({ secure: () => false });
    const r = await startTeamsLogin(settings());
    expect(r.ok).toBe(false);
  });

  it('signs in through the browser, then hands out tokens silently; sign-out forgets', async () => {
    const host = fakeHost();
    g.__nabyTeamsHost = host;
    const fake = fakePca();
    setTeamsPcaFactoryForTests(async () => fake.pca);
    const s = settings();
    await expect(getTeamsAccessToken(s)).rejects.toMatchObject({ code: 'signed-out' });
    expect(await startTeamsLogin(s)).toEqual({ ok: true, started: true });
    await new Promise((r) => setTimeout(r, 0));
    const st = await teamsStatus(s);
    expect(st.phase).toBe('idle');
    expect(st.account?.username).toBe('me@example.com');
    expect(st.grantedScopes).toContain('ChannelMessage.Read.All');
    expect(host.opened[0]).toMatch(/^https:\/\/login\.microsoftonline\.com\//);
    expect(fake.calls[0]!.scopes).toEqual([...TEAMS_SCOPES]);
    expect(await getTeamsAccessToken(s)).toBe('silent-tok');
    host.cache = 'something';
    await teamsLogout(s);
    expect(host.cache).toBeNull();
    expect((await teamsStatus(s)).account).toBeUndefined();
  });

  it('reports a failed sign-in, and a refresh that needs the user as relogin', async () => {
    g.__nabyTeamsHost = fakeHost();
    const fake = fakePca({
      interactive: async () => {
        throw Object.assign(new Error('user cancelled'), { errorCode: 'access_denied' });
      },
    });
    setTeamsPcaFactoryForTests(async () => fake.pca);
    const s = settings();
    await startTeamsLogin(s);
    await new Promise((r) => setTimeout(r, 0));
    const st = await teamsStatus(s);
    expect(st.phase).toBe('error');
    expect(st.error).toMatch(/access_denied/);

    const expired = fakePca({
      silent: async () => {
        throw Object.assign(new Error('x'), { name: 'InteractionRequiredAuthError' });
      },
    });
    expired.accounts.push(account);
    setTeamsPcaFactoryForTests(async () => expired.pca);
    const err = await getTeamsAccessToken(s).catch((e) => e);
    expect(err).toBeInstanceOf(TeamsAuthError);
    expect(err.code).toBe('relogin');
  });

  it('signs in with a device code: the code is shown while waiting, then cleared', async () => {
    g.__nabyTeamsHost = fakeHost();
    const fake = fakePca();
    setTeamsPcaFactoryForTests(async () => fake.pca);
    const s = settings();
    await startTeamsLogin(s, { method: 'device' });
    const during = await teamsStatus(s);
    expect(during.phase).toBe('signing-in');
    expect(during.deviceCode?.userCode).toBe('ABCD-1234');
    await new Promise((r) => setTimeout(r, 20));
    const after = await teamsStatus(s);
    expect(after.phase).toBe('idle');
    expect(after.deviceCode).toBeUndefined();
    expect(after.account?.username).toBe('me@example.com');
  });

  it('the cache plugin reads and writes the vault, and writes only on change', async () => {
    const host = fakeHost();
    host.cache = '{"a":1}';
    const plugin = vaultCachePlugin(host);
    let deserialized = '';
    const ctx = (changed: boolean) =>
      ({
        cacheHasChanged: changed,
        tokenCache: { deserialize: (d: string) => (deserialized = d), serialize: () => '{"b":2}' },
      }) as never;
    await plugin.beforeCacheAccess(ctx(false));
    expect(deserialized).toBe('{"a":1}');
    await plugin.afterCacheAccess(ctx(false));
    expect(host.cache).toBe('{"a":1}');
    await plugin.afterCacheAccess(ctx(true));
    expect(host.cache).toBe('{"b":2}');
  });

  it('the Electron host keeps the cache in the vault and opens only the Microsoft sign-in host', () => {
    const boot = readFileSync(join(__dirname, '../../../../../../../../electron/boot.ts'), 'utf8');
    expect(boot).toMatch(/__nabyTeamsHost = \{/);
    expect(boot).toMatch(/vault\.set\(TEAMS_VAULT_ENTRY, serialized\)/);
    expect(boot).toMatch(/parsed\.hostname !== 'login\.microsoftonline\.com'/);
    // The main process honours NABY_DB_PATH > NABY_HOME > ~/.naby too, so a dev
    // window on a temp DB never opens the real one beside the installed app.
    expect(boot).toMatch(/const nabyHome = process\.env\.NABY_HOME\?\.trim\(\) \|\| join\(homedir\(\), '\.naby'\)/);
    expect(boot).toMatch(/const dbPath = process\.env\.NABY_DB_PATH\?\.trim\(\) \|\| join\(nabyHome, 'app\.db'\)/);
  });
});

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
function fakeFetch(replies: Reply[]) {
  const seen: { url: string; auth?: string }[] = [];
  const f: FetchLike = async (url, init) => {
    seen.push({ url, ...(init?.headers?.Authorization ? { auth: init.headers.Authorization } : {}) });
    const r = replies.shift() ?? { status: 500 };
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (n: string) => r.headers?.[n] ?? null },
      json: async () => r.body,
      text: async () => JSON.stringify(r.body),
    };
  };
  return { f, seen };
}

describe('Graph calls (teams-graph §4)', () => {
  it('retries 429 with Retry-After, then gives up with the Graph error code', async () => {
    const sleeps: number[] = [];
    const { f, seen } = fakeFetch([
      { status: 429, headers: { 'Retry-After': '2' } },
      { status: 200, body: { id: 'me' } },
    ]);
    const me = await graphRequest<{ id: string }>({ token: async () => 'T', fetch: f, sleep: async (ms) => void sleeps.push(ms) }, '/me');
    expect(me.id).toBe('me');
    expect(sleeps).toEqual([2000]);
    expect(seen[0]!.auth).toBe('Bearer T');
    const bad = fakeFetch([{ status: 403, body: { error: { code: 'Forbidden', message: 'no' } } }]);
    const err = (await graphRequest({ token: async () => 'T', fetch: bad.f }, '/me').catch((e: unknown) => e)) as GraphError;
    expect(err).toBeInstanceOf(GraphError);
    expect(err.code).toBe('Forbidden');
    expect(retryDelayMs(null, 2)).toBe(4000);
  });

  it('follows nextLink pages up to the cap', async () => {
    const { f, seen } = fakeFetch([
      { status: 200, body: { value: [1, 2], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next' } },
      { status: 200, body: { value: [3] } },
    ]);
    expect(await graphList({ token: async () => 'T', fetch: f }, '/x')).toEqual([1, 2, 3]);
    expect(seen[1]!.url).toBe('https://graph.microsoft.com/v1.0/next');
  });

  it('judges unread from the read marker, ignoring my own and system messages', () => {
    const chat = (from: string, created: string, read?: string, type = 'message') => ({
      id: 'c',
      lastMessagePreview: { createdDateTime: created, messageType: type, from: { user: { id: from } } },
      ...(read ? { viewpoint: { lastMessageReadDateTime: read } } : {}),
    });
    expect(isChatUnread(chat('other', '2026-12-16T02:00:00Z', '2026-12-16T01:00:00Z'), 'me')).toBe(true);
    expect(isChatUnread(chat('other', '2026-12-16T01:00:00Z', '2026-12-16T02:00:00Z'), 'me')).toBe(false);
    expect(isChatUnread(chat('me', '2026-12-16T02:00:00Z', '2026-12-16T01:00:00Z'), 'me')).toBe(false);
    expect(isChatUnread(chat('other', '2026-12-16T02:00:00Z', '2026-12-16T01:00:00Z', 'systemEventMessage'), 'me')).toBe(false);
    expect(isChatUnread(chat('other', '2026-12-16T02:00:00Z'), 'me')).toBeUndefined();
  });

  it('the probe reports counts, not content', async () => {
    const { f } = fakeFetch([
      { status: 200, body: { id: 'me', displayName: '홍길동', mail: 'me@example.com' } },
      {
        status: 200,
        body: {
          value: [
            { id: 'a', chatType: 'oneOnOne', topic: 'secret topic', viewpoint: { lastMessageReadDateTime: '2026-12-16T01:00:00Z' }, lastMessagePreview: { createdDateTime: '2026-12-16T02:00:00Z', messageType: 'message', from: { user: { id: 'x' } } } },
            { id: 'b', chatType: 'group' },
          ],
        },
      },
      { status: 403, body: { error: { code: 'Forbidden', message: 'denied' } } },
    ]);
    const p = await probeTeams({ token: async () => 'T', fetch: f });
    expect(p.chats).toMatchObject({ sampled: 2, withReadMarker: 1, unread: 1, byType: { oneOnOne: 1, group: 1 } });
    expect('error' in p.teams).toBe(true);
    expect(JSON.stringify(p)).not.toContain('secret topic');
  });
});
