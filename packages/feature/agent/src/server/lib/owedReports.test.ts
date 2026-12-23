import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A REPORT THAT FINDS THE SESSION BUSY WAITS FOR THE TURN TO END.
 *
 * Field report 2026-12-23: naby started a background task inside a report turn
 * that then ran 23 minutes. The task finished at minute 7; its report retried on
 * a clock, gave up, and naby ended the long turn saying the task was "still
 * running" while the Background jobs panel (rightly) showed nothing.
 *
 * Pinned here:
 *   1. A busy session queues the report; the turn's END sends it — however long
 *      that turn ran. Nothing is sent while the turn is going.
 *   2. Several reports owed to one session go out as ONE turn, in order, with
 *      the language line once.
 *   3. A turn that takes the free slot first (a message the user queued) keeps
 *      the report queued for that turn's end.
 *   4. The queue survives a restart: it is on disk, and boot sends it.
 */

import { markRunIdle, startRun } from '../sessionRunHub';
import {
  combineReportPrompts,
  configureOwedReports,
  deliverReport,
  FLUSH_GRACE_MS,
  owedReportsFor,
  resetOwedReportsForTest,
  restoreOwedReports,
  type ReportDispatch,
} from './owedReports';

const LANG = 'Write your reply in the language the user has been writing in.';

function recording(answers: Array<{ ok: boolean; status?: number; error?: string }>) {
  const calls: Array<{ sessionId: string; prompt: string; cwd?: string }> = [];
  let i = 0;
  const dispatch: ReportDispatch = async (input) => {
    calls.push(input);
    return answers[Math.min(i++, answers.length - 1)] ?? { ok: true };
  };
  return { dispatch, calls };
}

let dir: string;
let file: string;

beforeEach(() => {
  resetOwedReportsForTest();
  dir = mkdtempSync(join(tmpdir(), 'owed-reports-'));
  file = join(dir, 'reports-owed.json');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  resetOwedReportsForTest();
});

const report = (id: string, sessionId = 's-long') => ({
  id,
  sessionId,
  prompt: `[system] Background task ${id} has ended: done.\n${LANG}`,
  cwd: '/tmp/project',
});

describe('a report that finds the session busy', () => {
  it('waits for the turn to end, however long it runs, then goes out once', async () => {
    const { dispatch, calls } = recording([{ ok: false, status: 409 }, { ok: true }]);
    configureOwedReports({ dispatch, languageLine: LANG, file: () => file, log: () => {} });
    startRun('s-long', '/tmp/project', 'a long turn');

    expect(await deliverReport(report('task-a'))).toBe('queued');
    expect(owedReportsFor('s-long')).toHaveLength(1);

    // Twenty minutes of the turn going on: nothing is sent.
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(calls).toHaveLength(1);

    markRunIdle('s-long');
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ sessionId: 's-long', cwd: '/tmp/project' });
    expect(calls[1].prompt).toContain('task-a');
    expect(owedReportsFor('s-long')).toHaveLength(0);
  });

  it('sends several owed reports as one turn, in order, with the language line once', async () => {
    const { dispatch, calls } = recording([{ ok: false, status: 409 }, { ok: true }]);
    configureOwedReports({ dispatch, languageLine: LANG, file: () => file, log: () => {} });
    startRun('s-long', '/tmp/project', 'a long turn');

    await deliverReport(report('task-a'));
    // The second does not even try: something is already waiting ahead of it.
    expect(await deliverReport(report('task-b'))).toBe('queued');
    expect(calls).toHaveLength(1);

    markRunIdle('s-long');
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    expect(calls).toHaveLength(2);
    const p = calls[1].prompt;
    expect(p.indexOf('task-a')).toBeGreaterThanOrEqual(0);
    expect(p.indexOf('task-a')).toBeLessThan(p.indexOf('task-b'));
    expect(p.split(LANG)).toHaveLength(2);
    // The transcript recognises a report by its opening line.
    expect(p.startsWith('[system] Background task task-a')).toBe(true);
  });

  it('lets a turn that took the free slot go first, and reports at its end', async () => {
    const { dispatch, calls } = recording([{ ok: false, status: 409 }, { ok: false, status: 409 }, { ok: true }]);
    configureOwedReports({ dispatch, languageLine: LANG, file: () => file, log: () => {} });
    startRun('s-long', '/tmp/project', 'a long turn');
    await deliverReport(report('task-a'));

    markRunIdle('s-long');
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    // Refused again (the user's queued message won the race): still owed.
    expect(calls).toHaveLength(2);
    expect(owedReportsFor('s-long')).toHaveLength(1);

    startRun('s-long', '/tmp/project', 'the user’s queued message');
    markRunIdle('s-long');
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    expect(calls).toHaveLength(3);
    expect(owedReportsFor('s-long')).toHaveLength(0);
  });

  it('does not touch a session that is still busy when another one ends', async () => {
    const { dispatch, calls } = recording([{ ok: false, status: 409 }, { ok: true }]);
    configureOwedReports({ dispatch, languageLine: LANG, file: () => file, log: () => {} });
    startRun('s-long', '/tmp/project', 'a long turn');
    startRun('s-other', '/tmp/project', 'another session');
    await deliverReport(report('task-a'));

    markRunIdle('s-other');
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    expect(calls).toHaveLength(1);
    expect(owedReportsFor('s-long')).toHaveLength(1);
    markRunIdle('s-long');
  });

  it('starts at once when the session is free', async () => {
    const { dispatch, calls } = recording([{ ok: true }]);
    configureOwedReports({ dispatch, languageLine: LANG, file: () => file, log: () => {} });
    expect(await deliverReport(report('task-a', 's-free'))).toBe('started');
    expect(calls).toHaveLength(1);
    expect(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []).toEqual([]);
  });
});

describe('the queue survives a restart', () => {
  it('is written to disk while owed, and boot sends it', async () => {
    const first = recording([{ ok: false, status: 409 }]);
    configureOwedReports({ dispatch: first.dispatch, languageLine: LANG, file: () => file, log: () => {} });
    startRun('s-long', '/tmp/project', 'a long turn');
    await deliverReport(report('task-a'));
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0]).toMatchObject({ id: 'task-a', sessionId: 's-long' });
    markRunIdle('s-long');

    // The app quits before the turn's end is acted on, and starts again.
    resetOwedReportsForTest();
    writeFileSync(file, JSON.stringify(onDisk));
    const second = recording([{ ok: true }]);
    configureOwedReports({ dispatch: second.dispatch, languageLine: LANG, file: () => file, log: () => {} });
    expect(restoreOwedReports()).toBe(1);
    await vi.advanceTimersByTimeAsync(FLUSH_GRACE_MS + 10);
    expect(second.calls).toHaveLength(1);
    expect(second.calls[0].prompt).toContain('task-a');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([]);
  });

  it('reads a damaged file as nothing owed', () => {
    writeFileSync(file, '{not json');
    configureOwedReports({ dispatch: async () => ({ ok: true }), languageLine: LANG, file: () => file, log: () => {} });
    expect(restoreOwedReports()).toBe(0);
  });
});

describe('combineReportPrompts', () => {
  it('leaves a single report exactly as written', () => {
    const p = report('task-a').prompt;
    expect(combineReportPrompts([p], LANG)).toBe(p);
  });
});

describe('every report path uses the queue, not a retry clock', () => {
  const read = (f: string) => readFileSync(join(__dirname, f), 'utf8');
  it.each(['backgroundJobReport.ts', 'backgroundTask.ts', 'independentCheck.ts', 'reviewLoopRun.ts'])(
    '%s',
    (f) => {
      const src = read(f);
      expect(src).toContain('deliverReport');
      expect(src).not.toMatch(/REPORT_MAX_ATTEMPTS|MAX_DISPATCH_ATTEMPTS|REPORT_RETRY_MS|DISPATCH_RETRY_MS/);
    },
  );
  it('boot restores what a previous run still owed', () => {
    expect(read('bootReconcileBoot.ts')).toMatch(/restoreOwedReports\(\)/);
  });
});
