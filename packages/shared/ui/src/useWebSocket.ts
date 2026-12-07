import { useEffect, useRef, useSyncExternalStore } from 'react';
// Shared backoff schedule — keeps client reconnect curve in sync with the server.
import { wsReconnectDelayMs } from '@cockpit/effect-core';

interface UseWebSocketOptions {
  /** WebSocket URL path, e.g. '/ws/watch?cwd=...' */
  url: string;
  /** Callback for incoming business messages (excludes ping) */
  onMessage: (data: unknown) => void;
  /** Whether enabled, defaults to true */
  enabled?: boolean;
}

/* ---------- per-URL connection sharing ---------- */

type Listener = (data: unknown) => void;

interface SharedConnection {
  ws: WebSocket | null;
  listeners: Set<Listener>;
  retryCount: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  connect: () => void;
  destroy: () => void;
}

const connections = new Map<string, SharedConnection>();

/* ---------- open/closed state, observable (browser-access R12) ---------- */
//
// Whether a URL's shared socket is open right now. Absent = never opened in this
// page. Kept OUTSIDE the connection object so an observer that mounts before
// the first subscriber (or after the last one left) still reads a stable value.
const openState = new Map<string, boolean>();
const openStateSubscribers = new Set<() => void>();

// When the server last answered on a URL's socket (open, or any message —
// pings included), epoch ms. A remote screen shows it beside "the office PC is
// not responding" (remote-access R21). Absent = never answered in this page.
const lastAlive = new Map<string, number>();

/** When the server last answered on `url`'s shared socket, or undefined. */
export function getWebSocketLastAliveAt(url: string): number | undefined {
  return lastAlive.get(url);
}

function setOpen(url: string, open: boolean): void {
  if (openState.get(url) === open) return;
  openState.set(url, open);
  openStateSubscribers.forEach((fn) => fn());
}

function getOrCreateConnection(url: string): SharedConnection {
  const existing = connections.get(url);
  if (existing) return existing;

  const conn: SharedConnection = {
    ws: null,
    listeners: new Set(),
    retryCount: 0,
    retryTimer: null,

    connect() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}${url}`;
      const ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        conn.retryCount = 0;
        lastAlive.set(url, Date.now());
        setOpen(url, true);
      };

      ws.onmessage = (e) => {
        lastAlive.set(url, Date.now());
        try {
          const msg = JSON.parse(e.data);
          if (msg.type === 'ping') return;
          conn.listeners.forEach(listener => listener(msg));
        } catch {
          // Ignore parse errors
        }
      };

      ws.onclose = () => {
        setOpen(url, false);
        if (conn.listeners.size === 0) return; // No subscribers left, skip reconnect
        const delay = wsReconnectDelayMs(conn.retryCount);
        conn.retryCount++;
        conn.retryTimer = setTimeout(() => conn.connect(), delay);
      };

      ws.onerror = () => {
        // onclose will fire immediately after
      };

      conn.ws = ws;
    },

    destroy() {
      if (conn.retryTimer) clearTimeout(conn.retryTimer);
      if (conn.ws) conn.ws.close();
      conn.ws = null;
      connections.delete(url);
    },
  };

  connections.set(url, conn);
  conn.connect();
  return conn;
}

/* ---------- hook ---------- */

/**
 * WebSocket hook wrapping connection, auto-reconnect (exponential backoff), and heartbeat handling.
 * Multiple calls with the same URL share a single WebSocket connection.
 */
export function useWebSocket({ url, onMessage, enabled = true }: UseWebSocketOptions): void {
  const onMessageRef = useRef(onMessage);
  useEffect(() => { onMessageRef.current = onMessage; });

  useEffect(() => {
    if (!enabled) return;

    const listener: Listener = (data) => onMessageRef.current(data);
    const conn = getOrCreateConnection(url);
    conn.listeners.add(listener);

    return () => {
      conn.listeners.delete(listener);
      if (conn.listeners.size === 0) {
        conn.destroy();
      }
    };
  }, [url, enabled]);
}

/**
 * Whether the shared socket for `url` is open: `true`, `false` once it has
 * closed, `null` before it ever opened. Observes only — it opens nothing, so a
 * component reading it does not keep a connection alive on its own.
 */
export function useWebSocketOpen(url: string): boolean | null {
  return useSyncExternalStore(
    (onChange) => {
      openStateSubscribers.add(onChange);
      return () => openStateSubscribers.delete(onChange);
    },
    () => openState.get(url) ?? null,
    () => null,
  );
}
