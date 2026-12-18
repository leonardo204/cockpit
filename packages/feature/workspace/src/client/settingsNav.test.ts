import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ko from '../../../../shared/i18n/locales/ko.json';
import en from '../../../../shared/i18n/locales/en.json';
import { filterSettingsNav, SETTINGS_NAV, SETTINGS_NAV_ITEMS } from './settingsNav';

/** The grouped Settings navigation with search (settings-ia-reorg §3.6, 2026-12-17). */

const lookup = (src: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), src);
const label = (i: { labelKey: string }) => String(lookup(ko, i.labelKey));
const all = () => true;

describe('settings navigation', () => {
  it('groups: top, 에이전트, 연결, bottom — every section once', () => {
    expect(SETTINGS_NAV.map((g) => g.titleKey ?? null)).toEqual([null, 'settings.groupAgent', 'settings.groupConnect', null]);
    expect(SETTINGS_NAV_ITEMS.map((i) => i.id)).toEqual([
      'general', 'sync', 'agents', 'scheduled', 'provider', 'memory', 'harness', 'permissions',
      'connections', 'teams', 'telegram', 'remote', 'voice', 'about',
    ]);
  });

  it('every label and group title exists in both languages', () => {
    for (const src of [ko, en]) {
      for (const i of SETTINGS_NAV_ITEMS) expect(lookup(src, i.labelKey), i.labelKey).toBeTypeOf('string');
      for (const g of SETTINGS_NAV) if (g.titleKey) expect(lookup(src, g.titleKey)).toBeTypeOf('string');
      for (const k of ['settings.search', 'settings.searchNone']) expect(lookup(src, k)).toBeTypeOf('string');
    }
  });

  it('search matches names and what is on the page, and drops empty groups', () => {
    const ids = (q: string) => filterSettingsNav(SETTINGS_NAV, q, label, all).flatMap((g) => g.items.map((i) => i.id));
    expect(ids('기억')).toEqual(['memory']);
    expect(ids('테마')).toEqual(['general']);
    expect(ids('tailscale')).toEqual(['remote']);
    expect(ids('색인')).toEqual(['teams']);
    expect(ids('API 키')).toEqual(['provider']);
    expect(ids('zzz')).toEqual([]);
    expect(filterSettingsNav(SETTINGS_NAV, '테마', label, all)).toHaveLength(1);
    expect(ids('')).toHaveLength(SETTINGS_NAV_ITEMS.length);
  });

  it('a hidden row stays hidden under search (the sync preview)', () => {
    const ids = filterSettingsNav(SETTINGS_NAV, '동기화', label, (id) => id !== 'sync').flatMap((g) => g.items.map((i) => i.id));
    expect(ids).not.toContain('sync');
  });

  it('desktop and phone both get the search box and the grouped list', () => {
    const src = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
    expect(src.match(/<SettingsNavSearch /g)).toHaveLength(2);
    expect(src.match(/<SettingsNavList /g)).toHaveLength(2);
    expect(src).toContain('data-testid="settings-page-title"');
  });

  it('the Settings window lifts the small type one step (settings-ia-reorg §3.7)', () => {
    const css = readFileSync(join(__dirname, '../../../../../src/app/globals.css'), 'utf8');
    expect(css).toMatch(/\[data-settings-layout\] \.text-xs \{\s*font-size: 0\.9286rem/);
    expect(css).toMatch(/\[data-settings-layout\] \.text-\\\[0\\\.714rem\\\] \{\s*font-size: 0\.9286rem/);
    expect(css).toMatch(/\[data-settings-layout\] \.text-sm \{\s*font-size: 1rem/);
  });
});
