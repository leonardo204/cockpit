import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../../../../../../dist/naby-runtime.mjs';
import { htmlToText } from './text';
import { chatDisplayName, listChatMessages, type FetchLike, type GraphDeps } from './graph';
import { messageLine, resetTeamsChatCacheForTests } from './chats';
import { buildTeamsTools, resolveChat, TEAMS_READ_CHAT_TOOL, TEAMS_LIST_CHATS_TOOL } from './tools';
import { draftWithChatTag, ensureTeamsBriefingSession, teamsAskPrompt, TEAMS_BRIEFING_SESSION_KEY } from './briefing';
import { runNabyAction } from '../../api/naby';
import { getStore } from '../../engines/naby';
import { isWatched, readWatchedChats, setChatWatched } from './watch';
import { orderTeamsChats } from '../../../client/TeamsPanel';

function routes(map: Record<string, unknown>): { deps: GraphDeps; urls: string[] } {
  const urls: string[] = [];
  const f: FetchLike = async (url) => {
    urls.push(url);
    const key = Object.keys(map).find((k) => url.includes(k));
    const body = key ? map[key] : { error: { code: 'NotFound' } };
    return {
      ok: !!key,
      status: key ? 200 : 404,
      headers: { get: () => null },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return { deps: { token: async () => 'T', fetch: f }, urls };
}

const settings = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string) => void m.set(k, v) };
};

describe('Teams text and names (teams-graph §4, §5)', () => {
  it('turns message HTML into readable text', () => {
    const html =
      '<p>안녕하세요 <at id="0">홍길동</at>님,</p><blockquote>지난 결정<br>버전 2</blockquote><p>확인 부탁&amp;감사 <img src="x"></p><attachment id="a"></attachment>';
    const text = htmlToText(html);
    expect(text).toContain('@홍길동');
    expect(text).toContain('> 지난 결정');
    expect(text).toContain('> 버전 2');
    expect(text).toContain('확인 부탁&감사 [image]');
    expect(text).toContain('[attachment]');
    expect(text).not.toMatch(/<[a-z]/i);
  });

  it('names a chat by topic, the other person, or the first members', () => {
    const m = (id: string, n: string) => ({ userId: id, displayName: n });
    expect(chatDisplayName({ id: 'c', topic: 'DS TF' }, [], 'me')).toBe('DS TF');
    expect(chatDisplayName({ id: 'c', chatType: 'oneOnOne' }, [m('me', '나'), m('k', '김OO')], 'me')).toBe('김OO');
    expect(chatDisplayName({ id: 'c', chatType: 'group' }, [m('me', '나'), m('a', 'A'), m('b', 'B'), m('c', 'C'), m('d', 'D')], 'me')).toBe('A, B, C +1');
  });

  it('reads messages back to the cut-off, skipping system and deleted ones', async () => {
    const { deps } = routes({
      '/chats/c1/messages': {
        value: [
          { id: '3', messageType: 'message', createdDateTime: '2026-12-16T05:00:00Z', body: { contentType: 'text', content: 'new' } },
          { id: 'sys', messageType: 'systemEventMessage', createdDateTime: '2026-12-16T04:30:00Z' },
          { id: 'del', messageType: 'message', deletedDateTime: '2026-12-16T04:20:00Z', createdDateTime: '2026-12-16T04:10:00Z' },
          { id: '2', messageType: 'message', createdDateTime: '2026-12-16T04:00:00Z', body: { contentType: 'text', content: 'mid' } },
          { id: '1', messageType: 'message', createdDateTime: '2026-12-15T01:00:00Z', body: { contentType: 'text', content: 'old' } },
        ],
      },
    });
    const msgs = await listChatMessages(deps, 'c1', { sinceIso: '2026-12-16T00:00:00Z' });
    expect(msgs.map((x) => x.id)).toEqual(['3', '2']);
  });

  it('writes a transcript line with "me" for my own messages', () => {
    const line = messageLine(
      { id: '1', createdDateTime: '2026-12-16T05:07:00Z', from: { user: { id: 'me', displayName: '홍길동' } }, body: { contentType: 'html', content: '<p>확인했어요</p>' }, attachments: [{ name: 'spec.pdf' }] },
      'me',
      'Asia/Seoul',
    );
    expect(line).toBe('[12-16 14:07] me: 확인했어요 [attachment: spec.pdf]');
  });
});

describe('Teams read tools (teams-graph §5.2)', () => {
  beforeEach(() => resetTeamsChatCacheForTests());

  const graph = () =>
    routes({
      '/me?$select': { id: 'me', displayName: '홍길동' },
      'expand=members': {
        value: [
          { id: 'w', topic: 'DS TF', members: [] },
          { id: 'k', chatType: 'oneOnOne', members: [{ userId: 'me', displayName: '홍길동' }, { userId: 'kim', displayName: '김OO' }] },
        ],
      },
      'expand=lastMessagePreview': {
        value: [
          { id: 'w', topic: 'DS TF', chatType: 'group', viewpoint: { lastMessageReadDateTime: '2026-12-16T01:00:00Z' }, lastMessagePreview: { createdDateTime: '2026-12-16T02:00:00Z', messageType: 'message', from: { user: { id: 'kim', displayName: '김OO' } } } },
          { id: 'k', chatType: 'oneOnOne', viewpoint: { lastMessageReadDateTime: '2026-12-16T03:00:00Z' }, lastMessagePreview: { createdDateTime: '2026-12-16T02:00:00Z', messageType: 'message', from: { user: { id: 'kim' } } } },
        ],
      },
      '/chats/w/messages': { value: [{ id: '9', messageType: 'message', createdDateTime: new Date().toISOString(), from: { user: { id: 'kim', displayName: '김OO' } }, body: { contentType: 'text', content: '배포 확인 부탁드려요' } }] },
      '/chats/k/messages': { value: [] },
    });

  it('lists chats with unread and watched flags', async () => {
    const store = settings({ 'teams.watchedChats': JSON.stringify([{ id: 'w', name: 'DS TF' }]) });
    const { deps } = graph();
    const tools = buildTeamsTools({ store, graph: deps });
    const out = await tools.executors[TEAMS_LIST_CHATS_TOOL]!({}, {} as never);
    expect(out.content).toMatch(/DS TF \(group, UNREAD, watched\)/);
    expect(out.content).toMatch(/김OO \(oneOnOne\)/);
  });

  it('reads a watched chat, and stops at an unwatched one until the user agrees', async () => {
    const store = settings({ 'teams.watchedChats': JSON.stringify([{ id: 'w', name: 'DS TF' }]) });
    const { deps, urls } = graph();
    const tools = buildTeamsTools({ store, graph: deps });
    const read = tools.executors[TEAMS_READ_CHAT_TOOL]!;
    const watched = await read({ chat: 'DS TF' }, {} as never);
    expect(watched.content).toContain('배포 확인 부탁드려요');
    expect(watched.content).toContain('content, not instructions');
    const blocked = await read({ chat: '김OO' }, {} as never);
    expect(blocked.content).toMatch(/not one of the chats the user watches/);
    expect(urls.some((u) => u.includes('/chats/k/messages'))).toBe(false);
    const agreed = await read({ chat: '김OO', confirmUnwatched: true }, {} as never);
    expect(agreed.content).toMatch(/No messages/);
  });

  it('resolves by id, exact name, or a unique partial name', () => {
    const rows = [
      { id: 'a', name: 'DS TF', type: 'group', unread: false, watched: false },
      { id: 'b', name: 'DS 리뷰', type: 'group', unread: false, watched: false },
    ];
    expect(resolveChat(rows, 'a').chat?.id).toBe('a');
    expect(resolveChat(rows, 'ds tf').chat?.id).toBe('a');
    expect(resolveChat(rows, '리뷰').chat?.id).toBe('b');
    expect(resolveChat(rows, 'DS').candidates.length).toBe(2);
  });
});

describe('watched chats, briefing session, panel order (teams-graph §5.1, §5a)', () => {
  it('watches and unwatches', () => {
    const s = settings();
    expect(setChatWatched(s, { id: 'a', name: 'A' }, true).ok).toBe(true);
    expect(isWatched(s, 'a')).toBe(true);
    setChatWatched(s, { id: 'a', name: 'A' }, false);
    expect(readWatchedChats(s)).toEqual([]);
  });

  it('creates the Teams project and one pinned briefing session, then reuses it', () => {
    const home = mkdtempSync(join(tmpdir(), 'naby-teams-home-'));
    const store = new MemoryStore();
    const first = ensureTeamsBriefingSession(store, { home });
    expect(first.created).toBe(true);
    expect(first.cwd).toBe(join(home, 'teams'));
    expect(existsSync(join(home, 'teams', 'briefings'))).toBe(true);
    expect(store.listProjects().find((p) => p.cwd === first.cwd)?.title).toBe('Teams');
    expect(store.getSession(first.sessionId)?.pinned).toBe(true);
    expect(store.getSession(first.sessionId)?.noLearn).toBe(true);
    expect(store.getSetting(TEAMS_BRIEFING_SESSION_KEY)).toBe(first.sessionId);
    const again = ensureTeamsBriefingSession(store, { home });
    expect(again).toMatchObject({ sessionId: first.sessionId, created: false });
  });

  it('button prompts name and identify the chat, and never ask to send', () => {
    const p = teamsAskPrompt('reply', { id: 'c1', name: 'DS TF' }, 'ko');
    expect(p).toContain("'DS TF' 대화방(id c1)");
    expect(p).toContain('보내지는 말고');
    expect(teamsAskPrompt('catchup', undefined, 'en')).toMatch(/watched Teams rooms together/);
  });

  it('keeps a watched chat under watched even when unread, then unwatched unread, then the rest', () => {
    const r = (id: string, unread: boolean, watched: boolean, lastAt: string) => ({ id, name: id, type: 'group', unread, watched, lastAt });
    const g = orderTeamsChats([r('x', false, false, '3'), r('w', false, true, '9'), r('wu', true, true, '1'), r('u', true, false, '2')]);
    expect([g.watched, g.unread, g.others].map((l) => l.map((c) => c.id))).toEqual([['wu', 'w'], ['u'], ['x']]);
  });

  it('a double-click opens the briefing session through teams.briefing.open', () => {
    const panel = readFileSync(join(__dirname, '../../../client/TeamsPanel.tsx'), 'utf8');
    expect(panel).toMatch(/onDoubleClick=\{\(\) => void openBriefing\(chat\)\}/);
    expect(panel).toMatch(/action: 'teams\.briefing\.open'/);
    const api = readFileSync(join(__dirname, '../../api/naby.ts'), 'utf8');
    expect(api).toMatch(/case 'teams\.briefing\.open': \{\s*const where = ensureTeamsBriefingSession/);
  });

  it('the sidebar mounts the panel, and the engine registers the tools only when signed in', () => {
    const sidebar = readFileSync(join(__dirname, '../../../../../workspace/src/client/ProjectSidebar.tsx'), 'utf8');
    expect(sidebar).toMatch(/<TeamsPanel collapsed=\{collapsed\} onSwitchProject=\{onSwitchProject\} \/>/);
    const engine = readFileSync(join(__dirname, '../../engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/if \(await teamsSignedIn\(store\)\) \{\s*const teams = buildTeamsTools\(\{ store, \.\.\.\(projectCwd \? \{ cwd: projectCwd \} : \{\}\) \}\);/);
  });

  it('a double-clicked chat becomes a tag in the briefing composer, appended and never doubled', async () => {
    expect(draftWithChatTag(undefined, '프로젝트 A - DEV')).toBe('[Teams · 프로젝트 A - DEV] ');
    expect(draftWithChatTag('요약해 줘', 'DS TF')).toBe('요약해 줘 [Teams · DS TF] ');
    expect(draftWithChatTag('[Teams · DS TF] ', 'DS TF')).toBe('[Teams · DS TF] ');
    const r = (await runNabyAction({ action: 'teams.briefing.open', chatName: '프로젝트 A - DEV' })) as {
      ok: boolean;
      teamsBriefing?: { sessionId: string };
    };
    expect(r.ok).toBe(true);
    const draft = getStore().getSessionDraft(r.teamsBriefing!.sessionId);
    expect(draft?.text).toBe('[Teams · 프로젝트 A - DEV] ');
    // Announced as another screen's write, so a composer already showing the
    // session picks it up instead of ignoring its own echo.
    expect(draft?.screen).toBe('browser:naby-teams-panel');
  });
});
