// Aside, by exec only (lib/asideExec.ts, 2026-12-18). The CLI is never run here:
// the runner is a stub, and the assertions are about argv, parsing and state.

import { describe, it, expect } from 'vitest';
import { MemoryStore } from '../../../../../../../dist/naby-runtime.mjs';
import {
  ASIDE_EXEC_TOOL,
  asideArgs,
  buildAsideExecTools,
  forgetAside,
  migrateAsideMcp,
  parseAsideJson,
  readAsideState,
  setAsideEnabled,
  type AsideRunner,
} from './asideExec';

describe('argv', () => {
  it('a new task is `exec --json`, with the prompt after `--`', () => {
    expect(asideArgs({ prompt: '-open the page', title: 'Check', timeoutMin: 20 })).toEqual([
      'exec', '--json', '--agent', 'other', '--title', 'Check', '--timeout', '20m', '--', '-open the page',
    ]);
  });
  it('a follow-up resumes the session', () => {
    expect(asideArgs({ prompt: 'and now the second page', sessionId: 'ses_1', timeoutMin: 5 })).toEqual([
      'session', 'resume', '--json', '--timeout', '5m', 'ses_1', 'and now the second page',
    ]);
  });
});

describe('--json output', () => {
  it('reads the session, outcome and answer, whatever the exact field names', () => {
    expect(parseAsideJson('{"session":"ses_9","outcome":"done","answer":"Found 3 items."}')).toEqual({ sessionId: 'ses_9', outcome: 'done', answer: 'Found 3 items.' });
    expect(parseAsideJson('noise\n{"session_id":"s2","result":"ok"}\n')).toEqual({ sessionId: 's2', answer: 'ok' });
    expect(parseAsideJson('{"session":{"id":"s3"},"text":"hi"}')).toMatchObject({ sessionId: 's3', answer: 'hi' });
    expect(parseAsideJson('not json')).toBeUndefined();
  });
});

describe('state', () => {
  it('an old `aside mcp` row moves into the settings, once, and is removed', () => {
    const store = new MemoryStore();
    store.upsertMcpEntry({ name: 'aside', transport: 'stdio', command: '/opt/bin/aside', args: ['mcp'] });
    expect(readAsideState(store)).toEqual({ enabled: true, command: '/opt/bin/aside' });
    expect(store.listMcpEntries()).toEqual([]);
    expect(migrateAsideMcp(store)).toBe(false);
  });

  it('a Windows shim row keeps the shim path, and a turned-off row stays off', () => {
    const store = new MemoryStore();
    store.upsertMcpEntry({ name: 'aside', transport: 'stdio', command: 'C:\\Windows\\cmd.exe', args: ['/d', '/c', 'C:\\bin\\aside.cmd', 'mcp'], status: 'disabled' });
    expect(readAsideState(store)).toEqual({ enabled: false, command: 'C:\\bin\\aside.cmd' });
  });

  it('a hand-made `aside` server that is not the CLI is left alone', () => {
    const store = new MemoryStore();
    store.upsertMcpEntry({ name: 'aside', transport: 'http', url: 'https://example.test/mcp' });
    expect(readAsideState(store)).toEqual({ enabled: false });
    expect(store.listMcpEntries()).toHaveLength(1);
  });

  it('off keeps the path; disconnect forgets it', () => {
    const store = new MemoryStore();
    setAsideEnabled(store, true, '/opt/bin/aside');
    setAsideEnabled(store, false);
    expect(readAsideState(store)).toEqual({ enabled: false, command: '/opt/bin/aside' });
    forgetAside(store);
    expect(readAsideState(store)).toEqual({ enabled: false });
  });
});

describe('the tool', () => {
  const ctx = { toolCall: { toolCallId: 'c', toolName: ASIDE_EXEC_TOOL, input: {} }, signal: new AbortController().signal } as never;

  it('exists only when Aside is on and its CLI is known', () => {
    expect(buildAsideExecTools({ enabled: false, command: '/a' })).toBeUndefined();
    expect(buildAsideExecTools({ enabled: true })).toBeUndefined();
    expect(buildAsideExecTools({ enabled: true, command: '/a' })!.toolSchemas.map((t) => t.name)).toEqual(['aside__exec']);
  });

  it('runs the CLI once and returns the answer with the session to continue', async () => {
    const calls: string[][] = [];
    const run: AsideRunner = async (_cmd, args) => {
      calls.push(args);
      return { code: 0, stdout: '{"session":"ses_7","outcome":"done","answer":"The page says hello."}', stderr: '' };
    };
    const tools = buildAsideExecTools({ enabled: true, command: '/opt/bin/aside' }, run)!;
    const out = await tools.executors[ASIDE_EXEC_TOOL]!({ prompt: 'Open example.test and read the title' }, ctx);
    expect(calls[0]!.slice(0, 2)).toEqual(['exec', '--json']);
    expect(out.isError).toBeFalsy();
    expect(String(out.content)).toContain('The page says hello.');
    expect(String(out.content)).toContain('session_id: ses_7');
  });

  it('a failed or timed-out run is an error that keeps what it said', async () => {
    const run: AsideRunner = async () => ({ code: 1, stdout: '{"session":"ses_8","answer":"Got halfway."}', stderr: '' });
    const out = await buildAsideExecTools({ enabled: true, command: '/a' }, run)!.executors[ASIDE_EXEC_TOOL]!({ prompt: 'x' }, ctx);
    expect(out.isError).toBe(true);
    expect(String(out.content)).toContain('Got halfway.');
    expect(String(out.content)).toContain('ses_8');
  });

  it('an old CLI that refuses the options says to run `aside update`, not that the browser is down', async () => {
    const run: AsideRunner = async () => ({ code: 2, stdout: '', stderr: "Error: Unknown option '--json'\n(add --help for usage)\n" });
    const out = await buildAsideExecTools({ enabled: true, command: '/a' }, run)!.executors[ASIDE_EXEC_TOOL]!({ prompt: 'x' }, ctx);
    expect(out.isError).toBe(true);
    expect(String(out.content)).toContain('aside update');
    expect(String(out.content)).toContain("Unknown option '--json'");
    expect(String(out.content)).not.toMatch(/^Aside did not finish: \(add --help/);
  });

  it('another CLI failure names its real line, not the usage hint', async () => {
    const run: AsideRunner = async () => ({ code: 3, stdout: '', stderr: 'Error: no Aside host is running\n' });
    const out = await buildAsideExecTools({ enabled: true, command: '/a' }, run)!.executors[ASIDE_EXEC_TOOL]!({ prompt: 'x' }, ctx);
    expect(String(out.content)).toContain('no Aside host is running');
    expect(String(out.content)).not.toContain('aside update');
  });

  it('an empty prompt is refused without running anything', async () => {
    let ran = false;
    const run: AsideRunner = async () => {
      ran = true;
      return { code: 0, stdout: '', stderr: '' };
    };
    const out = await buildAsideExecTools({ enabled: true, command: '/a' }, run)!.executors[ASIDE_EXEC_TOOL]!({ prompt: '  ' }, ctx);
    expect(out.isError).toBe(true);
    expect(ran).toBe(false);
  });
});
