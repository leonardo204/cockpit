'use client';

// packages/feature/workspace/src/client/useSessionDoneNotifications.ts
//
// The wiring for `sessionDoneNotify.ts`: subscribe to the global-state push the
// sidebar already listens to, and report each `unread` EDGE to the desktop.
//
// ONE EDGE IS ONE REPORT, NOT ONE BANNER. The main process keeps at most one
// banner alive and replaces it with a counted successor as further runs finish,
// which is what stopped ten Telegram turns from becoming ten identical banners
// at unlock. So this file's job is to be an accurate and unembellished census of
// endings; the aggregation is somewhere it can outlive a window.
//
// IT OPENS NO NEW CONNECTION. `useWebSocket` shares one socket per URL (the
// sidebar's own comment says so, and its handler identity is kept stable for
// exactly that reason), so this is a third listener on a socket that is already
// there rather than a third socket.
//
// EVERY DECISION IS IN THE PURE MODULE. This file holds the state that cannot be
// pure — the last-seen statuses and the ref indirections — and nothing else.

import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useWebSocket } from '@cockpit/shared-ui';
import {
  needsYouDecision,
  needsYouLabel,
  newlyDoneSessions,
  notifyNeedsYou,
  parseNeedsYou,
  notifiableFinishedSessions,
  notificationLabel,
  notificationProject,
  notifySessionDone,
  rememberStatuses,
  type SessionStatusRow,
} from './sessionDoneNotify';
import { browserNotifyPermission, shouldNotifyHere, type ScreenIdentity } from './screenPresence';

export interface SessionDoneNotificationsOptions {
  /**
   * The session the user is actually looking at, read at notification time.
   *
   * A GETTER rather than a value: the visible session lives in a ref in
   * `Workspace` (it arrives by postMessage from the project iframe and must not
   * re-render the whole workspace), and a stale closure here would suppress the
   * wrong banner — or fail to suppress the right one.
   */
  getVisibleSessionId: () => string | undefined;
  enabled?: boolean;
  /**
   * This screen, as reported to /api/screen-presence (browser-access R18–R20).
   * When given, a finished run is shown only if the referee picks THIS screen —
   * the desktop app through its OS bridge, a browser through the Notification
   * API. Absent = the old behaviour: the app always notifies, a browser never.
   */
  screen?: ScreenIdentity;
}

export function useSessionDoneNotifications({
  getVisibleSessionId,
  enabled = true,
  screen,
}: SessionDoneNotificationsOptions): void {
  const { i18n, t } = useTranslation();

  const screenRef = useRef(screen);
  useEffect(() => {
    screenRef.current = screen;
  });
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  });

  /** Last status seen per session. Absent = never seen, which is deliberately
   *  NOT a transition (see `newlyDoneSessions`). */
  const seenRef = useRef<Map<string, string>>(new Map());
  /** The last row seen per session — the label source for a needs-you banner,
   *  which itself carries no text. */
  const rowsRef = useRef<Map<string, SessionStatusRow>>(new Map());
  /** Pause ids already reported on this screen (needsYouDecision). */
  const needsYouSeenRef = useRef<string[]>([]);

  const visibleRef = useRef(getVisibleSessionId);
  useEffect(() => {
    visibleRef.current = getVisibleSessionId;
  });

  const languageRef = useRef(i18n.language);
  useEffect(() => {
    languageRef.current = i18n.language;
  });

  // ONE identity for the lifetime of the hook: `useWebSocket` shares a
  // connection per URL and a changing listener would churn it.
  const handleMessage = useCallback((raw: unknown) => {
    try {
      const pause = parseNeedsYou(raw);
      if (pause) {
        const decision = needsYouDecision({
          event: pause,
          seen: needsYouSeenRef.current,
          appFocused: typeof document !== 'undefined' && document.hasFocus(),
          ...(visibleRef.current() ? { visibleSessionId: visibleRef.current() } : {}),
        });
        needsYouSeenRef.current = decision.seen;
        if (!decision.notify) return;
        const pausedRow = rowsRef.current.get(pause.sessionId);
        const label = needsYouLabel(pausedRow);
        const project = notificationProject(pausedRow);
        const here = screenRef.current;
        if (!here) {
          notifyNeedsYou(label, languageRef.current, project);
          return;
        }
        void shouldNotifyHere(here).then((yes) => {
          if (!yes) return;
          if (here.kind === 'app') notifyNeedsYou(label, languageRef.current, project);
          else showBrowserNeedsYou(label, project, tRef.current);
        });
        return;
      }
      const parsed = raw as { type?: string; data?: { sessions?: SessionStatusRow[] } };
      const rows = parsed?.data?.sessions;
      if (!Array.isArray(rows)) return;
      for (const row of rows) if (row?.sessionId) rowsRef.current.set(row.sessionId, row);

      const previous = seenRef.current;
      const finished = newlyDoneSessions(previous, rows);
      // Remembered BEFORE anything is shown, so a throw in the loop below cannot
      // leave the same edge waiting to fire again on the next push.
      seenRef.current = rememberStatuses(previous, rows);

      const visibleSessionId = visibleRef.current();
      const appFocused = typeof document !== 'undefined' && document.hasFocus();
      // The judgement is all in the pure module; what is left here is the call.
      // ONE call per finished run, on purpose — main tallies the calls to decide
      // what its single replaceable banner says (electron/notifications.ts), so
      // collapsing a batch here would make the count say less than the truth.
      const worthTelling = notifiableFinishedSessions({
        finished,
        appFocused,
        ...(visibleSessionId ? { visibleSessionId } : {}),
      });
      if (worthTelling.length === 0) return;
      const here = screenRef.current;
      if (!here) {
        for (const row of worthTelling) notifySessionDone(row, languageRef.current);
        return;
      }
      // Every screen got this same push; the referee picks exactly one of them.
      void shouldNotifyHere(here).then((yes) => {
        if (!yes) return;
        for (const row of worthTelling) {
          if (here.kind === 'app') notifySessionDone(row, languageRef.current);
          else showBrowserNotification(row, tRef.current);
        }
      });
    } catch {
      // A malformed push is not worth a broken workspace.
    }
  }, []);

  useWebSocket({
    url: '/ws/global-state',
    enabled,
    onMessage: handleMessage,
  });
}

/**
 * R21: the same words the desktop banner uses (electron/notification-copy.ts),
 * from the locale files. One replaceable notification (`tag`) rather than one
 * per run — a browser picked as notifier is the screen the user is at.
 */
function showBrowserNotification(row: SessionStatusRow, t: (key: string, opts?: Record<string, unknown>) => string): void {
  if (browserNotifyPermission() !== 'granted') return;
  try {
    const label = notificationLabel(row);
    const project = notificationProject(row);
    const line = label ? t('browserAccess.notifyBody', { label }) : t('browserAccess.notifyBodyNoLabel');
    // A browser notification has no subtitle: the project is the body's first
    // line, and each project keeps its own notification (`tag`), as on the desktop.
    new Notification(t('browserAccess.notifyTitle'), {
      body: project ? `${project}\n${line}` : line,
      tag: `naby-session-done:${project}`,
    });
  } catch {
    /* a notification that cannot be shown is not an error */
  }
}

/** The browser twin of the desktop needs-you banner (same catalogue words, from
 *  the locale files). Its own `tag`, so it never replaces a finished-run notice. */
function showBrowserNeedsYou(label: string, project: string, t: (key: string, opts?: Record<string, unknown>) => string): void {
  if (browserNotifyPermission() !== 'granted') return;
  try {
    const line = label ? t('browserAccess.needsYouBody', { label }) : t('browserAccess.needsYouBodyNoLabel');
    new Notification(t('browserAccess.needsYouTitle'), {
      body: project ? `${project}\n${line}` : line,
      tag: `naby-needs-you:${project}`,
    });
  } catch {
    /* a notification that cannot be shown is not an error */
  }
}
