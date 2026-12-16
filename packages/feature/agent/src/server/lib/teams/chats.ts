// packages/feature/agent/src/server/lib/teams/chats.ts
//
// Recent chats as naby and the sidebar see them (specs/teams-graph.md §5, §5a.3):
// a name a person would use, whether it is unread for me, whether it is watched,
// and the last message's time and sender. Two list calls (previews, members)
// merged by id; names are cached for ten minutes because members rarely change
// and every popover open would otherwise cost a second Graph call.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { getTeamsAccessToken } from './auth';
import {
  chatDisplayName,
  getMe,
  isChatUnread,
  listChatMessages,
  listChats,
  listChatsWithMembers,
  type GraphChatMessage,
  type GraphDeps,
} from './graph';
import { attachmentNames, htmlToText } from './text';
import { readWatchedChats } from './watch';

export interface ChatSummary {
  id: string;
  name: string;
  type: string;
  unread: boolean;
  watched: boolean;
  lastAt?: string;
  lastFrom?: string;
  webUrl?: string;
}

type Cache = { meId?: string; meName?: string; names?: { at: number; byId: Map<string, string> } };
const g = globalThis as typeof globalThis & { __nabyTeamsChatCache?: Cache };
const cache = (): Cache => (g.__nabyTeamsChatCache ??= {});

const NAME_TTL_MS = 10 * 60_000;

export function resetTeamsChatCacheForTests(): void {
  g.__nabyTeamsChatCache = {};
}

export function graphDepsFor(store: Pick<Store, 'getSetting'>): GraphDeps {
  return { token: () => getTeamsAccessToken(store) };
}

export async function myTeamsId(deps: GraphDeps): Promise<string> {
  const c = cache();
  if (!c.meId) {
    const me = await getMe(deps);
    c.meId = me.id;
    if (me.displayName) c.meName = me.displayName;
  }
  return c.meId;
}

async function chatNames(deps: GraphDeps, myId: string): Promise<Map<string, string>> {
  const c = cache();
  if (c.names && Date.now() - c.names.at < NAME_TTL_MS) return c.names.byId;
  const byId = new Map<string, string>();
  for (const chat of await listChatsWithMembers(deps, 50)) {
    byId.set(chat.id, chatDisplayName(chat, chat.members, myId));
  }
  c.names = { at: Date.now(), byId };
  return byId;
}

export async function recentChats(store: Pick<Store, 'getSetting'>, deps: GraphDeps = graphDepsFor(store)): Promise<ChatSummary[]> {
  const myId = await myTeamsId(deps);
  const [chats, names] = await Promise.all([listChats(deps, 50), chatNames(deps, myId)]);
  const watched = new Set(readWatchedChats(store).map((w) => w.id));
  return chats
    .map((c): ChatSummary => {
      const last = c.lastMessagePreview;
      return {
        id: c.id,
        name: names.get(c.id) ?? (c.topic?.trim() || '(chat)'),
        type: c.chatType ?? 'unknown',
        unread: isChatUnread(c, myId) === true,
        watched: watched.has(c.id),
        ...(last?.createdDateTime ? { lastAt: last.createdDateTime } : {}),
        ...(last?.from?.user?.displayName ? { lastFrom: last.from.user.displayName } : {}),
        ...(c.webUrl ? { webUrl: c.webUrl } : {}),
      };
    })
    .sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
}

/** One message as one transcript line: `[MM-DD HH:MM] name: text`. */
export function messageLine(m: GraphChatMessage, myId: string, timeZone?: string): string {
  const who =
    m.from?.user?.id === myId ? 'me' : (m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'unknown');
  let text = m.body?.contentType === 'html' ? htmlToText(m.body.content ?? '') : (m.body?.content ?? '').trim();
  const files = attachmentNames(m.attachments);
  if (files.length) text = text.replace(/\[attachment\]/g, '').trim() + files.map((f) => ` [attachment: ${f}]`).join('');
  const at = m.createdDateTime ? new Date(m.createdDateTime) : undefined;
  const stamp = at
    ? at.toLocaleString('sv-SE', { ...(timeZone ? { timeZone } : {}), hour12: false }).slice(5, 16)
    : '??-?? ??:??';
  return `[${stamp}] ${who}: ${text.replace(/\n/g, '\n    ')}`;
}

/** Oldest-first transcript of a chat since `sinceIso`, capped at `max` messages. */
export async function chatTranscript(
  store: Pick<Store, 'getSetting'>,
  chatId: string,
  opts: { sinceIso?: string; max?: number },
  deps: GraphDeps = graphDepsFor(store),
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const myId = await myTeamsId(deps);
  const max = opts.max ?? 200;
  const msgs = await listChatMessages(deps, chatId, { ...(opts.sinceIso ? { sinceIso: opts.sinceIso } : {}), max: max + 1 });
  const truncated = msgs.length > max;
  const kept = msgs.slice(0, max).reverse();
  return { lines: kept.map((m) => messageLine(m, myId)), count: kept.length, truncated };
}
