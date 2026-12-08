import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * COMPOSER DRAFTS SHARED ACROSS SCREENS — the DH-3 actions
 * (specs/device-handoff.md R11, R12, R13, R15, R18).
 *
 * Through `runNabyAction` against the throwaway database vitest.setup.ts points
 * NABY_DB_PATH at — never ~/.naby/app.db. The push is observed through the same
 * `globalThis` client set the WS server pins.
 */
vi.mock('../engines/orchestrator', () => ({
  dispatchChat: async () => ({ ok: false as const, status: 503, error: 'no engine in tests' }),
}));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runNabyAction } from './naby';
import { getStore } from '../engines/naby';
import { runSessionDraftAction, draftScreenOf, type SessionDraftChangedMessage } from '../lib/sessionDrafts';
import * as activityLog from '../../../../../../../dist/naby-runtime.mjs';

type FakeWs = { readyState: number; sent: string[]; send(data: string): void };

function installClients(): FakeWs {
  const ws: FakeWs = {
    readyState: 1,
    sent: [],
    send(data: string) {
      this.sent.push(data);
    },
  };
  (globalThis as unknown as { __cockpitGlobalStateClients?: Set<unknown> }).__cockpitGlobalStateClients = new Set([ws]);
  return ws;
}

afterEach(() => {
  delete (globalThis as unknown as { __cockpitGlobalStateClients?: Set<unknown> }).__cockpitGlobalStateClients;
});

const newSession = () => getStore().createSession('', undefined, '/tmp/drafts-test').sessionId;
const SCREEN = 'browser:abcdefgh1234';

describe('session.draft.* actions', () => {
  it('set → get round-trips text, files and the writer screen', async () => {
    installClients();
    const sid = newSession();
    const set = await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'hello', files: ['/a.txt'], screen: SCREEN });
    expect(set.ok).toBe(true);
    const got = await runNabyAction({ action: 'session.draft.get', sessionId: sid });
    expect(got.ok && got.draft).toMatchObject({ text: 'hello', files: ['/a.txt'], screen: SCREEN });
  });

  it('a malformed or missing screen key is stored as app (R2)', async () => {
    installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'x', screen: 'evil<script>' });
    expect(getStore().getSessionDraft(sid)?.screen).toBe('app');
    expect(draftScreenOf(undefined)).toBe('app');
    expect(draftScreenOf(SCREEN)).toBe(SCREEN);
  });

  it('empty text and no files deletes the row (R12)', async () => {
    installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'hi', screen: 'app' });
    const r = await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: '  ', files: [], screen: 'app' });
    expect(r.ok && r.draft).toBeNull();
    expect(getStore().getSessionDraft(sid)).toBeUndefined();
  });

  it('clear drops the draft (R13) and announces only a real change', async () => {
    const ws = installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'hi', screen: 'app' });
    ws.sent.length = 0;
    await runNabyAction({ action: 'session.draft.clear', sessionId: sid, screen: 'app' });
    expect(getStore().getSessionDraft(sid)).toBeUndefined();
    expect(ws.sent).toHaveLength(1);
    await runNabyAction({ action: 'session.draft.clear', sessionId: sid, screen: 'app' });
    expect(ws.sent).toHaveLength(1);
  });

  it('broadcasts session-draft-changed with id, time and screen — never the text (R15)', async () => {
    const ws = installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'secret words', files: ['/p'], screen: SCREEN });
    expect(ws.sent).toHaveLength(1);
    const msg = JSON.parse(ws.sent[0]) as Record<string, unknown>;
    expect(msg.type).toBe('session-draft-changed');
    expect(msg.sessionId).toBe(sid);
    expect(msg.screen).toBe(SCREEN);
    expect(typeof msg.updatedAt).toBe('number');
    expect(Object.keys(msg).sort()).toEqual(['screen', 'sessionId', 'type', 'updatedAt']);
    expect(ws.sent[0]).not.toContain('secret');
    expect(ws.sent[0]).not.toContain('/p');
  });

  it('an identical write is not announced', async () => {
    const ws = installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'same', screen: 'app' });
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'same', screen: 'app' });
    expect(ws.sent).toHaveLength(1);
  });

  it('an unknown session writes nothing (R11)', async () => {
    const ws = installClients();
    const r = await runNabyAction({ action: 'session.draft.set', sessionId: 'no-such-session', text: 'x', screen: 'app' });
    expect(r.ok && r.draft).toBeNull();
    expect(getStore().getSessionDraft('no-such-session')).toBeUndefined();
    expect(ws.sent).toHaveLength(0);
  });

  it('refuses bad input', async () => {
    const sid = newSession();
    expect((await runNabyAction({ action: 'session.draft.get', sessionId: '' })).ok).toBe(false);
    expect((await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 3 } as never)).ok).toBe(false);
    expect((await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'x', files: [1] } as never)).ok).toBe(false);
  });

  it('deleting the session deletes its draft (R11)', async () => {
    installClients();
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'bye', screen: 'app' });
    getStore().deleteSession(sid);
    expect(getStore().getSessionDraft(sid)).toBeUndefined();
  });

  it('never writes the draft text to the activity log (R18)', async () => {
    installClients();
    const spy = vi.spyOn(activityLog, 'logActivity');
    const sid = newSession();
    await runNabyAction({ action: 'session.draft.set', sessionId: sid, text: 'private draft', screen: 'app' });
    await runNabyAction({ action: 'session.draft.clear', sessionId: sid, screen: 'app' });
    for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('private draft');
    spy.mockRestore();
    // And by construction: the draft module has no logging at all.
    const src = readFileSync(join(__dirname, '../lib/sessionDrafts.ts'), 'utf8');
    expect(src).not.toMatch(/logActivity\(|console\.(log|info|warn|error)\(|Effect\.log/);
  });

  it('runSessionDraftAction uses the injected announce hook', () => {
    const sid = newSession();
    const seen: SessionDraftChangedMessage[] = [];
    runSessionDraftAction(getStore(), { action: 'session.draft.set', sessionId: sid, text: 'a', screen: 'app' }, (m) => seen.push(m), () => 42);
    runSessionDraftAction(getStore(), { action: 'session.draft.set', sessionId: sid, text: '', screen: 'app' }, (m) => seen.push(m), () => 42);
    expect(seen.map((m) => m.screen)).toEqual(['app', 'app']);
    expect(seen[1].updatedAt).toBe(42);
  });
});
