/**
 * AUTOMATIC DEVICE SYNC (plan-naby 2.4; skill-hub-sync §5.3, §6).
 *
 * WHEN A PASS RUNS
 *   * a few seconds after the app starts (never holding the start up);
 *   * 5 s after a turn ends, so the other device sees it within the minute;
 *   * every minute while the app runs (a pass with nothing to do costs one
 *     small request and a fingerprint per conversation);
 *   * right away on wake: the computer resumed, the network came back, or a
 *     conversation was opened;
 *   * "Sync now" in Settings, always — even with automatic sync off.
 * Only one pass runs at a time (`syncRunNow` joins a running one).
 *
 * WHEN IT FAILS: unreachable (off the company network, Skill Hub down) backs
 * off — 30 s, then doubling, at most 15 min — until a pass works or a wake
 * comes. Sign-in, approval, quota and version problems stop the automatic
 * passes and say so in the status line; they need the user.
 *
 * THE STATUS LINE: one indicator under the sidebar, pushed to every window on
 * /ws/global-state as `sync-status` whenever it changes, and read once on load
 * through /api/sync.
 */
import type { Store } from '../../../../../../../dist/naby-runtime.mjs';
import { onRunEnded } from '../sessionRunHub';
import { syncMirrorRegistration, syncPendingCount, syncRunNow, syncStatus, type SyncRunSummary } from './syncService';

export const SYNC_AUTO_SETTING = 'sync.auto';

export const SYNC_TIMING = {
  /** Wakes and turn ends closer than this share one pass: the account API
   *  allows 60 calls a minute, and every pass makes one. */
  minGapMs: 15_000,
  firstRunMs: 4_000,
  afterTurnMs: 5_000,
  pollMs: 60_000,
  backoffStartMs: 30_000,
  backoffMaxMs: 15 * 60_000,
} as const;

export type SyncIndicator =
  | { state: 'hidden' }
  | { state: 'ok'; at: number }
  | { state: 'running'; done?: number; total?: number }
  | { state: 'pending'; count: number }
  | { state: 'offline' }
  | { state: 'relogin' }
  | { state: 'approval' }
  | { state: 'quota' }
  | { state: 'update' }
  | { state: 'off'; at?: number }
  /** Conversations are in step; some git projects' code is not (plan-naby 2.3b). */
  | { state: 'code'; at: number; unsynced: number; blocked: number; failed: number; cloning: number };

type Sched = {
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
  poll?: ReturnType<typeof setInterval>;
  backoffMs: number;
  stopped: boolean;
  indicator: SyncIndicator;
  lastOkAt?: number;
  lastStartAt?: number;
  getStore?: () => Store;
};
const g = globalThis as { __nabySyncScheduler?: Sched };
const sched: Sched = (g.__nabySyncScheduler ??= { started: false, backoffMs: 0, stopped: false, indicator: { state: 'hidden' } });

function broadcast(indicator: SyncIndicator): void {
  const clients = (globalThis as unknown as { __cockpitGlobalStateClients?: Set<{ readyState: number; send(d: string): void }> })
    .__cockpitGlobalStateClients;
  if (!clients) return;
  const data = JSON.stringify({ type: 'sync-status', indicator });
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    try {
      ws.send(data);
    } catch {
      /* one dead window does not stop the others */
    }
  }
}

function setIndicator(next: SyncIndicator): void {
  if (JSON.stringify(next) === JSON.stringify(sched.indicator)) return;
  sched.indicator = next;
  broadcast(next);
}

export function syncIndicator(): SyncIndicator {
  return sched.indicator;
}

/** Automatic sync is on for this device unless the user turned it off. */
export function syncAutoOn(store: Store): boolean {
  return store.getSetting(SYNC_AUTO_SETTING) !== 'off';
}

function schedule(ms: number): void {
  // Not sooner than minGapMs after the last automatic pass started.
  const since = sched.lastStartAt ? Date.now() - sched.lastStartAt : Infinity;
  const wait = Math.max(ms, SYNC_TIMING.minGapMs - since);
  if (sched.timer) clearTimeout(sched.timer);
  sched.timer = setTimeout(() => void runPass('timer'), Math.max(0, wait));
  sched.timer.unref?.();
}

/** The code half of the last pass (plan-naby 2.3b), or undefined when all is in step. */
export function codeCounts(last?: SyncRunSummary): { unsynced: number; blocked: number; failed: number; cloning: number } | undefined {
  if (!last || last.error) return undefined;
  const code = last.code ?? [];
  const c = {
    unsynced: code.filter((x) => x.dirty > 0 || x.ahead > 0).length,
    blocked: code.filter((x) => x.behind > 0 && (x.blocked === 'dirty' || x.blocked === 'diverged')).length,
    failed: last.cloneFailed?.length ?? 0,
    cloning: last.cloning?.length ?? 0,
  };
  return c.unsynced + c.blocked + c.failed + c.cloning > 0 ? c : undefined;
}

/** What the indicator says when no pass is running. */
async function settleIndicator(store: Store, last?: SyncRunSummary): Promise<void> {
  const st = await syncStatus(store, false);
  if (st.phase === 'off' || st.phase === 'unavailable' || st.phase === 'signed-out' || st.phase === 'no-account') return setIndicator({ state: 'hidden' });
  if (st.phase === 'relogin') return setIndicator({ state: 'relogin' });
  if (st.phase === 'pending' || st.phase === 'unregistered' || st.phase === 'revoked') return setIndicator({ state: 'approval' });
  if (st.phase === 'unreachable') return setIndicator({ state: 'offline' });
  if (st.phase !== 'active' && st.phase !== 'recovery-code') return setIndicator({ state: 'hidden' });
  if (last?.error) {
    const e = last.error;
    if (e === 'auth:relogin') return setIndicator({ state: 'relogin' });
    if (e === 'api:client_too_old') return setIndicator({ state: 'update' });
    if (e === 'api:device_unregistered' || e === 'api:device_pending' || e === 'api:device_revoked') return setIndicator({ state: 'approval' });
    return setIndicator({ state: 'offline' });
  }
  if (last?.quotaExceeded) return setIndicator({ state: 'quota' });
  if (!syncAutoOn(store)) return setIndicator({ state: 'off', ...(sched.lastOkAt ? { at: sched.lastOkAt } : {}) });
  const pending = await syncPendingCount(store).catch(() => 0);
  if (pending > 0) return setIndicator({ state: 'pending', count: pending });
  const code = codeCounts(last);
  if (sched.lastOkAt && code) return setIndicator({ state: 'code', at: sched.lastOkAt, ...code });
  if (sched.lastOkAt) return setIndicator({ state: 'ok', at: sched.lastOkAt });
  return setIndicator({ state: 'hidden' });
}

/** Errors that a retry can fix by itself; the rest wait for the user. */
const RETRYABLE = (e: string) => e.startsWith('api:network') || e === 'auth:network' || e === 'api:rate_limited' || e === 'api:disabled' || e === 'failed' || e.startsWith('api:unknown');

async function runPass(reason: 'timer' | 'poll' | 'turn' | 'wake' | 'manual'): Promise<SyncRunSummary | undefined> {
  const store = sched.getStore?.();
  if (!store) return undefined;
  await syncMirrorRegistration(store).catch(() => undefined);
  const st = await syncStatus(store, false).catch(() => undefined);
  if (st?.phase !== 'active') {
    await settleIndicator(store);
    return undefined;
  }
  if (reason !== 'manual' && !syncAutoOn(store)) {
    await settleIndicator(store);
    return undefined;
  }
  setIndicator({ state: 'running' });
  sched.lastStartAt = Date.now();
  const summary = await syncRunNow(store, (done, total) => setIndicator({ state: 'running', done, total }));
  if (!summary.error) {
    sched.lastOkAt = summary.at;
    sched.backoffMs = 0;
  } else if (RETRYABLE(summary.error)) {
    sched.backoffMs = sched.backoffMs ? Math.min(sched.backoffMs * 2, SYNC_TIMING.backoffMaxMs) : SYNC_TIMING.backoffStartMs;
    // The server's Retry-After (503 disabled: storage full, 300 s; 429) is a
    // floor: never ask again sooner than it said.
    if (summary.retryAfterMs) sched.backoffMs = Math.min(Math.max(sched.backoffMs, summary.retryAfterMs), SYNC_TIMING.backoffMaxMs);
    schedule(sched.backoffMs);
  }
  await settleIndicator(store, summary);
  return summary;
}

/** Start the automatic passes. Idempotent; never blocks; never throws. */
export function startSyncScheduler(getStore: () => Store): void {
  sched.getStore = getStore;
  if (sched.started) return;
  sched.started = true;
  schedule(SYNC_TIMING.firstRunMs);
  sched.poll = setInterval(() => {
    // While backing off, the backoff timer decides; polling would defeat it.
    if (sched.backoffMs === 0) void runPass('poll');
  }, SYNC_TIMING.pollMs);
  sched.poll.unref?.();
  onRunEnded(() => {
    if (sched.backoffMs === 0) schedule(SYNC_TIMING.afterTurnMs);
  });
  // The main process calls this on resume and unlock; the screens on 'online'.
  (globalThis as { __nabySyncWake?: () => void }).__nabySyncWake = () => wakeSync();
}

/** Run soon, now: a wake resets the backoff (the network may be back). */
export function wakeSync(): void {
  sched.backoffMs = 0;
  schedule(250);
}

/** "Sync now": always runs, even with automatic sync off. */
export function syncNowFromUser(store: Store): Promise<SyncRunSummary | undefined> {
  sched.getStore ??= () => store;
  sched.backoffMs = 0;
  return runPass('manual');
}

/** Re-read the status line (after a setting or the account changed). */
export async function refreshSyncIndicator(fallback?: Store): Promise<void> {
  if (fallback) sched.getStore ??= () => fallback;
  const store = sched.getStore?.();
  if (store) await settleIndicator(store);
}

/** For tests: forget the schedule. */
export function resetSyncSchedulerForTests(): void {
  if (sched.timer) clearTimeout(sched.timer);
  if (sched.poll) clearInterval(sched.poll);
  Object.assign(sched, {
    started: false,
    timer: undefined,
    poll: undefined,
    backoffMs: 0,
    stopped: false,
    indicator: { state: 'hidden' },
    lastOkAt: undefined,
    lastStartAt: undefined,
  });
}
