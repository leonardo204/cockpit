/**
 * SCHEDULED TASKS FROM A CONVERSATION (specs/scheduled-tasks.md §2.6–§2.8).
 *
 *   naby_schedule_create   make a task in THIS conversation   asks every time
 *   naby_schedule_list     every task, next run, last result  never asks
 *   naby_schedule_update   edit / pause / resume / delete     asks every time
 *   naby_schedule_done     end the task this turn runs        never asks
 *
 * The asking is not here: the runtime policy asks for create and update
 * whatever the rules say (src/runtime/policy.ts), like a Teams send — a task
 * runs later, unwatched, with the user's authority. A turn nobody can be asked
 * in is refused there.
 *
 * WHICH TURN GETS WHICH TOOL is decided by the caller (engines/naby.ts): a
 * scheduled turn, a job report and a cross-session turn never get create or
 * update, so a task cannot multiply itself; `done` is offered only to the
 * scheduled turn of a task with a stop condition, and ends only that task.
 */
import type { Executor, ToolSchema } from '../../../../../../../dist/naby-runtime.mjs';
import type { ScheduledTask } from '../scheduledTasks';
import type { MissedPolicy } from '../scheduledTaskRules';

export const SCHEDULE_CREATE_TOOL = 'naby_schedule_create';
export const SCHEDULE_LIST_TOOL = 'naby_schedule_list';
export const SCHEDULE_UPDATE_TOOL = 'naby_schedule_update';
export const SCHEDULE_DONE_TOOL = 'naby_schedule_done';

export const SCHEDULE_MESSAGE_MAX = 2000;
export const SCHEDULE_UNTIL_MAX = 300;

type NextCron = (expr: string, after: Date) => number;

/** The time fields every schedule has, as both tools accept them. */
const TIME_PROPERTIES: Record<string, { type: string; enum?: string[]; description: string }> = {
  type: {
    type: 'string',
    enum: ['once', 'interval', 'cron'],
    description: "'once' = one run; 'interval' = every N minutes; 'cron' = a calendar rule (every Monday 9:00 = \"0 9 * * 1\").",
  },
  at: {
    type: 'string',
    description: "For 'once': the local date and time, ISO 8601 without a zone, e.g. 2026-12-19T09:00. Resolve \"tomorrow 9am\" against the current date yourself.",
  },
  delayMinutes: { type: 'number', description: "For 'once', instead of `at`: minutes from now." },
  intervalMinutes: { type: 'number', description: "For 'interval': minutes between runs (at least 5)." },
  activeFrom: { type: 'string', description: "For 'interval', optional: only run from this local time, HH:MM." },
  activeTo: { type: 'string', description: "For 'interval', optional: only run until this local time, HH:MM." },
  cron: {
    type: 'string',
    description: "For 'cron': five fields, minute hour day-of-month month day-of-week (0 = Sunday), local time. Numbers, *, ranges a-b, lists a,b and steps */n only.",
  },
  missed: {
    type: 'string',
    enum: ['run-late', 'skip'],
    description:
      "What to do with a run missed because the computer was asleep or off, or naby was closed. 'run-late' (default) runs it once when the computer is back; 'skip' drops it — for work that is useless late, like a morning news summary.",
  },
  until: {
    type: 'string',
    description:
      'Optional stop condition in the user\'s words ("until the contract is signed"). On each run you check it and end the task when it holds — so it must be something you can check in that run.',
  },
};

export const scheduleCreateSchema: ToolSchema = {
  name: SCHEDULE_CREATE_TOOL,
  description:
    'Schedule work for later, in THIS conversation: at the time, naby is sent `message` here and does it, with nobody watching. ' +
    'Use it when the user asks for something at a time or on a schedule ("every Monday at 9, summarize last week"). ' +
    'The user approves the task on a card before it is made. Write `message` as the request you will receive then, complete on its own, in the user\'s language.',
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'What to do at that time, as a request to naby. Complete without this conversation\'s context.' },
      ...TIME_PROPERTIES,
    },
    required: ['message', 'type'],
  },
};

export const scheduleListSchema: ToolSchema = {
  name: SCHEDULE_LIST_TOOL,
  description:
    "List the user's scheduled tasks: when each runs next, whether it is paused or finished, and how the last run went. Use it before changing one, to find its id.",
  parameters: { type: 'object', properties: { thisConversation: { type: 'boolean', description: 'Only tasks that run in this conversation.' } } },
};

export const scheduleUpdateSchema: ToolSchema = {
  name: SCHEDULE_UPDATE_TOOL,
  description:
    "Change one scheduled task by id (from naby_schedule_list). action 'edit' changes the fields given (time fields together: give `type` with its own fields); 'pause', 'resume' and 'delete' do what they say. The user approves on a card.",
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      action: { type: 'string', enum: ['edit', 'pause', 'resume', 'delete'] },
      message: { type: 'string' },
      ...TIME_PROPERTIES,
    },
    required: ['id', 'action'],
  },
};

export const scheduleDoneSchema: ToolSchema = {
  name: SCHEDULE_DONE_TOOL,
  description:
    "End the scheduled task this turn is running, because its stop condition now holds. It will not run again. Only when the condition is actually met — if you can't tell, don't call it.",
  parameters: { type: 'object', properties: { why: { type: 'string', description: 'One line: what showed the condition holds.' } } },
};

// ---------------------------------------------------------------------------
// Reading a request
// ---------------------------------------------------------------------------

export type ScheduleTime = Pick<
  ScheduledTask,
  'type' | 'delayMinutes' | 'intervalMinutes' | 'activeFrom' | 'activeTo' | 'cron' | 'nextFireTime'
>;

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/;
const CRON_FIELD = /^(\*|\d+(-\d+)?)(\/\d+)?(,(\*|\d+(-\d+)?)(\/\d+)?)*$/;
const CRON_RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

/** A five-field cron the scheduler's parser reads the same way. Else the reason. */
export function cronProblem(expr: string): string | undefined {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return 'cron needs exactly five fields: minute hour day-of-month month day-of-week';
  for (let i = 0; i < 5; i++) {
    const f = parts[i]!;
    if (!CRON_FIELD.test(f)) return `cron field ${i + 1} ("${f}") uses something other than numbers, *, a-b, a,b and */n`;
    if (/\/0+(,|$)/.test(f)) return `cron field ${i + 1} has a step of 0`;
    const [lo, hi] = CRON_RANGES[i]!;
    for (const n of f.match(/\d+/g) ?? []) {
      const v = Number(n);
      // a step (`/n`) is a count, not a value in the range
      if (f.includes(`/${n}`)) continue;
      if (v < lo || v > hi) return `cron field ${i + 1} has ${v}, outside ${lo}-${hi}`;
    }
  }
  return undefined;
}

/**
 * The time part of a create (or an edit that names `type`). `now` and
 * `nextCron` are injected so the rules are testable.
 */
export function parseScheduleTime(
  r: Record<string, unknown>,
  now: number,
  nextCron: NextCron,
): { ok: true; time: ScheduleTime } | { ok: false; error: string } {
  const type = r.type;
  if (type === 'once') {
    let at: number | undefined;
    if (typeof r.at === 'string' && r.at.trim()) {
      at = Date.parse(r.at.trim());
      if (!Number.isFinite(at)) return { ok: false, error: `"${r.at}" is not a date and time; give it like 2026-12-19T09:00.` };
    } else if (typeof r.delayMinutes === 'number' && r.delayMinutes >= 1) {
      at = now + Math.round(r.delayMinutes) * 60_000;
    } else {
      return { ok: false, error: "A 'once' task needs `at` (local date and time) or `delayMinutes` (1 or more)." };
    }
    if (at <= now + 30_000) return { ok: false, error: 'That time has already passed. Give a time in the future.' };
    return { ok: true, time: { type, delayMinutes: Math.max(1, Math.round((at - now) / 60_000)), nextFireTime: at } };
  }
  if (type === 'interval') {
    const m = typeof r.intervalMinutes === 'number' ? Math.round(r.intervalMinutes) : NaN;
    if (!(m >= 5)) return { ok: false, error: "An 'interval' task needs `intervalMinutes` of 5 or more." };
    const from = typeof r.activeFrom === 'string' && r.activeFrom.trim() ? r.activeFrom.trim() : undefined;
    const to = typeof r.activeTo === 'string' && r.activeTo.trim() ? r.activeTo.trim() : undefined;
    if ((from && !to) || (!from && to)) return { ok: false, error: 'Give both `activeFrom` and `activeTo`, or neither.' };
    if ((from && !HHMM.test(from)) || (to && !HHMM.test(to))) return { ok: false, error: 'Active hours are HH:MM, e.g. 09:00.' };
    return {
      ok: true,
      time: { type, intervalMinutes: m, ...(from && to ? { activeFrom: from, activeTo: to } : {}), nextFireTime: now + m * 60_000 },
    };
  }
  if (type === 'cron') {
    const expr = typeof r.cron === 'string' ? r.cron.trim().replace(/\s+/g, ' ') : '';
    const problem = expr ? cronProblem(expr) : "A 'cron' task needs `cron`.";
    if (problem) return { ok: false, error: problem };
    return { ok: true, time: { type, cron: expr, nextFireTime: nextCron(expr, new Date(now)) } };
  }
  return { ok: false, error: "`type` must be 'once', 'interval' or 'cron'." };
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
}

function missedOf(v: unknown): MissedPolicy | undefined {
  return v === 'skip' || v === 'run-late' ? v : undefined;
}

// ---------------------------------------------------------------------------
// Saying it in words: the card (§2.8) and the list
// ---------------------------------------------------------------------------

export type CardLanguage = 'ko' | 'en';

const COPY = {
  ko: {
    once: (d: string) => `한 번, ${d}`,
    every: (m: number) => `${m}분마다`,
    hours: (a: string, b: string) => ` (${a}~${b} 사이만)`,
    cron: (e: string, next: string) => `cron ${e} · 다음 ${next}`,
    message: '메시지',
    missed: '놓치면',
    runLate: '늦게라도 한 번 실행',
    skip: '건너뜀',
    until: '끝',
    where: '실행할 대화',
    here: '이 대화',
    create: '예약 작업 만들기',
    edit: '예약 작업 고치기',
    pause: '예약 작업 일시정지',
    resume: '예약 작업 다시 시작',
    del: '예약 작업 삭제',
    unknown: '(찾을 수 없는 작업)',
    schedule: '시각',
  },
  en: {
    once: (d: string) => `Once, ${d}`,
    every: (m: number) => `Every ${m} min`,
    hours: (a: string, b: string) => ` (only ${a}-${b})`,
    cron: (e: string, next: string) => `cron ${e} · next ${next}`,
    message: 'Message',
    missed: 'If missed',
    runLate: 'run once, late',
    skip: 'skip it',
    until: 'Ends',
    where: 'Runs in',
    here: 'this conversation',
    create: 'Create a scheduled task',
    edit: 'Change a scheduled task',
    pause: 'Pause a scheduled task',
    resume: 'Resume a scheduled task',
    del: 'Delete a scheduled task',
    unknown: '(no such task)',
    schedule: 'When',
  },
} as const;

function when(ms: number, lang: CardLanguage): string {
  return new Date(ms).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US', {
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** "Every 30 min (only 09:00-18:00)" / "cron 0 9 * * 1 · next Mon, Dec 21, 9:00 AM". */
export function describeSchedule(t: ScheduleTime, lang: CardLanguage): string {
  const c = COPY[lang];
  if (t.type === 'once') return c.once(when(t.nextFireTime, lang));
  if (t.type === 'interval') return c.every(t.intervalMinutes ?? 0) + (t.activeFrom && t.activeTo ? c.hours(t.activeFrom, t.activeTo) : '');
  return c.cron(t.cron ?? '', when(t.nextFireTime, lang));
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/**
 * The approval card's text for a schedule tool (§2.8), or undefined for any
 * other tool. An edit shows only what changes, "before → after".
 */
export function scheduleCardText(
  toolName: string,
  input: unknown,
  opts: { lang: CardLanguage; now: number; nextCron: NextCron; current?: ScheduledTask },
): string | undefined {
  const bare = toolName.includes('__') ? toolName.slice(toolName.lastIndexOf('__') + 2) : toolName;
  if (bare !== SCHEDULE_CREATE_TOOL && bare !== SCHEDULE_UPDATE_TOOL) return undefined;
  const r = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const c = COPY[opts.lang];
  const lines: string[] = [];
  const missedText = (m: MissedPolicy | undefined) => ((m ?? 'run-late') === 'skip' ? c.skip : c.runLate);

  if (bare === SCHEDULE_CREATE_TOOL) {
    lines.push(c.create);
    const t = parseScheduleTime(r, opts.now, opts.nextCron);
    lines.push(`${c.schedule}: ${t.ok ? describeSchedule(t.time, opts.lang) : t.error}`);
    lines.push(`${c.message}: ${clip(str(r.message, SCHEDULE_MESSAGE_MAX) ?? '', 300)}`);
    lines.push(`${c.missed}: ${missedText(missedOf(r.missed))}`);
    const until = str(r.until, SCHEDULE_UNTIL_MAX);
    if (until) lines.push(`${c.until}: ${until}`);
    lines.push(`${c.where}: ${c.here}`);
    return lines.join('\n');
  }

  const cur = opts.current;
  const action = r.action;
  const head = action === 'pause' ? c.pause : action === 'resume' ? c.resume : action === 'delete' ? c.del : c.edit;
  lines.push(head);
  if (!cur) {
    lines.push(c.unknown);
    return lines.join('\n');
  }
  lines.push(`${c.message}: ${clip(cur.message, 120)}`);
  lines.push(`${c.schedule}: ${describeSchedule(cur, opts.lang)}`);
  if (action !== 'edit') return lines.join('\n');

  const changes: string[] = [];
  if (r.type !== undefined) {
    const t = parseScheduleTime(r, opts.now, opts.nextCron);
    changes.push(`${c.schedule}: ${describeSchedule(cur, opts.lang)} → ${t.ok ? describeSchedule(t.time, opts.lang) : t.error}`);
  }
  const msg = str(r.message, SCHEDULE_MESSAGE_MAX);
  if (msg && msg !== cur.message) changes.push(`${c.message}: ${clip(cur.message, 120)} → ${clip(msg, 300)}`);
  const m = missedOf(r.missed);
  if (m && m !== (cur.missed ?? 'run-late')) changes.push(`${c.missed}: ${missedText(cur.missed)} → ${missedText(m)}`);
  if (typeof r.until === 'string' && r.until.trim() !== (cur.until ?? '')) {
    changes.push(`${c.until}: ${cur.until || '-'} → ${r.until.trim() || '-'}`);
  }
  // Replace the two context lines with the before → after ones when there are any.
  return [head, ...(changes.length ? changes : lines.slice(1))].join('\n');
}

// ---------------------------------------------------------------------------
// The tools
// ---------------------------------------------------------------------------

/** What the tools need from the scheduler. `scheduledTaskManager` in the app. */
export type ScheduleManager = {
  getTasks(): Promise<ScheduledTask[]>;
  getTask(id: string): Promise<ScheduledTask | undefined>;
  addTask(task: ScheduledTask): Promise<ScheduledTask>;
  updateTask(id: string, fields: Partial<ScheduledTask>): Promise<ScheduledTask | null>;
  deleteTask(id: string): Promise<boolean>;
  pauseTask(id: string): Promise<ScheduledTask | null>;
  resumeTask(id: string): Promise<ScheduledTask | null>;
  completeTask(id: string): Promise<ScheduledTask | null>;
  runsHere(task: Pick<ScheduledTask, 'runOn'>): boolean;
};

export type ScheduleToolDeps = {
  manager: () => Promise<ScheduleManager>;
  sessionId: string;
  cwd: string;
  /** create / update: not in scheduled, job-report or cross-session turns. */
  manage: boolean;
  /** The task a scheduled turn runs, when it has a stop condition: offers `done`. */
  doneFor?: string;
  now?: () => number;
  nextCron: NextCron;
};

function line(t: ScheduledTask, sessionId: string, mgr: ScheduleManager): string {
  const state = t.completed ? 'finished' : t.paused ? 'paused' : `next ${new Date(t.nextFireTime).toLocaleString('en-US')}`;
  const bits = [
    t.id,
    describeSchedule(t, 'en'),
    state,
    `"${clip(t.message, 80)}"`,
    t.sessionId === sessionId ? 'this conversation' : `session ${t.sessionId}`,
  ];
  if ((t.missed ?? 'run-late') === 'skip') bits.push('skips missed runs');
  if (t.until) bits.push(`until "${clip(t.until, 80)}"`);
  if (t.lastResult) bits.push(`last: ${t.lastResult}${t.lastLateBy ? ` (${Math.round(t.lastLateBy / 60_000)} min late)` : ''}`);
  if (!mgr.runsHere(t)) bits.push('runs on another device');
  return bits.join(' — ');
}

export function buildScheduleTools(deps: ScheduleToolDeps): { toolSchemas: ToolSchema[]; executors: Record<string, Executor> } {
  const now = deps.now ?? (() => Date.now());
  const toolSchemas: ToolSchema[] = [scheduleListSchema];
  const executors: Record<string, Executor> = {
    [SCHEDULE_LIST_TOOL]: async (raw) => {
      const mgr = await deps.manager();
      const only = (raw as { thisConversation?: unknown })?.thisConversation === true;
      const tasks = (await mgr.getTasks()).filter((t) => !only || t.sessionId === deps.sessionId);
      if (tasks.length === 0) return { content: only ? 'No scheduled tasks in this conversation.' : 'No scheduled tasks.' };
      return { content: tasks.map((t) => line(t, deps.sessionId, mgr)).join('\n') };
    },
  };

  if (deps.manage) {
    toolSchemas.push(scheduleCreateSchema, scheduleUpdateSchema);
    executors[SCHEDULE_CREATE_TOOL] = async (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const message = str(r.message, SCHEDULE_MESSAGE_MAX);
      if (!message) return { content: '`message` is required.', isError: true };
      const at = now();
      const time = parseScheduleTime(r, at, deps.nextCron);
      if (!time.ok) return { content: time.error, isError: true };
      const missed = missedOf(r.missed);
      const until = str(r.until, SCHEDULE_UNTIL_MAX);
      const mgr = await deps.manager();
      const task = await mgr.addTask({
        id: `task-${at}-${Math.random().toString(36).slice(2, 8)}`,
        cwd: deps.cwd,
        // A task made in a conversation belongs to that conversation, not to a tab.
        tabId: deps.sessionId,
        sessionId: deps.sessionId,
        engine: 'naby',
        message,
        ...time.time,
        paused: false,
        createdAt: at,
        createdBy: 'naby',
        ...(missed ? { missed } : {}),
        ...(until ? { until } : {}),
      });
      return {
        content: `Scheduled ${task.id}: ${describeSchedule(task, 'en')}. It appears in the Scheduled tasks panel. Tell the user in one line when it runs.`,
        data: { taskId: task.id },
      };
    };
    executors[SCHEDULE_UPDATE_TOOL] = async (raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const id = typeof r.id === 'string' ? r.id.trim() : '';
      const mgr = await deps.manager();
      const cur = id ? await mgr.getTask(id) : undefined;
      if (!cur) return { content: `No scheduled task ${id || '(no id)'}. Use naby_schedule_list for the ids.`, isError: true };
      switch (r.action) {
        case 'pause':
          await mgr.pauseTask(id);
          return { content: `Paused ${id}.` };
        case 'resume': {
          const t = await mgr.resumeTask(id);
          return { content: `Resumed ${id}; next run ${t ? new Date(t.nextFireTime).toLocaleString('en-US') : 'unknown'}.` };
        }
        case 'delete':
          await mgr.deleteTask(id);
          return { content: `Deleted ${id}.` };
        case 'edit': {
          const fields: Partial<ScheduledTask> = {};
          if (r.type !== undefined) {
            const time = parseScheduleTime(r, now(), deps.nextCron);
            if (!time.ok) return { content: time.error, isError: true };
            // Clear the old kind's fields: a cron task turned interval keeps no cron.
            Object.assign(fields, { delayMinutes: undefined, intervalMinutes: undefined, activeFrom: undefined, activeTo: undefined, cron: undefined }, time.time, {
              completed: false,
            });
          }
          const message = str(r.message, SCHEDULE_MESSAGE_MAX);
          if (message) fields.message = message;
          const missed = missedOf(r.missed);
          if (missed) fields.missed = missed;
          if (typeof r.until === 'string') fields.until = r.until.trim() ? r.until.trim().slice(0, SCHEDULE_UNTIL_MAX) : undefined;
          if (Object.keys(fields).length === 0) return { content: 'Nothing to change: give the fields to edit.', isError: true };
          const t = await mgr.updateTask(id, fields);
          return { content: `Changed ${id}: ${t ? describeSchedule(t, 'en') : ''}.` };
        }
        default:
          return { content: "`action` must be 'edit', 'pause', 'resume' or 'delete'.", isError: true };
      }
    };
  }

  if (deps.doneFor) {
    const taskId = deps.doneFor;
    toolSchemas.push(scheduleDoneSchema);
    executors[SCHEDULE_DONE_TOOL] = async () => {
      const mgr = await deps.manager();
      const t = await mgr.completeTask(taskId);
      if (!t) return { content: `Task ${taskId} no longer exists.`, isError: true };
      return { content: `Task ${taskId} is finished and will not run again. Say so in your report.` };
    };
  }
  return { toolSchemas, executors };
}
