'use client';

/**
 * The "send next" queue on the phone (specs/mobile-ui.md §7 C4). The rules are
 * the desktop's (messageQueue.ts, specs/chat-message-queue.md): a message sent
 * while a turn runs waits; when the run ends the queue goes out as one message;
 * after a stop or an error it comes back to the composer instead.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EMPTY_MESSAGE_QUEUE,
  clearRunOutcome,
  enqueueMessage,
  markErrored,
  markStopped,
  removeQueued,
  settleRunEnd,
  takeQueued,
  type MergedMessage,
  type MessageQueueState,
  type QueuedMessage,
} from '../messageQueue';
import type { ImageInfo } from '../types';

export type ComposerHandBack = { nonce: number; content: string; images?: ImageInfo[] };

export function useMobileQueue(opts: {
  running: boolean;
  send: (content: string, images?: ImageInfo[]) => void;
  stop: () => unknown;
}) {
  const queueRef = useRef<MessageQueueState>(EMPTY_MESSAGE_QUEUE);
  const [items, setItems] = useState<readonly QueuedMessage[]>(EMPTY_MESSAGE_QUEUE.items);
  const commit = useCallback((next: MessageQueueState) => {
    const prev = queueRef.current;
    if (next === prev) return;
    queueRef.current = next;
    if (next.items !== prev.items) setItems(next.items);
  }, []);

  const [handBack, setHandBack] = useState<ComposerHandBack | null>(null);
  const nonceRef = useRef(0);
  const restore = useCallback((m: MergedMessage | QueuedMessage) => {
    nonceRef.current += 1;
    setHandBack({ nonce: nonceRef.current, content: m.content, ...(m.images ? { images: m.images } : {}) });
  }, []);

  const enqueue = useCallback(
    (content: string, images?: ImageInfo[]) => commit(enqueueMessage(queueRef.current, content, images)),
    [commit],
  );
  const edit = useCallback(
    (id: string) => {
      const { state, item } = takeQueued(queueRef.current, id);
      if (!item) return;
      commit(state);
      restore(item);
    },
    [commit, restore],
  );
  const remove = useCallback((id: string) => commit(removeQueued(queueRef.current, id)), [commit]);
  const stopRef = useRef(opts.stop);
  stopRef.current = opts.stop;
  const stop = useCallback(() => {
    commit(markStopped(queueRef.current));
    return stopRef.current();
  }, [commit]);
  /** useChatStream's onRunError: null = a new turn started, text = it failed. */
  const onRunError = useCallback(
    (message: string | null) => commit(message === null ? clearRunOutcome(queueRef.current) : markErrored(queueRef.current)),
    [commit],
  );

  // The run ended: send what waited, or hand it back after a stop / error.
  // Deferred one tick, as on the desktop: the originator's stream end hands
  // over to the live viewer, which may report the same run running a moment.
  const sendRef = useRef(opts.send);
  sendRef.current = opts.send;
  const runningNowRef = useRef(opts.running);
  runningNowRef.current = opts.running;
  const wasRunningRef = useRef(false);
  useEffect(() => {
    const was = wasRunningRef.current;
    wasRunningRef.current = opts.running;
    if (!was || opts.running) return;
    const timer = setTimeout(() => {
      if (runningNowRef.current) return;
      const { state, action } = settleRunEnd(queueRef.current);
      commit(state);
      if (action.kind === 'send') sendRef.current(action.content, action.images);
      else if (action.kind === 'restore') restore(action);
    }, 0);
    return () => clearTimeout(timer);
  }, [opts.running, commit, restore]);

  return { items, enqueue, edit, remove, stop, onRunError, handBack };
}
