// packages/feature/agent/src/server/lib/bootReconcileBoot.ts
//
// The boot-side wrapper for `reconcileOnBoot`. Its own module for the same
// reason `telegramChatBoot` is: `server.mjs` imports a bundled entry per
// service, and giving this one its own keeps the store lookup out of a file
// that has no other reason to know about `app.db`.

import { getStore } from '../engines/naby';
import { reconcileOnBoot } from './bootReconcile';
import { kickRecommendationSweep } from './participantRecommend';
import { migrateMemoryToPages } from '../../../../../../../dist/naby-runtime.mjs';
import { projectDisplayNames } from './projectDisplayName';
import { refreshOrgMemoryPages } from './orgMemoryPages';
import { resumeEmbeddings } from './memoryEmbeddings';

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
  // memory-pages §13.2: file the existing facts into pages, once. No model
  // call; one revision group, so the whole step can be undone from the history.
  try {
    const store = getStore();
    const r = migrateMemoryToPages(store, { projectTitle: projectDisplayNames(store), orgIds: ['default'] });
    if (r.ran) console.log(`[boot] memory pages: ${r.pages} page(s), ${r.filed} fact(s) filed, ${r.skipped} skipped`);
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
}
