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

const WORKLET = `
class NabyPcmBlocks extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${CAPTURE_BLOCK}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let i = 0;
    while (i < ch.length) {
      const take = Math.min(ch.length - i, this.buf.length - this.n);
      this.buf.set(ch.subarray(i, i + take), this.n);
      this.n += take; i += take;
      if (this.n === this.buf.length) {
        const out = this.buf.slice();
        this.port.postMessage(out, [out.buffer]);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('naby-pcm-blocks', NabyPcmBlocks);
`

export type CaptureHandle = {
  /** Stop the microphone and release the audio graph. Idempotent. */
  stop(): void
  /** The rate the blocks are actually in (16 kHz unless the platform refused). */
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

export async function startCapture(opts: {
  deviceId?: string
  onBlock: (pcm: Float32Array) => void
}): Promise<CaptureHandle> {
  const md = globalThis.navigator?.mediaDevices
  if (!md?.getUserMedia || typeof AudioWorkletNode === 'undefined') {
    throw new MicUnavailableError('microphone capture is not supported here', 'unsupported')
  }

  const constraints = (deviceId?: string): MediaStreamConstraints => ({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      echoCancellation: true,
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

  const ctx = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE })
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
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
