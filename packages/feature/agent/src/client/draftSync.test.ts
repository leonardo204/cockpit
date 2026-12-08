import { describe, it, expect } from 'vitest';
import {
  EMPTY_DRAFT,
  composerFilesFromDraft,
  decideOnDraftChanged,
  draftFilesFrom,
  draftToFillOnOpen,
  isEmptySnapshot,
  needsSave,
  parseDraftChanged,
  sameSnapshot,
  shouldApplyFetched,
} from './draftSync';
import { composerFileFrom } from './composerAttachments';

/** device-handoff R12–R16: the pure rules of the shared composer draft. */

const OWN = 'browser:own00000';
const OTHER = 'app';
const ev = (screen: string, sessionId = 's1') => ({ sessionId, updatedAt: 1, screen });

describe('draft snapshot basics', () => {
  it('whitespace text and no files is empty (R12)', () => {
    expect(isEmptySnapshot({ text: '  \n', files: [] })).toBe(true);
    expect(isEmptySnapshot({ text: '', files: ['/a'] })).toBe(false);
    expect(isEmptySnapshot({ text: 'x', files: [] })).toBe(false);
  });

  it('compares text and file order; two empties are equal', () => {
    expect(sameSnapshot({ text: ' ', files: [] }, EMPTY_DRAFT)).toBe(true);
    expect(sameSnapshot({ text: 'a', files: ['/x', '/y'] }, { text: 'a', files: ['/x', '/y'] })).toBe(true);
    expect(sameSnapshot({ text: 'a', files: ['/x'] }, { text: 'a', files: ['/y'] })).toBe(false);
    expect(sameSnapshot({ text: 'a', files: [] }, { text: 'b', files: [] })).toBe(false);
  });

  it('a save is owed only when the composer differs from the last sync', () => {
    expect(needsSave({ text: 'a', files: [] }, null)).toBe(true);
    expect(needsSave(EMPTY_DRAFT, null)).toBe(false);
    expect(needsSave({ text: 'a', files: [] }, { text: 'a', files: [] })).toBe(false);
    expect(needsSave(EMPTY_DRAFT, { text: 'a', files: [] })).toBe(true);
  });
});

describe('R14 — fill on open only into an empty composer', () => {
  const server = { text: 'from office', files: ['/f'] };
  it('fills an empty composer', () => {
    expect(draftToFillOnOpen(EMPTY_DRAFT, server)).toBe(server);
  });
  it('never overwrites typed text', () => {
    expect(draftToFillOnOpen({ text: 'mine', files: [] }, server)).toBeNull();
  });
  it('has nothing to fill without a server draft', () => {
    expect(draftToFillOnOpen(EMPTY_DRAFT, null)).toBeNull();
    expect(draftToFillOnOpen(EMPTY_DRAFT, EMPTY_DRAFT)).toBeNull();
  });
});

describe('R15 — receiving another screen’s change', () => {
  const synced = { text: 'v1', files: [] };
  it('ignores its own screen', () => {
    expect(decideOnDraftChanged({ event: ev(OWN), sessionId: 's1', ownScreen: OWN, local: EMPTY_DRAFT, lastSynced: null })).toBe('ignore');
  });
  it('ignores another session', () => {
    expect(decideOnDraftChanged({ event: ev(OTHER, 's2'), sessionId: 's1', ownScreen: OWN, local: EMPTY_DRAFT, lastSynced: null })).toBe('ignore');
    expect(decideOnDraftChanged({ event: ev(OTHER), sessionId: null, ownScreen: OWN, local: EMPTY_DRAFT, lastSynced: null })).toBe('ignore');
  });
  it('fetches into an empty composer', () => {
    expect(decideOnDraftChanged({ event: ev(OTHER), sessionId: 's1', ownScreen: OWN, local: EMPTY_DRAFT, lastSynced: synced })).toBe('fetch');
  });
  it('fetches when nothing was edited since the last sync', () => {
    expect(decideOnDraftChanged({ event: ev(OTHER), sessionId: 's1', ownScreen: OWN, local: { text: 'v1', files: [] }, lastSynced: synced })).toBe('fetch');
  });
  it('keeps a local edit', () => {
    expect(decideOnDraftChanged({ event: ev(OTHER), sessionId: 's1', ownScreen: OWN, local: { text: 'v1 + mine', files: [] }, lastSynced: synced })).toBe('ignore');
    expect(decideOnDraftChanged({ event: ev(OTHER), sessionId: 's1', ownScreen: OWN, local: { text: 'mine', files: [] }, lastSynced: null })).toBe('ignore');
  });
  it('re-checks after the fetch: an edit made meanwhile wins', () => {
    expect(shouldApplyFetched({ text: 'typed meanwhile', files: [] }, synced)).toBe(false);
    expect(shouldApplyFetched({ text: 'v1', files: [] }, synced)).toBe(true);
    expect(shouldApplyFetched(EMPTY_DRAFT, null)).toBe(true);
  });
});

describe('parseDraftChanged', () => {
  it('reads the push and nothing else', () => {
    expect(parseDraftChanged({ type: 'session-draft-changed', sessionId: 's', updatedAt: 5, screen: OWN })).toEqual({ sessionId: 's', updatedAt: 5, screen: OWN });
    expect(parseDraftChanged({ type: 'project-state-changed', cwd: '/' })).toBeNull();
    expect(parseDraftChanged({ type: 'session-draft-changed' })).toBeNull();
    expect(parseDraftChanged('session-draft-changed')).toBeNull();
    expect(parseDraftChanged(null)).toBeNull();
  });
});

describe('R16 — file chips <-> stored paths', () => {
  it('round-trips files and folders', () => {
    const chips = [composerFileFrom('/a/b.txt', { size: 3 }), composerFileFrom('/a/dir', { folder: true })];
    const paths = draftFilesFrom(chips);
    expect(paths).toEqual(['/a/b.txt', '/a/dir/']);
    const back = composerFilesFromDraft(paths);
    expect(back.map((f) => [f.path, !!f.folder])).toEqual([
      ['/a/b.txt', false],
      ['/a/dir', true],
    ]);
    expect(draftFilesFrom(back)).toEqual(paths);
  });
  it('drops duplicates and empties', () => {
    expect(composerFilesFromDraft(['/x', '/x', '']).map((f) => f.path)).toEqual(['/x']);
  });
});
