import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getStore } from '../engines/naby';
import {
  ASIDE_ASK_AGAIN_MS,
  ASIDE_FACTS_BACKFILL_KEY,
  backfillAsideFacts,
  importAside,
  locateAsideMemory,
  previewAside,
  readAsidePrompt,
  shouldAskAside,
} from './asideMemoryImport';
import { syncOrgMemoryPages } from './orgMemoryPages';
import { MEMORY_PAGES_MIGRATED_KEY, migrateMemoryToPages } from '../../../../../../../dist/naby-runtime.mjs';

/**
 * memory-pages §12a / §7.4 — the Aside import and the org memory pages, on a
 * FAKE Aside home in a temp dir (the user's real ~/.aside is never read).
 */

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'naby-aside-'));
  const dir = join(home, '.aside', 'u', '0', 'memory');
  mkdirSync(join(dir, 'concepts'), { recursive: true });
  mkdirSync(join(dir, 'episodic'), { recursive: true });
  mkdirSync(join(dir, 'routines', 'r1'), { recursive: true });
  writeFileSync(join(dir, 'USER.md'), '# User Briefing\n\n## Current\n\n- Prefers tables\n- Lives in Incheon\n');
  writeFileSync(join(dir, 'MEMORY.md'), '# Memory Briefing\n\n- Always cite sources\n');
  writeFileSync(join(dir, 'TAXONOMY.md'), '# rules\n');
  writeFileSync(join(dir, '.history.jsonl'), '{}\n');
  writeFileSync(join(dir, 'concepts', 'reports.md'), '# Reports\n\n---\ntitle: Report format\ncategory: concepts\n---\n\n## Current\n- Conclusion first\n');
  writeFileSync(join(dir, 'episodic', '2026-12-04.md'), '## 09:00 Planned the week\nok\n');
  writeFileSync(join(dir, 'routines', 'r1', 'MEMORY.md'), '# Job\n');
  getStore().setSetting(MEMORY_PAGES_MIGRATED_KEY, '');
  migrateMemoryToPages(getStore(), { force: true });
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('Aside import', () => {
  it('finds the folder without the CLI and previews it; routines are off by default', async () => {
    const loc = await locateAsideMemory({ home, cli: false });
    expect(loc?.via).toBe('folder');
    const p = previewAside(getStore(), loc!);
    expect(p.plan.counts.pages).toBe(3); // USER, MEMORY, concepts/reports
    expect(p.plan.counts.journalDays).toBe(1);
    expect(p.categories.find((c) => c.id === 'routines')?.defaultOn).toBe(false);
    expect(p.plan.items.some((i) => i.path === 'TAXONOMY.md' || i.path.startsWith('.'))).toBe(false);
  });

  it('importing means using it: every line becomes confirmed memory on the matching naby page (R91a)', async () => {
    const loc = (await locateAsideMemory({ home, cli: false }))!;
    const store = getStore();
    const { result, facts } = store.runAsMemoryActor({ actor: 'import-aside' }, () => importAside(store, loc, ['me', 'agent', 'concepts', 'journal']));
    expect(result.created).toBe(3);
    expect(result.journal).toBe(1);
    expect(facts.added).toBe(4);
    expect(readAsidePrompt(store)?.state).toBe('imported');
    const pageOf = (value: string) => {
      const item = store.getScopedMemory('user', 'local', { search: value })[0]!;
      const pageId = store.listMemoryMemberships([item.id])[0]?.pageId;
      return { item, page: store.listMemoryPages().find((p) => p.id === pageId)! };
    };
    const tables = pageOf('Prefers tables');
    expect(tables.page.slug).toBe('me');
    // R91e: the Aside USER.md page is merged into 나 — not a tree node of its own.
    const { runMemoryPagesAction } = await import('./memoryPagesApi');
    const tree = runMemoryPagesAction({ action: 'pages.tree' }, store) as { tree?: { categories: { pages: { title: string }[] }[] } };
    const titles = tree.tree!.categories.flatMap((c) => c.pages.map((p) => p.title));
    expect(titles).not.toContain('Aside USER.md');
    expect(titles).not.toContain('Aside MEMORY.md');
    expect(tables.item.status).toBe('confirmed');
    // Aside's words, approved by the user: trusted, but below what the user said.
    expect(tables.item.provenance.source).toBe('artifact');
    expect(pageOf('Always cite sources').page.slug).toBe('agent');
    expect(pageOf('Conclusion first').page.origin).toBe('aside');
    // Re-import: nothing new, nothing doubled.
    const again = store.runAsMemoryActor({ actor: 'import-aside' }, () => importAside(store, loc, ['me', 'agent', 'concepts', 'journal']));
    expect(again.facts.added).toBe(0);
    expect(store.getScopedMemory('user', 'local', { search: 'Prefers tables' })).toHaveLength(1);
  });

  it('the boot back-fill runs once; a memory deleted after it stays deleted', () => {
    const store = getStore();
    store.setSetting(ASIDE_FACTS_BACKFILL_KEY, '');
    expect(backfillAsideFacts(store)?.added).toBe(0); // already there from the import
    const item = store.getScopedMemory('user', 'local', { search: 'Lives in Incheon' })[0]!;
    store.deleteMemory({ id: item.id });
    expect(backfillAsideFacts(store)).toBeUndefined();
    expect(store.getScopedMemory('user', 'local', { search: 'Lives in Incheon' })).toHaveLength(0);
  });

  it('asks once: never after declined or imported, again 7 days after later', () => {
    const now = Date.now();
    expect(shouldAskAside(undefined, true, now)).toBe(true);
    expect(shouldAskAside(undefined, false, now)).toBe(false);
    expect(shouldAskAside({ state: 'declined', at: now - 1e10 }, true, now)).toBe(false);
    expect(shouldAskAside({ state: 'imported', at: now - 1e10 }, true, now)).toBe(false);
    expect(shouldAskAside({ state: 'asked-later', at: now - 1000 }, true, now)).toBe(false);
    expect(shouldAskAside({ state: 'asked-later', at: now - ASIDE_ASK_AGAIN_MS }, true, now)).toBe(true);
  });
});

describe('org memory pages', () => {
  it('package pages become read-only org pages; a new version updates them; a dropped one is archived', () => {
    const store = getStore();
    const v1 = [
      { path: 'policies.md', text: '# Policies\n\n---\ntitle: 사내 정책\n---\n- 보안 규칙\n', sha256: 'p1' },
      { path: 'glossary.md', text: '# Glossary\n', sha256: 'g1' },
    ];
    expect(syncOrgMemoryPages(store, v1)).toEqual({ created: 2, updated: 0, archived: 0 });
    const page = store.listMemoryPages({ scope: 'org' }).find((p) => p.importRef === 'org:policies.md')!;
    expect(page.category).toBe('org');
    expect(page.origin).toBe('org');
    expect(page.title).toBe('사내 정책');
    const v2 = [{ path: 'policies.md', text: v1[0]!.text + '- 추가\n', sha256: 'p2' }];
    expect(syncOrgMemoryPages(store, v2)).toEqual({ created: 0, updated: 1, archived: 1 });
    expect(store.listMemoryRevisions({ targetKind: 'page', targetIds: [page.id] })[0]?.actor).toBe('org-sync');
  });
});
