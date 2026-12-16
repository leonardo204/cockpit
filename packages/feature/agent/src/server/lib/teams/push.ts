// packages/feature/agent/src/server/lib/teams/push.ts
//
// Small pushes to every open screen on /ws/global-state (teams-graph §5a.3):
//
//   {type: 'teams-changed'}    — a check ran; the Teams panel refetches, so its
//                                badge follows the watcher instead of its own
//                                three-minute poll.
//   {type: 'teams-open-panel'} — the user clicked a missed-message banner; the
//                                panel opens.
//
// Text-free, like needsYouBroadcast. Reads the client set the WS realm pins on
// globalThis.

type SocketLike = { readyState: number; send(data: string): void };

export type TeamsPush = { type: 'teams-changed' } | { type: 'teams-open-panel' };

export function pushTeamsEvent(msg: TeamsPush): void {
  try {
    const clients = (globalThis as unknown as { __cockpitGlobalStateClients?: Set<SocketLike> })
      .__cockpitGlobalStateClients;
    if (!clients) return;
    const data = JSON.stringify(msg);
    for (const ws of clients) {
      try {
        if (ws.readyState === 1) ws.send(data);
      } catch {
        /* one dead socket must not starve the others */
      }
    }
  } catch {
    /* an observation channel never breaks the thing it observes */
  }
}
