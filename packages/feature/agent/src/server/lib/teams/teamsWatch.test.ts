import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTeamsChatCacheForTests } from './chats';
import type { FetchLike, GraphChat, GraphChatMessage } from './graph';
import {
  bannerLabel,
  checkMissedTeamsMessages,
  decideMissed,
  isCandidateChat,
  readTeamsNotifyPrefs,
  TEAMS_NOTIFIED_IDS_KEY,
  writeTeamsNotifyPrefs,
} from './watcher';

const NOW = Date.parse('2026-12-16T06:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
const prefs = { enabled: true, intervalMin: 2, delayMin: 10, oneOnOne: true, mentions: true, watched: true };

const msg = (id: string, from: string, at: string, extra: Partial<GraphChatMessage> = {}): GraphChatMessage => ({
  id,
  messageType: 'message',
  createdDateTime: at,
  from: { user: { id: from, displayName: from === 'kim' ? '김OO' : from } },
  body: { contentType: 'html', content: `<p>${id} 내용</p>` },
  ...extra,
});

function settings(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string) => void m.set(k, v), m };
}

describe('missed Teams messages (teams-graph §6)', () => {
  beforeEach(() => resetTeamsChatCacheForTests());

  it('reads its settings with defaults and bounds', () => {
    const s = settings();
    expect(readTeamsNotifyPrefs(s)).toEqual(prefs);
    writeTeamsNotifyPrefs(s, { intervalMin: 99, delayMin: 0, mentions: false });
    expect(readTeamsNotifyPrefs(s)).toMatchObject({ intervalMin: 10, delayMin: 0, mentions: false });
  });

  it('a chat is a candidate only when unread by its read marker and not last spoken by me', () => {
    const chat = (type: string, lastFrom: string, last: string, read?: string): GraphChat => ({
      id: 'c',
      chatType: type,
      lastMessagePreview: { createdDateTime: last, from: { user: { id: lastFrom } } },
      ...(read ? { viewpoint: { lastMessageReadDateTime: read } } : {}),
    });
    const none = new Set<string>();
    expect(isCandidateChat(chat('oneOnOne', 'kim', minsAgo(20), minsAgo(60)), 'me', none, prefs)).toBe(true);
    expect(isCandidateChat(chat('oneOnOne', 'me', minsAgo(20), minsAgo(60)), 'me', none, prefs)).toBe(false);
    expect(isCandidateChat(chat('oneOnOne', 'kim', minsAgo(60), minsAgo(20)), 'me', none, prefs)).toBe(false);
    expect(isCandidateChat(chat('oneOnOne', 'kim', minsAgo(20)), 'me', none, prefs)).toBe(false);
    expect(isCandidateChat(chat('group', 'kim', minsAgo(20), minsAgo(60)), 'me', none, { ...prefs, mentions: false })).toBe(false);
  });

  it('decides missed messages: after the delay, within a day, unread, not mine, and for a reason', () => {
    const chat: GraphChat = { id: 'g', chatType: 'group', viewpoint: { lastMessageReadDateTime: minsAgo(120) } };
    const mention = { mentions: [{ mentioned: { user: { id: 'me' } } }] };
    const out = decideMissed({
      chat,
      chatName: 'DS TF',
      messages: [
        msg('fresh', 'kim', minsAgo(3), mention), // inside the delay — Teams just showed it
        msg('mine', 'me', minsAgo(30), mention),
        msg('plain', 'kim', minsAgo(30)), // no mention, not watched
        msg('ment', 'kim', minsAgo(30), mention),
        msg('read', 'kim', minsAgo(200), mention), // before the read marker
        msg('told', 'kim', minsAgo(40), mention),
      ],
      myId: 'me',
      watched: false,
      prefs,
      notified: new Set(['told']),
      now: NOW,
    });
    expect(out.map((m) => [m.messageId, m.reason])).toEqual([['ment', 'mention']]);
    expect(decideMissed({ chat, chatName: 'DS TF', messages: [msg('plain', 'kim', minsAgo(30))], myId: 'me', watched: true, prefs, notified: new Set(), now: NOW })[0]?.reason).toBe('watched');
  });

  it('the banner names the sender and chat before the words', () => {
    expect(bannerLabel({ chatId: 'g', chatName: 'DS TF', messageId: '1', from: '김OO', preview: '배포 확인 부탁드려요', reason: 'mention', at: '' })).toBe(
      '김OO · DS TF: 배포 확인 부탁드려요',
    );
    expect(bannerLabel({ chatId: 'k', chatName: '김OO', messageId: '1', from: '김OO', preview: 'x'.repeat(100), reason: 'oneOnOne', at: '' })).toMatch(/^김OO: x{59}…$/);
  });

  it('a check notifies each missed message once, oldest first, and remembers them', async () => {
    const f: FetchLike = async (url) => {
      const body = url.includes('/me?$select')
        ? { id: 'me' }
        : url.includes('expand=members')
          ? { value: [{ id: 'k', chatType: 'oneOnOne', members: [{ userId: 'kim', displayName: '김OO' }] }] }
          : url.includes('expand=lastMessagePreview')
            ? { value: [{ id: 'k', chatType: 'oneOnOne', viewpoint: { lastMessageReadDateTime: minsAgo(90) }, lastMessagePreview: { createdDateTime: minsAgo(20), from: { user: { id: 'kim' } } } }] }
            : url.includes('/chats/k/messages')
              ? { value: [msg('b', 'kim', minsAgo(20)), msg('a', 'kim', minsAgo(40))] }
              : {};
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '' };
    };
    const s = settings({ 'app.uiLanguage': 'ko' });
    const banners: string[] = [];
    const deps = { graph: { token: async () => 'T', fetch: f }, notify: (l: string) => void banners.push(l), now: () => NOW };
    const first = await checkMissedTeamsMessages(s, deps);
    expect(first).toEqual({ checkedChats: 1, notified: 2 });
    expect(banners).toEqual(['김OO: a 내용', '김OO: b 내용']);
    expect(JSON.parse(s.m.get(TEAMS_NOTIFIED_IDS_KEY)!)).toEqual(['a', 'b']);
    const again = await checkMissedTeamsMessages(s, deps);
    expect(again.notified).toBe(0);
    expect(banners).toHaveLength(2);
    writeTeamsNotifyPrefs(s, { enabled: false });
    expect((await checkMissedTeamsMessages(s, deps)).skipped).toBe('disabled');
  });

  it('boot arms the watch, main raises the teams-message banner, and sleep pauses it', () => {
    const boot = readFileSync(join(__dirname, '../bootReconcileBoot.ts'), 'utf8');
    expect(boot).toMatch(/startTeamsWatch\(getStore\);/);
    const electron = readFileSync(join(__dirname, '../../../../../../../../electron/boot.ts'), 'utf8');
    expect(electron).toMatch(/showNotification\(\{ kind: 'teams-message', locale: asNotifyLocale\(locale\), label: sanitizeLabel\(label\) \}\)/);
    expect(electron).toMatch(/powerMonitor\.on\('lock-screen', \(\) => control\(\)\?\.pause\(\)\)/);
    expect(electron).toMatch(/powerMonitor\.on\('unlock-screen', \(\) => control\(\)\?\.resume\(\)\)/);
    // The page cannot raise a fake "missed Teams message" banner.
    const ipc = readFileSync(join(__dirname, '../../../../../../../../electron/ipc.ts'), 'utf8');
    expect(ipc).toMatch(/if \(kind === 'teams-message'\) \{\s*return fail\(/);
  });
});
