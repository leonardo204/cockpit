import { describe, it, expect } from 'vitest';
import { getStore } from '../../engines/naby';
import { toChatMessages } from './toChatMessages';
import { runTurn, type Engine, type EngineEvent } from '../../../../../../../../dist/naby-runtime.mjs';

/**
 * THE SUBAGENT'S MODEL OUTLIVES THE STREAM (subagent-delegation §4.3). The live
 * `subagent_model` event labels the block; before this, a reload lost it. Now
 * `runTurn` writes the reported model onto the spawning call's result row and
 * the transcript reader hands it back on that call.
 */

function scripted(events: EngineEvent[]): Engine {
  return {
    async *run() {
      for (const e of events) yield e;
    },
  };
}

describe('subagent model on a reloaded transcript', () => {
  it('is stored on the spawning call’s result and read back onto that call', async () => {
    const store = getStore();
    const { sessionId } = store.createSession('', 'subagent-model');
    await runTurn({
      engine: scripted([
        { kind: 'init', providerId: 'dev-claude', model: 'claude-opus-5' },
        { kind: 'tool_request', toolCallId: 'task-1', toolName: 'Agent', input: { subagent_type: 'explorer', prompt: 'look' } },
        { kind: 'subagent_model', agentToolCallId: 'task-1', model: 'claude-haiku-4-5' },
        { kind: 'tool_result', toolCallId: 'task-1', toolName: 'Agent', isError: false, output: { content: 'found it' } },
        { kind: 'text', role: 'assistant', text: 'done' },
        { kind: 'result', ok: true },
      ]),
      store,
      sessionId,
      model: { providerId: 'dev-claude' },
      userText: 'go',
      toolSchemas: [],
      executors: {},
      gate: async () => ({ behavior: 'allow' }),
      signal: new AbortController().signal,
    });
    const row = store.getMessages(sessionId).find((m) => m.role === 'tool');
    expect(row).toMatchObject({ toolCallId: 'task-1', subagentModel: 'claude-haiku-4-5' });
    const call = toChatMessages(store.getMessages(sessionId))
      .flatMap((m) => m.toolCalls ?? [])
      .find((c) => c.id === 'task-1');
    expect(call?.subagentModel).toBe('claude-haiku-4-5');
  });
});
