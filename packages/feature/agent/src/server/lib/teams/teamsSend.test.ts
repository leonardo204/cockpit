import { beforeEach, describe, expect, it } from 'vitest';
import { realPolicy } from '../../../../../../../../dist/naby-runtime.mjs';
import { approvalMayRemember } from '../approvalRegistry';
import { resetTeamsChatCacheForTests } from './chats';
import type { FetchLike, GraphDeps } from './graph';
import { buildTeamsTools, TEAMS_SEND_TOOL } from './tools';

function graph(): { deps: GraphDeps; posts: { url: string; body?: string }[] } {
  const posts: { url: string; body?: string }[] = [];
  const f: FetchLike = async (url, init) => {
    if (init?.method === 'POST') posts.push({ url, ...(init.body ? { body: init.body } : {}) });
    const body = url.includes('/me?$select')
      ? { id: 'me' }
      : url.includes('expand=members')
        ? { value: [{ id: 'dev', topic: '프로젝트 A - DEV', members: [] }, { id: 'dev2', topic: '프로젝트 A - DEV 리뷰', members: [] }] }
        : url.includes('expand=lastMessagePreview')
          ? { value: [{ id: 'dev', topic: '프로젝트 A - DEV', chatType: 'group' }, { id: 'dev2', topic: '프로젝트 A - DEV 리뷰', chatType: 'group' }] }
          : init?.method === 'POST'
            ? { id: 'm1', webUrl: 'https://teams.microsoft.com/l/message/x' }
            : {};
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { deps: { token: async () => 'T', fetch: f }, posts };
}

const settings = () => ({ getSetting: () => undefined });

describe('Teams send (teams-graph §7)', () => {
  beforeEach(() => resetTeamsChatCacheForTests());

  it('the policy asks for every send, whatever the rules say, and never lets it be remembered', async () => {
    let asked = 0;
    const policy = realPolicy({
      rules: ['*', 'mcp__nabytools__naby_teams_send', 'naby_teams_send'].map((toolPattern, i) => ({ id: `r${i}`, scope: 'user', scopeKey: 'local', toolPattern, effect: 'allow', createdAt: 0, updatedAt: 0 })) as never,
      fallback: async () => ({ behavior: 'allow' }),
      requestApproval: async () => {
        asked += 1;
        return { behavior: 'deny', reason: 'user said no' };
      },
    });
    const d1 = await policy({ toolName: 'naby_teams_send', toolCallId: 'a', input: { chat: 'x', text: 'hi' } } as never);
    const d2 = await policy({ toolName: 'mcp__nabytools__naby_teams_send', toolCallId: 'b', input: {} } as never);
    expect(asked).toBe(2);
    expect(d1.behavior).toBe('deny');
    expect(d2.behavior).toBe('deny');
    const noAsk = realPolicy({ rules: [], fallback: async () => ({ behavior: 'allow' }) });
    expect((await noAsk({ toolName: 'naby_teams_send', toolCallId: 'c', input: {} } as never)).behavior).toBe('deny');
    expect(approvalMayRemember('id', 'naby_teams_send')).toBe(false);
    expect(approvalMayRemember('id', 'mcp__nabytools__naby_teams_send')).toBe(false);
    expect(approvalMayRemember('id', 'read_file')).toBe(true);
  });

  it('sends plain text to the exactly named chat, and refuses a partial name', async () => {
    const { deps, posts } = graph();
    const send = buildTeamsTools({ store: settings(), graph: deps }).executors[TEAMS_SEND_TOOL]!;
    const partial = await send({ chat: 'DEV', text: '테스트' }, {} as never);
    expect(partial.isError).toBe(true);
    expect(posts).toHaveLength(0);
    const ok = await send({ chat: '프로젝트 A - DEV', text: '테스트 메시지입니다.' }, {} as never);
    expect(ok.content).toMatch(/^Sent to "프로젝트 A - DEV"/);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toMatch(/\/chats\/dev\/messages$/);
    expect(JSON.parse(posts[0]!.body!)).toEqual({ body: { contentType: 'text', content: '테스트 메시지입니다.' } });
    const long = await send({ chat: 'dev', text: 'x'.repeat(4001) }, {} as never);
    expect(long.isError).toBe(true);
  });
});
