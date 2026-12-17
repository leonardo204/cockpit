/**
 * A project another device synced here whose folder is not linked on this
 * device yet (plan-naby 2.3). Its conversations sit under this placeholder
 * path, readable but not continued, until the user links a folder. Same
 * prefix as the runtime's `placeholderCwd`.
 */
export const UNLINKED_PROJECT_PREFIX = 'naby-sync:';

export function isUnlinkedProjectCwd(cwd: string | undefined | null): boolean {
  return typeof cwd === 'string' && cwd.startsWith(UNLINKED_PROJECT_PREFIX);
}
