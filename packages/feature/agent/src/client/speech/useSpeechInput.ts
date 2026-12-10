/**
 * VOICE INPUT IN THE COMPOSER — one hook that owns a recording from the mic
 * button to the final text (specs/speech-input.md §4).
 *
 *   idle ──start──▶ starting ──(mic ok, engine open, capture running)──▶ recording
 *   recording ──stop (button / silence / no-speech / max)──▶ finishing ──▶ idle (+ onFinal)
 *   any ──cancel / stream error / unmount──▶ idle (nothing delivered)
 *
 * The transcription itself runs in the desktop app's speech worker; this hook
 * only moves PCM out through the preload bridge and text back in. Outside the
 * desktop app (a plain browser) the bridge is absent and `available` is false —
 * the composer then shows no mic at all (§3.4: browser access is out of scope).
 *
 * Every mutable piece the capture callback touches lives in a ref: that callback
 * is created once per recording and fires twelve times a second, and reading
 * React state from it would read the render it was born in.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from '@cockpit/shared-ui'
import { desktopBridge } from '@cockpit/shared-utils'
import { startCapture, MicUnavailableError, CAPTURE_BLOCK, CAPTURE_SAMPLE_RATE, type CaptureHandle } from './pcmCapture'
import {
  DEFAULT_ENDPOINT,
  INITIAL_ENDPOINT,
  blockRms,
  levelOf,
  stepEndpoint,
  type EndReason,
  type EndpointConfig,
  type EndpointState,
} from './speechEndpoint'

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

export type SpeechModelState = 'ready' | 'missing' | 'corrupt' | 'downloading'

export type SpeechStatus = {
  model: SpeechModelState
  download?: { received: number; total: number }
  modelBytes: number
  mic: string
}

type SpeechEvent =
  | { kind: 'status'; status: SpeechStatus }
  | { kind: 'text'; id: string; committed: string; tentative: string }
  | { kind: 'error'; id: string; reason: string; message: string }

/** The subset of the preload bridge this hook uses (electron/preload.ts `speech`). */
type SpeechBridge = {
  status(): Promise<Result<SpeechStatus>>
  ensureMic(): Promise<Result<{ mic: string }>>
  prewarm(): Promise<Result<null>>
  download(): Promise<Result<SpeechStatus>>
  cancelDownload(): Promise<Result<null>>
  start(opts?: { language?: string; vocabulary?: string[] }): Promise<Result<{ id: string }>>
  feed(id: string, pcm: Float32Array): void
  finish(id: string): Promise<Result<{ text: string }>>
  cancel(id: string): Promise<Result<null>>
  onEvent(fn: (e: unknown) => void): () => void
}

export type SpeechPhase = 'idle' | 'starting' | 'recording' | 'finishing'
export type FinishReason = EndReason | 'manual'

/** How many bars the waveform shows (most recent last). */
export const WAVE_BARS = 28

export function useSpeechInput(opts: {
  onFinal: (text: string, reason: FinishReason) => void
  endpoint?: EndpointConfig
  /** Settings › 음성 › microphone; '' or undefined = system default. */
  deviceId?: string
}) {
  const { t } = useTranslation()
  const bridge = useMemo(() => desktopBridge<{ speech?: SpeechBridge }>()?.speech, [])
  const [status, setStatus] = useState<SpeechStatus | undefined>()
  const [phase, setPhase] = useState<SpeechPhase>('idle')
  const [committed, setCommitted] = useState('')
  const [tentative, setTentative] = useState('')
  const [levels, setLevels] = useState<number[]>(() => Array(WAVE_BARS).fill(0))

  const onFinalRef = useRef(opts.onFinal)
  onFinalRef.current = opts.onFinal
  const endpointRef = useRef(opts.endpoint ?? DEFAULT_ENDPOINT)
  endpointRef.current = opts.endpoint ?? DEFAULT_ENDPOINT
  const deviceIdRef = useRef(opts.deviceId)
  deviceIdRef.current = opts.deviceId

  const phaseRef = useRef<SpeechPhase>('idle')
  const idRef = useRef<string | undefined>(undefined)
  const captureRef = useRef<CaptureHandle | undefined>(undefined)
  const epRef = useRef<EndpointState>(INITIAL_ENDPOINT)
  const textRef = useRef({ committed: '', tentative: '', changed: false })
  const levelsRef = useRef<number[]>(Array(WAVE_BARS).fill(0))
  const stopRef = useRef<(reason: FinishReason) => void>(() => {})

  const setPhaseBoth = (p: SpeechPhase) => {
    phaseRef.current = p
    setPhase(p)
  }

  const reset = useCallback(() => {
    pendingRef.current = []
    captureRef.current?.stop()
    captureRef.current = undefined
    idRef.current = undefined
    epRef.current = INITIAL_ENDPOINT
    textRef.current = { committed: '', tentative: '', changed: false }
    levelsRef.current = Array(WAVE_BARS).fill(0)
    setCommitted('')
    setTentative('')
    setLevels(levelsRef.current)
    setPhaseBoth('idle')
  }, [])

  // Status on mount, then pushes (download progress reaches every window).
  useEffect(() => {
    if (!bridge) return
    let alive = true
    void bridge.status().then((r) => {
      if (alive && r.ok) setStatus(r.value)
    })
    const off = bridge.onEvent((raw) => {
      const e = raw as SpeechEvent
      if (e.kind === 'status') {
        setStatus(e.status)
        return
      }
      if (e.id !== idRef.current) return
      if (e.kind === 'text') {
        const prev = textRef.current
        textRef.current = {
          committed: e.committed,
          tentative: e.tentative,
          changed: prev.changed || e.committed !== prev.committed || e.tentative !== prev.tentative,
        }
        setCommitted(e.committed)
        setTentative(e.tentative)
      } else if (e.kind === 'error') {
        toast(t('speech.error.stream', { defaultValue: 'Voice input stopped: {{message}}', message: e.message }), 'error')
        reset()
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [bridge, reset, t])

  // A BACKSTOP FOR THE PUSH. Download progress arrives as events; should one be
  // lost (it was, once — the push reached only the top frame), the composer must
  // not sit on a stale percentage. While a download runs, ask every 2 s.
  const downloading = status?.model === 'downloading'
  useEffect(() => {
    if (!bridge || !downloading) return
    const timer = setInterval(() => {
      void bridge.status().then((r) => {
        if (r.ok) setStatus(r.value)
      })
    }, 2_000)
    return () => clearInterval(timer)
  }, [bridge, downloading])

  // Audio captured while the engine is still loading (the first recording after
  // launch takes ~4 s). Held here and fed the moment the stream opens, so the
  // words spoken right after the click are not lost. Capped at 30 s of audio.
  const pendingRef = useRef<Float32Array[]>([])
  const PENDING_MAX_BLOCKS = Math.round((30 * CAPTURE_SAMPLE_RATE) / CAPTURE_BLOCK)

  const onBlock = useCallback(
    (pcm: Float32Array) => {
      if (!bridge) return
      const phase = phaseRef.current
      if (phase !== 'starting' && phase !== 'recording') return
      const rms = blockRms(pcm)
      const bars = levelsRef.current.slice(1)
      bars.push(levelOf(rms))
      levelsRef.current = bars
      setLevels(bars)
      const id = idRef.current
      if (phase === 'starting' || !id) {
        if (pendingRef.current.length < PENDING_MAX_BLOCKS) pendingRef.current.push(pcm)
        return
      }
      bridge.feed(id, pcm)
      const textChanged = textRef.current.changed
      textRef.current.changed = false
      const r = stepEndpoint(
        epRef.current,
        { rms, durationMs: (CAPTURE_BLOCK / CAPTURE_SAMPLE_RATE) * 1000, textChanged },
        endpointRef.current,
      )
      epRef.current = r.state
      if (r.end) stopRef.current(r.end)
    },
    [bridge, PENDING_MAX_BLOCKS],
  )

  const start = useCallback(async () => {
    if (!bridge || phaseRef.current !== 'idle' || status?.model !== 'ready') return
    setPhaseBoth('starting')
    try {
      const mic = await bridge.ensureMic()
      if (mic.ok && (mic.value.mic === 'denied' || mic.value.mic === 'restricted')) {
        toast(t('speech.error.micDenied', { defaultValue: 'Microphone access is off. Allow Naby in System Settings › Privacy & Security › Microphone.' }), 'error')
        reset()
        return
      }
      // The microphone opens FIRST, the engine second: what is said while the
      // model loads is buffered (onBlock) rather than lost.
      pendingRef.current = []
      captureRef.current = await startCapture({ onBlock, ...(deviceIdRef.current ? { deviceId: deviceIdRef.current } : {}) })
      if ((phaseRef.current as SpeechPhase) !== 'starting') {
        captureRef.current?.stop()
        return
      }
      const opened = await bridge.start({ language: 'ko' })
      if (!opened.ok) throw new Error(opened.error.message)
      if ((phaseRef.current as SpeechPhase) !== 'starting') {
        // Cancelled while the engine was loading.
        void bridge.cancel(opened.value.id)
        return
      }
      idRef.current = opened.value.id
      const held = pendingRef.current
      pendingRef.current = []
      for (const block of held) bridge.feed(opened.value.id, block)
      setPhaseBoth('recording')
    } catch (e) {
      const id = idRef.current
      if (id) void bridge.cancel(id)
      // The engine's native library would not load (SpeechEngineUnavailableError
      // 'native-missing' in the worker). On Windows the usual cause is an old or
      // missing Visual C++ runtime (transcribe-cpp needs 14.40+), so say that.
      const nativeMissing = /native library could not be loaded/.test((e as Error).message ?? '')
      const key =
        e instanceof MicUnavailableError && e.reason === 'denied'
          ? 'speech.error.micDenied'
          : e instanceof MicUnavailableError && e.reason === 'no-device'
            ? 'speech.error.noDevice'
            : nativeMissing
              ? 'speech.error.engine'
              : 'speech.error.start'
      toast(t(key, { defaultValue: 'Could not start voice input: {{message}}', message: (e as Error).message }), 'error')
      reset()
    }
  }, [bridge, status?.model, onBlock, reset, t])

  const stop = useCallback(
    async (reason: FinishReason = 'manual') => {
      const id = idRef.current
      if (!bridge || !id || phaseRef.current !== 'recording') return
      setPhaseBoth('finishing')
      captureRef.current?.stop()
      captureRef.current = undefined
      const fallback = (textRef.current.committed + textRef.current.tentative).trim()
      let text = fallback
      try {
        const r = await bridge.finish(id)
        if (r.ok) text = r.value.text
      } catch {
        // keep what was already on screen
      }
      reset()
      if (reason === 'no-speech' && !text) {
        toast(t('speech.noSpeech', { defaultValue: 'No speech was heard.' }), 'info')
        return
      }
      onFinalRef.current(text, reason)
    },
    [bridge, reset, t],
  )
  stopRef.current = (reason) => void stop(reason)

  const cancel = useCallback(() => {
    const id = idRef.current
    if (bridge && id) void bridge.cancel(id)
    reset()
  }, [bridge, reset])

  // Leaving the screen mid-recording must not leave the mic open.
  useEffect(() => () => {
    captureRef.current?.stop()
    const id = idRef.current
    if (bridge && id) void bridge.cancel(id)
  }, [bridge])

  const download = useCallback(async () => {
    if (!bridge) return
    const r = await bridge.download()
    if (r.ok) setStatus(r.value)
  }, [bridge])

  const prewarmedRef = useRef(false)
  const prewarm = useCallback(() => {
    if (!bridge || prewarmedRef.current || status?.model !== 'ready') return
    prewarmedRef.current = true
    void bridge.prewarm()
    // Main kills an idle worker after a few minutes; let a later hover warm it again.
    setTimeout(() => {
      prewarmedRef.current = false
    }, 60_000)
  }, [bridge, status?.model])

  const cancelDownload = useCallback(() => {
    if (bridge) void bridge.cancelDownload()
  }, [bridge])

  return {
    available: bridge !== undefined,
    status,
    phase,
    committed,
    tentative,
    levels,
    start,
    prewarm,
    stop,
    cancel,
    download,
    cancelDownload,
  }
}

export type SpeechInput = ReturnType<typeof useSpeechInput>
