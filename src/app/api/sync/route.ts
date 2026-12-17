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
import {
  syncApproveCheck,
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

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Body = { action?: string; code?: string; deviceId?: string }

const str = (v: unknown): string => (typeof v === "string" ? v : "")

async function run(body: Body, forWindow: boolean): Promise<Record<string, unknown>> {
  const store = getStore()
  if (body.action === "status") return { status: await syncStatus(store, forWindow) }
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
      break
    case "requestDevice":
      await syncRequestDevice()
      break
    case "enterCode":
      await syncEnterCode(str(body.code))
      break
    case "checkPairing":
      return { approved: await syncCheckPairing(), status: await syncStatus(store, true) }
    case "recover":
      await syncRecover(str(body.code))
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
      run(body ?? {}, forWindow).catch((e: unknown) => {
        console.warn(`[sync] ${str(body?.action)} failed: ${syncErrorCode(e)}`)
        return { error: syncErrorCode(e) }
      })
    )
    return ok(out)
  })
)
