import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildChanged, isChunkLoadError } from './useReloadOnNewBuild';

describe('a screen left open across an app update reloads (2026-12-17)', () => {
  it('the first build id is the screen\'s own; a different later one means reload', () => {
    let d = buildChanged(undefined, 'b1');
    expect(d).toEqual({ reload: false, seen: 'b1' });
    d = buildChanged(d.seen, 'b1');
    expect(d.reload).toBe(false);
    expect(buildChanged('b1', 'b2').reload).toBe(true);
    expect(buildChanged('b1', undefined).reload).toBe(false);
  });

  it('recognises a chunk that failed to load', () => {
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 123 failed.' })).toBe(true);
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /x.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('both server entries publish the build id, the push carries it, and both screens listen', () => {
    const root = join(__dirname, '../../../..');
    expect(readFileSync(join(root, 'server.mjs'), 'utf8')).toMatch(/globalThis\.__nabyBuildId = id/);
    expect(readFileSync(join(root, '../electron/next-server.ts'), 'utf8')).toMatch(/publishBuildId\(join\(shellDir/);
    expect(readFileSync(join(root, 'src/lib/effect/globalStateHandler.ts'), 'utf8')).toMatch(/buildId \? \{ buildId \} : \{\}/);
    expect(readFileSync(join(root, 'packages/feature/workspace/src/client/Workspace.tsx'), 'utf8')).toMatch(/useReloadOnNewBuild\(\);/);
    expect(readFileSync(join(root, 'src/app/m/MobileClient.tsx'), 'utf8')).toMatch(/useReloadOnNewBuild\(\);/);
  });
});
