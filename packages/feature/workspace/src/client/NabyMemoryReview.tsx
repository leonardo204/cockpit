'use client';

/**
 * The MEMORY TAB (settings-ia-reorg §3.3), formerly the memory summary card.
 *
 * WHAT IT USED TO BE, AND WHY IT CHANGED (P3-M10, memory-hygiene §1/§4). This was
 * the full review list: every memory in the selected scope, inline, with its
 * provenance and its buttons. That made the size of the Settings pane a function
 * of how much naby had learned — the better the product worked, the longer the
 * settings screen got. The list moved to a dedicated full-height browser
 * (`MemoryBrowserModal`) and what stays here is FIXED SIZE, whatever the memory
 * grows to.
 *
 * WHAT THE REORG CHANGED (nothing about behaviour, everything about order). The
 * card had grown to eight stacked blocks in the order they were written —
 * cold-start card, counts, proposals, browser button, two switches, fingerprint,
 * bulk delete — and the two distinctions P3-M13 added (global style needs a
 * person; a confirmed memory can be REPLACED) were invisible in it. The tab now
 * reads top-down as: what needs YOUR DECISION → what is TRUE right now → the
 * CONTROLS → the REFERENCE.
 *
 *   1. THE DECISIONS INBOX. Memory proposals, style proposals (with the "needs
 *      approval" badge on `style/global/*`, the one class corroboration may never
 *      confirm), and replacement notices with their undo. The whole block is
 *      absent when all three are empty — an inbox that says "nothing here" is a
 *      row of chrome charging rent.
 *   2. THE SUMMARY LINE. Counts per scope plus when reflection last ran, so the
 *      fact that learning is happening on its own is visible rather than implied.
 *   3. HOW IT LEARNS. Both switches in one group, with one sentence per channel:
 *      proposals are manual, corroboration is automatic, reflection is automatic
 *      (and its replacements wait for a confirmation), style is automatic per
 *      task type but manual globally.
 *   4. STYLE. The read-only fingerprint, plus a deep link into the browser
 *      narrowed to `style/*`.
 *   5. REFERENCE. The browser button stays visible; what "proposed" means and the
 *      provenance-addressed bulk delete wait behind the shared disclosure.
 *
 * IT IS STILL THE LAST DEFENSIVE LAYER. Confirming a `proposed` row is the ONLY
 * path external-origin memory becomes confirmed (memory-contracts §4 invariant
 * 1), and the poisoning rollback (delete-by-source) is still here — one
 * disclosure away rather than at the bottom of a scroll, which is nearer than it
 * was, not further.
 *
 * PERF + LAYOUT. Mounted only while the modal is open. Flat by contract (no card,
 * no tint — settingsLayout.test.ts asserts it); the proposal and notice rows keep
 * their borders because a repeated list item is what a border is still for.
 */

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@cockpit/shared-ui';
import { ScopeBadge, type NabyScopeId } from './nabyScope';
// Type-only import: erased at compile time, so no runtime/node code enters the
// browser bundle. The shapes are the runtime's own (contract §3).
import type {
  MemoryItem,
  MemoryScope,
  StyleFingerprint,
} from '../../../../../../dist/naby-runtime.mjs';
import { BootstrapCard } from './BootstrapCard';
import { MemoryBrowserModal, STYLE_KEY_PREFIX, type MemoryFilters } from './MemoryBrowserModal';
import { SettingsDetails } from './SettingsDetails';
import { MemoryChoiceCard } from './MemoryChoiceCard';
import { MemoryText } from './MemoryText';
import { MemoryWorkRow } from './MemoryWorkRow';
import { MemoryPagesPanel } from './MemoryPagesModal';
import { MemoryMarkdownButtons } from './MemoryMarkdown';
import { MEMORY_TABS, MEMORY_TAB_STORAGE_KEY, initialMemoryTab, memoryTotals, type MemoryTabId } from './memoryTabLayout';
import { AsideImportButton } from './AsideImport';
import { EMBEDDING_MODEL_ANCHOR, EmbeddingBadge, EmbeddingPointer } from './EmbeddingStatus';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';

// ---------------------------------------------------------------------------
// Wire helpers.
// ---------------------------------------------------------------------------

type ScopeSummary = {
  scope: MemoryScope;
  scopeKey: string;
  confirmed: number;
  proposed: number;
  stale: number;
  /** P3-M13a §3.1: rows a newer memory replaced. Kept, not deleted, and not
   *  counted in `confirmed` — the card would otherwise overstate what naby
   *  currently believes. */
  replaced?: number;
  /** memory-tiers §6: confirmed, current rows per tier. Absent from a server
   *  that predates tiers — the line then falls back to the confirmed count. */
  anchored?: number;
  long?: number;
  short?: number;
  archived?: number;
};

/** One replaced memory, as the inbox shows it (settings-ia-reorg §3.3). */
export type SupersessionNotice = {
  oldId: string;
  oldKey: string;
  oldValue: string;
  newKey: string;
  newValue: string;
  at: number;
};

export type SummaryResponse = {
  scopes: ScopeSummary[];
  recentProposed: MemoryItem[];
  /** Pending `style/*` proposals, with the global ones marked — see the API. */
  pendingStyleProposals?: { item: MemoryItem; isGlobal: boolean }[];
  recentSupersessions?: SupersessionNotice[];
  /** Every decision waiting for this user — what the nav badge shows. */
  pendingCount?: number;
  corroboration?: Record<string, number>;
  /** `memory.autoApply` (memory-auto-apply R31). */
  autoApply?: boolean;
  corroborationThreshold?: number;
  lastReflectionAt?: number;
  /** memory-auto-apply R29 group 1 — see the API. */
  needsCheck?: { questions: MemoryQuestionRow[]; proposed: NeedsCheckRow[]; anchorFull?: MemoryItem[] };
  /** memory-auto-apply R29 group 2 — see the API. */
  recentLearned?: RecentRow[];
  /** memory-tiers §6: the anchored rows, oldest anchoring first. */
  anchored?: MemoryItem[];
  /** memory-tiers R22: the one-time "archiving starts in 30 days" notice. */
  tierGraceNotice?: { until: number };
};

/** One open question (memory-auto-apply §5), as the API renders it. */
export type MemoryQuestionRow = {
  id: string;
  kind: 'conflict' | 'overwrite';
  a: { id?: string; key: string; value: string; learnedAt: number };
  b: { id?: string; key: string; value: string; learnedAt: number };
};

/** A proposal waiting for the user, with why (R11/R29). */
export type NeedsCheckRow = { item: MemoryItem; reason: string; isGlobalStyle: boolean };

/** One line of "recently learned" (R29). */
export type RecentRow = {
  id: string;
  /** `none` = memory-tiers R13's archive line: nothing to undo here. */
  undo: 'cancel' | 'revertSupersession' | 'none';
  kind: string;
  /** memory-tiers R13: how many were archived that day. */
  count?: number;
  key: string;
  value: string;
  oldValue?: string;
  summary?: string;
  oldSummary?: string;
  at: number;
  migrated?: boolean;
};

type MemoryActionBody =
  | { action: 'confirm'; id: string }
  | { action: 'delete'; id: string }
  | { action: 'deleteBySource'; source?: string; sessionId?: string }
  | { action: 'autoApply.set'; enabled: boolean }
  // P3-M13a §3.1 — the undo behind a replacement notice.
  | { action: 'revertSupersession'; id: string }
  // memory-auto-apply R10/R29 — undo what learning did; answer a question.
  | { action: 'cancel'; id: string }
  | { action: 'questions.answer'; id: string; answer: 'a' | 'b' | 'both' | 'later' }
  // memory-tiers §6 — unpin / edit an anchored memory, the one-time notice.
  | { action: 'unpin'; id: string }
  | { action: 'edit'; id: string; value: string }
  | { action: 'tiers.noticeShown' };

/** The i18n key for one "recently learned" line, by what happened (R29). */
export function recentRowKey(kind: string): string {
  switch (kind) {
    case 'applied':
      return 'memoryReview.recentApplied';
    case 'tidy-equivalent':
      return 'memoryReview.recentMerged';
    case 'tidy-refines':
    case 'refined':
      return 'memoryReview.recentRefined';
    case 'archived':
      return 'memoryReview.recentArchived';
    case 'changed':
    case 'tidy-contradicts':
    case 'superseded':
    default:
      return 'memoryReview.recentChanged';
  }
}

/**
 * Read the summary.
 *
 * EXPORTED because SettingsModal needs `pendingCount` for the memory tab's badge
 * while this panel is not mounted (only the selected tab renders). One fetch
 * function, one shape, one `?view=summary` request — the alternative was a second
 * endpoint that could answer a different number than the panel shows.
 */
export async function fetchMemorySummary(
  sessionId?: string,
  cwd?: string,
): Promise<{ ok: true; data: SummaryResponse } | { ok: false; error: string }> {
  try {
    const params = new URLSearchParams({ view: 'summary' });
    if (sessionId) params.set('sessionId', sessionId);
    if (cwd) params.set('cwd', cwd);
    const res = await fetch(`/api/memory?${params.toString()}`);
    const json = (await res.json().catch(() => null)) as
      | (SummaryResponse & { error?: string })
      | null;
    if (!res.ok) return { ok: false, error: json?.error ?? `request failed (${res.status})` };
    return { ok: true, data: json as SummaryResponse };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

async function memoryPost(body: MemoryActionBody): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { error?: string } | null;
    if (!res.ok) return { ok: false, error: json?.error ?? `request failed (${res.status})` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The app-wide learning switch lives on /api/naby with the other settings
 *  (§3) — see the action union there for why it is not on /api/memory. */
async function nabyPost(
  body: Record<string, unknown>,
): Promise<{
  ok: boolean;
  learningEnabled?: boolean;
  style?: StyleFingerprint | null;
  styleMinSamples?: number;
  error?: string;
}> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as
      | {
          learningEnabled?: boolean;
          style?: StyleFingerprint | null;
          styleMinSamples?: number;
          error?: string;
        }
      | null;
    if (!res.ok) return { ok: false, error: json?.error ?? `request failed (${res.status})` };
    return { ok: true, ...(json ?? {}) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * "Last looked back N hours ago", as an i18n key plus its count.
 *
 * PURE AND EXPORTED so the rounding is testable without a clock: the interesting
 * cases are the boundaries (under an hour, exactly a day) and a rendering test
 * would have to freeze time to reach them. Hours below a day, days above it —
 * a reflection pass that ran 40 minutes ago is "within the hour", not "0 hours
 * ago", which reads as broken.
 */
export function reflectionAgeCopy(
  at: number | undefined,
  now: number,
): { key: string; count: number } {
  if (typeof at !== 'number' || !Number.isFinite(at)) {
    return { key: 'memoryReview.reflectionNever', count: 0 };
  }
  const hours = Math.floor(Math.max(0, now - at) / 3_600_000);
  if (hours < 1) return { key: 'memoryReview.reflectionRecent', count: 0 };
  if (hours < 24) return { key: 'memoryReview.reflectionHoursAgo', count: hours };
  return { key: 'memoryReview.reflectionDaysAgo', count: Math.floor(hours / 24) };
}

// ---------------------------------------------------------------------------
// One pending proposal, inline on the card.
// ---------------------------------------------------------------------------

const ProposalRow = memo(function ProposalRow({
  item,
  cwd,
  busy,
  manualOnly,
  reason,
  onConfirm,
  onDelete,
}: {
  item: MemoryItem;
  cwd?: string;
  busy: boolean;
  /** `style/global/*`: auto-confirmation is FORBIDDEN for this row whatever the
   *  setting says (P3-M13c §3.3), so it waits here until a person acts. The badge
   *  states that fact — it is not a severity colour. */
  manualOnly?: boolean;
  /** memory-auto-apply R11/R29: why it waits — a hold code. */
  reason?: string;
  onConfirm: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  // R30: the evidence is one tap away rather than always open — the card must not
  // grow with what the model wrote, and most rows need no second look.
  const [showEvidence, setShowEvidence] = useState(false);
  const hasEvidence = Boolean(item.provenance.evidenceQuote || item.provenance.basisKind || item.provenance.sessionId);
  return (
    <div className="px-3 py-2 space-y-1" data-testid="memory-proposal">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {/* CLAMPED: the row must not grow with whatever the model wrote; the
              browser and the pages show the whole thing. */}
          <MemoryText value={item.value} {...(item.summary ? { summary: item.summary } : {})} className="text-sm text-foreground" />
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.714rem] text-muted-foreground">
            <span className="font-mono break-all">{item.key}</span>
            {reason ? (
              <span data-testid="memory-hold-reason">
                · {t(`chat.memoryHold.${reason}`, { defaultValue: t('chat.memoryHold.default') })}
              </span>
            ) : null}
            {hasEvidence ? (
              <button
                onClick={() => setShowEvidence((v) => !v)}
                aria-expanded={showEvidence}
                className="underline-offset-2 hover:text-foreground hover:underline"
              >
                {t('memoryReview.evidenceToggle')}
              </button>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {manualOnly ? (
            <span
              title={t('memoryReview.manualApprovalTitle')}
              className="text-[0.714rem] px-1.5 py-0.5 rounded-full font-medium bg-muted text-muted-foreground"
              data-testid="memory-manual-approval"
            >
              {t('memoryReview.manualApproval')}
            </span>
          ) : null}
          <ScopeBadge scope={item.scope as NabyScopeId} cwd={cwd} />
          <button
            onClick={() => onConfirm(item.id)}
            disabled={busy}
            title={t('memoryReview.confirmTitle')}
            className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
          >
            {t('memoryReview.confirm')}
          </button>
          <button
            onClick={() => onDelete(item.id)}
            disabled={busy}
            title={t('memoryReview.deleteTitle')}
            className="text-xs px-2 py-1 rounded border border-border hover:bg-destructive/10 hover:border-destructive/40 text-destructive disabled:opacity-50"
          >
            {t('memoryReview.delete')}
          </button>
        </div>
      </div>
      {showEvidence ? (
        <div className="rounded bg-muted/60 px-2 py-1.5 text-[0.714rem] text-muted-foreground space-y-0.5" data-testid="memory-evidence">
          {item.provenance.evidenceQuote ? (
            <div className="break-words">{t('memoryReview.evidenceQuote', { quote: item.provenance.evidenceQuote })}</div>
          ) : null}
          {item.provenance.basisKind ? (
            <div>
              {t(item.provenance.basisKind === 'stated' ? 'memoryReview.basisStated' : 'memoryReview.basisInferred')}
            </div>
          ) : null}
          {item.provenance.sessionId ? (
            <div>{t('memoryReview.learnedIn', { session: item.provenance.sessionId.slice(0, 8) })}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

// ---------------------------------------------------------------------------
// One open question (memory-auto-apply §5), answerable here as well as in the
// popup — the popup is rare by design (R27), so this is where a snoozed one waits.
// ---------------------------------------------------------------------------

const QuestionRow = memo(function QuestionRow({
  question,
  busy,
  onAnswer,
}: {
  question: MemoryQuestionRow;
  busy: boolean;
  onAnswer: (id: string, answer: 'a' | 'b' | 'both') => void;
}) {
  const { t, i18n } = useTranslation();
  const metaOf = (side: 'a' | 'b') =>
    side === 'b' && question.kind === 'overwrite'
      ? t('memoryQuestion.newCandidate')
      : t('memoryQuestion.learnedAt', {
          date: new Date(question[side].learnedAt).toLocaleDateString(i18n.language, { month: 'short', day: 'numeric' }),
        });
  return (
    <div className="rounded-lg border border-border p-3 space-y-2" data-testid="memory-question">
      <div>
        <div className="text-sm font-medium text-foreground">{t('memoryReview.questionLine')}</div>
        <div className="text-xs text-muted-foreground">{t('memoryReview.questionHint')}</div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(['a', 'b'] as const).map((side) => (
          <MemoryChoiceCard
            key={side}
            value={question[side].value}
            meta={metaOf(side)}
            pickLabel={t('memoryReview.pickThis')}
            moreLabel={t('memoryQuestion.showMore')}
            lessLabel={t('memoryQuestion.showLess')}
            disabled={busy}
            onPick={() => onAnswer(question.id, side)}
          />
        ))}
      </div>
      <div className="flex justify-end">
        <button
          onClick={() => onAnswer(question.id, 'both')}
          disabled={busy}
          className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
        >
          {t('memoryReview.keepBoth')}
        </button>
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// One line of "recently learned" (memory-auto-apply R29), with its undo.
// ---------------------------------------------------------------------------

const RecentLearnedRow = memo(function RecentLearnedRow({
  row,
  busy,
  onUndo,
}: {
  row: RecentRow;
  busy: boolean;
  onUndo: (row: RecentRow) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-start justify-between gap-2 py-1" data-testid="memory-recent-row">
      <div className="text-xs text-foreground/90 break-words line-clamp-3 min-w-0">
        {t(recentRowKey(row.kind), {
          value: row.summary ?? row.value,
          old: row.oldSummary ?? row.oldValue ?? '',
          count: row.count ?? 0,
        })}
      </div>
      {row.undo === 'none' ? null : (
        <button
          onClick={() => onUndo(row)}
          disabled={busy}
          title={t('memoryReview.undoTitle')}
          className="shrink-0 text-xs px-2 py-0.5 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
        >
          {t('memoryReview.undo')}
        </button>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// One anchored memory (memory-tiers §6, R20): edit in place, or unpin.
// ---------------------------------------------------------------------------

const AnchoredRow = memo(function AnchoredRow({
  item,
  busy,
  onEdit,
  onUnpin,
}: {
  item: MemoryItem;
  busy: boolean;
  onEdit: (id: string, value: string) => void;
  onUnpin: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.value);
  return (
    <div className="rounded-lg border border-border p-2.5 space-y-1.5" data-testid="memory-anchored-row">
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={3}
          className="w-full text-sm rounded border border-border bg-background p-1.5"
          data-testid="memory-anchored-edit"
        />
      ) : (
        <MemoryText value={item.value} {...(item.summary ? { summary: item.summary } : {})} className="text-sm text-foreground/90" />
      )}
      <div className="flex items-center gap-1.5 flex-wrap">
        <ScopeBadge scope={item.scope as NabyScopeId} />
        <span className="text-[0.714rem] text-muted-foreground">
          {t(
            item.anchorOrigin === 'auto'
              ? 'memoryReview.anchoredOriginAuto'
              : item.anchorOrigin === 'explicit'
                ? 'memoryReview.anchoredOriginExplicit'
                : 'memoryReview.anchoredOriginUser',
          )}
        </span>
        <span className="flex-1" />
        {editing ? (
          <>
            <button
              onClick={() => {
                if (draft.trim()) onEdit(item.id, draft.trim());
                setEditing(false);
              }}
              disabled={busy || !draft.trim()}
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
            >
              {t('memoryReview.anchoredSave')}
            </button>
            <button
              onClick={() => {
                setDraft(item.value);
                setEditing(false);
              }}
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent text-muted-foreground"
            >
              {t('memoryReview.anchoredCancel')}
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() => {
                setDraft(item.value);
                setEditing(true);
              }}
              disabled={busy}
              data-testid="memory-anchored-edit-button"
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
            >
              {t('memoryReview.anchoredEdit')}
            </button>
            <button
              onClick={() => onUnpin(item.id)}
              disabled={busy}
              data-testid="memory-anchored-unpin"
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50"
            >
              {t('memoryReview.anchoredUnpin')}
            </button>
          </>
        )}
      </div>
    </div>
  );
});

/**
 * memory-tiers §6: the summary line's per-scope text — "고정 N · 기억 N · 최근 N"
 * when the server reports tiers, the confirmed count otherwise. Pure.
 */
export function scopeTierCopy(s: {
  confirmed: number;
  anchored?: number;
  long?: number;
  short?: number;
}): { key: string; values: Record<string, number> } {
  if (typeof s.anchored === 'number' && typeof s.long === 'number' && typeof s.short === 'number') {
    return { key: 'memoryReview.summaryTiers', values: { anchored: s.anchored, long: s.long, short: s.short } };
  }
  return { key: 'memoryReview.summaryConfirmed', values: { count: s.confirmed } };
}

// ---------------------------------------------------------------------------
// The tab.
// ---------------------------------------------------------------------------

/** Scope → its SHORT label key. `user` reads as "Global" in the UI (the scope
 *  dictionary's own spelling — the runtime calls it `user` because that is whose
 *  memory it is; the user sees "everywhere on this machine"). */
const SCOPE_LABELS: Record<string, string> = {
  user: 'scope.global',
  session: 'scope.session',
  project: 'scope.project',
  org: 'scope.org',
};

/** The four ways a memory can come to exist, one sentence each (§3.3 item 3).
 *  Listed as data so the group cannot grow a fifth line by accident and so the
 *  one-sentence rule can be asserted against the keys. */
const LEARNING_CHANNEL_KEYS = [
  'memoryReview.channelProposal',
  'memoryReview.channelCorroboration',
  'memoryReview.channelReflection',
  'memoryReview.channelStyle',
] as const;

/**
 * The shell both list popups share: a titled panel above Settings (for the
 * reason MemoryBrowserModal is), closed by Escape, the backdrop or the button.
 * The body scrolls inside the panel, so a list of any length never stretches the
 * settings page.
 */
function MemoryListModal({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center" data-testid={testId}>
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-card rounded-lg shadow-xl w-[min(86vw,800px)] max-h-[85vh] mx-4 flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          <button
            onClick={onClose}
            className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-muted-foreground"
          >
            {t('memoryReview.browserClose')}
          </button>
        </div>
        <div className="px-4 py-3 space-y-1.5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/**
 * "Recently learned" (R29), opened on request. naby did these on its own and they
 * need no attention, so they do not take up the settings page.
 */
function RecentLearnedModal({
  rows,
  migratedCount,
  busy,
  onUndo,
  onClose,
}: {
  rows: RecentRow[];
  migratedCount: number;
  busy: boolean;
  onUndo: (row: RecentRow) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <MemoryListModal title={t('memoryReview.recentTitle')} testId="memory-recent" onClose={onClose}>
      {migratedCount > 0 ? (
        <div className="text-[0.714rem] text-muted-foreground" data-testid="memory-recent-migrated">
          {t('memoryReview.recentMigrated', { count: migratedCount })}
        </div>
      ) : null}
      {rows.map((row) => (
        <RecentLearnedRow key={`${row.undo}:${row.id}`} row={row} busy={busy} onUndo={onUndo} />
      ))}
    </MemoryListModal>
  );
}

/**
 * Anchored memory (memory-tiers §6), opened on request. Inline, the list grew
 * with every pin and pushed the rest of the tab down without limit; behind a
 * button it costs one row however many there are. Each row keeps its edit and
 * unpin (R20).
 */
function AnchoredModal({
  pinned,
  busy,
  onEdit,
  onUnpin,
  onClose,
}: {
  pinned: MemoryItem[];
  busy: boolean;
  onEdit: (id: string, value: string) => void;
  onUnpin: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <MemoryListModal title={t('memoryReview.anchoredTitle')} testId="memory-anchored" onClose={onClose}>
      <p className="text-[0.714rem] text-muted-foreground">{t('memoryReview.anchoredHint')}</p>
      {pinned.map((item) => (
        <AnchoredRow key={item.id} item={item} busy={busy} onEdit={onEdit} onUnpin={onUnpin} />
      ))}
    </MemoryListModal>
  );
}

/** The deep link into the browser: confirmed style preferences only (§3.4). */
const STYLE_DEEP_LINK: Partial<MemoryFilters> = {
  keyPrefix: STYLE_KEY_PREFIX,
  status: 'confirmed',
};

export function NabyMemoryReview({
  isOpen,
  sessionId,
  cwd,
  onPendingChange,
}: {
  isOpen: boolean;
  sessionId?: string;
  cwd?: string;
  /** Tells SettingsModal what the nav badge should say after this panel has
   *  reloaded — a confirm here has to clear the badge without a second request
   *  and without a polling loop. */
  onPendingChange?: (count: number) => void;
}) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [autoApply, setAutoApply] = useState(true);
  const [learningEnabled, setLearningEnabled] = useState(true);
  // P3-M13c §3.3: READ-ONLY. There is deliberately no control here — the profile
  // is counted from the user's own messages and the only thing to do with it is
  // see it (and, if it is wrong, turn learning off or clear the memory that
  // shaped it). null means "not enough evidence yet", which is a normal state.
  const [style, setStyle] = useState<StyleFingerprint | null>(null);
  const [styleMinSamples, setStyleMinSamples] = useState(20);
  const [loading, setLoading] = useState(false);
  // WHEN the summary in hand was read. "N hours ago" needs a now, and reading the
  // clock during render is impure (the same panel would say different things on
  // two renders with the same data, and React's rules lint says so outright).
  // Stamped in the fetch, which is where a clock reading belongs.
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // `false` = closed; otherwise WHICH view it was opened in. The style entry is a
  // deep link, so what it opens onto is part of the open itself.
  const [browserOpen, setBrowserOpen] = useState<false | 'all' | 'style'>(false);
  // 2026-12-04 redesign: the sub-tab, and the page count its card shows.
  const [tab, setTab] = useState<MemoryTabId>(() => {
    try {
      return initialMemoryTab(0, localStorage.getItem(MEMORY_TAB_STORAGE_KEY));
    } catch {
      return 'overview';
    }
  });
  const [pagesCount, setPagesCount] = useState<number | null>(null);
  const selectTab = useCallback((id: MemoryTabId) => {
    setTab(id);
    try {
      localStorage.setItem(MEMORY_TAB_STORAGE_KEY, id);
    } catch {
      /* private window: the tab is simply not remembered */
    }
  }, []);
  // Decisions waiting open "to check" first — once per opening, not on every reload.
  const inboxShown = useRef(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [anchoredOpen, setAnchoredOpen] = useState(false);

  // REF INDIRECTION, not a dependency (shell/CLAUDE.md's referential-stability
  // rule). `reload` is the effect that fetches on open; taking an inline callback
  // from SettingsModal as a dep would make `reload` a new function on every
  // parent render, and the effect would refetch in a loop.
  const notifyPending = useRef(onPendingChange);
  notifyPending.current = onPendingChange;

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await fetchMemorySummary(sessionId, cwd);
    if (res.ok) {
      setSummary(res.data);
      setLoadedAt(Date.now());
      setAutoApply(res.data.autoApply !== false);
      // The badge follows the same answer this panel just rendered, rather than
      // a second read that could disagree with it.
      notifyPending.current?.(res.data.pendingCount ?? 0);
      if (!inboxShown.current && (res.data.pendingCount ?? 0) > 0) {
        inboxShown.current = true;
        setTab('inbox');
      }
    } else {
      setSummary(null);
      setError(res.error);
    }
    // The learning switch is a SETTING and rides the settings route, so it is a
    // second request. Deliberately not merged into the summary: the summary is
    // about memory ROWS, and folding an unrelated setting into it would make
    // /api/memory the home of things that are not memory.
    // The pages card's number (memory-pages §10).
    try {
      const res = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pages.tree' }),
      });
      const json = (await res.json().catch(() => null)) as { tree?: { categories?: { pages: unknown[] }[] } } | null;
      const cats = json?.tree?.categories;
      setPagesCount(cats ? cats.reduce((n, c) => n + c.pages.length, 0) : null);
    } catch {
      setPagesCount(null);
    }
    const learn = await nabyPost({ action: 'learning.get' });
    if (learn.ok && typeof learn.learningEnabled === 'boolean') {
      setLearningEnabled(learn.learningEnabled);
    }
    // The fingerprint rides the settings route too, for the same reason the
    // learning switch does: it is a setting, and /api/memory is for memory ROWS.
    const styleRes = await nabyPost({ action: 'style.get' });
    if (styleRes.ok) {
      setStyle(styleRes.style ?? null);
      if (typeof styleRes.styleMinSamples === 'number') {
        setStyleMinSamples(styleRes.styleMinSamples);
      }
    }
    setLoading(false);
  }, [sessionId, cwd]);

  useEffect(() => {
    if (isOpen) void reload();
  }, [isOpen, reload]);

  const runAction = useCallback(
    async (id: string, body: MemoryActionBody, successKey: string) => {
      setBusyId(id);
      try {
        const res = await memoryPost(body);
        if (res.ok) {
          toast(t(successKey), 'success');
          await reload();
        } else {
          toast(t('memoryReview.actionError', { error: res.error ?? '' }), 'error');
        }
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const handleConfirm = useCallback(
    (id: string) => void runAction(id, { action: 'confirm', id }, 'memoryReview.confirmed'),
    [runAction],
  );

  const handleDelete = useCallback(
    (id: string) => void runAction(id, { action: 'delete', id }, 'memoryReview.deleted'),
    [runAction],
  );

  // memory-auto-apply R29: undo one "recently learned" line — the review's
  // own undo for what it did, or the supersession revert for a replacement a
  // person's confirm made.
  const handleUndo = useCallback(
    (row: RecentRow) =>
      void runAction(
        row.id,
        row.undo === 'cancel' ? { action: 'cancel', id: row.id } : { action: 'revertSupersession', id: row.id },
        'memoryReview.undone',
      ),
    [runAction],
  );

  // memory-tiers R20: a person edits or unpins an anchored memory.
  const handleAnchoredEdit = useCallback(
    (id: string, value: string) => void runAction(id, { action: 'edit', id, value }, 'memoryReview.anchoredSaved'),
    [runAction],
  );
  const handleUnpin = useCallback(
    (id: string) => void runAction(id, { action: 'unpin', id }, 'memoryReview.anchoredUnpinned'),
    [runAction],
  );

  const handleAnswer = useCallback(
    (id: string, answer: 'a' | 'b' | 'both') =>
      void runAction(id, { action: 'questions.answer', id, answer }, 'memoryReview.answered'),
    [runAction],
  );

  const handleBulk = useCallback(
    (body: MemoryActionBody) => void runAction('__bulk__', body, 'memoryReview.deleted'),
    [runAction],
  );

  const handleAutoApply = useCallback(
    async (enabled: boolean) => {
      // Optimistic, then reconciled by the reload: the checkbox has to answer the
      // click immediately, and the reload is what makes a failed write visible
      // (it puts the box back where the server says it is).
      setAutoApply(enabled);
      setBusyId('__setting__');
      try {
        const res = await memoryPost({ action: 'autoApply.set', enabled });
        if (!res.ok) toast(t('memoryReview.actionError', { error: res.error ?? '' }), 'error');
        await reload();
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const handleLearning = useCallback(
    async (enabled: boolean) => {
      setLearningEnabled(enabled);
      setBusyId('__setting__');
      try {
        const res = await nabyPost({ action: 'learning.set', enabled });
        if (!res.ok) toast(t('memoryReview.actionError', { error: res.error ?? '' }), 'error');
        await reload();
      } finally {
        setBusyId(null);
      }
    },
    [reload, t],
  );

  const busy = busyId !== null;
  const scopes = summary?.scopes ?? [];
  // memory-auto-apply R29: the two groups. "Needs checking" holds the open
  // questions and the proposals waiting for a person (a row still inside its
  // review is not here); "recently learned" holds what naby started using this
  // week and what the tidy pass did, each with its undo.
  const questions = summary?.needsCheck?.questions ?? [];
  const proposals = (summary?.needsCheck?.proposed ?? []).filter((row) => !row.item.key.startsWith(STYLE_KEY_PREFIX));
  const styleProposals = (summary?.needsCheck?.proposed ?? []).filter((row) => row.item.key.startsWith(STYLE_KEY_PREFIX));
  const recent = summary?.recentLearned ?? [];
  const migratedCount = recent.filter((row) => row.migrated).length;
  const totalRows = scopes.reduce((n, s) => n + s.confirmed + s.proposed, 0);
  // memory-tiers R17: rows that met the anchoring rule with the budget full.
  const anchorFull = summary?.needsCheck?.anchorFull ?? [];
  const anchored = summary?.anchored ?? [];
  // The whole group disappears when there is nothing in it (R29) — see the header.
  const hasInbox = questions.length > 0 || proposals.length > 0 || styleProposals.length > 0 || anchorFull.length > 0;
  const graceUntil = summary?.tierGraceNotice?.until;
  // R22: "once" — the server forgets the notice as soon as it has been drawn;
  // this render keeps it on screen.
  const graceNoted = useRef(false);
  useEffect(() => {
    if (!graceUntil || graceNoted.current) return;
    graceNoted.current = true;
    void memoryPost({ action: 'tiers.noticeShown' });
  }, [graceUntil]);
  const reflection = reflectionAgeCopy(summary?.lastReflectionAt, loadedAt);

  const totals = memoryTotals(scopes);
  const globalScope = scopes.find((sc) => sc.scope === 'user');

  return (
    <div className="space-y-4">
      {/* Plain muted prose — the section's own description, not a callout. */}
      <p className="text-xs text-muted-foreground leading-relaxed">
        {t('memoryReview.description')}
      </p>

      {/* memory-tiers R22: shown once after the v18 migration. */}
      {graceUntil ? (
        <p className="text-xs text-muted-foreground" data-testid="memory-tier-grace">
          {t('memoryReview.tierGraceNotice')}
        </p>
      ) : null}

      {/* ------------------------------------------------------------------
          THE FOUR CARDS (2026-12-04 redesign) — the state of memory at a glance,
          each one a way into its sub-tab.
          ------------------------------------------------------------------ */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="memory-stats">
        <StatCard
          label={t('memoryReview.cardInbox')}
          value={String(summary?.pendingCount ?? 0)}
          sub={(summary?.pendingCount ?? 0) > 0 ? t('memoryReview.cardInboxSub') : t('memoryReview.cardInboxNone')}
          tone={(summary?.pendingCount ?? 0) > 0 ? 'warn' : 'muted'}
          active={tab === 'inbox'}
          onClick={() => selectTab('inbox')}
          testId="memory-card-inbox"
        />
        <StatCard
          label={t('memoryReview.cardMemory')}
          value={String(totals.total)}
          sub={t('memoryReview.cardMemorySub', { anchored: totals.anchored, long: totals.long, short: totals.short })}
          active={tab === 'overview'}
          onClick={() => selectTab('overview')}
          testId="memory-card-memory"
        />
        <StatCard
          label={t('memoryReview.cardPages')}
          value={pagesCount === null ? '–' : String(pagesCount)}
          sub={t('memoryReview.cardPagesSub')}
          active={tab === 'pages'}
          onClick={() => selectTab('pages')}
          testId="memory-card-pages"
        />
        <StatCard
          label={t('memoryReview.cardSearch')}
          value={<EmbeddingBadge />}
          sub={t('memoryReview.cardSearchSub')}
          active={tab === 'learning'}
          onClick={() => selectTab('learning')}
          testId="memory-card-search"
        />
      </div>

      {/* The sub-tabs. */}
      <div className="flex flex-wrap gap-1 border-b border-border" role="tablist" data-testid="memory-tabs">
        {MEMORY_TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => selectTab(id)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-xs ${
              tab === id ? 'border-brand font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
            data-testid={`memory-tab-${id}`}
          >
            {t(`memoryReview.tab.${id}`)}
            {id === 'inbox' && (summary?.pendingCount ?? 0) > 0 ? (
              <span className="ml-1 rounded-full bg-warning/15 px-1.5 text-[0.643rem] font-bold text-warning">{summary?.pendingCount}</span>
            ) : null}
          </button>
        ))}
      </div>

      {loading && !summary ? <p className="text-xs text-muted-foreground">{t('memoryReview.loading')}</p> : null}
      {error ? <p className="text-xs text-destructive">{t('memoryReview.loadError', { error })}</p> : null}

      {/* ------------------------------------------------------------------
          OVERVIEW — what naby holds, per scope, how fresh, and the ways in.
          ------------------------------------------------------------------ */}
      {tab === 'overview' ? (
        <div className="space-y-4" data-testid="memory-summary">
          {/* P15-07: the cold-start interview, shown only while it still has
              anything to ask — inside the overview, so it no longer pushes the
              cards and tabs down for everyone. It writes CONFIRMED user memory,
              so the counts refresh. */}
          <BootstrapCard isOpen={isOpen} onSaved={() => void reload()} />
          <div className="space-y-1.5">
            <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">
              {t('memoryReview.summaryTitle')}
            </div>
            {totalRows === 0 ? (
              <p className="text-xs text-muted-foreground">{t('memoryReview.summaryEmpty')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs" data-testid="memory-scope-table">
                  <thead>
                    <tr className="text-left text-[0.714rem] text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colScope')}</th>
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colAnchored')}</th>
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colLong')}</th>
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colShort')}</th>
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colProposed')}</th>
                      <th className="py-1 pr-3 font-medium">{t('memoryReview.colReplaced')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scopes.map((sc) => (
                      <tr key={`${sc.scope}:${sc.scopeKey}`} className="border-t border-border/60 text-foreground">
                        <td className="py-1.5 pr-3 text-muted-foreground">{t(SCOPE_LABELS[sc.scope] ?? sc.scope)}</td>
                        {typeof sc.anchored === 'number' ? (
                          <>
                            <td className="py-1.5 pr-3 tabular-nums">{sc.anchored}</td>
                            <td className="py-1.5 pr-3 tabular-nums">{sc.long ?? 0}</td>
                            <td className="py-1.5 pr-3 tabular-nums">{sc.short ?? 0}</td>
                          </>
                        ) : (
                          <td className="py-1.5 pr-3" colSpan={3} data-testid="memory-summary-tiers">
                            {(() => {
                              const copy = scopeTierCopy(sc);
                              return t(copy.key, copy.values);
                            })()}
                          </td>
                        )}
                        <td className={`py-1.5 pr-3 tabular-nums ${sc.proposed > 0 ? 'text-warning' : ''}`}>{sc.proposed}</td>
                        <td className="py-1.5 pr-3 tabular-nums text-muted-foreground">{sc.replaced ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {/* WHEN IT LAST LOOKED BACK — "does this happen by itself?" */}
            <p className="text-[0.714rem] text-muted-foreground" data-testid="memory-last-reflection">
              {t(reflection.key, { count: reflection.count })}
            </p>
          </div>

          {/* The ways in. The pages are first: they are where memory is read and
              managed as documents. */}
          <div className="space-y-1.5">
            <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">{t('memoryReview.waysIn')}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => selectTab('pages')}
                className="text-xs px-2 py-1 rounded border border-brand/50 bg-accent text-brand font-semibold hover:bg-brand/15"
                data-testid="memory-open-pages"
              >
                {t('memoryPages.open')}
              </button>
              {/* memory-tiers §6: anchored memory, first because every
                  conversation uses it. Absent when there is none. */}
              {anchored.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setAnchoredOpen(true)}
                  className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground"
                  data-testid="memory-open-anchored"
                >
                  {t('memoryReview.openAnchored', { count: anchored.length })}
                </button>
              ) : null}
              <button
                onClick={() => setBrowserOpen('all')}
                className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground"
                data-testid="memory-open-browser"
              >
                {t('memoryReview.openBrowser')}
              </button>
              {recent.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRecentOpen(true)}
                  className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground"
                  data-testid="memory-open-recent"
                >
                  {t('memoryReview.openRecent', { count: recent.length })}
                </button>
              ) : null}
            </div>
          </div>

          {/* memory-worker §2 — what the memory process is doing right now. */}
          <MemoryWorkRow isOpen={isOpen} />
          {globalScope?.archived ? (
            <p className="text-[0.714rem] text-muted-foreground">{t('memoryReview.archivedNote', { count: globalScope.archived })}</p>
          ) : null}
        </div>
      ) : null}

      {/* ------------------------------------------------------------------
          TO CHECK (memory-auto-apply R29) — the only thing on this tab waiting
          for the user: open questions and the proposals held for a person.
          ------------------------------------------------------------------ */}
      {tab === 'inbox' ? (
        hasInbox ? (
        <div className="space-y-3" data-testid="memory-inbox">
          {/* THE HEADING CARRIES THE COUNT, from `pendingCount` — the same field
              the server counts uncapped — rather than from the list lengths. */}
          <div
            className="text-[0.714rem] uppercase tracking-wide text-muted-foreground"
            data-testid="memory-inbox-heading"
          >
            {t('memoryReview.needsCheckTitle')}
            {' · '}
            {t('memoryReview.summaryPendingCount', { count: summary?.pendingCount ?? 0 })}
          </div>

          {anchorFull.length > 0 ? (
            <div className="space-y-1.5" data-testid="memory-anchor-full">
              <div className="text-[0.714rem] text-muted-foreground">{t('memoryReview.anchorFullTitle')}</div>
              {anchorFull.map((item) => (
                <div key={item.id} className="rounded-lg border border-border px-3 py-2">
                  <MemoryText value={item.value} {...(item.summary ? { summary: item.summary } : {})} className="text-sm text-foreground/90" />
                </div>
              ))}
              <div className="text-[0.714rem] text-muted-foreground">{t('memoryReview.anchorFullHint')}</div>
            </div>
          ) : null}

          {questions.length > 0 ? (
            <div className="space-y-1.5" data-testid="memory-questions">
              {questions.map((q) => (
                <QuestionRow key={q.id} question={q} busy={busy} onAnswer={handleAnswer} />
              ))}
            </div>
          ) : null}

          {proposals.length > 0 ? (
            <div className="space-y-1" data-testid="memory-proposals">
              <div className="text-[0.714rem] text-muted-foreground">
                {t('memoryReview.inboxMemory')}
              </div>
              <div className="divide-y divide-border rounded-lg border border-border">
                {proposals.map(({ item, reason }) => (
                  <ProposalRow
                    key={item.id}
                    item={item}
                    cwd={cwd}
                    busy={busy}
                    reason={reason}
                    onConfirm={handleConfirm}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            </div>
          ) : null}

          {/* Style proposals — the same row, one badge different: the global ones
              can never be switched on by anything but a person (P3-M13c §3.3). */}
          {styleProposals.length > 0 ? (
            <div className="space-y-1" data-testid="memory-style-proposals">
              <div className="text-[0.714rem] text-muted-foreground">
                {t('memoryReview.inboxStyle')}
              </div>
              <div className="divide-y divide-border rounded-lg border border-border">
                {styleProposals.map(({ item, reason, isGlobalStyle }) => (
                  <ProposalRow
                    key={item.id}
                    item={item}
                    cwd={cwd}
                    busy={busy}
                    reason={reason}
                    manualOnly={isGlobalStyle}
                    onConfirm={handleConfirm}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
        ) : (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground" data-testid="memory-inbox-empty">
            {t('memoryReview.inboxEmpty')}
          </p>
        )
      ) : null}

      {/* ------------------------------------------------------------------
          MEMORY PAGES (memory-pages §10) — the tree and the page view, here.
          ------------------------------------------------------------------ */}
      {tab === 'pages' ? <MemoryPagesPanel embedded onChanged={() => void reload()} /> : null}

      {/* ------------------------------------------------------------------
          LEARNING — the two switches, semantic search, import / export, and
          the reference behind a disclosure.
          ------------------------------------------------------------------ */}
      {tab === 'learning' ? (
        <div className="space-y-4">
          <div className="space-y-2" data-testid="memory-learning-method">
            <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">
              {t('memoryReview.learningMethodTitle')}
            </div>
            {/* P3-M10 §3 — LEARN AT ALL. Off stops CAPTURE, not RECALL. */}
            <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={learningEnabled}
                disabled={busy}
                onChange={(e) => void handleLearning(e.target.checked)}
                className="mt-0.5 accent-brand disabled:opacity-50"
                data-testid="memory-learning-toggle"
              />
              <span>
                <span className="block">{t('memoryReview.learningLabel')}</span>
                <span className="block text-[0.714rem] text-muted-foreground leading-relaxed">{t('memoryReview.learningHint')}</span>
              </span>
            </label>
            {/* memory-auto-apply R31 — USE WHAT IT LEARNS RIGHT AWAY. */}
            <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={autoApply}
                disabled={busy}
                onChange={(e) => void handleAutoApply(e.target.checked)}
                className="mt-0.5 accent-brand disabled:opacity-50"
                data-testid="memory-auto-apply-toggle"
              />
              <span>
                <span className="block">{t('memoryReview.autoApplyLabel')}</span>
                <span className="block text-[0.714rem] text-muted-foreground leading-relaxed">{t('memoryReview.autoApplyHint')}</span>
              </span>
            </label>
            {/* THE FOUR CHANNELS — how a memory comes to exist; behind a
                disclosure, since it answers a question asked once. */}
            <details className="pl-6">
              <summary className="cursor-pointer text-[0.714rem] text-muted-foreground hover:text-foreground">{t('memoryReview.channelsToggle')}</summary>
              <ul className="mt-1 space-y-0.5" data-testid="memory-channels">
                {LEARNING_CHANNEL_KEYS.map((key) => (
                  <li key={key} className="text-[0.714rem] text-muted-foreground leading-relaxed">
                    {t(key)}
                  </li>
                ))}
              </ul>
            </details>
          </div>

          {/* memory-pages §9a R58a: semantic search, working or not, always shown —
              as a pointer since 2026-12-17. The model itself is managed on the
              AI model page (settings-ia-reorg §3.8), since Teams uses it too. */}
          <div className="border-t border-border/60 pt-3">
            <EmbeddingPointer onOpen={() => publishTopic(Topics.OpenSettings, { section: 'provider', focus: EMBEDDING_MODEL_ANCHOR })} />
          </div>

          {/* Bring memory in, take it out. */}
          <div className="space-y-1.5 border-t border-border/60 pt-3">
            <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">{t('memoryReview.importExportTitle')}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {/* memory-pages R87: Aside's memory any time, even after "don't
                  import" on the popup. Hidden without Aside. */}
              <AsideImportButton onDone={() => void reload()} />
              <MemoryMarkdownButtons onImported={() => void reload()} />
            </div>
          </div>

          {/* REFERENCE. What "proposed" means, and the provenance-addressed bulk
              delete — the poisoning rollback (§6), behind the disclosure. */}
          <SettingsDetails>
            <p>{t('memoryReview.proposedNote')}</p>
            <div className="pt-1">
              <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">
                {t('memoryReview.bulkTitle')}
              </div>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <button
                  onClick={() => handleBulk({ action: 'deleteBySource', source: 'external' })}
                  disabled={busy}
                  className="text-xs px-2 py-1 rounded border border-border hover:bg-destructive/10 hover:border-destructive/40 text-destructive disabled:opacity-50"
                >
                  {t('memoryReview.deleteExternal')}
                </button>
                {sessionId ? (
                  <button
                    onClick={() => handleBulk({ action: 'deleteBySource', sessionId })}
                    disabled={busy}
                    className="text-xs px-2 py-1 rounded border border-border hover:bg-destructive/10 hover:border-destructive/40 text-destructive disabled:opacity-50"
                  >
                    {t('memoryReview.deleteThisSession')}
                  </button>
                ) : null}
              </div>
            </div>
          </SettingsDetails>
        </div>
      ) : null}

      {/* ------------------------------------------------------------------
          STYLE (P3-M13c §3.3) — the fingerprint, read-only, and the way into
          the style memories themselves.
          ------------------------------------------------------------------ */}
      {tab === 'style' ? (
        <div className="space-y-3">
          <div className="space-y-1" data-testid="style-fingerprint">
            <div className="text-[0.714rem] uppercase tracking-wide text-muted-foreground">
              {t('memoryReview.styleTitle')}
            </div>
            {!style ? (
              <p className="text-xs text-muted-foreground">{t('memoryReview.styleEmpty')}</p>
            ) : style.sampleCount < styleMinSamples ? (
              <p className="text-xs text-muted-foreground">
                {t('memoryReview.styleLearning', {
                  count: style.sampleCount,
                  needed: styleMinSamples,
                })}
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2 text-xs text-foreground sm:grid-cols-4">
                <span className="rounded-lg border border-border px-2.5 py-2">{t('memoryReview.styleSentence', { chars: Math.round(style.avgSentenceChars) })}</span>
                <span className="rounded-lg border border-border px-2.5 py-2">
                  {t('memoryReview.styleEndings', {
                    formal: Math.round(style.endings.formal * 100),
                    polite: Math.round(style.endings.polite * 100),
                  })}
                </span>
                <span className="rounded-lg border border-border px-2.5 py-2">{t('memoryReview.styleQuestions', { pct: Math.round(style.questionRatio * 100) })}</span>
                <span className="rounded-lg border border-border px-2.5 py-2">{t('memoryReview.styleLists', { pct: Math.round(style.listRatio * 100) })}</span>
                <span className="col-span-full text-muted-foreground">
                  {t('memoryReview.styleSamples', { count: style.sampleCount })}
                </span>
              </div>
            )}
            <p className="text-[0.714rem] text-muted-foreground leading-relaxed">
              {t('memoryReview.styleHint')}
            </p>
          </div>
          {/* The deep link stays outside the read-only fingerprint block. */}
          <button
            onClick={() => setBrowserOpen('style')}
            className="text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground"
            data-testid="memory-open-style-browser"
          >
            {t('memoryReview.openStyleBrowser')}
          </button>
        </div>
      ) : null}

      {anchoredOpen && anchored.length > 0 ? (
        <AnchoredModal
          pinned={anchored}
          busy={busy}
          onEdit={handleAnchoredEdit}
          onUnpin={handleUnpin}
          onClose={() => setAnchoredOpen(false)}
        />
      ) : null}

      {recentOpen && recent.length > 0 ? (
        <RecentLearnedModal
          rows={recent}
          migratedCount={migratedCount}
          busy={busy}
          onUndo={handleUndo}
          onClose={() => setRecentOpen(false)}
        />
      ) : null}

      {/* The browser. Rendered from here because this is where it is opened from,
          and it stacks ABOVE the settings modal that contains this card. */}
      <MemoryBrowserModal
        isOpen={browserOpen !== false}
        onClose={() => {
          setBrowserOpen(false);
          // The browser can confirm, edit and delete; the counts above have to
          // reflect that when it closes.
          void reload();
        }}
        {...(browserOpen === 'style' ? { initialFilters: STYLE_DEEP_LINK } : {})}
        {...(sessionId ? { sessionId } : {})}
        {...(cwd ? { cwd } : {})}
      />
    </div>
  );
}

/** One stat card: a label, a big value, a line under it; a button into a sub-tab. */
const StatCard = memo(function StatCard({
  label,
  value,
  sub,
  tone = 'muted',
  active,
  onClick,
  testId,
}: {
  label: string;
  value: ReactNode;
  sub: string;
  tone?: 'muted' | 'warn';
  active: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl border p-3 text-left transition-colors ${active ? 'border-brand/60 bg-accent/60' : 'border-border hover:bg-muted'}`}
      data-testid={testId}
    >
      <div className="text-[0.714rem] font-medium text-muted-foreground">{label}</div>
      <div className={`mt-0.5 text-lg font-extrabold tabular-nums ${tone === 'warn' ? 'text-warning' : 'text-foreground'}`}>{value}</div>
      <div className="mt-0.5 truncate text-[0.714rem] text-muted-foreground">{sub}</div>
    </button>
  );
});
