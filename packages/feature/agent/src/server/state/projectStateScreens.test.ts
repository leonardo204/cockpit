import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activeSessionKey,
  applyProjectStateRequest,
  parseProjectStateRequest,
  readProjectState,
  type ProjectStateRequest,
  type ProjectStateStore,
} from './projectState';
import { SqliteStore } from '../../../../../../../dist/naby-runtime.mjs';

/**
 * device-handoff DH-2 (R4–R7): the active session is kept PER SCREEN.
 * The app window keeps the legacy key; a browser screen starts from the app's
 * value and then keeps its own; a browser close (no closedSessionIds) deletes
 * nothing. Run against a real SqliteStore in a temp dir.
 */

const dir = mkdtempSync(join(tmpdir(), 'naby-project-state-screens-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const openStore = (name: string) =>
  new SqliteStore({ path: join(dir, `${name}.db`) }) as unknown as ProjectStateStore & {
    createSession: (providerId: string, title?: string, cwd?: string) => { sessionId: string };
    close: () => void;
  };

const parsed = (body: unknown): ProjectStateRequest => {
  const out = parseProjectStateRequest(body);
  if (!out.ok) throw new Error(`invalid: ${out.error.field}/${out.error.reason}`);
  return out.request;
};

const CWD = '/Users/me/work/naby';
const PHONE = 'browser:phone00000001';
const LAPTOP = 'browser:laptop0000001';

describe('activeSessionKey', () => {
  it('the app keeps the legacy key; a browser screen gets its own (R4)', () => {
    expect(activeSessionKey(CWD)).toBe(`ui.activeSession.${CWD}`);
    expect(activeSessionKey(CWD, 'app')).toBe(`ui.activeSession.${CWD}`);
    expect(activeSessionKey(CWD, PHONE)).toBe(`ui.activeSession.${PHONE}.${CWD}`);
  });
});

describe('per-screen active session against a real store', () => {
  it('a new browser screen starts on the app window\'s session (R5), then keeps its own (R4)', () => {
    const store = openStore('screens');
    const a = store.createSession('anthropic', undefined, CWD).sessionId;
    const b = store.createSession('anthropic', undefined, CWD).sessionId;

    // The app window is on A.
    applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [a], activeSessionId: a }), 'app');
    expect(store.getSetting(`ui.activeSession.${CWD}`)).toBe(a);

    // A phone that has never opened this project starts where the app is.
    expect(readProjectState(store, CWD, PHONE).activeSessionId).toBe(a);

    // The phone moves to B — the app window does not follow.
    const phoneState = applyProjectStateRequest(
      store,
      parsed({ cwd: CWD, sessions: [b], activeSessionId: b }),
      PHONE,
    );
    expect(phoneState.activeSessionId).toBe(b);
    expect(store.getSetting(activeSessionKey(CWD, PHONE))).toBe(b);
    expect(store.getSetting(`ui.activeSession.${CWD}`)).toBe(a);
    expect(readProjectState(store, CWD, 'app').activeSessionId).toBe(a);
    expect(readProjectState(store, CWD, PHONE).activeSessionId).toBe(b);
    // Another browser still starts from the app's value.
    expect(readProjectState(store, CWD, LAPTOP).activeSessionId).toBe(a);
    store.close();
  });

  it('a browser screen whose session was deleted falls back to the app, then the MRU head', () => {
    const store = openStore('fallback');
    const a = store.createSession('anthropic', undefined, CWD).sessionId;
    const b = store.createSession('anthropic', undefined, CWD).sessionId;
    applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [a], activeSessionId: a }), 'app');
    applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [b], activeSessionId: b }), PHONE);

    // The app window deletes B (its close still deletes — R7).
    applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [a], closedSessionIds: [b] }), 'app');
    expect(store.getSession(b)).toBeFalsy();
    expect(readProjectState(store, CWD, PHONE).activeSessionId).toBe(a);
    store.close();
  });

  it('a browser save without closedSessionIds deletes nothing (R6)', () => {
    const store = openStore('browser-close');
    const a = store.createSession('anthropic', undefined, CWD).sessionId;
    const b = store.createSession('anthropic', undefined, CWD).sessionId;
    // The phone had A and B open and closed A: its next save lists only B.
    const state = applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [b], activeSessionId: b }), PHONE);
    expect(store.getSession(a)).toBeTruthy();
    expect(state.sessions).toEqual(expect.arrayContaining([a, b]));
    store.close();
  });

  it('an explicit delete still works from a browser screen (discard / recent-list ×)', () => {
    const store = openStore('browser-delete');
    const a = store.createSession('anthropic', undefined, CWD).sessionId;
    applyProjectStateRequest(store, parsed({ cwd: CWD, sessions: [], closedSessionIds: [a] }), PHONE);
    expect(store.getSession(a)).toBeFalsy();
    store.close();
  });
});
