/**
 * ASIDE, BY EXEC ONLY (2026-12-18 user decision; specs/skill-hub-builtin.md §2.10).
 *
 * Aside used to be an MCP server (`aside mcp`) whose tools were `aside__exec`
 * and `aside__repl`. It is now one built-in tool that runs the Aside CLI for
 * each call:
 *
 *   new task    aside exec --json --agent other [--title …] --timeout <t> -- <prompt>
 *   follow-up   aside session resume --json --timeout <t> <session id> <prompt>
 *
 * `exec` hands the whole task to the agent inside the user's Aside browser —
 * their sign-ins, site skills and memory. There is no `repl`: driving the page
 * by hand is not offered any more.
 *
 * THE TOOL KEEPS THE NAME `aside__exec`. Participants list `aside` among their
 * servers, approval rules and approved tools name `aside__exec`, and
 * `hasAsideTools` reads the `aside__` prefix — all of it keeps working, because
 * the tool is merged into the same toolset the MCP tools come in.
 *
 * STATE is two settings, not an `mcp_servers` row: on/off, and the CLI's
 * absolute path resolved when the user connected it (a Finder-launched app has
 * no user bin directory on PATH). An old `aside mcp` row is moved into them on
 * the first read and removed.
 */
import { spawn } from 'node:child_process';
import type { Executor, McpEntry, Store, ToolSchema } from '../../../../../../../dist/naby-runtime.mjs';
import { launchSpec } from './commandPath';

export const ASIDE_NAME = 'aside';
export const ASIDE_EXEC_TOOL = 'aside__exec';
export const ASIDE_ENABLED_KEY = 'aside.enabled';
export const ASIDE_COMMAND_KEY = 'aside.command';
/** How long one call waits before handing back; the Aside session keeps running. */
export const ASIDE_DEFAULT_TIMEOUT_MIN = 20;
const ASIDE_MAX_TIMEOUT_MIN = 60;
const ANSWER_MAX = 40_000;

type SettingsStore = Pick<Store, 'getSetting' | 'setSetting'>;
type MigrateStore = SettingsStore & Pick<Store, 'listMcpEntries' | 'removeMcpEntry'>;

export type AsideState = { enabled: boolean; command?: string };

/** The CLI path inside an old `aside mcp` row (a Windows shim is wrapped in `cmd.exe /d /c <path> mcp`). */
function commandOfLegacyRow(entry: McpEntry): string | undefined {
  if (entry.transport !== 'stdio') return undefined;
  const args = entry.args ?? [];
  if (args[args.length - 1] !== 'mcp') return undefined;
  return args.length >= 2 ? args[args.length - 2] : entry.command;
}

/**
 * Move an old `aside mcp` row into the two settings and remove it. Idempotent:
 * once the row is gone there is nothing to do. A row that is not the CLI's MCP
 * mode (a hand-made `aside` server pointing elsewhere) is left alone.
 */
export function migrateAsideMcp(store: MigrateStore): boolean {
  const row = store.listMcpEntries().find((e) => e.name === ASIDE_NAME);
  if (!row) return false;
  const command = commandOfLegacyRow(row);
  if (!command) return false;
  if (store.getSetting(ASIDE_ENABLED_KEY) === undefined || store.getSetting(ASIDE_ENABLED_KEY) === '') {
    store.setSetting(ASIDE_ENABLED_KEY, row.status === 'disabled' || row.status === 'proposed' ? 'false' : 'true');
  }
  if (!store.getSetting(ASIDE_COMMAND_KEY)) store.setSetting(ASIDE_COMMAND_KEY, command);
  store.removeMcpEntry(ASIDE_NAME);
  return true;
}

export function readAsideState(store: SettingsStore & Partial<Pick<Store, 'listMcpEntries' | 'removeMcpEntry'>>): AsideState {
  if (store.listMcpEntries && store.removeMcpEntry) {
    try {
      migrateAsideMcp(store as MigrateStore);
    } catch {
      /* the old row stays; the next read tries again */
    }
  }
  const enabled = store.getSetting(ASIDE_ENABLED_KEY) === 'true';
  const command = store.getSetting(ASIDE_COMMAND_KEY)?.trim();
  return { enabled, ...(command ? { command } : {}) };
}

/** Disconnect (Settings): off, and the CLI path forgotten, so it reads as never connected. */
export function forgetAside(store: SettingsStore): void {
  store.setSetting(ASIDE_ENABLED_KEY, 'false');
  store.setSetting(ASIDE_COMMAND_KEY, '');
}

/** Turn Aside on (with the CLI path found just now) or off. Off keeps the path. */
export function setAsideEnabled(store: SettingsStore, on: boolean, command?: string): void {
  if (command) store.setSetting(ASIDE_COMMAND_KEY, command);
  store.setSetting(ASIDE_ENABLED_KEY, on ? 'true' : 'false');
}

export const asideExecSchema: ToolSchema = {
  name: ASIDE_EXEC_TOOL,
  description:
    "Hand a browser task to the Aside agent in the user's own browser — their sign-ins, site skills and memory. " +
    'Use it for web research, reading and checking pages, filling forms and working in signed-in services. ' +
    'It does not see this conversation: write `prompt` as a complete brief (the request in the user\'s words, URLs, what is known, ' +
    'what "done" looks like, what must not be changed) and ask it to report what it opened and saw. ' +
    'For a follow-up on the same task, pass the `session_id` an earlier call returned.',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'The complete brief for the Aside agent.' },
      session_id: { type: 'string', description: 'Continue this earlier Aside session instead of starting a new one.' },
      title: { type: 'string', description: 'A short title shown to the user in Aside.' },
      timeout_minutes: { type: 'number', description: `How long to wait for the answer (default ${ASIDE_DEFAULT_TIMEOUT_MIN}, at most ${ASIDE_MAX_TIMEOUT_MIN}). The session keeps running after.` },
    },
    required: ['prompt'],
  },
};

/** The argv for one call. Pure. `--` keeps a prompt that starts with `-` a prompt. */
export function asideArgs(input: { prompt: string; sessionId?: string; title?: string; timeoutMin: number }): string[] {
  const timeout = `${input.timeoutMin}m`;
  if (input.sessionId) return ['session', 'resume', '--json', '--timeout', timeout, input.sessionId, input.prompt];
  return ['exec', '--json', '--agent', 'other', ...(input.title ? ['--title', input.title] : []), '--timeout', timeout, '--', input.prompt];
}

/** Read `--json` output: the session id, the outcome and the answer. Lenient about field names. */
export function parseAsideJson(stdout: string): { sessionId?: string; outcome?: string; answer: string } | undefined {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    const o = JSON.parse(stdout.slice(start, end + 1)) as Record<string, unknown>;
    const pick = (...keys: string[]) => {
      for (const k of keys) {
        const v = o[k];
        if (typeof v === 'string' && v) return v;
        if (v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string') return (v as { id: string }).id;
      }
      return undefined;
    };
    const answer = pick('answer', 'result', 'text', 'output') ?? '';
    const sessionId = pick('session_id', 'sessionId', 'session', 'id');
    const outcome = pick('outcome', 'status');
    return { answer, ...(sessionId ? { sessionId } : {}), ...(outcome ? { outcome } : {}) };
  } catch {
    return undefined;
  }
}

export type AsideRunner = (command: string, args: string[], signal?: AbortSignal) => Promise<{ code: number | null; stdout: string; stderr: string }>;

/** Spawn the CLI with no shell; a Windows `.cmd` shim goes through `cmd.exe /d /c`. */
export const runAside: AsideRunner = (command, args, signal) =>
  new Promise((resolve) => {
    const launch = launchSpec(command, args, { platform: process.platform, comSpec: process.env.ComSpec });
    if (!launch.ok) return resolve({ code: 2, stdout: '', stderr: launch.error });
    const child = spawn(launch.command, launch.args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < 4 * ANSWER_MAX) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < 20_000) stderr += d.toString('utf8');
    });
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e) => resolve({ code: null, stdout, stderr: e.message }));
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr });
    });
  });

/**
 * AN OLD CLI REFUSES THE ARGV, IT DOES NOT FAIL THE TASK. Aside releases before
 * `exec --json --agent --timeout` reject one of those options with a usage error
 * (exit 2, `Error: Unknown option '--json'` then `(add --help for usage)`). Shown
 * as is, the model read the hint line as a broken browser connection and told
 * the user so. The fix on the user's side is `aside update`, so say exactly that.
 */
const USAGE_ERROR = /add --help for usage|unknown (option|command|argument)|unexpected argument|unrecognized (option|argument)/i;

export function isAsideUsageError(stderr: string): boolean {
  return USAGE_ERROR.test(stderr);
}

/** The last stderr line that says something, skipping the `(add --help …)` hint. */
function meaningfulLine(stderr: string): string | undefined {
  const lines = stderr.split('\n').map((l) => l.trim()).filter((l) => l && !/^\(add --help/i.test(l));
  return lines.pop();
}

export function asideOutdatedMessage(stderr: string): string {
  const detail = meaningfulLine(stderr);
  return (
    'Aside did not run: the Aside CLI on this computer is too old for the options naby uses ' +
    '(`aside exec --json --agent --timeout`)' + (detail ? ` — it said: ${detail}` : '') + '. ' +
    'Nothing was opened in the browser and the browser connection itself is not the problem. ' +
    'Tell the user to update the Aside CLI by running `aside update` in a terminal (or updating the Aside app), ' +
    'then ask again. Do not retry this tool until they have updated.'
  );
}

/** The tool for a turn, when Aside is on and its CLI was found. */
export function buildAsideExecTools(
  state: AsideState,
  run: AsideRunner = runAside,
): { toolSchemas: ToolSchema[]; executors: Record<string, Executor> } | undefined {
  if (!state.enabled || !state.command) return undefined;
  const command = state.command;
  const exec: Executor = async (raw, ctx) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const prompt = typeof r.prompt === 'string' ? r.prompt.trim() : '';
    if (!prompt) return { content: '`prompt` is required.', isError: true };
    const sessionId = typeof r.session_id === 'string' && r.session_id.trim() ? r.session_id.trim() : undefined;
    const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 80) : undefined;
    const minutes = typeof r.timeout_minutes === 'number' && r.timeout_minutes > 0 ? Math.min(ASIDE_MAX_TIMEOUT_MIN, Math.ceil(r.timeout_minutes)) : ASIDE_DEFAULT_TIMEOUT_MIN;
    const signal = (ctx as { signal?: AbortSignal } | undefined)?.signal;
    const out = await run(command, asideArgs({ prompt, ...(sessionId ? { sessionId } : {}), ...(title ? { title } : {}), timeoutMin: minutes }), signal);
    const parsed = parseAsideJson(out.stdout);
    const answer = (parsed?.answer || out.stdout.trim()).slice(0, ANSWER_MAX);
    const sid = parsed?.sessionId;
    if (out.code === 0) {
      return { content: `${answer || '(no answer)'}${sid ? `\n\nsession_id: ${sid} (pass it to continue this task)` : ''}` };
    }
    if (isAsideUsageError(out.stderr)) {
      return { content: asideOutdatedMessage(out.stderr), isError: true };
    }
    const why = out.code === 1 ? 'the task failed or the wait ran out (the Aside session may still be running)' : (meaningfulLine(out.stderr) ?? 'the Aside CLI did not run');
    return {
      content: `Aside did not finish: ${why}.${answer ? `\n\nWhat it said:\n${answer}` : ''}${sid ? `\n\nsession_id: ${sid}` : ''}`,
      isError: true,
    };
  };
  return { toolSchemas: [asideExecSchema], executors: { [ASIDE_EXEC_TOOL]: exec } };
}
