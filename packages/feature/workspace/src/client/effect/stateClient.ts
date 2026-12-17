/**
 * Client-side state IO — Effect wrappers
 *
 * Wraps the 4 fetch call sites inside useTabState, routing failures uniformly into AppError.
 * Same pattern as projectClient.ts, but covers the project-state / global-state /
 * scheduled-tasks endpoints.
 *
 * Business-path invocation:
 *   BrowserRuntime.runFork(updateSessionStatusEff(cwd, sessionId, status))
 *
 * Failure semantics: preserves the original silent fallback (`.catch(() => {})`);
 * on the Effect side, `Effect.either` downgrades errors to logs rather than surfacing them to the UI.
 */
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"
import { SCREEN_HEADER, getScreenKey } from "@cockpit/shared-utils"

// The project-state endpoint keeps the active session PER SCREEN
// (device-handoff R4), so both its read and its save say which screen this is.
// Built per call, not at import, so a server render never mints a key.
const screenHeader = (): Record<string, string> => ({ [SCREEN_HEADER]: getScreenKey() })

// ─────────────────────────────────────────────────────────
// project-state
// ─────────────────────────────────────────────────────────

export interface LoadedProjectState {
  sessions: string[]
  activeSessionId?: string
  // Per-engine maps (engines / ollamaModels / deepseekModels) were removed with
  // the engine picker — Naby is single-engine. The route may still echo empty
  // ones for legacy wire compatibility; they are simply ignored.
  planModes?: Record<string, boolean>
}

export const loadProjectState = (
  cwd: string
): Effect.Effect<LoadedProjectState | null, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(
        `/api/project-state?cwd=${encodeURIComponent(cwd)}`,
        { headers: screenHeader() }
      )
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return (await res.json()) as LoadedProjectState
    },
    catch: (cause) =>
      new AppError({ message: "loadProjectState failed", cause }),
  })

export interface ProjectStateSave {
  cwd: string
  sessions: string[]
  activeSessionId?: string
  planModes?: Record<string, boolean>
  /** sessions explicitly closed in THIS tab — the server removes them from the shared
   *  union (the only removal path; plain saves never shrink the set). */
  closedSessionIds?: string[]
  /** The user deleted these (not a tab close): removed even on a synced device. */
  explicitDelete?: boolean
}

export const saveProjectState = (
  data: ProjectStateSave
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/project-state", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...screenHeader() },
        body: JSON.stringify(data),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "saveProjectState failed", cause }),
  })

/**
 * Close (= delete) sessions that belong to NO project.
 *
 * The same endpoint and the same removal channel as `saveProjectState`'s
 * `closedSessionIds` — the server runs the one deletion loop for both — but a
 * distinct request shape, because "delete these ids" is a different sentence
 * from "here is my project's session list". Legacy sessions arrive with
 * `cwd === ''`; they are listed in the recent views on purpose and used to be
 * undeletable, since the only removal request had to name a project.
 *
 * `scope` is what makes the two shapes distinguishable in the right direction: a
 * project save never sets it, so a save whose cwd went missing still fails
 * loudly instead of quietly becoming a projectless request that links nothing.
 */
export const closeProjectlessSessions = (
  sessionIds: readonly string[]
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/project-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only ever an explicit delete (the recent-list ×), never a tab close.
        body: JSON.stringify({ scope: "projectless", closedSessionIds: sessionIds, explicitDelete: true }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "closeProjectlessSessions failed", cause }),
  })

/**
 * Delete a project's whole session-state file. Called when a project is removed
 * from recents so its sessions do not linger as ghosts. Idempotent server-side
 * (rm --force), so a missing file is still a success.
 */
export const deleteProjectState = (
  cwd: string
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(
        `/api/project-state?cwd=${encodeURIComponent(cwd)}`,
        { method: "DELETE" }
      )
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "deleteProjectState failed", cause }),
  })

// ─────────────────────────────────────────────────────────
// global-state (POST update session status)
// ─────────────────────────────────────────────────────────

export const updateSessionStatus = (
  cwd: string,
  sessionId: string,
  status: string
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/global-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, sessionId, status }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "updateSessionStatus failed", cause }),
  })

/**
 * Rename a session — the user's own title, which then STICKS.
 *
 * Titles are normally derived from the conversation and re-derived as it grows.
 * Writing `session.customTitle.<id>` overrides that for good; sending an EMPTY
 * string clears the override and hands the session back to the automatic title,
 * which is the only way back.
 *
 * `status` is deliberately not sent: this must not disturb the unread badge.
 */
export const renameSession = (
  sessionId: string,
  title: string,
  cwd = ""
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/global-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, sessionId, title }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) => new AppError({ message: "renameSession failed", cause }),
  })

// ─────────────────────────────────────────────────────────
// scheduled-tasks (PATCH mark read by session)
// ─────────────────────────────────────────────────────────

export const markScheduledTasksReadBySession = (
  sessionId: string
): Effect.Effect<void, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/scheduled-tasks", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "markReadBySessionId",
          fields: { sessionId },
        }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
    },
    catch: (cause) =>
      new AppError({ message: "markScheduledTasksReadBySession failed", cause }),
  })
