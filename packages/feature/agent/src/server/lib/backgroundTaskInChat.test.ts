import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStore, isChildSession, PROGRESS_NARRATION_RULE } from '../../../../../../../dist/naby-runtime.mjs';
import {
  activityFromTranscript,
  buildBackgroundTaskTools,
  resetBackgroundTasksForTests,
  START_TASK_TOOL,
  type BackgroundTaskDeps,
} from './backgroundTask';
import { partitionBackgroundJobs } from '../../client/backgroundJobs';
import type { ToolCallInfo } from '../../client/types';

/**
 * WHAT A BACKGROUND TASK DOES SHOWS IN THE CONVERSATION THAT STARTED IT
 * (2026-12-17). The task ran in a session of its own and the conversation showed
 * only the launch call, so the user waited with no idea what was going on. The
 * start call now carries the task's id and its session, the conversation draws a
 * task block at that call, and the block reads the task's steps — live, or from
 * the task's transcript once the app no longer holds it.
 */

beforeEach(() => resetBackgroundTasksForTests());

const CWD = '/tmp/example-project';

describe('naby_start_task in the conversation', () => {
  it('the start call returns the task id and a child session that already exists', async () => {
    const store = new SqliteStore(join(mkdtempSync(join(tmpdir(), 'naby-task-')), 'app.db'));
    const parent = store.createSession('p', 'Plan the release', CWD);
    const deps: BackgroundTaskDeps = {
      sessionId: parent.sessionId,
      cwd: CWD,
      nested: {
        store,
        // The engine fails at once; the session is opened before it runs.
        engine: { async *run() { throw new Error('no engine in this test'); } } as never,
        model: { providerId: 'p' },
      },
      gate: async () => ({ behavior: 'allow' }) as never,
      toolSchemas: [],
      executors: {},
      dispatchReport: async () => ({ ok: true }),
    };
    const { executors } = buildBackgroundTaskTools(() => deps, parent.sessionId);
    const out = await executors[START_TASK_TOOL]!({ description: 'survey the code', prompt: 'Read a.ts' }, {} as never);
    const data = (out as { data?: { taskId?: string; childSessionId?: string } }).data;
    expect(data?.taskId).toMatch(/^task-/);
    expect(data?.childSessionId).toBeTruthy();
    const child = store.getSession(data!.childSessionId!);
    expect(child && isChildSession(child)).toBe(true);
    expect(child?.parentSessionId).toBe(parent.sessionId);
  });

  it('a task no longer in memory is read back from its transcript', () => {
    const lines = activityFromTranscript([
      { role: 'user', content: 'the brief', at: 1 },
      { role: 'assistant', content: 'Checking the layout first.', toolCalls: [{ toolCallId: 'a', toolName: 'Bash', input: { command: 'ls src' } }], at: 2 },
      { role: 'tool', toolCallId: 'a', toolName: 'Bash', output: { content: 'boom', isError: true }, at: 3 },
    ]);
    expect(lines.map((l) => [l.kind, l.text])).toEqual([
      ['text', 'Checking the layout first.'],
      ['tool', 'Bash ls src'],
      ['error', 'Bash: boom'],
    ]);
  });

  it('the conversation draws the start call as a task block that knows its session', () => {
    const call = {
      id: 'c1',
      name: START_TASK_TOOL,
      input: { description: 'survey the code', prompt: 'Read a.ts' },
      result: 'Started background task task-abc',
      resultData: { taskId: 'task-abc', childSessionId: 's-child' },
    } as unknown as ToolCallInfo;
    const live = partitionBackgroundJobs([call], [], { turnEnded: false });
    expect(live.calls).toEqual([]);
    expect(live.jobs).toHaveLength(1);
    expect(live.jobs[0]).toMatchObject({ id: 'task-abc', kind: 'task', childSessionId: 's-child', status: 'running', description: 'survey the code' });
    // The turn that started it ends at once; without the app's own record the
    // block does not claim the task is still running.
    expect(partitionBackgroundJobs([call], [], { turnEnded: true }).jobs[0]?.status).toBe('unknown');
    // With the record, the record decides.
    expect(
      partitionBackgroundJobs([call], [], { turnEnded: true, jobStore: { 'task-abc': { status: 'running' } } }).jobs[0]?.status,
    ).toBe('running');
  });
});

describe('a turn says what it is doing', () => {
  it('every non-round turn carries the progress rule', () => {
    expect(PROGRESS_NARRATION_RULE).toMatch(/every 5 to 8 tool calls/);
    const engine = readFileSync(join(__dirname, '../engines/naby.ts'), 'utf8');
    expect(engine).toContain('roundMode ? undefined : PROGRESS_NARRATION_RULE');
  });

  it('a folded run of calls in the live turn still shows its latest call', () => {
    const bubble = readFileSync(join(__dirname, '../../client/MessageBubble.tsx'), 'utf8');
    expect(bubble).toContain('data-testid="tool-calls-live-peek"');
    expect(bubble).toContain('live={inFlightTurn && segIndex === renderSegments.length - 1}');
  });

  it('a running task block shows its newest steps without a click', () => {
    const block = readFileSync(join(__dirname, '../../client/BackgroundJobBlock.tsx'), 'utf8');
    expect(block).toContain('activity.slice(-TASK_PEEK_LINES)');
    expect(block).toContain('fetchJobDetail(job.id, job.childSessionId)');
  });
});
