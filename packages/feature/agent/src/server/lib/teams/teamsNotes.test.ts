import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../../../../../../dist/naby-runtime.mjs';
import { dueNudges, nudgeLabel, takeNudges, teamsProjectContext } from './assist';
import { TeamsDb, type RoomItem } from './db';
import { applyNoteOps, noteDue, parseNoteOps, renderRoomNote, updateRoomNote } from './notes';

const db = () => new TeamsDb(join(mkdtempSync(join(tmpdir(), 'naby-notes-')), 'teams.db'));
const NOW = Date.parse('2026-12-16T09:00:00Z');

function seed(d: TeamsDb) {
  d.upsertRoom({ roomId: 'r1', kind: 'chat', displayName: '프로젝트 A - DEV', chatType: 'group' });
  d.upsertMessages([
    { roomId: 'r1', messageId: 'm1', senderId: 'kim', senderName: '김OO', createdAt: '2026-12-15T01:00:00Z', text: '색 토큰은 semantic 이름만 쓰기로 해요', mentionsMe: false },
    { roomId: 'r1', messageId: 'm2', senderId: 'kim', senderName: '김OO', createdAt: '2026-12-15T02:00:00Z', text: '@홍길동 버튼 상태 정의 언제 돼요?', mentionsMe: true },
    { roomId: 'r1', messageId: 'm3', senderId: 'me', senderName: '홍길동', createdAt: '2026-12-15T03:00:00Z', text: '금요일까지 드릴게요', mentionsMe: false },
  ]);
}

describe('room notes (teams-graph §5b)', () => {
  it('parses only well-formed ops', () => {
    const ops = parseNoteOps('blah {"ops":[{"op":"add","kind":"decision","body":"x","sourceIds":["m1"]},{"op":"add","kind":"nonsense","body":"y"},{"op":"close","id":"n1","state":"done"},{"op":"close","id":"n2","state":"maybe"}]} tail');
    expect(ops.map((o) => o.op)).toEqual(['add', 'close']);
    expect(parseNoteOps('not json')).toEqual([]);
  });

  it('applies ops: evidence required, one overview, a wrong item is never revived or edited', () => {
    const wrong: RoomItem = { id: 'w1', roomId: 'r1', kind: 'decision', body: 'old', state: 'wrong', sourceIds: ['m1'], sourceAt: '2026-12-15T01:00:00Z', updatedAt: '' };
    const overview: RoomItem = { id: 'o1', roomId: 'r1', kind: 'overview', body: 'v1', state: 'open', sourceIds: ['m0'], sourceAt: '2026-12-14T00:00:00Z', updatedAt: '' };
    const r = applyNoteOps({
      roomId: 'r1',
      items: [wrong, overview],
      ops: [
        { op: 'add', kind: 'decision', body: 'again', sourceIds: ['m1'] }, // revival of a wrong item
        { op: 'add', kind: 'question', body: 'made up', sourceIds: ['zzz'] }, // not shown
        { op: 'add', kind: 'overview', body: 'v2', sourceIds: ['m2'] }, // updates the one overview
        { op: 'update', id: 'w1', body: 'edit wrong' },
        { op: 'add', kind: 'commitment', body: '12-19 버튼 상태 정의 전달', sourceIds: ['m3'], dueAt: '2026-12-19' },
      ],
      shownIds: new Set(['m1', 'm2', 'm3']),
      sourceAtOf: () => '2026-12-15T03:00:00Z',
      nowIso: '2026-12-16T09:00:00Z',
    });
    expect(r.put.map((i) => [i.kind, i.body])).toEqual([
      ['overview', 'v2'],
      ['commitment', '12-19 버튼 상태 정의 전달'],
    ]);
    expect(r.newCommitments).toHaveLength(1);
  });

  it('is due after 20 new messages, after 6 hours, or the first time', () => {
    expect(noteDue({ newMessages: 0, now: NOW })).toBe(false);
    expect(noteDue({ newMessages: 1, now: NOW })).toBe(true);
    expect(noteDue({ newMessages: 5, notedUntil: new Date(NOW - 3_600_000).toISOString(), now: NOW })).toBe(false);
    expect(noteDue({ newMessages: 20, notedUntil: new Date(NOW - 3_600_000).toISOString(), now: NOW })).toBe(true);
    expect(noteDue({ newMessages: 1, notedUntil: new Date(NOW - 7 * 3_600_000).toISOString(), now: NOW })).toBe(true);
  });

  it('updates a note from the model, files the commitment as a todo once, and moves the watermark', async () => {
    const d = db();
    seed(d);
    const store = new MemoryStore();
    let shown = '';
    const model = async (_s: string, prompt: string) => {
      shown = prompt;
      return JSON.stringify({
        ops: [
          { op: 'add', kind: 'decision', body: '12-15 색 토큰은 semantic 이름만 (김OO)', sourceIds: ['m1'] },
          { op: 'add', kind: 'ask', body: '12-15 김OO: 버튼 상태 정의 언제?', sourceIds: ['m2'] },
          { op: 'add', kind: 'commitment', body: '금요일까지 버튼 상태 정의 전달', sourceIds: ['m3'], dueAt: '2026-12-19' },
        ],
      });
    };
    const r = await updateRoomNote(store, 'r1', { db: d, model, myId: 'me', now: NOW });
    expect(r).toMatchObject({ messages: 3, added: 3, todos: 1 });
    expect(shown).toContain('(m3) [12-15 03:00] me: 금요일까지 드릴게요');
    expect(shown).toContain('@me');
    expect(store.listTodos().map((t) => [t.title, t.sourceKind, t.dueAt])).toEqual([['금요일까지 버튼 상태 정의 전달', 'teams', '2026-12-19']]);
    expect(d.getRoom('r1')?.notedUntil).toBe('2026-12-15T03:00:00Z');
    const again = await updateRoomNote(store, 'r1', { db: d, model, myId: 'me', now: NOW });
    expect(again?.messages).toBe(0);
    const text = renderRoomNote({ roomName: '프로젝트 A - DEV', items: d.roomItems('r1'), now: NOW, askOverdueHours: 24 });
    expect(text).toMatch(/## Requests to me\n- 12-15 김OO: 버튼 상태 정의 언제\? \[UNANSWERED\]/);
  });
});

describe('what naby says first (teams-graph §5b.4)', () => {
  it('nudges a mentioned ask after the wait and a commitment due today, within three a day', () => {
    const d = db();
    seed(d);
    const item = (id: string, kind: RoomItem['kind'], src: string, at: string, dueAt?: string): RoomItem => ({
      id, roomId: 'r1', kind, body: id, state: 'open', sourceIds: [src], sourceAt: at, updatedAt: '', ...(dueAt ? { dueAt } : {}),
    });
    for (const i of [
      item('ask-mention', 'ask', 'm2', '2026-12-15T02:00:00Z'),
      item('ask-plain', 'ask', 'm1', '2026-12-15T01:00:00Z'), // group, no mention: briefing only
      item('ask-fresh', 'ask', 'm2', '2026-12-16T08:00:00Z'),
      item('promise', 'commitment', 'm3', '2026-12-15T03:00:00Z', '2026-12-16'),
    ]) d.putRoomItem(i);
    const due = dueNudges({
      rooms: [{ roomId: 'r1', name: '프로젝트 A - DEV', oneOnOne: false }],
      itemsOf: (id) => d.roomItems(id),
      mentionedIds: d.mentionedIds('r1'),
      askHours: 24,
      now: NOW,
      nudged: new Set(),
    });
    expect(due.map((n) => n.itemId).sort()).toEqual(['ask-mention', 'promise']);
    expect(nudgeLabel(due.find((n) => n.kind === 'commitment')!, 'ko')).toBe('오늘 마감인 내 약속 · 프로젝트 A - DEV: promise');
    const store = new MemoryStore();
    const many = Array.from({ length: 5 }, (_, i) => ({ itemId: `x${i}`, roomName: 'R', kind: 'ask' as const, body: 'b' }));
    expect(takeNudges(store, many, NOW)).toHaveLength(3);
    expect(takeNudges(store, many, NOW)).toHaveLength(0);
    expect(takeNudges(store, many, NOW + 86_400_000)).toHaveLength(3);
  });

  it('reads a linked room into its project, and nothing into another', () => {
    const d = db();
    seed(d);
    d.upsertRoom({ roomId: 'r1', kind: 'chat', displayName: '프로젝트 A - DEV', linkedCwd: '/work/ds' });
    d.putRoomItem({ id: 'd1', roomId: 'r1', kind: 'decision', body: '색 토큰은 semantic 이름만', state: 'open', sourceIds: ['m1'], sourceAt: '2026-12-15T01:00:00Z', updatedAt: '' });
    expect(teamsProjectContext('/work/ds', d)).toContain('색 토큰은 semantic 이름만');
    expect(teamsProjectContext('/work/other', d)).toBeUndefined();
  });

  it('the engine reads linked rooms into project turns; the watcher runs notes after a sync', () => {
    const engine = readFileSync(join(__dirname, '../../engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/teamsProjectContext\(projectCwd\),/);
    const watcher = readFileSync(join(__dirname, 'watcher.ts'), 'utf8');
    expect(watcher).toMatch(/await runNotesAndNudges\(store as Store\);/);
  });
});

describe('notes across rooms (2026-12-16: a call promised in one room, written up in another)', () => {
  it('the team room\'s note closes the engine room\'s open question, with where and how', async () => {
    const { otherRoomContext } = await import('./notes');
    const d = db();
    d.upsertRoom({ roomId: 'engine', kind: 'chat', displayName: '엔진 협의방' });
    d.upsertRoom({ roomId: 'team', kind: 'chat', displayName: '프로젝트 A' });
    d.putRoomItem({ id: 'q-engine', roomId: 'engine', kind: 'question', body: '야경·드론 클립 생성 실패 원인 (15:42 통화 예정)', state: 'open', sourceIds: ['e2'], sourceAt: '2026-12-16T06:42:00Z', updatedAt: '' });
    d.upsertMessages([
      { roomId: 'team', messageId: 't1', senderId: 'lee', senderName: '이OO', createdAt: '2026-12-16T06:58:00Z', text: '엔진 파트와 야경영상하고 드론에 대한 답변을 받았는데요. 야경 영상은 이번 범위 제외로 합의, 드론은 시나리오 수정으로 대응', mentionsMe: false },
    ]);
    let prompt = '';
    const model = async (_s: string, p: string) => {
      prompt = p;
      return JSON.stringify({
        ops: [
          { op: 'resolve', id: 'q-engine', state: 'done', resolution: '엔진 파트 답변: 야경 영상 범위 제외, 드론은 시나리오 수정', sourceIds: ['t1'] },
          { op: 'resolve', id: 'q-engine', state: 'done', resolution: 'made up', sourceIds: ['not-shown'] },
          { op: 'add', kind: 'decision', body: '12-16 야경 영상 클립은 범위 제외 (엔진 파트 답변, 엔진 협의방 통화 결과)', sourceIds: ['t1'] },
        ],
      });
    };
    const rooms = [{ id: 'engine', name: '엔진 협의방' }, { id: 'team', name: '프로젝트 A' }];
    expect(otherRoomContext(d, rooms, 'team', NOW).map((o) => o.item.id)).toEqual(['q-engine']);
    const r = await updateRoomNote(new MemoryStore(), 'team', { db: d, model, myId: 'me', now: NOW, otherRooms: rooms });
    expect(prompt).toContain('Other watched rooms — open items and recent decisions');
    expect(prompt).toContain('[q-engine] 엔진 협의방 · question');
    expect(r?.resolvedElsewhere).toBe(1);
    const q = d.roomItems('engine').find((i) => i.id === 'q-engine')!;
    expect(q.state).toBe('done');
    expect(q.resolvedIn).toMatchObject({ roomId: 'team', roomName: '프로젝트 A', messageIds: ['t1'] });
    expect(renderRoomNote({ roomName: '엔진 협의방', items: d.roomItems('engine'), now: NOW })).toMatch(/concluded in 프로젝트 A 12-16 06:58: 엔진 파트 답변/);
  });

  it('never resolves a "wrong" item, or with messages that were not shown', async () => {
    const { applyCrossRoomResolves } = await import('./notes');
    const wrong = { id: 'w', roomId: 'x', kind: 'ask' as const, body: 'b', state: 'wrong' as const, sourceIds: [], sourceAt: '', updatedAt: '' };
    const open = { ...wrong, id: 'o', state: 'open' as const };
    const out = applyCrossRoomResolves({
      ops: [
        { op: 'resolve', id: 'w', state: 'done', resolution: 'r', sourceIds: ['m1'] },
        { op: 'resolve', id: 'o', state: 'done', resolution: 'r', sourceIds: ['zzz'] },
      ],
      others: [{ roomId: 'x', roomName: 'X', item: wrong }, { roomId: 'x', roomName: 'X', item: open }],
      here: { roomId: 'h', roomName: 'H' },
      shownIds: new Set(['m1']),
      atOf: () => '2026-12-16T00:00:00Z',
      nowIso: '2026-12-16T00:00:00Z',
    });
    expect(out).toEqual([]);
  });
});
