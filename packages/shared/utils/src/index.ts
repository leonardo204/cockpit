// @cockpit/shared-utils — cross-feature reusable pure functions / types

// Types
export type { ImageMediaType, ImageInfo, MessageImage } from './types';

// Utilities
export * from './branding';
export * from './bootTheme';
// The four font knobs: presets, sanitizer, and the CSS-variable derivation the
// boot script, the provider and globals.css all read. See fontSettings.ts.
export * from './fontSettings';
export * from './shortId';
// The default name of a session nobody has named — `MMDD-HHmm-animal`. One
// module because the tab strip, the session lists and Telegram must produce the
// SAME string for the same session; see sessionName.ts.
export * from './sessionName';
// The one answer to "is this markdown?" — see markdownFile.ts on why it is not
// re-derived at each call site.
export * from './markdownFile';
// The ONE image-format whitelist. The markdown rewriter and /api/fs-image both
// import it; two copies would break images silently. See imageFile.ts.
export * from './imageFile';
// The settings.json keys behind the folder chooser (default, last, favorites)
// and the pure favorites-list rules — one spelling for the client that writes
// them and the server that reads them.
export * from './projectFolder';
export * from './platform';
// The one desktop-app-or-browser answer (browser-access R15). See desktopBridge.ts.
export * from './desktopBridge';
// Which screen shows the run-finished notification (browser-access R18–R20).
export * from './screenPresence';
export * from './screenKey';
export * from './paths';
export * from './ollamaEnv';
// The stored project-group shape and its one normalizer — the sidebar, the
// projects route and naby's cross-project tools read the same rules. See
// projectGroups.ts.
export * from './projectGroups';
export * from './syncProjects';
