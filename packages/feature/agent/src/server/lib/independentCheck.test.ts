import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nabyHomeDir, type Gate } from '../../../../../../../dist/naby-runtime.mjs';
import {
  buildCheckReportPrompt,
  runningIndependentCheck,
  startIndependentCheck,
  type IndependentCheckDeps,
} from './independentCheck';
import { REPORT_LANGUAGE_LINE } from './backgroundJobReport';

/**
 * THE INDEPENDENT CHECK (specs/process-factory-principles.md §7), driven with an
 * injected checker and report dispatcher: no engine, no orchestrator. The home is
 * the per-worker temp dir from vitest.setup.ts.
 */

function deps(over: Partial<IndependentCheckDeps> & { reply?: string; probe?: (gate: Gate) => Promise<void> } = {}) {
  const reports: { sessionId: string; prompt: string }[] = [];
  let resolveReport!: () => void;
  const reported = new Promise<void>((r) => (resolveReport = r));
  const d: IndependentCheckDeps = {
    sessionId: over.sessionId ?? `s-${Math.random().toString(36).slice(2)}`,
    cwd: '/tmp/project',
    nested: {} as never,
    gate: async () => ({ behavior: 'allow' }),
    toolSchemas: [],
    executors: {},
    runChecker: async (_task, gate) => {
      await over.probe?.(gate);
      return over.reply ?? 'ran npm test\n{"verdict":"PASS","criteria":[{"n":1,"met":true,"evidence":"12/12"}],"problems":[]}';
    },
    dispatchReport: async (i) => {
      reports.push(i);
      resolveReport();
      return { ok: true };
    },
    ...over,
  };
  return { d, reports, reported };
}

describe('independent check', () => {
  it('runs in the background, writes a report and reports back in the session', async () => {
    const { d, reports, reported } = deps();
    const id = startIndependentCheck(d, { request: 'add search', criteria: ['tests pass'], files: ['src/a.ts'], trigger: 'auto' });
    expect(id).toMatch(/^ic-/);
    await reported;
    expect(reports).toHaveLength(1);
    expect(reports[0]!.sessionId).toBe(d.sessionId);
    expect(reports[0]!.prompt).toContain('PASS');
    const md = join(nabyHomeDir(), 'checks', `${id}.md`);
    expect(existsSync(md)).toBe(true);
    expect(readFileSync(md, 'utf8')).toContain('Verdict: **PASS**');
  });

  it('allows one check per session at a time', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { d, reported } = deps({ probe: () => held });
    const first = startIndependentCheck(d, { request: 'x', criteria: [], files: [], trigger: 'tool' });
    expect(first).toBeDefined();
    expect(runningIndependentCheck(d.sessionId)?.id).toBe(first);
    expect(startIndependentCheck(d, { request: 'x', criteria: [], files: [], trigger: 'tool' })).toBeUndefined();
    release();
    await reported;
  });

  it("the checker's gate refuses edits and history changes before the parent gate is asked", async () => {
    const seen: string[] = [];
    const decisions: string[] = [];
    const { d, reported } = deps({
      gate: async (call) => {
        seen.push(call.toolName);
        return { behavior: 'allow' };
      },
      probe: async (gate) => {
        for (const call of [
          { toolCallId: '1', toolName: 'Edit', input: { file_path: 'a' } },
          { toolCallId: '2', toolName: 'Bash', input: { command: 'git push' } },
          { toolCallId: '3', toolName: 'Bash', input: { command: 'npm test' } },
        ]) {
          decisions.push((await gate(call as never)).behavior);
        }
      },
    });
    startIndependentCheck(d, { request: 'x', criteria: [], files: [], trigger: 'auto' });
    await reported;
    expect(decisions).toEqual(['deny', 'deny', 'allow']);
    // Only the allowed command reached the parent gate, attributed as a subagent.
    expect(seen).toEqual(['Bash']);
  });

  it('a reply without a verdict is reported as FAIL', async () => {
    const { d, reports, reported } = deps({ reply: 'looks fine to me' });
    startIndependentCheck(d, { request: 'x', criteria: ['a'], files: [], trigger: 'auto' });
    await reported;
    expect(reports[0]!.prompt).toContain('FAIL');
  });

  it('the report prompt asks for a fix on FAIL without another check, in the user\'s language', () => {
    const fail = buildCheckReportPrompt('ic-1', '/x.md', { verdict: 'FAIL', criteria: [{ n: 1, met: false, evidence: '' }], problems: ['p'] });
    expect(fail).toContain('do not start another independent check');
    expect(fail).toContain(REPORT_LANGUAGE_LINE);
    const pass = buildCheckReportPrompt('ic-2', '/x.md', { verdict: 'PASS', criteria: [], problems: [] });
    expect(pass).toContain('passed');
  });
});

describe('the wiring, asserted on the source', () => {
  const engine = readFileSync(join(__dirname, '../engines/naby.ts'), 'utf8');

  it('holds naby and the participants to the user\'s guards', () => {
    expect(engine.match(/guards: \(\) => readGuards\(store\)/g) ?? []).toHaveLength(2);
  });

  it('counts allowed file writes in the gate and checks automatically only after the run', () => {
    expect(engine).toMatch(/if \(decision\.behavior === 'allow'\) \{\s*const keys = PATH_WRITING_TOOLS/);
    const loopEnd = engine.indexOf('orgTurn.release();\n        }');
    const auto = engine.indexOf('shouldAutoCheck({');
    expect(loopEnd).toBeGreaterThan(0);
    expect(auto).toBeGreaterThan(loopEnd);
    expect(engine).toMatch(/source: turnSource,/);
  });
});
