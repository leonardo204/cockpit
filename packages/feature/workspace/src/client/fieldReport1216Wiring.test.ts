import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Field report 2026-12-16 — source assertions for wiring jsdom cannot see
 * (real drags, real git, layout).
 */
const read = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');
const AGENT = ['..', '..', '..', 'agent', 'src', 'client'];

describe('file panel refresh — folders only, expansion kept', () => {
  const PANEL = read('FileBrowserPanel.tsx');
  it('re-reads every open folder through one epoch', () => {
    expect(PANEL).toContain('(nonces[rel] ?? 0) + epoch');
    expect(PANEL).toContain('setEpoch((n) => n + 1);');
  });
  it('does not blank a folder on refresh (that folded the tree up)', () => {
    expect(PANEL).toMatch(/if \(shownFor\.current !== key\) \{\s*shownFor\.current = key;\s*setEntries\(null\);/);
  });
});

describe('chat drops recognise the tree’s OS drag', () => {
  it('composer and conversation both claim it before treating files as outside ones', () => {
    for (const f of ['ChatInput.tsx', 'Chat.tsx']) {
      const src = read(...AGENT, f);
      expect(src, f).toContain('claimOutgoingFileDrag(');
    }
  });
});

describe('git panel — nested repositories', () => {
  const GIT = read('GitPanel.tsx');
  it('asks which repositories exist and reads the picked one', () => {
    expect(GIT).toContain('/api/git/repos?cwd=');
    expect(GIT).toContain("const cwd = repoRel ? joinRel(projectCwd, repoRel) : projectCwd;");
    expect(GIT).toContain('/api/git/overview?cwd=${encodeURIComponent(cwd)}');
  });
  it('diffs run in the picked repository, and the watcher stays on the project', () => {
    expect(GIT).toContain('openDiffIn({ ...target, cwd })');
    expect(GIT).toContain('/ws/fs-watch?cwd=${encodeURIComponent(projectCwd)}');
    expect(read('TabManager.tsx')).toContain('cwd: target.cwd ?? initialCwd');
  });
});
