'use client';

/**
 * Settings › General › System notifications — the desktop app only.
 *
 * The OS will not tell an app whether it may show notifications, so the status
 * here is what the OS DID with the last banner naby tried (drawn → allowed,
 * refused → blocked), with when. "Send a test" asks again; "Open system
 * settings" goes to the page where the user can change it. The switch turns
 * every naby banner off (finished work, waiting for you, Teams); the sidebar
 * badges stay.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { desktopBridge } from '@cockpit/shared-utils';

export type DesktopNotifyState = {
  supported: boolean;
  enabled: boolean;
  permission: 'allowed' | 'blocked' | 'unknown' | 'unsupported';
  checkedAt?: number;
  canOpenSystemSettings: boolean;
};

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };

type NotifyBridge = {
  state?(): Promise<Result<DesktopNotifyState>>;
  setEnabled?(on: boolean): Promise<Result<DesktopNotifyState>>;
  test?(locale: 'en' | 'ko'): Promise<Result<DesktopNotifyState>>;
  openSystemSettings?(): Promise<Result<{ opened: boolean }>>;
};

/** The bridge, when this desktop build has the settings half of it. */
export function desktopNotifySettingsBridge(): Required<NotifyBridge> | undefined {
  const n = desktopBridge<{ notifications?: NotifyBridge }>()?.notifications;
  if (!n?.state || !n.setEnabled || !n.test || !n.openSystemSettings) return undefined;
  return n as Required<NotifyBridge>;
}

/** The status line, as an i18n key. */
export function notifyStatusKey(s: DesktopNotifyState): string {
  if (!s.supported || s.permission === 'unsupported') return 'desktopNotify.statusUnsupported';
  if (s.permission === 'allowed') return 'desktopNotify.statusAllowed';
  if (s.permission === 'blocked') return 'desktopNotify.statusBlocked';
  return 'desktopNotify.statusUnknown';
}

function unwrap<T>(r: Result<T> | undefined): T | undefined {
  return r && r.ok ? r.value : undefined;
}

export function DesktopNotificationSettings() {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<DesktopNotifyState | undefined>();
  const [busy, setBusy] = useState(false);
  const bridge = desktopNotifySettingsBridge();

  useEffect(() => {
    if (!bridge) return;
    void bridge.state().then((r) => setState(unwrap(r))).catch(() => {});
    // The bridge is a fixed object for the window's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = useCallback(async (fn: () => Promise<Result<DesktopNotifyState> | undefined>) => {
    setBusy(true);
    try {
      const next = unwrap(await fn());
      if (next) setState(next);
    } catch {
      /* the status stays as it was */
    } finally {
      setBusy(false);
    }
  }, []);

  if (!bridge) {
    return <p className="text-sm text-muted-foreground">{t('desktopNotify.updateApp')}</p>;
  }
  if (!state) return null;

  const lang = i18n.language?.startsWith('ko') ? 'ko' : 'en';
  const tone =
    state.permission === 'allowed'
      ? 'text-success'
      : state.permission === 'blocked'
        ? 'text-destructive'
        : 'text-muted-foreground';
  const checked = state.checkedAt
    ? new Date(state.checkedAt).toLocaleString(i18n.language, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : undefined;

  return (
    <div className="space-y-3" data-testid="desktop-notify">
      <p className={`text-sm font-medium ${tone}`} data-testid="desktop-notify-status" data-permission={state.permission}>
        {t(notifyStatusKey(state))}
        {checked ? <span className="ml-2 font-normal text-muted-foreground">{t('desktopNotify.checkedAt', { time: checked })}</span> : null}
      </p>
      {state.permission === 'blocked' ? (
        <p className="text-xs text-muted-foreground">{t('desktopNotify.blockedHint')}</p>
      ) : null}

      {state.supported ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={state.enabled}
            disabled={busy}
            onChange={(e) => {
              const on = e.target.checked;
              void run(() => bridge.setEnabled(on));
            }}
            data-testid="desktop-notify-enabled"
          />
          {t('desktopNotify.enabled')}
        </label>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {state.supported ? (
          <button
            type="button"
            className="text-xs px-3 py-1.5 rounded border border-border hover:bg-accent disabled:opacity-50"
            disabled={busy}
            onClick={() => void run(() => bridge.test(lang))}
            data-testid="desktop-notify-test"
          >
            {busy ? t('desktopNotify.testing') : t('desktopNotify.test')}
          </button>
        ) : null}
        {state.canOpenSystemSettings ? (
          <button
            type="button"
            className="text-xs px-3 py-1.5 rounded border border-border hover:bg-accent"
            onClick={() => void bridge.openSystemSettings().catch(() => {})}
            data-testid="desktop-notify-open-system"
          >
            {t('desktopNotify.openSystem')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
