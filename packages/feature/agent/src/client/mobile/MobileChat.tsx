'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { AppError } from '@cockpit/effect-core';
import { useChatHistory } from '../useChatHistory';
import { useChatStream } from '../useChatStream';
import { useLiveStream } from '../useLiveStream';
import { MessageList, type MessageListHandle } from '../MessageList';
import { MobileChatInput } from './MobileChatInput';
import { requestSpeechCorrection } from '../speech/speechCorrection';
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
import type { ChatMessage, ChatEngine } from '../types';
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
}

export function MobileChat({ cwd, initialSessionId, initialTitle, onBack, isActive = true }: MobileChatProps) {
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

  // Reading here clears the shared "new reply" mark on every screen
  // (device-handoff R20, R22): on open and when a watched run ends.
  useMobileMarkRead(cwd, { isActive, running: isRunning, sessionId: liveSessionId });

  // A dictated message is corrected by Haiku first (specs/speech-input.md §5),
  // with the same pending bubble and notice as the desktop chat.
  const [speechPending, setSpeechPending] = useState<string | null>(null);
  const onSend = useCallback(async (content: string, meta?: { speech?: boolean }) => {
    if (!meta?.speech) {
      handleSend(content);
      return;
    }
    setSpeechPending(content);
    try {
      const r = await requestSpeechCorrection(content, { sessionId: liveSessionId, cwd });
      handleSend(r.text, undefined, { speech: { raw: content, status: r.status } });
    } finally {
      setSpeechPending(null);
    }
  }, [handleSend, liveSessionId, cwd]);

  return (
    <div className="flex h-[100dvh] flex-col bg-card">
      {/* Back bar */}
      <div className="flex flex-shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{title || '…'}</div>
          <div className="truncate text-xs text-muted-foreground">{projectNameFromCwd(cwd)}</div>
        </div>
      </div>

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
        onStop={handleStop}
        isRunning={isRunning}
        disabled={isRunning}
        draftSessionId={initialSessionId}
      />
    </div>
  );
}
