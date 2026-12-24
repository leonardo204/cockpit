import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MemoryStore,
  type EngineEvent,
  type EngineRunInput,
  type ToolSchema,
} from '../../../../../../../dist/naby-runtime.mjs';
import { ASIDE_USAGE_BLOCK, ASIDE_USAGE_HEADING, asideUsageNote, hasAsideTools, withAsideUsage } from './asideUsage';
import { runNestedTurn } from './delegation';

/**
 * THE ASIDE TOOLS: EXEC FIRST, REPL ONLY FOR THE DOM (2026-11-27).
 *
 * Field report: work given to @aside through naby came out worse than the same
 * work given to the Aside browser directly. The participant made 1,747 `repl`
 * calls (the model driving pages with Playwright code) and 23 `exec` calls (the
 * Aside agent itself). Aside's own guide says exec is the default.
 */

describe('the block', () => {
  it('is there exactly when the toolset holds an Aside tool', () => {
    expect(hasAsideTools(['Read', 'aside__repl'])).toBe(true);
    expect(hasAsideTools(['mcp__aside__exec'])).toBe(true);
    expect(hasAsideTools(['Read', 'atlassian__search', 'asideNote'])).toBe(false);
    expect(asideUsageNote(['aside__exec', 'aside__repl'])).toBe(ASIDE_USAGE_BLOCK);
    expect(asideUsageNote(['Bash'])).toBeUndefined();
  });

  it('says exec is the only Aside tool, and that exec needs a full brief (exec only, 2026-12-18)', () => {
    expect(ASIDE_USAGE_BLOCK.startsWith(ASIDE_USAGE_HEADING)).toBe(true);
    expect(ASIDE_USAGE_BLOCK).toContain('Use it for browser work');
    expect(ASIDE_USAGE_BLOCK).toContain('It is the only Aside tool');
    expect(ASIDE_USAGE_BLOCK).not.toContain('repl');
    expect(ASIDE_USAGE_BLOCK).toContain('exec does not see this conversation');
    expect(ASIDE_USAGE_BLOCK).toContain("the user's own request in their words");
    expect(ASIDE_USAGE_BLOCK).toContain('session_id');
  });

  it('is appended once, and only when present', () => {
    const once = withAsideUsage('You are a reviewer.', true)!;
    expect(once).toBe(`You are a reviewer.\n\n${ASIDE_USAGE_BLOCK}`);
    expect(withAsideUsage(once, true)).toBe(once);
    expect(withAsideUsage('You are a reviewer.', false)).toBe('You are a reviewer.');
    expect(withAsideUsage(undefined, true)).toBe(ASIDE_USAGE_BLOCK);
    expect(withAsideUsage(undefined, false)).toBeUndefined();
  });
});

describe('a nested run (naby_delegate, the review loop)', () => {
  const run = async (tools: string[]) => {
    const seen: EngineRunInput[] = [];
    const engine = {
      async *run(input: EngineRunInput): AsyncIterable<EngineEvent> {
        seen.push(input);
        yield { kind: 'text', role: 'assistant', text: 'done' } as EngineEvent;
        yield { kind: 'result', ok: true } as EngineEvent;
      },
    };
    const schemas = tools.map((name) => ({ name, description: name, inputSchema: { type: 'object' } }) as unknown as ToolSchema);
    await runNestedTurn(
      {
        store: new MemoryStore(),
        engine,
        model: { providerId: 'mock' },
        gate: async () => ({ decision: 'allow' as const }),
        toolSchemas: schemas,
        executors: Object.fromEntries(tools.map((n) => [n, async () => ({ content: '' })])),
        signal: new AbortController().signal,
      } as never,
      { spec: { name: 'researcher', systemPrompt: 'You research.' }, task: 'check the page' },
    );
    return seen[0]?.system;
  };

  it('is told how to use the Aside tools when it is given them', async () => {
    expect(await run(['aside__exec', 'aside__repl'])).toBe(`You research.\n\n${ASIDE_USAGE_BLOCK}`);
  });

  it('is not told anything about them otherwise', async () => {
    expect(await run(['fetch_url'])).toBe('You research.');
  });
});

describe('the turn wires it (source facts)', () => {
  const src = readFileSync(join(__dirname, '../engines/naby.ts'), 'utf8');

  it("naby's own system prompt carries it when the turn's toolset holds the Aside tools", () => {
    expect(src).toContain('asideUsageNote(toolSchemas.map((t) => t.name)),');
  });

  it("a participant's speech carries it when that speech is offered them", () => {
    const start = src.indexOf('composeParticipantSystem(');
    const block = src.slice(start, src.indexOf(".join('\\n\\n');", start));
    expect(block).toContain('asideUsageNote(pSchemas.map((t) => t.name))');
  });

  it('a native subagent carries it when Aside is on and its CLI is known', () => {
    expect(src).toContain('const subagentAside = asideState.enabled && asideState.command !== undefined;');
    expect(src).toContain('withAsideUsage(withRules, subagentAside)');
  });
});

describe('a YouTube video is read, not watched (2026-12-24)', () => {
  it('the Aside block sends a video to the transcript and frames tools, not to exec', () => {
    expect(ASIDE_USAGE_BLOCK).toContain('naby_youtube_transcript');
    expect(ASIDE_USAGE_BLOCK).toContain('naby_youtube_frames');
  });
  it('naby, handing work on, reads the video itself and does not ask a participant to watch it', async () => {
    const { HUB_ROUND_RULES } = await import('./participantTurn');
    expect(HUB_ROUND_RULES).toMatch(/YouTube link: read it yourself first with naby_youtube_transcript/);
    expect(HUB_ROUND_RULES).toMatch(/Do not ask a participant to watch a video/);
  });
  it('the tools the rules name exist in the runtime', async () => {
    const rt = await import('../../../../../../../dist/naby-runtime.mjs');
    expect(rt.YOUTUBE_TOOL_NAMES).toEqual(['naby_youtube_transcript', 'naby_youtube_frames']);
  });
});
