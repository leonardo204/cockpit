import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Gate, ToolCall } from '../../../../../../../dist/naby-runtime.mjs';
import {
  BACKGROUND_TASK_MAX_PER_SESSION,
  backgroundTaskDetail,
  backgroundTasksOf,
  listBackgroundTaskRows,
  toolActivityLine,
  buildBackgroundTaskTools,
  makeTaskWorktree,
  resetBackgroundTasksForTests,
  startBackgroundTask,
  type BackgroundTaskDeps,
} from './backgroundTask';
import { REPORT_LANGUAGE_LINE } from './backgroundJobReport';

/**
 * BACKGROUND TASKS — driven with an injected task runner and report dispatcher
 * (no engine, no orchestrator). The naby home is vitest.setup.ts's temp dir.
 */

function deps(over: Partial<BackgroundTaskDeps> & { hold?: Promise<void>; reply?: string; probe?: (gate: Gate) => Promise<void> } = {}) {
  const reports: { sessionId: string; prompt: string }[] = [];
  const runs: { task: string; sessionId?: string; cwd: string }[] = [];
  let resolveReport!: () => void;
  let reported = new Promise<void>((r) => (resolveReport = r));
  const d: BackgroundTaskDeps = {
    sessionId: over.sessionId ?? `s-${Math.random().toString(36).slice(2)}`,
    cwd: '/tmp/project',
    nested: {} as never,
    gate: async () => ({ behavior: 'allow' }),
    toolSchemas: [],
    executors: {},
    runTask: async (i) => {
      runs.push({ task: i.task, cwd: i.cwd, ...(i.sessionId ? { sessionId: i.sessionId } : {}) });
      await over.probe?.(i.gate);
      if (over.hold) await Promise.race([over.hold, new Promise((r) => i.signal.addEventListener('abort', r))]);
      return { ok: !i.signal.aborted, text: over.reply ?? '## Result\nStatus: done', sessionId: i.sessionId ?? 'child-1' };
    },
    dispatchReport: async (i) => {
      reports.push(i);
      resolveReport();
      reported = new Promise<void>((r) => (resolveReport = r));
      return { ok: true };
    },
    ...over,
  };
  return { d, reports, runs, reported: () => reported };
}

beforeEach(() => resetBackgroundTasksForTests());

describe('background tasks', () => {
  it('start returns at once; the task reports back with a turn of its own', async () => {
    const { d, reports, reported } = deps();
    const wait = reported();
    const started = await startBackgroundTask(d, { description: 'build the frame', prompt: 'Do X in a.ts' });
    expect(started.ok).toBe(true);
    await wait;
    const t = backgroundTasksOf(d.sessionId)[0]!;
    expect(t.status).toBe('done');
    expect(reports[0]!.prompt).toContain(`Background task ${t.id} ("build the frame") has ended: done`);
    expect(reports[0]!.prompt).toContain(REPORT_LANGUAGE_LINE);
    expect(existsSync(t.reportPath!)).toBe(true);
    expect(readFileSync(t.reportPath!, 'utf8')).toContain('Status: done');
  });

  it('every tool call of the task goes through the parent gate, marked as a subagent', async () => {
    const seen: ToolCall[] = [];
    const { d, reported } = deps({
      gate: async (c) => {
        seen.push(c);
        return { behavior: 'allow' };
      },
      probe: async (gate) => {
        await gate({ toolCallId: 'x', toolName: 'Bash', input: { command: 'ls' } });
      },
    });
    const wait = reported();
    await startBackgroundTask(d, { description: 'd', prompt: 'p' });
    await wait;
    expect(seen[0]!.subagent?.agentId).toMatch(/^naby-task-/);
  });

  it('limits the tasks one session runs at once', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const { d } = deps({ hold });
    for (let i = 0; i < BACKGROUND_TASK_MAX_PER_SESSION; i++) {
      expect((await startBackgroundTask(d, { description: `t${i}`, prompt: 'p' })).ok).toBe(true);
    }
    const over = await startBackgroundTask(d, { description: 'one more', prompt: 'p' });
    expect(over.ok).toBe(false);
    release();
  });

  it('stop aborts a running task, which reports as stopped', async () => {
    const { d, reports, reported } = deps({ hold: new Promise(() => {}) });
    const tools = buildBackgroundTaskTools(() => d, d.sessionId);
    const out = await tools.executors.naby_start_task!({ description: 'long', prompt: 'p' }, {} as never);
    const id = /task-[a-z0-9]+/.exec(out.content)![0];
    const wait = reported();
    const stop = await tools.executors.naby_stop_task!({ id }, {} as never);
    expect(stop.isError).toBeFalsy();
    await wait;
    expect(reports[0]!.prompt).toContain('has ended: stopped');
  });

  it('message continues a finished task in its own session', async () => {
    const { d, runs, reported } = deps();
    const tools = buildBackgroundTaskTools(() => d, d.sessionId);
    let wait = reported();
    const out = await tools.executors.naby_start_task!({ description: 'd', prompt: 'first' }, {} as never);
    const id = /task-[a-z0-9]+/.exec(out.content)![0];
    await wait;
    wait = reported();
    const msg = await tools.executors.naby_message_task!({ id, message: 'now also do Y' }, {} as never);
    expect(msg.isError).toBeFalsy();
    await wait;
    expect(runs[1]).toMatchObject({ task: 'now also do Y', sessionId: 'child-1' });
  });

  it('check lists the session’s tasks and says so when there are none', async () => {
    const { d } = deps({ hold: new Promise(() => {}) });
    const tools = buildBackgroundTaskTools(() => d, d.sessionId);
    expect((await tools.executors.naby_check_task!({}, {} as never)).content).toContain('No background tasks');
    await tools.executors.naby_start_task!({ description: 'survey', prompt: 'p' }, {} as never);
    expect((await tools.executors.naby_check_task!({}, {} as never)).content).toContain('running — "survey"');
  });
});

describe('task worktrees', () => {
  it('makes a worktree on its own branch outside the repo, linking node_modules', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'naby-wt-'));
    const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
    git('init', '-q');
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    execFileSync('mkdir', ['-p', join(repo, 'node_modules', 'x'), join(repo, 'pkg')]);
    writeFileSync(join(repo, 'pkg', 'f.txt'), '');
    const wt = await makeTaskWorktree(join(repo, 'pkg'), 'task-test1');
    expect(wt.branch).toBe('naby/task-test1');
    expect(wt.path.startsWith(repo)).toBe(false);
    expect(existsSync(join(wt.path, 'node_modules', 'x'))).toBe(true);
    expect(wt.cwd).toBe(join(wt.path, 'pkg'));
    expect(git('worktree', 'list')).toContain(wt.path);
  });
});

describe('the jobs panel sees naby tasks and what they are doing (2026-12-16)', () => {
  it('a running task is listed under its project, and its steps are kept in order', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const d: BackgroundTaskDeps = {
      sessionId: 's-panel',
      cwd: '/tmp/project',
      nested: {} as never,
      gate: async () => ({ behavior: 'allow' }),
      toolSchemas: [],
      executors: {},
      makeWorktree: async () => ({ path: '/tmp/wt', branch: 'naby/task', repoRoot: '/tmp/project', cwd: '/tmp/wt/sub' }),
      dispatchReport: async () => ({ ok: true }),
      runTask: async (i) => {
        i.onEvent?.({ kind: 'tool_request', toolCallId: 'c1', toolName: 'Read', input: { file_path: 'src/checker.ts' } } as never);
        i.onEvent?.({ kind: 'tool_result', toolCallId: 'c1', toolName: 'Bash', isError: true, output: 'exit 1' } as never);
        i.onEvent?.({ kind: 'text', role: 'assistant', text: 'The checker reads the old field.' } as never);
        await hold;
        return { ok: true, text: 'done' };
      },
    };
    const started = await startBackgroundTask(d, { description: 'fix the checker', prompt: 'p', isolation: 'worktree' });
    if (!started.ok) throw new Error(started.error);
    await new Promise((r) => setTimeout(r, 0));
    const row = listBackgroundTaskRows().running.find((r) => r.id === started.task.id)!;
    expect(row).toMatchObject({ kind: 'task', command: 'fix the checker', cwd: '/tmp/project', status: 'running', toolCalls: 1 });
    const detail = backgroundTaskDetail(started.task.id)!;
    expect(detail.activity.map((a) => [a.kind, a.text])).toEqual([
      ['tool', 'Read src/checker.ts'],
      ['error', 'Bash: exit 1'],
      ['text', 'The checker reads the old field.'],
    ]);
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(listBackgroundTaskRows().recent.find((r) => r.id === started.task.id)?.status).toBe('succeeded');
  });

  it('a tool line names the tool and the argument that says what it did', () => {
    expect(toolActivityLine('Bash', { command: 'git   status\n -s' })).toBe('Bash git status -s');
    expect(toolActivityLine('naby_check_task', {})).toBe('naby_check_task');
  });
});
