'use client';

import { useState, useEffect, useLayoutEffect, useRef, KeyboardEvent, ClipboardEvent, ChangeEvent, DragEvent, useCallback, useMemo, memo } from 'react';
import { isComposerDraft, setComposerDraft } from './composerDrafts';
import { composerFilesFromDraft, draftFilesFrom, type DraftSnapshot } from './draftSync';
import { useSessionDraft } from './useSessionDraft';
import type { ImageInfo, ImageMediaType, ChatEngine } from './types';
import { toast } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { ArrowUp, Paperclip } from 'lucide-react';
import { ImagePreview } from '@cockpit/shared-ui';
import { ScheduleTaskPopover } from './ScheduleTaskPopover';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadSlashCommands } from './effect/agentClient';
import { isHarnessChangedMessage } from './harnessSignal';
import { composerHeight, type ComposerViewport } from './composerHeight';
import { appendToDraft } from './messageQueue';
import { addComposerFiles, composerFileFrom, isInlineImage, textOnlyNamesFiles, type ComposerFile } from './composerAttachments';
import { AttachedFileChips } from './AttachedFileChips';
import { appendAttachedFiles, splitAttachedFiles } from '../shared/attachedFiles';
import {
  FILE_REF_MIME,
  setActiveFileRefInserter,
  clearActiveFileRefInserter,
  setActiveComposerSetter,
  clearActiveComposerSetter,
  osFilePath,
  copiedFilesOnClipboard,
} from './fileRefBus';
import {
  composerHistoryKey,
  composerHistoryPreview,
  EMPTY_COMPOSER_HISTORY,
} from './composerHistory';
import {
  fileRows,
  findMentionQuery,
  mentionInsertion,
  paletteRows,
  splitMentionPath,
  type DirEntry,
  type FileRow,
} from './palette';
import { findSlashQuery, slashInsertion } from '../shared/slashTokens';
import { useParticipants } from './ParticipantsContext';
import { ParticipantAvatar } from './ParticipantAvatar';
import { handleSet, mentionGroupOf, mentionPickPlan, orderMentionAgents, type MentionGroup } from './participants';
import { useSpeechInput } from './speech/useSpeechInput';
import { SpeechControls } from './speech/SpeechControls';
import { DEFAULT_ENDPOINT, joinTranscript } from './speech/speechEndpoint';
import { useSpeechSettings } from './speech/speechSettings';
import { isDictatedDraft, markDictatedDraft } from './speech/dictatedDraft';
import { precorrectSpeech } from './speech/speechCorrection';

// Migrated from src/components/project/ChatInput.tsx.

// A hard guard on the ORIGINAL file, only to avoid decoding an absurd blob into
// memory — the effective size is set by the downscale below, not this.
const MAX_IMAGE_SIZE = 25 * 1024 * 1024; // 25MB
// Long-edge cap. Both Claude and OpenAI resize a larger image down to about this
// before the model sees it, so capping here is LOSSLESS to the model while cutting
// the upload from megabytes to tens of KB. We never upscale.
const MAX_IMAGE_EDGE = 1568;
// WebP keeps screenshot text crisp and supports transparency, and compresses
// photos hard; 0.9 leaves no visible degradation.
const IMAGE_ENCODE_QUALITY = 0.9;

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const stripDataUrlPrefix = (dataUrl: string) => dataUrl.replace(/^data:[^;]+;base64,/, '');

/**
 * Downscale + re-encode an image to shrink the upload WITHOUT model-visible quality
 * loss: cap the long edge at MAX_IMAGE_EDGE (the point both vision APIs downscale to
 * anyway) and re-encode to high-quality WebP. Animated GIFs pass through untouched
 * (a canvas would flatten the animation). If the re-encode is not actually smaller
 * (already-tiny image, no downscale), the original is kept. Throws on decode/encode
 * failure so the caller can fall back to the raw file.
 */
async function prepareImage(
  file: File,
  fallbackType: ImageMediaType,
): Promise<{ data: string; preview: string; media_type: ImageMediaType }> {
  if (file.type === 'image/gif') {
    const dataUrl = await blobToDataUrl(file);
    return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: 'image/gif' };
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close?.();
    throw new Error('no 2d context');
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  let blob = await canvasToBlob(canvas, 'image/webp', IMAGE_ENCODE_QUALITY);
  let outType: ImageMediaType = 'image/webp';
  if (!blob) {
    blob = await canvasToBlob(canvas, 'image/jpeg', IMAGE_ENCODE_QUALITY);
    outType = 'image/jpeg';
  }
  if (!blob) throw new Error('encode failed');

  // No downscale AND the re-encode didn't help -> keep the smaller original.
  if (scale === 1 && blob.size >= file.size) {
    const dataUrl = await blobToDataUrl(file);
    return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: fallbackType };
  }
  const dataUrl = await blobToDataUrl(blob);
  return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: outType };
}

interface CommandInfo {
  name: string;
  description: string;
  // Which scope the harness row came from, badged distinctly (Phase 1.6).
  // 'file' is the palette's own row type for an `@path` mention, which has no
  // scope at all. The cockpit builtins and the `.claude/commands/*.md` sources
  // were both retired.
  source: 'user' | 'org' | 'project' | 'file';
  // Which owned-harness kind this row is (undefined for an agent or file row). The "/" menu
  // unifies command/skill/subagent into one palette, so the row shows a small
  // kind glyph to keep them distinguishable.
  kind?: 'command' | 'skill' | 'subagent';
  argumentHint?: string;
  // naby AGENT rows (P3-M5). Offered for `@` ONLY and listed FIRST: `/` calls
  // tools, `@` calls agents. `addressable` is the trust gate — an unverified
  // agent is shown greyed rather than hidden, so the user can see it exists and
  // that it is still growing.
  agent?: {
    stage: 'egg' | 'larva' | 'pupa' | 'butterfly';
    percent: number;
    addressable: boolean;
    /** A conversation participant (multi-agent-chat, commands.ts). Its growth
     *  badge is a fixed placeholder; the palette draws its avatar instead. */
    participant?: boolean;
    /** Always false from the server (it has no session); resolved here. */
    inSession?: boolean;
  };
}

/** One hand-back into the composer. A new object (new `nonce`) per hand-back. */
/** What the composer knows about a message beyond its text. */
export type ComposerSendMeta = {
  /** The draft holds dictated text: correct it before sending (specs/speech-input.md §5). */
  speech?: boolean;
};

export interface ComposerRestore {
  nonce: number;
  content: string;
  images?: ImageInfo[];
}

/** Whether a dragged or pasted item is a folder (Chromium's entry API; false
 *  when it cannot tell). Read during the event — the items expire after it. */
function entryIsDirectory(item: DataTransferItem): boolean {
  try {
    const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null })
      .webkitGetAsEntry?.();
    return entry?.isDirectory === true;
  } catch {
    return false;
  }
}

interface ChatInputProps {
  onSend: (message: string, images?: ImageInfo[], meta?: ComposerSendMeta) => void;
  disabled?: boolean;
  /** A turn is in flight for this session (here or in another tab). The
   *  composer stays usable: Enter / the send button hand the message to
   *  `onQueue` instead of `onSend`, so it waits for the run to end
   *  (specs/chat-message-queue.md). Without `onQueue` the send is ignored. */
  running?: boolean;
  onQueue?: (message: string, images?: ImageInfo[], meta?: ComposerSendMeta) => void;
  /** Text (and images) handed BACK to the composer — a queued card's edit
   *  button, or a queue returned after a stop or an error. Appended after the
   *  current draft with a blank line; applied once per `nonce`. */
  restoreDraft?: ComposerRestore | null;
  cwd?: string;
  /** Only the active tab's input registers as the file-reference insertion
   *  target, so a modifier-click in the file browser never lands in a hidden
   *  tab's textarea. Defaults true for standalone use. */
  isActive?: boolean;
  engine?: ChatEngine;
  /** What the user has already sent in THIS session, newest first — the list
   *  `↑` offers back from an empty box. Derived by the caller
   *  (`buildComposerHistory`) and expected to be referentially stable, since
   *  this component is `memo`'d. */
  history?: readonly string[];
  onShowUserMessages?: () => void;
  onOpenNote?: () => void;
  onCreateScheduledTask?: (params: {
    message: string;
    type: 'once' | 'interval' | 'cron';
    delayMinutes?: number;
    intervalMinutes?: number;
    activeFrom?: string;
    activeTo?: string;
    cron?: string;
  }) => void;
  /**
   * THE COLUMN THIS COMPOSER IS IN, when it is not the window.
   *
   * The height cap is partly a fraction of the column the composer shares with
   * the transcript (composerHeight.ts), and this input is also mounted inside
   * the ~320px selection popup. Measuring that fraction against
   * `window.innerHeight` there sized the box for a window it is not in, and the
   * rule that exists to protect a short column did nothing in the one place a
   * column is genuinely short.
   *
   * OMITTED IN A TAB, deliberately: a tab's chat fills the window, so the
   * fallback (`window.innerHeight`) is the same number and every existing caller
   * keeps the behaviour it has today.
   */
  composerViewport?: ComposerViewport;
  /** Ask the shorter placeholder. The full hint is a multi-line description of
   *  `/`, `@` and mid-sentence skills; in a narrow popup it wraps far enough
   *  that the floor which keeps it unclipped is itself what squeezes the
   *  transcript. Set by the popup, which is one question and not a session. */
  compactPlaceholder?: boolean;
  /** The tab this composer belongs to. While it holds an unsent message the
   *  tab host asks before Cmd/Ctrl+W closes the tab (composerDrafts.ts).
   *  Omitted in the selection popup, which is no tab. */
  draftKey?: string;
  /** The session this composer writes into. Its unsent text and attached file
   *  paths are kept on the server and shared with every screen that opens the
   *  session (device-handoff R11–R15). Undefined = no persistence (a new chat
   *  before its first message, or the selection popup). */
  draftSessionId?: string;
}

/** A row the palette can show: a harness command, a naby agent, or a file/folder
 *  in the open project. `file` is present only on the last kind. */
type PaletteEntry = CommandInfo & { file?: FileRow['file'] };

/** The growth stages as the user sees them. Egg → larva → pupa → butterfly; only
 *  a butterfly can be addressed. */
const GROWTH_GLYPH: Record<'egg' | 'larva' | 'pupa' | 'butterfly', string> = {
  egg: '🥚',
  larva: '🐛',
  pupa: '🛡',
  butterfly: '🦋',
};

export const ChatInput = memo(function ChatInput({ onSend, disabled, running, onQueue, restoreDraft, cwd, isActive = true, engine: _engine, history = EMPTY_COMPOSER_HISTORY, onShowUserMessages, onOpenNote, onCreateScheduledTask, composerViewport, compactPlaceholder, draftKey, draftSessionId }: ChatInputProps) {
  const { t } = useTranslation();
  // multi-agent-chat R6.3: the `@` palette puts this conversation's participants
  // first and greys registered ones that are not in it.
  const participants = useParticipants();
  const inSessionNames = useMemo(() => handleSet(participants.inSession), [participants.inSession]);
  const [input, setInput] = useState('');
  // Caret offset into `input`; drives line-aware command autocomplete.
  const [caret, setCaret] = useState(0);
  const [images, setImages] = useState<ImageInfo[]>([]);
  // Files attached by path — chips; the message names them on send
  // (specs/chat-file-attachments.md).
  const [files, setFiles] = useState<ComposerFile[]>([]);
  // Tell the tab host whether this composer holds an unsent message, so
  // Cmd/Ctrl+W asks before closing the tab (composerDrafts.ts, 2026-11-30).
  const holdsDraft = isComposerDraft(input, images.length + files.length);
  useEffect(() => {
    if (!draftKey) return;
    setComposerDraft(draftKey, holdsDraft);
  }, [draftKey, holdsDraft]);
  useEffect(() => {
    if (!draftKey) return;
    return () => setComposerDraft(draftKey, false);
  }, [draftKey]);
  // The session's draft on the server (device-handoff R11–R16). Images stay on
  // this screen; text and file paths are shared.
  const draftFiles = useMemo(() => draftFilesFrom(files), [files]);
  const applyServerDraft = useCallback((d: DraftSnapshot) => {
    setInput(d.text);
    setCaret(d.text.length);
    setFiles(composerFilesFromDraft(d.files));
  }, []);
  const { markSent: markDraftSent } = useSessionDraft({
    sessionId: draftSessionId,
    text: input,
    files: draftFiles,
    apply: applyServerDraft,
  });
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [showScheduler, setShowScheduler] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [commandsDismissed, setCommandsDismissed] = useState(false);
  // The `↑`-from-empty history list: whether it is showing, and which of the
  // rows in `history` is selected (0 = the most recent message).
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const commandListRef = useRef<HTMLDivElement>(null);
  const historyListRef = useRef<HTMLDivElement>(null);

  // Latest input/caret in refs so the file-reference inserter (registered once
  // for the active tab) always splices at the current position without a stale
  // closure and without churning its identity every keystroke.
  const inputRef = useRef(input);
  inputRef.current = input;
  const caretRef = useRef(caret);
  caretRef.current = caret;

  // Splice text at the current caret (used by drag-drop and the file browser's
  // ⌘/Ctrl-click). Stable identity so registration below never re-runs.
  const insertAtCaret = useCallback((text: string) => {
    const prev = inputRef.current;
    const pos = Math.min(caretRef.current, prev.length);
    const next = prev.slice(0, pos) + text + prev.slice(pos);
    const newPos = pos + text.length;
    setInput(next);
    setCaret(newPos);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(newPos, newPos);
      }
    });
  }, []);

  // Replace the WHOLE draft (the message-bubble Edit button). Caret to the
  // end and focus, so the user lands ready to revise and resend.
  const replaceDraft = useCallback((raw: string) => {
    // A message that carried attached files comes back as its text plus chips.
    const { body: text, files: carried } = splitAttachedFiles(raw);
    if (carried.length > 0) setFiles(carried.map((f) => composerFileFrom(f.path, { folder: f.folder })));
    setInput(text);
    setCaret(text.length);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(text.length, text.length);
      }
    });
  }, []);

  // A HAND-BACK FROM THE QUEUE (edit, or a stopped / failed run). Appended,
  // never replacing: whatever the user is typing right now stays first.
  const appliedRestoreRef = useRef<number | null>(null);
  useEffect(() => {
    if (!restoreDraft || appliedRestoreRef.current === restoreDraft.nonce) return;
    appliedRestoreRef.current = restoreDraft.nonce;
    const { body: restoredText, files: restoredFiles } = splitAttachedFiles(restoreDraft.content);
    if (restoredFiles.length > 0) {
      setFiles((prev) => addComposerFiles(prev, restoredFiles.map((f) => composerFileFrom(f.path, { folder: f.folder }))));
    }
    const next = appendToDraft(inputRef.current, restoredText);
    const restoredImages = restoreDraft.images;
    if (restoredImages && restoredImages.length > 0) setImages((prev) => [...prev, ...restoredImages]);
    if (next === inputRef.current) return;
    // Focus only the visible tab: a background tab whose run was stopped must
    // not pull the caret away from the conversation the user is in.
    if (isActive) {
      replaceDraft(next);
    } else {
      setInput(next);
      setCaret(next.length);
    }
  }, [restoreDraft, replaceDraft, isActive]);

  // Register as the file-reference target only while this tab is active, so a
  // modifier-click in the file browser inserts into the visible input, never a
  // hidden tab's. Cleanup relinquishes only if still the registrant (tab-switch
  // race guard). The composer-replace channel (Edit button) follows the same
  // active-tab discipline.
  useEffect(() => {
    if (!isActive) return;
    setActiveFileRefInserter(insertAtCaret);
    setActiveComposerSetter(replaceDraft);
    return () => {
      clearActiveFileRefInserter(insertAtCaret);
      clearActiveComposerSetter(replaceDraft);
    };
  }, [isActive, insertAtCaret, replaceDraft]);

  // AUTO-FOCUS — "entering" a session lands the caret in the composer. Two
  // distinct arrivals produce an entry, and they need different signals:
  //   * the tab becomes active WITHIN this project → `isActive` flips true
  //     (this effect re-runs);
  //   * the whole project iframe is unhidden by the parent window → `isActive`
  //     never flips (the tab was already the active one), but the textarea
  //     goes from display:none to visible. IntersectionObserver catches that:
  //     it fires once on observe with the current visibility and again on
  //     every hidden→visible transition, so both the initial mount and the
  //     project switch focus without any cross-frame message.
  // Focus only ever happens on those transitions — never on re-render — so it
  // cannot steal the caret from someone typing elsewhere mid-session.
  useEffect(() => {
    if (!isActive) return;
    const ta = textareaRef.current;
    if (!ta) return;
    if (typeof IntersectionObserver === 'undefined') {
      // jsdom (tests) has no IntersectionObserver — and no layout either, so
      // "visible" is meaningless there. Plain focus keeps behaviour testable.
      ta.focus();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) ta.focus();
    });
    observer.observe(ta);
    return () => observer.disconnect();
  }, [isActive]);

  // Auto-adjust textarea height.
  //
  // The composer does NOT float over the transcript — the two share one flex
  // column (Chat.tsx), so every pixel this box grows is a pixel the
  // conversation loses. The arithmetic that decides how many it may take lives
  // in composerHeight.ts (floor ~3 lines, ceiling ~10 lines AND never more than
  // a fraction of the COLUMN); here we only measure and obey.
  //
  // WHICH COLUMN. `composerViewport` when a host gave us one — the selection
  // popup, whose box is the column and is nothing like the window. Otherwise the
  // window, because a chat in a tab fills it. An unmeasurable answer (0, SSR, a
  // popup not laid out yet) is passed through as-is: composerHeight reads it as
  // "unknown" and keeps the absolute cap rather than guessing "tiny".
  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const available = composerViewport
      ? composerViewport.getAvailableHeight()
      : typeof window === 'undefined'
        ? 0
        : window.innerHeight;
    // Reset height to get the correct scrollHeight
    textarea.style.height = 'auto';
    textarea.style.height = `${composerHeight(textarea.scrollHeight, available)}px`;
  }, [composerViewport]);

  // Adjust height when input changes (useLayoutEffect: runs synchronously before paint to avoid double-paint flicker)
  useLayoutEffect(() => {
    adjustTextareaHeight();
  }, [input, adjustTextareaHeight]);

  // …and when the WINDOW changes, because the ceiling is partly a fraction of
  // it. Without this, shrinking the window leaves a composer sized for the old
  // one, holding on to a share of the column the transcript now needs.
  useEffect(() => {
    window.addEventListener('resize', adjustTextareaHeight);
    return () => window.removeEventListener('resize', adjustTextareaHeight);
  }, [adjustTextareaHeight]);

  // …and when the HOST'S BOX changes, which is the same sentence one level down:
  // a popup dragged smaller that left its composer at the old height would be
  // the identical bug in a new place. Text is not the only thing that moves this
  // box.
  //
  // A LAYOUT EFFECT, so the subscription is in place before the popup's own
  // layout effect runs — child effects run first, and the popup's first
  // placement is what turns an unmeasurable 1×1 frame into a real column. Miss
  // that notification and the composer would keep the absolute cap it chose
  // while there was nothing to measure.
  useLayoutEffect(() => {
    if (!composerViewport) return;
    return composerViewport.subscribe(adjustTextareaHeight);
  }, [composerViewport, adjustTextareaHeight]);

  // Load command list: in-process builtins merged with Naby-owned enabled
  // commands (Phase 1.6 HP-02). Passing `cwd` includes this project's
  // project-scope owned commands.
  const reloadCommands = useCallback(
    (fresh = false) => {
      BrowserRuntime.runPromiseExit(loadSlashCommands<CommandInfo>(cwd, { fresh })).then((exit) => {
        if (exit._tag === 'Success') {
          setCommands(exit.value as CommandInfo[]);
        } else {
          console.error('Failed to load commands:', exit.cause);
        }
      });
    },
    [cwd],
  );

  // Reload when the active project changes, so a project-scope command shows
  // without reopening the tab.
  useEffect(() => {
    reloadCommands();
  }, [reloadCommands]);

  // THE FIX FOR "I enabled a skill and '/' still does not list it".
  //
  // This component mounts ONCE per project iframe and that iframe is never
  // unmounted (Workspace keeps every open project alive), so the fetch above
  // used to run exactly once in the app's lifetime. Enabling a skill happens in
  // the Settings modal, which renders in the TOP window — a different frame,
  // with no shared state and, until now, no signal between them. The palette
  // therefore kept a list that was correct only at the moment the project was
  // opened.
  //
  // Two triggers, deliberately overlapping. The message is the precise one; the
  // window focus is the belt-and-braces, because a signal can be missed (a frame
  // that had not yet been created when the broadcast went out, a modal opened
  // from a path that does not publish) and a stale palette is invisible — the
  // user cannot tell it is stale, so there is nothing to retry. Refetching on
  // focus costs one local request against a sub-10ms endpoint.
  //
  // ONLY THE ACTIVE COMPOSER RELOADS ON FOCUS. Every open tab keeps its composer
  // mounted, so a window focus used to fire one `/api/commands` per tab at once —
  // each reading the agent ledger on the server's main thread. Twenty tabs made
  // a click into the window a visible freeze. An inactive composer catches up
  // when it becomes the active one (the effect below), which is the moment its
  // palette can next be seen.
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const wasActive = useRef(isActive);
  useEffect(() => {
    if (isActive && !wasActive.current) reloadCommands();
    wasActive.current = isActive;
  }, [isActive, reloadCommands]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (isHarnessChangedMessage(e.data)) reloadCommands();
    };
    const onFocus = () => {
      if (isActiveRef.current) reloadCommands();
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('focus', onFocus);
    };
  }, [reloadCommands]);

  // The `/…` being typed at the caret — ANYWHERE in the input, not only at the
  // head of a line.
  //
  // THIS USED TO BE A LINE MATCH. The rule was "the caret's whole line is
  // `/verb`", which meant a `/plan-review` written four words into a sentence
  // offered no completion at all, while `@` had been mid-sentence-capable since
  // file mentions landed. Both markers now ask the same question, in the same
  // shape, from one shared module: start-of-input-or-after-whitespace, then verb
  // characters. That anchor is what keeps `src/foo`, `https://a/b` and `08/12`
  // from ever opening a palette — see shared/slashTokens.ts.
  //
  // `/` ONLY — `@` belongs to the agent/file palette below, and letting one
  // marker mean both is what produced the `@plan` bug.
  const commandQuery = useMemo(() => findSlashQuery(input, caret), [input, caret]);

  // Reload WHEN THE PALETTE OPENS, and with `fresh` (server bypasses its scan
  // throttle). The mount/focus/HarnessChanged reloads above miss exactly one
  // path: a skill installed by the model mid-chat, followed by "/" typed into a
  // window that never lost focus — no signal fires, and the server-side scan
  // throttle can still be inside its window from the previous read. Keyed on the
  // open TRANSITION (null → non-null), not on commandQuery itself, so typing the
  // verb does not refetch per keystroke.
  const paletteWasOpen = useRef(false);
  useEffect(() => {
    const open = commandQuery !== null;
    if (open && !paletteWasOpen.current) reloadCommands(true);
    paletteWasOpen.current = open;
  }, [commandQuery, reloadCommands]);

  // The `@…` mention being typed, anywhere in the input (see findMentionQuery for
  // why it may sit mid-sentence and why `foo@bar.com` does not match).
  const mentionQuery = useMemo(() => findMentionQuery(input, caret), [input, caret]);

  // -- the directory listing behind a file mention ---------------------------
  //
  // One level at a time, keyed by the directory part of what has been typed, so
  // walking into a folder is one fetch and typing more letters is none. `/api/
  // list-dir` refuses anything that escapes the project root, which is why this
  // does not have to re-derive that guard.
  const mentionDir = mentionQuery ? splitMentionPath(mentionQuery.text).dir : null;
  const [dirEntries, setDirEntries] = useState<{ dir: string; entries: DirEntry[] } | null>(null);
  useEffect(() => {
    if (!cwd || mentionDir === null) return;
    // Already have this level: typing another letter must not refetch.
    if (dirEntries?.dir === mentionDir) return;
    let live = true;
    const url = `/api/list-dir?cwd=${encodeURIComponent(cwd)}&rel=${encodeURIComponent(mentionDir)}`;
    void fetch(url)
      .then((r) => r.json())
      .then((json: { ok?: boolean; entries?: DirEntry[] }) => {
        if (!live) return;
        // A directory that does not exist yet (mid-typing) yields nothing rather
        // than clearing what is on screen — the menu should not flicker empty
        // between keystrokes.
        if (json?.ok && Array.isArray(json.entries)) {
          setDirEntries({ dir: mentionDir, entries: json.entries });
        }
      })
      .catch(() => {
        /* offline or a bad path: the palette simply has no file rows */
      });
    return () => {
      live = false;
    };
  }, [cwd, mentionDir, dirEntries?.dir]);

  // Command filtering: useMemo derived computation, eliminates setState churn per keystroke.
  //
  // There are no client-side commands. `/plan` used to be one — a row defined
  // inline here that toggled plan mode instead of expanding to a prompt — and it
  // was the last thing in the palette the user could not find, edit or remove in
  // Settings. Plan mode is a checkbox above the input; it did not also need a
  // verb that only existed in this file.
  const filteredCommands = useMemo<PaletteEntry[]>(() => {
    // `@` — the agent layer plus files/folders in the open project.
    if (mentionQuery) {
      const { dir, leaf } = splitMentionPath(mentionQuery.text);
      // An agent name is a single token, so a path (anything with a `/`) can only
      // mean a file. Offering agents there would be noise.
      const agents = dir
        ? []
        : orderMentionAgents(
            paletteRows(
              commands.filter((c) => c.name.slice(1).toLowerCase().startsWith(leaf.toLowerCase())),
              '@',
            ),
            inSessionNames,
          );
      const files = dirEntries?.dir === dir ? fileRows(dirEntries.entries, dir, leaf) : [];
      return [...agents, ...files];
    }
    // `/` — the harness. Never an agent row: picking one would write `@name` into
    // a line the dispatcher reads as a harness verb.
    if (!commandQuery) return [];
    const { verb } = commandQuery;
    const match = (cmd: CommandInfo) => cmd.name.slice(1).toLowerCase().startsWith(verb);
    return paletteRows(commands.filter(match), '/');
  }, [commandQuery, mentionQuery, commands, dirEntries, inSessionNames]);

  // P3-M12a: `isSelectable` used to live here and answered `agent.addressable`.
  // EVERY row is selectable now — the stage narrows what an agent may do, not
  // whether it may be named — so the predicate would only ever return true.

  const showCommands =
    !commandsDismissed && !!(commandQuery || mentionQuery) && filteredCommands.length > 0;

  // ONE popup at a time. The palette and the history list read the same four
  // keys, so the palette — which the user opened by typing a marker — wins, and
  // the history list is not even drawn while it is up. `composerHistoryKey` is
  // told the same thing, so the two never disagree.
  const showHistory = historyOpen && history.length > 0 && !showCommands;

  // Reset selected index and dismiss state when input changes
  const prevInputRef = useRef(input);
  useLayoutEffect(() => {
    if (prevInputRef.current !== input) {
      queueMicrotask(() => setSelectedIndex(0));
      if (commandsDismissed) queueMicrotask(() => setCommandsDismissed(false));
      prevInputRef.current = input;
    }
  }, [input, commandsDismissed]);

  // Scroll selected item into view
  useLayoutEffect(() => {
    if (showCommands && commandListRef.current) {
      const selectedItem = commandListRef.current.children[selectedIndex] as HTMLElement;
      if (selectedItem) {
        selectedItem.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex, showCommands]);

  // Same for the history list — but found by its own marker, and moved by
  // setting `scrollTop` on the one box that scrolls.
  //
  // Two things went wrong with the obvious version. Indexing `children` by
  // position assumed the rows were painted in array order; they are painted
  // reversed (oldest at the top), so `children[i + 1]` pointed at the wrong row
  // the moment that changed. And `scrollIntoView` walks every scrollable
  // ancestor — in the three-panel layout those are the chat panel and the swipe
  // container, so it can slide the whole panel to reveal a popover that is
  // already on screen.
  useLayoutEffect(() => {
    if (!showHistory) return;
    const list = historyListRef.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>('[data-active="true"]');
    if (!active) return;
    const centered = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    list.scrollTop = Math.max(0, Math.min(centered, list.scrollHeight - list.clientHeight));
  }, [historyIndex, showHistory]);

  // Put a past message back in the box — FILL ONLY, never a send, so it can be
  // edited before it goes. `replaceDraft` already focuses and puts the caret at
  // the end; the explicit height call covers the one case the `input` layout
  // effect misses, which is re-picking the SAME text after typing over it.
  const applyHistoryEntry = useCallback(
    (text: string) => {
      setHistoryOpen(false);
      replaceDraft(text);
      requestAnimationFrame(adjustTextareaHeight);
    },
    [replaceDraft, adjustTextareaHeight],
  );

  const handleSend = useCallback(() => {
    const trimmed = input.trim();
    const hasContent = trimmed || images.length > 0 || files.length > 0;
    if (!hasContent || disabled) return;
    // A run is in flight: park the message instead of sending (one run per
    // session — a concurrent POST would 409). No queue wired → keep the draft.
    if (running && !onQueue) return;

    // Slash/at commands (/qa, @new-branch, multi-line) are resolved server-side
    // by resolveCommandPrompt — send the raw text so the displayed message stays
    // readable and a single resolver handles builtins + sequential multi-command.
    const message = appendAttachedFiles(trimmed, files);
    // Dictated text in the draft → the chat corrects it before sending. The
    // body is corrected, not the attached-file lines (they were never spoken).
    const meta: ComposerSendMeta | undefined = dictatedRef.current ? { speech: true } : undefined;
    dictatedRef.current = false;
    (running ? onQueue! : onSend)(message, images.length > 0 ? images : undefined, meta);
    // R13: sent or queued, the session's shared draft goes.
    markDraftSent();
    setInput('');
    setImages([]);
    setFiles([]);
    // Reset textarea height
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  }, [input, images, files, disabled, running, onQueue, onSend, markDraftSent]);

  // -- Voice input (specs/speech-input.md §4) --------------------------------
  //
  // While recording, the transcript is drawn OVER the textarea (committed solid,
  // tentative faded) and the draft itself is left alone; when the recording ends
  // the final text is appended to whatever the draft held when it began. Send
  // during a recording means "stop, then send what was said" — the send runs on
  // the render after the final text lands, so it reads the joined draft.
  const speechBaseRef = useRef('');
  const draftSessionIdRef = useRef(draftSessionId);
  draftSessionIdRef.current = draftSessionId;
  // Does the draft hold dictated text? Set when a recording lands, cleared when
  // the draft is sent or emptied.
  const dictatedRef = useRef(false);
  const hadTextRef = useRef(false);
  useEffect(() => {
    const hasText = !!input.trim();
    const hadText = hadTextRef.current;
    hadTextRef.current = hasText;
    if (!hasText) {
      dictatedRef.current = false;
      // Only when the draft WENT empty (sent, cleared). The composer also starts
      // empty for a moment before the saved draft arrives; clearing then would
      // forget the mark the relaunch is supposed to restore.
      if (hadText) markDictatedDraft(draftSessionId, false);
    } else if (!dictatedRef.current && isDictatedDraft(draftSessionId)) {
      // A dictated draft restored after a relaunch (device-handoff R11).
      dictatedRef.current = true;
    }
  }, [input, draftSessionId]);
  const sendAfterSpeechRef = useRef(false);
  const pendingSpeechSendRef = useRef(false);
  const onSpeechFinal = useCallback(
    (text: string) => {
      const next = joinTranscript(speechBaseRef.current, text);
      if (text.trim()) {
        dictatedRef.current = true;
        markDictatedDraft(draftSessionIdRef.current, true);
        // Start the Haiku correction now; it is usually done by the time Send
        // is pressed (speech-input §5.3). An edited draft simply misses it.
        if (files.length === 0) precorrectSpeech(next, { sessionId: draftSessionIdRef.current, cwd });
      }
      setInput(next);
      setCaret(next.length);
      // Settings › 음성 › 바로 전송: the end of a recording is the send.
      if (autoSendSpeechRef.current && text.trim()) sendAfterSpeechRef.current = true;
      if (sendAfterSpeechRef.current) {
        sendAfterSpeechRef.current = false;
        pendingSpeechSendRef.current = true;
      }
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(next.length, next.length);
        }
      });
    },
    [files.length, cwd],
  );
  const { settings: speechSettings } = useSpeechSettings();
  const speechEndpoint = useMemo(
    () => ({ ...DEFAULT_ENDPOINT, silenceMs: speechSettings.silenceMs }),
    [speechSettings.silenceMs],
  );
  const autoSendSpeechRef = useRef(speechSettings.autoSend);
  autoSendSpeechRef.current = speechSettings.autoSend;
  const speech = useSpeechInput({
    onFinal: onSpeechFinal,
    endpoint: speechEndpoint,
    deviceId: speechSettings.micDeviceId,
  });
  const speechLive = speech.phase === 'starting' || speech.phase === 'recording' || speech.phase === 'finishing';
  const speechRef = useRef(speech);
  speechRef.current = speech;
  // Keep the newest transcribed words in view once they outgrow the box.
  const speechLiveRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = speechLiveRef.current;
    if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  }, [speech.committed, speech.tentative]);
  useEffect(() => {
    // The draft at the moment recording begins is what the transcript joins.
    if (speech.phase === 'starting') speechBaseRef.current = inputRef.current;
  }, [speech.phase]);
  useEffect(() => {
    if (!pendingSpeechSendRef.current) return;
    pendingSpeechSendRef.current = false;
    handleSend();
  }, [input, handleSend]);
  const handleSendClick = useCallback(() => {
    // Still loading the engine: nothing has been transcribed yet to send.
    if (speechRef.current.phase === 'starting' || speechRef.current.phase === 'finishing') return;
    if (speechRef.current.phase === 'recording') {
      sendAfterSpeechRef.current = true;
      void speechRef.current.stop('manual');
      return;
    }
    handleSend();
  }, [handleSend]);

  const handleSelectCommand = useCallback((command: PaletteEntry) => {
    // P3-M12a: THE BLOCK THAT USED TO BE HERE IS GONE. Until M12 a non-butterfly
    // agent could not be picked at all, which meant a new install had an `@naby`
    // row that did nothing — and an agent nobody can call never gets the
    // conversations it would grow from. `addressable` now means "can be trusted
    // with autonomous multi-step delegation", not "may be named": the engine
    // routes at every stage and narrows what the agent may DO by its stage
    // (fast-evolution §3.1). The badge below still shows the stage, so the row
    // says what it will get.
    // EVERY ROW REPLACES ONLY ITS OWN SPAN — `@…` and `/…` alike. The command
    // branch used to replace the whole LINE, which was invisible while the
    // palette only opened on a line that was nothing but the verb (the span and
    // the line were the same characters) and would delete the sentence the
    // moment a `/name` could be picked mid-sentence. A folder inserts a trailing
    // `/` and no space so the menu stays open for the next segment.
    const isMention = !!mentionQuery;
    // A REGISTERED PARTICIPANT THAT IS NOT IN THIS CONVERSATION (R3.2, R6.3):
    // picking it adds it to the session FIRST, then writes the mention — so the
    // `@` it inserts is one the round will act on, not a "not in this
    // conversation" line. With no session yet (nothing sent), there is nothing
    // to add it to: the mention is written and the round says so on send.
    const pick = isMention
      ? mentionPickPlan(command, inSessionNames, participants.registered, participants.sessionId)
      : ({ kind: 'insert' } as const);
    const insert = command.file
      ? mentionInsertion(command as FileRow)
      : isMention
        ? `@${command.name.slice(1)} `
        : slashInsertion(command.name.slice(1));
    const span = isMention ? mentionQuery! : commandQuery;
    // Nothing is being typed at the caret (a click on a stale palette): leave the
    // draft alone rather than splice at an arbitrary offset.
    if (!span) return;
    const from = span.start;
    const to = span.end;
    const before = input.slice(0, from);
    const after = input.slice(to);
    const next = before + insert + after;
    const pos = before.length + insert.length;
    const apply = () => {
      setInput(next);
      setCaret(pos);
      requestAnimationFrame(() => {
        const ta = textareaRef.current;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(pos, pos);
        }
      });
    };
    if (pick.kind === 'add-then-insert') {
      const typed = input;
      void participants.add(pick.agentId).then((res) => {
        if (!res.ok) {
          toast(
            t('participants.addFailed', { defaultValue: 'Could not add the participant: {{error}}', error: res.error }),
            'error',
          );
          return;
        }
        // Only if the draft is still the one the pick was made on.
        if (inputRef.current === typed) apply();
      });
      return;
    }
    apply();
  }, [input, commandQuery, mentionQuery, inSessionNames, participants, t]);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Check if IME composition is in progress (e.g., Chinese pinyin input)
    if (e.nativeEvent.isComposing) {
      return;
    }

    // Recording: Enter stops and sends, Escape discards the recording. Escape is
    // stopped here so Chat.tsx's window-level listener does not also abort a
    // running turn. Every other key is inert — the textarea is read-only.
    if (speechRef.current.phase !== 'idle') {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (speechRef.current.phase === 'recording') {
          sendAfterSpeechRef.current = true;
          void speechRef.current.stop('manual');
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation?.();
        speechRef.current.cancel();
      }
      return;
    }

    // Command list keyboard navigation
    if (showCommands && filteredCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filteredCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % filteredCommands.length);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSelectCommand(filteredCommands[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setCommandsDismissed(true);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        handleSelectCommand(filteredCommands[selectedIndex]);
        return;
      }
    }

    // The `↑`-from-empty message history. Deliberately AFTER the palette block
    // (which returns for the keys it owns) and BEFORE the send below, so a
    // chosen row can never fall through into a send. Every rule lives in
    // composerHistoryKey — see that file for why `↑` only opens on an empty
    // box and why Enter fills instead of sending.
    const historyAction = composerHistoryKey(e.key, {
      // `showHistory`, not `historyOpen`: the list only owns keys while it is
      // actually on screen. A hidden-but-open list swallowing every keystroke is
      // exactly the bug the two names exist to prevent.
      open: showHistory,
      index: historyIndex,
      text: input,
      historyLength: history.length,
      paletteOpen: showCommands && filteredCommands.length > 0,
    });
    if (historyAction.type !== 'none') {
      e.preventDefault();
      // STOP THE EVENT HERE. Chat.tsx keeps a window-level keydown listener that
      // aborts the running turn on Escape; without this, closing the list would
      // also kill the generation the user is watching. React dispatches from its
      // root container, which is below window, so stopping the native event
      // there keeps it from ever reaching that listener.
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation?.();
      switch (historyAction.type) {
        case 'open':
          setHistoryOpen(true);
          setHistoryIndex(historyAction.index);
          return;
        case 'move':
          setHistoryIndex(historyAction.index);
          return;
        case 'accept':
          applyHistoryEntry(history[historyAction.index]);
          return;
        case 'close':
          setHistoryOpen(false);
          return;
      }
    }

    // Normal send (excluding IME composition state)
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSend();
    }
  }, [showCommands, filteredCommands, selectedIndex, handleSelectCommand, handleSend, showHistory, historyIndex, input, history, applyHistoryEntry]);

  // Capture one image File into state. Shared by paste, the file picker, and
  // drag-drop. The image is DOWNSCALED + re-encoded on the client (prepareImage)
  // so a multi-MB photo uploads as tens of KB with no model-visible quality loss.
  // Unsupported types are ignored; a decode failure falls back to the raw file.
  const addImageFile = useCallback(
    async (file: File) => {
      const supportedTypes: ImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
      const mediaType = supportedTypes.find((t) => file.type === t);
      if (!mediaType) return;
      if (file.size > MAX_IMAGE_SIZE) {
        alert(t('chat.imageSizeLimit', { size: (file.size / 1024 / 1024).toFixed(2) }));
        return;
      }
      const push = (data: string, preview: string, media_type: ImageMediaType) =>
        setImages((prev) => [
          ...prev,
          { id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, data, preview, media_type },
        ]);
      try {
        const prepared = await prepareImage(file, mediaType);
        push(prepared.data, prepared.preview, prepared.media_type);
      } catch {
        // Fallback: send the original untouched rather than lose the attachment.
        const dataUrl = await blobToDataUrl(file);
        push(dataUrl.replace(/^data:[^;]+;base64,/, ''), dataUrl, mediaType);
      }
    },
    [t],
  );

  // ONE RULE FOR PASTE, DROP AND THE ATTACH BUTTON (specs/chat-file-attachments.md
  // §3.1): a supported image attaches inline; any other file or folder becomes a
  // chip carrying its absolute path. A file with no path behind it (a plain
  // browser, a bitmap an app put on the clipboard) is skipped. `dirs[i]` says
  // whether `list[i]` is a folder — read from the event's items while it lasts.
  const takeOsFiles = useCallback(
    (list: readonly File[], dirs: readonly boolean[]) => {
      const chips: ComposerFile[] = [];
      list.forEach((f, i) => {
        const folder = dirs[i] === true;
        if (!folder && isInlineImage(f)) {
          void addImageFile(f);
          return;
        }
        const p = osFilePath(f);
        if (p) chips.push(composerFileFrom(p, { size: f.size, modified: f.lastModified, folder }));
      });
      if (chips.length > 0) setFiles((prev) => addComposerFiles(prev, chips));
      return chips.length;
    },
    [addImageFile],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const fileItems = Array.from(dt.items ?? []).filter((item) => item.kind === 'file');
      const list: File[] = [];
      const dirs: boolean[] = [];
      for (const item of fileItems) {
        const f = item.getAsFile();
        if (!f) continue;
        list.push(f);
        dirs.push(entryIsDirectory(item));
      }
      const text = dt.getData('text/plain');
      // Files copied in Finder / Explorer: every one has a path and the text on
      // the clipboard only names them → attach them all. Copied words beside the
      // files, or a file without a path, falls back to images-only as before.
      const others = list.filter((f, i) => dirs[i] || !isInlineImage(f));
      if (others.length > 0) {
        const paths = others.map((f) => osFilePath(f));
        if (paths.every((p): p is string => !!p) && textOnlyNamesFiles(text, paths)) {
          e.preventDefault();
          takeOsFiles(list, dirs);
          return;
        }
      }
      // Chromium does not always hand the event the copied files: a Finder copy
      // can arrive as the file's name in text, or as "Files" with an empty list
      // and no text at all, and its default paste then types the name. The main
      // process reads the real list off the system clipboard. Files there mean
      // the last copy WAS a file copy (copying text elsewhere clears them), so
      // the text beside them is not re-checked. Asked for every paste not handled
      // above except a long text — one synchronous IPC is a few milliseconds.
      if (text.length <= 8192) {
        const copied = copiedFilesOnClipboard();
        if (copied.length > 0) {
          e.preventDefault();
          const inline = new Set<string>();
          list.forEach((f, i) => {
            if (!dirs[i] && isInlineImage(f)) {
              void addImageFile(f);
              const p = osFilePath(f);
              if (p) inline.add(p);
            }
          });
          const chips = copied
            .filter((c) => !inline.has(c.path))
            .map((c) => composerFileFrom(c.path, { size: c.size, modified: c.modified, folder: c.folder }));
          if (chips.length > 0) setFiles((prev) => addComposerFiles(prev, chips));
          return;
        }
      }
      if (list.length === 0) return;
      let handled = false;
      list.forEach((f, i) => {
        if (!dirs[i] && isInlineImage(f)) {
          void addImageFile(f);
          handled = true;
        }
      });
      if (handled) e.preventDefault();
    },
    [addImageFile, takeOsFiles],
  );

  // File-picker: a hidden <input type="file"> the attach button triggers.
  const fileInputRef = useRef<HTMLInputElement>(null);
  const onPickFiles = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const picked = e.target.files;
      if (picked) takeOsFiles(Array.from(picked), []);
      e.target.value = ''; // allow re-picking the same file
    },
    [takeOsFiles],
  );

  // Drag-and-drop onto the composer.
  const [dragOver, setDragOver] = useState(false);
  // Which kind of drag is hovering, so the overlay names the right action:
  // 'os' = files from Finder/Explorer (images attach, others → path);
  // 'ref' = a row from the in-app file browser (→ relative path).
  const [dragKind, setDragKind] = useState<'os' | 'ref' | null>(null);
  const onDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      setDragKind(null);
      // Files dragged from the OS (Finder/Explorer): a supported image ATTACHES
      // inline; any other file or folder becomes a chip carrying its absolute
      // path (specs/chat-file-attachments.md §3.1). A drop can mix both.
      const dropped = e.dataTransfer?.files;
      if (dropped && dropped.length > 0) {
        const dirs = Array.from(e.dataTransfer?.items ?? [])
          .filter((item) => item.kind === 'file')
          .map(entryIsDirectory);
        takeOsFiles(Array.from(dropped), dirs);
        return;
      }
      // A file/folder dragged from the in-app file browser → insert its cwd-
      // relative path at the caret. Trailing space so the next keystroke is not
      // glued to the path.
      const ref = e.dataTransfer?.getData(FILE_REF_MIME) ?? '';
      if (ref) insertAtCaret(ref.endsWith(' ') ? ref : `${ref} `);
    },
    [takeOsFiles, insertAtCaret],
  );
  const onDragOver = useCallback((e: DragEvent) => {
    const types = Array.from(e.dataTransfer?.types ?? []);
    const isRef = types.includes(FILE_REF_MIME);
    if (types.includes('Files') || isRef) {
      e.preventDefault();
      setDragOver(true);
      setDragKind(isRef ? 'ref' : 'os');
    }
  }, []);
  const onDragLeave = useCallback((e: DragEvent) => {
    if (e.currentTarget === e.target) {
      setDragOver(false);
      setDragKind(null);
    }
  }, []);

  const handleRemoveImage = useCallback((id: string) => {
    setImages((prev) => prev.filter((img) => img.id !== id));
  }, []);
  const handleRemoveFile = useCallback((path: string) => {
    setFiles((prev) => prev.filter((f) => f.path !== path));
  }, []);

  // Every row in the "/" list now comes from the harness, so there is one badge
  // rather than a builtin/owned distinction that no longer exists. File rows are
  // never badged — they render their path instead.
  const getSourceLabel = (source: CommandInfo['source']) =>
    source === 'file' ? '' : t('commandManager.badgeOwned');

  const getSourceColor = (source: CommandInfo['source']) =>
    source === 'file'
      ? ''
      : 'bg-success/15 text-success';

  // A small glyph so a unified "/" list still tells command / skill / subagent
  // apart at a glance. Commands (the default) get none to stay uncluttered.
  const getKindGlyph = (kind: CommandInfo['kind']) => {
    switch (kind) {
      case 'skill':
        return '🧩';
      case 'subagent':
        return '🤖';
      default:
        return null;
    }
  };

  return (
    <div
      className={`border-t bg-background relative ${dragOver ? 'border-brand ring-1 ring-brand/40' : 'border-transparent'}`}
      onDrop={onDrop}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-brand/5 text-xs text-brand">
          {dragKind === 'ref'
            ? t('chat.dropPath', { defaultValue: 'Drop to insert file path' })
            : t('chat.dropOsFiles', { defaultValue: 'Drop to attach files' })}
        </div>
      )}
      <ImagePreview images={images} onRemove={handleRemoveImage} disabled={disabled} />
      <AttachedFileChips files={files} onRemove={handleRemoveFile} disabled={disabled} className="px-4 pt-3" />

      {/* Command candidate list */}
      {showCommands && filteredCommands.length > 0 && (
        <div
          ref={commandListRef}
          className="absolute bottom-full left-0 right-0 mx-4 mb-2 max-h-64 overflow-y-auto bg-card border border-border rounded-lg shadow-lg"
        >
          {filteredCommands.map((cmd, index) => {
            // THREE groups: agents (the `@` layer), files/folders, and harness
            // commands. A header is drawn at each boundary so they never read as one
            // list — under `@` the first two appear, under `/` only the third.
            const groupOf = (r: PaletteEntry | undefined): MentionGroup | 'files' | 'commands' | '' =>
              r === undefined
                ? ''
                : r.agent
                  ? mentionGroupOf(r, inSessionNames)
                  : r.file
                    ? 'files'
                    : 'commands';
            const prev = index > 0 ? filteredCommands[index - 1] : undefined;
            const group = groupOf(cmd);
            const groupHeader =
              index === 0 || groupOf(prev) !== group
                ? group === 'session'
                  ? t('participants.palette.sessionGroup', { defaultValue: 'In this conversation' })
                  : group === 'outside'
                    ? t('participants.palette.outsideGroup', { defaultValue: 'Registered · not in this conversation' })
                    : group === 'agents'
                  ? t('chatInput.agentsGroup', { defaultValue: 'Agents' })
                  : group === 'files'
                    ? t('chatInput.filesGroup', { defaultValue: 'Files & folders' })
                    : t('chatInput.commandsGroup', { defaultValue: 'Commands' })
                : null;
            // P3-M12a: what the stage tells the user is now its SCOPE, not a
            // refusal. Every agent row is pickable; the tooltip says how far this
            // one can be trusted to act, in the same words the engine enforces.
            // A participant does not grow (R3.8): no stage, no scope hint — its
            // avatar and whether it is in this conversation say what matters.
            const participantInfo = cmd.agent?.participant
              ? participants.lookup('', cmd.name.slice(1)) ??
                participants.registered.find((p) => p.name.toLowerCase() === cmd.name.slice(1).toLowerCase())
              : undefined;
            const outside = group === 'outside';
            const scopeHint = cmd.agent?.participant
              ? outside
                ? t('participants.palette.addToUse', { defaultValue: 'Add as a participant' })
                : undefined
              : cmd.agent
              ? t(`chatInput.agentScope.${cmd.agent.stage}`, {
                  defaultValue:
                    cmd.agent.stage === 'butterfly'
                      ? 'Can take multi-step work on its own.'
                      : 'Still growing — it can read, draft and propose, and its actions are limited until it has been measured on more of your work.',
                })
              : undefined;
            return (
              <div key={cmd.name}>
                {groupHeader && (
                  <div className="px-4 py-1 text-[0.714rem] uppercase tracking-wider text-muted-foreground bg-muted/40">
                    {groupHeader}
                  </div>
                )}
                <div
                  onClick={() => handleSelectCommand(cmd)}
                  title={scopeHint}
                  data-palette-group={group}
                  className={`px-4 py-2 ${
                    index === selectedIndex ? 'bg-brand/10 cursor-pointer' : 'hover:bg-accent cursor-pointer'
                  } ${outside ? 'opacity-60' : ''}`}
                >
                  <div className="flex items-center gap-3">
                    {participantInfo ? (
                      <ParticipantAvatar avatar={participantInfo.avatar} color={participantInfo.color} size="xs" />
                    ) : null}
                    <span className="font-mono text-sm font-medium text-foreground">
                      {/* A folder shows its trailing slash, which is also what
                          picking it inserts — so the row reads as what it does. */}
                      {(mentionQuery ? '@' : '/') + cmd.name.slice(1) + (cmd.file?.isDir ? '/' : '')}
                    </span>
                    {getKindGlyph(cmd.kind) && (
                      <span className="text-xs" title={cmd.kind}>
                        {getKindGlyph(cmd.kind)}
                      </span>
                    )}
                    <span className="flex-1 text-sm text-muted-foreground truncate">
                      {/* The description is the one the user wrote when registering
                          the row, so there is nothing to translate — the old
                          `commands.<verb>` lookup existed for the shipped builtins
                          and would now try to localise a user's own verb name. A
                          file row has no description at all. */}
                      {cmd.file ? '' : cmd.description}
                    </span>
                    {cmd.file ? (
                      <span className="text-xs text-muted-foreground whitespace-nowrap">
                        {cmd.file.isDir
                          ? t('chatInput.folder', { defaultValue: 'folder' })
                          : t('chatInput.file', { defaultValue: 'file' })}
                      </span>
                    ) : cmd.agent?.participant ? (
                      <span
                        className={`text-xs px-1.5 py-0.5 rounded whitespace-nowrap ${
                          outside ? 'text-muted-foreground' : 'bg-accent text-brand'
                        }`}
                        data-testid={outside ? 'palette-add-to-use' : 'palette-participant'}
                      >
                        {outside
                          ? t('participants.palette.addToUse', { defaultValue: 'Add as a participant' })
                          : t('participants.palette.participant', { defaultValue: 'participant' })}
                      </span>
                    ) : cmd.agent ? (
                      <span
                        className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground whitespace-nowrap"
                        title={t(`growth.stage.${cmd.agent.stage}`, { defaultValue: cmd.agent.stage })}
                      >
                        {GROWTH_GLYPH[cmd.agent.stage]}{' '}
                        {t(`growth.stage.${cmd.agent.stage}`, { defaultValue: cmd.agent.stage })}{' '}
                        {cmd.agent.percent}%
                      </span>
                    ) : (
                      <span
                        className={`text-xs px-1.5 py-0.5 rounded ${getSourceColor(cmd.source)}`}
                      >
                        {getSourceLabel(cmd.source)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Message history ("↑" on an empty box). Same container, highlight and
          metrics as the command palette above — one popup language for the
          composer, not two. `absolute bottom-full` with the same `mx-4` inset
          keeps it inside this panel's width, so it cannot bleed into the
          Explorer panel beside it. */}
      {showHistory && (
        <div
          ref={historyListRef}
          className="absolute bottom-full left-0 right-0 mx-4 mb-2 max-h-64 overflow-y-auto bg-card border border-border rounded-lg shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-1 text-[0.714rem] uppercase tracking-wider text-muted-foreground bg-muted/40">
            <span>{t('chatInput.historyGroup', { defaultValue: 'Your messages in this session' })}</span>
            <span className="normal-case tracking-normal whitespace-nowrap">
              {t('chatInput.historyHint', { defaultValue: 'Enter fills · Esc closes' })}
            </span>
          </div>
          {/* OLDEST AT TOP, NEWEST AT THE BOTTOM — next to the composer it came
              from. `history` is newest-first and ArrowUp walks that array
              forward, so rendering it in array order put the newest row at the
              top and made pressing ↑ move the highlight DOWN. An arrow that
              moves the selection the other way needs a legend to explain it,
              which is the tell that the layout is wrong rather than the keys.
              Reversed here, ↑ moves up the list AND further back in time. */}
          {history
            .map((entry, index) => ({ entry, index }))
            .reverse()
            .map(({ entry, index }) => (
              <div
                key={`${index}-${entry.slice(0, 32)}`}
                onClick={() => applyHistoryEntry(entry)}
                // `data-active` is what the scroll effect above looks for, and
                // what a test can assert on. `aria-selected` says the same thing
                // to a screen reader.
                data-active={index === historyIndex ? 'true' : 'false'}
                aria-selected={index === historyIndex}
                // A LEFT BAR PLUS A TINT, not a tint alone. The palette's
                // `bg-brand/10` is legible there because its rows carry icons and
                // a second line to sit against; on a list of bare sentences at
                // 10% alpha it is close to invisible, and a selection nobody can
                // see reads as arrow keys that do nothing. Same accent the model
                // switcher marks its current row with.
                className={`px-4 py-2 cursor-pointer border-l-2 ${
                  index === historyIndex
                    ? 'border-brand bg-brand/15'
                    : 'border-transparent hover:bg-accent'
                }`}
              >
                <div className="text-sm text-foreground truncate">{composerHistoryPreview(entry)}</div>
              </div>
            ))}
        </div>
      )}

      {/* Composer box: textarea on top, action toolbar beneath — so a taller
          (3-line) input keeps the controls anchored to the bottom-left like a
          normal LLM input, instead of the icons floating beside a tall field. */}
      <div className="p-4">
        {/* The composer card (shell-look-and-feel section 5): a raised card
            whose border turns brand on focus, like the prototype's input box. */}
        <div className="flex flex-col rounded-xl border-[1.5px] border-border bg-card shadow-card transition-colors focus-within:border-brand">
          <div className="relative">
          <textarea
            ref={textareaRef}
            value={input}
            readOnly={speechLive}
            onChange={(e) => {
              setInput(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              // Typing is an answer to the list: the user is writing something
              // new, so stop offering the old messages. (This fires on user
              // edits only — filling from history sets state directly.)
              if (historyOpen) setHistoryOpen(false);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            // Load the speech engine while the user is about to type or talk.
            onFocus={speech.prewarm}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            // SHORTER IN A SMALL HOST, not clipped there. The floor exists so
            // the placeholder is never cut off, which means the placeholder is
            // what sets the floor's cost; in the selection popup the full hint
            // (commands, subagents, mid-sentence skills) would charge a 320px
            // box for a session's worth of instructions. So the popup asks a
            // shorter question. See composerHeight.ts.
            placeholder={
              disabled || running
                ? t(compactPlaceholder ? 'chat.placeholderDisabledCompact' : 'chat.placeholderDisabled')
                : t(compactPlaceholder ? 'chat.placeholderCompact' : 'chat.placeholder')
            }
            rows={3}
            className={`w-full resize-none px-4 pt-3 pb-1 bg-transparent border-0 focus:outline-none placeholder-slate-9 ${
              speechLive ? 'text-transparent caret-transparent placeholder-transparent' : 'text-foreground'
            }`}
          />
          {speechLive && (
            // The live transcript, laid over the (now transparent) textarea with
            // the same padding. TOP-aligned, like typed text fills the box; once it
            // outgrows the box it scrolls so the newest words stay in view.
            <div
              ref={speechLiveRef}
              className="pointer-events-none absolute inset-0 overflow-y-auto px-4 pt-3 pb-1 text-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              data-testid="speech-live"
            >
              <p className="whitespace-pre-wrap break-words">
                {speechBaseRef.current.trim() && <span>{speechBaseRef.current.trimEnd()} </span>}
                <span>{speech.committed}</span>
                <span className="opacity-50">{speech.tentative}</span>
                {!speech.committed && !speech.tentative && (
                  <span className="text-muted-foreground">
                    {!speech.micOpen
                      ? t('speech.openingMic', { defaultValue: 'Opening the microphone…' })
                      : speech.phase === 'starting'
                        ? t('speech.preparing', { defaultValue: 'Preparing speech recognition… you can start talking now.' })
                        : t('speech.listening', { defaultValue: 'Listening…' })}
                  </span>
                )}
              </p>
            </div>
          )}
          </div>

          {/* Action toolbar */}
          <div className="flex items-center gap-1 px-2 pb-2">
            {/* Attach files: opens the file picker (paste and drag-drop also work). */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={onPickFiles}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
              className="p-2 text-muted-foreground hover:text-foreground hover:bg-accent active:bg-muted active:scale-95 rounded-lg transition-all disabled:opacity-40"
              title={t('chat.attachFile', { defaultValue: 'Attach files' })}
            >
              <Paperclip className="w-5 h-5" aria-hidden />
            </button>

            {/* User messages list button */}
            {onShowUserMessages && (
              <button
                onClick={onShowUserMessages}
                className="p-2 text-muted-foreground hover:text-foreground hover:bg-accent active:bg-muted active:scale-95 rounded-lg transition-all"
                title={t('chat.userMessages')}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
            )}

            {/* Project notes button */}
            {onOpenNote && (
              <button
                onClick={onOpenNote}
                className="p-2 text-muted-foreground hover:text-foreground hover:bg-accent active:bg-muted active:scale-95 rounded-lg transition-all"
                title={t('chat.projectNotes')}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
              </button>
            )}

            {/* Scheduled task button */}
            {onCreateScheduledTask && (
              <div className="relative">
                <button
                  onClick={() => setShowScheduler(!showScheduler)}
                  className={`p-2 rounded-lg transition-all ${
                    showScheduler
                      ? 'text-brand bg-brand/10'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent active:bg-muted active:scale-95'
                  }`}
                  title={t('chat.scheduledTasks')}
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <circle cx="12" cy="12" r="10" strokeWidth={2} />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6l4 2" />
                  </svg>
                </button>
                {showScheduler && (
                  <ScheduleTaskPopover
                    onClose={() => setShowScheduler(false)}
                    onCreate={onCreateScheduledTask}
                  />
                )}
              </div>
            )}

            {/* Voice input: mic / waveform + stop. Holds the right-alignment so
                the send button stays last whether or not it renders. */}
            <div className="ml-auto flex items-center">
              <SpeechControls speech={speech} disabled={disabled} enabled={speechSettings.enabled} />
            </div>

            {/* Send. The same `handleSend` Enter calls — a pointer path to it,
                not a second way of sending. Round, on the brand gradient.
                While recording it stops and sends what was said. */}
            <button
              type="button"
              onClick={handleSendClick}
              disabled={disabled || (!speechLive && !input.trim() && images.length === 0)}
              className="ml-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-brand-gradient text-primary-foreground shadow-card transition-all hover:opacity-90 active:scale-95 disabled:opacity-40 disabled:shadow-none"
              title={t('mobile.send')}
              aria-label={t('mobile.send')}
              data-testid="composer-send"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </div>

    </div>
  );
});
