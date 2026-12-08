'use client';

// The client half of "which screen shows the run-finished notification"
// (browser-access R18–R21). The rule is in shared-utils/screenPresence.ts and
// the registry in /api/screen-presence; this file reports this screen's state
// and asks the referee.
//
// Only the top-level workspace reports here (the phone page reports as
// `mobile`). `document.hasFocus()` is true when focus is inside one of its
// project iframes, so the top document alone knows whether the user is
// looking at this screen.

// The reporting half moved to shared-ui so the phone page can report too
// (device-handoff R3); re-exported here so the workspace's imports stay put.
import type { ScreenIdentity } from '@cockpit/shared-ui';
export { useScreenPresence, browserNotifyPermission, type ScreenIdentity } from '@cockpit/shared-ui';

const ENDPOINT = '/api/screen-presence';

/**
 * Should THIS screen raise the banner? If the referee cannot be reached the
 * app falls back to notifying (the behaviour before browsers existed) and a
 * browser stays quiet — a duplicate banner is worse than none only for the
 * screen that is new.
 */
export async function shouldNotifyHere(screen: ScreenIdentity): Promise<boolean> {
  try {
    const q = new URLSearchParams({ screenId: screen.screenId, kind: screen.kind });
    const res = await fetch(`${ENDPOINT}?${q.toString()}`);
    if (!res.ok) return screen.kind === 'app';
    const body = (await res.json()) as { notify?: unknown };
    return body.notify === true;
  } catch {
    return screen.kind === 'app';
  }
}
