/**
 * FILES ATTACHED TO A MESSAGE BY PATH (specs/chat-file-attachments.md).
 *
 * naby is a local agent: it reads the user's disk with its own tools, so a file
 * the user attaches is not uploaded. The composer shows it as a chip; on send,
 * the message gets this block at its end, and the agent reads the paths.
 *
 *   <attached-files>
 *   "/Users/me/Downloads/report.pdf" (2.3 MB, modified 2026-12-02 10:31)
 *   "/Users/me/work/specs" (folder)
 *   </attached-files>
 *
 * One path per line as a JSON string, so a path with spaces or quotes comes back
 * exactly. The parenthesised note is for the model and for a later reader (did
 * the file change since?); parsing keeps it as text and never depends on it.
 *
 * THE ONE COPY of this format: the composer writes it, the transcript strips it
 * back into chips, the server reads the paths for the read grant and rewrites
 * them when it copies a temp file. Two copies would drift.
 */

export const ATTACHED_FILES_OPEN = '<attached-files>';
export const ATTACHED_FILES_CLOSE = '</attached-files>';

export type AttachedFile = {
  /** Absolute path on the user's machine. */
  path: string;
  /** Bytes, when known. */
  size?: number;
  /** Last-modified time, epoch ms, when known. */
  modified?: number;
  /** A folder rather than a file. */
  folder?: boolean;
};

/** "2.3 MB" — the size as a person reads it. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Local "YYYY-MM-DD HH:mm". */
function formatModified(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function noteFor(f: AttachedFile): string {
  if (f.folder) return ' (folder)';
  const parts: string[] = [];
  if (typeof f.size === 'number' && f.size >= 0) parts.push(formatFileSize(f.size));
  if (typeof f.modified === 'number' && f.modified > 0) parts.push(`modified ${formatModified(f.modified)}`);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** The block for these files, or '' for none. */
export function formatAttachedFilesBlock(files: readonly AttachedFile[]): string {
  if (files.length === 0) return '';
  const lines = files.map((f) => `${JSON.stringify(f.path)}${noteFor(f)}`);
  return [ATTACHED_FILES_OPEN, ...lines, ATTACHED_FILES_CLOSE].join('\n');
}

/** The message as sent: the typed text, a blank line, the block. */
export function appendAttachedFiles(text: string, files: readonly AttachedFile[]): string {
  const block = formatAttachedFilesBlock(files);
  if (!block) return text;
  const body = text.replace(/\s+$/u, '');
  return body ? `${body}\n\n${block}` : block;
}

export type ParsedAttachedLine = {
  path: string;
  /** The text after the path, without the parentheses ("2.3 MB, modified …"). */
  note?: string;
  folder: boolean;
};

function parseLine(line: string): ParsedAttachedLine | null {
  const t = line.trim();
  if (!t.startsWith('"')) return null;
  // The JSON string ends at the first unescaped quote after the opening one.
  let i = 1;
  while (i < t.length) {
    if (t[i] === '\\') {
      i += 2;
      continue;
    }
    if (t[i] === '"') break;
    i += 1;
  }
  if (i >= t.length) return null;
  let path: unknown;
  try {
    path = JSON.parse(t.slice(0, i + 1));
  } catch {
    return null;
  }
  if (typeof path !== 'string' || !path) return null;
  const rest = t.slice(i + 1).trim();
  const m = /^\((.*)\)$/u.exec(rest);
  const note = m ? m[1]!.trim() : undefined;
  return { path, ...(note ? { note } : {}), folder: note === 'folder' };
}

/**
 * Split a message into what the user wrote and the files attached to it. Only
 * a block that ENDS the message counts — the composer only ever puts it there,
 * and a block quoted mid-text (someone pasting this very format) stays text.
 */
export function splitAttachedFiles(content: string): { body: string; files: ParsedAttachedLine[] } {
  if (typeof content !== 'string' || !content.includes(ATTACHED_FILES_OPEN)) return { body: content, files: [] };
  const trimmed = content.replace(/\s+$/u, '');
  if (!trimmed.endsWith(ATTACHED_FILES_CLOSE)) return { body: content, files: [] };
  const open = trimmed.lastIndexOf(ATTACHED_FILES_OPEN);
  if (open < 0) return { body: content, files: [] };
  // The block starts a line.
  if (open > 0 && trimmed[open - 1] !== '\n') return { body: content, files: [] };
  const inner = trimmed.slice(open + ATTACHED_FILES_OPEN.length, trimmed.length - ATTACHED_FILES_CLOSE.length);
  const files: ParsedAttachedLine[] = [];
  for (const line of inner.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const parsed = parseLine(line);
    if (!parsed) return { body: content, files: [] };
    files.push(parsed);
  }
  if (files.length === 0) return { body: content, files: [] };
  return { body: trimmed.slice(0, open).replace(/\s+$/u, ''), files };
}

/** Every attached path in these messages, first-seen order, de-duplicated. */
export function attachedPathsIn(contents: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of contents) {
    for (const f of splitAttachedFiles(c).files) {
      if (!seen.has(f.path)) {
        seen.add(f.path);
        out.push(f.path);
      }
    }
  }
  return out;
}

/**
 * Rewrite the attached paths of a message (`map` returns the new path, or the
 * same one). The rest of each line — its note — is kept as written.
 */
export function rewriteAttachedPaths(content: string, map: (path: string) => string): string {
  const { body, files } = splitAttachedFiles(content);
  if (files.length === 0) return content;
  const lines = files.map((f) => `${JSON.stringify(map(f.path))}${f.note ? ` (${f.note})` : ''}`);
  const block = [ATTACHED_FILES_OPEN, ...lines, ATTACHED_FILES_CLOSE].join('\n');
  return body ? `${body}\n\n${block}` : block;
}

/** The last path segment, for a chip label ("/a/b/report.pdf" → "report.pdf"). */
export function attachedFileName(path: string): string {
  const parts = path.split(/[\\/]+/u).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Join several messages into one (the queue sends what piled up as a single
 * message): their words, one blank line apart, then ONE block with every file,
 * each path once, its note kept. Two blocks would leave the first mid-text,
 * where it is neither drawn as chips nor read for the grant.
 */
export function joinAttachedMessages(contents: readonly string[]): string {
  const bodies: string[] = [];
  const lines: ParsedAttachedLine[] = [];
  for (const c of contents) {
    const { body, files } = splitAttachedFiles(c);
    if (body.length > 0) bodies.push(body);
    for (const f of files) if (!lines.some((l) => l.path === f.path)) lines.push(f);
  }
  const text = bodies.join('\n\n');
  if (lines.length === 0) return text;
  const block = [
    ATTACHED_FILES_OPEN,
    ...lines.map((f) => `${JSON.stringify(f.path)}${f.note ? ` (${f.note})` : ''}`),
    ATTACHED_FILES_CLOSE,
  ].join('\n');
  return text ? `${text}\n\n${block}` : block;
}
