import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeSavedGroups, mergeSavedProjectOrder } from '@cockpit/shared-utils';
import { activeIndexAfter, reconcileProjectList } from './projectListReconcile';

/**
 * plan-naby 2.0 (2026-12-17): a window's save is never a delete, and a window
 * that hears the list changed merges it rather than replacing what it holds.
 */

describe('mergeSavedProjectOrder', () => {
  it('puts the sender first and keeps what it did not know, in stored order', () => {
    expect(mergeSavedProjectOrder(['/b', '/a'], ['/a', '/x', '/b', '/y'], ['/a', '/b', '/x', '/y', '/z'])).toEqual([
      '/b', '/a', '/x', '/y', '/z',
    ]);
  });
  it('drops what the store no longer has', () => {
    expect(mergeSavedProjectOrder(['/a', '/gone'], ['/gone', '/b'], ['/a', '/b'])).toEqual(['/a', '/b']);
  });
});

describe('mergeSavedGroups', () => {
  const stored = [
    { id: 'g1', name: 'Work', collapsed: false, cwds: ['/a', '/x'] },
    { id: 'g2', name: 'Elsewhere', collapsed: true, cwds: ['/y'] },
  ];
  it('the sender decides for what it knows; unknown projects keep their group', () => {
    const out = mergeSavedGroups([{ id: 'g1', name: 'Work', cwds: [] }], stored, ['/a', '/b'], ['/a', '/b', '/x', '/y']);
    expect(out).toEqual([
      { id: 'g1', name: 'Work', collapsed: false, cwds: ['/x'] },
      { id: 'g2', name: 'Elsewhere', collapsed: true, cwds: ['/y'] },
    ]);
  });
  it('a sender that knows every project is followed exactly', () => {
    expect(mergeSavedGroups([], stored, ['/a', '/x', '/y'], ['/a', '/x', '/y'])).toEqual([]);
  });
});

describe('reconcileProjectList', () => {
  it('keeps held order and fields, adds new ones, drops removed ones', () => {
    const held = [{ cwd: '/a', local: 1 }, { cwd: '/b', local: 2 }];
    const server = [{ cwd: '/c' }, { cwd: '/a' }];
    expect(reconcileProjectList(held as { cwd: string }[], server)).toEqual([{ cwd: '/a', local: 1 }, { cwd: '/c' }]);
  });
  it('the active project stays active by folder', () => {
    expect(activeIndexAfter([{ cwd: '/c' }, { cwd: '/a' }], '/a', 0)).toBe(1);
    expect(activeIndexAfter([{ cwd: '/c' }], '/gone', 3)).toBe(0);
    expect(activeIndexAfter([], undefined, 2)).toBe(0);
  });
});

describe('Workspace wiring', () => {
  const src = readFileSync(join(__dirname, 'Workspace.tsx'), 'utf8');
  it('reads the list again on a projects-changed push', () => {
    expect(src).toContain("type === 'projects-changed'");
    expect(src).toContain('reconcileProjectList(held, data.projects || [])');
  });
  it('a failed removal puts the project back and says so', () => {
    expect(src).toContain('deleteProjectState(removed.cwd).pipe(Effect.either)');
    expect(src).toContain('setProjects(before)');
    expect(src).toContain("workspace.removeProjectFailed");
  });
});
