/**
 * Attaching from the phone (specs/mobile-ui.md §7 C3). A supported image goes
 * inline, downscaled the same way the desktop composer does it. Any other file
 * is uploaded to the office PC (remote-access R25) and attached by the path it
 * was saved at, like a file attached on the desktop
 * (specs/chat-file-attachments.md).
 */
import { MAX_IMAGE_SIZE, prepareImage } from '../imagePrepare';
import type { ImageInfo, ImageMediaType } from '../types';
import type { AttachedFile } from '../../shared/attachedFiles';

const INLINE_IMAGE_TYPES: readonly ImageMediaType[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** HEIC and other image types the models do not take are uploaded as files. */
export function inlineImageType(mime: string): ImageMediaType | null {
  return (INLINE_IMAGE_TYPES as readonly string[]).includes(mime) ? (mime as ImageMediaType) : null;
}

export async function toInlineImage(file: File, type: ImageMediaType): Promise<ImageInfo> {
  if (file.size > MAX_IMAGE_SIZE) throw new Error('too large');
  const p = await prepareImage(file, type);
  return { id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`, ...p };
}

export async function uploadAttachment(file: File): Promise<AttachedFile> {
  const res = await fetch('/api/attachments/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'file') },
    body: file,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = (await res.json()) as { path: string; size: number };
  return { path: j.path, size: j.size };
}
