// packages/feature/agent/src/server/lib/appLanguage.ts
//
// THE APP'S LANGUAGE, READ ON THE SERVER.
//
// The user picks it in Settings › Language (`~/.cockpit/settings.json`
// `language`: 'ko' | 'en' | 'auto'). The client resolves 'auto' from the
// browser and reports what it resolved (`app.language` → `app.uiLanguage`);
// a background job has no browser, so 'auto' reads that report, and only
// without one falls back to this machine's locale.
//
// Used where naby WRITES something the user will keep in their own words —
// e.g. a recommended participant's name, description and instructions
// (multi-agent-chat §8.13 R9.8).

import { SETTINGS_FILE, readJsonFile } from '@cockpit/shared-utils';

export type AppLanguage = 'ko' | 'en';

/** The language the UI last resolved to (written by the client). */
export const APP_UI_LANGUAGE_KEY = 'app.uiLanguage';

export function writeUiLanguage(store: { setSetting(k: string, v: string): void }, lang: unknown): boolean {
  if (lang !== 'ko' && lang !== 'en') return false;
  store.setSetting(APP_UI_LANGUAGE_KEY, lang);
  return true;
}

/** 'ko' | 'en' | 'auto' (or anything else) → the language to write in. An
 *  explicit setting wins; then what the UI reported; then the system locale. */
export function resolveAppLanguage(setting: unknown, uiReported?: unknown, systemLocale?: string): AppLanguage {
  if (setting === 'ko' || setting === 'en') return setting;
  if (uiReported === 'ko' || uiReported === 'en') return uiReported;
  const locale = systemLocale ?? systemLocaleGuess();
  return locale.toLowerCase().startsWith('ko') ? 'ko' : 'en';
}

function systemLocaleGuess(): string {
  try {
    const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
    if (env) return env;
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en';
  } catch {
    return 'en';
  }
}

/** The app language. Never throws: an unreadable file reads as 'auto'. */
export async function readAppLanguage(store?: { getSetting(k: string): string | undefined }): Promise<AppLanguage> {
  let reported: string | undefined;
  try {
    reported = store?.getSetting(APP_UI_LANGUAGE_KEY);
  } catch {
    reported = undefined;
  }
  try {
    const s = await readJsonFile<{ language?: unknown }>(SETTINGS_FILE, {});
    return resolveAppLanguage(s.language, reported);
  } catch {
    return resolveAppLanguage(undefined, reported);
  }
}
