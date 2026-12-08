'use client';

// Report this screen's presence to the notification referee
// (browser-access R18–R21, device-handoff R3). The rule is in
// shared-utils/screenPresence.ts and the registry in /api/screen-presence.
//
// Lives in shared-ui (not the workspace) because two pages report: the desktop
// workspace and the phone page `/m`, which is mounted by feature-agent and may
// not import the workspace.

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

/** The report body for one state. Exported for tests. */
export function screenReportBody(screen: ScreenIdentity, active: boolean): Record<string, unknown> {
  const permission = screen.kind === 'browser' ? browserNotifyPermission() : undefined;
  return { ...screen, active, ...(permission ? { permission } : {}) };
}

function report(screen: ScreenIdentity, active: boolean): void {
  void fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(screenReportBody(screen, active)),
    // `keepalive` so the final "inactive" report survives a closing tab.
    keepalive: true,
  }).catch(() => {});
}

/**
 * Report this screen's focus/visibility (R19) for as long as it is mounted:
 * on every change, on a heartbeat, and one last "inactive" as the page goes.
 * Returns this screen's identity, fixed for the page's lifetime.
 *
 * `kind` defaults to what the page is (app window or browser); the phone page
 * passes `'mobile'`.
 */
export function useScreenPresence(kind?: ScreenKind): ScreenIdentity {
  const [screen] = useState<ScreenIdentity>(() => ({
    screenId: newScreenId(),
    kind: kind ?? (isDesktopApp() ? 'app' : 'browser'),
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
