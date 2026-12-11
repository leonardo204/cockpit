/**
 * THE SERVER HALF OF ATTACHING FILES BY PATH (specs/chat-file-attachments.md).
 *
 * §3.5 — a file attached from a temp folder is gone soon after (a screenshot
 * tool's file, an app's export). It is copied under the naby home before the
 * turn starts and the message names the copy, so the stored message and what
 * the engine reads agree, and a later turn still finds it.
 *
 * §3.4 — the paths a user attached in this session are the files the agent may
 * read outside the project. They become extra read roots for the ai-sdk file
 * tools (`read_file` / `list_dir`), never write roots.
 */
import { copyFileSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { attachedPathsIn, rewriteAttachedPaths, splitAttachedFiles } from '../../shared/attachedFiles';

/** Files larger than this are left where they are (§3.5). */
export const ATTACHMENT_COPY_MAX_BYTES = 200 * 1024 * 1024;

function inside(root: string, abs: string): boolean {
  const rel = relative(resolve(root), resolve(abs));
  return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel));
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** The folders whose files do not last (§3.5). */
export function tempRoots(): string[] {
  const roots = new Set<string>();
  const t = tmpdir();
  roots.add(t);
  roots.add(realOrSelf(t));
  if (process.platform !== 'win32') {
    for (const p of ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']) roots.add(p);
  }
  return [...roots];
}

export function isInTempFolder(path: string, roots: readonly string[] = tempRoots()): boolean {
  if (!isAbsolute(path)) return false;
  return roots.some((r) => inside(r, path));
}

/**
 * Copy every attached temp-folder file under `<home>/attachments/<stamp>/` and
 * return the message naming the copies. A message without attached files, or
 * whose attached files are all elsewhere, comes back unchanged. A file that
 * cannot be copied keeps its original path — the turn is never failed for it.
 */
export function stageAttachedFiles(
  content: string,
  opts: { home: string; roots?: readonly string[]; now?: Date; maxBytes?: number },
): string {
  const { files } = splitAttachedFiles(content);
  if (files.length === 0) return content;
  const roots = opts.roots ?? tempRoots();
  const maxBytes = opts.maxBytes ?? ATTACHMENT_COPY_MAX_BYTES;
  const now = opts.now ?? new Date();
  let dir: string | undefined;
  const moved = new Map<string, string>();
  for (const f of files) {
    if (f.folder || !isInTempFolder(f.path, roots)) continue;
    try {
      const st = statSync(f.path);
      if (!st.isFile() || st.size > maxBytes) continue;
      if (!dir) {
        const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
        dir = join(opts.home, 'attachments', `${stamp}-${randomBytes(4).toString('hex')}`);
        mkdirSync(dir, { recursive: true });
      }
      let target = join(dir, basename(f.path));
      // Two attached files with the same name keep both.
      for (let n = 2; [...moved.values()].includes(target); n += 1) target = join(dir, `${n}-${basename(f.path)}`);
      copyFileSync(f.path, target);
      moved.set(f.path, target);
    } catch {
      /* unreadable or gone: the path stays as the user gave it */
    }
  }
  if (moved.size === 0) return content;
  return rewriteAttachedPaths(content, (p) => moved.get(p) ?? p);
}

/**
 * The attached paths these messages name that exist now, as read roots for the
 * file tools (§3.4). Relative paths and paths that are gone are dropped.
 */
export function attachedReadRoots(contents: Iterable<string>): string[] {
  const out: string[] = [];
  for (const p of attachedPathsIn(contents)) {
    if (!isAbsolute(p)) continue;
    try {
      statSync(p);
      out.push(p);
    } catch {
      /* gone since it was attached */
    }
  }
  return out;
}

/**
 * A file UPLOADED from a remote screen (a phone over Tailscale — remote-access
 * R25, specs/mobile-ui.md §7 C3): the office PC has no path for it, so its bytes
 * are saved under `<home>/attachments/<stamp>/` and the message names that copy,
 * exactly like a staged temp file (§3.5).
 */
export function uploadedFileName(raw: string | null | undefined): string {
  let name = raw ?? '';
  try {
    name = decodeURIComponent(name);
  } catch {
    /* not encoded: use as given */
  }
  // Only the last segment, no control chars, no reserved characters.
  name = name.split(/[\\/]/).pop() ?? '';
  name = name.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim();
  if (!name || name === '.' || name === '..') name = 'file';
  return name.length > 180 ? name.slice(0, 180) : name;
}

export function saveUploadedFile(
  bytes: Uint8Array,
  rawName: string | null | undefined,
  opts: { home: string; now?: Date; maxBytes?: number },
): { path: string; size: number } {
  const maxBytes = opts.maxBytes ?? ATTACHMENT_COPY_MAX_BYTES;
  if (bytes.byteLength > maxBytes) throw new Error('too large');
  const now = opts.now ?? new Date();
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '');
  const dir = join(opts.home, 'attachments', `${stamp}-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, uploadedFileName(rawName));
  writeFileSync(path, bytes);
  return { path, size: bytes.byteLength };
}
