/**
 * MICROPHONE → 16 kHz MONO FLOAT32 BLOCKS (specs/speech-input.md §3.4).
 *
 * The engine takes 16 kHz mono. Rather than resample by hand, the AudioContext
 * is OPENED at 16 kHz: Chromium then resamples the microphone stream inside the
 * audio graph, with its own anti-aliasing, and every node downstream already
 * sees 16 kHz.
 *
 * An AudioWorklet (not the deprecated ScriptProcessorNode) collects the 128-frame
 * render quanta into 1,280-sample (80 ms) blocks and posts a COPY of each to the
 * main thread. A copy, because the bridge's `feed` lends the buffer to native code
 * until it is consumed — reusing one scratch array would let the next block
 * overwrite one still in flight.
 *
 * The worklet is loaded from a Blob URL so it needs no separate asset route; the
 * app sets no CSP that would refuse it.
 */

export const CAPTURE_SAMPLE_RATE = 16_000
export const CAPTURE_BLOCK = 1_280 // 80 ms

// RESAMPLES WHEN IT HAS TO. Chromium opens the context at 16 kHz and the ratio
// is 1 (a straight copy). A browser that refuses a 16 kHz context — or opens it
// at another rate anyway (Safari on some devices) — runs at the hardware rate,
// and this downsamples to 16 kHz: a box average over the ratio (a cheap low-pass,
// so 48 kHz noise does not alias into the speech band) sampled by linear
// interpolation. `sampleRate` is the AudioWorkletGlobalScope's own rate.
export const PCM_WORKLET_SOURCE = `
class NabyPcmBlocks extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(${CAPTURE_BLOCK}); this.n = 0;
    this.ratio = sampleRate / ${CAPTURE_SAMPLE_RATE};
    this.win = Math.max(1, Math.round(this.ratio));
    this.hist = new Float32Array(this.win); this.h = 0; this.sum = 0;
    this.next = 0; this.idx = 0; this.prev = 0;
  }
  emit(v) {
    this.buf[this.n++] = v;
    if (this.n === this.buf.length) {
      const out = this.buf.slice();
      this.port.postMessage(out, [out.buffer]);
      this.n = 0;
    }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.ratio === 1) { for (let i = 0; i < ch.length; i++) this.emit(ch[i]); return true; }
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i] - this.hist[this.h]; this.hist[this.h] = ch[i]; this.h = (this.h + 1) % this.win;
      const x = this.sum / this.win;
      while (this.next <= this.idx) {
        const frac = 1 - (this.idx - this.next);
        this.emit(this.prev + (x - this.prev) * frac);
        this.next += this.ratio;
      }
      this.prev = x; this.idx += 1;
    }
    return true;
  }
}
registerProcessor('naby-pcm-blocks', NabyPcmBlocks);
`

export type CaptureHandle = {
  /** Stop the microphone and release the audio graph. Idempotent. */
  stop(): void
  /** The audio context's rate. Blocks are ALWAYS 16 kHz; the worklet resamples. */
  sampleRate: number
}

export class MicUnavailableError extends Error {
  constructor(
    message: string,
    readonly reason: 'denied' | 'no-device' | 'unsupported' | 'other',
  ) {
    super(message)
    this.name = 'MicUnavailableError'
  }
}

/**
 * Make the capture's AudioContext. Call it SYNCHRONOUSLY in the click handler,
 * before any await, and hand it to `startCapture`: iOS Safari only lets an
 * AudioContext start inside the user's tap, and by the time getUserMedia's
 * permission prompt has been answered that moment is gone.
 */
export function createCaptureContext(): AudioContext | undefined {
  if (typeof AudioContext === 'undefined') return undefined
  // 16 kHz when the browser allows it; otherwise its own rate, and the worklet
  // resamples (see PCM_WORKLET_SOURCE).
  let ctx: AudioContext
  try {
    ctx = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE })
  } catch {
    ctx = new AudioContext()
  }
  // Resume inside the gesture too; harmless where it is already running.
  void ctx.resume().catch(() => {})
  return ctx
}

export async function startCapture(opts: {
  deviceId?: string
  onBlock: (pcm: Float32Array) => void
  /** From `createCaptureContext()`, made inside the user's tap. */
  context?: AudioContext
}): Promise<CaptureHandle> {
  const md = globalThis.navigator?.mediaDevices
  if (!md?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
    throw new MicUnavailableError('microphone capture is not supported here', 'unsupported')
  }

  const constraints = (deviceId?: string): MediaStreamConstraints => ({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      // OFF: dictation plays nothing back, so there is no echo to cancel, and on
      // iOS asking for it switches the mic into voice-processing mode, whose
      // warm-up can swallow the first syllables (field report, 2026-12-10).
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: true,
    },
  })
  let media: MediaStream
  try {
    try {
      media = await md.getUserMedia(constraints(opts.deviceId))
    } catch (e) {
      // The chosen microphone was unplugged since Settings: fall back to the
      // system default rather than refuse to record.
      const name = (e as { name?: string }).name
      if (!opts.deviceId || (name !== 'OverconstrainedError' && name !== 'NotFoundError')) throw e
      media = await md.getUserMedia(constraints())
    }
  } catch (e) {
    const name = (e as { name?: string }).name
    const reason =
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError'
          ? 'no-device'
          : 'other'
    throw new MicUnavailableError((e as Error).message || String(e), reason)
  }

  const ctx = opts.context ?? createCaptureContext()
  if (!ctx) throw new MicUnavailableError('audio capture is not supported here', 'unsupported')
  const url = URL.createObjectURL(new Blob([PCM_WORKLET_SOURCE], { type: 'text/javascript' }))
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    for (const t of media.getTracks()) t.stop()
    void ctx.close().catch(() => {})
  }
  try {
    await ctx.audioWorklet.addModule(url)
    const source = ctx.createMediaStreamSource(media)
    const node = new AudioWorkletNode(ctx, 'naby-pcm-blocks', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 })
    node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (!stopped) opts.onBlock(e.data)
    }
    source.connect(node)
    if (ctx.state === 'suspended') await ctx.resume()
  } catch (e) {
    stop()
    throw new MicUnavailableError((e as Error).message || String(e), 'other')
  } finally {
    URL.revokeObjectURL(url)
  }
  return { stop, sampleRate: ctx.sampleRate }
}
