// packages/feature/agent/src/server/lib/backgroundJobReport.ts
//
// NABY SPEAKS FIRST WHEN A BACKGROUND JOB ENDS.
//
// THE REPORT THIS EXISTS FOR. "배포하고 끝나면 알려줘." naby started the deploy,
// said "완료되면 알려드릴게요", and the turn ended. Then nothing — forever. The
// only path that ever let naby open its mouth after a turn was the scheduled-task
// manager, and the model cannot create a scheduled task.
//
// WHAT THIS IS. The shell half of `src/runtime/jobs.ts`. The runtime owns the
// child process and hears it exit; it cannot dispatch a turn (it has no sessions
// and no orchestrator), so it hands the ending to a `JobSink`. This module IS
// that sink, and what it does with an ending is start one ordinary turn.
//
// NO NEW TURN MACHINERY, for the same reason `fastGrowthKickoff` invented none:
// `dispatchChat(nabySpec, …)` is the entry point the chat route, the scheduler
// and the Telegram bridge all use, so the memory injection, the gate, the
// check-in sink, the unread badge, the push notification and the Telegram final
// report are all this turn's too, for free. A side door would be a report that
// behaved like nothing else in the app.
//
// THE ORDER MATTERS, AND IT IS COPIED DELIBERATELY. `reserveRun(sessionId)` is
// called SYNCHRONOUSLY before the first await (`startFastGrowthKickoff` explains
// why: a client attaching in the gap is told the session is idle, and then sits
// in front of an empty conversation while a turn it was never told about runs).
// Everything after it is fire-and-forget.
//
// THE PROMPT CARRIES NO OUTPUT. A build log is megabytes; pasting it into the
// prompt would blow the window on the one turn that has to read it. The model is
// given the ID and told to fetch what it needs with `naby_read_job_output`,
// which is also what makes the turn's reasoning visible in the transcript.
//
// IT IS NOT A POLLER. The trigger is the child process's own exit — an interrupt
// the OS delivers once. If the session is mid-turn when the job lands,
// `dispatchChat` refuses a second concurrent run (409) and the report waits in
// `owedReports.ts` for that turn to end — an event, not a retry clock. It used
// to retry 5 × 30s and then drop the report, and a long turn outlived that
// (field report 2026-12-23, see `owedReports.ts`).

import {
  READ_JOB_OUTPUT_TOOL_NAME,
  type JobRecord,
} from '../../../../../../../dist/naby-runtime.mjs';
import { reserveRun, releaseRun } from '../sessionRunHub';
import { configureOwedReports, deliverReport, type ReportDispatch } from './owedReports';

/** The `source` stamped on the run, so the activity log can tell a job report
 *  apart from something the user typed. */
export const JOB_REPORT_SOURCE = 'background-job';

/**
 * HOW A TURN TAKES PART IN A ROUND, by where it came from (multi-agent-chat §8.2).
 *
 * A typed message (chat, Telegram) may start a round and its `@names` are
 * mentions. A background-job report in a session that holds a participant is a
 * round too, but naby speaks first (`hostOwns`) and the report's prompt — our
 * own notice — is never read for mentions: only naby's answer can hand work on.
 * Field report 2026-12-23: naby's "@aside …" hand-off in a report turn went
 * nowhere, because report turns were never rounds. Scheduled and kickoff turns
 * stay outside rounds.
 */
export function roundTurnKind(source: string, sessionHasParticipants: boolean): {
  eligible: boolean;
  readMentions: boolean;
  hostOwns: boolean;
} {
  if (source === 'chat' || source === 'telegram') return { eligible: true, readMentions: true, hostOwns: false };
  if (source === JOB_REPORT_SOURCE && sessionHasParticipants) return { eligible: true, readMentions: false, hostOwns: true };
  return { eligible: false, readMentions: false, hostOwns: false };
}

/** Start a turn. Production supplies `dispatchChat(nabySpec, …)`; a test supplies
 *  its own, so no model, key or network is involved. */
export type JobReportDispatch = (input: {
  sessionId: string;
  prompt: string;
  cwd?: string;
}) => Promise<{ ok: boolean; error?: string; status?: number }>;

export interface JobReportDeps {
  dispatch: JobReportDispatch;
  log?: (msg: string) => void;
}

/** Why a report did not go out. For the log and the tests; the user never sees
 *  it (there is nothing to show them — the app is idle). */
export type JobReportOutcome =
  | { started: true; attempts: number }
  | {
      started: false;
      reason: 'no-session' | 'still-running' | 'queued' | 'refused';
      error?: string;
      attempts: number;
    };

// ---------------------------------------------------------------------------
// The prompt (pure)
// ---------------------------------------------------------------------------

/** Wall-clock duration in the shortest honest form. */
function humanDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * THE LANGUAGE OF A REPORT IS THE USER'S, NOT THE NOTICE'S.
 *
 * These notices are English because this server has no locale. They used to
 * trust the persona to mirror the user's language anyway — and it does not:
 * the notice IS the latest user-role message of the turn, so the model mirrors
 * it, and a Korean user got "The background job … finished normally." Saying
 * so outright is the only fix that does not need a locale. One sentence, shared
 * by every notice that wakes naby to report (jobs, review loops), so they cannot
 * drift apart.
 */
export const REPORT_LANGUAGE_LINE =
  'Write your reply in the language the user has been writing in in this conversation, ' +
  'not in the language of this notice.';

/**
 * THE SAME SENTENCE WITH THE LANGUAGE NAMED, put in by the engine when it runs the
 * turn (it can read Settings › Language; the builders above cannot).
 *
 * "The language the user has been writing in" was still not enough: the notice
 * is the latest user-role message, so the model read the notice as the user's
 * writing and answered a Korean user in English. Naming the language leaves the
 * model nothing to infer.
 */
export function namedReportLanguageLine(lang: 'ko' | 'en'): string {
  const name = lang === 'ko' ? 'Korean' : 'English';
  return `Write your reply in ${name}, the language the user set naby to, not in the language of this notice.`;
}

/** Swap the generic line for the named one. A prompt without the line (a notice
 *  built elsewhere) gets the named line appended, so every report turn has one. */
export function withNamedReportLanguage(prompt: string, lang: 'ko' | 'en'): string {
  const named = namedReportLanguageLine(lang);
  return prompt.includes(REPORT_LANGUAGE_LINE) ? prompt.replace(REPORT_LANGUAGE_LINE, named) : `${prompt}\n${named}`;
}

/**
 * What the follow-up turn is asked to do.
 *
 * ENGLISH, like `DEFAULT_KICKOFF_TEXT`, because this server has no locale — and
 * therefore it says which language to answer in (`REPORT_LANGUAGE_LINE`).
 *
 * IT NAMES THE JOB AND NOTHING MORE. No stdout, no tail, no exit banner: the
 * model fetches what it needs, which keeps a 40MB test log out of a context
 * window and puts the fetch in the transcript where the user can see it.
 */
/**
 * HOW THE PROMPT ANNOUNCES ITSELF, as one string both the builder and the
 * transcript reader use.
 *
 * The report is a turn's PROMPT, so it is stored as a `user` message — and the
 * chat drew it as one, in the user's own bubble, as if they had typed it. They
 * had not. Nor had naby: it is an instruction ADDRESSED to naby, which is why
 * showing it as naby's own words would be worse still ("tell the user how it
 * went" reads as naby instructing itself).
 *
 * It is a system notice, and the transcript now renders it as one. Recognising
 * it means matching the text, because the store keeps a message's role and its
 * content and nothing about where it came from. Matching TEXT is only safe while
 * the text is ours, so the sentence lives here, once, and both sides read it
 * from this constant rather than from two copies that could drift.
 */
export const JOB_REPORT_PREFIX = '[system] The background job ';

/** The rest of the opening sentence, so a user who happens to type the prefix is
 *  not mistaken for one of these. The job id sits between the two halves. */
const JOB_REPORT_OPENER = /^\[system\] The background job \S+ you started has ended\b/;

/** Is this stored message a background-job report rather than something a person
 *  typed? Pure, so the transcript mapper can be tested without a job runner. */
export function isJobReportPrompt(text: string): boolean {
  return JOB_REPORT_OPENER.test(text);
}

export function buildJobReportPrompt(job: JobRecord): string {
  const ended = job.endedAt ?? Date.now();
  const outcome =
    job.status === 'succeeded'
      ? 'finished successfully'
      : job.status === 'failed'
        ? `FAILED${job.exitCode !== undefined ? ` (exit ${job.exitCode})` : ''}`
        : job.status === 'killed'
          ? `was stopped${job.signal ? ` (${job.signal})` : ''}`
          : `ended with an unrecorded outcome (${job.status})`;
  return [
    `${JOB_REPORT_PREFIX}${job.id} you started has ended — it ${outcome}.`,
    '',
    `  command: ${job.command}`,
    `  ran for: ${humanDuration(ended - job.startedAt)}`,
    ...(job.truncated ? ['  note: its output was long and the log was truncated.'] : []),
    ...(job.note ? [`  note: ${job.note}`] : []),
    '',
    `Read the end of its output with ${READ_JOB_OUTPUT_TOOL_NAME}("${job.id}") before you say`,
    'anything about it, then tell the user how it went: what you asked it to do, what',
    'actually happened, and — if it failed — what you would do next. Keep it short, and',
    'do not start new work unless they asked for it. The user did not send this message;',
    'they are being told because you promised to report back.',
    REPORT_LANGUAGE_LINE,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// The dispatch
// ---------------------------------------------------------------------------

/**
 * Hand the owed-report queue its dispatch. Idempotent; every path that may
 * report (the job sink, the task runner, boot) calls it first.
 */
export function ensureOwedReports(dispatch?: ReportDispatch, log?: (msg: string) => void): void {
  configureOwedReports({
    dispatch: dispatch ?? (async (input) => (await jobReportDispatch())(input)),
    languageLine: REPORT_LANGUAGE_LINE,
    ...(log ? { log } : {}),
  });
}

/**
 * Report one finished job into its own session — now, or when the turn in the
 * way ends (`owedReports.ts`). Awaitable for the tests; the sink does not await it.
 *
 * IT DOES NOT RELEASE THE RESERVATION on a failure — `makeJobSink` does, on
 * every path, exactly as `startFastGrowthKickoff` owns the release for
 * `kickoffFastGrowthSession`. One owner means the indicator can neither leak nor
 * be cleared twice.
 *
 * NEVER THROWS: every failure path answers with a reason.
 */
export async function reportFinishedJob(
  deps: JobReportDeps,
  job: JobRecord,
): Promise<JobReportOutcome> {
  const log = deps.log ?? ((msg: string) => console.log(msg));
  const sessionId = job.sessionId;

  // A job started outside a conversation (a spike, a future CLI) has nowhere to
  // report to. It still ran and is still readable with naby_check_job.
  if (!sessionId) {
    return { started: false, reason: 'no-session', attempts: 0 };
  }
  // Defensive: the sink is only called on an ending, but a report about a job
  // that is still going would be a turn that states an outcome nobody has.
  if (job.status === 'running') {
    return { started: false, reason: 'still-running', attempts: 0 };
  }

  ensureOwedReports(deps.dispatch, deps.log);
  const result = await deliverReport({
    id: job.id,
    sessionId,
    prompt: buildJobReportPrompt(job),
    ...(job.cwd ? { cwd: job.cwd } : {}),
  });
  if (result === 'started') {
    log(`[jobs] reporting ${job.id} (${job.status}) into session ${sessionId}`);
    return { started: true, attempts: 1 };
  }
  return { started: false, reason: result, attempts: 1 };
}

/**
 * The production dispatch: the ONE orchestrator every other turn goes through.
 *
 * The engine modules are imported HERE, inside the call, exactly as
 * `kickoffDispatch` does it — `/api/naby` is imported by every settings request,
 * and a static import would drag the engine composition root into requests that
 * only ever wanted to read a checkbox.
 */
export async function jobReportDispatch(): Promise<JobReportDispatch> {
  const [{ dispatchChat }, { nabySpec }] = await Promise.all([
    import('../engines/orchestrator'),
    import('../engines/naby'),
  ]);
  return async ({ sessionId, prompt, cwd }) => {
    const outcome = await dispatchChat(nabySpec, {
      source: JOB_REPORT_SOURCE,
      prompt,
      sessionId,
      ...(cwd ? { cwd } : {}),
      engine: 'naby',
    });
    return outcome.ok ? { ok: true } : { ok: false, error: outcome.error, status: outcome.status };
  };
}

/**
 * The sink the engine hands to the runtime's toolset.
 *
 * `onFinished` is SYNCHRONOUS and returns immediately — it is called from a
 * child process's `close` handler, and anything slow there would stall the
 * runtime's own bookkeeping. The reservation is made inside it, before the first
 * await, for the reason in the module header.
 */
export function makeJobSink(opts?: { dispatch?: () => Promise<JobReportDispatch> }): {
  onFinished(job: JobRecord): void;
} {
  return {
    onFinished(job: JobRecord): void {
      if (!job.sessionId) return;
      // Synchronous, before anything async: a client attaching in the gap must be
      // told a turn is coming rather than that the session is idle.
      reserveRun(job.sessionId);
      void (async () => {
        try {
          const dispatch = await (opts?.dispatch ?? jobReportDispatch)();
          const outcome = await reportFinishedJob({ dispatch }, job);
          if (!outcome.started) releaseRun(job.sessionId!);
        } catch (e) {
          releaseRun(job.sessionId!);
          console.warn(
            `[jobs] could not report ${job.id}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      })();
    },
  };
}
