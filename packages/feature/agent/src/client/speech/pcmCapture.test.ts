import { describe, it, expect } from 'vitest'
import { CAPTURE_BLOCK, PCM_WORKLET_SOURCE } from './pcmCapture'

/**
 * THE CAPTURE WORKLET, RUN OUTSIDE A BROWSER (specs/speech-input.md §3.6).
 * The worklet source is evaluated against a fake AudioWorkletGlobalScope at a
 * given hardware rate; whatever rate goes in, 16 kHz blocks must come out.
 */
function runWorklet(rate: number, input: Float32Array, quantum = 128): Float32Array {
  const blocks: Float32Array[] = []
  let Ctor: (new () => { process(i: Float32Array[][]): boolean }) | undefined
  class AudioWorkletProcessor {
    port = { postMessage: (b: Float32Array) => blocks.push(b) }
  }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', PCM_WORKLET_SOURCE)(
    AudioWorkletProcessor,
    (_: string, c: typeof Ctor) => (Ctor = c),
    rate,
  )
  const proc = new Ctor!()
  for (let i = 0; i < input.length; i += quantum) proc.process([[input.subarray(i, i + quantum)]])
  const out = new Float32Array(blocks.length * CAPTURE_BLOCK)
  blocks.forEach((b, i) => out.set(b, i * CAPTURE_BLOCK))
  return out
}

function sine(rate: number, hz: number, seconds: number): Float32Array {
  return Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate))
}

function crossings(x: Float32Array): number {
  let n = 0
  for (let i = 1; i < x.length; i++) if ((x[i - 1]! < 0) !== (x[i]! < 0)) n++
  return n
}

describe('capture worklet', () => {
  it('passes 16 kHz through unchanged, in 1,280-sample blocks', () => {
    const input = sine(16_000, 440, 1)
    const out = runWorklet(16_000, input)
    expect(out.length).toBe(Math.floor(16_000 / CAPTURE_BLOCK) * CAPTURE_BLOCK)
    expect(out[100]).toBeCloseTo(input[100]!, 6)
  })

  for (const rate of [48_000, 44_100]) {
    it(`resamples ${rate} Hz to 16 kHz and keeps the pitch`, () => {
      const out = runWorklet(rate, sine(rate, 440, 2))
      // two seconds in → about 32,000 samples out (whole blocks only)
      expect(out.length).toBeGreaterThanOrEqual(32_000 - CAPTURE_BLOCK)
      expect(out.length).toBeLessThanOrEqual(32_000)
      // a 440 Hz tone crosses zero 880 times a second
      const perSecond = crossings(out) / (out.length / 16_000)
      expect(Math.abs(perSecond - 880)).toBeLessThan(10)
      // and keeps most of its level through the box average
      const rms = Math.sqrt(out.reduce((s, v) => s + v * v, 0) / out.length)
      expect(rms).toBeGreaterThan(0.3)
    })
  }
})
