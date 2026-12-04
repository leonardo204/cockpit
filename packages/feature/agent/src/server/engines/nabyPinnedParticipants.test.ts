import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNabySpec, getStore } from './naby';
import { PARTICIPANTS_PINNED_KEY, setParticipantPinned } from '../lib/participants';
import type { RunCtx, RunEvent } from './types';

/**
 * PINNED PARTICIPANTS JOIN A NEW CONVERSATION (specs/multi-agent-chat.md §8.16)
 * — through the production `createNabySpec`: the first turn of a chat mints the
 * session and seats the pinned participants before routing reads the roster.
 * A turn in an existing session seats nobody.
 */

const work = mkdtempSync(join(tmpdir(), 'naby-pins-'));

function scriptedModel() {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  };
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }], finishReason: { unified: 'stop' as const, raw: 'end_turn' }, usage, warnings: [] as never[] });
  return {
    specificationVersion: 'v4' as const,
    provider: 'mock',
    modelId: 'claude-sonnet-4-5',
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown }) {
      const prompt = options.prompt as { role: string; content: unknown }[];
      const sys = prompt.find((m) => m.role === 'system');
      const system = sys && typeof sys.content === 'string' ? sys.content : '';
      if (system.includes('Decide who should respond')) return text('{"action":"end","reason":"done"}');
      return text('naby here.');
    },
    async doStream() {
      throw new Error('not used');
    },
  };
}

async function turn(sessionId: string | undefined, prompt: string) {
  let key = sessionId ?? '';
  const events: RunEvent[] = [];
  const ctx: RunCtx = {
    prompt,
    images: undefined,
    cwd: work,
    sessionId: sessionId as string,
    params: { prompt, engine: 'naby', model: 'claude-sonnet-4-5' },
    signal: new AbortController().signal,
    emit: (e: RunEvent) => events.push(e),
    rekey(id: string) {
      key = id;
    },
    currentKey: () => key,
  };
  await createNabySpec({ resolveModel: () => scriptedModel() as never }).runner.run(ctx);
  return key;
}

let seq = 0;
function participant() {
  seq += 1;
  return getStore().putAgent({
    name: `pinned${seq}`,
    kind: 'participant',
    description: 'Reviews.',
    systemPrompt: 'You review.',
    toolRefs: [],
    memoryScope: 'session',
    autonomy: { escalation: 'inline' },
    profile: {
      displayName: `Pinned ${seq}`,
      avatar: { kind: 'emoji', value: '📌' },
      color: '#0ea5e9',
      knowledge: [],
      guardrails: {},
      mcpServers: [],
      skills: [],
    },
  });
}

const roster = (sid: string) =>
  getStore()
    .listSessionParticipants(sid)
    .filter((r) => r.status === 'active')
    .map((r) => r.agentId);

afterEach(() => {
  const store = getStore();
  for (const a of store.listAgents()) if (a.kind === 'participant') store.removeAgent(a.id);
  store.setSetting(PARTICIPANTS_PINNED_KEY, '');
});

describe('pinned participants', () => {
  it('the first turn of a new chat seats them in the session it mints', async () => {
    const p = participant();
    setParticipantPinned(getStore(), p.id, true);
    const sid = await turn(undefined, 'hello');
    expect(sid).toBeTruthy();
    expect(roster(sid)).toEqual([p.id]);
  });

  it('a turn in an existing session seats nobody', async () => {
    const p = participant();
    const { sessionId } = getStore().createSession('', 'old', work);
    setParticipantPinned(getStore(), p.id, true);
    await turn(sessionId, 'hello again');
    expect(roster(sessionId)).toEqual([]);
  });
});
