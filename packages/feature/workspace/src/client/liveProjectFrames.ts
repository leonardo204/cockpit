// packages/feature/workspace/src/client/liveProjectFrames.ts
//
// WHICH PROJECT IFRAMES STAY MOUNTED (1.59.8).
//
// Every project is its own iframe, and every iframe is a whole React app: its
// own copy of the bundle, its own sockets and timers, and every message of every
// open tab in its DOM. They used to be an ever-growing set — once opened, a
// project's iframe lived until the window closed. Measured on 1.59.7, one more
// mounted project cost about 16MB of JS heap and 26MB of renderer footprint
// before it held any long chat, and the user's real database showed 19 projects
// touched in a single day: the 1.3GB renderer of a long-running window.
//
// So only the most recently shown few stay mounted. A project falling off the
// end is unmounted; showing it again loads it afresh on the session it was on
// (Workspace freezes that session into the iframe URL). Nothing is lost by
// that: messages and drafts live on the server (device-handoff R11–R17 syncs the
// composer draft), and an iframe that was never mounted already took the very
// same path.
//
// A project with a run in progress is NEVER unmounted, whatever its age: its
// iframe is what posts the in-app "finished" toast, and a live stream is not
// something to cut over memory. It becomes evictable once the run ends.

export const MAX_LIVE_PROJECT_FRAMES = 5;

/**
 * The next mounted set, most recently shown first.
 *
 * `live` is the current set in that order, `active` the project on screen now,
 * `known` every project still in the list (a removed project drops out), and
 * `busy` the projects with a run in progress. Returns `live` itself when nothing
 * changed, so a caller can skip a re-render by identity.
 */
export function nextLiveFrames(
  live: readonly string[],
  active: string | undefined,
  known: ReadonlySet<string>,
  busy: ReadonlySet<string>,
  max: number = MAX_LIVE_PROJECT_FRAMES,
): readonly string[] {
  const ordered: string[] = [];
  if (active && known.has(active)) ordered.push(active);
  for (const cwd of live) {
    if (cwd !== active && known.has(cwd)) ordered.push(cwd);
  }
  const next = ordered.filter((cwd, i) => i < Math.max(1, max) || busy.has(cwd));
  const same = next.length === live.length && next.every((cwd, i) => cwd === live[i]);
  return same ? live : next;
}

/** Projects in `before` that are not in `after` — the ones just unmounted. */
export function droppedFrames(before: readonly string[], after: readonly string[]): string[] {
  const keep = new Set(after);
  return before.filter((cwd) => !keep.has(cwd));
}

/** Project folders with a run in progress, from a `/ws/global-state` snapshot;
 *  undefined for any other message. */
export function busyCwdsFrom(msg: unknown): Set<string> | undefined {
  const m = msg as { type?: unknown; data?: { sessions?: unknown } } | null;
  if (!m || m.type !== 'global-state' || !Array.isArray(m.data?.sessions)) return undefined;
  const out = new Set<string>();
  for (const row of m.data.sessions as Array<{ cwd?: unknown; status?: unknown }>) {
    if (row?.status === 'loading' && typeof row.cwd === 'string') out.add(row.cwd);
  }
  return out;
}
