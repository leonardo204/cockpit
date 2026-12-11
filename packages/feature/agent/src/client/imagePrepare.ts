/**
 * Image preparation for chat attachments — shared by the desktop composer and
 * the mobile one (specs/mobile-ui.md §7 C3), so both send the same downscaled,
 * re-encoded image. Moved out of ChatInput.tsx unchanged.
 */
import type { ImageMediaType } from './types';

// A hard guard on the ORIGINAL file, only to avoid decoding an absurd blob into
// memory — the effective size is set by the downscale below, not this.
export const MAX_IMAGE_SIZE = 25 * 1024 * 1024; // 25MB
// Long-edge cap. Both Claude and OpenAI resize a larger image down to about this
// before the model sees it, so capping here is LOSSLESS to the model while cutting
// the upload from megabytes to tens of KB. We never upscale.
const MAX_IMAGE_EDGE = 1568;
// WebP keeps screenshot text crisp and supports transparency, and compresses
// photos hard; 0.9 leaves no visible degradation.
const IMAGE_ENCODE_QUALITY = 0.9;

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

const stripDataUrlPrefix = (dataUrl: string) => dataUrl.replace(/^data:[^;]+;base64,/, '');

/**
 * Downscale + re-encode an image to shrink the upload WITHOUT model-visible quality
 * loss: cap the long edge at MAX_IMAGE_EDGE (the point both vision APIs downscale to
 * anyway) and re-encode to high-quality WebP. Animated GIFs pass through untouched
 * (a canvas would flatten the animation). If the re-encode is not actually smaller
 * (already-tiny image, no downscale), the original is kept. Throws on decode/encode
 * failure so the caller can fall back to the raw file.
 */
export async function prepareImage(
  file: File,
  fallbackType: ImageMediaType,
): Promise<{ data: string; preview: string; media_type: ImageMediaType }> {
  if (file.type === 'image/gif') {
    const dataUrl = await blobToDataUrl(file);
    return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: 'image/gif' };
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close?.();
    throw new Error('no 2d context');
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  let blob = await canvasToBlob(canvas, 'image/webp', IMAGE_ENCODE_QUALITY);
  let outType: ImageMediaType = 'image/webp';
  if (!blob) {
    blob = await canvasToBlob(canvas, 'image/jpeg', IMAGE_ENCODE_QUALITY);
    outType = 'image/jpeg';
  }
  if (!blob) throw new Error('encode failed');

  // No downscale AND the re-encode didn't help -> keep the smaller original.
  if (scale === 1 && blob.size >= file.size) {
    const dataUrl = await blobToDataUrl(file);
    return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: fallbackType };
  }
  const dataUrl = await blobToDataUrl(blob);
  return { data: stripDataUrlPrefix(dataUrl), preview: dataUrl, media_type: outType };
}

