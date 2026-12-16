// packages/feature/agent/src/server/lib/teams/watch.ts
//
// The chats the user chose to watch (specs/teams-graph.md §5.1). naby summarizes,
// files todos from and (later) keeps room notes for these only; reading any
// other chat needs the user's say-so in the conversation.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';

export const TEAMS_WATCHED_KEY = 'teams.watchedChats';

export interface WatchedChat {
  id: string;
  name: string;
}

/** Most chats a user can watch. Each costs a Graph read per check. */
export const TEAMS_WATCH_MAX = 30;

export function readWatchedChats(store: Pick<Store, 'getSetting'>): WatchedChat[] {
  try {
    const raw = JSON.parse(store.getSetting(TEAMS_WATCHED_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r): r is WatchedChat => !!r && typeof r.id === 'string' && typeof r.name === 'string')
      .slice(0, TEAMS_WATCH_MAX);
  } catch {
    return [];
  }
}

export function setChatWatched(
  store: Pick<Store, 'getSetting' | 'setSetting'>,
  chat: WatchedChat,
  watched: boolean,
): { ok: true; watched: WatchedChat[] } | { ok: false; error: string } {
  const list = readWatchedChats(store).filter((c) => c.id !== chat.id);
  if (watched) {
    if (list.length >= TEAMS_WATCH_MAX) return { ok: false, error: `You can watch up to ${TEAMS_WATCH_MAX} chats.` };
    list.push({ id: chat.id, name: chat.name.slice(0, 120) });
  }
  store.setSetting(TEAMS_WATCHED_KEY, JSON.stringify(list));
  return { ok: true, watched: list };
}

export function isWatched(store: Pick<Store, 'getSetting'>, chatId: string): boolean {
  return readWatchedChats(store).some((c) => c.id === chatId);
}
