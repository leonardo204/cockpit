import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { SyncSettingsPanel } from './SyncSettingsPanel';
import type { SyncStatusView } from './effect/syncClient';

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
    expect(src).toContain("NAV_SECTIONS.filter((s) => s.id !== 'sync' || syncStatus?.preview === true)");
    expect(src).not.toMatch(/\{NAV_SECTIONS\.map/);
  });
});
