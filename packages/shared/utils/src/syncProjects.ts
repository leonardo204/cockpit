/**
 * A project another device synced here whose folder is not linked on this
 * device yet (plan-naby 2.3). Its conversations sit under this placeholder
 * path, readable but not continued, until the user links a folder. Same
 * prefix as the runtime's `placeholderCwd`.
 */
export const UNLINKED_PROJECT_PREFIX = 'naby-sync:';

/**
 * "Link this project to a folder" (plan-naby 2.3b): the composer of an unlinked
 * project asks for it on send; the project's top bar (TabManager) owns the
 * folder picker and the link, so it listens. Same window, `detail.cwd` = the
 * placeholder.
 */
export const LINK_UNLINKED_PROJECT_EVENT = 'naby:link-unlinked-project';

export function isUnlinkedProjectCwd(cwd: string | undefined | null): boolean {
  return typeof cwd === 'string' && cwd.startsWith(UNLINKED_PROJECT_PREFIX);
}
