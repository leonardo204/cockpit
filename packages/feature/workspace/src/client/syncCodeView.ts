/**
 * WHAT THE SYNC SCREENS SAY ABOUT A PROJECT'S CODE (plan-naby 2.3b).
 *
 * Conversations travel through the sync server, code through the project's git
 * remote — so "sync finished" is not the whole story for a git project. These
 * are the words for the rest: work not committed or not pushed here (another
 * device cannot get it yet), newer commits not taken because something here is
 * in the way, a clone in progress or failed. Pure; shared by the sidebar status
 * line and the project list in Settings › Account and sync.
 */

type T = (k: string, o?: Record<string, unknown>) => string;

export type SyncCodeView = {
  dirty: number;
  ahead: number;
  behind: number;
  pulled?: number;
  blocked?: 'dirty' | 'diverged' | 'no-upstream' | 'fetch-failed';
};

/** Work here another device cannot get yet. */
export const isUnsynced = (c: SyncCodeView): boolean => c.dirty > 0 || c.ahead > 0;
/** Newer commits upstream not taken. */
export const isBlocked = (c: SyncCodeView): boolean => c.behind > 0 && (c.blocked === 'dirty' || c.blocked === 'diverged');

/** One project's line in Settings, or null when its code is in step. */
export function projectCodeText(
  p: { code?: SyncCodeView; cloning?: boolean; cloneError?: string },
  t: T,
): { text: string; tone: 'warn' | 'info' } | null {
  if (p.cloning) return { text: t('sync.code.cloning'), tone: 'info' };
  if (p.cloneError) {
    return { text: t('sync.code.cloneFailed', { reason: t(`sync.code.cloneError.${p.cloneError}`, { defaultValue: t('sync.code.cloneError.failed') }) }), tone: 'warn' };
  }
  const c = p.code;
  if (!c) return null;
  const parts: string[] = [];
  if (isUnsynced(c)) {
    const bits: string[] = [];
    if (c.dirty > 0) bits.push(t('sync.code.dirty', { count: c.dirty }));
    if (c.ahead > 0) bits.push(t('sync.code.ahead', { count: c.ahead }));
    parts.push(`${bits.join(' · ')}. ${t(c.blocked === 'no-upstream' ? 'sync.code.noUpstream' : 'sync.code.notYet')}`);
  }
  if (isBlocked(c)) parts.push(t(c.blocked === 'dirty' ? 'sync.code.blockedDirty' : 'sync.code.blockedDiverged', { count: c.behind }));
  if (parts.length > 0) return { text: parts.join(' '), tone: 'warn' };
  if (c.pulled) return { text: t('sync.code.pulled', { count: c.pulled }), tone: 'info' };
  return null;
}

export type CodeIndicator = { unsynced: number; blocked: number; failed: number; cloning: number };

/** The sidebar line when everything else is fine. */
export function codeIndicatorText(i: CodeIndicator, t: T): string | null {
  if (i.unsynced > 0) return t('sync.status.codeUnsynced', { count: i.unsynced });
  if (i.blocked > 0) return t('sync.status.codeBlocked', { count: i.blocked });
  if (i.failed > 0) return t('sync.status.cloneFailed', { count: i.failed });
  if (i.cloning > 0) return t('sync.status.cloning', { count: i.cloning });
  return null;
}
