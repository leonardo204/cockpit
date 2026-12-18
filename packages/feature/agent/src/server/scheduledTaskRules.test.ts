// When a scheduled task runs (specs/scheduled-tasks.md §2.2–§2.4, §2.7).
// Pure rules: the clock is an argument, so sleep, a closed app and a monthly
// cron are just numbers here.

import { describe, it, expect } from 'vitest';
import {
  CRON_CATCHUP_WINDOW_MS,
  LATE_AFTER_MS,
  MAX_LATE_MS,
  decideDue,
  getNextCronTime,
  hasNetwork,
  inActiveRange,
  scheduledTurnNotice,
  type ScheduleShape,
} from './scheduledTaskRules';

const MIN = 60_000;
const HOUR = 60 * MIN;
// A fixed local time: Thursday 2026-12-17 10:00.
const T0 = new Date(2026, 11, 17, 10, 0, 0, 0).getTime();

function task(over: Partial<ScheduleShape> = {}): ScheduleShape {
  return { type: 'once', nextFireTime: T0, paused: false, ...over };
}

describe('decideDue: on time', () => {
  it('waits before its time, and for a paused or finished task', () => {
    expect(decideDue(task(), T0 - 1, getNextCronTime)).toEqual({ kind: 'wait' });
    expect(decideDue(task({ paused: true }), T0 + HOUR, getNextCronTime)).toEqual({ kind: 'wait' });
    expect(decideDue(task({ completed: true }), T0 + HOUR, getNextCronTime)).toEqual({ kind: 'wait' });
  });

  it('runs on time up to two minutes after, and that is not late', () => {
    expect(decideDue(task(), T0, getNextCronTime)).toEqual({ kind: 'run', dueAt: T0, lateBy: 0 });
    expect(decideDue(task(), T0 + LATE_AFTER_MS, getNextCronTime)).toEqual({ kind: 'run', dueAt: T0, lateBy: 0 });
  });
});

describe('decideDue: a run missed while asleep or closed (§2.3)', () => {
  const late = T0 + 3 * HOUR;

  it('a one-off runs once, late, by default', () => {
    expect(decideDue(task(), late, getNextCronTime)).toEqual({ kind: 'run', dueAt: T0, lateBy: 3 * HOUR });
  });

  it("a one-off set to 'skip' is finished without running", () => {
    expect(decideDue(task({ missed: 'skip' }), late, getNextCronTime)).toEqual({ kind: 'skip', dueAt: T0, next: null, reason: 'policy' });
  });

  it('an interval task runs once now, however many runs it missed', () => {
    const d = decideDue(task({ type: 'interval', intervalMinutes: 10 }), late, getNextCronTime);
    expect(d).toEqual({ kind: 'run', dueAt: T0, lateBy: 3 * HOUR });
  });

  it("an interval task set to 'skip' moves to one interval from now", () => {
    const d = decideDue(task({ type: 'interval', intervalMinutes: 10, missed: 'skip' }), late, getNextCronTime);
    expect(d).toEqual({ kind: 'skip', dueAt: T0, next: late + 10 * MIN, reason: 'policy' });
  });

  it('a cron task catches up when its next run is more than an hour away', () => {
    // Daily at 10:00; woke at 13:00 — the next one is tomorrow.
    const d = decideDue(task({ type: 'cron', cron: '0 10 * * *' }), late, getNextCronTime);
    expect(d).toEqual({ kind: 'run', dueAt: T0, lateBy: 3 * HOUR });
  });

  it('a cron task does not catch up when its next run is within the hour', () => {
    // Hourly at :00; due 10:00, woke 12:30 — 13:00 is half an hour away.
    const now = T0 + 2.5 * HOUR;
    const d = decideDue(task({ type: 'cron', cron: '0 * * * *' }), now, getNextCronTime);
    expect(d).toEqual({ kind: 'skip', dueAt: T0, next: T0 + 3 * HOUR, reason: 'next-soon' });
    expect(T0 + 3 * HOUR - now).toBeLessThanOrEqual(CRON_CATCHUP_WINDOW_MS);
  });

  it('a run more than seven days late is skipped whatever the task says', () => {
    const d = decideDue(task(), T0 + MAX_LATE_MS + MIN, getNextCronTime);
    expect(d).toMatchObject({ kind: 'skip', next: null, reason: 'too-late' });
  });
});

describe('active hours (interval tasks)', () => {
  it('outside them the task moves on without running', () => {
    const t = task({ type: 'interval', intervalMinutes: 30, activeFrom: '11:00', activeTo: '18:00' });
    expect(decideDue(t, T0, getNextCronTime)).toEqual({ kind: 'outside-hours', next: T0 + 30 * MIN });
  });

  it('a range across midnight works', () => {
    const t = task({ type: 'interval', activeFrom: '22:00', activeTo: '06:00' });
    expect(inActiveRange(t, new Date(2026, 11, 17, 23, 0))).toBe(true);
    expect(inActiveRange(t, new Date(2026, 11, 17, 5, 59))).toBe(true);
    expect(inActiveRange(t, new Date(2026, 11, 17, 12, 0))).toBe(false);
  });
});

describe('getNextCronTime', () => {
  it('a cron months away is months away — past the 24.8-day limit a timer would have clamped to now', () => {
    const next = getNextCronTime('0 9 1 3 *', new Date(T0));
    expect(next).toBe(new Date(2027, 2, 1, 9, 0).getTime());
    expect(next - T0).toBeGreaterThan(2 ** 31 - 1);
  });

  it('a step inside a range stays inside it', () => {
    // 9-17/4 → 9, 13, 17. From 18:00 the next is 9:00 tomorrow, not 21:00.
    const next = getNextCronTime('0 9-17/4 * * *', new Date(2026, 11, 17, 18, 0));
    expect(next).toBe(new Date(2026, 11, 18, 9, 0).getTime());
  });

  it('a step of 0 does not hang', () => {
    expect(Number.isFinite(getNextCronTime('*/0 * * * *', new Date(T0)))).toBe(true);
  });
});

describe('hasNetwork (§2.4)', () => {
  it('loopback and link-local addresses do not count', () => {
    expect(
      hasNetwork({
        lo0: [{ address: '127.0.0.1', internal: true, family: 'IPv4' }],
        en0: [
          { address: 'fe80::1', internal: false, family: 'IPv6' },
          { address: '169.254.10.2', internal: false, family: 'IPv4' },
        ],
      }),
    ).toBe(false);
  });

  it('any other address does', () => {
    expect(hasNetwork({ en0: [{ address: '192.168.0.12', internal: false, family: 'IPv4' }] })).toBe(true);
  });
});

describe('scheduledTurnNotice', () => {
  it('says nothing for an on-time run with no stop condition', () => {
    expect(scheduledTurnNotice({ taskId: 't', dueAt: T0, lateBy: 0 }, T0)).toBeUndefined();
    expect(scheduledTurnNotice(undefined, T0)).toBeUndefined();
  });

  it('names the due time and now when late, and the stop condition when there is one', () => {
    const n = scheduledTurnNotice({ taskId: 't', dueAt: T0, lateBy: 72 * MIN, until: 'the invoice is paid' }, T0 + 72 * MIN)!;
    expect(n).toContain('due at 10:00');
    expect(n).toContain('at 11:12');
    expect(n).toContain('"the invoice is paid"');
    expect(n).toContain('naby_schedule_done');
  });
});
