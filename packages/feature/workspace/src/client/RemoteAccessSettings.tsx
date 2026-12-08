'use client';

/**
 * Settings → Connections → Remote access (specs/remote-access.md R14, R18–R20,
 * R29, R30).
 *
 * Two faces, one section:
 *
 *   * DESKTOP APP — the whole thing, in the R30 order: the switch, Tailscale
 *     status with a one-line fix per missing piece, the address, power (R18,
 *     R18a–c) and start-at-login (R19), then pairing (R8) and the device list
 *     (R14). Everything goes through the preload bridge; the pair code exists
 *     only in main and in the URL/QR it hands back for display.
 *   * REMOTE SCREEN — only the device list, over `/api/naby`: a lost phone has
 *     to be cut off from the home PC (R14), and nothing else here can be done
 *     from a screen without the bridge. Pairing stays desktop-only (R8).
 *
 * A same-PC browser (stage 1) never mounts this (SettingsModal decides).
 *
 * The presentational halves (`RemoteAccessPanel`, `RemoteDeviceList`) take
 * everything as props, so the static-render tests can draw any status.
 */

import { BrowserRuntime } from '@cockpit/effect-runtime';
import { desktopBridge, isDesktopApp } from '@cockpit/shared-utils';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { RemoteAccessStatus, RemoteDevice } from '../../../../../../dist/naby-runtime.mjs';
import {
  loadRemoteDevices,
  pairRemoteDevice,
  loadRequestPrincipal,
  revokeAllRemoteDevices,
  revokeRemoteDevice,
  type RemoteDevicesResult,
} from './effect/workspaceClient';
import {
  SLEEP_DISABLE_OFF,
  SLEEP_DISABLE_ON,
  awayChecklist,
  bagWarning,
  formatCountdown,
  keyExpiryOf,
  pairSecondsLeft,
  qrDataUri,
  showsSleepDisabled,
  tailscaleRows,
  type TailscaleRow,
} from './remoteAccessView';

type Result<T> = { ok: true; value: T } | { ok: false; error?: { message?: string } | string };

export interface PairCode {
  url: string;
  /** XXXX-XXXX, typed on a device that cannot scan (remote-access R8a). */
  shortCode: string;
  expiresAt: number;
  qrSvg: string;
}

/** `window.naby.remoteAccess` (electron/preload.ts). */
export interface RemoteAccessBridgeApi {
  status(): Promise<Result<RemoteAccessStatus>>;
  setEnabled(on: boolean): Promise<Result<RemoteAccessStatus>>;
  pairDevice(): Promise<Result<PairCode>>;
  cancelPair(): Promise<Result<null>>;
  revokeDevice(id: string): Promise<Result<{ revoked: boolean }>>;
  revokeAllDevices(): Promise<Result<{ revoked: number }>>;
  setOpenAtLogin(on: boolean): Promise<Result<{ openAtLogin: boolean }>>;
}

/** How often the status is re-read while the section is on screen. */
export const REMOTE_STATUS_POLL_MS = 5_000;

export function remoteAccessBridge(): RemoteAccessBridgeApi | undefined {
  return desktopBridge<{ remoteAccess?: RemoteAccessBridgeApi }>()?.remoteAccess;
}

const BTN_PRIMARY =
  'text-xs px-3 py-1.5 rounded border border-brand bg-brand/10 text-brand hover:bg-brand/20 disabled:opacity-50';
const BTN =
  'text-xs px-3 py-1.5 rounded border border-border text-foreground hover:bg-muted disabled:opacity-50';
const HEADING = 'text-xs font-semibold text-foreground';
const MUTED = 'text-xs text-muted-foreground leading-relaxed';

function fmtDate(ms: number, locale: string): string {
  return new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Device list — shared by both faces
// ---------------------------------------------------------------------------

export function RemoteDeviceList({
  devices,
  busy,
  onRevoke,
  onRevokeAll,
  locale,
  revokeAllNote,
}: {
  devices: RemoteDevice[] | null;
  busy: boolean;
  onRevoke: (id: string) => void;
  onRevokeAll: () => void;
  locale: string;
  /** Shown beside "disconnect all" — a remote screen cuts itself off too. */
  revokeAllNote?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2" data-testid="remote-device-list">
      {devices && devices.length === 0 ? <p className={MUTED}>{t('remoteAccess.noDevices')}</p> : null}
      {devices && devices.length > 0 ? (
        <ul className="space-y-1.5">
          {devices.map((d) => (
            <li
              key={d.id}
              data-testid="remote-device"
              className="flex flex-wrap items-start justify-between gap-2 rounded border border-border px-2.5 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-foreground">{d.name}</div>
                <div className="text-[0.714rem] text-muted-foreground break-words">
                  {[
                    t('remoteAccess.devicePaired', { date: fmtDate(d.pairedAt, locale) }),
                    t('remoteAccess.deviceLastSeen', { date: fmtDate(d.lastSeenAt, locale) }),
                    d.lastNode ? t('remoteAccess.deviceNode', { node: d.lastNode }) : null,
                    t('remoteAccess.deviceExpires', { date: fmtDate(d.expiresAt, locale) }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <button
                type="button"
                data-testid="remote-device-revoke"
                className={`${BTN} self-start`}
                disabled={busy}
                onClick={() => onRevoke(d.id)}
              >
                {t('remoteAccess.revokeDevice')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="remote-device-revoke-all"
          className={BTN}
          disabled={busy || !devices || devices.length === 0}
          onClick={onRevokeAll}
        >
          {t('remoteAccess.revokeAll')}
        </button>
        {revokeAllNote && devices && devices.length > 0 ? (
          <span className="text-[0.714rem] text-muted-foreground">{revokeAllNote}</span>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Desktop face — presentational
// ---------------------------------------------------------------------------

export interface RemoteAccessPanelActions {
  onToggle: (on: boolean) => void;
  onCopy: (text: string) => void;
  onOpenAtLogin: (on: boolean) => void;
  onDismissLoginOffer: () => void;
  onPair: () => void;
  onCancelPair: () => void;
  onRevoke: (id: string) => void;
  onRevokeAll: () => void;
}

export interface RemoteAccessPanelProps {
  status: RemoteAccessStatus | null;
  now: number;
  pair: PairCode | null;
  /** R19: offer start-at-login right after the switch went on. */
  loginOffer: boolean;
  busy: boolean;
  notice: string | null;
  /** The text last copied, so its button can say "Copied". */
  copied: string | null;
  actions: RemoteAccessPanelActions;
}

function OkMark({ ok }: { ok: boolean }) {
  return (
    <span aria-hidden className={`inline-block w-3 text-center ${ok ? 'text-success' : 'text-destructive'}`}>
      {ok ? '✓' : '✕'}
    </span>
  );
}

export function RemoteAccessPanel({ status, now, pair, loginOffer, busy, notice, copied, actions }: RemoteAccessPanelProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;

  const copyButton = (text: string, testId: string) => (
    <button type="button" data-testid={testId} className={`${BTN} shrink-0`} onClick={() => actions.onCopy(text)}>
      {copied === text ? t('remoteAccess.copied') : t('remoteAccess.copy')}
    </button>
  );

  if (!status) {
    return <p className={MUTED}>{t('remoteAccess.description')}</p>;
  }

  const rowValue = (row: TailscaleRow): string => {
    const ts = status.tailscale;
    switch (row.id) {
      case 'installed':
        return row.ok ? t('remoteAccess.installed') : t('remoteAccess.notInstalled');
      case 'account':
        return row.ok ? (ts.loginName ?? '') : t('remoteAccess.loggedOut');
      case 'magicDns':
      case 'https':
        return row.ok ? t('remoteAccess.on') : t('remoteAccess.off');
      case 'keyExpiry': {
        const k = keyExpiryOf(ts.keyExpiry, now);
        if (k.kind === 'off') return t('remoteAccess.keyExpiryOff');
        if (k.kind === 'unknown') return t('remoteAccess.unknown');
        if (k.kind === 'expired') return t('remoteAccess.keyExpired');
        return t('remoteAccess.keyExpiryDays', {
          count: k.days,
          date: new Date(k.at).toLocaleDateString(locale),
        });
      }
    }
  };
  const rowLabel: Record<TailscaleRow['id'], string> = {
    installed: t('remoteAccess.rowInstalled'),
    account: t('remoteAccess.rowAccount'),
    magicDns: t('remoteAccess.rowMagicDns'),
    https: t('remoteAccess.rowHttps'),
    keyExpiry: t('remoteAccess.rowKeyExpiry'),
  };
  const checkLabel = {
    power: t('remoteAccess.checkPower'),
    blocker: t('remoteAccess.checkBlocker'),
    lid: t('remoteAccess.checkLid'),
    tailscale: t('remoteAccess.checkTailscale'),
    serve: t('remoteAccess.checkServe'),
  };

  const stateText =
    status.state === 'on'
      ? t('remoteAccess.stateOn')
      : status.state === 'error'
        ? t('remoteAccess.stateError')
        : t('remoteAccess.stateOff');
  const isMac = status.power.platform === 'darwin';
  const secondsLeft = pair ? pairSecondsLeft(pair.expiresAt, now) : 0;

  return (
    <div className="space-y-4" data-testid="remote-access-panel" data-state={status.state}>
      <p className={MUTED}>{t('remoteAccess.description')}</p>

      {/* 1. The switch */}
      <div className="space-y-1">
        <label className="flex cursor-pointer items-center gap-2" data-testid="remote-access-toggle">
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={busy}
            onChange={() => actions.onToggle(!status.enabled)}
          />
          <span className={HEADING}>{t('remoteAccess.enable')}</span>
        </label>
        <p className="text-xs text-muted-foreground" data-testid="remote-access-state">
          {stateText}
        </p>
        {status.problem ? (
          <div
            role="alert"
            data-testid="remote-access-problem"
            data-problem={status.problem}
            className="rounded border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-foreground"
          >
            <p>{t(`remoteAccess.problem.${status.problem}`)}</p>
            {status.problem === 'funnel-on' ? (
              <p className="mt-0.5 text-muted-foreground">
                {t('remoteAccess.funnelHint', { port: status.serve.httpsPort })}
              </p>
            ) : null}
          </div>
        ) : null}
        {loginOffer && !status.openAtLogin ? (
          <div
            data-testid="remote-access-login-offer"
            className="flex flex-wrap items-center gap-2 rounded border border-brand/40 bg-brand/5 px-2.5 py-1.5"
          >
            <span className="min-w-0 flex-1 text-xs text-foreground">{t('remoteAccess.loginItemOffer')}</span>
            <button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => actions.onOpenAtLogin(true)}>
              {t('remoteAccess.loginItemOfferAccept')}
            </button>
            <button type="button" className={BTN} onClick={actions.onDismissLoginOffer}>
              {t('remoteAccess.loginItemOfferDismiss')}
            </button>
          </div>
        ) : null}
      </div>

      {/* 2. Tailscale status (R30, R20) */}
      <div className="space-y-1" data-testid="remote-access-tailscale">
        <div className={HEADING}>{t('remoteAccess.tailscaleHeading')}</div>
        <ul className="space-y-1">
          {tailscaleRows(status, now).map((row) => (
            <li key={row.id} data-testid={`ts-row-${row.id}`} data-ok={row.ok ? 'true' : 'false'} className="text-xs">
              <div className="flex flex-wrap gap-x-2">
                <OkMark ok={row.ok} />
                <span className="text-muted-foreground">{rowLabel[row.id]}</span>
                <span className="text-foreground break-all">{rowValue(row)}</span>
              </div>
              {row.hint ? (
                <p className="ml-5 text-[0.714rem] text-muted-foreground" data-testid={`ts-hint-${row.id}`}>
                  {t(`remoteAccess.${row.hint}`)}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      {/* 3. Address + copy */}
      <div className="space-y-1">
        <div className={HEADING}>{t('remoteAccess.url')}</div>
        {status.url ? (
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" data-testid="remote-access-url">
              {status.url}
            </code>
            {copyButton(status.url, 'remote-access-url-copy')}
          </div>
        ) : (
          <p className={MUTED}>{t('remoteAccess.urlPending')}</p>
        )}
      </div>

      {/* 4. Power (R18, R18b, R18c) and the checklist (R18a) */}
      <div className="space-y-1.5" data-testid="remote-access-power">
        <div className={HEADING}>{t('remoteAccess.powerHeading')}</div>
        <p className="text-xs text-foreground" data-testid="remote-access-blocker">
          {status.power.blockerHeld ? t('remoteAccess.blockerHeld') : t('remoteAccess.blockerNotHeld')}
        </p>
        {status.power.isLaptop ? (
          <div className="space-y-1" data-testid="remote-access-lid">
            <p className="text-xs font-medium text-foreground">{t('remoteAccess.lidWarning')}</p>
            <p className={MUTED}>{t('remoteAccess.lidWaysIntro')}</p>
            <ol className="ml-4 list-decimal text-xs text-muted-foreground">
              <li>{t('remoteAccess.lidWayLock')}</li>
              <li>{t('remoteAccess.lidWayClamshell')}</li>
            </ol>
          </div>
        ) : null}
        {isMac && status.power.isLaptop ? (
          <div className="space-y-1" data-testid="remote-access-sleep-cmd">
            <p className={MUTED}>{t('remoteAccess.sleepCmdIntro')}</p>
            {[
              [t('remoteAccess.sleepCmdOn'), SLEEP_DISABLE_ON],
              [t('remoteAccess.sleepCmdOff'), SLEEP_DISABLE_OFF],
            ].map(([label, cmd]) => (
              <div key={cmd} className="flex items-center gap-2">
                <span className="w-8 shrink-0 text-xs text-muted-foreground">{label}</span>
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{cmd}</code>
                {copyButton(cmd, 'remote-access-cmd-copy')}
              </div>
            ))}
            <p className="text-xs text-destructive" data-testid="remote-access-sleep-warning">
              {t('remoteAccess.sleepCmdWarning')}
            </p>
          </div>
        ) : null}
        {showsSleepDisabled(status) ? (
          <p className="text-xs text-foreground" data-testid="remote-access-sleep-state">
            {status.power.sleepDisabled ? t('remoteAccess.sleepDisabledOn') : t('remoteAccess.sleepDisabledOff')}
            {bagWarning(status) ? (
              <span className="ml-1 font-medium text-destructive" data-testid="remote-access-bag-warning">
                {t('remoteAccess.sleepDisabledOnBattery')}
              </span>
            ) : null}
          </p>
        ) : null}

        <div className="mt-2 space-y-1" data-testid="remote-access-checklist">
          <div className={HEADING}>{t('remoteAccess.checklistHeading')}</div>
          <ul className="space-y-0.5">
            {awayChecklist(status).map((row) => (
              <li
                key={row.id}
                data-testid={`check-${row.id}`}
                data-ok={row.ok ? 'true' : 'false'}
                className={`flex items-center gap-2 text-xs ${row.ok ? 'text-success' : 'text-destructive'}`}
              >
                <OkMark ok={row.ok} />
                <span className="text-foreground">{checkLabel[row.id]}</span>
                <span className="sr-only">{row.ok ? t('remoteAccess.checkOk') : t('remoteAccess.checkBad')}</span>
              </li>
            ))}
          </ul>
          {status.power.onBattery ? (
            <p className="text-xs text-destructive" data-testid="remote-access-battery-warning">
              {t('remoteAccess.batteryWarning')}
            </p>
          ) : null}
        </div>
      </div>

      {/* 5. Start at login (R19) and the notification hint (R29) */}
      <div className="space-y-1">
        <label className="flex cursor-pointer items-center gap-2" data-testid="remote-access-open-at-login">
          <input
            type="checkbox"
            checked={status.openAtLogin}
            disabled={busy}
            onChange={() => actions.onOpenAtLogin(!status.openAtLogin)}
          />
          <span className={HEADING}>{t('remoteAccess.loginItemLabel')}</span>
        </label>
        <p className={MUTED}>{t('remoteAccess.rebootNote')}</p>
        <p className={MUTED}>{isMac ? t('remoteAccess.osUpdateMac') : t('remoteAccess.osUpdateWin')}</p>
        <p className={MUTED} data-testid="remote-access-telegram-hint">
          {t('remoteAccess.telegramHint')}
        </p>
      </div>

      {/* 6. Pairing (R8) and the device list (R14) */}
      <div className="space-y-2">
        <div className={HEADING}>{t('remoteAccess.devicesHeading')}</div>
        {pair ? (
          <PairOfferBox
            pair={pair}
            secondsLeft={secondsLeft}
            copyButton={copyButton}
            onCancel={actions.onCancelPair}
          />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="remote-access-pair-start"
              className={BTN_PRIMARY}
              disabled={busy || status.state !== 'on'}
              onClick={actions.onPair}
            >
              {t('remoteAccess.pair')}
            </button>
            {status.state !== 'on' ? <span className="text-xs text-muted-foreground">{t('remoteAccess.pairNeedsOn')}</span> : null}
          </div>
        )}
        <RemoteDeviceList
          devices={status.devices}
          busy={busy}
          onRevoke={actions.onRevoke}
          onRevokeAll={actions.onRevokeAll}
          locale={locale}
        />
      </div>

      {notice ? (
        <p className="text-xs text-muted-foreground" data-testid="remote-access-notice">
          {notice}
        </p>
      ) : null}
    </div>
  );
}

// The live pairing: QR for a phone, the short code for a device that cannot
// scan (R8a), the link, and the countdown. Shared by the office window and a
// paired remote screen.
function PairOfferBox({
  pair,
  secondsLeft,
  copyButton,
  onCancel,
}: {
  pair: PairCode;
  secondsLeft: number;
  copyButton: (text: string, testId: string) => ReactNode;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 rounded border border-border p-2.5" data-testid="remote-access-pair">
      <p className={MUTED}>{t('remoteAccess.pairIntro')}</p>
      {secondsLeft > 0 ? (
        <>
          <img
            src={qrDataUri(pair.qrSvg)}
            alt={t('remoteAccess.qrAlt')}
            data-testid="remote-access-qr"
            className="h-44 w-44 rounded bg-white p-1"
          />
          <div className="space-y-0.5">
            <div className="text-xs text-muted-foreground">{t('remoteAccess.pairShortCode')}</div>
            <div className="flex items-center gap-2">
              <code
                className="rounded bg-muted px-2 py-1 font-mono text-base tracking-widest"
                data-testid="remote-access-pair-short"
              >
                {pair.shortCode}
              </code>
              {copyButton(pair.shortCode, 'remote-access-pair-short-copy')}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-[0.714rem]" data-testid="remote-access-pair-url">
              {pair.url}
            </code>
            {copyButton(pair.url, 'remote-access-pair-copy')}
          </div>
          <p className="text-xs text-muted-foreground" data-testid="remote-access-pair-countdown">
            {t('remoteAccess.pairExpiresIn', { time: formatCountdown(secondsLeft) })}
          </p>
        </>
      ) : (
        <p className="text-xs text-destructive">{t('remoteAccess.pairExpired')}</p>
      )}
      <button type="button" data-testid="remote-access-pair-cancel" className={BTN} onClick={onCancel}>
        {t('remoteAccess.pairCancel')}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Desktop face — wired to the bridge
// ---------------------------------------------------------------------------

function DesktopRemoteAccess({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pair, setPair] = useState<PairCode | null>(null);
  const [loginOffer, setLoginOffer] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // The device count when the pair code was shown: a new device closes the QR.
  const devicesAtPair = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    const res = await remoteAccessBridge()?.status();
    if (res?.ok) {
      setStatus(res.value);
      setNow(Date.now());
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REMOTE_STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [isOpen, refresh]);

  // The countdown ticks only while a pair code is on screen.
  useEffect(() => {
    if (!pair) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pair]);

  // Paired: the poll brought one more device in.
  useEffect(() => {
    if (!pair || !status || devicesAtPair.current === null) return;
    if (status.devices.length > devicesAtPair.current) {
      setPair(null);
      devicesAtPair.current = null;
      setNotice(t('remoteAccess.paired'));
    }
  }, [pair, status, t]);

  // Leaving the section abandons the code rather than leaving it live.
  useEffect(() => {
    if (isOpen || !pair) return;
    setPair(null);
    void remoteAccessBridge()?.cancelPair();
  }, [isOpen, pair]);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }, []);

  const actions: RemoteAccessPanelActions = {
    onToggle: (on) =>
      void run(async () => {
        const res = await remoteAccessBridge()?.setEnabled(on);
        if (!res?.ok) {
          setNotice(t('remoteAccess.toggleFailed'));
          return;
        }
        setStatus(res.value);
        setLoginOffer(on && !res.value.openAtLogin);
      }),
    onCopy: (text) =>
      void copyText(text).then((done) => {
        if (!done) return;
        setCopied(text);
        setTimeout(() => setCopied((c) => (c === text ? null : c)), 1_500);
      }),
    onOpenAtLogin: (on) =>
      void run(async () => {
        const res = await remoteAccessBridge()?.setOpenAtLogin(on);
        if (!res?.ok) {
          setNotice(t('remoteAccess.loginItemFailed'));
          return;
        }
        setLoginOffer(false);
        setStatus((s) => (s ? { ...s, openAtLogin: res.value.openAtLogin } : s));
      }),
    onDismissLoginOffer: () => setLoginOffer(false),
    onPair: () =>
      void run(async () => {
        const res = await remoteAccessBridge()?.pairDevice();
        if (!res?.ok) {
          setNotice(t('remoteAccess.pairFailed'));
          return;
        }
        devicesAtPair.current = status?.devices.length ?? 0;
        setNow(Date.now());
        setPair(res.value);
      }),
    onCancelPair: () => {
      setPair(null);
      devicesAtPair.current = null;
      void remoteAccessBridge()?.cancelPair();
    },
    onRevoke: (id) =>
      void run(async () => {
        const res = await remoteAccessBridge()?.revokeDevice(id);
        setNotice(res?.ok ? t('remoteAccess.revokedOne') : t('remoteAccess.revokeFailed'));
        await refresh();
      }),
    onRevokeAll: () =>
      void run(async () => {
        const res = await remoteAccessBridge()?.revokeAllDevices();
        setNotice(
          res?.ok ? t('remoteAccess.revokedAll', { count: res.value.revoked }) : t('remoteAccess.revokeFailed'),
        );
        await refresh();
      }),
  };

  return (
    <RemoteAccessPanel
      status={status}
      now={now}
      pair={pair}
      loginOffer={loginOffer}
      busy={busy}
      notice={notice}
      copied={copied}
      actions={actions}
    />
  );
}

// ---------------------------------------------------------------------------
// Remote face — the device list over HTTP (R14)
// ---------------------------------------------------------------------------

export function RemoteScreenDevicesView({
  devices,
  busy,
  notice,
  selfIsRemote,
  onRevoke,
  onRevokeAll,
  pair = null,
  now = 0,
  copied = null,
  onPair,
  onCancelPair,
  onCopy,
}: {
  devices: RemoteDevice[] | null;
  busy: boolean;
  notice: string | null;
  selfIsRemote: boolean;
  onRevoke: (id: string) => void;
  onRevokeAll: () => void;
  /** R8a: the live pairing this remote screen asked for. */
  pair?: PairCode | null;
  now?: number;
  copied?: string | null;
  onPair?: () => void;
  onCancelPair?: () => void;
  onCopy?: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const copyButton = (text: string, testId: string) => (
    <button type="button" data-testid={testId} className={`${BTN} shrink-0`} onClick={() => onCopy?.(text)}>
      {copied === text ? t('remoteAccess.copied') : t('remoteAccess.copy')}
    </button>
  );
  return (
    <div className="space-y-3" data-testid="remote-access-remote-view">
      <p className={MUTED}>{t('remoteAccess.remoteDescription')}</p>
      {/* R8a: only a paired REMOTE device may pair another; a same-PC browser
          never gets here, and the server refuses anything but 'remote'. */}
      {selfIsRemote && onPair ? (
        pair ? (
          <PairOfferBox
            pair={pair}
            secondsLeft={pairSecondsLeft(pair.expiresAt, now)}
            copyButton={copyButton}
            onCancel={() => onCancelPair?.()}
          />
        ) : (
          <button
            type="button"
            data-testid="remote-access-remote-pair"
            className={BTN_PRIMARY}
            disabled={busy}
            onClick={onPair}
          >
            {t('remoteAccess.pairNewDevice')}
          </button>
        )
      ) : null}
      <RemoteDeviceList
        devices={devices}
        busy={busy}
        onRevoke={onRevoke}
        onRevokeAll={onRevokeAll}
        locale={i18n.language}
        {...(selfIsRemote ? { revokeAllNote: t('remoteAccess.remoteRevokeAllSelf') } : {})}
      />
      {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}
    </div>
  );
}

function RemoteScreenDevices({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [devices, setDevices] = useState<RemoteDevice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [principal, setPrincipal] = useState<string | undefined>(undefined);
  const [pair, setPair] = useState<PairCode | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState<string | null>(null);
  // Device count when the pairing was shown: one more means it was used.
  const devicesAtPair = useRef<number | null>(null);

  const apply = useCallback((r: RemoteDevicesResult) => {
    const list = (r.remoteDevices ?? []) as RemoteDevice[];
    setDevices(list);
    if (devicesAtPair.current !== null && list.length > devicesAtPair.current) {
      devicesAtPair.current = null;
      setPair(null);
      setNotice(t('remoteAccess.paired'));
    }
  }, [t]);

  useEffect(() => {
    if (!pair) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [pair]);

  const startPair = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      const exit = await BrowserRuntime.runPromiseExit(pairRemoteDevice());
      if (exit._tag === 'Success' && exit.value.pairOffer) {
        devicesAtPair.current = devices?.length ?? 0;
        setNow(Date.now());
        setPair(exit.value.pairOffer);
      } else {
        setNotice(t('remoteAccess.pairFailed'));
      }
    } finally {
      setBusy(false);
    }
  }, [devices, t]);

  const refresh = useCallback(async () => {
    const exit = await BrowserRuntime.runPromiseExit(loadRemoteDevices());
    if (exit._tag === 'Success') apply(exit.value);
    else setNotice(t('remoteAccess.loadFailed'));
  }, [apply, t]);

  useEffect(() => {
    if (!isOpen) return;
    void refresh();
    void BrowserRuntime.runPromise(loadRequestPrincipal()).then(setPrincipal);
    const timer = setInterval(() => void refresh(), REMOTE_STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [isOpen, refresh]);

  const revoke = useCallback(
    async (call: () => ReturnType<typeof loadRemoteDevices>, ok: (r: RemoteDevicesResult) => string) => {
      setBusy(true);
      setNotice(null);
      try {
        const exit = await BrowserRuntime.runPromiseExit(call());
        if (exit._tag === 'Success') {
          apply(exit.value);
          setNotice(ok(exit.value));
        } else {
          setNotice(t('remoteAccess.revokeFailed'));
        }
      } finally {
        setBusy(false);
      }
    },
    [apply, t],
  );

  return (
    <RemoteScreenDevicesView
      devices={devices}
      busy={busy}
      notice={notice}
      selfIsRemote={principal === 'remote'}
      onRevoke={(id) => void revoke(() => revokeRemoteDevice(id), () => t('remoteAccess.revokedOne'))}
      onRevokeAll={() =>
        void revoke(revokeAllRemoteDevices, (r) => t('remoteAccess.revokedAll', { count: r.revoked ?? 0 }))
      }
      pair={pair}
      now={now}
      copied={copied}
      onPair={() => void startPair()}
      onCancelPair={() => {
        // No cancel call: the code lapses in five minutes on its own, and only
        // the office window may retire it early.
        devicesAtPair.current = null;
        setPair(null);
      }}
      onCopy={(text) =>
        void copyText(text).then((done) => {
          if (!done) return;
          setCopied(text);
          setTimeout(() => setCopied((c) => (c === text ? null : c)), 1_500);
        })
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

/** Desktop app: the full section. Anywhere else it is mounted (a remote
 *  screen — SettingsModal decides): the device list only. */
export function RemoteAccessSettings({ isOpen }: { isOpen: boolean }) {
  const [desktop] = useState(isDesktopApp);
  return desktop ? <DesktopRemoteAccess isOpen={isOpen} /> : <RemoteScreenDevices isOpen={isOpen} />;
}
