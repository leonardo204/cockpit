import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MobileChatInput } from './mobile/MobileChatInput';

/**
 * device-handoff DH-4 — the composers are wired to the shared server draft.
 *
 * The behaviour (debounce, flush, fill-on-open, the R15 receive rule) is proven
 * on the controller (draftSyncController.test.ts); this repo has no DOM for
 * vitest, so here the rendered half checks the phone composer still draws with
 * a session, and the source half checks each composer hands the right things
 * to `useSessionDraft`, in the house style of composerHistoryWiring.test.ts.
 */

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const noop = () => {};

describe('MobileChatInput with a shared draft', () => {
  it('renders an empty composer before the draft arrives', () => {
    const html = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <MobileChatInput onSend={noop} draftSessionId="s1" />
      </I18nextProvider>,
    );
    expect(html).toContain('<textarea');
    expect(html).not.toContain('undefined');
  });

  it('edits the text only and writes the kept files back (R17)', () => {
    const src = read('mobile/MobileChatInput.tsx');
    expect(src).toContain('useSessionDraft({');
    expect(src).toContain('sessionId: draftSessionId');
    expect(src).toContain('files: keptFiles');
    expect(src).toContain('setKeptFiles(');
    // A send drops the text but keeps the files the phone cannot send.
    expect(src).toContain("markSent({ text: '', files: keptFiles })");
  });

  it('is given the session it shows', () => {
    // '' is a new conversation (specs/mobile-ui.md §6): no draft until it exists.
    expect(read('mobile/MobileChat.tsx')).toContain('draftSessionId={initialSessionId || undefined}');
  });
});

describe('ChatInput with a shared draft', () => {
  const src = read('ChatInput.tsx');

  it('mirrors text and file paths, never images (R16)', () => {
    const call = /useSessionDraft\(\{[\s\S]*?\}\);/.exec(src);
    expect(call, 'useSessionDraft call moved').not.toBeNull();
    expect(call![0]).toContain('sessionId: draftSessionId');
    expect(call![0]).toContain('text: input');
    expect(call![0]).toContain('files: draftFiles');
    expect(call![0]).not.toMatch(/images/);
    expect(src).toContain('const draftFiles = useMemo(() => draftFilesFrom(files), [files]);');
  });

  it('drops the draft after a send or an enqueue (R13)', () => {
    const send = /const handleSend = useCallback\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\);/.exec(src);
    expect(send, 'handleSend moved').not.toBeNull();
    const body = send![0];
    expect(body.indexOf('markDraftSent()')).toBeGreaterThan(body.indexOf('(running ? onQueue! : onSend)('));
    expect(body).toMatch(/\[[^\]]*markDraftSent[^\]]*\]\);$/);
  });

  it('keeps the queue hand-back path appending, untouched by the draft', () => {
    expect(src).toContain('const next = appendToDraft(inputRef.current, restoredText);');
  });

  it('a stable apply callback (ChatInput is memo’d and hot)', () => {
    expect(src).toMatch(/const applyServerDraft = useCallback\(\(d: DraftSnapshot\) => \{[\s\S]*?\}, \[\]\);/);
  });

  it('is given the live session, and none in the popup (R11)', () => {
    expect(read('Chat.tsx')).toContain('draftSessionId={ephemeral ? undefined : liveSessionId || undefined}');
  });
});

describe('useSessionDraft', () => {
  const src = read('useSessionDraft.ts');
  it('flushes on page leave with keepalive and listens for draft pushes (R12, R15)', () => {
    expect(src).toContain("window.addEventListener('pagehide', onHide)");
    expect(src).toContain("document.visibilityState === 'hidden'");
    expect(src).toContain('flush(true)');
    expect(src).toContain("useWebSocket({ url: '/ws/global-state', onMessage: onGlobalState, enabled: !!sid })");
  });
  it('goes through the Effect client, never a bare fetch', () => {
    expect(src).not.toMatch(/\bfetch\(/);
    expect(src).toContain("from './effect/sessionDraftClient'");
  });
});
