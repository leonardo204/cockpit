import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasComposerDraft, hasSessionWork, isComposerDraft, setComposerDraft, setSessionWork } from './composerDrafts';

/**
 * CMD/CTRL+W ASKS BEFORE CLOSING A TAB WITH AN UNSENT MESSAGE (2026-11-30).
 * Field report: a half-typed message was lost to a stray Cmd+W. The composer
 * says here whether it holds something; the tab host asks before closing.
 */

describe('the registry', () => {
  it('tracks each tab on its own and forgets a tab that is cleared', () => {
    expect(hasComposerDraft('tab-a')).toBe(false);
    setComposerDraft('tab-a', true);
    setComposerDraft('tab-b', false);
    expect(hasComposerDraft('tab-a')).toBe(true);
    expect(hasComposerDraft('tab-b')).toBe(false);
    setComposerDraft('tab-a', false);
    expect(hasComposerDraft('tab-a')).toBe(false);
    expect(hasComposerDraft(undefined)).toBe(false);
    expect(hasComposerDraft('')).toBe(false);
  });

  it('counts text other than whitespace, or an attached image, as a draft', () => {
    expect(isComposerDraft('', 0)).toBe(false);
    expect(isComposerDraft('  \n\t', 0)).toBe(false);
    expect(isComposerDraft('안녕', 0)).toBe(true);
    expect(isComposerDraft('', 1)).toBe(true);
  });
});

describe('the composer reports it (source facts)', () => {
  const input = readFileSync(join(__dirname, 'ChatInput.tsx'), 'utf8');
  const chat = readFileSync(join(__dirname, 'Chat.tsx'), 'utf8');

  it('ChatInput reports whether it holds text or images, and clears it when it goes away', () => {
    expect(input).toContain('const holdsDraft = isComposerDraft(input, images.length + files.length);');
    expect(input).toContain('setComposerDraft(draftKey, holdsDraft);');
    expect(input).toContain('return () => setComposerDraft(draftKey, false);');
  });

  it("a tab's chat keys it by the tab id; the selection popup (no tab) does not report", () => {
    expect(chat).toContain('draftKey={ephemeral ? undefined : tabId}');
  });
});

describe('the session-work registry (2026-12-01)', () => {
  it('a tab holds work only while it says so; tabs are independent', () => {
    expect(hasSessionWork('w1')).toBe(false);
    setSessionWork('w1', true);
    expect(hasSessionWork('w1')).toBe(true);
    expect(hasSessionWork('w2')).toBe(false);
    setSessionWork('w1', false);
    expect(hasSessionWork('w1')).toBe(false);
  });

  it('no tab id is never work', () => {
    expect(hasSessionWork(undefined)).toBe(false);
    expect(hasSessionWork(null)).toBe(false);
    expect(hasSessionWork('')).toBe(false);
  });
});
