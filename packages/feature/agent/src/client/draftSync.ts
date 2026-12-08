// packages/feature/agent/src/client/draftSync.ts
//
// THE RULES FOR A COMPOSER DRAFT SHARED ACROSS SCREENS (device-handoff R12–R17).
//
// The server keeps one draft per session (text + attached file paths). Every
// screen that has the session open keeps its own composer, and these pure
// functions decide when the two meet:
//
//   * opening a session fills the composer from the server only when it is
//     empty (R14);
//   * a `session-draft-changed` push from ANOTHER screen is taken when the
//     composer is empty or has not been edited since the last sync; a local edit
//     is kept, and the next save makes the last writer win (R15). A push from
//     this screen is ignored;
//   * a draft is "empty" — and its row deleted — when the text is whitespace and
//     there are no files (R12). Images never enter a draft (R16).
//
// The hook (`useSessionDraft`) does the IO; everything it decides is here, so
// the decisions are a unit test away from proof.

import type { ComposerFile } from './composerAttachments';
import { composerFileFrom } from './composerAttachments';

/** What a draft holds, as both the composer and the server see it. */
export type DraftSnapshot = { text: string; files: readonly string[] };

export const EMPTY_DRAFT: DraftSnapshot = Object.freeze({ text: '', files: Object.freeze([]) as readonly string[] });

export function isEmptySnapshot(d: DraftSnapshot): boolean {
  return d.text.trim() === '' && d.files.length === 0;
}

/** Same content. Two empty drafts are the same even if one is whitespace. */
export function sameSnapshot(a: DraftSnapshot, b: DraftSnapshot): boolean {
  if (isEmptySnapshot(a) && isEmptySnapshot(b)) return true;
  return a.text === b.text && a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i]);
}

/** Whether a save is owed: the composer differs from what the server last held. */
export function needsSave(local: DraftSnapshot, lastSynced: DraftSnapshot | null): boolean {
  return !sameSnapshot(local, lastSynced ?? EMPTY_DRAFT);
}

/**
 * R14 — on opening a session, fill the composer from the server's draft only
 * when the composer is empty. Returns the snapshot to apply, or null to keep
 * what is there.
 */
export function draftToFillOnOpen(local: DraftSnapshot, server: DraftSnapshot | null): DraftSnapshot | null {
  if (!server || isEmptySnapshot(server)) return null;
  return isEmptySnapshot(local) ? server : null;
}

export type DraftChangedEvent = { sessionId: string; updatedAt: number; screen: string };

/**
 * R15 — what to do with a `session-draft-changed` push.
 *   `ignore`: another session, this screen's own write, or a local edit that
 *             must not be overwritten;
 *   `fetch`:  read the new draft and (re-checking with `shouldApplyFetched`) fill.
 */
export function decideOnDraftChanged(args: {
  event: DraftChangedEvent;
  sessionId: string | null | undefined;
  ownScreen: string;
  local: DraftSnapshot;
  lastSynced: DraftSnapshot | null;
}): 'ignore' | 'fetch' {
  const { event, sessionId, ownScreen, local, lastSynced } = args;
  if (!sessionId || event.sessionId !== sessionId) return 'ignore';
  if (event.screen === ownScreen) return 'ignore';
  if (isEmptySnapshot(local)) return 'fetch';
  if (lastSynced && sameSnapshot(local, lastSynced)) return 'fetch';
  return 'ignore';
}

/** After the fetch: the composer may have been edited while it was in flight. */
export function shouldApplyFetched(local: DraftSnapshot, lastSynced: DraftSnapshot | null): boolean {
  return isEmptySnapshot(local) || (lastSynced !== null && sameSnapshot(local, lastSynced));
}

/** Read a `/ws/global-state` message as a draft push, or null. */
export function parseDraftChanged(msg: unknown): DraftChangedEvent | null {
  if (!msg || typeof msg !== 'object') return null;
  const m = msg as Record<string, unknown>;
  if (m.type !== 'session-draft-changed') return null;
  if (typeof m.sessionId !== 'string' || !m.sessionId) return null;
  return {
    sessionId: m.sessionId,
    updatedAt: typeof m.updatedAt === 'number' ? m.updatedAt : 0,
    screen: typeof m.screen === 'string' ? m.screen : 'app',
  };
}

// -- file chips <-> stored paths (R16) ----------------------------------------
//
// The server stores plain path strings. A folder chip is written with a
// trailing `/` so it comes back as a folder chip; size and mtime are not kept
// (they are notes for the model, re-read when the file is attached again).

export function draftFilesFrom(files: readonly ComposerFile[]): string[] {
  return files.map((f) => (f.folder && !f.path.endsWith('/') ? `${f.path}/` : f.path));
}

export function composerFilesFromDraft(paths: readonly string[]): ComposerFile[] {
  const out: ComposerFile[] = [];
  for (const raw of paths) {
    const folder = raw.length > 1 && raw.endsWith('/');
    const path = folder ? raw.slice(0, -1) : raw;
    if (!path || out.some((f) => f.path === path)) continue;
    out.push(composerFileFrom(path, { folder }));
  }
  return out;
}
