// The tab bar's "new reply" dot follows the SERVER's read state
// (device-handoff R19, R21).
//
// The dot is drawn from `unreadTabs`, a set kept in this window's memory. The
// truth is `session.status.<id>`, shared by every screen and pushed to all of
// them as a `/ws/global-state` snapshot. Without this reconcile, reading a
// session on the phone set the server to `normal` while the office window's
// dot stayed lit until someone clicked the tab.
//
// Pure: no React, no I/O.

export interface UnreadTab {
  id: string;
  sessionId?: string;
}

/** session id → status, from a `global-state` snapshot; undefined for any other message. */
export function snapshotStatuses(msg: unknown): Map<string, string> | undefined {
  const m = msg as { type?: unknown; data?: { sessions?: unknown } } | null;
  if (!m || m.type !== 'global-state' || !Array.isArray(m.data?.sessions)) return undefined;
  const out = new Map<string, string>();
  for (const row of m.data.sessions as Array<{ sessionId?: unknown; status?: unknown }>) {
    if (typeof row?.sessionId === 'string' && typeof row.status === 'string') {
      out.set(row.sessionId, row.status);
    }
  }
  return out;
}

/**
 * The unread set after a snapshot.
 *
 * - Server says `unread` → the tab gets the dot, except the tab the user is
 *   watching right now (`watchedTabId`): that one is being read, and this
 *   window's own logic is already writing it back to `normal`.
 * - Server says anything else → the dot goes (read on another screen, R21).
 * - Session absent from the snapshot (it carries only the recent top N) →
 *   left as it is; absence is not information.
 *
 * Returns the SAME set when nothing changes, so a setState with it is a no-op.
 */
export function reconcileUnreadTabs(
  unread: ReadonlySet<string>,
  tabs: readonly UnreadTab[],
  statuses: ReadonlyMap<string, string>,
  watchedTabId: string | null,
): ReadonlySet<string> {
  let next: Set<string> | null = null;
  const edit = () => (next ??= new Set(unread));
  for (const tab of tabs) {
    if (!tab.sessionId) continue;
    const status = statuses.get(tab.sessionId);
    if (status === undefined) continue;
    const has = unread.has(tab.id);
    if (status === 'unread') {
      if (!has && tab.id !== watchedTabId) edit().add(tab.id);
    } else if (has) {
      edit().delete(tab.id);
    }
  }
  return next ?? unread;
}
