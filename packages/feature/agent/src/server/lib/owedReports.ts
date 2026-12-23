// packages/feature/agent/src/server/lib/owedReports.ts
//
// A REPORT THAT FINDS THE SESSION BUSY WAITS FOR THE TURN TO END.
//
// Both kinds of background work — a job (`backgroundJobReport.ts`) and a task
// (`backgroundTask.ts`) — end by starting a report turn in the session that
// started them. The session allows one run at a time, so a report that lands
// mid-turn is refused with 409.
//
// THE FIELD REPORT (2026-12-23). Both used to retry on a timer and then give up:
// jobs after 5 × 30s, tasks after 20 × 30s. A report turn that started a task
// and then worked on itself for 23 minutes outlived both budgets; the task
// finished at minute 7, its report was dropped, and naby closed the long turn
// saying the task was "still running" — which the Background jobs panel, rightly
// empty, contradicted. The budgets assumed a busy session meant a person typing.
// Today it as often means naby itself, working for a long time.
//
// SO THE WAIT IS AN EVENT, NOT A CLOCK. A refused report is put in a per-session
// queue, and the queue is flushed when a turn ends (`onRunEnded`). No timer runs
// while nothing is owed, and none runs while a turn is going — the one timer is
// a short one-shot after a turn ends (`FLUSH_GRACE_MS`), so a message the user
// queued in the composer (chat-message-queue: sent one tick after run-ended)
// takes the free turn first. When it does, the flush is refused again and waits
// for that turn's end.
//
// SEVERAL REPORTS OWED TO ONE SESSION GO OUT AS ONE TURN, in the order they
// ended, with one language line at the end (the engine swaps the first one it
// finds for the named one).
//
// THE QUEUE IS ON DISK (`<naby home>/reports-owed.json`). An app quit while a
// report waits would otherwise lose it, and the next conversation would again
// believe the work is still running. Boot flushes it (`runBootReconcile`).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { logActivity, nabyHomeDir } from '../../../../../../../dist/naby-runtime.mjs';
import { isRunActive, isRunPending, onRunEnded, releaseRun, reserveRun } from '../sessionRunHub';

/** Start a report turn. 409 means the session is busy. */
export type ReportDispatch = (input: {
  sessionId: string;
  prompt: string;
  cwd?: string;
}) => Promise<{ ok: boolean; error?: string; status?: number }>;

export interface OwedReport {
  /** The job or task id, for the log. */
  id: string;
  sessionId: string;
  prompt: string;
  cwd?: string;
  queuedAt: number;
}

/** How long after a turn ends the queue waits before it takes the session, so a
 *  message the user queued in the composer goes first. */
export const FLUSH_GRACE_MS = 3_000;

/** The line every report ends with (`REPORT_LANGUAGE_LINE`); passed in, not
 *  imported, so this module has no cycle with `backgroundJobReport`. */
export interface OwedReportsDeps {
  dispatch: ReportDispatch;
  languageLine: string;
  /** Overridable for tests. Defaults to `<naby home>/reports-owed.json`. */
  file?: () => string;
  log?: (msg: string) => void;
}

const g = globalThis as {
  __nabyOwedReports?: Map<string, OwedReport[]>;
  __nabyOwedReportsDeps?: OwedReportsDeps;
  __nabyOwedReportsUnsub?: () => void;
  __nabyOwedReportsFlushTimer?: ReturnType<typeof setTimeout>;
};

/** Per session, in the order the work ended. On globalThis like the run
 *  registry: the engine and the routes may be bundled apart. */
const owed: Map<string, OwedReport[]> = g.__nabyOwedReports ?? (g.__nabyOwedReports = new Map());

function defaultFile(): string {
  return join(nabyHomeDir(), 'reports-owed.json');
}

function log(msg: string): void {
  (g.__nabyOwedReportsDeps?.log ?? ((m: string) => console.log(m)))(msg);
}

function save(): void {
  const deps = g.__nabyOwedReportsDeps;
  const file = (deps?.file ?? defaultFile)();
  try {
    const all = [...owed.values()].flat();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, file);
  } catch (e) {
    log(`[reports] could not save the owed reports: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Read what a previous run of the app left owed. Unreadable means nothing owed. */
function load(file: string): OwedReport[] {
  try {
    if (!existsSync(file)) return [];
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (r): r is OwedReport =>
        !!r && typeof r === 'object' && typeof r.sessionId === 'string' && typeof r.prompt === 'string' && typeof r.id === 'string',
    );
  } catch {
    return [];
  }
}

/** Install the dispatch and subscribe to turn ends. Idempotent; a second call
 *  replaces the deps (tests) but never subscribes twice. */
export function configureOwedReports(deps: OwedReportsDeps): void {
  g.__nabyOwedReportsDeps = deps;
  if (!g.__nabyOwedReportsUnsub) {
    g.__nabyOwedReportsUnsub = onRunEnded(() => scheduleFlush());
  }
}

/** Tests only: forget everything, including the subscription. */
export function resetOwedReportsForTest(): void {
  owed.clear();
  g.__nabyOwedReportsUnsub?.();
  g.__nabyOwedReportsUnsub = undefined;
  g.__nabyOwedReportsDeps = undefined;
  if (g.__nabyOwedReportsFlushTimer) clearTimeout(g.__nabyOwedReportsFlushTimer);
  g.__nabyOwedReportsFlushTimer = undefined;
}

/** What is owed to one session right now (tests, and the log). */
export function owedReportsFor(sessionId: string): readonly OwedReport[] {
  return owed.get(sessionId) ?? [];
}

function enqueue(r: OwedReport): void {
  const list = owed.get(r.sessionId) ?? [];
  list.push(r);
  owed.set(r.sessionId, list);
  save();
}

/** One-shot, coalesced: several turns ending together schedule one flush. */
function scheduleFlush(): void {
  if (owed.size === 0) return;
  if (g.__nabyOwedReportsFlushTimer) return;
  const t = setTimeout(() => {
    g.__nabyOwedReportsFlushTimer = undefined;
    void flushOwedReports();
  }, FLUSH_GRACE_MS);
  (t as unknown as { unref?: () => void }).unref?.();
  g.__nabyOwedReportsFlushTimer = t;
}

/**
 * The prompt for one or more reports owed to the same session: each report as
 * it was written, in order, with the language line once at the end.
 */
export function combineReportPrompts(prompts: readonly string[], languageLine: string): string {
  if (prompts.length === 1) return prompts[0] ?? '';
  const bodies = prompts.map((p) => p.split(languageLine).join('').trimEnd());
  return [
    ...bodies.flatMap((b, i) => (i === 0 ? [b] : ['', b])),
    '',
    `These ${prompts.length} reports arrived while the session was busy; cover all of them in one reply.`,
    languageLine,
  ].join('\n');
}

/**
 * Deliver one report now, or queue it for the end of the turn that is in the
 * way. Never throws.
 *
 * It does NOT own the run reservation — the callers reserve synchronously before
 * their first await, and release on any path that starts no turn.
 */
export async function deliverReport(
  report: Omit<OwedReport, 'queuedAt'>,
): Promise<'started' | 'queued' | 'refused'> {
  const deps = g.__nabyOwedReportsDeps;
  if (!deps) {
    log(`[reports] no dispatch configured; report for ${report.id} not sent`);
    return 'refused';
  }
  // Something is already waiting for this session: take a place behind it, so
  // reports keep the order the work ended in.
  if (owed.get(report.sessionId)?.length) {
    enqueue({ ...report, queuedAt: Date.now() });
    scheduleFlushIfIdle(report.sessionId);
    return 'queued';
  }
  try {
    const outcome = await deps.dispatch({
      sessionId: report.sessionId,
      prompt: report.prompt,
      ...(report.cwd ? { cwd: report.cwd } : {}),
    });
    if (outcome.ok) return 'started';
    if (outcome.status === 409) {
      enqueue({ ...report, queuedAt: Date.now() });
      log(`[reports] session ${report.sessionId} is busy; ${report.id} will report when its turn ends`);
      logActivity('background_task', { sessionId: report.sessionId, taskId: report.id, event: 'report_queued' });
      // The turn in the way may have ended between the refusal and now.
      scheduleFlushIfIdle(report.sessionId);
      return 'queued';
    }
    log(`[reports] report for ${report.id} refused: ${outcome.error ?? 'refused'}${outcome.status ? ` (${outcome.status})` : ''}`);
    return 'refused';
  } catch (e) {
    log(`[reports] report for ${report.id} threw: ${e instanceof Error ? e.message : String(e)}`);
    return 'refused';
  }
}

function scheduleFlushIfIdle(sessionId: string): void {
  if (!isRunActive(sessionId)) scheduleFlush();
}

/**
 * Send what is owed to every session that is free. A session still busy keeps
 * its queue for its own turn's end. Exported for boot and the tests.
 */
export async function flushOwedReports(): Promise<void> {
  const deps = g.__nabyOwedReportsDeps;
  if (!deps) return;
  for (const sessionId of [...owed.keys()]) {
    if (isRunActive(sessionId) || isRunPending(sessionId)) continue;
    const list = owed.get(sessionId) ?? [];
    if (list.length === 0) {
      owed.delete(sessionId);
      continue;
    }
    // Taken out before the await, so a turn ending meanwhile cannot send them twice.
    owed.delete(sessionId);
    save();
    const prompt = combineReportPrompts(list.map((r) => r.prompt), deps.languageLine);
    const cwd = list.find((r) => r.cwd)?.cwd;
    reserveRun(sessionId);
    let outcome: { ok: boolean; error?: string; status?: number };
    try {
      outcome = await deps.dispatch({ sessionId, prompt, ...(cwd ? { cwd } : {}) });
    } catch (e) {
      outcome = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (outcome.ok) {
      log(`[reports] delivered ${list.length} owed report(s) into session ${sessionId}`);
      logActivity('background_task', {
        sessionId,
        taskId: list.map((r) => r.id).join(','),
        event: 'report_delivered',
        waitedMs: Date.now() - (list[0]?.queuedAt ?? Date.now()),
      });
      continue;
    }
    releaseRun(sessionId);
    if (outcome.status === 409) {
      // Someone took the turn first (a queued user message). Back to the front;
      // that turn's end flushes again.
      owed.set(sessionId, [...list, ...(owed.get(sessionId) ?? [])]);
      save();
      continue;
    }
    log(`[reports] dropping ${list.length} owed report(s) for session ${sessionId}: ${outcome.error ?? 'refused'}`);
    logActivity('background_task', {
      sessionId,
      taskId: list.map((r) => r.id).join(','),
      event: 'report_dropped',
      error: outcome.error ?? 'refused',
    });
  }
}

/**
 * Boot: take back what the last run of the app still owed, and send it. The
 * sessions are all idle at boot, so this goes out at once.
 */
export function restoreOwedReports(): number {
  const deps = g.__nabyOwedReportsDeps;
  const file = (deps?.file ?? defaultFile)();
  const saved = load(file);
  for (const r of saved) {
    const list = owed.get(r.sessionId) ?? [];
    if (!list.some((x) => x.id === r.id)) list.push(r);
    owed.set(r.sessionId, list);
  }
  if (saved.length) scheduleFlush();
  return saved.length;
}
