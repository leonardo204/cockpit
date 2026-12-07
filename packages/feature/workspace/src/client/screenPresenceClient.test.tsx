import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { shouldNotifyHere } from './screenPresence';
import { BrowserNotificationSettings } from './BrowserNotificationSettings';

/**
 * browser-access BA-6 (R18–R21), client half: asking the referee, the fallbacks
 * when it cannot be reached, the hook's wiring, and the browser permission UI.
 */

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shouldNotifyHere', () => {
  it('returns what the referee says', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ notify: true }))));
    expect(await shouldNotifyHere({ screenId: 'b', kind: 'browser' })).toBe(true);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ notify: false }))));
    expect(await shouldNotifyHere({ screenId: 'a', kind: 'app' })).toBe(false);
  });

  it('unreachable referee: the app still notifies, a browser stays quiet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await shouldNotifyHere({ screenId: 'a', kind: 'app' })).toBe(true);
    expect(await shouldNotifyHere({ screenId: 'b', kind: 'browser' })).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 500 })));
    expect(await shouldNotifyHere({ screenId: 'a', kind: 'app' })).toBe(true);
    expect(await shouldNotifyHere({ screenId: 'b', kind: 'browser' })).toBe(false);
  });
});

describe('useSessionDoneNotifications wiring', () => {
  const hook = readFileSync(join(__dirname, 'useSessionDoneNotifications.ts'), 'utf8');
  const workspace = readFileSync(join(__dirname, 'Workspace.tsx'), 'utf8');

  it('asks the referee and routes by screen kind', () => {
    expect(hook).toContain('shouldNotifyHere(here)');
    expect(hook).toMatch(/if \(here\.kind === 'app'\) notifySessionDone\(row, languageRef\.current\);\s*else showBrowserNotification\(row, tRef\.current\);/);
  });

  it('shows a browser notification only with permission, as one replaceable banner', () => {
    expect(hook).toMatch(/if \(browserNotifyPermission\(\) !== 'granted'\) return;/);
    expect(hook).toContain("tag: 'naby-session-done'");
  });

  it('the workspace reports presence and hands its screen to the hook', () => {
    expect(workspace).toContain('const screen = useScreenPresence();');
    expect(workspace).toMatch(/useSessionDoneNotifications\(\{\s*screen,/);
  });

  it('uses the desktop banner copy in both locales (R21)', () => {
    expect(i18n.getFixedT('ko')('browserAccess.notifyTitle')).toBe('나비가 알려드릴 게 있어요');
    expect(i18n.getFixedT('en')('browserAccess.notifyTitle')).toBe('naby has an update');
    expect(i18n.getFixedT('ko')('browserAccess.notifyBody', { label: 'X' })).toBe('작업이 끝났어요: X');
  });
});

describe('BrowserNotificationSettings', () => {
  const render = () =>
    renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <BrowserNotificationSettings />
      </I18nextProvider>,
    );

  it('offers the button only while permission is undecided', () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn() });
    expect(render()).toContain('data-testid="browser-notify-enable"');
    vi.stubGlobal('Notification', { permission: 'granted' });
    const granted = render();
    expect(granted).not.toContain('browser-notify-enable');
    expect(granted).toContain('알림이 켜져 있습니다');
    vi.stubGlobal('Notification', { permission: 'denied' });
    expect(render()).toContain('사이트 설정에서 허용하세요');
  });

  it('says so when the browser has no notification API', () => {
    expect(render()).toContain('알림을 띄울 수 없습니다');
  });
});
