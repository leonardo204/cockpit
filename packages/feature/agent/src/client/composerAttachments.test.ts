import { describe, it, expect } from 'vitest';
import { addComposerFiles, composerFileFrom, isInlineImage, textOnlyNamesFiles } from './composerAttachments';

describe('how the composer sorts a file (specs/chat-file-attachments.md §3.1)', () => {
  it('only the four supported image types attach inline', () => {
    expect(isInlineImage({ type: 'image/png' })).toBe(true);
    expect(isInlineImage({ type: 'image/webp' })).toBe(true);
    expect(isInlineImage({ type: 'image/heic' })).toBe(false);
    expect(isInlineImage({ type: 'image/svg+xml' })).toBe(false);
    expect(isInlineImage({ type: 'application/pdf' })).toBe(false);
    expect(isInlineImage({ type: '' })).toBe(false);
  });

  it("a paste is a file paste when the text is empty or only names the files (Finder's labels)", () => {
    const paths = ['/Users/me/Downloads/report.pdf', '/Users/me/work/specs'];
    expect(textOnlyNamesFiles('', paths)).toBe(true);
    expect(textOnlyNamesFiles('report.pdf\nspecs', paths)).toBe(true);
    expect(textOnlyNamesFiles('/Users/me/Downloads/report.pdf\r\n', paths)).toBe(true);
    expect(textOnlyNamesFiles('please read report.pdf', paths)).toBe(false);
    expect(textOnlyNamesFiles('report.pdf\nsomething else', paths)).toBe(false);
  });

  it('one chip per path, in arrival order; a folder carries no size', () => {
    const a = composerFileFrom('/a.pdf', { size: 10, modified: 5 });
    const dir = composerFileFrom('/dir', { size: 96, folder: true });
    expect(dir).toEqual({ id: 'file-/dir', path: '/dir', folder: true });
    expect(a).toEqual({ id: 'file-/a.pdf', path: '/a.pdf', size: 10, modified: 5 });
    expect(addComposerFiles([a], [dir, composerFileFrom('/a.pdf', {})]).map((f) => f.path)).toEqual(['/a.pdf', '/dir']);
  });
});
