'use client';

/**
 * memory-pages MP-M2 — THE MEMORY PAGES WINDOW (specs/memory-pages.md §10).
 *
 * The tree on the left (briefs, categories and their pages, unfiled, history,
 * archived pages, journal), the selected node on the right. A page shows the
 * user's note, its facts (anchored → long → short) with edit / brief / move /
 * pin / delete, a box to add a fact, and its history with undo.
 *
 * IT SITS ABOVE SETTINGS like the memory browser (`z-[100]`), because two panes
 * do not fit the settings column. Settings › Memory keeps the overview.
 *
 * Every write goes through `/api/memory`, which labels it as the user's own in
 * the history (memory-pages §8.1). The pure decisions live in memoryPagesUi.ts;
 * the panes below are props → markup (`MemoryTreeNav`, `PageViewPane`, …) so
 * they render in a static test.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@cockpit/shared-ui';
import { MemoryMarkdownBlock, MemoryProse, MemoryText } from './MemoryText';

/** The project category's pages grouped by project: the project's own page
 *  (slug `project`) and the rest, in the order they came. */
export function projectGroups<P extends { scopeKey: string; slug: string }>(pages: readonly P[]): { scopeKey: string; main?: P; subs: P[] }[] {
  const groups = new Map<string, { scopeKey: string; main?: P; subs: P[] }>();
  for (const p of pages) {
    const g = groups.get(p.scopeKey) ?? { scopeKey: p.scopeKey, subs: [] };
    if (p.slug === 'project' && !g.main) g.main = p;
    else g.subs.push(p);
    groups.set(p.scopeKey, g);
  }
  return [...groups.values()];
}

/** An imported page's text without its `---` metadata block. */
function stripFrontmatter(text: string): string {
  return text.replace(/^(#[^\n]*\n+)?---\n[\s\S]*?\n---\n/, (_m, h1: string | undefined) => h1 ?? '');
}
import { EmbeddingBadge } from './EmbeddingStatus';
import { MemoryMarkdownButtons } from './MemoryMarkdown';
import {
  categoryAcceptsNewPage,
  categoryLabel,
  factTakesBrief,
  journalByDay,
  moveTargets,
  nodeKey,
  nodePageId,
  pageTitle,
  revisionText,
  tierLabel,
  visibleCategories,
  type BriefMode,
  type BriefWire,
  type FactWire,
  type JournalWire,
  type MemoryNode,
  type PagesSettingsWire,
  type TaxonomyWire,
  type PageViewWire,
  type PageWire,
  type RevisionWire,
  type TreeWire,
} from './memoryPagesUi';

type Reply = {
  ok?: boolean;
  error?: string;
  reason?: string;
  tree?: TreeWire;
  projectTitles?: Record<string, string>;
  view?: PageViewWire;
  page?: PageWire;
  pages?: PageWire[];
  briefs?: { me: BriefWire; agent: BriefWire };
  revisions?: RevisionWire[];
  journal?: JournalWire[];
  reverted?: number;
  taxonomy?: TaxonomyWire;
  pagesSettings?: PagesSettingsWire;
};

async function memoryPost(body: Record<string, unknown>): Promise<Reply> {
  try {
    const res = await fetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as Reply | null;
    if (!res.ok) return { ok: false, error: json?.error ?? `request failed (${res.status})`, ...(json?.reason ? { reason: json.reason } : {}) };
    return { ok: true, ...(json ?? {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const BTN = 'text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50';
const NODE = 'w-full text-left text-xs px-2 py-1 rounded truncate';

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

export const MemoryTreeNav = memo(function MemoryTreeNav({
  tree,
  projectTitles,
  selected,
  onSelect,
  onAddPage,
}: {
  tree: TreeWire;
  projectTitles: Record<string, string>;
  selected: string;
  onSelect: (n: MemoryNode) => void;
  onAddPage: (category: string) => void;
}) {
  const { t } = useTranslation();
  const cls = (key: string) => `${NODE} ${selected === key ? 'bg-accent text-foreground font-semibold' : 'text-muted-foreground hover:bg-muted'}`;
  const node = (n: MemoryNode, label: string, extra?: string) => (
    <button type="button" key={nodeKey(n)} onClick={() => onSelect(n)} className={cls(nodeKey(n))} data-memory-node={nodeKey(n)}>
      {label}
      {extra ? <span className="ml-1 text-[0.643rem] opacity-70">{extra}</span> : null}
    </button>
  );
  return (
    <nav className="space-y-2" data-testid="memory-pages-tree">
      <div className="space-y-0.5">{node({ kind: 'briefs' }, t('memoryPages.node.briefs'))}</div>
      {visibleCategories(tree).map((c) =>
        // The two fixed single pages are one line each, not a heading over a
        // page of the same name.
        (c.id === 'me' || c.id === 'agent') && c.pages.length === 1 && c.pages[0]!.slug === c.id ? (
          <div key={c.id} className="space-y-0.5" data-memory-category={c.id}>
            {node({ kind: 'page', id: c.pages[0]!.id }, categoryLabel(t, c.id), String(c.pages[0]!.facts))}
          </div>
        ) : (
        <div key={c.id} className="space-y-0.5" data-memory-category={c.id}>
          <div className="flex items-center justify-between px-2 pt-1">
            <span className="text-[0.714rem] font-bold text-foreground">{categoryLabel(t, c.id)}</span>
            {categoryAcceptsNewPage(c) ? (
              <button
                type="button"
                onClick={() => onAddPage(c.id)}
                className="text-[0.714rem] text-brand hover:underline"
                data-testid={`memory-add-page-${c.id}`}
              >
                {t('memoryPages.addPage')}
              </button>
            ) : null}
          </div>
          {c.pages.length === 0 ? (
            <p className="px-2 text-[0.714rem] text-muted-foreground" data-testid={`memory-category-empty-${c.id}`}>
              {t(c.id === 'org' ? 'memoryPages.orgEmpty' : 'memoryPages.categoryEmpty')}
            </p>
          ) : c.id === 'projects' ? (
            // One group per project: its own page under the project's name,
            // the subject pages that belong to it (Aside's, the user's) indented
            // under it by their own titles — not every page labelled with the
            // project name.
            projectGroups(c.pages).map(({ scopeKey, main, subs }) => (
              <div key={scopeKey} className="space-y-0.5" data-memory-project={scopeKey}>
                {main ? (
                  node({ kind: 'page', id: main.id }, projectTitles[scopeKey] || pageTitle(t, main), String(main.facts))
                ) : (
                  <div className="px-2 py-0.5 text-xs text-muted-foreground">{projectTitles[scopeKey] || scopeKey}</div>
                )}
                {subs.length ? (
                  <div className="space-y-0.5 pl-3">{subs.map((p) => node({ kind: 'page', id: p.id }, pageTitle(t, p), String(p.facts)))}</div>
                ) : null}
              </div>
            ))
          ) : (
            c.pages.map((p) => node({ kind: 'page', id: p.id }, pageTitle(t, p), String(p.facts)))
          )}
        </div>
        ),
      )}
      {tree.unfiled.length > 0 ? (
        <div className="space-y-0.5">
          <div className="px-2 pt-1 text-[0.714rem] font-bold text-foreground">{t('memoryPages.node.unfiled')}</div>
          {tree.unfiled.map((u) =>
            node(
              { kind: 'unfiled', scope: u.scope, scopeKey: u.scopeKey },
              u.scope === 'project' ? projectTitles[u.scopeKey] || u.scopeKey : t(`memoryPages.scope.${u.scope}`),
              String(u.count),
            ),
          )}
        </div>
      ) : null}
      <div className="space-y-0.5 border-t border-border/60 pt-2">
        {node({ kind: 'history' }, t('memoryPages.node.history'))}
        {node({ kind: 'journal' }, t('memoryPages.node.journal'))}
        {node({ kind: 'archived' }, t('memoryPages.node.archived'), tree.archivedPages ? String(tree.archivedPages) : undefined)}
      </div>
      <div className="space-y-0.5 border-t border-border/60 pt-2">
        {node({ kind: 'taxonomy' }, t('memoryPages.node.taxonomy'))}
        {node({ kind: 'pageSettings' }, t('memoryPages.node.pageSettings'))}
      </div>
    </nav>
  );
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export const RevisionList = memo(function RevisionList({
  revisions,
  busy,
  confirmForceId,
  onRevert,
}: {
  revisions: readonly RevisionWire[];
  busy: boolean;
  /** The revision waiting for "undo anyway" after a later-changes refusal. */
  confirmForceId: string | null;
  onRevert: (id: string, force: boolean) => void;
}) {
  const { t } = useTranslation();
  if (revisions.length === 0) return <p className="text-xs text-muted-foreground">{t('memoryPages.historyEmpty')}</p>;
  return (
    <ul className="space-y-1" data-testid="memory-revisions">
      {revisions.map((r) => {
        const line = revisionText(t, r);
        return (
          <li key={r.id} className="flex items-start gap-2 text-xs" data-revision={r.id} data-revision-op={r.op}>
            <span className="shrink-0 font-mono text-[0.714rem] text-muted-foreground">{line.when}</span>
            <span className="min-w-0 flex-1">
              <span className="text-muted-foreground">{line.who}</span> · <span className="font-semibold text-foreground">{line.what}</span>
              {r.groupSize && r.groupSize > 1 ? (
                <span className="ml-1 text-[0.643rem] text-muted-foreground" title={t('memoryPages.groupHint')}>
                  {t('memoryPages.groupBadge', { count: r.groupSize })}
                </span>
              ) : null}
              {line.detail ? <span className="block break-words text-muted-foreground">{line.detail}</span> : null}
            </span>
            {r.revertible ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => onRevert(r.id, confirmForceId === r.id)}
                className={`${BTN} shrink-0 ${confirmForceId === r.id ? 'border-warning/60 text-warning' : ''}`}
                data-testid="memory-revert"
              >
                {confirmForceId === r.id
                  ? t('memoryPages.revertAnyway')
                  : r.groupSize && r.groupSize > 1
                    ? t('memoryPages.revertGroup', { count: r.groupSize })
                    : t('memoryPages.revert')}
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
});

// ---------------------------------------------------------------------------
// A fact row
// ---------------------------------------------------------------------------

const FactRow = memo(function FactRow({
  fact,
  targets,
  readOnly,
  busy,
  confirmingDelete,
  onAction,
}: {
  fact: FactWire;
  targets: { id: string; title: string }[];
  readOnly: boolean;
  busy: boolean;
  confirmingDelete: boolean;
  onAction: (kind: 'edit' | 'brief' | 'move' | 'pin' | 'unpin' | 'delete', id: string, arg?: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(fact.value);
  useEffect(() => setDraft(fact.value), [fact.value]);
  return (
    <div className="rounded-lg border border-border p-2 space-y-1.5" data-memory-fact={fact.id} data-tier={fact.tier ?? ''}>
      <div className="flex items-start gap-2">
        <span
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[0.643rem] font-semibold ${
            fact.tier === 'anchored' ? 'bg-brand/15 text-brand' : fact.status === 'proposed' ? 'bg-warning/15 text-warning' : 'bg-muted text-muted-foreground'
          }`}
        >
          {tierLabel(t, fact.tier, fact.status)}
        </span>
        {editing ? (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 60)))}
            className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
            data-testid="memory-fact-edit"
          />
        ) : (
          <div className="min-w-0 flex-1 text-xs text-foreground">
            <MemoryText value={fact.value} {...(fact.summary ? { summary: fact.summary } : {})} className="" />
          </div>
        )}
      </div>
      {fact.provenance.evidenceQuote ? (
        <p className="pl-1 text-[0.714rem] text-muted-foreground">“{fact.provenance.evidenceQuote}”</p>
      ) : null}
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-1.5">
          {editing ? (
            <>
              <button
                type="button"
                disabled={busy || !draft.trim() || draft.trim() === fact.value}
                onClick={() => {
                  onAction('edit', fact.id, draft.trim());
                  setEditing(false);
                }}
                className={BTN}
              >
                {t('memoryPages.save')}
              </button>
              <button type="button" onClick={() => { setEditing(false); setDraft(fact.value); }} className={BTN}>
                {t('memoryPages.cancel')}
              </button>
            </>
          ) : (
            <button type="button" disabled={busy} onClick={() => setEditing(true)} className={BTN}>
              {t('memoryPages.edit')}
            </button>
          )}
          {fact.status === 'confirmed' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => onAction(fact.tier === 'anchored' ? 'unpin' : 'pin', fact.id)}
              className={BTN}
              data-testid="memory-fact-pin"
            >
              {fact.tier === 'anchored' ? t('memoryPages.unpin') : t('memoryPages.pin')}
            </button>
          ) : null}
          {factTakesBrief(fact) ? (
            <select
              value={fact.brief}
              disabled={busy}
              onChange={(e) => onAction('brief', fact.id, e.target.value)}
              className="rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
              title={t('memoryPages.briefHint')}
              data-testid="memory-fact-brief"
            >
              {(['auto', 'on', 'off'] as BriefMode[]).map((m) => (
                <option key={m} value={m}>
                  {t(`memoryPages.briefOption.${m}`)}
                </option>
              ))}
            </select>
          ) : null}
          {targets.length > 0 ? (
            <select
              value=""
              disabled={busy}
              onChange={(e) => e.target.value && onAction('move', fact.id, e.target.value)}
              className="rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
              data-testid="memory-fact-move"
            >
              <option value="">{t('memoryPages.moveTo')}</option>
              {targets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => onAction('delete', fact.id)}
            className={`${BTN} text-destructive ${confirmingDelete ? 'border-destructive/60 bg-destructive/10' : ''}`}
            data-testid="memory-fact-delete"
          >
            {confirmingDelete ? t('memoryPages.deleteConfirm') : t('memoryPages.delete')}
          </button>
        </div>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// A page
// ---------------------------------------------------------------------------

export const PageViewPane = memo(function PageViewPane({
  view,
  tree,
  projectTitles,
  busy,
  confirmingDeleteId,
  confirmForceId,
  onSaveMeta,
  onAddFact,
  onFactAction,
  onRevert,
  onArchive,
  onChanged,
}: {
  view: PageViewWire;
  tree: TreeWire;
  projectTitles: Record<string, string>;
  busy: boolean;
  confirmingDeleteId: string | null;
  confirmForceId: string | null;
  onSaveMeta: (patch: { title?: string; aliases?: string[]; userNote?: string }) => void;
  onAddFact: (value: string) => void;
  onFactAction: (kind: 'edit' | 'brief' | 'move' | 'pin' | 'unpin' | 'delete', id: string, arg?: string) => void;
  onRevert: (id: string, force: boolean) => void;
  onArchive: () => void;
  /** Something changed outside these callbacks (a line made the user's own). */
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const { page, facts, revisions } = view;
  const unfiled = page.category === 'unfiled';
  const readOnly = page.category === 'org' || page.origin !== 'naby';
  const fixed = (page.category === 'me' || page.category === 'agent') && page.slug === page.category;
  const [tab, setTab] = useState<'facts' | 'history'>('facts');
  const [editingMeta, setEditingMeta] = useState(false);
  const [title, setTitle] = useState(page.title);
  const [aliases, setAliases] = useState(page.aliases.join(', '));
  const [note, setNote] = useState(page.userNote ?? '');
  const [newFact, setNewFact] = useState('');
  useEffect(() => {
    setTitle(page.title);
    setAliases(page.aliases.join(', '));
    setNote(page.userNote ?? '');
    setEditingMeta(false);
  }, [page.id, page.title, page.aliases, page.userNote]);
  const heading = unfiled
    ? t('memoryPages.unfiledTitle', {
        where: page.scope === 'project' ? projectTitles[page.scopeKey] || page.scopeKey : t(`memoryPages.scope.${page.scope}`),
      })
    : page.category === 'projects' && page.slug === 'project'
      ? view.projectTitle || page.title
      : pageTitle(t, page);
  const titles = (pid: string) => {
    const p = tree.categories.flatMap((c) => c.pages).find((x) => x.id === pid);
    return p ? (p.category === 'projects' && p.slug === 'project' ? projectTitles[p.scopeKey] || p.title : pageTitle(t, p)) : pid;
  };
  return (
    <div className="space-y-3" data-testid="memory-page-view" data-page-id={page.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[0.929rem] font-extrabold text-foreground" data-testid="memory-page-title">
            {heading}
          </h3>
          <p className="text-[0.714rem] text-muted-foreground">
            {unfiled ? t('memoryPages.unfiledHint') : fixed ? t(`memoryPages.fixedHint.${page.category}`) : categoryLabel(t, page.category)}
            {page.aliases.length > 0 ? ` · ${t('memoryPages.aliases')}: ${page.aliases.join(', ')}` : ''}
            {page.scope === 'project' && !unfiled ? ` · ${page.scopeKey}` : ''}
          </p>
        </div>
        {unfiled || readOnly ? null : (
          <div className="flex gap-1.5">
            <button type="button" disabled={busy} onClick={() => setEditingMeta((v) => !v)} className={BTN} data-testid="memory-page-edit">
              {t('memoryPages.editPage')}
            </button>
            {fixed ? null : (
              <button type="button" disabled={busy} onClick={onArchive} className={BTN} data-testid="memory-page-archive">
                {t('memoryPages.archivePage')}
              </button>
            )}
          </div>
        )}
      </div>

      {editingMeta ? (
        <div className="space-y-1.5 rounded-lg border border-border p-2" data-testid="memory-page-meta-form">
          {fixed ? null : (
            <label className="block text-[0.714rem] text-muted-foreground">
              {t('memoryPages.titleLabel')}
              <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground" />
            </label>
          )}
          <label className="block text-[0.714rem] text-muted-foreground">
            {t('memoryPages.aliasesLabel')}
            <input value={aliases} onChange={(e) => setAliases(e.target.value)} className="mt-0.5 w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground" />
          </label>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={busy || (!fixed && !title.trim())}
              onClick={() => {
                onSaveMeta({
                  ...(fixed ? {} : { title: title.trim() }),
                  aliases: aliases.split(',').map((a) => a.trim()).filter(Boolean),
                });
                setEditingMeta(false);
              }}
              className={BTN}
            >
              {t('memoryPages.save')}
            </button>
            <button type="button" onClick={() => setEditingMeta(false)} className={BTN}>
              {t('memoryPages.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {/* The imported text, rendered — the source the memories below came from
          (R91a), folded away since the memories are what naby uses. */}
      {/* R91e: the Aside files merged into this page — their lines are among the
          memories below; the original text is here for reference, folded. */}
      {view.sources && view.sources.length > 0 ? (
        <details className="rounded-lg border border-dashed border-border px-3 py-2" data-testid="memory-page-sources">
          <summary className="cursor-pointer text-[0.714rem] font-semibold text-muted-foreground hover:text-foreground">
            {t('memoryPages.mergedSources', { count: view.sources.length, names: view.sources.map((x) => x.importRef ?? x.title).join(', ') })}
          </summary>
          <div className="mt-2 max-h-96 space-y-3 overflow-auto text-xs">
            {view.sources.map((src) => (
              <div key={src.id} className="space-y-1">
                <div className="font-mono text-[0.714rem] text-muted-foreground">{src.importRef ?? src.title}</div>
                <MemoryMarkdownBlock text={stripFrontmatter(src.body)} />
              </div>
            ))}
          </div>
        </details>
      ) : null}
      {page.importedBody ? (
        <details className="rounded-lg border border-dashed border-border px-3 py-2" data-testid="memory-page-imported">
          <summary className="cursor-pointer text-[0.714rem] font-semibold text-muted-foreground hover:text-foreground">
            {t(page.origin === 'aside' ? 'memoryPages.importedAside' : 'memoryPages.importedOrg')}
          </summary>
          <div className="mt-2 max-h-96 overflow-auto text-xs">
            <MemoryMarkdownBlock text={stripFrontmatter(page.importedBody)} />
          </div>
        </details>
      ) : null}

      {unfiled || readOnly ? null : (
        <div className="space-y-1" data-testid="memory-page-note">
          <div className="text-[0.714rem] font-bold text-foreground">{t('memoryPages.noteTitle')}</div>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder={t('memoryPages.notePlaceholder')}
            className="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
          />
          {note !== (page.userNote ?? '') ? (
            <button type="button" disabled={busy} onClick={() => onSaveMeta({ userNote: note })} className={BTN} data-testid="memory-note-save">
              {t('memoryPages.saveNote')}
            </button>
          ) : null}
        </div>
      )}

      <div className="flex gap-1 border-b border-border">
        {(['facts', 'history'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`px-2 py-1 text-xs ${tab === k ? 'border-b-2 border-brand font-semibold text-foreground' : 'text-muted-foreground'}`}
            data-testid={`memory-page-tab-${k}`}
          >
            {k === 'facts' ? t('memoryPages.factsTab', { count: facts.length }) : t('memoryPages.historyTab')}
          </button>
        ))}
      </div>

      {tab === 'facts' ? (
        <div className="space-y-1.5">
          {unfiled || readOnly ? null : (
            <div className="flex gap-1.5" data-testid="memory-add-fact">
              <input
                value={newFact}
                onChange={(e) => setNewFact(e.target.value)}
                maxLength={400}
                placeholder={t('memoryPages.addFactPlaceholder')}
                className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newFact.trim() && !e.nativeEvent.isComposing) {
                    onAddFact(newFact.trim());
                    setNewFact('');
                  }
                }}
              />
              <button
                type="button"
                disabled={busy || !newFact.trim()}
                onClick={() => {
                  onAddFact(newFact.trim());
                  setNewFact('');
                }}
                className={BTN}
              >
                {t('memoryPages.addFact')}
              </button>
            </div>
          )}
          {facts.length === 0 ? <p className="text-xs text-muted-foreground">{t('memoryPages.noFacts')}</p> : null}
          {facts.map((f) => (
            <FactRow
              key={f.id}
              fact={f}
              targets={moveTargets(tree, f, unfiled ? undefined : page.id).map((p) => ({ id: p.id, title: titles(p.id) }))}
              readOnly={readOnly}
              busy={busy}
              confirmingDelete={confirmingDeleteId === f.id}
              onAction={onFactAction}
            />
          ))}
        </div>
      ) : (
        <RevisionList revisions={revisions} busy={busy} confirmForceId={confirmForceId} onRevert={onRevert} />
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Briefs
// ---------------------------------------------------------------------------

export const BriefsPane = memo(function BriefsPane({
  briefs,
  busy,
  onSetCap,
}: {
  briefs: { me: BriefWire; agent: BriefWire };
  busy: boolean;
  onSetCap: (tokens: number) => void;
}) {
  const { t } = useTranslation();
  const cap = briefs.me.cap;
  return (
    <div className="space-y-3" data-testid="memory-briefs">
      <div>
        <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.briefs')}</h3>
        <p className="text-[0.714rem] text-muted-foreground">{t('memoryPages.briefsHint')}</p>
      </div>
      <label className="flex items-center gap-2 text-xs text-foreground">
        {t('memoryPages.briefCap')}
        <select
          value={cap}
          disabled={busy}
          onChange={(e) => onSetCap(Number(e.target.value))}
          className="rounded border border-border bg-background px-1 py-0.5 text-xs"
          data-testid="memory-brief-cap"
        >
          {[500, 1000, 1500, 2000, 3000, 4000].map((n) => (
            <option key={n} value={n}>
              {t('memoryPages.tokens', { count: n })}
            </option>
          ))}
        </select>
      </label>
      {(['me', 'agent'] as const).map((k) => {
        const b = briefs[k];
        return (
          <div key={k} className="space-y-1 rounded-lg border border-border p-2" data-brief={k}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground">{t(`memoryPages.category.${k}`)}</span>
              <span className="text-[0.714rem] text-muted-foreground" data-testid={`memory-brief-usage-${k}`}>
                {t('memoryPages.briefUsage', { tokens: b.tokens, cap: b.cap, lines: b.lines.length })}
              </span>
            </div>
            {b.overflow > 0 || b.withheld > 0 ? (
              <p className="text-[0.714rem] text-muted-foreground">
                {[b.overflow > 0 ? t('memoryPages.briefOverflow', { count: b.overflow }) : '', b.withheld > 0 ? t('memoryPages.briefWithheld', { count: b.withheld }) : '']
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
            <ul className="divide-y divide-border/60">
              {b.lines.map((l) => (
                <li key={l.id} className="flex gap-1.5 py-1.5 text-xs text-foreground">
                  {l.reason === 'anchored' ? <span className="text-brand">📌</span> : l.reason === 'on' ? <span className="text-brand">＋</span> : null}
                  <MemoryProse value={l.value} className="min-w-0 flex-1" />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Filing rules and the page jobs' switches (memory-pages R30, R72, R16)
// ---------------------------------------------------------------------------

export const TaxonomyPane = memo(function TaxonomyPane({
  taxonomy,
  busy,
  onSave,
}: {
  taxonomy: TaxonomyWire;
  busy: boolean;
  onSave: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(taxonomy.text);
  useEffect(() => setDraft(taxonomy.text), [taxonomy.text]);
  return (
    <div className="space-y-2" data-testid="memory-taxonomy">
      <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.taxonomy')}</h3>
      <p className="text-[0.714rem] text-muted-foreground">{t('memoryPages.taxonomyHint')}</p>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={18}
        maxLength={taxonomy.max}
        className="w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
        data-testid="memory-taxonomy-text"
      />
      <div className="flex items-center gap-1.5">
        <button type="button" disabled={busy || draft === taxonomy.text} onClick={() => onSave(draft)} className={BTN}>
          {t('memoryPages.save')}
        </button>
        {taxonomy.custom ? (
          <button type="button" disabled={busy} onClick={() => onSave('')} className={BTN} data-testid="memory-taxonomy-reset">
            {t('memoryPages.taxonomyReset')}
          </button>
        ) : null}
        <span className="text-[0.714rem] text-muted-foreground">
          {taxonomy.custom ? t('memoryPages.taxonomyCustom') : t('memoryPages.taxonomyDefault')} · {draft.length}/{taxonomy.max}
        </span>
      </div>
    </div>
  );
});

export const PagesSettingsPane = memo(function PagesSettingsPane({
  settings,
  busy,
  onChange,
}: {
  settings: PagesSettingsWire;
  busy: boolean;
  onChange: (patch: Partial<PagesSettingsWire>) => void;
}) {
  const { t } = useTranslation();
  const row = (key: 'filingEnabled' | 'journalEnabled', label: string, hint: string) => (
    <label className="flex cursor-pointer items-start gap-2" data-testid={`memory-setting-${key}`}>
      <input type="checkbox" className="mt-0.5" checked={settings[key]} disabled={busy} onChange={() => onChange({ [key]: !settings[key] })} />
      <span>
        <span className="block text-xs font-semibold text-foreground">{label}</span>
        <span className="block text-[0.714rem] text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
  return (
    <div className="space-y-3" data-testid="memory-pages-settings">
      <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.pageSettings')}</h3>
      {row('filingEnabled', t('memoryPages.filingToggle'), t('memoryPages.filingToggleHint'))}
      {row('journalEnabled', t('memoryPages.journalToggle'), t('memoryPages.journalToggleHint'))}
      <label className="flex items-center gap-2 text-xs text-foreground">
        {t('memoryPages.journalRetention')}
        <select
          value={settings.journalRetentionDays}
          disabled={busy}
          onChange={(e) => onChange({ journalRetentionDays: Number(e.target.value) })}
          className="rounded border border-border bg-background px-1 py-0.5 text-xs"
          data-testid="memory-journal-retention"
        >
          {[30, 90, 180, 365, 0].map((d) => (
            <option key={d} value={d}>
              {d === 0 ? t('memoryPages.keepForever') : t('memoryPages.days', { count: d })}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
});

// ---------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------

/**
 * The tree + page view. `embedded` = inside Settings › Memory (a bordered box
 * of fixed height, no close button, no Escape); otherwise the overlay's body.
 */
export function MemoryPagesPanel({ onClose, embedded = false, onChanged }: { onClose?: () => void; embedded?: boolean; onChanged?: () => void }) {
  const { t } = useTranslation();
  const [tree, setTree] = useState<TreeWire | null>(null);
  const [projectTitles, setProjectTitles] = useState<Record<string, string>>({});
  const [node, setNode] = useState<MemoryNode>({ kind: 'briefs' });
  const [view, setView] = useState<PageViewWire | null>(null);
  const [briefs, setBriefs] = useState<{ me: BriefWire; agent: BriefWire } | null>(null);
  const [revisions, setRevisions] = useState<RevisionWire[]>([]);
  const [archived, setArchived] = useState<PageWire[]>([]);
  const [journal, setJournal] = useState<JournalWire[]>([]);
  const [taxonomy, setTaxonomy] = useState<TaxonomyWire | null>(null);
  const [pagesSettings, setPagesSettings] = useState<PagesSettingsWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [confirmForceId, setConfirmForceId] = useState<string | null>(null);
  // A grouped undo (the migration is hundreds of lines) asks once more.
  const [confirmGroupId, setConfirmGroupId] = useState<string | null>(null);
  const [addingIn, setAddingIn] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');

  const fail = useCallback((r: Reply) => toast(t('memoryPages.failed', { error: r.error ?? '' }), 'error'), [t]);

  const loadTree = useCallback(async () => {
    const r = await memoryPost({ action: 'pages.tree' });
    if (r.ok && r.tree) {
      setTree(r.tree);
      setProjectTitles(r.projectTitles ?? {});
    } else fail(r);
  }, [fail]);

  const loadNode = useCallback(
    async (n: MemoryNode) => {
      const pid = nodePageId(n);
      if (pid) {
        const r = await memoryPost({ action: 'pages.get', id: pid });
        if (r.ok && r.view) setView(r.view);
        else {
          setView(null);
          fail(r);
        }
      } else if (n.kind === 'briefs') {
        const r = await memoryPost({ action: 'brief.get' });
        if (r.ok && r.briefs) setBriefs(r.briefs);
      } else if (n.kind === 'history') {
        const r = await memoryPost({ action: 'history.list', limit: 200 });
        if (r.ok) setRevisions(r.revisions ?? []);
      } else if (n.kind === 'archived') {
        const r = await memoryPost({ action: 'pages.archived' });
        if (r.ok) setArchived(r.pages ?? []);
      } else if (n.kind === 'journal') {
        const r = await memoryPost({ action: 'journal.list' });
        if (r.ok) setJournal(r.journal ?? []);
      } else if (n.kind === 'taxonomy') {
        const r = await memoryPost({ action: 'taxonomy.get' });
        if (r.ok && r.taxonomy) setTaxonomy(r.taxonomy);
      } else if (n.kind === 'pageSettings') {
        const r = await memoryPost({ action: 'pagesSettings.get' });
        if (r.ok && r.pagesSettings) setPagesSettings(r.pagesSettings);
      }
    },
    [fail],
  );

  const refresh = useCallback(async () => {
    await Promise.all([loadTree(), loadNode(node)]);
  }, [loadTree, loadNode, node]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);
  useEffect(() => {
    setConfirmingDeleteId(null);
    setConfirmForceId(null);
    void loadNode(node);
  }, [node, loadNode]);
  useEffect(() => {
    if (embedded || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, embedded]);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  const act = useCallback(
    async (body: Record<string, unknown>) => {
      setBusy(true);
      const r = await memoryPost(body);
      setBusy(false);
      if (!r.ok) fail(r);
      else {
        await refresh();
        changedRef.current?.();
      }
      return r;
    },
    [fail, refresh],
  );

  const onFactAction = useCallback(
    (kind: 'edit' | 'brief' | 'move' | 'pin' | 'unpin' | 'delete', id: string, arg?: string) => {
      if (kind === 'delete' && confirmingDeleteId !== id) {
        setConfirmingDeleteId(id);
        return;
      }
      setConfirmingDeleteId(null);
      const body =
        kind === 'edit'
          ? { action: 'edit', id, value: arg }
          : kind === 'brief'
            ? { action: 'facts.brief', id, mode: arg }
            : kind === 'move'
              ? { action: 'facts.move', ids: [id], pageId: arg }
              : { action: kind, id };
      void act(body);
    },
    [act, confirmingDeleteId],
  );

  const onRevert = useCallback(
    async (id: string, force: boolean) => {
      const rev = [...revisions, ...(view?.revisions ?? [])].find((r) => r.id === id);
      if (rev?.groupSize && rev.groupSize > 1 && !force && confirmGroupId !== id) {
        setConfirmGroupId(id);
        toast(t('memoryPages.confirmGroup', { count: rev.groupSize }), 'info');
        return;
      }
      setConfirmGroupId(null);
      setBusy(true);
      const r = await memoryPost({ action: 'history.revert', id, force });
      setBusy(false);
      if (!r.ok && r.reason === 'later-changes') {
        setConfirmForceId(id);
        toast(t('memoryPages.laterChanges'), 'info');
        return;
      }
      setConfirmForceId(null);
      if (!r.ok) fail(r);
      else {
        toast(t('memoryPages.reverted'), 'success');
        await refresh();
      }
    },
    [fail, refresh, t, revisions, view, confirmGroupId],
  );

  const onSaveMeta = useCallback(
    (patch: { title?: string; aliases?: string[]; userNote?: string }) => {
      if (!view) return;
      void act({ action: 'pages.put', id: view.page.id, ...patch });
    },
    [act, view],
  );

  const createPage = useCallback(async () => {
    if (!addingIn || !newTitle.trim()) return;
    const r = await act({ action: 'pages.put', category: addingIn, title: newTitle.trim() });
    if (r.ok && r.page) {
      setAddingIn(null);
      setNewTitle('');
      setNode({ kind: 'page', id: r.page.id });
    }
  }, [act, addingIn, newTitle]);

  const selected = useMemo(() => nodeKey(node), [node]);

  return (
      <div
        className={
          embedded
            ? 'flex h-[70vh] min-h-[420px] flex-col overflow-hidden rounded-xl border border-border bg-card'
            : 'relative flex h-[85vh] w-[min(1100px,95vw)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-float'
        }
        data-testid="memory-pages-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-extrabold text-foreground">{t('memoryPages.title')}</h2>
            <EmbeddingBadge />
          </div>
          <div className="flex items-center gap-1.5">
            {/* memory-pages §12 (MP-M4): the whole memory as Markdown, and back. */}
            <MemoryMarkdownButtons onImported={() => void refresh()} />
            {onClose && !embedded ? (
              <button type="button" onClick={onClose} className={BTN} data-testid="memory-pages-close">
                {t('memoryPages.close')}
              </button>
            ) : null}
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="max-h-[35vh] shrink-0 overflow-y-auto border-b border-border p-2 md:max-h-none md:w-64 md:border-b-0 md:border-r">
            {tree ? (
              <MemoryTreeNav tree={tree} projectTitles={projectTitles} selected={selected} onSelect={setNode} onAddPage={setAddingIn} />
            ) : (
              <p className="p-2 text-xs text-muted-foreground">{t('memoryPages.loading')}</p>
            )}
            {addingIn ? (
              <div className="mt-2 space-y-1 rounded-lg border border-border p-2" data-testid="memory-new-page-form">
                <p className="text-[0.714rem] text-muted-foreground">{t('memoryPages.newPageIn', { category: categoryLabel(t, addingIn) })}</p>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  maxLength={120}
                  autoFocus
                  className="w-full rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) void createPage();
                  }}
                />
                <div className="flex gap-1.5">
                  <button type="button" disabled={busy || !newTitle.trim()} onClick={() => void createPage()} className={BTN}>
                    {t('memoryPages.create')}
                  </button>
                  <button type="button" onClick={() => setAddingIn(null)} className={BTN}>
                    {t('memoryPages.cancel')}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {node.kind === 'briefs' ? (
              briefs ? (
                <BriefsPane briefs={briefs} busy={busy} onSetCap={(n) => void act({ action: 'brief.setCap', tokens: n })} />
              ) : null
            ) : node.kind === 'history' ? (
              <div className="space-y-2">
                <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.history')}</h3>
                <RevisionList revisions={revisions} busy={busy} confirmForceId={confirmForceId} onRevert={(id, f) => void onRevert(id, f)} />
              </div>
            ) : node.kind === 'taxonomy' ? (
              taxonomy ? <TaxonomyPane taxonomy={taxonomy} busy={busy} onSave={(text) => void act({ action: 'taxonomy.set', text })} /> : null
            ) : node.kind === 'pageSettings' ? (
              pagesSettings ? (
                <PagesSettingsPane settings={pagesSettings} busy={busy} onChange={(patch) => void act({ action: 'pagesSettings.set', ...patch })} />
              ) : null
            ) : node.kind === 'archived' ? (
              <div className="space-y-2" data-testid="memory-archived-pages">
                <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.archived')}</h3>
                {archived.length === 0 ? <p className="text-xs text-muted-foreground">{t('memoryPages.archivedEmpty')}</p> : null}
                {archived.map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded-lg border border-border p-2 text-xs">
                    <span>
                      {pageTitle(t, p)} <span className="text-muted-foreground">· {categoryLabel(t, p.category)}</span>
                    </span>
                    <button type="button" disabled={busy} onClick={() => void act({ action: 'pages.restore', id: p.id })} className={BTN}>
                      {t('memoryPages.restorePage')}
                    </button>
                  </div>
                ))}
              </div>
            ) : node.kind === 'journal' ? (
              <div className="space-y-2" data-testid="memory-journal">
                <h3 className="text-[0.929rem] font-extrabold text-foreground">{t('memoryPages.node.journal')}</h3>
                {journal.length === 0 ? <p className="text-xs text-muted-foreground">{t('memoryPages.journalEmpty')}</p> : null}
                {journalByDay(journal).map((d) => (
                  <details key={d.day} open className="rounded-lg border border-border p-2">
                    <summary className="cursor-pointer text-xs font-bold text-foreground">{d.day}</summary>
                    {d.entries.map((e) => (
                      <div key={e.id} className="mt-1.5 space-y-0.5 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-foreground">{e.title}</span>
                          <button type="button" disabled={busy} onClick={() => void act({ action: 'journal.delete', id: e.id })} className={BTN}>
                            {t('memoryPages.delete')}
                          </button>
                        </div>
                        <p className="whitespace-pre-wrap text-muted-foreground">{e.body}</p>
                      </div>
                    ))}
                  </details>
                ))}
              </div>
            ) : view && tree ? (
              <PageViewPane
                view={view}
                tree={tree}
                projectTitles={projectTitles}
                busy={busy}
                confirmingDeleteId={confirmingDeleteId}
                confirmForceId={confirmForceId}
                onSaveMeta={onSaveMeta}
                onAddFact={(value) => view && void act({ action: 'facts.add', pageId: view.page.id, value })}
                onFactAction={onFactAction}
                onRevert={(id, f) => void onRevert(id, f)}
                onArchive={() => view && void act({ action: 'pages.archive', id: view.page.id }).then(() => setNode({ kind: 'briefs' }))}
                onChanged={() => void refresh()}
              />
            ) : (
              <p className="text-xs text-muted-foreground">{t('memoryPages.loading')}</p>
            )}
          </div>
        </div>
      </div>
  );
}

/** The same panel as an overlay above Settings (`z-[100]`). */
export function MemoryPagesModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center" data-testid="memory-pages-modal">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <MemoryPagesPanel onClose={onClose} />
    </div>
  );
}
