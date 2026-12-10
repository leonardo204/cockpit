/**
 * /ws/speech — voice input from a BROWSER (specs/speech-input.md §3.6, S5).
 *
 * The desktop window talks to the speech engine over Electron IPC. A browser —
 * this PC's, or a phone over Tailscale — has no preload, so it talks here; the
 * engine behind both is the same `SpeechController`, which the Electron main
 * process installs as the speech HOST (runtime `getSpeechHost`). Under plain
 * `node server.mjs` there is no host and every request answers `unavailable`.
 *
 * AUTHENTICATION IS NOT HERE, ON PURPOSE. The embedded server's guard checks
 * every upgrade (window token, browser token, paired-device token, Origin)
 * before routing reaches this file — electron/next-server.ts `server.on('upgrade')`.
 *
 * PROTOCOL — one socket, at most one stream at a time:
 *
 *   client → server  text   { rid, op: 'status' | 'download' | 'cancelDownload'
 *                                    | 'delete' | 'prewarm' | 'start' | 'finish'
 *                                    | 'cancel', language? }
 *                    binary 16-bit LE mono PCM at 16 kHz for the open stream
 *   server → client  text   { rid, ok: true, value } | { rid, ok: false, error }
 *                           { event: { kind: 'status' | 'text' | 'error', … } }
 *
 * 16-bit, not float32: half the bytes over a phone connection (32 KB/s), and the
 * recogniser loses nothing at that depth.
 */
import { randomUUID } from 'crypto';
import type { WebSocket, RawData } from 'ws';
import { getSpeechHost, int16ToFloat32, type SpeechHostEvent } from '../../../dist/naby-runtime.mjs';

/** One 80 ms block is 2,560 bytes; anything past a second of audio per frame is refused. */
const MAX_FRAME_BYTES = 32_000;

type Request = { rid?: unknown; op?: unknown; language?: unknown };

function send(ws: WebSocket, msg: unknown): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function bytesOf(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

export function runSpeechSocket(ws: WebSocket): void {
  const host = getSpeechHost();
  const owner = `ws:${randomUUID()}`;
  let streamId: string | undefined;

  const off = host?.addListener((event: SpeechHostEvent, eventOwner?: string) => {
    if (eventOwner !== undefined && eventOwner !== owner) return;
    if (event.kind !== 'status' && event.id !== streamId) return;
    send(ws, { event });
  });

  const reply = (rid: unknown, run: () => unknown | Promise<unknown>) => {
    Promise.resolve()
      .then(run)
      .then(
        (value) => send(ws, { rid, ok: true, value: value ?? null }),
        (e: unknown) => send(ws, { rid, ok: false, error: { message: (e as Error)?.message ?? String(e) } }),
      );
  };

  ws.on('message', (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      if (!host || !streamId) return;
      const bytes = bytesOf(data);
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_FRAME_BYTES) return;
      host.feed(owner, streamId, int16ToFloat32(bytes));
      return;
    }
    let req: Request;
    try {
      req = JSON.parse(String(data)) as Request;
    } catch {
      return;
    }
    const { rid, op } = req;
    if (!host) {
      send(ws, { rid, ok: false, error: { message: 'voice input is not available on this server' } });
      return;
    }
    switch (op) {
      case 'status':
        return reply(rid, () => host.status());
      case 'download':
        return reply(rid, () => {
          host.startDownload();
          return host.status();
        });
      case 'cancelDownload':
        return reply(rid, () => host.cancelDownload());
      case 'delete':
        return reply(rid, () => {
          host.deleteModel();
          return host.status();
        });
      case 'prewarm':
        return reply(rid, () => host.prewarm());
      case 'start':
        return reply(rid, async () => {
          if (streamId) host.cancel(owner, streamId);
          streamId = undefined;
          const language = typeof req.language === 'string' ? req.language : undefined;
          const id = await host.start(owner, language ? { language } : {});
          streamId = id;
          return { id };
        });
      case 'finish':
        return reply(rid, async () => {
          const id = streamId;
          if (!id) throw new Error('no open speech stream');
          try {
            return { text: await host.finish(owner, id) };
          } finally {
            if (streamId === id) streamId = undefined;
          }
        });
      case 'cancel':
        return reply(rid, () => {
          if (streamId) host.cancel(owner, streamId);
          streamId = undefined;
        });
      default:
        send(ws, { rid, ok: false, error: { message: `unknown op ${String(op)}` } });
    }
  });

  ws.on('close', () => {
    off?.();
    host?.releaseOwner(owner);
  });
}
