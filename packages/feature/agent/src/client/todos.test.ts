import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dueTone, localDay, shortDue, urgentTodoCount, type TodoView } from './todoList';
import { runNabyAction } from '../server/api/naby';

const todo = (over: Partial<TodoView>): TodoView => ({
  id: 't',
  title: 'x',
  status: 'open',
  sourceKind: 'manual',
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

describe('todo list (teams-graph §5.3, §5a.3 R-S12)', () => {
  it('rates an open todo by its due date', () => {
    const today = '2026-12-16';
    expect(dueTone(todo({ dueAt: '2026-12-15' }), today)).toBe('overdue');
    expect(dueTone(todo({ dueAt: '2026-12-16' }), today)).toBe('today');
    expect(dueTone(todo({ dueAt: '2026-12-19' }), today)).toBe('soon');
    expect(dueTone(todo({ dueAt: '2027-01-30' }), today)).toBe('later');
    expect(dueTone(todo({}), today)).toBe('none');
    expect(dueTone(todo({ dueAt: '2026-12-01', status: 'done' }), today)).toBe('none');
  });

  it('badges only overdue and due-today items', () => {
    const today = '2026-12-16';
    const list = [todo({ dueAt: '2026-12-10' }), todo({ dueAt: '2026-12-16' }), todo({ dueAt: '2026-12-30' }), todo({})];
    expect(urgentTodoCount(list, today)).toBe(2);
    expect(urgentTodoCount([], today)).toBe(0);
  });

  it('shortens a due date within this year', () => {
    expect(shortDue('2026-12-19', '2026-12-16')).toBe('12-19');
    expect(shortDue('2027-01-04', '2026-12-16')).toBe('2027-01-04');
    expect(localDay(new Date(2026, 0, 5))).toBe('2026-01-05');
  });

  it('todos.* actions add, list, finish and delete through the store', async () => {
    const added = await runNabyAction({ action: 'todos.add', title: '  덱 보내기 ', dueAt: '2026-12-19' });
    expect(added.ok).toBe(true);
    const id = (added as { todo?: TodoView }).todo!.id;
    const listed = (await runNabyAction({ action: 'todos.list' })) as { todos?: TodoView[] };
    expect(listed.todos?.some((t) => t.id === id && t.title === '덱 보내기' && t.dueAt === '2026-12-19')).toBe(true);
    const done = (await runNabyAction({ action: 'todos.update', id, status: 'done' })) as { todo?: TodoView };
    expect(done.todo?.status).toBe('done');
    expect(typeof done.todo?.doneAt).toBe('number');
    const openNow = (await runNabyAction({ action: 'todos.list' })) as { todos?: TodoView[] };
    expect(openNow.todos?.some((t) => t.id === id)).toBe(false);
    expect(((await runNabyAction({ action: 'todos.delete', id })) as { deleted?: boolean }).deleted).toBe(true);
    expect((await runNabyAction({ action: 'todos.add', title: '   ' })).ok).toBe(false);
    expect((await runNabyAction({ action: 'todos.update', id: 'missing', status: 'done' })).ok).toBe(false);
  });

  it('the sidebar mounts the popover and naby gets the tools on every turn', () => {
    const sidebar = readFileSync(join(__dirname, '../../../workspace/src/client/ProjectSidebar.tsx'), 'utf8');
    expect(sidebar).toMatch(/<TodosPanel collapsed=\{collapsed\} \/>/);
    const engine = readFileSync(join(__dirname, '../server/engines/naby.ts'), 'utf8');
    expect(engine).toMatch(/\{ store, sessionId, \.\.\.\(projectCwd \? \{ cwd: projectCwd \} : \{\}\) \}/);
    // The popover must not clip its escaping siblings (shell CLAUDE.md).
    const panel = readFileSync(join(__dirname, 'TodosPanel.tsx'), 'utf8');
    expect(panel).toMatch(/absolute left-full bottom-0/);
  });
});
