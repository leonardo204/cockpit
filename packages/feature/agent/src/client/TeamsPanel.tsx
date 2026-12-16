'use client';

// packages/feature/agent/src/client/TeamsPanel.tsx
//
// The sidebar "Teams" button and popover (specs/teams-graph.md §5a.3).
//
// Unread chats first, then the watched ones, then the rest folded away. A star
// watches or unwatches a chat. Summarize / draft a reply / file todos start a
// turn in the Teams briefing session (the server creates it on first use) and
// switch the screen there, so the answer streams where the user can see it.
//
// Hidden entirely until Teams is connected — a button that can only say
// "connect first" belongs in Settings, not in the sidebar.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface ChatRow {
  id: string;
  name: string;
  type: string;
  unread: boolean;
  watched: boolean;
  lastAt?: string;
  lastFrom?: string;
  webUrl?: string;
}

type AskKind = 'summary' | 'reply' | 'todos' | 'catchup';

const REFRESH_MS = 3 * 60_000;

async function post<T>(body: Record<string, unknown>): Promise<({ ok: true } & T) | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as ({ ok: true } & T) | { ok: false; error: string };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Watched chats first (unread ones on top), then unread chats the user does not
 * watch, then the rest. A watched chat stays under "watched" whether or not it
 * is unread — starring a chat that happened to be unread used to leave it under
 * "unread", which read as "the star did nothing".
 */
export function orderTeamsChats(chats: ChatRow[]): { watched: ChatRow[]; unread: ChatRow[]; others: ChatRow[] } {
  const byTime = (a: ChatRow, b: ChatRow) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '');
  return {
    watched: chats
      .filter((c) => c.watched)
      .sort((a, b) => (a.unread === b.unread ? byTime(a, b) : a.unread ? -1 : 1)),
    unread: chats.filter((c) => c.unread && !c.watched).sort(byTime),
    others: chats.filter((c) => !c.unread && !c.watched).sort(byTime),
  };
}

function shortAgo(iso: string | undefined, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (!iso) return '';
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return t('teamsPanel.justNow');
  if (mins < 60) return t('teamsPanel.minutesAgo', { count: mins });
  if (mins < 24 * 60) return t('teamsPanel.hoursAgo', { count: Math.round(mins / 60) });
  return t('teamsPanel.daysAgo', { count: Math.round(mins / 1440) });
}

export function TeamsPanel({
  collapsed,
  onSwitchProject,
}: {
  collapsed?: boolean;
  onSwitchProject: (cwd: string, sessionId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [connected, setConnected] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [chats, setChats] = useState<ChatRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showOthers, setShowOthers] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    setLoading(true);
    const r = await post<{ teamsChats: ChatRow[] }>({ action: 'teams.chats' });
    if (r.ok) {
      setChats(r.teamsChats);
      setError(null);
    } else setError(r.error);
    setLoading(false);
  }, []);

  const checkConnected = useCallback(async () => {
    const r = await post<{ teams: { account?: unknown } }>({ action: 'teams.status' });
    const yes = r.ok && !!r.teams.account;
    setConnected(yes);
    if (yes) void loadChats();
  }, [loadChats]);

  useEffect(() => {
    void checkConnected();
    const timer = setInterval(() => void checkConnected(), REFRESH_MS);
    const onFocus = () => void checkConnected();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [checkConnected]);

  useEffect(() => {
    if (!isOpen) return;
    void loadChats();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [isOpen, loadChats]);

  const groups = useMemo(() => orderTeamsChats(chats), [chats]);

  const toggleWatch = useCallback(async (chat: ChatRow) => {
    setChats((list) => list.map((c) => (c.id === chat.id ? { ...c, watched: !c.watched } : c)));
    const r = await post({ action: 'teams.watch.set', chatId: chat.id, name: chat.name, watched: !chat.watched });
    if (!r.ok) {
      setError(r.error);
      setChats((list) => list.map((c) => (c.id === chat.id ? { ...c, watched: chat.watched } : c)));
    }
  }, []);

  const ask = useCallback(
    async (kind: AskKind, chat?: ChatRow) => {
      setAsking(true);
      setError(null);
      const r = await post<{ teamsAsk: { sessionId: string; cwd: string } }>({
        action: 'teams.ask',
        kind,
        ...(chat ? { chatId: chat.id, name: chat.name } : {}),
        language: i18n.language,
      });
      setAsking(false);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setIsOpen(false);
      onSwitchProject(r.teamsAsk.cwd, r.teamsAsk.sessionId);
    },
    [i18n.language, onSwitchProject],
  );

  // Double-click a chat: open the Teams project at its briefing session (the
  // server creates both on first use), without asking anything yet.
  const openBriefing = useCallback(async (chat?: ChatRow) => {
    const r = await post<{ teamsBriefing: { sessionId: string; cwd: string } }>({
      action: 'teams.briefing.open',
      ...(chat ? { chatName: chat.name } : {}),
    });
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setIsOpen(false);
    onSwitchProject(r.teamsBriefing.cwd, r.teamsBriefing.sessionId);
  }, [onSwitchProject]);

  if (!connected) return null;

  const row = (chat: ChatRow) => (
    <div key={chat.id} className="border-b border-border/50 last:border-b-0" data-testid="teams-chat-row">
      <div
        className="group flex items-center gap-2 px-3 py-2 hover:bg-accent/60 cursor-pointer"
        onClick={() => setExpanded((id) => (id === chat.id ? null : chat.id))}
        onDoubleClick={() => void openBriefing(chat)}
        title={t('teamsPanel.doubleClickHint')}
      >
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${chat.unread ? 'bg-brand' : 'bg-transparent'}`} />
        <div className="flex-1 min-w-0">
          <div className={`text-sm truncate ${chat.unread ? 'font-medium' : ''}`}>{chat.name}</div>
          <div className="text-xs text-muted-foreground truncate">
            {chat.lastFrom ? `${chat.lastFrom} · ` : ''}
            {shortAgo(chat.lastAt, t)}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            void toggleWatch(chat);
          }}
          className={`p-0.5 rounded hover:bg-muted flex-shrink-0 ${chat.watched ? 'text-amber-500' : 'text-muted-foreground/50 hover:text-foreground'}`}
          title={chat.watched ? t('teamsPanel.unwatch') : t('teamsPanel.watch')}
          aria-label={chat.watched ? t('teamsPanel.unwatch') : t('teamsPanel.watch')}
          aria-pressed={chat.watched}
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill={chat.watched ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={2}>
            <path strokeLinejoin="round" d="M12 3l2.9 5.9 6.1.9-4.5 4.3 1.1 6.1L12 17.3 6.4 20.2l1.1-6.1L3 9.8l6.1-.9L12 3z" />
          </svg>
        </button>
      </div>
      {expanded === chat.id && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-2 pl-7">
          {(['summary', 'reply', 'todos'] as const).map((k) => (
            <button
              key={k}
              disabled={asking}
              onClick={() => void ask(k, chat)}
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50"
            >
              {t(`teamsPanel.ask.${k}`)}
            </button>
          ))}
          {chat.webUrl && (
            <a
              href={chat.webUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs px-2 py-0.5 rounded text-muted-foreground hover:text-foreground"
            >
              {t('teamsPanel.openInTeams')}
            </a>
          )}
        </div>
      )}
    </div>
  );

  const unreadCount = chats.filter((c) => c.unread).length;

  return (
    <div className="relative" ref={rootRef}>
      <button
        onClick={() => setIsOpen((v) => !v)}
        className={`relative flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors w-full ${
          collapsed ? 'justify-center' : ''
        }`}
        title="Teams"
        data-testid="teams-button"
      >
        {/* Chat-bubbles glyph */}
        <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h8M8 14h5M21 12c0 4.4-4 8-9 8a9.9 9.9 0 01-4-.8L3 20l1.3-3.9A7.4 7.4 0 013 12c0-4.4 4-8 9-8s9 3.6 9 8z" />
        </svg>
        {!collapsed && <span className="text-sm flex-1 text-left">Teams</span>}
        {unreadCount > 0 && (
          <span
            className={`min-w-[18px] h-[18px] px-1 text-xs font-medium rounded-full flex items-center justify-center bg-brand text-white ${
              collapsed ? 'absolute -top-1 -right-1' : ''
            }`}
          >
            {unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="absolute left-full bottom-0 ml-2 w-96 max-h-[560px] bg-popover border border-border rounded-lg shadow-lg z-50 flex flex-col">
          <div className="px-3 py-2 border-b border-border bg-muted/50 flex-shrink-0 rounded-t-lg flex items-center gap-2">
            <span className="text-sm font-medium flex-1">Teams</span>
            <button
              onClick={() => void ask('catchup')}
              disabled={asking}
              className="text-xs px-2 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50"
              title={t('teamsPanel.catchupHint')}
            >
              {t('teamsPanel.catchup')}
            </button>
            <button
              onClick={() => void loadChats()}
              disabled={loading}
              className="p-1 rounded hover:bg-muted text-muted-foreground disabled:opacity-50"
              title={t('teamsPanel.refresh')}
              aria-label={t('teamsPanel.refresh')}
            >
              <svg className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h5M20 20v-5h-5M5.1 15A7 7 0 0019 13M18.9 9A7 7 0 005 11" />
              </svg>
            </button>
          </div>
          {error && <div className="px-3 py-2 text-xs text-destructive break-words border-b border-border">{error}</div>}
          <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{t('teamsPanel.watched')}</div>
            {groups.watched.length === 0 ? (
              <div className="px-3 pb-2 text-xs text-muted-foreground">{t('teamsPanel.noWatched')}</div>
            ) : (
              groups.watched.map(row)
            )}
            {groups.unread.length > 0 && (
              <>
                <div className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{t('teamsPanel.unread', { count: groups.unread.length })}</div>
                {groups.unread.map(row)}
              </>
            )}
            {groups.others.length > 0 && (
              <>
                <button
                  onClick={() => setShowOthers((v) => !v)}
                  className="w-full px-3 py-1.5 text-xs text-left text-muted-foreground hover:text-foreground border-t border-border"
                >
                  {showOthers ? t('teamsPanel.hideOthers') : t('teamsPanel.showOthers', { count: groups.others.length })}
                </button>
                {showOthers && groups.others.map(row)}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
