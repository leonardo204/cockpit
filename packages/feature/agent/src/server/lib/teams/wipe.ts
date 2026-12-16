// packages/feature/agent/src/server/lib/teams/wipe.ts
//
// "Sign out and delete Teams data" (specs/teams-graph.md §3.3, §10): what naby
// keeps because of Teams, counted first so the screen can say what will go,
// then removed. The token cache itself is the sign-out's job (auth.ts).
//
// Kept on purpose: the Teams project and its sessions. They are conversations
// the user had with naby, and deleting conversations is the sidebar's job.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { TEAMS_CLIENT_ID_KEY, TEAMS_TENANT_ID_KEY } from './config';
import { deleteTeamsDb, teamsDb, teamsDbExists } from './db';

/** Every `teams.*` setting this module clears. The app ids are NOT in here: they
 *  say which organization's app to use, not anything learned from Teams. */
export function teamsDataSettingKeys(all: readonly string[]): string[] {
  return all.filter((k) => k.startsWith('teams.') && k !== TEAMS_CLIENT_ID_KEY && k !== TEAMS_TENANT_ID_KEY);
}

export interface TeamsWipePreview {
  todos: number;
  watchedChats: number;
  storedMessages: number;
}

type WipeStore = Pick<Store, 'listTodos' | 'deleteTodo' | 'getSetting' | 'setSetting'> & {
  listSettingKeys?: (prefix: string) => string[];
  countTeamsMessages?: () => number;
  deleteTeamsData?: () => void;
};

const KNOWN_KEYS = [
  'teams.watchedChats',
  'teams.notifiedIds',
  'teams.notify.enabled',
  'teams.notify.intervalMin',
  'teams.notify.delayMin',
  'teams.notify.oneOnOne',
  'teams.notify.mentions',
  'teams.notify.watched',
  'teams.briefingSessionId',
  'teams.briefing.scheduledTaskId',
  'teams.chatSessions',
  'teams.channelSeen',
  'teams.retentionDays',
];

function teamsTodos(store: WipeStore) {
  return store.listTodos({ status: 'all', limit: 100_000 }).filter((t) => t.sourceKind === 'teams');
}

export function previewTeamsWipe(store: WipeStore): TeamsWipePreview {
  let watchedChats = 0;
  try {
    const v = JSON.parse(store.getSetting('teams.watchedChats') ?? '[]') as unknown;
    watchedChats = Array.isArray(v) ? v.length : 0;
  } catch {
    watchedChats = 0;
  }
  let storedMessages = 0;
  try {
    storedMessages = teamsDbExists() ? teamsDb().countMessages() : 0;
  } catch {
    storedMessages = 0;
  }
  return { todos: teamsTodos(store).length, watchedChats, storedMessages };
}

export function wipeTeamsData(store: WipeStore): TeamsWipePreview {
  const before = previewTeamsWipe(store);
  for (const t of teamsTodos(store)) store.deleteTodo(t.id);
  const keys = new Set([...KNOWN_KEYS, ...teamsDataSettingKeys(store.listSettingKeys?.('teams.') ?? [])]);
  // The store has no delete for settings; empty reads back as "not set".
  for (const k of keys) if (store.getSetting(k) !== undefined) store.setSetting(k, '');
  // The stored messages, chunks and room notes live in their own file (db.ts).
  deleteTeamsDb();
  return before;
}
