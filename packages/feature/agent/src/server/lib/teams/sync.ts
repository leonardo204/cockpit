// packages/feature/agent/src/server/lib/teams/sync.ts
//
// KEEPING WATCHED ROOMS ON THIS MACHINE (specs/teams-graph.md §5c).
//
// For every watched chat and channel: fetch what changed since the last sync,
// keep it in teams.db (raw JSON deflated + plain text), rebuild the
// conversation chunks of the touched window, and embed what is not embedded
// yet. Runs from the watcher loop, after the missed-message check, so it shares
// its pause-on-sleep and its backoff.
//
// First sync of a room reaches back 30 days (R-R5 / R-N8); "go further back"
// asks for 30 more days at a time. Nothing older than the retention window
// (default 180 days, R-R3) is fetched or kept.

import { createHash } from 'node:crypto';
import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { embedTextsForTeams, usableEmbeddingModelId } from '../memoryEmbeddings';
import { parseChannelWatchId } from './channels';
import { graphDepsFor, myTeamsId } from './chats';
import { teamsDb, type MessageInput, type StoredMessage, type TeamsDb } from './db';
import { graphRequest, isExternalMember, listChannelMessages, type GraphChatMessage, type GraphDeps, type GraphMember } from './graph';
import { readTeamsConfig } from './config';
import type { RoomMember } from './db';
import { attachmentNames, htmlToText } from './text';
import { readWatchedChats } from './watch';

const gb = globalThis as typeof globalThis & {
  __nabyTeamsFullBackfill?: Record<string, FullBackfillState>;
  __nabyTeamsMembersAt?: Record<string, number>;
};

export const TEAMS_RETENTION_KEY = 'teams.retentionDays';
export const TEAMS_RETENTION_DEFAULT_DAYS = 180;
export const TEAMS_FIRST_SYNC_DAYS = 30;
/** A room is synced at most this often (unless forced). */
export const TEAMS_SYNC_MIN_GAP_MS = 10 * 60_000;
/** Chunk rules (R-E1): same room (same thread in a channel), gaps under 10 min, ~1600 chars. */
export const CHUNK_GAP_MS = 10 * 60_000;
export const CHUNK_MAX_CHARS = 1600;

export function readRetentionDays(store: Pick<Store, 'getSetting'>): number {
  const n = Number(store.getSetting(TEAMS_RETENTION_KEY));
  return Number.isFinite(n) && n >= 30 && n <= 365 ? Math.round(n) : TEAMS_RETENTION_DEFAULT_DAYS;
}

/** A Graph message as a stored row. */
export function toMessageInput(roomId: string, m: GraphChatMessage, myId: string, replyToId?: string): MessageInput {
  let text = m.body?.contentType === 'html' ? htmlToText(m.body.content ?? '') : (m.body?.content ?? '').trim();
  const files = attachmentNames(m.attachments);
  if (files.length) text = text.replace(/\[attachment\]/g, '').trim() + files.map((f) => ` [attachment: ${f}]`).join('');
  return {
    roomId,
    messageId: m.id,
    ...(replyToId ? { replyToId } : {}),
    ...(m.from?.user?.id ? { senderId: m.from.user.id } : {}),
    ...(m.from?.user?.displayName || m.from?.application?.displayName
      ? { senderName: (m.from?.user?.displayName ?? m.from?.application?.displayName)! }
      : {}),
    createdAt: m.createdDateTime ?? new Date(0).toISOString(),
    ...(m.lastModifiedDateTime ? { modifiedAt: m.lastModifiedDateTime } : {}),
    ...(m.deletedDateTime ? { deletedAt: m.deletedDateTime } : {}),
    text,
    mentionsMe: (m.mentions ?? []).some((x) => x?.mentioned?.user?.id === myId),
    ...(m.webUrl ? { webUrl: m.webUrl } : {}),
    raw: m,
  };
}

/**
 * Group a room's messages (time order) into conversation chunks: a new chunk
 * starts after a 10-minute gap, in another channel thread, or past the size cap.
 * The first line names the room so a chunk reads on its own.
 */
export function buildChunks(
  roomName: string,
  messages: StoredMessage[],
): { id: string; roomId: string; firstAt: string; lastAt: string; messageIds: string[]; text: string; hash: string }[] {
  const out: ReturnType<typeof buildChunks> = [];
  let cur: StoredMessage[] = [];
  const thread = (m: StoredMessage) => m.replyToId ?? m.messageId;
  const flush = () => {
    if (cur.length === 0) return;
    const lines = cur.map((m) => `${m.senderName ?? '?'}: ${m.text.replace(/\s+/g, ' ')}`);
    const text = `[${roomName}]\n${lines.join('\n')}`;
    out.push({
      id: `${cur[0]!.roomId}:${cur[0]!.messageId}`,
      roomId: cur[0]!.roomId,
      firstAt: cur[0]!.createdAt,
      lastAt: cur[cur.length - 1]!.createdAt,
      messageIds: cur.map((m) => m.messageId),
      text,
      hash: createHash('sha1').update(text).digest('hex'),
    });
    cur = [];
  };
  let size = 0;
  for (const m of messages) {
    if (!m.text) continue;
    const prev = cur[cur.length - 1];
    const gap = prev ? Date.parse(m.createdAt) - Date.parse(prev.createdAt) : 0;
    const isChannel = m.roomId.startsWith('channel:');
    const newThread = prev && isChannel && thread(m) !== thread(prev);
    if (prev && (gap > CHUNK_GAP_MS || newThread || size + m.text.length > CHUNK_MAX_CHARS)) {
      flush();
      size = 0;
    }
    cur.push(m);
    size += m.text.length;
  }
  flush();
  return out;
}

/** A chat's members with their organization (internal / external). */
export async function roomMembers(store: Pick<Store, 'getSetting'>, deps: GraphDeps, chatId: string): Promise<RoomMember[]> {
  const { tenantId } = readTeamsConfig(store);
  const me = await graphRequest<{ mail?: string | null; userPrincipalName?: string }>(deps, '/me?$select=mail,userPrincipalName');
  const myDomain = (me.mail ?? me.userPrincipalName ?? '').split('@')[1]?.toLowerCase();
  const page = await graphRequest<{ value?: GraphMember[] }>(deps, `/chats/${encodeURIComponent(chatId)}/members`);
  return (page.value ?? [])
    .filter((m) => m.displayName)
    .map((m) => {
      const domain = m.email?.split('@')[1]?.toLowerCase();
      return {
        ...(m.userId ? { userId: m.userId } : {}),
        name: m.displayName!,
        ...(domain ? { domain } : {}),
        external: isExternalMember(m, tenantId, myDomain),
      };
    });
}

/** Chat messages changed after `sinceIso` (edits included), newest first. */
async function chatMessagesChangedSince(deps: GraphDeps, chatId: string, sinceIso: string, max: number): Promise<GraphChatMessage[]> {
  const out: GraphChatMessage[] = [];
  let next: string | undefined =
    `/chats/${encodeURIComponent(chatId)}/messages?$top=50&$orderby=lastModifiedDateTime desc&$filter=lastModifiedDateTime gt ${sinceIso}`;
  while (next && out.length < max) {
    const page: { value?: GraphChatMessage[]; '@odata.nextLink'?: string } = await graphRequest(deps, next);
    for (const m of page.value ?? []) if (!m.messageType || m.messageType === 'message') out.push(m);
    next = page['@odata.nextLink'];
  }
  return out.slice(0, max);
}

export interface SyncResult {
  rooms: number;
  stored: number;
  embedded: number;
  pruned: number;
}

/**
 * Sync one room. `backfillDays` reaches further back than what is stored
 * (R-R5); otherwise it picks up from `syncedUntil`.
 */
export async function syncRoom(
  store: Pick<Store, 'getSetting'>,
  room: { id: string; name: string },
  opts: { deps?: GraphDeps; db?: TeamsDb; now?: number; backfillDays?: number } = {},
): Promise<number> {
  const deps = opts.deps ?? graphDepsFor(store);
  const db = opts.db ?? teamsDb();
  const now = opts.now ?? Date.now();
  const myId = await myTeamsId(deps);
  const channel = parseChannelWatchId(room.id);
  const known = db.getRoom(room.id);
  // A room kept in full has no retention floor (the user asked for its whole history).
  const retentionFloor = known?.keepAll ? 0 : now - readRetentionDays(store) * 86_400_000;
  // A chat's type (1:1 or group) decides whether its asks are "addressed to me"
  // (§5b.4); fetched once, when the room is first stored.
  let chatType = known?.chatType;
  if (!channel && !chatType) {
    try {
      chatType = (await graphRequest<{ chatType?: string }>(deps, `/chats/${encodeURIComponent(room.id)}?$select=chatType`)).chatType;
    } catch {
      chatType = undefined;
    }
  }
  db.upsertRoom({ roomId: room.id, kind: channel ? 'channel' : 'chat', displayName: room.name, ...(chatType ? { chatType } : {}) });
  // Who is in the room, and who is from outside the organization (§5b) —
  // fetched when first stored, then about once a day.
  const membersAt = (gb.__nabyTeamsMembersAt ??= {});
  if (!channel && (!known?.members || now - (membersAt[room.id] ?? 0) > 20 * 3_600_000)) {
    try {
      const members = await roomMembers(store, deps, room.id);
      db.upsertRoom({ roomId: room.id, kind: 'chat', displayName: room.name, members });
      membersAt[room.id] = now;
    } catch {
      /* members are a nicety for the note; the sync goes on */
    }
  }

  let sinceMs: number;
  if (opts.backfillDays) {
    const oldest = db.roomStats().find((r) => r.roomId === room.id)?.oldest;
    const from = oldest ? Date.parse(oldest) : now;
    sinceMs = Math.max(retentionFloor, from - opts.backfillDays * 86_400_000);
  } else {
    sinceMs = known?.syncedUntil ? Date.parse(known.syncedUntil) : now - TEAMS_FIRST_SYNC_DAYS * 86_400_000;
    sinceMs = Math.max(retentionFloor, sinceMs);
  }
  const sinceIso = new Date(sinceMs).toISOString();
  const rows: MessageInput[] = [];
  if (channel) {
    const threads = await listChannelMessages(deps, channel.teamId, channel.channelId, {
      sinceIso,
      max: 200,
      repliesFor: 200,
      repliesPer: 50,
    });
    for (const { post, replies } of threads) {
      rows.push(toMessageInput(room.id, post, myId));
      for (const r of replies) rows.push(toMessageInput(room.id, r, myId, post.id));
    }
  } else if (opts.backfillDays) {
    // Backfill walks created time: edits to old messages are not the point.
    const { listChatMessages } = await import('./graph');
    for (const m of await listChatMessages(deps, room.id, { sinceIso, max: 500 })) rows.push(toMessageInput(room.id, m, myId));
  } else {
    for (const m of await chatMessagesChangedSince(deps, room.id, sinceIso, 500)) rows.push(toMessageInput(room.id, m, myId));
  }
  const kept = rows.filter((r) => Date.parse(r.createdAt) >= retentionFloor);
  db.upsertMessages(kept);
  // Older messages came in: the note is rebuilt from the new beginning, so what
  // was decided or promised back then makes it into the note too.
  if (opts.backfillDays && kept.length) {
    const oldest = kept.map((r) => r.createdAt).sort()[0]!;
    db.resetRoomNote(room.id, new Date(Date.parse(oldest) - 1).toISOString());
  }
  if (!opts.backfillDays) db.upsertRoom({ roomId: room.id, kind: channel ? 'channel' : 'chat', displayName: room.name, syncedUntil: new Date(now).toISOString() });

  // Rebuild the chunks of the touched window (from the oldest touched message).
  const touched = kept.map((r) => r.createdAt).sort()[0];
  if (touched) {
    const windowStart = new Date(Date.parse(touched) - CHUNK_GAP_MS).toISOString();
    db.replaceChunks(room.id, buildChunks(room.name, db.roomMessages(room.id, { from: windowStart, limit: 5000 })));
  }
  return kept.length;
}

/** Embed up to `limit` chunks that are not embedded for the loaded model yet. */
export async function embedPendingChunks(db: TeamsDb = teamsDb(), limit = 150): Promise<number> {
  // Only the id, without loading the model: this runs every couple of minutes,
  // and embedding a probe text here kept ~500 MB loaded all day with nothing to
  // embed (it was used again before the 5-minute idle unload, every time).
  const modelId = usableEmbeddingModelId();
  if (!modelId) return 0;
  const todo = db.chunksToEmbed(modelId, limit);
  if (todo.length === 0) return 0;
  const out = await embedTextsForTeams(todo.map((c) => c.text), 'passage');
  if (!out) return 0;
  todo.forEach((c, i) => db.setChunkVector(c.id, out.modelId, out.vectors[i]!));
  return todo.length;
}

const g = globalThis as typeof globalThis & { __nabyTeamsLastSync?: Record<string, number> };

/** Sync the watched rooms that are due, prune, and embed a batch. Never throws past a room. */
export async function syncWatchedRooms(
  store: Pick<Store, 'getSetting'>,
  opts: { deps?: GraphDeps; force?: boolean; now?: number } = {},
): Promise<SyncResult> {
  const now = opts.now ?? Date.now();
  const last = (g.__nabyTeamsLastSync ??= {});
  const db = teamsDb();
  let stored = 0;
  let rooms = 0;
  for (const w of readWatchedChats(store)) {
    if (!opts.force && last[w.id] && now - last[w.id]! < TEAMS_SYNC_MIN_GAP_MS) continue;
    try {
      stored += await syncRoom(store, w, { ...(opts.deps ? { deps: opts.deps } : {}), db, now });
      last[w.id] = now;
      rooms += 1;
    } catch (e) {
      console.warn(`[teams] sync of one room failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
    }
  }
  const pruned = db.prune(new Date(now - readRetentionDays(store) * 86_400_000).toISOString());
  let embedded = 0;
  try {
    embedded = await embedPendingChunks(db);
  } catch {
    embedded = 0;
  }
  return { rooms, stored, embedded, pruned };
}

// ── keep a room in full (user request, 2026-12-16) ───────────────────────────

export interface FullBackfillState {
  state: 'running' | 'done' | 'failed';
  fetched: number;
  error?: string;
  startedAt: number;
}



export function fullBackfillStates(): Record<string, FullBackfillState> {
  return (gb.__nabyTeamsFullBackfill ??= {});
}

/**
 * Keep a room's WHOLE history: mark it exempt from retention, then fetch every
 * message back to the room's beginning, page by page, storing as it goes.
 * Runs in the background; progress is read with `fullBackfillStates`. When it
 * ends, the room's chunks are rebuilt and its note starts over from the first
 * message, so the long memory covers the whole relationship.
 */
export function startFullBackfill(
  store: Pick<Store, 'getSetting'>,
  room: { id: string; name: string },
  opts: { deps?: GraphDeps; db?: TeamsDb } = {},
): FullBackfillState {
  const states = fullBackfillStates();
  const cur = states[room.id];
  if (cur?.state === 'running') return cur;
  const deps = opts.deps ?? graphDepsFor(store);
  const db = opts.db ?? teamsDb();
  const channel = parseChannelWatchId(room.id);
  const known = db.getRoom(room.id);
  db.upsertRoom({ roomId: room.id, kind: channel ? 'channel' : 'chat', displayName: room.name, keepAll: true, ...(known?.syncedUntil ? { syncedUntil: known.syncedUntil } : {}) });
  const st: FullBackfillState = { state: 'running', fetched: 0, startedAt: Date.now() };
  states[room.id] = st;
  void (async () => {
    try {
      const myId = await myTeamsId(deps);
      const flush = (rows: MessageInput[]) => {
        if (rows.length) db.upsertMessages(rows);
        st.fetched += rows.length;
      };
      if (channel) {
        const threads = await listChannelMessages(deps, channel.teamId, channel.channelId, { max: 100_000, repliesFor: 100_000, repliesPer: 50 });
        const rows: MessageInput[] = [];
        for (const { post, replies } of threads) {
          rows.push(toMessageInput(room.id, post, myId));
          for (const r of replies) rows.push(toMessageInput(room.id, r, myId, post.id));
          if (rows.length >= 500) flush(rows.splice(0));
        }
        flush(rows);
      } else {
        let next: string | undefined = `/chats/${encodeURIComponent(room.id)}/messages?$top=50&$orderby=createdDateTime desc`;
        let batch: MessageInput[] = [];
        while (next) {
          const page: { value?: GraphChatMessage[]; '@odata.nextLink'?: string } = await graphRequest(deps, next);
          for (const m of page.value ?? []) if (!m.messageType || m.messageType === 'message') batch.push(toMessageInput(room.id, m, myId));
          if (batch.length >= 500) {
            flush(batch);
            batch = [];
          }
          next = page['@odata.nextLink'];
        }
        flush(batch);
      }
      const all = db.roomMessages(room.id, { limit: 1_000_000 });
      db.replaceChunks(room.id, buildChunks(room.name, all));
      if (all.length) db.resetRoomNote(room.id, new Date(Date.parse(all[0]!.createdAt) - 1).toISOString());
      st.state = 'done';
    } catch (e) {
      st.state = 'failed';
      st.error = e instanceof Error ? e.message.slice(0, 200) : String(e);
    }
  })();
  return st;
}

/** Stop keeping a room in full: it falls back under the retention window. */
export function stopKeepAll(roomId: string, name: string, db: TeamsDb = teamsDb()): void {
  const known = db.getRoom(roomId);
  if (!known) return;
  db.upsertRoom({ roomId, kind: known.kind, displayName: name, keepAll: false });
}
