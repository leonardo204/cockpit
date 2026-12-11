import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendAttachedFiles, splitAttachedFiles } from '../../shared/attachedFiles';
import { attachedReadRoots, isInTempFolder, saveUploadedFile, stageAttachedFiles, uploadedFileName } from './attachedFilesServer';

describe('attached files on the server (specs/chat-file-attachments.md §3.4–§3.5)', () => {
  let base: string;
  let temp: string;
  let home: string;
  let keep: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'naby-attach-'));
    temp = join(base, 'temp');
    home = join(base, 'home');
    keep = join(base, 'work');
    mkdirSync(temp);
    mkdirSync(home);
    mkdirSync(keep);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('copies a temp-folder file under the home and names the copy; other paths stay', () => {
    const shot = join(temp, 'Screenshot 1.png');
    const doc = join(keep, 'report.pdf');
    writeFileSync(shot, 'png-bytes');
    writeFileSync(doc, 'pdf');
    const msg = appendAttachedFiles('see', [{ path: shot, size: 9 }, { path: doc }]);
    const out = stageAttachedFiles(msg, { home, roots: [temp], now: new Date('2026-12-02T01:00:00Z') });
    const files = splitAttachedFiles(out).files;
    expect(files[1]!.path).toBe(doc);
    expect(files[0]!.path.startsWith(join(home, 'attachments', '20261202-'))).toBe(true);
    expect(files[0]!.path.endsWith('Screenshot 1.png')).toBe(true);
    expect(files[0]!.note).toBe('9 B');
    expect(readFileSync(files[0]!.path, 'utf8')).toBe('png-bytes');
    expect(splitAttachedFiles(out).body).toBe('see');
  });

  it('leaves folders, oversize files and missing files where they are', () => {
    const big = join(temp, 'big.bin');
    writeFileSync(big, 'x'.repeat(20));
    const msg = appendAttachedFiles('', [
      { path: temp, folder: true },
      { path: big },
      { path: join(temp, 'gone.txt') },
    ]);
    expect(stageAttachedFiles(msg, { home, roots: [temp], maxBytes: 10 })).toBe(msg);
    expect(existsSync(join(home, 'attachments'))).toBe(false);
  });

  it('a message without attached files is untouched', () => {
    expect(stageAttachedFiles('hello', { home, roots: [temp] })).toBe('hello');
  });

  it('knows a temp path', () => {
    expect(isInTempFolder(join(temp, 'a'), [temp])).toBe(true);
    expect(isInTempFolder(join(keep, 'a'), [temp])).toBe(false);
    expect(isInTempFolder('relative/a', [temp])).toBe(false);
  });

  it('read roots are the attached paths that exist, across messages', () => {
    const doc = join(keep, 'a.txt');
    writeFileSync(doc, 'a');
    const m1 = appendAttachedFiles('one', [{ path: doc }, { path: join(keep, 'gone.txt') }]);
    const m2 = appendAttachedFiles('two', [{ path: keep, folder: true }, { path: 'rel/x' }]);
    expect(attachedReadRoots(['plain', m1, m2])).toEqual([doc, keep]);
  });
});

describe('uploaded files (remote-access R25, mobile-ui C3)', () => {
  it('keeps only a safe last path segment', () => {
    expect(uploadedFileName('../../etc/passwd')).toBe('passwd');
    expect(uploadedFileName(encodeURIComponent('보고서 v2.pdf'))).toBe('보고서 v2.pdf');
    expect(uploadedFileName('a<b>:c?.txt')).toBe('a_b__c_.txt');
    expect(uploadedFileName('..')).toBe('file');
    expect(uploadedFileName(null)).toBe('file');
  });

  it('writes the bytes under <home>/attachments and refuses oversized ones', () => {
    const home = mkdtempSync(join(tmpdir(), 'naby-upload-'));
    try {
      const r = saveUploadedFile(new TextEncoder().encode('hello'), 'note.txt', { home });
      expect(r.size).toBe(5);
      expect(r.path.startsWith(join(home, 'attachments'))).toBe(true);
      expect(r.path.endsWith('note.txt')).toBe(true);
      expect(readFileSync(r.path, 'utf8')).toBe('hello');
      expect(() => saveUploadedFile(new Uint8Array(10), 'big.bin', { home, maxBytes: 5 })).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
