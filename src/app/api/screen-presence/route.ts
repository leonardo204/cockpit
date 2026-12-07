/**
 * /api/screen-presence — the referee for "which screen shows the run-finished
 * notification" (specs/browser-access.md R18–R20).
 *
 *   POST {screenId, kind, active, permission?}  a screen reports its state
 *   GET  ?screenId=&kind=                       should THIS screen notify?
 *
 * Every screen asks the same question against the same registry, so the desktop
 * window and any number of browsers agree on exactly one notifier without
 * talking to each other. The rule itself is pure (shared-utils/screenPresence).
 *
 * The registry is pinned to `globalThis`: Next may load this route in more than
 * one module realm, and two registries would each pick their own notifier.
 * In memory only — presence means nothing after a restart.
 */
import {
  parseScreenReport,
  recordScreenReport,
  shouldScreenNotify,
  type ScreenEntry,
} from "@cockpit/shared-utils"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const KEY = Symbol.for("naby.screenPresence")
type Holder = { [KEY]?: Map<string, ScreenEntry> }

function registry(): Map<string, ScreenEntry> {
  const g = globalThis as Holder
  return (g[KEY] ??= new Map())
}

export async function POST(req: Request): Promise<Response> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false }, { status: 400 })
  }
  const report = parseScreenReport(body)
  if (!report) return Response.json({ ok: false }, { status: 400 })
  ;(globalThis as Holder)[KEY] = recordScreenReport(registry(), report, Date.now())
  return Response.json({ ok: true })
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const screenId = url.searchParams.get("screenId") ?? ""
  const kind = url.searchParams.get("kind")
  if (!screenId || (kind !== "app" && kind !== "browser")) {
    return Response.json({ notify: false }, { status: 400 })
  }
  return Response.json({ notify: shouldScreenNotify(registry(), { screenId, kind }, Date.now()) })
}
