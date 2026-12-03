import { describe, it, expect, afterEach, afterAll } from 'vitest';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNabySpec, getStore } from './naby';
import { resolveApproval } from '../lib/approvalRegistry';
import { clearAgyStatusCache } from '../lib/agyConnection';
import { shutdownAgy, type Agent, type ParticipantProfile } from '../../../../../../../dist/naby-runtime.mjs';
import type { RunCtx, RunEvent } from './types';

/**
 * A PARTICIPANT RUN BY ANTIGRAVITY CLI, WIRED (specs/agy-subagent.md §4.3, §4.4)
 * — through the production `createNabySpec`. agy is replaced by the runtime's
 * scripted ACP agent (src/spikes/fixtures/fake-acp-agent.mjs) behind an
 * executable wrapper set as the binary path, so the real `AgyAcpEngine`, the
 * real participant gate and the real approval card are what run.
 */

const naby = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../../../..');
const work = mkdtempSync(join(tmpdir(), 'naby-agy-part-'));
const LOG = join(work, 'agent.log');
const BIN = join(work, 'agy');
writeFileSync(BIN, `#!/bin/sh\nexec "${process.execPath}" "${join(naby, 'src/spikes/fixtures/fake-acp-agent.mjs')}"\n`);
chmodSync(BIN, 0o755);
process.env.FAKE_ACP_LOG = LOG;
writeFileSync(LOG, '');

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
      if (/You are @\S+ \(/.test(system)) throw new Error('an agy participant must not reach naby’s model');
      return text('naby here.');
    },
    async doStream() {
      throw new Error('not used');
    },
  };
}

function harness(sessionId: string, prompt: string, onEmit?: (e: RunEvent) => void) {
  const events: RunEvent[] = [];
  let key = sessionId;
  const ctx: RunCtx = {
    prompt,
    images: undefined,
    cwd: work,
    sessionId,
    params: { prompt, engine: 'naby', model: 'claude-sonnet-4-5' },
    signal: new AbortController().signal,
    emit(e: RunEvent) {
      events.push(e);
      onEmit?.(e);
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

const profile: ParticipantProfile = {
  displayName: 'Gem',
  avatar: { kind: 'emoji', value: '💎' },
  color: '#0ea5e9',
  knowledge: [],
  guardrails: {},
  mcpServers: [],
  skills: [],
  permission: { level: 'read', approval: 'auto' },
  runner: { kind: 'agy', model: 'fake-low' },
};

let seq = 0;
function agyParticipant(): Agent {
  seq += 1;
  return getStore().putAgent({
    name: `gem${seq}`,
    kind: 'participant',
    description: 'Researches on agy.',
    systemPrompt: 'You research.',
    toolRefs: [],
    memoryScope: 'session',
    autonomy: { escalation: 'inline' },
    profile,
  });
}

async function speak(p: Agent, prompt: string, onEmit?: (e: RunEvent) => void) {
  const store = getStore();
  const { sessionId } = store.createSession('', 'agy');
  store.putSessionParticipant(sessionId, p.id, { status: 'active', addedBy: 'user' });
  const spec = createNabySpec({ resolveModel: () => scriptedModel() as never });
  const h = harness(sessionId, prompt, onEmit);
  await spec.runner.run(h.ctx);
  const spoken = store
    .getMessages(sessionId)
    .filter((m) => m.role === 'assistant' && 'speaker' in m && m.speaker?.agentId === p.id)
    .map((m) => (m as { content: string }).content);
  return { events: h.events, spoken };
}

function connectAgy(path = BIN) {
  getStore().setSetting('agy.binaryPath', path);
  clearAgyStatusCache();
}

afterEach(() => {
  const store = getStore();
  for (const a of store.listAgents()) if (a.kind === 'participant') store.removeAgent(a.id);
  store.setSetting('agy.binaryPath', '');
});
afterAll(() => shutdownAgy());

describe('a participant whose runner is agy', () => {
  it('@name hands the work to agy: the reply is agy’s, with the participant’s system prompt and model', async () => {
    connectAgy();
    const p = agyParticipant();
    const { spoken } = await speak(p, `@${p.name} summarise the repo`);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatch(/turn 1: User: @gem\d+ summarise the repo/);
    expect(spoken[0]).toContain('You research.');
    expect(readFileSync(LOG, 'utf8')).toContain('MODEL fake-low');
  });

  it('a write outside its level asks on the card, naming the participant; a refusal keeps the file unwritten', async () => {
    connectAgy();
    const p = agyParticipant();
    const { events, spoken } = await speak(p, `@${p.name} write b.txt`, (e) => {
      if (e.type === 'approval_request') setTimeout(() => resolveApproval(String(e.approvalId), { behavior: 'deny', reason: 'no' }), 0);
    });
    const asks = events.filter((e) => e.type === 'approval_request');
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ tool_name: 'Write', source: 'participant_outside', speaker: { id: p.id } });
    expect(readFileSync(LOG, 'utf8')).not.toContain('WROTE');
    expect(spoken.join('\n')).toContain('not allowed');
  });

  it('allowed on the card, the write runs', async () => {
    connectAgy();
    writeFileSync(LOG, '');
    const p = agyParticipant();
    const { spoken } = await speak(p, `@${p.name} write b.txt`, (e) => {
      if (e.type === 'approval_request') setTimeout(() => resolveApproval(String(e.approvalId), { behavior: 'allow' }), 0);
    });
    expect(readFileSync(LOG, 'utf8')).toContain('WROTE');
    expect(spoken.join('\n')).toContain('done');
  });

  it('with agy not found, the speech says so instead of running', async () => {
    connectAgy(join(work, 'missing-agy'));
    writeFileSync(LOG, '');
    const p = agyParticipant();
    const { events, spoken } = await speak(p, `@${p.name} hello`);
    expect(readFileSync(LOG, 'utf8')).not.toContain('PROMPT');
    expect(JSON.stringify(events) + spoken.join('\n')).toContain('was not found');
  });
});
