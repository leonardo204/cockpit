import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../../../../../../dist/naby-runtime.mjs';
import { briefingCron, briefingPrompt, ensureTeamsChatSession, parseBriefingCron, teamsChatForSession, teamsChatSessionInstruction } from './briefing';
import { allChannels, channelWatchId, parseChannelWatchId, resetTeamsChannelCacheForTests, resolveChannel } from './channels';
import { resetTeamsChatCacheForTests } from './chats';
import type { FetchLike, GraphChatMessage } from './graph';
import { buildTeamsTools, TEAMS_READ_CHANNEL_TOOL } from './tools';
import { channelMentions } from './watcher';

const settings = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string) => void m.set(k, v) };
};

describe('channels (teams-graph §9)', () => {
  afterEach(() => {
    resetTeamsChannelCacheForTests();
    resetTeamsChatCacheForTests();
  });

  const graph = (): FetchLike => async (url) => {
    const now = new Date().toISOString();
    const body = url.includes('/me?$select')
      ? { id: 'me' }
      : url.includes('/me/joinedTeams')
        ? { value: [{ id: 't1', displayName: '플랫폼' }] }
        : url.includes('/teams/t1/channels?')
          ? { value: [{ id: 'c1', displayName: '일반' }, { id: 'c2', displayName: '배포' }] }
          : url.includes('/replies')
            ? { value: [{ id: 'r1', messageType: 'message', createdDateTime: now, from: { user: { id: 'kim', displayName: '김OO' } }, body: { contentType: 'text', content: '확인했어요' } }] }
            : url.includes('/channels/c2/messages')
              ? { value: [{ id: 'p1', messageType: 'message', createdDateTime: now, lastModifiedDateTime: now, from: { user: { id: 'lee', displayName: '이OO' } }, body: { contentType: 'text', content: '오늘 배포합니다' } }] }
              : {};
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '' };
  };

  it('lists channels as Team / Channel and keeps watch ids reversible', async () => {
    const list = await allChannels(settings(), { token: async () => 'T', fetch: graph() });
    expect(list.map((c) => `${c.teamName} / ${c.channelName}`)).toEqual(['플랫폼 / 일반', '플랫폼 / 배포']);
    expect(parseChannelWatchId(channelWatchId('t1', 'c2'))).toEqual({ teamId: 't1', channelId: 'c2' });
    expect(resolveChannel(list, '배포').channel?.channelId).toBe('c2');
  });

  it('reads a watched channel as threads with replies, and asks first for an unwatched one', async () => {
    const watched = settings({ 'teams.watchedChats': JSON.stringify([{ id: channelWatchId('t1', 'c2'), name: '플랫폼 / 배포' }]) });
    const read = buildTeamsTools({ store: watched, graph: { token: async () => 'T', fetch: graph() } }).executors[TEAMS_READ_CHANNEL_TOOL]!;
    const out = await read({ channel: '플랫폼 / 배포' }, {} as never);
    expect(out.content).toContain('오늘 배포합니다');
    expect(out.content).toMatch(/↳ .*확인했어요/);
    resetTeamsChannelCacheForTests();
    const other = buildTeamsTools({ store: settings(), graph: { token: async () => 'T', fetch: graph() } }).executors[TEAMS_READ_CHANNEL_TOOL]!;
    expect((await other({ channel: '플랫폼 / 일반' }, {} as never)).content).toMatch(/not a channel the user watches/);
  });

  it('announces only mentions of me in the window, never my own', () => {
    const m = (id: string, from: string, at: number, mention: boolean): GraphChatMessage => ({
      id,
      messageType: 'message',
      createdDateTime: new Date(at).toISOString(),
      from: { user: { id: from, displayName: from } },
      body: { contentType: 'text', content: id },
      ...(mention ? { mentions: [{ mentioned: { user: { id: 'me' } } }] } : {}),
    });
    const out = channelMentions({
      watchId: 'channel:t/c',
      label: '플랫폼 / 배포',
      threads: [{ post: m('a', 'kim', 1500, true), replies: [m('b', 'kim', 1600, false), m('c', 'me', 1700, true), m('d', 'lee', 2500, true)] }],
      myId: 'me',
      afterMs: 1000,
      untilMs: 2000,
      notified: new Set(),
    });
    expect(out.map((x) => x.messageId)).toEqual(['a']);
  });
});

describe('chat sessions and the morning briefing (teams-graph §5a.3, §5.4)', () => {
  it('opens one session per chat, out of learning, and tells naby which chat it is', () => {
    const home = mkdtempSync(join(tmpdir(), 'naby-teams-home-'));
    const store = new MemoryStore();
    const a = ensureTeamsChatSession(store, { id: 'c1', name: '프로젝트 A - DEV' }, { home });
    const again = ensureTeamsChatSession(store, { id: 'c1', name: '프로젝트 A - DEV' }, { home });
    expect(again).toMatchObject({ sessionId: a.sessionId, created: false });
    expect(store.getSession(a.sessionId)?.noLearn).toBe(true);
    expect(teamsChatForSession(store, a.sessionId)).toEqual({ chatId: 'c1', name: '프로젝트 A - DEV' });
    expect(teamsChatSessionInstruction(store, a.sessionId)).toContain('"프로젝트 A - DEV" (id c1)');
    expect(teamsChatSessionInstruction(store, 'other')).toBeUndefined();
  });

  it('turns a time into a cron and back', () => {
    expect(briefingCron({ time: '08:30', weekdaysOnly: true })).toBe('30 8 * * 1-5');
    expect(briefingCron({ time: 'bad', weekdaysOnly: false })).toBe('0 9 * * *');
    expect(parseBriefingCron('30 8 * * 1-5')).toEqual({ time: '08:30', weekdaysOnly: true });
    expect(briefingPrompt('ko')).toMatch(/briefings\//);
  });

  it('the engine reads the chat-session note, the API schedules the briefing, the panel offers both', () => {
    const engine = readFileSync(join(__dirname, '../../engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/teamsChatSessionInstruction\(store, sessionId\),/);
    const api = readFileSync(join(__dirname, '../../api/naby.ts'), 'utf8');
    expect(api).toMatch(/case 'teams\.briefing\.schedule\.set'/);
    expect(api).toMatch(/type: 'cron',/);
    const panel = readFileSync(join(__dirname, '../../../client/TeamsPanel.tsx'), 'utf8');
    expect(panel).toMatch(/action: 'teams\.chatSession\.open'/);
    expect(panel).toMatch(/action: 'teams\.channels'/);
  });
});
