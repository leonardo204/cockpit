import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStore, nabyHomeDir } from '../../../../../../../dist/naby-runtime.mjs';
import { syncEnv } from './syncService';
import { teamsProjectCwd } from './teams/briefing';

/**
 * What the sync runner asks of the app (plan-naby 2.3): git facts from real
 * repositories, the one matching folder (or none when it is ambiguous), the
 * Teams project kept home, and the sidebar layout read and merged in the
 * shell's own format.
 */

function repo(dir: string, remote: string) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir });
}

describe('syncEnv', () => {
  const root = mkdtempSync(join(tmpdir(), 'naby-syncenv-'));
  const store = new SqliteStore({ path: join(root, 'app.db') });
  const app = join(root, 'app');
  const twinA = join(root, 'twin-a');
  const twinB = join(root, 'twin-b');
  repo(app, 'git@example.com:team/app.git');
  mkdirSync(join(app, 'web'));
  repo(twinA, 'https://example.com/team/twin');
  repo(twinB, 'git@example.com:team/twin.git');
  for (const cwd of [app, join(app, 'web'), twinA, twinB]) store.upsertProject(cwd, {});
  const env = syncEnv(store);

  it('reads the remote and the path inside the repository', async () => {
    expect(await env.gitInfo!(app)).toEqual({ remote: 'git@example.com:team/app.git', relPath: '' });
    expect((await env.gitInfo!(join(app, 'web')))?.relPath).toBe('web/');
    expect(await env.gitInfo!('naby-sync:r:abc')).toBeUndefined();
  });

  it('links to the one matching folder; two clones of one repo are left for the user to pick', async () => {
    expect(await env.findGitFolder!('example.com/team/app', '')).toBe(app);
    expect(await env.findGitFolder!('example.com/team/app', 'web/')).toBe(join(app, 'web'));
    expect(await env.findGitFolder!('example.com/team/twin', '')).toBeUndefined();
    expect(await env.findGitFolder!('example.com/team/none', '')).toBeUndefined();
  });

  it('keeps the Teams project home; chat projects are chat-only', () => {
    expect(env.projectInfo(teamsProjectCwd())).toEqual({ excluded: true, chatOnly: false });
    expect(env.projectInfo(join(nabyHomeDir(), 'chats', 'Naby')).chatOnly).toBe(true);
    expect(env.projectInfo(app)).toEqual({ excluded: false, chatOnly: false });
  });

  it('writes a received layout over the stored one, keeping projects it does not name', () => {
    store.setSetting('sidebar.projectOrder', JSON.stringify([twinB, app, twinA]));
    env.writeLayout!({ order: [twinA, app], groups: [{ id: 'g1', name: 'Clients', collapsed: false, cwds: [app] }] });
    const order = JSON.parse(store.getSetting('sidebar.projectOrder')!) as string[];
    expect(order.slice(0, 2)).toEqual([twinA, app]);
    expect(order).toContain(twinB);
    const read = env.readLayout!();
    expect(read.order.slice(0, 2)).toEqual([twinA, app]);
    expect(read.groups).toEqual([{ id: 'g1', name: 'Clients', collapsed: false, cwds: [app] }]);
  });

  it('a split-off conversation is titled in Korean unless English is chosen', () => {
    expect(env.forkTitle!('예산')).toMatch(/^예산 \(/);
  });
});

describe('unlinked projects are read only (wiring)', () => {
  const read = (p: string) => readFileSync(join(__dirname, p), 'utf8');
  it('the engine refuses a turn in an unlinked project', () => {
    const src = read('../engines/naby.ts');
    expect(src).toContain("if (typeof ctx.cwd === 'string' && isUnlinkedProjectCwd(ctx.cwd))");
  });
  it('a note takes the composer\'s place there, and the project page offers to link a folder', () => {
    const chat = read('../../client/Chat.tsx');
    expect(chat).toContain('{isUnlinkedProjectCwd(initialCwd) ? (');
    expect(chat).toContain('data-testid="chat-unlinked-note"');
    const tm = read('../../../../workspace/src/client/TabManager.tsx');
    expect(tm).toContain('data-testid="unlinked-project-banner"');
    expect(tm).toContain("syncAction({ action: 'linkFolder', cwd: initialCwd, folder })");
    expect(read('../../../../../../src/app/project/page.tsx')).toContain('chatOnly={chatOnly || unlinked}');
  });
});
