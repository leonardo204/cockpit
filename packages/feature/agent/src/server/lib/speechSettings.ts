// packages/feature/agent/src/server/lib/speechSettings.ts
//
// SETTINGS › 음성 (specs/speech-input.md §8): read and write the voice settings
// as settings rows in app.db, validated on the way in.
//
// The rows are read in two places, which is why they are rows and not client
// state: the composer (enabled, auto-send, silence, microphone) and the server's
// correction call (correction on/off, the glossary — lib/speechCorrection.ts).

import {
  parseGlossary,
  type GlossaryEntry,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { SPEECH_CORRECTION_ENABLED_KEY, SPEECH_GLOSSARY_KEY } from './speechCorrection';

export const SPEECH_ENABLED_KEY = 'speech.enabled';
export const SPEECH_AUTO_SEND_KEY = 'speech.autoSend';
export const SPEECH_SILENCE_MS_KEY = 'speech.silenceMs';
export const SPEECH_MIC_DEVICE_KEY = 'speech.micDeviceId';

export const SPEECH_SILENCE_MIN_MS = 1_000;
export const SPEECH_SILENCE_MAX_MS = 5_000;
export const SPEECH_SILENCE_DEFAULT_MS = 2_000;
export const SPEECH_GLOSSARY_USER_MAX = 200;

export type SpeechSettings = {
  /** Show the mic in the composer. Default ON: the model download is still asked for. */
  enabled: boolean;
  /** Send as soon as the recording ends, instead of filling the box. Default off. */
  autoSend: boolean;
  /** Quiet after speech that ends a recording. */
  silenceMs: number;
  /** Correct dictated messages with Haiku before sending. Default on. */
  correction: boolean;
  /** `MediaDeviceInfo.deviceId`; '' = the system default. */
  micDeviceId: string;
  glossary: GlossaryEntry[];
};

type SettingsStore = Pick<Store, 'getSetting' | 'setSetting'>;

const flag = (v: string | undefined, dflt: boolean) => (v === '1' ? true : v === '0' ? false : dflt);

function clampSilence(n: number): number {
  if (!Number.isFinite(n)) return SPEECH_SILENCE_DEFAULT_MS;
  return Math.min(SPEECH_SILENCE_MAX_MS, Math.max(SPEECH_SILENCE_MIN_MS, Math.round(n / 100) * 100));
}

export function readSpeechSettings(store: Pick<Store, 'getSetting'>): SpeechSettings {
  const silence = Number(store.getSetting(SPEECH_SILENCE_MS_KEY));
  return {
    enabled: flag(store.getSetting(SPEECH_ENABLED_KEY), true),
    autoSend: flag(store.getSetting(SPEECH_AUTO_SEND_KEY), false),
    silenceMs: store.getSetting(SPEECH_SILENCE_MS_KEY) ? clampSilence(silence) : SPEECH_SILENCE_DEFAULT_MS,
    correction: flag(store.getSetting(SPEECH_CORRECTION_ENABLED_KEY), true),
    micDeviceId: store.getSetting(SPEECH_MIC_DEVICE_KEY) ?? '',
    glossary: parseGlossary(store.getSetting(SPEECH_GLOSSARY_KEY)),
  };
}

/** Normalise user glossary rows: trimmed, bounded, de-duplicated by spelling. */
export function cleanGlossary(raw: unknown): GlossaryEntry[] {
  const out: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (const e of parseGlossary(Array.isArray(raw) ? raw : [])) {
    const written = e.written.trim().slice(0, 80);
    if (!written || seen.has(written.toLowerCase())) continue;
    seen.add(written.toLowerCase());
    const heard = (e.heard ?? [])
      .map((h) => h.trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 5);
    out.push(heard.length ? { written, heard } : { written });
    if (out.length >= SPEECH_GLOSSARY_USER_MAX) break;
  }
  return out;
}

/** Apply a partial update. Unknown or ill-typed fields are ignored. Returns the result. */
export function writeSpeechSettings(store: SettingsStore, patch: Record<string, unknown>): SpeechSettings {
  const bool = (k: string, key: string) => {
    if (typeof patch[k] === 'boolean') store.setSetting(key, patch[k] ? '1' : '0');
  };
  bool('enabled', SPEECH_ENABLED_KEY);
  bool('autoSend', SPEECH_AUTO_SEND_KEY);
  bool('correction', SPEECH_CORRECTION_ENABLED_KEY);
  if (typeof patch.silenceMs === 'number') store.setSetting(SPEECH_SILENCE_MS_KEY, String(clampSilence(patch.silenceMs)));
  if (typeof patch.micDeviceId === 'string') store.setSetting(SPEECH_MIC_DEVICE_KEY, patch.micDeviceId.slice(0, 512));
  if (patch.glossary !== undefined) store.setSetting(SPEECH_GLOSSARY_KEY, JSON.stringify(cleanGlossary(patch.glossary)));
  return readSpeechSettings(store);
}
