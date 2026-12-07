'use client';

// The client half of "which screen shows the run-finished notification"
// (browser-access R18–R21). The rule is in shared-utils/screenPresence.ts and
// the registry in /api/screen-presence; this file reports this screen's state
// and asks the referee.
//
// Only the top-level workspace reports. `document.hasFocus()` is true when
// focus is inside one of its project iframes, so the top document alone knows
// whether the user is looking at this screen.

import { useEffect, useState } from 'react';
import {
  isDesktopApp,
  SCREEN_PRESENCE_HEARTBEAT_MS,
  type ScreenKind,
  type ScreenNotifyPermission,
} from '@cockpit/shared-utils';

export interface ScreenIdentity {
  screenId: string;
  kind: ScreenKind;
}

const ENDPOINT = '/api/screen-presence';

function newScreenId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** This browser's notification permission, or undefined where there is no API. */
export function browserNotifyPermission(): ScreenNotifyPermission | undefined {
  if (typeof Notification === 'undefined') return undefined;
  return Notification.permission as ScreenNotifyPermission;
}

function isActiveNow(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus();
}

function report(screen: ScreenIdentity, active: boolean): void {
  const permission = screen.kind === 'browser' ? browserNotifyPermission() : undefined;
  void fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...screen, active, ...(permission ? { permission } : {}) }),
    // `keepalive` so the final "inactive" report survives a closing tab.
    keepalive: true,
  }).catch(() => {});
}

/**
 * Report this screen's focus/visibility (R19) for as long as it is mounted:
 * on every change, on a heartbeat, and one last "inactive" as the page goes.
 * Returns this screen's identity, fixed for the page's lifetime.
 */
export function useScreenPresence(): ScreenIdentity {
  const [screen] = useState<ScreenIdentity>(() => ({
    screenId: newScreenId(),
    kind: isDesktopApp() ? 'app' : 'browser',
  }));

  useEffect(() => {
    const send = () => report(screen, isActiveNow());
    const gone = () => report(screen, false);
    send();
    window.addEventListener('focus', send);
    window.addEventListener('blur', send);
    document.addEventListener('visibilitychange', send);
    window.addEventListener('pagehide', gone);
    const timer = setInterval(send, SCREEN_PRESENCE_HEARTBEAT_MS);
    return () => {
      window.removeEventListener('focus', send);
      window.removeEventListener('blur', send);
      document.removeEventListener('visibilitychange', send);
      window.removeEventListener('pagehide', gone);
      clearInterval(timer);
    };
  }, [screen]);

  return screen;
}

/**
 * Should THIS screen raise the banner? If the referee cannot be reached the
 * app falls back to notifying (the behaviour before browsers existed) and a
 * browser stays quiet — a duplicate banner is worse than none only for the
 * screen that is new.
 */
export async function shouldNotifyHere(screen: ScreenIdentity): Promise<boolean> {
  try {
    const q = new URLSearchParams({ screenId: screen.screenId, kind: screen.kind });
    const res = await fetch(`${ENDPOINT}?${q.toString()}`);
    if (!res.ok) return screen.kind === 'app';
    const body = (await res.json()) as { notify?: unknown };
    return body.notify === true;
  } catch {
    return screen.kind === 'app';
  }
}
