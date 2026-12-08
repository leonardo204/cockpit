// packages/feature/agent/src/client/draftSyncController.ts
//
// THE COMPOSER <-> SERVER DRAFT LOOP, WITHOUT REACT (device-handoff R11–R17).
//
// `useSessionDraft` owns one of these per composer and feeds it: the composer's
// current content (`setLocal`), the session it writes into (`openSession`), the
// `/ws/global-state` pushes (`onPush`), page-leave (`flush(true)`) and a send
// (`markSent`). The IO and the clock are injected, so the whole behaviour —
// 1s debounce, flush on switch, fill-on-open, the R15 receive rule — is tested
// with fake timers and no DOM (draftSyncController.test.ts).
//
// The rules themselves are the pure functions in draftSync.ts.

import {
  EMPTY_DRAFT,
  decideOnDraftChanged,
  draftToFillOnOpen,
  isEmptySnapshot,
  needsSave,
  parseDraftChanged,
  shouldApplyFetched,
  type DraftSnapshot,
} from './draftSync';

export const DRAFT_SAVE_DELAY_MS = 1000;

/** `ok: false` = the read failed (the server's draft is unknown). */
export type DraftLoadResult = { ok: true; draft: DraftSnapshot | null } | { ok: false };

export type DraftIO = {
  load: (sessionId: string) => Promise<DraftLoadResult>;
  save: (sessionId: string, draft: DraftSnapshot, keepalive: boolean) => void;
  clear: (sessionId: string) => void;
  /** Put a draft into the composer. */
  apply: (draft: DraftSnapshot) => void;
  ownScreen: () => string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

export type DraftController = {
  setLocal: (local: DraftSnapshot) => void;
  openSession: (sessionId: string | null | undefined) => void;
  onPush: (msg: unknown) => void;
  flush: (keepalive: boolean) => void;
  markSent: (remaining?: DraftSnapshot) => void;
  /** Flush and stop (the composer unmounts — a tab closed). */
  dispose: () => void;
};

export function createDraftController(io: DraftIO): DraftController {
  const setTimer = io.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = io.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

  let local: DraftSnapshot = EMPTY_DRAFT;
  let session: string | null = null;
  /** The session whose server draft has been read; nothing is saved before. */
  let loaded: string | null = null;
  /** What the server holds for `session`, as far as this screen knows. */
  let lastSynced: DraftSnapshot | null = null;
  let timer: unknown = undefined;
  let disposed = false;

  const cancelTimer = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const flush = (keepalive: boolean) => {
    cancelTimer();
    if (!session || loaded !== session) return;
    if (!needsSave(local, lastSynced)) return;
    lastSynced = local;
    io.save(session, local, keepalive);
  };

  const schedule = () => {
    cancelTimer();
    if (disposed || !session || loaded !== session) return;
    if (!needsSave(local, lastSynced)) return;
    timer = setTimer(() => {
      timer = undefined;
      flush(false);
    }, DRAFT_SAVE_DELAY_MS);
  };

  return {
    setLocal(next) {
      local = next;
      schedule();
    },

    openSession(next) {
      const sid = next || null;
      if (sid === session) return;
      // Leaving a session: its pending edit is saved now (R12).
      flush(false);
      session = sid;
      loaded = null;
      lastSynced = null;
      if (!sid || disposed) return;
      void io.load(sid).then((res) => {
        if (disposed || session !== sid) return;
        const server = res.ok ? res.draft : null;
        const fill = res.ok ? draftToFillOnOpen(local, server) : null;
        if (fill) {
          lastSynced = fill;
          io.apply(fill);
        } else if (!res.ok) {
          // Unknown server state: treat what is on screen as synced, so only a
          // real edit is written.
          lastSynced = local;
        } else {
          // An empty composer and the server agree; a composer that already
          // holds text keeps it (R14) and is written only once edited.
          lastSynced = isEmptySnapshot(local) ? (server ?? EMPTY_DRAFT) : local;
        }
        loaded = sid;
        schedule();
      });
    },

    onPush(msg) {
      const event = parseDraftChanged(msg);
      if (!event || disposed) return;
      const sid = session;
      if (!sid || loaded !== sid) return;
      const decision = decideOnDraftChanged({
        event,
        sessionId: sid,
        ownScreen: io.ownScreen(),
        local,
        lastSynced,
      });
      if (decision !== 'fetch') return;
      void io.load(sid).then((res) => {
        if (disposed || !res.ok || session !== sid) return;
        if (!shouldApplyFetched(local, lastSynced)) return;
        const next = res.draft ?? EMPTY_DRAFT;
        cancelTimer();
        lastSynced = next;
        io.apply(next);
      });
    },

    flush,

    markSent(remaining) {
      cancelTimer();
      const next = remaining && !isEmptySnapshot(remaining) ? remaining : EMPTY_DRAFT;
      lastSynced = next;
      if (!session) return;
      if (isEmptySnapshot(next)) io.clear(session);
      else io.save(session, next, false);
    },

    dispose() {
      flush(false);
      disposed = true;
    },
  };
}
