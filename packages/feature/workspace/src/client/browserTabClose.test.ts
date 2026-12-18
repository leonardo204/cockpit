import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Effect } from 'effect';
import { resetScreenKeyCache, SCREEN_HEADER } from '@cockpit/shared-utils';
import { loadProjectState, saveProjectState } from './effect/stateClient';

/**
 * device-handoff DH-1/DH-2 client half.
 *
 * Closing a tab and /clear on a browser screen must not remove the session
 * (R6, R8). In the app window a tab close DELETES it through the explicit
 * delete (user decision 2026-12-18), and /clear queues it as before (R7),
 * where a synced device keeps it. There is no render
 * harness for hooks here (node environment), so the rule is asserted on the
 * source, next to the one predicate it uses.
 */

const src = readFileSync(join(__dirname, 'useTabState.ts'), 'utf8');

describe('tab close on a browser screen', () => {
  it('closeTab deletes the session — the explicit delete — only in the desktop app', () => {
    const closer = /const closeTab = useCallback[\s\S]*?\n  \}, \[/.exec(src)?.[0] ?? '';
    expect(closer).toMatch(/if \(closingSessionId && isDesktopApp\(\)\) \{\s*BrowserRuntime\.runFork\(\s*deleteSession\(closing\?\.cwd \?\? initialCwd \?\? '', closingSessionId\)/);
    expect(closer).not.toContain('pendingClosedRef.current.add(');
  });

  it('clearTab keeps the old session on a browser screen', () => {
    expect(src).toContain('if (isDesktopApp()) pendingClosedRef.current.add(out.closedSessionId);');
  });

  it('there is no other enqueue', () => {
    const adds = src.match(/pendingClosedRef\.current\.add\(/g) ?? [];
    expect(adds).toHaveLength(1);
  });

  it('uses the shared predicate rather than a local probe of window.naby', () => {
    expect(src).toContain("import { isDesktopApp } from '@cockpit/shared-utils';");
    expect(src).not.toMatch(/window\.naby/);
  });
});

describe('project-state requests carry the screen key (R2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetScreenKeyCache();
  });

  const capture = () => {
    const calls: Array<RequestInit | undefined> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls.push(init);
        return new Response(JSON.stringify({ sessions: [] }));
      }),
    );
    return calls;
  };
  const header = (init?: RequestInit) => (init?.headers as Record<string, string> | undefined)?.[SCREEN_HEADER];

  it('a browser sends its stored browser key on read and save', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
    });
    const calls = capture();
    await Effect.runPromise(loadProjectState('/p'));
    await Effect.runPromise(saveProjectState({ cwd: '/p', sessions: [] }));
    expect(header(calls[0])).toMatch(/^browser:[0-9a-f]{24}$/);
    expect(header(calls[1])).toBe(header(calls[0]));
  });

  it('the desktop app sends `app`', async () => {
    vi.stubGlobal('window', { naby: {} });
    const calls = capture();
    await Effect.runPromise(loadProjectState('/p'));
    expect(header(calls[0])).toBe('app');
  });
});
