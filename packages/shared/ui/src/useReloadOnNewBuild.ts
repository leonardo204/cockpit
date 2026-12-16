'use client';

// packages/shared/ui/src/useReloadOnNewBuild.ts
//
// A SCREEN LEFT OPEN ACROSS AN APP UPDATE (2026-12-17 report: a remote tab kept
// over Tailscale showed only a white page the next day).
//
// The desktop app updates and restarts; every client chunk gets a new name. A
// browser tab that loaded the old build keeps running old code that asks for
// chunks which no longer exist, and the page goes blank instead of recovering.
// Two recoveries, both a single plain reload:
//
//   1. The server pushes the build it serves on /ws/global-state (`buildId`).
//      The first id a screen sees is its own; a different one later means the
//      app was updated under it.
//   2. A chunk that fails to load (`ChunkLoadError`, "Loading chunk …", a failed
//      dynamic import) is the same situation seen from the other end.
//
// Reloading is safe: an unsent message is kept as the session's server draft
// (device-handoff R11). It is rate-limited so a genuinely broken build cannot
// loop the page.

import { useCallback, useEffect, useRef } from 'react';
import { useWebSocket } from './useWebSocket';

const GUARD_KEY = 'naby.reloadedForBuildAt';
const GUARD_MS = 60_000;

/** Whether an error is a chunk that could not be loaded. */
export function isChunkLoadError(err: unknown): boolean {
  const e = err as { name?: string; message?: string } | null | undefined;
  const text = `${e?.name ?? ''} ${e?.message ?? (typeof err === 'string' ? err : '')}`;
  return /ChunkLoadError|Loading chunk [\w-]+ failed|Loading CSS chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
    text,
  );
}

/** Decide whether a push means "reload now". Pure; the hook owns the state. */
export function buildChanged(seen: string | undefined, pushed: unknown): { reload: boolean; seen: string | undefined } {
  if (typeof pushed !== 'string' || !pushed) return { reload: false, seen };
  if (seen === undefined) return { reload: false, seen: pushed };
  return { reload: pushed !== seen, seen };
}

function reloadOnce(reason: string): void {
  try {
    const last = Number(sessionStorage.getItem(GUARD_KEY) ?? 0);
    if (Date.now() - last < GUARD_MS) return;
    sessionStorage.setItem(GUARD_KEY, String(Date.now()));
  } catch {
    /* no storage: still reload once */
  }
  console.info(`[naby] reloading: ${reason}`);
  window.location.reload();
}

export function useReloadOnNewBuild(): void {
  const seenRef = useRef<string | undefined>(undefined);

  const onPush = useCallback((raw: unknown) => {
    const data = (raw as { type?: string; data?: { buildId?: unknown } } | null)?.data;
    if ((raw as { type?: string } | null)?.type !== 'global-state' || !data) return;
    const d = buildChanged(seenRef.current, data.buildId);
    seenRef.current = d.seen;
    if (d.reload) reloadOnce('the app was updated');
  }, []);
  useWebSocket({ url: '/ws/global-state', onMessage: onPush });

  useEffect(() => {
    const onError = (ev: ErrorEvent) => {
      if (isChunkLoadError(ev.error ?? ev.message)) reloadOnce('a chunk of the old build is gone');
    };
    const onRejection = (ev: PromiseRejectionEvent) => {
      if (isChunkLoadError(ev.reason)) reloadOnce('a chunk of the old build is gone');
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
}
