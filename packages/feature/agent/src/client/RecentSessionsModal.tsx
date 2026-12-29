'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import {
  loadRecentSessions,
  clearRecentSessions,
  restoreRecentSessions,
  type RecentSessionInfo,
} from './effect/agentClient';
import { RecentSessionDeleteButton } from './RecentSessionDeleteButton';
import { withoutRecentSession } from './recentSessionDelete';
import { projectNameFromCwd } from '@cockpit/shared-utils';
import { useBeat } from '@cockpit/shared-ui';

interface RecentSessionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchProject: (cwd: string, sessionId: string) => void;
  /**
   * Delete one session, resolving true once the server accepted it. Same prop,
   * same single removal channel as the sidebar popover that hosts this modal —
   * the two lists show the same rows and must not answer the × differently.
   */
  onDeleteSession: (cwd: string, sessionId: string) => Promise<boolean>;
}

/**
 * RecentSessionsModal — a searchable, cross-project view of every persisted
 * recent session (up to 100). Opened from the GlobalSessionMonitor search
 * button; complements the sidebar dropdown which only shows the top 15.
 *
 * "RECENT" IS NOT A TIME WINDOW. It once was — this comment used to say
 * "week-bounded", inherited from the state.json list that expired rows by age —
 * and the store-backed builder has no such rule. A session is recent when it is
 * in the most-recently-used top N and is not hidden by the "clear recents"
 * watermark. Nothing ages out, so a months-old session still appears if nothing
 * newer has displaced it.
 *
 * Visually aligned with ProjectSessionsModal (same modal shell + grid card
 * layout + absolute timestamps + first/last message preview). The only
 * cross-project additions are the project name and the status dot, since this
 * panel spans projects whereas ProjectSessionsModal is single-project.
 *
 * Uses a full-viewport `fixed inset-0` overlay so it escapes the three-panel
 * SwipeableViewContainer boundaries (see CLAUDE.md UI layout notes).
 */
export function RecentSessionsModal({ isOpen, onClose, onSwitchProject, onDeleteSession }: RecentSessionsModalProps) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<RecentSessionInfo[]>([]);
  // How many sessions "clear recents" is holding back. Shown, with an undo,
  // because a session that plainly exists and does not appear reads as data
  // loss — which is exactly how it was reported.
  const [hiddenCount, setHiddenCount] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchKeyword, setSearchKeyword] = useState('');
  // Two-click confirm for "clear recents". Sessions are never deleted, only
  // hidden behind a watermark — and the hidden count below now offers an undo,
  // so this is fully reversible rather than reversible-in-principle.
  const [confirmClear, setConfirmClear] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadSessions = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    const exit = await BrowserRuntime.runPromiseExit(loadRecentSessions());
    if (exit._tag === 'Success') {
      setSessions([...exit.value.sessions]);
      setHiddenCount(exit.value.hiddenCount);
    } else {
      setError(t('sessions.loadSessionsFailed'));
    }
    setIsLoading(false);
  }, [t]);

  // Clear the recent list (hides sessions behind a server watermark; does NOT
  // delete transcripts/projects). The DELETE returns the now-filtered list.
  const handleClear = useCallback(async () => {
    const exit = await BrowserRuntime.runPromiseExit(clearRecentSessions());
    if (exit._tag === 'Success') {
      setSessions([...exit.value.sessions]);
      setHiddenCount(exit.value.hiddenCount);
    } else {
      setError(t('sessions.loadSessionsFailed'));
    }
    setConfirmClear(false);
  }, [t]);

  // Undo the clear — the watermark goes away and every hidden session returns.
  const handleRestore = useCallback(async () => {
    const exit = await BrowserRuntime.runPromiseExit(restoreRecentSessions());
    if (exit._tag === 'Success') {
      setSessions([...exit.value.sessions]);
      setHiddenCount(exit.value.hiddenCount);
    } else {
      setError(t('sessions.loadSessionsFailed'));
    }
  }, [t]);

  /**
   * Delete one session from a card's ×.
   *
   * Optimistic, exactly like the sidebar tree's row delete: on success the card
   * goes at once and the server's own account of the list (the next
   * /api/global-state read, rebuilt from the store) confirms it behind. On
   * failure NOTHING is removed — a card that vanished for a session still on
   * disk is the "clear recents looked like data loss" bug again, in miniature.
   */
  const handleDeleteSession = useCallback(async (cwd: string, sessionId: string) => {
    const deleted = await onDeleteSession(cwd, sessionId);
    if (deleted) setSessions((prev) => withoutRecentSession(prev, cwd, sessionId));
  }, [onDeleteSession]);

  // Drop the pending confirm whenever the modal closes. (This one belongs to
  // the list-wide "clear recents"; the per-session × has no confirm step.)
  useEffect(() => {
    if (!isOpen) setConfirmClear(false);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      loadSessions();
      // Focus and select the retained keyword so typing replaces it
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 100);
    }
  }, [isOpen, loadSessions]);

  // Close on ESC
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleSessionClick = (session: RecentSessionInfo) => {
    onSwitchProject(session.cwd, session.sessionId);
    onClose();
  };

  // A projectless (legacy) session arrives with cwd === ''. It is still a valid
  // recent session — show a placeholder here and let the row open by sessionId.
  const getProjectName = (cwd: string) => projectNameFromCwd(cwd) || cwd || t('sessions.noProject');

  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp);
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  // Match against the server-built full-text corpus (cwd + title + summary +
  // every user message, untruncated) so search isn't limited by the truncated,
  // 5+5-sampled display fields. Falls back to the display fields if an older
  // payload lacks searchText.
  const filteredSessions = sessions.filter((session) => {
    if (!searchKeyword) return true;
    const keyword = searchKeyword.toLowerCase();
    if (session.searchText !== undefined) {
      return session.searchText.includes(keyword);
    }
    return (
      session.cwd.toLowerCase().includes(keyword) ||
      (session.title?.toLowerCase().includes(keyword) ?? false) ||
      (session.lastUserMessage?.toLowerCase().includes(keyword) ?? false) ||
      (session.firstMessages?.some((m) => m.toLowerCase().includes(keyword)) ?? false) ||
      (session.lastMessages?.some((m) => m.toLowerCase().includes(keyword)) ?? false)
    );
  });

  useBeat(isOpen && sessions.some((s) => s.status === 'loading'));

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      {/* Modal */}
      <div className="relative w-full max-w-7xl h-[90vh] mx-4 bg-card rounded-lg shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex-1 min-w-0">
            <h2 className="text-sm font-medium text-foreground">
              {t('sessions.recentSessions')}
            </h2>
          </div>
          <div className="flex items-center gap-3 ml-4">
            {/* Clear recents — hides the list without deleting any session or
                transcript. Two-click confirm; disabled when already empty. */}
            {confirmClear ? (
              <div className="flex items-center gap-1">
                <button
                  onClick={handleClear}
                  className="px-2 py-1 text-xs rounded bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
                >
                  {t('sessions.clearRecentsConfirm')}
                </button>
                <button
                  onClick={() => setConfirmClear(false)}
                  className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground transition-colors"
                >
                  {t('common.cancel')}
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmClear(true)}
                disabled={sessions.length === 0}
                className="p-1 text-slate-9 hover:text-destructive hover:bg-accent rounded transition-colors disabled:opacity-40 disabled:pointer-events-none"
                title={t('sessions.clearRecents')}
                aria-label={t('sessions.clearRecents')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
              </button>
            )}
            <div className="relative">
              <input
                ref={searchInputRef}
                type="text"
                placeholder={t('sessions.searchSessions')}
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                className="px-2 py-1 pr-6 text-xs border border-border rounded bg-card text-foreground placeholder-slate-9 focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent"
              />
              {searchKeyword && (
                <button
                  onClick={() => {
                    setSearchKeyword('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-slate-9 hover:text-foreground rounded-sm transition-colors"
                  title={t('fileBrowser.clear')}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>
            <button
              onClick={onClose}
              className="p-1 text-slate-9 hover:text-foreground hover:bg-accent rounded transition-colors"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {isLoading && (
            <div className="flex items-center justify-center h-full">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
                <span>{t('sessions.loadingSessions')}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center justify-center h-full">
              <div className="text-xs text-destructive">{error}</div>
            </div>
          )}

          {/* WHAT "CLEAR RECENTS" IS HIDING. Without this the sessions are just
              gone — present under Browse all sessions, absent here, with nothing
              to explain the gap and no way back short of opening one and running
              a turn in it. Shown above the list (and above the empty state,
              which is where clearing usually leaves you) so the state is
              legible at the moment it is confusing. */}
          {!isLoading && !error && hiddenCount > 0 && !searchKeyword && (
            <div className="mb-3 flex items-center justify-between gap-3 px-3 py-2 rounded-md border border-border bg-accent/30">
              {/* `n`, not `count` — i18next reads `count` as a plural selector
                  and would look for hiddenByClear_one / hiddenByClear_other. */}
              <span className="text-xs text-muted-foreground">
                {t('sessions.hiddenByClear', { n: hiddenCount })}
              </span>
              <button
                onClick={handleRestore}
                className="px-2 py-1 text-xs rounded border border-border text-foreground hover:bg-accent transition-colors flex-shrink-0"
              >
                {t('sessions.restoreCleared')}
              </button>
            </div>
          )}

          {!isLoading && !error && filteredSessions.length === 0 && (
            <div className="flex items-center justify-center h-full">
              <div className="text-xs text-muted-foreground">
                {searchKeyword ? t('sessions.noMatchingSessions') : t('sessions.noSessions')}
              </div>
            </div>
          )}

          {!isLoading && !error && filteredSessions.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredSessions.map((session) => (
                <div
                  key={`${session.cwd}-${session.sessionId}`}
                  onClick={() => handleSessionClick(session)}
                  className="group p-3 bg-secondary rounded border border-border hover:border-brand hover:shadow-md cursor-pointer transition-all"
                >
                  {/* Project name + status dot + engine badge + delete × */}
                  <div className="flex items-center gap-1.5 mb-1">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${
                      session.status === 'loading'
                        ? 'bg-orange-9 beat-pulse'
                        : session.status === 'unread'
                          ? 'bg-destructive'
                          : 'bg-muted-foreground/30'
                    }`} />
                    <h4 className="text-xs font-medium text-foreground truncate flex-1" title={session.cwd}>
                      {getProjectName(session.cwd)}
                    </h4>
                    {session.status === 'loading' && (
                      <span className="text-[0.714rem] text-orange-11 flex-shrink-0">{t('sessions.running')}</span>
                    )}
                    {session.status === 'unread' && (
                      <span className="text-[0.714rem] text-destructive flex-shrink-0">{t('sessions.done')}</span>
                    )}
                    {/* Hover-revealed close, at the right edge of the card.
                        HERE the button really is nested inside the row's click
                        target, which is why the shared control stops
                        propagation rather than relying on layout. */}
                    <RecentSessionDeleteButton
                      session={session}
                      onDelete={handleDeleteSession}
                      className="ml-auto -my-1 -mr-1"
                    />
                  </div>

                  {/* Session title (ai-title / summary / first user message) */}
                  {session.title && (
                    <div className="text-xs font-medium text-foreground truncate mb-1" title={session.title}>
                      {session.title}
                    </div>
                  )}

                  {/* Session time (absolute, aligned with ProjectSessionsModal) */}
                  <div className="text-xs text-muted-foreground mb-2">
                    {formatDate(session.lastActive)}
                  </div>

                  {/* Messages preview: first/last user messages */}
                  {((session.firstMessages?.length ?? 0) > 0 || (session.lastMessages?.length ?? 0) > 0) ? (
                    <div className="space-y-0.5 text-xs">
                      {session.firstMessages?.map((msg, idx) => (
                        <div key={`first-${idx}`} className="text-foreground truncate" title={msg}>
                          <span className="text-slate-9 mr-1">•</span>
                          {msg}
                        </div>
                      ))}
                      {(session.lastMessages?.length ?? 0) > 0 && (
                        <div className="text-slate-9 text-center py-0.5">···</div>
                      )}
                      {session.lastMessages?.map((msg, idx) => (
                        <div key={`last-${idx}`} className="text-foreground truncate" title={msg}>
                          <span className="text-slate-9 mr-1">•</span>
                          {msg}
                        </div>
                      ))}
                    </div>
                  ) : session.lastUserMessage ? (
                    <div className="text-xs text-foreground truncate" title={session.lastUserMessage}>
                      <span className="text-slate-9 mr-1">•</span>
                      {session.lastUserMessage}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
