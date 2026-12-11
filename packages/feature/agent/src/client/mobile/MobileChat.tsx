'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { ChevronLeft, Square, Users } from 'lucide-react';
import { MobileSideRail } from './MobileSideRail';
import { useTranslation } from 'react-i18next';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { AppError } from '@cockpit/effect-core';
import { useChatHistory } from '../useChatHistory';
import { useChatStream } from '../useChatStream';
import { useLiveStream } from '../useLiveStream';
import { MessageList, type MessageListHandle } from '../MessageList';
import { MobileChatInput } from './MobileChatInput';
import { requestSpeechCorrection, type SpeechMeta } from '../speech/speechCorrection';
import { SpeechPendingBubble } from '../speech/SpeechNotice';
import { ToolApprovalPrompt } from '../ToolApprovalPrompt';
import { useMobileMarkRead } from './mobileRead';
import {
  ASSUMED_ACTING_AGENT,
  thinkingDisplayName,
  type ActingAgent,
} from '../actingAgent';
import { GENERIC_ENGINE_NAME } from '../engineName';
import i18n from '@cockpit/shared-i18n';
import type { ChatMessage, ChatEngine, ImageInfo, ModelRoute } from '../types';
import { ModelSwitcher } from '../ModelSwitcher';
import { ParticipantRoster, type SpeakingId } from '../ParticipantRoster';
import { ParticipantsProvider, useParticipantsState } from '../ParticipantsContext';
import { useMobileQueue } from './useMobileQueue';
import { projectNameFromCwd } from '@cockpit/shared-utils';

// Per-session engine, persisted by the desktop tab system. Naby is single-engine
// (the ollama/deepseek per-model tab state was removed with the engine picker),
// so this only carries the engine identity for display/streaming.
interface ResolvedRun {
  engine?: ChatEngine;
}

// Mobile chat surface for /m. Reuses the proven streaming orchestration from
// Chat.tsx (history + stream + live viewer) but with a touch-only shell: a back
// bar, the shared MessageList renderer, and the minimal MobileChatInput.
//
// Deliberately omitted vs desktop Chat: header/sidebar, PTY mode + floating
// window, plan-mode toggle, ollama/deepseek pickers, image paste, and the
// git/comments/note/scheduled-task buttons. Always SDK mode.
interface MobileChatProps {
  cwd: string;
  initialSessionId: string;
  initialTitle?: string;
  onBack: () => void;
  // Whether this chat screen is the one on-screen. Kept mounted (slid off-screen)
  // when false so swipe-back/forward never re-fetches history; forwarded to
  // MessageList, which re-scrolls to bottom when it becomes active again.
  isActive?: boolean;
  /** False in the two-pane layout, where the list is already on screen
   *  (specs/mobile-ui.md §4.2). */
  showBack?: boolean;
  /** Folded foldable: back and participants move to a side rail, the title
   *  shrinks to one line (specs/mobile-ui.md §4.3). */
  rail?: boolean;
}

export function MobileChat({ cwd, initialSessionId, initialTitle, onBack, isActive = true, showBack = true, rail = false }: MobileChatProps) {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [title, setTitle] = useState<string>(initialTitle ?? '');
  const [resolved, setResolved] = useState<ResolvedRun>({});
  const messageListRef = useRef<MessageListHandle>(null);
  // WHO the loading bubble names on the phone. The same rule as desktop (see
  // actingAgent.ts): the acting AGENT, defaulting to the persona because an
  // unaddressed turn is the persona's, and never the engine brand unless the turn
  // reports no agent at all. Without this the phone said "AI is thinking" — the
  // generic fallback — which is the same mistake in a duller costume.
  const [actingAgent, setActingAgent] = useState<ActingAgent | null>(ASSUMED_ACTING_AGENT);
  const thinkingName = thinkingDisplayName({
    acting: actingAgent,
    personaLabel: i18n.t('chat.personaName', { defaultValue: 'naby' }),
    // No <EngineSwitcher/> on mobile to report a brand, so the fallback is the
    // generic label this screen already used.
    engineName: GENERIC_ENGINE_NAME,
  });

  // Resolve this session's persisted engine + model from session.json (same as
  // the desktop tab system). Runs once; failures are non-fatal (we fall back to
  // the engine echoed by history and the server's default model).
  useEffect(() => {
    const eff = Effect.tryPromise({
      try: async () => {
        const res = await fetch(`/api/project-state?cwd=${encodeURIComponent(cwd)}`);
        if (!res.ok) return null;
        return (await res.json()) as {
          engines?: Record<string, string>;
        };
      },
      catch: (cause) => new AppError({ message: 'loadProjectState failed', cause }),
    });
    BrowserRuntime.runPromiseExit(eff).then((exit) => {
      if (exit._tag === 'Success' && exit.value) {
        const d = exit.value;
        setResolved({
          engine: d.engines?.[initialSessionId] as ChatEngine | undefined,
        });
      }
    });
  }, [cwd, initialSessionId]);

  // #10 (mirrors Chat.tsx): whether the live stream is currently rendering this
  // run, so the initial disk load defers to it instead of double-rendering.
  const [liveRunning, setLiveRunning] = useState(false);
  const liveRunningRef = useRef(false);
  useEffect(() => { liveRunningRef.current = liveRunning; }, [liveRunning]);

  // THE MODEL CHIP (specs/mobile-ui.md §7 C2): the desktop's <ModelSwitcher/>
  // with its catalog and rules. It needs the active engine identity, which the
  // desktop gets from <EngineSwitcher/>; the phone reads the same /api/naby.
  const [activeEngine, setActiveEngine] = useState<{ engineId: string | null; selectedProvider: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await fetch('/api/naby');
        if (!res.ok) return;
        const d = (await res.json()) as { engine?: { id?: string }; settings?: { selectedProvider?: string } };
        if (alive) setActiveEngine({ engineId: d.engine?.id ?? null, selectedProvider: d.settings?.selectedProvider ?? null });
      } catch {
        /* the chip falls back to the curated catalog */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const selectedModelRef = useRef('');
  const handleModelChange = useCallback((model: string) => {
    selectedModelRef.current = model;
  }, []);
  const getModel = useCallback(() => selectedModelRef.current, []);
  const [liveRoute, setLiveRoute] = useState<ModelRoute | null>(null);
  // The queue's run-outcome hook, filled in once the queue exists below.
  const runErrorRef = useRef<(message: string | null) => void>(() => {});
  const onRunError = useCallback((message: string | null) => runErrorRef.current(message), []);

  // History first — it yields the authoritative engine (echoed by /api/session-by-path).
  const {
    isLoadingHistory,
    isLoadingMore,
    hasMoreHistory,
    loadMoreHistory,
    loadHistoryByCwdAndSessionId,
    loadedSessionId,
    loadedEngine,
  } = useChatHistory(messages, setMessages, sessionId, {
    cwd,
    initialSessionId,
    onSessionId: setSessionId,
    onTitleChange: setTitle,
    liveRunningRef,
  });

  // Send on the session's native engine: prefer the persisted tab engine, then
  // the engine echoed by history. undefined → claude.
  const engine: ChatEngine | undefined = resolved.engine ?? loadedEngine ?? undefined;

  const noop = useCallback(() => {}, []);
  // Reconcile-on-run-end (mirrors Chat.tsx): useChatStream is constructed before
  // loadHistoryByCwdAndSessionId / liveSessionId exist, so the disk-reload closure is
  // injected into this ref below and invoked via a stable thunk.
  const reconcileFromDiskRef = useRef<(() => void) | null>(null);
  const {
    isLoading,
    apiRetryInfo,
    handleSend,
    handleStop,
  } = useChatStream(messages, setMessages, {
    sessionId,
    cwd,
    engine,
    planMode: false,
    onSessionId: setSessionId,
    onFetchTitle: noop,
    // Mirrors Chat.tsx: when a run this screen ORIGINATED ends, reconcile from disk so
    // temp live bubbles converge to canonical uuids — without this the next snapshot /
    // incremental load can double-render the turn on mobile.
    onRunComplete: () => reconcileFromDiskRef.current?.(),
    onActingAgent: setActingAgent,
    onModelRoute: setLiveRoute,
    onRunError,
    getModel,
  });

  // Live viewer: tail the active run whenever we're viewing this session and not
  // the one currently sending. Lets a run started elsewhere (desktop / scheduled
  // task) stream live on the phone — the core "did it finish?" monitoring case.
  const liveSessionId = loadedSessionId || sessionId;
  const liveViewerEnabled = !isLoading && !!liveSessionId;
  useLiveStream(liveSessionId, setMessages, liveViewerEnabled, engine, {
    onRunningChange: (r) => { liveRunningRef.current = r; setLiveRunning(r); },
    onComplete: () => {
      if (liveSessionId) loadHistoryByCwdAndSessionId(cwd, liveSessionId, true);
    },
  });
  useEffect(() => {
    if (!liveViewerEnabled) setLiveRunning(false);
  }, [liveViewerEnabled]);

  // Keep the originator's reconcile-on-run-end closure current (same disk reload the
  // viewer's onComplete uses).
  useEffect(() => {
    reconcileFromDiskRef.current = () => {
      if (liveSessionId) loadHistoryByCwdAndSessionId(cwd, liveSessionId, true);
    };
  }, [cwd, liveSessionId, loadHistoryByCwdAndSessionId]);

  const isRunning = isLoading || liveRunning;

  // Participants (C1): the desktop's roster and state, one conversation's worth.
  const participantsState = useParticipantsState(liveSessionId ?? null, {
    cwd,
    onSessionMinted: setSessionId,
    awaitingSession: !!initialSessionId && !liveSessionId,
  });
  const { refresh: refreshParticipants } = participantsState;
  const wasRunningRef = useRef(false);
  useEffect(() => {
    const was = wasRunningRef.current;
    wasRunningRef.current = isRunning;
    // A turn ended: naby may have recommended someone (multi-agent-chat §8.13).
    if (was && !isRunning) refreshParticipants();
  }, [isRunning, refreshParticipants]);
  const speakingId: SpeakingId = !isRunning
    ? null
    : actingAgent?.participant && actingAgent.id
      ? actingAgent.id
      : actingAgent?.persona
        ? 'naby'
        : null;

  // The "send next" queue (C4) and the one stop path (C5).
  const sendNow = useCallback((content: string, images?: ImageInfo[]) => void handleSend(content, images), [handleSend]);
  const queue = useMobileQueue({ running: isRunning, send: sendNow, stop: handleStop });
  runErrorRef.current = queue.onRunError;

  // Reading here clears the shared "new reply" mark on every screen
  // (device-handoff R20, R22): on open and when a watched run ends.
  useMobileMarkRead(cwd, { isActive, running: isRunning, sessionId: liveSessionId });

  // A dictated message is corrected by Haiku first (specs/speech-input.md §5),
  // with the same pending bubble and notice as the desktop chat.
  const [speechPending, setSpeechPending] = useState<string | null>(null);
  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;
  const onSend = useCallback(async (content: string, images?: ImageInfo[], meta?: { speech?: boolean }) => {
    let text = content;
    let speech: SpeechMeta | undefined;
    if (meta?.speech) {
      setSpeechPending(content);
      try {
        const r = await requestSpeechCorrection(content, { sessionId: liveSessionId, cwd });
        text = r.text;
        speech = { raw: content, status: r.status };
      } finally {
        setSpeechPending(null);
      }
    }
    // A turn is running: wait for it (C4). The queue carries text only, so the
    // "corrected · show original" notice is not kept for a queued message.
    if (isRunningRef.current) {
      queue.enqueue(text, images);
      return;
    }
    handleSend(text, images, speech ? { speech } : undefined);
  }, [handleSend, liveSessionId, cwd, queue]);

  const strip = (
    <>
      <ModelSwitcher
        activeEngine={activeEngine}
        onModelChange={handleModelChange}
        liveRoute={liveRoute}
        sessionId={liveSessionId ?? null}
        menuPlacement="above"
      />
      <span className="flex-1" />
      {isRunning && (
        <button
          type="button"
          onClick={() => void queue.stop()}
          className="flex h-9 flex-shrink-0 items-center gap-1.5 rounded-full border border-destructive/50 px-3 text-xs font-medium text-destructive active:bg-destructive/10"
          data-testid="mobile-stop"
        >
          <Square className="h-3.5 w-3.5" fill="currentColor" aria-hidden />
          {t('mobile.stop')}
        </button>
      )}
    </>
  );

  // Rail mode: the roster opens beside the rail instead of living in a top bar.
  const [rosterOpen, setRosterOpen] = useState(false);
  useEffect(() => {
    if (!rail) setRosterOpen(false);
  }, [rail]);

  return (
    <ParticipantsProvider value={participantsState}>
    <div className={`flex h-[100dvh] bg-card ${rail ? 'flex-row' : 'flex-col'}`}>
    <div className={rail ? 'relative flex min-w-0 flex-1 flex-col pt-[env(safe-area-inset-top)]' : 'contents'}>
      {rail && (
        // One line instead of a two-line bar: the height goes to the conversation.
        <div className="flex flex-shrink-0 items-baseline gap-2 border-b border-border px-4 py-2" data-testid="mobile-chat-title">
          <span className="min-w-0 truncate text-sm font-medium">{title || '…'}</span>
          <span className="flex-shrink-0 truncate text-xs text-muted-foreground">{projectNameFromCwd(cwd)}</span>
        </div>
      )}
      {rail && rosterOpen && (
        <div className="absolute right-2 top-[52px] z-40 rounded-xl border border-border bg-popover p-2 shadow-lg" data-testid="mobile-roster-panel">
          <ParticipantRoster speakingId={speakingId} />
        </div>
      )}
      {/* Back bar */}
      {!rail && (
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        {showBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back"
            className="flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        ) : (
          <span className="w-2" aria-hidden />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{title || '…'}</div>
          <div className="truncate text-xs text-muted-foreground">{projectNameFromCwd(cwd)}</div>
        </div>
        {/* Participants (C1): who is in this conversation, add / remove. */}
        {/* Shrinks with the title (both min-w-0) and scrolls inside when the
            chips outgrow it; the title keeps at least a third of the bar. */}
        <div className="flex min-w-0 max-w-[66%] shrink items-center pr-1" data-testid="mobile-roster-bar">
          <ParticipantRoster speakingId={speakingId} scroll />
        </div>
      </div>
      )}

      {/* Messages */}
      {isLoadingHistory ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">…</div>
      ) : (
        <MessageList
          ref={messageListRef}
          messages={messages}
          isLoading={isRunning}
          cwd={cwd}
          sessionId={sessionId}
          engine={engine}
          apiRetryInfo={apiRetryInfo}
          hasMoreHistory={hasMoreHistory}
          isLoadingMore={isLoadingMore}
          onLoadMore={loadMoreHistory}
          isActive={isActive}
          thinkingName={thinkingName}
          thinkingPersona={!!actingAgent?.persona}
        />
      )}

      {/* A paused tool call awaiting Allow/Deny (remote-access R23, R27): a
          phone away from the desk is exactly where a turn must not sit stuck
          on an approval. Same self-contained prompt as the desktop chat. */}
      <ToolApprovalPrompt sessionId={liveSessionId ?? undefined} cwd={cwd} />

      {speechPending !== null && <SpeechPendingBubble raw={speechPending} />}

      {/* Composer */}
      <MobileChatInput
        onSend={onSend}
        draftSessionId={initialSessionId || undefined}
        queued={queue.items}
        onEditQueued={queue.edit}
        onDeleteQueued={queue.remove}
        handBack={queue.handBack}
        strip={strip}
      />
    </div>
    {rail && (
      <MobileSideRail
        top={[
          ...(showBack ? [{ key: 'back', icon: ChevronLeft, label: t('common.back', { defaultValue: 'Back' }), onClick: onBack, testId: 'rail-back' }] : []),
          { key: 'participants', icon: Users, label: t('participants.title', { defaultValue: 'Participants' }), onClick: () => setRosterOpen((o) => !o), active: rosterOpen, testId: 'rail-participants' },
        ]}
      />
    )}
    </div>
    </ParticipantsProvider>
  );
}
