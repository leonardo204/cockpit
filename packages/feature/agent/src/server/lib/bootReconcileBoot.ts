// packages/feature/agent/src/server/lib/bootReconcileBoot.ts
//
// The boot-side wrapper for `reconcileOnBoot`. Its own module for the same
// reason `telegramChatBoot` is: `server.mjs` imports a bundled entry per
// service, and giving this one its own keeps the store lookup out of a file
// that has no other reason to know about `app.db`.

import { getStore } from '../engines/naby';
import { reconcileOnBoot } from './bootReconcile';
import { kickRecommendationSweep } from './participantRecommend';
import { ensureMemoryPagesReady } from './memoryPagesReady';
import { refreshOrgMemoryPages } from './orgMemoryPages';
import { resumeEmbeddings } from './memoryEmbeddings';
import { startTeamsWatch } from './teams/watcher';
import { startSyncScheduler } from './syncScheduler';
import { ensureOwedReports } from './backgroundJobReport';
import { restoreOwedReports } from './owedReports';

/** Settle what an unclean shutdown left behind. Never throws — a boot that
 *  cannot tidy is still a boot. */
export function runBootReconcile(): void {
  try {
    const { lostJobs, clearedSessions } = reconcileOnBoot(getStore());
    if (lostJobs || clearedSessions) {
      console.log(
        `[boot] settled ${lostJobs} job(s) left running and cleared ${clearedSessions} stale session status row(s)`,
      );
    }
  } catch (e) {
    console.warn(`[boot] reconcile skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Background-work reports the last run of the app still owed (owedReports.ts):
  // every session is idle at boot, so they go out now.
  try {
    ensureOwedReports();
    const n = restoreOwedReports();
    if (n) console.log(`[boot] ${n} owed background report(s) will be delivered`);
  } catch (e) {
    console.warn(`[boot] owed reports not restored: ${e instanceof Error ? e.message : String(e)}`);
  }
  // memory-pages §13.2: file the existing facts into pages, once. No model
  // call; one revision group, so the whole step can be undone from the history.
  try {
    const store = getStore();
    const r = ensureMemoryPagesReady(store, { force: true });
    if (r.migration) console.log(`[boot] memory pages: ${r.migration.pages} page(s), ${r.migration.filed} fact(s) filed, ${r.migration.skipped} skipped`);
    if (r.asideAdded) console.log(`[boot] Aside memory: ${r.asideAdded} line(s) became memory`);
    if (r.merged) console.log(`[boot] Aside pages: ${r.merged} fact(s) moved to their naby pages`);
    // §7.4: the org package's memory pages, if it ships any.
    refreshOrgMemoryPages(store);
    // §9a: semantic search resumes when the user had it on (loads in the background).
    resumeEmbeddings(store);
  } catch (e) {
    console.warn(`[boot] memory pages migration skipped: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Back-fill participant recommendations (multi-agent-chat §8.13, D18): one
  // sweep over the most recent sessions that were never analysed. Fire and
  // forget — it never holds the boot up and never throws.
  try {
    void kickRecommendationSweep(getStore(), {});
  } catch (e) {
    console.warn(`[boot] recommendation sweep not started: ${e instanceof Error ? e.message : String(e)}`);
  }
  // Missed Teams messages (teams-graph §6). A no-op outside the desktop app
  // and while Teams is not signed in; never throws.
  startTeamsWatch(getStore);
  // Device sync (plan-naby 2.4): the automatic passes. Does nothing until this
  // device is registered; never holds the boot up; never throws.
  try {
    startSyncScheduler(getStore);
  } catch (e) {
    console.warn(`[boot] sync scheduler not started: ${e instanceof Error ? e.message : String(e)}`);
  }
}
