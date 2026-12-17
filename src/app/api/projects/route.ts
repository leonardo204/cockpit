/**
 * /api/projects — list and persist the user's project workspace.
 *
 * RE-BACKED ONTO THE NABY STORE (Phase C, part 1). The project list is now owned
 * by `app.db` (the Naby store), not `~/.cockpit/projects.json`. The WIRE CONTRACT
 * is unchanged — the client still reads/writes `ProjectsData { projects, activeIndex,
 * collapsed }` with `ProjectInfo { cwd, sessionId?, lastOpenedAt?, title? }` — only
 * the backing store moved, so the running UI cannot tell the difference.
 *
 * WHERE EACH FIELD LIVES NOW:
 *   - `projects[]`  → the store's `projects` table (keyed by cwd, MRU order).
 *     `lastOpenedAt` is the project row's `last_opened_at`; the client still
 *     drives it (a save carries the value it wants), so MRU semantics are intact.
 *   - `activeIndex` / `collapsed` → app-wide UI prefs, stored in Naby settings
 *     (`ui.activeIndex`, `ui.collapsed`) rather than smuggled into projects.json.
 *   - `ProjectInfo.title?` is the user's rename (specs/project-groups.md §8),
 *     the row's `title` when it is not just the folder name. Written only by
 *     the one-field `rename` POST; a list save never touches an existing title.
 *   - `ProjectInfo.sessionId?` is a vestigial optional the store does not model;
 *     it is simply not echoed back (its absence is contract-valid) and ignored on
 *     write. The client keeps working because the field was always optional.
 *
 * Implementation contract (see EFFECT.md §3):
 * - No bare try/catch — store failures are wrapped as FSError so `handler` maps
 *   them to 503 exactly as the file-backed version did.
 */
import { Effect } from "effect"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { FSError } from "@cockpit/effect-core"
import type { ProjectsData } from "@cockpit/feature-workspace/server"
import {
  customProjectTitle,
  folderNameOf,
  mergeSavedGroups,
  mergeSavedProjectOrder,
  orderProjects,
  parseStoredGroups,
  parseStoredProjectOrder,
  PROJECT_GROUPS_SETTING_KEY,
  PROJECT_ORDER_SETTING_KEY,
  serializeGroups,
  serializeProjectOrder,
} from "@cockpit/feature-workspace/server"
import { isUnlinkedProjectCwd } from "@cockpit/shared-utils"
import { getStore } from "@cockpit/feature-agent/server/engines/naby"
import { isChatOnlyProject } from "@cockpit/feature-agent/server/lib/chatProjects"
import { announceProjectsChanged } from "@cockpit/feature-agent/server/lib/projectsChanged"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const ACTIVE_INDEX_KEY = "ui.activeIndex"
const COLLAPSED_KEY = "ui.collapsed"
const SIDEBAR_WIDTH_KEY = "ui.sidebarWidth"
const FILES_WIDTH_KEY = "ui.filesWidth"
/** Sidebar project groups, JSON `{ groups: [...] }` (specs/project-groups.md §3). */
const PROJECT_GROUPS_KEY = PROJECT_GROUPS_SETTING_KEY

/** Kept in step with the panels' own MIN/MAX constants. Clamped here too,
 *  because a stored width is read straight into a layout and a bad one from any
 *  source would leave the user unable to see the handle that fixes it. */
const SIDEBAR_MIN_WIDTH = 160
const SIDEBAR_MAX_WIDTH = 480
const FILES_MIN_WIDTH = 200
const FILES_MAX_WIDTH = 640

/** Read a stored px width back, or undefined when unset or unreadable. */
const readWidth = (raw: string | undefined, min: number, max: number): number | undefined => {
  const n = Number.parseInt(raw ?? "", 10)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined
}

// ─────────────────────────────────────────────────────────
// GET — read the project list (from the store)
// ─────────────────────────────────────────────────────────

export const GET = handler(() =>
  Effect.try({
    try: (): ProjectsData => {
      const store = getStore()
      // The order the sidebar last saved (specs/project-groups.md §9): the
      // table's own most-recent-first order drifts as projects are opened and
      // turns run, and naby resolves "3번" against this same stored order.
      const ordered = orderProjects(
        store.listProjects(),
        parseStoredProjectOrder(store.getSetting(PROJECT_ORDER_SETTING_KEY))
      )
      const projects = ordered.map((p) => {
        // Only a real rename goes on the wire: every row created by a list save
        // carries the folder name as its title, and echoing that back would
        // make every project look renamed.
        const title = customProjectTitle(p.cwd, p.title)
        return {
          cwd: p.cwd,
          lastOpenedAt: p.lastOpenedAt,
          ...(title === undefined ? {} : { title }),
          // A project naby keeps the folder for (chat-only, Teams).
          ...(isChatOnlyProject(p.cwd) ? { chatOnly: true } : {}),
          // Synced from another device, no folder here yet (plan-naby 2.3).
          ...(isUnlinkedProjectCwd(p.cwd) ? { unlinked: true } : {}),
        }
      })
      const rawIndex = Number.parseInt(store.getSetting(ACTIVE_INDEX_KEY) ?? "0", 10)
      const activeIndex = Number.isFinite(rawIndex) && rawIndex >= 0 ? rawIndex : 0
      const collapsed = store.getSetting(COLLAPSED_KEY) === "true"
      const sidebarWidth = readWidth(
        store.getSetting(SIDEBAR_WIDTH_KEY),
        SIDEBAR_MIN_WIDTH,
        SIDEBAR_MAX_WIDTH
      )
      const filesWidth = readWidth(
        store.getSetting(FILES_WIDTH_KEY),
        FILES_MIN_WIDTH,
        FILES_MAX_WIDTH
      )
      // Normalized on the way out too: a value written by an older build, or
      // broken by hand, reads as "no groups" instead of failing the boot path.
      const groups = parseStoredGroups(
        store.getSetting(PROJECT_GROUPS_KEY),
        projects.map((p) => p.cwd)
      )
      return {
        projects,
        activeIndex,
        collapsed,
        groups,
        ...(sidebarWidth === undefined ? {} : { sidebarWidth }),
        ...(filesWidth === undefined ? {} : { filesWidth }),
      }
    },
    catch: (cause) => new FSError({ path: "app.db:projects", op: "read", cause }),
  }).pipe(Effect.map((data) => ok(data)))
)

// ─────────────────────────────────────────────────────────
// POST — save the project list (into the store)
// ─────────────────────────────────────────────────────────

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as Partial<ProjectsData>
    let addedProject = false
    yield* Effect.try({
      try: () => {
        const store = getStore()

        // EVERY FIELD IS OPTIONAL, AND ABSENT MEANS "LEAVE IT ALONE".
        //
        // This is a PATCH, not a replace, because a caller that only wants to
        // record a UI preference must not have to send the project list to do
        // it — and the cost of getting that wrong is not a stale flag. An absent
        // `projects` used to read as an empty list, and the reconcile below
        // would then remove every project, CASCADING away each one's sessions
        // and their messages. A save of the sidebar width would have wiped the
        // workspace.
        if (Array.isArray(body?.projects)) {
          const incoming = body.projects
          const incomingCwds = new Set(
            incoming.map((p) => p.cwd).filter((c): c is string => !!c)
          )

          const existingCwds = new Set(store.listProjects().map((p) => p.cwd))

          // A SAVE IS NEVER A DELETE (plan-naby 2.0, 2026-12-17). This used to
          // remove every project the sent list did not name, CASCADING its
          // sessions, messages and memory away. A window holding an older list
          // (opened before the Teams project, a chat project or another window's
          // project appeared) then deleted that project the next time it saved
          // anything as small as an order change. Removing a project is
          // DELETE /api/project-state?cwd=, the user's own action, and only that.
          // Upsert each incoming project. A NEW row gets the folder name as its
          // title; an existing row keeps whatever title it has. This used to
          // write the folder name on every save, which would erase a rename the
          // next time the list was reordered or a project opened
          // (specs/project-groups.md §8.2). A `title` on the incoming entry is
          // ignored either way — renames travel only in `rename`. The client
          // still owns lastOpenedAt, so persist it when present rather than
          // bumping to now — that keeps MRU ordering client-driven as before.
          for (const p of incoming) {
            if (!p.cwd) continue
            store.upsertProject(p.cwd, {
              ...(existingCwds.has(p.cwd) ? {} : { title: folderNameOf(p.cwd) }),
              ...(typeof p.lastOpenedAt === "number"
                ? { lastOpenedAt: p.lastOpenedAt }
                : {}),
            })
          }

          // The order the screen holds, as sent (project-groups §9 R33). The
          // table cannot carry it — its order is the last-opened stamp — and the
          // sidebar numbers naby resolves are counted in THIS order.
          // Projects the sender does not know keep their place after its own.
          store.setSetting(
            PROJECT_ORDER_SETTING_KEY,
            serializeProjectOrder(
              mergeSavedProjectOrder(
                incoming.map((p) => p.cwd).filter((c): c is string => !!c),
                parseStoredProjectOrder(store.getSetting(PROJECT_ORDER_SETTING_KEY)),
                store.listProjects().map((p) => p.cwd)
              )
            )
          )
          if ([...incomingCwds].some((c) => !existingCwds.has(c))) addedProject = true
        }

        // Rename one project. A cwd the store does not know is ignored rather
        // than created — a rename must never add a project. An empty title or
        // the folder name puts the folder name back (R8.3).
        const rename = body?.rename
        if (rename && typeof rename.cwd === "string" && rename.cwd) {
          const known = store.listProjects().some((p) => p.cwd === rename.cwd)
          if (known) {
            const raw = typeof rename.title === "string" ? rename.title : ""
            store.upsertProject(rename.cwd, {
              title: customProjectTitle(rename.cwd, raw) ?? folderNameOf(rename.cwd),
            })
          }
        }

        // Groups. Present → replace, normalized against the project list as it
        // stands after the reconcile above. Absent but the project list changed
        // → prune the stored groups, so a removed project leaves its group in
        // storage as well as on screen. Absent otherwise → untouched.
        const knownCwds = () => store.listProjects().map((p) => p.cwd)
        if (Array.isArray(body?.groups)) {
          // The sender decides for the projects it knows; a project it does not
          // know keeps its group (mergeSavedGroups). Without a project list in
          // the body the sender is taken to know every project, as before.
          const senderCwds = Array.isArray(body?.projects)
            ? body.projects.map((p) => p.cwd).filter((c): c is string => !!c)
            : knownCwds()
          store.setSetting(
            PROJECT_GROUPS_KEY,
            serializeGroups(
              mergeSavedGroups(
                body.groups,
                parseStoredGroups(store.getSetting(PROJECT_GROUPS_KEY), knownCwds()),
                senderCwds,
                knownCwds()
              )
            )
          )
        } else if (Array.isArray(body?.projects)) {
          const raw = store.getSetting(PROJECT_GROUPS_KEY)
          if (raw) {
            const pruned = serializeGroups(parseStoredGroups(raw, knownCwds()))
            if (pruned !== raw) store.setSetting(PROJECT_GROUPS_KEY, pruned)
          }
        }

        // App-wide UI prefs → settings (not projects.json).
        if (typeof body?.activeIndex === "number") {
          store.setSetting(ACTIVE_INDEX_KEY, String(body.activeIndex))
        }
        if (typeof body?.collapsed === "boolean") {
          store.setSetting(COLLAPSED_KEY, String(body.collapsed))
        }
        if (typeof body?.sidebarWidth === "number" && Number.isFinite(body.sidebarWidth)) {
          const clamped = Math.min(
            SIDEBAR_MAX_WIDTH,
            Math.max(SIDEBAR_MIN_WIDTH, Math.round(body.sidebarWidth))
          )
          store.setSetting(SIDEBAR_WIDTH_KEY, String(clamped))
        }
        if (typeof body?.filesWidth === "number" && Number.isFinite(body.filesWidth)) {
          const clamped = Math.min(
            FILES_MAX_WIDTH,
            Math.max(FILES_MIN_WIDTH, Math.round(body.filesWidth))
          )
          store.setSetting(FILES_WIDTH_KEY, String(clamped))
        }
      },
      catch: (cause) => new FSError({ path: "app.db:projects", op: "write", cause }),
    })
    // Other windows read the list again, so none keeps an older one.
    if (addedProject) yield* Effect.sync(() => announceProjectsChanged())
    return ok({ success: true })
  })
)
