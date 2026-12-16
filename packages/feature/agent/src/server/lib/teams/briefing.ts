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

export type TeamsAskKind = 'summary' | 'reply' | 'todos' | 'catchup';

/**
 * The words a sidebar button sends, as if the user typed them — they show in
 * the session as the user's message, so they are written the way a person
 * would ask. The chat is named AND identified, so naby never has to guess.
 */
export function teamsAskPrompt(
  kind: TeamsAskKind,
  chat: { id: string; name: string } | undefined,
  language: 'ko' | 'en',
): string {
  const ref = chat ? (language === 'ko' ? `'${chat.name}' 대화방(id ${chat.id})` : `the "${chat.name}" chat (id ${chat.id})`) : '';
  if (language === 'ko') {
    switch (kind) {
      case 'summary':
        return `${ref}의 안 읽은 메시지와 최근 대화를 요약해 줘. 나에게 온 요청, 정해진 것, 답해야 할 것을 나눠서.`;
      case 'reply':
        return `${ref}에 보낼 답장 초안을 써 줘. 최근 대화를 읽고 내가 답해야 할 것에 맞춰서. 보내지는 말고 초안만.`;
      case 'todos':
        return `${ref}의 최근 대화에서 내가 해야 할 일을 찾아 할 일 목록에 넣어 줘. 이미 있는 건 빼고.`;
      case 'catchup':
        return '지켜보는 Teams 대화방들의 안 읽은 메시지를 훑어서, 나에게 온 요청과 놓치면 안 되는 것부터 알려 줘.';
    }
  }
  switch (kind) {
    case 'summary':
      return `Summarize the unread messages and recent conversation in ${ref}: requests to me, decisions, and what I need to answer.`;
    case 'reply':
      return `Draft a reply for ${ref}, based on the recent conversation and what I need to answer. Do not send it — just the draft.`;
    case 'todos':
      return `Find what I need to do in the recent conversation in ${ref} and add it to my todo list, skipping what is already there.`;
    case 'catchup':
      return 'Go through the unread messages in my watched Teams chats and tell me first about requests to me and anything I must not miss.';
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
