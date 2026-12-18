// Scheduled tasks from a conversation (specs/scheduled-tasks.md §2.6–§2.8).

import { describe, it, expect } from 'vitest';
import { getNextCronTime } from '../scheduledTaskRules';
import type { ScheduledTask } from '../scheduledTasks';
import {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DONE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
  buildScheduleTools,
  cronProblem,
  parseScheduleTime,
  scheduleCardText,
  type ScheduleManager,
} from './scheduleTools';

const MIN = 60_000;
const T0 = new Date(2026, 11, 17, 10, 0, 0, 0).getTime();

function fakeManager() {
  const tasks = new Map<string, ScheduledTask>();
  const mgr: ScheduleManager = {
    getTasks: async () => [...tasks.values()],
    getTask: async (id) => tasks.get(id),
    addTask: async (t) => {
      tasks.set(t.id, t);
      return t;
    },
    updateTask: async (id, f) => {
      const cur = tasks.get(id);
      if (!cur) return null;
      const next = { ...cur, ...f };
      tasks.set(id, next);
      return next;
    },
    deleteTask: async (id) => tasks.delete(id),
    pauseTask: async (id) => mgr.updateTask(id, { paused: true }),
    resumeTask: async (id) => mgr.updateTask(id, { paused: false }),
    completeTask: async (id) => mgr.updateTask(id, { completed: true }),
    runsHere: () => true,
  };
  return { mgr, tasks };
}

function tools(over: Partial<Parameters<typeof buildScheduleTools>[0]> = {}) {
  const f = fakeManager();
  const built = buildScheduleTools({
    manager: async () => f.mgr,
    sessionId: 'sess-a',
    cwd: '/proj',
    manage: true,
    now: () => T0,
    nextCron: getNextCronTime,
    ...over,
  });
  return { ...built, ...f };
}

const call = async (b: ReturnType<typeof tools>, name: string, input: unknown) => {
  const exec = b.executors[name];
  if (!exec) throw new Error(`no tool ${name}`);
  return exec(input as never, {} as never);
};

describe('reading the time', () => {
  it('a one-off at a local time, or minutes from now', () => {
    const at = parseScheduleTime({ type: 'once', at: '2026-12-18T09:00' }, T0, getNextCronTime);
    expect(at).toEqual({ ok: true, time: { type: 'once', delayMinutes: 23 * 60, nextFireTime: new Date(2026, 11, 18, 9, 0).getTime() } });
    const delay = parseScheduleTime({ type: 'once', delayMinutes: 15 }, T0, getNextCronTime);
    expect(delay).toMatchObject({ ok: true, time: { nextFireTime: T0 + 15 * MIN } });
  });

  it('refuses a time already past, an interval under five minutes and half an active range', () => {
    expect(parseScheduleTime({ type: 'once', at: '2026-12-17T09:00' }, T0, getNextCronTime).ok).toBe(false);
    expect(parseScheduleTime({ type: 'interval', intervalMinutes: 2 }, T0, getNextCronTime).ok).toBe(false);
    expect(parseScheduleTime({ type: 'interval', intervalMinutes: 30, activeFrom: '09:00' }, T0, getNextCronTime).ok).toBe(false);
    expect(parseScheduleTime({ type: 'interval', intervalMinutes: 30, activeFrom: '9am', activeTo: '18:00' }, T0, getNextCronTime).ok).toBe(false);
  });

  it('cron: five fields of numbers, *, ranges, lists and steps, in range', () => {
    expect(cronProblem('0 9 * * 1-5')).toBeUndefined();
    expect(cronProblem('*/15 9-17 * * *')).toBeUndefined();
    expect(cronProblem('0 9 * *')).toMatch(/five fields/);
    expect(cronProblem('0 25 * * *')).toMatch(/outside 0-23/);
    expect(cronProblem('0 9 * * MON')).toMatch(/numbers/);
    expect(cronProblem('*/0 * * * *')).toMatch(/step of 0/);
  });
});

describe('which turn gets which tool (§2.6)', () => {
  it('a person’s turn can list, create and update; not finish', () => {
    const names = tools().toolSchemas.map((s) => s.name);
    expect(names).toEqual([SCHEDULE_LIST_TOOL, SCHEDULE_CREATE_TOOL, SCHEDULE_UPDATE_TOOL]);
  });

  it('a turn no person started only lists — a task cannot make a task', () => {
    const names = tools({ manage: false }).toolSchemas.map((s) => s.name);
    expect(names).toEqual([SCHEDULE_LIST_TOOL]);
  });

  it('the scheduled turn of a task with a stop condition can finish that task only', async () => {
    const b = tools({ manage: false, doneFor: 'task-x' });
    expect(b.toolSchemas.map((s) => s.name)).toEqual([SCHEDULE_LIST_TOOL, SCHEDULE_DONE_TOOL]);
    b.tasks.set('task-x', { id: 'task-x', completed: false } as ScheduledTask);
    b.tasks.set('task-y', { id: 'task-y', completed: false } as ScheduledTask);
    // Whatever id the model passes, it is the turn's own task that ends.
    await call(b, SCHEDULE_DONE_TOOL, { id: 'task-y', why: 'signed' });
    expect(b.tasks.get('task-x')!.completed).toBe(true);
    expect(b.tasks.get('task-y')!.completed).toBe(false);
  });
});

describe('create and update', () => {
  it('create makes a task in this conversation, made by naby', async () => {
    const b = tools();
    const out = await call(b, SCHEDULE_CREATE_TOOL, {
      message: 'Summarize last week',
      type: 'cron',
      cron: '0 9 * * 1',
      missed: 'skip',
      until: 'the launch ships',
    });
    expect(out.isError).toBeFalsy();
    const [t] = [...b.tasks.values()];
    expect(t).toMatchObject({
      sessionId: 'sess-a',
      tabId: 'sess-a',
      cwd: '/proj',
      engine: 'naby',
      message: 'Summarize last week',
      cron: '0 9 * * 1',
      missed: 'skip',
      until: 'the launch ships',
      createdBy: 'naby',
      paused: false,
      nextFireTime: new Date(2026, 11, 21, 9, 0).getTime(),
    });
  });

  it('create refuses a bad schedule with the reason, and makes nothing', async () => {
    const b = tools();
    const out = await call(b, SCHEDULE_CREATE_TOOL, { message: 'x', type: 'cron', cron: '0 9 * *' });
    expect(out.isError).toBe(true);
    expect(String(out.content)).toMatch(/five fields/);
    expect(b.tasks.size).toBe(0);
  });

  it('an edit to a different kind clears the old kind’s fields', async () => {
    const b = tools();
    b.tasks.set('t', { id: 't', type: 'cron', cron: '0 9 * * *', message: 'm', nextFireTime: 0, paused: false } as ScheduledTask);
    await call(b, SCHEDULE_UPDATE_TOOL, { id: 't', action: 'edit', type: 'interval', intervalMinutes: 60 });
    const t = b.tasks.get('t')!;
    expect(t.type).toBe('interval');
    expect(t.intervalMinutes).toBe(60);
    expect(t.cron).toBeUndefined();
  });

  it('update names an unknown id and changes nothing', async () => {
    const out = await call(tools(), SCHEDULE_UPDATE_TOOL, { id: 'nope', action: 'delete' });
    expect(out.isError).toBe(true);
  });
});

describe('the approval card (§2.8)', () => {
  const opts = { lang: 'ko' as const, now: T0, nextCron: getNextCronTime };

  it('reads as sentences for create, in the app language', () => {
    const text = scheduleCardText(
      SCHEDULE_CREATE_TOOL,
      { message: '지난주 매출 정리', type: 'cron', cron: '0 9 * * 1', until: '계약서가 서명되면' },
      opts,
    )!;
    expect(text.split('\n')[0]).toBe('예약 작업 만들기');
    expect(text).toContain('cron 0 9 * * 1');
    expect(text).toContain('메시지: 지난주 매출 정리');
    expect(text).toContain('놓치면: 늦게라도 한 번 실행');
    expect(text).toContain('끝: 계약서가 서명되면');
    expect(text).not.toContain('{');
  });

  it('an edit shows only what changes, before → after', () => {
    const current = { id: 't', type: 'interval', intervalMinutes: 30, message: '메일 확인', nextFireTime: T0, paused: false } as ScheduledTask;
    const text = scheduleCardText(SCHEDULE_UPDATE_TOOL, { id: 't', action: 'edit', missed: 'skip' }, { ...opts, current })!;
    expect(text).toBe('예약 작업 고치기\n놓치면: 늦게라도 한 번 실행 → 건너뜀');
  });

  it('is only for the two asking tools', () => {
    expect(scheduleCardText(SCHEDULE_LIST_TOOL, {}, opts)).toBeUndefined();
    expect(scheduleCardText('Write', {}, opts)).toBeUndefined();
    // The MCP-prefixed name an Agent SDK turn shows the gate.
    expect(scheduleCardText(`mcp__nabytools__${SCHEDULE_CREATE_TOOL}`, { message: 'x', type: 'once', delayMinutes: 5 }, opts)).toBeDefined();
  });
});
