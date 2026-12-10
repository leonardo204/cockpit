import { describe, it, expect, afterEach } from 'vitest'
import { EventEmitter } from 'events'
import { runSpeechSocket } from './speechSocket'
import { float32ToInt16 } from '../../packages/feature/agent/src/client/speech/speechBridge'

/**
 * /ws/speech (specs/speech-input.md §3.6): a browser's voice input reaches the
 * speech HOST through this socket. A fake host and a fake socket stand in for the
 * Electron controller and `ws`.
 */

type Ev = { kind: string; id?: string; [k: string]: unknown }

function fakeHost() {
  const calls: string[] = []
  const fed: { owner: string; id: string; samples: number; first: number }[] = []
  const listeners = new Set<(e: Ev, owner?: string) => void>()
  let n = 0
  const host = {
    status: () => ({ model: 'ready', modelBytes: 1, mic: 'granted' }),
    startDownload: () => calls.push('download'),
    cancelDownload: () => calls.push('cancelDownload'),
    deleteModel: () => calls.push('delete'),
    prewarm: () => calls.push('prewarm'),
    start: async (owner: string) => {
      calls.push(`start ${owner.slice(0, 3)}`)
      return `s${++n}`
    },
    feed: (owner: string, id: string, pcm: Float32Array) => fed.push({ owner, id, samples: pcm.length, first: pcm[0]! }),
    finish: async (_o: string, id: string) => `text of ${id}`,
    cancel: (_o: string, id: string) => calls.push(`cancel ${id}`),
    releaseOwner: (owner: string) => calls.push(`release ${owner.slice(0, 3)}`),
    addListener: (fn: (e: Ev, owner?: string) => void) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    emit: (e: Ev, owner?: string) => listeners.forEach((fn) => fn(e, owner)),
  }
  return { host, calls, fed, listeners }
}

function fakeSocket() {
  const ws = new EventEmitter() as EventEmitter & { readyState: number; OPEN: number; send: (d: string) => void; sent: unknown[] }
  ws.readyState = 1
  ws.OPEN = 1
  ws.sent = []
  ws.send = (d: string) => void ws.sent.push(JSON.parse(d))
  return ws
}

const flush = () => new Promise((r) => setTimeout(r, 0))
const req = (ws: ReturnType<typeof fakeSocket>, body: object) => ws.emit('message', Buffer.from(JSON.stringify(body)), false)

afterEach(() => {
  delete (globalThis as { __nabySpeechHost?: unknown }).__nabySpeechHost
})

describe('/ws/speech', () => {
  it('answers requests, feeds 16-bit audio as float, and finishes the stream', async () => {
    const { host, fed } = fakeHost()
    ;(globalThis as { __nabySpeechHost?: unknown }).__nabySpeechHost = host
    const ws = fakeSocket()
    runSpeechSocket(ws as never)

    req(ws, { rid: 1, op: 'status' })
    req(ws, { rid: 2, op: 'start', language: 'ko' })
    await flush()
    expect(ws.sent).toContainEqual({ rid: 1, ok: true, value: { model: 'ready', modelBytes: 1, mic: 'granted' } })
    expect(ws.sent).toContainEqual({ rid: 2, ok: true, value: { id: 's1' } })

    const pcm = new Float32Array(1280).fill(0.5)
    ws.emit('message', Buffer.from(float32ToInt16(pcm)), true)
    expect(fed).toHaveLength(1)
    expect(fed[0]).toMatchObject({ id: 's1', samples: 1280 })
    expect(fed[0]!.first).toBeCloseTo(0.5, 3)

    req(ws, { rid: 3, op: 'finish' })
    await flush()
    expect(ws.sent).toContainEqual({ rid: 3, ok: true, value: { text: 'text of s1' } })
    // after finish, audio has nowhere to go
    ws.emit('message', Buffer.from(float32ToInt16(pcm)), true)
    expect(fed).toHaveLength(1)
  })

  it('relays only this socket’s stream events, and every status', async () => {
    const { host } = fakeHost()
    ;(globalThis as { __nabySpeechHost?: unknown }).__nabySpeechHost = host
    const a = fakeSocket()
    const b = fakeSocket()
    runSpeechSocket(a as never)
    runSpeechSocket(b as never)
    req(a, { rid: 1, op: 'start' })
    await flush()
    // the owner the host saw for socket a is the one its listener filters on
    host.emit({ kind: 'status', status: {} })
    expect(a.sent.filter((m) => (m as { event?: Ev }).event?.kind === 'status')).toHaveLength(1)
    expect(b.sent.filter((m) => (m as { event?: Ev }).event?.kind === 'status')).toHaveLength(1)
    host.emit({ kind: 'text', id: 's1', committed: 'x', tentative: '' }, 'ws:someone-else')
    expect(a.sent.some((m) => (m as { event?: Ev }).event?.kind === 'text')).toBe(false)
  })

  it('refuses oversized audio frames and releases the owner on close', async () => {
    const { host, fed, calls } = fakeHost()
    ;(globalThis as { __nabySpeechHost?: unknown }).__nabySpeechHost = host
    const ws = fakeSocket()
    runSpeechSocket(ws as never)
    req(ws, { rid: 1, op: 'start' })
    await flush()
    ws.emit('message', Buffer.alloc(64_000), true)
    expect(fed).toHaveLength(0)
    ws.emit('close')
    expect(calls).toContain('release ws:')
  })

  it('answers unavailable when no engine is installed (plain node server)', async () => {
    const ws = fakeSocket()
    runSpeechSocket(ws as never)
    req(ws, { rid: 7, op: 'status' })
    await flush()
    expect(ws.sent).toEqual([{ rid: 7, ok: false, error: { message: 'voice input is not available on this server' } }])
  })
})
