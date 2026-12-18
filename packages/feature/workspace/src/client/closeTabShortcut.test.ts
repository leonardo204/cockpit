import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Cmd/Ctrl+W closes the ACTIVE session tab, not the window.
 *
 * The other half of this contract lives in the Electron main process
 * (electron/menu.ts in the naby repo): the application menu deliberately does
 * not bind Cmd+W to "close window", which is the only reason the key event
 * ever reaches the DOM handler asserted here. jsdom can't see any of that —
 * these are source guards, like the sidebar-clipping and background-job ones.
 */

const CLIENT = __dirname;
const read = (name: string) => readFileSync(join(CLIENT, name), 'utf8');

describe('Cmd/Ctrl+W — close the active tab', () => {
  it('the tab host handles the key and closes the active tab', () => {
    const src = read('TabManager.tsx');
    const branch = /if \(e\.key === 'w'\) \{[\s\S]*?\}/.exec(src)?.[0];
    expect(branch, "the 'w' branch was removed — Cmd+W would close nothing").toBeDefined();
    // Swallow the browser default; close through the same ref indirection the
    // other shortcuts use, so the single stable listener never goes stale.
    expect(branch).toContain('e.preventDefault()');
    // It closes through the asking path (requestCloseTab), which closes through
    // the ref indirection.
    expect(branch).toContain('requestCloseTab(activeId)');
    expect(src).toContain('activeTabIdRef.current = activeTabId');
    expect(src).toContain('closeTabRef.current = closeTab');
    // And the branch sits inside the modifier-guarded listener (meta/ctrl only).
    expect(src).toMatch(/if \(!\(e\.metaKey \|\| e\.ctrlKey\) \|\| e\.shiftKey \|\| e\.altKey\) return;/);
  });

  it('closing the last tab goes home instead of leaving a dead window', () => {
    // The behaviour Cmd+W leans on for its "last tab → home screen" half:
    // closeTab leaves a fresh blank tab and tells the parent to show home.
    const src = read('useTabState.ts');
    const closer = /const closeTab = useCallback[\s\S]*?\n  \}, \[/.exec(src)?.[0];
    expect(closer, 'closeTab was reshaped — re-point this guard').toBeDefined();
    expect(closer).toContain('newTabs.length === 0');
    expect(closer).toContain('publishTopic(Topics.GoHome');
  });
});

describe('closing a tab with an unsent message asks first — Cmd/Ctrl+W and the × button (2026-11-30)', () => {
  const src = read('TabManager.tsx');
  const start = src.indexOf('const requestCloseTab = useCallback(');
  const fn = src.slice(start, src.indexOf('}, []);', start));

  it('closes straight away only when the composer holds nothing and the session has no work (2026-12-01)', () => {
    expect(fn).toContain('const draft = hasComposerDraft(tabId);');
    expect(fn).toMatch(/if \(!draft && !hasSessionWork\(tabId\)\) \{\s*closeTabRef\.current\(tabId\);\s*return;\s*\}/);
  });

  it('in the desktop window a tab with work says delete; otherwise an unsent message keeps its own words (2026-12-18)', () => {
    expect(fn).toContain('const deletes = isDesktopApp() && hasSessionWork(tabId);');
    expect(fn).toContain("const k = deletes ? 'closeDelete' : draft ? 'closeDraft' : 'closeWork';");
  });

  it('otherwise asks once, with Cancel focused, and closes only on yes', () => {
    expect(fn).toContain('if (closeAskingRef.current) return;');
    expect(fn).toContain('confirm(tr(`tabBar.${k}Message`)');
    expect(fn).toContain('focusCancel: true');
    expect(fn).toMatch(/if \(agreed && tabsRef\.current\.some\(\(tab\) => tab\.id === tabId\)\) closeTabRef\.current\(tabId\);/);
    expect(fn).toContain('closeAskingRef.current = false;');
  });

  it('both the shortcut and the tab bar close through it', () => {
    const k = src.indexOf("if (e.key === 'w') {");
    expect(src.slice(k, src.indexOf("if (e.key === 't') {", k))).toContain('requestCloseTab(activeId)');
    expect(src).toContain('onCloseTab={requestCloseTab}');
    expect(src).not.toContain('onCloseTab={closeTab}');
  });

  it('the dialog has its words in both languages', () => {
    for (const lang of ['en', 'ko']) {
      const dict = JSON.parse(readFileSync(join(CLIENT, `../../../../shared/i18n/locales/${lang}.json`), 'utf8'));
      for (const k of ['closeDraftTitle', 'closeDraftMessage', 'closeDraftConfirm', 'closeDraftCancel', 'closeWorkTitle', 'closeWorkMessage', 'closeWorkConfirm', 'closeWorkCancel']) {
        expect(dict.tabBar[k], `${lang} tabBar.${k}`).toBeTruthy();
      }
    }
  });

  it('confirm() with focusCancel focuses Cancel and lets Enter cancel', () => {
    const toast = readFileSync(join(CLIENT, '../../../../shared/ui/src/Toast.tsx'), 'utf8');
    expect(toast).toContain('cleanup(!focusCancel);');
    expect(toast).toContain('((focusCancel ? cancelBtn : confirmBtn) as HTMLButtonElement).focus();');
  });
});

describe('a chat with messages tells the tab host it holds work (2026-12-01)', () => {
  const chat = readFileSync(join(CLIENT, '../../../agent/src/client/Chat.tsx'), 'utf8');

  it('any user or assistant message counts, a system notice alone does not; the popup reports nothing; unmount clears it', () => {
    expect(chat).toContain("const holdsWork = messages.some((m) => m.role !== 'system');");
    expect(chat).toContain('const workKey = ephemeral ? undefined : tabId;');
    expect(chat).toContain('setSessionWork(workKey, holdsWork);');
    expect(chat).toContain('return () => setSessionWork(workKey, false);');
  });
});
