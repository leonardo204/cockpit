import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dueNudges } from './assist';
import { resetTeamsChatCacheForTests } from './chats';
import { TeamsDb } from './db';
import { isExternalMember, type FetchLike } from './graph';
import { buildNotePrompt, NOTE_SYSTEM } from './notes';
import { fullBackfillStates, startFullBackfill } from './sync';

const db = () => new TeamsDb(join(mkdtempSync(join(tmpdir(), 'naby-keepall-')), 'teams.db'));
const msg = (id: string, at: string) => ({ roomId: 'r1', messageId: id, senderName: 'a', createdAt: at, text: `t ${id}`, mentionsMe: false });

describe('keeping a room in full (user request 2026-12-16)', () => {
  it('a kept room is exempt from retention; others are pruned', () => {
    const d = db();
    d.upsertRoom({ roomId: 'r1', kind: 'chat', displayName: 'Vendor', keepAll: true });
    d.upsertMessages([msg('old', '2020-01-01T00:00:00Z'), { ...msg('o2', '2020-01-01T00:00:00Z'), roomId: 'r2' }]);
    expect(d.prune('2026-01-01T00:00:00Z')).toBe(1);
    expect(d.roomMessages('r1').map((m) => m.messageId)).toEqual(['old']);
    expect(d.roomMessages('r2')).toEqual([]);
  });

  it('fetches every page back to the start, rebuilds chunks, and restarts the note from the first message', async () => {
    resetTeamsChatCacheForTests();
    const d = db();
    d.putRoomItem({ id: 'keep-wrong', roomId: 'c1', kind: 'decision', body: 'x', state: 'wrong', sourceIds: ['m'], sourceAt: '2026-01-01T00:00:00Z', updatedAt: '' });
    d.putRoomItem({ id: 'drop-open', roomId: 'c1', kind: 'decision', body: 'y', state: 'open', sourceIds: ['m'], sourceAt: '2026-01-01T00:00:00Z', updatedAt: '' });
    const pages: Record<string, unknown> = {
      first: { value: [{ id: 'm3', messageType: 'message', createdDateTime: '2026-12-01T00:00:00Z', body: { contentType: 'text', content: 'new' } }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2' },
      page2: { value: [{ id: 'm1', messageType: 'message', createdDateTime: '2019-03-01T00:00:00Z', body: { contentType: 'text', content: 'very old' } }] },
    };
    const f: FetchLike = async (url) => {
      const body = url.includes('/me?$select') ? { id: 'me' } : url.includes('page2') ? pages.page2 : url.includes('/chats/c1/messages') ? pages.first : {};
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '' };
    };
    startFullBackfill({ getSetting: () => undefined }, { id: 'c1', name: 'Vendor' }, { deps: { token: async () => 'T', fetch: f }, db: d });
    for (let i = 0; i < 50 && fullBackfillStates()['c1']?.state === 'running'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(fullBackfillStates()['c1']).toMatchObject({ state: 'done', fetched: 2 });
    expect(d.getRoom('c1')?.keepAll).toBe(true);
    expect(d.roomMessages('c1').map((m) => m.messageId)).toEqual(['m1', 'm3']);
    expect(d.getRoom('c1')?.notedUntil).toBe('2019-02-28T23:59:59.999Z');
    expect(d.roomItems('c1').map((i) => i.id)).toEqual(['keep-wrong']);
    expect(d.embeddedChunks('x')).toEqual([]);
    expect(d.chunksToEmbed('x').length).toBe(2);
  });
});

describe('work with other companies and departments (§5b)', () => {
  it('tells external members by tenant, else by mail domain', () => {
    expect(isExternalMember({ tenantId: 'other' }, 'mine')).toBe(true);
    expect(isExternalMember({ tenantId: 'MINE' }, 'mine')).toBe(false);
    expect(isExternalMember({ email: 'kim@vendor.com' }, 'mine', 'example.com')).toBe(true);
    expect(isExternalMember({ email: 'lee@dept.example.com' }, 'mine', 'example.com')).toBe(false);
  });

  it('the note sees who is external, and is told to track outside parties carefully', () => {
    const p = buildNotePrompt({
      roomName: 'Vendor',
      items: [],
      myId: 'me',
      today: '2026-12-16',
      members: [{ userId: 'k', name: '김OO', domain: 'vendor.com', external: true }, { userId: 'l', name: '이OO', external: false }],
      messages: [{ roomId: 'r', messageId: 'm1', senderId: 'k', senderName: '김OO', createdAt: '2026-12-15T01:00:00Z', text: '견적서 언제 받을 수 있을까요?', mentionsMe: false }],
    });
    expect(p).toContain('Participants: 김OO (external: vendor.com), 이OO (internal)');
    expect(p).toContain('김OO (external): 견적서');
    expect(NOTE_SYSTEM).toMatch(/OTHER ORGANIZATIONS/);
  });

  it('an outside party\'s request counts as addressed to me even in a group room', () => {
    const items = [{ id: 'a', roomId: 'r', kind: 'ask' as const, body: 'b', state: 'open' as const, sourceIds: ['m1'], sourceAt: '2026-12-14T00:00:00Z', updatedAt: '' }];
    const base = { rooms: [{ roomId: 'r', name: 'Vendor', oneOnOne: false }], itemsOf: () => items, mentionedIds: new Set<string>(), askHours: 24, now: Date.parse('2026-12-16T00:00:00Z'), nudged: new Set<string>() };
    expect(dueNudges(base)).toEqual([]);
    expect(dueNudges({ ...base, externalIds: new Set(['m1']) })).toHaveLength(1);
  });
});
