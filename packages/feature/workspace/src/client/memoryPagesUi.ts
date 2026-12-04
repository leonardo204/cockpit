// memory-pages MP-M2 — the pure half of the memory pages window (specs/memory-pages.md §10).
//
// Wire types for `/api/memory` page actions and the small decisions the window
// makes (which node is which, how a revision reads, which facts can carry a
// brief switch). Pure, so the rules are a unit test away from proof.

import type { TFunction } from 'i18next';

export type MemoryScopeWire = 'session' | 'project' | 'user' | 'org';
export type BriefMode = 'auto' | 'on' | 'off';

export type TreePageWire = {
  id: string;
  category: string;
  title: string;
  slug: string;
  scope: MemoryScopeWire;
  scopeKey: string;
  origin: 'naby' | 'org' | 'aside';
  facts: number;
  anchored: number;
  hasNote: boolean;
};

export type TreeWire = {
  categories: { id: string; scope: MemoryScopeWire; fixed: boolean; readOnly: boolean; pages: TreePageWire[] }[];
  unfiled: { scope: MemoryScopeWire; scopeKey: string; count: number }[];
  archivedPages: number;
};

export type FactWire = {
  id: string;
  scope: MemoryScopeWire;
  scopeKey: string;
  type: 'working' | 'episodic' | 'semantic' | 'procedural';
  key: string;
  value: string;
  summary?: string;
  status: 'proposed' | 'confirmed';
  tier?: 'short' | 'long' | 'anchored';
  brief: BriefMode;
  provenance: { source: 'user' | 'artifact' | 'external'; evidenceQuote?: string; basisKind?: 'stated' | 'inferred'; sessionId?: string };
  updatedAt: number;
};

export type RevisionWire = {
  id: string;
  at: number;
  targetKind: 'fact' | 'page' | 'brief' | 'taxonomy' | 'journal';
  targetId: string;
  op: string;
  actor: string;
  reason?: string;
  groupId?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  revertible: boolean;
  targetLabel?: string;
  /** > 1: undoing this line undoes the whole group. */
  groupSize?: number;
};

export type PageWire = {
  id: string;
  category: string;
  slug: string;
  title: string;
  aliases: string[];
  scope: MemoryScopeWire;
  scopeKey: string;
  description?: string;
  userNote?: string;
  origin: 'naby' | 'org' | 'aside';
  importedBody?: string;
  userCreated: boolean;
  archivedAt?: number;
};

export type PageViewWire = {
  page: PageWire;
  facts: FactWire[];
  revisions: RevisionWire[];
  projectTitle?: string;
  /** R91e: the Aside files merged into this page. */
  sources?: { id: string; title: string; importRef?: string; body: string }[];
};

export type BriefWire = {
  kind: 'me' | 'agent';
  tokens: number;
  cap: number;
  lines: { id: string; value: string; tokens: number; reason: string; tier?: string }[];
  overflow: number;
  withheld: number;
};

export type JournalWire = {
  id: string;
  day: string;
  at: number;
  title: string;
  body: string;
  sessionId?: string;
  origin: 'naby' | 'org' | 'aside';
};

/** What the right-hand pane shows. */
export type MemoryNode =
  | { kind: 'briefs' }
  | { kind: 'page'; id: string }
  | { kind: 'unfiled'; scope: MemoryScopeWire; scopeKey: string }
  | { kind: 'history' }
  | { kind: 'archived' }
  | { kind: 'journal' }
  | { kind: 'taxonomy' }
  | { kind: 'pageSettings' };

export function nodeKey(n: MemoryNode): string {
  switch (n.kind) {
    case 'page':
      return `page:${n.id}`;
    case 'unfiled':
      return `unfiled:${n.scope}:${n.scopeKey}`;
    default:
      return n.kind;
  }
}

/** The page id the server's `pages.get` takes for a node, if any. */
export function nodePageId(n: MemoryNode): string | undefined {
  if (n.kind === 'page') return n.id;
  if (n.kind === 'unfiled') return `unfiled:${n.scope}:${n.scopeKey}`;
  return undefined;
}

/** Categories that show in the tree: every one with pages, plus the fixed
 *  ones (so `org` shows its empty state, memory-pages §7.4). */
export function visibleCategories(tree: TreeWire): TreeWire['categories'] {
  return tree.categories.filter((c) => c.pages.length > 0 || c.fixed);
}

/** A user may add a page to this category (R62). */
export function categoryAcceptsNewPage(c: { id: string; readOnly: boolean; scope: MemoryScopeWire }): boolean {
  return !c.readOnly && c.id !== 'me' && c.id !== 'agent' && c.scope === 'user';
}

/** R21: the brief switch belongs to user-scope semantic / episodic / procedural facts. */
export function factTakesBrief(f: Pick<FactWire, 'scope' | 'type' | 'status'>): boolean {
  return f.scope === 'user' && f.status === 'confirmed' && f.type !== 'working';
}

/** Pages a fact may move to (R2: same scope and scope key, not read-only). */
export function moveTargets(tree: TreeWire, fact: Pick<FactWire, 'scope' | 'scopeKey'>, currentPageId?: string): TreePageWire[] {
  return tree.categories
    .filter((c) => !c.readOnly)
    .flatMap((c) => c.pages)
    .filter((p) => p.scope === fact.scope && p.scopeKey === fact.scopeKey && p.id !== currentPageId);
}

/** The category's display name. */
export function categoryLabel(t: TFunction, id: string): string {
  return t(`memoryPages.category.${id}`, { defaultValue: id });
}

/** A page's display title: the fixed pages use the localized name. */
export function pageTitle(t: TFunction, p: Pick<TreePageWire, 'category' | 'title'> & { slug?: string }): string {
  // Only the fixed page itself; an imported reference page in the same
  // category (Aside's USER.md) keeps its own title.
  if (p.slug === undefined || p.slug === p.category) {
    if (p.category === 'me') return t('memoryPages.category.me');
    if (p.category === 'agent') return t('memoryPages.category.agent');
  }
  return p.title;
}

/** One history line: "12/04 14:10 · 사용자 · 편집 — ‹label›". */
export function revisionText(t: TFunction, r: RevisionWire): { when: string; who: string; what: string; detail?: string } {
  const d = new Date(r.at);
  const when = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const who = t(`memoryPages.actor.${r.actor}`, { defaultValue: r.actor });
  const what = t(`memoryPages.op.${r.targetKind}.${r.op}`, { defaultValue: t(`memoryPages.op.${r.op}`, { defaultValue: r.op }) });
  let detail: string | undefined;
  if (r.op === 'edit' && typeof r.before?.value === 'string' && typeof r.after?.value === 'string') {
    detail = `${r.before.value} → ${r.after.value}`;
  } else if (r.op === 'edit' && typeof r.before?.title === 'string' && typeof r.after?.title === 'string' && r.before.title !== r.after.title) {
    detail = `${r.before.title} → ${r.after.title}`;
  } else if (r.op === 'brief') {
    detail = `${t(`memoryPages.brief.${String(r.before?.brief)}`)} → ${t(`memoryPages.brief.${String(r.after?.brief)}`)}`;
  } else if (r.targetLabel) {
    detail = r.targetLabel;
  }
  return { when, who, what, ...(detail ? { detail: detail.length > 200 ? `${detail.slice(0, 200)}…` : detail } : {}) };
}

/** Tier badge text. */
export function tierLabel(t: TFunction, tier: FactWire['tier'], status: FactWire['status']): string {
  if (status === 'proposed') return t('memoryPages.tier.proposed');
  return t(`memoryPages.tier.${tier ?? 'short'}`);
}

/** Journal entries grouped by day, newest day first. */
export function journalByDay(entries: readonly JournalWire[]): { day: string; entries: JournalWire[] }[] {
  const map = new Map<string, JournalWire[]>();
  for (const e of entries) {
    const list = map.get(e.day) ?? [];
    list.push(e);
    map.set(e.day, list);
  }
  return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, list]) => ({ day, entries: list.sort((a, b) => b.at - a.at) }));
}

export type TaxonomyWire = { text: string; custom: boolean; defaultText: string; max: number };
export type PagesSettingsWire = { filingEnabled: boolean; journalEnabled: boolean; journalRetentionDays: number };

