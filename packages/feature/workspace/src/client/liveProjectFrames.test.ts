import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { busyCwdsFrom, droppedFrames, MAX_LIVE_PROJECT_FRAMES, nextLiveFrames } from './liveProjectFrames';

const set = (...xs: string[]) => new Set(xs);
const all = set('/a', '/b', '/c', '/d', '/e', '/f', '/g');

describe('nextLiveFrames', () => {
  it('puts the shown project first and keeps the rest in recency order', () => {
    expect(nextLiveFrames(['/a', '/b', '/c'], '/c', all, set(), 5)).toEqual(['/c', '/a', '/b']);
  });

  it('adds a newly shown project', () => {
    expect(nextLiveFrames([], '/a', all, set(), 5)).toEqual(['/a']);
    expect(nextLiveFrames(['/a'], '/b', all, set(), 5)).toEqual(['/b', '/a']);
  });

  it('unmounts the least recently shown beyond the cap', () => {
    const next = nextLiveFrames(['/a', '/b', '/c'], '/d', all, set(), 3);
    expect(next).toEqual(['/d', '/a', '/b']);
    expect(droppedFrames(['/a', '/b', '/c'], next)).toEqual(['/c']);
  });

  it('never unmounts a project with a run in progress', () => {
    expect(nextLiveFrames(['/a', '/b', '/c'], '/d', all, set('/c'), 3)).toEqual(['/d', '/a', '/b', '/c']);
  });

  it('lets a project go once its run has ended', () => {
    const held = nextLiveFrames(['/a', '/b', '/c'], '/d', all, set('/c'), 3);
    expect(nextLiveFrames(held, '/d', all, set(), 3)).toEqual(['/d', '/a', '/b']);
  });

  it('drops projects no longer in the list', () => {
    expect(nextLiveFrames(['/a', '/b', '/x'], '/a', all, set(), 5)).toEqual(['/a', '/b']);
  });

  it('keeps the shown project even with a cap below one', () => {
    expect(nextLiveFrames(['/a', '/b'], '/b', all, set(), 0)).toEqual(['/b']);
  });

  it('keeps the set when nothing is shown (home screen)', () => {
    const live = ['/a', '/b'];
    expect(nextLiveFrames(live, undefined, all, set())).toBe(live);
  });

  it('returns the same array when nothing changed, so React can skip a render', () => {
    const live = ['/a', '/b'];
    expect(nextLiveFrames(live, '/a', all, set())).toBe(live);
  });

  it('caps at five by default', () => {
    expect(MAX_LIVE_PROJECT_FRAMES).toBe(5);
    let live: readonly string[] = [];
    for (const cwd of ['/a', '/b', '/c', '/d', '/e', '/f', '/g']) live = nextLiveFrames(live, cwd, all, set());
    expect(live).toEqual(['/g', '/f', '/e', '/d', '/c']);
  });
});

describe('busyCwdsFrom', () => {
  it('collects the folders of loading sessions', () => {
    const msg = {
      type: 'global-state',
      data: { sessions: [
        { sessionId: '1', cwd: '/a', status: 'loading' },
        { sessionId: '2', cwd: '/b', status: 'idle' },
        { sessionId: '3', cwd: '/a', status: 'loading' },
        { sessionId: '4', status: 'loading' },
      ] },
    };
    expect(busyCwdsFrom(msg)).toEqual(set('/a'));
  });

  it('ignores other messages', () => {
    expect(busyCwdsFrom({ type: 'projects-changed' })).toBeUndefined();
    expect(busyCwdsFrom(null)).toBeUndefined();
  });
});

describe('Workspace wiring', () => {
  const src = readFileSync(join(__dirname, 'Workspace.tsx'), 'utf8');

  it('mounts iframes from the bounded live set, not an ever-growing one', () => {
    expect(src).toContain('nextLiveFrames(');
    expect(src).not.toContain('loadedCwds');
  });

  it('freezes the session a dropped project was on, so it comes back there', () => {
    expect(src).toMatch(/droppedFrames\([\s\S]{0,400}initialSessionIdsRef\.current\.set/);
  });
});
