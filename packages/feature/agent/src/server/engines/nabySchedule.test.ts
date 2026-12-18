import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNabySpec, getStore } from './naby';
import { resolveApproval } from '../lib/approvalRegistry';
import type { RunCtx, RunEvent } from './types';

/**
 * SCHEDULED TASKS FROM A CONVERSATION, WIRED (specs/scheduled-tasks.md §2.6–§2.8)
 * through the production `createNabySpec` with a scripted model: which turns get
 * which schedule tools, what a late scheduled turn is told, and that a create
 * asks on a card written in sentences before the task exists. The store is the
 * throwaway one vitest.setup.ts points at.
 */

type Call = { tools: string[]; system: string };
type Step = { tool?: { id: string; name: string; input: Record<string, unknown> }; text?: string };

function scriptedModel(steps: Step[], calls: Call[]) {
  let i = 0;
  return {
    specificationVersion: 'v4' as const,
    provider: 'mock',
    modelId: 'claude-sonnet-4-5',
    supportedUrls: {},
    async doGenerate(options: { prompt: { role: string; content: unknown }[]; tools?: { name: string }[] }) {
      const system = options.prompt
        .filter((m) => m.role === 'system')
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n');
      calls.push({ tools: (options.tools ?? []).map((t) => t.name), system });
      const usage = {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      };
      const step = steps[Math.min(i, Math.max(0, steps.length - 1))] ?? { text: 'ok.' };
      i += 1;
      if (step.tool) {
        return {
          content: [{ type: 'tool-call' as const, toolCallId: step.tool.id, toolName: step.tool.name, input: JSON.stringify(step.tool.input) }],
          finishReason: { unified: 'tool-calls' as const, raw: 'tool_use' },
          usage,
          warnings: [] as never[],
        };
      }
      return {
        content: [{ type: 'text' as const, text: step.text ?? 'ok.' }],
        finishReason: { unified: 'stop' as const, raw: 'end_turn' },
        usage,
        warnings: [] as never[],
      };
    },
    async doStream() {
      throw new Error('not used');
    },
  };
}

function harness(sessionId: string, prompt: string, cwd: string, params: Record<string, unknown> = {}) {
  const events: RunEvent[] = [];
  let key = sessionId;
  const ctx: RunCtx = {
    prompt,
    images: undefined,
    cwd,
    sessionId,
    params: { prompt, engine: 'naby', model: 'claude-sonnet-4-5', ...params },
    signal: new AbortController().signal,
    emit(event: RunEvent) {
      events.push(event);
    },
    rekey(id: string) {
      key = id;
    },
    currentKey() {
      return key;
    },
  };
  return { ctx, events };
}

const CREATE = 'naby_schedule_create';
const UPDATE = 'naby_schedule_update';
const LIST = 'naby_schedule_list';
const DONE = 'naby_schedule_done';

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'naby-schedule-engine-'));
});

describe('which turn gets which schedule tool (§2.6)', () => {
  it('a person’s turn: list, create, update — no done', async () => {
    const { sessionId } = getStore().createSession('', 'A', cwd);
    const calls: Call[] = [];
    const spec = createNabySpec({ resolveModel: () => scriptedModel([{ text: 'hi' }], calls) as never });
    await spec.runner.run(harness(sessionId, 'hello', cwd).ctx);
    expect(calls[0]!.tools).toEqual(expect.arrayContaining([LIST, CREATE, UPDATE]));
    expect(calls[0]!.tools).not.toContain(DONE);
  });

  it('a late scheduled turn with a stop condition: list and done only, and it is told why it is late and what ends it', async () => {
    const { sessionId } = getStore().createSession('', 'B', cwd);
    const calls: Call[] = [];
    const spec = createNabySpec({ resolveModel: () => scriptedModel([{ text: 'done' }], calls) as never });
    const dueAt = Date.now() - 3 * 60 * 60_000;
    await spec.runner.run(
      harness(sessionId, 'check the contract', cwd, {
        source: 'scheduled',
        scheduled: { taskId: 'task-z', dueAt, lateBy: 3 * 60 * 60_000, until: 'the contract is signed' },
      }).ctx,
    );
    expect(calls[0]!.tools).toEqual(expect.arrayContaining([LIST, DONE]));
    expect(calls[0]!.tools).not.toContain(CREATE);
    expect(calls[0]!.tools).not.toContain(UPDATE);
    expect(calls[0]!.system).toContain('running late');
    expect(calls[0]!.system).toContain('the contract is signed');
  });

  it('a scheduled turn without a stop condition has no done tool and no notice when on time', async () => {
    const { sessionId } = getStore().createSession('', 'C', cwd);
    const calls: Call[] = [];
    const spec = createNabySpec({ resolveModel: () => scriptedModel([{ text: 'done' }], calls) as never });
    await spec.runner.run(
      harness(sessionId, 'daily', cwd, { source: 'scheduled', scheduled: { taskId: 'task-y', dueAt: Date.now(), lateBy: 0 } }).ctx,
    );
    expect(calls[0]!.tools).not.toContain(DONE);
    expect(calls[0]!.system).not.toContain('running late');
  });
});

describe('creating from a conversation asks on a card in sentences (§2.8)', () => {
  it('the card reads as text, and the task exists only after it is allowed', async () => {
    const { sessionId } = getStore().createSession('', 'D', cwd);
    const calls: Call[] = [];
    const spec = createNabySpec({
      resolveModel: () =>
        scriptedModel(
          [
            { tool: { id: 'c1', name: CREATE, input: { message: 'Summarize last week', type: 'cron', cron: '0 9 * * 1' } } },
            { text: 'Scheduled.' },
          ],
          calls,
        ) as never,
    });
    const { ctx, events } = harness(sessionId, 'every Monday 9am summarize last week', cwd);
    const running = spec.runner.run(ctx);
    let card: RunEvent | undefined;
    for (let i = 0; i < 400 && !card; i++) {
      card = events.find((e) => e.type === 'approval_request');
      if (!card) await new Promise((r) => setTimeout(r, 5));
    }
    expect(card).toBeDefined();
    const text = (card as { card_text?: string }).card_text ?? '';
    expect(text).toContain('cron 0 9 * * 1');
    expect(text).not.toContain('{');
    const before = getStore().listScheduledTasks().filter((r) => JSON.parse(r.data).sessionId === sessionId);
    expect(before).toHaveLength(0);
    resolveApproval((card as unknown as { approvalId: string }).approvalId, { behavior: 'allow' });
    await running;
    const after = getStore().listScheduledTasks().filter((r) => JSON.parse(r.data).sessionId === sessionId);
    expect(after).toHaveLength(1);
    expect(JSON.parse(after[0]!.data)).toMatchObject({ message: 'Summarize last week', createdBy: 'naby', cron: '0 9 * * 1' });
  });
});
