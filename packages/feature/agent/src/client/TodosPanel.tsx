'use client';

// packages/feature/agent/src/client/TodosPanel.tsx
//
// The sidebar "Todos" button and popover (specs/teams-graph.md §5a.3 R-S12).
// Same shape as its neighbours (pinned sessions, scheduled tasks): a row in the
// sidebar's bottom area, a popover that opens to the right of the sidebar.
//
// Open items first, by due date (the store's order); tick to finish. Finished
// items are folded under a toggle rather than shown, so the list stays the list
// of things still to do. The badge counts only what is overdue or due today.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dueTone, localDay, shortDue, urgentTodoCount, type TodoView } from './todoList';
import { useTodos } from './useTodos';

interface TodoEventView {
  at: number;
  kind: string;
  actor: string;
  detail?: string;
}
interface TodoDetailView {
  todo: TodoView;
  events: TodoEventView[];
  source?: {
    roomName?: string;
    webUrl?: string;
    lines: { sender: string; at: string; text: string; source: boolean }[];
    missing?: 'not-stored' | 'not-found';
  };
}

async function fetchDetail(id: string): Promise<TodoDetailView | undefined> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'todos.detail', id }),
    });
    const json = (await res.json()) as { ok?: boolean; todoDetail?: TodoDetailView };
    return json.ok ? json.todoDetail : undefined;
  } catch {
    return undefined;
  }
}

async function fetchHistory(): Promise<TodoView[]> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'todos.history', limit: 200 }),
    });
    const json = (await res.json()) as { ok?: boolean; todos?: TodoView[] };
    return json.ok ? (json.todos ?? []) : [];
  } catch {
    return [];
  }
}

/** "12-16 14:03" in the user's time zone. */
function stamp(ms: number | string): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const TONE_CLASS: Record<string, string> = {
  overdue: 'text-destructive',
  today: 'text-amber-600 dark:text-amber-400',
  soon: 'text-foreground/80',
  later: 'text-muted-foreground',
  none: 'text-muted-foreground',
};

export function TodosPanel({ collapsed }: { collapsed?: boolean }) {
  const { t } = useTranslation();
  const { open, done, add, setStatus, remove, reload } = useTodos();
  const [isOpen, setIsOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<TodoView[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TodoDetailView | null>(null);

  // Opening a todo shows what it is about: note, source message with the lines
  // around it, and its history (2026-12-16 user request).
  const toggleDetail = useCallback(async (id: string) => {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setDetail(null);
    setDetail((await fetchDetail(id)) ?? null);
  }, [openId]);

  // A tick in the list moves a todo in or out of the history: keep it current.
  useEffect(() => {
    if (showHistory) void fetchHistory().then(setHistory);
  }, [done, showHistory]);

  const toggleHistory = useCallback(async () => {
    const next = !showHistory;
    setShowHistory(next);
    if (next) setHistory(await fetchHistory());
  }, [showHistory]);
  const [draft, setDraft] = useState('');
  const [due, setDue] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const today = localDay();
  const urgent = urgentTodoCount(open, today);

  useEffect(() => {
    if (!isOpen) return;
    void reload();
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [isOpen, reload]);

  const submit = useCallback(async () => {
    const title = draft.trim();
    if (!title) return;
    setDraft('');
    setDue('');
    await add(title, due || undefined);
  }, [draft, due, add]);

  const row = (todo: TodoView) => {
    const tone = dueTone(todo, today);
    const finished = todo.status !== 'open';
    return (
      <div
        className="group flex items-start gap-2 px-3 py-2 border-b border-border/50 last:border-b-0 hover:bg-accent/60"
        data-testid="todo-row"
      >
        <input
          type="checkbox"
          checked={finished}
          onChange={() => void setStatus(todo.id, finished ? 'open' : 'done')}
          className="mt-0.5 h-4 w-4 flex-shrink-0 accent-[var(--brand,#0053db)] cursor-pointer"
          aria-label={finished ? t('todos.reopen') : t('todos.markDone')}
        />
        <div
          className="flex-1 min-w-0 cursor-pointer"
          onClick={() => void toggleDetail(todo.id)}
          title={t('todos.openHint')}
          data-testid="todo-open"
        >
          <div className={`text-sm break-words ${finished ? 'line-through text-muted-foreground' : ''}`}>{todo.title}</div>
          <div className="flex items-center gap-2 text-xs mt-0.5">
            {todo.dueAt && (
              <span className={TONE_CLASS[tone]}>
                {tone === 'overdue'
                  ? t('todos.overdue', { date: shortDue(todo.dueAt, today) })
                  : tone === 'today'
                    ? t('todos.dueToday')
                    : t('todos.due', { date: shortDue(todo.dueAt, today) })}
              </span>
            )}
            {todo.sourceKind === 'teams' && <span className="text-muted-foreground">Teams</span>}
            {todo.sourceKind === 'chat' && <span className="text-muted-foreground">{t('todos.fromNaby')}</span>}
          </div>
        </div>
        <button
          onClick={() => void remove(todo.id)}
          className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-destructive flex-shrink-0"
          title={t('todos.delete')}
          aria-label={t('todos.delete')}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
    );
  };

  const detailView = (id: string) => {
    if (openId !== id) return null;
    if (!detail || detail.todo.id !== id) {
      return <div className="px-3 pb-2 pl-9 text-xs text-muted-foreground">{t('todos.loading')}</div>;
    }
    const d = detail;
    return (
      <div className="px-3 pb-2 pl-9 space-y-2 text-xs" data-testid="todo-detail">
        {d.todo.note && <div className="whitespace-pre-wrap break-words text-foreground/90">{d.todo.note}</div>}
        {d.source && (
          <div className="rounded border border-border p-1.5 space-y-0.5" data-testid="todo-source">
            <div className="text-muted-foreground">
              {t('todos.sourceTeams', { room: d.source.roomName ?? 'Teams' })}
            </div>
            {d.source.lines.length === 0 ? (
              <div className="text-muted-foreground">
                {d.source.missing === 'not-found' ? t('todos.sourceGone') : t('todos.sourceNotStored')}
              </div>
            ) : (
              d.source.lines.map((l, i) => (
                <div
                  key={i}
                  className={`break-words ${l.source ? 'bg-amber-500/15 rounded px-1 text-foreground' : 'text-muted-foreground'}`}
                >
                  <span className="opacity-70">[{stamp(l.at)}] {l.sender}:</span> {l.text}
                </div>
              ))
            )}
            {d.source.webUrl && (
              <a href={d.source.webUrl} target="_blank" rel="noreferrer" className="text-brand underline">
                {t('todos.openInTeams')}
              </a>
            )}
          </div>
        )}
        <div className="space-y-0.5" data-testid="todo-events">
          <div className="text-muted-foreground">{t('todos.history')}</div>
          {d.events.map((e, i) => (
            <div key={i} className="text-muted-foreground">
              {stamp(e.at)} · {t(`todos.event.${e.kind}`)} · {t(`todos.actor.${e.actor}`)}
              {e.detail && e.kind !== 'created' && e.detail !== 'note' ? ` · ${e.detail}` : ''}
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="relative" ref={rootRef}>
      <button
        onClick={() => setIsOpen((v) => !v)}
        className={`relative flex items-center gap-2 px-2 py-2 rounded-lg text-muted-foreground hover:text-foreground hover:bg-accent transition-colors w-full ${
          collapsed ? 'justify-center' : ''
        }`}
        title={t('todos.title')}
        data-testid="todos-button"
      >
        {/* Checklist glyph */}
        <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2" />
        </svg>
        {!collapsed && <span className="text-sm flex-1 text-left">{t('todos.title')}</span>}
        {!collapsed && open.length > 0 && urgent === 0 && (
          <span className="text-xs text-muted-foreground">{open.length}</span>
        )}
        {urgent > 0 && (
          <span
            className={`min-w-[18px] h-[18px] px-1 text-xs font-medium rounded-full flex items-center justify-center bg-destructive text-destructive-foreground ${
              collapsed ? 'absolute -top-1 -right-1' : ''
            }`}
            data-testid="todos-urgent-badge"
          >
            {urgent}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="absolute left-full bottom-0 ml-2 w-80 max-h-[480px] bg-popover border border-border rounded-lg shadow-lg z-50 flex flex-col">
          <div className="px-3 py-2 border-b border-border bg-muted/50 flex-shrink-0 rounded-t-lg flex items-center">
            <span className="text-sm font-medium flex-1">{t('todos.title')}</span>
            <span className="text-xs text-muted-foreground">{t('todos.openCount', { count: open.length })}</span>
          </div>
          <div className="px-3 py-2 border-b border-border flex items-center gap-2 flex-shrink-0">
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') void submit();
              }}
              placeholder={t('todos.addPlaceholder')}
              className="flex-1 min-w-0 text-sm px-2 py-1 border border-border rounded bg-card focus:outline-none focus:ring-1 focus:ring-ring"
              data-testid="todos-input"
            />
            <input
              type="date"
              value={due}
              onChange={(e) => setDue(e.target.value)}
              className="w-[120px] text-xs px-1 py-1 border border-border rounded bg-card text-muted-foreground"
              aria-label={t('todos.dueLabel')}
            />
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto">
            {open.length === 0 ? (
              <div className="px-3 py-4 text-sm text-muted-foreground text-center">{t('todos.empty')}</div>
            ) : (
              open.map((todo) => (
                <div key={todo.id}>
                  {row(todo)}
                  {detailView(todo.id)}
                </div>
              ))
            )}
            <button
              onClick={() => void toggleHistory()}
              className="w-full px-3 py-1.5 text-xs text-left text-muted-foreground hover:text-foreground border-t border-border"
              data-testid="todos-history-toggle"
            >
              {showHistory ? t('todos.hideHistory') : t('todos.showHistory', { count: done.length })}
            </button>
            {showHistory &&
              (history === null ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">{t('todos.loading')}</div>
              ) : history.length === 0 ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">{t('todos.noHistory')}</div>
              ) : (
                history.map((todo) => (
                  <div key={todo.id}>
                    <div className="px-3 pt-1 text-[0.65rem] text-muted-foreground">
                      {stamp(todo.doneAt ?? todo.updatedAt)} · {t(todo.status === 'dropped' ? 'todos.event.dropped' : 'todos.event.done')}
                    </div>
                    {row(todo)}
                    {detailView(todo.id)}
                  </div>
                ))
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
