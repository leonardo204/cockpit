// The harness map's three actions through `runNabyAction` (specs/harness-map.md),
// against the throwaway database vitest.setup.ts points at.

import { describe, it, expect, afterEach } from 'vitest';
import { runNabyAction } from './naby';
import { getStore } from '../engines/naby';

const created: string[] = [];
afterEach(() => {
  const store = getStore();
  for (const id of created.splice(0)) store.removeAgent(id);
  store.removeMcpEntry('map-test-wiki');
});

describe('harnessMap.get / participant.connect / mcp.setEnabled', () => {
  it('connects a participant to a server, turns the server off, and the map says so each time', async () => {
    const store = getStore();
    store.upsertMcpEntry({ name: 'map-test-wiki', transport: 'stdio', command: '/bin/true' });
    const p = store.putAgent({
      name: 'map-tester',
      kind: 'participant',
      description: '',
      systemPrompt: 'You test.',
      toolRefs: [],
      memoryScope: 'session',
      autonomy: { escalation: 'inline' },
      profile: { displayName: 'Map Tester', avatar: { kind: 'emoji', value: '🧪' }, color: '#000', knowledge: [], guardrails: {}, mcpServers: [], skills: [] },
    } as never);
    created.push(p.id);

    expect(await runNabyAction({ action: 'participant.connect', id: p.id, kind: 'mcp', name: 'map-test-wiki', connected: true })).toMatchObject({ ok: true });
    let r = await runNabyAction({ action: 'harnessMap.get' });
    expect(r.ok && r.harnessMap!.participants.find((x) => x.id === p.id)!.mcpServers).toEqual(['map-test-wiki']);

    expect(await runNabyAction({ action: 'mcp.setEnabled', name: 'map-test-wiki', enabled: false })).toMatchObject({ ok: true });
    r = await runNabyAction({ action: 'harnessMap.get' });
    expect(r.ok && r.harnessMap!.mcp.find((m) => m.name === 'map-test-wiki')!.enabled).toBe(false);

    expect(await runNabyAction({ action: 'participant.connect', id: p.id, kind: 'mcp', name: 'map-test-wiki', connected: false })).toMatchObject({ ok: true });
    r = await runNabyAction({ action: 'harnessMap.get' });
    expect(r.ok && r.harnessMap!.participants.find((x) => x.id === p.id)!.mcpServers).toEqual([]);
  });

  it('a bad request is an error, not a silent change', async () => {
    expect(await runNabyAction({ action: 'participant.connect', id: 'nobody', kind: 'mcp', name: 'x', connected: true })).toMatchObject({ ok: false });
    expect(await runNabyAction({ action: 'mcp.setEnabled', name: 'no-such-server', enabled: false })).toMatchObject({ ok: false });
  });
});
