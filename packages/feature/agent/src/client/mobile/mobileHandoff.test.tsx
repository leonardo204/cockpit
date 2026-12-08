import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { Effect } from 'effect';
import i18n from '@cockpit/shared-i18n';
import { shouldSendMobileRead, snapshotStatusOf } from './mobileRead';
import { MobileTelegramHint } from './MobileTelegramHint';
import { loadTelegramOn, markSessionRead } from '../effect/agentClient';

/** device-handoff on the phone page: read marking (R20, R22), presence (R3),
 *  push button hidden and the Telegram hint (R24, R25). */

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});
afterEach(() => vi.unstubAllGlobals());

describe('shouldSendMobileRead', () => {
  const base = { isActive: true, visible: true, running: false, sessionId: 's1' };
  it('reads an open, visible, finished conversation', () => {
    expect(shouldSendMobileRead(base)).toBe(true);
  });
  it('never from a hidden page, an off-screen chat, a running turn, or no session (R22)', () => {
    expect(shouldSendMobileRead({ ...base, visible: false })).toBe(false);
    expect(shouldSendMobileRead({ ...base, isActive: false })).toBe(false);
    expect(shouldSendMobileRead({ ...base, running: true })).toBe(false);
    expect(shouldSendMobileRead({ ...base, sessionId: null })).toBe(false);
  });
});

describe('snapshotStatusOf', () => {
  it('finds this session in a global-state snapshot', () => {
    const msg = { type: 'global-state', data: { sessions: [{ sessionId: 's1', status: 'unread' }] } };
    expect(snapshotStatusOf(msg, 's1')).toBe('unread');
    expect(snapshotStatusOf(msg, 's2')).toBeUndefined();
    expect(snapshotStatusOf({ type: 'ping' }, 's1')).toBeUndefined();
  });
});

describe('markSessionRead', () => {
  it('posts a compare-and-set read: normal only if unread', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await Effect.runPromise(markSessionRead('/p', 's1'));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/global-state');
    expect(JSON.parse(init.body as string)).toEqual({ cwd: '/p', sessionId: 's1', status: 'normal', ifStatus: 'unread' });
  });
});

describe('loadTelegramOn', () => {
  const answer = (telegram: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, telegram }))));
  it('is on only when enabled and ready', async () => {
    answer({ enabled: true, ready: true });
    expect(await Effect.runPromise(loadTelegramOn())).toBe(true);
    answer({ enabled: true, ready: false });
    expect(await Effect.runPromise(loadTelegramOn())).toBe(false);
    answer({ enabled: false, ready: true });
    expect(await Effect.runPromise(loadTelegramOn())).toBe(false);
  });
});

describe('MobileTelegramHint', () => {
  const render = (telegramOn: boolean | undefined) =>
    renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MobileTelegramHint telegramOn={telegramOn} />
      </I18nextProvider>,
    );
  it('shows the one-line hint when Telegram is off (R25)', () => {
    const html = render(false);
    expect(html).toContain('data-testid="mobile-telegram-hint"');
    expect(html).toContain('자리에 없을 때 알림을 받으려면 사무실 PC 나비의 설정에서 텔레그램을 켜세요');
  });
  it('shows nothing when on, or while unknown', () => {
    expect(render(true)).toBe('');
    expect(render(undefined)).toBe('');
  });
  it('has an English string too', () => {
    expect(i18n.getFixedT('en')('mobile.telegramOffHint')).toMatch(/Telegram/);
  });
});

describe('phone page wiring', () => {
  it('the session list no longer offers web push, and shows the hint (R24, R25)', () => {
    const list = read('MobileSessionList.tsx');
    expect(list).not.toContain('usePushSubscription');
    expect(list).toContain('<MobileTelegramHint telegramOn={telegramOn} />');
  });
  it('the chat marks reads (R20)', () => {
    expect(read('MobileChat.tsx')).toContain(
      'useMobileMarkRead(cwd, { isActive, running: isRunning, sessionId: liveSessionId });',
    );
  });
  it('the phone page reports presence as `mobile` (R3)', () => {
    expect(read('MobileApp.tsx')).toContain("useScreenPresence('mobile');");
  });
});
