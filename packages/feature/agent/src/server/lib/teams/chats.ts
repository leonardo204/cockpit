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
  isExternalMember,
  type GraphChatMessage,
  type GraphDeps,
} from './graph';
import { attachmentNames, htmlToText } from './text';
import { readTeamsConfig } from './config';
import { readWatchedChats } from './watch';

export interface ChatSummary {
  id: string;
  name: string;
  type: string;
  unread: boolean;
  watched: boolean;
  /** Members from outside the organization (other companies, guests). */
  external?: number;
  lastAt?: string;
  lastFrom?: string;
  webUrl?: string;
}

type Cache = {
  meId?: string;
  meName?: string;
  names?: { at: number; byId: Map<string, string> };
  /** Other members' names per chat, for the send approval card (§7). */
  members?: Map<string, string[]>;
  /** How many members of each chat are from outside the organization. */
  external?: Map<string, number>;
};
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

async function chatNames(store: Pick<Store, 'getSetting'>, deps: GraphDeps, myId: string): Promise<Map<string, string>> {
  const c = cache();
  if (c.names && Date.now() - c.names.at < NAME_TTL_MS) return c.names.byId;
  const byId = new Map<string, string>();
  const members = new Map<string, string[]>();
  const external = new Map<string, number>();
  const { tenantId } = readTeamsConfig(store);
  for (const chat of await listChatsWithMembers(deps, 50)) {
    external.set(chat.id, (chat.members ?? []).filter((m) => m.userId !== myId && isExternalMember(m, tenantId)).length);
    byId.set(chat.id, chatDisplayName(chat, chat.members, myId));
    members.set(
      chat.id,
      (chat.members ?? []).filter((m) => m.userId !== myId && m.displayName).map((m) => m.displayName!),
    );
  }
  c.names = { at: Date.now(), byId };
  c.members = members;
  c.external = external;
  return byId;
}

export async function recentChats(store: Pick<Store, 'getSetting'>, deps: GraphDeps = graphDepsFor(store)): Promise<ChatSummary[]> {
  const myId = await myTeamsId(deps);
  const [chats, names] = await Promise.all([listChats(deps, 50), chatNames(store, deps, myId)]);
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
        ...(cache().external?.get(c.id) ? { external: cache().external!.get(c.id)! } : {}),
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

/**
 * What the send approval card adds to the tool input (teams-graph §7): the
 * chat's name and who will read the message. Synchronous, from the cache the
 * list/read calls filled — the card is drawn before the executor runs, so a
 * Graph call here would hold the prompt up. A cache miss adds nothing; the card
 * still shows the chat and the exact text.
 */
export function teamsSendCardInfo(input: unknown): { chatName: string; recipients: string[] } | undefined {
  const rec = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const q = typeof rec.chat === 'string' ? rec.chat.trim() : '';
  const c = cache();
  if (!q || !c.names) return undefined;
  let id: string | undefined;
  if (c.names.byId.has(q)) id = q;
  else {
    const lower = q.toLowerCase();
    const hits = [...c.names.byId.entries()].filter(([, name]) => name.toLowerCase() === lower);
    if (hits.length === 1) id = hits[0]![0];
  }
  if (!id) return undefined;
  const all = c.members?.get(id) ?? [];
  const recipients = all.length > 12 ? [...all.slice(0, 12), `+${all.length - 12}`] : all;
  return { chatName: c.names.byId.get(id)!, recipients };
}
