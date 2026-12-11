'use client';

import { useState, useCallback, useEffect, useMemo, useRef, useLayoutEffect, type KeyboardEvent, type ReactNode } from 'react';
import { Camera, FileUp, Image as ImageIcon, Plus, Send, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EMPTY_DRAFT, type DraftSnapshot } from '../draftSync';
import { useSessionDraft } from '../useSessionDraft';
import { useSpeechInput } from '../speech/useSpeechInput';
import { SpeechControls } from '../speech/SpeechControls';
import { DEFAULT_ENDPOINT, joinTranscript } from '../speech/speechEndpoint';
import { useSpeechSettings } from '../speech/speechSettings';
import { isDictatedDraft, markDictatedDraft } from '../speech/dictatedDraft';
import { precorrectSpeech } from '../speech/speechCorrection';
import { AttachedFileChips } from '../AttachedFileChips';
import { QueuedMessages } from '../QueuedMessages';
import { appendAttachedFiles, type AttachedFile } from '../../shared/attachedFiles';
import type { QueuedMessage } from '../messageQueue';
import type { ImageInfo } from '../types';
import { inlineImageType, toInlineImage, uploadAttachment } from './mobileAttachments';
import type { ComposerHandBack } from './useMobileQueue';
import { useParticipants } from '../ParticipantsContext';
import { ParticipantAvatar } from '../ParticipantAvatar';
import { insertMention, mentionRows } from './mobileMention';

// Touch composer for the mobile chat (/m, specs/mobile-ui.md §7).
// Text, voice, + attachments (C3), and the "send next" queue (C4): sending
// while a turn runs queues the message instead of being blocked. Stop is NOT
// here — it sits in the strip above, away from Send (C5), so a turn is never
// stopped by a thumb aiming at Send. Voice input (specs/speech-input.md §3.6)
// works through the browser bridge: the phone records, the office PC
// transcribes. Slash text is sent verbatim and handled by the agent.
interface MobileChatInputProps {
  /** `meta.speech`: the text holds dictation — correct it before sending (§5).
   *  The chat decides whether this sends now or joins the queue. */
  onSend: (content: string, images?: ImageInfo[], meta?: { speech?: boolean }) => void;
  /** The session whose shared draft this composer edits (device-handoff R17). */
  draftSessionId?: string;
  /** Messages waiting for the running turn to end (C4). */
  queued?: readonly QueuedMessage[];
  onEditQueued?: (id: string) => void;
  onDeleteQueued?: (id: string) => void;
  /** A queued message handed back to the composer (edit, or after a stop). */
  handBack?: ComposerHandBack | null;
  /** The strip above the input: model chip on the left, stop on the right. */
  strip?: ReactNode;
}

const NO_FILES: readonly string[] = EMPTY_DRAFT.files;

export function MobileChatInput({ onSend, draftSessionId, queued, onEditQueued, onDeleteQueued, handBack, strip }: MobileChatInputProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  // -- attachments (C3) ----------------------------------------------------
  const [images, setImages] = useState<ImageInfo[]>([]);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const cameraRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const addFiles = useCallback(async (list: FileList | null) => {
    setMenuOpen(false);
    if (!list || list.length === 0) return;
    setAttachError(null);
    for (const file of Array.from(list)) {
      const type = inlineImageType(file.type);
      setUploading((n) => n + 1);
      try {
        if (type) {
          const img = await toInlineImage(file, type);
          setImages((prev) => [...prev, img]);
        } else {
          const f = await uploadAttachment(file);
          setFiles((prev) => [...prev, f]);
        }
      } catch {
        setAttachError(t('mobile.attach.failed', { defaultValue: 'Could not attach {{name}}.', name: file.name }));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }, [t]);
  // A queued message coming back to the composer (edit, or after a stop).
  const appliedHandBackRef = useRef(0);
  useEffect(() => {
    if (!handBack || handBack.nonce === appliedHandBackRef.current) return;
    appliedHandBackRef.current = handBack.nonce;
    setInput((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${handBack.content}` : handBack.content));
    if (handBack.images?.length) setImages((prev) => [...prev, ...handBack.images!]);
  }, [handBack]);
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

  // -- `@` participants (C1) ------------------------------------------------
  const participants = useParticipants();
  const [caret, setCaret] = useState(0);
  const mention = useMemo(
    () => (participants.enabled ? mentionRows(input, caret, participants.inSession, participants.registered) : null),
    [participants.enabled, participants.inSession, participants.registered, input, caret],
  );
  const pickMention = useCallback(
    async (row: { participant: { id: string; name: string }; inSession: boolean }) => {
      if (!mention) return;
      // Outside this conversation: add it first, so the round acts on the `@`.
      if (!row.inSession && participants.sessionId) await participants.add(row.participant.id);
      const next = insertMention(input, mention, row.participant.name);
      setInput(next.text);
      setCaret(next.caret);
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      });
    },
    [mention, participants, input],
  );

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

  const canSend = !!input.trim() || images.length > 0 || files.length > 0;
  const submit = useCallback(() => {
    const text = input.trim();
    if ((!text && images.length === 0 && files.length === 0) || uploading > 0) return;
    const meta = dictatedRef.current ? { speech: true } : undefined;
    dictatedRef.current = false;
    onSend(appendAttachedFiles(text, files), images.length > 0 ? images : undefined, meta);
    // R13: the text went out. Files the phone cannot send stay in the draft
    // for the screen that attached them (R17).
    markSent({ text: '', files: keptFiles });
    setInput('');
    setImages([]);
    setFiles([]);
    setAttachError(null);
  }, [input, images, files, uploading, onSend, markSent, keptFiles]);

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

  const fileChips = useMemo(() => files.map((f) => ({ path: f.path, ...(f.size !== undefined ? { size: f.size } : {}) })), [files]);

  return (
    <div className="border-t border-border bg-card">
    {queued && queued.length > 0 && onEditQueued && onDeleteQueued && (
      <div className="px-3 pt-2">
        <QueuedMessages items={queued} onEdit={onEditQueued} onDelete={onDeleteQueued} />
      </div>
    )}
    {strip && <div className="flex min-h-[36px] items-center gap-2 px-3 pt-1.5">{strip}</div>}
    {speechHint && (
      // Tells the speaker WHEN to start: before the mic is open nothing is heard.
      <div className="px-4 pt-1.5 text-xs text-muted-foreground" data-testid="speech-mobile-hint">
        🎤 {speechHint}
      </div>
    )}
    {(images.length > 0 || files.length > 0 || uploading > 0 || attachError) && (
      <div className="flex flex-col gap-1.5 px-3 pt-2" data-testid="mobile-attachments">
        {images.length > 0 && (
          <div className="flex gap-2 overflow-x-auto">
            {images.map((img) => (
              <div key={img.id} className="relative h-16 w-16 flex-shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={img.preview} alt="" className="h-16 w-16 rounded-lg border border-border object-cover" />
                <button
                  type="button"
                  onClick={() => setImages((prev) => prev.filter((x) => x.id !== img.id))}
                  aria-label={t('mobile.attach.remove', { defaultValue: 'Remove' })}
                  className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-foreground text-background"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
        <AttachedFileChips files={fileChips} onRemove={(path) => setFiles((prev) => prev.filter((f) => f.path !== path))} />
        {uploading > 0 && (
          <div className="text-xs text-muted-foreground">{t('mobile.attach.uploading', { defaultValue: 'Attaching…' })}</div>
        )}
        {attachError && <div className="text-xs text-destructive">{attachError}</div>}
      </div>
    )}
    <div className="relative flex items-end gap-2 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <button
        type="button"
        onClick={() => setMenuOpen((o) => !o)}
        aria-label={t('mobile.attach.open', { defaultValue: 'Attach' })}
        aria-expanded={menuOpen}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-accent"
        data-testid="mobile-attach"
      >
        <Plus className={`h-6 w-6 transition-transform ${menuOpen ? 'rotate-45' : ''}`} />
      </button>
      {mention && !speechLive && (
        <div
          role="listbox"
          className="absolute bottom-full left-3 right-3 z-40 mb-1 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          data-testid="mobile-mention-menu"
        >
          {mention.rows.map((row) => (
            <button
              key={row.participant.id}
              type="button"
              role="option"
              aria-selected={false}
              // mousedown, not click: the textarea must keep focus (and the keyboard).
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void pickMention(row)}
              className="flex min-h-[44px] w-full items-center gap-3 rounded-lg px-2 text-left active:bg-accent"
            >
              <ParticipantAvatar avatar={row.participant.avatar} color={row.participant.color} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">@{row.participant.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {row.inSession
                    ? row.participant.displayName
                    : t('participants.palette.addToUse', { defaultValue: 'Add as a participant' })}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
      {menuOpen && (
        <div
          role="menu"
          className="absolute bottom-full left-3 z-40 mb-1 w-56 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          data-testid="mobile-attach-menu"
        >
          {[
            { ref: cameraRef, icon: Camera, label: t('mobile.attach.camera', { defaultValue: 'Take a photo' }) },
            { ref: photosRef, icon: ImageIcon, label: t('mobile.attach.photos', { defaultValue: 'Choose photos' }) },
            { ref: filesRef, icon: FileUp, label: t('mobile.attach.files', { defaultValue: 'Choose files' }) },
          ].map(({ ref, icon: Icon, label }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => ref.current?.click()}
              className="flex h-11 w-full items-center gap-3 rounded-lg px-3 text-sm active:bg-accent"
            >
              <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
              {label}
            </button>
          ))}
        </div>
      )}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
      <input ref={photosRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
      <input ref={filesRef} type="file" multiple className="hidden" onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
      <textarea
        ref={textareaRef}
        // While recording, the draft shows what is being transcribed (read-only).
        value={speechLive ? joinTranscript(baseRef.current, speech.committed + speech.tentative) : input}
        readOnly={speechLive}
        onChange={(e) => {
          setInput(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onFocus={() => { prewarmSpeech(); setMenuOpen(false); }}
        onKeyDown={handleKeyDown}
        rows={1}
        placeholder={t('mobile.messagePlaceholder')}
        className="min-w-0 flex-1 resize-none rounded-2xl border border-border bg-background px-4 py-2.5 text-base leading-snug outline-none focus:border-brand"
      />
      <SpeechControls speech={speech} disabled={false} enabled={speechSettings.enabled} />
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
        disabled={uploading > 0 || (speech.phase !== 'recording' && !canSend)}
        aria-label={t('mobile.send')}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-brand text-white active:scale-95 disabled:opacity-40"
        data-testid="mobile-send"
      >
        <Send className="h-5 w-5" />
      </button>
    </div>
    </div>
  );
}
