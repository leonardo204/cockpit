import { existsSync, readFileSync, renameSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import { SCHEDULED_TASKS_FILE } from '@cockpit/shared-utils';
import {
  TICK_MS, decideDue, getNextCronTime, hasNetwork, nextAfter,
  type DueDecision, type MissedPolicy, type ScheduledRunInfo,
} from './scheduledTaskRules';
import { updateGlobalState } from './state/globalState';
import { isRunActive, getRunSnapshot, getRunSessionId, requestStop } from './sessionRunHub';
import { dispatchChat } from './engines/orchestrator';
import { getStore, nabySpec } from './engines/naby';
import { logActivity } from '../../../../../../dist/naby-runtime.mjs';
import { Effect } from 'effect';
import { AgentError, type AgentProvider } from '@cockpit/effect-core';
import { AppRuntime } from '@cockpit/effect-runtime/server';

// ============================================
// Types
// ============================================

export interface ScheduledTask {
  id: string;
  cwd: string;
  tabId: string;
  sessionId: string;       // chat session id
  // The engine a task was created with. Kept for the tasks already on disk;
  // every task RUNS on naby now (harness-standalone §2.4). A value naming a
  // vendor engine is refused rather than silently redirected — see
  // sendChatMessageEff.
  engine?: string;
  model?: string;          // ollama/deepseek: model name snapshot at creation
  message: string;
  type: 'once' | 'interval' | 'cron';
  delayMinutes?: number;   // type=once
  intervalMinutes?: number; // type=interval
  activeFrom?: string;     // type=interval active time range start, "09:00"
  activeTo?: string;       // type=interval active time range end, "18:00"
  cron?: string;           // type=cron, e.g. "0 9 * * *"
  nextFireTime: number;    // timestamp ms
  paused: boolean;
  completed?: boolean;     // type=once: set after firing
  unread?: boolean;
  lastFiredAt?: number;
  lastResult?: 'success' | 'error' | 'skipped';
  consecutiveFailures?: number; // resets on success; recurring tasks auto-pause at the threshold
  createdAt: number;
  sortIndex?: number;
  // ---- specs/scheduled-tasks.md ----
  /** A run missed while the machine slept or the app was closed (§2.3). Absent = 'run-late'. */
  missed?: MissedPolicy;
  /** Stop condition in the user's words; naby ends the task when it holds (§2.7). */
  until?: string;
  /** How late the last run was, in ms. Absent = on time. */
  lastLateBy?: number;
  /** When the last skipped occurrence was due. */
  lastMissedAt?: number;
  /** Who made it: the clock button, or naby from a conversation (§2.6). */
  createdBy?: 'user' | 'naby';
  /** The device that runs it (§2.5), from the store row. null/absent = this one. */
  runOn?: string | null;
}

/** Recurring tasks auto-pause after this many consecutive failures (circuit breaker). */
const MAX_CONSECUTIVE_FAILURES = 3;

// The cron parser lives in scheduledTaskRules.ts (pure, and importable by the
// engine without a cycle through this file). Re-exported for the callers that
// have always imported it from here.
export { getNextCronTime } from './scheduledTaskRules';

// ============================================
// Send Chat Message — unified loopback-HTTP execution (#10 ws-converge)
// ============================================

/**
 * The scheduled turn, dispatched through THE SAME orchestrator + engine an
 * interactive turn uses.
 *
 * ONE SPEC, NAMED DIRECTLY (harness-standalone §2.4). This used to look the
 * engine up in the cockpit registry, which meant a task's persisted `engine`
 * string chose the backend — and the vendor specs (claude / codex / deepseek /
 * kimi / ollama) were reachable from here and nowhere else in the product. The
 * import is now `nabySpec` itself: there is no name to look up, so there is
 * nothing a stale task field can select. The registry survives for the vendor
 * specs it still holds, but no product path reaches it (asserted in
 * removedEngineSurface.test.ts).
 *
 * Since #10 ws-converge the orchestrator only STARTS a detached run and hands
 * back its runKey; it owns session persistence, 'loading'/'unread' global state,
 * the run registry and the 409 concurrent-run guard. We start the run, then poll
 * the registry until it leaves "running".
 *
 * Scheduled tasks always resume an existing session, so the runKey is the task's
 * sessionId.
 */
const dispatchEngineMessageEff = (
  task: ScheduledTask,
  engine: string,
  startFresh: boolean,
  run?: ScheduledRunInfo,
): Effect.Effect<boolean, AgentError> =>
  Effect.tryPromise({
    try: async () => {
      const spec = nabySpec;
      // In-process dispatch — backend triggers backend directly via the orchestrator. No HTTP
      // loopback, so scheduled tasks need no port and can't mis-target a sibling dev/prod
      // instance. The run registers in sessionRunHub and streams to viewers via
      // /ws/session-stream exactly like an interactive request.
      // A SCHEDULED TURN IS THE LEAST SUPERVISED ONE IN THE PRODUCT — nobody is
      // watching it start, and its console output is gone with the process. The
      // orchestrator writes run_started/run_completed for the turn itself; this
      // says which TASK caused it, which the orchestrator cannot know.
      logActivity('scheduled_task_run', {
        taskId: task.id,
        phase: 'dispatch',
        sessionId: task.sessionId,
        engine,
        startFresh,
        cwd: task.cwd,
        prompt: task.message,
        ...(task.model ? { model: task.model } : {}),
      });
      const outcome = await dispatchChat(spec, {
        source: 'scheduled',
        prompt: task.message,
        // Omit sessionId to start a brand-new session when the resume target is gone;
        // the engine generates a fresh id (captured below via getRunSessionId).
        ...(startFresh ? {} : { sessionId: task.sessionId }),
        cwd: task.cwd,
        engine, // always 'naby' — kept on the params so the run is labelled
        // What this turn is (specs/scheduled-tasks.md §2.3, §2.7): the engine
        // says "running late" and offers naby_schedule_done from it.
        ...(run ? { scheduled: run } : {}),
        // The model snapshot a task was created with. It is a REQUEST: naby's
        // preflight resolves it against the configured providers and answers
        // with a clear error if it cannot be honoured.
        ...(task.model && { model: task.model }),
      });
      if (!outcome.ok) {
        // 409 = session/run already active (the guard fired). Surface as a task error
        // (recorded in lastResult) rather than silently skipping.
        throw new Error(`${engine} dispatch rejected (${outcome.status}): ${outcome.error}`);
      }
      const key = outcome.runKey;
      // The run is detached from this request; wait for it to finish (registry → not running).
      const deadline = Date.now() + 30 * 60 * 1000;
      while (isRunActive(key) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
      }
      // Map the run's TERMINAL state to a result instead of always reporting success — the
      // poll above only knows "not running", which conflates idle/error/timeout. The run
      // lingers in the registry for a grace window after markRunIdle, so the status read
      // right after the loop is reliable.
      if (isRunActive(key)) {
        // Deadline hit while still running: abort the detached run instead of leaving a
        // zombie that keeps writing the jsonl and tripping the next round's 409 guard.
        requestStop(key);
        throw new Error(`${engine} run timed out after 30m (session ${task.sessionId})`);
      }
      const snap = getRunSnapshot(key);
      if (!snap || snap.status === 'error') {
        // null = the run isn't in the registry: never started (see runKey check) or evicted
        // before we read it (impossible inside the 60s grace, since the poll exits within
        // 500ms of markRunIdle). Treat as failure — fail closed, not a silent success.
        throw new Error(`${engine} run failed (session ${task.sessionId})`);
      }
      // Fresh session: the engine revealed a new id mid-run (rekeyRun). Read it from the
      // run (key is the provisional runId, still a valid alias) and write it back so the
      // task resumes the new session next time instead of failing on the gone one. Mutates
      // task in place — fireTask/fireTaskManual persist it in their saveToDisk that follows.
      if (startFresh) {
        const newSessionId = getRunSessionId(key);
        if (newSessionId && newSessionId !== task.sessionId) {
          console.warn(`[ScheduledTask] task ${task.id}: rebound session ${task.sessionId} → ${newSessionId}`);
          task.sessionId = newSessionId;
        }
      }
      logActivity('scheduled_task_run', {
        taskId: task.id,
        phase: 'finished',
        sessionId: task.sessionId,
        engine,
        status: snap.status,
      });
      return true as const;
    },
    // 'claude' is the provider label for error classification: naby's dev engine
    // is the Claude Agent SDK, and a naby turn on an API provider still reports
    // through the same AgentError channel. The engine name is in the message.
    catch: (cause) =>
      new AgentError({ provider: 'claude' as AgentProvider, kind: 'unknown', cause }),
  });

/**
 * THE ONE ENGINE A SCHEDULED TASK MAY RUN (harness-standalone §2.4).
 *
 * A scheduled task is a turn nobody is watching. Running it on a vendor cockpit
 * engine (claude / claude2 / codex / kimi / deepseek / ollama) meant a background
 * prompt executed through a path that inherits the vendor's MCP config and
 * settings, writes the vendor's transcripts, and never touches naby's store — the
 * least supervised turn in the product taking the least owned route through it.
 * Pinning to naby puts unattended turns through exactly the same engine, gate,
 * policy and ledger as an interactive one.
 */
const SCHEDULED_ENGINE = 'naby';

/**
 * Is the resume target still there?
 *
 * naby sessions live in `app.db`, not in a provider's jsonl tree — so this asks
 * the STORE. (It used to stat `~/.claude/projects/<encoded-cwd>/<id>.jsonl`,
 * which for a naby session is a file that never existed: every scheduled run
 * would have "recovered" by starting a fresh session and rebinding the task,
 * quietly losing the thread it was supposed to continue.)
 *
 * Failure to read is treated as PRESENT: the caller's fallback is to start a
 * fresh session, and abandoning a live thread because one store read threw is
 * the more destructive of the two mistakes. The engine's own resume will fail
 * loudly if the session is genuinely gone.
 */
function resumeTargetExists(task: ScheduledTask): boolean {
  try {
    return getStore().getSession(task.sessionId) !== undefined;
  } catch (e) {
    console.warn(`[ScheduledTask] could not read session ${task.sessionId}:`, e);
    return true;
  }
}

/**
 * Engine dispatcher. Every task runs on the naby engine — including the ones
 * persisted before the engine picker was removed, whose `engine` field still
 * says 'claude' (or nothing at all).
 *
 * A task that NAMES a vendor engine is REFUSED rather than silently upgraded:
 * the user asked for a specific backend, and answering with a different one
 * without saying so is how a scheduled prompt ends up somewhere nobody expects.
 * The refusal is recorded as the task's error, which is visible in the panel.
 * (An ABSENT engine field is not a request — those pre-date persistence — and a
 * legacy 'claude'/'claude2' value is what every task written by the old picker
 * carries, so both run on naby.)
 */
const LEGACY_ENGINE_VALUES = ['claude', 'claude2'];

export const sendChatMessageEff = (task: ScheduledTask, run?: ScheduledRunInfo): Effect.Effect<boolean, never> =>
  Effect.gen(function* () {
    const requested = task.engine;

    if (
      requested !== undefined &&
      requested !== SCHEDULED_ENGINE &&
      !LEGACY_ENGINE_VALUES.includes(requested)
    ) {
      return yield* Effect.fail(
        new AgentError({
          provider: 'claude',
          kind: 'unsupported-engine',
          cause: new Error(
            `scheduled tasks run on the '${SCHEDULED_ENGINE}' engine only; task ${task.id} asks for '${requested}'`,
          ),
        }),
      );
    }

    const engine = SCHEDULED_ENGINE;

    // Resume target gone (cleared history, session-id rotation, retention
    // pruning) → don't fail; start a FRESH session running the same message and
    // write the new session id back to the task (see dispatchEngineMessageEff).
    const startFresh = !resumeTargetExists(task);
    if (startFresh) {
      console.warn(
        `[ScheduledTask] resume session ${task.sessionId} not in the store for task ${task.id}; starting a fresh session`,
      );
    }

    return yield* dispatchEngineMessageEff(task, engine, startFresh, run);
  }).pipe(
    Effect.catchAll((err) =>
      Effect.gen(function* () {
        console.error(`[ScheduledTask] Failed to send message for task ${task.id}:`, err);
        // Even on failure, mark the task unread
        yield* Effect.tryPromise(() =>
          updateGlobalState(task.cwd, task.sessionId, 'unread'),
        ).pipe(Effect.orElse(() => Effect.void));
        return false as const;
      })
    ),
  );

/**
 * Promise<boolean> entry point that delegates to the Effect version internally.
 * fireTask / fireTaskManual continue to use Promise/async so the manager's
 * scheduling logic stays unchanged.
 */
async function sendChatMessage(task: ScheduledTask, run?: ScheduledRunInfo): Promise<boolean> {
  return AppRuntime.runPromise(sendChatMessageEff(task, run));
}

// ============================================
// ScheduledTaskManager Singleton
// ============================================

type TaskFiredCallback = (task: ScheduledTask) => void;

/** The store calls the scheduler makes (runtime Store, specs/scheduled-tasks.md §2.1). */
type TaskStore = {
  listScheduledTasks(): { id: string; data: string; runOn: string | null; createdAt: number }[];
  getScheduledTask(id: string): { id: string; data: string; runOn: string | null; createdAt: number } | undefined;
  putScheduledTask(row: { id: string; data: string; runOn?: string | null; createdAt?: number }): unknown;
  deleteScheduledTask(id: string): boolean;
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
};

export type ScheduledTaskManagerDeps = {
  store: () => TaskStore;
  now: () => number;
  /** Any network up? Local look only (§2.4). */
  online: () => boolean;
  send: (task: ScheduledTask, run: ScheduledRunInfo) => Promise<boolean>;
  /** The pre-v27 task file, imported once (§2.1). */
  legacyFile: string;
  nextCron: (expr: string, after: Date) => number;
};

/** Where this device's local id lives (§2.5). Never synced: not on any allowlist. */
export const DEVICE_LOCAL_ID_SETTING = 'device.localId';

/** This device's local id, made on first use (§2.5). */
export function localDeviceId(store: Pick<TaskStore, 'getSetting' | 'setSetting'>): string {
  const have = store.getSetting(DEVICE_LOCAL_ID_SETTING)?.trim();
  if (have) return have;
  const id = randomUUID();
  store.setSetting(DEVICE_LOCAL_ID_SETTING, id);
  return id;
}

function taskFromRow(row: { id: string; data: string; runOn: string | null }): ScheduledTask | undefined {
  try {
    const t = JSON.parse(row.data) as ScheduledTask;
    if (!t || typeof t !== 'object') return undefined;
    return { ...t, id: row.id, runOn: row.runOn };
  } catch {
    return undefined;
  }
}

/**
 * THE SCHEDULER (specs/scheduled-tasks.md §2).
 *
 * `app.db` is the only copy. Every call reads the rows it needs and writes the
 * one it changed — there is no in-memory list to drift, so the two module
 * instances this file is loaded as (server.mjs's and the API routes' bundle)
 * cannot disagree. What IS in memory is what must not be shared through the
 * database: the tick timer and the set of runs in flight.
 *
 * ONE TICK, NOT A TIMER PER TASK (scheduledTaskRules.ts explains why).
 */
export class ScheduledTaskManager {
  /** Tasks inside a run — the guard against a second concurrent run of one task. */
  private firing = new Set<string>();
  private inflight = new Map<string, Promise<void>>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private imported = false;
  private onTaskFired: TaskFiredCallback | null = null;
  /** Tasks already logged as waiting for the network, so the log says it once. */
  private offlineLogged = new Set<string>();

  constructor(private readonly deps: ScheduledTaskManagerDeps) {}

  /** Start the tick (server process only) and run one at once. Idempotent. */
  async init(): Promise<void> {
    this.importLegacy();
    if (!this.ticker) {
      this.ticker = setInterval(() => void this.tick(), TICK_MS);
      // Never the reason the process stays alive.
      (this.ticker as { unref?: () => void }).unref?.();
      console.log(`[ScheduledTaskManager] ${this.rows().length} scheduled task(s); checking every ${TICK_MS / 1000}s`);
    }
    await this.tick();
  }

  /** Kept for callers that only need the data: imports, arms nothing. */
  async ensureInit(): Promise<void> {
    this.importLegacy();
  }

  /** Stop the tick. Tests; the app never stops it. */
  stop(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /** Resolves when every run started so far has finished. Tests. */
  async idle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight.values()]);
  }

  setOnTaskFired(cb: TaskFiredCallback): void {
    this.onTaskFired = cb;
  }

  // ---- storage ----

  /** The pre-v27 JSON file, moved into app.db once (§2.1). */
  private importLegacy(): void {
    if (this.imported) return;
    this.imported = true;
    const file = this.deps.legacyFile;
    try {
      if (!existsSync(file)) return;
      const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (!Array.isArray(raw)) throw new Error('not a task list');
      const store = this.deps.store();
      let moved = 0;
      for (const t of raw as ScheduledTask[]) {
        if (!t || typeof t.id !== 'string' || store.getScheduledTask(t.id)) continue;
        const { runOn: _ignored, ...rest } = t;
        store.putScheduledTask({
          id: t.id,
          data: JSON.stringify(rest),
          runOn: null,
          ...(typeof t.createdAt === 'number' ? { createdAt: t.createdAt } : {}),
        });
        moved += 1;
      }
      renameSync(file, `${file}.imported`);
      console.log(`[ScheduledTaskManager] imported ${moved} task(s) from ${file}`);
    } catch (e) {
      // The file stays where it is; the next start tries again (§2.1).
      console.warn('[ScheduledTaskManager] could not import the task file; leaving it for the next start:', e);
    }
  }

  private rows(): ScheduledTask[] {
    this.importLegacy();
    const out: ScheduledTask[] = [];
    for (const row of this.deps.store().listScheduledTasks()) {
      const t = taskFromRow(row);
      if (t) out.push(t);
    }
    return out;
  }

  private read(id: string): ScheduledTask | undefined {
    const row = this.deps.store().getScheduledTask(id);
    return row ? taskFromRow(row) : undefined;
  }

  private write(task: ScheduledTask): ScheduledTask {
    const { runOn, ...rest } = task;
    this.deps.store().putScheduledTask({ id: task.id, data: JSON.stringify(rest), runOn: runOn ?? null });
    return task;
  }

  private patch(id: string, fields: Partial<ScheduledTask>): ScheduledTask | null {
    const cur = this.read(id);
    if (!cur) return null;
    return this.write({ ...cur, ...fields, id });
  }

  /** This device's local id (§2.5). */
  deviceId(): string {
    return localDeviceId(this.deps.store());
  }

  /** Does this device run `task`? (§2.5) */
  runsHere(task: Pick<ScheduledTask, 'runOn'>): boolean {
    return !task.runOn || task.runOn === this.deviceId();
  }

  // ---- reads ----

  async getTasks(): Promise<ScheduledTask[]> {
    const tasks = this.rows();
    tasks.sort((a, b) => (a.sortIndex ?? a.createdAt) - (b.sortIndex ?? b.createdAt));
    return tasks;
  }

  async getTask(id: string): Promise<ScheduledTask | undefined> {
    this.importLegacy();
    return this.read(id);
  }

  async getUnreadCount(): Promise<number> {
    return this.rows().filter((t) => t.unread).length;
  }

  // ---- writes ----

  /** Add a task. It runs on this device unless it names another (§2.5). */
  async addTask(task: ScheduledTask): Promise<ScheduledTask> {
    this.importLegacy();
    return this.write({ ...task, runOn: task.runOn ?? this.deviceId() });
  }

  async updateTask(id: string, fields: Partial<ScheduledTask>): Promise<ScheduledTask | null> {
    this.importLegacy();
    return this.patch(id, fields);
  }

  async deleteTask(id: string): Promise<boolean> {
    this.importLegacy();
    return this.deps.store().deleteScheduledTask(id);
  }

  async pauseTask(id: string): Promise<ScheduledTask | null> {
    return this.updateTask(id, { paused: true });
  }

  /** Resume. A time already past moves to the next occurrence (a one-off: a minute from now). */
  async resumeTask(id: string): Promise<ScheduledTask | null> {
    const task = await this.getTask(id);
    if (!task) return null;
    const now = this.deps.now();
    let nextFireTime = task.nextFireTime;
    if (nextFireTime <= now) nextFireTime = nextAfter(task, now, this.deps.nextCron) ?? now + 60_000;
    // A resumed task (incl. one the circuit breaker paused) gets a fresh set of attempts.
    return this.updateTask(id, { paused: false, nextFireTime, consecutiveFailures: 0 });
  }

  /** End a task because its stop condition holds (§2.7). */
  async completeTask(id: string): Promise<ScheduledTask | null> {
    return this.updateTask(id, { completed: true });
  }

  async markRead(id: string): Promise<void> {
    await this.updateTask(id, { unread: false });
  }

  async markReadBySessionId(sessionId: string): Promise<void> {
    for (const t of this.rows()) if (t.sessionId === sessionId && t.unread) this.patch(t.id, { unread: false });
  }

  async markAllRead(): Promise<void> {
    for (const t of this.rows()) if (t.unread) this.patch(t.id, { unread: false });
  }

  async reorderTasks(orderedIds: string[]): Promise<void> {
    orderedIds.forEach((id, i) => this.patch(id, { sortIndex: i }));
  }

  /**
   * REBIND every task bound to `fromSessionId` onto `toSessionId`
   * (session-context-management §2.2): "continue in a new tab" retires the old
   * session in everything but name, and a task left on it keeps firing into a
   * conversation nobody reads. Returns how many tasks moved.
   */
  async rebindSession(fromSessionId: string, toSessionId: string): Promise<number> {
    if (!fromSessionId || !toSessionId || fromSessionId === toSessionId) return 0;
    let moved = 0;
    for (const t of this.rows()) {
      if (t.sessionId !== fromSessionId) continue;
      this.patch(t.id, { sessionId: toSessionId });
      moved += 1;
    }
    if (moved > 0) console.log(`[ScheduledTask] rebound ${moved} task(s) from session ${fromSessionId} to ${toSessionId}`);
    return moved;
  }

  // ---- running ----

  /**
   * One look at the wall clock (§2.2). Starts every due run without waiting for
   * it; returns the ids it started.
   */
  async tick(): Promise<string[]> {
    const now = this.deps.now();
    let tasks: ScheduledTask[];
    try {
      tasks = this.rows();
    } catch (e) {
      console.error('[ScheduledTaskManager] could not read tasks:', e);
      return [];
    }
    const started: string[] = [];
    let online: boolean | undefined;
    for (const task of tasks) {
      if (this.firing.has(task.id) || !this.runsHere(task)) continue;
      const d = decideDue(task, now, this.deps.nextCron);
      if (d.kind === 'wait') continue;
      if (d.kind === 'outside-hours') {
        this.patch(task.id, { nextFireTime: d.next });
        continue;
      }
      if (d.kind === 'skip') {
        this.skip(task, d);
        continue;
      }
      online ??= this.deps.online();
      if (!online) {
        // §2.4: wait for the network; not a failure. The run stays due, so the
        // tick after the network returns decides it again (late by then).
        if (!this.offlineLogged.has(task.id)) {
          this.offlineLogged.add(task.id);
          console.log(`[ScheduledTask] ${task.id} is due but no network is up; waiting`);
          logActivity('scheduled_task_run', { taskId: task.id, phase: 'offline', sessionId: task.sessionId });
        }
        continue;
      }
      this.offlineLogged.delete(task.id);
      started.push(task.id);
      this.start(task, d, false);
    }
    return started;
  }

  private skip(task: ScheduledTask, d: Extract<DueDecision, { kind: 'skip' }>): void {
    const fields: Partial<ScheduledTask> =
      d.next === null
        ? { completed: true, lastResult: 'skipped', lastMissedAt: d.dueAt, unread: true }
        : { nextFireTime: d.next, lastMissedAt: d.dueAt };
    const updated = this.patch(task.id, fields);
    console.log(`[ScheduledTask] ${task.id}: skipped the run due ${new Date(d.dueAt).toISOString()} (${d.reason})`);
    logActivity('scheduled_task_run', { taskId: task.id, phase: 'missed', sessionId: task.sessionId, dueAt: d.dueAt, reason: d.reason });
    if (updated && d.next === null) this.onTaskFired?.(updated);
  }

  private start(task: ScheduledTask, d: { dueAt: number; lateBy: number }, manual: boolean): void {
    this.firing.add(task.id);
    const p = this.fire(task, d, manual)
      .catch((err) => console.error(`[ScheduledTask] run of ${task.id} failed:`, err))
      .finally(() => {
        this.firing.delete(task.id);
        this.inflight.delete(task.id);
      });
    this.inflight.set(task.id, p);
  }

  private async fire(task: ScheduledTask, d: { dueAt: number; lateBy: number }, manual: boolean): Promise<void> {
    const startedAt = this.deps.now();
    // Advance BEFORE the run (a run takes minutes): a tick or an edit meanwhile
    // sees the next occurrence, not this one. A manual run leaves the schedule alone.
    if (!manual && task.type !== 'once') {
      const next = nextAfter(task, startedAt, this.deps.nextCron);
      if (next !== null) this.patch(task.id, { nextFireTime: next });
    }
    console.log(`[ScheduledTask] ${manual ? 'manual run of' : 'firing'} ${task.id}${d.lateBy ? ` (${Math.round(d.lateBy / 60_000)} min late)` : ''}`);

    const sent = { ...task };
    const success = await this.deps.send(sent, {
      taskId: task.id,
      dueAt: d.dueAt,
      lateBy: d.lateBy,
      ...(task.until ? { until: task.until } : {}),
    });

    // Read again: the user may have edited it, and naby_schedule_done may have
    // completed it, while the run was going.
    const cur = this.read(task.id);
    if (!cur) return;
    const failures = success ? 0 : (cur.consecutiveFailures ?? 0) + 1;
    const fields: Partial<ScheduledTask> = {
      lastFiredAt: this.deps.now(),
      lastResult: success ? 'success' : 'error',
      consecutiveFailures: failures,
      unread: true,
      ...(sent.sessionId !== task.sessionId ? { sessionId: sent.sessionId } : {}),
    };
    if (!manual) {
      fields.lastLateBy = d.lateBy > 0 ? d.lateBy : undefined;
      if (cur.type === 'once') fields.completed = true;
      else if (!success && failures >= MAX_CONSECUTIVE_FAILURES) {
        // Circuit breaker — only the scheduled path trips it.
        fields.paused = true;
        console.warn(`[ScheduledTask] auto-paused task ${task.id} after ${failures} consecutive failures`);
      }
    }
    const updated = this.patch(task.id, fields);
    if (updated) this.onTaskFired?.(updated);
  }

  /**
   * Run a task now (the "run now" button). Skips paused / active-hours checks
   * and leaves the schedule as it is. Not a task another device runs (§2.5).
   */
  async triggerTask(id: string): Promise<void> {
    const task = await this.getTask(id);
    if (!task) return;
    if (!this.runsHere(task)) {
      console.warn(`[ScheduledTask] ${id} runs on another device; not running it here`);
      return;
    }
    if (this.firing.has(id)) {
      console.warn(`[ScheduledTask] Skipping manual trigger of ${id}: still in flight`);
      return;
    }
    this.start(task, { dueAt: this.deps.now(), lateBy: 0 }, true);
  }
}

// Global singleton — pinned to globalThis so that the Next.js custom-server
// topology cannot duplicate it. server.mjs imports this file via the Node ESM
// loader (`@cockpit/feature-agent/server/scheduledTasks` through tsx in dev, or
// `./dist/scheduledTasks.mjs` in prod), while API routes import it as
// `@cockpit/feature-agent/server/scheduledTasks` through the
// webpack/turbopack bundle inside `.next/server`. Those two loaders do not
// share a module cache, so a plain `export const x = new X()` would run twice
// in one process — each instance would set its own setTimeout per task and the
// scheduled prompt would be double-dispatched, tripping Anthropic's burst rate
// limit. Following the same pattern as PgPoolManager / RedisManager / etc.
const g = globalThis as unknown as { __scheduledTaskManager?: ScheduledTaskManager };
export const scheduledTaskManager =
  g.__scheduledTaskManager ??
  (g.__scheduledTaskManager = new ScheduledTaskManager({
    store: () => getStore(),
    now: () => Date.now(),
    online: () => hasNetwork(networkInterfaces()),
    send: sendChatMessage,
    legacyFile: SCHEDULED_TASKS_FILE,
    nextCron: getNextCronTime,
  }));
