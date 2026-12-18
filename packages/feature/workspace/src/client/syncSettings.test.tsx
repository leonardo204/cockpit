import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { SyncSettingsPanel } from './SyncSettingsPanel';
import type { SyncStatusView } from './effect/syncClient';
import { syncStatusText, syncedAt } from './SyncStatusLine';

/**
 * Settings → Account and sync (plan-naby 2.2). Rendered statically per phase
 * (no DOM harness in the shell); the wiring is asserted on the source.
 */

const render = (status: SyncStatusView) =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <SyncSettingsPanel initial={status} />
    </I18nextProvider>,
  );

describe('SyncSettingsPanel', () => {
  it('signed out: one sign-in button', () => {
    const html = render({ preview: true, phase: 'signed-out' });
    expect(html).toContain('data-testid="sync-login"');
  });

  it('first device: the recovery code and the "I stored it" button', () => {
    const html = render({ preview: true, phase: 'recovery-code', email: 'kim@example.com', deviceName: 'Office Mac', recoveryCode: 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789' });
    expect(html).toContain('ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345-6789');
    expect(html).toContain('data-testid="sync-recovery-saved"');
  });

  it('a pending device asks for the registration code and offers the recovery code', () => {
    const html = render({ preview: true, phase: 'pending', email: 'kim@example.com' });
    expect(html).toContain('data-testid="sync-code-input"');
    expect(html).toContain('data-testid="sync-recovery-input"');
  });

  it('no emoji and no em dash in the Korean or English copy', () => {
    for (const lng of ['ko', 'en']) {
      const block = JSON.stringify(i18n.getResourceBundle(lng, 'translation').sync);
      expect(block).not.toMatch(/—|\p{Extended_Pictographic}/u);
    }
  });
});

describe('SettingsModal wiring', () => {
  const src = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
  it('lists the section only while the preview switch is on', () => {
    expect(src).toContain("(id) => id !== 'sync' || syncStatus?.preview === true");
    // Every nav renderer gets the filtered groups, never the full list.
    expect(src).not.toMatch(/SETTINGS_NAV\.map|groups=\{SETTINGS_NAV\}/);
  });
});

describe('when the last sync finished', () => {
  // Local-time dates, so the checks hold in any time zone.
  const now = new Date(2026, 11, 17, 15, 0).getTime();
  it('is a clock time today, not "just now"', () => {
    expect(syncedAt(new Date(2026, 11, 17, 14, 57).getTime(), now, 'ko')).toBe('오후 2:57');
    expect(syncedAt(new Date(2026, 11, 17, 9, 5).getTime(), now, 'en')).toBe('9:05 AM');
  });
  it('adds the date once it is another day', () => {
    expect(syncedAt(new Date(2026, 11, 16, 9, 5).getTime(), now, 'ko')).toBe('12월 16일 오전 9:05');
  });
  it('names the time in the status line', () => {
    const t = i18n.getFixedT('ko');
    expect(syncStatusText({ state: 'ok', at: new Date(2026, 11, 17, 14, 57).getTime() }, now, t, 'ko')).toBe('동기화를 마쳤어요 (오후 2:57)');
  });
});

describe('the sync status line', () => {
  const t = i18n.getFixedT('ko');
  const now = Date.UTC(2026, 11, 17, 10, 0);
  it('says each state in the words of skill-hub-sync §6', () => {
    expect(syncStatusText({ state: 'hidden' }, now, t)).toBeNull();
    expect(syncStatusText({ state: 'ok', at: now - 3 * 60_000 }, now, t)).toMatch(/^동기화를 마쳤어요 \(.+\)$/);
    expect(syncStatusText({ state: 'running', done: 12, total: 40 }, now, t)).toBe('동기화하고 있어요 (12/40)');
    expect(syncStatusText({ state: 'pending', count: 3 }, now, t)).toBe('올리지 않은 변경이 3건 있어요');
    expect(syncStatusText({ state: 'offline' }, now, t)).toBe('회사망에 연결되면 동기화해요');
    expect(syncStatusText({ state: 'relogin' }, now, t)).toBe('회사 계정으로 다시 로그인해 주세요');
    expect(syncStatusText({ state: 'approval' }, now, t)).toBe('기존 기기에서 이 기기를 승인해 주세요');
    expect(syncStatusText({ state: 'quota' }, now, t)).toBe('저장 공간이 부족해 올리지 못했어요');
    expect(syncStatusText({ state: 'update' }, now, t)).toBe('나비를 업데이트하면 동기화를 계속해요');
  });
  it('sits in the sidebar, above Settings, and opens the sync section', () => {
    const side = readFileSync(join(__dirname, 'ProjectSidebar.tsx'), 'utf8');
    expect(side).toContain('<SyncStatusLine onOpen={onOpenSyncSettings ?? onOpenSettings} collapsed={collapsed} />');
    expect(readFileSync(join(__dirname, 'Workspace.tsx'), 'utf8')).toContain("onOpenSyncSettings={() => openSettings('sync')}");
  });
});

describe('the active panel (plan-naby 2.4)', () => {
  it('has automatic sync, sync now, projects with the Teams note, and storage', () => {
    const html = render({ preview: true, phase: 'active', email: 'kim@example.com', deviceName: 'Office Mac' });
    for (const id of ['sync-auto', 'sync-run-now', 'sync-projects', 'sync-storage', 'sync-delete-account']) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain('Teams');
  });
  it('the recovery-code screen lets projects be turned off before the first upload', () => {
    const html = render({ preview: true, phase: 'recovery-code', recoveryCode: 'X' });
    expect(html).toContain('data-testid="sync-projects"');
  });
});

describe('Settings > About > Experimental', () => {
  it('has the device sync switch, desktop app only', () => {
    const src = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
    expect(src).toContain('data-testid="labs-device-sync"');
    expect(src).toContain("syncAction({ action: 'setPreview', on })");
  });
});
