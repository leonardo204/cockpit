// packages/feature/agent/src/server/lib/asideMemoryImport.ts
//
// ASIDE MEMORY IMPORT — the shell half (specs/memory-pages.md §12a, MP-M2b).
//
// Finds Aside's memory folder, reads it (read-only, R94), plans the import with
// the runtime's rules (`planAsideImport`), applies what the user kept on, and
// remembers whether the user was asked (R86). The runtime does the mapping and
// the trust rule (imported text is a page body, never a fact — R89).
//
// FINDING THE FOLDER (R85). The Aside CLI's `aside memory path` names it when
// the CLI is installed (PATH, then ~/.local/bin). Without the CLI, the default
// location `~/.aside/u/<n>/memory` is used when it exists. The files are then
// read directly: the CLI's `memory show` is one process per file, and reading a
// folder the CLI itself pointed at is the same read-only access.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import {
  addUserFact,
  applyAsideImport,
  asidePlanCategory,
  importedLines,
  planAsideImport,
  ASIDE_DEFAULT_OFF,
  type AsideFile,
  type AsidePlan,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { resolveCommandPath } from './commandPath';
import { projectDisplayNames } from './projectDisplayName';

/** R86: whether the one-time popup was answered. */
export const ASIDE_IMPORT_PROMPT_KEY = 'memory.aside.importPrompt';
/** "Later" asks again after this long. */
export const ASIDE_ASK_AGAIN_MS = 7 * 86_400_000;
/** Files larger than this are skipped (a runaway routine log is not memory). */
export const ASIDE_FILE_MAX_BYTES = 512 * 1024;

export type AsidePromptState = { state: 'asked-later' | 'declined' | 'imported'; at: number };

export function readAsidePrompt(store: Pick<Store, 'getSetting'>): AsidePromptState | undefined {
  try {
    const raw = store.getSetting(ASIDE_IMPORT_PROMPT_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as AsidePromptState;
    return v && (v.state === 'asked-later' || v.state === 'declined' || v.state === 'imported') && typeof v.at === 'number' ? v : undefined;
  } catch {
    return undefined;
  }
}

export function writeAsidePrompt(store: Pick<Store, 'setSetting'>, state: AsidePromptState['state'], at = Date.now()): void {
  store.setSetting(ASIDE_IMPORT_PROMPT_KEY, JSON.stringify({ state, at }));
}

/** R86: should the popup show now? Never after declined or imported; after
 *  "later", once seven days have passed. */
export function shouldAskAside(prompt: AsidePromptState | undefined, available: boolean, now = Date.now()): boolean {
  if (!available) return false;
  if (!prompt) return true;
  if (prompt.state === 'asked-later') return now - prompt.at >= ASIDE_ASK_AGAIN_MS;
  return false;
}

export type AsideLocation = { dir: string; via: 'cli' | 'folder'; account?: string };

function run(bin: string, args: string[], timeoutMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => resolve(err ? undefined : String(stdout)));
    } catch {
      resolve(undefined);
    }
  });
}

/** R85: where Aside's memory is, or undefined. `home` is for tests. */
export async function locateAsideMemory(opts: { home?: string; cli?: boolean } = {}): Promise<AsideLocation | undefined> {
  const home = opts.home ?? homedir();
  if (opts.cli !== false) {
    const bin = (await resolveCommandPath('aside').catch(() => null)) ?? (existsSync(join(home, '.local', 'bin', 'aside')) ? join(home, '.local', 'bin', 'aside') : null);
    if (bin) {
      const out = (await run(bin, ['memory', 'path'], 8000))?.trim().split('\n').pop()?.trim();
      if (out && existsSync(out) && statSync(out).isDirectory()) return { dir: out, via: 'cli' };
    }
  }
  const base = join(home, '.aside', 'u');
  try {
    for (const n of readdirSync(base).sort()) {
      const dir = join(base, n, 'memory');
      if (existsSync(dir) && statSync(dir).isDirectory()) return { dir, via: 'folder', account: `u${n}` };
    }
  } catch {
    /* no Aside */
  }
  return undefined;
}

/** Every Markdown file under the folder, skipping dot paths and huge files. */
export function readAsideFolder(dir: string): AsideFile[] {
  const out: AsideFile[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 4) return;
    let names: string[] = [];
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      if (name.startsWith('.')) continue;
      const full = join(d, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (name.endsWith('.md') && st.size <= ASIDE_FILE_MAX_BYTES) {
        try {
          const text = readFileSync(full, 'utf8');
          out.push({ path: relative(dir, full).replace(/\\/g, '/'), text, sha256: createHash('sha256').update(text).digest('hex') });
        } catch {
          /* unreadable file: skip */
        }
      }
    }
  };
  walk(dir, 0);
  return out;
}

function projectRefs(store: Store) {
  const name = projectDisplayNames(store);
  return store.listProjects().map((p) => ({ cwd: p.cwd, title: name(p.cwd) }));
}

function importedPages(store: Store) {
  return [...store.listMemoryPages(), ...store.listMemoryPages({ archived: true })].filter((p) => p.origin === 'aside');
}

export type AsidePreview = {
  location: AsideLocation;
  plan: AsidePlan;
  /** Category → how many files, for the preview's checkboxes (R88). */
  categories: { id: string; files: number; defaultOn: boolean; changed: number }[];
};

export function previewAside(store: Store, location: AsideLocation, files: readonly AsideFile[] = readAsideFolder(location.dir)): AsidePreview {
  const plan = planAsideImport(files, { projects: projectRefs(store), imported: importedPages(store) });
  const cats = new Map<string, { files: number; changed: number }>();
  for (const item of plan.items) {
    const c = asidePlanCategory(item);
    const e = cats.get(c) ?? { files: 0, changed: 0 };
    e.files += 1;
    if (item.status !== 'unchanged') e.changed += 1;
    cats.set(c, e);
  }
  return {
    location,
    plan,
    categories: [...cats.entries()].map(([id, e]) => ({ id, files: e.files, changed: e.changed, defaultOn: !ASIDE_DEFAULT_OFF.includes(id) })),
  };
}

/** Apply the import with the categories the user kept on (R88–R93). The caller
 *  labels the store `import-aside`. */
export function importAside(store: Store, location: AsideLocation, enabled: readonly string[], now = Date.now()) {
  const files = readAsideFolder(location.dir);
  const preview = previewAside(store, location, files);
  const result = applyAsideImport(store, preview.plan, new Map(files.map((f) => [f.path, f])), new Set(enabled), now);
  writeAsidePrompt(store, 'imported', now);
  return { result, counts: preview.plan.counts };
}

/** R91: the lines of an imported page the user may make their own. */
export function asidePageLines(store: Store, pageId: string): string[] | undefined {
  const page = store.getMemoryPage(pageId);
  if (!page || page.origin !== 'aside' || !page.importedBody) return undefined;
  return importedLines(page.importedBody);
}

/**
 * R91: the user picked one line — it becomes their own memory (`user` tier,
 * stated), filed into the matching naby page: `나` / `나비 작업 방식` for
 * USER.md / MEMORY.md, else the imported page itself.
 */
export function promoteAsideLine(store: Store, pageId: string, line: string) {
  const page = store.getMemoryPage(pageId);
  if (!page || page.origin !== 'aside') return { ok: false as const, error: 'not an imported page' };
  const lines = asidePageLines(store, pageId) ?? [];
  const text = line.trim();
  if (!lines.includes(text)) return { ok: false as const, error: 'that line is not on the page' };
  const target =
    page.category === 'me' || page.category === 'agent'
      ? store.listMemoryPages({ scope: 'user', scopeKey: page.scopeKey, category: page.category }).find((p) => p.slug === page.category)?.id ?? pageId
      : pageId;
  return addUserFact(store, target, text, Date.now(), { basis: `picked from Aside ${page.importRef ?? ''}`.trim() });
}

// ---------------------------------------------------------------------------
// The `/api/memory` aside.* actions
// ---------------------------------------------------------------------------

export type AsideAction =
  | { action: 'aside.detect' }
  | { action: 'aside.preview' }
  | { action: 'aside.import'; categories: string[] }
  | { action: 'aside.prompt'; state: 'asked-later' | 'declined' }
  | { action: 'aside.lines'; pageId: string }
  | { action: 'aside.promote'; pageId: string; line: string };

export type AsideActionResult =
  | {
      ok: true;
      aside?: {
        available: boolean;
        via?: 'cli' | 'folder';
        dir?: string;
        counts?: AsidePlan['counts'];
        ask?: boolean;
        prompt?: AsidePromptState;
      };
      preview?: { categories: AsidePreview['categories']; counts: AsidePlan['counts']; removed: number; changed: number };
      imported?: { created: number; updated: number; archived: number; journal: number };
      lines?: string[];
    }
  | { ok: false; error: string };

export function isAsideAction(action: unknown): action is AsideAction['action'] {
  return typeof action === 'string' && action.startsWith('aside.');
}

/** Cached for a minute: the popup check runs at every app start and the CLI
 *  call costs a process. */
let located: { at: number; loc: AsideLocation | undefined } | undefined;
async function locate(fresh = false): Promise<AsideLocation | undefined> {
  if (!fresh && located && Date.now() - located.at < 60_000) return located.loc;
  const loc = await locateAsideMemory();
  located = { at: Date.now(), loc };
  return loc;
}

export async function runAsideAction(body: AsideAction, store: Store): Promise<AsideActionResult> {
  switch (body.action) {
    case 'aside.detect': {
      const loc = await locate();
      const prompt = readAsidePrompt(store);
      if (!loc) return { ok: true, aside: { available: false, ...(prompt ? { prompt } : {}), ask: false } };
      const counts = previewAside(store, loc).plan.counts;
      const available = counts.pages + counts.journalDays > 0;
      return {
        ok: true,
        aside: { available, via: loc.via, dir: loc.dir, counts, ask: shouldAskAside(prompt, available), ...(prompt ? { prompt } : {}) },
      };
    }
    case 'aside.preview': {
      const loc = await locate(true);
      if (!loc) return { ok: false, error: 'Aside memory was not found on this computer' };
      const p = previewAside(store, loc);
      return {
        ok: true,
        preview: {
          categories: p.categories,
          counts: p.plan.counts,
          removed: p.plan.removed.length,
          changed: p.plan.items.filter((i) => i.status !== 'unchanged').length,
        },
      };
    }
    case 'aside.import': {
      if (!Array.isArray(body.categories)) return { ok: false, error: 'categories are required' };
      const loc = await locate(true);
      if (!loc) return { ok: false, error: 'Aside memory was not found on this computer' };
      const enabled = body.categories.filter((c): c is string => typeof c === 'string');
      const { result } = store.runAsMemoryActor({ actor: 'import-aside', reason: loc.dir }, () => importAside(store, loc, enabled));
      return { ok: true, imported: result };
    }
    case 'aside.prompt': {
      if (body.state !== 'asked-later' && body.state !== 'declined') return { ok: false, error: 'state must be asked-later or declined' };
      writeAsidePrompt(store, body.state);
      return { ok: true };
    }
    case 'aside.lines': {
      const lines = typeof body.pageId === 'string' ? asidePageLines(store, body.pageId) : undefined;
      return lines ? { ok: true, lines } : { ok: false, error: 'not an imported page' };
    }
    case 'aside.promote': {
      if (typeof body.pageId !== 'string' || typeof body.line !== 'string') return { ok: false, error: 'pageId and line are required' };
      const r = store.runAsMemoryActor({ actor: 'import-aside', reason: 'picked by the user' }, () => promoteAsideLine(store, body.pageId, body.line));
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }
    default:
      return { ok: false, error: 'unknown action' };
  }
}
