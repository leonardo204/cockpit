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

// WHICH TABS HOLD A CONVERSATION (2026-12-01).
//
// Field request: "세션 내에 작업한 내역이 있으면 경고창을 띄워주세요. 입력 텍스트가
// 없더라도 실수 방지가 필요해보입니다." So a tab whose chat shows any message — a
// new session that has been used, or a past session opened in it — asks before
// closing too. Only a fresh, untouched session closes silently. Same shape and
// same reason as the draft set above: the chat owns its messages, the tab host
// only needs a yes/no at the moment of closing.

const withWork = new Set<string>();

/** Does this tab's chat hold any message (work done in the session)? */
export function hasSessionWork(tabId: string | undefined | null): boolean {
  return !!tabId && withWork.has(tabId);
}

/** Called by the chat whenever whether it holds messages changes. */
export function setSessionWork(tabId: string, has: boolean): void {
  if (has) withWork.add(tabId);
  else withWork.delete(tabId);
}
