// packages/feature/agent/src/server/lib/teams/briefing.ts
//
// THE TEAMS PROJECT AND ITS BRIEFING SESSION (specs/teams-graph.md §5a.1).
//
// One project (`<naby home>/teams`, titled "Teams") and one pinned session in
// it. The sidebar's Teams buttons — summarize, draft a reply, file todos, catch
// up — start their turns here, so Teams work has one home and never lands in
// whatever project happens to be open.
//
// Created on the first explicit Teams action, and recreated by one: if the user
// deleted the project, a later click on "summarize" is the user asking again.

import { announceProjectsChanged } from '../projectsChanged';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { nabyHomeDir } from '../../../../../../../../dist/naby-runtime.mjs';
import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';

export const TEAMS_BRIEFING_SESSION_KEY = 'teams.briefingSessionId';
export const TEAMS_PROJECT_TITLE = 'Teams';
export const TEAMS_BRIEFING_TITLE = 'Teams 브리핑';

export function teamsProjectCwd(home: string = nabyHomeDir()): string {
  return join(home, 'teams');
}

export type BriefingStore = Pick<
  Store,
  'getSetting' | 'setSetting' | 'getSession' | 'createSession' | 'setSessionPinned' | 'setSessionNoLearn' | 'upsertProject' | 'listProjects'
>;

/** The briefing session, creating the project and session when missing. */
export function ensureTeamsBriefingSession(
  store: BriefingStore,
  opts: { home?: string; announce?: (cwd: string) => void } = {},
): { sessionId: string; cwd: string; created: boolean } {
  const cwd = teamsProjectCwd(opts.home);
  mkdirSync(join(cwd, 'briefings'), { recursive: true });
  if (!store.listProjects().some((p) => p.cwd === cwd)) {
    store.upsertProject(cwd, { title: TEAMS_PROJECT_TITLE });
    announceProjectsChanged();
  }
  const existing = store.getSetting(TEAMS_BRIEFING_SESSION_KEY);
  if (existing) {
    const s = store.getSession(existing);
    if (s && s.cwd === cwd) return { sessionId: existing, cwd, created: false };
  }
  const session = store.createSession('', TEAMS_BRIEFING_TITLE, cwd);
  store.setSessionPinned(session.sessionId, true);
  // §5a.1 R-S5: what is said here is mostly other people's words — not
  // material for learning who the user is.
  store.setSessionNoLearn(session.sessionId, true);
  store.setSetting(TEAMS_BRIEFING_SESSION_KEY, session.sessionId);
  try {
    opts.announce?.(cwd);
  } catch {
    /* the sidebar catches up on its next refetch */
  }
  return { sessionId: session.sessionId, cwd, created: true };
}

export type TeamsAskKind = 'summary' | 'reply' | 'todos' | 'catchup' | 'search' | 'note';

/**
 * The words a sidebar button sends, as if the user typed them — they show in
 * the session as the user's message, so they are written the way a person
 * would ask. The chat is named AND identified, so naby never has to guess.
 */
export function teamsAskPrompt(
  kind: TeamsAskKind,
  chat: { id: string; name: string } | undefined,
  language: 'ko' | 'en',
  query?: string,
): string {
  if (kind === 'search') {
    const q = (query ?? '').trim();
    return language === 'ko'
      ? `Teams 대화에서 "${q}"를 찾아서 관련 내용을 정리해 줘. 근거 메시지 링크도 붙여서.`
      : `Search my Teams conversations for "${q}" and sum up what was said, with links to the messages.`;
  }
  if (kind === 'note') {
    return language === 'ko'
      ? `${chat ? `'${chat.name}' 대화방(id ${chat.id})` : '지켜보는 대화방'}의 방 노트를 보여 주고, 내가 놓치고 있는 것(답 안 한 요청, 다가오는 약속, 바뀐 결정)을 먼저 알려 줘.`
      : `Show me the room note for ${chat ? `the "${chat.name}" chat (id ${chat.id})` : 'my watched rooms'} and tell me first what I am missing: unanswered requests, commitments coming due, changed decisions.`;
  }
  const ref = chat ? (language === 'ko' ? `'${chat.name}' 대화방(id ${chat.id})` : `the "${chat.name}" chat (id ${chat.id})`) : '';
  if (language === 'ko') {
    switch (kind) {
      case 'summary':
        return `${ref}의 방 노트를 먼저 보고, 안 읽은 메시지와 최근 대화를 요약해 줘. 나에게 온 요청, 정해진 것, 답해야 할 것을 나눠서. 내가 놓친 게 있으면 먼저 알려 줘.`;
      case 'reply':
        return `${ref}에 보낼 답장 초안을 써 줘. 방 노트의 결정·약속과 최근 대화를 보고 내가 답해야 할 것에 맞춰서. 노트와 어긋나는 게 있으면 짚어 주고, 보내지는 말고 초안만.`;
      case 'todos':
        return `${ref}의 최근 대화에서 내가 해야 할 일을 찾아 할 일 목록에 넣어 줘. 이미 있는 건 빼고.`;
      case 'catchup':
        return '지켜보는 Teams 대화방들을 한꺼번에 훑어서, 나에게 온 요청과 놓치면 안 되는 것부터 알려 줘. 여러 방에 걸친 같은 일은 하나로 묶어서, 어느 방에서 무슨 얘기가 나왔는지 함께 정리해 줘.';
    }
  }
  switch (kind) {
    case 'summary':
      return `Read the room note first, then summarize the unread messages and recent conversation in ${ref}: requests to me, decisions, and what I need to answer — and tell me first anything I am missing.`;
    case 'reply':
      return `Draft a reply for ${ref}, using the room note's decisions and commitments and the recent conversation. Point out anything that conflicts with the note. Do not send it — just the draft.`;
    case 'todos':
      return `Find what I need to do in the recent conversation in ${ref} and add it to my todo list, skipping what is already there.`;
    case 'catchup':
      return 'Go through my watched Teams rooms together and tell me first about requests to me and anything I must not miss. Where one matter runs across several rooms, merge it into one item and say what was said in which room.';
  }
}

/** The tag a double-clicked chat puts into the briefing composer. Exact chat
 *  name, so naby's tools resolve it without guessing. */
export function teamsChatTag(name: string): string {
  return `[Teams · ${name.replace(/[\[\]\n\r]/g, ' ').trim()}]`;
}

/**
 * The briefing draft after a double-click on `name`: the tag appended to what is
 * already there (never replacing what the user typed), and not added twice.
 */
export function draftWithChatTag(existing: string | undefined, name: string): string {
  const tag = teamsChatTag(name);
  const text = (existing ?? '').replace(/\s+$/, '');
  if (text.includes(tag)) return existing ?? '';
  return text ? `${text} ${tag} ` : `${tag} `;
}

/**
 * Who wrote the draft, as far as the draft sync is concerned. Deliberately NOT
 * the desktop's own key (`app`): a composer ignores pushes from its own screen,
 * and the briefing session may already be the one on screen — so the server's
 * write is announced as coming from elsewhere, and an untouched composer takes
 * it. A well-formed browser-style key, so draftScreenOf keeps it.
 */
export const TEAMS_PANEL_SCREEN = 'browser:naby-teams-panel';

// ── a session for one chat (§5a.3 R-S10) ────────────────────────────────────

export const TEAMS_CHAT_SESSIONS_KEY = 'teams.chatSessions';

type ChatSessionMap = Record<string, { sessionId: string; name: string }>;

function readChatSessions(store: Pick<Store, 'getSetting'>): ChatSessionMap {
  try {
    const v = JSON.parse(store.getSetting(TEAMS_CHAT_SESSIONS_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as ChatSessionMap) : {};
  } catch {
    return {};
  }
}

/** The chat a session is dedicated to, if it is one of these sessions. */
export function teamsChatForSession(store: Pick<Store, 'getSetting'>, sessionId: string): { chatId: string; name: string } | undefined {
  for (const [chatId, v] of Object.entries(readChatSessions(store))) {
    if (v.sessionId === sessionId) return { chatId, name: v.name };
  }
  return undefined;
}

/**
 * Open (creating when missing) the session dedicated to one chat: in the Teams
 * project, titled with the chat's name, out of learning like the briefing
 * session. For a room whose context the user wants to keep in one conversation.
 */
export function ensureTeamsChatSession(
  store: BriefingStore,
  chat: { id: string; name: string },
  opts: { home?: string; announce?: (cwd: string) => void } = {},
): { sessionId: string; cwd: string; created: boolean } {
  const cwd = teamsProjectCwd(opts.home);
  mkdirSync(join(cwd, 'briefings'), { recursive: true });
  if (!store.listProjects().some((p) => p.cwd === cwd)) {
    store.upsertProject(cwd, { title: TEAMS_PROJECT_TITLE });
    announceProjectsChanged();
  }
  const map = readChatSessions(store);
  const known = map[chat.id];
  if (known) {
    const s = store.getSession(known.sessionId);
    if (s && s.cwd === cwd) return { sessionId: known.sessionId, cwd, created: false };
  }
  const title = `Teams · ${chat.name}`.slice(0, 120);
  const session = store.createSession('', title, cwd);
  store.setSessionNoLearn(session.sessionId, true);
  map[chat.id] = { sessionId: session.sessionId, name: chat.name };
  store.setSetting(TEAMS_CHAT_SESSIONS_KEY, JSON.stringify(map));
  try {
    opts.announce?.(cwd);
  } catch {
    /* the sidebar catches up on its next refetch */
  }
  return { sessionId: session.sessionId, cwd, created: true };
}

/**
 * What naby is told on every turn of a chat-dedicated session: which chat this
 * conversation is about, so "summarize what's new" needs no chat name. Context,
 * not policy — placed beside the handoff block.
 */
export function teamsChatSessionInstruction(store: Pick<Store, 'getSetting'>, sessionId: string): string | undefined {
  const chat = teamsChatForSession(store, sessionId);
  if (!chat) return undefined;
  return [
    'TEAMS CHAT SESSION: this conversation is dedicated to one Microsoft Teams chat.',
    `Chat: "${chat.name}" (id ${chat.chatId}). When the user says "the chat", "this room", "what's new" or asks to`,
    'summarize, reply or file todos without naming a chat, they mean this one — read it with naby_teams_read_chat',
    'using that id. Sending still goes through naby_teams_send and the user\'s approval.',
  ].join('\n');
}

// ── the morning briefing (§5.4) ─────────────────────────────────────────────

export const TEAMS_BRIEFING_TASK_KEY = 'teams.briefing.scheduledTaskId';

export interface BriefingSchedule {
  enabled: boolean;
  /** "HH:MM", local time. */
  time: string;
  weekdaysOnly: boolean;
}

export function briefingCron(s: Pick<BriefingSchedule, 'time' | 'weekdaysOnly'>): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.time.trim());
  const hour = m ? Math.min(23, Number(m[1])) : 9;
  const minute = m ? Math.min(59, Number(m[2])) : 0;
  return `${minute} ${hour} * * ${s.weekdaysOnly ? '1-5' : '*'}`;
}

export function parseBriefingCron(cron: string | undefined): Pick<BriefingSchedule, 'time' | 'weekdaysOnly'> | undefined {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(cron ?? '');
  if (!m) return undefined;
  return { time: `${m[2]!.padStart(2, '0')}:${m[1]!.padStart(2, '0')}`, weekdaysOnly: m[3] === '1-5' };
}

/** The briefing turn's words (the user's language). It also files the result. */
export function briefingPrompt(language: 'ko' | 'en'): string {
  if (language === 'ko') {
    return [
      '아침 Teams 브리핑을 해 줘.',
      '1) 지켜보는 방 전체를 한 번에 훑어(지난 브리핑 이후, 없으면 지난 24시간) 나에게 온 요청·정해진 것·일정·답해야 할 것을 정리해 줘. 여러 방에 걸친 같은 일은 하나로 묶고, 한 방에서 끊긴 일이 다른 방에서 마무리됐는지 확인한 뒤에만 미해결로 적어 줘.',
      '2) 새로 생긴 내 할 일은 할 일 목록에 넣고(이미 있으면 빼고), 열린 할 일 중 마감이 지났거나 사흘 안인 것을 알려 줘.',
      '3) 결과를 briefings/오늘날짜.md 파일로도 저장해 줘.',
    ].join('\n');
  }
  return [
    'Give me the morning Teams briefing.',
    '1) Go through all my watched rooms together (since the last briefing, or 24 hours): requests to me, decisions, dates and what I need to answer. Merge one matter that runs across rooms into one item, and call something unresolved only after checking it was not settled in another room.',
    '2) Add new todos of mine to the todo list (skipping ones already there), and tell me which open todos are overdue or due within three days.',
    '3) Also save the result as briefings/<today>.md.',
  ].join('\n');
}

// ── naby's own work, for the participant router (2026-12-16) ─────────────────

/** The line the router reads about naby's Teams tools. */
export const TEAMS_HOST_ABILITY =
  'Microsoft Teams, directly through its own Teams tools (naby_teams_*): read any chat or channel, find the latest ' +
  'messages, search stored Teams conversations, read room notes, and send a message after the user approves. ' +
  'Teams requests are yours — never a browser task.';

/**
 * A request that is naby's to answer, with no routing: it carries the
 * `[Teams · room]` tag a double-click puts in the composer, or it is made in
 * the Teams briefing session or a chat's own session.
 */
export function isTeamsRequest(store: Pick<Store, 'getSetting'>, sessionId: string, text: string): boolean {
  if (/\[Teams · [^\]]+\]/.test(text)) return true;
  if (store.getSetting(TEAMS_BRIEFING_SESSION_KEY) === sessionId) return true;
  return teamsChatForSession(store, sessionId) !== undefined;
}
