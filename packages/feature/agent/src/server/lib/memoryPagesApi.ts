// packages/feature/agent/src/server/lib/memoryPagesApi.ts
//
// THE MEMORY PAGES ACTIONS (specs/memory-pages.md §14 API, MP-M1).
//
// `/api/memory` routes every `pages.*`, `facts.*`, `brief.*`, `history.*` and
// `journal.*` action here. The rules are the runtime's (`memory-pages.ts`,
// `memory-revisions.ts`); this module validates the wire input and shapes the
// answer. Every write runs inside `runAsMemoryActor({ actor: 'user' })` — set by
// the route — so the history says the person did it.
//
// Project page titles use the shell's display name (the user's project title,
// else the folder name), the same name the sidebar shows.

import {
  addUserFact,
  categoryOf,
  freeSlug,
  memoryPageView,
  memoryTree,
  moveFactsToPage,
  readBrief,
  readBriefCap,
  MEMORY_BRIEF_TOKENS_KEY,
  MEMORY_BRIEF_TOKENS_MIN,
  MEMORY_BRIEF_TOKENS_MAX,
  revertMemoryRevision,
  exportMemoryMarkdown,
  planMarkdownImport,
  applyMarkdownImport,
  type MarkdownFile,
  type MarkdownPlan,
  readTaxonomy,
  readFilingEnabled,
  readJournalEnabled,
  readJournalRetentionDays,
  DEFAULT_TAXONOMY,
  MEMORY_TAXONOMY_KEY,
  MEMORY_TAXONOMY_MAX,
  MEMORY_FILING_ENABLED_KEY,
  MEMORY_JOURNAL_ENABLED_KEY,
  MEMORY_JOURNAL_RETENTION_KEY,
  revisionRevertible,
  slugify,
  MEMORY_PAGE_NOTE_MAX,
  type Brief,
  type MemoryBriefMode,
  type MemoryJournalEntry,
  type MemoryPage,
  type MemoryRevision,
  type MemoryRevisionTarget,
  type MemoryScope,
  type MemoryTree,
  type PageView,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { ensureMemoryPagesReady } from './memoryPagesReady';
import { projectDisplayNames } from './projectDisplayName';
import { readZip, writeZip } from './zipLite';

/** The export's top folder, also stripped on import when every file shares it. */
function exportFolder(now = new Date()): string {
  return `naby-memory-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** Unzip an edited export into Markdown files (top folder stripped). */
export function filesFromZip(zipBase64: string): MarkdownFile[] {
  const entries = readZip(Buffer.from(zipBase64, 'base64')).filter((e) => e.path.endsWith('.md'));
  const firstSeg = (p: string) => p.split('/')[0] ?? '';
  const top = entries.length > 0 && entries.every((e) => e.path.includes('/') && firstSeg(e.path) === firstSeg(entries[0]!.path)) ? `${firstSeg(entries[0]!.path)}/` : '';
  return entries.map((e) => ({ path: top ? e.path.slice(top.length) : e.path, text: Buffer.from(e.data).toString('utf8') }));
}

export type MemoryPagesAction =
  | { action: 'pages.tree' }
  | { action: 'pages.get'; id: string }
  | {
      action: 'pages.put';
      id?: string;
      category?: string;
      title?: string;
      aliases?: string[];
      userNote?: string;
      description?: string;
      scope?: MemoryScope;
      scopeKey?: string;
    }
  | { action: 'pages.archive'; id: string }
  | { action: 'pages.restore'; id: string }
  | { action: 'pages.archived' }
  | { action: 'facts.move'; ids: string[]; pageId?: string | null }
  | { action: 'facts.add'; pageId: string; value: string }
  | { action: 'facts.brief'; id: string; mode: MemoryBriefMode }
  | { action: 'brief.get' }
  | { action: 'brief.setCap'; tokens: number }
  | { action: 'history.list'; targetKind?: MemoryRevisionTarget; targetId?: string; since?: number; limit?: number }
  | { action: 'history.revert'; id: string; force?: boolean }
  | { action: 'journal.list'; day?: string; pageId?: string; limit?: number }
  | { action: 'journal.delete'; id: string }
  | { action: 'taxonomy.get' }
  | { action: 'taxonomy.set'; text: string }
  | { action: 'markdown.export' }
  | { action: 'markdown.preview'; zipBase64: string }
  | { action: 'markdown.apply'; zipBase64: string; pick: string[] }
  | { action: 'pagesSettings.get' }
  | { action: 'pagesSettings.set'; filingEnabled?: boolean; journalEnabled?: boolean; journalRetentionDays?: number };

/** `groupSize` > 1: undoing this line undoes the whole group (R41) — the
 *  window must say so before the click, not after. */
export type RevisionView = MemoryRevision & { revertible: boolean; targetLabel?: string; groupSize?: number };

export type MemoryPagesResult =
  | {
      ok: true;
      tree?: MemoryTree;
      view?: Omit<PageView, 'revisions'> & { revisions: RevisionView[]; projectTitle?: string };
      page?: MemoryPage;
      pages?: MemoryPage[];
      briefs?: { me: BriefWire; agent: BriefWire };
      revisions?: RevisionView[];
      journal?: MemoryJournalEntry[];
      moved?: number;
      reverted?: number;
      projectTitles?: Record<string, string>;
      taxonomy?: { text: string; custom: boolean; defaultText: string; max: number };
      pagesSettings?: { filingEnabled: boolean; journalEnabled: boolean; journalRetentionDays: number };
      markdown?: { fileName?: string; zipBase64?: string; files?: number; plan?: MarkdownPlan; applied?: number; failed?: { id: string; error: string }[] };
    }
  | { ok: false; error: string; reason?: string };

type BriefWire = Omit<Brief, 'lines' | 'overflow' | 'withheld'> & {
  lines: { id: string; value: string; tokens: number; reason: string; tier?: string }[];
  overflow: number;
  withheld: number;
};

export function isMemoryPagesAction(action: unknown): action is MemoryPagesAction['action'] {
  return typeof action === 'string' && /^(pages|facts|brief|history|journal|taxonomy|pagesSettings|markdown)\./.test(action);
}

function briefWire(b: Brief): BriefWire {
  return {
    kind: b.kind,
    tokens: b.tokens,
    cap: b.cap,
    lines: b.lines.map((l) => ({
      id: l.item.id,
      value: l.item.value,
      tokens: l.tokens,
      reason: l.reason,
      ...(l.item.tier ? { tier: l.item.tier } : {}),
    })),
    overflow: b.overflow.length,
    withheld: b.withheld.length,
  };
}

/** A short label for a revision's target, so the history reads without
 *  opening each row (the fact's current value, or the page's title). */
function withLabels(store: Store, revs: MemoryRevision[]): RevisionView[] {
  const groupSizes = new Map<string, number>();
  const sizeOf = (g: string) => {
    let n = groupSizes.get(g);
    if (n === undefined) {
      n = store.listMemoryRevisions({ groupId: g }).length;
      groupSizes.set(g, n);
    }
    return n;
  };
  return revs.map((r) => {
    let targetLabel: string | undefined;
    try {
      if (r.targetKind === 'fact' || r.targetKind === 'brief') {
        const item = r.targetId !== '*' ? store.getMemoryById(r.targetId) : undefined;
        targetLabel = item?.summary ?? item?.value ?? (typeof r.after?.value === 'string' ? r.after.value : undefined);
      } else if (r.targetKind === 'page') {
        targetLabel = store.getMemoryPage(r.targetId)?.title ?? (typeof r.after?.title === 'string' ? r.after.title : undefined);
      }
    } catch {
      targetLabel = undefined;
    }
    const groupSize = r.groupId ? sizeOf(r.groupId) : 1;
    return {
      ...r,
      revertible: revisionRevertible(r),
      ...(targetLabel ? { targetLabel: targetLabel.slice(0, 160) } : {}),
      ...(groupSize > 1 ? { groupSize } : {}),
    };
  });
}

function readIds(raw: unknown, cap = 200): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, cap);
}

const SCOPES: readonly MemoryScope[] = ['user', 'project', 'org'];

function taxonomyView(store: Store, language: 'ko' | 'en') {
  const t = readTaxonomy(store, language);
  return { text: t.text, custom: t.custom, defaultText: DEFAULT_TAXONOMY[language], max: MEMORY_TAXONOMY_MAX };
}

function pagesSettingsView(store: Store) {
  return {
    filingEnabled: readFilingEnabled(store),
    journalEnabled: readJournalEnabled(store),
    journalRetentionDays: readJournalRetentionDays(store),
  };
}

/** `language` is the app language (the route reads it; tests pass it). */
export function runMemoryPagesAction(body: MemoryPagesAction, store: Store, language: 'ko' | 'en' = 'ko'): MemoryPagesResult {
  // The one-time steps, if this process has not run them (memoryPagesReady.ts).
  try {
    ensureMemoryPagesReady(store);
  } catch (e) {
    console.warn(`[memory-pages] one-time steps failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  switch (body.action) {
    case 'pages.tree': {
      const tree = memoryTree(store);
      const name = projectDisplayNames(store);
      const projectTitles: Record<string, string> = {};
      for (const c of tree.categories) for (const p of c.pages) if (p.scope === 'project') projectTitles[p.scopeKey] = name(p.scopeKey);
      for (const u of tree.unfiled) if (u.scope === 'project') projectTitles[u.scopeKey] = name(u.scopeKey);
      return { ok: true, tree, projectTitles };
    }

    case 'pages.get': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const view = memoryPageView(store, body.id);
      if (!view) return { ok: false, error: 'no such page' };
      const projectTitle = view.page.scope === 'project' ? projectDisplayNames(store)(view.page.scopeKey) : undefined;
      return {
        ok: true,
        view: { ...view, revisions: withLabels(store, view.revisions), ...(projectTitle ? { projectTitle } : {}) },
      };
    }

    case 'pages.put': {
      const existing = typeof body.id === 'string' && body.id ? store.getMemoryPage(body.id) : undefined;
      if (body.id && !existing) return { ok: false, error: 'no such page' };
      if (existing && categoryOf(existing.category)?.readOnly) return { ok: false, error: 'this page is read-only' };
      const title = typeof body.title === 'string' ? body.title.trim() : existing?.title;
      if (!title) return { ok: false, error: 'title is required' };
      if (title.length > 120) return { ok: false, error: 'title is at most 120 characters' };
      if (body.userNote !== undefined && (typeof body.userNote !== 'string' || body.userNote.length > MEMORY_PAGE_NOTE_MAX)) {
        return { ok: false, error: `the note is at most ${MEMORY_PAGE_NOTE_MAX} characters` };
      }
      const aliases =
        body.aliases === undefined
          ? existing?.aliases ?? []
          : Array.isArray(body.aliases)
            ? [...new Set(body.aliases.filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean))].slice(0, 20)
            : null;
      if (aliases === null) return { ok: false, error: 'aliases must be a list of strings' };
      if (existing) {
        const page = store.putMemoryPage({
          id: existing.id,
          category: existing.category,
          slug: existing.slug,
          title,
          aliases,
          scope: existing.scope,
          scopeKey: existing.scopeKey,
          ...(body.userNote !== undefined ? { userNote: body.userNote.trim() } : {}),
          ...(typeof body.description === 'string' ? { description: body.description.trim() } : {}),
        });
        return { ok: true, page };
      }
      // A new page the user makes (R62): any non-read-only category; scope
      // follows the category unless it is a project page.
      const category = typeof body.category === 'string' ? body.category.trim() : '';
      if (!category || !/^[a-z][a-z0-9-]{0,39}$/.test(category)) return { ok: false, error: 'category is required' };
      const cat = categoryOf(category);
      if (cat?.readOnly) return { ok: false, error: 'pages cannot be added to this category' };
      if (category === 'me' || category === 'agent') return { ok: false, error: 'this category holds one page' };
      const scope: MemoryScope = cat?.scope ?? 'user';
      if (!SCOPES.includes(scope)) return { ok: false, error: 'bad scope' };
      const scopeKey = scope === 'project' ? (typeof body.scopeKey === 'string' ? body.scopeKey : '') : scope === 'user' ? 'local' : '';
      if (!scopeKey) return { ok: false, error: 'scopeKey is required for a project page' };
      try {
        const page = store.putMemoryPage({
          category,
          slug: freeSlug(store, slugify(title), category, scope, scopeKey),
          title,
          aliases,
          scope,
          scopeKey,
          userCreated: true,
          ...(typeof body.userNote === 'string' && body.userNote.trim() ? { userNote: body.userNote.trim() } : {}),
          ...(typeof body.description === 'string' && body.description.trim() ? { description: body.description.trim() } : {}),
        });
        return { ok: true, page };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }

    case 'pages.archive':
    case 'pages.restore': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const page = store.getMemoryPage(body.id);
      if (!page) return { ok: false, error: 'no such page' };
      if (body.action === 'pages.archive' && (page.category === 'me' || page.category === 'agent')) {
        return { ok: false, error: 'this page cannot be archived' };
      }
      const after = store.setMemoryPageArchived(page.id, body.action === 'pages.archive' ? Date.now() : undefined);
      return after ? { ok: true, page: after } : { ok: false, error: 'no such page' };
    }

    case 'pages.archived':
      return { ok: true, pages: store.listMemoryPages({ archived: true }) };

    case 'facts.move': {
      const ids = readIds(body.ids);
      if (ids.length === 0) return { ok: false, error: 'ids are required' };
      const target = typeof body.pageId === 'string' && body.pageId ? body.pageId : undefined;
      const r = moveFactsToPage(store, ids, target);
      return r.ok ? { ok: true, moved: r.moved } : { ok: false, error: r.error };
    }

    case 'facts.add': {
      if (typeof body.pageId !== 'string' || !body.pageId) return { ok: false, error: 'pageId is required' };
      if (typeof body.value !== 'string') return { ok: false, error: 'value is required' };
      const r = addUserFact(store, body.pageId, body.value);
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    case 'facts.brief': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      if (body.mode !== 'auto' && body.mode !== 'on' && body.mode !== 'off') return { ok: false, error: 'mode must be auto, on or off' };
      if (!store.getMemoryById(body.id)) return { ok: false, error: 'no such memory' };
      store.setMemoryBrief(body.id, body.mode);
      return { ok: true };
    }

    case 'brief.get':
      return { ok: true, briefs: { me: briefWire(readBrief(store, 'me')), agent: briefWire(readBrief(store, 'agent')) } };

    case 'brief.setCap': {
      if (typeof body.tokens !== 'number' || !Number.isFinite(body.tokens)) return { ok: false, error: 'tokens must be a number' };
      const tokens = Math.min(MEMORY_BRIEF_TOKENS_MAX, Math.max(MEMORY_BRIEF_TOKENS_MIN, Math.round(body.tokens)));
      store.setSetting(MEMORY_BRIEF_TOKENS_KEY, String(tokens));
      const cap = readBriefCap(store);
      return { ok: true, briefs: { me: briefWire(readBrief(store, 'me', cap)), agent: briefWire(readBrief(store, 'agent', cap)) } };
    }

    case 'history.list': {
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.min(500, Math.trunc(body.limit)) : 100;
      const revs = store.listMemoryRevisions({
        ...(body.targetKind ? { targetKind: body.targetKind } : {}),
        ...(typeof body.targetId === 'string' && body.targetId ? { targetIds: [body.targetId] } : {}),
        ...(typeof body.since === 'number' ? { since: body.since } : {}),
        limit,
      });
      return { ok: true, revisions: withLabels(store, revs) };
    }

    case 'history.revert': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const r = revertMemoryRevision(store, body.id, { force: body.force === true });
      if (r.ok) return { ok: true, reverted: r.reverted };
      const message: Record<string, string> = {
        missing: 'no such change',
        unsupported: 'this change cannot be undone',
        gone: 'the memory is no longer there',
        'later-changes': 'it changed again since',
        failed: r.detail ?? 'the undo failed',
      };
      return { ok: false, error: message[r.reason] ?? r.reason, reason: r.reason };
    }

    case 'journal.list':
      return {
        ok: true,
        journal: store.listMemoryJournal({
          ...(typeof body.day === 'string' && body.day ? { day: body.day } : {}),
          ...(typeof body.pageId === 'string' && body.pageId ? { pageId: body.pageId } : {}),
          limit: typeof body.limit === 'number' && body.limit > 0 ? Math.min(500, Math.trunc(body.limit)) : 200,
        }),
      };

    case 'journal.delete': {
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      store.deleteMemoryJournal(body.id);
      return { ok: true };
    }

    case 'taxonomy.get':
      return { ok: true, taxonomy: taxonomyView(store, language) };

    case 'taxonomy.set': {
      if (typeof body.text !== 'string') return { ok: false, error: 'text is required' };
      const text = body.text.replace(/\r\n/g, '\n').trim();
      if (text.length > MEMORY_TAXONOMY_MAX) return { ok: false, error: `the rules are at most ${MEMORY_TAXONOMY_MAX} characters` };
      const before = readTaxonomy(store, language);
      // '' (or the default text itself) = back to the default.
      const next = text === DEFAULT_TAXONOMY[language] ? '' : text;
      store.setSetting(MEMORY_TAXONOMY_KEY, next);
      const after = readTaxonomy(store, language);
      if (before.text !== after.text) {
        store.appendMemoryRevision({
          targetKind: 'taxonomy',
          targetId: 'taxonomy',
          op: 'edit',
          actor: store.currentMemoryActor().actor,
          before: { text: before.text.slice(0, 2000) },
          after: { text: after.text.slice(0, 2000) },
        });
      }
      return { ok: true, taxonomy: taxonomyView(store, language) };
    }

    case 'markdown.export': {
      const files = exportMemoryMarkdown(store, { language, projectTitle: projectDisplayNames(store) });
      const folder = exportFolder();
      const zip = writeZip(files.map((f) => ({ path: `${folder}/${f.path}`, data: Buffer.from(f.text, 'utf8') })));
      return { ok: true, markdown: { fileName: `${folder}.zip`, zipBase64: zip.toString('base64'), files: files.length } };
    }

    case 'markdown.preview':
    case 'markdown.apply': {
      if (typeof body.zipBase64 !== 'string' || !body.zipBase64) return { ok: false, error: 'choose a zip file' };
      let files: MarkdownFile[];
      try {
        files = filesFromZip(body.zipBase64);
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
      const plan = planMarkdownImport(store, files, language);
      if (body.action === 'markdown.preview') return { ok: true, markdown: { plan, files: files.length } };
      const pick = new Set(Array.isArray(body.pick) ? body.pick.filter((x): x is string => typeof x === 'string') : []);
      const r = store.runAsMemoryActor({ ...store.currentMemoryActor(), actor: 'import', reason: 'Markdown import' }, () => applyMarkdownImport(store, plan, pick, language));
      return { ok: true, markdown: { applied: r.applied, failed: r.failed } };
    }

    case 'pagesSettings.get':
      return { ok: true, pagesSettings: pagesSettingsView(store) };

    case 'pagesSettings.set': {
      if (body.filingEnabled !== undefined) {
        if (typeof body.filingEnabled !== 'boolean') return { ok: false, error: 'filingEnabled must be a boolean' };
        store.setSetting(MEMORY_FILING_ENABLED_KEY, String(body.filingEnabled));
      }
      if (body.journalEnabled !== undefined) {
        if (typeof body.journalEnabled !== 'boolean') return { ok: false, error: 'journalEnabled must be a boolean' };
        store.setSetting(MEMORY_JOURNAL_ENABLED_KEY, String(body.journalEnabled));
      }
      if (body.journalRetentionDays !== undefined) {
        const d = body.journalRetentionDays;
        if (typeof d !== 'number' || ![0, 30, 90, 180, 365].includes(d)) return { ok: false, error: 'journalRetentionDays must be 0, 30, 90, 180 or 365' };
        store.setSetting(MEMORY_JOURNAL_RETENTION_KEY, String(d));
      }
      return { ok: true, pagesSettings: pagesSettingsView(store) };
    }

    default:
      return { ok: false, error: 'unknown action' };
  }
}
