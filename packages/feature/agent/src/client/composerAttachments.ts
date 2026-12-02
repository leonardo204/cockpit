// packages/feature/agent/src/client/composerAttachments.ts
//
// HOW THE COMPOSER SORTS A FILE IT IS GIVEN (specs/chat-file-attachments.md §3.1).
//
// Paste, drop and the attach button follow one rule: a supported image attaches
// inline (multimodal, as before); any other file or folder becomes a chip that
// carries its absolute path, and the message names the path on send. Nothing is
// uploaded — naby reads the file itself.

import { attachedFileName, type AttachedFile } from '../shared/attachedFiles';

export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** A supported image attaches inline rather than as a path. */
export function isInlineImage(file: { type: string }): boolean {
  return INLINE_IMAGE_TYPES.has(file.type);
}

/** A chip in the composer: the attached file plus a stable key for React. */
export type ComposerFile = AttachedFile & { id: string };

export function composerFileFrom(path: string, info: { size?: number; modified?: number; folder?: boolean }): ComposerFile {
  return {
    id: `file-${path}`,
    path,
    ...(info.folder
      ? { folder: true }
      : {
          ...(typeof info.size === 'number' ? { size: info.size } : {}),
          ...(typeof info.modified === 'number' && info.modified > 0 ? { modified: info.modified } : {}),
        }),
  };
}

/** Add chips, keeping one per path and the order they came in. */
export function addComposerFiles(prev: readonly ComposerFile[], next: readonly ComposerFile[]): ComposerFile[] {
  const out = [...prev];
  for (const f of next) if (!out.some((o) => o.path === f.path)) out.push(f);
  return out;
}

/**
 * Finder (and Explorer) put the copied files' NAMES on the clipboard as text
 * too. A paste counts as a file paste only when the text is empty or names
 * nothing but those files — otherwise the user copied words, and words are
 * pasted (Orca's `textOnlyLabelsCopiedFiles`, the same rule).
 */
export function textOnlyNamesFiles(text: string, paths: readonly string[]): boolean {
  const t = text.trim();
  if (!t) return true;
  const labels = new Set<string>();
  for (const p of paths) {
    labels.add(p);
    labels.add(attachedFileName(p));
  }
  return t
    .split(/\r?\n|\r/u)
    .map((l) => l.trim())
    .filter(Boolean)
    .every((l) => labels.has(l));
}
