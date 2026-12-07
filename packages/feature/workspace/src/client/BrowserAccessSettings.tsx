'use client';

/**
 * Settings → Connections → Browser support (specs/browser-access.md R1, R8).
 *
 * Opens this machine's default browser on naby and cuts every browser off. The
 * one-time code never reaches this component: main mints it and hands the URL
 * straight to the OS (R4), so all this side can do is ask.
 *
 * Desktop app only. The section is not mounted in a browser — a browser
 * revoking browser access would cut itself off mid-click, and it has no
 * bridge to ask with anyway.
 */

import { desktopBridge } from '@cockpit/shared-utils';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Result<T> = { ok: true; value: T } | { ok: false; error?: { message?: string } };

export interface BrowserAccessBridge {
  open(): Promise<Result<null>>;
  revoke(): Promise<Result<{ revoked: number }>>;
  status(): Promise<Result<{ available: boolean; connected: number }>>;
}

/** How often the connected count is re-read while the section is on screen. */
export const BROWSER_STATUS_POLL_MS = 5_000;

export function browserAccessBridge(): BrowserAccessBridge | undefined {
  return desktopBridge<{ browserAccess?: BrowserAccessBridge }>()?.browserAccess;
}

export function BrowserAccessSettings({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [connected, setConnected] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const res = await browserAccessBridge()?.status();
    if (res?.ok) setConnected(res.value.connected);
  }, []);

  // A browser connects outside this window, so the count is polled while the
  // section is visible rather than read once.
  useEffect(() => {
    if (!isOpen) return;
    void refresh();
    const timer = setInterval(() => void refresh(), BROWSER_STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [isOpen, refresh]);

  const onOpen = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await browserAccessBridge()?.open();
      setNotice(res?.ok ? t('browserAccess.opened') : t('browserAccess.openFailed'));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const onRevoke = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await browserAccessBridge()?.revoke();
      if (res?.ok) setNotice(t('browserAccess.revoked', { count: res.value.revoked }));
      await refresh();
    } finally {
      setBusy(false);
    }
  }, [refresh, t]);

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground leading-relaxed">{t('browserAccess.description')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="browser-access-open"
          className="text-xs px-3 py-1.5 rounded border border-brand bg-brand/10 text-brand hover:bg-brand/20 disabled:opacity-50"
          disabled={busy}
          onClick={() => void onOpen()}
        >
          {t('browserAccess.open')}
        </button>
        <button
          type="button"
          data-testid="browser-access-revoke"
          className="text-xs px-3 py-1.5 rounded border border-border text-foreground hover:bg-muted disabled:opacity-50"
          disabled={busy || !connected}
          onClick={() => void onRevoke()}
        >
          {t('browserAccess.revoke')}
        </button>
        <span className="text-xs text-muted-foreground" data-testid="browser-access-count">
          {connected === null ? '' : t('browserAccess.connected', { count: connected })}
        </span>
      </div>
      {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
    </div>
  );
}
