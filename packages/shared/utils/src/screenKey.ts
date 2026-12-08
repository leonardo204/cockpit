// Stable per-screen key (device-handoff R1, R2).
//
// The desktop window is always `app`. Every browser (same-PC browser or a remote
// device) mints one random id the first time and keeps it in localStorage, so all
// tabs of one browser share a key and it survives reloads. The key only selects
// per-screen UI state on the server; it is never an authorisation input.
import { isDesktopApp } from './desktopBridge';

export const SCREEN_HEADER = 'x-naby-screen';
export const APP_SCREEN_KEY = 'app';
const STORAGE_KEY = 'naby.screenKey';
const BROWSER_KEY_RE = /^browser:[A-Za-z0-9_-]{8,64}$/;

/** True when `value` is a well-formed screen key. */
export function isScreenKey(value: unknown): value is string {
  return value === APP_SCREEN_KEY || (typeof value === 'string' && BROWSER_KEY_RE.test(value));
}

/** Server side: read the screen key from a header value; anything malformed is `app` (R2). */
export function screenKeyFrom(value: string | null | undefined): string {
  return isScreenKey(value) ? value : APP_SCREEN_KEY;
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void };
// Through globalThis: this module also compiles without the DOM lib.
const browserWindow = () => (globalThis as { window?: { localStorage: StorageLike } }).window;

let cached: string | undefined;

/** Client side: this screen's key. */
export function getScreenKey(): string {
  if (cached) return cached;
  const w = browserWindow();
  if (!w || isDesktopApp()) return (cached = APP_SCREEN_KEY);
  try {
    const stored = w.localStorage.getItem(STORAGE_KEY);
    if (isScreenKey(stored) && stored !== APP_SCREEN_KEY) return (cached = stored);
    const fresh = `browser:${randomId()}`;
    w.localStorage.setItem(STORAGE_KEY, fresh);
    return (cached = fresh);
  } catch {
    // Storage blocked (private mode): a per-load key still keeps this screen apart.
    return (cached = `browser:${randomId()}`);
  }
}

/** Test hook. */
export function resetScreenKeyCache(): void {
  cached = undefined;
}
