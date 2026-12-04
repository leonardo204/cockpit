'use client';

/**
 * memory-pages §12a — ASIDE MEMORY IMPORT, the screens.
 *
 *   AsideImportPrompt  the one-time question (R86): Import / Later (asks again
 *                      in 7 days) / Don't import. Top window, bottom-left, once.
 *   AsideImportDialog  the preview (R88): what is there, per category, with the
 *                      ones to bring in; routines off by default. Opened from the
 *                      prompt and from Settings › Memory (R87) any time — a
 *                      "Don't import" never removes the Settings button.
 *   AsideLinesPanel    on an imported page: its lines, each with "Make it mine"
 *                      (R91 — the user's pick makes a line their own memory).
 *
 * Everything goes through `/api/memory` `aside.*`. Imported text is shown as
 * external: it never becomes a memory by itself (R89).
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@cockpit/shared-ui';

type Counts = { pages: number; journalDays: number; journalEntries: number; routines: number };
type Category = { id: string; files: number; defaultOn: boolean; changed: number };
type Reply = {
  ok?: boolean;
  error?: string;
  aside?: { available: boolean; via?: 'cli' | 'folder'; dir?: string; counts?: Counts; ask?: boolean };
  preview?: { categories: Category[]; counts: Counts; removed: number; changed: number };
  imported?: { created: number; updated: number; archived: number; journal: number };
  lines?: string[];
};

async function post(body: Record<string, unknown>): Promise<Reply> {
  try {
    const res = await fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as Reply | null;
    return res.ok ? { ok: true, ...(json ?? {}) } : { ok: false, error: json?.error ?? `request failed (${res.status})` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const BTN = 'text-xs px-2.5 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50';
const PRIMARY = 'text-xs px-2.5 py-1 rounded bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-50';

/** The categories checked by default (R88). */
export function defaultSelection(categories: readonly Category[]): string[] {
  return categories.filter((c) => c.defaultOn).map((c) => c.id);
}

// ---------------------------------------------------------------------------
// The preview dialog
// ---------------------------------------------------------------------------

export const AsideImportDialogView = memo(function AsideImportDialogView({
  preview,
  selected,
  busy,
  onToggle,
  onImport,
  onClose,
}: {
  preview: NonNullable<Reply['preview']> | null;
  selected: readonly string[];
  busy: boolean;
  onToggle: (id: string) => void;
  onImport: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center" data-testid="aside-import-dialog">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-[min(520px,94vw)] space-y-3 rounded-xl border border-border bg-card p-4 shadow-float">
        <h2 className="text-sm font-extrabold text-foreground">{t('asideImport.title')}</h2>
        <p className="text-xs text-muted-foreground">{t('asideImport.external')}</p>
        {!preview ? (
          <p className="text-xs text-muted-foreground">{t('asideImport.loading')}</p>
        ) : (
          <>
            <p className="text-xs text-foreground" data-testid="aside-import-summary">
              {t('asideImport.summary', { pages: preview.counts.pages, days: preview.counts.journalDays, entries: preview.counts.journalEntries })}
              {preview.changed > 0 ? ` · ${t('asideImport.changed', { count: preview.changed })}` : ''}
              {preview.removed > 0 ? ` · ${t('asideImport.removed', { count: preview.removed })}` : ''}
            </p>
            <ul className="space-y-1" data-testid="aside-import-categories">
              {preview.categories.map((c) => (
                <li key={c.id}>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground" data-aside-category={c.id}>
                    <input type="checkbox" checked={selected.includes(c.id)} disabled={busy} onChange={() => onToggle(c.id)} />
                    <span className="font-semibold">{t(`asideImport.category.${c.id}`, { defaultValue: c.id })}</span>
                    <span className="text-muted-foreground">{t('asideImport.files', { count: c.files })}</span>
                    {!c.defaultOn ? <span className="text-[0.714rem] text-muted-foreground">({t('asideImport.offByDefault')})</span> : null}
                  </label>
                </li>
              ))}
            </ul>
            <p className="text-[0.714rem] text-muted-foreground">{t('asideImport.promoteHint')}</p>
          </>
        )}
        <div className="flex justify-end gap-1.5">
          <button type="button" onClick={onClose} className={BTN}>
            {t('asideImport.cancel')}
          </button>
          <button type="button" disabled={busy || !preview || selected.length === 0} onClick={onImport} className={PRIMARY} data-testid="aside-import-go">
            {busy ? t('asideImport.importing') : t('asideImport.import')}
          </button>
        </div>
      </div>
    </div>
  );
});

export function AsideImportDialog({ onClose, onDone }: { onClose: () => void; onDone?: () => void }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<NonNullable<Reply['preview']> | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    void post({ action: 'aside.preview' }).then((r) => {
      if (r.ok && r.preview) {
        setPreview(r.preview);
        setSelected(defaultSelection(r.preview.categories));
      } else {
        toast(t('asideImport.failed', { error: r.error ?? '' }), 'error');
        closeRef.current();
      }
    });
  }, [t]);
  const onToggle = useCallback((id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])), []);
  const onImport = useCallback(async () => {
    setBusy(true);
    const r = await post({ action: 'aside.import', categories: selected });
    setBusy(false);
    if (r.ok && r.imported) {
      toast(t('asideImport.done', { pages: r.imported.created + r.imported.updated, journal: r.imported.journal }), 'success');
      onDone?.();
      onClose();
    } else toast(t('asideImport.failed', { error: r.error ?? '' }), 'error');
  }, [onClose, onDone, selected, t]);
  return <AsideImportDialogView preview={preview} selected={selected} busy={busy} onToggle={onToggle} onImport={() => void onImport()} onClose={onClose} />;
}

// ---------------------------------------------------------------------------
// The one-time prompt (R86)
// ---------------------------------------------------------------------------

export const AsideImportPromptView = memo(function AsideImportPromptView({
  counts,
  onImport,
  onLater,
  onDecline,
}: {
  counts: Counts;
  onImport: () => void;
  onLater: () => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="fixed bottom-4 left-4 z-40 w-[min(360px,90vw)] space-y-2 rounded-xl border border-border bg-card p-3 shadow-float" data-testid="aside-import-prompt">
      <p className="text-xs font-bold text-foreground">{t('asideImport.promptTitle')}</p>
      <p className="text-xs text-muted-foreground">
        {t('asideImport.promptBody', { pages: counts.pages, days: counts.journalDays })}
      </p>
      <p className="text-[0.714rem] text-muted-foreground">{t('asideImport.promptLater')}</p>
      <div className="flex flex-wrap justify-end gap-1.5">
        <button type="button" onClick={onDecline} className={BTN} data-testid="aside-prompt-decline">
          {t('asideImport.decline')}
        </button>
        <button type="button" onClick={onLater} className={BTN} data-testid="aside-prompt-later">
          {t('asideImport.later')}
        </button>
        <button type="button" onClick={onImport} className={PRIMARY} data-testid="aside-prompt-import">
          {t('asideImport.import')}
        </button>
      </div>
    </div>
  );
});

/** Mounted once in the top window. Asks once (R86); the answer is stored. */
export function AsideImportPrompt() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [dialog, setDialog] = useState(false);
  useEffect(() => {
    // Let the app settle first; the CLI lookup costs a process.
    const timer = setTimeout(() => {
      void post({ action: 'aside.detect' }).then((r) => {
        if (r.ok && r.aside?.ask && r.aside.counts) setCounts(r.aside.counts);
      });
    }, 8000);
    return () => clearTimeout(timer);
  }, []);
  if (dialog) return <AsideImportDialog onClose={() => setDialog(false)} />;
  if (!counts) return null;
  return (
    <AsideImportPromptView
      counts={counts}
      onImport={() => {
        setCounts(null);
        setDialog(true);
      }}
      onLater={() => {
        setCounts(null);
        void post({ action: 'aside.prompt', state: 'asked-later' });
      }}
      onDecline={() => {
        setCounts(null);
        void post({ action: 'aside.prompt', state: 'declined' });
      }}
    />
  );
}

// ---------------------------------------------------------------------------
// Settings › Memory button (R87)
// ---------------------------------------------------------------------------

export function AsideImportButton({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation();
  const [available, setAvailable] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void post({ action: 'aside.detect' }).then((r) => setAvailable(!!(r.ok && r.aside?.available)));
  }, []);
  if (!available) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground" data-testid="aside-import-open">
        {t('asideImport.open')}
      </button>
      {open ? <AsideImportDialog onClose={() => setOpen(false)} {...(onDone ? { onDone } : {})} /> : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// An imported page's lines (R91)
// ---------------------------------------------------------------------------

export function AsideLinesPanel({ pageId, onPromoted }: { pageId: string; onPromoted: () => void }) {
  const { t } = useTranslation();
  const [lines, setLines] = useState<string[] | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  useEffect(() => {
    void post({ action: 'aside.lines', pageId }).then((r) => setLines(r.ok ? r.lines ?? [] : []));
  }, [pageId]);
  if (!lines || lines.length === 0) return null;
  return (
    <div className="space-y-1" data-testid="aside-lines">
      <div className="text-[0.714rem] font-bold text-foreground">{t('asideImport.linesTitle')}</div>
      <p className="text-[0.714rem] text-muted-foreground">{t('asideImport.linesHint')}</p>
      <ul className="space-y-1">
        {lines.map((l) => (
          <li key={l} className="flex items-start gap-2 text-xs">
            <span className="min-w-0 flex-1 text-foreground">{l}</span>
            <button
              type="button"
              disabled={done.has(l) || l.length > 400}
              onClick={() =>
                void post({ action: 'aside.promote', pageId, line: l }).then((r) => {
                  if (r.ok) {
                    setDone((s) => new Set(s).add(l));
                    onPromoted();
                  } else toast(t('asideImport.failed', { error: r.error ?? '' }), 'error');
                })
              }
              className={`${BTN} shrink-0`}
              data-testid="aside-promote"
            >
              {done.has(l) ? t('asideImport.promoted') : t('asideImport.promote')}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
