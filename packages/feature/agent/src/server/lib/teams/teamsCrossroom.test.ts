import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { crossRoomLinks, renderDigest, sharedWords, trigrams } from './crossroom';
import type { StoredMessage } from './db';

const m = (roomId: string, id: string, hhmm: string, sender: string, text: string): StoredMessage => ({
  roomId,
  messageId: id,
  senderName: sender,
  createdAt: `2026-12-16T${hhmm}:00+09:00`,
  text,
  mentionsMe: false,
});

// The 2026-12-16 case, with made-up names: the engine room stops at "I'll call",
// the team room writes up the call's outcome sixteen minutes later.
const engine = {
  roomId: 'engine',
  name: '엔진 협의방',
  messages: [
    m('engine', 'e1', '15:30', '김OO', '야경 영상하고 드론 영상 클립 생성이 실패합니다. 확인 부탁드려요'),
    m('engine', 'e2', '15:42', '정OO', '제가 15시 45분쯤 전화 드릴게요'),
  ],
};
const team = {
  roomId: 'team',
  name: '프로젝트 A',
  messages: [
    m('team', 't1', '15:58', '이OO', '엔진 파트와 야경영상하고, 드론에 대한 답변을 받았는데요. 야경 영상은 저조도 보정 모델을 추가해야 가능하다. 드론 영상은 대사가 없어 점수가 0이어서 생성실패로 인식하였음. 시나리오 수정으로 대응해야 할 것 같습니다.'),
  ],
};
const lunch = { roomId: 'lunch', name: '점심방', messages: [m('lunch', 'l1', '12:00', '박OO', '오늘 점심 뭐 먹을까요')] };

describe('one story across rooms (2026-12-16 field report)', () => {
  it('trigrams ignore spacing, so "야경 영상" meets "야경영상"', () => {
    const a = trigrams('야경 영상');
    const b = trigrams('야경영상하고');
    expect([...a].some((g) => b.has(g))).toBe(true);
    expect(sharedWords('야경 영상하고 드론 영상', '드론에 대한 답변, 야경 영상은')).toEqual(expect.arrayContaining(['드론', '야경']));
  });

  it('pairs the engine room thread with the team room write-up, and not with lunch', () => {
    const links = crossRoomLinks([engine, team, lunch]);
    expect(links.length).toBeGreaterThan(0);
    expect(links[0]).toMatchObject({ a: { roomId: 'engine' }, b: { roomId: 'team' } });
    expect(links.some((l) => l.a.roomId === 'lunch' || l.b.roomId === 'lunch')).toBe(false);
  });

  it('the digest tells naby to merge before calling anything unresolved, and shows the pair', () => {
    const text = renderDigest([engine, team, lunch], crossRoomLinks([engine, team, lunch]), 24);
    expect(text).toMatch(/Before calling anything unresolved, check the RELATED ACROSS ROOMS/);
    expect(text).toMatch(/엔진 협의방 12-16 15:30 ↔ 프로젝트 A 12-16 15:58/);
  });

  it('naby has the digest tool, and catch-up and briefing ask for one merged report', () => {
    const tools = readFileSync(join(__dirname, 'tools.ts'), 'utf8');
    expect(tools).toMatch(/\[TEAMS_DIGEST_TOOL\]: digestExec/);
    const briefing = readFileSync(join(__dirname, 'briefing.ts'), 'utf8');
    expect(briefing).toMatch(/여러 방에 걸친 같은 일은 하나로 묶어서/);
    expect(briefing).toMatch(/다른 방에서 마무리됐는지 확인한 뒤에만 미해결로/);
  });
});
