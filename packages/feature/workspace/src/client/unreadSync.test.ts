import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcileUnreadTabs, snapshotStatuses } from './unreadSync';

// device-handoff R21: the tab bar's dot follows the server's read state.

const snap = (rows: Array<[string, string]>) => ({
  type: 'global-state',
  data: { sessions: rows.map(([sessionId, status]) => ({ sessionId, status, cwd: '/p' })) },
});
const tabs = [
  { id: 't1', sessionId: 's1' },
  { id: 't2', sessionId: 's2' },
  { id: 't3' },
];

describe('snapshotStatuses', () => {
  it('reads a global-state snapshot and ignores every other message', () => {
    expect(snapshotStatuses(snap([['s1', 'unread']]))?.get('s1')).toBe('unread');
    expect(snapshotStatuses({ type: 'project-state-changed', cwd: '/p' })).toBeUndefined();
    expect(snapshotStatuses(null)).toBeUndefined();
  });
});

describe('reconcileUnreadTabs', () => {
  it('a session read on another screen loses its dot here', () => {
    const next = reconcileUnreadTabs(new Set(['t1']), tabs, snapshotStatuses(snap([['s1', 'normal']]))!, null);
    expect(next.has('t1')).toBe(false);
  });

  it('a server unread lights the dot, except on the tab being watched', () => {
    const statuses = snapshotStatuses(snap([['s1', 'unread'], ['s2', 'unread']]))!;
    const next = reconcileUnreadTabs(new Set(), tabs, statuses, 't2');
    expect([...next]).toEqual(['t1']);
  });

  it('a session missing from the snapshot is left alone, and no change returns the same set', () => {
    const unread = new Set(['t2']);
    expect(reconcileUnreadTabs(unread, tabs, snapshotStatuses(snap([['s1', 'normal']]))!, null)).toBe(unread);
  });
});

describe('useTabState wiring', () => {
  const src = readFileSync(join(__dirname, 'useTabState.ts'), 'utf8');
  it('reconciles the unread set from the global-state snapshot', () => {
    expect(src).toContain('const statuses = snapshotStatuses(raw);');
    expect(src).toContain('reconcileUnreadTabs(u, tabsRef.current, statuses, watched)');
  });
});
