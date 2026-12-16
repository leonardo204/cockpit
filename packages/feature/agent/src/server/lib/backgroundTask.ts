// packages/feature/agent/src/server/lib/backgroundTask.ts
//
// BACKGROUND TASKS — naby's version of Claude Code's background agents.
//
// WHY. A long delegation used to hold the user's turn for its whole length. The
// Agent SDK runs its own `Agent` tool in the background by default, but naby
// keeps a run open until the SDK session is idle, so the chat said "running"
// for the full 30 minutes a delegated feature took (field case 2026-12-16,
// DesignSystem: 36 min, of which the subagent was 30). Claude Code instead ends
// the turn, lets the user keep talking, and resumes when the agent's completion
// notice arrives.
//
// HOW, in naby's terms — the same shape as the independent check
// (independentCheck.ts) and background jobs:
//   * `naby_start_task` starts ONE NESTED TURN in the background (its own
//     session, its own abort, a ceiling) and returns at once;
//   * when it ends, its final answer is written to `<naby home>/tasks/<id>.md`
//     and a REPORT TURN runs in the same session (source `background-job`), in
//     which naby reads the report, checks it, and carries on with the request;
//   * `naby_check_task` reads progress, `naby_stop_task` stops one, and
//     `naby_message_task` CONTINUES a finished task in its own session (its
//     history kept) — the equivalent of Claude Code's SendMessage;
//   * `isolation: "worktree"` runs the task in a fresh `git worktree` (seconds)
//     instead of the whole-repository copy the field case made (2.5 min).
//
// SAFETY. The task's every tool call goes through the PARENT turn's gate, marked
// as a subagent call, so a task can never do what the turn itself could not.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';
import {
  logActivity,
  nabyHomeDir,
  type EngineEvent,
  type Executor,
  type Gate,
  type ToolCall,
  type ToolSchema,
} from '../../../../../../../dist/naby-runtime.mjs';
import { delegatedSessionTitle, runNestedTurn, type NestedRunDeps } from './delegation';
import { reserveRun, releaseRun } from '../sessionRunHub';
import { JOB_REPORT_SOURCE, REPORT_LANGUAGE_LINE } from './backgroundJobReport';

const run = promisify(execFile);

export const START_TASK_TOOL = 'naby_start_task';
export const CHECK_TASK_TOOL = 'naby_check_task';
export const STOP_TASK_TOOL = 'naby_stop_task';
export const MESSAGE_TASK_TOOL = 'naby_message_task';
export const BACKGROUND_TASK_TOOL_NAMES = [START_TASK_TOOL, CHECK_TASK_TOOL, STOP_TASK_TOOL, MESSAGE_TASK_TOOL] as const;

/** A task that runs longer than this is stopped and reported as unfinished. */
export const BACKGROUND_TASK_MAX_MS = 90 * 60 * 1000;
/** Tasks one session may run at once. */
export const BACKGROUND_TASK_MAX_PER_SESSION = 3;
export const TASK_REPORT_PREFIX = '[system] Background task ';

export type TaskModel = 'haiku' | 'sonnet' | 'opus';

type TaskState = {
  id: string;
  sessionId: string;
  description: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'done' | 'failed' | 'stopped';
  controller: AbortController;
  toolCalls: number;
  lastActivity?: string;
  lastActivityAt?: number;
  /** The task's own session, kept so `naby_message_task` can continue it. */
  childSessionId?: string;
  cwd: string;
  worktree?: { path: string; branch: string; repoRoot: string; base?: string };
  model?: TaskModel;
  reportPath?: string;
  /** The project the task belongs to (its `cwd` may be a worktree elsewhere). */
  projectCwd?: string;
  /** What the task has been doing, newest last — the jobs panel's detail view. */
  activity: TaskActivity[];
};

/** One line of a task's progress, as the jobs panel shows it. */
export type TaskActivity = { at: number; kind: 'tool' | 'text' | 'error'; text: string };

/** Activity lines kept per task; the oldest go first. */
export const TASK_ACTIVITY_MAX = 300;

// ON globalThis: the engine (which starts tasks) and /api/jobs (which lists
// them) can be bundled into different server chunks, each with its own copy of
// this module. One map, whichever copy asks.
const tasks: Map<string, TaskState> = ((globalThis as { __nabyBackgroundTasks?: Map<string, TaskState> }).__nabyBackgroundTasks ??=
  new Map<string, TaskState>());

export function backgroundTasksOf(sessionId: string): TaskState[] {
  return [...tasks.values()].filter((t) => t.sessionId === sessionId);
}

export type BackgroundTaskDeps = {
  sessionId: string;
  cwd: string;
  /** Everything a nested run needs except what this module sets. */
  nested: Omit<NestedRunDeps, 'gate' | 'signal' | 'toolSchemas' | 'executors' | 'onSession' | 'onEvent' | 'cwd'>;
  gate: Gate;
  toolSchemas: readonly ToolSchema[];
  executors: Readonly<Record<string, Executor>>;
  /** Injected so tests need no orchestrator. */
  dispatchReport?: (input: { sessionId: string; prompt: string; cwd: string }) => Promise<{ ok: boolean; error?: string; status?: number }>;
  /** Injected so tests need no engine. */
  runTask?: (input: { task: string; gate: Gate; signal: AbortSignal; cwd: string; sessionId?: string; onEvent?: (ev: EngineEvent) => void }) => Promise<{ ok: boolean; text: string; error?: string; sessionId?: string }>;
  /** Injected so tests need no git. */
  makeWorktree?: (cwd: string, id: string) => Promise<TaskState['worktree'] & { cwd: string }>;
};

// ---------------------------------------------------------------------------
// The task agent's own instructions
// ---------------------------------------------------------------------------

export const TASK_AGENT_SYSTEM_PROMPT = [
  'You are a background task agent working for naby, which works for the user.',
  'You cannot see the conversation you were started from: the task text is your whole specification. Treat it as the contract.',
  'Work efficiently. Reuse what the task already tells you (files, excerpts, decisions) instead of re-reading or re-deciding it.',
  'While you change code, run the narrowest checks that cover your change; run the full suite and any end-to-end check ONCE, at the end.',
  'Never push, never deploy, and never commit unless the task says to. Do not widen the change beyond the task.',
  'If something the task depends on is missing or ambiguous, do the unambiguous part, then stop and say exactly what is missing.',
  'End with this report and nothing after it:',
  '## Result',
  'Status: done | partial | blocked — one sentence.',
  '## Changed files',
  '- path — what changed (or "none")',
  '## Checks run',
  '- the command — pass/fail, with the key line of output',
  '## Open points',
  '- anything the caller must decide or verify (or "none")',
].join('\n');

// ---------------------------------------------------------------------------
// Worktrees
// ---------------------------------------------------------------------------

/**
 * A fresh git worktree for task `id`, outside the user's repository (under the
 * naby home, so it never shows up as an untracked folder), on a new branch from
 * HEAD. The top-level `node_modules` of the main checkout is linked in when one
 * exists, so JavaScript checks can run without an install; nested ones are the
 * task's to link (its brief says so).
 */
export async function makeTaskWorktree(cwd: string, id: string): Promise<TaskState['worktree'] & { cwd: string }> {
  const { stdout } = await run('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 10_000 });
  const repoRoot = stdout.trim();
  const dir = join(nabyHomeDir(), 'worktrees', `${basename(repoRoot)}-${id}`);
  const branch = `naby/${id}`;
  mkdirSync(join(nabyHomeDir(), 'worktrees'), { recursive: true });
  const base = (await run('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 })).stdout.trim();
  await run('git', ['-C', repoRoot, 'worktree', 'add', '-b', branch, dir, base], { encoding: 'utf8', timeout: 120_000 });
  const nm = join(repoRoot, 'node_modules');
  if (existsSync(nm) && !existsSync(join(dir, 'node_modules'))) {
    try {
      symlinkSync(nm, join(dir, 'node_modules'), 'dir');
    } catch {
      /* the task can install or link it itself */
    }
  }
  // git answers with the REAL path (/private/var on macOS); compare like with like.
  let real = cwd;
  try {
    real = realpathSync(cwd);
  } catch {
    /* keep it as given */
  }
  const rel = relative(realpathSync(repoRoot), real);
  return { path: dir, branch, repoRoot, base, cwd: rel && !rel.startsWith('..') ? join(dir, rel) : dir };
}

/** Remove a worktree that ended with nothing in it; keep one with work. */
async function settleWorktree(wt: NonNullable<TaskState['worktree']>): Promise<'removed' | 'kept'> {
  try {
    const status = await run('git', ['-C', wt.path, 'status', '--porcelain'], { encoding: 'utf8', timeout: 10_000 });
    if (!wt.base) return 'kept';
    const ahead = await run('git', ['-C', wt.path, 'rev-list', '--count', `${wt.base}..HEAD`], { encoding: 'utf8', timeout: 10_000 });
    const dirty = status.stdout.split('\n').filter((l) => l.trim() && !/ node_modules$/.test(l)).length > 0;
    if (!dirty && Number(ahead.stdout.trim() || '0') === 0) {
      await run('git', ['-C', wt.repoRoot, 'worktree', 'remove', '--force', wt.path], { timeout: 30_000 });
      await run('git', ['-C', wt.repoRoot, 'branch', '-D', wt.branch], { timeout: 10_000 }).catch(() => undefined);
      return 'removed';
    }
  } catch {
    /* keep it when unsure: the work may be in there */
  }
  return 'kept';
}

// ---------------------------------------------------------------------------
// Running one
// ---------------------------------------------------------------------------

export type StartTaskInput = {
  description: string;
  prompt: string;
  model?: TaskModel;
  isolation?: 'worktree';
};

function newTaskId(): string {
  return `task-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** Start a task; returns its state, or an error sentence. */
export async function startBackgroundTask(
  deps: BackgroundTaskDeps,
  input: StartTaskInput,
): Promise<{ ok: true; task: TaskState } | { ok: false; error: string }> {
  const live = backgroundTasksOf(deps.sessionId).filter((t) => t.status === 'running');
  if (live.length >= BACKGROUND_TASK_MAX_PER_SESSION) {
    return { ok: false, error: `${live.length} background tasks are already running in this session (limit ${BACKGROUND_TASK_MAX_PER_SESSION}). Wait for one to report, or stop one.` };
  }
  const id = newTaskId();
  let cwd = deps.cwd;
  let worktree: TaskState['worktree'];
  if (input.isolation === 'worktree') {
    if (!cwd) return { ok: false, error: 'isolation "worktree" needs an open project.' };
    try {
      const wt = await (deps.makeWorktree ?? makeTaskWorktree)(cwd, id);
      worktree = { path: wt.path, branch: wt.branch, repoRoot: wt.repoRoot, ...(wt.base ? { base: wt.base } : {}) };
      cwd = wt.cwd;
    } catch (e) {
      return { ok: false, error: `could not create a git worktree: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  const task: TaskState = {
    id,
    sessionId: deps.sessionId,
    description: input.description.slice(0, 120),
    startedAt: Date.now(),
    status: 'running',
    controller: new AbortController(),
    toolCalls: 0,
    cwd,
    projectCwd: deps.cwd || cwd,
    activity: [],
    ...(worktree ? { worktree } : {}),
    ...(input.model ? { model: input.model } : {}),
  };
  // THE TASK'S SESSION EXISTS BEFORE THE TOOL RETURNS (2026-12-17). Its id goes
  // into the tool result, which the transcript keeps, so the conversation can
  // show what the task wrote — live, and again after a restart, when this
  // process's task map is gone and the child transcript is the only record.
  if (!deps.runTask) {
    try {
      task.childSessionId = deps.nested.store.createSession(
        deps.nested.model.providerId,
        delegatedSessionTitle('background-task', input.prompt),
        cwd,
        { parentSessionId: deps.sessionId },
      ).sessionId;
    } catch {
      /* runNestedTurn opens one itself */
    }
  }
  tasks.set(id, task);
  logActivity('background_task', { sessionId: deps.sessionId, taskId: id, event: 'started', description: task.description, worktree: !!worktree, ...(input.model ? { model: input.model } : {}) });
  void runTask(deps, task, briefFor(input.prompt, task), task.childSessionId);
  return { ok: true, task };
}

/** The brief, plus the facts of where the task runs. */
function briefFor(prompt: string, task: TaskState): string {
  const where = task.worktree
    ? `\n\nYou work in a git worktree at ${task.cwd} (branch ${task.worktree.branch}), separate from the user's checkout at ${task.worktree.repoRoot}. ` +
      'Only the top-level node_modules is linked in; link others from the main checkout if a check needs them. ' +
      'Commit your work on this branch when it is done (the caller merges it); never push.'
    : '';
  return `${prompt}${where}`;
}

/** Continue a finished task in its own session. */
export function messageBackgroundTask(deps: BackgroundTaskDeps, id: string, message: string): { ok: true } | { ok: false; error: string } {
  const task = tasks.get(id);
  if (!task || task.sessionId !== deps.sessionId) return { ok: false, error: `no task ${id} in this session.` };
  if (task.status === 'running') return { ok: false, error: `task ${id} is still running; message it after it reports.` };
  if (!task.childSessionId) return { ok: false, error: `task ${id} has no session to continue.` };
  task.status = 'running';
  task.endedAt = undefined;
  task.controller = new AbortController();
  task.startedAt = Date.now();
  logActivity('background_task', { sessionId: deps.sessionId, taskId: id, event: 'continued' });
  void runTask(deps, task, message, task.childSessionId);
  return { ok: true };
}

export function stopBackgroundTask(sessionId: string, id: string): boolean {
  const task = tasks.get(id);
  if (!task || task.sessionId !== sessionId || task.status !== 'running') return false;
  task.controller.abort();
  return true;
}

async function runTask(deps: BackgroundTaskDeps, task: TaskState, brief: string, continueSession?: string): Promise<void> {
  const started = Date.now();
  const timer = setTimeout(() => task.controller.abort(), BACKGROUND_TASK_MAX_MS);
  timer.unref?.();
  const signal = task.controller.signal;
  const gate: Gate = (call: ToolCall) => deps.gate(call.subagent ? call : { ...call, subagent: { agentId: `naby-task-${task.id}` } });
  const onEvent = (ev: EngineEvent) => {
    const e = ev as unknown as Record<string, unknown>;
    if (e.kind === 'tool_request' || e.kind === 'tool_call') {
      task.toolCalls += 1;
      const line = toolActivityLine(String(e.toolName ?? 'tool'), e.input);
      task.lastActivity = line;
      task.lastActivityAt = Date.now();
      pushActivity(task, 'tool', line);
    } else if (e.kind === 'tool_result' && e.isError === true) {
      pushActivity(task, 'error', `${String(e.toolName ?? 'tool')}: ${outputText(e.output).slice(0, 300)}`);
    } else if (e.kind === 'text' && e.role === 'assistant' && typeof e.text === 'string' && !e.partial) {
      task.lastActivity = e.text.slice(0, 160);
      task.lastActivityAt = Date.now();
      pushActivity(task, 'text', e.text.slice(0, 600));
    }
  };
  let out: { ok: boolean; text: string; error?: string; sessionId?: string };
  try {
    out = deps.runTask
      ? await deps.runTask({ task: brief, gate, signal, cwd: task.cwd, onEvent, ...(continueSession ? { sessionId: continueSession } : {}) })
      : await runNestedTurn(
          {
            ...deps.nested,
            ...(task.model ? { model: { ...deps.nested.model, model: task.model } } : {}),
            gate,
            signal,
            toolSchemas: deps.toolSchemas,
            executors: deps.executors,
            cwd: task.cwd,
            parentSessionId: task.sessionId,
            onEvent,
          },
          {
            spec: { name: 'background-task', systemPrompt: TASK_AGENT_SYSTEM_PROMPT },
            task: brief,
            ...(continueSession ? { sessionId: continueSession } : {}),
          },
        );
  } catch (e) {
    out = { ok: false, text: '', error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
  if (out.sessionId) task.childSessionId = out.sessionId;
  task.endedAt = Date.now();
  task.status = signal.aborted ? 'stopped' : out.ok ? 'done' : 'failed';
  if (out.error) pushActivity(task, 'error', out.error.slice(0, 300));
  const minutes = Math.max(0, Math.round((task.endedAt - started) / 60000));
  const worktreeOutcome = task.worktree ? await settleWorktree(task.worktree) : undefined;

  let path = '';
  try {
    const dir = join(nabyHomeDir(), 'tasks');
    mkdirSync(dir, { recursive: true });
    path = join(dir, `${task.id}.md`);
    writeFileSync(
      path,
      [
        `# Background task ${task.id}: ${task.description}`,
        '',
        `- status: ${task.status} after ${minutes} min, ${task.toolCalls} tool call(s)`,
        `- working directory: ${task.cwd}`,
        ...(task.worktree
          ? [`- worktree: ${task.worktree.path} on branch ${task.worktree.branch} (${worktreeOutcome === 'removed' ? 'removed — no changes' : 'kept — merge or remove it'})`]
          : []),
        ...(out.error ? [`- error: ${out.error}`] : []),
        '',
        '## The task agent’s final answer',
        '',
        out.text || '(none)',
        '',
      ].join('\n'),
    );
    task.reportPath = path;
  } catch {
    /* the report turn still carries the essentials */
  }
  logActivity('background_task', {
    sessionId: task.sessionId,
    taskId: task.id,
    event: 'ended',
    status: task.status,
    toolCalls: task.toolCalls,
    durationMs: task.endedAt - started,
    ...(worktreeOutcome ? { worktree: worktreeOutcome } : {}),
  });

  const prompt = [
    `${TASK_REPORT_PREFIX}${task.id} ("${task.description}") has ended: ${task.status} after ${minutes} min.`,
    `  report: ${path || '(not written)'}`,
    ...(task.worktree && worktreeOutcome === 'kept'
      ? [`  its work is on branch ${task.worktree.branch} in the worktree ${task.worktree.path}; merge it into the user's checkout when it is right, then remove the worktree.`]
      : []),
    '',
    'Read the report before you say anything about it, and check what it claims against the files it names — it is a report, not proof.',
    'Then carry on with the user\'s request from where this leaves it: fix what is within the request, and tell the user briefly what happened and what is next.',
    `To give the same task more work with its context kept, use ${MESSAGE_TASK_TOOL}.`,
    'The user did not send this message; it is the task reporting back.',
    REPORT_LANGUAGE_LINE,
  ].join('\n');
  for (let attempt = 1; attempt <= REPORT_MAX_ATTEMPTS; attempt++) {
    reserveRun(task.sessionId);
    try {
      const outcome = await (deps.dispatchReport ?? defaultDispatch)({ sessionId: task.sessionId, prompt, cwd: deps.cwd });
      if (outcome.ok) return;
      releaseRun(task.sessionId);
      if (outcome.status !== 409) return;
    } catch {
      releaseRun(task.sessionId);
      return;
    }
    await new Promise((r) => setTimeout(r, REPORT_RETRY_MS));
  }
}

function pushActivity(task: TaskState, kind: TaskActivity['kind'], text: string): void {
  const t = text.trim();
  if (!t) return;
  task.activity.push({ at: Date.now(), kind, text: t });
  if (task.activity.length > TASK_ACTIVITY_MAX) task.activity.splice(0, task.activity.length - TASK_ACTIVITY_MAX);
}

/** "Bash git status", "Read src/a.ts" — the tool and the one argument that says what it did. */
export function toolActivityLine(toolName: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const pick = ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description', 'prompt'].map((k) => i[k]).find((v) => typeof v === 'string' && v.trim());
  const arg = typeof pick === 'string' ? pick.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return arg ? `${toolName} ${arg}` : toolName;
}

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  const o = output as { text?: unknown; content?: unknown } | undefined;
  if (typeof o?.text === 'string') return o.text;
  if (typeof o?.content === 'string') return o.content;
  try {
    return JSON.stringify(output ?? '');
  } catch {
    return '';
  }
}

/** A task as the jobs panel lists it, in the shape of a job row. */
export type TaskJobRow = {
  id: string;
  kind: 'task';
  command: string;
  cwd: string;
  status: 'running' | 'succeeded' | 'failed' | 'killed';
  startedAt: number;
  endedAt?: number;
  lastOutputAt?: number;
  toolCalls: number;
  lastActivity?: string;
  sessionId: string;
};

function taskRow(t: TaskState): TaskJobRow {
  return {
    id: t.id,
    kind: 'task',
    command: t.description,
    cwd: t.projectCwd ?? t.cwd,
    status: t.status === 'running' ? 'running' : t.status === 'done' ? 'succeeded' : t.status === 'stopped' ? 'killed' : 'failed',
    startedAt: t.startedAt,
    ...(t.endedAt ? { endedAt: t.endedAt } : {}),
    ...(t.lastActivityAt ? { lastOutputAt: t.lastActivityAt } : {}),
    toolCalls: t.toolCalls,
    ...(t.lastActivity ? { lastActivity: t.lastActivity } : {}),
    sessionId: t.sessionId,
  };
}

/** Every task this process knows, for /api/jobs: running ones and the recently ended. */
export function listBackgroundTaskRows(): { running: TaskJobRow[]; recent: TaskJobRow[] } {
  const all = [...tasks.values()].map(taskRow).sort((a, b) => b.startedAt - a.startedAt);
  return { running: all.filter((r) => r.status === 'running'), recent: all.filter((r) => r.status !== 'running').slice(0, 30) };
}

/** One task's progress for the detail view. */
export function backgroundTaskDetail(id: string): (TaskJobRow & { activity: TaskActivity[]; reportPath?: string; worktree?: string }) | undefined {
  const t = tasks.get(id);
  if (!t) return undefined;
  return { ...taskRow(t), activity: t.activity.slice(), ...(t.reportPath ? { reportPath: t.reportPath } : {}), ...(t.worktree ? { worktree: t.worktree.path } : {}) };
}

/**
 * A task's steps read back from its own session, for when the task is no longer
 * in this process (the app restarted, or it ended long ago). The same lines the
 * live view shows: each tool call, each thing the agent said, each error. The
 * first user row is the brief, which the conversation already holds, so it is
 * left out.
 */
export function activityFromTranscript(messages: readonly unknown[]): TaskActivity[] {
  const out: TaskActivity[] = [];
  for (const raw of messages) {
    const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = typeof m.at === 'number' ? m.at : 0;
    if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content.trim() : '';
      if (text) out.push({ at, kind: 'text', text: text.slice(0, 600) });
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
      for (const c of calls) {
        const call = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
        out.push({ at, kind: 'tool', text: toolActivityLine(String(call.toolName ?? 'tool'), call.input) });
      }
    } else if (m.role === 'tool') {
      const o = (m.output && typeof m.output === 'object' ? m.output : {}) as Record<string, unknown>;
      if (o.isError === true) out.push({ at, kind: 'error', text: `${String(m.toolName ?? 'tool')}: ${outputText(o).slice(0, 300)}` });
    }
  }
  return out.slice(-TASK_ACTIVITY_MAX);
}

const REPORT_MAX_ATTEMPTS = 20;
const REPORT_RETRY_MS = 30_000;

async function defaultDispatch(input: { sessionId: string; prompt: string; cwd: string }) {
  const [{ dispatchChat }, { nabySpec }] = await Promise.all([import('../engines/orchestrator'), import('../engines/naby')]);
  const outcome = await dispatchChat(nabySpec, { source: JOB_REPORT_SOURCE, prompt: input.prompt, sessionId: input.sessionId, cwd: input.cwd, engine: 'naby' });
  return outcome.ok ? { ok: true } : { ok: false, error: outcome.error, status: outcome.status };
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

const obj = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: 'object', properties, required, additionalProperties: false }) as unknown as ToolSchema['parameters'];

export const startTaskSchema: ToolSchema = {
  name: START_TASK_TOOL,
  description:
    'Start a task agent in the BACKGROUND and return at once — for work that takes more than a couple of minutes: implementing a feature across several files, a large refactor, a long investigation. ' +
    'Your turn then ends; you get a report turn when the task finishes, so do not wait for it, poll it, or do the same work yourself meanwhile. Tell the user what is running. ' +
    'The agent cannot see this conversation: write the prompt as a full brief to a capable peer — the goal, the decisions already made, what you already found (paste the key paths, line ranges and excerpts so it does not re-read them), the scope and what NOT to touch, the done-criteria and the checks to run, and what to report. ' +
    'Use isolation "worktree" when it changes code while you or another task keep working in the same repository (never copy the repository yourself). ' +
    'For a short delegation whose answer you need right now, use the Agent tool instead; for a single long shell command, naby_start_job.',
  parameters: obj(
    {
      description: { type: 'string', description: 'A short (3-8 word) label for the task.' },
      prompt: { type: 'string', description: 'The complete brief (see the tool description).' },
      model: { type: 'string', enum: ['haiku', 'sonnet', 'opus'], description: 'Optional. Default: this conversation’s model. sonnet suits a fully specified implementation; haiku a search or survey.' },
      isolation: { type: 'string', enum: ['worktree'], description: 'Optional. Run in a fresh git worktree on its own branch.' },
    },
    ['description', 'prompt'],
  ),
  // ALWAYS IN THE PROMPT, like naby_start_job: tool search defers every other
  // naby tool, and a model that cannot see this one reaches for the Agent tool
  // — which runs in the foreground — for work that should not hold the turn.
  alwaysLoad: true,
};

export const checkTaskSchema: ToolSchema = {
  name: CHECK_TASK_TOOL,
  description: 'List this session’s background tasks with status, elapsed time, tool calls and last activity — only when the user asks how a task is going. Do not poll: a finished task reports by itself.',
  parameters: obj({ id: { type: 'string', description: 'Optional task id; omit for all.' } }, []),
};

export const stopTaskSchema: ToolSchema = {
  name: STOP_TASK_TOOL,
  description: 'Stop a running background task (when the user asks, or its work is no longer wanted). It still reports, as stopped.',
  parameters: obj({ id: { type: 'string' } }, ['id']),
};

export const messageTaskSchema: ToolSchema = {
  name: MESSAGE_TASK_TOOL,
  description: 'Give a FINISHED background task more work in its own session, with everything it already read and did kept — cheaper than starting a new task and re-explaining. It runs in the background and reports again.',
  parameters: obj({ id: { type: 'string' }, message: { type: 'string' } }, ['id', 'message']),
};

function elapsed(ms: number): string {
  const m = Math.round(ms / 60000);
  return m < 1 ? `${Math.round(ms / 1000)}s` : `${m} min`;
}

export function buildBackgroundTaskTools(deps: () => BackgroundTaskDeps, sessionId: string): { toolSchemas: ToolSchema[]; executors: Record<string, Executor> } {
  const executors: Record<string, Executor> = {
    [START_TASK_TOOL]: async (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const description = typeof r.description === 'string' ? r.description.trim() : '';
      const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : '';
      if (!description || !prompt) return { content: 'description and prompt are required.', isError: true };
      const model = r.model === 'haiku' || r.model === 'sonnet' || r.model === 'opus' ? r.model : undefined;
      const started = await startBackgroundTask(deps(), {
        description,
        prompt,
        ...(model ? { model } : {}),
        ...(r.isolation === 'worktree' ? { isolation: 'worktree' as const } : {}),
      });
      if (!started.ok) return { content: started.error, isError: true };
      const t = started.task;
      return {
        content:
          `Started background task ${t.id} ("${t.description}")` +
          (t.worktree ? ` in worktree ${t.worktree.path} (branch ${t.worktree.branch})` : '') +
          '. It reports back with a turn of its own when it ends. Its steps show live in this conversation, under this call, and in the Background jobs panel. Tell the user in one line what is running, then end your turn; do not wait for it or redo its work.',
        // What the conversation's task block reads (client backgroundJobs.ts):
        // the id to ask /api/jobs about, and the child session whose transcript
        // is the record once the task is no longer in memory.
        data: { taskId: t.id, ...(t.childSessionId ? { childSessionId: t.childSessionId } : {}) },
      };
    },
    [CHECK_TASK_TOOL]: async (raw) => {
      const id = typeof (raw as { id?: unknown })?.id === 'string' ? (raw as { id: string }).id : undefined;
      const list = backgroundTasksOf(sessionId).filter((t) => !id || t.id === id);
      if (list.length === 0) return { content: id ? `No task ${id} in this session.` : 'No background tasks in this session.' };
      const now = Date.now();
      return {
        content: list
          .map(
            (t) =>
              `${t.id} — ${t.status} — "${t.description}" — ${elapsed((t.endedAt ?? now) - t.startedAt)}, ${t.toolCalls} tool call(s)` +
              (t.lastActivity ? `, last: ${t.lastActivity}${t.lastActivityAt ? ` (${elapsed(now - t.lastActivityAt)} ago)` : ''}` : '') +
              (t.reportPath ? `, report: ${t.reportPath}` : ''),
          )
          .join('\n'),
      };
    },
    [STOP_TASK_TOOL]: async (raw) => {
      const id = String((raw as { id?: unknown })?.id ?? '');
      return stopBackgroundTask(sessionId, id)
        ? { content: `Stopping ${id}; it will report as stopped.` }
        : { content: `No running task ${id} in this session.`, isError: true };
    },
    [MESSAGE_TASK_TOOL]: async (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const res = messageBackgroundTask(deps(), String(r.id ?? ''), String(r.message ?? ''));
      return res.ok
        ? { content: `Sent. Task ${String(r.id)} is running again and will report when it ends.` }
        : { content: res.error, isError: true };
    },
  };
  return { toolSchemas: [startTaskSchema, checkTaskSchema, stopTaskSchema, messageTaskSchema], executors };
}

/** Test seam. */
export function resetBackgroundTasksForTests(): void {
  for (const t of tasks.values()) t.controller.abort();
  tasks.clear();
}
