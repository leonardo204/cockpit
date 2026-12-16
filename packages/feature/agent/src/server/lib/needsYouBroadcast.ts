// packages/feature/agent/src/server/lib/needsYouBroadcast.ts
//
// "A TURN IS PAUSED ON YOU" — told to every open screen, once, at the moment it
// happens.
//
// THE GAP. A desktop banner already fires when a run ENDS (`unread` on the
// global-state push, sessionDoneNotify.ts). But the most expensive silence is a
// run that has NOT ended: a tool approval or a check-in question holds the turn
// open until someone answers, and expires if nobody does. Nothing about that
// state reaches the store-built snapshot — the registries are in-memory — so the
// renderer had no edge to turn into a banner, and a user in another app learned
// about the approval only after it had timed out.
//
// WHY A ONE-SHOT MESSAGE AND NOT A FIELD ON THE SNAPSHOT. The snapshot is rebuilt
// on store WRITES, and registering an approval writes nothing; adding a field
// would need a synthetic write to deliver it. The pause is an event, not a state
// the screen has to reconstruct, so it goes out as one: `{type: 'needs-you'}` on
// the same channel, read by the same hook that already handles `unread`.
//
// IT CARRIES NO TEXT. Only the session id, which pause (`approval` | `checkin`)
// and a stable id the renderer dedupes on. The banner's words come from the
// fixed catalogue in electron/notification-copy.ts, and its one label is the
// session title the renderer already holds — the tool name or the question would
// be model-authored text on an OS-drawn box.
//
// The client set is the one src/lib/globalStateBroadcast.ts publishes on
// globalThis (the WS realm fills it, route realms read it). Read here directly
// rather than imported, because packages do not import from the app's src/.

export type NeedsYouReason = 'approval' | 'checkin';

export interface NeedsYouMessage {
  type: 'needs-you';
  /** Stable per pause (the approval or check-in id), so a screen that receives
   *  it twice shows one banner. */
  id: string;
  sessionId: string;
  reason: NeedsYouReason;
}

type SocketLike = { readyState: number; send(data: string): void };

/** WebSocket.OPEN — a constant, so this file needs no `ws` import. */
const OPEN = 1;

export function needsYouMessage(input: { id: string; sessionId: string; reason: NeedsYouReason }): NeedsYouMessage {
  return { type: 'needs-you', id: input.id, sessionId: input.sessionId, reason: input.reason };
}

/**
 * Tell every open screen that `sessionId` is waiting on the user. NEVER THROWS:
 * this is the additional reach, not the record — the in-chat prompt, the
 * Telegram escalation and the timeout are all untouched by whether it arrives.
 */
export function announceNeedsYou(input: { id: string; sessionId: string; reason: NeedsYouReason }): void {
  try {
    if (!input.sessionId || !input.id) return;
    const clients = (globalThis as unknown as { __cockpitGlobalStateClients?: Set<SocketLike> })
      .__cockpitGlobalStateClients;
    if (!clients || clients.size === 0) return;
    const data = JSON.stringify(needsYouMessage(input));
    for (const ws of clients) {
      try {
        if (ws.readyState === OPEN) ws.send(data);
      } catch {
        /* one dead socket must not starve the others */
      }
    }
  } catch {
    /* an observation channel never breaks the thing it observes */
  }
}
