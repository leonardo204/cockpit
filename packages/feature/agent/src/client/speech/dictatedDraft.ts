/**
 * "This draft holds dictated text", remembered per session across a relaunch
 * (specs/speech-input.md §5.1).
 *
 * The composer's draft itself is saved on the server (device-handoff R11) and
 * comes back after a relaunch — but the in-memory mark that it was DICTATED did
 * not, so a restored dictation went out uncorrected. The mark is one
 * localStorage key per session: set when a recording lands, cleared when the
 * draft is sent or emptied. Another device restoring the same draft does not see
 * it; that draft is sent as typed, which is the safe direction.
 */

const KEY = (sessionId: string) => `naby.speech.dictatedDraft.${sessionId}`

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage
  } catch {
    return undefined
  }
}

export function markDictatedDraft(sessionId: string | undefined, on: boolean): void {
  if (!sessionId) return
  const s = storage()
  if (!s) return
  try {
    if (on) s.setItem(KEY(sessionId), '1')
    else s.removeItem(KEY(sessionId))
  } catch {
    // quota or privacy mode: the mark is a convenience
  }
}

export function isDictatedDraft(sessionId: string | undefined): boolean {
  if (!sessionId) return false
  try {
    return storage()?.getItem(KEY(sessionId)) === '1'
  } catch {
    return false
  }
}
