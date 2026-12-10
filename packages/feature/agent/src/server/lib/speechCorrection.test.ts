import { describe, it, expect } from 'vitest';
import { correctSpeechTranscript, speechMetaFrom, SPEECH_CORRECTION_ENABLED_KEY, SPEECH_GLOSSARY_KEY } from './speechCorrection';
import { toChatMessages } from '../api/session/toChatMessages';
import type { RuntimeMessage } from '../engines/naby';

/**
 * THE SPEECH CORRECTION CALL (specs/speech-input.md §5): it never fails a send,
 * it only replaces the dictated text when the rules allow, and the dictated
 * original survives a reload of the transcript.
 */

type Captured = { system?: string; user?: string; model?: string };

/** A backend whose engine replies with `reply` (or throws / hangs). */
function backend(reply: string | Error | 'hang', captured: Captured = {}) {
  return async () => ({
    label: 'fake',
    model: { providerId: 'anthropic', model: 'claude-haiku-5-5' },
    engine: {
      async *run(args: { system?: string; messages: { content: string }[]; model: { model: string }; signal?: AbortSignal }) {
        captured.system = args.system;
        captured.user = args.messages[0]?.content;
        captured.model = args.model.model;
        if (reply === 'hang') {
          await new Promise((_, reject) => args.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
        }
        if (reply instanceof Error) throw reply;
        yield { kind: 'text', role: 'assistant', text: reply as string, partial: false };
        yield { kind: 'result', usage: { inputTokens: 10, outputTokens: 5 } };
      },
    } as never,
  });
}

function store(settings: Record<string, string> = {}, messages: RuntimeMessage[] = []) {
  return { getSetting: (k: string) => settings[k], getMessages: () => messages } as never;
}

const DICTATED = '콘플루언스에 있는 에스 에스 오 티 문서를 요약해서 지라 티켓으로 만들어줘.';
const FIXED = 'Confluence에 있는 SSOT 문서를 요약해서 Jira 티켓으로 만들어줘.';

describe('correctSpeechTranscript', () => {
  it('applies a correction that passes the rules, on Haiku, with context', async () => {
    const cap: Captured = {};
    const r = await correctSpeechTranscript(
      { text: DICTATED, sessionId: 's1', cwd: '/work/naby' },
      {
        store: store({ [SPEECH_GLOSSARY_KEY]: '[{"written":"SSOT","heard":["에스 에스 오 티"]}]' }, [
          { role: 'user', content: '지난주 회의록 봤어?' },
          { role: 'assistant', content: '네, 봤습니다.' },
        ]),
        resolve: backend(`<corrected>${FIXED}</corrected>`, cap),
      },
    );
    expect(r).toMatchObject({ text: FIXED, status: 'applied' });
    expect(cap.model).toBe('claude-haiku-5-5');
    expect(cap.user).toContain('SSOT (heard as: 에스 에스 오 티)');
    expect(cap.user).toContain('naby'); // project name from cwd
    expect(cap.user).toContain('user: 지난주 회의록 봤어?');
    expect(cap.user).toContain(`<transcript>\n${DICTATED}\n</transcript>`);
  });

  it('reports unchanged when the model returns the text as is', async () => {
    const r = await correctSpeechTranscript({ text: '오늘 회의록 정리해줘.' }, { store: store(), resolve: backend('<corrected>오늘 회의록 정리해줘.</corrected>') });
    expect(r).toMatchObject({ text: '오늘 회의록 정리해줘.', status: 'unchanged' });
  });

  it('sends the dictated text when the model answered instead of correcting', async () => {
    const r = await correctSpeechTranscript(
      { text: '이번 분기 매출 정리해줘.' },
      { store: store(), resolve: backend('<corrected>네, 이번 분기 매출을 정리하겠습니다. 데이터 위치를 알려 주세요.</corrected>') },
    );
    expect(r.status).toBe('fallback');
    expect(r.text).toBe('이번 분기 매출 정리해줘.');
  });

  it('sends the dictated text on a reply without the fence, an error, or a timeout', async () => {
    const s = store();
    for (const reply of ['Confluence 문서 요약', new Error('401'), 'hang'] as const) {
      const r = await correctSpeechTranscript({ text: DICTATED }, { store: s, resolve: backend(reply), timeoutMs: 50 });
      expect(r).toMatchObject({ text: DICTATED, status: 'fallback' });
    }
  });

  it('skips without a backend, when turned off, and for an empty text', async () => {
    expect((await correctSpeechTranscript({ text: DICTATED }, { store: store(), resolve: async () => undefined })).status).toBe('skipped');
    expect(
      (await correctSpeechTranscript({ text: DICTATED }, { store: store({ [SPEECH_CORRECTION_ENABLED_KEY]: '0' }), resolve: backend(`<corrected>${FIXED}</corrected>`) })).status,
    ).toBe('skipped');
    expect((await correctSpeechTranscript({ text: '  ' }, { store: store(), resolve: backend('x') })).status).toBe('skipped');
  });
});

describe('speechMetaFrom', () => {
  it('accepts a well-formed field and refuses anything else', () => {
    expect(speechMetaFrom({ raw: '지라', status: 'applied' })).toEqual({ raw: '지라', status: 'applied' });
    expect(speechMetaFrom({ raw: '', status: 'applied' })).toBeUndefined();
    expect(speechMetaFrom({ raw: 'x', status: 'pending' })).toBeUndefined();
    expect(speechMetaFrom({ raw: 'x'.repeat(9000), status: 'applied' })).toBeUndefined();
    expect(speechMetaFrom('x')).toBeUndefined();
  });
});

describe('toChatMessages — a dictated row', () => {
  it('keeps the original and the status on the user bubble', () => {
    const chat = toChatMessages([
      { role: 'user', content: FIXED, speech: { raw: DICTATED, status: 'applied' } },
      { role: 'user', content: '타이핑한 문장' },
    ] as RuntimeMessage[]);
    expect(chat[0]).toMatchObject({ role: 'user', content: FIXED, speech: { raw: DICTATED, status: 'applied' } });
    expect(chat[1]!.speech).toBeUndefined();
  });
});
