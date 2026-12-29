import { describe, it, expect, afterAll } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getStore } from '../engines/naby';
import {
  disableEmbeddings,
  downloadModel,
  embeddingsView,
  enableEmbeddings,
  modelDir,
  modelFilesReady,
  embeddingModelLoaded,
  embeddingWorkerEntries,
  ortWasmCandidates,
  retryEmbeddings,
  semanticScores,
  unloadEmbeddingModel,
} from './memoryEmbeddings';
import { embeddingModel, migrateMemoryToPages, MEMORY_PAGES_MIGRATED_KEY } from '../../../../../../../dist/naby-runtime.mjs';

/**
 * memory-pages §9a — the embedding engine.
 *
 * The download is tested with a fake fetch (checksum refusal). The REAL model
 * run needs the model files: set NABY_TEST_EMBED_MODEL_DIR to a folder holding
 * model.onnx, tokenizer.json and tokenizer_config.json of bekko-embedding-v1-a8m
 * to run it; it is skipped otherwise (the files are 164 MB).
 */

const home = mkdtempSync(join(tmpdir(), 'naby-embed-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('model download', () => {
  it('refuses a file whose checksum does not match, and keeps no partial file', async () => {
    const dir = join(home, 'm1');
    const body = new TextEncoder().encode('not the model');
    const fakeFetch = (async () => new Response(body)) as unknown as typeof fetch;
    await expect(downloadModel(embeddingModel(), dir, fakeFetch)).rejects.toThrow(/checksum/);
    expect(modelFilesReady(embeddingModel(), dir)).toBe(false);
  });

  it('finds the onnxruntime-web wasm in this install', () => {
    expect(ortWasmCandidates().some((p) => require('node:fs').existsSync(p))).toBe(true);
  });

  it('finds the worker thread\'s ESM entries next to that wasm (R55a)', () => {
    const fs = require('node:fs');
    const wasm = ortWasmCandidates().find((p) => fs.existsSync(p))!;
    const e = embeddingWorkerEntries(wasm);
    expect(fs.existsSync(e.ortEntry)).toBe(true);
    expect(fs.existsSync(e.tokenizersEntry)).toBe(true);
  });
});

describe('retry', () => {
  it('with the model files missing it reports an error and does not download', async () => {
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (u: unknown) => {
      calls.push(String(u));
      throw new Error('no network in tests');
    }) as typeof fetch;
    try {
      const st = await retryEmbeddings(getStore());
      expect(st.state).toBe('error');
      expect(st.error).toMatch(/download the model again/);
      expect(calls).toHaveLength(0);
    } finally {
      globalThis.fetch = realFetch;
      await disableEmbeddings(getStore());
    }
  });
});

const realDir = process.env.NABY_TEST_EMBED_MODEL_DIR;

describe.runIf(!!realDir)('the real model (opt-in)', () => {
  it('turns on from local files, indexes, and ranks the slide memory first for a related Korean query', async () => {
    const store = getStore();
    // The model goes where the engine looks: the test database's home.
    const dest = modelDir(embeddingModel());
    mkdirSync(dest, { recursive: true });
    for (const f of embeddingModel().files) cpSync(join(realDir!, f.name), join(dest, f.name));
    store.setSetting(MEMORY_PAGES_MIGRATED_KEY, '');
    migrateMemoryToPages(store, { force: true });
    const put = (value: string) =>
      store.putMemory({ scope: 'user', scopeKey: 'local', type: 'semantic', key: `e-${Math.random()}`, value, provenance: { source: 'user', basisKind: 'stated', evidenceQuote: 'x' }, confidence: 1, requestedStatus: 'confirmed' } as never);
    const slide = put('슬라이드 덱은 한 장에 빨간 강조색 하나만 쓴다');
    const trip = put('여행 일정에는 주차 정보를 넣는다');
    const commit = put('커밋은 요청할 때만 한다');
    expect(modelFilesReady()).toBe(true);
    await enableEmbeddings(store);
    for (let i = 0; i < 600 && embeddingsView(store).state !== 'ready'; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      if (i % 50 === 0) console.log('status', JSON.stringify({ ...embeddingsView(store), model: undefined }));
    }
    expect(embeddingsView(store).state).toBe('ready');
    const scores = await semanticScores(store, '프레젠테이션 슬라이드 색상 규칙');
    const ours = new Set([slide.id, trip.id, commit.id]);
    const best = [...(scores ?? new Map()).entries()].filter(([id]) => ours.has(id)).sort((a, b) => b[1] - a[1])[0]?.[0];
    console.log('scores', JSON.stringify([slide, trip, commit].map((f) => [f.value.slice(0, 12), scores?.get(f.id)])));
    expect(best).toBe(slide.id);
    expect(embeddingsView(store).lastSearchMs).toBeGreaterThanOrEqual(0);
    // R55a: unloaded when idle, the status stays ready and the next search loads it again.
    expect(embeddingModelLoaded()).toBe(true);
    expect(await unloadEmbeddingModel()).toBe(true);
    expect(embeddingModelLoaded()).toBe(false);
    expect(embeddingsView(store).state).toBe('ready');
    const again = await semanticScores(store, '프레젠테이션 슬라이드 색상 규칙');
    expect(again?.get(slide.id)).toBeCloseTo(scores!.get(slide.id)!, 5);
    expect(embeddingModelLoaded()).toBe(true);
    await disableEmbeddings(store);
    expect(embeddingModelLoaded()).toBe(false);
    expect(embeddingsView(store).state).toBe('off');
    rmSync(dest, { recursive: true, force: true });
  }, 120_000);
});
void writeFileSync;
