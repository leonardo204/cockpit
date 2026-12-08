'use client';

// packages/feature/agent/src/client/useSessionDraft.ts
//
// THE COMPOSER'S DRAFT, KEPT ON THE SERVER PER SESSION (device-handoff R11–R17).
//
// The composer keeps owning its text in React state; this hook wires it to a
// `DraftController` (draftSyncController.ts), which mirrors it to the session's
// server draft and back:
//
//   * save 1s after typing stops; flush at once when the session changes, the
//     composer unmounts (tab closed) or the page goes away (`pagehide`, and
//     `visibilitychange` → hidden, the event a phone reliably fires) — the last
//     two with `keepalive` so the request outlives the page (R12);
//   * on opening a session, fill an empty composer from the server (R14);
//   * on another screen's `session-draft-changed`, take the new draft unless the
//     composer holds a local edit (R15);
//   * `markSent` drops the draft after a send or an enqueue (R13).
//
// No session id (a new chat before its first message) means no persistence (R11).

import { useCallback, useEffect, useRef } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { getScreenKey } from '@cockpit/shared-utils';
import type { DraftSnapshot } from './draftSync';
import { createDraftController, type DraftController, type DraftIO } from './draftSyncController';
import { clearSessionDraft, loadSessionDraft, saveSessionDraft } from './effect/sessionDraftClient';

export type UseSessionDraftOptions = {
  /** The session the composer writes into; undefined/null = no persistence. */
  sessionId: string | null | undefined;
  /** The composer's current text and attached file paths. */
  text: string;
  files: readonly string[];
  /** Put a draft into the composer. Need not be stable (read through a ref). */
  apply: (draft: DraftSnapshot) => void;
};

export type SessionDraftHandle = {
  /** The message went out (sent or queued): drop the server draft (R13). A
   *  composer that keeps something after the send (the phone keeps the files it
   *  cannot show, R17) passes what remains, and that is saved instead. Stable. */
  markSent: (remaining?: DraftSnapshot) => void;
};

const quiet = <A, E>(eff: Effect.Effect<A, E>) => eff.pipe(Effect.asVoid, Effect.catchAll(() => Effect.void));

export function useSessionDraft({ sessionId, text, files, apply }: UseSessionDraftOptions): SessionDraftHandle {
  const sid = sessionId || null;
  const applyRef = useRef(apply);
  applyRef.current = apply;
  const latestRef = useRef<{ sid: string | null; local: DraftSnapshot }>({ sid, local: { text, files } });
  latestRef.current = { sid, local: { text, files } };
  const ctrlRef = useRef<DraftController | null>(null);

  // One controller per mounted composer; unmount (tab closed) flushes.
  useEffect(() => {
    const io: DraftIO = {
      load: (id) =>
        BrowserRuntime.runPromiseExit(loadSessionDraft(id)).then((exit) =>
          exit._tag === 'Success'
            ? { ok: true as const, draft: exit.value ? { text: exit.value.text, files: exit.value.files } : null }
            : { ok: false as const },
        ),
      save: (id, draft, keepalive) => {
        BrowserRuntime.runFork(quiet(saveSessionDraft(id, draft, getScreenKey(), { keepalive })));
      },
      clear: (id) => {
        BrowserRuntime.runFork(quiet(clearSessionDraft(id, getScreenKey())));
      },
      apply: (d) => applyRef.current(d),
      ownScreen: getScreenKey,
    };
    const ctrl = createDraftController(io);
    ctrlRef.current = ctrl;
    ctrl.setLocal(latestRef.current.local);
    ctrl.openSession(latestRef.current.sid);
    return () => {
      ctrl.dispose();
      if (ctrlRef.current === ctrl) ctrlRef.current = null;
    };
  }, []);

  // The composer's content (debounced save, R12).
  const filesKey = files.join('\n');
  useEffect(() => {
    ctrlRef.current?.setLocal(latestRef.current.local);
  }, [text, filesKey]);

  // The session (flushes the one being left).
  useEffect(() => {
    ctrlRef.current?.openSession(sid);
  }, [sid]);

  // Leaving the page: save now, with keepalive (R12).
  useEffect(() => {
    const onHide = () => ctrlRef.current?.flush(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') ctrlRef.current?.flush(true);
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Another screen changed the draft (R15).
  const onGlobalState = useCallback((msg: unknown) => ctrlRef.current?.onPush(msg), []);
  useWebSocket({ url: '/ws/global-state', onMessage: onGlobalState, enabled: !!sid });

  const markSent = useCallback((remaining?: DraftSnapshot) => ctrlRef.current?.markSent(remaining), []);
  return { markSent };
}
