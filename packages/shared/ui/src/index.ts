// @cockpit/shared-ui — cross-feature reusable presentation components / utilities

// Portal
export { Portal, PanelPortalProvider, usePanelPortalTarget } from './Portal';

// Toast / Confirm — imperative, no Provider. The React ToastProvider/useToast
// pair that used to be exported here had no consumers and is gone.
export { toast, confirm } from './Toast';

// i18n: shared-ui no longer exposes a translator IoC slot. Localized
// strings come from @cockpit/shared-i18n directly — see Toast.tsx /
// useJsonSearch.ts for usage.

// Theme
export * from './ThemeProvider';

// Fonts — the theme's sibling: same persistence path, same pre-paint injection,
// same cross-frame broadcast. See FontProvider.tsx.
export * from './FontProvider';

// Markdown
export * from './MarkdownRenderer';
export * from './markdownLinks';
export { docTabTarget, isDocumentPath, findDocumentPaths, remarkFilePathLinks, FILE_PATH_ATTR, DOCUMENT_EXTENSIONS, type DocTabTarget } from './filePathLinks';
// Mermaid — the diagram half of the markdown renderer. The engine itself is
// dynamically imported by MermaidDiagram; exporting the component and its pure
// source rules costs nothing at the bundle level.
export * from './MermaidDiagram';
export * from './mermaidSource';

// Floating UI primitives
export * from './FloatingToolbar';

// File context menu primitives
export * from './FileContextMenu';

// Inline code input cards (comment / send-to-AI)
export * from './CodeInputCards';

// Image preview
export * from './ImagePreview';

// AIBridge — IoC slot for "send selected text to AI" used by non-chat features
export { AIBridgeProvider, useAIBridge, type AIBridge } from './AIBridge';

// Code highlighting (Shiki singleton + helpers)
export * from './codeHighlighter';

// Rehype plugin: inject source line numbers as data-source-* attrs
export { rehypeSourceLines } from './rehypeSourceLines';

// JSON content search (CSS Custom Highlight API + DOM Range mapping)
export { useJsonSearch, JsonSearchBar } from './useJsonSearch';

// naby's own avatar — the cute butterfly mark (multi-agent-chat MAC-M3b)
export { NabyAvatar, type NabyAvatarProps } from './NabyAvatar';
export { useBeat, acquireBeat, PulseDot, BEAT_MS, BEAT_ATTR } from './beat';

// Status dot (success / warning / danger / neutral / active)
export { StatusDot, statusToneClass, type StatusTone } from './StatusDot';

// Tooltip primitives
export { Tooltip } from './Tooltip';
export { TooltipProvider } from './TooltipProvider';

// File icon (extension-based mapping)
export { FileIcon, FolderIcon } from './FileIcon';

// Markdown table-of-contents sidebar
export { TocSidebar, extractToc, type TocItem } from './TocSidebar';

// Draggable divider between two panels
export { ResizeHandle } from './ResizeHandle';

// Generic React hooks
export { useWebSocket, useWebSocketOpen, getWebSocketLastAliveAt } from './useWebSocket';
export { useReloadOnNewBuild, isChunkLoadError, buildChanged } from './useReloadOnNewBuild';
export { ServerDisconnectedBanner, SERVER_DISCONNECTED_GRACE_MS } from './ServerDisconnectedBanner';
export { useViMode } from './useViMode';
export { usePageVisible } from './usePageVisible';
export { useScreenPresence, browserNotifyPermission, screenReportBody, type ScreenIdentity } from './useScreenPresence';
export { useEscToClose, blurActiveElement } from './useEscToClose';

// Swipeable layout primitives (translateX-based 3-panel layout)
export {
  SwipeableViewContainer,
  SwipeableContent,
  ViewSwitcherBar,
  useSwipeContext,
  type ViewType,
} from './SwipeableViewContainer';
export { SwipeablePages } from './SwipeablePages';

// Generic in-memory file navigation history (back/forward stack for Cmd+Click jumps)
export { useNavigationHistory, type NavEntry } from './useNavigationHistory';
