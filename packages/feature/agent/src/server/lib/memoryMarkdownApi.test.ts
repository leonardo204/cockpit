import { describe, it, expect, beforeAll } from 'vitest';
import { getStore } from '../engines/naby';
import { filesFromZip, runMemoryPagesAction } from './memoryPagesApi';
import { readZip, writeZip } from './zipLite';
import { deflateRawSync } from 'node:zlib';
import { MEMORY_PAGES_MIGRATED_KEY, migrateMemoryToPages, type MemoryItem } from '../../../../../../../dist/naby-runtime.mjs';

/** memory-pages §12 (MP-M4) — the zip and the markdown.* actions. */

let fact: MemoryItem;
beforeAll(() => {
  const s = getStore();
  fact = s.putMemory({ scope: 'user', scopeKey: 'local', type: 'semantic', key: `md-${Date.now()}`, value: '표로 정리하는 걸 좋아함', provenance: { source: 'user', basisKind: 'stated', evidenceQuote: 'x' }, confidence: 1, requestedStatus: 'confirmed' } as never);
  s.setSetting(MEMORY_PAGES_MIGRATED_KEY, '');
  migrateMemoryToPages(s, { force: true });
});

describe('zipLite', () => {
  it('round-trips Korean paths and text, skips __MACOSX, reads stored entries too', () => {
    const zip = writeZip([
      { path: 'a/나.md', data: Buffer.from('안녕') },
      { path: '__MACOSX/a/._나.md', data: Buffer.from('x') },
    ]);
    const back = readZip(zip);
    expect(back.map((e) => e.path)).toEqual(['a/나.md']);
    expect(Buffer.from(back[0]!.data).toString('utf8')).toBe('안녕');
    expect(() => readZip(Buffer.from('not a zip'))).toThrow(/not a zip/);
    void deflateRawSync;
  });
});

describe('markdown actions', () => {
  it('export → edit → preview → apply, through the actions', () => {
    const s = getStore();
    const ex = runMemoryPagesAction({ action: 'markdown.export' }, s, 'ko');
    expect(ex.ok).toBe(true);
    if (!ex.ok) return;
    expect(ex.markdown!.fileName).toMatch(/^naby-memory-\d{4}-\d{2}-\d{2}\.zip$/);
    const files = filesFromZip(ex.markdown!.zipBase64!);
    expect(files.some((f) => f.path === 'ME.md')).toBe(true); // the top folder is stripped
    const edited = files.map((f) => (f.path === 'ME.md' ? { path: f.path, data: Buffer.from(f.text.replace('표로 정리하는 걸 좋아함', '표와 목록으로 정리하는 걸 좋아함')) } : { path: f.path, data: Buffer.from(f.text) }));
    const zip = writeZip(edited).toString('base64');
    const pre = runMemoryPagesAction({ action: 'markdown.preview', zipBase64: zip }, s, 'ko');
    expect(pre.ok && pre.markdown!.plan!.changes.map((c) => c.kind)).toEqual(['edit']);
    const ids = pre.ok ? pre.markdown!.plan!.changes.map((c) => c.id) : [];
    const ap = s.runAsMemoryActor({ actor: 'user' }, () => runMemoryPagesAction({ action: 'markdown.apply', zipBase64: zip, pick: ids }, s, 'ko'));
    expect(ap.ok && ap.markdown!.applied).toBe(1);
    expect(s.getMemoryById(fact.id)?.value).toBe('표와 목록으로 정리하는 걸 좋아함');
    expect(s.listMemoryRevisions({ targetIds: [fact.id] })[0]?.actor).toBe('import');
  });
  it('a bad zip is a readable error', () => {
    const r = runMemoryPagesAction({ action: 'markdown.preview', zipBase64: Buffer.from('nope').toString('base64') }, getStore(), 'ko');
    expect(r.ok).toBe(false);
  });
});
