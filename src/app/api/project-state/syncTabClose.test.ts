import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * plan-naby 2.4 — on a device registered for sync, closing a tab keeps the
 * conversation (it would otherwise be deleted on every device); only an
 * explicit delete removes it and is recorded to travel. An empty conversation
 * still goes on close. A device not registered behaves as it always did.
 */

const dir = mkdtempSync(join(tmpdir(), 'naby-tabclose-'));
let route: typeof import('./route');
let store: {
  createSession(p: string, t?: string, c?: string): { sessionId: string };
  appendMessage(s: string, m: unknown): void;
  getSession(s: string): unknown;
  syncSetMeta(k: string, v: string | undefined): void;
  syncListTombstones(): { localRef: string }[];
};
const CWD = '/tmp/tabclose-project';

const post = async (body: Record<string, unknown>) => {
  const res = await route.POST(
    new Request('http://127.0.0.1/api/project-state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  );
  expect(res.ok).toBe(true);
};
const talk = () => {
  const id = store.createSession('p', 'T', CWD).sessionId;
  store.appendMessage(id, { role: 'user', content: 'q' });
  store.appendMessage(id, { role: 'assistant', content: 'a' });
  return id;
};

beforeAll(async () => {
  process.env.NABY_DB_PATH = join(dir, 'app.db');
  route = await import('./route');
  const naby = await import('@cockpit/feature-agent/server/engines/naby');
  store = naby.getStore() as never;
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('closing a tab on a synced device', () => {
  it('not registered: a tab close deletes, as before', async () => {
    store.syncSetMeta('deletes', undefined);
    const id = talk();
    await post({ cwd: CWD, sessions: [], closedSessionIds: [id] });
    expect(store.getSession(id)).toBeUndefined();
    expect(store.syncListTombstones()).toEqual([]);
  });

  it('registered: a tab close keeps the conversation; an empty one still goes', async () => {
    store.syncSetMeta('deletes', 'on');
    const kept = talk();
    const empty = store.createSession('p', 'New', CWD).sessionId;
    await post({ cwd: CWD, sessions: [], closedSessionIds: [kept, empty] });
    expect(store.getSession(kept)).toBeDefined();
    expect(store.getSession(empty)).toBeUndefined();
  });

  it('registered: an explicit delete removes it and records it to travel', async () => {
    store.syncSetMeta('deletes', 'on');
    const id = talk();
    await post({ cwd: CWD, sessions: [], closedSessionIds: [id], explicitDelete: true });
    expect(store.getSession(id)).toBeUndefined();
    expect(store.syncListTombstones().map((t) => t.localRef)).toContain(id);
    const loose = store.createSession('p', 'Loose').sessionId;
    store.appendMessage(loose, { role: 'user', content: 'x' });
    await post({ scope: 'projectless', closedSessionIds: [loose], explicitDelete: true });
    expect(store.getSession(loose)).toBeUndefined();
  });

  it('the screens send "explicit" only from the delete actions', async () => {
    const { readFileSync } = await import('node:fs');
    const tree = readFileSync(join(__dirname, '../../../../packages/feature/workspace/src/client/projectSessionTree.ts'), 'utf8');
    expect(tree).toContain('closedSessionIds: [sessionId], explicitDelete: true');
    const tabs = readFileSync(join(__dirname, '../../../../packages/feature/workspace/src/client/useTabState.ts'), 'utf8');
    expect(tabs).not.toContain('explicitDelete');
  });
});
