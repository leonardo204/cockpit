// packages/feature/workspace/src/client/nabyBridgeShim.ts
//
// THE /project IFRAME BORROWS THE PARENT'S `window.naby` WHEN IT HAS NONE.
//
// Electron does not run the preload in the /project iframe the workspace loads
// at startup — only in one created or reloaded later (2026-12-02, reproduced on
// a copy of the field database: the startup iframe had `window.naby` undefined,
// the same iframe after a reload had it). Everything the chat reaches through
// the bridge then failed silently: a Finder file's path on paste and drop, the
// copied-files list, the trash, notifications.
//
// The parent is the same origin and does have the bridge, and its functions
// work for this frame's objects (a pasted File resolves to its path through the
// parent's `getPathForFile`). So the iframe uses the parent's — TabManager calls
// this at module load, before anything reads it. Same capability set.

type WithBridge = { naby?: unknown; parent: unknown };

export function adoptParentNabyBridge(win: Window | undefined = typeof window === 'undefined' ? undefined : window): boolean {
  if (!win) return false;
  const self = win as unknown as WithBridge;
  if (self.naby || self.parent === win) return false;
  try {
    const parentBridge = (self.parent as WithBridge).naby;
    if (!parentBridge) return false;
    self.naby = parentBridge;
    return true;
  } catch {
    return false; // a cross-origin parent: leave it alone
  }
}
