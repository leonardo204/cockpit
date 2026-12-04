import { describe, it, expect } from 'vitest';
import { APP_UI_LANGUAGE_KEY, resolveAppLanguage, writeUiLanguage } from './appLanguage';

describe('resolveAppLanguage (multi-agent-chat §8.13 R9.8)', () => {
  it('an explicit setting wins, then what the UI reported, then the system locale', () => {
    expect(resolveAppLanguage('en', 'ko', 'ko_KR.UTF-8')).toBe('en');
    expect(resolveAppLanguage('ko', 'en', 'en_US')).toBe('ko');
    expect(resolveAppLanguage('auto', 'ko', 'en_US')).toBe('ko');
    expect(resolveAppLanguage(undefined, undefined, 'ko_KR.UTF-8')).toBe('ko');
    expect(resolveAppLanguage('auto', 'fr', 'en-US')).toBe('en');
  });

  it('writeUiLanguage stores only ko / en', () => {
    const rows = new Map<string, string>();
    const store = { setSetting: (k: string, v: string) => void rows.set(k, v) };
    expect(writeUiLanguage(store, 'fr')).toBe(false);
    expect(rows.size).toBe(0);
    expect(writeUiLanguage(store, 'ko')).toBe(true);
    expect(rows.get(APP_UI_LANGUAGE_KEY)).toBe('ko');
  });
});
