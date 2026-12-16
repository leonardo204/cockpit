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

describe('opening a todo (2026-12-16): note, source message with context, history', () => {
  it('a Teams todo shows the message it came from with three lines either side, and its history', async () => {
    const { teamsDb } = await import('../server/lib/teams/db');
    const { splitTeamsRef } = await import('../server/lib/todoDetail');
    const { getStore } = await import('../server/engines/naby');
    expect(splitTeamsRef('channel:t1/c1/m9')).toEqual({ roomId: 'channel:t1/c1', messageId: 'm9' });
    const db = teamsDb();
    db.upsertRoom({ roomId: 'room-x', kind: 'chat', displayName: '프로젝트 A - DEV', webUrl: 'https://teams.example/room' });
    const at = (m: number) => new Date(Date.UTC(2026, 11, 15, 1, m)).toISOString();
    db.upsertMessages(
      Array.from({ length: 9 }, (_, i) => ({
        roomId: 'room-x',
        messageId: `m${i}`,
        senderName: i === 4 ? '최OO' : '김OO',
        createdAt: at(i),
        text: i === 4 ? '라이브러리 보안 이슈 제가 직접 챙길게요' : `line ${i}`,
        mentionsMe: false,
        ...(i === 4 ? { webUrl: 'https://teams.example/m4' } : {}),
      })),
    );
    getStore().setSetting('teams.watchedChats', JSON.stringify([{ id: 'room-x', name: '프로젝트 A - DEV' }]));
    const added = (await runNabyAction({ action: 'todos.add', title: 'x' })) as { todo?: TodoView };
    // A Teams-filed todo, as the room-note pass files it.
    const { todo } = getStore().addTodo({ actor: 'teams', title: '12-15 라이브러리 보안 이슈 챙기기', sourceKind: 'teams', sourceRef: 'room-x/m4', note: 'Teams · 프로젝트 A - DEV' });
    await runNabyAction({ action: 'todos.update', id: todo.id, status: 'done' });
    const r = (await runNabyAction({ action: 'todos.detail', id: todo.id })) as { todoDetail?: any };
    const d = r.todoDetail;
    expect(d.todo.note).toBe('Teams · 프로젝트 A - DEV');
    expect(d.source.roomName).toBe('프로젝트 A - DEV');
    expect(d.source.webUrl).toBe('https://teams.example/m4');
    expect(d.source.lines.map((l: { text: string }) => l.text)).toEqual(['line 1', 'line 2', 'line 3', '라이브러리 보안 이슈 제가 직접 챙길게요', 'line 5', 'line 6', 'line 7']);
    expect(d.source.lines.filter((l: { source: boolean }) => l.source)).toHaveLength(1);
    expect(d.events.map((e: { kind: string; actor: string }) => `${e.kind}:${e.actor}`)).toEqual(['created:teams', 'done:user']);
    const hist = (await runNabyAction({ action: 'todos.history' })) as { todos?: TodoView[] };
    expect(hist.todos?.[0]?.id).toBe(todo.id);
    await runNabyAction({ action: 'todos.delete', id: added.todo!.id });
  });

  it('the panel opens a todo on click and offers the history', () => {
    const panel = readFileSync(join(__dirname, 'TodosPanel.tsx'), 'utf8');
    expect(panel).toMatch(/onClick=\{\(\) => void toggleDetail\(todo\.id\)\}/);
    expect(panel).toMatch(/action: 'todos\.detail'/);
    expect(panel).toMatch(/action: 'todos\.history'/);
  });
});
