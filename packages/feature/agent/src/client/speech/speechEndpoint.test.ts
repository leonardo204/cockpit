import { describe, it, expect } from 'vitest'
import {
  DEFAULT_ENDPOINT,
  INITIAL_ENDPOINT,
  blockRms,
  joinTranscript,
  levelOf,
  stepEndpoint,
  type EndReason,
  type EndpointState,
} from './speechEndpoint'

/**
 * WHEN A SPOKEN INPUT ENDS (specs/speech-input.md §4.3).
 *
 * Each case feeds 80 ms blocks — the size the capture loop sends — and reads
 * when, and why, the input ended.
 */

const LOUD = 0.08
const QUIET = 0.003

function run(blocks: { rms: number; textChanged?: boolean }[]): { end?: EndReason; atMs?: number; state: EndpointState } {
  let state = INITIAL_ENDPOINT
  for (const b of blocks) {
    const r = stepEndpoint(state, { rms: b.rms, durationMs: 80, textChanged: b.textChanged ?? false })
    state = r.state
    if (r.end) return { end: r.end, atMs: state.elapsedMs, state }
  }
  return { state }
}

const repeat = <T>(n: number, v: T): T[] => Array.from({ length: n }, () => v)

describe('stepEndpoint', () => {
  it('ends on silence after speech, once silenceMs of quiet has passed', () => {
    const r = run([...repeat(20, { rms: LOUD }), ...repeat(40, { rms: QUIET })])
    expect(r.end).toBe('silence')
    // 20 voiced blocks (1.6 s) + 25 quiet blocks (2.0 s)
    expect(r.atMs).toBe(20 * 80 + 25 * 80)
  })

  it('a pause shorter than silenceMs does not end it', () => {
    const r = run([...repeat(10, { rms: LOUD }), ...repeat(20, { rms: QUIET }), ...repeat(10, { rms: LOUD })])
    expect(r.end).toBeUndefined()
    expect(r.state.silentMs).toBe(0)
  })

  it('transcript progress counts as speech even when the block is quiet', () => {
    // A soft speaker under the RMS floor whose words keep arriving.
    const r = run([...repeat(40, { rms: QUIET, textChanged: true })])
    expect(r.end).toBeUndefined()
    expect(r.state.heardSpeech).toBe(true)
  })

  it('ends with no-speech when nothing is ever heard', () => {
    const r = run(repeat(200, { rms: QUIET }))
    expect(r.end).toBe('no-speech')
    expect(r.atMs).toBe(DEFAULT_ENDPOINT.noSpeechMs)
  })

  it('ends at the cap even while still talking', () => {
    const r = run(repeat(2000, { rms: LOUD }))
    expect(r.end).toBe('max')
    expect(r.atMs).toBe(DEFAULT_ENDPOINT.maxMs)
  })

  it('honours a user silence setting', () => {
    let state = INITIAL_ENDPOINT
    let end: EndReason | undefined
    const cfg = { ...DEFAULT_ENDPOINT, silenceMs: 1_000 }
    for (const rms of [LOUD, ...repeat(20, QUIET)]) {
      const r = stepEndpoint(state, { rms, durationMs: 80, textChanged: false }, cfg)
      state = r.state
      if (r.end) {
        end = r.end
        break
      }
    }
    expect(end).toBe('silence')
    expect(state.silentMs).toBeGreaterThanOrEqual(1_000)
    expect(state.silentMs).toBeLessThan(1_080)
  })
})

describe('blockRms', () => {
  it('is 0 for silence and for an empty block', () => {
    expect(blockRms(new Float32Array(1280))).toBe(0)
    expect(blockRms(new Float32Array(0))).toBe(0)
  })
  it('is the amplitude of a constant signal', () => {
    expect(blockRms(new Float32Array(1280).fill(0.5))).toBeCloseTo(0.5)
  })
})

describe('joinTranscript', () => {
  it('appends with one space', () => {
    expect(joinTranscript('이 파일에서', '버그 찾아 줘')).toBe('이 파일에서 버그 찾아 줘')
  })
  it('does not double a trailing space or newline', () => {
    expect(joinTranscript('첫 줄\n', '둘째 줄')).toBe('첫 줄\n둘째 줄')
    expect(joinTranscript('끝 ', '다음')).toBe('끝 다음')
  })
  it('keeps either side alone when the other is empty', () => {
    expect(joinTranscript('', '  안녕  ')).toBe('안녕')
    expect(joinTranscript('초안', '   ')).toBe('초안')
  })
})

describe('levelOf', () => {
  it('maps into 0–1 and clamps', () => {
    expect(levelOf(0)).toBe(0)
    expect(levelOf(-1)).toBe(0)
    expect(levelOf(0.2)).toBe(1)
    expect(levelOf(5)).toBe(1)
    expect(levelOf(0.05)).toBeGreaterThan(0.4)
  })
})
