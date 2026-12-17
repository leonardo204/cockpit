'use client';

/**
 * memory-pages §9a R58a — SEMANTIC SEARCH STATUS, always visible.
 *
 *   EmbeddingStatusRow     Settings › Memory: state, detail, and the buttons
 *                          (turn on with size / off / retry / download again).
 *   EmbeddingBadge         the memory pages window header: "의미 검색 동작 중" /
 *                          "어휘 검색만".
 *   EmbeddingHealthWatcher top window: one toast when it goes from working to
 *                          broken (once per break, remembered across reloads).
 *
 * The words are decided by `embeddingStatusCopy` (pure, tested).
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { toast } from '@cockpit/shared-ui';
import { claimSettingsFocus } from './settingsFocus';

export type EmbeddingsWire = {
  state: 'off' | 'downloading' | 'indexing' | 'ready' | 'degraded' | 'error';
  model: string;
  bytes: number;
  progress?: number;
  indexed?: number;
  total?: number;
  lastSearchAt?: number;
  lastSearchMs?: number;
  today?: number;
  failures?: number;
  error?: string;
  retryAt?: number;
  errorSeq?: number;
  enabled: boolean;
  filesReady: boolean;
};

async function post(body: Record<string, unknown>): Promise<EmbeddingsWire | null> {
  try {
    const res = await fetch('/api/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as { embeddings?: EmbeddingsWire } | null;
    return res.ok && json?.embeddings ? json.embeddings : null;
  } catch {
    return null;
  }
}

const mb = (bytes: number) => Math.round(bytes / 1_000_000);

/** The settings-focus anchor of the embedding model panel. */
export const EMBEDDING_MODEL_ANCHOR = 'embedding-model';

/** The words for a status (R58a table). `tone` colours the label. */
export function embeddingStatusCopy(s: EmbeddingsWire, t: TFunction, now = Date.now()): { label: string; tone: 'muted' | 'ok' | 'warn' | 'bad'; detail?: string } {
  switch (s.state) {
    case 'off':
      return { label: t('embeddings.off'), tone: 'muted', detail: t('embeddings.offDetail', { mb: mb(s.bytes) }) };
    case 'downloading':
      return { label: t('embeddings.downloading', { pct: Math.round((s.progress ?? 0) * 100) }), tone: 'muted' };
    case 'indexing':
      return { label: t('embeddings.indexing', { done: s.indexed ?? 0, total: s.total ?? 0 }), tone: 'muted', detail: t('embeddings.indexingDetail') };
    case 'ready': {
      const parts = [s.model, t('embeddings.indexed', { count: s.total ?? 0 })];
      if (s.lastSearchAt) parts.push(t('embeddings.lastSearch', { min: Math.max(0, Math.round((now - s.lastSearchAt) / 60000)), ms: s.lastSearchMs ?? 0 }));
      if (s.today) parts.push(t('embeddings.today', { count: s.today }));
      return { label: t('embeddings.ready'), tone: 'ok', detail: parts.join(' · ') };
    }
    case 'degraded':
      return { label: t('embeddings.degraded'), tone: 'warn', detail: t('embeddings.degradedDetail', { count: s.failures ?? 0 }) };
    case 'error': {
      const retry = s.retryAt ? Math.max(0, Math.ceil((s.retryAt - now) / 60000)) : undefined;
      return {
        label: t('embeddings.error'),
        tone: 'bad',
        detail: [s.error ?? '', retry !== undefined ? t('embeddings.retryIn', { min: retry }) : ''].filter(Boolean).join(' · '),
      };
    }
  }
}

const TONE: Record<string, string> = { muted: 'text-muted-foreground', ok: 'text-success', warn: 'text-warning', bad: 'text-destructive' };
const BTN = 'text-xs px-2 py-1 rounded border border-border hover:bg-accent text-foreground disabled:opacity-50';

/** Poll the status: fast while something moves, slow otherwise. */
function useEmbeddings(active = true): [EmbeddingsWire | null, (body: Record<string, unknown>) => Promise<void>] {
  const [s, setS] = useState<EmbeddingsWire | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const poll = useCallback(async () => {
    const next = await post({ action: 'embeddings.status' });
    if (next) setS(next);
    const moving = next && (next.state === 'downloading' || next.state === 'indexing');
    timer.current = setTimeout(() => void poll(), moving ? 2000 : 15000);
  }, []);
  useEffect(() => {
    if (!active) return;
    void poll();
    return () => clearTimeout(timer.current);
  }, [active, poll]);
  const act = useCallback(async (body: Record<string, unknown>) => {
    const next = await post(body);
    if (next) setS(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void poll(), 1000);
  }, [poll]);
  return [s, act];
}

export const EmbeddingStatusRowView = memo(function EmbeddingStatusRowView({
  status,
  onAction,
}: {
  status: EmbeddingsWire;
  onAction: (body: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const copy = embeddingStatusCopy(status, t);
  return (
    <div className="space-y-1" data-testid="embedding-status" data-state={status.state}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-foreground">{t('embeddings.title')}</span>
        <span className={`text-xs ${TONE[copy.tone]}`} data-testid="embedding-status-label">
          {copy.label}
        </span>
        <span className="flex-1" />
        {status.state === 'off' ? (
          <button type="button" onClick={() => onAction({ action: 'embeddings.enable' })} className={BTN} data-testid="embedding-enable">
            {t('embeddings.enable', { mb: mb(status.bytes) })}
          </button>
        ) : null}
        {status.state === 'error' || status.state === 'degraded' ? (
          <>
            <button type="button" onClick={() => onAction({ action: 'embeddings.retry' })} className={BTN} data-testid="embedding-retry">
              {t('embeddings.retry')}
            </button>
            {status.state === 'error' ? (
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    onAction({ action: 'embeddings.disable', removeFiles: true });
                    setTimeout(() => onAction({ action: 'embeddings.enable' }), 300);
                  })();
                }}
                className={BTN}
                data-testid="embedding-redownload"
              >
                {t('embeddings.redownload')}
              </button>
            ) : null}
          </>
        ) : null}
        {status.state !== 'off' ? (
          <button type="button" onClick={() => onAction({ action: 'embeddings.disable' })} className={BTN} data-testid="embedding-disable">
            {t('embeddings.disable')}
          </button>
        ) : null}
      </div>
      {copy.detail ? (
        <p className={`text-[0.714rem] ${copy.tone === 'bad' ? 'text-destructive' : 'text-muted-foreground'} break-words`} data-testid="embedding-status-detail">
          {copy.detail}
        </p>
      ) : null}
    </div>
  );
});

/**
 * Settings > AI model > Embedding model (settings-ia-reorg §3.8, 2026-12-17).
 *
 * The one local embedding model serves memory search AND Teams search, so it
 * is a model setting, not a memory one. It sat as a single row deep in the
 * memory tab, where the user could not find it ("기억 쪽에 가 있어서 잘
 * 모르는데"). Here it says which model, what it is used for, and its state.
 */
export function EmbeddingModelPanel() {
  const { t } = useTranslation();
  const [s, act] = useEmbeddings();
  const ref = useRef<HTMLDivElement>(null);
  // The memory tab's "Manage in AI model" lands here (settingsFocus.ts).
  const loaded = s !== null;
  useEffect(() => {
    if (!loaded || !claimSettingsFocus(EMBEDDING_MODEL_ANCHOR, ref.current)) return;
    // The provider panel above loads on its own and grows after this one
    // mounts, pushing it down; center it again once that has settled.
    const again = setTimeout(() => ref.current?.scrollIntoView({ block: 'center' }), 600);
    return () => clearTimeout(again);
  }, [loaded]);
  if (!s) return null;
  return (
    <div ref={ref} className="space-y-2" data-testid="embedding-model-panel">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-medium text-foreground" data-testid="embedding-model-name">{s.model}</span>
        <span className="text-xs text-muted-foreground">{t('embeddings.local', { mb: mb(s.bytes) })}</span>
      </div>
      <p className="text-xs text-muted-foreground">{t('embeddings.usedFor')}</p>
      <EmbeddingStatusRowView status={s} onAction={(b) => void act(b)} />
    </div>
  );
}

/** The memory tab's pointer: the state at a glance, managed on the AI model page. */
export function EmbeddingPointer({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="embedding-pointer">
      <span className="text-xs font-semibold text-foreground">{t('embeddings.title')}</span>
      <EmbeddingBadge />
      <span className="flex-1" />
      <button type="button" onClick={onOpen} className={BTN} data-testid="embedding-open-model-settings">
        {t('embeddings.manageInModel')}
      </button>
    </div>
  );
}

export function EmbeddingStatusRow() {
  const [s, act] = useEmbeddings();
  if (!s) return null;
  return <EmbeddingStatusRowView status={s} onAction={(b) => void act(b)} />;
}

/** The memory pages window's header badge. */
export function EmbeddingBadge() {
  const { t } = useTranslation();
  const [s] = useEmbeddings();
  if (!s) return null;
  const working = s.state === 'ready' || s.state === 'indexing' || s.state === 'degraded';
  const label = working ? t('embeddings.badgeOn') : s.state === 'error' ? t('embeddings.badgeError') : t('embeddings.badgeOff');
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[0.714rem] font-semibold ${working ? 'bg-success/15 text-success' : s.state === 'error' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'}`}
      title={embeddingStatusCopy(s, t).detail}
      data-testid="embedding-badge"
    >
      {label}
    </span>
  );
}

const SEEN_KEY = 'naby.embeddings.errorSeqSeen';

/** One toast per break (R58a). Polls every 2 minutes; silent when off. */
export function EmbeddingHealthWatcher() {
  const { t } = useTranslation();
  useEffect(() => {
    let stop = false;
    const check = async () => {
      const s = await post({ action: 'embeddings.status' });
      if (stop || !s || !s.enabled) return;
      let seen = 0;
      try {
        seen = Number(localStorage.getItem(SEEN_KEY) ?? 0) || 0;
      } catch {
        seen = 0;
      }
      if (s.state === 'error' && (s.errorSeq ?? 0) > seen) {
        toast(t('embeddings.brokeToast'), 'error');
        try {
          localStorage.setItem(SEEN_KEY, String(s.errorSeq ?? 0));
        } catch {
          /* private window: the toast may repeat after a reload */
        }
      }
    };
    const first = setTimeout(() => void check(), 30_000);
    const every = setInterval(() => void check(), 120_000);
    return () => {
      stop = true;
      clearTimeout(first);
      clearInterval(every);
    };
  }, [t]);
  return null;
}
