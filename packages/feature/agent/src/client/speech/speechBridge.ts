/**
 * ONE SPEECH BRIDGE, TWO TRANSPORTS (specs/speech-input.md §3.4, §3.6).
 *
 *   desktop app  the preload's `window.naby.speech` — Electron IPC
 *   a browser    this module's WebSocket bridge — `/ws/speech` on the naby
 *                server (this PC's browser, or a phone over Tailscale)
 *
 * Both expose the same methods, so the composer and Settings never branch on
 * where they run. The WebSocket bridge is created lazily, once per page, and
 * only where a browser can record at all (a secure context with getUserMedia and
 * AudioWorklet — Tailscale's https and the loopback address both qualify). On a
 * server with no speech engine (plain `node server.mjs`) `status()` fails and the
 * composer shows no mic, exactly as when the model is unavailable.
 */
import { desktopBridge } from '@cockpit/shared-utils'

export type BridgeResult<T> = { ok: true; value: T } | { ok: false; error: { code?: string; message: string } }

export type SpeechModelState = 'ready' | 'missing' | 'corrupt' | 'downloading'

export type SpeechStatus = {
  model: SpeechModelState
  download?: { received: number; total: number }
  modelBytes: number
  /** OS microphone permission where the ENGINE runs; 'unknown' from a browser. */
  mic: string
}

export type SpeechBridge = {
  status(): Promise<BridgeResult<SpeechStatus>>
  ensureMic(): Promise<BridgeResult<{ mic: string }>>
  prewarm(): Promise<BridgeResult<null>>
  download(): Promise<BridgeResult<SpeechStatus>>
  cancelDownload(): Promise<BridgeResult<null>>
  deleteModel(): Promise<BridgeResult<SpeechStatus>>
  start(opts?: { language?: string; vocabulary?: string[] }): Promise<BridgeResult<{ id: string }>>
  feed(id: string, pcm: Float32Array): void
  finish(id: string): Promise<BridgeResult<{ text: string }>>
  cancel(id: string): Promise<BridgeResult<null>>
  onEvent(fn: (e: unknown) => void): () => void
}

/** Float32 in [-1, 1] → 16-bit little-endian PCM (what `/ws/speech` takes). */
export function float32ToInt16(pcm: Float32Array): ArrayBuffer {
  const out = new ArrayBuffer(pcm.length * 2)
  const view = new DataView(out)
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm[i] ?? 0))
    view.setInt16(i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true)
  }
  return out
}

/** How long a request waits for its reply before failing (a first `start` loads the model). */
const REQUEST_TIMEOUT_MS = 60_000

function createSocketBridge(url: string): SpeechBridge {
  let ws: WebSocket | undefined
  let opening: Promise<WebSocket> | undefined
  let nextRid = 1
  const pending = new Map<number, { resolve: (v: BridgeResult<unknown>) => void; timer: ReturnType<typeof setTimeout> }>()
  const listeners = new Set<(e: unknown) => void>()

  const failAll = (message: string) => {
    for (const [rid, p] of pending) {
      clearTimeout(p.timer)
      p.resolve({ ok: false, error: { message } })
      pending.delete(rid)
    }
  }

  const connect = (): Promise<WebSocket> => {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(ws)
    if (opening) return opening
    opening = new Promise<WebSocket>((resolve, reject) => {
      const sock = new WebSocket(url)
      sock.binaryType = 'arraybuffer'
      sock.onopen = () => {
        ws = sock
        opening = undefined
        resolve(sock)
      }
      sock.onerror = () => {
        opening = undefined
        reject(new Error('voice input connection failed'))
      }
      sock.onclose = () => {
        if (ws === sock) ws = undefined
        opening = undefined
        failAll('voice input connection closed')
      }
      sock.onmessage = (m: MessageEvent) => {
        if (typeof m.data !== 'string') return
        let msg: { rid?: number; ok?: boolean; value?: unknown; error?: { message: string }; event?: unknown }
        try {
          msg = JSON.parse(m.data)
        } catch {
          return
        }
        if (msg.event !== undefined) {
          for (const fn of listeners) fn(msg.event)
          return
        }
        const p = msg.rid !== undefined ? pending.get(msg.rid) : undefined
        if (!p) return
        pending.delete(msg.rid!)
        clearTimeout(p.timer)
        p.resolve(msg.ok ? { ok: true, value: msg.value } : { ok: false, error: msg.error ?? { message: 'error' } })
      }
    })
    return opening
  }

  const request = async <T>(op: string, extra: Record<string, unknown> = {}): Promise<BridgeResult<T>> => {
    let sock: WebSocket
    try {
      sock = await connect()
    } catch (e) {
      return { ok: false, error: { message: (e as Error).message } }
    }
    const rid = nextRid++
    return new Promise<BridgeResult<T>>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(rid)
        resolve({ ok: false, error: { message: 'voice input request timed out' } })
      }, REQUEST_TIMEOUT_MS)
      pending.set(rid, { resolve: resolve as (v: BridgeResult<unknown>) => void, timer })
      sock.send(JSON.stringify({ rid, op, ...extra }))
    })
  }

  // The engine's OS permission is the host machine's; the browser asks for its
  // own microphone through getUserMedia. Report 'unknown' so nothing here blocks.
  const browserStatus = (r: BridgeResult<SpeechStatus>): BridgeResult<SpeechStatus> =>
    r.ok ? { ok: true, value: { ...r.value, mic: 'unknown' } } : r

  return {
    status: async () => browserStatus(await request<SpeechStatus>('status')),
    ensureMic: async () => ({ ok: true, value: { mic: 'unknown' } }),
    prewarm: () => request<null>('prewarm'),
    download: async () => browserStatus(await request<SpeechStatus>('download')),
    cancelDownload: () => request<null>('cancelDownload'),
    deleteModel: async () => browserStatus(await request<SpeechStatus>('delete')),
    start: (opts) => request<{ id: string }>('start', opts?.language ? { language: opts.language } : {}),
    feed: (_id, pcm) => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(float32ToInt16(pcm))
    },
    finish: () => request<{ text: string }>('finish'),
    cancel: () => request<null>('cancel'),
    onEvent: (fn) => {
      listeners.add(fn)
      // Status pushes (download progress) arrive only on an open socket.
      void connect().catch(() => {})
      return () => listeners.delete(fn)
    },
  }
}

let socketBridge: SpeechBridge | undefined

const scopedDesktop = new WeakMap<SpeechBridge, SpeechBridge>()

type PageHideHost = {
  addEventListener?: (type: 'pagehide', fn: () => void) => void
  removeEventListener?: (type: 'pagehide', fn: () => void) => void
}

/**
 * The desktop bridge, with every event subscription also dropped when THIS
 * page goes away (1.59.8).
 *
 * A project iframe can reach the bridge of its parent window
 * (`desktopBridge()` falls back to `window.parent.naby`), and its subscription
 * then lives in the parent's preload, which outlives the iframe. Removing an
 * iframe does not run its React cleanups, so the unsubscribe never came and the
 * parent kept the iframe's callback — and through it the iframe's whole JS
 * realm, about 16MB, once the workspace started unmounting project iframes it no
 * longer shows (liveProjectFrames.ts). `pagehide` does fire in a removed iframe,
 * on this module's own window.
 */
export function frameScopedEvents(bridge: SpeechBridge, host: PageHideHost | undefined = globalThis as PageHideHost): SpeechBridge {
  if (!host?.addEventListener) return bridge
  return {
    ...bridge,
    onEvent: (fn) => {
      const off = bridge.onEvent(fn)
      let done = false
      const drop = (): void => {
        if (done) return
        done = true
        host.removeEventListener?.('pagehide', drop)
        off()
      }
      host.addEventListener?.('pagehide', drop)
      return drop
    },
  }
}

/** Can this page record at all? A browser needs a secure context for the mic. */
function browserCanRecord(): boolean {
  const g = globalThis as {
    isSecureContext?: boolean
    navigator?: { mediaDevices?: { getUserMedia?: unknown } }
    AudioWorkletNode?: unknown
    WebSocket?: unknown
    location?: { host?: string }
  }
  return !!(g.isSecureContext && g.navigator?.mediaDevices?.getUserMedia && g.AudioWorkletNode && g.WebSocket && g.location?.host)
}

/** The bridge for this page, or undefined where voice input cannot work. */
export function getSpeechBridge(): SpeechBridge | undefined {
  const desktop = desktopBridge<{ speech?: SpeechBridge }>()?.speech
  if (desktop) {
    let scoped = scopedDesktop.get(desktop)
    if (!scoped) scopedDesktop.set(desktop, (scoped = frameScopedEvents(desktop)))
    return scoped
  }
  if (!browserCanRecord()) return undefined
  if (!socketBridge) {
    const loc = (globalThis as unknown as { location: Location }).location
    socketBridge = createSocketBridge(`${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws/speech`)
  }
  return socketBridge
}
