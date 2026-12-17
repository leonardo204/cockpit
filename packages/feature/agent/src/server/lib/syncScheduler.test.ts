import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * WHEN DEVICE SYNC RUNS BY ITSELF (plan-naby 2.4). The service is mocked: these
 * tests are about the clock — after a turn, every minute, backing off while
 * unreachable, a wake, and automatic sync turned off — and the status line.
 */

const calls: string[] = [];
let phase = 'active';
let nextResult: { error?: string; quotaExceeded?: boolean } = {};
let pending = 0;

vi.mock('./syncService', () => ({
  syncMirrorRegistration: async () => undefined,
  syncPendingCount: async () => pending,
  syncStatus: async () => ({ preview: true, phase }),
  syncRunNow: async (_s: unknown, onProgress?: (d: number, t: number) => void) => {
    calls.push(`run@${Date.now()}`);
    onProgress?.(1, 2);
    return { at: Date.now(), received: 0, sent: 0, forked: 0, deferred: 0, ...nextResult };
  },
}));
const runEnded: ((k: string) => void)[] = [];
vi.mock('../sessionRunHub', () => ({ onRunEnded: (cb: (k: string) => void) => (runEnded.push(cb), () => undefined) }));

const pushed: { state: string }[] = [];
const settings = new Map<string, string>();
const store = { getSetting: (k: string) => settings.get(k) } as never;

async function load() {
  return import('./syncScheduler');
}

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  calls.length = 0;
  pushed.length = 0;
  phase = 'active';
  nextResult = {};
  pending = 0;
  settings.clear();
  (globalThis as { __cockpitGlobalStateClients?: unknown }).__cockpitGlobalStateClients = new Set([
    { readyState: 1, send: (d: string) => pushed.push(JSON.parse(d).indicator) },
  ]);
  const m = await load();
  m.resetSyncSchedulerForTests();
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { __cockpitGlobalStateClients?: unknown }).__cockpitGlobalStateClients;
});

const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe('the schedule', () => {
  it('runs shortly after start, then every minute, and 5 s after a turn ends', async () => {
    const m = await load();
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs);
    expect(calls).toHaveLength(1);
    await advance(m.SYNC_TIMING.pollMs);
    expect(calls).toHaveLength(2);
    await advance(20_000);
    runEnded.at(-1)!('s-1');
    await advance(m.SYNC_TIMING.afterTurnMs - 1);
    expect(calls).toHaveLength(2);
    await advance(1);
    expect(calls).toHaveLength(3);
  });

  it('wakes and turn ends right after a pass wait for the 15 s gap (the account API allows 60 calls a minute)', async () => {
    const m = await load();
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs);
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 10; i++) m.wakeSync();
    runEnded.at(-1)!('s-1');
    await advance(m.SYNC_TIMING.minGapMs - 1);
    expect(calls).toHaveLength(1);
    await advance(1);
    expect(calls).toHaveLength(2);
  });

  it('a turn on one device reaches another within 1 min 30 s', async () => {
    const m = await load();
    // Sender: 5 s after the turn, or the 15 s gap at worst. Receiver: one poll later.
    const send = Math.max(m.SYNC_TIMING.afterTurnMs, m.SYNC_TIMING.minGapMs);
    expect(send + m.SYNC_TIMING.pollMs).toBeLessThanOrEqual(90_000 - 10_000);
  });

  it('a 503 with Retry-After 300 waits 300 s, not the usual 30 s', async () => {
    const m = await load();
    nextResult = { error: 'api:disabled', retryAfterMs: 300_000 } as never;
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs);
    expect(calls).toHaveLength(1);
    await advance(299_000);
    expect(calls).toHaveLength(1);
    nextResult = {};
    await advance(1_000);
    expect(calls).toHaveLength(2);
  });

  it('backs off while unreachable (30 s, 60 s, …, at most 15 min); a wake runs at once and resets it', async () => {
    const m = await load();
    nextResult = { error: 'api:network' };
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs);
    expect(calls).toHaveLength(1);
    expect(pushed.at(-1)?.state).toBe('offline');
    await advance(29_999);
    expect(calls).toHaveLength(1); // the minute poll is held back while backing off
    await advance(1);
    expect(calls).toHaveLength(2);
    await advance(60_000);
    expect(calls).toHaveLength(3);
    nextResult = {};
    m.wakeSync();
    await advance(m.SYNC_TIMING.minGapMs);
    expect(calls).toHaveLength(4);
    expect(pushed.at(-1)?.state).toBe('ok');
  });

  it('automatic sync off: no passes by themselves, "Sync now" still runs', async () => {
    const m = await load();
    settings.set(m.SYNC_AUTO_SETTING, 'off');
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs + m.SYNC_TIMING.pollMs * 2);
    expect(calls).toHaveLength(0);
    expect(pushed.at(-1)?.state).toBe('off');
    await m.syncNowFromUser(store);
    expect(calls).toHaveLength(1);
  });

  it('a device not registered runs nothing and shows nothing', async () => {
    const m = await load();
    phase = 'signed-out';
    m.startSyncScheduler(() => store);
    await advance(m.SYNC_TIMING.firstRunMs + m.SYNC_TIMING.pollMs);
    expect(calls).toHaveLength(0);
    expect(m.syncIndicator().state).toBe('hidden');
  });
});

describe('the status line', () => {
  it('says what needs the user, and counts what is waiting', async () => {
    const m = await load();
    m.startSyncScheduler(() => store);
    nextResult = { quotaExceeded: true };
    await m.syncNowFromUser(store);
    expect(m.syncIndicator().state).toBe('quota');
    nextResult = { error: 'auth:relogin' };
    await m.syncNowFromUser(store);
    expect(m.syncIndicator().state).toBe('relogin');
    nextResult = { error: 'api:client_too_old' };
    await m.syncNowFromUser(store);
    expect(m.syncIndicator().state).toBe('update');
    nextResult = {};
    pending = 3;
    await m.syncNowFromUser(store);
    expect(m.syncIndicator()).toEqual({ state: 'pending', count: 3 });
    expect(pushed.some((p) => p.state === 'running')).toBe(true);
  });
});
