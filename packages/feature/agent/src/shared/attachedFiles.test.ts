import { describe, it, expect } from 'vitest';
import {
  appendAttachedFiles,
  attachedFileName,
  attachedPathsIn,
  formatAttachedFilesBlock,
  formatFileSize,
  rewriteAttachedPaths,
  splitAttachedFiles,
} from './attachedFiles';

describe('attached files block (specs/chat-file-attachments.md §3.3)', () => {
  it('round-trips paths with spaces, quotes and Korean, folders, and missing notes', () => {
    const files = [
      { path: '/Users/me/Downloads/보고서 최종.pdf', size: 2_400_000 },
      { path: '/Users/me/a "quoted" name.txt' },
      { path: 'C:\\Users\\me\\work', folder: true },
    ];
    const msg = appendAttachedFiles('이거 읽어 줘  ', files);
    expect(msg.startsWith('이거 읽어 줘\n\n<attached-files>\n')).toBe(true);
    const { body, files: parsed } = splitAttachedFiles(msg);
    expect(body).toBe('이거 읽어 줘');
    expect(parsed.map((f) => f.path)).toEqual(files.map((f) => f.path));
    expect(parsed[0]!.note).toBe('2.3 MB');
    expect(parsed[1]!.note).toBeUndefined();
    expect(parsed[2]).toMatchObject({ folder: true, note: 'folder' });
  });

  it('files alone are a message', () => {
    const msg = appendAttachedFiles('', [{ path: '/a/b.pdf' }]);
    expect(msg).toBe('<attached-files>\n"/a/b.pdf"\n</attached-files>');
    expect(splitAttachedFiles(msg)).toEqual({ body: '', files: [{ path: '/a/b.pdf', folder: false }] });
  });

  it('no files, no block', () => {
    expect(appendAttachedFiles('hi', [])).toBe('hi');
    expect(formatAttachedFilesBlock([])).toBe('');
  });

  it('only a block that ends the message and starts a line counts', () => {
    const quoted = 'format:\n<attached-files>\n"/a"\n</attached-files>\nand more text';
    expect(splitAttachedFiles(quoted)).toEqual({ body: quoted, files: [] });
    const inline = 'see <attached-files>\n"/a"\n</attached-files>';
    expect(splitAttachedFiles(inline).files).toEqual([]);
    const broken = 'x\n\n<attached-files>\nnot a path\n</attached-files>';
    expect(splitAttachedFiles(broken)).toEqual({ body: broken, files: [] });
  });

  it('collects paths across messages without duplicates', () => {
    const a = appendAttachedFiles('a', [{ path: '/x' }, { path: '/y' }]);
    const b = appendAttachedFiles('b', [{ path: '/y' }, { path: '/z' }]);
    expect(attachedPathsIn([a, 'plain', b])).toEqual(['/x', '/y', '/z']);
  });

  it('rewrites paths and keeps each note', () => {
    const msg = appendAttachedFiles('t', [{ path: '/tmp/a.png', size: 10 }, { path: '/keep' }]);
    const out = rewriteAttachedPaths(msg, (p) => (p === '/tmp/a.png' ? '/home/.naby/attachments/1/a.png' : p));
    expect(splitAttachedFiles(out).files).toEqual([
      { path: '/home/.naby/attachments/1/a.png', note: '10 B', folder: false },
      { path: '/keep', folder: false },
    ]);
    expect(rewriteAttachedPaths('plain', () => 'x')).toBe('plain');
  });

  it('sizes and names read like a person wrote them', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    expect(formatFileSize(15 * 1024 * 1024)).toBe('15 MB');
    expect(attachedFileName('/a/b/report.pdf')).toBe('report.pdf');
    expect(attachedFileName('C:\\a\\b\\')).toBe('b');
  });
});

describe('joining queued messages (§3.3)', () => {
  it('words first, one block at the end, each path once with its note', async () => {
    const { joinAttachedMessages } = await import('./attachedFiles');
    const a = appendAttachedFiles('first', [{ path: '/a.pdf', size: 2048 }]);
    const b = appendAttachedFiles('second', [{ path: '/a.pdf' }, { path: '/b' , folder: true }]);
    const joined = joinAttachedMessages([a, 'plain', b]);
    const { body, files } = splitAttachedFiles(joined);
    expect(body).toBe('first\n\nplain\n\nsecond');
    expect(files.map((f) => [f.path, f.note])).toEqual([['/a.pdf', '2 KB'], ['/b', 'folder']]);
    expect(joinAttachedMessages(['x', 'y'])).toBe('x\n\ny');
  });
});
