/**
 * WHEN A SCHEDULED TASK RUNS (specs/scheduled-tasks.md §2.2–§2.4, §2.7).
 *
 * Pure: every function takes the clock as an argument, so the rules a sleeping
 * laptop exercises (a three-hour jump, an occurrence missed while the app was
 * closed, a monthly cron 30 days out) are testable without a timer.
 *
 * THE SCHEDULER NO LONGER ARMS ONE TIMER PER TASK. Node's timers count
 * monotonic time, which stops while the machine sleeps — a task armed for 9:00
 * at 8:00 with half an hour of sleep in between fired at 9:30. And a delay past
 * 2^31-1 ms (24.8 days) is clamped to 1 ms, so a monthly cron fired at once.
 * One short tick that compares `nextFireTime` with the wall clock has neither
 * problem: after a wake the next tick is at most TICK_MS away.
 */

/** How often the scheduler compares the wall clock with every task. */
export const TICK_MS = 30_000;
/** Past its time by more than this, a run counts as missed (§2.3). */
export const LATE_AFTER_MS = 2 * 60_000;
/** A missed cron run is not caught up when the next occurrence is this close. */
export const CRON_CATCHUP_WINDOW_MS = 60 * 60_000;
/** A run missed by more than this is skipped whatever the task says (§2.3). */
export const MAX_LATE_MS = 7 * 24 * 60 * 60_000;

export type MissedPolicy = 'run-late' | 'skip';

/** The fields the rules read. A structural subset of the shell's ScheduledTask. */
export interface ScheduleShape {
  type: 'once' | 'interval' | 'cron';
  intervalMinutes?: number;
  cron?: string;
  activeFrom?: string;
  activeTo?: string;
  nextFireTime: number;
  paused: boolean;
  completed?: boolean;
  missed?: MissedPolicy;
}

export type DueDecision =
  /** Not yet, or paused / finished. */
  | { kind: 'wait' }
  /** Run now. `lateBy` is 0 for a run on time, else how late it is (ms). */
  | { kind: 'run'; dueAt: number; lateBy: number }
  /** Do not run this occurrence. `next` null = a one-off that is now finished. */
  | { kind: 'skip'; dueAt: number; next: number | null; reason: 'policy' | 'next-soon' | 'too-late' }
  /** An interval task outside its active hours: move on without running. */
  | { kind: 'outside-hours'; next: number };

export type NextCron = (expr: string, after: Date) => number;

/** Is `at` inside an interval task's active hours? Cross-midnight ranges work. */
export function inActiveRange(task: Pick<ScheduleShape, 'type' | 'activeFrom' | 'activeTo'>, at: Date): boolean {
  if (task.type !== 'interval' || !task.activeFrom || !task.activeTo) return true;
  const [fh = 0, fm = 0] = task.activeFrom.split(':').map(Number);
  const [th = 0, tm = 0] = task.activeTo.split(':').map(Number);
  const current = at.getHours() * 60 + at.getMinutes();
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  return from <= to ? current >= from && current <= to : current >= from || current <= to;
}

/** The next occurrence after a run (or a skip) at `now`; null for a one-off. */
export function nextAfter(task: ScheduleShape, now: number, nextCron: NextCron): number | null {
  if (task.type === 'interval' && task.intervalMinutes) return now + task.intervalMinutes * 60_000;
  if (task.type === 'cron' && task.cron) return nextCron(task.cron, new Date(now));
  return null;
}

/**
 * What to do with `task` at `now` (§2.3). Several missed occurrences of a
 * recurring task collapse into this ONE decision: the scheduler never replays
 * a backlog.
 */
export function decideDue(task: ScheduleShape, now: number, nextCron: NextCron): DueDecision {
  if (task.paused || task.completed) return { kind: 'wait' };
  const dueAt = task.nextFireTime;
  if (!Number.isFinite(dueAt) || dueAt > now) return { kind: 'wait' };

  if (task.type === 'interval' && !inActiveRange(task, new Date(now))) {
    return { kind: 'outside-hours', next: nextAfter(task, now, nextCron) ?? now + 60_000 };
  }

  const lateBy = now - dueAt;
  if (lateBy <= LATE_AFTER_MS) return { kind: 'run', dueAt, lateBy: 0 };

  const next = nextAfter(task, now, nextCron);
  if (lateBy > MAX_LATE_MS) return { kind: 'skip', dueAt, next, reason: 'too-late' };
  if ((task.missed ?? 'run-late') === 'skip') return { kind: 'skip', dueAt, next, reason: 'policy' };
  if (task.type === 'cron' && next !== null && next - now <= CRON_CATCHUP_WINDOW_MS) {
    return { kind: 'skip', dueAt, next, reason: 'next-soon' };
  }
  return { kind: 'run', dueAt, lateBy };
}

/**
 * Is any network up (§2.4)? Only a local look at the interfaces: an address
 * that is not loopback and not link-local. Nothing is sent anywhere to find out.
 */
export function hasNetwork(
  ifaces: Record<string, ReadonlyArray<{ address: string; internal: boolean; family: string | number }> | undefined>,
): boolean {
  for (const list of Object.values(ifaces)) {
    for (const i of list ?? []) {
      if (i.internal) continue;
      const a = i.address.toLowerCase();
      if (a.startsWith('169.254.') || a.startsWith('fe80:')) continue;
      return true;
    }
  }
  return false;
}

// ---- cron (minimal: minute hour day-of-month month day-of-week) ----

function parseCronField(field: string, min: number, max: number): number[] {
  const values: number[] = [];
  for (const part of field.split(',')) {
    if (part === '*') {
      for (let i = min; i <= max; i++) values.push(i);
    } else if (part.includes('/')) {
      const [range = '*', stepStr = '1'] = part.split('/');
      // A step below 1 would never advance: read it as 1.
      const step = Math.max(1, parseInt(stepStr, 10) || 1);
      // `a-b/n` steps inside a..b; `a/n` from a to the end; `*/n` over the field.
      const [lo = '*', hi] = range.split('-');
      const start = lo === '*' ? min : parseInt(lo, 10);
      const end = hi !== undefined ? parseInt(hi, 10) : max;
      for (let i = start; i <= end; i += step) values.push(i);
    } else if (part.includes('-')) {
      const [a = min, b = max] = part.split('-').map(Number);
      for (let i = a; i <= b; i++) values.push(i);
    } else {
      values.push(parseInt(part, 10));
    }
  }
  return values;
}

/**
 * Calculate the next fire time for a cron expression.
 */
export function getNextCronTime(cronExpr: string, after: Date = new Date()): number {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return after.getTime() + 60000; // fallback 1 min

  const minutes = parseCronField(parts[0]!, 0, 59);
  const hours = parseCronField(parts[1]!, 0, 23);
  const doms = parseCronField(parts[2]!, 1, 31);
  const months = parseCronField(parts[3]!, 1, 12);
  const dows = parseCronField(parts[4]!, 0, 6); // 0=Sunday

  // Scan minute-by-minute starting from after + 1 min; cap at 366 days
  const candidate = new Date(after);
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);

  const limit = 366 * 24 * 60; // max iterations
  for (let i = 0; i < limit; i++) {
    const m = candidate.getMinutes();
    const h = candidate.getHours();
    const d = candidate.getDate();
    const mo = candidate.getMonth() + 1;
    const dow = candidate.getDay();

    if (
      minutes.includes(m) &&
      hours.includes(h) &&
      doms.includes(d) &&
      months.includes(mo) &&
      dows.includes(dow)
    ) {
      return candidate.getTime();
    }
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  return after.getTime() + 86400000; // fallback 1 day
}

/** What a scheduled turn knows about itself (DispatchParams.scheduled). */
export interface ScheduledRunInfo {
  taskId: string;
  dueAt: number;
  /** 0 = on time. */
  lateBy: number;
  /** The task's stop condition, in the user's words (§2.7). */
  until?: string;
}

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * The system note a scheduled turn carries (§2.3, §2.7). English like every
 * other instruction in the system prompt; the reply follows the user's own
 * message and the voice layer. Undefined when there is nothing to say.
 */
export function scheduledTurnNotice(info: ScheduledRunInfo | undefined, now: number): string | undefined {
  if (!info || typeof info.taskId !== 'string') return undefined;
  const lines: string[] = [];
  if (info.lateBy > 0) {
    const day = new Date(info.dueAt).toDateString() === new Date(now).toDateString() ? '' : ` on ${new Date(info.dueAt).toDateString()}`;
    lines.push(
      `This is a scheduled task that was due at ${clock(info.dueAt)}${day} and is running late, at ${clock(now)}, ` +
        'because the computer was asleep, off, or offline, or naby was closed. Say so in one short line at the start of your report.',
    );
  }
  if (info.until && info.until.trim()) {
    lines.push(
      `This scheduled task stops when this is true: "${info.until.trim()}". Check it as part of the work. ` +
        'If it is true now, call naby_schedule_done and say that the task is finished. If you cannot tell, say what you checked and leave the task running.',
    );
  }
  return lines.length ? lines.join('\n') : undefined;
}
