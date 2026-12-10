import { describe, it, expect, vi, afterEach } from 'vitest'
import { correctionPairs, precorrectSpeech, requestSpeechCorrection } from './speechCorrection'

/** What the notice under a dictated bubble lists (specs/speech-input.md §5.7). */
describe('correctionPairs', () => {
  it('pairs each replaced run with what replaced it', () => {
    expect(
      correctionPairs(
        '콘플루언스에 있는 에스 에스 오 티 문서를 요약해서 지라 티켓으로 만들어줘.',
        'Confluence에 있는 SSOT 문서를 요약해서 Jira 티켓으로 만들어줘.',
      ),
    ).toEqual([
      { from: '콘플루언스에', to: 'Confluence에' },
      { from: '에스 에스 오 티', to: 'SSOT' },
      { from: '지라', to: 'Jira' },
    ])
  })

  it('is empty when nothing changed', () => {
    expect(correctionPairs('오늘 회의록 정리해줘', '오늘  회의록 정리해줘')).toEqual([])
  })

  it('reports a pure addition or removal with an empty side', () => {
    expect(correctionPairs('회의록 정리해줘', '오늘 회의록 정리해줘')).toEqual([{ from: '', to: '오늘' }])
    expect(correctionPairs('음 회의록 정리해줘', '회의록 정리해줘')).toEqual([{ from: '음', to: '' }])
  })
})

describe('requestSpeechCorrection', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns the server correction', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, speech: { text: 'Jira 티켓', status: 'applied' } }))))
    await expect(requestSpeechCorrection('지라 티켓', { sessionId: 's1' })).resolves.toEqual({ text: 'Jira 티켓', status: 'applied' })
  })

  it('falls back to the dictated text on any failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    await expect(requestSpeechCorrection('지라 티켓', {})).resolves.toEqual({ text: '지라 티켓', status: 'fallback' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":false,"error":"x"}')))
    await expect(requestSpeechCorrection('지라 티켓', {})).resolves.toEqual({ text: '지라 티켓', status: 'fallback' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, speech: { text: ' ', status: 'applied' } }))))
    await expect(requestSpeechCorrection('지라 티켓', {})).resolves.toEqual({ text: '지라 티켓', status: 'fallback' })
  })
})

describe('precorrectSpeech', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('starts the call early and the send reuses it, once', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, speech: { text: 'Slack에 올려 줘', status: 'applied' } })))
    vi.stubGlobal('fetch', fetchMock)
    precorrectSpeech('슬레게 올려 줘', { sessionId: 's1' })
    precorrectSpeech('슬레게 올려 줘', { sessionId: 's1' }) // same text: no second call
    await expect(requestSpeechCorrection('슬레게 올려 줘', { sessionId: 's1' })).resolves.toEqual({ text: 'Slack에 올려 줘', status: 'applied' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // used up: the next send of the same text asks again
    await requestSpeechCorrection('슬레게 올려 줘', {})
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('an edited draft misses the early result and is corrected afresh', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, speech: { text: 'x', status: 'unchanged' } })))
    vi.stubGlobal('fetch', fetchMock)
    precorrectSpeech('회의록 정리해 줘', {})
    await requestSpeechCorrection('회의록 정리해 줘. 참석자 포함', {})
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
