/**
 * Whether a text event should be RENDERED, ACCUMULATED, or both.
 *
 * A streaming engine emits the same words twice by design: once as token deltas
 * (`partial: true`) and once as the finished message. Getting this branch wrong
 * does not fail loudly — it prints the answer twice, or counts every token as a
 * conversational turn, and both look like the model misbehaving rather than like a
 * bug here. So the rule lives in one tested function.
 *
 *   partial delta      → render it, accumulate nothing (the complete event owns
 *                        the transcript copy)
 *   complete message   → accumulate always; render ONLY if no deltas already put
 *                        these words on screen
 *
 * The second line is what makes a non-streaming engine work unchanged: with no
 * partials, the complete event is the only chance to render.
 */
export type TextRenderPlan = {
  /** Emit a `content_block_delta` for this text. */
  render: boolean;
  /** Add to the turn's assistant text and count it as a turn. */
  accumulate: boolean;
  /** The `sawPartial` value the caller should carry forward. */
  sawPartialNext: boolean;
};

export function planTextRender(isPartial: boolean, sawPartial: boolean): TextRenderPlan {
  if (isPartial) return { render: true, accumulate: false, sawPartialNext: true };
  // A complete message closes the block, so the flag resets for the next one — an
  // engine may stream one message and not the next.
  return { render: !sawPartial, accumulate: true, sawPartialNext: false };
}

/**
 * Add one COMPLETE assistant message to a turn's running text, as its own
 * paragraph.
 *
 * Each complete `text` event is a whole message — the words before a tool call,
 * then the words after it. Gluing them back to back made the second message's
 * first line part of the first message's last one, so a hand-off that opened the
 * second message (`@aside …`) was no longer at a line start and went nowhere,
 * although the screen (which draws each message as its own block) showed it
 * there (2026-12-01 field case). The store already keeps each message as its own
 * row; this keeps the in-memory copy — the hand-off parser's input, the stop
 * decision's input, the turn's `result` — the same shape.
 */
export function appendAssistantBlock(acc: string, text: string): string {
  if (!acc) return text;
  if (!text) return acc;
  const trailing = /\n*$/u.exec(acc)![0].length;
  const leading = /^\n*/u.exec(text)![0].length;
  const missing = Math.max(0, 2 - trailing - leading);
  return acc + '\n'.repeat(missing) + text;
}
