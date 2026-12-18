// The scheduler against a fake clock and an in-memory app.db
// (specs/scheduled-tasks.md §2.1–§2.5). Nothing here runs a model: `send` is a
// stub, and the assertion is about WHEN and HOW OFTEN it is called.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('./engines/orchestrator', () => ({ dispatchChat: vi.fn() }));
vi.mock('./engines/naby', () => ({
  nabySpec: { name: 'naby', runner: { run: async () => {} } },
  getStore: () => {
    throw new Error('the manager under test is given its own store');
  },
}));
vi.mock('./sessionRunHub', () => ({
  isRunActive: () => false,
  getRunSnapshot: () => ({ status: 'idle' }),
  getRunSessionId: () => undefined,
  requestStop: () => {},
}));
vi.mock('./state/globalState', () => ({ updateGlobalState: async () => {}, getSessionTitle: async () => undefined }));

process.env.COCKPIT_HOME = mkdtempSync(join(tmpdir(), 'cockpit-mgr-'));

const { MemoryStore } = await import('../../../../../../dist/naby-runtime.mjs');
const { ScheduledTaskManager, DEVICE_LOCAL_ID_SETTING } = await import('./scheduledTasks');
const { getNextCronTime } = await import('./scheduledTaskRules');

type Task = Parameters<InstanceType<typeof ScheduledTaskManager>['addTask']>[0];

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = new Date(2026, 11, 17, 8, 0, 0, 0).getTime();

function setup(opts: { online?: boolean; sendOk?: boolean; legacyFile?: string } = {}) {
  const store = new MemoryStore();
  let now = T0;
  let online = opts.online ?? true;
  const sent: { id: string; lateBy: number; until?: string }[] = [];
  let onSend: (() => void | Promise<void>) | undefined;
  const mgr = new ScheduledTaskManager({
    store: () => store as never,
    now: () => now,
    online: () => online,
    send: async (task, run) => {
      sent.push({ id: task.id, lateBy: run.lateBy, ...(run.until ? { until: run.until } : {}) });
      await onSend?.();
      return opts.sendOk ?? true;
    },
    legacyFile: opts.legacyFile ?? join(mkdtempSync(join(tmpdir(), 'legacy-')), 'none.json'),
    nextCron: getNextCronTime,
  });
  return {
    store,
    mgr,
    sent,
    at: (t: number) => {
      now = t;
    },
    setOnline: (v: boolean) => {
      online = v;
    },
    onSend: (f: () => void | Promise<void>) => {
      onSend = f;
    },
    async tick() {
      const ids = await mgr.tick();
      await mgr.idle();
      return ids;
    },
  };
}

function task(over: Partial<Task> = {}): Task {
  return {
    id: 't1',
    cwd: '/proj',
    tabId: 'tab',
    sessionId: 's1',
    message: 'summarize yesterday',
    type: 'cron',
    cron: '0 9 * * *',
    nextFireTime: new Date(2026, 11, 17, 9, 0).getTime(),
    paused: false,
    createdAt: T0,
    ...over,
  } as Task;
}

describe('the clock, not a timer (§2.2)', () => {
  let h: ReturnType<typeof setup>;
  beforeEach(() => {
    h = setup();
  });

  it('runs at its time on a tick, once, and moves to the next day', async () => {
    await h.mgr.addTask(task());
    h.at(new Date(2026, 11, 17, 8, 59).getTime());
    expect(await h.tick()).toEqual([]);
    h.at(new Date(2026, 11, 17, 9, 0, 20).getTime());
    expect(await h.tick()).toEqual(['t1']);
    expect(h.sent).toEqual([{ id: 't1', lateBy: 0 }]);
    const t = (await h.mgr.getTask('t1'))!;
    expect(t.nextFireTime).toBe(new Date(2026, 11, 18, 9, 0).getTime());
    expect(t.lastResult).toBe('success');
    expect(t.lastLateBy).toBeUndefined();
    // The next tick does not run it again.
    expect(await h.tick()).toEqual([]);
  });

  it('after three hours asleep it runs ONCE, late, and says how late', async () => {
    await h.mgr.addTask(task());
    h.at(new Date(2026, 11, 17, 12, 0).getTime());
    await h.tick();
    expect(h.sent).toEqual([{ id: 't1', lateBy: 3 * HOUR }]);
    expect((await h.mgr.getTask('t1'))!.lastLateBy).toBe(3 * HOUR);
  });

  it('a task months away is not run now', async () => {
    const far = getNextCronTime('0 9 1 3 *', new Date(T0));
    await h.mgr.addTask(task({ cron: '0 9 1 3 *', nextFireTime: far }));
    expect(await h.tick()).toEqual([]);
  });

  it("a one-off missed while closed runs late by default, and 'skip' finishes it unrun", async () => {
    await h.mgr.addTask(task({ id: 'late', type: 'once', cron: undefined, nextFireTime: T0 }));
    await h.mgr.addTask(task({ id: 'skip', type: 'once', cron: undefined, nextFireTime: T0, missed: 'skip' }));
    h.at(T0 + 2 * HOUR);
    await h.tick();
    expect(h.sent.map((s) => s.id)).toEqual(['late']);
    expect((await h.mgr.getTask('late'))!.completed).toBe(true);
    const skipped = (await h.mgr.getTask('skip'))!;
    expect(skipped).toMatchObject({ completed: true, lastResult: 'skipped', lastMissedAt: T0 });
  });
});

describe('offline (§2.4)', () => {
  it('waits for the network and does not count it as a failure', async () => {
    const h = setup({ online: false });
    await h.mgr.addTask(task({ type: 'interval', cron: undefined, intervalMinutes: 30, nextFireTime: T0 }));
    for (let i = 0; i < 5; i++) {
      h.at(T0 + i * MIN);
      await h.tick();
    }
    expect(h.sent).toEqual([]);
    const t = (await h.mgr.getTask('t1'))!;
    expect(t.consecutiveFailures ?? 0).toBe(0);
    expect(t.paused).toBe(false);
    h.setOnline(true);
    h.at(T0 + 10 * MIN);
    await h.tick();
    expect(h.sent).toEqual([{ id: 't1', lateBy: 10 * MIN }]);
  });
});

describe('failures', () => {
  it('three failed runs in a row pause a recurring task', async () => {
    const h = setup({ sendOk: false });
    await h.mgr.addTask(task({ type: 'interval', cron: undefined, intervalMinutes: 10, nextFireTime: T0 }));
    for (let i = 0; i < 3; i++) {
      h.at(T0 + i * 10 * MIN + 1000);
      await h.tick();
    }
    expect(h.sent).toHaveLength(3);
    expect((await h.mgr.getTask('t1'))!.paused).toBe(true);
  });
});

describe('one device runs it (§2.5)', () => {
  it('a new task names this device; a task naming another is listed but never run here', async () => {
    const h = setup();
    const mine = await h.mgr.addTask(task({ id: 'mine', nextFireTime: T0 }));
    expect(mine.runOn).toBe(h.store.getSetting(DEVICE_LOCAL_ID_SETTING));
    await h.mgr.addTask(task({ id: 'theirs', nextFireTime: T0, runOn: 'another-device' }));
    h.at(T0 + 1000);
    await h.tick();
    expect(h.sent.map((s) => s.id)).toEqual(['mine']);
    await h.mgr.triggerTask('theirs');
    await h.mgr.idle();
    expect(h.sent.map((s) => s.id)).toEqual(['mine']);
    expect((await h.mgr.getTasks()).map((t) => t.id).sort()).toEqual(['mine', 'theirs']);
  });
});

describe('stop condition (§2.7)', () => {
  it('the run carries it, and a task completed during its run stays completed', async () => {
    const h = setup();
    await h.mgr.addTask(task({ nextFireTime: T0, until: 'the contract is signed' }));
    h.onSend(async () => {
      await h.mgr.completeTask('t1'); // what naby_schedule_done does mid-run
    });
    h.at(T0 + 1000);
    await h.tick();
    expect(h.sent).toEqual([{ id: 't1', lateBy: 0, until: 'the contract is signed' }]);
    expect((await h.mgr.getTask('t1'))!.completed).toBe(true);
    h.at(T0 + 2 * 24 * HOUR);
    expect(await h.tick()).toEqual([]);
  });

  it('an edit made while it runs is kept', async () => {
    const h = setup();
    await h.mgr.addTask(task({ nextFireTime: T0 }));
    h.onSend(async () => {
      await h.mgr.updateTask('t1', { message: 'summarize the week' });
    });
    h.at(T0 + 1000);
    await h.tick();
    expect((await h.mgr.getTask('t1'))!.message).toBe('summarize the week');
  });
});

describe('the old task file (§2.1)', () => {
  it('is imported once and renamed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    const file = join(dir, 'scheduled-tasks.json');
    writeFileSync(file, JSON.stringify([task({ id: 'old1', paused: true }), task({ id: 'old2', paused: true })]));
    const h = setup({ legacyFile: file });
    const ids = (await h.mgr.getTasks()).map((t) => t.id);
    expect(ids).toEqual(['old1', 'old2']);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.imported`)).toBe(true);
    // Imported tasks run here: they name no device.
    expect((await h.mgr.getTask('old1'))!.runOn).toBeNull();
  });

  it('a broken file is left where it is', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'legacy-'));
    const file = join(dir, 'scheduled-tasks.json');
    writeFileSync(file, '{ not json');
    const h = setup({ legacyFile: file });
    expect(await h.mgr.getTasks()).toEqual([]);
    expect(existsSync(file)).toBe(true);
  });
});
