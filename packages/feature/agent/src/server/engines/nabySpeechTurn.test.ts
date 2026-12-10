import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNabySpec, getStore } from './naby';
import { toChatMessages } from '../api/session/toChatMessages';
import type { RuntimeMessage } from '../../../../../../../dist/naby-runtime.mjs';
import type { RunCtx, RunEvent } from './types';

/**
 * A DICTATED TURN, WIRED (specs/speech-input.md §6) — through the production
 * `createNabySpec` with a scripted model: the corrected text is what the model
 * receives and what the user row stores, the recogniser's original rides on the
 * row as `speech`, and a reload hands it back to the bubble. A malformed `speech`
 * field and a cross-session turn store nothing extra.
 */

function scriptedModel(prompts: string[]) {
  return {
    specificationVersion: 'v4' as const,
    provider: 'mock',
    modelId: 'claude-sonnet-4-5',
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown }) {
      prompts.push(JSON.stringify(options.prompt));
      return {
        content: [{ type: 'text' as const, text: 'ok.' }],
        finishReason: { unified: 'stop' as const, raw: 'end_turn' },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [] as never[],
      };
    },
    async doStream() {
      throw new Error('not used');
    },
  };
}

function ctxFor(sessionId: string, prompt: string, cwd: string, params: Record<string, unknown>): RunCtx {
  let key = sessionId;
  return {
    prompt,
    images: undefined,
    cwd,
    sessionId,
    params: { prompt, engine: 'naby', model: 'claude-sonnet-4-5', ...params },
    signal: new AbortController().signal,
    emit(_event: RunEvent) {},
    rekey(id: string) {
      key = id;
    },
    currentKey() {
      return key;
    },
  };
}

const RAW = '콘플루언스 문서 요약해서 지라 티켓으로 만들어줘';
const FIXED = 'Confluence 문서 요약해서 Jira 티켓으로 만들어줘';

describe('a dictated turn', () => {
  it('stores the corrected text with the original as `speech`, and a reload keeps it', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'naby-speech-turn-'));
    const store = getStore();
    const { sessionId } = store.createSession('', 'voice', cwd);
    const prompts: string[] = [];
    const spec = createNabySpec({ resolveModel: () => scriptedModel(prompts) as never });
    await spec.runner.run(ctxFor(sessionId, FIXED, cwd, { speech: { raw: RAW, status: 'applied' } }));

    expect(prompts[0]).toContain(FIXED);
    expect(prompts[0]).not.toContain(RAW);
    const user = (store.getMessages(sessionId) as RuntimeMessage[]).find((m) => m.role === 'user') as Extract<
      RuntimeMessage,
      { role: 'user' | 'assistant' }
    >;
    expect(user.content).toBe(FIXED);
    expect(user.speech).toEqual({ raw: RAW, status: 'applied' });
    expect(toChatMessages(store.getMessages(sessionId) as RuntimeMessage[])[0]).toMatchObject({
      role: 'user',
      content: FIXED,
      speech: { raw: RAW, status: 'applied' },
    });
  });

  it('ignores a malformed speech field', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'naby-speech-turn-'));
    const store = getStore();
    const { sessionId } = store.createSession('', 'voice', cwd);
    const spec = createNabySpec({ resolveModel: () => scriptedModel([]) as never });
    await spec.runner.run(ctxFor(sessionId, FIXED, cwd, { speech: { raw: RAW, status: 'pending' } }));
    const user = (store.getMessages(sessionId) as RuntimeMessage[]).find((m) => m.role === 'user') as { speech?: unknown };
    expect(user.speech).toBeUndefined();
  });
});
