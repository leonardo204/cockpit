// packages/feature/agent/src/server/lib/todoDetail.ts
//
// WHAT A TODO IS ABOUT, WHEN YOU OPEN IT (2026-12-16 user request).
//
// A line like "12-15 김OO: 라이브러리 보안 이슈 직접 챙기기로" is a reminder, not an
// explanation. Opened, a todo shows its note, where it came from and — for one
// filed from Teams — the message it came from with a few lines either side, so
// the moment it was asked or promised can be read again. Plus its history:
// who added it, what changed, when it was finished.
//
// The message comes from the stored room (teams.db) when the room is watched;
// otherwise, for a chat, the one message is fetched from Graph. A message that
// is gone says so and still offers the Teams link.

import type { Store, Todo, TodoEvent } from '../../../../../../../dist/naby-runtime.mjs';
import { teamsDb, teamsDbExists, type StoredMessage } from './teams/db';
import { readWatchedChats } from './teams/watch';

export interface TodoSourceLine {
  sender: string;
  at: string;
  text: string;
  /** The message the todo was filed from. */
  source: boolean;
  me: boolean;
}

export interface TodoSourceView {
  kind: 'teams';
  roomName?: string;
  webUrl?: string;
  lines: TodoSourceLine[];
  /** Why no lines: the room is not stored here, or the message is gone. */
  missing?: 'not-stored' | 'not-found';
}

export interface TodoDetail {
  todo: Todo;
  events: TodoEvent[];
  source?: TodoSourceView;
}

/** Split a Teams source ref (`<roomId>/<messageId>`); room ids can hold `/`. */
export function splitTeamsRef(ref: string): { roomId: string; messageId: string } | undefined {
  const i = ref.lastIndexOf('/');
  if (i <= 0 || i === ref.length - 1) return undefined;
  return { roomId: ref.slice(0, i), messageId: ref.slice(i + 1) };
}

/** Lines either side of the source message. */
export const TODO_CONTEXT_LINES = 3;

function toLine(m: StoredMessage, sourceId: string, myName?: string): TodoSourceLine {
  return {
    sender: m.senderName ?? '?',
    at: m.createdAt,
    text: m.text,
    source: m.messageId === sourceId,
    me: !!myName && m.senderName === myName,
  };
}

export function todoSource(store: Pick<Store, 'getSetting'>, todo: Todo): TodoSourceView | undefined {
  if (todo.sourceKind !== 'teams' || !todo.sourceRef) return undefined;
  const ref = splitTeamsRef(todo.sourceRef);
  if (!ref) return undefined;
  const watchedName = readWatchedChats(store).find((w) => w.id === ref.roomId)?.name;
  if (!teamsDbExists()) return { kind: 'teams', ...(watchedName ? { roomName: watchedName } : {}), lines: [], missing: 'not-stored' };
  const db = teamsDb();
  const room = db.getRoom(ref.roomId);
  const roomName = room?.displayName ?? watchedName;
  const around = db.around(ref.roomId, ref.messageId, TODO_CONTEXT_LINES);
  if (around.length === 0) {
    return { kind: 'teams', ...(roomName ? { roomName } : {}), ...(room?.webUrl ? { webUrl: room.webUrl } : {}), lines: [], missing: room ? 'not-found' : 'not-stored' };
  }
  const src = around.find((m) => m.messageId === ref.messageId);
  return {
    kind: 'teams',
    ...(roomName ? { roomName } : {}),
    ...(src?.webUrl ? { webUrl: src.webUrl } : room?.webUrl ? { webUrl: room.webUrl } : {}),
    lines: around.map((m) => toLine(m, ref.messageId)),
  };
}

export function todoDetail(store: Pick<Store, 'getTodo' | 'listTodoEvents' | 'getSetting'>, id: string): TodoDetail | undefined {
  const todo = store.getTodo(id);
  if (!todo) return undefined;
  let source: TodoSourceView | undefined;
  try {
    source = todoSource(store, todo);
  } catch {
    source = undefined;
  }
  return { todo, events: store.listTodoEvents(id), ...(source ? { source } : {}) };
}
