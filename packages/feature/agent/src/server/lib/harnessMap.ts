/**
 * THE HARNESS MAP (specs/harness-map.md): participants, MCP servers, skills and
 * subagents on this PC, and how they connect, in one read.
 *
 *   participant → MCP / skill   SET by the user (`profile.mcpServers`,
 *                               `profile.skills`); the map edits these.
 *   skill → MCP / subagent      DEFINED by the skill's text; read-only here and
 *                               FOUND by scanning that text (`skillUses`), so
 *                               it can miss a use or see one that is not there.
 *
 * naby itself uses every item that is on, so it is not a node.
 */
import {
  ORG_HARNESS_SCOPE_KEY,
  DEFAULT_USER_ID,
  isMcpEntryActive,
  type Agent,
  type HarnessItem,
  type McpEntry,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { readPinnedParticipants } from './participants';
import { SYSTEM_MCP_PRESET_NAMES } from './systemMcp';
import { ASIDE_COMMAND_KEY, ASIDE_NAME, readAsideState, setAsideEnabled } from './asideExec';

export type MapParticipant = {
  id: string;
  name: string;
  displayName: string;
  /** What it is for, as its author wrote it (often long; the map shows the first sentence). */
  description?: string;
  pinned: boolean;
  /** Who runs its turns when not naby's engine (`agy`). */
  runner?: string;
  mcpServers: string[];
  skills: string[];
  /** Conversations it is active in. */
  activeSessions: number;
};

export type MapMcp = {
  name: string;
  where: 'local' | 'remote';
  /** on = loaded for naby and its participants. */
  enabled: boolean;
  /** An agent proposal still waiting for the user's approval. */
  proposed: boolean;
  /** One of the built-in presets (Skill Hub, Atlassian, CIC …). */
  preset: boolean;
  /** Signs in through the browser; deleting it forgets the sign-in. */
  oauth: boolean;
  /** How naby reaches it: an MCP server, or the Aside CLI run per call (`exec`). */
  via: 'mcp' | 'exec';
};

export type MapHarnessItem = {
  id: string;
  name: string;
  scope: 'org' | 'user' | 'project';
  enabled: boolean;
  description?: string;
};

export type MapSkill = MapHarnessItem & {
  /** What the skill's text names. Found by a scan — see `skillUses`. */
  uses: { mcp: string[]; subagents: string[] };
};

export type HarnessMap = {
  participants: MapParticipant[];
  mcp: MapMcp[];
  skills: MapSkill[];
  subagents: MapHarnessItem[];
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * What a skill's text uses, by name. MCP: a tool name (`mcp__atlassian__x`,
 * `atlassian__x`), the name in backticks, or "<name> MCP". Subagents: a
 * hyphenated name anywhere (`research-scoper`), any name in backticks, after
 * `@`, or as `subagent_type: "<name>"` — a bare common word ("explorer") is not
 * enough. Pure.
 */
export function skillUses(text: string, mcpNames: readonly string[], subagentNames: readonly string[]): MapSkill['uses'] {
  const mcp = mcpNames.filter((n) => {
    const e = escapeRe(n);
    return new RegExp(`(?:mcp__${e}__|\\b${e}__\\w|\`${e}\`|\\b${e} MCP\\b)`, 'i').test(text);
  });
  const subagents = subagentNames.filter((n) => {
    const e = escapeRe(n);
    if (n.includes('-') && new RegExp(`(?<![\\w-])${e}(?![\\w-])`).test(text)) return true;
    return new RegExp(`(?:\`${e}\`|@${e}\\b|subagent_type["']?\\s*[:=]\\s*["']${e}["'])`).test(text);
  });
  return { mcp, subagents };
}

function itemView(row: HarnessItem): MapHarnessItem {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    enabled: row.status === 'enabled',
    ...(row.description ? { description: row.description } : {}),
  };
}

function profileOf(agent: Agent): { mcpServers: string[]; skills: string[]; displayName?: string; runner?: string } {
  const p = (agent.profile ?? {}) as { mcpServers?: unknown; skills?: unknown; displayName?: unknown; runner?: { kind?: unknown } };
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    mcpServers: names(p.mcpServers),
    skills: names(p.skills),
    ...(typeof p.displayName === 'string' && p.displayName ? { displayName: p.displayName } : {}),
    ...(p.runner && typeof p.runner.kind === 'string' ? { runner: p.runner.kind } : {}),
  };
}

export type HarnessMapStore = Pick<
  Store,
  'listAgents' | 'listSessions' | 'listSessionParticipants' | 'listMcpEntries' | 'listHarness' | 'getSetting' | 'setSetting' | 'removeMcpEntry'
>;

/** The whole map. `cwd` = the open project, for its project-scope items. */
export function buildHarnessMap(store: HarnessMapStore, cwd?: string): HarnessMap {
  const pinned = new Set(readPinnedParticipants(store));
  const counts = new Map<string, number>();
  for (const s of store.listSessions()) {
    for (const row of store.listSessionParticipants(s.sessionId)) {
      if (row.status === 'active') counts.set(row.agentId, (counts.get(row.agentId) ?? 0) + 1);
    }
  }
  const participants = store
    .listAgents()
    .filter((a) => a.kind === 'participant')
    .map((a): MapParticipant => {
      const p = profileOf(a);
      return {
        id: a.id,
        name: a.name,
        displayName: p.displayName ?? a.name,
        ...(a.description ? { description: a.description } : {}),
        pinned: pinned.has(a.id),
        ...(p.runner ? { runner: p.runner } : {}),
        mcpServers: p.mcpServers,
        skills: p.skills,
        activeSessions: counts.get(a.id) ?? 0,
      };
    });

  // Read first: it moves an old `aside mcp` row into its settings.
  const aside = readAsideState(store);
  const mcp = store.listMcpEntries().map(
    (e: McpEntry): MapMcp => ({
      name: e.name,
      where: e.transport === 'stdio' ? 'local' : 'remote',
      enabled: isMcpEntryActive(e),
      proposed: e.status === 'proposed',
      preset: SYSTEM_MCP_PRESET_NAMES.includes(e.name),
      oauth: e.transport !== 'stdio' && e.auth === 'oauth',
      via: 'mcp',
    }),
  );
  if ((aside.enabled || aside.command) && !mcp.some((m) => m.name === ASIDE_NAME)) {
    mcp.push({ name: ASIDE_NAME, where: 'local', enabled: aside.enabled, proposed: false, preset: true, oauth: false, via: 'exec' });
  }

  const rows = (kind: 'skill' | 'subagent'): HarnessItem[] => [
    ...store.listHarness('org', ORG_HARNESS_SCOPE_KEY, { kind }),
    ...store.listHarness('user', DEFAULT_USER_ID, { kind }),
    ...(cwd ? store.listHarness('project', cwd, { kind }) : []),
  ].filter((r) => r.status !== 'removed');

  const subagentRows = rows('subagent');
  const subagents = subagentRows.map(itemView);
  const mcpNames = mcp.map((m) => m.name);
  const subagentNames = [...new Set(subagents.map((s) => s.name))];
  const skills = rows('skill').map((row): MapSkill => {
    const text = [row.skill?.instructions ?? '', ...(row.skill?.triggers ?? []), ...(row.skill?.toolRefs ?? [])].join('\n');
    return { ...itemView(row), uses: skillUses(text, mcpNames, subagentNames) };
  });

  return { participants, mcp, skills, subagents };
}

/**
 * Add or remove ONE MCP server or skill on a participant (the map's ＋ and ✕).
 * Only the named list changes; the rest of the profile is written back as read.
 */
export function setParticipantConnection(
  store: Pick<Store, 'getAgent' | 'putAgent' | 'listMcpEntries' | 'listHarness' | 'getSetting'>,
  input: { id: unknown; kind: unknown; name: unknown; connected: unknown },
  cwd?: string,
): { ok: true } | { ok: false; error: string } {
  if (typeof input.id !== 'string' || !input.id) return { ok: false, error: 'id is required' };
  if (input.kind !== 'mcp' && input.kind !== 'skill') return { ok: false, error: "kind must be 'mcp' or 'skill'" };
  if (typeof input.name !== 'string' || !input.name) return { ok: false, error: 'name is required' };
  if (typeof input.connected !== 'boolean') return { ok: false, error: 'connected must be a boolean' };
  const agent = store.getAgent(input.id);
  if (!agent || agent.kind !== 'participant') return { ok: false, error: 'no participant with that id' };
  const name = input.name;
  if (input.connected) {
    const exists =
      input.kind === 'mcp'
        ? store.listMcpEntries().some((e) => e.name === name) || (name === ASIDE_NAME && store.getSetting(ASIDE_COMMAND_KEY) !== undefined)
        : [
            ...store.listHarness('org', ORG_HARNESS_SCOPE_KEY, { kind: 'skill' }),
            ...store.listHarness('user', DEFAULT_USER_ID, { kind: 'skill' }),
            ...(cwd ? store.listHarness('project', cwd, { kind: 'skill' }) : []),
          ].some((r) => r.name === name && r.status !== 'removed');
    if (!exists) return { ok: false, error: `no ${input.kind === 'mcp' ? 'MCP server' : 'skill'} named ${name}` };
  }
  const profile = { ...((agent.profile ?? {}) as Record<string, unknown>) };
  const field = input.kind === 'mcp' ? 'mcpServers' : 'skills';
  const list = Array.isArray(profile[field]) ? (profile[field] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  profile[field] = input.connected ? (list.includes(name) ? list : [...list, name]) : list.filter((x) => x !== name);
  const { id, createdAt: _c, updatedAt: _u, ...rest } = agent;
  store.putAgent({ ...rest, id, profile: profile as Agent['profile'] });
  return { ok: true };
}

/**
 * Turn an MCP server on or off (status `enabled` / `disabled`). The stored row
 * is rewritten with only its status changed, so the secrets the browser never
 * sees (headers, env) are kept. An agent proposal is approved elsewhere.
 */
export function setMcpEnabled(
  store: Pick<Store, 'listMcpEntries' | 'upsertMcpEntry' | 'getSetting' | 'setSetting'>,
  input: { name: unknown; enabled: unknown },
): { ok: true } | { ok: false; error: string } {
  if (typeof input.name !== 'string' || !input.name) return { ok: false, error: 'name is required' };
  if (typeof input.enabled !== 'boolean') return { ok: false, error: 'enabled must be a boolean' };
  // Aside is a setting, not a row (lib/asideExec.ts).
  if (input.name === ASIDE_NAME && !store.listMcpEntries().some((e) => e.name === ASIDE_NAME)) {
    if (!store.getSetting(ASIDE_COMMAND_KEY)) return { ok: false, error: 'Aside is not connected; connect it in Settings first' };
    setAsideEnabled(store, input.enabled);
    return { ok: true };
  }
  const row = store.listMcpEntries().find((e) => e.name === input.name);
  if (!row) return { ok: false, error: `no MCP server named ${input.name}` };
  if (row.status === 'proposed') return { ok: false, error: 'approve this server first' };
  store.upsertMcpEntry({ ...row, status: input.enabled ? 'enabled' : 'disabled' });
  return { ok: true };
}
