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
import { codeIndicatorText } from './syncCodeView';

/**
 * When the last pass finished, as a clock time ("오후 3:42"), with the date once
 * it is not today. A pass runs every minute, so "just now" was always true and
 * told the user nothing.
 */
export function syncedAt(at: number, now: number, lang: string): string {
  const d = new Date(at);
  const today = new Date(now).toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleString(lang, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function syncStatusText(
  i: SyncIndicatorView,
  now: number,
  t: (k: string, o?: Record<string, unknown>) => string,
  lang = 'ko',
): string | null {
  switch (i.state) {
    case 'hidden':
      return null;
    case 'ok':
      return t('sync.status.ok', { time: syncedAt(i.at, now, lang) });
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
    case 'code':
      // Conversations are done; the code of some git project is not (plan-naby 2.3b).
      return codeIndicatorText(i, t) ?? t('sync.status.ok', { time: syncedAt(i.at, now, lang) });
  }
}

const NEEDS_USER = new Set(['relogin', 'approval', 'quota', 'update']);

export function SyncStatusLine({ onOpen, collapsed = false }: { onOpen: () => void; collapsed?: boolean }) {
  const { t, i18n } = useTranslation();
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

  // The date appears once the last pass is from another day.
  useEffect(() => {
    if (indicator.state !== 'ok' && indicator.state !== 'code') return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [indicator.state]);

  // The network came back: tell the server, which runs a pass now.
  useEffect(() => {
    const wake = () => void BrowserRuntime.runPromise(syncAction({ action: 'wake' }).pipe(Effect.either));
    window.addEventListener('online', wake);
    return () => window.removeEventListener('online', wake);
  }, []);

  const text = syncStatusText(indicator, now, t, i18n.language);
  if (!text) return null;
  const alert =
    NEEDS_USER.has(indicator.state) ||
    (indicator.state === 'code' && indicator.unsynced + indicator.blocked + indicator.failed > 0);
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
