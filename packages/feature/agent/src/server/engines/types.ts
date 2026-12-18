// Shared contracts for the engine dispatch subsystem. Pure types — no runtime code,
// so importing them never creates an engines↔engines or api→engines coupling.

export interface ImageData {
  type: 'base64';
  media_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
}

/** Parsed dispatch input — the union of fields the HTTP route and the scheduled-task
 *  manager both supply. The scheduler omits request-only fields and passes no `request`. */
export interface DispatchParams {
  prompt?: unknown;
  sessionId?: string;
  runId?: string;
  images?: ImageData[];
  cwd?: string;
  language?: string;
  engine?: string;
  model?: string;
  // claude-only (other runners ignore)
  permissionMode?: string;
  /**
   * WHAT KICKED THIS TURN OFF — 'chat' (the HTTP route, the default), 'telegram',
   * 'scheduled', 'kickoff'. PURELY DESCRIPTIVE: nothing branches on it, it is
   * stamped on the activity log so a line in the file says who asked. Absent
   * reads as 'chat', which is what an unmarked caller is.
   */
  source?: string;
  /**
   * The scheduled task this turn runs (specs/scheduled-tasks.md §2.3, §2.7):
   * set by the scheduler only. The naby engine tells the model when the run is
   * late and what ends the task, and offers `naby_schedule_done` for it.
   */
  scheduled?: { taskId: string; dueAt: number; lateBy: number; until?: string };
  /**
   * A turn ANOTHER SESSION started (specs/cross-session-messaging §3.3): the
   * request this session received, or the reply / failure coming back. The naby
   * engine stores it on the user row and withholds the send tool (R7); the
   * orchestrator puts it on the live `_human` event so the tab draws the notice
   * pill at once rather than after a reload.
   */
  crossSession?: {
    requestId: string;
    fromSessionId: string;
    fromTitle: string;
    role: 'request' | 'reply' | 'failure';
    /** The other session's project, when it is another one (cross-project-context R10). */
    fromProject?: string;
  };
  /**
   * A DICTATED message (specs/speech-input.md §6): `prompt` is the corrected
   * text, `raw` the recogniser's. Stored on the user row so the transcript can
   * offer "show original" after a reload; put on the live `_human` event as
   * `_speech` so another viewer of the session draws the same notice.
   */
  speech?: { raw: string; status: string };
}

/** Dispatch result. The run is detached (fire-and-forget); on success the caller gets the
 *  registry runKey immediately and observes progress via the run registry — the HTTP route
 *  streams it through /ws/session-stream; the scheduler polls isRunActive/getRunSnapshot. */
export type DispatchOutcome =
  | { ok: true; runKey: string; sessionId: string | null }
  // `code` is stable and machine-readable: the chat client maps it to localized,
  // actionable copy (useChatStream → runErrorCopy) and falls back to `error`
  // for a code it does not know. `cwd_missing` / `session_busy` come from the
  // orchestrator; the rest are an engine preflight's own (e.g. the runtime's
  // `NO_ENGINE_AVAILABLE`).
  | { ok: false; status: number; error: string; code?: string };

/** One event fanned out to the run registry. Must carry a discriminating `type`. */
export type RunEvent = { type: string; [key: string]: unknown };

/** The "world" the orchestrator hands a runner. A runner produces side-effects ONLY through
 *  this — it never touches sessionRunHub / globalState / markRunIdle / the close flag. */
export interface RunCtx {
  readonly prompt: string | undefined;       // slash-expanded, validated non-empty (unless images)
  readonly images: ImageData[] | undefined;
  readonly cwd: string;                       // normalized, may be ''
  readonly sessionId: string | undefined;     // resume target (undefined → new session)
  readonly params: DispatchParams;            // pass-through (model / mode / permissionMode / engine)
  readonly signal: AbortSignal;               // wire this to the engine's own cancellation
  /** Feed one event to the run registry (orchestrator: appendRun(currentKey, event)). */
  emit(event: RunEvent): void;
  /** Engine revealed its real sessionId (system.init / thread.started / fs detect). Idempotent.
   *  Updates the run alias AND the sessionId the orchestrator returns. */
  rekey(realSessionId: string): void;
  /** Current registry key (changes after rekey). Diagnostics only. */
  currentKey(): string;
}

/** A runner implements ONLY the engine-specific middle: the run loop + (optional) title. */
export interface EngineRunner {
  /** The run loop. Throw = failure (orchestrator marks 'error' + emits error). Return = success
   *  (orchestrator does the shared teardown). Never call markRunIdle / startRun itself. */
  run(ctx: RunCtx): Promise<void>;
  /** Teardown title source: SDK engines return getSessionTitle(cwd,sid); spawn engines omit. */
  resolveTitle?(cwd: string, sessionId: string): Promise<string | undefined>;
}

/** Static per-engine wiring consumed by the orchestrator + registry. */
export interface EngineSpec {
  name: string;
  /** True when the engine already records its conversation into the Naby store
   *  itself (the Naby runtime does, as it runs). The orchestrator records every
   *  OTHER engine from its event stream, so that every session lands in the one
   *  store the views read — this flag is what keeps it from writing twice. */
  persistsOwnTranscript?: boolean;
  /** Sync pre-check BEFORE startRun (e.g. deepseek apiKey). ok:false short-circuits with no
   *  registry side-effects. May mutate params (e.g. resolve model). */
  preflight?(params: DispatchParams): Promise<{ ok: true } | { ok: false; status: number; error: string; code?: string }>;
  runner: EngineRunner;
}
