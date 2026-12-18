import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopNotifySettingsBridge, notifyStatusKey, type DesktopNotifyState } from './DesktopNotificationSettings';
import { filterSettingsNav, SETTINGS_NAV } from './settingsNav';

const base: DesktopNotifyState = { supported: true, enabled: true, permission: 'unknown', canOpenSystemSettings: true };
const g = globalThis as { window?: unknown };

describe('Settings › General › System notifications', () => {
  afterEach(() => {
    delete g.window;
  });

  it('says what the OS did with the last banner', () => {
    expect(notifyStatusKey({ ...base, permission: 'allowed' })).toBe('desktopNotify.statusAllowed');
    expect(notifyStatusKey({ ...base, permission: 'blocked' })).toBe('desktopNotify.statusBlocked');
    expect(notifyStatusKey(base)).toBe('desktopNotify.statusUnknown');
    expect(notifyStatusKey({ ...base, supported: false })).toBe('desktopNotify.statusUnsupported');
  });

  it('has words for every status in both languages', () => {
    const root = join(__dirname, '../../../../shared/i18n/locales');
    for (const loc of ['ko', 'en']) {
      const dict = JSON.parse(readFileSync(join(root, `${loc}.json`), 'utf8')) as { desktopNotify: Record<string, string> };
      for (const k of ['title', 'statusAllowed', 'statusBlocked', 'statusUnknown', 'statusUnsupported', 'enabled', 'test', 'openSystem', 'updateApp']) {
        expect(dict.desktopNotify[k], k).toBeTruthy();
      }
    }
  });

  it('uses the bridge only when this desktop build has the settings half', () => {
    expect(desktopNotifySettingsBridge()).toBeUndefined();
    g.window = { naby: { notifications: { sessionDone: () => Promise.resolve() } } };
    expect(desktopNotifySettingsBridge()).toBeUndefined();
    const fn = () => Promise.resolve({ ok: true, value: base });
    g.window = { naby: { notifications: { state: fn, setEnabled: fn, test: fn, openSystemSettings: fn } } };
    expect(desktopNotifySettingsBridge()).toBeDefined();
  });

  it('is on the General page of the desktop app, and search finds it', () => {
    const src = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
    const general = src.slice(src.indexOf("section === 'general'"), src.indexOf("section === 'provider'"));
    expect(general).toMatch(/isDesktopApp\(\) \? \(\s*<SettingsSection title=\{t\('desktopNotify\.title'\)\}>\s*<DesktopNotificationSettings \/>/);
    const ids = filterSettingsNav(SETTINGS_NAV, '알림', () => '', () => true).flatMap((grp) => grp.items.map((i) => i.id));
    expect(ids).toContain('general');
  });
});
