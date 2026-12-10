'use client';

import { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect, type KeyboardEvent } from 'react';
import { Send, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EMPTY_DRAFT, type DraftSnapshot } from '../draftSync';
import { useSessionDraft } from '../useSessionDraft';
import { useSpeechInput } from '../speech/useSpeechInput';
import { SpeechControls } from '../speech/SpeechControls';
import { DEFAULT_ENDPOINT, joinTranscript } from '../speech/speechEndpoint';
import { useSpeechSettings } from '../speech/speechSettings';
import { isDictatedDraft, markDictatedDraft } from '../speech/dictatedDraft';
import { precorrectSpeech } from '../speech/speechCorrection';

// Minimal touch-friendly composer for the mobile chat (/m).
// Text + voice + send + stop only — no image paste, no slash menu, no desktop
// toolbar. Voice input (specs/speech-input.md §3.6) works here through the
// browser bridge: a phone over Tailscale records, the office PC transcribes.
// Slash text (e.g. skill commands) is sent verbatim and handled by the agent.
interface MobileChatInputProps {
  /** `meta.speech`: the text holds dictation — correct it before sending (§5). */
  onSend: (content: string, meta?: { speech?: boolean }) => void;
  onStop: () => void;
  // True while a run is active (this session is streaming or running elsewhere).
  isRunning: boolean;
  // True when sending is not allowed (mirrors isRunning; kept explicit for clarity).
  disabled: boolean;
  /** The session whose shared draft this composer edits (device-handoff R17). */
  draftSessionId?: string;
}

const NO_FILES: readonly string[] = EMPTY_DRAFT.files;

export function MobileChatInput({ onSend, onStop, isRunning, disabled, draftSessionId }: MobileChatInputProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  // The phone edits only the text of the session's shared draft. File paths an
  // office screen attached are kept as they are, unseen, and written back with
  // every save so editing here never drops them (R17).
  const [keptFiles, setKeptFiles] = useState<readonly string[]>(NO_FILES);
  const applyServerDraft = useCallback((d: DraftSnapshot) => {
    setInput(d.text);
    setKeptFiles(d.files.length > 0 ? d.files : NO_FILES);
  }, []);
  const { markSent } = useSessionDraft({
    sessionId: draftSessionId,
    text: input,
    files: keptFiles,
    apply: applyServerDraft,
  });
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow the textarea up to a few lines.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  // -- voice input --------------------------------------------------------
  const dictatedRef = useRef(false);
  const hadTextRef = useRef(false);
  useEffect(() => {
    const hasText = !!input.trim();
    const hadText = hadTextRef.current;
    hadTextRef.current = hasText;
    if (!hasText) {
      dictatedRef.current = false;
      if (hadText) markDictatedDraft(draftSessionId, false);
    } else if (!dictatedRef.current && isDictatedDraft(draftSessionId)) {
      dictatedRef.current = true;
    }
  }, [input, draftSessionId]);
  const baseRef = useRef('');
  const sendAfterRef = useRef(false);
  const [pendingSend, setPendingSend] = useState(false);
  const { settings: speechSettings } = useSpeechSettings();
  const autoSendRef = useRef(speechSettings.autoSend);
  autoSendRef.current = speechSettings.autoSend;
  const onSpeechFinal = useCallback(
    (text: string) => {
      const next = joinTranscript(baseRef.current, text);
      if (text.trim()) {
        dictatedRef.current = true;
        markDictatedDraft(draftSessionId, true);
        // Correct in the background now, not after Send (speech-input §5.3).
        precorrectSpeech(next, { sessionId: draftSessionId });
      }
      setInput(next);
      if ((autoSendRef.current || sendAfterRef.current) && text.trim()) setPendingSend(true);
      sendAfterRef.current = false;
    },
    [draftSessionId],
  );
  const speechEndpoint = useMemo(() => ({ ...DEFAULT_ENDPOINT, silenceMs: speechSettings.silenceMs }), [speechSettings.silenceMs]);
  const speech = useSpeechInput({ onFinal: onSpeechFinal, endpoint: speechEndpoint, deviceId: speechSettings.micDeviceId });
  const speechLive = speech.phase !== 'idle';
  // No hover on a phone, so warm the engine when the composer appears (and on
  // focus): the first recording otherwise waits for the model to load.
  const prewarmSpeech = speech.prewarm;
  useEffect(() => {
    prewarmSpeech();
  }, [prewarmSpeech, speech.status?.model]);
  useEffect(() => {
    if (speech.phase === 'starting') baseRef.current = input;
  }, [speech.phase]);

  const submit = useCallback(() => {
    const content = input.trim();
    if (!content || disabled) return;
    const meta = dictatedRef.current ? { speech: true } : undefined;
    dictatedRef.current = false;
    onSend(content, meta);
    // R13: the text went out. Files the phone cannot send stay in the draft
    // for the screen that attached them (R17).
    markSent({ text: '', files: keptFiles });
    setInput('');
  }, [input, disabled, onSend, markSent, keptFiles]);

  useEffect(() => {
    if (!pendingSend) return;
    setPendingSend(false);
    submit();
  }, [pendingSend, submit]);

  // Mobile-first: plain Enter inserts a newline (the soft-keyboard return key
  // must NOT send), sending is the explicit button. Cmd/Ctrl+Enter stays as a
  // send shortcut for users on a hardware keyboard.
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }, [submit]);

  const speechHint = !speechLive
    ? null
    : !speech.micOpen
      ? t('speech.openingMic', { defaultValue: 'Opening the microphone…' })
      : speech.phase === 'starting'
        ? t('speech.preparing', { defaultValue: 'Preparing speech recognition… you can start talking now.' })
        : speech.phase === 'finishing'
          ? null
          : t('speech.listening', { defaultValue: 'Listening…' });

  return (
    <div className="border-t border-border bg-card">
    {speechHint && (
      // Tells the speaker WHEN to start: before the mic is open nothing is heard.
      <div className="px-4 pt-1.5 text-xs text-muted-foreground" data-testid="speech-mobile-hint">
        🎤 {speechHint}
      </div>
    )}
    <div className="flex items-end gap-2 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <textarea
        ref={textareaRef}
        // While recording, the draft shows what is being transcribed (read-only).
        value={speechLive ? joinTranscript(baseRef.current, speech.committed + speech.tentative) : input}
        readOnly={speechLive}
        onChange={(e) => setInput(e.target.value)}
        onFocus={prewarmSpeech}
        onKeyDown={handleKeyDown}
        rows={1}
        placeholder={t('mobile.messagePlaceholder')}
        className="min-w-0 flex-1 resize-none rounded-2xl border border-border bg-background px-4 py-2.5 text-base leading-snug outline-none focus:border-brand"
      />
      <SpeechControls speech={speech} disabled={false} enabled={speechSettings.enabled} />
      {isRunning ? (
        <button
          type="button"
          onClick={onStop}
          aria-label={t('mobile.stop')}
          className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-destructive text-destructive-foreground active:scale-95"
        >
          <Square className="h-5 w-5" fill="currentColor" />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            // Recording: stop, then send what was said.
            if (speech.phase === 'recording') {
              sendAfterRef.current = true;
              void speech.stop('manual');
              return;
            }
            submit();
          }}
          disabled={disabled || (speech.phase !== 'recording' && !input.trim())}
          aria-label={t('mobile.send')}
          className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-brand text-white active:scale-95 disabled:opacity-40"
        >
          <Send className="h-5 w-5" />
        </button>
      )}
    </div>
    </div>
  );
}
