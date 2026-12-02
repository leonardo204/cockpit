import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNabySpec, getStore } from './naby';
import { appendAttachedFiles } from '../../shared/attachedFiles';
import type { RunCtx, RunEvent } from './types';

/**
 * A FILE THE USER ATTACHED IS READABLE OUTSIDE THE PROJECT
 * (specs/chat-file-attachments.md §3.4) — through the production
 * `createNabySpec` on the ai-sdk path, whose `read_file` refuses anything
 * outside the open project unless it is a read root.
 */

type Step = { tool?: { name: string; input: unknown } ; text?: string };

function stepModel(steps: Step[], prompts: string[]) {
  const usage = {
    inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 },
  };
  let i = 0;
  return {
    specificationVersion: 'v4' as const,
    provider: 'mock',
    modelId: 'claude-sonnet-4-5',
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown }) {
      prompts.push(JSON.stringify(options.prompt));
      const step = steps[Math.min(i, steps.length - 1)]!;
      i += 1;
      if (step.tool) {
        return {
          content: [
            { type: 'tool-call' as const, toolCallId: `c${i}`, toolName: step.tool.name, input: JSON.stringify(step.tool.input) },
          ],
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

function ctxFor(sessionId: string, prompt: string, cwd: string): RunCtx {
  let key = sessionId;
  return {
    prompt,
    images: undefined,
    cwd,
    sessionId,
    params: { prompt, engine: 'naby', model: 'claude-sonnet-4-5', cwd },
    signal: new AbortController().signal,
    emit(_e: RunEvent) {},
    rekey(id: string) {
      key = id;
    },
    currentKey() {
      return key;
    },
  };
}

describe('attached files are read roots for the file tools', () => {
  let base: string;
  let project: string;
  let outside: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'naby-attached-'));
    project = join(base, 'project');
    outside = join(base, 'downloads');
    mkdirSync(project);
    mkdirSync(outside);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const readTurn = async (prompt: string, target: string) => {
    const store = getStore();
    const { sessionId } = store.createSession('', 'attached');
    const prompts: string[] = [];
    const spec = createNabySpec({
      resolveModel: () =>
        stepModel([{ tool: { name: 'read_file', input: { path: target } } }, { text: 'read it.' }], prompts) as never,
    });
    await spec.runner.run(ctxFor(sessionId, prompt, project));
    return prompts;
  };

  it('an attached file outside the project can be read', async () => {
    const file = join(outside, 'notes.txt');
    writeFileSync(file, 'ATTACHED-CONTENT-42');
    const prompts = await readTurn(appendAttachedFiles('읽어 줘', [{ path: file }]), file);
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    expect(prompts[prompts.length - 1]).toContain('ATTACHED-CONTENT-42');
  });

  it('a file outside the project that was NOT attached is still refused', async () => {
    const file = join(outside, 'secret.txt');
    writeFileSync(file, 'NOT-ATTACHED-99');
    const other = join(outside, 'other.txt');
    writeFileSync(other, 'x');
    const prompts = await readTurn(appendAttachedFiles('읽어 줘', [{ path: other }]), file);
    const last = prompts[prompts.length - 1]!;
    expect(last).not.toContain('NOT-ATTACHED-99');
    expect(last).toContain('outside the open project folder');
  });
});
