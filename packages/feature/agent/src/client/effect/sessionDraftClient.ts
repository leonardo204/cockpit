/**
 * Composer drafts on the server (device-handoff R11–R17) — Effect wrappers for
 * the `session.draft.*` actions of `/api/naby`.
 *
 * Kept in its own file rather than agentClient.ts so the composer's draft IO has
 * one obvious home. `keepalive` lets a save started from `pagehide` outlive the
 * page (R12).
 */
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"

/** A draft as the server answers with it (no session id: the caller knows it). */
export type ServerDraft = {
  text: string
  files: string[]
  updatedAt: number
  screen: string
}

type DraftReply = { ok?: boolean; draft?: ServerDraft | null; error?: string }

const postDraftAction = (
  body: Record<string, unknown>,
  opts?: { keepalive?: boolean }
): Effect.Effect<ServerDraft | null, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/naby", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(opts?.keepalive ? { keepalive: true } : {}),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as DraftReply
      return readDraft(json.draft)
    },
    catch: (cause) =>
      new AppError({ message: `POST /api/naby ${String(body.action)} failed`, cause }),
  })

/** Accept only a well-formed draft; anything else reads as "no draft". */
export function readDraft(raw: unknown): ServerDraft | null {
  if (!raw || typeof raw !== "object") return null
  const d = raw as Record<string, unknown>
  if (typeof d.text !== "string") return null
  const files = Array.isArray(d.files) ? d.files.filter((f): f is string => typeof f === "string") : []
  return {
    text: d.text,
    files,
    updatedAt: typeof d.updatedAt === "number" ? d.updatedAt : 0,
    screen: typeof d.screen === "string" ? d.screen : "app",
  }
}

export const loadSessionDraft = (sessionId: string): Effect.Effect<ServerDraft | null, AppError> =>
  postDraftAction({ action: "session.draft.get", sessionId })

export const saveSessionDraft = (
  sessionId: string,
  draft: { text: string; files: readonly string[] },
  screen: string,
  opts?: { keepalive?: boolean }
): Effect.Effect<ServerDraft | null, AppError> =>
  postDraftAction(
    { action: "session.draft.set", sessionId, text: draft.text, files: [...draft.files], screen },
    opts
  )

export const clearSessionDraft = (
  sessionId: string,
  screen: string
): Effect.Effect<void, AppError> =>
  postDraftAction({ action: "session.draft.clear", sessionId, screen }).pipe(Effect.asVoid)
