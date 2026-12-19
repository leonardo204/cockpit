import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cloneErrorCode,
  createSyncGit,
  FETCH_EVERY_MS,
  nonInteractiveGitEnv,
  parseStatus,
  projectsBase,
  repoFolderName,
  type GitRun,
} from './syncGit';

/**
 * The code of a synced project through git (plan-naby 2.3b), against REAL git
 * in temp folders: a bare "remote", device A's clone and device B's clone.
 * Nothing here reaches a network; the remote is a local bare repository.
 */

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Sample Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Sample Dev', GIT_COMMITTER_EMAIL: 'dev@example.com' };
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' }).toString().trim();
const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text);
  g(cwd, 'add', '-A');
  g(cwd, 'commit', '-q', '-m', `edit ${file}`);
};

let root: string;
let remote: string;
let a: string;
let b: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'naby-syncgit-'));
  remote = join(root, 'remote.git');
  g(root, 'init', '-q', '--bare', '-b', 'main', remote);
  a = join(root, 'a');
  g(root, 'clone', '-q', remote, a);
  g(a, 'checkout', '-q', '-b', 'main');
  commit(a, 'readme.md', 'one');
  g(a, 'push', '-q', '-u', 'origin', 'main');
  b = join(root, 'b');
  g(root, 'clone', '-q', remote, b);
});

// Test commits need an identity; real use has the user's own.
const run: GitRun = (args, opts) =>
  new Promise((resolve) => {
    try {
      const out = execFileSync('git', args, { cwd: opts.cwd, env: { ...nonInteractiveGitEnv(gitEnv) }, stdio: 'pipe', timeout: opts.timeoutMs });
      resolve({ ok: true, stdout: out.toString(), stderr: '' });
    } catch (e) {
      const err = e as { stdout?: Buffer; stderr?: Buffer };
      resolve({ ok: false, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') });
    }
  });

const make = (over: Partial<Parameters<typeof createSyncGit>[0]> = {}) =>
  createSyncGit({ run, base: () => join(root, 'projects'), normalize: (u) => u.replace(/\.git$/, ''), ...over });

describe('check — what is not in step, and taking new commits', () => {
  it('a clean, up-to-date project has nothing to say', async () => {
    expect(await make().check(b, { fetchNow: true, busy: false })).toEqual({ dirty: 0, ahead: 0, behind: 0 });
  });

  it('counts uncommitted changes (tracked and untracked) and commits not on any remote', async () => {
    writeFileSync(join(a, 'readme.md'), 'changed');
    writeFileSync(join(a, 'new.txt'), 'new');
    expect((await make().check(a, { fetchNow: false, busy: false }))!.dirty).toBe(2);
    g(a, 'add', '-A');
    g(a, 'commit', '-q', '-m', 'local');
    const st = await make().check(a, { fetchNow: false, busy: false });
    expect(st).toMatchObject({ dirty: 0, ahead: 1 });
  });

  it('fast-forwards new commits from the other device when nothing here is in the way', async () => {
    commit(a, 'feature.ts', 'export {}');
    g(a, 'push', '-q');
    const st = await make().check(b, { fetchNow: true, busy: false });
    expect(st).toEqual({ dirty: 0, ahead: 0, behind: 0, pulled: 1 });
    expect(existsSync(join(b, 'feature.ts'))).toBe(true);
  });

  it('does not pull over uncommitted changes here', async () => {
    commit(a, 'readme.md', 'two');
    g(a, 'push', '-q');
    writeFileSync(join(b, 'readme.md'), 'mine');
    const st = await make().check(b, { fetchNow: true, busy: false });
    expect(st).toMatchObject({ behind: 1, blocked: 'dirty' });
    expect(g(b, 'log', '--oneline').split('\n')).toHaveLength(1);
  });

  it('does not pull when this device has commits of its own (diverged)', async () => {
    commit(a, 'x.txt', 'a');
    g(a, 'push', '-q');
    commit(b, 'y.txt', 'b');
    const st = await make().check(b, { fetchNow: true, busy: false });
    expect(st).toMatchObject({ ahead: 1, behind: 1, blocked: 'diverged' });
  });

  it('does not pull under a running turn; takes it on a later pass', async () => {
    commit(a, 'x.txt', 'a');
    g(a, 'push', '-q');
    const sg = make();
    expect(await sg.check(b, { fetchNow: true, busy: true })).toEqual({ dirty: 0, ahead: 0, behind: 1 });
    expect(await sg.check(b, { fetchNow: false, busy: false })).toMatchObject({ pulled: 1 });
  });

  it('fetches at most every FETCH_EVERY_MS unless asked', async () => {
    let t = 1_000_000;
    let fetches = 0;
    const counting: GitRun = (args, o) => {
      if (args[0] === 'fetch') fetches++;
      return run(args, o);
    };
    const sg = make({ run: counting, now: () => t });
    await sg.check(b, { fetchNow: false, busy: false });
    await sg.check(b, { fetchNow: false, busy: false });
    expect(fetches).toBe(1);
    await sg.check(b, { fetchNow: true, busy: false });
    expect(fetches).toBe(2);
    t += FETCH_EVERY_MS;
    await sg.check(b, { fetchNow: false, busy: false });
    expect(fetches).toBe(3);
  });

  it('a branch with no upstream: its work is reported as not pushable yet', async () => {
    g(b, 'checkout', '-q', '-b', 'local-only');
    commit(b, 'z.txt', 'z');
    expect(await make().check(b, { fetchNow: true, busy: false })).toMatchObject({ ahead: 1, blocked: 'no-upstream' });
  });

  it('not a repository: no answer', async () => {
    const plain = join(root, 'plain');
    mkdirSync(plain);
    expect(await make().check(plain, { fetchNow: true, busy: false })).toBeUndefined();
  });
});

describe('clone — in the background, then linked on a later pass', () => {
  it('answers "cloning", then the folder (with relPath inside), and wakes a pass', async () => {
    mkdirSync(join(a, 'apps', 'web'), { recursive: true });
    commit(join(a, 'apps', 'web'), 'index.ts', 'x');
    g(a, 'push', '-q');
    let woke = 0;
    const sg = make({ onCloned: () => woke++ });
    const req = { url: remote, normalizedRemote: remote.replace(/\.git$/, ''), branch: 'main', relPath: 'apps/web/' };
    expect(await sg.clone(req)).toEqual({ error: 'cloning' });
    expect(await sg.clone(req)).toEqual({ error: 'cloning' }); // not twice
    for (let i = 0; i < 100 && woke === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(woke).toBe(1);
    const done = await sg.clone(req);
    expect(done).toEqual({ cwd: join(root, 'projects', 'remote', 'apps', 'web') });
    expect(g(join(root, 'projects', 'remote'), 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  });

  it('a branch the remote does not have: the default branch instead', async () => {
    let woke = 0;
    const sg = make({ onCloned: () => woke++ });
    const req = { url: remote, normalizedRemote: remote.replace(/\.git$/, ''), branch: 'gone-branch', relPath: '' };
    await sg.clone(req);
    for (let i = 0; i < 100 && woke === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await sg.clone(req)).toEqual({ cwd: join(root, 'projects', 'remote') });
  });

  it('an existing clone of the same repository in the projects folder is used, not cloned again', async () => {
    mkdirSync(join(root, 'projects'), { recursive: true });
    g(join(root, 'projects'), 'clone', '-q', remote, join(root, 'projects', 'remote'));
    let woke = 0;
    const sg = make({ onCloned: () => woke++ });
    const req = { url: remote, normalizedRemote: remote.replace(/\.git$/, ''), relPath: '' };
    await sg.clone(req);
    for (let i = 0; i < 100 && woke === 0; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await sg.clone(req)).toEqual({ cwd: join(root, 'projects', 'remote') });
  });

  it('a failed clone says why, leaves no half folder, and is not retried at once', async () => {
    let calls = 0;
    let woke = 0;
    const failing: GitRun = async (args) => {
      if (args[0] === 'clone') calls++;
      return { ok: false, stdout: '', stderr: 'fatal: could not read Username for https://example.com: terminal prompts disabled' };
    };
    const sg = make({ run: failing, onCloned: () => woke++ });
    const req = { url: 'https://example.com/team/private.git', normalizedRemote: 'example.com/team/private', relPath: '' };
    await sg.clone(req);
    for (let i = 0; i < 100 && woke === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(await sg.clone(req)).toEqual({ error: 'auth' });
    expect(await sg.clone(req)).toEqual({ error: 'auth' });
    expect(calls).toBe(1);
    expect(existsSync(join(root, 'projects', 'private'))).toBe(false);
  });

  it('the URL is passed after "--", never as an option', async () => {
    const seen: string[][] = [];
    const spy: GitRun = async (args) => {
      seen.push(args);
      return { ok: false, stdout: '', stderr: '' };
    };
    let woke = 0;
    const sg = make({ run: spy, onCloned: () => woke++ });
    await sg.clone({ url: 'https://example.com/a/b.git', normalizedRemote: 'example.com/a/b', relPath: '' });
    for (let i = 0; i < 100 && woke === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const c = seen.find((x) => x[0] === 'clone')!;
    expect(c[c.indexOf('--') + 1]).toBe('https://example.com/a/b.git');
  });
});

describe('pure parts', () => {
  it('prompts are off', () => {
    const env = nonInteractiveGitEnv({});
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_SSH_COMMAND).toContain('BatchMode=yes');
    expect(nonInteractiveGitEnv({ GIT_SSH_COMMAND: 'ssh -i key' }).GIT_SSH_COMMAND).toBe('ssh -i key');
  });

  it('parseStatus', () => {
    expect(parseStatus('## main...origin/main [ahead 2, behind 3]\n M a.ts\n?? b.ts\n')).toEqual({ upstream: true, ahead: 2, behind: 3, dirty: 2, tracked: 1 });
    expect(parseStatus('## main\n')).toEqual({ upstream: false, ahead: 0, behind: 0, dirty: 0, tracked: 0 });
  });

  it('clone error codes', () => {
    expect(cloneErrorCode('remote: Repository not found.')).toBe('auth');
    expect(cloneErrorCode('fatal: unable to access ... Could not resolve host: example.com')).toBe('network');
    expect(cloneErrorCode('', true)).toBe('timeout');
    expect(cloneErrorCode('something else')).toBe('failed');
  });

  it('folder names and the projects base', () => {
    expect(repoFolderName('git@github.example:team/svc.git')).toBe('svc');
    expect(repoFolderName('https://example.com/team/My Repo.git/')).toBe('My-Repo');
    expect(projectsBase(undefined, '/home/me')).toBe(join('/home/me', 'naby-projects'));
    const settings = join(root, 'settings.json');
    writeFileSync(settings, JSON.stringify({ projectFolderDefault: root }));
    expect(projectsBase(settings, '/home/me')).toBe(root);
    writeFileSync(settings, JSON.stringify({ projectFolderDefault: '/no/such/dir' }));
    expect(projectsBase(settings, '/home/me')).toBe(join('/home/me', 'naby-projects'));
  });
});
