import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createDraftController, DRAFT_SAVE_DELAY_MS, type DraftLoadResult } from './draftSyncController';
import type { DraftSnapshot } from './draftSync';

/**
 * device-handoff R12–R17: the composer <-> server draft loop, with fake timers
 * and a fake server. No DOM: the hook only forwards to this controller.
 */

const OWN = 'browser:own00000';

function harness(serverInit: Record<string, DraftSnapshot> = {}) {
  const server = new Map<string, DraftSnapshot>(Object.entries(serverInit));
  const saves: { id: string; draft: DraftSnapshot; keepalive: boolean }[] = [];
  const clears: string[] = [];
  const applied: DraftSnapshot[] = [];
  let failLoad = false;
  const ctrl = createDraftController({
    load: async (id): Promise<DraftLoadResult> => (failLoad ? { ok: false } : { ok: true, draft: server.get(id) ?? null }),
    save: (id, draft, keepalive) => {
      saves.push({ id, draft, keepalive });
      server.set(id, draft);
    },
    clear: (id) => {
      clears.push(id);
      server.delete(id);
    },
    apply: (d) => applied.push(d),
    ownScreen: () => OWN,
  });
  return {
    ctrl,
    server,
    saves,
    clears,
    applied,
    setFailLoad: (v: boolean) => {
      failLoad = v;
    },
  };
}

const flushMicrotasks = () => vi.advanceTimersByTimeAsync(0);
const push = (sessionId: string, screen = 'app') => ({ type: 'session-draft-changed', sessionId, updatedAt: 1, screen });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('draft controller', () => {
  it('saves 1s after typing stops, once (R12)', async () => {
    const h = harness();
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'h', files: [] });
    await vi.advanceTimersByTimeAsync(500);
    h.ctrl.setLocal({ text: 'he', files: [] });
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS - 1);
    expect(h.saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.saves).toEqual([{ id: 's1', draft: { text: 'he', files: [] }, keepalive: false }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.saves).toHaveLength(1);
  });

  it('keeps nothing without a session (R11)', async () => {
    const h = harness();
    h.ctrl.openSession(null);
    h.ctrl.setLocal({ text: 'new chat', files: [] });
    await vi.advanceTimersByTimeAsync(5000);
    h.ctrl.flush(true);
    h.ctrl.markSent();
    expect(h.saves).toHaveLength(0);
    expect(h.clears).toHaveLength(0);
  });

  it('flushes at once on session switch, page leave and dispose (R12)', async () => {
    const h = harness();
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'a', files: [] });
    h.ctrl.openSession('s2');
    expect(h.saves.at(-1)).toEqual({ id: 's1', draft: { text: 'a', files: [] }, keepalive: false });
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'b', files: [] });
    h.ctrl.flush(true);
    expect(h.saves.at(-1)).toEqual({ id: 's2', draft: { text: 'b', files: [] }, keepalive: true });
    h.ctrl.setLocal({ text: 'bc', files: [] });
    h.ctrl.dispose();
    expect(h.saves.at(-1)?.draft.text).toBe('bc');
    const n = h.saves.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.saves).toHaveLength(n);
  });

  it('an emptied composer saves the empty draft so the server deletes the row (R12)', async () => {
    const h = harness({ s1: { text: 'old', files: [] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'old', files: [] });
    h.ctrl.setLocal({ text: '', files: [] });
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS);
    expect(h.saves.at(-1)?.draft).toEqual({ text: '', files: [] });
  });

  it('markSent clears the server draft and cancels the pending save (R13)', async () => {
    const h = harness();
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'msg', files: [] });
    h.ctrl.markSent();
    h.ctrl.setLocal({ text: '', files: [] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.clears).toEqual(['s1']);
    expect(h.saves).toHaveLength(0);
  });

  it('markSent with what remains saves it instead (R17: the phone keeps files)', async () => {
    const h = harness({ s1: { text: 'x', files: ['/f'] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.markSent({ text: '', files: ['/f'] });
    expect(h.clears).toHaveLength(0);
    expect(h.saves.at(-1)?.draft).toEqual({ text: '', files: ['/f'] });
  });

  it('fills an empty composer on open (R14)', async () => {
    const h = harness({ s1: { text: 'from office', files: ['/f'] } });
    h.ctrl.setLocal({ text: '', files: [] });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    expect(h.applied).toEqual([{ text: 'from office', files: ['/f'] }]);
    // Applying it is not an edit: nothing is written back.
    h.ctrl.setLocal({ text: 'from office', files: ['/f'] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.saves).toHaveLength(0);
  });

  it('never overwrites a composer that already holds text (R14)', async () => {
    const h = harness({ s1: { text: 'from office', files: [] } });
    h.ctrl.setLocal({ text: 'typed here', files: [] });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    expect(h.applied).toHaveLength(0);
    // ...and does not push it over the server's draft until it is edited.
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.saves).toHaveLength(0);
  });

  it('does not save before the session draft has been read', async () => {
    const h = harness({ s1: { text: 'keep me', files: [] } });
    h.ctrl.setLocal({ text: 'typing before load', files: [] });
    h.ctrl.openSession('s1');
    h.ctrl.flush(true); // before the load resolves
    expect(h.saves).toHaveLength(0);
  });

  it('takes another screen’s change into an unedited composer (R15)', async () => {
    const h = harness({ s1: { text: 'v1', files: [] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'v1', files: [] });
    h.server.set('s1', { text: 'v2 from phone', files: [] });
    h.ctrl.onPush(push('s1', 'browser:phone0000'));
    await flushMicrotasks();
    expect(h.applied.at(-1)).toEqual({ text: 'v2 from phone', files: [] });
  });

  it('empties an unedited composer when another screen sent (R13 across screens)', async () => {
    const h = harness({ s1: { text: 'v1', files: [] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'v1', files: [] });
    h.server.delete('s1');
    h.ctrl.onPush(push('s1'));
    await flushMicrotasks();
    expect(h.applied.at(-1)).toEqual({ text: '', files: [] });
  });

  it('keeps a local edit against another screen’s change; the next save wins (R15)', async () => {
    const h = harness({ s1: { text: 'v1', files: [] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    h.ctrl.setLocal({ text: 'v1 edited here', files: [] });
    h.server.set('s1', { text: 'v2', files: [] });
    h.ctrl.onPush(push('s1'));
    await flushMicrotasks();
    expect(h.applied.filter((d) => d.text === 'v2')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS);
    expect(h.server.get('s1')?.text).toBe('v1 edited here');
  });

  it('ignores its own screen’s push and other sessions (R15)', async () => {
    const h = harness({ s1: { text: 'v1', files: [] } });
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    const before = h.applied.length;
    h.ctrl.onPush(push('s1', OWN));
    h.ctrl.onPush(push('s2'));
    h.ctrl.onPush({ type: 'project-state-changed', cwd: '/' });
    await flushMicrotasks();
    expect(h.applied).toHaveLength(before);
  });

  it('a failed read leaves the composer alone and writes only a real edit', async () => {
    const h = harness({ s1: { text: 'server', files: [] } });
    h.setFailLoad(true);
    h.ctrl.openSession('s1');
    await flushMicrotasks();
    expect(h.applied).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.saves).toHaveLength(0);
    h.ctrl.setLocal({ text: 'edit', files: [] });
    await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DELAY_MS);
    expect(h.saves.at(-1)?.draft.text).toBe('edit');
  });
});
