import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { BrowserAccessSettings } from './BrowserAccessSettings';

/**
 * Settings → Connections → Browser support (browser-access BA-2: R1, R8).
 * Markup by static render; placement and gating as source assertions — the
 * shell has no DOM harness.
 */

const render = (lang: string) => {
  void i18n.changeLanguage(lang);
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <BrowserAccessSettings isOpen />
    </I18nextProvider>,
  );
};

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

describe('BrowserAccessSettings', () => {
  it('offers open and disconnect, with the disconnect disabled before a count is known', () => {
    const html = render('ko');
    expect(html).toContain('data-testid="browser-access-open"');
    expect(html).toContain('브라우저에서 열기');
    expect(html).toContain('브라우저 접속 끊기');
    expect(html).toMatch(/data-testid="browser-access-revoke"[^>]*disabled=""/);
  });

  it('has its copy in both locales', () => {
    expect(render('en')).toContain('Open in browser');
    expect(render('ko')).toContain('이 컴퓨터의 웹 브라우저에서 나비를 엽니다');
  });
});

describe('Browser support placement', () => {
  const modal = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');

  it('sits under Connections and is mounted only in the desktop app', () => {
    const connections = modal.slice(modal.indexOf("section === 'connections'"), modal.indexOf("section === 'agents'"));
    expect(connections).toMatch(
      /isDesktopApp\(\) \? \(\s*<SettingsSection title=\{t\('browserAccess\.title'\)\}>\s*<BrowserAccessSettings isOpen=\{isOpen\} \/>/,
    );
  });

  it('never holds the pair code — it only asks main to open the browser', () => {
    const src = readFileSync(join(__dirname, 'BrowserAccessSettings.tsx'), 'utf8');
    expect(src).not.toMatch(/pair=/);
    expect(src).not.toMatch(/window\.open|location\.href/);
  });
});
