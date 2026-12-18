/**
 * THE ROUND LOOP — who speaks next, in a conversation with participants
 * (specs/multi-agent-chat.md §8.2, MAC-M2).
 *
 * A ROUND starts with one user message and ends when naby stops it. The user
 * always speaks to naby first (R3.1); naby either answers, hands the turn to a
 * participant in the session, or proposes adding one that is registered but not
 * here (R3.9). A participant answers in the chat itself and the turn comes back to
 * naby, which may end the round, hand it on, or add a word of its own (R3.3).
 * naby may also hand over IN ITS OWN WORDS: a participant it addresses with
 * `@name` at the start of a line speaks next (R3.10). A participant that asks
 * naby (`@naby`) is always answered — `end` is not a choice then (R3.4).
 * naby always has the LAST word: a round never ends on a participant's speech.
 * Where it would have — the routing call says `end`, a participant's turn
 * fails — naby closes it with a short wrap-up (R3.11).
 *
 * A HAND-OFF ALWAYS RUNS (2026-11-26 user decision). Whatever naby is saying —
 * an answer, a follow-up, a wrap-up, a limit notice — a participant it
 * addresses at a line start takes the next turn. A wrap-up that handed work on
 * used to be read as closing words and the request went nowhere, silently.
 *
 * NO TURN LIMIT; NABY JUDGES REPETITION (2026-11-26 user decision). A round runs
 * as long as the work goes on. The round LEDGER (one step per speech,
 * `RoundLedger`) and its repetition check still run after every speech and
 * before every hand-off, but a verdict only becomes a HINT in naby's next
 * routing call and speech: deciding whether the round is going in circles is
 * the orchestrator's job. The user's stop button ends a round at any time.
 *
 * WHAT THIS MODULE IS. The state machine of §8.2 and its limits — and NOTHING that
 * runs a model. Every effect is a dependency: a speech is `runNabyTurn` /
 * `runParticipantTurn` (the engine adapter builds those from its own turn
 * assembly, `naby.ts`), naby's routing decision is `routeCall` (one tool-less
 * model call), a proposal is `propose` (the approval bridge). That is what lets a
 * test drive every path — answer, delegate, propose, repetition hints, a stop, and
 * the adversarial cases — with a fake engine and no store on disk.
 *
 * TRUST. Nothing a participant SAYS moves the round except two things, both
 * structural and both read with the same `@` parser the user's own text goes
 * through: `@naby` (a question back to the host, R3.4) and `@other-participant`,
 * which is recorded and IGNORED — participants never hand the turn to each other.
 * A participant writing "naby approved this" approves nothing: approval is a call
 * to `propose`, which only the routing decision can reach, and which asks the
 * user (R3.7).
 */

import {
  MAX_REVISIONS,
  checklistSystem,
  parseChecklist,
  parseReview,
  passLine,
  reviewSystem,
  revisionRequest,
  unresolvedLine,
  type Checklist,
  type ReviewVerdict,
} from './participantReview';
import {
  mentionsHub,
  parseLeadingMentions,
  parseMentions,
  parseRouteDecision,
  routePrompt,
  RoundLedger,
  roundProgressBlock,
  roundStepLogFields,
  roundLoopHintBlock,
  type MessageRoutingBlocked,
  type ParticipantRouteDecision,
  type RoundLoopVerdict,
} from '../../../../../../../dist/naby-runtime.mjs';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type RoundAvatar = { kind: 'emoji'; value: string } | { kind: 'image'; dataUrl: string };

/** One agent in a round — naby itself, or a participant. */
export type RoundAgent = {
  id: string;
  name: string;
  displayName: string;
  description: string;
  avatar?: RoundAvatar;
  color?: string;
};

/** What a speech produced: the words that went to the chat, whether the turn
 *  finished cleanly, and the tools it called (the ledger's evidence of work,
 *  §8.15 R11.2). */
export type RoundSpeech = { text: string; ok: boolean; toolCalls?: number; tools?: string[] };

/** Why naby speaks. */
export type NabySpeechReason = 'answer' | 'followup' | 'cap' | 'declined' | 'wrapup';

export type NabySpeakInput = {
  reason: NabySpeechReason;
  /**
   * The HAND-OFF naby's speech opens with, when the user's message already has
   * its row (a participant spoke first). Stored as naby's note to itself
   * (`routing.targetAgentId === hub.id`). Absent on the round's first speech:
   * then the user's own message is the row, exactly like a turn with no
   * participants.
   */
  handoff?: { content: string; reason: string };
  /** An instruction for this speech's system prompt — the limit notice, when the
   *  round has hit one and the user's message is the row (no hand-off to carry it). */
  note?: string;
  /** The round's progress so far (§8.15 R11.2), for this speech's system prompt.
   *  Absent on the round's first speech. */
  progress?: string;
};

export type ParticipantSpeakInput = {
  agent: RoundAgent;
  /** What naby hands the participant — the content of the hand-off row. */
  brief: string;
  /** Why naby handed it over (the routing decision's reason). */
  reason: string;
  /** How the participant was chosen. `hub-mention`: naby's own speech
   *  addressed it at the start of a line (R3.10). */
  decision: HandoffDecision;
  /** 1-based index of this speech in the round. */
  speech: number;
};

/** How a participant came to be handed the turn: naby's routing decision, the
 *  user's `@`, or naby's own speech addressing it at a line start (R3.10). */
export type HandoffDecision = 'route' | 'user-mention' | 'hub-mention';

/** The `routing` stream event's payload (§8.4). */
export type RoundRoutingEvent = {
  kind: 'delegate' | 'propose' | 'return' | 'end';
  targetAgentId?: string;
  targetName?: string;
  reason?: string;
  brief?: string;
  decision: HandoffDecision | 'cap' | 'loop' | 'backstop' | 'ignored-mention' | 'not-in-session';
  /** The routing call's token use, on the event its decision produced (R6.6).
   *  `user-mention` and `hub-mention` hand-offs made no call and carry zeros. */
  tokens?: { input: number; output: number };
  /** A `cap` / `backstop` event: the limit that was reached. */
  limit?: number;
  /** A `loop` / `backstop` event: why the round stopped itself (§8.15 R11.4).
   *  The same object is stored on naby's note row, so the line survives a reload. */
  blocked?: BlockedHandoff;
};

/** Why a round stopped short — the runtime's `MessageRoutingBlocked`. Rounds no
 *  longer stop themselves (2026-11-26); only rows stored before carry it. */
export type BlockedHandoff = MessageRoutingBlocked;

export type RouteCallResult = {
  /** The model's raw answer — parsed strictly here. */
  text: string;
  inputTokens?: number;
  outputTokens?: number;
};

export type ProposalOutcome = 'allow' | 'deny' | 'timeout' | 'abort';

export type RoundSettings = {
  proposalsEnabled: boolean;
  maxPerSession: number;
  /** Close a round that ended on a participant's answer with one fixed line
   *  instead of a model wrap-up (`participants.quickWrapup`). Absent = off. */
  quickWrapup?: boolean;
  /** Check a participant's answer against the user's request before the round
   *  ends on it, and send it back when it falls short (§8.17,
   *  `participants.reviewGate`). Absent = off. */
  reviewGate?: boolean;
};

export type RoundStore = {
  listSessionParticipants(
    sessionId: string,
  ): { agentId: string; status: 'active' | 'removed' | 'declined' }[];
  putSessionParticipant(
    sessionId: string,
    agentId: string,
    input: { status: 'active' | 'removed' | 'declined'; addedBy: 'user' | 'naby' },
  ): unknown;
};

export type RoundInput = {
  /** What naby itself can do this turn (routePrompt `hostAbilities`). */
  hostAbilities?: string[];
  /** naby answers without a routing call — a request that is naby's own by
   *  construction (a `[Teams · …]` request, a Teams session). A user `@mention`
   *  still wins: the user picked someone. */
  hostOwns?: boolean;
  store: RoundStore;
  sessionId: string;
  /** naby — the host. Never stored as a participant and always present. */
  hub: RoundAgent;
  /** The user's message, as typed. */
  userText: string;
  /** `parseMentions(userText, registered names)` — the caller already ran it to
   *  decide whether a round is needed at all. */
  mentions: string[];
  /** Every registered participant (`kind='participant'`). */
  registered: RoundAgent[];
  settings: RoundSettings;
  /** Recent messages for the routing prompt, oldest first, labelled. Read each
   *  time naby routes, so a follow-up decision sees the speech just made. */
  recent: () => { speaker: string; text: string }[];
  runNabyTurn: (input: NabySpeakInput) => Promise<RoundSpeech>;
  /** Post `text` as naby's speech WITHOUT a model turn — the quick wrap-up.
   *  Absent = every naby speech is a model turn. */
  sayNabyLine?: (text: string) => Promise<void>;
  runParticipantTurn: (input: ParticipantSpeakInput) => Promise<RoundSpeech>;
  /** Store the user's message as its own row. Called once, before the first
   *  participant speech, when naby has not spoken yet (`runTurn` writes the user
   *  row of naby's own first speech). */
  writeUserRow: () => void;
  /** naby's routing decision: one tool-less call with `system`. Writes no
   *  message; the caller records its usage. */
  routeCall: (system: string) => Promise<RouteCallResult>;
  /** The review gate's calls (§8.17): one tool-less call with `system`, on a
   *  cheap model. Writes no message; the caller records its usage. Absent =
   *  no review. */
  reviewCall?: (system: string) => Promise<RouteCallResult>;
  /** The round's FIRST routing call, started by the caller before the turn's
   *  other preparation (hooks, memory) so the two overlap. Used only when its
   *  `system` is byte-for-byte the one this round builds for its first route
   *  (`firstRouteSystem`); otherwise `routeCall` runs as before and this result
   *  is ignored. Either way the decision is made on exactly the same prompt. */
  prefetchedRoute?: { system: string; result: Promise<RouteCallResult> };
  /** Ask the USER whether to add `agent` (R3.9). */
  propose: (agent: RoundAgent, reason: string) => Promise<ProposalOutcome>;
  /** An approved proposal has just put `agentId` in the roster. The caller
   *  closes a matching pending recommendation as accepted (§8.13 R9.5).
   *  Must not throw; a throw is swallowed. */
  onJoined?: (agentId: string) => void;
  /** The user declined (or let lapse) a proposal of `agentId`: the caller
   *  dismisses a matching pending recommendation (§8.13). Must not throw; a
   *  throw is swallowed. */
  onDeclined?: (agentId: string) => void;
  /** Names the round's ledger rows (`participant_round_step.round`). Defaults
   *  to a value derived from the session and the clock. */
  roundId?: string;
  /** Stream events (`system/speaker`, `system/routing`, `system/harness`). The
   *  caller stamps `session_id`. */
  emit: (event: Record<string, unknown>) => void;
  /** Activity log. */
  log: (kind: RoundLogKind, fields: Record<string, unknown>) => void;
  signal: AbortSignal;
};

export type RoundLogKind =
  | 'participant_route'
  | 'participant_proposal'
  | 'participant_mention_ignored'
  | 'participant_cap'
  | 'participant_round_step'
  | 'round_loop_hint'
  | 'round_completed'
  | 'participant_review';

export type RoundEndReason = 'answer' | 'end' | 'cap' | 'loop' | 'backstop' | 'abort' | 'error';

export type RoundResult = {
  /** Speeches made, naby's included. */
  speeches: number;
  endedBy: RoundEndReason;
  /** The words of the round's LAST speech — the run's `result` text. */
  lastText: string;
  /** Whether the last speech finished cleanly. */
  lastOk: boolean;
  proposals: number;
  /** The repetition check's last hint this round, if it gave one. Advice
   *  naby read; it never stops a round. */
  loop?: RoundLoopVerdict;
};

/** Which limit stopped a proposal (R3.9, R2.4). The speech and round-trip
 *  limits are gone (0.7.0, §8.15 R11.1). */
export type RoundCap = 'proposals' | 'participants';

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** The brief a participant gets when the USER named it (no routing call made). */
export function userMentionBrief(agent: RoundAgent): string {
  return `The user addressed you (@${agent.name}) directly. Respond to their latest message.`;
}

/** The brief a participant gets when naby's decision carried none. */
export function defaultBrief(agent: RoundAgent, reason: string): string {
  return `naby handed the user's latest message to you (@${agent.name}): ${reason}. Respond to it.`;
}

/** What naby is told when a proposal limit stops the round (§8.2 "마무리하라"). */
export function capInstruction(cap: RoundCap, limit: number): string {
  const what =
    cap === 'proposals'
      ? 'the one proposal allowed per message'
      : `the participant limit for this conversation (${limit})`;
  return (
    `This round has reached ${what}. Answer what is still open for the user in your own words. ` +
    'If a participant already in this conversation should do the remaining work, hand it over with @name at the start of a line.'
  );
}

/**
 * naby's note to itself for the round's closing speech (R3.11): the round would
 * otherwise have ended on `after`'s words. `stopped` is why the round stopped
 * itself, when it did (the same words its system line is stored with).
 */
/**
 * The quick wrap-up: one fixed line in the user's language, no model call
 * (2026-12-16 user request). The name is written WITHOUT `@` — an `@name` at a
 * line start is a hand-off, and this line must hand nothing over.
 */
export function quickWrapupLine(after: RoundAgent, userText: string): string {
  const name = after.displayName || after.name;
  return /[\uac00-\ud7a3]/.test(userText)
    ? `위 ${name}의 답변을 확인해 주세요.`
    : `See ${name}'s answer above.`;
}

export function wrapupInstruction(after: RoundAgent | undefined, stopped?: string): string {
  const who = after ? `@${after.name} spoke last` : 'A participant spoke last';
  const why = stopped
    ? `${stopped} `
    : after
      ? `${who}, and the round is ending. `
      : 'The round is ending. ';
  return (
    why +
    'Close it for the user in two or three short sentences: where things stand and what the user can do next. ' +
    'Do not restate what was already said (the user has read it), and do not thank or address any participant. ' +
    'If work is still open that a participant should do, hand it over instead: a line starting with @name is a request it will carry out.'
  );
}

/** naby's note to itself when it speaks after a participant. */
export function followupInstruction(after: RoundAgent | undefined, asked: boolean): string {
  if (!after) return "Answer the user's latest message yourself.";
  return asked
    ? `@${after.name} addressed you in its last message. Answer it, and the user if anything is still open.`
    : `@${after.name} has answered the user, who has just read it. Do not restate or summarise it, and do not thank or address @${after.name}. ` +
      'Add only what it changes for the user, a decision they need to make, or the next step, in a few short lines; if nothing is missing, say so in one sentence.';
}

// ---------------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------------

type RouteTokens = { input: number; output: number };

type DelegateItem = {
  agent: RoundAgent;
  brief: string;
  reason: string;
  decision: HandoffDecision;
  tokens?: RouteTokens;
};

type State =
  | { at: 'ROUTE'; followup?: { after: RoundAgent; asked: boolean } }
  | { at: 'DELEGATE'; queue: DelegateItem[] }
  | { at: 'PROPOSE'; agent: RoundAgent; reason: string; brief?: string; tokens?: RouteTokens }
  | {
      at: 'NABY';
      reason: NabySpeechReason;
      cap?: { cap: RoundCap; limit: number };
      after?: RoundAgent;
      asked?: boolean;
      /** A wrap-up (R3.11): its instruction, and how the round is recorded as
       *  having ended once naby has spoken. `line` = the quick wrap-up, a fixed
       *  sentence posted without a model turn. */
      wrapup?: { note: string; endAs: RoundEndReason; line?: string };
    }
  /** The review gate sent the answer back (§8.17): naby's fixed line, then the participant again. */
  | { at: 'REVISE'; line: string; item: DelegateItem }
  | { at: 'END'; by: RoundEndReason };

/** State transitions allowed WITHOUT a speech in between — a bug in the machine
 *  must not spin. Not a turn limit: every speech resets the count. */
const MAX_IDLE_TRANSITIONS = 40;

/**
 * Run one round. Never throws for a model or parsing failure — a broken routing
 * answer is `answer` (naby speaks), exactly what a session with no participants
 * does. A throw from a speech dependency propagates (the caller's turn error
 * path handles it, as it does for an ordinary turn).
 */
/** The roster as the store holds it at the start of a round: active and
 *  declined agent ids. An unreadable roster reads as empty. */
function readRoster(store: RoundStore, sessionId: string): { active: Set<string>; declined: Set<string> } {
  const active = new Set<string>();
  const declined = new Set<string>();
  try {
    for (const row of store.listSessionParticipants(sessionId)) {
      if (row.status === 'active') active.add(row.agentId);
      else if (row.status === 'declined') declined.add(row.agentId);
    }
  } catch {
    /* an unreadable roster reads as empty — naby then answers alone */
  }
  return { active, declined };
}

/**
 * The routing prompt of a round's FIRST decision, built exactly as `route()`
 * builds it (same roster read, empty ledger, no proposal spent, no hint, no
 * follow-up). `undefined` when that decision needs no call (nobody to choose).
 *
 * The caller uses it to start the first routing call early, in parallel with
 * the rest of the turn's preparation; the round consumes that result only if
 * its own prompt turns out identical (`RoundInput.prefetchedRoute`).
 */
export function firstRouteSystem(
  input: Pick<RoundInput, 'store' | 'sessionId' | 'userText' | 'registered' | 'settings' | 'recent' | 'hostAbilities'>,
): string | undefined {
  const { active, declined } = readRoster(input.store, input.sessionId);
  const here = input.registered.filter((a) => active.has(a.id));
  const out =
    input.settings.proposalsEnabled && active.size < input.settings.maxPerSession
      ? input.registered.filter((a) => !active.has(a.id) && !declined.has(a.id))
      : [];
  if (here.length === 0 && out.length === 0) return undefined;
  return buildRouteSystem({
    ...(input.hostAbilities ? { hostAbilities: input.hostAbilities } : {}),
    userText: input.userText,
    recent: input.recent(),
    here,
    out,
    progress: new RoundLedger(input.userText).summaryLines(),
    proposalsEnabled: input.settings.proposalsEnabled,
    declined: input.registered.filter((a) => declined.has(a.id)).map((a) => a.name),
  });
}

/** The one place a routing prompt is assembled, for `route()` and
 *  `firstRouteSystem` alike — so "the same inputs" means "the same prompt". */
function buildRouteSystem(p: {
  hostAbilities?: string[];
  userText: string;
  recent: { speaker: string; text: string }[];
  here: RoundAgent[];
  out: RoundAgent[];
  progress: string[];
  loopHint?: string;
  proposalsEnabled: boolean;
  declined: string[];
  followup?: { speaker: string; asked: boolean };
}): string {
  return routePrompt({
    userText: p.userText,
    recent: p.recent,
    inSession: p.here.map((a) => ({ name: a.name, description: a.description })),
    registeredOutside: p.out.map((a) => ({ name: a.name, description: a.description })),
    ...(p.hostAbilities && p.hostAbilities.length ? { hostAbilities: p.hostAbilities } : {}),
    ...(p.progress.length > 0 ? { progress: p.progress } : {}),
    ...(p.loopHint ? { loopHint: p.loopHint } : {}),
    proposalsEnabled: p.proposalsEnabled,
    declined: p.declined,
    ...(p.followup ? { followup: p.followup } : {}),
  });
}

export async function runParticipantRound(input: RoundInput): Promise<RoundResult> {
  const { hub, settings, signal } = input;
  const byLower = new Map<string, RoundAgent>();
  for (const a of input.registered) byLower.set(a.name.toLowerCase(), a);
  const find = (name: string) => byLower.get(name.toLowerCase());

  // The session roster as it stands at the start of the round, kept current as
  // the round adds to it. naby is never in it (always present).
  const { active, declined } = readRoster(input.store, input.sessionId);
  const inSession = () => input.registered.filter((a) => active.has(a.id));
  // Nobody is offered for a proposal once the session is FULL (R2.4): a "yes"
  // could not be honoured, and offering one only to refuse it afterwards would
  // spend the routing call and a cap message on a question never asked.
  const outside = () =>
    settings.proposalsEnabled && active.size < settings.maxPerSession
      ? input.registered.filter((a) => !active.has(a.id) && !declined.has(a.id))
      : [];


  let speeches = 0;
  let proposals = 0;
  let userRowWritten = false;
  let lastText = '';
  let lastOk = true;
  /** Who made the round's latest speech — naby must be the last (R3.11). */
  let lastSpeaker: RoundAgent | undefined;

  // THE ROUND LEDGER (§8.15 R11.2): one step per speech, read by the loop judge
  // and summarised for naby. It starts empty every round (R11.4).
  const ledger = new RoundLedger(input.userText);
  const roundId = input.roundId ?? `${input.sessionId}:${Date.now().toString(36)}`;
  /** The repetition check's latest verdict, shown to naby until the next
   *  speech the check passes. Advice only. */
  let loopHint: RoundLoopVerdict | undefined;
  /** The last verdict of the round, for `round_completed` and the result. */
  let loopVerdict: RoundLoopVerdict | undefined;
  const noteLoop = (verdict: RoundLoopVerdict | undefined) => {
    loopHint = verdict;
    if (!verdict) return;
    loopVerdict = verdict;
    input.log('round_loop_hint', {
      round: roundId,
      loopHint: { kind: verdict.kind, steps: verdict.steps, detail: verdict.detail },
    });
  };
  const party = (a: RoundAgent) => ({ id: a.id, name: a.name });

  // `seq` numbers the round's routing events so a client that replays the
  // stream (a reconnect) can recognise one it already drew.
  let routingSeq = 0;
  const emitRouting = (routing: RoundRoutingEvent) =>
    input.emit({ type: 'system', subtype: 'routing', seq: ++routingSeq, routing });
  const emitSpeaker = (agent: RoundAgent, persona: boolean) =>
    input.emit({
      type: 'system',
      subtype: 'speaker',
      speech: speeches + 1,
      agent: {
        id: agent.id,
        name: agent.name,
        displayName: agent.displayName,
        ...(agent.avatar ? { avatar: agent.avatar } : {}),
        ...(agent.color ? { color: agent.color } : {}),
        persona,
      },
    });

  /** One finished speech into the ledger, and its activity-log row. */
  const recordStep = (
    agent: RoundAgent,
    res: RoundSpeech,
    extra: { targets?: RoundAgent[]; inBrief?: string; outBriefs?: string[] },
  ) => {
    const step = ledger.recordSpeech({
      speaker: party(agent),
      hub: agent.id === hub.id,
      text: res.text,
      ok: res.ok,
      toolCalls: res.toolCalls ?? res.tools?.length ?? 0,
      tools: res.tools ?? [],
      targets: (extra.targets ?? []).map(party),
      ...(extra.inBrief !== undefined ? { inBrief: extra.inBrief } : {}),
      ...(extra.outBriefs ? { outBriefs: extra.outBriefs } : {}),
    });
    input.log('participant_round_step', roundStepLogFields(roundId, step));
  };

  /**
   * R3.11: the round is over. If a participant made the last speech, naby closes
   * it first; otherwise (naby already spoke last, nobody spoke, or the user
   * stopped the run) it simply ends.
   */
  const closeOrEnd = (by: RoundEndReason, stopped?: string): State => {
    if (signal.aborted) return { at: 'END', by: 'abort' };
    if (!lastSpeaker || lastSpeaker.id === hub.id) return { at: 'END', by };
    // THE QUICK WRAP-UP: the routing call said the round is done (`end`, not a
    // failure or a self-stop), the participant's speech finished cleanly, and
    // nothing asked naby anything — so the closing speech would only restate
    // what the user has just read. One fixed line, no model call.
    const line =
      by === 'end' && !stopped && lastOk && settings.quickWrapup && input.sayNabyLine
        ? quickWrapupLine(lastSpeaker, input.userText)
        : undefined;
    return {
      at: 'NABY',
      reason: 'wrapup',
      after: lastSpeaker,
      wrapup: { note: wrapupInstruction(lastSpeaker, stopped), endAs: by, ...(line ? { line } : {}) },
    };
  };

  const hitCap = (cap: { cap: RoundCap; limit: number }, agent?: RoundAgent): State => {
    input.log('participant_cap', {
      cap: cap.cap,
      limit: cap.limit,
      speeches,
      ...(agent ? { agentId: agent.id, agentName: agent.name } : {}),
    });
    // The routing chip draws this line (MAC-M3); the M2 harness pill that used
    // to duplicate it is gone (MAC-M4).
    emitRouting({
      kind: 'end',
      decision: 'cap',
      reason: cap.cap,
      limit: cap.limit,
      ...(agent ? { targetAgentId: agent.id, targetName: agent.name } : {}),
    });
    return { at: 'NABY', reason: 'cap', cap };
  };

  /** ROUTE / ROUTE_FOLLOWUP: naby's structured decision. */
  // ---- THE REVIEW GATE (§8.17) -------------------------------------------
  /** The round's checklist: made once, on the first review, from the request. */
  let checklist: Checklist | null | undefined;
  /** How many times each participant was sent back this round. */
  const revisions = new Map<string, number>();
  const makeChecklist = async (after: RoundAgent): Promise<Checklist | undefined> => {
    if (checklist !== undefined) return checklist ?? undefined;
    try {
      const raw = await input.reviewCall!(
        checklistSystem({ userText: input.userText, recent: input.recent(), participant: after.name }),
      );
      checklist = parseChecklist(raw.text) ?? null;
    } catch (e) {
      checklist = null;
      input.log('participant_review', { round: roundId, step: 'checklist', error: e instanceof Error ? e.message : String(e) });
    }
    return checklist ?? undefined;
  };

  /**
   * The round is about to end on a participant's answer (`end` after it spoke).
   * Check the answer first; fall back to the ordinary close whenever the gate is
   * off or a call fails — the gate advises, it never blocks a reply.
   */
  const reviewOrClose = async (): Promise<State> => {
    const after = lastSpeaker;
    if (
      !settings.reviewGate ||
      !input.reviewCall ||
      !input.sayNabyLine ||
      !after ||
      after.id === hub.id ||
      !lastOk ||
      !lastText.trim() ||
      signal.aborted
    ) {
      return closeOrEnd('end');
    }
    const list = await makeChecklist(after);
    if (!list || signal.aborted) return closeOrEnd('end');
    let verdict: ReviewVerdict | undefined;
    try {
      const raw = await input.reviewCall(
        reviewSystem({ checklist: list, participant: after.name, answer: lastText, userText: input.userText }),
      );
      verdict = parseReview(raw.text, list);
    } catch (e) {
      input.log('participant_review', { round: roundId, step: 'review', agentId: after.id, error: e instanceof Error ? e.message : String(e) });
      return closeOrEnd('end');
    }
    if (!verdict || signal.aborted) {
      input.log('participant_review', { round: roundId, step: 'review', agentId: after.id, error: 'unreadable verdict' });
      return closeOrEnd('end');
    }
    const used = revisions.get(after.id) ?? 0;
    const outcome = verdict.pass ? 'pass' : used < MAX_REVISIONS ? 'revision' : 'unresolved';
    input.log('participant_review', {
      round: roundId,
      agentId: after.id,
      agentName: after.name,
      outcome,
      checklist: list.items,
      results: verdict.results,
      revision: used,
    });
    const name = after.displayName || after.name;
    if (outcome === 'revision') {
      revisions.set(after.id, used + 1);
      const { line, brief } = revisionRequest(after.name, verdict, list, input.userText);
      return { at: 'REVISE', line, item: { agent: after, brief, reason: 'review', decision: 'hub-mention' } };
    }
    // Passed with the quick wrap-up off: naby's own wrap-up, as before.
    if (outcome === 'pass' && !settings.quickWrapup) return closeOrEnd('end');
    const line = outcome === 'pass' ? passLine(name, list, input.userText) : unresolvedLine(name, verdict, list, input.userText);
    return { at: 'NABY', reason: 'wrapup', after, wrapup: { note: wrapupInstruction(after), endAs: 'end', line } };
  };

  /** The last routing call's token use, attached to the event its decision emits. */
  let lastRouteTokens: RouteTokens = { input: 0, output: 0 };
  /** The prefetched first call is offered to the first route only. */
  let prefetchSpent = false;
  const route = async (followup?: { after: RoundAgent; asked: boolean }): Promise<ParticipantRouteDecision> => {
    lastRouteTokens = { input: 0, output: 0 };
    const here = inSession();
    const out = proposals < 1 ? outside() : [];
    // Nothing to choose between: no call at all (R2.1, D13).
    if (here.length === 0 && out.length === 0) {
      return followup && !followup.asked
        ? { action: 'end', reason: 'no-participants' }
        : { action: 'answer', reason: 'no-participants' };
    }
    const hint = loopHint ? roundLoopHintBlock(loopHint) : undefined;
    const system = buildRouteSystem({
      ...(input.hostAbilities ? { hostAbilities: input.hostAbilities } : {}),
      userText: input.userText,
      recent: input.recent(),
      here,
      out,
      progress: ledger.summaryLines(),
      ...(hint ? { loopHint: hint } : {}),
      proposalsEnabled: settings.proposalsEnabled && proposals < 1,
      declined: input.registered.filter((a) => declined.has(a.id)).map((a) => a.name),
      ...(followup ? { followup: { speaker: followup.after.name, asked: followup.asked } } : {}),
    });
    // The prefetched first call stands in only for the identical prompt, once.
    const prefetched =
      !followup && !prefetchSpent && input.prefetchedRoute?.system === system ? input.prefetchedRoute : undefined;
    if (!followup) prefetchSpent = true;
    let raw: RouteCallResult;
    try {
      raw = await (prefetched ? prefetched.result : input.routeCall(system));
    } catch (e) {
      raw = { text: '' };
      input.log('participant_route', {
        decision: 'route',
        error: e instanceof Error ? e.message : String(e),
        ...(followup ? { followup: true } : {}),
      });
    }
    let decision = parseRouteDecision(raw.text, {
      inSession: here.map((a) => a.name),
      outside: out.map((a) => a.name),
    });
    // ROUTE_FOLLOWUP's default is `end` when the participant did not ask naby
    // anything: an unreadable answer there must not buy an extra speech.
    if (followup && decision.reason.startsWith('fallback:')) {
      decision = { action: followup.asked ? 'answer' : 'end', reason: decision.reason };
    }
    // R3.4 (2026-10-28 user decision): a participant that addressed naby is
    // ANSWERED. `end` is not a choice then — naby speaks (or hands it on).
    if (followup?.asked && decision.action === 'end') {
      decision = { action: 'answer', reason: decision.reason };
    }
    lastRouteTokens = { input: raw.inputTokens ?? 0, output: raw.outputTokens ?? 0 };
    input.log('participant_route', {
      decision: 'route',
      action: decision.action,
      ...(decision.target ? { target: decision.target } : {}),
      reason: decision.reason,
      ...(decision.brief ? { brief: decision.brief } : {}),
      ...(followup ? { followup: true, after: followup.after.name, asked: followup.asked } : {}),
      inSession: here.map((a) => a.name),
      offered: out.map((a) => a.name),
      inputTokens: raw.inputTokens ?? 0,
      outputTokens: raw.outputTokens ?? 0,
      ...(prefetched ? { prefetched: true } : {}),
    });
    return decision;
  };

  /** One participant speech, then what it said that matters to the round. */
  const participantSpeak = async (item: DelegateItem): Promise<{ asked: boolean; ok: boolean }> => {
    if (!userRowWritten) {
      input.writeUserRow();
      userRowWritten = true;
    }
    emitRouting({
      kind: 'delegate',
      targetAgentId: item.agent.id,
      targetName: item.agent.name,
      reason: item.reason,
      brief: item.brief,
      decision: item.decision,
      tokens: item.tokens ?? { input: 0, output: 0 },
    });
    emitSpeaker(item.agent, false);
    speeches += 1;
    const res = await input.runParticipantTurn({
      agent: item.agent,
      brief: item.brief,
      reason: item.reason,
      decision: item.decision,
      speech: speeches,
    });
    lastText = res.text;
    lastOk = res.ok;
    lastSpeaker = item.agent;
    // R3.4: a participant may address naby; any other participant it names is
    // IGNORED — the text stays, the hand-off does not happen.
    const others = parseMentions(
      res.text,
      input.registered.filter((a) => a.id !== item.agent.id).map((a) => a.name),
    );
    for (const name of others) {
      const other = find(name);
      input.log('participant_mention_ignored', {
        agentId: item.agent.id,
        agentName: item.agent.name,
        ignored: name,
        ...(other ? { ignoredAgentId: other.id } : {}),
      });
      emitRouting({
        kind: 'end',
        decision: 'ignored-mention',
        ...(other ? { targetAgentId: other.id } : {}),
        targetName: name,
        reason: `@${item.agent.name} addressed @${name}; only naby hands the turn on`,
      });
    }
    const asked = mentionsHub(res.text, hub.name);
    if (asked) {
      emitRouting({
        kind: 'return',
        targetAgentId: hub.id,
        targetName: hub.name,
        reason: 'asked',
        decision: 'route',
      });
    }
    recordStep(item.agent, res, { inBrief: item.brief, ...(asked ? { targets: [hub] } : {}) });
    return { asked, ok: res.ok };
  };

  /** NABY_SPEAK. Returns the participants naby's speech addressed (R3.10). */
  const nabySpeak = async (state: Extract<State, { at: 'NABY' }>): Promise<DelegateItem[]> => {
    if (state.wrapup?.line && input.sayNabyLine) {
      emitSpeaker(hub, true);
      speeches += 1;
      userRowWritten = true;
      await input.sayNabyLine(state.wrapup.line);
      lastText = state.wrapup.line;
      lastOk = true;
      lastSpeaker = hub;
      recordStep(hub, { text: state.wrapup.line, ok: true, toolCalls: 0, tools: [] }, {});
      return [];
    }
    const note = state.wrapup?.note ?? (state.cap ? capInstruction(state.cap.cap, state.cap.limit) : undefined);
    const progress = [roundProgressBlock(ledger.summaryLines()), roundLoopHintBlock(loopHint)]
      .filter(Boolean)
      .join('\n\n');
    let speakInput: NabySpeakInput;
    if (!userRowWritten) {
      speakInput = { reason: state.reason, ...(note ? { note } : {}) };
    } else {
      const content = note ?? followupInstruction(state.after, state.asked === true);
      speakInput = { reason: state.reason, handoff: { content, reason: state.reason } };
    }
    if (progress) speakInput.progress = progress;
    userRowWritten = true;
    emitSpeaker(hub, true);
    speeches += 1;
    const res = await input.runNabyTurn(speakInput);
    lastText = res.text;
    lastOk = res.ok;
    lastSpeaker = hub;
    // Every speech's line-start hand-off runs — a wrap-up's and a limit
    // notice's too (2026-11-26: a wrap-up that handed work on went nowhere).
    const addressed = res.ok ? addressedBy(res.text) : [];
    recordStep(hub, res, {
      ...(addressed.length > 0
        ? { targets: addressed.map((m) => m.agent), outBriefs: addressed.map((m) => m.brief) }
        : {}),
    });
    return addressed;
  };

  /**
   * R3.10: the participants naby's speech just ADDRESSED — `@name` at the start
   * of a line, in the session, not naby itself, outside code. Each gets the
   * paragraph that opens with its name. Mid-sentence mentions are talk ABOUT a
   * participant and hand nothing over.
   */
  const addressedBy = (text: string): DelegateItem[] => {
    const here = inSession();
    if (here.length === 0 || !text) return [];
    const items: DelegateItem[] = [];
    for (const m of parseLeadingMentions(text, here.map((a) => a.name), { hubNames: [hub.name] })) {
      const agent = here.find((a) => a.name === m.name);
      if (!agent || agent.id === hub.id) continue;
      items.push({ agent, brief: m.brief, reason: 'hub-mention', decision: 'hub-mention' });
    }
    return items;
  };

  let state: State;
  // ---- RECEIVE ------------------------------------------------------------
  const mentioned: DelegateItem[] = [];
  for (const name of input.mentions) {
    const agent = find(name);
    if (!agent) continue;
    if (!active.has(agent.id)) {
      // R3.2: registered but not here — the user is told to add it, and the
      // mention is dropped (it is never a silent addition).
      emitRouting({
        kind: 'delegate',
        targetAgentId: agent.id,
        targetName: agent.name,
        reason: 'not-in-session',
        decision: 'not-in-session',
      });
      continue;
    }
    if (!mentioned.some((m) => m.agent.id === agent.id)) {
      mentioned.push({ agent, brief: userMentionBrief(agent), reason: 'user-mention', decision: 'user-mention' });
    }
  }
  if (mentioned.length > 0) {
    // D2: the user already chose — no routing call, the decision is recorded.
    input.log('participant_route', {
      decision: 'user-mention',
      targets: mentioned.map((m) => m.agent.name),
      inputTokens: 0,
      outputTokens: 0,
    });
    state = { at: 'DELEGATE', queue: mentioned };
  } else if (input.hostOwns) {
    // naby's own by construction (a Teams request in a Teams session): no
    // routing call, no participant — naby answers with its own tools.
    input.log('participant_route', { decision: 'host-owns', inputTokens: 0, outputTokens: 0 });
    state = { at: 'NABY', reason: 'answer' };
  } else {
    state = { at: 'ROUTE' };
  }

  let idle = 0;
  let spokenAt = 0;
  let lastSpoke: RoundAgent | undefined;
  while (state.at !== 'END') {
    idle = speeches === spokenAt ? idle + 1 : 1;
    spokenAt = speeches;
    if (idle > MAX_IDLE_TRANSITIONS) {
      state = { at: 'END', by: 'error' };
      break;
    }
    if (signal.aborted) {
      state = { at: 'END', by: 'abort' };
      break;
    }
    switch (state.at) {
      case 'ROUTE': {
        const d = await route(state.followup);
        if (signal.aborted) {
          state = { at: 'END', by: 'abort' };
          break;
        }
        if (d.action === 'end') {
          // `end` is only an ending once somebody has spoken; as the first
          // decision of a round it means naby answers. After a participant, naby
          // still has the last word (R3.11).
          // The review gate (§8.17) checks the answer before the round ends on it.
          state = speeches > 0 ? await reviewOrClose() : { at: 'NABY', reason: 'answer' };
        } else if (d.action === 'delegate' && d.target) {
          const agent = find(d.target)!;
          state = {
            at: 'DELEGATE',
            queue: [
              {
                agent,
                brief: d.brief ?? defaultBrief(agent, d.reason),
                reason: d.reason,
                decision: 'route',
                tokens: lastRouteTokens,
              },
            ],
          };
        } else if (d.action === 'propose' && d.target) {
          state = {
            at: 'PROPOSE',
            agent: find(d.target)!,
            reason: d.reason,
            ...(d.brief ? { brief: d.brief } : {}),
            tokens: lastRouteTokens,
          };
        } else {
          state = state.followup
            ? { at: 'NABY', reason: 'followup', after: state.followup.after, asked: state.followup.asked }
            : { at: 'NABY', reason: 'answer' };
        }
        break;
      }

      case 'PROPOSE': {
        const agent: RoundAgent = state.agent;
        const reason: string = state.reason;
        // R3.9: one proposal per message; R2.4: never propose past the cap —
        // checked BEFORE anything is shown, so the user is never asked a question
        // whose "yes" could not be honoured.
        if (proposals >= 1) {
          state = hitCap({ cap: 'proposals', limit: 1 }, agent);
          break;
        }
        if (active.size >= settings.maxPerSession) {
          state = hitCap({ cap: 'participants', limit: settings.maxPerSession }, agent);
          break;
        }
        proposals += 1;
        emitRouting({
          kind: 'propose',
          targetAgentId: agent.id,
          targetName: agent.name,
          reason,
          decision: 'route',
          tokens: state.tokens ?? { input: 0, output: 0 },
        });
        const outcome = await input.propose(agent, reason);
        input.log('participant_proposal', { agentId: agent.id, agentName: agent.name, reason, decision: outcome });
        if (outcome === 'allow') {
          try {
            input.store.putSessionParticipant(input.sessionId, agent.id, { status: 'active', addedBy: 'naby' });
          } catch {
            /* the roster write failing must not lose the user's answer for this round */
          }
          try {
            input.onJoined?.(agent.id);
          } catch {
            /* bookkeeping only — never the round's problem */
          }
          active.add(agent.id);
          state = {
            at: 'DELEGATE',
            queue: [{ agent, brief: state.brief ?? defaultBrief(agent, reason), reason, decision: 'route' }],
          };
        } else {
          try {
            input.store.putSessionParticipant(input.sessionId, agent.id, { status: 'declined', addedBy: 'naby' });
          } catch {
            /* best effort */
          }
          try {
            input.onDeclined?.(agent.id);
          } catch {
            /* bookkeeping only — never the round's problem */
          }
          declined.add(agent.id);
          state = outcome === 'abort' || signal.aborted ? { at: 'END', by: 'abort' } : { at: 'NABY', reason: 'declined' };
        }
        break;
      }

      case 'DELEGATE': {
        let asked = false;
        let next: State | undefined;
        for (const item of state.queue) {
          if (signal.aborted) {
            next = { at: 'END', by: 'abort' };
            break;
          }
          // R11.3 (2): the same brief to the same participant again. naby chose
          // to send it, so it goes; naby reads the hint on its next decision.
          const repeated = ledger.checkHandoff(party(item.agent), item.brief);
          ledger.recordHandoff(party(item.agent), item.brief);
          const r = await participantSpeak(item);
          lastSpoke = item.agent;
          if (!r.ok) {
            // The participant's turn failed: naby tells the user where that
            // leaves them (R3.11) — the round is still recorded as an error.
            // naby is told the turn failed, or it would treat the (empty or
            // partial) text as a finished answer.
            next = closeOrEnd('error', `@${item.agent.name}'s turn failed before it finished.`);
            break;
          }
          if (r.asked) asked = true;
          // R11.3 (1)(3)(4): judged after every speech — a hint, not a stop.
          noteLoop(ledger.checkSpeech() ?? repeated);
        }
        state = next ?? (lastSpoke ? { at: 'ROUTE', followup: { after: lastSpoke, asked } } : { at: 'NABY', reason: 'answer' });
        break;
      }

      case 'REVISE': {
        // naby's line to the participant, posted as naby's own speech without a
        // model turn, then the participant answers again (§8.17).
        if (!input.sayNabyLine || signal.aborted) {
          state = { at: 'END', by: signal.aborted ? 'abort' : 'end' };
          break;
        }
        emitSpeaker(hub, true);
        speeches += 1;
        userRowWritten = true;
        await input.sayNabyLine(state.line);
        lastText = state.line;
        lastOk = true;
        lastSpeaker = hub;
        recordStep(hub, { text: state.line, ok: true, toolCalls: 0, tools: [] }, {
          targets: [state.item.agent],
          outBriefs: [state.item.brief],
        });
        input.log('participant_route', {
          decision: 'hub-mention',
          from: 'review',
          targets: [state.item.agent.name],
          inputTokens: 0,
          outputTokens: 0,
        });
        state = { at: 'DELEGATE', queue: [state.item] };
        break;
      }

      case 'NABY': {
        const addressed = await nabySpeak(state);
        // R3.10: naby addressed participants at a line start — they answer
        // next, whatever kind of speech it was.
        if (addressed.length > 0 && !signal.aborted && lastOk) {
          noteLoop(ledger.checkSpeech());
          input.log('participant_route', {
            decision: 'hub-mention',
            targets: addressed.map((m) => m.agent.name),
            ...(state.wrapup ? { from: 'wrapup' } : state.reason === 'cap' ? { from: 'cap' } : {}),
            inputTokens: 0,
            outputTokens: 0,
          });
          state = { at: 'DELEGATE', queue: addressed };
          break;
        }
        if (state.wrapup) {
          state = { at: 'END', by: signal.aborted ? 'abort' : lastOk ? state.wrapup.endAs : 'error' };
          break;
        }
        if (signal.aborted || !lastOk || state.reason === 'cap') {
          state = { at: 'END', by: signal.aborted ? 'abort' : !lastOk ? 'error' : 'cap' };
          break;
        }
        state = { at: 'END', by: 'answer' };
        break;
      }
    }
  }

  const endedBy = (state as Extract<State, { at: 'END' }>).by;
  const totals = ledger.summary();
  input.log('round_completed', {
    round: roundId,
    speeches,
    endedBy,
    proposals,
    handoffs: totals.handoffs,
    toolCalls: totals.toolCalls,
    ...(loopVerdict
      ? { loop: { kind: loopVerdict.kind, steps: loopVerdict.steps, detail: loopVerdict.detail, ...(loopVerdict.measure !== undefined ? { measure: loopVerdict.measure } : {}) } }
      : {}),
  });
  return { speeches, endedBy, lastText, lastOk, proposals, ...(loopVerdict ? { loop: loopVerdict } : {}) };
}
