// The ONE answer to "is this screen the desktop app, or a plain browser?"
// (browser-access R15).
//
// The desktop app's preload exposes `window.naby`. A browser that reached the
// same server (browser-access stage 1, remote-access stage 2) has none, and
// every screen that reaches for an Electron-only capability — provider keys,
// updates, Finder actions, OS notifications — must degrade the same way. Ten
// call sites each probing `window.naby` with their own rule is how one of them
// ends up believing the wrong thing, so they all ask here.
//
// THE /project IFRAME. Electron does not run the preload in the iframe the
// workspace loads at startup (see nabyBridgeShim.ts), so a frame without its
// own bridge falls back to its same-origin parent's. In a browser the parent
// has none either, so the answer stays "browser" there too.

type BridgeHost = { naby?: unknown; parent?: unknown };

/** The preload bridge — this frame's, else the same-origin parent's — or
 *  undefined outside the desktop app. `T` is the subset the caller uses. */
export function desktopBridge<T = Record<string, unknown>>(): T | undefined {
  // Through globalThis rather than `window`: this module also compiles where the
  // DOM lib is absent (the root tsconfig pulls it in via spikes).
  const self = (globalThis as { window?: BridgeHost }).window;
  if (!self) return undefined;
  if (self.naby) return self.naby as T;
  try {
    const parent = self.parent as BridgeHost | undefined;
    if (parent && parent !== (self as unknown)) return (parent.naby as T | undefined) ?? undefined;
  } catch {
    // a cross-origin parent: not ours
  }
  return undefined;
}

/** True inside the naby desktop app (window or its iframes); false in a browser. */
export function isDesktopApp(): boolean {
  return desktopBridge() !== undefined;
}

/** Hostnames that mean "this same machine" (browser-access stage 1). `::1`
 *  appears bracketed in `location.hostname`. */
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * True on a REMOTE screen (remote-access stage 2): a plain browser that reached
 * naby through another host name — the office PC's Tailscale address — rather
 * than this machine's loopback. False in the desktop app, in a same-PC browser,
 * and during a server render.
 */
export function isRemoteScreen(): boolean {
  if (isDesktopApp()) return false;
  // Through globalThis rather than `window`: this module also compiles where
  // the DOM lib is absent, and a server render has no window at all.
  const w = (globalThis as { window?: { location?: { hostname?: unknown } } }).window;
  const host = w?.location?.hostname;
  if (typeof host !== 'string' || host === '') return false;
  return !LOOPBACK_HOSTNAMES.has(host.toLowerCase());
}
