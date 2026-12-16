// packages/feature/agent/src/server/lib/teams/channels.ts
//
// Teams channels (specs/teams-graph.md §9). Admin consent for
// ChannelMessage.Read.All was granted on 2026-12-16, so channels are read like
// chats: watched ones freely, any other after the user agrees.
//
// A watched channel lives in the same watch list as chats, under the id
// `channel:<teamId>/<channelId>` — one list, one star, one limit.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { graphDepsFor, messageLine, myTeamsId } from './chats';
import { listChannelMessages, listChannels, listJoinedTeams, type GraphDeps } from './graph';
import { readWatchedChats } from './watch';

export interface ChannelSummary {
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  /** The watch-list id: `channel:<teamId>/<channelId>`. */
  watchId: string;
  watched: boolean;
  webUrl?: string;
}

export function channelWatchId(teamId: string, channelId: string): string {
  return `channel:${teamId}/${channelId}`;
}

export function parseChannelWatchId(id: string): { teamId: string; channelId: string } | undefined {
  const m = /^channel:([^/]+)\/(.+)$/.exec(id);
  return m ? { teamId: m[1]!, channelId: m[2]! } : undefined;
}

type Cache = { at: number; list: ChannelSummary[] };
const g = globalThis as typeof globalThis & { __nabyTeamsChannelCache?: Cache };
const CHANNEL_TTL_MS = 10 * 60_000;

export function resetTeamsChannelCacheForTests(): void {
  g.__nabyTeamsChannelCache = undefined;
}

/** Every channel of every team the user belongs to, cached ten minutes. */
export async function allChannels(store: Pick<Store, 'getSetting'>, deps: GraphDeps = graphDepsFor(store)): Promise<ChannelSummary[]> {
  const watched = new Set(readWatchedChats(store).map((w) => w.id));
  const cached = g.__nabyTeamsChannelCache;
  let list: ChannelSummary[];
  if (cached && Date.now() - cached.at < CHANNEL_TTL_MS) list = cached.list;
  else {
    list = [];
    for (const team of await listJoinedTeams(deps)) {
      for (const ch of await listChannels(deps, team.id)) {
        list.push({
          teamId: team.id,
          teamName: team.displayName ?? '(team)',
          channelId: ch.id,
          channelName: ch.displayName ?? '(channel)',
          watchId: channelWatchId(team.id, ch.id),
          watched: false,
          ...(ch.webUrl ? { webUrl: ch.webUrl } : {}),
        });
      }
    }
    g.__nabyTeamsChannelCache = { at: Date.now(), list };
  }
  return list.map((c) => ({ ...c, watched: watched.has(c.watchId) }));
}

/** "Team / Channel", the name naby and the panel use. */
export function channelLabel(c: Pick<ChannelSummary, 'teamName' | 'channelName'>): string {
  return `${c.teamName} / ${c.channelName}`;
}

/** Find a channel by watch id, "Team / Channel", or a unique partial name. */
export function resolveChannel(list: ChannelSummary[], query: string): { channel?: ChannelSummary; candidates: ChannelSummary[] } {
  const q = query.trim();
  const byId = list.find((c) => c.watchId === q || c.channelId === q);
  if (byId) return { channel: byId, candidates: [] };
  const lower = q.toLowerCase();
  const exact = list.filter((c) => channelLabel(c).toLowerCase() === lower);
  if (exact.length === 1) return { channel: exact[0], candidates: [] };
  const partial = list.filter((c) => channelLabel(c).toLowerCase().includes(lower));
  if (partial.length === 1) return { channel: partial[0], candidates: [] };
  return { candidates: (exact.length ? exact : partial).slice(0, 8) };
}

/** A channel's recent threads as a transcript: each post, then its replies indented. */
export async function channelTranscript(
  store: Pick<Store, 'getSetting'>,
  ch: ChannelSummary,
  opts: { sinceIso: string; max: number },
  deps: GraphDeps = graphDepsFor(store),
): Promise<{ lines: string[]; threads: number }> {
  const myId = await myTeamsId(deps);
  const threads = await listChannelMessages(deps, ch.teamId, ch.channelId, { sinceIso: opts.sinceIso, max: opts.max });
  const lines: string[] = [];
  for (const { post, replies } of [...threads].reverse()) {
    lines.push(messageLine(post, myId));
    for (const r of [...replies].reverse()) lines.push(`    ↳ ${messageLine(r, myId)}`);
  }
  return { lines, threads: threads.length };
}
