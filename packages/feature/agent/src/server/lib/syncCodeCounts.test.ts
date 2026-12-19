import { describe, it, expect } from 'vitest';
import { codeCounts } from './syncScheduler';

/** The sidebar's code half (plan-naby 2.3b): only after a pass that worked. */
describe('codeCounts', () => {
  const base = { at: 1, received: 0, sent: 0, forked: 0, deferred: 0 };
  it('nothing to say: undefined (the line says "finished")', () => {
    expect(codeCounts(undefined)).toBeUndefined();
    expect(codeCounts(base)).toBeUndefined();
    expect(codeCounts({ ...base, code: [{ commonId: 'c', cwd: '/x', dirty: 0, ahead: 0, behind: 0, pulled: 2 }] })).toBeUndefined();
  });
  it('counts each kind', () => {
    expect(
      codeCounts({
        ...base,
        code: [
          { commonId: 'a', cwd: '/a', dirty: 2, ahead: 0, behind: 0 },
          { commonId: 'b', cwd: '/b', dirty: 1, ahead: 0, behind: 3, blocked: 'dirty' },
        ],
        cloneFailed: [{ commonId: 'c', error: 'auth' }],
        cloning: ['d'],
      }),
    ).toEqual({ unsynced: 2, blocked: 1, failed: 1, cloning: 1 });
  });
  it('a failed pass says nothing about code', () => {
    expect(codeCounts({ ...base, error: 'api:network', code: [{ commonId: 'a', cwd: '/a', dirty: 2, ahead: 0, behind: 0 }] })).toBeUndefined();
  });
});
