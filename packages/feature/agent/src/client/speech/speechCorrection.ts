/**
 * Client side of the speech correction layer (specs/speech-input.md §5, §5.7).
 *
 *   requestSpeechCorrection   ask the server (`speech.correct`) to fix a dictated
 *                             message. Never throws: any failure answers the
 *                             dictated text with status `fallback`.
 *   correctionPairs           what changed, as "heard → written" pairs, for the
 *                             notice under the bubble. Pure.
 */

export type SpeechStatus = 'applied' | 'unchanged' | 'fallback' | 'skipped'

export type SpeechMeta = {
  raw: string
  status: SpeechStatus
}

/** The server waits 6 s for the model; this only catches a dead request. */
const CLIENT_TIMEOUT_MS = 9_000

/**
 * CORRECTIONS STARTED BEFORE THE SEND. The default flow fills the composer and
 * waits for the user to read and send; the Haiku call takes ~3 s (measured
 * 2.9 s / 3.9 s from a phone, 2026-12-10). Starting it the moment a recording
 * lands means it is usually done by the time Send is pressed. Keyed by the exact
 * text: an edited draft misses the cache and is corrected afresh.
 */
const early = new Map<string, Promise<{ text: string; status: SpeechStatus }>>()
const EARLY_MAX = 8

export function precorrectSpeech(text: string, ctx: { sessionId?: string | null; cwd?: string }): void {
  const key = text.trim()
  if (!key || early.has(key)) return
  if (early.size >= EARLY_MAX) early.delete(early.keys().next().value as string)
  early.set(key, fetchCorrection(key, ctx))
}

export async function requestSpeechCorrection(
  text: string,
  ctx: { sessionId?: string | null; cwd?: string },
): Promise<{ text: string; status: SpeechStatus }> {
  const key = text.trim()
  const started = early.get(key)
  if (started) {
    early.delete(key)
    return started
  }
  return fetchCorrection(text, ctx)
}

async function fetchCorrection(
  text: string,
  ctx: { sessionId?: string | null; cwd?: string },
): Promise<{ text: string; status: SpeechStatus }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS)
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'speech.correct',
        text,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
      }),
      signal: controller.signal,
    })
    const json = (await res.json().catch(() => null)) as {
      ok?: boolean
      speech?: { text?: unknown; status?: unknown }
    } | null
    const s = json?.ok ? json.speech : undefined
    if (s && typeof s.text === 'string' && s.text.trim() && isStatus(s.status)) {
      return { text: s.text, status: s.status }
    }
    return { text, status: 'fallback' }
  } catch {
    return { text, status: 'fallback' }
  } finally {
    clearTimeout(timer)
  }
}

function isStatus(v: unknown): v is SpeechStatus {
  return v === 'applied' || v === 'unchanged' || v === 'fallback' || v === 'skipped'
}

/**
 * The replacements that turn `raw` into `corrected`, word by word: runs of
 * removed words paired with the runs of added words at the same place.
 * Whitespace-separated tokens; an LCS keeps unchanged words anchored.
 *
 *   correctionPairs('콘플루언스에 있는 문서', 'Confluence에 있는 문서')
 *     → [{ from: '콘플루언스에', to: 'Confluence에' }]
 */
export function correctionPairs(raw: string, corrected: string): { from: string; to: string }[] {
  const a = raw.split(/\s+/).filter(Boolean)
  const b = corrected.split(/\s+/).filter(Boolean)
  const n = a.length
  const m = b.length
  // lcs[i][j] = LCS length of a[i:], b[j:]
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
    }
  }
  const pairs: { from: string; to: string }[] = []
  let from: string[] = []
  let to: string[] = []
  const flush = () => {
    if (from.length || to.length) pairs.push({ from: from.join(' '), to: to.join(' ') })
    from = []
    to = []
  }
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush()
      i++
      j++
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      to.push(b[j]!)
      j++
    } else {
      from.push(a[i]!)
      i++
    }
  }
  flush()
  return pairs
}
