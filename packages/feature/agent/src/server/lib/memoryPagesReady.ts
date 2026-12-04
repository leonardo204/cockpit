// packages/feature/agent/src/server/lib/memoryPagesReady.ts
//
// THE MEMORY PAGES' ONE-TIME STEPS, in one place (memory-pages §13.2, R91a,
// R91e): file the existing facts into pages, rename the old `나` page title to
// `사용자`, turn previously imported Aside lines into memory, and move facts
// off merged Aside pages.
//
// Run at boot AND the first time the memory pages are read in this process.
// Boot alone was not enough: an app started before these steps existed keeps
// its old boot code while the API routes load the new code from disk, and the
// pages then showed every count as 0 (found 2026-12-04 on the user's own DB).
// Every step is idempotent; after the first call in a process this is free.

import { mergeAsidePages, migrateMemoryToPages, renameLegacyMePage, type Store } from '../../../../../../../dist/naby-runtime.mjs';
import { backfillAsideFacts } from './asideMemoryImport';
import { projectDisplayNames } from './projectDisplayName';

let done = false;

export type MemoryPagesReadyResult = {
  migration?: { pages: number; filed: number; skipped: number };
  asideAdded?: number;
  merged?: number;
};

export function ensureMemoryPagesReady(store: Store, opts: { force?: boolean } = {}): MemoryPagesReadyResult {
  if (done && !opts.force) return {};
  const out: MemoryPagesReadyResult = {};
  const r = migrateMemoryToPages(store, { projectTitle: projectDisplayNames(store), orgIds: ['default'] });
  if (r.ran) out.migration = { pages: r.pages, filed: r.filed, skipped: r.skipped };
  store.runAsMemoryActor({ actor: 'migration', reason: "the me page is called '사용자'" }, () => renameLegacyMePage(store));
  const aside = backfillAsideFacts(store);
  if (aside) out.asideAdded = aside.added;
  const merged = store.runAsMemoryActor({ actor: 'import-aside', reason: 'Aside pages merge into their naby pages (R91e)' }, () => mergeAsidePages(store));
  if (merged) out.merged = merged;
  done = true;
  return out;
}

/** Tests: forget that the steps ran in this process. */
export function resetMemoryPagesReadyForTests(): void {
  done = false;
}
