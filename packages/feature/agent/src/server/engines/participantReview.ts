/**
 * THE REVIEW GATE (multi-agent-chat §8.17, 2026-12-18 user request).
 *
 * When a round is about to end on a participant's answer, naby used to close it
 * with one fixed line ("위 X의 답변을 확인해 주세요") — a pass-through. Now it
 * checks the answer against what the user asked first, on a cheap model:
 *
 *   1. a CHECKLIST of 2-5 things the answer must do, from the user's request
 *      (one call per round, reused for every review in it);
 *   2. a REVIEW of the answer against the checklist (one call per answer);
 *   3. pass → one line saying it was checked; fail → naby tells the participant
 *      what is missing and the participant answers again, at most
 *      MAX_REVISIONS times; still failing → naby tells the user what is missing.
 *
 * No summary of the answer — the user has read it. Every line here is fixed
 * text around the review's own findings, so no main-model turn is spent.
 *
 * Pure: prompts, parsing and wording. The round (participantRound.ts) makes
 * the calls; a call that fails or answers unreadably leaves the round to close
 * the way it did before (the gate advises; it never blocks a reply).
 */

/** How many times one participant is sent back in one round. */
export const MAX_REVISIONS = 2;
/** The longest answer text the review sees (characters, from the end). */
export const REVIEW_ANSWER_MAX = 12_000;
const ITEM_MAX = 200;

export type Checklist = { items: string[] };

export type ReviewItem = { item: number; met: boolean; why: string };

export type ReviewVerdict = {
  pass: boolean;
  results: ReviewItem[];
  /** What the participant should do next, when it did not pass. */
  feedback: string;
};

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** The first JSON object in `text` (models wrap it in prose or a fence). */
function firstJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

export function checklistSystem(input: {
  userText: string;
  recent: { speaker: string; text: string }[];
  participant: string;
}): string {
  const context = input.recent
    .slice(-6)
    .map((m) => `${m.speaker}: ${clip(m.text, 400)}`)
    .join('\n');
  return [
    'You write the acceptance checklist for one answer in a chat.',
    `The user asked a participant, @${input.participant}, to handle their latest message. Before the answer is shown as done, it will be checked against your list.`,
    '',
    'Write 2 to 5 items. Each item is one thing the answer must do for THIS request, checkable by reading the answer alone:',
    '- what the user explicitly asked for (each distinct ask is an item);',
    '- a constraint they stated (scope, format, language, length, sources, a deadline);',
    '- for research or factual work: claims backed by a source or reasoning shown.',
    'Do not add generic quality items ("clear", "well written") or anything the user did not ask for.',
    'Write each item in the language of the user\'s message, as a short phrase.',
    '',
    'Reply with JSON only: {"items": ["...", "..."]}',
    '',
    context ? `Recent conversation (oldest first):\n${context}\n` : '',
    `The user's latest message:\n${clip(input.userText, 2000)}`,
  ]
    .filter((l) => l !== undefined)
    .join('\n');
}

export function parseChecklist(text: string): Checklist | undefined {
  const o = firstJson(text) as { items?: unknown } | undefined;
  if (!o || !Array.isArray(o.items)) return undefined;
  const items = o.items
    .filter((i): i is string => typeof i === 'string' && i.trim().length > 0)
    .map((i) => clip(i, ITEM_MAX))
    .slice(0, 5);
  return items.length > 0 ? { items } : undefined;
}

export function reviewSystem(input: { checklist: Checklist; participant: string; answer: string; userText: string }): string {
  const answer = input.answer.length > REVIEW_ANSWER_MAX ? `…${input.answer.slice(-REVIEW_ANSWER_MAX)}` : input.answer;
  return [
    `You check @${input.participant}'s answer against an acceptance checklist. Judge only what the answer itself shows.`,
    'An item is met when the answer clearly does it. Partly done, promised for later, or only claimed without the substance is NOT met.',
    'Be fair: do not fail an item for style, and do not invent requirements beyond the checklist.',
    '',
    'Reply with JSON only:',
    '{"results": [{"item": 1, "met": true, "why": "one short line"}, ...], "feedback": "..."}',
    '- one result per checklist item, in order, numbered from 1;',
    '- "why": for an unmet item, what exactly is missing; for a met item, a few words;',
    '- "feedback": when any item is unmet, a direct instruction to the participant saying what to add or fix (further research, a missing part, a correction). Empty when all are met.',
    'Write "why" and "feedback" in the language of the user\'s message.',
    '',
    `The user's request:\n${clip(input.userText, 1500)}`,
    '',
    `Checklist:\n${input.checklist.items.map((it, i) => `${i + 1}. ${it}`).join('\n')}`,
    '',
    `@${input.participant}'s answer:\n${answer}`,
  ].join('\n');
}

export function parseReview(text: string, checklist: Checklist): ReviewVerdict | undefined {
  const o = firstJson(text) as { results?: unknown; feedback?: unknown } | undefined;
  if (!o || !Array.isArray(o.results)) return undefined;
  const results: ReviewItem[] = [];
  for (const r of o.results as { item?: unknown; met?: unknown; why?: unknown }[]) {
    if (!r || typeof r !== 'object') continue;
    const item = typeof r.item === 'number' ? Math.round(r.item) : results.length + 1;
    if (item < 1 || item > checklist.items.length || results.some((x) => x.item === item)) continue;
    if (typeof r.met !== 'boolean') return undefined;
    results.push({ item, met: r.met, why: typeof r.why === 'string' ? clip(r.why, ITEM_MAX) : '' });
  }
  // Every item must be judged; a partial verdict is unreadable, not a pass.
  if (results.length !== checklist.items.length) return undefined;
  results.sort((a, b) => a.item - b.item);
  const pass = results.every((r) => r.met);
  const feedback = typeof o.feedback === 'string' ? clip(o.feedback, 800) : '';
  return { pass, results, feedback: pass ? '' : feedback };
}

// ---------------------------------------------------------------------------
// What naby says
// ---------------------------------------------------------------------------

function korean(userText: string): boolean {
  return /[가-힣]/.test(userText);
}

function unmetLines(v: ReviewVerdict, checklist: Checklist): string[] {
  return v.results
    .filter((r) => !r.met)
    .map((r) => `- ${checklist.items[r.item - 1]}${r.why ? `: ${r.why}` : ''}`);
}

/** The answer met every item: one line, no summary. */
export function passLine(name: string, checklist: Checklist, userText: string): string {
  const n = checklist.items.length;
  return korean(userText)
    ? `위 ${name}의 답변을 요청 기준 ${n}개로 확인했어요. 모두 충족해요.`
    : `I checked ${name}'s answer above against ${n} points from your request. It meets all of them.`;
}

/**
 * Sent back to the participant. Starts with `@name` on purpose: it IS a
 * hand-off, and the chat draws it as one. `brief` is what the participant gets.
 */
export function revisionRequest(
  agentName: string,
  v: ReviewVerdict,
  checklist: Checklist,
  userText: string,
): { line: string; brief: string } {
  const unmet = unmetLines(v, checklist);
  const ko = korean(userText);
  const head = ko
    ? `@${agentName} 답변을 요청 기준으로 확인했는데, 아래가 아직 부족해요.`
    : `@${agentName} I checked your answer against the request, and these are still missing:`;
  const ask = v.feedback || (ko ? '부족한 부분을 보완해서 다시 답해 주세요.' : 'Please address them and answer again.');
  const line = [head, ...unmet, '', ask].join('\n');
  const brief =
    'naby checked your answer against the user\'s request and sends it back. Missing:\n' +
    unmet.join('\n') +
    `\n\nWhat to do: ${ask}\n` +
    'Answer the user again with the gaps filled. Keep what was already right; do not repeat it at length.';
  return { line, brief };
}

/** Still failing after the last revision: tell the user what is missing, and stop. */
export function unresolvedLine(name: string, v: ReviewVerdict, checklist: Checklist, userText: string): string {
  const unmet = unmetLines(v, checklist);
  return korean(userText)
    ? [`위 ${name}의 답변을 요청 기준으로 확인했어요. 다시 요청했지만 아래는 아직 채워지지 않았어요.`, ...unmet, '', '이 부분이 필요하면 이어서 요청해 주세요.'].join('\n')
    : [`I checked ${name}'s answer above against your request. After asking again, these are still missing:`, ...unmet, '', 'Ask again if you need them.'].join('\n');
}
