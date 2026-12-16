import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore, isChildSession } from '../../../../../../../dist/naby-runtime.mjs';
import { conversationsOnly } from './conversationsOnly';
import { delegatedSessionTitle, runNestedTurn } from './delegation';

/**
 * CHILD SESSIONS STAY OUT OF THE SESSION LISTS (field case 2026-12-17).
 *
 * Every background task added a "[delegated] @background-task: …" row to the
 * project's session tree, next to the user's own conversations. A nested run now
 * records the conversation it worked for (schema v25 `parent_session_id`), and
 * the lists a person picks a conversation from leave those sessions out.
 */

const CWD = '/tmp/example-project';

function tempDb(): string {
  return join(mkdtempSync(join(tmpdir(), 'naby-child-')), 'app.db');
}

describe('child sessions', () => {
  it('a session created with a parent is a child and is left out of the lists', () => {
    const store = new SqliteStore(tempDb());
    const parent = store.createSession('p', 'Plan the release', CWD);
    const child = store.createSession('p', delegatedSessionTitle('background-task', 'build it'), CWD, {
      parentSessionId: parent.sessionId,
    });
    expect(store.getSession(child.sessionId)?.parentSessionId).toBe(parent.sessionId);
    expect(isChildSession(store.getSession(child.sessionId)!)).toBe(true);
    expect(isChildSession(store.getSession(parent.sessionId)!)).toBe(false);
    expect(conversationsOnly(store.listSessionsByProject(CWD)).map((s) => s.sessionId)).toEqual([parent.sessionId]);
    expect(conversationsOnly(store.listSessions()).map((s) => s.sessionId)).toEqual([parent.sessionId]);
    store.close();
  });

  it('upgrading marks the delegated sessions that already exist, and nothing else', () => {
    const path = tempDb();
    const store = new SqliteStore(path);
    const mine = store.createSession('p', 'Weekly report', CWD);
    const old = store.createSession('p', delegatedSessionTitle('reviewer', 'check the diff'), CWD);
    store.close();

    // Put the database back to v24: no column, old version.
    const raw = new DatabaseSync(path);
    raw.exec('ALTER TABLE sessions DROP COLUMN parent_session_id');
    raw.exec('PRAGMA user_version = 24');
    raw.close();

    const upgraded = new SqliteStore(path);
    expect(upgraded.getSession(old.sessionId)?.parentSessionId).toBe('');
    expect(upgraded.getSession(mine.sessionId)?.parentSessionId).toBeUndefined();
    expect(conversationsOnly(upgraded.listSessionsByProject(CWD)).map((s) => s.sessionId)).toEqual([mine.sessionId]);
    upgraded.close();
  });

  it('runNestedTurn always opens a child session, naming the parent when it is given', async () => {
    const store = new SqliteStore(tempDb());
    const parent = store.createSession('p', 'Plan the release', CWD);
    const failing = {
      // The engine fails at once: the session is opened before the run starts,
      // which is all this test needs.
      async *run() {
        throw new Error('engine unavailable in this test');
      },
    };
    const base = {
      store,
      engine: failing as never,
      model: { providerId: 'p' },
      gate: (async () => ({ allow: true })) as never,
      toolSchemas: [],
      executors: {},
      signal: new AbortController().signal,
      cwd: CWD,
    };
    await runNestedTurn({ ...base, parentSessionId: parent.sessionId }, {
      spec: { name: 'background-task', systemPrompt: 'x' },
      task: 'build it',
    });
    await runNestedTurn(base, { spec: { name: 'reviewer', systemPrompt: 'x' }, task: 'check it' });

    const children = store.listSessionsByProject(CWD).filter((s) => isChildSession(s));
    expect(children.map((s) => s.parentSessionId).sort()).toEqual(['', parent.sessionId].sort());
    expect(conversationsOnly(store.listSessionsByProject(CWD)).map((s) => s.sessionId)).toEqual([parent.sessionId]);
    store.close();
  });

  it('every nested-run caller passes its conversation as the parent', () => {
    const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    expect(read('backgroundTask.ts')).toContain('parentSessionId: task.sessionId');
    expect(read('independentCheck.ts')).toContain('parentSessionId: deps.sessionId');
    expect(read('reviewLoopRun.ts')).toContain('parentSessionId: deps.sessionId');
    expect(read('../engines/naby.ts')).toContain('parentSessionId: sessionId');
  });
});
