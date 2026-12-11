import { describe, it, expect } from 'vitest'
import { projectSections, searchProjects, RECENT_PROJECTS, type ProjectsWire, projectTree, mergeProjectSessions, projectSessionsUrl } from './mobileProjects'

/** The "new conversation" project list on mobile (specs/mobile-ui.md §6). */

const labels = { recent: 'Recent', others: 'Other projects' }

const wire: ProjectsWire = {
  projects: [
    { cwd: '/w/naby', lastOpenedAt: 100 },
    { cwd: '/w/cic', lastOpenedAt: 90 },
    { cwd: '/w/rms-a', lastOpenedAt: 10, title: 'RMS 관리자' },
    { cwd: '/w/rms-b', lastOpenedAt: 0 },
    { cwd: '/w/old' },
  ],
  groups: [{ id: 'g1', name: 'RMS', cwds: ['/w/rms-a', '/w/rms-b', '/w/missing'] }],
}

describe('projectSections', () => {
  it('recent first, then groups, then the rest — nothing listed twice', () => {
    const s = projectSections(wire, labels)
    expect(s.map((x) => x.title)).toEqual(['Recent', 'RMS', 'Other projects'])
    expect(s[0]!.projects.map((p) => p.name)).toEqual(['naby', 'cic', 'RMS 관리자'])
    // rms-a is in "Recent", so the RMS group only has rms-b left
    expect(s[1]!.projects.map((p) => p.cwd)).toEqual(['/w/rms-b'])
    expect(s[2]!.projects.map((p) => p.cwd)).toEqual(['/w/old'])
    const all = s.flatMap((x) => x.projects.map((p) => p.cwd))
    expect(new Set(all).size).toBe(all.length)
  })

  it('a group appears with its own title when it has projects not shown above', () => {
    const many: ProjectsWire = {
      projects: Array.from({ length: 8 }, (_, i) => ({ cwd: `/w/p${i}`, lastOpenedAt: 100 - i })),
      groups: [{ id: 'g', name: 'Team', cwds: ['/w/p6', '/w/p7'] }],
    }
    const s = projectSections(many, labels)
    expect(s[0]!.projects).toHaveLength(RECENT_PROJECTS)
    expect(s[1]).toMatchObject({ title: 'Team' })
    expect(s[1]!.projects.map((p) => p.cwd)).toEqual(['/w/p6', '/w/p7'])
  })

  it('an install with no recents shows one untitled list', () => {
    const s = projectSections({ projects: [{ cwd: '/w/a' }, { cwd: '/w/b' }] }, labels)
    expect(s).toHaveLength(1)
    expect(s[0]!.title).toBeNull()
  })
})

describe('searchProjects', () => {
  it('matches the shown name or the path, case-insensitively', () => {
    expect(searchProjects(wire, 'rms').map((p) => p.cwd)).toEqual(['/w/rms-a', '/w/rms-b'])
    expect(searchProjects(wire, '관리자').map((p) => p.cwd)).toEqual(['/w/rms-a'])
    expect(searchProjects(wire, '').length).toBe(5)
  })
})

describe('projectTree', () => {
  const live = [
    { cwd: '/w/b', sessionId: 's1', lastActive: 500, status: 'loading' },
    { cwd: '/w/b', sessionId: 's2', lastActive: 400, status: 'unread' },
    { cwd: '/w/new', sessionId: 's3', lastActive: 300, status: 'idle' },
  ]
  it('orders projects by their newest activity and counts live states', () => {
    const t = projectTree({ projects: [{ cwd: '/w/a', lastOpenedAt: 450 }, { cwd: '/w/b', lastOpenedAt: 10 }] }, live)
    expect(t.map((p) => p.cwd)).toEqual(['/w/b', '/w/a', '/w/new'])
    expect(t[0]).toMatchObject({ lastActive: 500, running: 1, unread: 1 })
  })
  it('shows a project only the live feed knows', () => {
    expect(projectTree(undefined, live).map((p) => p.cwd)).toContain('/w/new')
  })
})

describe('mergeProjectSessions', () => {
  const fetched = [
    { path: 'old', title: 'Old chat', modifiedAt: new Date(100).toISOString() },
    { path: 'run', title: '', modifiedAt: new Date(200).toISOString(), lastMessages: ['hello'] },
  ]
  it('lays live status over the fetched list and adds sessions it missed', () => {
    const rows = mergeProjectSessions('/w/b', fetched, [
      { cwd: '/w/b', sessionId: 'run', lastActive: 900, status: 'loading' },
      { cwd: '/w/b', sessionId: 'fresh', lastActive: 950, status: 'unread', title: 'Brand new' },
      { cwd: '/w/other', sessionId: 'x', lastActive: 999, status: 'loading' },
    ], 'Untitled')
    expect(rows.map((r) => r.sessionId)).toEqual(['fresh', 'run', 'old'])
    expect(rows[1]).toMatchObject({ title: 'hello', status: 'loading', lastActive: 900 })
    expect(rows[2]).toMatchObject({ title: 'Old chat', status: 'idle' })
  })
  it('encodes the project path the way the sessions endpoint resolves it', () => {
    expect(projectSessionsUrl('/Users/me/work/a b')).toBe('/api/sessions/projects/-Users-me-work-a%20b')
  })
})
