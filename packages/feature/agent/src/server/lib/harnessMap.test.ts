// The harness map's read and its two edits (lib/harnessMap.ts, specs/harness-map.md).

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_USER_ID,
  MemoryStore,
  ORG_HARNESS_SCOPE_KEY,
  isMcpEntryActive,
  type Agent,
} from '../../../../../../../dist/naby-runtime.mjs';
import { buildHarnessMap, setMcpEnabled, setParticipantConnection, skillUses } from './harnessMap';

function skill(store: MemoryStore, scope: 'user' | 'org', name: string, instructions: string, status: 'enabled' | 'disabled' = 'enabled') {
  return store.putHarnessItem({
    item: {
      scope,
      scopeKey: scope === 'user' ? DEFAULT_USER_ID : ORG_HARNESS_SCOPE_KEY,
      kind: 'skill',
      name,
      provenance: { source: 'user' },
      skill: { instructions },
    },
    requestedStatus: status,
  });
}
function subagent(store: MemoryStore, name: string) {
  return store.putHarnessItem({
    item: { scope: 'user', scopeKey: DEFAULT_USER_ID, kind: 'subagent', name, provenance: { source: 'user' }, subagent: { systemPrompt: `You are ${name}.` } },
    requestedStatus: 'enabled',
  });
}
function participant(store: MemoryStore, name: string, mcpServers: string[] = [], skills: string[] = []): Agent {
  return store.putAgent({
    name,
    kind: 'participant',
    description: '',
    systemPrompt: 'You help.',
    toolRefs: [],
    memoryScope: 'session',
    autonomy: { escalation: 'inline' },
    profile: { displayName: `${name} display`, avatar: { kind: 'emoji', value: '🙂' }, color: '#000', knowledge: [], guardrails: {}, mcpServers, skills },
  } as never);
}

function seeded() {
  const store = new MemoryStore();
  store.upsertMcpEntry({ name: 'wiki', transport: 'http', url: 'https://wiki.example/mcp', headers: { Authorization: 'secret' } });
  store.upsertMcpEntry({ name: 'files', transport: 'stdio', command: '/bin/files' });
  subagent(store, 'doc-scout');
  subagent(store, 'explorer');
  const docSkill = skill(store, 'user', 'doc-finder', 'Search with `wiki` (wiki__search), then hand off to doc-scout.');
  skill(store, 'org', 'org-rule', 'Follow the org rules.');
  const writer = participant(store, 'writer', ['wiki'], ['doc-finder']);
  const idle = participant(store, 'idle');
  return { store, docSkill, writer, idle };
}

describe('skillUses — what a skill text names', () => {
  it('finds an MCP by tool name, backticks or "<name> MCP", and a hyphenated subagent anywhere', () => {
    expect(skillUses('call mcp__wiki__get', ['wiki'], [])).toEqual({ mcp: ['wiki'], subagents: [] });
    expect(skillUses('use wiki__search', ['wiki'], []).mcp).toEqual(['wiki']);
    expect(skillUses('the files MCP lists', ['files'], []).mcp).toEqual(['files']);
    expect(skillUses('then doc-scout reads it', [], ['doc-scout']).subagents).toEqual(['doc-scout']);
  });

  it('a plain common word is not a use', () => {
    // "wiki" and "explorer" as ordinary words name nothing.
    expect(skillUses('write a wiki page like an explorer would', ['wiki'], ['explorer'])).toEqual({ mcp: [], subagents: [] });
    expect(skillUses('delegate to `explorer`', [], ['explorer']).subagents).toEqual(['explorer']);
    expect(skillUses('subagent_type: "explorer"', [], ['explorer']).subagents).toEqual(['explorer']);
  });
});

describe('buildHarnessMap', () => {
  it('lists every kind with its links; the participant’s are its profile, the skill’s are found in its text', () => {
    const { store, writer } = seeded();
    const map = buildHarnessMap(store);
    expect(map.participants.find((p) => p.id === writer.id)).toMatchObject({ displayName: 'writer display', mcpServers: ['wiki'], skills: ['doc-finder'], pinned: false });
    expect(map.mcp).toHaveLength(2);
    expect(map.mcp).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'wiki', where: 'remote', enabled: true, preset: false, via: 'mcp' }),
        expect.objectContaining({ name: 'files', where: 'local', enabled: true }),
      ]),
    );
    expect(map.skills.find((s) => s.name === 'doc-finder')!.uses).toEqual({ mcp: ['wiki'], subagents: ['doc-scout'] });
    expect(map.skills.find((s) => s.name === 'org-rule')!.scope).toBe('org');
    expect(map.subagents.map((s) => s.name).sort()).toEqual(['doc-scout', 'explorer']);
  });

  it('never carries an MCP server’s secrets', () => {
    const { store } = seeded();
    expect(JSON.stringify(buildHarnessMap(store))).not.toContain('secret');
  });
});

describe('Aside on the map (exec only)', () => {
  it('shows as a tool reached by exec, and turns on and off through its setting', () => {
    const { store, idle } = seeded();
    store.setSetting('aside.enabled', 'true');
    store.setSetting('aside.command', '/opt/bin/aside');
    const node = buildHarnessMap(store).mcp.find((m) => m.name === 'aside');
    expect(node).toMatchObject({ via: 'exec', enabled: true, preset: true });
    expect(setParticipantConnection(store, { id: idle.id, kind: 'mcp', name: 'aside', connected: true })).toEqual({ ok: true });
    expect(setMcpEnabled(store, { name: 'aside', enabled: false })).toEqual({ ok: true });
    expect(buildHarnessMap(store).mcp.find((m) => m.name === 'aside')!.enabled).toBe(false);
  });
});

describe('setParticipantConnection', () => {
  it('adds and removes one MCP server or skill and leaves the rest of the profile as it was', () => {
    const { store, idle } = seeded();
    expect(setParticipantConnection(store, { id: idle.id, kind: 'mcp', name: 'files', connected: true })).toEqual({ ok: true });
    expect(setParticipantConnection(store, { id: idle.id, kind: 'skill', name: 'doc-finder', connected: true })).toEqual({ ok: true });
    let p = store.getAgent(idle.id)!.profile as { mcpServers: string[]; skills: string[]; displayName: string };
    expect(p).toMatchObject({ mcpServers: ['files'], skills: ['doc-finder'], displayName: 'idle display' });
    // Connecting twice does not duplicate.
    setParticipantConnection(store, { id: idle.id, kind: 'mcp', name: 'files', connected: true });
    setParticipantConnection(store, { id: idle.id, kind: 'mcp', name: 'files', connected: false });
    p = store.getAgent(idle.id)!.profile as typeof p;
    expect(p.mcpServers).toEqual([]);
    expect(p.skills).toEqual(['doc-finder']);
  });

  it('refuses a name that does not exist, and anything but a participant', () => {
    const { store, idle } = seeded();
    expect(setParticipantConnection(store, { id: idle.id, kind: 'mcp', name: 'nope', connected: true })).toMatchObject({ ok: false });
    expect(setParticipantConnection(store, { id: 'missing', kind: 'mcp', name: 'files', connected: true })).toMatchObject({ ok: false });
    expect(setParticipantConnection(store, { id: idle.id, kind: 'tool', name: 'files', connected: true })).toMatchObject({ ok: false });
  });
});

describe('setMcpEnabled', () => {
  it('turns a server off and on, keeping its stored secrets', () => {
    const { store } = seeded();
    expect(setMcpEnabled(store, { name: 'wiki', enabled: false })).toEqual({ ok: true });
    const off = store.listMcpEntries().find((e) => e.name === 'wiki')!;
    expect(off.status).toBe('disabled');
    expect(isMcpEntryActive(off)).toBe(false);
    expect((off as { headers?: Record<string, string> }).headers).toEqual({ Authorization: 'secret' });
    expect(buildHarnessMap(store).mcp.find((m) => m.name === 'wiki')!.enabled).toBe(false);
    setMcpEnabled(store, { name: 'wiki', enabled: true });
    expect(isMcpEntryActive(store.listMcpEntries().find((e) => e.name === 'wiki')!)).toBe(true);
  });

  it('does not approve a proposal by turning it on', () => {
    const { store } = seeded();
    store.upsertMcpEntry({ name: 'maybe', transport: 'stdio', command: '/bin/x', status: 'proposed' });
    expect(setMcpEnabled(store, { name: 'maybe', enabled: true })).toMatchObject({ ok: false });
  });
});
