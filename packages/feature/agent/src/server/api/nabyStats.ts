/**
 * `/api/naby/stats` — the usage page, from naby's own `usage` table in `app.db`
 * (one row per answered turn). No transcript file is read.
 *
 * WHAT A DOLLAR MEANS HERE (2026-12-18 rewrite). Every figure is OUR price for
 * the row's tokens, from the runtime table (`priceModel` / `costOfUsage`):
 *
 *   - A turn on an API key (`costBasis: 'metered'`) is a real charge.
 *   - A turn on a Claude sign-in (`'subscription'`, the dev-claude engine) is
 *     charged nothing per message; it is priced against Anthropic's API table
 *     and shown as an API-price EQUIVALENT, never as a bill.
 *   - A model the table does not know is "no price", not $0 and not a guess.
 *
 * The engine's own `reportedCostUsd` is NOT used. The Agent SDK reports the
 * session's running total when a turn resumes a session, and this page used to
 * add that total once per turn: $33.8k for Opus 5.5 tokens that price at about
 * $2k. Pricing the tokens ourselves also corrects the rows recorded before the
 * engine was fixed (claude-agent-sdk-engine.ts `turnCostFromTotal`).
 *
 * Other corrections in the same rewrite: days are LOCAL dates (they were UTC,
 * which put a morning in Seoul on the day before); `[1m]` and dated ids fold
 * into their model; input is shown without the cached part it already contains;
 * there is no tool-call timeline and no cache-write column (the usage row
 * records neither, so the page showed zeros); no "longest session" (the span
 * between a conversation's first and last turn across months was 2,800 hours).
 */

import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { costOfUsage, priceModel, PRICES_AS_OF, type UsageRecord } from '../../../../../../../dist/naby-runtime.mjs';
import { getStore } from '../engines/naby';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export interface ModelStats {
  /** The model, with `[1m]` and a trailing date folded away. */
  id: string;
  turns: number;
  /** Input tokens NOT read from cache. */
  freshInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** API-price figure for these turns; null when the model has no price. */
  costUsd: number | null;
  /** Of `costUsd`, what was a real charge (API-key turns). */
  meteredUsd: number;
}

export interface DayStats {
  /** Local date, YYYY-MM-DD. */
  date: string;
  turns: number;
  sessions: number;
  /** model id → tokens (all kinds) and priced cost that day. */
  models: Record<string, { tokens: number; costUsd: number }>;
}

export interface UsageStats {
  totals: {
    sessions: number;
    turns: number;
    /** epoch ms of the first recorded turn. */
    firstAt?: number;
    /** Every priced turn, at API prices. */
    equivalentUsd: number;
    /** Of that, what was actually charged (API-key turns). */
    meteredUsd: number;
    /** API-price figure for the last 30 days (today included). */
    last30Usd: number;
    subscriptionTurns: number;
    /** Turns of a model with no price — the dollar totals leave them out. */
    unpricedTurns: number;
  };
  /** Most expensive first; unpriced ones last, by tokens. */
  models: ModelStats[];
  /** Days with at least one turn, oldest first. The page fills the gaps. */
  days: DayStats[];
  /** Local hour (0-23) → turns. */
  hourCounts: Record<string, number>;
  /** When the price table was last checked. */
  pricesAsOf: string;
}

/** `claude-opus-5-5[1m]` → `claude-opus-5-5`; `claude-haiku-4-5-20251001` → `claude-haiku-4-5`. */
export function canonicalModelId(model: string): string {
  return model.trim().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '') || model;
}

/** The provider kind to price a row against. A Claude sign-in turn is priced on Anthropic's API table. */
function priceKind(r: UsageRecord): string {
  if (r.engine === 'dev-claude' || r.providerId === 'dev-claude') return 'anthropic';
  return r.providerId;
}

/** Our price for one row, or null when the model has none. */
export function priceRow(r: UsageRecord): number | null {
  const price = priceModel(priceKind(r), r.model);
  return price ? costOfUsage(price, r) : null;
}

/** Local YYYY-MM-DD. */
export function localDate(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The page's numbers from usage rows. Pure: `now` decides "the last 30 days". */
export function buildUsageStats(rows: Iterable<{ sessionId: string; record: UsageRecord }>, now: number): UsageStats {
  const models = new Map<string, ModelStats & { tokens: number }>();
  const days = new Map<string, { turns: number; sessions: Set<string>; models: Record<string, { tokens: number; costUsd: number }> }>();
  const hourCounts: Record<string, number> = {};
  const sessions = new Set<string>();
  const since30 = new Date(now);
  since30.setHours(0, 0, 0, 0);
  since30.setDate(since30.getDate() - 29);
  const totals: UsageStats['totals'] = {
    sessions: 0,
    turns: 0,
    equivalentUsd: 0,
    meteredUsd: 0,
    last30Usd: 0,
    subscriptionTurns: 0,
    unpricedTurns: 0,
  };

  for (const { sessionId, record: r } of rows) {
    sessions.add(sessionId);
    totals.turns += 1;
    if (totals.firstAt === undefined || r.at < totals.firstAt) totals.firstAt = r.at;
    if (r.costBasis === 'subscription') totals.subscriptionTurns += 1;

    const cost = priceRow(r);
    if (cost === null) totals.unpricedTurns += 1;
    else {
      totals.equivalentUsd += cost;
      if (r.costBasis === 'metered') totals.meteredUsd += cost;
      if (r.at >= since30.getTime()) totals.last30Usd += cost;
    }

    const id = canonicalModelId(r.model);
    const cached = Math.min(r.cachedInputTokens, r.inputTokens);
    const tokens = r.inputTokens + r.outputTokens;
    const m =
      models.get(id) ??
      (models.set(id, { id, turns: 0, freshInputTokens: 0, cachedInputTokens: 0, outputTokens: 0, costUsd: null, meteredUsd: 0, tokens: 0 }).get(id)!);
    m.turns += 1;
    m.freshInputTokens += r.inputTokens - cached;
    m.cachedInputTokens += cached;
    m.outputTokens += r.outputTokens;
    m.tokens += tokens;
    if (cost !== null) {
      m.costUsd = (m.costUsd ?? 0) + cost;
      if (r.costBasis === 'metered') m.meteredUsd += cost;
    }

    const date = localDate(r.at);
    const d = days.get(date) ?? (days.set(date, { turns: 0, sessions: new Set(), models: {} }).get(date)!);
    d.turns += 1;
    d.sessions.add(sessionId);
    const dm = d.models[id] ?? (d.models[id] = { tokens: 0, costUsd: 0 });
    dm.tokens += tokens;
    dm.costUsd += cost ?? 0;

    const hour = String(new Date(r.at).getHours());
    hourCounts[hour] = (hourCounts[hour] ?? 0) + 1;
  }
  totals.sessions = sessions.size;

  return {
    totals,
    models: [...models.values()]
      .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.tokens - a.tokens)
      .map(({ tokens: _t, ...m }) => m),
    days: [...days.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, d]) => ({ date, turns: d.turns, sessions: d.sessions.size, models: d.models })),
    hourCounts,
    pricesAsOf: PRICES_AS_OF,
  };
}

/** Every session's usage rows, from the store. */
export function buildNabyStats(now = Date.now()): UsageStats {
  const store = getStore();
  function* rows() {
    for (const s of store.listSessions()) {
      for (const record of store.listUsage(s.sessionId)) yield { sessionId: s.sessionId, record };
    }
  }
  return buildUsageStats(rows(), now);
}

export const GET = handler(() =>
  Effect.gen(function* () {
    const stats = yield* Effect.sync(() => buildNabyStats());
    return ok(stats);
  }),
);
