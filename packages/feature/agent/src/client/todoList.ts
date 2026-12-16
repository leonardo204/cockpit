// packages/feature/agent/src/client/todoList.ts
//
// The pure half of the sidebar "Todos" popover (specs/teams-graph.md §5a.3
// R-S12): what a todo row says about its date, and what the badge counts.
// The fetches live in useTodos.ts; nothing here touches the network.

export type TodoStatus = 'open' | 'done' | 'dropped';

/** Structurally the runtime's `Todo` (store.ts), declared here so a client unit
 *  test does not import the runtime bundle. */
export interface TodoView {
  id: string;
  title: string;
  note?: string;
  status: TodoStatus;
  dueAt?: string;
  sourceKind: 'manual' | 'chat' | 'teams';
  sourceRef?: string;
  projectCwd?: string;
  createdAt: number;
  updatedAt: number;
  doneAt?: number;
}

/** Today in the user's own time zone, as the `YYYY-MM-DD` the store keeps. */
export function localDay(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export type DueTone = 'overdue' | 'today' | 'soon' | 'later' | 'none';

/** How urgent an OPEN todo's date is. "soon" = within the next 3 days. */
export function dueTone(todo: Pick<TodoView, 'status' | 'dueAt'>, today: string): DueTone {
  if (todo.status !== 'open' || !todo.dueAt) return 'none';
  if (todo.dueAt < today) return 'overdue';
  if (todo.dueAt === today) return 'today';
  const t = Date.parse(`${today}T00:00:00Z`);
  const d = Date.parse(`${todo.dueAt}T00:00:00Z`);
  if (Number.isFinite(t) && Number.isFinite(d) && d - t <= 3 * 86_400_000) return 'soon';
  return 'later';
}

/** The sidebar badge: open todos that are overdue or due today. Zero hides it —
 *  a badge for every open item would be a badge that is always on. */
export function urgentTodoCount(todos: readonly TodoView[], today: string): number {
  return todos.filter((t) => {
    const tone = dueTone(t, today);
    return tone === 'overdue' || tone === 'today';
  }).length;
}

/** `12-19` this year, `2027-01-04` otherwise — short, unambiguous. */
export function shortDue(dueAt: string, today: string): string {
  return dueAt.slice(0, 4) === today.slice(0, 4) ? dueAt.slice(5) : dueAt;
}
