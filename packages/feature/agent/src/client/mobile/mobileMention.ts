/**
 * `@` on the phone (specs/mobile-ui.md §7 C1): typing `@` lists the
 * participants to address. Those in this conversation come first; a registered
 * one outside it is listed after and, once picked, is added to the conversation
 * before the mention is written (multi-agent-chat R3.2, the desktop rule).
 */
import { findMentionQuery } from '../palette';
import type { ParticipantInfo } from '../participants';

export type MentionRow = { participant: ParticipantInfo; inSession: boolean };

export const MENTION_ROWS_MAX = 6;

export function mentionRows(
  input: string,
  caret: number,
  inSession: readonly ParticipantInfo[],
  registered: readonly ParticipantInfo[],
): { start: number; end: number; rows: MentionRow[] } | null {
  const q = findMentionQuery(input, caret);
  if (!q) return null;
  const needle = q.text.toLowerCase();
  const match = (p: ParticipantInfo) =>
    !needle || p.name.toLowerCase().includes(needle) || p.displayName.toLowerCase().includes(needle);
  const inIds = new Set(inSession.map((p) => p.id));
  const rows: MentionRow[] = [
    ...inSession.filter(match).map((participant) => ({ participant, inSession: true })),
    ...registered.filter((p) => !inIds.has(p.id) && match(p)).map((participant) => ({ participant, inSession: false })),
  ].slice(0, MENTION_ROWS_MAX);
  return rows.length ? { start: q.start, end: q.end, rows } : null;
}

/** The draft with the `@…` being typed replaced by the picked handle. */
export function insertMention(input: string, span: { start: number; end: number }, name: string): { text: string; caret: number } {
  const ins = `@${name} `;
  return { text: input.slice(0, span.start) + ins + input.slice(span.end), caret: span.start + ins.length };
}
