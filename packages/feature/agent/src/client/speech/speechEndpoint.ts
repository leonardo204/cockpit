/**
 * WHEN DOES A SPOKEN INPUT END — and how does it join what was already typed
 * (specs/speech-input.md §4.3).
 *
 * The decision is made HERE, on the client, from two signals the capture loop
 * already has, and never by asking a model:
 *
 *   - loudness: the RMS of each 80 ms block, against a fixed floor;
 *   - progress: whether the transcript changed since the last block.
 *
 * Either one counts as "still talking". Loudness alone ends a quiet speaker
 * mid-sentence in a silent room's noise floor; transcript changes alone lag by
 * the model's look-ahead. Together, the silence clock only runs while the room
 * is quiet AND the words have stopped arriving.
 *
 * Three ways to end, each reported so the UI can say why:
 *   - `silence`   speech was heard, then `silenceMs` of quiet        (the normal end)
 *   - `no-speech` nothing was ever heard within `noSpeechMs`         (opened by mistake)
 *   - `max`       `maxMs` of recording, whatever was happening       (a cap, §4.3 item 3)
 *
 * PURE: no clock, no audio API. The caller passes block durations.
 */

export type EndpointConfig = {
  /** Quiet after speech that ends the input. User-adjustable 1–5 s (§8). */
  silenceMs: number
  /** Nothing heard at all for this long ends the input. */
  noSpeechMs: number
  /** Hard cap on one recording. */
  maxMs: number
  /** RMS at or above this counts as voice. */
  speechRms: number
}

export const DEFAULT_ENDPOINT: EndpointConfig = {
  silenceMs: 2_000,
  noSpeechMs: 8_000,
  maxMs: 120_000,
  // A normal speaking voice into a laptop mic sits around 0.03–0.2; a quiet
  // office around 0.002–0.01. Above the room, below a soft voice.
  speechRms: 0.015,
}

export type EndpointState = {
  elapsedMs: number
  heardSpeech: boolean
  silentMs: number
}

export const INITIAL_ENDPOINT: EndpointState = { elapsedMs: 0, heardSpeech: false, silentMs: 0 }

export type EndReason = 'silence' | 'no-speech' | 'max'

export function stepEndpoint(
  state: EndpointState,
  block: { rms: number; durationMs: number; textChanged: boolean },
  cfg: EndpointConfig = DEFAULT_ENDPOINT,
): { state: EndpointState; end?: EndReason } {
  const elapsedMs = state.elapsedMs + block.durationMs
  const voiced = block.rms >= cfg.speechRms || block.textChanged
  const heardSpeech = state.heardSpeech || voiced
  const silentMs = voiced ? 0 : state.silentMs + block.durationMs
  const next = { elapsedMs, heardSpeech, silentMs }

  if (elapsedMs >= cfg.maxMs) return { state: next, end: 'max' }
  if (heardSpeech && silentMs >= cfg.silenceMs) return { state: next, end: 'silence' }
  if (!heardSpeech && elapsedMs >= cfg.noSpeechMs) return { state: next, end: 'no-speech' }
  return { state: next }
}

/** Root-mean-square of one block of float PCM. 0 for an empty block. */
export function blockRms(pcm: Float32Array): number {
  if (pcm.length === 0) return 0
  let sum = 0
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] ?? 0
    sum += v * v
  }
  return Math.sqrt(sum / pcm.length)
}

/**
 * Append a transcript to what the composer already held when recording began.
 * One space between them unless the draft already ends in whitespace; nothing
 * when either side is empty.
 */
export function joinTranscript(base: string, transcript: string): string {
  const t = transcript.trim()
  if (!t) return base
  if (!base) return t
  return /\s$/.test(base) ? base + t : `${base} ${t}`
}

/**
 * Map RMS to a 0–1 bar height for the waveform. Square-root so quiet speech is
 * still visible; clamped so a cough does not flatten everything else.
 */
export function levelOf(rms: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, rms) / 0.2))
}
