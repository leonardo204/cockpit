'use client';

/**
 * THE SYNC STATUS LINE (plan-naby 2.4; skill-hub-sync §6): one line under the
 * sidebar while this device is registered for sync. Read once on load, then
 * kept current by the server's `sync-status` push on /ws/global-state.
 * Clicking it opens Settings > Account and sync.
 *
 * It also tells the server when this screen's network comes back, so a pass
 * that was backing off runs at once.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { Effect } from 'effect';
import { syncAction, type SyncIndicatorView } from './effect/syncClient';

function ago(at: number, now: number, t: (k: string, o?: Record<string, unknown>) => string): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return t('sync.status.justNow');
  const m = Math.round(s / 60);
  if (m < 60) return t('sync.status.minutesAgo', { count: m });
  return t('sync.status.hoursAgo', { count: Math.round(m / 60) });
}

export function syncStatusText(i: SyncIndicatorView, now: number, t: (k: string, o?: Record<string, unknown>) => string): string | null {
  switch (i.state) {
    case 'hidden':
      return null;
    case 'ok':
      return t('sync.status.ok', { ago: ago(i.at, now, t) });
    case 'running':
      return i.total ? t('sync.status.runningCount', { done: i.done ?? 0, total: i.total }) : t('sync.status.running');
    case 'pending':
      return t('sync.status.pending', { count: i.count });
    case 'offline':
      return t('sync.status.offline');
    case 'relogin':
      return t('sync.status.relogin');
    case 'approval':
      return t('sync.status.approval');
    case 'quota':
      return t('sync.status.quota');
    case 'update':
      return t('sync.status.update');
    case 'off':
      return t('sync.status.off');
  }
}

const NEEDS_USER = new Set(['relogin', 'approval', 'quota', 'update']);

export function SyncStatusLine({ onOpen, collapsed = false }: { onOpen: () => void; collapsed?: boolean }) {
  const { t } = useTranslation();
  const [indicator, setIndicator] = useState<SyncIndicatorView>({ state: 'hidden' });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void BrowserRuntime.runPromise(syncAction({ action: 'status' }).pipe(Effect.either)).then((r) => {
      if (r._tag === 'Right' && r.right.indicator && r.right.status?.preview) setIndicator(r.right.indicator);
    });
  }, []);

  const onPush = useCallback((raw: unknown) => {
    const m = raw as { type?: unknown; indicator?: SyncIndicatorView } | null;
    if (m?.type === 'sync-status' && m.indicator) setIndicator(m.indicator);
  }, []);
  useWebSocket({ url: '/ws/global-state', onMessage: onPush });

  // "3 minutes ago" stays true without a push.
  useEffect(() => {
    if (indicator.state !== 'ok') return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [indicator.state]);

  // The network came back: tell the server, which runs a pass now.
  useEffect(() => {
    const wake = () => void BrowserRuntime.runPromise(syncAction({ action: 'wake' }).pipe(Effect.either));
    window.addEventListener('online', wake);
    return () => window.removeEventListener('online', wake);
  }, []);

  const text = syncStatusText(indicator, now, t);
  if (!text) return null;
  const alert = NEEDS_USER.has(indicator.state);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={text}
      data-testid="sync-status-line"
      data-state={indicator.state}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent ${
        alert ? 'text-amber-600' : 'text-muted-foreground'
      } ${collapsed ? 'justify-center' : ''}`}
    >
      <svg className={`h-4 w-4 flex-shrink-0 ${indicator.state === 'running' ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.6m14.8 2A8 8 0 004.6 9m0 0H9m11 11v-5h-.6m0 0a8 8 0 01-15.4-2m15.4 2H15" />
      </svg>
      {!collapsed && <span className="truncate">{text}</span>}
    </button>
  );
}
