/**
 * gitRepoScan — the git repositories INSIDE a project folder.
 *
 * A project folder is often not one repository: a workspace folder holding
 * several cloned repos, or a repo with independent repos checked out below it
 * (`design/graph-mock/.git`). git itself stops at a nested repository — the
 * parent's `git status` shows it as one untracked directory and its history is
 * invisible — so the git panel and the file tree's colours used to say nothing
 * about any of them (field report 2026-12-16).
 *
 * This finds them, bounded: a breadth-first walk that skips the directories the
 * watcher already skips (node_modules, build output, caches), stops at a depth,
 * and gives up after a number of directories, so a huge tree costs a bounded
 * read rather than a hang. `.git` may be a directory or a FILE (a submodule or a
 * worktree points elsewhere with `gitdir:`), and both count.
 */
import { readdir } from "fs/promises"
import { join } from "path"
import { WATCH_IGNORED_DIRS } from "./fsWatchScope"

export const REPO_SCAN_MAX_DEPTH = 4
export const REPO_SCAN_MAX_DIRS = 4000
export const REPO_SCAN_MAX_REPOS = 40

export interface RepoScanOptions {
  maxDepth?: number
  maxDirs?: number
  maxRepos?: number
}

/** One directory's entries, as the walk needs them. Injectable for tests. */
export type ListDir = (abs: string) => Promise<{ name: string; isDir: boolean }[]>

const listDirFs: ListDir = async (abs) => {
  const entries = await readdir(abs, { withFileTypes: true })
  return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() }))
}

/**
 * Relative paths (forward slashes) of every directory below `root` that holds a
 * `.git` entry. The root itself is NOT included: whether the root is a
 * repository is the caller's own `git rev-parse` question.
 */
export async function findNestedRepos(
  root: string,
  opts: RepoScanOptions = {},
  listDir: ListDir = listDirFs,
): Promise<{ repos: string[]; truncated: boolean }> {
  const maxDepth = opts.maxDepth ?? REPO_SCAN_MAX_DEPTH
  const maxDirs = opts.maxDirs ?? REPO_SCAN_MAX_DIRS
  const maxRepos = opts.maxRepos ?? REPO_SCAN_MAX_REPOS
  const repos: string[] = []
  let visited = 0
  let truncated = false
  let level: string[] = [""]
  for (let depth = 0; depth <= maxDepth && level.length > 0; depth++) {
    const next: string[] = []
    for (const rel of level) {
      if (visited >= maxDirs || repos.length >= maxRepos) {
        truncated = true
        return { repos: repos.sort(), truncated }
      }
      visited++
      let entries: { name: string; isDir: boolean }[]
      try {
        entries = await listDir(rel ? join(root, ...rel.split("/")) : root)
      } catch {
        continue // unreadable folder: skip it, not the whole scan
      }
      if (rel && entries.some((e) => e.name === ".git")) repos.push(rel)
      for (const e of entries) {
        if (!e.isDir || WATCH_IGNORED_DIRS.has(e.name)) continue
        next.push(rel ? `${rel}/${e.name}` : e.name)
      }
    }
    level = next
  }
  return { repos: repos.sort(), truncated }
}

/**
 * Fold nested repositories' status entries into the project's.
 *
 * Each nested entry is re-rooted under its repository's folder, and the parent
 * repository's own entry FOR that folder (git reports a nested repo as one
 * untracked directory, `?? design/graph-mock/`) is dropped: the files inside
 * now speak for it, and the ancestor rule of `buildStatusMap` colours the
 * folder from them.
 */
export function mergeNestedEntries<E extends { path: string }>(
  rootEntries: readonly E[],
  nested: readonly { prefix: string; entries: readonly E[] }[],
): E[] {
  const prefixes = nested.map((n) => n.prefix)
  const out = rootEntries.filter((e) => {
    const p = e.path.replace(/\/+$/, "")
    return !prefixes.includes(p)
  })
  for (const n of nested) {
    for (const e of n.entries) out.push({ ...e, path: `${n.prefix}/${e.path}` })
  }
  return out
}

// The scan is asked on every status refresh, and the watcher can fire those in
// bursts; repositories appear and disappear far more rarely than files change.
// So one answer per folder is reused for a short while.
const SCAN_TTL_MS = 30_000
const scanCache = new Map<string, { at: number; value: Promise<{ repos: string[]; truncated: boolean }> }>()

/** `findNestedRepos`, reused for SCAN_TTL_MS per root. */
export function findNestedReposCached(root: string): Promise<{ repos: string[]; truncated: boolean }> {
  const hit = scanCache.get(root)
  if (hit && Date.now() - hit.at < SCAN_TTL_MS) return hit.value
  const value = findNestedRepos(root).catch(() => ({ repos: [] as string[], truncated: false }))
  scanCache.set(root, { at: Date.now(), value })
  if (scanCache.size > 32) scanCache.delete(scanCache.keys().next().value as string)
  return value
}
