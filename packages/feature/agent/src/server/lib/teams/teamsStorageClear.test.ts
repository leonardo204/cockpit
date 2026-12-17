import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamsDb } from './db';

/**
 * Clearing the Teams search index (Settings > Teams > Storage, 2026-12-17): one
 * room, what is older than a date, or everything — messages, their full-text
 * rows and the conversation chunks — while the rooms and their notes stay, and
 * the file gives the space back.
 */

const db = () => new TeamsDb(join(mkdtempSync(join(tmpdir(), 'naby-teamsclear-')), 'teams.db'));
const msg = (room: string, id: string, at: string, text: string) => ({
  roomId: room,
  messageId: id,
  senderName: 'Kim',
  createdAt: at,
  text,
  mentionsMe: false,
  raw: { id, body: { content: `<p>${text}</p>`.repeat(50) } },
});
function seed(d: TeamsDb) {
  d.upsertRoom({ roomId: 'r1', kind: 'chat', displayName: 'Project A' });
  d.upsertRoom({ roomId: 'r2', kind: 'chat', displayName: 'Project B' });
  d.upsertMessages([
    msg('r1', '1', '2026-01-10T00:00:00Z', 'release schedule shared'),
    msg('r1', '2', '2026-12-10T00:00:00Z', 'release moved to friday'),
    msg('r2', '3', '2026-01-11T00:00:00Z', 'budget review notes'),
    msg('r2', '4', '2026-12-11T00:00:00Z', 'budget approved today'),
  ]);
  d.replaceChunks('r1', [{ id: 'c1', roomId: 'r1', firstAt: '2026-01-10T00:00:00Z', lastAt: '2026-01-10T00:00:00Z', messageIds: ['1'], text: 'old', hash: 'h1' }]);
  d.replaceChunks('r2', [{ id: 'c2', roomId: 'r2', firstAt: '2026-12-11T00:00:00Z', lastAt: '2026-12-11T00:00:00Z', messageIds: ['4'], text: 'new', hash: 'h2' }]);
  d.putRoomItem({ id: 'i1', roomId: 'r1', kind: 'decision', body: 'ship friday', state: 'open', sourceIds: ['2'], sourceAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z' } as never);
}
const found = (d: TeamsDb, q: string) => d.searchLexical({ query: q }).map((m) => m.messageId).sort();

describe('clearing the Teams index', () => {
  it('a room: its messages, search rows and chunks go; the other room, rooms and notes stay', () => {
    const d = db();
    seed(d);
    const bytes = d.roomBytes();
    expect(bytes.get('r1')).toBeGreaterThan(0);
    expect(d.clearIndex({ roomId: 'r1' })).toBe(2);
    expect(found(d, 'release')).toEqual([]);
    expect(found(d, 'budget')).toEqual(['3', '4']);
    expect(d.roomBytes().get('r1') ?? 0).toBe(0);
    expect(d.getRoom('r1')?.displayName).toBe('Project A');
    expect(d.roomItems('r1')).toHaveLength(1);
  });

  it('older than a date: in every room, the recent stays', () => {
    const d = db();
    seed(d);
    expect(d.clearIndex({ beforeIso: '2026-06-01T00:00:00Z' })).toBe(2);
    expect(found(d, 'release')).toEqual(['2']);
    expect(found(d, 'budget')).toEqual(['4']);
    expect(d.roomBytes().get('r1')).toBeGreaterThan(0);
  });

  it('everything: no message or chunk left, the file shrinks after compact, rooms and notes stay', () => {
    const d = db();
    seed(d);
    // Enough text that the file is clearly bigger than an empty store.
    d.upsertMessages(Array.from({ length: 400 }, (_, i) => msg('r2', `x${i}`, '2026-12-12T00:00:00Z', `filler message number ${i} `.repeat(20))));
    const path = (d as unknown as { path: string }).path;
    d.compact();
    const { statSync } = require('node:fs') as typeof import('node:fs');
    const before = statSync(path).size;
    expect(d.clearIndex({})).toBe(404);
    d.compact();
    const after = statSync(path).size;
    expect(after).toBeLessThan(before / 2);
    expect(d.countMessages()).toBe(0);
    expect(d.storedRooms()).toEqual([]);
    expect(d.getRoom('r2')?.displayName).toBe('Project B');
    expect(d.roomItems('r1')).toHaveLength(1);
  });
});

describe('the storage panel (wiring)', () => {
  it('offers clearing per room, older than N days and all, each confirmed', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(join(__dirname, '../../../../../workspace/src/client/NabyTeamsSettings.tsx'), 'utf8');
    for (const id of ['teams-storage-clear-room', 'teams-storage-clear-older', 'teams-storage-clear-all', 'teams-storage-size']) expect(src).toContain(id);
    expect(src).toContain("action: 'teams.storage.clear'");
    expect(src).toContain('window.confirm(confirmText)');
  });
});
