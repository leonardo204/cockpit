/**
 * `/api/memory` — the scoped-memory review + delete surface (Phase 1.5 P15-06).
 *
 * WHY THIS EXISTS. Scoped memory (contract §3) is durable, cross-session
 * personalization: `user`-scope rows survive session AND project deletes
 * (contract §2). That durability is the point — and also the attack surface.
 * An `external`-origin memory that slips past the write gate (§4) as a
 * `proposed` row is the memory-poisoning vector the strategy calls out (ASI06).
 * This route is the LAST DEFENSIVE LAYER: it lets a user READ their own memory
 * WITH ITS PROVENANCE and DELETE it — one row, or every row from one source
 * (`deleteMemory({source, sessionId?})`, the poisoning rollback of §6). It is
 * also the ONLY path an `external`-origin `proposed` row becomes `confirmed`
 * (`confirmMemory`, §4 invariant 1) — a threshold can never do it, only a user.
 *
 * NO SECRET CROSSES THIS FILE — AND VALUES ARE INTENTIONALLY SHOWN. Unlike
 * `/api/naby` (which REDACTS MCP `env`/`headers` because a user may have put a
 * provider token there), a memory `value` is the user's OWN remembered content
 * about themselves. Hiding it would defeat the entire purpose of a review UI —
 * you cannot decide to delete a poisoned memory you are not allowed to see. So
 * the row is handed to the renderer WHOLE (id, key, value, type, status,
 * provenance). The one discipline kept from `/api/naby`: this is ordinary
 * application data owned by the RUNTIME, so it rides an HTTP route reached via
 * `getStore()`, never the credential IPC bridge.
 *
 * STORE-ONLY. The single input is `getStore()` (the same store the stats and
 * session-browse routes read); no filesystem transcript is touched.
 */

import { Effect } from 'effect';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import {
  CORROBORATION_THRESHOLD,
  DEFAULT_USER_ID,
  MEMORY_DECAY_REVIEW_MS,
  // settings-ia-reorg §3.3: the decisions inbox splits STYLE proposals out of the
  // ordinary ones, because they are the only class with a different confirmation
  // rule (`style/global/*` can never be auto-confirmed, P3-M13c §3.3). The two
  // predicates are the runtime's own — re-deriving "does this key start with
  // style/" here would be a second spelling of a namespace the runtime mints.
  isGlobalStyleMemoryKey,
  isStyleMemoryKey,
  staleReviewCutoff,
  // memory-tiers (specs/memory-tiers.md): pin / unpin / restore, the archive
  // countdown, the grace notice and the archive line in "recently learned".
  anchorMemory,
  archiveDaysLeft,
  markTierGraceNoticeShown,
  readArchiveLog,
  readTierGraceUntil,
  shouldShowTierGraceNotice,
  unanchorMemory,
  type MemoryTier,
  type TierStore,
  type MemoryItem,
  type MemoryScope,
  type MemoryStatus,
  type MemoryType,
  type MemoryWorkStatus,
  type ScopedMemoryQuery,
  type Store,
  type TrustTier,
} from '../../../../../../../dist/naby-runtime.mjs';
import { getStore } from '../engines/naby';
// The auto-confirm opt-in belongs to the consolidation step (which is the only
// thing that acts on it), so the key and its spelling live there and this route
// reads/writes it through the same two functions rather than re-deriving them.
// `activateSupersession` lives with the sweep for the same reason: confirmation
// is the ONLY moment a reservation becomes a supersession, and both confirmation
// paths (a person here, corroboration there) must run the identical rule.
import { activateSupersession } from '../lib/reflection';
// memory-auto-apply: the switch, the chat chip's status, the undo, the
// questions and "recently learned" all live with the review that produces them.
import {
  answerMemoryQuestion,
  settleOpenMemoryQuestions,
  cancelLearnedMemory,
  memoryReviewStatus,
  replaceAnchoredMemory,
  undoMemoryAnchor,
  noteQuestionAutoShown,
  noteQuestionCollapsed,
  openMemoryQuestions,
  PENDING_REVIEW_STALE_MS,
  readAutoApplySetting,
  readLastAutoShownAt,
  recentLearned,
  RECENT_LEARNED_MS,
  writeAutoApplySetting,
  type MemoryQuestionView,
  type MemoryReceiptKind,
  type MemoryReviewStatus,
  type MemoryReviewStore,
} from '../lib/memoryReview';
// memory-worker §2: the status of the memory process, read off its supervisor.
import { memoryWork } from '../lib/memoryWorker';
import { isMemoryPagesAction, runMemoryPagesAction, type MemoryPagesAction } from '../lib/memoryPagesApi';
import { readAppLanguage } from '../lib/appLanguage';
import { isAsideAction, runAsideAction, type AsideAction } from '../lib/asideMemoryImport';
import { isEmbeddingsAction, runEmbeddingsAction, type EmbeddingsAction } from '../lib/memoryEmbeddings';
import type { MemoryWorkStore } from '../lib/memoryJobs';

// The slice of the store this route touches. Named so the handlers depend on an
// injectable seam (default `getStore()`), which keeps the list/action logic unit-
// testable against a fake store without opening a real sqlite file.
type MemoryStore = Partial<MemoryReviewStore> & Pick<
  Store,
  | 'getScopedMemory'
  | 'confirmMemory'
  | 'deleteMemory'
  // P3-M8b: how many distinct sessions agree with each listed row, and the
  // opt-in that lets consolidation confirm the best-corroborated ones.
  | 'getMemoryCorroboration'
  | 'getSetting'
  | 'setSetting'
  // P3-M10 (memory-hygiene §3/§4): the browser's page total, the EDIT that
  // promotes a row to `user` tier, and the "keep this" action — which is
  // `markMemoriesInjected` for one id, because a person saying "still relevant"
  // is the same claim the injection step makes when it selects a row (§2.1).
  | 'countScopedMemory'
  | 'updateMemoryValue'
  | 'markMemoriesInjected'
  // P3-M13a (§3.1): the supersession chain. `getMemoryById` resolves the
  // "replaced by" row so the browser can name it; `supersedeMemory` is reached
  // through `activateSupersession` when a confirm lands on a row that reserved
  // one; `revertSupersession` is the user's undo.
  | 'getMemoryById'
  | 'supersedeMemory'
  | 'revertSupersession'
  // settings-ia-reorg §3.3: "last looked back N hours ago" on the memory tab's
  // summary line. The SAME read the growth report's learning block makes
  // (`learningRead.ts`), so the two surfaces cannot report different times.
  | 'getLatestReflectionAt'
>;

/** The full review surface, for the actions that need it. The production store
 *  always has it; a narrow test fake may not, and those actions then refuse. */
/** The tier surface (memory-tiers), for the pin / unpin / restore actions. A
 *  narrow test fake may not have it, and those actions then refuse. */
function tierStoreOf(store: MemoryStore): TierStore | undefined {
  const s = store as Partial<TierStore>;
  return typeof s.setMemoryTierState === 'function' && typeof s.listTieredMemory === 'function'
    ? (store as unknown as TierStore)
    : undefined;
}

function isTier(v: unknown): v is MemoryTier {
  return v === 'short' || v === 'long' || v === 'anchored';
}

function reviewStoreOf(store: MemoryStore): MemoryReviewStore | undefined {
  const s = store as Partial<MemoryReviewStore>;
  return typeof s.listMemoryQuestions === 'function' && typeof s.settleMemoryReview === 'function'
    ? (store as unknown as MemoryReviewStore)
    : undefined;
}

// The store is opened on demand, so this must run on the node runtime and must
// never be statically rendered.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ---------------------------------------------------------------------------
// Validation helpers — the query/body come off the wire untyped.
// ---------------------------------------------------------------------------

const MEMORY_SCOPES: readonly MemoryScope[] = ['session', 'project', 'user', 'org'];
const MEMORY_STATUSES: readonly MemoryStatus[] = ['proposed', 'confirmed'];
const MEMORY_TYPES: readonly MemoryType[] = ['working', 'episodic', 'semantic', 'procedural'];
const TRUST_TIERS: readonly TrustTier[] = ['user', 'artifact', 'external'];

/** The browser's page size (P3-M10 §4). Also the CEILING a request may ask for:
 *  the parameter comes off the wire, and `?limit=100000` on a large memory is a
 *  way to make the app render itself to a halt from a URL. */
export const MEMORY_PAGE_SIZE = 50;

function isScope(v: unknown): v is MemoryScope {
  return typeof v === 'string' && (MEMORY_SCOPES as readonly string[]).includes(v);
}

function isStatus(v: unknown): v is MemoryStatus {
  return typeof v === 'string' && (MEMORY_STATUSES as readonly string[]).includes(v);
}

function isType(v: unknown): v is MemoryType {
  return typeof v === 'string' && (MEMORY_TYPES as readonly string[]).includes(v);
}

/** Parse a non-negative integer query parameter; undefined when absent or
 *  unparseable, so a junk value falls back to the default rather than to NaN. */
function parseCount(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.trunc(n);
}

function isTrustTier(v: unknown): v is TrustTier {
  return typeof v === 'string' && (TRUST_TIERS as readonly string[]).includes(v);
}

/**
 * Resolve the `scopeKey` for a read. For `user` scope the key is the stable
 * local user id — a single-user-machine CONSTANT the runtime owns
 * (`DEFAULT_USER_ID`, the same value the injection step keys `user` memory on,
 * runtime `gatherCandidates`). The client never needs to know it, so an omitted
 * `scopeKey` on `user` scope resolves here rather than erroring. Session/project
 * scopes are addressed by their own key (sessionId / cwd), which the caller
 * supplies. Returns null when a required key is missing.
 */
function resolveScopeKey(scope: MemoryScope, scopeKey: string | null): string | null {
  if (scope === 'user') return scopeKey && scopeKey.length > 0 ? scopeKey : DEFAULT_USER_ID;
  return scopeKey && scopeKey.length > 0 ? scopeKey : null;
}

// ---------------------------------------------------------------------------
// GET — list one scope's memory, provenance included.
// ---------------------------------------------------------------------------

export interface MemoryListResult {
  scope: MemoryScope;
  /** The RESOLVED scopeKey the rows were read for (echoes the `user` default so
   *  the client can label the panel without knowing the constant). */
  scopeKey: string;
  /** The rows WHOLE — value included; this is the user's own content (see file
   *  header). Ordered createdAt asc by the store. */
  items: MemoryItem[];
  /**
   * P3-M8b: how many DISTINCT sessions agree with each row's current value,
   * keyed by item id. Ids with no observations are absent (read `?? 0`).
   *
   * WHY IT RIDES ALONG WITH THE LIST. A reviewer facing thirty proposals needs
   * to know which ones the conversation kept coming back to — that is the whole
   * ordering signal (§5.4), and fetching it separately would mean rendering the
   * queue once in the wrong order and then re-sorting it.
   */
  corroboration: Record<string, number>;
  /** `memory.autoApply` (memory-auto-apply R8/R31), sent with the list so the
   *  switch renders in its true state on first paint. */
  autoApply: boolean;
  /**
   * How many distinct sessions auto-confirmation requires
   * (`CORROBORATION_THRESHOLD`). Sent rather than duplicated client-side because
   * the review panel imports the runtime for TYPES ONLY — pulling a value across
   * that line would drag node code into the browser bundle — and a hand-copied 3
   * in a Korean sentence is a number that goes wrong silently the day §7 tunes it.
   */
  corroborationThreshold: number;
  /**
   * P3-M10 §4 — how many rows match this FILTER, ignoring the page window. What
   * the browser's "51–100 of 340" and its page buttons are computed from; the
   * store answers it with the same predicate as the list, so the two cannot
   * describe different sets.
   */
  total: number;
  /** The window actually applied (echoed so the client never has to assume the
   *  server honoured what it asked for). */
  limit: number;
  offset: number;
  /** The stale cutoff in force, epoch ms, or null when the "stale" filter is off
   *  — sent so the client can label the filter with the real window instead of
   *  hardcoding "90 days" beside a constant it cannot see (§2.2 lists that
   *  constant as a tunable). */
  staleBefore: number | null;
  /**
   * P3-M13a §3.1 — the SUPERSESSION CHAIN for the listed rows: for each replaced
   * row's id, the key of the memory that replaced it.
   *
   * KEYS, NOT IDS, because the client renders it ("replaced by …") and an id
   * means nothing to a person. Resolved server-side because the replacement may
   * sit on a different page, or in a different scope, than the row that names
   * it — a client could not look it up from what it was sent.
   */
  supersededBy: Record<string, string>;
  /** memory-tiers §6: for each ARCHIVED row listed, whole days left before it
   *  is deleted (R12). Empty unless the "보관됨" filter is on. */
  daysLeft: Record<string, number>;
}

export function listScopedMemory(
  params: {
    scope: string | null;
    scopeKey: string | null;
    status: string | null;
    // -- P3-M10 §4: the memory browser's filters. Every one of them is optional
    // and every omission is "no filter", so the pre-M10 three-parameter call is
    // byte-for-byte the request it always was.
    type?: string | null;
    search?: string | null;
    /** A KEY NAMESPACE to narrow to — `style/` is the one the memory tab deep
     *  links with (settings-ia-reorg §3.4). Absent/blank = no filter. */
    keyPrefix?: string | null;
    /** '1'/'true' turns on the derived stale filter (confirmed + unused). */
    stale?: string | null;
    /** '1'/'true' shows ONLY replaced rows; '0'/'false' shows only current ones;
     *  absent shows both, which is what every pre-M13 request gets. */
    superseded?: string | null;
    /** memory-tiers §6: short | long | anchored. Absent = every tier. */
    tier?: string | null;
    /** memory-tiers §6: '1'/'true' lists ONLY archived rows ("보관됨"). */
    archived?: string | null;
    limit?: number | undefined;
    offset?: number | undefined;
  },
  store: MemoryStore = getStore(),
  now: number = Date.now(),
): { ok: true; data: MemoryListResult } | { ok: false; error: string } {
  if (!isScope(params.scope)) {
    return { ok: false, error: `scope must be one of ${MEMORY_SCOPES.join(', ')}` };
  }
  if (params.status !== null && !isStatus(params.status)) {
    return { ok: false, error: `status must be one of ${MEMORY_STATUSES.join(', ')}` };
  }
  if (params.type != null && params.type !== '' && !isType(params.type)) {
    return { ok: false, error: `type must be one of ${MEMORY_TYPES.join(', ')}` };
  }
  if (params.tier != null && params.tier !== '' && !isTier(params.tier)) {
    return { ok: false, error: 'tier must be one of short, long, anchored' };
  }
  const scopeKey = resolveScopeKey(params.scope, params.scopeKey);
  if (scopeKey === null) {
    return { ok: false, error: `scopeKey is required for ${params.scope} scope` };
  }
  const archived = params.archived === '1' || params.archived === 'true';

  // CLAMPED, not trusted. `limit` comes off the wire and a request for a million
  // rows is a way to hang the renderer from a URL; 0 is refused too, since a page
  // that can never contain anything is not a page.
  const limit = Math.min(
    MEMORY_PAGE_SIZE,
    Math.max(1, params.limit ?? MEMORY_PAGE_SIZE),
  );
  const offset = Math.max(0, params.offset ?? 0);
  const stale = params.stale === '1' || params.stale === 'true';
  // The SAME cutoff the reflection sweep derives its review queue from — one
  // expression in the runtime, two callers, so the filter and the log can never
  // mean different windows.
  const staleBefore = stale ? staleReviewCutoff(now, MEMORY_DECAY_REVIEW_MS) : null;

  const superseded =
    params.superseded === '1' || params.superseded === 'true'
      ? true
      : params.superseded === '0' || params.superseded === 'false'
        ? false
        : undefined;

  const filter: ScopedMemoryQuery = {
    ...(params.status ? { status: params.status } : {}),
    ...(params.type ? { type: params.type as MemoryType } : {}),
    ...(params.search && params.search.trim() ? { search: params.search.trim() } : {}),
    // The namespace filter travels to the STORE like every other chip: filtering
    // a fetched page here would search 50 rows out of possibly thousands, and the
    // total beside it would then describe a different set than the list.
    ...(params.keyPrefix && params.keyPrefix.trim()
      ? { keyPrefix: params.keyPrefix.trim() }
      : {}),
    // The window travels with the cutoff so the store applies the SAME
    // strength-scaled rule `isStaleForReview` does (P3-M13b §3.2) — otherwise
    // the "unused" chip would list rows the runtime does not think are unused.
    ...(staleBefore !== null ? { staleBefore, staleWindowMs: MEMORY_DECAY_REVIEW_MS } : {}),
    ...(superseded !== undefined ? { superseded } : {}),
    ...(params.tier && isTier(params.tier) ? { tier: params.tier } : {}),
    ...(archived ? { archived: true } : {}),
  };

  const items = store.getScopedMemory(params.scope, scopeKey, { ...filter, limit, offset });
  // The total for the SAME filter without the window. One extra COUNT(*) per
  // page — the alternative (reading every row to count them) is what pagination
  // exists to avoid.
  const total = store.countScopedMemory(params.scope, scopeKey, filter);
  // ONE extra store call for the ids just listed — the store answers them in a
  // single grouped query, so this stays three statements however long the list is.
  const corroboration = store.getMemoryCorroboration(items.map((item) => item.id));
  // The chain, resolved only for the rows that actually name a replacement — on
  // a page of current memory this loop does nothing at all.
  const supersededBy: Record<string, string> = {};
  for (const item of items) {
    if (!item.supersededBy) continue;
    const replacement = store.getMemoryById(item.supersededBy);
    // A replacement the user has since DELETED leaves the stamp pointing at
    // nothing. Reported as absent rather than as a broken id: the row is still
    // legitimately superseded (the belief was replaced), and the browser says so
    // without naming a memory that no longer exists.
    if (replacement) supersededBy[item.id] = replacement.key;
  }
  const daysLeft: Record<string, number> = {};
  for (const item of items) {
    const left = archiveDaysLeft(item, now);
    if (left !== undefined) daysLeft[item.id] = left;
  }
  return {
    ok: true,
    data: {
      scope: params.scope,
      scopeKey,
      items,
      corroboration,
      supersededBy,
      daysLeft,
      autoApply: readAutoApplySetting(store),
      corroborationThreshold: CORROBORATION_THRESHOLD,
      total,
      limit,
      offset,
      staleBefore,
    },
  };
}

// ---------------------------------------------------------------------------
// The summary card's read (P3-M10 §4).
// ---------------------------------------------------------------------------

/** Per-scope counts, for the compact card that replaced the inline list. */
export interface MemoryScopeSummary {
  scope: MemoryScope;
  scopeKey: string;
  confirmed: number;
  proposed: number;
  /** Confirmed rows nobody has used inside the review window (§2.2). */
  stale: number;
  /** Rows a newer memory has REPLACED (P3-M13a §3.1). Kept, not deleted, and
   *  excluded from the two counts above — a replaced belief is not one of the
   *  things naby currently thinks, and counting it as confirmed would make the
   *  card overstate what the agent knows. */
  replaced: number;
  /** memory-tiers §6: the confirmed, current rows per tier — "고정 N · 기억 N ·
   *  최근 N". */
  anchored: number;
  long: number;
  short: number;
  /** memory-tiers R11: rows archived (restorable). */
  archived: number;
}

/**
 * ONE REPLACED MEMORY, as the decisions inbox shows it (settings-ia-reorg §3.3).
 *
 * WHY THE VALUES AND NOT THE IDS. This is a NOTICE — "naby decided one of the
 * things you told it is no longer true" — and the only way a person can judge
 * that is by reading both claims. An id says nothing; the browser already exists
 * for the id-shaped view.
 */
export interface MemorySupersessionNotice {
  /** The replaced row — the id `revertSupersession` takes. */
  oldId: string;
  oldKey: string;
  oldValue: string;
  /** The replacement's key/value, or empty strings when the user has since
   *  DELETED the replacement: the stamp then points at nothing, and the notice
   *  still has to render (the belief really was retired). */
  newKey: string;
  newValue: string;
  /** epoch ms the replacement was activated. */
  at: number;
}

/** A pending STYLE proposal, with the one fact that changes what the user must
 *  do about it. */
export interface MemoryStyleProposal {
  item: MemoryItem;
  /** `style/global/*` — the class corroboration may NEVER auto-confirm (P3-M13c
   *  §3.3), so a person is the only way it ever takes effect. The inbox badges
   *  exactly these, because that badge carries a fact rather than a decoration. */
  isGlobal: boolean;
}

/**
 * Why a `proposed` row is waiting for a person (memory-auto-apply R11, R29) — a
 * CODE the client renders per locale. Derived on read from the row itself, so
 * there is no stored reason to go stale:
 *
 *   conflict            an open question names it (R18/R24)
 *   external            outside content entered its turn (R3 row 5)
 *   unsupported         the review said its quote does not back it (R41)
 *   review-waiting      its review has not happened for over a day (R42)
 *   auto-apply-off      the switch is off (R8)
 *   user-scope-unquoted a fact about the user with no quote (R3 row 4)
 *   proposal            anything older than this feature
 */
export type MemoryHoldCode =
  | 'conflict'
  | 'external'
  | 'unsupported'
  | 'review-waiting'
  | 'auto-apply-off'
  | 'user-scope-unquoted'
  | 'proposal';

export interface MemoryNeedsCheckRow {
  item: MemoryItem;
  reason: MemoryHoldCode;
  /** `style/global/*` — the class only a person may switch on (P3-M13c §3.3). */
  isGlobalStyle: boolean;
}

/** One line of "recently learned" (R29), with its undo. */
export interface MemoryRecentRow {
  /** What the undo action addresses: `cancel` for a receipt, `revertSupersession`
   *  for a replacement made outside the review (a confirmed reservation). */
  id: string;
  undo: 'cancel' | 'revertSupersession' | 'none';
  /** `archived` = memory-tiers R13's one line per day ("기억 N개를 보관했어요"). */
  kind: MemoryReceiptKind | 'superseded' | 'archived';
  /** For `archived`: how many that day. */
  count?: number;
  key: string;
  value: string;
  oldValue?: string;
  summary?: string;
  oldSummary?: string;
  at: number;
  /** One of the waiting proposals the migration put through review (R33). */
  migrated?: boolean;
}

export interface MemorySummaryResult {
  scopes: MemoryScopeSummary[];
  /** memory-auto-apply R29 group 1: what needs the user — open questions and the
   *  proposals waiting for a person. A row still inside its review is not here
   *  until its review is over a day late (R42). */
  needsCheck: {
    questions: MemoryQuestionView[];
    proposed: MemoryNeedsCheckRow[];
    /** memory-tiers R17: rows that met the anchoring rule while the anchored
     *  budget was full — shown as "고정 기억이 가득 찼어요". */
    anchorFull: MemoryItem[];
  };
  /** memory-tiers §6: the anchored rows of every reachable scope, oldest
   *  anchoring first — the top group of the memory screen. */
  anchored: MemoryItem[];
  /** memory-tiers R22: show "30일 뒤부터 오래 안 쓴 기억을 보관해요" once; the
   *  instant archiving begins. Absent = nothing to show. */
  tierGraceNotice?: { until: number };
  /** memory-auto-apply R29 group 2: what naby started using this week, and what
   *  the tidy pass did — each with its undo. */
  recentLearned: MemoryRecentRow[];
  /**
   * The newest few ORDINARY `proposed` rows across every reachable scope — the
   * ones the card offers inline confirm/delete for. Newest first.
   *
   * STYLE PROPOSALS ARE NOT IN HERE ANY MORE (settings-ia-reorg §3.3). They are
   * still shown, in their own group directly below, because they answer a
   * different question ("should naby write like this?" rather than "is this true
   * about me?") and because the global ones carry a rule no other proposal has.
   * Nothing was hidden by the split — the two lists together are what this one
   * list used to be.
   */
  recentProposed: MemoryItem[];
  /** The pending `style/*` proposals, newest first (§3.3 group b). */
  pendingStyleProposals: MemoryStyleProposal[];
  /** The newest replaced-memory notices (§3.3 group c). */
  recentSupersessions: MemorySupersessionNotice[];
  /**
   * WHAT THE NAV BADGE COUNTS: every decision waiting for this user — proposals
   * (ordinary and style) plus the replacement notices.
   *
   * COUNTS, NOT THE LENGTHS OF THE LISTS ABOVE. Those lists are capped so the
   * card stays a fixed size; a badge that showed "3" while thirty proposals
   * waited would be worse than no badge. One badge, one meaning (§3.3).
   */
  pendingCount: number;
  corroboration: Record<string, number>;
  /** `memory.autoApply` (R31). */
  autoApply: boolean;
  corroborationThreshold: number;
  /** When the reflection pass last read a finished conversation; absent before
   *  the first one. The summary line's "automatic learning is running" evidence. */
  lastReflectionAt?: number;
}

/** How many proposals the summary card shows inline (§4). Three, because the
 *  card's job is to say "there are decisions waiting" and offer the nearest ones
 *  — the rest belong in the browser, which is the whole point of splitting them. */
export const SUMMARY_PROPOSED_LIMIT = 3;

/** How many replaced-memory notices the inbox shows (settings-ia-reorg §3.3).
 *  Five rather than three: a notice is READ, not decided — it costs one line and
 *  the undo beside it is only reachable while the notice is on screen. */
export const SUMMARY_SUPERSESSION_LIMIT = 5;

/**
 * Counts per scope plus the newest proposals — everything the settings summary
 * card renders, in ONE request.
 *
 * WHY COUNTS AND NOT ROWS. The card exists because the old panel listed every
 * memory inline and therefore grew without bound inside Settings (§1). Answering
 * it with the rows again would rebuild exactly that; a count is O(1) to render
 * however large the memory gets.
 *
 * A scope with no reachable key (no open session, no project, no org id) is
 * simply OMITTED rather than reported as zero — "you have no project memory" and
 * "there is no project open" are different statements, and only one of them is
 * true here.
 *
 * IT NOW ALSO ANSWERS THE DECISIONS INBOX (settings-ia-reorg §3.3/§3.5): the
 * ordinary proposals, the style proposals, the replacement notices, and the one
 * number the nav badge shows. STILL ONE REQUEST — a second action for the badge
 * would mean a second polling path for a screen that already reloads this on
 * every memory action, and two answers to "is there anything waiting?".
 */
export function summarizeMemory(
  params: { sessionId?: string | null; cwd?: string | null },
  store: MemoryStore = getStore(),
  now: number = Date.now(),
): MemorySummaryResult {
  const staleBefore = staleReviewCutoff(now, MEMORY_DECAY_REVIEW_MS);
  const targets: { scope: MemoryScope; scopeKey: string }[] = [
    { scope: 'user', scopeKey: DEFAULT_USER_ID },
  ];
  if (params.sessionId) targets.push({ scope: 'session', scopeKey: params.sessionId });
  if (params.cwd) targets.push({ scope: 'project', scopeKey: params.cwd });

  const scopes: MemoryScopeSummary[] = [];
  const allProposed: MemoryItem[] = [];
  const proposals: MemoryItem[] = [];
  const styleProposals: MemoryItem[] = [];
  const supersessions: MemorySupersessionNotice[] = [];
  const anchoredRows: MemoryItem[] = [];
  const anchorFull: MemoryItem[] = [];
  for (const target of targets) {
    scopes.push({
      ...target,
      confirmed: store.countScopedMemory(target.scope, target.scopeKey, {
        status: 'confirmed',
        superseded: false,
      }),
      proposed: store.countScopedMemory(target.scope, target.scopeKey, {
        status: 'proposed',
        superseded: false,
      }),
      stale: store.countScopedMemory(target.scope, target.scopeKey, {
        staleBefore,
        staleWindowMs: MEMORY_DECAY_REVIEW_MS,
        superseded: false,
      }),
      replaced: store.countScopedMemory(target.scope, target.scopeKey, { superseded: true }),
      ...(['anchored', 'long', 'short'] as const).reduce(
        (acc, tier) => ({
          ...acc,
          [tier]: store.countScopedMemory(target.scope, target.scopeKey, {
            status: 'confirmed',
            superseded: false,
            tier,
          }),
        }),
        {} as Record<MemoryTier, number>,
      ),
      archived: store.countScopedMemory(target.scope, target.scopeKey, { archived: true }),
    });
    anchoredRows.push(
      ...store.getScopedMemory(target.scope, target.scopeKey, {
        status: 'confirmed',
        superseded: false,
        tier: 'anchored',
      }),
    );
    for (const item of store.getScopedMemory(target.scope, target.scopeKey, {
      status: 'confirmed',
      superseded: false,
    })) {
      if (item.anchorCandidate && item.tier !== 'anchored') anchorFull.push(item);
    }
    // The proposals themselves, capped per scope BEFORE the merge: the store
    // orders by createdAt asc, so the newest are at the END — hence the window is
    // taken from the tail rather than the head.
    //
    // THE SPLIT (settings-ia-reorg §3.3). Style proposals are separated here
    // rather than in the client, because the rule that makes them different —
    // `isGlobalStyleMemoryKey` — is the runtime's, and a second spelling of it in
    // a React component is how the badge and the auto-confirm gate come to
    // disagree about which rows a person must approve. The two windows are taken
    // independently so a burst of style proposals cannot push every ordinary one
    // off the card, and vice versa.
    const pending = store.getScopedMemory(target.scope, target.scopeKey, {
      status: 'proposed',
      superseded: false,
    });
    allProposed.push(...pending);
    proposals.push(...pending.filter((item) => !isStyleMemoryKey(item.key)).slice(-SUMMARY_PROPOSED_LIMIT));
    styleProposals.push(
      ...pending.filter((item) => isStyleMemoryKey(item.key)).slice(-SUMMARY_PROPOSED_LIMIT),
    );

    // THE REPLACEMENT NOTICES. `superseded: true` is the store's own filter, so
    // no row is read twice and nothing is scanned client-side; `confirmed` is
    // part of the question rather than a nicety — a replaced PROPOSAL was never a
    // belief naby held, so announcing its retirement would be a notice about
    // nothing.
    const replaced = store.getScopedMemory(target.scope, target.scopeKey, {
      status: 'confirmed',
      superseded: true,
    });
    for (const item of replaced) {
      // The replacement's own words. Resolved server-side for the same reason
      // the browser's chain is: it may live in another scope entirely.
      const replacement = item.supersededBy ? store.getMemoryById(item.supersededBy) : undefined;
      supersessions.push({
        oldId: item.id,
        oldKey: item.key,
        oldValue: item.value,
        newKey: replacement?.key ?? '',
        newValue: replacement?.value ?? '',
        // A pre-M13 row could carry the stamp without the timestamp; `updatedAt`
        // is the honest fallback rather than 0, which would sort it to the end of
        // time and hide it forever.
        at: item.supersededAt ?? item.updatedAt,
      });
    }
  }

  const recentProposed = proposals
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SUMMARY_PROPOSED_LIMIT);
  const pendingStyleProposals = styleProposals
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SUMMARY_PROPOSED_LIMIT)
    .map((item) => ({ item, isGlobal: isGlobalStyleMemoryKey(item.key) }));
  const recentSupersessions = supersessions
    .sort((a, b) => b.at - a.at)
    .slice(0, SUMMARY_SUPERSESSION_LIMIT);

  // -- memory-auto-apply R29: the two groups --------------------------------
  const autoApply = readAutoApplySetting(store);
  const reviewStore = reviewStoreOf(store);
  let questions: MemoryQuestionView[] = [];
  try {
    if (reviewStore) {
      settleOpenMemoryQuestions(reviewStore);
      questions = openMemoryQuestions(reviewStore);
    }
  } catch {
    questions = [];
  }
  const questioned = new Set<string>();
  for (const q of questions) {
    questioned.add(q.a.id);
    if (q.b.id) questioned.add(q.b.id);
  }
  // A row inside its review is naby's business for now; one whose review is a
  // day late is the user's (R42). A row an open question already shows is not
  // listed twice.
  const needsProposed: MemoryNeedsCheckRow[] = allProposed
    .filter((item) => !questioned.has(item.id))
    .filter((item) => item.reviewState !== 'pending' || now - item.createdAt > PENDING_REVIEW_STALE_MS)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((item) => ({
      item,
      reason: holdReasonOf(item, autoApply, now),
      isGlobalStyle: isGlobalStyleMemoryKey(item.key),
    }));

  const summaryFields = (newId: string | undefined, oldId: string | undefined) => {
    const summary = newId ? store.getMemoryById(newId)?.summary : undefined;
    const oldSummary = oldId ? store.getMemoryById(oldId)?.summary : undefined;
    return { ...(summary ? { summary } : {}), ...(oldSummary ? { oldSummary } : {}) };
  };
  const recent: MemoryRecentRow[] = [];
  const covered = new Set<string>();
  if (reviewStore) {
    for (const r of recentLearned(reviewStore, now)) {
      if (r.otherId) covered.add(r.otherId);
      recent.push({
        id: r.id,
        undo: 'cancel',
        kind: r.kind,
        key: r.key,
        value: r.value,
        ...(r.oldValue !== undefined ? { oldValue: r.oldValue } : {}),
        ...summaryFields(r.memoryId, r.otherId),
        at: r.at,
        ...(r.migrated ? { migrated: true } : {}),
      });
    }
  }
  // A replacement made outside the review (a person confirming a reservation)
  // is still something naby changed this week, and still undoable.
  for (const n of supersessions) {
    if (covered.has(n.oldId) || now - n.at > RECENT_LEARNED_MS) continue;
    recent.push({
      id: n.oldId,
      undo: 'revertSupersession',
      kind: 'superseded',
      key: n.newKey,
      value: n.newValue,
      oldValue: n.oldValue,
      ...summaryFields(store.getMemoryById(n.oldId)?.supersededBy, n.oldId),
      at: n.at,
    });
  }
  // memory-tiers R13: archival is quiet — one line per day, a count, no undo
  // here (the browser's "보관됨" filter restores).
  try {
    for (const entry of readArchiveLog(store)) {
      if (now - entry.at > RECENT_LEARNED_MS) continue;
      recent.push({
        id: `archive:${entry.day}`,
        undo: 'none',
        kind: 'archived',
        key: '',
        value: '',
        count: entry.count,
        at: entry.at,
      });
    }
  } catch {
    /* no log yet */
  }
  recent.sort((a, b) => b.at - a.at);

  // The badge's number (R32): what needs the USER, uncapped. Since
  // memory-auto-apply a replacement is a record, not a decision, so it no longer
  // counts — "recently learned" shows it with its undo.
  const pendingCount = questions.length + needsProposed.length + anchorFull.length;
  let tierGraceNotice: { until: number } | undefined;
  try {
    const until = readTierGraceUntil(store);
    if (until !== undefined && shouldShowTierGraceNotice(store, now)) tierGraceNotice = { until };
  } catch {
    tierGraceNotice = undefined;
  }

  // Best-effort, like every other read the learning block makes: a store that
  // cannot answer "when did reflection last run" must not cost the user their
  // proposal queue.
  let lastReflectionAt: number | undefined;
  try {
    lastReflectionAt = store.getLatestReflectionAt();
  } catch {
    /* never reflected, or unreadable — both render as "not yet" */
  }

  return {
    scopes,
    needsCheck: { questions, proposed: needsProposed, anchorFull },
    anchored: anchoredRows.sort((a, b) => (a.tierSince ?? a.createdAt) - (b.tierSince ?? b.createdAt)),
    ...(tierGraceNotice ? { tierGraceNotice } : {}),
    recentLearned: recent,
    recentProposed,
    pendingStyleProposals,
    recentSupersessions,
    pendingCount,
    corroboration: store.getMemoryCorroboration([
      ...recentProposed.map((item) => item.id),
      ...pendingStyleProposals.map(({ item }) => item.id),
    ]),
    autoApply,
    corroborationThreshold: CORROBORATION_THRESHOLD,
    ...(typeof lastReflectionAt === 'number' ? { lastReflectionAt } : {}),
  };
}

/** See `MemoryHoldCode`. Pure. */
export function holdReasonOf(item: MemoryItem, autoApply: boolean, now: number): MemoryHoldCode {
  if (item.reviewState === 'pending') return now - item.createdAt > PENDING_REVIEW_STALE_MS ? 'review-waiting' : 'proposal';
  if (item.provenance.source === 'external') return 'external';
  if (item.reviewedAt !== undefined) return 'unsupported';
  if (!autoApply) return 'auto-apply-off';
  if (item.scope === 'user' && !item.provenance.evidenceQuote && item.provenance.basisKind !== undefined) {
    return 'user-scope-unquoted';
  }
  return 'proposal';
}

// ---------------------------------------------------------------------------
// POST — the mutations (confirm one, delete one, delete a whole source).
// ---------------------------------------------------------------------------

export type MemoryAction =
  | { action: 'confirm'; id: string }
  | { action: 'delete'; id: string }
  // Provenance-addressed bulk delete (§6 poisoning rollback). Supply `source`
  // ("all external-origin memory"), `sessionId` ("everything this session
  // taught", across every trust tier), or both ("this session's external
  // memory"). At least one selector is required.
  | { action: 'deleteBySource'; source?: TrustTier; sessionId?: string }
  // memory-auto-apply R8/R31 — "use what naby learns right away". On by
  // default; off puts every write back on the confirm button. (It replaces the
  // P3-M8b corroboration opt-in, `autoConfirm.*`, which is gone.)
  | { action: 'autoApply.get' }
  | { action: 'autoApply.set'; enabled: boolean }
  // memory-auto-apply R10 — what each memory a `naby_remember` call wrote has
  // become (the chat chip), and its undo.
  | { action: 'reviewStatus'; ids: string[] }
  | { action: 'cancel'; id: string }
  // memory-auto-apply R13 — the memories one answer used, by id.
  | { action: 'byIds'; ids: string[] }
  // memory-auto-apply §5 — the question popup.
  | { action: 'questions.list'; sessionId?: string }
  | { action: 'questions.answer'; id: string; answer: 'a' | 'b' | 'both' | 'later' }
  | { action: 'questions.collapsed'; id: string }
  | { action: 'questions.autoShown' }
  // -- P3-M10 (memory-hygiene §3) — the sovereignty actions -----------------
  // EDIT one row's value. Promotes it to the `user` trust tier and resets its
  // corroboration when the claim actually changed; the store owns both rules.
  | { action: 'edit'; id: string; value: string }
  // "KEEP THIS" from the stale-review filter (§2.2). Stamps access, which is the
  // same thing the injection step does when it selects a row — a person saying
  // "still relevant" is at least as good a signal as a retrieval saying it.
  | { action: 'keepAlive'; id: string }
  // -- P3-M13a (§3.1) — UNDO a supersession -------------------------------
  // The sovereignty half of automatic replacement, and the reason replacement is
  // allowed to be automatic at all: the machine decided which of two beliefs is
  // current, and the person whose beliefs they are can say otherwise. The
  // replaced row was never deleted, so this is a stamp being cleared.
  | { action: 'revertSupersession'; id: string }
  // -- memory-worker §2 — what the memory process is doing ------------------
  // Counts, kinds, codes and the backend label; never a memory's text. Polled
  // every few seconds while the settings row is open.
  | { action: 'work.status' }
  // -- memory-tiers §6 — the anchored group, the pin button, "보관됨" -------
  // R5/R20: a person pins or unpins. Pinning respects the anchored budget
  // (R16/R17) and fails with `anchored-full` when there is no room.
  | { action: 'pin'; id: string }
  | { action: 'unpin'; id: string }
  // R11: bring an archived memory back (long-term, clock restarted).
  | { action: 'restore'; id: string }
  // R6: the chat chip's undo of an anchoring.
  | { action: 'unanchorChip'; id: string }
  // R19: the chat chip's "새 내용으로 바꾸기".
  | { action: 'replaceAnchored'; id: string }
  // R22: the one-time grace notice was seen.
  | { action: 'tiers.noticeShown' };

export type MemoryActionResult =
  | {
      ok: true;
      autoApply?: boolean;
      item?: MemoryItem;
      items?: MemoryItem[];
      statuses?: MemoryReviewStatus[];
      questions?: MemoryQuestionView[];
      /** When the popup last raised itself (R27). */
      lastAutoShownAt?: number;
      /** The popup must not raise itself for this session (R27: temporary or
       *  fast-growth session). */
      suppressed?: boolean;
      /** memory-worker §2: the memory process's status. */
      work?: MemoryWorkStatus;
    }
  | { ok: false; error: string };

/** Ids off the wire: strings only, deduplicated, capped. */
function readIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && x.length > 0))].slice(0, 50);
}

export function runMemoryAction(
  body: MemoryAction,
  store: MemoryStore = getStore(),
): MemoryActionResult {
  switch (body.action) {
    case 'confirm': {
      // The ONLY path an external-origin proposed row becomes confirmed (§4
      // invariant 1). No-op in the store if already confirmed / absent.
      if (typeof body.id !== 'string' || !body.id) {
        return { ok: false, error: 'id is required' };
      }
      store.confirmMemory(body.id);
      // P3-M13a §3.1: THIS is the moment a reservation may act. Until the click
      // above, a proposal that contradicted an existing memory had changed
      // nothing — the old fact kept living and kept injecting. Confirming is the
      // user agreeing to the new one, so now (and only now) the old row is
      // stamped. It is not deleted, and the browser offers the undo.
      activateSupersession(store, body.id);
      return { ok: true };
    }

    case 'delete': {
      if (typeof body.id !== 'string' || !body.id) {
        return { ok: false, error: 'id is required' };
      }
      store.deleteMemory({ id: body.id });
      return { ok: true };
    }

    case 'deleteBySource': {
      // The POISONING ROLLBACK (§6). Every store selector is (source [+ session]),
      // so this maps the three UI intents onto it:
      //   source only            → "all external-origin memory"
      //   source + sessionId      → "this session's external-origin memory"
      //   sessionId only          → "everything this session taught", which spans
      //                             all three trust tiers, so we fan the delete
      //                             across each tier for that session.
      const hasSource = body.source !== undefined;
      const sessionId =
        typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : undefined;

      if (hasSource) {
        if (!isTrustTier(body.source)) {
          return { ok: false, error: `source must be one of ${TRUST_TIERS.join(', ')}` };
        }
        store.deleteMemory(sessionId ? { source: body.source, sessionId } : { source: body.source });
        return { ok: true };
      }

      if (sessionId) {
        for (const tier of TRUST_TIERS) store.deleteMemory({ source: tier, sessionId });
        return { ok: true };
      }

      return { ok: false, error: 'deleteBySource requires source and/or sessionId' };
    }

    case 'autoApply.get':
      return { ok: true, autoApply: readAutoApplySetting(store) };

    case 'autoApply.set': {
      // Strictly boolean: a string-ish `enabled` must not flip a switch about
      // how freely naby acts on what it learned.
      if (typeof body.enabled !== 'boolean') {
        return { ok: false, error: 'enabled must be a boolean' };
      }
      writeAutoApplySetting(store, body.enabled);
      return { ok: true, autoApply: body.enabled };
    }

    case 'reviewStatus': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      return { ok: true, statuses: memoryReviewStatus(review, readIds(body.ids)) };
    }

    case 'cancel': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      // Reported, not swallowed: the user asked to take something back, and a
      // silent no-op would look like it worked.
      if (!cancelLearnedMemory(review, body.id)) return { ok: false, error: 'nothing to undo' };
      return { ok: true };
    }

    case 'byIds': {
      const items: MemoryItem[] = [];
      for (const id of readIds(body.ids)) {
        const item = store.getMemoryById(id);
        if (item) items.push(item);
      }
      return { ok: true, items };
    }

    case 'questions.list': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: true, questions: [] };
      // R27: never raised on its own over a temporary or fast-growth session.
      let suppressed = false;
      if (typeof body.sessionId === 'string' && body.sessionId) {
        try {
          const session = (store as unknown as { getSession?(id: string): { noLearn?: boolean; fastGrowth?: boolean } | undefined })
            .getSession?.(body.sessionId);
          suppressed = session?.noLearn === true || session?.fastGrowth === true;
        } catch {
          suppressed = false;
        }
      }
      const lastAutoShownAt = readLastAutoShownAt(store);
      settleOpenMemoryQuestions(review);
      return {
        ok: true,
        questions: openMemoryQuestions(review),
        ...(lastAutoShownAt !== undefined ? { lastAutoShownAt } : {}),
        suppressed,
      };
    }

    case 'questions.answer': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const res = answerMemoryQuestion(review, body.id, body.answer);
      return res.ok ? { ok: true, questions: openMemoryQuestions(review) } : res;
    }

    case 'questions.collapsed': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      noteQuestionCollapsed(review, body.id);
      return { ok: true };
    }

    case 'questions.autoShown':
      noteQuestionAutoShown(store as unknown as Pick<Store, 'getSetting' | 'setSetting'>);
      return { ok: true };

    case 'edit': {
      if (typeof body.id !== 'string' || !body.id) {
        return { ok: false, error: 'id is required' };
      }
      // A BLANK VALUE IS REFUSED, not stored. An empty memory is not an edit, it
      // is a delete performed by accident — and the row would still be injected,
      // spending budget on a line that says nothing. Delete is right there.
      if (typeof body.value !== 'string' || body.value.trim().length === 0) {
        return { ok: false, error: 'value must be a non-empty string' };
      }
      const item = store.updateMemoryValue(body.id, body.value.trim());
      if (!item) return { ok: false, error: 'no such memory' };
      return { ok: true, item };
    }

    case 'keepAlive': {
      if (typeof body.id !== 'string' || !body.id) {
        return { ok: false, error: 'id is required' };
      }
      // Deliberately NOT reported as missing when the id is unknown: the store
      // matches no row and the outcome the caller wanted ("this is not stale
      // any more") is true either way, since a row that no longer exists cannot
      // be in the queue.
      store.markMemoriesInjected([body.id]);
      return { ok: true };
    }

    case 'revertSupersession': {
      if (typeof body.id !== 'string' || !body.id) {
        return { ok: false, error: 'id is required' };
      }
      // A row that was not superseded reports the failure rather than pretending
      // — unlike `keepAlive`, the outcome here is NOT already true: the user
      // asked to bring a memory back, and silence would look like it worked.
      if (!store.revertSupersession(body.id)) {
        return { ok: false, error: 'that memory is not superseded' };
      }
      return { ok: true, item: store.getMemoryById(body.id) };
    }

    case 'pin': {
      const tiers = tierStoreOf(store);
      if (!tiers) return { ok: false, error: 'memory tiers are unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      const r = anchorMemory(tiers, body.id, 'user');
      if (r === 'full') return { ok: false, error: 'anchored-full' };
      if (r === 'missing' || r === 'refused') return { ok: false, error: 'that memory cannot be pinned' };
      return { ok: true, item: store.getMemoryById(body.id) };
    }

    case 'unpin': {
      const tiers = tierStoreOf(store);
      if (!tiers) return { ok: false, error: 'memory tiers are unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      if (!unanchorMemory(tiers, body.id)) return { ok: false, error: 'that memory is not pinned' };
      return { ok: true, item: store.getMemoryById(body.id) };
    }

    case 'restore': {
      const restorer = store as Partial<Pick<Store, 'restoreMemory'>>;
      if (typeof restorer.restoreMemory !== 'function') return { ok: false, error: 'memory tiers are unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      if (!restorer.restoreMemory(body.id)) return { ok: false, error: 'that memory is not archived' };
      return { ok: true, item: store.getMemoryById(body.id) };
    }

    case 'unanchorChip': {
      const review = reviewStoreOf(store);
      if (!review || !tierStoreOf(store)) return { ok: false, error: 'memory review is unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      if (!undoMemoryAnchor(review, body.id)) return { ok: false, error: 'nothing to undo' };
      return { ok: true };
    }

    case 'replaceAnchored': {
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      if (typeof body.id !== 'string' || !body.id) return { ok: false, error: 'id is required' };
      if (!replaceAnchoredMemory(review, body.id)) return { ok: false, error: 'nothing to replace' };
      return { ok: true };
    }

    case 'tiers.noticeShown':
      markTierGraceNoticeShown(store, Date.now());
      return { ok: true };

    case 'work.status': {
      // The full store is what the memory work runs on when it has to run here
      // (the fallback); a narrow test fake has none of it.
      const review = reviewStoreOf(store);
      if (!review) return { ok: false, error: 'memory review is unavailable' };
      return { ok: true, work: memoryWork().status(review as unknown as MemoryWorkStore) };
    }

    default:
      return { ok: false, error: 'unknown action' };
  }
}

// ---------------------------------------------------------------------------
// Next.js mount points.
// ---------------------------------------------------------------------------

export const GET = handler((request) =>
  Effect.gen(function* () {
    const params = new URL(request.url).searchParams;
    // `?view=summary` answers the settings CARD (counts + the newest proposals)
    // rather than a page of rows. One route, because both reads are "memory, as
    // this client needs it" and a second endpoint would duplicate the scope-key
    // resolution that is the fiddly half of either.
    if (params.get('view') === 'summary') {
      const summary = yield* Effect.sync(() =>
        summarizeMemory({
          sessionId: params.get('sessionId'),
          cwd: params.get('cwd'),
        }),
      );
      return ok(summary);
    }
    const result = yield* Effect.sync(() =>
      listScopedMemory({
        scope: params.get('scope'),
        scopeKey: params.get('scopeKey'),
        status: params.get('status'),
        type: params.get('type'),
        search: params.get('search'),
        keyPrefix: params.get('keyPrefix'),
        stale: params.get('stale'),
        superseded: params.get('superseded'),
        tier: params.get('tier'),
        archived: params.get('archived'),
        limit: parseCount(params.get('limit')),
        offset: parseCount(params.get('offset')),
      }),
    );
    if (!result.ok) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return ok(result.data);
  }),
);

export const POST = handler((request) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(request)) as MemoryAction | MemoryPagesAction | AsideAction;
    // Every write through this route is the person's own act (memory-pages
    // §8.1): the revisions it causes are labelled `user`.
    // memory-pages §9a: semantic search status and switch — async.
    if (isEmbeddingsAction((body as { action?: unknown }).action)) {
      const r = yield* Effect.promise(() => runEmbeddingsAction(body as unknown as EmbeddingsAction, getStore()));
      if (!r.ok) {
        return new Response(JSON.stringify({ error: r.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return ok(r);
    }
    // memory-pages §12a: the Aside import may call the Aside CLI — async.
    if (isAsideAction((body as { action?: unknown }).action)) {
      const r = yield* Effect.promise(() => runAsideAction(body as unknown as AsideAction, getStore()));
      if (!r.ok) {
        return new Response(JSON.stringify({ error: r.error }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return ok(r);
    }
    // The app language, for the default filing rules (memory-pages R30).
    const language = yield* Effect.promise(() => readAppLanguage(getStore()));
    const result = yield* Effect.sync(() => {
      const store = getStore();
      const run = () =>
        isMemoryPagesAction((body as { action?: unknown }).action)
          ? runMemoryPagesAction(body as MemoryPagesAction, store, language)
          : runMemoryAction(body as MemoryAction, store);
      return typeof store.runAsMemoryActor === 'function' ? store.runAsMemoryActor({ actor: 'user' }, run) : run();
    });
    if (!result.ok) {
      return new Response(JSON.stringify({ error: result.error }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return ok(result);
  }),
);
