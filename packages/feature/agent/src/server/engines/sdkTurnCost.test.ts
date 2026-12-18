// A turn's cost from the Agent SDK (2026-12-18 fix, claude-agent-sdk-engine.ts).
//
// When naby resumes a saved Claude session the SDK reports `total_cost_usd` as
// the SESSION's running total. Stored as the turn's cost, the usage page added
// $179, $180, $181 … for turns that each cost about $0.30. The engine now keeps
// the running total with the resume handle and reports the difference.

import { describe, it, expect } from 'vitest';
import { parseSdkResumeState, sdkResumeStateFor, turnCostFromTotal, type RuntimeMessage } from '../../../../../../../dist/naby-runtime.mjs';

describe('turnCostFromTotal', () => {
  it('a fresh session: the total is the turn', () => {
    expect(turnCostFromTotal(0.42, 0)).toBeCloseTo(0.42);
  });

  it('a resumed session: the turn is the difference from the saved total', () => {
    expect(turnCostFromTotal(185.0, 184.7)).toBeCloseTo(0.3);
  });

  it('a resumed session whose total was never saved reports no cost rather than the running total', () => {
    expect(turnCostFromTotal(185.0, null)).toBeUndefined();
  });

  it('a total below the saved one means the count started again: the total is the turn', () => {
    expect(turnCostFromTotal(0.5, 184.7)).toBeCloseTo(0.5);
  });

  it('no figure from the SDK, no figure', () => {
    expect(turnCostFromTotal(undefined, 0)).toBeUndefined();
  });
});

describe('the resume handle carries the running total', () => {
  const messages: RuntimeMessage[] = [{ role: 'user', content: 'hello' }];

  it('round-trips, and an old handle without it still parses', () => {
    const saved = sdkResumeStateFor(messages, { sdkSessionId: 'abcdef12-3456', cwd: '/w', costTotalUsd: 12.5 });
    expect(parseSdkResumeState(saved)?.costTotalUsd).toBe(12.5);
    const old = sdkResumeStateFor(messages, { sdkSessionId: 'abcdef12-3456', cwd: '/w' });
    const parsed = parseSdkResumeState(old);
    expect(parsed).toBeDefined();
    expect(parsed?.costTotalUsd).toBeUndefined();
  });
});
