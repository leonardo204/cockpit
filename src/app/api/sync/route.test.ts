import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sync } from '../../../../../dist/naby-runtime.mjs';

/**
 * /api/sync (plan-naby 2.2) — driven the way the desktop window drives it, with
 * a fake Skill Hub behind `fetch` and an in-memory stand-in for the main
 * process's vault. Two vaults play two devices in turn.
 *
 * What it pins: only the desktop window may act; the first device's recovery
 * code is shown to the window and to no one else; a second device joins with
 * the code shown on the first; and no answer ever carries a token, the device
 * secret, the private key or a data key.
 */

const dir = mkdtempSync(join(tmpdir(), 'naby-sync-route-'));
let route: typeof import('./route');
const server = new sync.FakeSyncServer();
const realFetch = globalThis.fetch;
const answers: string[] = [];

type Vault = { value: string | null };
const vaults: Record<string, Vault> = { A: { value: null }, B: { value: null } };
let current: Vault = vaults.A!;
let deviceName = 'Office Mac';

function useDevice(name: 'A' | 'B') {
  current = vaults[name]!;
  deviceName = name === 'A' ? 'Office Mac' : 'Home PC';
  (globalThis as { __nabySyncState?: { keeper?: unknown } }).__nabySyncState!.keeper = undefined;
}

const post = async (body: Record<string, unknown>, principal: string | null = 'window') => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (principal) headers['x-naby-principal'] = principal;
  const res = await route.POST(new Request('http://127.0.0.1/api/sync', { method: 'POST', headers, body: JSON.stringify(body) }));
  const text = await res.text();
  answers.push(text);
  const json = JSON.parse(text) as { data?: Record<string, unknown> } & Record<string, unknown>;
  return (json.data ?? json) as Record<string, any>;
};

beforeAll(async () => {
  process.env.NABY_DB_PATH = join(dir, 'app.db');
  process.env.NABY_SYNC_PREVIEW = '1';
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith('https://skills.altimedia.com')) {
      return server.fetch(u, {
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
    }
    return realFetch(url, init);
  }) as typeof fetch;
  (globalThis as { __nabySyncHost?: unknown }).__nabySyncHost = {
    secure: () => true,
    insecureReason: () => null,
    read: async () => current.value,
    write: async (v: string) => {
      current.value = v;
    },
    clear: () => {
      current.value = null;
    },
    // The user signing in: the fake authorizes and the browser follows the redirect.
    openExternal: async (url: string) => {
      await realFetch(server.authorize(url, 'u1', 'kim@example.com'));
    },
    deviceName: () => deviceName,
    platform: () => 'darwin',
  };
  route = await import('./route');
});

afterAll(() => {
  globalThis.fetch = realFetch;
  delete (globalThis as { __nabySyncHost?: unknown }).__nabySyncHost;
  delete process.env.NABY_SYNC_PREVIEW;
  rmSync(dir, { recursive: true, force: true });
});

describe('/api/sync', () => {
  it('a remote or browser screen can read the status but not act', async () => {
    useDevice('A');
    expect((await post({ action: 'status' }, 'remote')).status.phase).toBe('signed-out');
    expect((await post({ action: 'login' }, 'remote')).error).toBe('desktop-only');
    expect((await post({ action: 'setupFirst' }, 'browser')).error).toBe('desktop-only');
    expect((await post({ action: 'setupFirst' }, null)).error).toBe('desktop-only');
  });

  it('the first device signs in, sets up, and shows the recovery code to the window only', async () => {
    useDevice('A');
    expect((await post({ action: 'login' })).status.phase).toBe('no-account');
    const set = await post({ action: 'setupFirst' });
    expect(set.status.phase).toBe('recovery-code');
    expect(set.status.recoveryCode).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/);
    const remote = await post({ action: 'status' }, 'remote');
    expect(remote.status.phase).toBe('recovery-code');
    expect(remote.status.recoveryCode).toBeUndefined();
    const done = await post({ action: 'confirmRecovery' });
    expect(done.status.phase).toBe('active');
    expect(done.status.email).toBe('kim@example.com');
    expect(JSON.parse(vaults.A!.value!).setup).toBeUndefined();
  });

  it('a second device joins with the code shown on the first', async () => {
    useDevice('B');
    expect((await post({ action: 'login' })).status.phase).toBe('unregistered');
    expect((await post({ action: 'requestDevice' })).status.phase).toBe('pending');

    useDevice('A');
    const list = await post({ action: 'devices' });
    const pending = (list.devices as { id: string; status: string }[]).find((d) => d.status === 'pending')!;
    const start = await post({ action: 'approveStart', deviceId: pending.id });
    expect((await post({ action: 'approveCheck', deviceId: pending.id })).result).toBe('waiting');

    useDevice('B');
    await post({ action: 'enterCode', code: start.approval.code.toLowerCase() });
    expect((await post({ action: 'checkPairing' })).approved).toBe(false);

    useDevice('A');
    expect((await post({ action: 'approveCheck', deviceId: pending.id })).result).toBe('approved');

    useDevice('B');
    const joined = await post({ action: 'checkPairing' });
    expect(joined.approved).toBe(true);
    expect(joined.status.phase).toBe('active');
    expect(JSON.parse(vaults.B!.value!).keys).toBe(JSON.parse(vaults.A!.value!).keys);
  });

  it('signing out keeps the device; signing in again resumes it without approval', async () => {
    useDevice('B');
    expect((await post({ action: 'signOut' })).status.phase).toBe('signed-out');
    expect(JSON.parse(vaults.B!.value!).device.status).toBe('active');
    expect((await post({ action: 'login' })).status.phase).toBe('active');
  });

  it('a removed device that signs in again is told so, and can ask to join again', async () => {
    useDevice('A');
    const list = await post({ action: 'devices' });
    const b = (list.devices as { id: string; thisDevice: boolean; status: string }[]).find((d) => !d.thisDevice && d.status === 'active')!;
    await post({ action: 'revoke', deviceId: b.id });
    useDevice('B');
    await post({ action: 'signOut' });
    const back = await post({ action: 'login' });
    expect(back.status.phase).toBe('revoked');
    expect(JSON.parse(vaults.B!.value!).keys).toBeUndefined();
    expect((await post({ action: 'requestDevice' })).status.phase).toBe('pending');
  });

  it('sync now sends this device\'s conversations and reports the pass', async () => {
    useDevice('A');
    const naby = await import('@cockpit/feature-agent/server/engines/naby');
    const store = naby.getStore();
    const folder = mkdtempSync(join(tmpdir(), 'naby-sync-proj-'));
    store.upsertProject(folder, { title: 'Plans' });
    const sid = store.createSession('p', 'Kickoff', folder).sessionId;
    store.appendMessage(sid, { role: 'user', content: 'agenda?' } as never);
    store.appendMessage(sid, { role: 'assistant', content: 'three items' } as never);
    expect((await post({ action: 'runNow' }, 'remote')).error).toBe('desktop-only');
    const r = await post({ action: 'runNow' });
    expect(r.run.error).toBeUndefined();
    expect(r.run.sent).toBeGreaterThanOrEqual(2); // the project and the conversation
    expect(r.status.lastRun.sent).toBe(r.run.sent);
    const records = JSON.parse(server.dump('u1')).objects.filter((o: { kind: string }) => o.kind === 'record');
    expect(records.length).toBeGreaterThanOrEqual(3); // trust list, project, conversation
  });

  it('link folder moves a received project and its conversations to the folder picked', async () => {
    const naby = await import('@cockpit/feature-agent/server/engines/naby');
    const store = naby.getStore() as unknown as sync.SyncStore & { upsertProject: (c: string, p: object) => void; createSession: (p: string, t: string, c: string) => { sessionId: string } };
    const ph = 'naby-sync:r:test-remote';
    store.syncPutProject({ commonId: 'r:test-remote', enabled: true, idKind: 'random', chatOnly: false, title: 'Remote' });
    store.upsertProject(ph, { title: 'Remote' });
    const sid = store.createSession('p', 'From the office', ph).sessionId;
    const folder = mkdtempSync(join(tmpdir(), 'naby-sync-link-'));
    expect((await post({ action: 'linkFolder', cwd: ph, folder }, 'remote')).error).toBe('desktop-only');
    expect((await post({ action: 'linkFolder', cwd: ph, folder: '/no/such/folder' })).error).toBe('not-a-folder');
    expect((await post({ action: 'linkFolder', cwd: '/not/synced', folder })).error).toBe('not-a-synced-project');
    const done = await post({ action: 'linkFolder', cwd: ph, folder });
    expect(done.cwd).toBe(folder);
    expect(store.syncReadSession(sid)?.cwd).toBe(folder);
    // A folder that is already a project is refused, not merged.
    store.syncPutProject({ commonId: 'r:second', enabled: true, idKind: 'random', chatOnly: false });
    store.upsertProject('naby-sync:r:second', {});
    expect((await post({ action: 'linkFolder', cwd: 'naby-sync:r:second', folder })).error).toBe('folder-in-use');
  });

  it('no answer carried a token, device secret, private key or data key', () => {
    const secrets: string[] = [];
    for (const v of Object.values(vaults)) {
      const s = JSON.parse(v.value!);
      secrets.push(s.tokens.accessToken, s.tokens.refreshToken, s.device.secret, s.device.privateKey);
      if (s.keys) {
        const k = sync.parseKeyBundle(s.keys);
        secrets.push(sync.b64u.enc(k.idKey), ...[...k.dataKeys.values()].map((x) => sync.b64u.enc(x)));
      }
    }
    const all = answers.join('\n');
    expect(secrets.filter((x) => x && all.includes(x))).toEqual([]);
    expect(secrets.length).toBeGreaterThanOrEqual(10);
  });
});

describe('the experimental switch (Settings > About)', () => {
  it('only the desktop window turns the preview on or off; off hides the section', async () => {
    const before = process.env.NABY_SYNC_PREVIEW;
    delete process.env.NABY_SYNC_PREVIEW;
    try {
      expect((await post({ action: 'setPreview', on: true }, 'remote')).error).toBe('desktop-only');
      expect((await post({ action: 'setPreview', on: false })).status.preview).toBe(false);
      expect((await post({ action: 'status' })).status.phase).toBe('off');
      expect((await post({ action: 'setPreview', on: true })).status.preview).toBe(true);
    } finally {
      if (before !== undefined) process.env.NABY_SYNC_PREVIEW = before;
    }
  });
});

describe('syncConfig', () => {
  it('the contract by default; a local Skill Hub by issuer, and the resource on its own', async () => {
    const { syncConfig } = await import('@cockpit/feature-agent/server/lib/syncService');
    expect(syncConfig({}).issuer).toBe('https://skills.altimedia.com');
    expect(syncConfig({ NABY_SYNC_ISSUER: 'http://127.0.0.1:54390' })).toMatchObject({
      issuer: 'http://127.0.0.1:54390',
      resource: 'http://127.0.0.1:54390/api/naby',
      apiBase: 'http://127.0.0.1:54390/api/naby/v1',
    });
    expect(syncConfig({ NABY_SYNC_ISSUER: 'http://127.0.0.1:54390/', NABY_SYNC_RESOURCE: 'http://127.0.0.1:54391/api/naby' })).toMatchObject({
      issuer: 'http://127.0.0.1:54390',
      resource: 'http://127.0.0.1:54391/api/naby',
      apiBase: 'http://127.0.0.1:54391/api/naby/v1',
    });
  });
});
