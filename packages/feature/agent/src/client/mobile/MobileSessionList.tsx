'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Folder, Monitor, Pin, Plus, Settings, Sun, Moon } from 'lucide-react';
import { useWebSocket, useTheme } from '@cockpit/shared-ui';
import { usePinnedSessions } from '../usePinnedSessions';
import { MobileTelegramHint, useTelegramOn } from './MobileTelegramHint';
import type { GlobalSession } from '../GlobalSessionMonitor';
import { fetchProjectSessions, fetchProjectsWire, mergeProjectSessions, projectTree, type ProjectsWire, type WireSession } from './mobileProjects';

// What the list needs to open a session — satisfied by both a recent
// GlobalSession and a pinned session.
export interface OpenableSession {
  cwd: string;
  sessionId: string;
  title?: string;
}

// The /m home list (specs/mobile-ui.md §5): one tab, Projects. Every project,
// the most recently active first, each opening to its conversations as a tree.
//   - Projects: /api/projects (the same list as the desktop sidebar).
//   - A project's conversations: /api/sessions/projects/<cwd>, fetched on expand.
//   - Running / finished-unread: the realtime /ws/global-state feed (top 15),
//     laid over both. Pinned conversations carry a pin mark.
interface MobileSessionListProps {
  onOpen: (session: OpenableSession) => void;
  onUseDesktop: () => void;
  // SSR snapshot from /m page.tsx — paints the list with the HTML instead of
  // waiting for JS + hydration + the WS handshake. The first /ws/global-state
  // frame replaces it.
  initialSessions?: GlobalSession[];
  /** Two-pane layout: the session open beside the list, highlighted. */
  activeSessionId?: string;
  /** Start a new conversation (specs/mobile-ui.md §6). */
  onNewChat?: () => void;
  /** Start a new conversation in this project, skipping the picker. */
  onNewChatIn?: (cwd: string) => void;
  /** Open settings (specs/mobile-ui.md §8). */
  onOpenSettings?: () => void;
  /** Folded foldable: a compact title row holding the actions; no side rail (§4.5). */
  rail?: boolean;
}

/** Conversations shown under a project before "Show more". */
const SESSIONS_SHOWN = 5;
const SESSIONS_MORE = 10;

type ProjectSessionsState = { rows?: WireSession[]; failed?: boolean; loading?: boolean };

export function MobileSessionList({ onOpen, onUseDesktop, initialSessions, activeSessionId, onNewChat, onNewChatIn, onOpenSettings, rail = false }: MobileSessionListProps) {
  const { t } = useTranslation();
  const [sessions, setSessions] = useState<GlobalSession[]>(() => initialSessions ?? []);
  const [now, setNow] = useState(() => Date.now());
  const [wire, setWire] = useState<ProjectsWire | undefined>(undefined);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [byProject, setByProject] = useState<Record<string, ProjectSessionsState>>({});
  const [shown, setShown] = useState<Record<string, number>>({});
  const autoExpandedRef = useRef(false);
  const { pinnedSessions } = usePinnedSessions();
  // Away-from-desk alerts go through Telegram only (device-handoff R23, R24):
  // the web push subscribe button is gone from here. The server's push code
  // stays — with no subscription it sends nothing.
  const telegramOn = useTelegramOn();
  const { resolvedTheme, setTheme } = useTheme();

  const handleMessage = useCallback((msg: unknown) => {
    const parsed = msg as { type?: string; data?: { sessions?: GlobalSession[] } };
    if (parsed.type === 'task-fired') return;
    if (!parsed.data) return;
    setSessions(parsed.data.sessions || []);
    setNow(Date.now());
  }, []);

  useWebSocket({ url: '/ws/global-state', onMessage: handleMessage });

  useEffect(() => {
    let cancelled = false;
    void fetchProjectsWire().then((w) => { if (!cancelled && w) setWire(w); });
    return () => { cancelled = true; };
  }, []);

  const tree = useMemo(() => projectTree(wire, sessions), [wire, sessions]);
  const pinnedIds = useMemo(() => new Set(pinnedSessions.map((p) => p.sessionId)), [pinnedSessions]);

  const loadProject = useCallback((cwd: string) => {
    setByProject((m) => ({ ...m, [cwd]: { ...m[cwd], loading: true, failed: false } }));
    void fetchProjectSessions(cwd).then((rows) => {
      setByProject((m) => ({ ...m, [cwd]: rows ? { rows } : { failed: true } }));
    });
  }, []);

  // First paint with data: open the most recent project and any project with a
  // running or finished-unread conversation. After that the user decides.
  useEffect(() => {
    if (autoExpandedRef.current || tree.length === 0 || !wire) return;
    autoExpandedRef.current = true;
    const open = new Set<string>([tree[0]!.cwd]);
    for (const p of tree) if (p.running || p.unread) open.add(p.cwd);
    setExpanded(open);
    open.forEach(loadProject);
  }, [tree, wire, loadProject]);

  const toggle = useCallback((cwd: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else {
        next.add(cwd);
        loadProject(cwd);
      }
      return next;
    });
  }, [loadProject]);

  const formatTime = useCallback((timestamp: number) => {
    if (!timestamp) return '';
    const minutes = Math.floor((now - timestamp) / 60000);
    if (minutes < 1) return t('common.justNow');
    if (minutes < 60) return t('common.minutesAgo', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return t('common.hoursAgo', { count: hours });
    return t('common.daysAgo', { count: Math.floor(hours / 24) });
  }, [now, t]);

  const loadingCount = sessions.filter((s) => s.status === 'loading').length;
  const untitled = t('mobile.projects.untitled');
  const title = t('mobile.projects.title', { defaultValue: 'Projects' });

  // Folded foldable (§4.5): no side rail on the list — the rail cost a column
  // of width and its bottom icons sat over each row's +. New chat, theme,
  // settings and desktop share the title row instead, which costs no height.
  const iconBtn = 'flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent';
  const toggleTheme = () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');

  return (
    <div className="flex h-[100dvh] flex-col bg-card">
      {rail && (
        <div className="flex flex-shrink-0 items-center gap-1 bg-card pl-4 pr-2 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]" data-testid="mobile-list-titlebar">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
          {onNewChat && (
            <button type="button" onClick={onNewChat} aria-label={t('mobile.newChat.title', { defaultValue: 'New conversation' })} title={t('mobile.newChat.title', { defaultValue: 'New conversation' })} className={iconBtn} data-testid="mobile-new-chat">
              <Plus className="h-5 w-5" />
            </button>
          )}
          <button type="button" onClick={toggleTheme} aria-label={t('mobile.toggleTheme', { defaultValue: 'Toggle theme' })} title={t('mobile.toggleTheme', { defaultValue: 'Toggle theme' })} className={iconBtn}>
            {resolvedTheme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          {onOpenSettings && (
            <button type="button" onClick={onOpenSettings} aria-label={t('settings.title')} title={t('settings.title')} className={iconBtn} data-testid="mobile-open-settings">
              <Settings className="h-5 w-5" />
            </button>
          )}
          <button type="button" onClick={onUseDesktop} aria-label={t('mobile.useDesktop')} title={t('mobile.useDesktop')} className={iconBtn}>
            <Monitor className="h-5 w-5" />
          </button>
        </div>
      )}
      {/* Header: the one tab (Projects) + theme / settings / desktop */}
      {!rail && (
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-card px-3 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))]">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 flex-1 truncate border-b-2 border-brand pb-2 pt-1 text-center text-sm font-medium text-brand" data-testid="mobile-tab-projects">
            {title}
          </span>
        </div>
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={t('mobile.toggleTheme', { defaultValue: 'Toggle theme' })}
          className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
        >
          {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={t('settings.title')}
            className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
            data-testid="mobile-open-settings"
          >
            <Settings className="h-4 w-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onUseDesktop}
          className="flex-shrink-0 rounded-lg px-2 py-1 text-xs text-muted-foreground active:bg-accent"
        >
          {t('mobile.useDesktop')}
        </button>
      </div>
      )}

      {/* Telegram off → where to turn it on (R25) */}
      <MobileTelegramHint telegramOn={telegramOn} />

      {/* New conversation (specs/mobile-ui.md §6). */}
      {onNewChat && !rail && (
        <div className="flex-shrink-0 px-3 pt-2">
          <button
            type="button"
            onClick={onNewChat}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border text-sm font-medium active:bg-accent"
            data-testid="mobile-new-chat"
          >
            <Plus className="h-4 w-4" aria-hidden />
            {t('mobile.newChat.title', { defaultValue: 'New conversation' })}
          </button>
        </div>
      )}

      {loadingCount > 0 && (
        <div className="flex-shrink-0 border-b border-border/50 px-4 py-1.5 text-xs text-orange-11">
          {t('sessions.runningCount', { count: loadingCount })}
        </div>
      )}

      {/* Projects, each opening to its conversations */}
      <div className="min-h-0 flex-1 overflow-y-auto pt-1" data-testid="mobile-project-tree">
        {tree.length === 0 ? (
          <Empty text={wire ? t('mobile.newChat.empty') : t('common.loading', { defaultValue: 'Loading…' })} />
        ) : (
          tree.map((project) => {
            const open = expanded.has(project.cwd);
            const state = byProject[project.cwd];
            const rows = open ? mergeProjectSessions(project.cwd, state?.rows ?? [], sessions, untitled) : [];
            const limit = shown[project.cwd] ?? SESSIONS_SHOWN;
            return (
              <div key={project.cwd} className="border-b border-border/50" data-testid="mobile-project-node">
                <div className="flex items-center">
                  <button
                    type="button"
                    onClick={() => toggle(project.cwd)}
                    aria-expanded={open}
                    aria-label={`${project.name} — ${open ? t('mobile.projects.collapse') : t('mobile.projects.expand')}`}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-3 text-left active:bg-accent"
                    data-testid="mobile-project-toggle"
                  >
                    <ChevronRight className={`h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
                    <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.name}</span>
                    {project.running > 0 && (
                      <span className="flex flex-shrink-0 items-center gap-1 text-xs text-orange-11">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-orange-9" />
                        {project.running}
                      </span>
                    )}
                    {project.unread > 0 && (
                      <span className="flex flex-shrink-0 items-center gap-1 text-xs text-destructive">
                        <span className="h-2 w-2 rounded-full bg-destructive" />
                        {project.unread}
                      </span>
                    )}
                    <span className="flex-shrink-0 text-xs text-muted-foreground">{formatTime(project.lastActive)}</span>
                  </button>
                  {onNewChatIn && (
                    <button
                      type="button"
                      onClick={() => onNewChatIn(project.cwd)}
                      aria-label={`${project.name} — ${t('mobile.projects.newChatIn')}`}
                      className="mr-1 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-accent"
                      data-testid="mobile-project-new-chat"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {open && (
                  <div className="pb-1" role="group" aria-label={project.name}>
                    {rows.length === 0 ? (
                      <div className="py-2 pl-12 pr-4 text-xs text-muted-foreground">
                        {state?.failed ? t('mobile.projects.loadFailed') : state?.loading || !state ? t('common.loading', { defaultValue: 'Loading…' }) : t('mobile.projects.noSessions')}
                      </div>
                    ) : (
                      <>
                        {rows.slice(0, limit).map((row) => (
                          <button
                            key={row.sessionId}
                            type="button"
                            onClick={() => onOpen({ cwd: project.cwd, sessionId: row.sessionId, title: row.title })}
                            aria-current={row.sessionId === activeSessionId ? 'true' : undefined}
                            className={`relative flex w-full items-center gap-2.5 py-2.5 pl-12 pr-4 text-left active:bg-accent ${
                              row.sessionId === activeSessionId ? 'bg-accent' : ''
                            }`}
                            data-testid="mobile-session-row"
                          >
                            {/* Tree guide: a line down from the project's folder icon */}
                            <span className="absolute bottom-0 left-[1.6rem] top-0 w-px bg-border" aria-hidden />
                            <span
                              className={`h-2 w-2 flex-shrink-0 rounded-full ${
                                row.status === 'loading'
                                  ? 'animate-pulse bg-orange-9'
                                  : row.status === 'unread'
                                    ? 'bg-destructive'
                                    : 'bg-muted-foreground/30'
                              }`}
                            />
                            {pinnedIds.has(row.sessionId) && <Pin className="h-3 w-3 flex-shrink-0 text-brand" aria-label={t('sessions.pinnedSessions')} />}
                            <span className="min-w-0 flex-1 truncate text-sm text-foreground/85">{row.title}</span>
                            {row.status === 'loading' && (
                              <span className="flex-shrink-0 text-xs text-orange-11">{t('sessions.running')}</span>
                            )}
                            {row.status === 'unread' && (
                              <span className="flex-shrink-0 text-xs text-destructive">{t('sessions.done')}</span>
                            )}
                            <span className="flex-shrink-0 text-xs text-muted-foreground">{formatTime(row.lastActive)}</span>
                          </button>
                        ))}
                        {rows.length > limit && (
                          <button
                            type="button"
                            onClick={() => setShown((m) => ({ ...m, [project.cwd]: limit + SESSIONS_MORE }))}
                            className="w-full py-2 pl-12 pr-4 text-left text-xs text-brand active:bg-accent"
                            data-testid="mobile-project-more"
                          >
                            {t('mobile.projects.more')} ({rows.length - limit})
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-4 py-8 text-center text-sm text-muted-foreground">{text}</div>;
}
