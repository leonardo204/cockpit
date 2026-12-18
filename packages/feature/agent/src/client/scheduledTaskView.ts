/**
 * How a scheduled task reads on screen — shared by the sidebar popover and
 * Settings › Scheduled tasks (specs/scheduled-tasks.md §7).
 *
 * Pure: the translator, the clock and the locale are passed in. The popover
 * used to format dates with a hard-coded Chinese locale (cockpit's origin), so a
 * Korean screen read "12月21日 09:00".
 */
import type { ScheduledTask } from './useScheduledTasks';

type T = (key: string, opts?: Record<string, unknown>) => string;

export type ScheduledTaskStatus = 'unread' | 'completed' | 'paused' | 'error' | 'active';

export function taskStatus(task: Partial<Pick<ScheduledTask, 'unread' | 'completed' | 'paused' | 'lastResult'>>): ScheduledTaskStatus {
  if (task.unread) return 'unread';
  if (task.completed) return 'completed';
  if (task.paused) return 'paused';
  if (task.lastResult === 'error') return 'error';
  return 'active';
}

export const STATUS_DOT: Record<ScheduledTaskStatus, string> = {
  unread: 'bg-destructive',
  completed: 'bg-muted-foreground',
  paused: 'bg-warning',
  error: 'bg-destructive',
  active: 'bg-success',
};

/** A date and time in the screen's language. */
export function formatWhen(ts: number, locale?: string): string {
  return new Date(ts).toLocaleString(locale, { month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The short form for one line: "12월 21일 18:29". */
export function formatWhenShort(ts: number, locale?: string): string {
  return new Date(ts).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

/** "in 5 min" up to a day ahead, then the short date. */
export function formatNextFire(ts: number, t: T, now: number = Date.now(), locale?: string): string {
  if (!ts) return '-';
  const diff = ts - now;
  if (diff <= 0) return t('scheduledTasks.aboutToTrigger');
  if (diff < 60_000) return t('scheduledTasks.secondsLater', { count: Math.ceil(diff / 1000) });
  if (diff < 3_600_000) return t('scheduledTasks.minutesLater', { count: Math.ceil(diff / 60_000) });
  if (diff < 86_400_000) {
    const h = Math.floor(diff / 3_600_000);
    const m = Math.ceil((diff % 3_600_000) / 60_000);
    return m > 0 ? t('scheduledTasks.hoursMinutesLater', { h, m }) : t('scheduledTasks.hoursLater', { h });
  }
  return formatWhenShort(ts, locale);
}

const pad = (n: number): string => String(n).padStart(2, '0');

function weekdayName(dow: number, locale?: string): string {
  // 2024-01-07 was a Sunday; cron's 0 and 7 are both Sunday.
  return new Date(2024, 0, 7 + (dow % 7)).toLocaleDateString(locale, { weekday: 'short' });
}

/** Expand "1-5", "1,3,5", "1-3,5" into day numbers; undefined when not a plain list. */
function days(field: string): number[] | undefined {
  const out: number[] = [];
  for (const part of field.split(',')) {
    const m = /^(\d)(?:-(\d))?$/.exec(part);
    if (!m) return undefined;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a > 7 || b > 7 || b < a) return undefined;
    for (let d = a; d <= b; d++) out.push(d % 7);
  }
  return [...new Set(out)].sort((x, y) => x - y);
}

/**
 * The common cron shapes in words ("평일 09:00", "매주 월·수 08:30", "매월 1일
 * 09:00"). Anything else — steps, ranges of hours, specific months — returns
 * undefined and the caller shows the expression itself.
 */
export function describeCron(cron: string, t: T, locale?: string): string | undefined {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5) return undefined;
  const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour) || mon !== '*') return undefined;
  const mi = Number(min);
  const h = Number(hour);
  if (mi > 59 || h > 23) return undefined;
  const time = `${pad(h)}:${pad(mi)}`;
  if (dom === '*' && dow === '*') return t('scheduledTasks.cronDaily', { time });
  if (dom === '*') {
    const list = days(dow);
    if (!list || list.length === 0) return undefined;
    if (list.length === 7) return t('scheduledTasks.cronDaily', { time });
    if (list.join(',') === '1,2,3,4,5') return t('scheduledTasks.cronWeekdays', { time });
    if (list.join(',') === '0,6') return t('scheduledTasks.cronWeekends', { time });
    return t('scheduledTasks.cronWeekly', { days: list.map((d) => weekdayName(d, locale)).join('·'), time });
  }
  if (dow === '*' && /^\d{1,2}$/.test(dom) && Number(dom) >= 1 && Number(dom) <= 31) {
    return t('scheduledTasks.cronMonthly', { day: Number(dom), time });
  }
  return undefined;
}

/** The schedule in words; a cron that has no words stays as written. */
export function formatSchedule(
  task: Pick<ScheduledTask, 'type' | 'delayMinutes' | 'intervalMinutes' | 'activeFrom' | 'activeTo' | 'cron'>,
  t: T,
  locale?: string,
): string {
  if (task.type === 'once') return t('scheduledTasks.onceType', { minutes: task.delayMinutes });
  if (task.type === 'interval') {
    const base = t('scheduledTasks.everyNMinutes', { minutes: task.intervalMinutes });
    return task.activeFrom && task.activeTo ? `${base} (${task.activeFrom}-${task.activeTo})` : base;
  }
  if (task.type === 'cron') return (task.cron && describeCron(task.cron, t, locale)) || task.cron || 'cron';
  return task.type;
}

/** The Settings anchor for one task (settingsFocus). */
export const SCHEDULED_TASK_ANCHOR_PREFIX = 'scheduled-task:';
export const scheduledTaskAnchor = (id: string): string => `${SCHEDULED_TASK_ANCHOR_PREFIX}${id}`;
/** The Settings section that manages scheduled tasks. */
export const SCHEDULED_TASKS_SETTINGS_SECTION = 'scheduled';
