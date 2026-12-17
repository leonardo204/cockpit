// packages/feature/agent/src/server/lib/teams/db.ts
//
// WHERE TEAMS MESSAGES ARE KEPT (specs/teams-graph.md §5c.2, §5b.6).
//
// Its own SQLite file, `<naby home>/teams/teams.db` — not app.db. Two reasons:
// the messages are other people's words, and keeping them out of the database
// that holds the user's memory keeps that boundary physical (§5b.5 R-M1); and
// "delete Teams data" (§3.3) becomes deleting one file.
//
// Watched rooms only (chats and channels), within the retention window. Each
// message keeps Graph's JSON, deflated, so the text can be re-derived when the
// HTML rules change (R-R1); edits and deletions overwrite it (R-R2).
//
// Lexical search is FTS5 with the trigram tokenizer, which matches substrings
// of three characters or more. Two-character Korean words ("배포") do not match
// a trigram index, so those terms fall back to LIKE over the already-filtered
// rows (R-Q2). Semantic search embeds CONVERSATION CHUNKS, not single
// messages (R-E1), and keeps the vectors here as float32 blobs.
//
// node:sqlite is taken with process.getBuiltinModule, not an import: the Next
// bundle cannot externalize node:sqlite in dev, and createRequire would pin the
// build machine's path (CLAUDE.md, packaging-path-resolution).

import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { nabyHomeDir } from '../../../../../../../../dist/naby-runtime.mjs';

type Stmt = {
  run(...a: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...a: unknown[]): unknown;
  all(...a: unknown[]): unknown[];
};
type Db = { exec(sql: string): void; prepare(sql: string): Stmt; close(): void };

export const TEAMS_DB_SCHEMA = 3;

const DDL = `
CREATE TABLE IF NOT EXISTS messages (
  room_id      TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  reply_to_id  TEXT,
  sender_id    TEXT,
  sender_name  TEXT,
  created_at   TEXT NOT NULL,
  modified_at  TEXT,
  deleted_at   TEXT,
  text         TEXT NOT NULL,
  mentions_me  INTEGER NOT NULL DEFAULT 0,
  web_url      TEXT,
  raw          BLOB,
  raw_version  INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (room_id, message_id)
);
CREATE INDEX IF NOT EXISTS messages_time ON messages(room_id, created_at);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  room_id UNINDEXED, message_id UNINDEXED, text, sender_name, tokenize='trigram'
);
CREATE TABLE IF NOT EXISTS chunks (
  id           TEXT PRIMARY KEY,
  room_id      TEXT NOT NULL,
  first_at     TEXT NOT NULL,
  last_at      TEXT NOT NULL,
  message_ids  TEXT NOT NULL,
  text         TEXT NOT NULL,
  hash         TEXT NOT NULL,
  model_id     TEXT,
  vector       BLOB
);
CREATE INDEX IF NOT EXISTS chunks_room ON chunks(room_id, last_at);
CREATE TABLE IF NOT EXISTS rooms (
  room_id         TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  linked_cwd      TEXT,
  synced_until    TEXT,
  noted_until     TEXT,
  last_opened_at  TEXT,
  user_note       TEXT,
  web_url         TEXT,
  chat_type       TEXT,
  keep_all        INTEGER NOT NULL DEFAULT 0,
  members         TEXT
);
CREATE TABLE IF NOT EXISTS room_items (
  id          TEXT PRIMARY KEY,
  room_id     TEXT NOT NULL,
  kind        TEXT NOT NULL,
  body        TEXT NOT NULL,
  state       TEXT NOT NULL DEFAULT 'open',
  due_at      TEXT,
  todo_id     TEXT,
  source_ids  TEXT NOT NULL,
  source_at   TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  resolved_in TEXT
);
CREATE INDEX IF NOT EXISTS room_items_room ON room_items(room_id, kind, state);
`;

export interface StoredMessage {
  roomId: string;
  messageId: string;
  replyToId?: string;
  senderId?: string;
  senderName?: string;
  createdAt: string;
  modifiedAt?: string;
  deletedAt?: string;
  text: string;
  mentionsMe: boolean;
  webUrl?: string;
}

export interface MessageInput extends StoredMessage {
  /** The Graph chatMessage, kept deflated (R-R1). Omitted for a deletion. */
  raw?: unknown;
}

export interface StoredChunk {
  id: string;
  roomId: string;
  firstAt: string;
  lastAt: string;
  messageIds: string[];
  text: string;
  hash: string;
  modelId?: string;
  vector?: Float32Array;
}

export interface Room {
  roomId: string;
  kind: 'chat' | 'channel';
  displayName: string;
  linkedCwd?: string;
  syncedUntil?: string;
  notedUntil?: string;
  lastOpenedAt?: string;
  userNote?: string;
  webUrl?: string;
  /** Graph chatType for a chat (oneOnOne / group / meeting); absent for a channel. */
  chatType?: string;
  /** Kept in full, outside the retention window, at the user's request. */
  keepAll?: boolean;
  /** Who is in the room and where they are from (§5b, external parties). */
  members?: RoomMember[];
}

export interface RoomMember {
  userId?: string;
  name: string;
  /** Mail domain, lower-case, when Graph gave an address. */
  domain?: string;
  /** Not of the user's organization: another company, or a guest. */
  external: boolean;
}

export type RoomItemKind = 'overview' | 'person' | 'decision' | 'ask' | 'commitment' | 'question' | 'date' | 'term' | 'period';
export type RoomItemState = 'open' | 'done' | 'changed' | 'wrong';

export interface RoomItem {
  id: string;
  roomId: string;
  kind: RoomItemKind;
  body: string;
  state: RoomItemState;
  dueAt?: string;
  todoId?: string;
  sourceIds: string[];
  sourceAt: string;
  updatedAt: string;
  /** Concluded in ANOTHER room (2026-12-16): where, by which messages, how. */
  resolvedIn?: { roomId: string; roomName: string; messageIds: string[]; at: string; text: string };
}

export function teamsDbPath(home: string = nabyHomeDir()): string {
  return join(home, 'teams', 'teams.db');
}

type SqliteModule = { DatabaseSync: new (path: string) => Db };

function sqlite(): SqliteModule {
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  const mod = get?.('node:sqlite') as SqliteModule | undefined;
  if (!mod) throw new Error('node:sqlite is not available in this runtime');
  return mod;
}

const toVec = (b: unknown): Float32Array | undefined => {
  if (!b || !(b instanceof Uint8Array)) return undefined;
  const copy = new Uint8Array(b);
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
};
const fromVec = (v: Float32Array): Uint8Array => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));

/** Words of a query: trigram-searchable (3+ chars) and short ones (LIKE). */
export function splitQueryTerms(query: string): { long: string[]; short: string[] } {
  const words = query
    .split(/[\s,.;:!?()"'“”‘’\[\]{}<>/\\|]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 12);
  return { long: words.filter((w) => [...w].length >= 3), short: words.filter((w) => [...w].length < 3) };
}

/** An FTS5 MATCH expression that ORs the long terms, each quoted. */
export function ftsMatch(terms: string[]): string {
  return terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
}

export class TeamsDb {
  readonly path: string;
  private db: Db;

  constructor(path: string = teamsDbPath()) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.db = new (sqlite().DatabaseSync)(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(DDL);
    // Columns added after a file may already exist (CREATE TABLE IF NOT EXISTS
    // does not add them). Additive and idempotent.
    const roomCols = new Set((this.db.prepare('PRAGMA table_info(rooms)').all() as { name: string }[]).map((c) => c.name));
    if (!roomCols.has('chat_type')) this.db.exec('ALTER TABLE rooms ADD COLUMN chat_type TEXT');
    if (!roomCols.has('keep_all')) this.db.exec('ALTER TABLE rooms ADD COLUMN keep_all INTEGER NOT NULL DEFAULT 0');
    if (!roomCols.has('members')) this.db.exec('ALTER TABLE rooms ADD COLUMN members TEXT');
    const itemCols = new Set((this.db.prepare('PRAGMA table_info(room_items)').all() as { name: string }[]).map((c) => c.name));
    if (!itemCols.has('resolved_in')) this.db.exec('ALTER TABLE room_items ADD COLUMN resolved_in TEXT');
    this.db.exec(`PRAGMA user_version = ${TEAMS_DB_SCHEMA}`);
  }

  close(): void {
    this.db.close();
  }

  // ── messages ──────────────────────────────────────────────────────────────

  /** Insert or overwrite messages; a deleted one keeps only its id and time. */
  upsertMessages(rows: MessageInput[]): number {
    if (rows.length === 0) return 0;
    const put = this.db.prepare(
      `INSERT INTO messages (room_id, message_id, reply_to_id, sender_id, sender_name, created_at, modified_at, deleted_at, text, mentions_me, web_url, raw, raw_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(room_id, message_id) DO UPDATE SET
         reply_to_id = excluded.reply_to_id, sender_id = excluded.sender_id, sender_name = excluded.sender_name,
         created_at = excluded.created_at, modified_at = excluded.modified_at, deleted_at = excluded.deleted_at,
         text = excluded.text, mentions_me = excluded.mentions_me, web_url = excluded.web_url, raw = excluded.raw`,
    );
    const ftsDel = this.db.prepare('DELETE FROM messages_fts WHERE room_id = ? AND message_id = ?');
    const ftsPut = this.db.prepare('INSERT INTO messages_fts (room_id, message_id, text, sender_name) VALUES (?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const r of rows) {
        const deleted = !!r.deletedAt;
        const raw = !deleted && r.raw !== undefined ? deflateRawSync(Buffer.from(JSON.stringify(r.raw))) : null;
        put.run(
          r.roomId,
          r.messageId,
          r.replyToId ?? null,
          r.senderId ?? null,
          r.senderName ?? null,
          r.createdAt,
          r.modifiedAt ?? null,
          r.deletedAt ?? null,
          deleted ? '' : r.text,
          r.mentionsMe ? 1 : 0,
          r.webUrl ?? null,
          raw,
        );
        ftsDel.run(r.roomId, r.messageId);
        if (!deleted && r.text) ftsPut.run(r.roomId, r.messageId, r.text, r.senderName ?? '');
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return rows.length;
  }

  private rowToMessage(r: Record<string, unknown>): StoredMessage {
    return {
      roomId: String(r.room_id),
      messageId: String(r.message_id),
      ...(r.reply_to_id ? { replyToId: String(r.reply_to_id) } : {}),
      ...(r.sender_id ? { senderId: String(r.sender_id) } : {}),
      ...(r.sender_name ? { senderName: String(r.sender_name) } : {}),
      createdAt: String(r.created_at),
      ...(r.modified_at ? { modifiedAt: String(r.modified_at) } : {}),
      ...(r.deleted_at ? { deletedAt: String(r.deleted_at) } : {}),
      text: String(r.text ?? ''),
      mentionsMe: Number(r.mentions_me) === 1,
      ...(r.web_url ? { webUrl: String(r.web_url) } : {}),
    };
  }

  /** The stored raw Graph message, inflated. */
  rawMessage(roomId: string, messageId: string): unknown {
    const r = this.db.prepare('SELECT raw FROM messages WHERE room_id = ? AND message_id = ?').get(roomId, messageId) as
      | { raw?: Uint8Array | null }
      | undefined;
    if (!r?.raw) return undefined;
    return JSON.parse(inflateRawSync(Buffer.from(r.raw)).toString('utf8'));
  }

  /** Ids of a room's messages that @mention the user (for "addressed to me"). */
  mentionedIds(roomId: string): Set<string> {
    return new Set(
      (this.db.prepare('SELECT message_id FROM messages WHERE room_id = ? AND mentions_me = 1').all(roomId) as { message_id: string }[]).map(
        (r) => r.message_id,
      ),
    );
  }

  /** Ids of a room's messages sent by one of these user ids. */
  messageIdsFrom(roomId: string, senderIds: string[]): Set<string> {
    if (senderIds.length === 0) return new Set();
    return new Set(
      (this.db
        .prepare(`SELECT message_id FROM messages WHERE room_id = ? AND sender_id IN (${senderIds.map(() => '?').join(',')})`)
        .all(roomId, ...senderIds) as { message_id: string }[]).map((r) => r.message_id),
    );
  }

  /** How many messages arrived after `afterIso`. */
  countSince(roomId: string, afterIso: string): number {
    return Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND deleted_at IS NULL AND created_at > ?').get(roomId, afterIso) as {
        n: number;
      }).n,
    );
  }

  /** Messages of a room in time order, optionally in a window. */
  roomMessages(roomId: string, opts: { from?: string; to?: string; limit?: number } = {}): StoredMessage[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL
           AND (? IS NULL OR created_at > ?) AND (? IS NULL OR created_at <= ?)
         ORDER BY created_at DESC LIMIT ?`,
      )
      .all(roomId, opts.from ?? null, opts.from ?? null, opts.to ?? null, opts.to ?? null, opts.limit ?? 500) as Record<string, unknown>[];
    return rows.map((r) => this.rowToMessage(r)).reverse();
  }

  /** `n` messages either side of one message, in time order. */
  around(roomId: string, messageId: string, n = 2): StoredMessage[] {
    const at = this.db.prepare('SELECT created_at FROM messages WHERE room_id = ? AND message_id = ?').get(roomId, messageId) as
      | { created_at: string }
      | undefined;
    if (!at) return [];
    const before = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL AND created_at < ? ORDER BY created_at DESC LIMIT ?')
      .all(roomId, at.created_at, n) as Record<string, unknown>[];
    const self = this.db.prepare('SELECT * FROM messages WHERE room_id = ? AND message_id = ?').all(roomId, messageId) as Record<string, unknown>[];
    const after = this.db
      .prepare('SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL AND created_at > ? ORDER BY created_at ASC LIMIT ?')
      .all(roomId, at.created_at, n) as Record<string, unknown>[];
    return [...before.reverse(), ...self, ...after].map((r) => this.rowToMessage(r));
  }

  /**
   * Lexical search. Long terms through the trigram index (any of them), short
   * terms by LIKE (all of them) over rows the filters already narrowed.
   * Newest first.
   */
  searchLexical(opts: {
    query: string;
    roomIds?: string[];
    from?: string;
    to?: string;
    sender?: string;
    mentionsMe?: boolean;
    limit?: number;
  }): StoredMessage[] {
    const { long, short } = splitQueryTerms(opts.query);
    if (long.length === 0 && short.length === 0) return [];
    const where: string[] = ['m.deleted_at IS NULL'];
    const args: unknown[] = [];
    if (opts.roomIds?.length) {
      where.push(`m.room_id IN (${opts.roomIds.map(() => '?').join(',')})`);
      args.push(...opts.roomIds);
    }
    if (opts.from) (where.push('m.created_at > ?'), args.push(opts.from));
    if (opts.to) (where.push('m.created_at <= ?'), args.push(opts.to));
    if (opts.sender) (where.push('m.sender_name LIKE ?'), args.push(`%${opts.sender}%`));
    if (opts.mentionsMe) where.push('m.mentions_me = 1');
    for (const t of short) (where.push('(m.text LIKE ? OR m.sender_name LIKE ?)'), args.push(`%${t}%`, `%${t}%`));
    const limit = opts.limit ?? 30;
    let sql: string;
    if (long.length) {
      sql = `SELECT m.* FROM messages_fts f JOIN messages m ON m.room_id = f.room_id AND m.message_id = f.message_id
             WHERE messages_fts MATCH ? AND ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT ?`;
      args.unshift(ftsMatch(long));
    } else {
      sql = `SELECT m.* FROM messages m WHERE ${where.join(' AND ')} ORDER BY m.created_at DESC LIMIT ?`;
    }
    args.push(limit);
    return (this.db.prepare(sql).all(...args) as Record<string, unknown>[]).map((r) => this.rowToMessage(r));
  }

  countMessages(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE deleted_at IS NULL').get() as { n: number }).n);
  }

  roomStats(): { roomId: string; count: number; oldest: string | null }[] {
    return (this.db
      .prepare('SELECT room_id, COUNT(*) AS n, MIN(created_at) AS oldest FROM messages WHERE deleted_at IS NULL GROUP BY room_id')
      .all() as { room_id: string; n: number; oldest: string | null }[]).map((r) => ({ roomId: r.room_id, count: Number(r.n), oldest: r.oldest }));
  }

  /** R-R3: forget what is older than the retention window — except rooms the
   *  user asked to keep in full. */
  prune(beforeIso: string): number {
    const keep = `room_id NOT IN (SELECT room_id FROM rooms WHERE keep_all = 1)`;
    this.db.exec('BEGIN');
    try {
      const gone = this.db.prepare(`SELECT room_id, message_id FROM messages WHERE created_at < ? AND ${keep}`).all(beforeIso) as {
        room_id: string;
        message_id: string;
      }[];
      const ftsDel = this.db.prepare('DELETE FROM messages_fts WHERE room_id = ? AND message_id = ?');
      for (const g of gone) ftsDel.run(g.room_id, g.message_id);
      this.db.prepare(`DELETE FROM messages WHERE created_at < ? AND ${keep}`).run(beforeIso);
      this.db.prepare(`DELETE FROM chunks WHERE last_at < ? AND ${keep}`).run(beforeIso);
      this.db.exec('COMMIT');
      return gone.length;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Bytes each room's messages and conversation chunks take (text, raw JSON, vectors). */
  roomBytes(): Map<string, number> {
    const out = new Map<string, number>();
    const add = (rows: unknown[]) => {
      for (const r of rows as { room_id: string; b: number }[]) out.set(r.room_id, (out.get(r.room_id) ?? 0) + Number(r.b ?? 0));
    };
    add(this.db.prepare('SELECT room_id, SUM(length(text) + IFNULL(length(raw), 0)) AS b FROM messages GROUP BY room_id').all());
    add(this.db.prepare('SELECT room_id, SUM(length(text) + IFNULL(length(vector), 0)) AS b FROM chunks GROUP BY room_id').all());
    return out;
  }

  /** Rooms with stored data, watched or not, and the name they were stored under. */
  storedRooms(): { roomId: string; name: string }[] {
    return (this.db
      .prepare(
        `SELECT DISTINCT m.room_id AS room_id, COALESCE(r.display_name, m.room_id) AS name
         FROM (SELECT room_id FROM messages UNION SELECT room_id FROM chunks) m LEFT JOIN rooms r ON r.room_id = m.room_id`,
      )
      .all() as { room_id: string; name: string }[]).map((r) => ({ roomId: r.room_id, name: r.name }));
  }

  /**
   * CLEAR THE SEARCH INDEX — the stored messages, their full-text rows and the
   * conversation chunks with their vectors — for one room, for what is older
   * than a date, or for everything. The rooms, their notes (room_items) and
   * what has been synced up to stay: new messages keep arriving, and what was
   * cleared is not fetched again unless the user asks for older history.
   * Returns how many messages went. Run `compact()` after to give the space back.
   */
  clearIndex(opts: { roomId?: string; beforeIso?: string } = {}): number {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.roomId) {
      where.push('room_id = ?');
      args.push(opts.roomId);
    }
    const mWhere = [...where, ...(opts.beforeIso ? ['created_at < ?'] : [])];
    const mArgs = [...args, ...(opts.beforeIso ? [opts.beforeIso] : [])];
    const cWhere = [...where, ...(opts.beforeIso ? ['last_at < ?'] : [])];
    const sqlWhere = (w: string[]) => (w.length ? ` WHERE ${w.join(' AND ')}` : '');
    this.db.exec('BEGIN');
    try {
      const gone = this.db.prepare(`SELECT room_id, message_id FROM messages${sqlWhere(mWhere)}`).all(...mArgs) as {
        room_id: string;
        message_id: string;
      }[];
      if (!opts.roomId && !opts.beforeIso) this.db.exec('DELETE FROM messages_fts');
      else {
        const ftsDel = this.db.prepare('DELETE FROM messages_fts WHERE room_id = ? AND message_id = ?');
        for (const g of gone) ftsDel.run(g.room_id, g.message_id);
      }
      this.db.prepare(`DELETE FROM messages${sqlWhere(mWhere)}`).run(...mArgs);
      this.db.prepare(`DELETE FROM chunks${sqlWhere(cWhere)}`).run(...mArgs);
      this.db.exec('COMMIT');
      return gone.length;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Give the cleared space back to the disk. */
  compact(): void {
    try {
      this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES('optimize')");
    } catch {
      /* an empty index has nothing to optimize */
    }
    this.db.exec('VACUUM');
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  /** Drop everything stored for one room (unwatching with "delete", R-D3). */
  deleteRoom(roomId: string): void {
    for (const t of ['messages', 'messages_fts', 'chunks', 'room_items', 'rooms']) {
      this.db.prepare(`DELETE FROM ${t} WHERE room_id = ?`).run(roomId);
    }
  }

  // ── chunks ────────────────────────────────────────────────────────────────

  /** Replace a room's chunks inside a time range; vectors survive for chunks whose hash did not change. */
  replaceChunks(roomId: string, chunks: Omit<StoredChunk, 'modelId' | 'vector'>[]): void {
    const old = new Map(
      (this.db.prepare('SELECT id, hash, model_id, vector FROM chunks WHERE room_id = ?').all(roomId) as {
        id: string;
        hash: string;
        model_id: string | null;
        vector: Uint8Array | null;
      }[]).map((r) => [r.hash, r]),
    );
    const first = chunks.length ? chunks.reduce((a, c) => (c.firstAt < a ? c.firstAt : a), chunks[0]!.firstAt) : undefined;
    this.db.exec('BEGIN');
    try {
      if (first) this.db.prepare('DELETE FROM chunks WHERE room_id = ? AND last_at >= ?').run(roomId, first);
      const put = this.db.prepare(
        'INSERT OR REPLACE INTO chunks (id, room_id, first_at, last_at, message_ids, text, hash, model_id, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const c of chunks) {
        const keep = old.get(c.hash);
        put.run(c.id, roomId, c.firstAt, c.lastAt, JSON.stringify(c.messageIds), c.text, c.hash, keep?.model_id ?? null, keep?.vector ?? null);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  private rowToChunk(r: Record<string, unknown>): StoredChunk {
    const v = toVec(r.vector);
    return {
      id: String(r.id),
      roomId: String(r.room_id),
      firstAt: String(r.first_at),
      lastAt: String(r.last_at),
      messageIds: JSON.parse(String(r.message_ids)) as string[],
      text: String(r.text),
      hash: String(r.hash),
      ...(r.model_id ? { modelId: String(r.model_id) } : {}),
      ...(v ? { vector: v } : {}),
    };
  }

  /** Chunks still to embed for `modelId`. */
  chunksToEmbed(modelId: string, limit = 32): StoredChunk[] {
    return (this.db
      .prepare('SELECT * FROM chunks WHERE model_id IS NULL OR model_id != ? OR vector IS NULL ORDER BY last_at DESC LIMIT ?')
      .all(modelId, limit) as Record<string, unknown>[]).map((r) => this.rowToChunk(r));
  }

  setChunkVector(id: string, modelId: string, vector: Float32Array): void {
    this.db.prepare('UPDATE chunks SET model_id = ?, vector = ? WHERE id = ?').run(modelId, fromVec(vector), id);
  }

  /** Embedded chunks for semantic search, optionally narrowed. */
  embeddedChunks(modelId: string, opts: { roomIds?: string[]; from?: string; to?: string } = {}): StoredChunk[] {
    const where = ['model_id = ?', 'vector IS NOT NULL'];
    const args: unknown[] = [modelId];
    if (opts.roomIds?.length) (where.push(`room_id IN (${opts.roomIds.map(() => '?').join(',')})`), args.push(...opts.roomIds));
    if (opts.from) (where.push('last_at > ?'), args.push(opts.from));
    if (opts.to) (where.push('first_at <= ?'), args.push(opts.to));
    return (this.db.prepare(`SELECT * FROM chunks WHERE ${where.join(' AND ')}`).all(...args) as Record<string, unknown>[]).map((r) =>
      this.rowToChunk(r),
    );
  }

  /** Chunks that carry a vector, whatever the model. */
  embeddedChunkCount(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE vector IS NOT NULL').get() as { n: number }).n);
  }

  chunkStats(modelId: string): { total: number; embedded: number } {
    const total = Number((this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n);
    const embedded = Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE model_id = ? AND vector IS NOT NULL').get(modelId) as { n: number }).n,
    );
    return { total, embedded };
  }

  // ── rooms and room notes (§5b) ───────────────────────────────────────────

  getRoom(roomId: string): Room | undefined {
    const r = this.db.prepare('SELECT * FROM rooms WHERE room_id = ?').get(roomId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      roomId: String(r.room_id),
      kind: r.kind === 'channel' ? 'channel' : 'chat',
      displayName: String(r.display_name),
      ...(r.linked_cwd ? { linkedCwd: String(r.linked_cwd) } : {}),
      ...(r.synced_until ? { syncedUntil: String(r.synced_until) } : {}),
      ...(r.noted_until ? { notedUntil: String(r.noted_until) } : {}),
      ...(r.last_opened_at ? { lastOpenedAt: String(r.last_opened_at) } : {}),
      ...(r.user_note ? { userNote: String(r.user_note) } : {}),
      ...(r.web_url ? { webUrl: String(r.web_url) } : {}),
      ...(r.chat_type ? { chatType: String(r.chat_type) } : {}),
      ...(Number(r.keep_all) === 1 ? { keepAll: true } : {}),
      ...(r.members ? { members: JSON.parse(String(r.members)) as RoomMember[] } : {}),
    };
  }

  listRooms(): Room[] {
    return (this.db.prepare('SELECT room_id FROM rooms').all() as { room_id: string }[]).map((r) => this.getRoom(r.room_id)!);
  }

  upsertRoom(room: Pick<Room, 'roomId' | 'kind' | 'displayName'> & Partial<Room>): Room {
    const cur = this.getRoom(room.roomId);
    const next: Room = { ...(cur ?? {}), ...room } as Room;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO rooms (room_id, kind, display_name, linked_cwd, synced_until, noted_until, last_opened_at, user_note, web_url, chat_type, keep_all, members)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        next.roomId,
        next.kind,
        next.displayName,
        next.linkedCwd ?? null,
        next.syncedUntil ?? null,
        next.notedUntil ?? null,
        next.lastOpenedAt ?? null,
        next.userNote ?? null,
        next.webUrl ?? null,
        next.chatType ?? null,
        next.keepAll ? 1 : 0,
        next.members ? JSON.stringify(next.members) : null,
      );
    return next;
  }

  /** Clear one optional room field (an upsert cannot express "remove"). */
  clearRoomField(roomId: string, field: 'linked_cwd' | 'user_note' | 'noted_until'): void {
    this.db.prepare(`UPDATE rooms SET ${field} = NULL WHERE room_id = ?`).run(roomId);
  }

  roomItems(roomId: string): RoomItem[] {
    return (this.db
      .prepare('SELECT * FROM room_items WHERE room_id = ? ORDER BY source_at DESC')
      .all(roomId) as Record<string, unknown>[]).map((r) => ({
      id: String(r.id),
      roomId: String(r.room_id),
      kind: String(r.kind) as RoomItemKind,
      body: String(r.body),
      state: String(r.state) as RoomItemState,
      ...(r.due_at ? { dueAt: String(r.due_at) } : {}),
      ...(r.todo_id ? { todoId: String(r.todo_id) } : {}),
      sourceIds: JSON.parse(String(r.source_ids)) as string[],
      sourceAt: String(r.source_at),
      updatedAt: String(r.updated_at),
      ...(r.resolved_in ? { resolvedIn: JSON.parse(String(r.resolved_in)) as RoomItem['resolvedIn'] } : {}),
    }));
  }

  putRoomItem(item: RoomItem): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO room_items (id, room_id, kind, body, state, due_at, todo_id, source_ids, source_at, updated_at, resolved_in)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        item.id,
        item.roomId,
        item.kind,
        item.body,
        item.state,
        item.dueAt ?? null,
        item.todoId ?? null,
        JSON.stringify(item.sourceIds),
        item.sourceAt,
        item.updatedAt,
        item.resolvedIn ? JSON.stringify(item.resolvedIn) : null,
      );
  }

  /**
   * Start a room's note over from `fromIso` (after a backfill brought older
   * messages in): every item goes except the user's "wrong" verdicts, which must
   * keep stopping the same items from coming back (R-N3).
   */
  resetRoomNote(roomId: string, fromIso: string): void {
    this.db.prepare("DELETE FROM room_items WHERE room_id = ? AND state != 'wrong'").run(roomId);
    this.db.prepare('UPDATE rooms SET noted_until = ? WHERE room_id = ?').run(fromIso, roomId);
  }

  deleteRoomItem(id: string): void {
    this.db.prepare('DELETE FROM room_items WHERE id = ?').run(id);
  }
}

// ── the one handle ──────────────────────────────────────────────────────────

const g = globalThis as typeof globalThis & { __nabyTeamsDb?: TeamsDb };

/** The process-wide handle, opened on first use. */
export function teamsDb(): TeamsDb {
  const path = teamsDbPath();
  if (g.__nabyTeamsDb && g.__nabyTeamsDb.path === path) return g.__nabyTeamsDb;
  g.__nabyTeamsDb = new TeamsDb(path);
  return g.__nabyTeamsDb;
}

/** Whether anything has been stored yet (without creating the file). */
export function teamsDbExists(): boolean {
  return existsSync(teamsDbPath());
}

/** Bytes the Teams store takes on disk (the file and its WAL siblings). */
export function teamsDbFileBytes(): number {
  const path = teamsDbPath();
  let total = 0;
  for (const f of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      total += statSync(f).size;
    } catch {
      /* not there */
    }
  }
  return total;
}

/** "Delete Teams data": close and remove the file and its WAL siblings. */
export function deleteTeamsDb(): void {
  const path = teamsDbPath();
  try {
    g.__nabyTeamsDb?.close();
  } catch {
    /* already closed */
  }
  g.__nabyTeamsDb = undefined;
  for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
}
