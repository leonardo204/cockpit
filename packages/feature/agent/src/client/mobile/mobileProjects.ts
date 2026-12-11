/**
 * THE PROJECT LIST FOR "NEW CONVERSATION" ON MOBILE (specs/mobile-ui.md §6).
 *
 * Reads the same `/api/projects` the desktop sidebar reads, and orders it for a
 * phone: the few most recently opened first, then each sidebar group, then the
 * rest. A search box collapses that into one filtered list. Pure, except the
 * fetch.
 */
import { projectNameFromCwd } from '@cockpit/shared-utils'

export type ProjectEntry = { cwd: string; name: string; lastOpenedAt: number }
export type ProjectSection = { key: string; title: string | null; projects: ProjectEntry[] }

type WireProject = { cwd: string; title?: string; lastOpenedAt?: number }
type WireGroup = { id: string; name: string; cwds: ReadonlyArray<string> }
export type ProjectsWire = { projects?: ReadonlyArray<WireProject>; groups?: ReadonlyArray<WireGroup> }

/** How many of the most recent projects lead the list. */
export const RECENT_PROJECTS = 5

function entryOf(p: WireProject): ProjectEntry {
  return { cwd: p.cwd, name: p.title?.trim() || projectNameFromCwd(p.cwd) || p.cwd, lastOpenedAt: p.lastOpenedAt ?? 0 }
}

const byRecent = (a: ProjectEntry, b: ProjectEntry) => b.lastOpenedAt - a.lastOpenedAt || a.name.localeCompare(b.name)

/**
 * Recent first, then groups in sidebar order, then ungrouped. A project in the
 * recent section is not repeated below. Labels are passed in (i18n).
 */
export function projectSections(
  wire: ProjectsWire,
  labels: { recent: string; others: string },
): ProjectSection[] {
  const all = (wire.projects ?? []).filter((p) => p.cwd).map(entryOf)
  const recent = [...all].filter((p) => p.lastOpenedAt > 0).sort(byRecent).slice(0, RECENT_PROJECTS)
  const shown = new Set(recent.map((p) => p.cwd))
  const byCwd = new Map(all.map((p) => [p.cwd, p]))
  const sections: ProjectSection[] = []
  if (recent.length) sections.push({ key: 'recent', title: labels.recent, projects: recent })
  const grouped = new Set<string>()
  for (const g of wire.groups ?? []) {
    const members = g.cwds.map((c) => byCwd.get(c)).filter((p): p is ProjectEntry => !!p)
    members.forEach((p) => grouped.add(p.cwd))
    const rest = members.filter((p) => !shown.has(p.cwd)).sort(byRecent)
    if (rest.length) sections.push({ key: `group:${g.id}`, title: g.name, projects: rest })
  }
  const others = all.filter((p) => !grouped.has(p.cwd) && !shown.has(p.cwd)).sort(byRecent)
  if (others.length) sections.push({ key: 'others', title: sections.length ? labels.others : null, projects: others })
  return sections
}

/** Case-insensitive match on the shown name or the folder path. */
export function searchProjects(wire: ProjectsWire, query: string): ProjectEntry[] {
  const q = query.trim().toLowerCase()
  const all = (wire.projects ?? []).filter((p) => p.cwd).map(entryOf)
  if (!q) return all.sort(byRecent)
  return all.filter((p) => p.name.toLowerCase().includes(q) || p.cwd.toLowerCase().includes(q)).sort(byRecent)
}

export async function fetchProjectsWire(): Promise<ProjectsWire | undefined> {
  try {
    const res = await fetch('/api/projects')
    if (!res.ok) return undefined
    return (await res.json()) as ProjectsWire
  } catch {
    return undefined
  }
}

// ─── Project tree for the mobile home list (specs/mobile-ui.md §5) ──────────
//
// The home list is one tab, Projects: every project, each opening to its
// conversations. Two sources meet here. `/api/projects` names the projects;
// the live `/ws/global-state` feed (top 15 recent sessions) says which
// conversations are running or finished-unread right now and how recently each
// project was touched. Pure, so the ordering and merge rules are testable.

/** What the live feed carries per session (a subset of GlobalSession). */
export type LiveSession = { cwd: string; sessionId: string; lastActive: number; status: string; title?: string; lastUserMessage?: string }

export type ProjectNode = ProjectEntry & {
  /** Newest of lastOpenedAt and any live session's lastActive. */
  lastActive: number
  running: number
  unread: number
}

/** One row of the session list (`/api/sessions/projects/...`, NabySessionInfo). */
export type WireSession = { path: string; title?: string; modifiedAt?: string; lastMessages?: ReadonlyArray<string> }

export type SessionRow = { sessionId: string; title: string; lastActive: number; status: 'loading' | 'unread' | 'idle' }

/**
 * Every project, the most recently active first. A project the live feed has
 * but `/api/projects` does not (opened elsewhere a moment ago) still shows.
 */
export function projectTree(wire: ProjectsWire | undefined, live: ReadonlyArray<LiveSession>): ProjectNode[] {
  const nodes = new Map<string, ProjectNode>()
  for (const p of wire?.projects ?? []) {
    if (!p.cwd) continue
    const e = entryOf(p)
    nodes.set(e.cwd, { ...e, lastActive: e.lastOpenedAt, running: 0, unread: 0 })
  }
  for (const s of live) {
    if (!s.cwd) continue
    let n = nodes.get(s.cwd)
    if (!n) {
      const e = entryOf({ cwd: s.cwd })
      n = { ...e, lastActive: 0, running: 0, unread: 0 }
      nodes.set(s.cwd, n)
    }
    n.lastActive = Math.max(n.lastActive, s.lastActive || 0)
    if (s.status === 'loading') n.running += 1
    else if (s.status === 'unread') n.unread += 1
  }
  return [...nodes.values()].sort((a, b) => b.lastActive - a.lastActive || a.name.localeCompare(b.name))
}

/** The sessions endpoint's path segment for a project (as ProjectSessionsModal). */
export function projectSessionsUrl(cwd: string): string {
  return `/api/sessions/projects/${encodeURIComponent(cwd.replace(/\//g, '-'))}`
}

const idOf = (path: string) => (path.split('/').pop() ?? path).replace(/\.jsonl$/, '')

/**
 * One project's conversations: the fetched list, with live status and time laid
 * over it, plus any live session the fetch has not caught up with yet. Newest
 * first.
 */
export function mergeProjectSessions(
  cwd: string,
  fetched: ReadonlyArray<WireSession>,
  live: ReadonlyArray<LiveSession>,
  untitled: string,
): SessionRow[] {
  const rows = new Map<string, SessionRow>()
  for (const f of fetched) {
    const sessionId = idOf(f.path)
    if (!sessionId) continue
    const t = f.modifiedAt ? Date.parse(f.modifiedAt) : NaN
    rows.set(sessionId, {
      sessionId,
      title: f.title?.trim() || f.lastMessages?.[f.lastMessages.length - 1]?.trim() || untitled,
      lastActive: Number.isFinite(t) ? t : 0,
      status: 'idle',
    })
  }
  for (const s of live) {
    if (s.cwd !== cwd || !s.sessionId) continue
    const status = s.status === 'loading' ? 'loading' : s.status === 'unread' ? 'unread' : 'idle'
    const prev = rows.get(s.sessionId)
    rows.set(s.sessionId, {
      sessionId: s.sessionId,
      title: prev?.title && prev.title !== untitled ? prev.title : s.title?.trim() || s.lastUserMessage?.trim() || prev?.title || untitled,
      lastActive: Math.max(prev?.lastActive ?? 0, s.lastActive || 0),
      status,
    })
  }
  return [...rows.values()].sort((a, b) => b.lastActive - a.lastActive)
}

export async function fetchProjectSessions(cwd: string): Promise<WireSession[] | undefined> {
  try {
    const res = await fetch(projectSessionsUrl(cwd))
    if (!res.ok) return undefined
    const body = (await res.json()) as unknown
    return Array.isArray(body) ? (body as WireSession[]) : undefined
  } catch {
    return undefined
  }
}
