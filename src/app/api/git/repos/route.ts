/**
 * /api/git/repos — the git repositories inside a project folder, for the git
 * panel's repository picker.
 *
 * A project folder can hold several repositories (a workspace of clones, or
 * independent repos checked out under a parent repo). git stops at each one, so
 * the panel asks this route which exist and lets the reader pick; every other
 * git route then runs with the picked folder as its `cwd`.
 *
 * READ-ONLY and bounded: a directory walk with the watcher's skip list, a depth
 * and a count limit (lib/gitRepoScan.ts). No path from the client reaches git.
 */
import { execFile } from "child_process"
import { isAbsolute } from "path"
import { promisify } from "util"
import { Effect } from "effect"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { findNestedReposCached } from "../../../../lib/gitRepoScan"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const run = promisify(execFile)

export const GET = handler((req) =>
  Effect.gen(function* () {
    const cwd = (new URL(req.url).searchParams.get("cwd") ?? "").trim()
    if (!cwd || !isAbsolute(cwd)) {
      return ok({ ok: false as const, reason: "invalid-cwd" as const })
    }
    // Is the project folder itself inside a repository? (It may be the root of
    // one, or a folder within one — either way the panel's default view works.)
    const root = yield* Effect.promise(() =>
      run("git", ["-C", cwd, "--no-optional-locks", "rev-parse", "--show-toplevel"], {
        timeout: 5000,
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      }).then(
        () => true,
        () => false,
      ),
    )
    const scan = yield* Effect.promise(() => findNestedReposCached(cwd))
    return ok({ ok: true as const, rootIsRepo: root, repos: scan.repos, truncated: scan.truncated })
  }),
)
