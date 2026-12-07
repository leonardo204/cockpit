'use client';

/**
 * "naby is not reachable" — for a BROWSER only (browser-access R12).
 *
 * A browser is a second screen on the desktop app's server. When the app quits,
 * or restarts (which retires every browser token, R7), the page stays on screen
 * looking alive while nothing it does can work. This says so, and says the one
 * thing that fixes it.
 *
 * The desktop window never shows it: its server is in the same process, so if
 * the server is gone the window is gone with it.
 *
 * A REMOTE screen (remote-access R21) is told something different: the app is
 * on the office PC, out of reach, so "start the app and open it again" is not
 * something the user can do from there. It says the office PC is not
 * responding and when it last answered.
 *
 * It watches `/ws/global-state` — every screen already keeps that socket open —
 * and waits a few seconds before speaking, so a reconnect blip or a server
 * restart in dev does not flash a banner.
 */

import { isDesktopApp, isRemoteScreen } from '@cockpit/shared-utils';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getWebSocketLastAliveAt, useWebSocketOpen } from './useWebSocket';

/** How long the socket must stay closed before the banner appears. */
export const SERVER_DISCONNECTED_GRACE_MS = 4_000;

const GLOBAL_STATE_WS = '/ws/global-state';

/** The banner's sentence. Same-PC browser: stage-1 copy. Remote screen: the
 *  office PC is not responding, plus when it last answered (R21). */
export function serverDisconnectedText(
  t: TFunction,
  opts: { remote: boolean; lastAliveAt?: number; locale?: string },
): string {
  if (!opts.remote) return t('browserAccess.disconnected');
  if (opts.lastAliveAt === undefined) return t('remoteAccess.officeUnreachable');
  const time = new Date(opts.lastAliveAt).toLocaleString(opts.locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${t('remoteAccess.officeUnreachable')} ${t('remoteAccess.officeLastAnswered', { time })}`;
}

export function ServerDisconnectedBanner() {
  const { t, i18n } = useTranslation();
  const open = useWebSocketOpen('/ws/global-state');
  const [desktop] = useState(isDesktopApp);
  const [remote] = useState(isRemoteScreen);
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (desktop || open !== false) {
      setShow(false);
      return;
    }
    const timer = setTimeout(() => setShow(true), SERVER_DISCONNECTED_GRACE_MS);
    return () => clearTimeout(timer);
  }, [desktop, open]);

  if (!show) return null;
  return (
    <div
      role="alert"
      data-testid="server-disconnected-banner"
      className="fixed top-0 inset-x-0 z-[90] px-4 py-2 text-sm text-center bg-destructive text-destructive-foreground shadow"
    >
      {serverDisconnectedText(t, {
        remote,
        lastAliveAt: getWebSocketLastAliveAt(GLOBAL_STATE_WS),
        locale: i18n.language,
      })}
    </div>
  );
}
