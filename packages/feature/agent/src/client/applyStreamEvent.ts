import type { ChatMessage, ChatRouting, ChatSpeaker, ToolCallInfo } from './types';
import { renderHarnessPill } from './harnessPill';
import {
  appendSubagentText,
  applySubagentTaskEvent,
  setSubagentModel,
  type SubagentTaskPhase,
} from './subagentGroups';
import { appendTextSegment, appendToolCallSegment } from './turnSegments';

/**
 * Add a run of assistant text to the turn — to `content` (the whole answer, one
 * string, as every other reader of a message still expects) AND to `segments`
 * (where the answer's parts sit relative to the tools).
 *
 * The split rule lives in `appendTextSegment`: text that arrives after tool
 * activity opens a NEW bubble rather than growing the one from before the
 * tools. Both fields are updated here and nowhere else, so they cannot drift.
 */
export function withAssistantText(m: ChatMessage, text: string): ChatMessage {
  if (!text) return m;
  return {
    ...m,
    content: (m.content || '') + text,
    segments: appendTextSegment(m.segments, text, Date.now()),
  };
}

// Single engine-agnostic stream→messages reducer (#10 line 1).
//
// Pure: maps the SSE events every engine route emits (claude/deepseek SDK, codex,
// kimi, ollama, PTY — all share this vocabulary, verified) into ChatMessage updates,
// scoped to the current turn's assistant bubble (`assistantId`). The caller owns the
// assistant placeholder lifecycle:
//   - originator (useChatStream): creates it on send, passes its id (behavior unchanged)
//   - viewer (useLiveStream): creates it on `system.init`, passes its id
// Hook-side concerns (throttling, onSessionId/onFetchTitle/token usage/retry & rate-limit
// indicators) stay OUT of here.

interface Block {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Record<string, unknown>;
  // Subagent attribution the naby engine puts on a tool_use block when the
  // BACKEND ran the call inside a delegated agent (see subagentGroups.ts).
  agent_id?: string;
  agent_type?: string;
  parent_tool_use_id?: string;
}
interface ToolResultBlock {
  tool_use_id?: string;
  content?: unknown;
  /** The structured half of a result, when the engine forwards one live — today
   *  only `naby_remember`'s, so the memory chip appears with the call
   *  (memory-auto-apply R10). */
  data?: unknown;
}
export interface StreamEvent {
  type?: string;
  subtype?: string;
  /** `subagent_text`: one chunk of a delegated run's narration, and the `Task`
   *  call it belongs to. Kept off the answer — see the handler. */
  text?: string;
  agent_tool_call_id?: string;
  /** `subagent_model`: the model that ACTUALLY served the run named by
   *  `agent_tool_call_id` (subagent-delegation §4.3). Top-level, not under
   *  `message`: this event describes a run, not a message. */
  model?: string;
  _human?: boolean; // synthetic human-prompt user event (rendered by useLiveStream)
  _turnId?: string; // per-turn unique id (the dispatch runId) — identity for live-bubble dedup
  _ts?: number; // server clock at startRun — time boundary for disk-copy dedup
  /** On a `_human` event: the turn was started by another session
   *  (cross-session-messaging §3.3) — drawn as a notice pill, not a user bubble. */
  _crossSession?: { requestId?: string; fromSessionId?: string; fromTitle?: string; role?: string; fromProject?: string };
  /** A dictated message (specs/speech-input.md §6). */
  _speech?: { raw?: string; status?: string };
  message?: { model?: string; role?: string; content?: unknown };
  event?: { type?: string; delta?: { type?: string; text?: string } };
  result?: unknown;
  error?: string; // {type:'error'} events emitted by engines / the orchestrator's failure path
  /** `error` / `result`: a stable code the client maps to localized copy (runErrorCopy.ts). */
  code?: string;
  // system/task_notification fields (SDKTaskNotificationMessage) — a background task reporting back.
  task_id?: string;
  status?: 'completed' | 'failed' | 'stopped';
  summary?: string;
  output_file?: string;
  // system/harness fields (naby engine) — an observational report that the
  // BACKEND's harness did something (background task, context compaction,
  // injected hook output). Both are short pre-sanitized labels produced in the
  // runtime, never raw message bodies.
  harness_subtype?: string;
  harness_detail?: string;
  // system/harness lifecycle of ONE delegated run (naby engine). Present only on
  // subagent / background-task edges; when it is, the event builds a subagent
  // BLOCK instead of a standalone pill — four parallel agents used to emit four
  // interchangeable `task_started · agent=general-purpose` bars that said
  // nothing about which run was which.
  harness_task_id?: string;
  harness_task_phase?: SubagentTaskPhase;
  harness_task_agent?: string;
  /** The backend's KIND for the run: `local_agent` (a delegated subagent) or
   *  `local_bash` (a background shell job), which is the only field that tells
   *  the two apart — a shell job carries no agent type. */
  harness_task_type?: string;
  harness_task_tool_use_id?: string;
  harness_task_status?: 'completed' | 'failed' | 'stopped';
  /** Whether the run is in the background (`true`) or its spawning call is still
   *  waiting on it (`false`). Absent when the backend did not say. */
  harness_task_backgrounded?: boolean;
  /** When the RUNTIME observed this edge (epoch ms) — the elapsed clock's origin. */
  harness_task_at?: number;
  /** `system/speaker` (multi-agent-chat §8.4): who speaks next in a round, and
   *  the 1-based index of that speech. `persona` is naby. */
  agent?: {
    id?: string;
    name?: string;
    displayName?: string;
    avatar?: ChatSpeaker['avatar'];
    color?: string;
    persona?: boolean;
  };
  speech?: number;
  /** `system/routing` (multi-agent-chat §8.4): one routing step, numbered by
   *  `seq` within the round so a replayed stream can recognise it. */
  routing?: ChatRouting;
  seq?: number;
  /** `result` only: how long the whole turn took, measured by the engine. */
  duration_ms?: number;
  /** `result` only: when the turn ENDED (epoch ms), read from the same clock at
   *  the same instant as `duration_ms`. Absent on a result event emitted by
   *  anything that predates the pair — the bubble then keeps no closing line
   *  rather than borrowing a time from somewhere else. */
  ended_at?: number;
  /** `result` only: the memories injected into this turn (memory-auto-apply R13). */
  memory_ids?: string[];
}

export function applyStreamEvent(
  messages: ChatMessage[],
  ev: StreamEvent,
  // `engine` is accepted for call-site compatibility (Naby is single-engine) but
  // no longer branches anything — text handling is delta + synthetic only.
  opts: { engine?: string; assistantId: string }
):ChatMessage[] {
  const { assistantId } = opts;

  // A SUBAGENT'S NARRATION — filed under the subagent, never into the answer.
  //
  // THE BUG THIS CLOSES. A delegated run's words used to arrive on the same
  // channel as naby's own and were appended to the same bubble, so a transcript
  // read as one voice when it was two: "I'll start by examining the key files"
  // and "I've been blocked, so I'm stopping here" appeared as if naby had said
  // them, in the middle of an answer to the user. The engine knew the difference
  // the whole time (`parent_tool_use_id`) and was spending it only on the token
  // gauge.
  //
  // Placed ABOVE the generic text paths deliberately: a fall-through here is
  // exactly the failure being fixed.
  if (ev.type === 'subagent_text' && ev.agent_tool_call_id && ev.text) {
    const callId = ev.agent_tool_call_id;
    const text = ev.text;
    return messages.map((m) =>
      m.id === assistantId ? { ...m, subagents: appendSubagentText(m.subagents, callId, text) } : m,
    );
  }

  // WHICH MODEL ACTUALLY ANSWERED A DELEGATED RUN — filed under the same block
  // as its narration, and keyed the same way (the spawning `Task` call).
  //
  // naby asks for haiku on `explorer` and sonnet on `implementer`, but cannot
  // insist: the CLI's resolution order has changed between versions and
  // `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` overrides everything (subagent-delegation
  // §2 rule 2). The answer is not to fight it but to show it, so an override
  // stops being silent.
  //
  // Kept ABOVE the generic paths for the same reason as the narration: this
  // event carries no `message`, so falling through would do nothing visible and
  // the block would quietly never learn its model.
  if (ev.type === 'subagent_model' && ev.agent_tool_call_id && ev.model) {
    const idx = messages.findIndex((m) => m.id === assistantId);
    if (idx < 0) return messages;
    const target = messages[idx]!;
    const nextTasks = setSubagentModel(target.subagents, ev.agent_tool_call_id, ev.model);
    // Unknown run, or the same model twice (a reconnect replays the buffer): the
    // helper hands the array back, and so does this — the SAME array out, so a
    // memoized transcript is not woken by a no-op. `map` would not do: it
    // allocates a new array even when every element is unchanged.
    if (nextTasks === target.subagents) return messages;
    const out = [...messages];
    out[idx] = { ...target, subagents: nextTasks };
    return out;
  }

  // claude/deepseek/PTY: streamed text deltas
  if (ev.type === 'stream_event') {
    const e = ev.event;
    if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) {
      const txt = e.delta.text;
      return messages.map((m) => (m.id === assistantId ? withAssistantText(m, txt) : m));
    }
    return messages;
  }

  // complete assistant message: synthetic messages carry text here (the Naby
  // engine's real text comes via deltas → skipped to avoid duplication);
  // tool_use blocks are always read.
  if (ev.type === 'assistant') {
    const content = ev.message?.content;
    if (!Array.isArray(content)) return messages;
    const blocks = content as Block[];
    let out = messages;

    const isSynthetic = ev.message?.model === '<synthetic>';
    if (isSynthetic) {
      const newText = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('');
      if (newText) out = out.map((m) => (m.id === assistantId ? withAssistantText(m, newText) : m));
    }

    for (const b of blocks) {
      if (b.name) {
        const tc: ToolCallInfo = {
          id: b.id || `tool-${assistantId}-${b.name}`,
          name: b.name,
          input: b.input || {},
          isLoading: true,
          // Attribution rides the block through unchanged. Absent (every engine
          // but naby's, and every main-thread call) leaves the row exactly as it
          // was, so nothing about the ordinary batch changes.
          ...(b.agent_id ? { agentId: b.agent_id } : {}),
          ...(b.agent_type ? { agentType: b.agent_type } : {}),
          ...(b.parent_tool_use_id ? { parentToolCallId: b.parent_tool_use_id } : {}),
        };
        out = out.map((m) => {
          if (m.id !== assistantId) return m;
          if (m.toolCalls?.some((x) => x.id === tc.id)) return m;
          // The call lands in the turn's call list AND at this point in the
          // turn's order — which is what stops the next thing the model says
          // from being glued onto what it said before this call ran.
          return {
            ...m,
            toolCalls: [...(m.toolCalls || []), tc],
            segments: appendToolCallSegment(m.segments, tc.id),
          };
        });
      }
    }
    return out;
  }

  // tool_result (user turn): merge into the matching toolCall
  if (ev.type === 'user') {
    const content = ev.message?.content;
    if (!Array.isArray(content)) return messages;
    let out = messages;
    for (const b of content as ToolResultBlock[]) {
      if (b.tool_use_id) {
        const tid = b.tool_use_id;
        const result = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
        const data = b.data;
        out = out.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                toolCalls: m.toolCalls?.map((tc) =>
                  tc.id === tid
                    ? { ...tc, result, isLoading: false, ...(data !== undefined ? { resultData: data } : {}) }
                    : tc,
                ),
              }
            : m
        );
      }
    }
    return out;
  }

  // system/harness — the backend's harness reporting activity that is NOT conversation
  // (background task lifecycle, context compaction, injected hook output). Rendered through
  // the EXISTING muted one-line bar: a role:'system' row with systemEvent.kind 'meta', which
  // MessageBubble already renders as a pill rather than a bubble. No new rendering path.
  //
  // Appended as its own row instead of merged into the assistant bubble, because it is not
  // something the assistant said — merging it would put backend bookkeeping into the reply
  // text. It also deliberately does NOT touch `isStreaming`: a harness event says nothing
  // about whether the turn is still going, and clearing the flag here would end the bubble
  // early. The turn still ends only on `result`.
  //
  // Low-noise: the server already dedupes and caps these per run, and the identity check
  // below makes the reducer idempotent, so a replayed/duplicated event cannot stack up
  // repeated bars (the viewer re-runs this reducer over reconnect snapshots).
  if (ev.type === 'system' && ev.subtype === 'harness') {
    // multi-agent-chat (MAC-M3): the round's `participants` notice (a name not in
    // the session, a limit reached) was M2's stand-in for the routing chip. The
    // `system/routing` event that comes with it now draws that line itself — as
    // an always-visible system line — so the pill would only say it twice.
    if (ev.harness_subtype === 'participants') return messages;
    // A SUBAGENT'S LIFECYCLE IS NOT A PILL — it is the state of a block.
    //
    // These events (`task_started` / `task_progress` / `task_updated` /
    // `task_notification`) used to render as one muted bar each, and a turn that
    // delegated four times produced a column of near-identical bars while the
    // agents' actual work sat anonymously inside the turn's "N tool calls"
    // batch. Folded onto the assistant bubble instead, they become that bubble's
    // subagent blocks: started opens one, ended closes it, and the calls the
    // backend attributed to that agent render underneath it.
    //
    // BACKGROUND SHELL JOBS RIDE THE SAME EDGES. `Bash` with
    // `run_in_background` registers a task too, with no agent type and
    // `harness_task_type: 'local_bash'`; the record lands in the same list and
    // `backgroundJobs.ts` takes it out at render time to draw the job's own
    // block. Without it a backgrounded deploy left no trace after its launch row.
    //
    // Idempotent by construction (applySubagentTaskEvent), which the viewer
    // needs: a reconnect replays the entire turn through this reducer.
    if (ev.harness_task_id && ev.harness_task_phase) {
      const taskId = ev.harness_task_id;
      const phase = ev.harness_task_phase;
      const idx = messages.findIndex((m) => m.id === assistantId);
      // No bubble yet ⇒ nothing to attach to. Dropped rather than conjuring a
      // bubble: a block with no turn around it would sit above the answer it
      // belongs to. (The bubble is created on send / on system.init, i.e. before
      // any tool can run, so this is the pathological case, not the normal one.)
      if (idx < 0) return messages;
      const target = messages[idx]!;
      const nextTasks = applySubagentTaskEvent(target.subagents, {
        id: taskId,
        phase,
        ...(ev.harness_task_agent ? { agentType: ev.harness_task_agent } : {}),
        ...(ev.harness_task_type ? { taskType: ev.harness_task_type } : {}),
        ...(ev.harness_task_tool_use_id ? { toolCallId: ev.harness_task_tool_use_id } : {}),
        ...(ev.harness_task_status ? { status: ev.harness_task_status } : {}),
        ...(typeof ev.harness_task_backgrounded === 'boolean'
          ? { backgrounded: ev.harness_task_backgrounded }
          : {}),
        ...(typeof ev.harness_task_at === 'number' ? { at: ev.harness_task_at } : {}),
      });
      if (nextTasks === target.subagents) return messages;
      const out = [...messages];
      out[idx] = { ...target, subagents: nextTasks };
      return out;
    }

    // The ROW IDENTITY is keyed on the raw codes, not on the rendered text: the
    // reducer's idempotence must not depend on the UI language, or switching
    // locale mid-stream would re-add rows it had already collapsed.
    const id = `harness-${assistantId}-${ev.harness_subtype || 'harness event'}${
      ev.harness_detail ? `-${ev.harness_detail}` : ''
    }`;
    if (messages.some((m) => m.id === id)) return messages;
    // P3-M9: a pill that ADDRESSES the user carries a code (the server has no
    // locale); everything else passes through verbatim, as before.
    const { label, detail } = renderHarnessPill(ev.harness_subtype, ev.harness_detail);
    const content = detail ? `${label} · ${detail}` : label;
    const row = {
      id,
      role: 'system',
      content,
      systemEvent: { kind: 'meta', ...(detail ? { detail: content } : {}) },
    } as ChatMessage;
    // Insert the harness row IMMEDIATELY BEFORE the current assistant bubble
    // rather than at the very end. These events (SessionStart hooks firing,
    // rate-limit notices) happen around the START of the turn, but the assistant
    // bubble is created up front, so appending stacked them BELOW the reply —
    // reading as "the hooks ran after the answer." Placing them just above the
    // bubble keeps chronological order. If the bubble does not exist yet, append
    // (it will be added after, still below these rows).
    const idx = messages.findIndex((m) => m.id === assistantId);
    if (idx < 0) return [...messages, row];
    return [...messages.slice(0, idx), row, ...messages.slice(idx)];
  }

  // ---- multi-agent-chat (MAC-M2): a round with several speakers ------------
  //
  // THE REDUCER IS SCOPED TO ONE LIVE BUBBLE (`assistantId`), and a round has
  // several speakers. So the live bubble is always "whoever speaks now": when a
  // NEW speaker starts and the live bubble already holds a finished speech, that
  // speech is FROZEN into its own bubble (id `<assistantId>-speech-<n>`) at the
  // live bubble's place, and a fresh live bubble — labelled with the new speaker
  // — goes to the end, after any routing markers the finished speech produced.
  // A reload builds the same split from the stored rows (toChatMessages), since
  // every speech's text is its own assistant row.
  if (ev.type === 'system' && ev.subtype === 'speaker' && ev.agent) {
    return applySpeaker(messages, ev, assistantId);
  }
  // A ROUTING STEP is a lightweight `system` marker row carrying `routing`, which
  // MessageBubble renders as a RoutingChip (hidden unless "show routing" is on,
  // except a not-in-session name and a round limit). Placed AFTER the live bubble when that bubble
  // already holds a speech (the step followed it), else just before it (the step
  // leads into it). Idempotent on `seq`.
  if (ev.type === 'system' && ev.subtype === 'routing' && ev.routing) {
    return applyRouting(messages, ev, assistantId);
  }

  // in-stream error ({type:'error', error}) — emitted by codex/kimi/ollama/deepseek and the
  // orchestrator's failure path. Without this the viewer (useLiveStream, which routes through
  // this reducer) drops it silently and a failed turn shows as an empty bubble. (useChatStream
  // handles 'error' itself and returns before calling this, so it is unaffected.)
  if (ev.type === 'error') {
    const errText = ev.error || 'An error occurred. Please try again.';
    return messages.map((m) =>
      m.id === assistantId
        ? {
            // The failure is the last thing this turn said, so it goes through
            // the same door as everything else it said: after a tool batch it
            // gets its own bubble rather than being appended to prose the model
            // produced before the tools ran.
            ...withAssistantText(m, m.content ? `\n\n⚠️ ${errText}` : `⚠️ ${errText}`),
            isStreaming: false,
          }
        : m
    );
  }

  // turn end: finalize the assistant bubble
  if (ev.type === 'result') {
    const resultText = typeof ev.result === 'string' ? ev.result.trim() : '';
    return messages.map((m) => {
      if (m.id !== assistantId) return m;
      // The fallback text (a turn that produced no prose of its own) is text the
      // turn now says, so it becomes a segment too — otherwise the bubble would
      // hold it while the segment list, which is what gets rendered, stayed
      // empty and showed nothing.
      const base = !m.content && resultText ? withAssistantText(m, resultText) : m;
      // HOW LONG IT TOOK AND WHEN IT LANDED — the turn's own account of itself,
      // taken straight off the event. Both are kept only when the event actually
      // carries them: a result from anything that does not report them leaves the
      // fields absent, which is what the view reads as "say nothing" (an
      // `undefined` rendered would read as `undefined초`). Nothing is derived
      // here — `Date.now()` at this point would time the DELIVERY of the event,
      // which for a replayed or late-joined stream is not the turn at all.
      return {
        ...base,
        isStreaming: false,
        ...(typeof ev.duration_ms === 'number' ? { durationMs: ev.duration_ms } : {}),
        ...(typeof ev.ended_at === 'number'
          ? { completedAt: new Date(ev.ended_at).toISOString() }
          : {}),
        // What this answer was given (R13) — the line under it reads this.
        ...(Array.isArray(ev.memory_ids) && ev.memory_ids.length > 0
          ? { memoryIds: ev.memory_ids.filter((id): id is string => typeof id === 'string') }
          : {}),
        toolCalls: base.toolCalls?.map((tc) => ({ ...tc, isLoading: false })),
      };
    });
  }

  return messages;
}

/** Does the live bubble already hold something a speaker said or did? */
function holdsSpeech(m: ChatMessage): boolean {
  return (
    !!m.content ||
    (m.toolCalls?.length ?? 0) > 0 ||
    (m.subagents?.length ?? 0) > 0 ||
    !!m.thinking
  );
}

function speakerOf(agent: NonNullable<StreamEvent['agent']>): ChatSpeaker | undefined {
  if (agent.persona === true) return undefined; // naby's bubble keeps today's look
  if (typeof agent.id !== 'string' || typeof agent.name !== 'string') return undefined;
  return {
    agentId: agent.id,
    name: agent.name,
    ...(typeof agent.displayName === 'string' ? { displayName: agent.displayName } : {}),
    ...(agent.avatar && typeof agent.avatar === 'object' ? { avatar: agent.avatar } : {}),
    ...(typeof agent.color === 'string' ? { color: agent.color } : {}),
  };
}

function withSpeaker(m: ChatMessage, speaker: ChatSpeaker | undefined): ChatMessage {
  if (speaker) return { ...m, speaker };
  if (!m.speaker) return m;
  const { speaker: _old, ...rest } = m;
  void _old;
  return rest;
}

function applySpeaker(messages: ChatMessage[], ev: StreamEvent, assistantId: string): ChatMessage[] {
  const idx = messages.findIndex((m) => m.id === assistantId);
  if (idx < 0) return messages;
  const live = messages[idx]!;
  const speaker = speakerOf(ev.agent!);
  if (!holdsSpeech(live)) {
    // Nothing said yet in this bubble: it simply becomes this speaker's.
    if (live.speaker?.agentId === speaker?.agentId && (!!live.speaker === !!speaker)) return messages;
    const out = [...messages];
    out[idx] = withSpeaker(live, speaker);
    return out;
  }
  const n = typeof ev.speech === 'number' && ev.speech > 1 ? ev.speech - 1 : undefined;
  const frozenId = `${assistantId}-speech-${
    n ?? messages.filter((m) => m.id.startsWith(`${assistantId}-speech-`)).length + 1
  }`;
  // A replay of a speaker event already applied: the speech is frozen already.
  if (messages.some((m) => m.id === frozenId)) return messages;
  const frozen: ChatMessage = {
    ...live,
    id: frozenId,
    isStreaming: false,
    ...(live.toolCalls ? { toolCalls: live.toolCalls.map((tc) => ({ ...tc, isLoading: false })) } : {}),
  };
  const fresh: ChatMessage = withSpeaker(
    {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      isStreaming: live.isStreaming ?? true,
      ...(live.timestamp ? { timestamp: live.timestamp } : {}),
      ...(live.runKey ? { runKey: live.runKey } : {}),
    },
    speaker,
  );
  const out = [...messages];
  out[idx] = frozen;
  out.push(fresh);
  return out;
}

function applyRouting(messages: ChatMessage[], ev: StreamEvent, assistantId: string): ChatMessage[] {
  const routing = ev.routing!;
  const seq = typeof ev.seq === 'number' ? ev.seq : undefined;
  const id =
    seq !== undefined
      ? `routing-${assistantId}-${seq}`
      : `routing-${assistantId}-${routing.kind}-${routing.targetAgentId ?? routing.targetName ?? ''}-${routing.decision ?? ''}`;
  if (messages.some((m) => m.id === id)) return messages;
  const target = routing.targetName ?? routing.targetAgentId;
  const row = {
    id,
    role: 'system',
    content: `${routing.kind}${target ? ` → @${target}` : ''}${routing.decision ? ` (${routing.decision})` : ''}`,
    systemEvent: { kind: 'meta', ...(routing.brief || routing.reason ? { detail: routing.brief ?? routing.reason } : {}) },
    routing: { ...routing },
  } as ChatMessage;
  const idx = messages.findIndex((m) => m.id === assistantId);
  if (idx < 0) return [...messages, row];
  const live = messages[idx]!;
  if (holdsSpeech(live)) return [...messages, row];
  return [...messages.slice(0, idx), row, ...messages.slice(idx)];
}
