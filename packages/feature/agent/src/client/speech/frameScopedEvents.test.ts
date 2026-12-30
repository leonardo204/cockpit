import { describe, expect, it, vi } from 'vitest'
import { frameScopedEvents, type SpeechBridge } from './speechBridge'

function fakeHost() {
  const listeners = new Set<() => void>()
  return {
    addEventListener: (_: 'pagehide', fn: () => void) => listeners.add(fn),
    removeEventListener: (_: 'pagehide', fn: () => void) => listeners.delete(fn),
    hide: () => [...listeners].forEach((fn) => fn()),
    count: () => listeners.size,
  }
}

function fakeBridge() {
  const subs = new Set<(e: unknown) => void>()
  const bridge = {
    onEvent: (fn: (e: unknown) => void) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  } as unknown as SpeechBridge
  return { bridge, subs }
}

describe('frameScopedEvents', () => {
  it('drops the subscription when the page goes away, without a React cleanup', () => {
    const host = fakeHost()
    const { bridge, subs } = fakeBridge()
    frameScopedEvents(bridge, host).onEvent(vi.fn())
    expect(subs.size).toBe(1)
    host.hide()
    expect(subs.size).toBe(0)
    expect(host.count()).toBe(0)
  })

  it('an explicit unsubscribe also removes the pagehide hook, and is idempotent', () => {
    const host = fakeHost()
    const { bridge, subs } = fakeBridge()
    const off = frameScopedEvents(bridge, host).onEvent(vi.fn())
    off()
    off()
    expect(subs.size).toBe(0)
    expect(host.count()).toBe(0)
    host.hide()
    expect(subs.size).toBe(0)
  })

  it('passes the bridge through where there is no page to listen on', () => {
    const { bridge } = fakeBridge()
    expect(frameScopedEvents(bridge, undefined)).toBe(bridge)
  })
})
