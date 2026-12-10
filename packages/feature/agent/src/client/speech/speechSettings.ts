/**
 * Settings › 음성, client side (specs/speech-input.md §8).
 *
 * One hook for the two places that read the voice settings — the composer and
 * the settings panel. They live in DIFFERENT FRAMES (the composer is in the
 * project iframe, Settings in the top frame), so a change is announced on a
 * BroadcastChannel and every hook re-reads.
 */
import { useCallback, useEffect, useState } from 'react'

export type GlossaryRow = { written: string; heard?: string[] }

export type SpeechSettings = {
  enabled: boolean
  autoSend: boolean
  silenceMs: number
  correction: boolean
  micDeviceId: string
  glossary: GlossaryRow[]
}

export const DEFAULT_SPEECH_SETTINGS: SpeechSettings = {
  enabled: true,
  autoSend: false,
  silenceMs: 2_000,
  correction: true,
  micDeviceId: '',
  glossary: [],
}

const CHANNEL = 'naby-speech-settings'

async function call(body: Record<string, unknown>): Promise<SpeechSettings | undefined> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = (await res.json().catch(() => null)) as { ok?: boolean; speechSettings?: SpeechSettings } | null
    return json?.ok && json.speechSettings ? json.speechSettings : undefined
  } catch {
    return undefined
  }
}

export function fetchSpeechSettings(): Promise<SpeechSettings | undefined> {
  return call({ action: 'speech.settings.get' })
}

export async function saveSpeechSettings(patch: Partial<SpeechSettings>): Promise<SpeechSettings | undefined> {
  const next = await call({ action: 'speech.settings.set', patch })
  if (next && typeof BroadcastChannel !== 'undefined') {
    const ch = new BroadcastChannel(CHANNEL)
    ch.postMessage('changed')
    ch.close()
  }
  return next
}

/** The current voice settings, kept fresh across frames. Defaults until loaded. */
export function useSpeechSettings(): {
  settings: SpeechSettings
  loaded: boolean
  save: (patch: Partial<SpeechSettings>) => Promise<SpeechSettings | undefined>
} {
  const [settings, setSettings] = useState<SpeechSettings>(DEFAULT_SPEECH_SETTINGS)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () =>
      void fetchSpeechSettings().then((s) => {
        if (!alive || !s) return
        setSettings(s)
        setLoaded(true)
      })
    load()
    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL) : undefined
    if (ch) ch.onmessage = load
    return () => {
      alive = false
      ch?.close()
    }
  }, [])

  const save = useCallback(async (patch: Partial<SpeechSettings>) => {
    // Optimistic: the control moves at once; the server's answer replaces it.
    setSettings((s) => ({ ...s, ...patch }))
    const next = await saveSpeechSettings(patch)
    if (next) setSettings(next)
    return next
  }, [])

  return { settings, loaded, save }
}
