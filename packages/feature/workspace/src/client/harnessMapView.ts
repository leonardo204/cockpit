/**
 * What the harness map draws and decides (specs/harness-map.md). Pure: the
 * column order, which node connects to which, the ＋ candidates and the
 * dependency review are computed here and tested without a DOM.
 *
 * Node ids: `p:<agent id>`, `m:<mcp name>`, `s:<harness id>`, `a:<harness id>`.
 * A participant names its skills by NAME, so a name present in more than one
 * scope (a project copy of a user skill) links to every one of them.
 */

export type MapParticipant = {
  id: string;
  name: string;
  displayName: string;
  description?: string;
  pinned: boolean;
  runner?: string;
  mcpServers: string[];
  skills: string[];
  activeSessions: number;
};
export type MapMcp = { name: string; where: 'local' | 'remote'; enabled: boolean; proposed: boolean; preset: boolean; oauth: boolean; via: 'mcp' | 'exec' };
export type MapItem = { id: string; name: string; scope: 'org' | 'user' | 'project'; enabled: boolean; description?: string };
export type MapSkill = MapItem & { uses: { mcp: string[]; subagents: string[] } };
export type HarnessMap = { participants: MapParticipant[]; mcp: MapMcp[]; skills: MapSkill[]; subagents: MapItem[] };

export type NodeKind = 'participant' | 'mcp' | 'skill' | 'subagent';
/** `set` = the user's link (editable); `derived` = found in the skill's text. */
export type Edge = { a: string; b: string; kind: 'set' | 'derived' };

export function kindOf(id: string): NodeKind {
  return id.startsWith('p:') ? 'participant' : id.startsWith('m:') ? 'mcp' : id.startsWith('s:') ? 'skill' : 'subagent';
}
const raw = (id: string) => id.slice(2);

export function findParticipant(map: HarnessMap, id: string) {
  return map.participants.find((p) => 'p:' + p.id === id);
}
export function findMcp(map: HarnessMap, id: string) {
  return map.mcp.find((m) => 'm:' + m.name === id);
}
export function findSkill(map: HarnessMap, id: string) {
  return map.skills.find((s) => 's:' + s.id === id);
}
export function findSubagent(map: HarnessMap, id: string) {
  return map.subagents.find((s) => 'a:' + s.id === id);
}
export function exists(map: HarnessMap, id: string): boolean {
  return !!(findParticipant(map, id) ?? findMcp(map, id) ?? findSkill(map, id) ?? findSubagent(map, id));
}
/** What a node is called on the map: a participant's display name, anything else's own name. */
export function nodeName(map: HarnessMap, id: string): string {
  return findParticipant(map, id)?.displayName ?? findMcp(map, id)?.name ?? findSkill(map, id)?.name ?? findSubagent(map, id)?.name ?? raw(id);
}
/** Off = not used by anyone. A participant is never off. */
export function isOff(map: HarnessMap, id: string): boolean {
  const m = findMcp(map, id);
  if (m) return !m.enabled;
  const s = findSkill(map, id) ?? findSubagent(map, id);
  return s ? !s.enabled : false;
}

export function edges(map: HarnessMap): Edge[] {
  const out: Edge[] = [];
  const skillIds = (name: string) => map.skills.filter((s) => s.name === name).map((s) => 's:' + s.id);
  for (const p of map.participants) {
    for (const m of p.mcpServers) if (map.mcp.some((x) => x.name === m)) out.push({ a: 'p:' + p.id, b: 'm:' + m, kind: 'set' });
    for (const n of p.skills) for (const s of skillIds(n)) out.push({ a: 'p:' + p.id, b: s, kind: 'set' });
  }
  for (const s of map.skills) {
    for (const m of s.uses.mcp) if (map.mcp.some((x) => x.name === m)) out.push({ a: 's:' + s.id, b: 'm:' + m, kind: 'derived' });
    for (const n of s.uses.subagents) for (const a of map.subagents.filter((x) => x.name === n)) out.push({ a: 's:' + s.id, b: 'a:' + a.id, kind: 'derived' });
  }
  return out;
}

export function neighbours(all: Edge[], id: string): string[] {
  return all.filter((e) => e.a === id || e.b === id).map((e) => (e.a === id ? e.b : e.a));
}

/** Nobody on the map uses it — only naby does. Participants never carry this. */
export function nabyOnly(all: Edge[], id: string): boolean {
  return kindOf(id) !== 'participant' && !all.some((e) => e.b === id);
}

export type Column = { key: NodeKind; ids: string[] };

/**
 * The three columns, read left to right as WHO → HOW → WITH WHAT: participants,
 * skills, tools and services. Subagents are not a column — they belong to the
 * skill that calls them and are listed in its panel. Each node sits near the
 * average row of what it connects to (a few barycentric sweeps); nodes with no
 * link sink to the bottom in their original order.
 */
export function columns(map: HarnessMap): Column[] {
  const cols: Column[] = [
    { key: 'participant', ids: map.participants.map((p) => 'p:' + p.id) },
    { key: 'skill', ids: map.skills.map((s) => 's:' + s.id) },
    { key: 'mcp', ids: map.mcp.map((m) => 'm:' + m.name) },
  ];
  const all = edges(map);
  const pos = new Map<string, number>();
  cols.forEach((c) => c.ids.forEach((id, i) => pos.set(id, i)));
  const sweep = (ci: number) => {
    const c = cols[ci]!;
    const score = (id: string) => {
      const ns = neighbours(all, id).filter((x) => pos.has(x));
      return ns.length ? ns.reduce((s, x) => s + (pos.get(x) ?? 0), 0) / ns.length : 1e6 + (pos.get(id) ?? 0);
    };
    c.ids = [...c.ids].sort((x, y) => score(x) - score(y));
    c.ids.forEach((id, i) => pos.set(id, i));
  };
  for (let k = 0; k < 4; k++) {
    sweep(1);
    sweep(2);
    sweep(1);
  }
  return cols;
}

/** The subagents a skill calls, by name (found in its text). */
export function subagentsOf(map: HarnessMap, skillId: string): string[] {
  return findSkill(map, skillId)?.uses.subagents ?? [];
}

/** Subagents no skill calls — naby hands work to them directly. */
export function directSubagents(map: HarnessMap): string[] {
  const called = new Set(map.skills.flatMap((s) => s.uses.subagents));
  return [...new Set(map.subagents.map((s) => s.name))].filter((n) => !called.has(n));
}

/** Can it be deleted from the map? Org skills (Skill Hub's) and Aside (a CLI, only on/off) cannot. */
export function deletable(map: HarnessMap, id: string): boolean {
  const s = findSkill(map, id);
  if (s) return s.scope !== 'org';
  const m = findMcp(map, id);
  if (m) return m.via !== 'exec';
  return true;
}

/** The first sentence of a description, clipped — descriptions are written as "when to use me" and run long. */
export function oneLine(text: string | undefined, max = 48): string {
  if (!text) return '';
  const first = text.split(/(?<=[.。])\s|(?<=다\.)\s|\s—\s|\sTRIGGER/)[0]!.trim();
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

/** Which side of a selected node has a ＋, and what it connects to. */
export type Handle = { side: 'left' | 'right'; want: 'participant' | 'mcp-or-skill' };
export function handlesOf(map: HarnessMap, id: string): Handle[] {
  const k = kindOf(id);
  if (k === 'participant') return [{ side: 'right', want: 'mcp-or-skill' }];
  if ((k === 'mcp' || k === 'skill') && !isOff(map, id)) return [{ side: 'left', want: 'participant' }];
  return [];
}

/** The nodes a ＋ offers: not already connected, and on. */
export function candidates(map: HarnessMap, from: string): string[] {
  const k = kindOf(from);
  if (k === 'participant') {
    const p = findParticipant(map, from);
    if (!p) return [];
    return [
      ...map.mcp.filter((m) => m.enabled && !p.mcpServers.includes(m.name)).map((m) => 'm:' + m.name),
      ...map.skills.filter((s) => s.enabled && !p.skills.includes(s.name)).map((s) => 's:' + s.id),
    ];
  }
  if (k === 'mcp') {
    const name = findMcp(map, from)?.name;
    return name ? map.participants.filter((p) => !p.mcpServers.includes(name)).map((p) => 'p:' + p.id) : [];
  }
  if (k === 'skill') {
    const name = findSkill(map, from)?.name;
    return name ? map.participants.filter((p) => !p.skills.includes(name)).map((p) => 'p:' + p.id) : [];
  }
  return [];
}

/** The participant/target pair behind a link between two nodes, whichever was clicked first. */
export function linkOf(map: HarnessMap, x: string, y: string): { participantId: string; kind: 'mcp' | 'skill'; name: string } | undefined {
  const [p, t] = kindOf(x) === 'participant' ? [x, y] : [y, x];
  if (kindOf(p) !== 'participant') return undefined;
  if (kindOf(t) === 'mcp') return { participantId: raw(p), kind: 'mcp', name: raw(t) };
  const s = findSkill(map, t);
  return s ? { participantId: raw(p), kind: 'skill', name: s.name } : undefined;
}

// ---------------------------------------------------------------------------
// Dependency review (turning off, deleting, disconnecting)
// ---------------------------------------------------------------------------

/** One block of the review. `key` picks the sentence; `items` are names. */
export type Dependency = { key: string; warn: boolean; items: string[]; count?: number };

export function impactOf(map: HarnessMap, id: string, action: 'off' | 'delete'): Dependency[] {
  const deps: Dependency[] = [];
  const k = kindOf(id);
  if (k === 'mcp') {
    const m = findMcp(map, id)!;
    const ps = map.participants.filter((p) => p.mcpServers.includes(m.name)).map((p) => p.displayName);
    const ss = map.skills.filter((s) => s.enabled && s.uses.mcp.includes(m.name)).map((s) => s.name);
    if (ps.length) deps.push({ key: 'participantsLoseMcp', warn: true, items: ps });
    if (ss.length) deps.push({ key: 'skillsMayFail', warn: true, items: ss });
    deps.push({ key: 'nabyLoses', warn: false, items: [] });
    if (action === 'delete' && m.oauth && !m.preset) deps.push({ key: 'signInForgotten', warn: false, items: [] });
  } else if (k === 'skill') {
    const s = findSkill(map, id)!;
    const ps = map.participants.filter((p) => p.skills.includes(s.name)).map((p) => p.displayName);
    if (ps.length) deps.push({ key: 'participantsLoseSkill', warn: true, items: ps });
    const others = map.skills.filter((o) => o.id !== s.id && o.enabled);
    const orphans = s.uses.subagents.filter((a) => !others.some((o) => o.uses.subagents.includes(a)));
    if (orphans.length) deps.push({ key: 'orphanSubagents', warn: false, items: orphans });
    deps.push({ key: 'nabyStopsSkill', warn: false, items: [] });
  } else if (k === 'subagent') {
    const a = findSubagent(map, id)!;
    const callers = map.skills.filter((s) => s.enabled && s.uses.subagents.includes(a.name)).map((s) => s.name);
    if (callers.length) deps.push({ key: 'callerSkills', warn: true, items: callers });
    deps.push({ key: 'nabyStopsSubagent', warn: false, items: [] });
  } else {
    const p = findParticipant(map, id)!;
    if (p.pinned) deps.push({ key: 'autoJoinStops', warn: true, items: [] });
    if (p.activeSessions > 0) deps.push({ key: 'leavesConversations', warn: true, items: [], count: p.activeSessions });
    const conns = [...p.mcpServers, ...p.skills];
    if (conns.length) deps.push({ key: 'connectionsGo', warn: false, items: conns });
  }
  return deps;
}

/** What disconnecting one link leaves behind. */
export function disconnectImpact(map: HarnessMap, participantId: string, kind: 'mcp' | 'skill', name: string): Dependency[] {
  const p = map.participants.find((x) => x.id === participantId);
  if (!p) return [];
  const deps: Dependency[] = [];
  const mcpLeft = p.mcpServers.filter((x) => !(kind === 'mcp' && x === name));
  const skillsLeft = p.skills.filter((x) => !(kind === 'skill' && x === name));
  if (kind === 'mcp') {
    const needing = map.skills.filter((s) => p.skills.includes(s.name) && s.uses.mcp.includes(name)).map((s) => s.name);
    if (needing.length) deps.push({ key: 'ownSkillsNeedMcp', warn: true, items: [...new Set(needing)] });
  }
  if (!mcpLeft.length && !skillsLeft.length) deps.push({ key: 'nothingLeft', warn: true, items: [] });
  return deps;
}
