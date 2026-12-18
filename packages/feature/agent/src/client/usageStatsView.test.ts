// The usage page's bars (client/usageStatsView.ts).

import { describe, it, expect } from 'vitest';
import { DAY_VIEW_DAYS, buckets, fmtUsd, modelColors, modelLabel, type DayStats } from './usageStatsView';

const NOW = new Date(2026, 11, 18, 15, 0);
const day = (date: string, turns: number, cost = 1): DayStats => ({
  date,
  turns,
  sessions: 1,
  models: { 'claude-opus-5-5': { tokens: turns * 10, costUsd: cost } },
});

describe('buckets', () => {
  it('the day view is the last 90 days with no gaps, ending today', () => {
    const b = buckets([day('2026-12-01', 3), day('2026-12-18', 2)], 'day', NOW);
    expect(b).toHaveLength(DAY_VIEW_DAYS);
    expect(b.at(-1)!.key).toBe('2026-12-18');
    expect(b.find((x) => x.key === '2026-12-01')!.turns).toBe(3);
    expect(b.find((x) => x.key === '2026-12-02')!.turns).toBe(0);
  });

  it('weeks start on Monday, run from the first one to now, and sort across a new year', () => {
    const b = buckets([day('2026-12-14', 1), day('2026-12-20', 2)], 'week', new Date(2027, 0, 5));
    expect(b.map((x) => x.key)).toEqual(['2026-12-14', '2026-12-21', '2026-12-28', '2027-01-04']);
    // Sunday the 20th is the week of Monday the 14th.
    expect(b[0]!.turns).toBe(3);
    expect(b[0]!.models['claude-opus-5-5']!.costUsd).toBe(2);
  });

  it('months run from the first one to now, empty ones included', () => {
    const b = buckets([day('2026-07-20', 1), day('2026-12-01', 1)], 'month', NOW);
    expect(b.map((x) => x.key)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(b[1]!.turns).toBe(0);
  });
});

describe('labels and colours', () => {
  it('names Claude models plainly and leaves others as recorded', () => {
    expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelLabel('claude-opus-5')).toBe('Opus 5');
    expect(modelLabel('claude-haiku-4-5')).toBe('Haiku 4.5');
    expect(modelLabel('agy (default)')).toBe('agy (default)');
  });

  it('every ranked model gets its own colour', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    expect(new Set(Object.values(modelColors(ids))).size).toBe(ids.length);
  });

  it('dollars read as dollars', () => {
    expect(fmtUsd(2765.4)).toBe('$2,765');
    expect(fmtUsd(15.642)).toBe('$15.64');
    expect(fmtUsd(0.004)).toBe('$0.004');
    expect(fmtUsd(0)).toBe('$0');
  });
});
