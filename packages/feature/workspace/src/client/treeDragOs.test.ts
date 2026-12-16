import { describe, it, expect } from 'vitest';
import { absPathOf, relsInsideCwd } from './treeDrag';
import { claimOutgoingFileDrag, noteOutgoingFileDrag } from '@cockpit/feature-agent';

describe('tree drag handed to the OS', () => {
  it('absPathOf joins in the project’s own separator', () => {
    expect(absPathOf('/Users/me/proj', 'a/b.txt')).toBe('/Users/me/proj/a/b.txt');
    expect(absPathOf('C:\\work\\proj', 'a/b.txt')).toBe('C:\\work\\proj\\a\\b.txt');
  });

  it('files inside the project come back as rels (a move); outside ones do not', () => {
    expect(relsInsideCwd('/p', ['/p/a.txt', '/p/d/b.txt'])).toEqual(['a.txt', 'd/b.txt']);
    expect(relsInsideCwd('C:\\p', ['C:\\p\\d\\b.txt'])).toEqual(['d/b.txt']);
    expect(relsInsideCwd('/p', ['/p/a.txt', '/elsewhere/x'])).toBeNull();
    expect(relsInsideCwd('/p', ['/pp/a.txt'])).toBeNull();
    expect(relsInsideCwd('/p', [null])).toBeNull();
    expect(relsInsideCwd('/p', [])).toBeNull();
  });

  it('the chat recognises exactly the tree’s outgoing files, once', () => {
    const f = (name: string) => ({ name }) as unknown as File;
    const pathOf = (x: File) => `/p/${x.name}`;
    noteOutgoingFileDrag(['/p/a.txt', '/p/b.txt'], 'a.txt b.txt');
    expect(claimOutgoingFileDrag([f('a.txt')], pathOf)).toBeNull(); // not the same set
    expect(claimOutgoingFileDrag([f('b.txt'), f('a.txt')], pathOf)).toBe('a.txt b.txt');
    expect(claimOutgoingFileDrag([f('b.txt'), f('a.txt')], pathOf)).toBeNull(); // consumed
  });
});
