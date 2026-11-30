// packages/feature/agent/src/client/composerDrafts.ts
//
// WHICH TABS HAVE AN UNSENT MESSAGE IN THE COMPOSER (2026-11-30).
//
// Field report: "메시지 입력 중에 실수로 Cmd+W 를 눌러 세션이 닫히는 경우가 있다."
// The composer's text is local state inside ChatInput, and Cmd+W is handled by
// the tab host (workspace TabManager), which cannot see it. So each composer
// says here whether it holds something, keyed by its tab id, and the tab host
// asks before closing.
//
// A plain module-level set, not React state: the tab host reads it once, at the
// moment the key is pressed, and nothing needs to re-render when it changes.
// The tab host and every chat in a project live in the same iframe, so they
// share this module.

const withDraft = new Set<string>();

/** Is there typed text (or an attached image) in this tab's composer? */
export function hasComposerDraft(tabId: string | undefined | null): boolean {
  return !!tabId && withDraft.has(tabId);
}

/** Called by the composer whenever what it holds changes. */
export function setComposerDraft(tabId: string, has: boolean): void {
  if (has) withDraft.add(tabId);
  else withDraft.delete(tabId);
}

/** What counts as a draft worth warning about: anything but whitespace, or an image. */
export function isComposerDraft(text: string, imageCount: number): boolean {
  return text.trim().length > 0 || imageCount > 0;
}
