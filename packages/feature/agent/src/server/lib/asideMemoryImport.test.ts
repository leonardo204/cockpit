import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getStore } from '../engines/naby';
import {
  ASIDE_ASK_AGAIN_MS,
  asidePageLines,
  importAside,
  locateAsideMemory,
  previewAside,
  promoteAsideLine,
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

  it('imports pages as external reference pages, no facts; a picked line becomes the user\'s own memory in 나', async () => {
    const loc = (await locateAsideMemory({ home, cli: false }))!;
    const store = getStore();
    const { result } = store.runAsMemoryActor({ actor: 'import-aside' }, () => importAside(store, loc, ['me', 'agent', 'concepts', 'journal']));
    expect(result.created).toBe(3);
    expect(result.journal).toBe(1);
    expect(readAsidePrompt(store)?.state).toBe('imported');
    const userPage = store.listMemoryPages().find((p) => p.origin === 'aside' && p.importRef === 'USER.md')!;
    expect(asidePageLines(store, userPage.id)).toEqual(['Prefers tables', 'Lives in Incheon']);
    const r = store.runAsMemoryActor({ actor: 'import-aside' }, () => promoteAsideLine(store, userPage.id, 'Prefers tables'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.item.provenance.source).toBe('user');
    expect(r.item.status).toBe('confirmed');
    const mePage = store.listMemoryPages({ category: 'me' }).find((p) => p.slug === 'me')!;
    expect(store.listMemoryMemberships([r.item.id])[0]?.pageId).toBe(mePage.id);
    expect(promoteAsideLine(store, userPage.id, 'a line that is not there').ok).toBe(false);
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
