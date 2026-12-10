/**
 * The store's message stream → the chat view's message list.
 *
 * A SEPARATE MODULE, not a helper inside `history.ts`, for a mechanical reason:
 * `history.ts` is re-exported wholesale by the Next route shim
 * (`src/app/api/session/[sessionId]/history/route.ts` does `export *`), and Next
 * type-checks a route's exports against a closed set — a route that exports a
 * plain function fails the build. So the pure mapping lives here, where it can
 * also be unit-tested without dragging in the store.
 */
import type { RuntimeMessage } from '../../engines/naby';
import { isJobReportPrompt } from '../../lib/backgroundJobReport';
import {
  appendTextSegment,
  appendToolCallSegment,
  type TurnSegment,
} from '../../../shared/turnSegments';

/** Who spoke an assistant bubble (multi-agent-chat §8.1, R2.2). Absent = naby.
 *  A reloaded transcript carries only what the row stored (id + handle); the
 *  live stream adds the display fields from its `system/speaker` event. */
export interface ChatSpeaker {
  agentId: string;
  name: string;
  displayName?: string;
  avatar?: { kind: 'emoji'; value: string } | { kind: 'image'; dataUrl: string };
  color?: string;
}

/** A routing step (multi-agent-chat §8.1, §8.4) — naby handing the turn on,
 *  a participant returning it, an ignored `@`, a limit. Carried on a lightweight
 *  `role:'system'` marker row that MAC-M3 renders as a routing chip. */
export interface ChatRouting {
  kind: 'delegate' | 'propose' | 'return' | 'end';
  targetAgentId?: string;
  targetName?: string;
  reason?: string;
  brief?: string;
  decision?: 'route' | 'user-mention' | 'hub-mention' | 'cap' | 'loop' | 'backstop' | 'ignored-mention' | 'not-in-session';
  /** Why the round stopped short (R3.10 legacy rows; §8.15 R11.4 loop / backstop). */
  blocked?:
    | { by: 'hub-mention'; cap: 'speeches' | 'roundTrips'; limit: number; agentId: string; name: string }
    | {
        by: 'loop';
        loop: 'repeated-speech' | 'repeated-brief' | 'no-progress' | 'cycle';
        agentId?: string;
        name?: string;
      }
    | { by: 'backstop'; limit: number; agentId?: string; name?: string };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** Assistant bubbles spoken by a participant (absent = naby). */
  speaker?: ChatSpeaker;
  /** A dictated user message (specs/speech-input.md §6): the recogniser's text
   *  and how the correction went. */
  speech?: { raw: string; status: string };
  /** Set on routing marker rows (and on a participant's bubble that returned
   *  the turn to naby with `@naby`). */
  routing?: ChatRouting;
  /** Why a `system` row is here, and what the pill should say. Mirrors the
   *  client's own field (feature/agent/src/client/types.ts); a reloaded
   *  transcript has to describe itself the same way a live one does. */
  systemEvent?: {
    kind: 'task-notification' | 'meta' | 'job-report' | 'cross-session';
    status?: string;
    detail?: string;
    /** `cross-session`: the OTHER session's title (the sender on a request, the
     *  target on a reply / failure). */
    peer?: string;
    /** `cross-session`: the other session's project, only when it is another
     *  one (cross-project-context R10). */
    peerProject?: string;
  };
  timestamp?: string;
  /** HOW LONG THE TURN TOOK, as the engine measured it (ms). Assistant bubbles
   *  only, and only on turns recorded after this existed — absent everywhere
   *  else, which is what the view keys on to show nothing at all. */
  durationMs?: number;
  /** WHEN THE TURN ENDED (ISO). Deliberately not `timestamp`, which is the
   *  bubble's creation time: on a four-minute turn the two are four minutes
   *  apart, and the user is asking when the answer ARRIVED. */
  completedAt?: string;
  /** The memories injected into this turn (memory-auto-apply R13). */
  memoryIds?: string[];
  /** WHAT HAPPENED IN WHAT ORDER — text runs and tool-call runs, in the order
   *  the rows were written. Built with the SAME pure helpers the live reducer
   *  uses (`shared/turnSegments.ts`), so a reloaded turn renders as the
   *  sequence it did while it was streaming. */
  segments?: TurnSegment[];
  toolCalls?: Array<{
    id: string;
    name: string;
    input: Record<string, unknown>;
    result?: string;
    /** The STRUCTURED half of the tool's answer (`ToolOutput.data`), when it had
     *  one. `result` is the prose the model saw; this is the payload written for
     *  our own use — the transcript reads it to offer a proposed memory's
     *  confirm (pendingMemory.ts). */
    resultData?: unknown;
    /** On a call that spawned a subagent: the model it ran on (stored on the result row). */
    subagentModel?: string;
    isLoading: boolean;
    skillContent?: string;
    // Which SUBAGENT made the call, as the backend attributed it when the call
    // ran. Persisted WITH the call, so a reloaded transcript can still show a
    // delegated run as its own block — the events that describe a subagent's
    // life are observational and never stored, so the call is the only witness
    // left. (What a reload cannot show is the run's outcome; see subagentGroups.)
    agentId?: string;
    agentType?: string;
    parentToolCallId?: string;
  }>;
}

/**
 * Map the store's RuntimeMessage stream into the client's ChatMessage list.
 * `tool` rows are not rendered as their own bubbles — their output is folded
 * into the matching assistant message's tool call (by toolCallId), mirroring the
 * old tool_use/tool_result pairing.
 *
 * COALESCING (why this is not a 1:1 row→bubble map). The runtime persists ONE
 * assistant row PER TOOL CALL — `session.ts` appends
 * `{ role:'assistant', content:'', toolCalls:[one] }` on every `tool_request`,
 * because the provider pairing contract wants each call adjacent to its result.
 * That is right for the transcript and wrong for the transcript VIEW: mapped
 * naively, a reloaded turn that ran eight tools rendered as eight separate
 * assistant bubbles, each announcing "1 tool call" — while the SAME turn watched
 * live showed one bubble with eight rows in it, because `applyStreamEvent`
 * appends every call into the current assistant bubble.
 *
 * So a tool-call-only assistant row (empty content, non-empty toolCalls) is
 * merged into the assistant bubble immediately preceding it, reproducing what
 * the live stream produces. `tool` rows never break the run — they are consumed
 * below and emit nothing — but a `user` row does, since it emits a bubble of its
 * own and therefore stops being "the previous assistant message".
 *
 * An assistant row that CARRIES TEXT always starts a new bubble. That keeps the
 * final answer as its own bubble with the machinery that produced it above it,
 * instead of appending prose to a block of tool rows.
 *
 * Ids stay deterministic: a merged group keeps the id of the row that opened it,
 * so the same stored transcript always reloads with the same message ids.
 *
 * ORDER SURVIVES, AND IS RECORDED. The runtime writes each text run and each
 * tool call as its own row, in the order they happened (`src/runtime/session.ts`
 * — `text` → an assistant row, `tool_request` → an assistant row with one
 * call), so a reloaded turn knows exactly where the model stopped talking and
 * started working. That order is written onto each bubble as `segments`, using
 * the same helpers the live reducer uses, so the reload renders the turn as the
 * same sequence of bubbles and tool batches the user watched. Nothing is
 * inferred: the split points are read off the rows, never guessed at.
 */
export function toChatMessages(messages: RuntimeMessage[]): ChatMessage[] {
  // First pass: collect every tool output keyed by the call it answers.
  const toolResults = new Map<string, string>();
  // THE STRUCTURED HALF OF A TOOL'S ANSWER. `ToolOutput.data` is documented as a
  // "structured payload for our own use", it has been written to disk all along,
  // and nothing ever read it back — the transcript kept only the prose the model
  // sees. `naby_remember` puts the proposed memory's id there, which is what
  // lets the transcript offer to confirm it (pendingMemory.ts) instead of
  // sending the reader to a settings screen to find a row they just watched
  // being written.
  const toolData = new Map<string, unknown>();
  const subagentModels = new Map<string, string>();
  for (const m of messages) {
    if (m.role === 'tool') {
      toolResults.set(m.toolCallId, m.output?.content ?? '');
      if (m.output?.data !== undefined) toolData.set(m.toolCallId, m.output.data);
      if (m.subagentModel) subagentModels.set(m.toolCallId, m.subagentModel);
    }
  }

  // Second pass: build user/assistant bubbles in order.
  const out: ChatMessage[] = [];
  messages.forEach((m, i) => {
    if (m.role === 'user') {
      // NOT EVERY `user` ROW IS SOMETHING A PERSON TYPED. A background job that
      // finishes reports itself by DRIVING A TURN, and a turn's prompt is stored
      // as a user message — so the chat drew backend bookkeeping in the reader's
      // own bubble, as if they had written it.
      //
      // It is not naby's either, and that is the part worth being careful about:
      // the text is an instruction addressed TO naby ("tell the user how it
      // went"), so moving it to the assistant side would show naby instructing
      // itself. It is a system notice, and the transcript already has a shape
      // for one — the muted pill, with the full text one click away, which is
      // where the original goes so nothing is hidden.
      if (isJobReportPrompt(m.content)) {
        out.push({
          id: `user-${i}`,
          role: 'system',
          content: m.content,
          systemEvent: { kind: 'job-report', detail: m.content },
        });
        return;
      }
      // A TURN ANOTHER SESSION STARTED (cross-session-messaging §3.3) — the
      // request this tab received, or the answer / failure it got back. Read
      // from the payload, never from the prompt's text. A notice pill whose
      // `status` is the direction; the prompt as naby got it is the detail.
      if (m.crossSession) {
        out.push({
          id: `cross-${i}`,
          role: 'system',
          content: m.content,
          systemEvent: {
            kind: 'cross-session',
            status: m.crossSession.role,
            detail: m.content,
            peer: m.crossSession.fromTitle,
            ...(m.crossSession.fromProject ? { peerProject: m.crossSession.fromProject } : {}),
          },
        });
        return;
      }
      // NABY'S HAND-OFF (multi-agent-chat §8.1) is a `user` row that the user did
      // not type. It becomes a ROUTING MARKER — a `system` row with `routing`, kept
      // out of the reader's own bubble (and so out of edit / resend / composer
      // history, which read user bubbles). Its text is naby's brief, one click
      // away in `detail`; MAC-M3 draws it as a chip and hides it by default.
      if (m.routing || m.speaker) {
        const target = m.routing?.targetName ?? m.routing?.targetAgentId;
        out.push({
          id: `routing-${i}`,
          role: 'system',
          content: target ? `${m.speaker?.name ?? 'naby'} → @${target}` : (m.speaker?.name ?? 'naby'),
          systemEvent: { kind: 'meta', detail: m.content },
          ...(m.speaker ? { speaker: { agentId: m.speaker.agentId, name: m.speaker.name } } : {}),
          ...(m.routing ? { routing: { ...m.routing } } : {}),
        });
        return;
      }
      out.push({
        id: `user-${i}`,
        role: 'user',
        content: m.content,
        ...(typeof m.at === 'number' ? { timestamp: new Date(m.at).toISOString() } : {}),
        ...(m.speech ? { speech: { raw: m.speech.raw, status: m.speech.status } } : {}),
      });
    } else if (m.role === 'assistant') {
      const toolCalls = (m.toolCalls ?? []).map((tc) => ({
        id: tc.toolCallId,
        name: tc.toolName,
        input: (tc.input as Record<string, unknown>) ?? {},
        result: toolResults.get(tc.toolCallId),
        ...(toolData.has(tc.toolCallId) ? { resultData: toolData.get(tc.toolCallId) } : {}),
        ...(subagentModels.has(tc.toolCallId) ? { subagentModel: subagentModels.get(tc.toolCallId) } : {}),
        isLoading: false,
        ...(tc.subagent
          ? {
              agentId: tc.subagent.agentId,
              ...(tc.subagent.agentType ? { agentType: tc.subagent.agentType } : {}),
              ...(tc.subagent.parentToolCallId
                ? { parentToolCallId: tc.subagent.parentToolCallId }
                : {}),
            }
          : {}),
      }));
      // A tool-call-only row folds into the assistant bubble it continues —
      // appending its calls at the END of that bubble's order, which is where
      // they happened relative to whatever the bubble already holds.
      // The turn's measurement, written back onto its LAST assistant row when
      // the turn ended (Store.stampTurnEnd). Kept in one place so the merge
      // branch below and the new-bubble branch cannot drift.
      const turn = m.turn
        ? {
            durationMs: m.turn.durationMs,
            completedAt: new Date(m.turn.endedAt).toISOString(),
            // memory-auto-apply R13: the memories the answer was given.
            ...(Array.isArray(m.turn.memoryIds) && m.turn.memoryIds.length > 0
              ? { memoryIds: [...m.turn.memoryIds] }
              : {}),
          }
        : undefined;
      const previous = out[out.length - 1];
      const isToolCallOnly = m.content.trim() === '' && toolCalls.length > 0;
      // A call folds into the bubble above it only when the SAME speaker said
      // that bubble — a participant's tool call never lands in naby's bubble.
      const sameSpeaker = previous?.speaker?.agentId === m.speaker?.agentId;
      if (isToolCallOnly && previous && previous.role === 'assistant' && sameSpeaker) {
        previous.toolCalls = [...(previous.toolCalls ?? []), ...toolCalls];
        let segments = previous.segments;
        for (const tc of toolCalls) segments = appendToolCallSegment(segments, tc.id);
        previous.segments = segments;
        // A turn that ended ON a tool call carries the stamp on a row that folds
        // into the bubble above it — so the stamp has to fold with it, or the
        // closing line would be dropped for exactly those turns.
        if (turn) Object.assign(previous, turn);
        return;
      }
      let segments = appendTextSegment(undefined, m.content, m.at);
      for (const tc of toolCalls) segments = appendToolCallSegment(segments, tc.id);
      out.push({
        id: `assistant-${i}`,
        role: 'assistant',
        content: m.content,
        // When the row was written (`RuntimeMessage.at`). A bubble that is not
        // the turn's last shows it as its time; the last one shows `turn`.
        ...(typeof m.at === 'number' ? { timestamp: new Date(m.at).toISOString() } : {}),
        ...(m.speaker ? { speaker: { agentId: m.speaker.agentId, name: m.speaker.name } } : {}),
        ...(m.routing ? { routing: { ...m.routing } } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(segments.length ? { segments } : {}),
        ...(turn ?? {}),
      });
    }
    // role === 'tool' is consumed above (folded into its assistant call).
  });
  return out;
}
