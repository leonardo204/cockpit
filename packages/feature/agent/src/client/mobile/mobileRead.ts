'use client';

// The phone marks what it reads (device-handoff R19–R22).
//
// Read state is ONE value shared by every screen: `session.status.<id>` on the
// server. Before this the phone never cleared it, so a session read on the phone
// kept its "new reply" dot in the office window. The phone now sends "read" when
// a conversation is opened, when a run ends while it is being watched, and when
// the server reports this session `unread` while it is on display — but only
// while the page is actually visible: a backgrounded tab or a phone with its
// screen off must not clear another screen's mark (R22).
//
// The request is a compare-and-set (`ifStatus: 'unread'`, see
// markSessionRead), so sending it freely can never clear a running session's
// `loading` status.

import { useCallback, useEffect, useRef } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { usePageVisible, useWebSocket } from '@cockpit/shared-ui';
import { markSessionRead } from '../effect/agentClient';

export interface MobileReadState {
  /** This chat is the screen on display (not slid off to the side). */
  isActive: boolean;
  /** The page is visible (document.visibilityState). */
  visible: boolean;
  /** A run is still going — its end, not its start, is what gets read. */
  running: boolean;
  sessionId: string | null | undefined;
}

/** Is the phone reading this session right now? */
export function shouldSendMobileRead(s: MobileReadState): boolean {
  return s.isActive && s.visible && !s.running && !!s.sessionId;
}

/** The status a `/ws/global-state` snapshot reports for `sessionId`, if any. */
export function snapshotStatusOf(msg: unknown, sessionId: string): string | undefined {
  const m = msg as { type?: unknown; data?: { sessions?: unknown } } | null;
  if (!m || m.type !== 'global-state' || !Array.isArray(m.data?.sessions)) return undefined;
  const row = (m.data.sessions as Array<{ sessionId?: unknown; status?: unknown }>).find(
    (s) => s?.sessionId === sessionId,
  );
  return typeof row?.status === 'string' ? row.status : undefined;
}

export function useMobileMarkRead(
  cwd: string,
  state: Omit<MobileReadState, 'visible'>,
): void {
  const visible = usePageVisible();
  const { isActive, running, sessionId } = state;
  const reading = shouldSendMobileRead({ isActive, visible, running, sessionId });

  const send = useCallback(() => {
    if (!sessionId || !cwd) return;
    BrowserRuntime.runFork(markSessionRead(cwd, sessionId).pipe(Effect.catchAll(() => Effect.void)));
  }, [cwd, sessionId]);

  // Open, run end, back into view.
  useEffect(() => {
    if (reading) send();
  }, [reading, send]);

  // The run's `unread` can be written AFTER the run-end edge above; the next
  // snapshot then shows it, and a session on display is read at once.
  const readingRef = useRef(reading);
  readingRef.current = reading;
  useWebSocket({
    url: '/ws/global-state',
    enabled: reading,
    onMessage: (msg) => {
      if (!readingRef.current || !sessionId) return;
      if (snapshotStatusOf(msg, sessionId) === 'unread') send();
    },
  });
}
