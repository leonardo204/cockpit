import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import type { RemoteAccessStatus, RemoteDevice } from '../../../../../../dist/naby-runtime.mjs';
import {
  RemoteAccessPanel,
  RemoteScreenDevicesView,
  type PairCode,
  type RemoteAccessPanelActions,
} from './RemoteAccessSettings';
import {
  awayChecklist,
  formatCountdown,
  keyExpiryOf,
  pairSecondsLeft,
  qrDataUri,
  tailscaleRows,
} from './remoteAccessView';

/**
 * Settings → Remote access (remote-access RA-4: R14, R18–R20, R29, R30).
 * The shell has no DOM harness: the panel is rendered statically from a
 * status fixture, one per Tailscale combination, and the wiring is asserted on
 * the source.
 */

const NOW = Date.UTC(2026, 11, 7, 9, 0);
const DAY = 86_400_000;
const noop = () => {};
const actions: RemoteAccessPanelActions = {
  onToggle: noop,
  onCopy: noop,
  onOpenAtLogin: noop,
  onDismissLoginOffer: noop,
  onPair: noop,
  onCancelPair: noop,
  onRevoke: noop,
  onRevokeAll: noop,
};

const phone: RemoteDevice = {
  id: 'd1',
  name: 'My phone',
  pairedAt: NOW - 3 * DAY,
  lastSeenAt: NOW - DAY,
  lastNode: 'iphone-15',
  expiresAt: NOW + 29 * DAY,
};

function status(over: Partial<RemoteAccessStatus> = {}, ts: Partial<RemoteAccessStatus['tailscale']> = {}, power: Partial<RemoteAccessStatus['power']> = {}): RemoteAccessStatus {
  return {
    enabled: true,
    state: 'on',
    tailscale: {
      installed: true,
      running: true,
      loginName: 'me@example.com',
      dnsName: 'office.tail1234.ts.net',
      magicDns: true,
      httpsCerts: true,
      keyExpiry: new Date(NOW + 40 * DAY).toISOString(),
      ...ts,
    },
    url: 'https://office.tail1234.ts.net:8443',
    serve: { httpsPort: 8443, localPort: 51234, pointsAtCurrentPort: true },
    power: {
      platform: 'darwin',
      blockerHeld: true,
      onBattery: false,
      isLaptop: true,
      sleepDisabled: true,
      ...power,
    },
    openAtLogin: true,
    devices: [phone],
    ...over,
  };
}

const NOT_INSTALLED = status(
  { state: 'error', problem: 'not-installed', url: undefined, devices: [] },
  { installed: false, running: false, loginName: undefined, dnsName: undefined, magicDns: undefined, httpsCerts: undefined, keyExpiry: undefined },
);
const LOGGED_OUT = status(
  { state: 'error', problem: 'logged-out', url: undefined },
  { running: false, loginName: undefined },
);
const FUNNEL_ON = status({ state: 'error', problem: 'funnel-on' });

function render(
  s: RemoteAccessStatus | null,
  opts: { pair?: PairCode; loginOffer?: boolean; lang?: string; now?: number } = {},
): string {
  void i18n.changeLanguage(opts.lang ?? 'ko');
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <RemoteAccessPanel
        status={s}
        now={opts.now ?? NOW}
        pair={opts.pair ?? null}
        loginOffer={opts.loginOffer ?? false}
        busy={false}
        notice={null}
        copied={null}
        actions={actions}
      />
    </I18nextProvider>,
  );
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const ok = (html: string, id: string) => new RegExp(`data-testid="${id}" data-ok="(true|false)"`).exec(html)?.[1];

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

describe('Tailscale status combinations (R30, R20)', () => {
  it('not installed: only the install row, with what to do, and the problem line', () => {
    const html = render(NOT_INSTALLED);
    expect(ok(html, 'ts-row-installed')).toBe('false');
    expect(html).not.toContain('ts-row-account');
    expect(text(html)).toContain('tailscale.com/download에서 Tailscale을 설치하고 로그인하세요.');
    expect(html).toContain('data-problem="not-installed"');
    expect(text(html)).toContain('Tailscale 설정이 끝나면 접속 주소가 나타납니다.');
  });

  it('logged out: the account row is red with a sign-in hint', () => {
    const html = render(LOGGED_OUT);
    expect(ok(html, 'ts-row-installed')).toBe('true');
    expect(ok(html, 'ts-row-account')).toBe('false');
    expect(html).toContain('data-testid="ts-hint-account"');
    expect(text(html)).toContain('로그인하지 않음');
    expect(text(html)).toContain('Tailscale에 로그인하지 않아 원격 접속을 열지 못합니다.');
  });

  it('funnel on: the exact R4 sentence and how to turn Funnel off on the naby port', () => {
    const html = render(FUNNEL_ON);
    expect(html).toContain('data-problem="funnel-on"');
    expect(text(html)).toContain('인터넷에 공개된 상태라 원격 접속을 열지 않습니다');
    expect(text(html)).toContain('tailscale funnel --https=8443 off');
  });

  it('MagicDNS and HTTPS off each carry their own one-line fix', () => {
    const html = render(status({ state: 'error', problem: 'no-https' }, { magicDns: false, httpsCerts: false }));
    expect(ok(html, 'ts-row-magicDns')).toBe('false');
    expect(ok(html, 'ts-row-https')).toBe('false');
    expect(text(html)).toContain('DNS 페이지에서 MagicDNS를 켜세요');
    expect(text(html)).toContain('DNS 페이지에서 HTTPS Certificates를 켜세요');
  });

  it('healthy: every row green, the account shown, the address with a copy button', () => {
    const html = render(status());
    for (const id of ['installed', 'account', 'magicDns', 'https', 'keyExpiry']) {
      expect(ok(html, `ts-row-${id}`), id).toBe('true');
    }
    expect(html).toContain('me@example.com');
    expect(html).not.toContain('remote-access-problem');
    expect(html).toContain('https://office.tail1234.ts.net:8443');
    expect(html).toContain('data-testid="remote-access-url-copy"');
    expect(text(html)).toContain('켜짐 — 접속을 받고 있습니다.');
  });

  it('key expiry: days left, and the admin-console guidance with Tailscale\'s own caveat', () => {
    const t = text(render(status()));
    expect(t).toContain('40일 남음');
    expect(t).toContain('Disable key expiry');
    expect(t).toContain('항상 켜 두는 신뢰할 수 있는 기기에만');
  });

  it('key expiry disabled: no guidance', () => {
    const html = render(status({}, { keyExpiry: null }));
    expect(text(html)).toContain('만료 꺼짐');
    expect(html).not.toContain('ts-hint-keyExpiry');
  });

  it('the R30 order: switch, Tailscale, address, power, devices', () => {
    const html = render(status());
    const order = [
      'remote-access-toggle',
      'remote-access-tailscale',
      'remote-access-url',
      'remote-access-power',
      'remote-access-open-at-login',
      'remote-access-pair-start',
      'remote-device-list',
    ].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});

describe('power (R18, R18a, R18b, R18c)', () => {
  it('says the blocker is held, and always shows the lid line on a laptop with both ways out', () => {
    const t = text(render(status()));
    expect(t).toContain('자동 잠자기 막는 중');
    expect(t).toContain('덮개를 닫거나 직접 잠자기를 누르면 접속이 끊깁니다.');
    expect(t).toContain('덮개를 연 채 화면만 잠급니다');
    expect(t).toContain('클램셸 모드');
  });

  it('a desktop machine gets no lid line', () => {
    const html = render(status({}, {}, { isLaptop: false }));
    expect(html).not.toContain('remote-access-lid');
    expect(html).not.toContain('check-lid');
  });

  it('shows the pmset commands to copy, with the heat/battery warning right beside them', () => {
    const html = render(status());
    const cmds = html.slice(html.indexOf('remote-access-sleep-cmd'));
    expect(cmds).toContain('sudo pmset -a disablesleep 1');
    expect(cmds).toContain('sudo pmset -a disablesleep 0');
    expect(cmds.indexOf('remote-access-sleep-warning')).toBeGreaterThan(0);
    expect(text(html)).toContain('열이 나고 배터리가 닳습니다');
  });

  it('SleepDisabled state, and "turn it off before the bag" on battery', () => {
    expect(text(render(status({}, {}, { sleepDisabled: false })))).toContain('덮개를 닫으면 잠듦');
    const onBattery = render(status({}, {}, { sleepDisabled: true, onBattery: true }));
    expect(text(onBattery)).toContain('덮개를 닫아도 깨어 있음');
    expect(onBattery).toContain('data-testid="remote-access-bag-warning"');
    expect(text(onBattery)).toContain('가방에 넣기 전에 끄세요');
    expect(render(status({}, {}, { sleepDisabled: true, onBattery: false }))).not.toContain('remote-access-bag-warning');
  });

  it('off macOS: neither the pmset commands nor the SleepDisabled line', () => {
    const html = render(status({}, {}, { platform: 'win32', sleepDisabled: undefined }));
    expect(html).not.toContain('remote-access-sleep-cmd');
    expect(html).not.toContain('remote-access-sleep-state');
    expect(html).not.toContain('check-lid');
    expect(text(html)).toContain('Windows 업데이트');
  });

  it('checklist: all green when ready to leave', () => {
    const html = render(status());
    for (const id of ['power', 'blocker', 'lid', 'tailscale', 'serve']) expect(ok(html, `check-${id}`), id).toBe('true');
    expect(html).not.toContain('remote-access-battery-warning');
  });

  it('checklist: red rows and the battery warning when not', () => {
    const html = render(
      status(
        { serve: { httpsPort: 8443, localPort: 1, pointsAtCurrentPort: false } },
        { running: false },
        { onBattery: true, blockerHeld: false, sleepDisabled: false },
      ),
    );
    for (const id of ['power', 'blocker', 'lid', 'tailscale', 'serve']) expect(ok(html, `check-${id}`), id).toBe('false');
    expect(text(html)).toContain('전원을 연결하지 않으면 배터리가 다 닳는 순간 끊깁니다.');
  });
});

describe('start at login (R19) and notifications (R29)', () => {
  it('offers start-at-login right after the switch went on, only while it is off', () => {
    expect(render(status({ openAtLogin: false }), { loginOffer: true })).toContain('remote-access-login-offer');
    expect(render(status({ openAtLogin: true }), { loginOffer: true })).not.toContain('remote-access-login-offer');
    expect(render(status({ openAtLogin: false }))).not.toContain('remote-access-login-offer');
  });

  it('states the before-login limit, the macOS update guidance and the Telegram hint', () => {
    const t = text(render(status()));
    expect(t).toContain('로그인하기 전까지 나비가 뜰 수 없고');
    expect(t).toContain('macOS 업데이트 설치');
    expect(t).toContain('텔레그램 채널을 켜 두세요');
  });
});

describe('pairing (R8) and devices (R14)', () => {
  const pair: PairCode = {
    url: 'https://office.tail1234.ts.net:8443/?pair=abc',
    shortCode: 'K7QM-3XPA',
    expiresAt: NOW + 5 * 60_000,
    qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>',
  };

  it('pairing is offered only while serving', () => {
    expect(render(status())).not.toMatch(/data-testid="remote-access-pair-start"[^>]*disabled=""/);
    expect(render(FUNNEL_ON)).toMatch(/data-testid="remote-access-pair-start"[^>]*disabled=""/);
  });

  it('shows the QR as an image, the URL, the countdown and a cancel', () => {
    const html = render(status(), { pair, now: NOW + 60_000 });
    expect(html).toContain('data-testid="remote-access-qr"');
    expect(html).toContain(`src="${qrDataUri(pair.qrSvg).replace(/&/g, '&amp;')}"`);
    // The SVG markup is never inlined into the page.
    expect(html).not.toContain('<svg');
    expect(html).toContain(pair.url.replace(/&/g, '&amp;'));
    expect(text(html)).toContain('4:00 뒤 만료');
    expect(html).toContain('data-testid="remote-access-pair-cancel"');
    expect(html).not.toContain('remote-access-pair-start');
  });

  it('shows the short code to type on a device that cannot scan (R8a)', () => {
    const html = render(status(), { pair, now: NOW + 60_000 });
    expect(html).toContain('data-testid="remote-access-pair-short"');
    expect(text(html)).toContain('K7QM-3XPA');
  });

  it('an expired code says so and hides the QR', () => {
    const html = render(status(), { pair, now: pair.expiresAt + 1 });
    expect(html).not.toContain('remote-access-qr');
    expect(text(html)).toContain('연결 코드가 만료되었습니다');
  });

  it('lists each device with its dates and node, and per-device plus all disconnect', () => {
    const html = render(status());
    expect(html).toContain('My phone');
    expect(text(html)).toContain('Tailscale 기기 iphone-15');
    expect(text(html)).toContain('마지막 접속');
    expect(text(html)).toContain('만료');
    expect(html).toContain('data-testid="remote-device-revoke"');
    expect(text(html)).toContain('연결 끊기');
    expect(text(html)).toContain('모든 기기 끊기');
  });

  it('has its copy in English too', () => {
    const t = text(render(status(), { lang: 'en' }));
    expect(t).toContain('Turn on remote access');
    expect(t).toContain('Before you step away');
    expect(t).toContain('Disconnect all devices');
  });
});

describe('remote screen: the device list only, over HTTP (R14)', () => {
  const view = (selfIsRemote: boolean, devices: RemoteDevice[] | null = [phone]) => {
    void i18n.changeLanguage('ko');
    return renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <RemoteScreenDevicesView
          devices={devices}
          busy={false}
          notice={null}
          selfIsRemote={selfIsRemote}
          onRevoke={noop}
          onRevokeAll={noop}
        />
      </I18nextProvider>,
    );
  };

  it('shows devices and disconnect buttons, and nothing of the desktop section', () => {
    const html = view(true);
    expect(html).toContain('My phone');
    expect(html).toContain('remote-device-revoke');
    expect(html).not.toContain('remote-access-toggle');
    expect(html).not.toContain('remote-access-pair');
    expect(html).not.toContain('remote-access-power');
    expect(text(html)).toContain('모든 기기를 끊으면 지금 이 기기도 끊깁니다');
  });

  it('a paired remote screen can start pairing another device (R8a)', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <RemoteScreenDevicesView devices={[phone]} busy={false} notice={null} selfIsRemote onRevoke={noop} onRevokeAll={noop} onPair={noop} />
      </I18nextProvider>,
    );
    expect(html).toContain('data-testid="remote-access-remote-pair"');
    expect(text(html)).toContain('새 기기 연결');
  });

  it('a same-PC browser gets no pairing button', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <RemoteScreenDevicesView devices={[phone]} busy={false} notice={null} selfIsRemote={false} onRevoke={noop} onRevokeAll={noop} onPair={noop} />
      </I18nextProvider>,
    );
    expect(html).not.toContain('remote-access-remote-pair');
  });

  it('shows the live pairing with its short code on the remote screen', () => {
    const pair: PairCode = {
      url: 'https://office.tail1234.ts.net:8443/?device-pair=abc',
      shortCode: 'K7QM-3XPA',
      expiresAt: 10 * 60_000,
      qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    };
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <RemoteScreenDevicesView devices={[phone]} busy={false} notice={null} selfIsRemote onRevoke={noop} onRevokeAll={noop} onPair={noop} pair={pair} now={6 * 60_000} />
      </I18nextProvider>,
    );
    expect(text(html)).toContain('K7QM-3XPA');
    expect(html).toContain('data-testid="remote-access-qr"');
    expect(html).not.toContain('remote-access-remote-pair');
  });

  it('an empty list says so and disables "disconnect all"', () => {
    const html = view(true, []);
    expect(text(html)).toContain('연결된 기기가 없습니다.');
    expect(html).toMatch(/data-testid="remote-device-revoke-all"[^>]*disabled=""/);
  });

  it('reads and revokes through /api/naby, never the preload bridge', () => {
    const src = readFileSync(join(__dirname, 'RemoteAccessSettings.tsx'), 'utf8');
    const remote = src.slice(src.indexOf('function RemoteScreenDevices('), src.indexOf('// Entry'));
    expect(remote).toContain('loadRemoteDevices()');
    expect(remote).toContain('revokeRemoteDevice(id)');
    expect(remote).toContain('revokeAllRemoteDevices');
    expect(remote).not.toContain('remoteAccessBridge()');
    const client = readFileSync(join(__dirname, 'effect', 'workspaceClient.ts'), 'utf8');
    expect(client).toContain('action: "remoteAccess.devices"');
    expect(client).toContain('action: "remoteAccess.revokeDevice", id');
    expect(client).toContain('action: "remoteAccess.revokeAll"');
  });
});

describe('placement and safety', () => {
  const modal = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
  const src = readFileSync(join(__dirname, 'RemoteAccessSettings.tsx'), 'utf8');

  it('sits on the Remote tab, in the desktop app and on remote screens only', () => {
    const remote = modal.slice(modal.indexOf("section === 'remote'"), modal.indexOf("section === 'agents'"));
    expect(remote).toMatch(
      /isDesktopApp\(\) \|\| isRemoteScreen\(\) \? \(\s*<SettingsSection title=\{t\('remoteAccess\.title'\)\}>\s*<RemoteAccessSettings isOpen=\{isOpen\} \/>/,
    );
  });

  it('never inlines the QR markup, and polls like browser support', () => {
    expect(src).not.toContain('dangerouslySetInnerHTML');
    expect(src).toContain('REMOTE_STATUS_POLL_MS = 5_000');
  });
});

describe('remoteAccessView', () => {
  it('key expiry', () => {
    expect(keyExpiryOf(null, NOW)).toEqual({ kind: 'off' });
    expect(keyExpiryOf(undefined, NOW)).toEqual({ kind: 'unknown' });
    expect(keyExpiryOf('garbage', NOW)).toEqual({ kind: 'unknown' });
    expect(keyExpiryOf(new Date(NOW - 1).toISOString(), NOW)).toEqual({ kind: 'expired' });
    expect(keyExpiryOf(new Date(NOW + DAY / 2).toISOString(), NOW)).toMatchObject({ kind: 'days', days: 1 });
  });

  it('an expired key is a red row', () => {
    const row = tailscaleRows(status({}, { keyExpiry: new Date(NOW - DAY).toISOString() }), NOW).find((r) => r.id === 'keyExpiry');
    expect(row).toEqual({ id: 'keyExpiry', ok: false, hint: 'hintKeyExpiry' });
  });

  it('checklist row set follows the machine', () => {
    expect(awayChecklist(status()).map((r) => r.id)).toEqual(['power', 'blocker', 'lid', 'tailscale', 'serve']);
    expect(awayChecklist(status({}, {}, { platform: 'win32', sleepDisabled: undefined })).map((r) => r.id)).toEqual([
      'power',
      'blocker',
      'tailscale',
      'serve',
    ]);
  });

  it('countdown', () => {
    expect(pairSecondsLeft(NOW + 300_000, NOW)).toBe(300);
    expect(pairSecondsLeft(NOW - 5, NOW)).toBe(0);
    expect(formatCountdown(300)).toBe('5:00');
    expect(formatCountdown(61)).toBe('1:01');
  });

  it('the QR becomes an image data URI', () => {
    expect(qrDataUri('<svg/>')).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E');
  });
});

describe('phones on a remote screen (R27)', () => {
  it('a narrow top-level viewport landing on / is sent to /m before first paint', () => {
    const boot = readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'public', 'boot.js'), 'utf8');
    expect(boot).toContain("window.matchMedia('(max-width: 767px)').matches");
    expect(boot).toContain("window.location.replace('/m' + window.location.search)");
  });

  it('the phone chat carries the approval prompt (R23)', () => {
    const chat = readFileSync(
      join(__dirname, '..', '..', '..', 'agent', 'src', 'client', 'mobile', 'MobileChat.tsx'),
      'utf8',
    );
    expect(chat).toContain('<ToolApprovalPrompt');
  });
});
