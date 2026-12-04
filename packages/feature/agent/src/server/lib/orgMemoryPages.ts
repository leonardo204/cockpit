// packages/feature/agent/src/server/lib/orgMemoryPages.ts
//
// ORGANIZATION MEMORY PAGES (specs/memory-pages.md §7.4, MP-M2b).
//
// The org harness package may carry a `memory/` folder of Markdown pages
// (frontmatter slug / title / aliases / category). Each becomes a read-only
// page in the "조직 공용" category (scope `org`, origin `org`), its text as the
// page body (R33, R34). A new package version replaces the bodies; a page the
// new version no longer carries is archived (R35). The writes are labelled
// `org-sync` in the memory history.
//
// The package is the sha256-verified one `readCurrentOrgPackage` returns; this
// module only reads it. Today's package has no `memory/` folder, so this is a
// no-op until the harness ships one.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  freeSlug,
  nabyHomeDir,
  parseAsidePage,
  readCurrentOrgPackage,
  slugify,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';

export const ORG_MEMORY_SCOPE_KEY = 'default';
const MAX_BYTES = 256 * 1024;

export type OrgMemoryFile = { path: string; text: string; sha256: string };

/** The package's `memory/` Markdown files, or [] when there is no package or folder. */
export function readOrgMemoryFiles(home: string = nabyHomeDir()): { version?: string; files: OrgMemoryFile[] } {
  const pkg = readCurrentOrgPackage(home);
  if (!pkg) return { files: [] };
  const dir = join(pkg.dir, 'memory');
  if (!existsSync(dir)) return { version: pkg.version, files: [] };
  const files: OrgMemoryFile[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 3) return;
    for (const name of readdirSync(d).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(d, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, depth + 1);
      else if (name.endsWith('.md') && st.size <= MAX_BYTES) {
        const text = readFileSync(full, 'utf8');
        files.push({ path: relative(dir, full).replace(/\\/g, '/'), text, sha256: createHash('sha256').update(text).digest('hex') });
      }
    }
  };
  try {
    walk(dir, 0);
  } catch {
    return { version: pkg.version, files: [] };
  }
  return { version: pkg.version, files };
}

/** Apply the package's memory pages to the store. Returns counts. */
export function syncOrgMemoryPages(store: Store, files: readonly OrgMemoryFile[], now = Date.now()) {
  const existing = [...store.listMemoryPages({ scope: 'org' }), ...store.listMemoryPages({ scope: 'org', archived: true })].filter(
    (p) => p.origin === 'org',
  );
  const byRef = new Map(existing.map((p) => [p.importRef ?? '', p]));
  let created = 0;
  let updated = 0;
  let archived = 0;
  return store.runAsMemoryActor({ actor: 'org-sync' }, () => {
    const seen = new Set<string>();
    for (const f of files) {
      const ref = `org:${f.path}`;
      seen.add(ref);
      const parsed = parseAsidePage(f.text);
      const title = (parsed.front.title ?? parsed.h1 ?? f.path.replace(/\.md$/, '')).slice(0, 120);
      const prev = byRef.get(ref);
      const common = {
        category: 'org',
        title,
        aliases: parsed.front.aliases.slice(0, 20),
        scope: 'org' as const,
        scopeKey: ORG_MEMORY_SCOPE_KEY,
        origin: 'org' as const,
        importedBody: f.text,
        importRef: ref,
        importSha256: f.sha256,
        importedAt: now,
      };
      if (prev) {
        if (prev.importSha256 === f.sha256 && prev.archivedAt === undefined) continue;
        if (prev.archivedAt !== undefined) store.setMemoryPageArchived(prev.id, undefined);
        store.putMemoryPage({ id: prev.id, slug: prev.slug, ...common });
        updated += 1;
      } else {
        store.putMemoryPage({ slug: freeSlug(store, slugify(parsed.front.slug ?? title), 'org', 'org', ORG_MEMORY_SCOPE_KEY), ...common });
        created += 1;
      }
    }
    for (const p of existing) {
      if (p.archivedAt === undefined && !seen.has(p.importRef ?? '')) {
        store.setMemoryPageArchived(p.id, now);
        archived += 1;
      }
    }
    return { created, updated, archived };
  });
}

/** Read the current package and sync. Never throws. */
export function refreshOrgMemoryPages(store: Store): { created: number; updated: number; archived: number } | undefined {
  try {
    return syncOrgMemoryPages(store, readOrgMemoryFiles().files);
  } catch (e) {
    console.warn(`[org-memory] not synced: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}
