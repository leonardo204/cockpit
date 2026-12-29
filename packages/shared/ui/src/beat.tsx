'use client';

// One slow shared beat per document for "working" indicators (speaking avatars,
// running dots), instead of an infinite CSS animation on each of them.
//
// Why: any running CSS animation makes Chromium produce a frame every vsync for
// as long as it runs. A turn can wait for minutes, and measured on 1.59.6 the
// two speaking avatars plus one running dot cost ~30% renderer + ~19% GPU CPU
// for the whole wait (box-shadow repaints every frame). Composited (opacity) or
// stepped animations still cost 13-16%. Flipping one attribute on <html> every
// BEAT_MS wakes the page twice a second instead: ~4% total.
//
// The timer runs only while at least one indicator is mounted in this document
// (ref-counted), so an idle app has no timer at all. Styles live in globals.css
// under `:root[data-beat]`; reduced motion keeps the indicators still.

import { useEffect, type HTMLAttributes } from 'react';

export const BEAT_MS = 600;
export const BEAT_ATTR = 'data-beat';

type DocBeat = { count: number; timer?: ReturnType<typeof setInterval> };
const beats = new WeakMap<Document, DocBeat>();

/** Hold the beat in `doc` until the returned release is called. */
export function acquireBeat(doc: Document): () => void {
  let b = beats.get(doc);
  if (!b) {
    b = { count: 0 };
    beats.set(doc, b);
  }
  const beat = b;
  beat.count++;
  if (beat.count === 1) {
    const view = doc.defaultView;
    beat.timer = (view ?? globalThis).setInterval(() => {
      doc.documentElement.toggleAttribute(BEAT_ATTR);
    }, BEAT_MS);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    beat.count--;
    if (beat.count > 0) return;
    if (beat.timer !== undefined) clearInterval(beat.timer);
    beat.timer = undefined;
    doc.documentElement.removeAttribute(BEAT_ATTR);
  };
}

/** Keep the document's beat running while `active`. */
export function useBeat(active: boolean): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    return acquireBeat(document);
  }, [active]);
}

/** A dot that blinks on the shared beat (replaces `animate-pulse` on "running" dots). */
export function PulseDot({ className = '', ...rest }: HTMLAttributes<HTMLSpanElement>) {
  useBeat(true);
  return <span {...rest} className={`beat-pulse ${className}`} />;
}
