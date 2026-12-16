import { describe, it, expect } from 'vitest';
import { findNestedRepos, mergeNestedEntries, type ListDir } from './gitRepoScan';

/** A fake tree: each key is a folder (relative, '' = root), its value the
 *  entries in it; a name ending in '/' is a directory. */
function fakeFs(tree: Record<string, string[]>): ListDir {
  return async (abs) => {
    const rel = abs === '/p' ? '' : abs.slice('/p/'.length);
    const list = tree[rel];
    if (!list) throw new Error('ENOENT');
    return list.map((n) => ({ name: n.replace(/\/$/, ''), isDir: n.endsWith('/') }));
  };
}

describe('findNestedRepos', () => {
  it('finds repositories below the root, not the root itself', async () => {
    const ls = fakeFs({
      '': ['.git/', 'design/', 'src/', 'README.md'],
      design: ['graph-mock/', 'home-mock/', 'ops-dash/'],
      'design/graph-mock': ['.git/', 'index.html'],
      'design/home-mock': ['.git', 'index.html'], // a .git FILE (submodule/worktree)
      'design/ops-dash': ['index.html'],
      src: ['a.ts'],
    });
    const { repos, truncated } = await findNestedRepos('/p', {}, ls);
    expect(repos).toEqual(['design/graph-mock', 'design/home-mock']);
    expect(truncated).toBe(false);
  });

  it('skips node_modules and build output, and an unreadable folder', async () => {
    const ls = fakeFs({
      '': ['node_modules/', 'dist/', 'locked/', 'app/'],
      node_modules: ['x/'],
      'node_modules/x': ['.git/'],
      dist: ['.git/'],
      app: ['.git/'],
    });
    expect((await findNestedRepos('/p', {}, ls)).repos).toEqual(['app']);
  });

  it('stops at the depth limit and reports truncation at the dir limit', async () => {
    const ls = fakeFs({ '': ['a/'], a: ['b/'], 'a/b': ['c/'], 'a/b/c': ['.git/'] });
    expect((await findNestedRepos('/p', { maxDepth: 2 }, ls)).repos).toEqual([]);
    expect((await findNestedRepos('/p', { maxDepth: 3 }, ls)).repos).toEqual(['a/b/c']);
    expect((await findNestedRepos('/p', { maxDirs: 2 }, ls)).truncated).toBe(true);
  });
});

describe('mergeNestedEntries', () => {
  it('re-roots nested entries and drops the parent’s line for that folder', () => {
    const merged = mergeNestedEntries(
      [
        { path: 'design/graph-mock/', state: 'untracked' },
        { path: 'README.md', state: 'modified' },
      ],
      [{ prefix: 'design/graph-mock', entries: [{ path: 'index.html', state: 'modified' }] }],
    );
    expect(merged).toEqual([
      { path: 'README.md', state: 'modified' },
      { path: 'design/graph-mock/index.html', state: 'modified' },
    ]);
  });
});
