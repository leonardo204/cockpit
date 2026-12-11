/**
 * POST /api/attachments/upload — a remote screen (the phone, specs/mobile-ui.md
 * §7 C3) sends one file's bytes; the office PC saves it under the naby home and
 * answers with the path the message will name (remote-access R25). The body is
 * the raw file; its name rides in the `x-file-name` header, URI-encoded.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { AppError, ValidationError } from '@cockpit/effect-core';
import { saveUploadedFile } from '../lib/attachedFilesServer';
import { nabyHomeDir } from '../../../../../../../dist/naby-runtime.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const bytes = yield* Effect.tryPromise({
      try: async () => new Uint8Array(await req.arrayBuffer()),
      catch: (cause) => new AppError({ message: 'read upload failed', cause }),
    });
    if (bytes.byteLength === 0) {
      return yield* Effect.fail(new ValidationError({ field: 'body', reason: 'empty' }));
    }
    const saved = yield* Effect.try({
      try: () => saveUploadedFile(bytes, req.headers.get('x-file-name'), { home: nabyHomeDir() }),
      catch: (cause) => new ValidationError({ field: 'body', reason: String((cause as Error)?.message ?? cause) }),
    });
    return ok(saved);
  }),
);
