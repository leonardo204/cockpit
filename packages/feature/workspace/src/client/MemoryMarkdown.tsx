'use client';

/**
 * memory-pages §12 (MP-M4) — MARKDOWN EXPORT AND IMPORT, the screens.
 *
 *   MemoryMarkdownButtons     the memory pages window header: "Export as
 *                             Markdown" (a zip download) and "Import" (choose a
 *                             zip of an edited export).
 *   MarkdownImportDialogView  the diff (R81): every change with a checkbox —
 *                             deletions UNCHECKED by default, since a line can
 *                             vanish from a file by accident — and what was
 *                             skipped and why. Only the picked changes apply.
 */

import { memo, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@cockpit/shared-ui';

export type MarkdownChangeWire =
  | { id: string; kind: 'note'; pageTitle: string; before: string; after: string }
  | { id: string; kind: 'meta'; pageTitle: string; before: { title: string; aliases: string[] }; after: { title: string; aliases: string[] } }
  | { id: string; kind: 'edit'; pageTitle: string; before: string; after: string }
  | { id: string; kind: 'add'; pageTitle: string; value: string }
  | { id: string; kind: 'move'; value: string; fromTitle: string; toTitle: string }
  | { id: string; kind: 'remove'; pageTitle: string; value: string }
  | { id: string; kind: 'taxonomy'; before: string; after: string };
export type MarkdownSkipWire = { path: string; reason: string; detail?: string };
export type MarkdownPlanWire = { changes: MarkdownChangeWire[]; skipped: MarkdownSkipWire[] };

type Reply = { ok?: boolean; error?: string; markdown?: { fileName?: string; zipBase64?: string; files?: number; plan?: MarkdownPlanWire; applied?: number; failed?: { id: string; error: string }[] } };

async function post(body: Record<string, unknown>): Promise<Reply> {
  try {
    const res = await fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as Reply | null;
    return res.ok ? { ok: true, ...(json ?? {}) } : { ok: false, error: json?.error ?? `request failed (${res.status})` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const BTN = 'text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50';
const PRIMARY = 'text-xs px-2.5 py-1 rounded bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-50';

/** R81: deletions start unchecked; everything else checked. */
export function defaultPick(changes: readonly MarkdownChangeWire[]): string[] {
  return changes.filter((c) => c.kind !== 'remove').map((c) => c.id);
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function downloadBase64(name: string, b64: string): void {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const MarkdownImportDialogView = memo(function MarkdownImportDialogView({
  plan,
  pick,
  busy,
  onToggle,
  onApply,
  onClose,
}: {
  plan: MarkdownPlanWire;
  pick: readonly string[];
  busy: boolean;
  onToggle: (id: string) => void;
  onApply: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const line = (c: MarkdownChangeWire): { what: string; detail: string } => {
    switch (c.kind) {
      case 'note':
        return { what: t('memoryMarkdown.change.note', { page: c.pageTitle }), detail: c.after || t('memoryMarkdown.empty') };
      case 'meta':
        return { what: t('memoryMarkdown.change.meta', { page: c.pageTitle }), detail: `${c.after.title}${c.after.aliases.length ? ` (${c.after.aliases.join(', ')})` : ''}` };
      case 'edit':
        return { what: t('memoryMarkdown.change.edit', { page: c.pageTitle }), detail: `${c.before} → ${c.after}` };
      case 'add':
        return { what: t('memoryMarkdown.change.add', { page: c.pageTitle }), detail: c.value };
      case 'move':
        return { what: t('memoryMarkdown.change.move', { from: c.fromTitle, to: c.toTitle }), detail: c.value };
      case 'remove':
        return { what: t('memoryMarkdown.change.remove', { page: c.pageTitle }), detail: c.value };
      case 'taxonomy':
        return { what: t('memoryMarkdown.change.taxonomy'), detail: c.after.slice(0, 200) };
    }
  };
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center" data-testid="markdown-import-dialog">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex max-h-[85vh] w-[min(720px,94vw)] flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-float">
        <h2 className="text-sm font-extrabold text-foreground">{t('memoryMarkdown.importTitle')}</h2>
        <p className="text-xs text-muted-foreground">{t('memoryMarkdown.importHint')}</p>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
          {plan.changes.length === 0 ? <p className="text-xs text-muted-foreground">{t('memoryMarkdown.noChanges')}</p> : null}
          {plan.changes.map((c) => {
            const l = line(c);
            return (
              <label key={c.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-border p-2 text-xs" data-change-kind={c.kind}>
                <input type="checkbox" className="mt-0.5" checked={pick.includes(c.id)} disabled={busy} onChange={() => onToggle(c.id)} />
                <span className="min-w-0 flex-1">
                  <span className={`block font-semibold ${c.kind === 'remove' ? 'text-destructive' : 'text-foreground'}`}>{l.what}</span>
                  <span className="block break-words text-muted-foreground">{l.detail}</span>
                </span>
              </label>
            );
          })}
          {plan.skipped.length > 0 ? (
            <details className="text-xs text-muted-foreground" data-testid="markdown-skipped">
              <summary className="cursor-pointer">{t('memoryMarkdown.skipped', { count: plan.skipped.length })}</summary>
              <ul className="mt-1 space-y-0.5">
                {plan.skipped.map((s, i) => (
                  <li key={`${s.path}-${i}`}>
                    {s.path} — {t(`memoryMarkdown.skip.${s.reason}`, { defaultValue: s.reason })}
                    {s.detail ? ` (${s.detail})` : ''}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
        <div className="flex justify-end gap-1.5">
          <button type="button" onClick={onClose} className={BTN}>
            {t('memoryMarkdown.cancel')}
          </button>
          <button type="button" disabled={busy || pick.length === 0} onClick={onApply} className={PRIMARY} data-testid="markdown-apply">
            {t('memoryMarkdown.apply', { count: pick.length })}
          </button>
        </div>
      </div>
    </div>
  );
});

export function MemoryMarkdownButtons({ onImported }: { onImported: () => void }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [zip, setZip] = useState<string | null>(null);
  const [plan, setPlan] = useState<MarkdownPlanWire | null>(null);
  const [pick, setPick] = useState<string[]>([]);

  const onExport = useCallback(async () => {
    setBusy(true);
    const r = await post({ action: 'markdown.export' });
    setBusy(false);
    if (r.ok && r.markdown?.zipBase64 && r.markdown.fileName) {
      downloadBase64(r.markdown.fileName, r.markdown.zipBase64);
      toast(t('memoryMarkdown.exported', { count: r.markdown.files ?? 0 }), 'success');
    } else toast(t('memoryMarkdown.failed', { error: r.error ?? '' }), 'error');
  }, [t]);

  const onFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return;
      setBusy(true);
      const b64 = toBase64(await file.arrayBuffer());
      const r = await post({ action: 'markdown.preview', zipBase64: b64 });
      setBusy(false);
      if (r.ok && r.markdown?.plan) {
        setZip(b64);
        setPlan(r.markdown.plan);
        setPick(defaultPick(r.markdown.plan.changes));
      } else toast(t('memoryMarkdown.failed', { error: r.error ?? '' }), 'error');
      if (input.current) input.current.value = '';
    },
    [t],
  );

  const onApply = useCallback(async () => {
    if (!zip) return;
    setBusy(true);
    const r = await post({ action: 'markdown.apply', zipBase64: zip, pick });
    setBusy(false);
    if (r.ok && r.markdown) {
      const failed = r.markdown.failed?.length ?? 0;
      toast(t('memoryMarkdown.applied', { count: r.markdown.applied ?? 0, failed }), failed ? 'info' : 'success');
      setPlan(null);
      setZip(null);
      onImported();
    } else toast(t('memoryMarkdown.failed', { error: r.error ?? '' }), 'error');
  }, [zip, pick, onImported, t]);

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void onExport()} className={BTN} data-testid="markdown-export">
        {t('memoryMarkdown.export')}
      </button>
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className={BTN} data-testid="markdown-import">
        {t('memoryMarkdown.import')}
      </button>
      <input ref={input} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
      {plan ? (
        <MarkdownImportDialogView
          plan={plan}
          pick={pick}
          busy={busy}
          onToggle={(id) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))}
          onApply={() => void onApply()}
          onClose={() => {
            setPlan(null);
            setZip(null);
          }}
        />
      ) : null}
    </>
  );
}
