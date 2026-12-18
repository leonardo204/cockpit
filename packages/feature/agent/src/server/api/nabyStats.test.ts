// The usage page's numbers (server/api/nabyStats.ts, 2026-12-18 rewrite).

import { describe, it, expect } from 'vitest';
import type { UsageRecord } from '../../../../../../../dist/naby-runtime.mjs';
import { buildUsageStats, canonicalModelId, localDate } from './nabyStats';

const NOW = new Date(2026, 11, 18, 15, 0).getTime();

function row(over: Partial<UsageRecord> & { at: number }, sessionId = 's1') {
  const record: UsageRecord = {
    engine: 'dev-claude',
    providerId: 'dev-claude',
    model: 'claude-opus-5-5',
    inputTokens: 1_000_000,
    cachedInputTokens: 0,
    outputTokens: 0,
    costBasis: 'subscription',
    ...over,
  };
  return { sessionId, record };
}

describe('what a dollar means', () => {
  it('prices a Claude sign-in turn on the API table, and ignores the engine’s running total', () => {
    // A resumed session's SDK total ($185) must not become the turn's cost.
    const st = buildUsageStats([row({ at: NOW, reportedCostUsd: 185 })], NOW);
    // Opus 5.5: $4 per million fresh input tokens.
    expect(st.totals.equivalentUsd).toBeCloseTo(4);
    expect(st.totals.meteredUsd).toBe(0);
    expect(st.totals.subscriptionTurns).toBe(1);
  });

  it('a cached token is priced once, at the cache rate, and shown apart from fresh input', () => {
    const st = buildUsageStats([row({ at: NOW, inputTokens: 1_000_000, cachedInputTokens: 800_000 })], NOW);
    // 200k fresh × $4 + 800k cached × $0.2 = $0.80 + $0.16
    expect(st.totals.equivalentUsd).toBeCloseTo(0.96);
    expect(st.models[0]).toMatchObject({ freshInputTokens: 200_000, cachedInputTokens: 800_000 });
  });

  it('an API-key turn is a real charge; a model with no price is "no price", not $0', () => {
    const st = buildUsageStats(
      [
        row({ at: NOW, engine: 'ai-sdk', providerId: 'anthropic', costBasis: 'metered' }),
        row({ at: NOW, engine: 'agy', providerId: 'agy', model: 'agy (default)' }),
      ],
      NOW,
    );
    expect(st.totals.meteredUsd).toBeCloseTo(4);
    expect(st.totals.unpricedTurns).toBe(1);
    const agy = st.models.find((m) => m.id === 'agy (default)')!;
    expect(agy.costUsd).toBeNull();
    // Priced models first.
    expect(st.models[0]!.id).toBe('claude-opus-5-5');
  });
});

describe('grouping', () => {
  it('folds the [1m] variant and a dated id into their model', () => {
    expect(canonicalModelId('claude-opus-5-5[1m]')).toBe('claude-opus-5-5');
    expect(canonicalModelId('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5');
    const st = buildUsageStats([row({ at: NOW }), row({ at: NOW, model: 'claude-opus-5-5[1m]' })], NOW);
    expect(st.models).toHaveLength(1);
    expect(st.models[0]!.turns).toBe(2);
  });

  it('days are local dates, and a session counts once a day', () => {
    const early = new Date(2026, 11, 18, 0, 30).getTime(); // before 09:00 UTC+9 would be the 17th in UTC
    const st = buildUsageStats([row({ at: early }), row({ at: early + 1000 }), row({ at: early }, 's2')], NOW);
    expect(st.days).toEqual([
      { date: '2026-12-18', turns: 3, sessions: 2, models: { 'claude-opus-5-5': { tokens: 3_000_000, costUsd: expect.closeTo(12) } } },
    ]);
    expect(localDate(early)).toBe('2026-12-18');
    expect(st.totals.sessions).toBe(2);
  });

  it('the last 30 days count from local midnight 29 days ago', () => {
    const inside = new Date(2026, 10, 19, 0, 1).getTime();
    const outside = new Date(2026, 10, 18, 23, 59).getTime();
    const st = buildUsageStats([row({ at: inside }), row({ at: outside })], NOW);
    expect(st.totals.last30Usd).toBeCloseTo(4);
    expect(st.totals.equivalentUsd).toBeCloseTo(8);
    expect(st.totals.firstAt).toBe(outside);
  });
});
