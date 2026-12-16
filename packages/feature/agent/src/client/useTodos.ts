'use client';

// packages/feature/agent/src/client/useTodos.ts
//
// The sidebar's todo list (specs/teams-graph.md §5a.3 R-S12), read and written
// through `/api/naby` `todos.*`. naby adds todos from inside a turn, so the list
// is refetched whenever it could have changed under us: when the popover opens,
// when the window regains focus, and once a minute for the badge.

import { useCallback, useEffect, useState } from 'react';
import type { TodoStatus, TodoView } from './todoList';

const REFRESH_MS = 60_000;

async function call<T>(body: Record<string, unknown>): Promise<T | undefined> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { ok?: boolean } & T;
    return json.ok ? json : undefined;
  } catch {
    return undefined;
  }
}

export function useTodos() {
  const [open, setOpen] = useState<TodoView[]>([]);
  const [done, setDone] = useState<TodoView[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const [o, d] = await Promise.all([
      call<{ todos: TodoView[] }>({ action: 'todos.list', status: 'open' }),
      call<{ todos: TodoView[] }>({ action: 'todos.list', status: 'done', limit: 30 }),
    ]);
    if (o) setOpen(o.todos);
    if (d) setDone(d.todos);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), REFRESH_MS);
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [reload]);

  const add = useCallback(
    async (title: string, dueAt?: string) => {
      const r = await call<{ todo: TodoView }>({ action: 'todos.add', title, ...(dueAt ? { dueAt } : {}) });
      await reload();
      return r?.todo;
    },
    [reload],
  );

  const setStatus = useCallback(
    async (id: string, status: TodoStatus) => {
      // Optimistic: a tick that waits for a round trip feels broken.
      if (status !== 'open') setOpen((list) => list.filter((t) => t.id !== id));
      await call({ action: 'todos.update', id, status });
      await reload();
    },
    [reload],
  );

  const update = useCallback(
    async (id: string, patch: { title?: string; dueAt?: string | null }) => {
      await call({ action: 'todos.update', id, ...patch });
      await reload();
    },
    [reload],
  );

  const remove = useCallback(
    async (id: string) => {
      setOpen((list) => list.filter((t) => t.id !== id));
      setDone((list) => list.filter((t) => t.id !== id));
      await call({ action: 'todos.delete', id });
      await reload();
    },
    [reload],
  );

  return { open, done, loaded, reload, add, setStatus, update, remove };
}
