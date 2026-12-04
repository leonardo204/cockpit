// The Settings › Memory tab's layout rules (2026-12-04 redesign).
//
// The tab used to be one long column — the decisions, the counts, the worker,
// semantic search, six lines of how learning works, style, a row of six buttons
// and the reference, all stacked. It is now four stat cards on top and five
// sub-tabs under them: overview · to check · memory pages · learning · style.
// Pure, so which tab opens first and what the cards say are testable.

export type MemoryTabId = 'overview' | 'inbox' | 'pages' | 'learning' | 'style';

export const MEMORY_TABS: readonly MemoryTabId[] = ['overview', 'inbox', 'pages', 'learning', 'style'];

/** The remembered sub-tab (per viewer, browser storage — a convenience only). */
export const MEMORY_TAB_STORAGE_KEY = 'naby.settings.memoryTab';

/** Which sub-tab opens: decisions waiting → "to check" first; otherwise the one
 *  the viewer last used, else the overview. */
export function initialMemoryTab(pending: number, remembered?: string | null): MemoryTabId {
  if (pending > 0) return 'inbox';
  return MEMORY_TABS.includes(remembered as MemoryTabId) ? (remembered as MemoryTabId) : 'overview';
}

export type ScopeCounts = {
  scope: string;
  confirmed: number;
  proposed: number;
  anchored?: number;
  long?: number;
  short?: number;
  replaced?: number;
};

/** The memory card: everything naby uses, with the global tier split. */
export function memoryTotals(scopes: readonly ScopeCounts[]): { total: number; anchored: number; long: number; short: number; proposed: number } {
  let total = 0;
  let anchored = 0;
  let long = 0;
  let short = 0;
  let proposed = 0;
  for (const s of scopes) {
    total += s.confirmed;
    anchored += s.anchored ?? 0;
    long += s.long ?? 0;
    short += s.short ?? 0;
    proposed += s.proposed;
  }
  return { total, anchored, long, short, proposed };
}
