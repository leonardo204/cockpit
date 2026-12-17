/**
 * /api/sync — device sync sign-in and device registration (plan-naby 2.2).
 *
 * ONE POST, `{ action, ... }`. Only `status` answers any screen, and then
 * without the recovery code. Everything else — signing in, setting up, typing
 * a code, approving, revoking, signing out — answers only the desktop window:
 * the main process stamps `x-naby-principal: window` on its own requests and
 * strips the header from everyone else's, so a remote screen (Tailscale) or a
 * browser can never register or approve a device (plan-naby 2.2).
 *
 * No token, key or device secret is ever in a response.
 */
import { Effect } from "effect"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { principalOf } from "../../../../../dist/naby-runtime.mjs"
import { getStore } from "@cockpit/feature-agent/server/engines/naby"
import { statSync } from "node:fs"
import { isAbsolute } from "node:path"
import {
  commonIdOfPlaceholder,
  syncLinkFolder,
  syncApproveCheck,
  syncDeleteAccount,
  syncMirrorRegistration,
  SYNC_PREVIEW_SETTING,
  syncProjects,
  syncSetProject,
  syncStorage,
  syncApproveStart,
  syncCheckPairing,
  syncConfirmRecovery,
  syncDevices,
  syncEnterCode,
  syncErrorCode,
  syncLogin,
  syncRecover,
  syncRequestDevice,
  syncRevoke,
  syncSetupFirst,
  syncSignOut,
  syncStatus,
} from "@cockpit/feature-agent/server/lib/syncService"
import {
  refreshSyncIndicator,
  SYNC_AUTO_SETTING,
  syncAutoOn,
  syncIndicator,
  syncNowFromUser,
  wakeSync,
} from "@cockpit/feature-agent/server/lib/syncScheduler"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Body = {
  action?: string
  code?: string
  deviceId?: string
  cwd?: string
  folder?: string
  on?: boolean
  commonId?: string
  enabled?: boolean
  deleteServerData?: boolean
}

const str = (v: unknown): string => (typeof v === "string" ? v : "")

async function run(body: Body, forWindow: boolean): Promise<Record<string, unknown>> {
  const store = getStore()
  if (body.action === "status") return { status: await syncStatus(store, forWindow), indicator: syncIndicator(), auto: syncAutoOn(store) }
  // A screen saying "the network is back" or "I opened a conversation": any
  // screen may ask for a pass; it changes nothing by itself.
  if (body.action === "wake") {
    wakeSync()
    return {}
  }
  if (!forWindow) return { error: "desktop-only" }
  switch (body.action) {
    case "login":
      await syncLogin()
      break
    case "setupFirst":
      await syncSetupFirst()
      break
    case "confirmRecovery":
      await syncConfirmRecovery()
      // The first upload starts now (plan-naby 2.2), not at the next poll.
      wakeSync()
      break
    case "requestDevice":
      await syncRequestDevice()
      break
    case "enterCode":
      await syncEnterCode(str(body.code))
      break
    case "checkPairing": {
      const approved = await syncCheckPairing()
      if (approved) wakeSync()
      return { approved, status: await syncStatus(store, true) }
    }
    case "recover":
      await syncRecover(str(body.code))
      wakeSync()
      break
    case "devices":
      return { devices: await syncDevices() }
    case "approveStart":
      return { approval: await syncApproveStart(str(body.deviceId)) }
    case "approveCheck":
      return { result: await syncApproveCheck(str(body.deviceId)) }
    case "revoke":
      await syncRevoke(str(body.deviceId))
      break
    case "signOut":
      await syncSignOut()
      break
    case "runNow":
      return { run: (await syncNowFromUser(store)) ?? null, status: await syncStatus(store, true) }
    case "setPreview":
      // Settings > About > Experimental: shows Account and sync until release
      // (plan-naby 2.5). Off hides the section; nothing is deleted.
      store.setSetting(SYNC_PREVIEW_SETTING, body.on === true ? "on" : "off")
      return { status: await syncStatus(store, true) }
    case "setAuto":
      store.setSetting(SYNC_AUTO_SETTING, body.on === false ? "off" : "on")
      if (body.on !== false) wakeSync()
      await refreshSyncIndicator(store)
      return { auto: syncAutoOn(store), indicator: syncIndicator() }
    case "projects":
      return { projects: await syncProjects(store) }
    case "setProject":
      syncSetProject(store, str(body.commonId), body.enabled === true, body.deleteServerData === true)
      wakeSync()
      return { projects: await syncProjects(store) }
    case "storage":
      return { storage: await syncStorage() }
    case "deleteAccount":
      await syncDeleteAccount(store)
      await refreshSyncIndicator(store)
      break
    case "linkFolder": {
      const commonId = commonIdOfPlaceholder(str(body.cwd))
      const folder = str(body.folder)
      if (!commonId) return { error: "not-a-synced-project" }
      let isDir = false
      try {
        isDir = isAbsolute(folder) && statSync(folder).isDirectory()
      } catch {
        isDir = false
      }
      if (!isDir) return { error: "not-a-folder" }
      try {
        syncLinkFolder(store, commonId, folder)
      } catch (e) {
        const m = e instanceof Error ? e.message : ""
        return { error: m.includes("already a project") ? "folder-in-use" : m.includes("already has a folder") ? "already-linked" : "failed" }
      }
      return { cwd: folder }
    }
    default:
      return { error: "unknown action" }
  }
  return { status: await syncStatus(store, true) }
}

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as Body
    const forWindow = principalOf(req.headers) === "window"
    const out = yield* Effect.promise(() =>
      run(body ?? {}, forWindow)
        .then(async (r) => {
          if (body?.action !== "status" && body?.action !== "wake") {
            await syncMirrorRegistration(getStore()).catch(() => undefined)
            await refreshSyncIndicator(getStore()).catch(() => undefined)
          }
          return r
        })
        .catch((e: unknown) => {
        console.warn(`[sync] ${str(body?.action)} failed: ${syncErrorCode(e)}`)
        return { error: syncErrorCode(e) }
      })
    )
    return ok(out)
  })
)
