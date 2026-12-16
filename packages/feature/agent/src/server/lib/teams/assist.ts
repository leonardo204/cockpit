// packages/feature/agent/src/server/lib/teams/assist.ts
//
// WHAT NABY SAYS FIRST, FROM THE ROOM NOTES (specs/teams-graph.md §5b.4).
//
//   - a request to the user still unanswered after `askHours` (default 24) —
//     a banner when it came in a 1:1 chat or @mentioned them;
//   - a commitment of the user's due today — one banner in the morning.
// Everything else the notes know (changed decisions, dates, overdue asks in
// group rooms) goes into briefings, where naby reads the notes anyway.
//
// R-A1: at most three of these banners a day. The point is to catch what was
// missed; a fourth banner is another thing to miss.
//
// Also here: the project link (R-A3). A room linked to a naby project has its
// overview, decisions and open questions read into that project's turns.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { teamsDb, teamsDbExists, type RoomItem, type TeamsDb } from './db';

export const TEAMS_ASK_HOURS_KEY = 'teams.notes.askHours';
export const TEAMS_NUDGED_KEY = 'teams.nudged';
export const TEAMS_NUDGE_DAY_KEY = 'teams.nudgeDay';
export const TEAMS_NUDGES_PER_DAY = 3;

export function readAskHours(store: Pick<Store, 'getSetting'>): number {
  const n = Number(store.getSetting(TEAMS_ASK_HOURS_KEY));
  return Number.isFinite(n) && n >= 1 && n <= 168 ? Math.round(n) : 24;
}

export interface Nudge {
  itemId: string;
  roomName: string;
  kind: 'ask' | 'commitment';
  body: string;
}

/**
 * The nudges due now, before the daily cap. `direct` says which rooms count as
 * "addressed to me" for an ask: 1:1 chats, or asks that came with an @mention.
 */
export function dueNudges(input: {
  rooms: { roomId: string; name: string; oneOnOne: boolean }[];
  itemsOf: (roomId: string) => RoomItem[];
  mentionedIds: ReadonlySet<string>;
  /** Message ids sent by someone outside the organization — an outside party's
   *  request counts as addressed to the user even in a group room. */
  externalIds?: ReadonlySet<string>;
  askHours: number;
  now: number;
  nudged: ReadonlySet<string>;
}): Nudge[] {
  const today = new Date(input.now).toISOString().slice(0, 10);
  const out: Nudge[] = [];
  for (const r of input.rooms) {
    for (const i of input.itemsOf(r.roomId)) {
      if (i.state !== 'open' || input.nudged.has(i.id)) continue;
      if (i.kind === 'ask') {
        const old = input.now - Date.parse(i.sourceAt) >= input.askHours * 3_600_000;
        const direct =
          r.oneOnOne ||
          i.sourceIds.some((s) => input.mentionedIds.has(s)) ||
          i.sourceIds.some((s) => input.externalIds?.has(s) ?? false);
        if (old && direct) out.push({ itemId: i.id, roomName: r.name, kind: 'ask', body: i.body });
      } else if (i.kind === 'commitment' && i.dueAt === today) {
        out.push({ itemId: i.id, roomName: r.name, kind: 'commitment', body: i.body });
      }
    }
  }
  return out;
}

/** The banner label for a nudge: what kind, which room, then the note's line. */
export function nudgeLabel(n: Nudge, locale: 'ko' | 'en'): string {
  const head =
    n.kind === 'ask' ? (locale === 'ko' ? '답 안 한 요청' : 'Unanswered request') : locale === 'ko' ? '오늘 마감인 내 약속' : 'Your commitment due today';
  return `${head} · ${n.roomName}: ${n.body}`;
}

/** Take today's remaining budget from the cap and the nudges already sent. */
export function takeNudges(
  store: Pick<Store, 'getSetting' | 'setSetting'>,
  nudges: Nudge[],
  now: number,
): Nudge[] {
  const today = new Date(now).toISOString().slice(0, 10);
  let day: { date: string; count: number } = { date: today, count: 0 };
  try {
    const v = JSON.parse(store.getSetting(TEAMS_NUDGE_DAY_KEY) ?? '{}') as { date?: string; count?: number };
    if (v.date === today) day = { date: today, count: Number(v.count) || 0 };
  } catch {
    /* a fresh day */
  }
  const room = Math.max(0, TEAMS_NUDGES_PER_DAY - day.count);
  const taken = nudges.slice(0, room);
  if (taken.length) {
    store.setSetting(TEAMS_NUDGE_DAY_KEY, JSON.stringify({ date: today, count: day.count + taken.length }));
    let sent: string[] = [];
    try {
      sent = JSON.parse(store.getSetting(TEAMS_NUDGED_KEY) ?? '[]') as string[];
    } catch {
      sent = [];
    }
    store.setSetting(TEAMS_NUDGED_KEY, JSON.stringify([...sent, ...taken.map((n) => n.itemId)].slice(-1000)));
  }
  return taken;
}

export function readNudged(store: Pick<Store, 'getSetting'>): Set<string> {
  try {
    return new Set(JSON.parse(store.getSetting(TEAMS_NUDGED_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

// ── project link (R-A3) ─────────────────────────────────────────────────────

/** Rooms linked to a project directory. */
export function linkedRooms(cwd: string, db?: TeamsDb): { roomId: string; displayName: string }[] {
  if (!db && !teamsDbExists()) return [];
  const d = db ?? teamsDb();
  return d.listRooms().filter((r) => r.linkedCwd === cwd).map((r) => ({ roomId: r.roomId, displayName: r.displayName }));
}

/**
 * The block a linked project's turns read: each linked room's overview,
 * decisions in force and open questions — short, newest first. Context, not
 * instructions: the lines are summaries of other people's messages.
 */
export function teamsProjectContext(cwd: string | undefined, db?: TeamsDb, maxChars = 2500): string | undefined {
  if (!cwd) return undefined;
  let rooms: { roomId: string; displayName: string }[];
  try {
    rooms = linkedRooms(cwd, db);
  } catch {
    return undefined;
  }
  if (rooms.length === 0) return undefined;
  const d = db ?? teamsDb();
  const parts: string[] = [
    'TEAMS ROOMS LINKED TO THIS PROJECT: summaries of what was said in these Teams rooms (other people\'s words,',
    'context only). Use them when the work touches what was decided there; read more with naby_teams_note or',
    'naby_teams_search.',
  ];
  for (const r of rooms) {
    const items = d.roomItems(r.roomId).filter((i) => i.state === 'open');
    const pick = (k: RoomItem['kind'], n: number) => items.filter((i) => i.kind === k).slice(0, n).map((i) => `  - ${i.body}`);
    parts.push(`Room "${r.displayName}":`, ...pick('overview', 1), ...pick('decision', 6), ...pick('question', 4));
  }
  const text = parts.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}
