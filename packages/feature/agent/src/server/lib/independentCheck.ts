// packages/feature/agent/src/server/lib/independentCheck.ts
//
// THE INDEPENDENT CHECK IN THE SHELL (specs/process-factory-principles.md §7) —
// the part that needs an engine. The prompt, the role gate, the result parser
// and the trigger rule are pure and live in the runtime (independent-check.ts).
//
// Same shape as the review loop (reviewLoopRun.ts), on purpose:
//   * one NESTED TURN (`runNestedTurn`) behind a role gate that only narrows the
//     parent turn's gate — the checker reads and runs checks, never edits;
//   * in the BACKGROUND, with its own abort and a ceiling, because the turn
//     that started it ends seconds later;
//   * a report file under `<naby home>/checks/`, then a REPORT TURN in the same
//     session (source `background-job`, so it never starts another check).

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildCheckerPrompt,
  checkerRefusal,
  logActivity,
  nabyHomeDir,
  parseCheckResult,
  renderCheckReport,
  type CheckResult,
  type Executor,
  type Gate,
  type ToolCall,
  type ToolSchema,
} from '../../../../../../../dist/naby-runtime.mjs';
import { runNestedTurn, type NestedRunDeps } from './delegation';
import { reserveRun, releaseRun } from '../sessionRunHub';
import { JOB_REPORT_SOURCE, REPORT_LANGUAGE_LINE } from './backgroundJobReport';

/** A check that runs longer than this is stopped and reported as unfinished. */
export const INDEPENDENT_CHECK_MAX_MS = 30 * 60 * 1000;
export const CHECK_REPORT_PREFIX = '[system] The independent check ';

const running = new Map<string, { id: string; startedAt: number }>();

export function runningIndependentCheck(sessionId: string): { id: string; startedAt: number } | undefined {
  return running.get(sessionId);
}

export type IndependentCheckDeps = {
  sessionId: string;
  cwd: string;
  /** Everything a nested run needs except what this module sets. */
  nested: Omit<NestedRunDeps, 'gate' | 'signal' | 'toolSchemas' | 'executors' | 'onSession' | 'onEvent'>;
  /** The parent turn's gate; the checker's role gate runs first. */
  gate: Gate;
  toolSchemas: readonly ToolSchema[];
  executors: Readonly<Record<string, Executor>>;
  /** Injected so tests need no orchestrator. */
  dispatchReport?: (input: { sessionId: string; prompt: string; cwd: string }) => Promise<{ ok: boolean; error?: string; status?: number }>;
  /** Injected so tests need no engine. */
  runChecker?: (task: string, gate: Gate, signal: AbortSignal) => Promise<string>;
};

export type IndependentCheckInput = {
  request: string;
  criteria: readonly string[];
  files: readonly string[];
  focus?: string;
  /** 'auto' (the run wrote enough files) or 'tool' (naby_verify). */
  trigger: 'auto' | 'tool';
};

export function buildCheckReportPrompt(id: string, path: string, result: CheckResult): string {
  const unmet = result.criteria.filter((c) => !c.met).length;
  return [
    `${CHECK_REPORT_PREFIX}${id} of your last change has ended: ${result.verdict}` +
      ` (criteria not met: ${unmet}, problems: ${result.problems.length}).`,
    `  report: ${path}`,
    '',
    'Read the report file before you say anything about it.',
    result.verdict === 'PASS'
      ? 'Tell the user briefly that an independent check passed, and on what evidence.'
      : 'Tell the user what the checker found. Fix the problems that are within what they originally asked for, ' +
        'then say what you fixed and what you left; do not start another independent check — the user can ask ' +
        'for one. Anything outside the original request: describe it and ask.',
    'The user did not send this message; you are reporting back on a check of your own work.',
    REPORT_LANGUAGE_LINE,
  ].join('\n');
}

async function defaultDispatch(input: { sessionId: string; prompt: string; cwd: string }) {
  const [{ dispatchChat }, { nabySpec }] = await Promise.all([import('../engines/orchestrator'), import('../engines/naby')]);
  const outcome = await dispatchChat(nabySpec, { source: JOB_REPORT_SOURCE, prompt: input.prompt, sessionId: input.sessionId, cwd: input.cwd, engine: 'naby' });
  return outcome.ok ? { ok: true } : { ok: false, error: outcome.error, status: outcome.status };
}

/**
 * Start a check in the background. Returns the check id, or `undefined` when
 * one is already running in this session (one at a time).
 */
export function startIndependentCheck(deps: IndependentCheckDeps, input: IndependentCheckInput): string | undefined {
  if (running.has(deps.sessionId)) return undefined;
  const id = `ic-${Date.now().toString(36)}`;
  running.set(deps.sessionId, { id, startedAt: Date.now() });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INDEPENDENT_CHECK_MAX_MS);
  timer.unref?.();
  void runCheck(deps, input, id, controller.signal).finally(() => {
    clearTimeout(timer);
    running.delete(deps.sessionId);
  });
  return id;
}

async function runCheck(deps: IndependentCheckDeps, input: IndependentCheckInput, id: string, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  const log = (line: string) => console.log(`[independent-check ${id}] ${line}`);
  log(`started (${input.trigger}, ${input.files.length} file(s), ${input.criteria.length} criteria)`);
  const gate: Gate = async (call: ToolCall) => {
    const refusal = checkerRefusal(call);
    if (refusal) return { behavior: 'deny', reason: refusal };
    return deps.gate(call.subagent ? call : { ...call, subagent: { agentId: 'naby-independent-check' } });
  };
  const task = buildCheckerPrompt({
    request: input.request,
    criteria: input.criteria,
    files: input.files,
    ...(input.focus ? { focus: input.focus } : {}),
  });

  let reply = '';
  try {
    if (deps.runChecker) reply = await deps.runChecker(task, gate, signal);
    else {
      const out = await runNestedTurn(
        { ...deps.nested, gate, signal, toolSchemas: deps.toolSchemas, executors: deps.executors, cwd: deps.cwd, parentSessionId: deps.sessionId },
        {
          spec: {
            name: 'independent-check',
            systemPrompt:
              'You are an independent, skeptical checker of a code change. You did not make it. You only read, ' +
              'run checks and report. End with the requested JSON object.',
          },
          task,
        },
      );
      reply = out.text;
    }
  } catch (e) {
    reply = `The checker failed: ${e instanceof Error ? e.message : String(e)}`;
  }
  const result: CheckResult = signal.aborted
    ? { verdict: 'FAIL', criteria: [], problems: ['The check was stopped before it finished.'] }
    : parseCheckResult(reply);
  const minutes = Math.round((Date.now() - started) / 60000);

  let path = '';
  try {
    const dir = join(nabyHomeDir(), 'checks');
    mkdirSync(dir, { recursive: true });
    path = join(dir, `${id}.md`);
    writeFileSync(path, renderCheckReport({ id, request: input.request, criteria: input.criteria, files: input.files, result, minutes, reply }));
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, sessionId: deps.sessionId, cwd: deps.cwd, input, minutes, result }, null, 1));
  } catch (e) {
    log(`could not write the report: ${e instanceof Error ? e.message : String(e)}`);
  }
  logActivity('independent_check', {
    sessionId: deps.sessionId,
    checkId: id,
    trigger: input.trigger,
    verdict: result.verdict,
    criteria: result.criteria.length,
    unmet: result.criteria.filter((c) => !c.met).length,
    problems: result.problems.length,
    files: input.files.length,
    durationMs: Date.now() - started,
  });
  log(`ended ${result.verdict} in ${minutes} min → ${path}`);

  const prompt = buildCheckReportPrompt(id, path || '(not written)', result);
  for (let attempt = 1; attempt <= REPORT_MAX_ATTEMPTS; attempt++) {
    reserveRun(deps.sessionId);
    try {
      const outcome = await (deps.dispatchReport ?? defaultDispatch)({ sessionId: deps.sessionId, prompt, cwd: deps.cwd });
      if (outcome.ok) return;
      releaseRun(deps.sessionId);
      if (outcome.status !== 409) {
        log(`report turn refused: ${outcome.error ?? outcome.status}`);
        return;
      }
    } catch (e) {
      releaseRun(deps.sessionId);
      log(`report turn threw: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    await new Promise((r) => setTimeout(r, REPORT_RETRY_MS));
  }
  log(`session stayed busy; the report is at ${path}`);
}

const REPORT_MAX_ATTEMPTS = 10;
const REPORT_RETRY_MS = 30_000;
