/**
 * A WINDOW'S PROJECT LIST, BROUGHT UP TO DATE WITHOUT LOSING ITS OWN STATE
 * (plan-naby 2.0, 2026-12-17).
 *
 * When the server says the project list changed (`projects-changed` on
 * /ws/global-state), the window reads /api/projects again. The list it holds is
 * not simply replaced: projects it already shows keep their place and their
 * in-memory fields, projects it did not know are added in the server's order,
 * and projects the server no longer has are dropped. The active project stays
 * the active one, found by folder, not by index.
 */
export function reconcileProjectList<P extends { cwd: string }>(
  held: ReadonlyArray<P>,
  server: ReadonlyArray<P>,
): P[] {
  const onServer = new Map(server.map((p) => [p.cwd, p]));
  const kept = held.filter((p) => onServer.has(p.cwd)).map((p) => ({ ...onServer.get(p.cwd)!, ...p }));
  const heldCwds = new Set(held.map((p) => p.cwd));
  const added = server.filter((p) => !heldCwds.has(p.cwd));
  return [...kept, ...added];
}

/** Where the project that was active sits in the new list; clamped when it is gone. */
export function activeIndexAfter<P extends { cwd: string }>(
  next: ReadonlyArray<P>,
  activeCwd: string | undefined,
  previousIndex: number,
): number {
  if (next.length === 0) return 0;
  const found = activeCwd ? next.findIndex((p) => p.cwd === activeCwd) : -1;
  if (found >= 0) return found;
  return Math.min(Math.max(0, previousIndex), next.length - 1);
}
