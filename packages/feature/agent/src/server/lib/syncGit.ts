/**
 * THE CODE OF A SYNCED PROJECT, THROUGH GIT (plan-naby 2.3b).
 *
 * Conversations travel through the sync server; code travels through the
 * project's own git remote. This module is the git half the sync runner asks
 * for (`SyncEnv.cloneGitProject`, `SyncEnv.gitCheck`):
 *
 *   * CLONE a received git project that has no folder here, into the projects
 *     folder (Settings › General's default folder, else ~/naby-projects). In
 *     the background: a large repository must not hold the conversation sync
 *     for minutes. The runner is told `cloning` until it is done, and a pass is
 *     woken when it is.
 *   * CHECK a linked git project each pass: uncommitted changes and commits on
 *     no remote are counted (the other device cannot get them yet); every
 *     FETCH_EVERY_MS — or at once when its conversations just changed — the
 *     upstream is fetched, and newer commits are fast-forwarded in when nothing
 *     here is in the way: no tracked change, no local commit, no turn running
 *     in the project.
 *
 * NEVER INTERACTIVE. Every git call runs with prompts off (no terminal prompt,
 * no askpass, ssh in batch mode): a sync pass in the background must never sit
 * on a password dialog. A repository that needs credentials the system does not
 * already hold fails with `auth`, and the user is told.
 *
 * The URL comes from the user's own other device, end-to-end encrypted, and is
 * already restricted to network forms (`cloneableGitUrl`); it is still passed
 * after `--`, so it can never be read as an option.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export type GitCodeState = {
  dirty: number;
  ahead: number;
  behind: number;
  pulled?: number;
  blocked?: 'dirty' | 'diverged' | 'no-upstream' | 'fetch-failed';
};

export type GitRun = (args: string[], opts: { cwd?: string; timeoutMs: number }) => Promise<{ ok: boolean; stdout: string; stderr: string; timedOut?: boolean }>;

/** Prompts off, everywhere. A caller's own GIT_SSH_COMMAND is kept. */
export function nonInteractiveGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GCM_INTERACTIVE: 'never',
    GIT_SSH_COMMAND: base.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
  };
}

export const realGitRun: GitRun = (args, opts) =>
  new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs, env: nonInteractiveGitEnv(), maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        resolve({ ok: !e, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ...(e?.killed ? { timedOut: true } : {}) });
      },
    );
  });

export const FETCH_EVERY_MS = 10 * 60_000;
export const CLONE_RETRY_MS = 30 * 60_000;
const CLONE_TIMEOUT_MS = 30 * 60_000;

/** `git status --porcelain=v1 -b`: the branch line and the change lines. */
export function parseStatus(out: string): { upstream: boolean; ahead: number; behind: number; dirty: number; tracked: number } {
  const lines = out.split('\n').filter((l) => l.length > 0);
  const head = lines[0]?.startsWith('## ') ? lines[0] : '';
  const changes = head ? lines.slice(1) : lines;
  const upstream = /\.\.\.\S/.test(head);
  const ahead = Number(/ahead (\d+)/.exec(head)?.[1] ?? 0);
  const behind = Number(/behind (\d+)/.exec(head)?.[1] ?? 0);
  const tracked = changes.filter((l) => !l.startsWith('??')).length;
  return { upstream, ahead, behind, dirty: changes.length, tracked };
}

/** Why a clone failed, as the screen says it. */
export function cloneErrorCode(stderr: string, timedOut?: boolean): string {
  if (timedOut) return 'timeout';
  if (/Authentication failed|Permission denied|could not read Username|terminal prompts disabled|Repository not found|access denied|403/i.test(stderr)) return 'auth';
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Network is unreachable|Operation timed out/i.test(stderr)) return 'network';
  return 'failed';
}

/** The folder name a URL clones into: its last path part, without `.git`. */
export function repoFolderName(url: string): string {
  const last = url.replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? 'repo';
  const name = last.replace(/\.git$/i, '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '');
  return name || 'repo';
}

/** Where clones go: the user's default project folder, else ~/naby-projects. */
export function projectsBase(settingsFile: string | undefined, home: string = homedir()): string {
  try {
    if (settingsFile) {
      const v = (JSON.parse(readFileSync(settingsFile, 'utf8')) as { projectFolderDefault?: unknown }).projectFolderDefault;
      if (typeof v === 'string' && isAbsolute(v) && statSync(v).isDirectory()) return v;
    }
  } catch {
    /* no settings, or not usable */
  }
  return join(home, 'naby-projects');
}

const isEmptyDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory() && readdirSync(p).length === 0;
  } catch {
    return false;
  }
};

export type SyncGit = {
  check(cwd: string, opts: { fetchNow: boolean; busy: boolean }): Promise<GitCodeState | undefined>;
  clone(req: { url: string; normalizedRemote: string; branch?: string; relPath: string }): Promise<{ cwd: string } | { error: string }>;
};

/**
 * One instance per process (module state below): the fetch clock and the clones
 * in flight must outlive a single sync pass.
 */
export function createSyncGit(deps: {
  run?: GitRun;
  now?: () => number;
  base: () => string;
  /** Same repository? (normalizeGitRemote of the folder's origin). */
  normalize: (url: string) => string | undefined;
  /** A clone finished: run a pass so it gets linked. */
  onCloned?: () => void;
}): SyncGit {
  const run = deps.run ?? realGitRun;
  const now = deps.now ?? Date.now;
  const lastFetch = new Map<string, number>();
  const clones = new Map<string, { done?: { cwd: string } | { error: string }; at: number }>();

  async function check(cwd: string, opts: { fetchNow: boolean; busy: boolean }): Promise<GitCodeState | undefined> {
    const st0 = await run(['status', '--porcelain=v1', '-b', '--untracked-files=normal'], { cwd, timeoutMs: 15_000 });
    if (!st0.ok) return undefined; // not a repository (any more)
    let st = parseStatus(st0.stdout);
    // Commits on no remote at all: what no other device can fetch.
    const unpushed = await run(['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd, timeoutMs: 15_000 });
    const ahead = unpushed.ok ? Number(unpushed.stdout.trim()) || 0 : st.ahead;
    if (!st.upstream) return { dirty: st.dirty, ahead, behind: 0, ...(st.dirty > 0 || ahead > 0 ? { blocked: 'no-upstream' as const } : {}) };

    const due = opts.fetchNow || now() - (lastFetch.get(cwd) ?? 0) >= FETCH_EVERY_MS;
    if (due) {
      lastFetch.set(cwd, now());
      const f = await run(['fetch', '--quiet', '--no-recurse-submodules'], { cwd, timeoutMs: 120_000 });
      if (f.ok) {
        const again = await run(['status', '--porcelain=v1', '-b', '--untracked-files=normal'], { cwd, timeoutMs: 15_000 });
        if (again.ok) st = parseStatus(again.stdout);
      }
    }
    if (st.behind === 0) return { dirty: st.dirty, ahead, behind: 0 };
    if (st.tracked > 0) return { dirty: st.dirty, ahead, behind: st.behind, blocked: 'dirty' };
    if (st.ahead > 0) return { dirty: st.dirty, ahead, behind: st.behind, blocked: 'diverged' };
    // A turn editing files right now: take the commits on a later pass.
    if (opts.busy) return { dirty: st.dirty, ahead, behind: st.behind };
    const m = await run(['merge', '--ff-only', '--quiet', '@{u}'], { cwd, timeoutMs: 60_000 });
    // Refused: an untracked file here would be overwritten. Leave it to the user.
    if (!m.ok) return { dirty: st.dirty, ahead, behind: st.behind, blocked: 'dirty' };
    return { dirty: st.dirty, ahead, behind: 0, pulled: st.behind };
  }

  async function cloneNow(req: { url: string; normalizedRemote: string; branch?: string; relPath: string }): Promise<{ cwd: string } | { error: string }> {
    const base = deps.base();
    mkdirSync(base, { recursive: true });
    const name = repoFolderName(req.url);
    let dest = '';
    for (let i = 1; i < 100; i++) {
      const cand = join(base, i === 1 ? name : `${name}-${i}`);
      if (!existsSync(cand) || isEmptyDir(cand)) {
        dest = cand;
        break;
      }
      // Already cloned here (a project not opened in naby yet): use it.
      const o = await run(['remote', 'get-url', 'origin'], { cwd: cand, timeoutMs: 5_000 });
      if (o.ok && deps.normalize(o.stdout.trim()) === req.normalizedRemote) return within(cand, req.relPath);
    }
    if (!dest) return { error: 'failed' };
    const args = (branch?: string) => ['clone', '--quiet', ...(branch ? ['--branch', branch] : []), '--', req.url, dest];
    let r = await run(args(req.branch), { timeoutMs: CLONE_TIMEOUT_MS });
    if (!r.ok && req.branch && /Remote branch .* not found|not found in upstream/i.test(r.stderr)) {
      rmSync(dest, { recursive: true, force: true });
      r = await run(args(), { timeoutMs: CLONE_TIMEOUT_MS });
    }
    if (!r.ok) {
      rmSync(dest, { recursive: true, force: true });
      return { error: cloneErrorCode(r.stderr, r.timedOut) };
    }
    return within(dest, req.relPath);
  }

  function within(root: string, relPath: string): { cwd: string } | { error: string } {
    const rel = relPath.replace(/\\/g, '/').replace(/^\.?\/*/, '').replace(/\/+$/, '');
    const cwd = rel ? join(root, ...rel.split('/')) : root;
    return existsSync(cwd) ? { cwd } : { error: 'path-missing' };
  }

  async function clone(req: { url: string; normalizedRemote: string; branch?: string; relPath: string }): Promise<{ cwd: string } | { error: string }> {
    const key = `${req.normalizedRemote}|${req.relPath}`;
    const c = clones.get(key);
    if (c && !c.done) return { error: 'cloning' };
    if (c?.done) {
      if ('cwd' in c.done) {
        clones.delete(key);
        return c.done;
      }
      // Failed: say so until it is time to try again.
      if (now() - c.at < CLONE_RETRY_MS) return c.done;
    }
    const entry: { done?: { cwd: string } | { error: string }; at: number } = { at: now() };
    clones.set(key, entry);
    void cloneNow(req)
      .catch(() => ({ error: 'failed' }))
      .then((done) => {
        entry.done = done;
        entry.at = now();
        deps.onCloned?.();
      });
    return { error: 'cloning' };
  }

  return { check, clone };
}
