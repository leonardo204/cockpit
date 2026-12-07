'use client';

/**
 * Settings → Connections → Browser notifications — a BROWSER only
 * (specs/browser-access.md R20).
 *
 * Permission is never asked for on arrival: a prompt nobody asked for is the
 * one most people dismiss for good. It is asked here, on a click, which is also
 * the only way Safari allows it. Until it is granted this browser is never
 * picked to notify, and the desktop app covers for it (R18, R20).
 */

import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { browserNotifyPermission } from './screenPresence';

export function BrowserNotificationSettings() {
  const { t } = useTranslation();
  const [permission, setPermission] = useState(browserNotifyPermission);

  const onEnable = useCallback(async () => {
    if (typeof Notification === 'undefined') return;
    try {
      setPermission((await Notification.requestPermission()) as typeof permission);
    } catch {
      setPermission(browserNotifyPermission());
    }
  }, []);

  const status =
    permission === undefined
      ? t('browserAccess.notifyUnsupported')
      : permission === 'granted'
        ? t('browserAccess.notifyGranted')
        : permission === 'denied'
          ? t('browserAccess.notifyDenied')
          : null;

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground leading-relaxed">{t('browserAccess.notifyDescription')}</p>
      {permission === 'default' ? (
        <button
          type="button"
          data-testid="browser-notify-enable"
          className="text-xs px-3 py-1.5 rounded border border-brand bg-brand/10 text-brand hover:bg-brand/20"
          onClick={() => void onEnable()}
        >
          {t('browserAccess.notifyEnable')}
        </button>
      ) : null}
      {status ? <p className="text-xs text-muted-foreground" data-testid="browser-notify-status">{status}</p> : null}
    </div>
  );
}
