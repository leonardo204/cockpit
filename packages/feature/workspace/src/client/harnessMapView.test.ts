// What the harness map draws and decides (harnessMapView.ts, specs/harness-map.md).

import { describe, it, expect } from 'vitest';
import {
  candidates,
  columns,
  deletable,
  directSubagents,
  disconnectImpact,
  edges,
  handlesOf,
  impactOf,
  linkOf,
  nabyOnly,
  oneLine,
  subagentsOf,
  type HarnessMap,
} from './harnessMapView';

function map(): HarnessMap {
  return {
    participants: [
      { id: 'pw', name: 'writer', displayName: 'Writer', pinned: false, mcpServers: ['wiki'], skills: ['doc-finder'], activeSessions: 2 },
      { id: 'pi', name: 'idle', displayName: 'Idle', pinned: true, mcpServers: [], skills: [], activeSessions: 0 },
    ],
    mcp: [
      { name: 'mail', where: 'remote', enabled: true, proposed: false, preset: false, oauth: true, via: 'mcp' },
      { name: 'wiki', where: 'remote', enabled: true, proposed: false, preset: false, oauth: false, via: 'mcp' },
      { name: 'off', where: 'local', enabled: false, proposed: false, preset: false, oauth: false, via: 'mcp' },
    ],
    skills: [
      { id: 'k1', name: 'deck', scope: 'user', enabled: true, uses: { mcp: [], subagents: [] } },
      { id: 'k2', name: 'doc-finder', scope: 'user', enabled: true, uses: { mcp: ['wiki'], subagents: ['doc-scout'] } },
      { id: 'k3', name: 'org-rule', scope: 'org', enabled: true, uses: { mcp: [], subagents: [] } },
    ],
    subagents: [
      { id: 'a1', name: 'explorer', scope: 'user', enabled: true },
      { id: 'a2', name: 'doc-scout', scope: 'user', enabled: true },
    ],
  };
}

describe('edges and columns', () => {
  it('the participant’s links are set; the skill’s are derived', () => {
    const e = edges(map());
    expect(e).toEqual(
      expect.arrayContaining([
        { a: 'p:pw', b: 'm:wiki', kind: 'set' },
        { a: 'p:pw', b: 's:k2', kind: 'set' },
        { a: 's:k2', b: 'm:wiki', kind: 'derived' },
        { a: 's:k2', b: 'a:a2', kind: 'derived' },
      ]),
    );
    expect(e).toHaveLength(4);
  });

  it('three columns, who → how → with what; connected nodes rise, unconnected ones sink', () => {
    const c = columns(map());
    expect(c.map((x) => x.key)).toEqual(['participant', 'skill', 'mcp']);
    expect(c[1]!.ids[0]).toBe('s:k2');
    expect(c[2]!.ids[0]).toBe('m:wiki');
    expect(c[2]!.ids.slice(1)).toEqual(['m:mail', 'm:off']);
  });

  it('subagents are not a column: a skill lists its own, and the ones no skill calls are naby’s directly', () => {
    expect(subagentsOf(map(), 's:k2')).toEqual(['doc-scout']);
    expect(directSubagents(map())).toEqual(['explorer']);
  });

  it('org skills and Aside (exec) cannot be deleted from the map', () => {
    const m = { ...map(), mcp: [...map().mcp, { name: 'aside', where: 'local' as const, enabled: true, proposed: false, preset: true, oauth: false, via: 'exec' as const }] };
    expect(deletable(m, 's:k3')).toBe(false);
    expect(deletable(m, 's:k1')).toBe(true);
    expect(deletable(m, 'm:aside')).toBe(false);
    expect(deletable(m, 'm:wiki')).toBe(true);
  });

  it('one line is the first sentence, clipped', () => {
    expect(oneLine('Does one thing. Then another.')).toBe('Does one thing.');
    expect(oneLine('사내 문서에 답이 있을 법한 질의에서 발동한다 — 고유 용어')).toBe('사내 문서에 답이 있을 법한 질의에서 발동한다');
    expect(oneLine('x'.repeat(100))).toHaveLength(48);
    expect(oneLine(undefined)).toBe('');
  });

  it('"naby only" marks what nothing on the map uses — never a participant', () => {
    const e = edges(map());
    expect(nabyOnly(e, 'm:mail')).toBe(true);
    expect(nabyOnly(e, 'm:wiki')).toBe(false);
    expect(nabyOnly(e, 'a:a1')).toBe(true);
    expect(nabyOnly(e, 'p:pi')).toBe(false);
  });
});

describe('the ＋ beside a selected node', () => {
  it('a participant connects rightwards to MCP and skills; MCP and skills connect leftwards; subagents not at all', () => {
    expect(handlesOf(map(), 'p:pw')).toEqual([{ side: 'right', want: 'mcp-or-skill' }]);
    expect(handlesOf(map(), 'm:mail')).toEqual([{ side: 'left', want: 'participant' }]);
    expect(handlesOf(map(), 's:k1')).toEqual([{ side: 'left', want: 'participant' }]);
    expect(handlesOf(map(), 'a:a1')).toEqual([]);
    // Something turned off is not offered for connecting.
    expect(handlesOf(map(), 'm:off')).toEqual([]);
  });

  it('candidates leave out what is already connected and what is off', () => {
    expect(candidates(map(), 'p:pw').sort()).toEqual(['m:mail', 's:k1', 's:k3']);
    expect(candidates(map(), 'm:wiki')).toEqual(['p:pi']);
    expect(candidates(map(), 's:k2')).toEqual(['p:pi']);
  });

  it('a link reads the same whichever end was clicked first', () => {
    expect(linkOf(map(), 'p:pi', 's:k1')).toEqual({ participantId: 'pi', kind: 'skill', name: 'deck' });
    expect(linkOf(map(), 'm:mail', 'p:pi')).toEqual({ participantId: 'pi', kind: 'mcp', name: 'mail' });
    expect(linkOf(map(), 's:k1', 'a:a1')).toBeUndefined();
  });
});

describe('dependency review', () => {
  const keys = (d: { key: string }[]) => d.map((x) => x.key);

  it('an MCP server: who loses it, which skills may fail, naby, and a forgotten sign-in on delete', () => {
    const off = impactOf(map(), 'm:wiki', 'off');
    expect(off.find((d) => d.key === 'participantsLoseMcp')!.items).toEqual(['Writer']);
    expect(off.find((d) => d.key === 'skillsMayFail')!.items).toEqual(['doc-finder']);
    expect(keys(off)).toContain('nabyLoses');
    expect(keys(impactOf(map(), 'm:mail', 'delete'))).toContain('signInForgotten');
    expect(keys(impactOf(map(), 'm:mail', 'off'))).not.toContain('signInForgotten');
  });

  it('a skill: who loses it and the subagents only it calls', () => {
    const d = impactOf(map(), 's:k2', 'off');
    expect(d.find((x) => x.key === 'participantsLoseSkill')!.items).toEqual(['Writer']);
    expect(d.find((x) => x.key === 'orphanSubagents')!.items).toEqual(['doc-scout']);
  });

  it('a subagent: the skills that call it', () => {
    expect(impactOf(map(), 'a:a2', 'off').find((x) => x.key === 'callerSkills')!.items).toEqual(['doc-finder']);
  });

  it('a participant: auto-join, its conversations, its links', () => {
    expect(keys(impactOf(map(), 'p:pi', 'delete'))).toEqual(['autoJoinStops']);
    const w = impactOf(map(), 'p:pw', 'delete');
    expect(w.find((x) => x.key === 'leavesConversations')!.count).toBe(2);
    expect(w.find((x) => x.key === 'connectionsGo')!.items).toEqual(['wiki', 'doc-finder']);
  });

  it('disconnecting: the participant’s skills that needed it, and an empty participant', () => {
    expect(keys(disconnectImpact(map(), 'pw', 'mcp', 'wiki'))).toEqual(['ownSkillsNeedMcp']);
    const solo: HarnessMap = { ...map(), participants: [{ ...map().participants[0]!, skills: [] }] };
    expect(keys(disconnectImpact(solo, 'pw', 'mcp', 'wiki'))).toEqual(['nothingLeft']);
  });
});
