/**
 * What the usage page draws, from `/api/naby/stats` (server/api/nabyStats.ts).
 * Pure, so the date arithmetic — gaps, weeks, months, local days — is tested
 * without a canvas.
 */

export interface ModelStats {
  id: string;
  turns: number;
  freshInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  meteredUsd: number;
}

export interface DayStats {
  date: string;
  turns: number;
  sessions: number;
  models: Record<string, { tokens: number; costUsd: number }>;
}

export interface UsageStats {
  totals: {
    sessions: number;
    turns: number;
    firstAt?: number;
    equivalentUsd: number;
    meteredUsd: number;
    last30Usd: number;
    subscriptionTurns: number;
    unpricedTurns: number;
  };
  models: ModelStats[];
  days: DayStats[];
  hourCounts: Record<string, number>;
  pricesAsOf: string;
}

export type TimeRange = 'day' | 'week' | 'month';

/** One bar: a day, a week (from Monday) or a month. */
export interface Bucket {
  key: string;
  label: string;
  turns: number;
  models: Record<string, { tokens: number; costUsd: number }>;
}

/** How many days the day view shows. */
export const DAY_VIEW_DAYS = 90;

function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseYmd(s: string): Date {
  const [y = 1970, m = 1, d = 1] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function mondayOf(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() - ((out.getDay() + 6) % 7));
  return out;
}

function add(into: Bucket, day: DayStats): void {
  into.turns += day.turns;
  for (const [id, v] of Object.entries(day.models)) {
    const m = into.models[id] ?? (into.models[id] = { tokens: 0, costUsd: 0 });
    m.tokens += v.tokens;
    m.costUsd += v.costUsd;
  }
}

/**
 * The bars for a range, with NO GAPS: a day, week or month nobody worked is a
 * zero bar, so the axis reads as time. The day view shows the last 90 days;
 * week and month run from the first recorded one to now.
 */
export function buckets(days: readonly DayStats[], range: TimeRange, now: Date): Bucket[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const byKey = new Map<string, Bucket>();
  const keyed: Bucket[] = [];
  const push = (key: string, label: string) => {
    const b: Bucket = { key, label, turns: 0, models: {} };
    byKey.set(key, b);
    keyed.push(b);
  };

  if (range === 'day') {
    for (let i = DAY_VIEW_DAYS - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const k = ymd(d);
      push(k, k.slice(5));
    }
    for (const day of days) {
      const b = byKey.get(day.date);
      if (b) add(b, day);
    }
    return keyed;
  }

  const first = days.length ? parseYmd(days[0]!.date) : today;
  if (range === 'week') {
    for (let d = mondayOf(first); d <= today; d.setDate(d.getDate() + 7)) {
      const k = ymd(d);
      push(k, k.slice(5));
    }
    for (const day of days) {
      const b = byKey.get(ymd(mondayOf(parseYmd(day.date))));
      if (b) add(b, day);
    }
    return keyed;
  }

  for (let d = new Date(first.getFullYear(), first.getMonth(), 1); d <= today; d.setMonth(d.getMonth() + 1)) {
    const k = ymd(d).slice(0, 7);
    push(k, k);
  }
  for (const day of days) {
    const b = byKey.get(day.date.slice(0, 7));
    if (b) add(b, day);
  }
  return keyed;
}

/** `claude-opus-5-5` → "Opus 5.5". Anything else is shown as recorded. */
export function modelLabel(id: string): string {
  const m = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d+))?$/.exec(id);
  if (!m) return id;
  return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

/** Distinct colours, given in the order the models are ranked. */
const PALETTE = ['#dc2626', '#7c3aed', '#2563eb', '#ea580c', '#16a34a', '#0891b2', '#db2777', '#ca8a04', '#4f46e5', '#65a30d'];
const OTHER = '#94a3b8';

/** A colour per model: the ranked ones each get their own; the rest share grey. */
export function modelColors(ids: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  ids.forEach((id, i) => {
    out[id] = PALETTE[i] ?? OTHER;
  });
  return out;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function fmtUsd(n: number): string {
  if (n >= 1000) return `$${Math.round(n).toLocaleString('en-US')}`;
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n > 0) return `$${n.toFixed(3)}`;
  return '$0';
}

export function fmtCount(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}
