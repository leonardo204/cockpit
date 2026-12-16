import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ftsMatch, splitQueryTerms, TeamsDb } from './db';
import { formatSearchResult, rrf, searchTeams } from './search';
import { buildChunks, toMessageInput } from './sync';

const db = () => new TeamsDb(join(mkdtempSync(join(tmpdir(), 'naby-teamsdb-')), 'teams.db'));
const msg = (id: string, at: string, from: string, text: string, extra: Record<string, unknown> = {}) => ({
  roomId: 'room1',
  messageId: id,
  senderName: from,
  createdAt: at,
  text,
  mentionsMe: false,
  ...extra,
});

describe('teams.db (teams-graph §5c.2)', () => {
  it('stores messages with their raw JSON, overwrites edits and blanks deletions', () => {
    const d = db();
    d.upsertMessages([{ ...msg('1', '2026-12-01T01:00:00Z', '김OO', '배포 일정 공유드립니다'), raw: { id: '1', body: { content: '<p>x</p>' } } }]);
    expect(d.rawMessage('room1', '1')).toEqual({ id: '1', body: { content: '<p>x</p>' } });
    d.upsertMessages([{ ...msg('1', '2026-12-01T01:00:00Z', '김OO', '배포 일정 변경'), raw: { id: '1' } }]);
    expect(d.roomMessages('room1').map((m) => m.text)).toEqual(['배포 일정 변경']);
    d.upsertMessages([{ ...msg('1', '2026-12-01T01:00:00Z', '김OO', 'ignored'), deletedAt: '2026-12-02T00:00:00Z' }]);
    expect(d.roomMessages('room1')).toEqual([]);
    expect(d.rawMessage('room1', '1')).toBeUndefined();
    expect(d.searchLexical({ query: '배포 일정' })).toEqual([]);
  });

  it('finds Korean words of three letters by trigram and two-letter words by LIKE', () => {
    const d = db();
    d.upsertMessages([
      msg('1', '2026-12-01T01:00:00Z', '김OO', '금요일까지 버튼 상태 정의 드릴게요'),
      msg('2', '2026-12-01T02:00:00Z', '박OO', '배포는 다음 주로 미룹니다'),
      msg('3', '2026-12-01T03:00:00Z', '이OO', '점심 뭐 먹죠'),
    ]);
    expect(splitQueryTerms('상태 금요일')).toEqual({ long: ['금요일'], short: ['상태'] });
    expect(ftsMatch(['a"b'])).toBe('"a""b"');
    expect(d.searchLexical({ query: '금요일' }).map((m) => m.messageId)).toEqual(['1']);
    expect(d.searchLexical({ query: '배포' }).map((m) => m.messageId)).toEqual(['2']);
    expect(d.searchLexical({ query: '상태 금요일' }).map((m) => m.messageId)).toEqual(['1']);
    expect(d.searchLexical({ query: '배포', sender: '김' })).toEqual([]);
    expect(d.around('room1', '2', 1).map((m) => m.messageId)).toEqual(['1', '2', '3']);
  });

  it('prunes by retention and deletes a room', () => {
    const d = db();
    d.upsertMessages([msg('old', '2026-01-01T00:00:00Z', 'a', 'old text here'), msg('new', '2026-12-01T00:00:00Z', 'a', 'new text here')]);
    expect(d.prune('2026-06-01T00:00:00Z')).toBe(1);
    expect(d.countMessages()).toBe(1);
    d.deleteRoom('room1');
    expect(d.countMessages()).toBe(0);
  });

  it('keeps a chunk vector when its text did not change', () => {
    const d = db();
    const rows = [msg('1', '2026-12-01T01:00:00Z', 'a', 'hello there'), msg('2', '2026-12-01T01:05:00Z', 'b', 'hi back')];
    d.upsertMessages(rows);
    const chunks = buildChunks('Room', d.roomMessages('room1'));
    d.replaceChunks('room1', chunks);
    d.setChunkVector(chunks[0]!.id, 'm1', new Float32Array([1, 0, 0]));
    d.replaceChunks('room1', buildChunks('Room', d.roomMessages('room1')));
    expect(d.embeddedChunks('m1')[0]?.vector?.[0]).toBe(1);
    expect(d.chunksToEmbed('m1')).toEqual([]);
  });
});

describe('chunks and search (teams-graph §5c.3, §5c.4)', () => {
  it('splits conversations at a 10-minute gap and at a new channel thread', () => {
    const m = (id: string, at: string, room = 'room1', replyToId?: string) => ({
      roomId: room,
      messageId: id,
      senderName: 'a',
      createdAt: at,
      text: `t${id}`,
      mentionsMe: false,
      ...(replyToId ? { replyToId } : {}),
    });
    const chats = buildChunks('R', [m('1', '2026-12-01T01:00:00Z'), m('2', '2026-12-01T01:05:00Z'), m('3', '2026-12-01T01:30:00Z')]);
    expect(chats.map((c) => c.messageIds)).toEqual([['1', '2'], ['3']]);
    expect(chats[0]!.text.startsWith('[R]\n')).toBe(true);
    const ch = 'channel:t/c';
    const threads = buildChunks('C', [m('p1', '2026-12-01T01:00:00Z', ch), m('r1', '2026-12-01T01:01:00Z', ch, 'p1'), m('p2', '2026-12-01T01:02:00Z', ch)]);
    expect(threads.map((c) => c.messageIds)).toEqual([['p1', 'r1'], ['p2']]);
  });

  it('turns a Graph message into a row with mentions, attachments and raw', () => {
    const row = toMessageInput(
      'room1',
      {
        id: 'x',
        createdDateTime: '2026-12-01T00:00:00Z',
        from: { user: { id: 'k', displayName: '김OO' } },
        body: { contentType: 'html', content: '<p><at id="0">홍길동</at> 확인 부탁</p><attachment id="a"></attachment>' },
        attachments: [{ name: 'spec.pdf' }],
        mentions: [{ mentioned: { user: { id: 'me' } } }],
      },
      'me',
    );
    expect(row).toMatchObject({ mentionsMe: true, senderName: '김OO', text: '@홍길동 확인 부탁 [attachment: spec.pdf]' });
    expect(row.raw).toBeTruthy();
  });

  it('merges word and meaning ranks, and works word-only when no model is loaded', async () => {
    const s = rrf([['a', 'b'], ['b', 'c']]);
    expect([...s.entries()].sort((x, y) => y[1] - x[1])[0]![0]).toBe('b');
    const d = db();
    d.upsertRoom({ roomId: 'room1', kind: 'chat', displayName: '프로젝트 A - DEV' });
    d.upsertMessages([msg('1', '2026-12-01T01:00:00Z', '김OO', '배포는 다음 주로 미룹니다', { webUrl: 'https://teams.example/m/1' })]);
    const r = await searchTeams({ query: '배포' }, d);
    expect(r.mode).toBe('lexical');
    expect(r.hits[0]).toMatchObject({ roomName: '프로젝트 A - DEV', via: ['word'] });
    const text = formatSearchResult(r, '배포');
    expect(text).toContain('>> [12-01 01:00] 김OO: 배포는 다음 주로 미룹니다');
    expect(text).toContain('https://teams.example/m/1');
    expect(formatSearchResult({ mode: 'lexical', hits: [] }, 'x')).toMatch(/cannot be searched/);
  });
});
