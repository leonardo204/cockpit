/**
 * /api/jobs — what background work naby has going, and how it ended.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS ROUTE HAD TO EXIST BEFORE ANY INDICATOR COULD
 *
 * Until now the UI's only knowledge of a running job came from the turn's event
 * stream — lifecycle edges that are transport, never persisted, and that stop
 * arriving the moment the turn ends. So a job that outlived its turn was
 * invisible everywhere at once: no spinner in the transcript, no dot on the tab,
 * nothing in the sidebar. The registry that knew the truth (`listRunningJobs`)
 * had, verifiably, zero callers in the whole shell.
 *
 * A job's life is not a property of a conversation turn, so its state cannot
 * live in one. This route reads the registry and the records directory — the
 * only two places that outlive a turn — and answers the same way whether the
 * asking tab is the one that started the work, a different tab, or a fresh
 * window after a restart.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * READ-ONLY, AND NOT A POLLER'S SERVER
 *
 * Nothing here starts, stops or touches a job; `killJob` is deliberately not
 * exposed. The caller is a UI that redraws when something already woke it, not a
 * loop asking "is it done yet" — the repo bans standing pollers and this route
 * does not become one just by being cheap to call.
 */
import { Effect } from "effect"
import { handler, ok } from "@cockpit/effect-runtime/server"
import {
  getJob,
  isChildSession,
  listJobRecords,
  listRunningJobs,
  readJobOutput,
} from "../../../../../dist/naby-runtime.mjs"
import {
  activityFromTranscript,
  backgroundTaskDetail,
  listBackgroundTaskRows,
} from "@cockpit/feature-agent/server/lib/backgroundTask"
import { getStore } from "@cockpit/feature-agent/server/engines/naby"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * How many finished jobs come back with the running ones.
 *
 * The running set is the answer to "is anything happening"; the recent set is
 * the answer to "what just happened", which is what a person opening the panel
 * after lunch actually wants. Bounded because a long-lived home accumulates
 * records and nobody scrolls a job list.
 */
const RECENT_LIMIT = 30

/** Characters of a shell job's output the detail view shows (its tail). */
const DETAIL_OUTPUT_CHARS = 6000

export const GET = handler((req) =>
  Effect.gen(function* () {
    // DETAIL: `?id=` answers "what is it doing" for one row the reader opened —
    // a naby task's activity lines, or a shell job's latest output.
    const params = new URL(req.url).searchParams
    const id = params.get("id")
    if (id) {
      const detail = yield* Effect.sync(() => {
        const task = backgroundTaskDetail(id)
        if (task) return { kind: "task" as const, task }
        // A naby task this process no longer holds (restart, or long ended):
        // its own session is the record. `session` comes from the start call's
        // result; only a child session is read this way.
        const child = params.get("session")
        if (id.startsWith("task-") && child) {
          const ref = getStore().getSession(child)
          if (!ref || !isChildSession(ref)) return undefined
          return {
            kind: "transcript" as const,
            activity: activityFromTranscript(getStore().getMessages(child)),
          }
        }
        const job = getJob(id) ?? listJobRecords(RECENT_LIMIT).find((j) => j.id === id)
        if (!job) return undefined
        const out = readJobOutput(id, DETAIL_OUTPUT_CHARS)
        return { kind: "job" as const, job, output: out?.text ?? "", skippedBytes: out?.skippedBytes ?? 0 }
      })
      return ok({ ok: true as const, detail: detail ?? null })
    }

    const result = yield* Effect.sync(() => {
      // THE REGISTRY FIRST, because it is the only source that can say
      // `running` truthfully — a record on disk saying `running` may belong to a
      // child this process never knew (see `markLostJobs`).
      const live = listRunningJobs()
      const liveIds = new Set(live.map((j) => j.id))
      // `listJobRecords` already folds the registry over the records, so a job
      // that IS live comes back live; filtering by id here only avoids listing
      // it twice.
      const recent = listJobRecords(RECENT_LIMIT).filter((j) => !liveIds.has(j.id))
      // Naby's own background tasks (naby_start_task) are background work too:
      // a 2026-12-16 field report had one running for minutes while this list
      // said "no background jobs in this project".
      const tasks = listBackgroundTaskRows()
      return { running: [...tasks.running, ...live], recent: [...tasks.recent, ...recent] }
    })

    return ok({
      ok: true as const,
      ...result,
      // Reported rather than derived on the client so every reader agrees on
      // the number the indicator shows.
      runningCount: result.running.length,
    })
  }),
)
