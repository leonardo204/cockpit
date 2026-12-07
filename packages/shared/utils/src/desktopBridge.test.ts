import { afterEach, describe, expect, it } from 'vitest';
import { desktopBridge, isDesktopApp, isRemoteScreen } from './desktopBridge';

// browser-access R15: one answer to "desktop app or browser?". Node has no
// `window`, so each case installs the shape it needs and removes it after.

const g = globalThis as unknown as { window?: unknown };
afterEach(() => {
  delete g.window;
});

function frame(naby: unknown, parent?: unknown): Record<string, unknown> {
  const w: Record<string, unknown> = { naby };
  w.parent = parent ?? w; // a top-level window is its own parent
  return w;
}

describe('desktopBridge / isDesktopApp', () => {
  it('is a browser when there is no window at all (server render)', () => {
    expect(desktopBridge()).toBeUndefined();
    expect(isDesktopApp()).toBe(false);
  });

  it('is a browser when the top window has no bridge', () => {
    g.window = frame(undefined);
    expect(isDesktopApp()).toBe(false);
  });

  it("returns this frame's bridge in the desktop app", () => {
    const bridge = { fsOps: {} };
    g.window = frame(bridge);
    expect(desktopBridge()).toBe(bridge);
    expect(isDesktopApp()).toBe(true);
  });

  it("falls back to the parent's bridge in the startup /project iframe", () => {
    const bridge = { notifications: {} };
    g.window = frame(undefined, frame(bridge));
    expect(desktopBridge()).toBe(bridge);
    expect(isDesktopApp()).toBe(true);
  });

  it('stays a browser in an iframe whose parent has no bridge either', () => {
    g.window = frame(undefined, frame(undefined));
    expect(isDesktopApp()).toBe(false);
  });

  it('treats a cross-origin parent as not ours', () => {
    const parent = {};
    Object.defineProperty(parent, 'naby', {
      get() {
        throw new Error('SecurityError: cross-origin');
      },
    });
    g.window = frame(undefined, parent);
    expect(isDesktopApp()).toBe(false);
  });
});

describe('isRemoteScreen (remote-access R21, R26)', () => {
  const at = (hostname: string, naby?: unknown) => {
    const w = frame(naby);
    w.location = { hostname };
    g.window = w;
  };

  it('is not remote during a server render', () => {
    expect(isRemoteScreen()).toBe(false);
  });

  it('is not remote in the desktop app, whatever the host', () => {
    at('office.tail1234.ts.net', { fsOps: {} });
    expect(isRemoteScreen()).toBe(false);
  });

  it('is not remote in a same-PC browser on a loopback name', () => {
    for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', '::1', '[::1]']) {
      at(host);
      expect(isRemoteScreen(), host).toBe(false);
    }
  });

  it('is remote in a browser that came in through the Tailscale address', () => {
    at('office.tail1234.ts.net');
    expect(isRemoteScreen()).toBe(true);
  });

  it('is not remote when the window has no location to read', () => {
    g.window = frame(undefined);
    expect(isRemoteScreen()).toBe(false);
  });
});
