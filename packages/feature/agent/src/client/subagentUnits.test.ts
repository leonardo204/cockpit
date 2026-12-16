import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { subagentUnitRefusal, SUBAGENT_UNIT_MAX_CALLS, type SubagentBudgetState } from '../../../../../../dist/naby-runtime.mjs';
import { isQuietHarnessLabel } from '../server/lib/quietHarness';
import { elapsedLabel, subagentNowLine } from './subagentGroups';

describe('a foreground subagent works in units (2026-12-16 field report)', () => {
  it('lets 40 calls through, then tells the agent to stop and report — and keeps saying so', () => {
    const state: SubagentBudgetState = new Map();
    for (let i = 0; i < SUBAGENT_UNIT_MAX_CALLS; i++) expect(subagentUnitRefusal(state, 'a', 1000)).toBeUndefined();
    const stop = subagentUnitRefusal(state, 'a', 1000);
    expect(stop).toMatch(/UNIT LIMIT REACHED/);
    expect(stop).toMatch(/what you finished.*what is left.*next step/);
    expect(subagentUnitRefusal(state, 'a', 1000)).toMatch(/UNIT LIMIT/);
    // another agent has its own budget
    expect(subagentUnitRefusal(state, 'b', 1000)).toBeUndefined();
  });

  it('stops on time too', () => {
    const state: SubagentBudgetState = new Map();
    expect(subagentUnitRefusal(state, 'a', 0)).toBeUndefined();
    expect(subagentUnitRefusal(state, 'a', 9 * 60_000)).toMatch(/9 min/);
  });

  it('the gate applies it to subagent calls in the user\'s turn, and the policy tells naby to report per unit', () => {
    const engine = readFileSync(join(__dirname, '../server/engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/if \(call\.subagent && nabyOwnsTurn\) \{\s*const refusal = subagentUnitRefusal\(subagentBudget, call\.subagent\.agentId, Date\.now\(\)\);/);
    const policy = readFileSync(join(__dirname, '../../../../../../src/runtime/delegation-policy.ts'), 'utf8');
    expect(policy).toMatch(/Delegate in UNITS the user can follow/);
  });
});

describe('what a running subagent row shows', () => {
  it('its latest words, else its latest call', () => {
    expect(subagentNowLine({ text: 'Reading tokens\nNow updating the theme table', calls: [] })).toBe('Now updating the theme table');
    expect(subagentNowLine({ calls: [{ id: '1', name: 'Read', input: { file_path: '/p/tokens.json' } }] })).toBe('Read /p/tokens.json');
    expect(subagentNowLine({ calls: [] })).toBeUndefined();
  });

  it('elapsed time', () => {
    expect(elapsedLabel(0, 30_000)).toBeUndefined();
    expect(elapsedLabel(1, 30_000)).toBe('<1m');
    expect(elapsedLabel(1, 12 * 60_000 + 1)).toBe('12m');
    expect(elapsedLabel(1, 72 * 60_000 + 1)).toBe('1h 12m');
  });

  it('SDK bookkeeping labels are not shown as chips', () => {
    for (const l of ['system/status', 'system/thinking_tokens', 'user/injected', 'tool_progress', 'system/background_tasks_changed', 'system/permission_denied']) {
      expect(isQuietHarnessLabel(l)).toBe(true);
    }
    expect(isQuietHarnessLabel('compaction')).toBe(false);
    expect(isQuietHarnessLabel('org-harness')).toBe(false);
  });
});
