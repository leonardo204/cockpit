/**
 * TELL EVERY OPEN WINDOW THAT THE PROJECT LIST CHANGED (plan-naby 2.0).
 *
 * A project can appear without the window that is on screen asking for it: a
 * new chat project, the Teams project, a turn run in a new folder, another
 * window, and later device sync. Each window holds its own copy of the list, so
 * one that never hears of the change keeps showing, and saving, the old list.
 * The push carries no data; a window that gets it reads /api/projects again.
 *
 * The client set is the one `src/lib/globalStateBroadcast.ts` pins on
 * `globalThis`; this package cannot import that module, so it reads the pin.
 */
import type { Store } from '../../../../../../../dist/naby-runtime.mjs';

export const PROJECTS_CHANGED_MESSAGE = 'projects-changed';

export function announceProjectsChanged(): void {
  const clients = (globalThis as unknown as {
    __cockpitGlobalStateClients?: Set<{ readyState: number; send(data: string): void }>;
  }).__cockpitGlobalStateClients;
  if (!clients) return;
  const data = JSON.stringify({ type: PROJECTS_CHANGED_MESSAGE });
  for (const ws of clients) {
    if (ws.readyState !== 1) continue; // 1 = WebSocket.OPEN
    try {
      ws.send(data);
    } catch {
      // One dead window must not stop the others.
    }
  }
}

/** `store.touchProject`, announcing when it added a project the store did not have. */
export function touchProjectAnnounced(store: Pick<Store, 'touchProject' | 'listProjects'>, cwd: string): void {
  const isNew = !store.listProjects().some((p) => p.cwd === cwd);
  store.touchProject(cwd);
  if (isNew) announceProjectsChanged();
}
