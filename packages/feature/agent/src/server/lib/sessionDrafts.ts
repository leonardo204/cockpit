// packages/feature/agent/src/server/lib/sessionDrafts.ts
//
// COMPOSER DRAFTS SHARED ACROSS SCREENS — the shell half of DH-3
// (specs/device-handoff.md R11, R12, R13, R15, R16, R18).
//
// The runtime owns the `session_drafts` table (one row per session). This module
// owns what the `/api/naby` actions need around it:
//
//   * request validation — a session id, the text, the attached file PATHS
//     (R16: images never reach the server as draft), and the writer's screen key
//     (falls back to `app` when missing or malformed, like the header rule R2);
//   * the `session-draft-changed` push on `/ws/global-state` (R15). It carries
//     the session id, the time and the writer's screen key — NEVER the text
//     (R15) — so a screen that has the session open can decide whether to fetch.
//
// Nothing here logs: the draft text must never reach the activity log (R18).
// Pure apart from the narrow store slice and the announce hook it is handed.

import { isScreenKey, APP_SCREEN_KEY } from '@cockpit/shared-utils';
import type { SessionDraft, Store } from '../../../../../../../dist/naby-runtime.mjs';

/** Caps so a runaway client cannot write an unbounded row. Generous: a draft is
 *  something a person typed. */
export const DRAFT_TEXT_MAX_CHARS = 200_000;
export const DRAFT_FILES_MAX = 100;

/** The draft as the actions answer with it (no session id: the caller knows it). */
export type SessionDraftView = {
  text: string;
  files: string[];
  updatedAt: number;
  screen: string;
};

/** The push every `/ws/global-state` viewer receives when a draft changes. */
export type SessionDraftChangedMessage = {
  type: 'session-draft-changed';
  sessionId: string;
  updatedAt: number;
  screen: string;
};

export type DraftStore = Pick<
  Store,
  'getSession' | 'getSessionDraft' | 'putSessionDraft' | 'deleteSessionDraft'
>;

export type DraftAnnounce = (msg: SessionDraftChangedMessage) => void;

export type SessionDraftActionBody =
  | { action: 'session.draft.get'; sessionId: string }
  | { action: 'session.draft.set'; sessionId: string; text: string; files?: string[]; screen?: string }
  | { action: 'session.draft.clear'; sessionId: string; screen?: string };

export type SessionDraftActionResult =
  | { ok: true; draft: SessionDraftView | null }
  | { ok: false; error: string };

export function toDraftView(d: SessionDraft | undefined): SessionDraftView | null {
  return d ? { text: d.text, files: [...d.files], updatedAt: d.updatedAt, screen: d.screen } : null;
}

/** The writer's screen key; anything missing or malformed is `app` (R2). */
export function draftScreenOf(value: unknown): string {
  return isScreenKey(value) ? value : APP_SCREEN_KEY;
}

/**
 * Tell every /ws/global-state viewer that a session's draft changed (R15). The
 * client set is the one `src/lib/globalStateBroadcast.ts` pins on `globalThis`;
 * this package cannot import that module, so it reads the same pin (the same
 * route `announceProjectSessionsChanged` takes).
 */
export function broadcastSessionDraftChanged(msg: SessionDraftChangedMessage): void {
  const clients = (globalThis as unknown as {
    __cockpitGlobalStateClients?: Set<{ readyState: number; send(data: string): void }>;
  }).__cockpitGlobalStateClients;
  if (!clients) return;
  const data = JSON.stringify(msg);
  for (const ws of clients) {
    // 1 = WebSocket.OPEN.
    if (ws.readyState !== 1) continue;
    try {
      ws.send(data);
    } catch {
      // One dead viewer must not stop the others.
    }
  }
}

/**
 * Run one `session.draft.*` action. A session the store does not know answers
 * `draft: null` and writes nothing — a chat that has not minted its session yet
 * keeps no draft (R11), and an unknown id must not leave an orphan row.
 */
export function runSessionDraftAction(
  store: DraftStore,
  body: SessionDraftActionBody,
  announce: DraftAnnounce = broadcastSessionDraftChanged,
  now: () => number = Date.now,
): SessionDraftActionResult {
  if (typeof body.sessionId !== 'string' || !body.sessionId) {
    return { ok: false, error: 'sessionId is required' };
  }
  const sessionId = body.sessionId;

  if (body.action === 'session.draft.get') {
    return { ok: true, draft: toDraftView(store.getSessionDraft(sessionId)) };
  }

  if (!store.getSession(sessionId)) return { ok: true, draft: null };
  const screen = draftScreenOf(body.screen);

  if (body.action === 'session.draft.clear') {
    // R13: after a send or an enqueue. Only a real change is announced.
    if (!store.getSessionDraft(sessionId)) return { ok: true, draft: null };
    store.deleteSessionDraft(sessionId);
    announce({ type: 'session-draft-changed', sessionId, updatedAt: now(), screen });
    return { ok: true, draft: null };
  }

  // session.draft.set
  if (typeof body.text !== 'string') return { ok: false, error: 'text must be a string' };
  if (body.text.length > DRAFT_TEXT_MAX_CHARS) {
    return { ok: false, error: `text exceeds ${DRAFT_TEXT_MAX_CHARS} characters` };
  }
  const rawFiles = body.files === undefined ? [] : body.files;
  if (!Array.isArray(rawFiles) || rawFiles.some((f) => typeof f !== 'string' || f === '')) {
    return { ok: false, error: 'files must be an array of non-empty strings' };
  }
  if (rawFiles.length > DRAFT_FILES_MAX) {
    return { ok: false, error: `at most ${DRAFT_FILES_MAX} files` };
  }
  const files = [...new Set(rawFiles)];

  const before = store.getSessionDraft(sessionId);
  // An identical write is not a change: no row churn, no push to other screens.
  if (before && before.text === body.text && sameList(before.files, files)) {
    return { ok: true, draft: toDraftView(before) };
  }
  // Empty text and no files deletes the row (R12) — the store decides that.
  const saved = store.putSessionDraft(sessionId, { text: body.text, files, screen });
  if (!saved && !before) return { ok: true, draft: null };
  announce({
    type: 'session-draft-changed',
    sessionId,
    updatedAt: saved?.updatedAt ?? now(),
    screen,
  });
  return { ok: true, draft: toDraftView(saved) };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
