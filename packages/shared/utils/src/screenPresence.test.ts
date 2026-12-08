import { describe, expect, it } from 'vitest';
import {
  parseScreenReport,
  pickNotifier,
  recordScreenReport,
  SCREEN_PRESENCE_TTL_MS,
  shouldScreenNotify,
  type ScreenEntry,
  type ScreenReport,
} from './screenPresence';

// browser-access R18–R20: exactly one screen notifies.

function build(steps: Array<[ScreenReport, number]>): Map<string, ScreenEntry> {
  let reg = new Map<string, ScreenEntry>();
  for (const [r, at] of steps) reg = recordScreenReport(reg, r, at);
  return reg;
}
const app = (active: boolean): ScreenReport => ({ screenId: 'app-1', kind: 'app', active });
const browser = (active: boolean, permission: ScreenReport['permission'] = 'granted'): ScreenReport => ({
  screenId: 'br-1',
  kind: 'browser',
  active,
  permission,
});

describe('pickNotifier', () => {
  it('the app notifies when nothing is active', () => {
    const reg = build([[app(false), 0], [browser(false), 0]]);
    expect(pickNotifier(reg, 10)).toBe('app');
    expect(shouldScreenNotify(reg, { screenId: 'app-1', kind: 'app' }, 10)).toBe(true);
    expect(shouldScreenNotify(reg, { screenId: 'br-1', kind: 'browser' }, 10)).toBe(false);
  });

  it('an active browser with permission takes it, and the app stays quiet', () => {
    const reg = build([[app(false), 0], [browser(true), 5]]);
    expect(pickNotifier(reg, 10)).toBe('br-1');
    expect(shouldScreenNotify(reg, { screenId: 'app-1', kind: 'app' }, 10)).toBe(false);
    expect(shouldScreenNotify(reg, { screenId: 'br-1', kind: 'browser' }, 10)).toBe(true);
  });

  it('the most recently activated screen wins when both are active', () => {
    expect(pickNotifier(build([[browser(true), 1], [app(true), 2]]), 10)).toBe('app');
    expect(pickNotifier(build([[app(true), 1], [browser(true), 2]]), 10)).toBe('br-1');
  });

  it('a browser without permission is never picked — the app covers for it (R20)', () => {
    expect(pickNotifier(build([[browser(true, 'default'), 1]]), 10)).toBe('app');
    expect(pickNotifier(build([[browser(true, 'denied'), 1]]), 10)).toBe('app');
  });

  it('a browser that stopped reporting falls back to the app', () => {
    const reg = build([[browser(true), 0]]);
    expect(pickNotifier(reg, SCREEN_PRESENCE_TTL_MS - 1)).toBe('br-1');
    expect(pickNotifier(reg, SCREEN_PRESENCE_TTL_MS)).toBe('app');
  });

  it('a heartbeat while active does not reset when it became active', () => {
    const reg = build([[app(true), 1], [browser(true), 2], [app(true), 30]]);
    expect(pickNotifier(reg, 31)).toBe('br-1');
  });
});

describe('parseScreenReport', () => {
  it('accepts a well-formed report and drops an unknown permission', () => {
    expect(parseScreenReport({ screenId: 'x', kind: 'browser', active: true, permission: 'maybe' })).toEqual({
      screenId: 'x',
      kind: 'browser',
      active: true,
    });
  });
  it('refuses malformed input', () => {
    expect(parseScreenReport(null)).toBeUndefined();
    expect(parseScreenReport({ screenId: '', kind: 'app', active: true })).toBeUndefined();
    expect(parseScreenReport({ screenId: 'x'.repeat(65), kind: 'app', active: true })).toBeUndefined();
    expect(parseScreenReport({ screenId: 'x', kind: 'phone', active: true })).toBeUndefined();
    expect(parseScreenReport({ screenId: 'x', kind: 'app', active: 'yes' })).toBeUndefined();
  });
});

describe('remote screens (remote-access R28)', () => {
  // A remote screen is a plain browser to the referee: it reports kind
  // 'browser' (workspace/screenPresence.ts derives kind from isDesktopApp()
  // only), so the stage-1 rule already covers it. These pin that down.
  const remote = (active: boolean, permission: ScreenReport['permission'] = 'granted'): ScreenReport => ({
    screenId: 'remote-phone',
    kind: 'browser',
    active,
    permission,
  });

  it('a remote screen that is active with permission is the notifier, and the office app stays quiet', () => {
    const reg = build([[app(false), 0], [remote(true), 5]]);
    expect(pickNotifier(reg, 10)).toBe('remote-phone');
    expect(shouldScreenNotify(reg, { screenId: 'remote-phone', kind: 'browser' }, 10)).toBe(true);
    expect(shouldScreenNotify(reg, { screenId: 'app-1', kind: 'app' }, 10)).toBe(false);
  });

  it('nobody looking anywhere: the office app notifies (R29)', () => {
    const reg = build([[app(false), 0], [remote(false), 5]]);
    expect(pickNotifier(reg, 10)).toBe('app');
  });
});

describe('mobile screen (device-handoff R3)', () => {
  const phone = (active: boolean): ScreenReport => ({ screenId: 'ph-1', kind: 'mobile', active });
  it('is a valid report kind', () => {
    expect(parseScreenReport({ screenId: 'ph-1', kind: 'mobile', active: true })).toEqual(phone(true));
  });
  it('an active phone takes the notification without browser permission, so the app stays quiet', () => {
    const reg = build([[app(false), 0], [phone(true), 5]]);
    expect(pickNotifier(reg, 10)).toBe('ph-1');
    expect(shouldScreenNotify(reg, { screenId: 'app-1', kind: 'app' }, 10)).toBe(false);
  });
  it('an inactive phone leaves it to the app', () => {
    expect(pickNotifier(build([[app(false), 0], [phone(false), 5]]), 10)).toBe('app');
  });
});
