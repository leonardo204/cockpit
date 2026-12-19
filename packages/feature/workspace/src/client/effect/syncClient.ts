/**
 * Client side of /api/sync (device sync sign-in and registration, plan-naby
 * 2.2). One POST per action; the answer never carries a token or key.
 */
import type { SyncCodeView } from "../syncCodeView"
import { Effect } from "effect"
import { AppError } from "@cockpit/effect-core"

export type SyncPhase =
  | "off"
  | "unavailable"
  | "signed-out"
  | "relogin"
  | "unreachable"
  | "no-account"
  | "recovery-code"
  | "unregistered"
  | "pending"
  | "active"
  | "revoked"

export type SyncStatusView = {
  preview: boolean
  phase: SyncPhase
  reason?: string
  email?: string
  deviceName?: string
  deviceId?: string
  recoveryCode?: string
  awaitingApproval?: boolean
  lastRun?: SyncRunView
}

/** The sidebar status line (syncScheduler.ts SyncIndicator). */
export type SyncIndicatorView =
  | { state: "hidden" }
  | { state: "ok"; at: number }
  | { state: "running"; done?: number; total?: number }
  | { state: "pending"; count: number }
  | { state: "offline" }
  | { state: "relogin" }
  | { state: "approval" }
  | { state: "quota" }
  | { state: "update" }
  | { state: "off"; at?: number }
  | { state: "code"; at: number; unsynced: number; blocked: number; failed: number; cloning: number }

export type SyncProjectView = {
  commonId: string
  title: string
  cwd?: string
  enabled: boolean
  unlinked: boolean
  chatOnly: boolean
  /** The code (plan-naby 2.3b): absent when in step. */
  code?: SyncCodeView
  cloning?: boolean
  cloneError?: string
}

export type SyncDeviceView = {
  id: string
  name: string
  platform: string
  status: "pending" | "active" | "revoked"
  lastSyncAt: string | null
  thisDevice: boolean
  codeEntered: boolean
  approvalCode?: string
  approvalExpiresAt?: number
}

export type SyncAnswer = {
  status?: SyncStatusView
  devices?: SyncDeviceView[]
  approval?: { code: string; expiresAt: number }
  result?: "approved" | "waiting" | "expired"
  approved?: boolean
  error?: string
  /** linkFolder: the project's folder now. */
  cwd?: string
  /** runNow: what the pass did. */
  run?: SyncRunView | null
  indicator?: SyncIndicatorView
  auto?: boolean
  projects?: SyncProjectView[]
  storage?: { usedBytes: number; quotaBytes: number }
}

export type SyncRunView = {
  at: number
  received: number
  sent: number
  forked: number
  deferred: number
  error?: string
  quotaExceeded?: boolean
}

export const syncAction = (body: {
  action: string
  code?: string
  deviceId?: string
  cwd?: string
  folder?: string
  on?: boolean
  commonId?: string
  enabled?: boolean
  deleteServerData?: boolean
}): Effect.Effect<SyncAnswer, AppError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as { data?: SyncAnswer } & SyncAnswer
      return json.data ?? json
    },
    catch: (cause) => new AppError({ message: `sync ${body.action} failed`, cause }),
  })
