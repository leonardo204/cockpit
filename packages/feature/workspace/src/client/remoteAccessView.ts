/**
 * Settings → Remote access — the pure half (specs/remote-access.md R18–R20,
 * R30). Everything the section decides from a RemoteAccessStatus lives here so
 * the decisions are tested without a DOM: which Tailscale rows are missing and
 * what to do about each, the node key's days left, and the "before you step
 * away" checklist.
 */

import type { RemoteAccessStatus } from '../../../../../../dist/naby-runtime.mjs';

const DAY_MS = 86_400_000;

export type KeyExpiry =
  | { kind: 'off' }
  | { kind: 'unknown' }
  | { kind: 'expired' }
  | { kind: 'days'; days: number; at: number };

/** R20. `null` = expiry disabled in the admin console; undefined = not known. */
export function keyExpiryOf(keyExpiry: string | null | undefined, now: number): KeyExpiry {
  if (keyExpiry === null) return { kind: 'off' };
  if (!keyExpiry) return { kind: 'unknown' };
  const at = Date.parse(keyExpiry);
  if (!Number.isFinite(at)) return { kind: 'unknown' };
  if (at <= now) return { kind: 'expired' };
  return { kind: 'days', days: Math.ceil((at - now) / DAY_MS), at };
}

export type TailscaleRowId = 'installed' | 'account' | 'magicDns' | 'https' | 'keyExpiry';

export interface TailscaleRow {
  id: TailscaleRowId;
  ok: boolean;
  /** i18n key (under remoteAccess.) for the one-line "what to do", when not ok. */
  hint?: string;
}

/**
 * R30 second bullet: installed, account, MagicDNS, HTTPS certs, key expiry.
 * Not installed → only that row: the others cannot be read and their hints
 * would all say "install it first" in different words.
 */
export function tailscaleRows(status: RemoteAccessStatus, now: number): TailscaleRow[] {
  const ts = status.tailscale;
  if (!ts.installed) return [{ id: 'installed', ok: false, hint: 'hintInstall' }];
  const signedIn = ts.running && !!ts.loginName;
  const key = keyExpiryOf(ts.keyExpiry, now);
  return [
    { id: 'installed', ok: true },
    signedIn ? { id: 'account', ok: true } : { id: 'account', ok: false, hint: 'hintLogin' },
    ts.magicDns ? { id: 'magicDns', ok: true } : { id: 'magicDns', ok: false, hint: 'hintMagicDns' },
    ts.httpsCerts ? { id: 'https', ok: true } : { id: 'https', ok: false, hint: 'hintHttps' },
    // An expiry date is not a fault, but it WILL cut access one day: the
    // guidance (R20) shows whenever the key can expire at all.
    key.kind === 'off' || key.kind === 'unknown'
      ? { id: 'keyExpiry', ok: true }
      : { id: 'keyExpiry', ok: key.kind === 'days', hint: 'hintKeyExpiry' },
  ];
}

export type ChecklistId = 'power' | 'blocker' | 'lid' | 'tailscale' | 'serve';

/**
 * R18a — one green/red row each. The lid row is macOS-laptop-only: R18c reads
 * `pmset`, and a machine with no lid has nothing to close.
 */
export function awayChecklist(status: RemoteAccessStatus): Array<{ id: ChecklistId; ok: boolean }> {
  const p = status.power;
  const rows: Array<{ id: ChecklistId; ok: boolean }> = [
    { id: 'power', ok: !p.onBattery },
    { id: 'blocker', ok: p.blockerHeld },
  ];
  if (showsSleepDisabled(status) && p.isLaptop) rows.push({ id: 'lid', ok: p.sleepDisabled === true });
  rows.push({ id: 'tailscale', ok: status.tailscale.running });
  rows.push({ id: 'serve', ok: status.serve.pointsAtCurrentPort });
  return rows;
}

/** R18c: the SleepDisabled line exists on macOS only, and only once read. */
export function showsSleepDisabled(status: RemoteAccessStatus): boolean {
  return status.power.platform === 'darwin' && status.power.sleepDisabled !== undefined;
}

/** R18c: lid-safe AND on battery — the laptop will cook in a bag. */
export function bagWarning(status: RemoteAccessStatus): boolean {
  return showsSleepDisabled(status) && status.power.sleepDisabled === true && status.power.onBattery;
}

/** Whole seconds until a pair code expires, never negative. */
export function pairSecondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/** 300 → "5:00". */
export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * The pair QR, as an <img> source. Main renders the SVG (the `qrcode`
 * package); as an image it cannot run script or reach the page, which inlining
 * the markup would allow.
 */
export function qrDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The R18b commands — shown and copied, never run by naby. */
export const SLEEP_DISABLE_ON = 'sudo pmset -a disablesleep 1';
export const SLEEP_DISABLE_OFF = 'sudo pmset -a disablesleep 0';
