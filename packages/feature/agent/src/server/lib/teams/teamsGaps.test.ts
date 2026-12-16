import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStore } from '../../../../../../../../dist/naby-runtime.mjs';
import { recentChats, resetTeamsChatCacheForTests } from './chats';
import type { FetchLike } from './graph';
import { pushTeamsEvent } from './push';
import { withTeamsSendCard } from './tools';
import { previewTeamsWipe, wipeTeamsData } from './wipe';

describe('Teams gaps (teams-graph §3.3, §7, §8.2)', () => {
  afterEach(() => resetTeamsChatCacheForTests());

  it('the send card names the chat and its members, from the cache, for the send tool only', async () => {
    const f: FetchLike = async (url) => {
      const body = url.includes('/me?$select')
        ? { id: 'me' }
        : url.includes('expand=members')
          ? { value: [{ id: 'c', topic: '프로젝트 A - DEV', members: [{ userId: 'me', displayName: '홍길동' }, { userId: 'a', displayName: '김OO' }, { userId: 'b', displayName: '박OO' }] }] }
          : { value: [{ id: 'c', topic: '프로젝트 A - DEV', chatType: 'group' }] };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '' };
    };
    const input = { chat: '프로젝트 A - DEV', text: 'hi' };
    expect(withTeamsSendCard('naby_teams_send', input)).toBe(input); // cache empty: unchanged
    await recentChats({ getSetting: () => undefined }, { token: async () => 'T', fetch: f });
    expect(withTeamsSendCard('mcp__nabytools__naby_teams_send', input)).toEqual({ ...input, to: '프로젝트 A - DEV — 김OO, 박OO' });
    expect(withTeamsSendCard('read_file', input)).toBe(input);
  });

  it('sign-out with wipe removes Teams todos and Teams settings, but keeps the app ids', () => {
    const store = new MemoryStore();
    store.addTodo({ title: 'from teams', sourceKind: 'teams', sourceRef: 'c/1' });
    store.addTodo({ title: 'mine' });
    store.setSetting('teams.watchedChats', JSON.stringify([{ id: 'a', name: 'A' }]));
    store.setSetting('teams.notify.delayMin', '0');
    store.setSetting('teams.clientId', '11111111-2222-3333-4444-555555555555');
    expect(previewTeamsWipe(store)).toEqual({ todos: 1, watchedChats: 1, storedMessages: 0 });
    wipeTeamsData(store);
    expect(store.listTodos({ status: 'all' }).map((t) => t.title)).toEqual(['mine']);
    expect(store.getSetting('teams.watchedChats')).toBe('');
    expect(store.getSetting('teams.notify.delayMin')).toBe('');
    expect(store.getSetting('teams.clientId')).toBe('11111111-2222-3333-4444-555555555555');
  });

  it('pushes are text-free and survive a dead socket', () => {
    const g = globalThis as { __cockpitGlobalStateClients?: Set<unknown> };
    const before = g.__cockpitGlobalStateClients;
    const sent: string[] = [];
    g.__cockpitGlobalStateClients = new Set([{ readyState: 1, send: () => { throw new Error('x'); } }, { readyState: 1, send: (d: string) => sent.push(d) }]);
    try {
      pushTeamsEvent({ type: 'teams-open-panel' });
      expect(sent).toEqual(['{"type":"teams-open-panel"}']);
    } finally {
      g.__cockpitGlobalStateClients = before;
    }
  });

  it('a banner click opens the panel; a finished check refreshes it; the card enrichment is wired', () => {
    const n = readFileSync(join(__dirname, '../../../../../../../../electron/notifications.ts'), 'utf8');
    expect(n).toMatch(/if \(kind === 'teams-message'\) \{[\s\S]*__nabyTeamsOpenPanel\?\.\(\)/);
    const panel = readFileSync(join(__dirname, '../../../client/TeamsPanel.tsx'), 'utf8');
    expect(panel).toMatch(/type === 'teams-changed'\) void checkRef\.current\(\)/);
    expect(panel).toMatch(/type === 'teams-open-panel'\) setIsOpen\(true\)/);
    const engine = readFileSync(join(__dirname, '../../engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/input: withTeamsSendCard\(call\.toolName, call\.input\)/);
  });
});
