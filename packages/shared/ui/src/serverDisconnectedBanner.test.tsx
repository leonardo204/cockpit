import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { ServerDisconnectedBanner, SERVER_DISCONNECTED_GRACE_MS, serverDisconnectedText } from './ServerDisconnectedBanner';

/**
 * browser-access R12. The banner itself waits on a closed socket, so a static
 * render (no socket, no timers) must draw nothing; the rules that make it
 * speak are asserted on the source. Copy is checked in both locales.
 */

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

describe('ServerDisconnectedBanner', () => {
  it('draws nothing on first render — it never flashes before the socket has closed', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ServerDisconnectedBanner />
      </I18nextProvider>,
    );
    expect(html).toBe('');
  });

  it('waits a few seconds, watches global-state, and never speaks in the desktop app', () => {
    const src = readFileSync(join(__dirname, 'ServerDisconnectedBanner.tsx'), 'utf8');
    expect(SERVER_DISCONNECTED_GRACE_MS).toBeGreaterThanOrEqual(2_000);
    expect(src).toContain("useWebSocketOpen('/ws/global-state')");
    expect(src).toContain('useState(isDesktopApp)');
    expect(src).toMatch(/if \(desktop \|\| open !== false\)/);
  });

  it('tells the user what to do, in both locales', () => {
    expect(i18n.getFixedT('ko')('browserAccess.disconnected')).toContain("'브라우저에서 열기'");
    expect(i18n.getFixedT('en')('browserAccess.disconnected')).toContain('Open in Browser');
  });

  it('is mounted in the workspace and the mobile app', () => {
    const root = join(__dirname, '..', '..', '..', 'feature');
    expect(readFileSync(join(root, 'workspace', 'src', 'client', 'Workspace.tsx'), 'utf8')).toContain('<ServerDisconnectedBanner />');
    expect(readFileSync(join(root, 'agent', 'src', 'client', 'mobile', 'MobileApp.tsx'), 'utf8')).toContain('<ServerDisconnectedBanner />');
  });
});

describe('ServerDisconnectedBanner on a remote screen (remote-access R21)', () => {
  const ko = () => i18n.getFixedT('ko');
  const en = () => i18n.getFixedT('en');

  it('a same-PC browser keeps the stage-1 "open it again" text', () => {
    expect(serverDisconnectedText(ko(), { remote: false, lastAliveAt: 1 })).toContain("'브라우저에서 열기'");
  });

  it('a remote screen says the office PC is not responding, and when it last answered', () => {
    const at = new Date(2026, 11, 7, 18, 5).getTime();
    const text = serverDisconnectedText(ko(), { remote: true, lastAliveAt: at, locale: 'ko' });
    expect(text).toContain('사무실 PC가 응답하지 않습니다');
    expect(text).toContain('마지막 응답:');
    expect(text).not.toContain('브라우저에서 열기');
    expect(serverDisconnectedText(en(), { remote: true, lastAliveAt: at, locale: 'en' })).toContain(
      'The office PC is not responding.',
    );
  });

  it('a remote screen that never reached the server says only that it is not responding', () => {
    const text = serverDisconnectedText(ko(), { remote: true });
    expect(text).toContain('사무실 PC가 응답하지 않습니다');
    expect(text).not.toContain('마지막 응답');
  });

  it('reads the remote decision once and the last-answered time from the shared socket', () => {
    const src = readFileSync(join(__dirname, 'ServerDisconnectedBanner.tsx'), 'utf8');
    expect(src).toContain('useState(isRemoteScreen)');
    expect(src).toContain('getWebSocketLastAliveAt(GLOBAL_STATE_WS)');
    const ws = readFileSync(join(__dirname, 'useWebSocket.ts'), 'utf8');
    // pings count: a quiet but live server still answers.
    expect(ws).toMatch(/ws\.onmessage = \(e\) => \{\s*lastAlive\.set\(url, Date\.now\(\)\);/);
  });
});
