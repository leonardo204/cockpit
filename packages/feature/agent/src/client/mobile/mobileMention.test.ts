import { describe, it, expect } from 'vitest'
import { insertMention, mentionRows } from './mobileMention'
import type { ParticipantInfo } from '../participants'

/** `@` on the phone (specs/mobile-ui.md §7 C1). */
const p = (id: string, name: string, displayName = name): ParticipantInfo => ({
  id, name, displayName, description: '', avatar: { kind: 'emoji', value: '🤖' }, color: '#888',
})
const reviewer = p('a1', 'reviewer', '리뷰어')
const writer = p('a2', 'writer')
const qa = p('a3', 'qa')

describe('mentionRows', () => {
  it('lists in-session participants first, then registered ones', () => {
    const r = mentionRows('hi @', 4, [writer], [reviewer, writer, qa])!
    expect(r.rows.map((x) => [x.participant.name, x.inSession])).toEqual([
      ['writer', true], ['reviewer', false], ['qa', false],
    ])
    expect(r.start).toBe(3)
  })

  it('filters by handle or display name, and closes after a space', () => {
    expect(mentionRows('@리뷰', 3, [], [reviewer, qa])!.rows.map((x) => x.participant.id)).toEqual(['a1'])
    expect(mentionRows('@qa ', 4, [], [qa])).toBeNull()
    expect(mentionRows('mail@x', 6, [], [qa])).toBeNull()
  })
})

describe('insertMention', () => {
  it('replaces only the typed span', () => {
    expect(insertMention('ask @rev please', { start: 4, end: 8 }, 'reviewer')).toEqual({
      text: 'ask @reviewer  please', caret: 14,
    })
  })
})
