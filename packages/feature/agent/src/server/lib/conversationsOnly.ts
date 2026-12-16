/**
 * THE SESSION LISTS SHOW CONVERSATIONS, NOT MACHINERY.
 *
 * A nested run (the Agent tool, a background task, an independent check, a
 * review loop) gets a session of its own so its transcript is kept. That session
 * is a child of the conversation it worked for (`SessionRef.parentSessionId`,
 * schema v25), and every list a person picks a conversation from leaves it out:
 * the sidebar's project tree, the project's session count, the active-session
 * fallback, the recent lists, the tabs another session can message, Telegram's
 * list. A child stays readable by id; the background jobs panel shows its work.
 */
import { isChildSession, type SessionRef } from '../../../../../../../dist/naby-runtime.mjs';

export function conversationsOnly<T extends Pick<SessionRef, 'parentSessionId'>>(refs: readonly T[]): T[] {
  return refs.filter((r) => !isChildSession(r));
}
