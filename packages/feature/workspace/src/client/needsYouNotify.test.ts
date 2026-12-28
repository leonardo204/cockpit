import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NEEDS_YOU_SEEN_MAX, needsYouDecision, needsYouLabel, parseNeedsYou } from './sessionDoneNotify';
import { announceNeedsYou, needsYouMessage } from '../../../agent/src/server/lib/needsYouBroadcast';

describe('needs-you: a paused turn reaches the desktop', () => {
  it('parses only a well-formed needs-you message', () => {
    expect(parseNeedsYou({ type: 'needs-you', id: 'a1', sessionId: 's1', reason: 'checkin' })).toEqual({
      id: 'a1',
      sessionId: 's1',
      reason: 'checkin',
    });
    expect(parseNeedsYou({ type: 'needs-you', id: 'a1', sessionId: 's1' })?.reason).toBe('approval');
    expect(parseNeedsYou({ type: 'global-state', data: {} })).toBeUndefined();
    expect(parseNeedsYou({ type: 'needs-you', id: '', sessionId: 's1' })).toBeUndefined();
    expect(parseNeedsYou({ type: 'needs-you', id: 'a1' })).toBeUndefined();
    expect(parseNeedsYou(null)).toBeUndefined();
  });

  it('notifies once per pause id, and not for the session on screen in a focused app', () => {
    const event = { id: 'a1', sessionId: 's1', reason: 'approval' as const };
    const first = needsYouDecision({ event, seen: [], appFocused: false });
    expect(first.notify).toBe(true);
    expect(needsYouDecision({ event, seen: first.seen, appFocused: false }).notify).toBe(false);
    expect(needsYouDecision({ event, seen: [], appFocused: true, visibleSessionId: 's1' }).notify).toBe(false);
    expect(needsYouDecision({ event, seen: [], appFocused: true, visibleSessionId: 's2' }).notify).toBe(true);
    expect(needsYouDecision({ event, seen: [], appFocused: false, visibleSessionId: 's1' }).notify).toBe(true);
  });

  it('bounds the remembered ids', () => {
    let seen: string[] = [];
    for (let i = 0; i < NEEDS_YOU_SEEN_MAX + 20; i++) {
      seen = needsYouDecision({ event: { id: `p${i}`, sessionId: 's', reason: 'approval' }, seen, appFocused: false }).seen;
    }
    expect(seen.length).toBe(NEEDS_YOU_SEEN_MAX);
  });

  it('labels from the remembered row, never from the message', () => {
    expect(needsYouLabel({ cwd: '/p/x', sessionId: 's1', status: 'loading', title: 'Deploy' })).toBe('Deploy');
    expect(needsYouLabel(undefined)).toBe('');
  });

  it('the server message carries no text, and a send failure never throws', () => {
    expect(Object.keys(needsYouMessage({ id: 'a', sessionId: 's', reason: 'approval' })).sort()).toEqual([
      'id',
      'reason',
      'sessionId',
      'type',
    ]);
    const g = globalThis as unknown as { __cockpitGlobalStateClients?: Set<unknown> };
    const before = g.__cockpitGlobalStateClients;
    const sent: string[] = [];
    g.__cockpitGlobalStateClients = new Set([
      { readyState: 1, send: (d: string) => sent.push(d) },
      { readyState: 3, send: () => sent.push('closed') },
      { readyState: 1, send: () => { throw new Error('dead'); } },
    ]);
    try {
      expect(() => announceNeedsYou({ id: 'a', sessionId: 's', reason: 'checkin' })).not.toThrow();
      expect(sent).toEqual([JSON.stringify({ type: 'needs-you', id: 'a', sessionId: 's', reason: 'checkin' })]);
    } finally {
      g.__cockpitGlobalStateClients = before;
    }
  });

  it('every pause site announces itself', () => {
    const root = join(__dirname, '../../../agent/src/server');
    const naby = readFileSync(join(root, 'engines/naby.ts'), 'utf8');
    expect(naby.match(/announceNeedsYou\(\{ id: approvalId, sessionId, reason: 'approval' \}\)/g)?.length).toBe(2);
    expect(readFileSync(join(root, 'lib/participantDraft.ts'), 'utf8')).toMatch(/announceNeedsYou\(/);
    expect(readFileSync(join(root, 'lib/checkinTurn.ts'), 'utf8')).toMatch(/reason: 'checkin'/);
    const hook = readFileSync(join(__dirname, 'useSessionDoneNotifications.ts'), 'utf8');
    expect(hook).toMatch(/parseNeedsYou\(raw\)/);
    expect(hook).toMatch(/tag: `naby-needs-you:\$\{project\}`/);
  });
});
