// packages/feature/agent/src/server/lib/memoryEmbeddings.ts
//
// SEMANTIC SEARCH OVER MEMORY — the engine (specs/memory-pages.md §9a, MP-M3b).
//
// Runs the embedding model (bekko-embedding-v1-a8m, ONNX) with onnxruntime-web's
// WASM backend: no native binary, so the same code runs on macOS and Windows.
// The wasm bytes are read with fs and handed over (`env.wasm.wasmBinary`), which
// also works from inside the packaged app's asar.
//
// THE MODEL IS DOWNLOADED ON REQUEST (R56): Settings › Memory › "turn on" fetches
// its three files (≈164 MB) into `~/.naby/models/<id>/`, each checked against a
// pinned sha256. Nothing is downloaded until the user asks.
//
// ONE PROCESS, ITS OWN THREAD. The model runs in the app server's process
// (deviation from R55's memory process): the turn needs a query embedding on its
// way in, and two processes would load the model twice. Inside that process it
// runs on a worker thread (R55a, embeddingWorkerSource.ts): on the server's own
// thread it held ~500 MB for the app's life and blocked the event loop for every
// embedding. Indexing is incremental and polite — one text at a time, a pause
// between texts, and none while a turn is running.
//
// STATUS IS ALWAYS VISIBLE (R58a): off / downloading / indexing / ready /
// degraded / error, with the reason; a self-check at start and every 6 hours;
// errors back off 1 → 30 minutes; the lexical ranking carries on meanwhile.

import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import {
  embeddingModel,
  embeddingRetryDelayMs,
  embeddingWork,
  modelBytes,
  nabyHomeDir,
  normalize,
  readEmbeddingsEnabled,
  scoreEmbeddings,
  selfCheckProblem,
  topScores,
  MEMORY_EMBEDDINGS_ENABLED_KEY,
  MEMORY_EMBEDDINGS_MODEL_KEY,
  type EmbeddingModel,
  type EmbeddingStatus,
  type MemoryEmbedding,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';
import { anyRunActive } from '../sessionRunHub';
import { EMBEDDING_WORKER_SOURCE, type EmbeddingWorkerData } from './embeddingWorkerSource';

const SELF_CHECK_EVERY_MS = 6 * 3_600_000;
const INDEX_PAUSE_MS = 40;
const INDEX_TICK_MS = 120_000;
/** Unload the model after this long unused (R55a): a loaded model holds ~700 MB. */
export const EMBED_IDLE_MS = 5 * 60_000;

/** The loaded model: a worker thread that embeds one text at a time. */
type Loaded = {
  model: EmbeddingModel;
  /** Mean-pooled, not yet normalized. */
  embed: (text: string) => Promise<Float32Array>;
  close: () => Promise<void>;
};

type EngineState = {
  status: EmbeddingStatus;
  loaded?: Loaded;
  loading?: Promise<Loaded>;
  indexing?: Promise<void>;
  timer?: ReturnType<typeof setInterval>;
  lastCheckAt?: number;
  consecutiveErrors: number;
  todayKey?: string;
  storeRef?: Store;
  abortDownload?: AbortController;
};

/** Pinned on globalThis so a dev hot reload does not fork it. */
const S: EngineState =
  ((globalThis as Record<string, unknown>).__nabyEmbeddings as EngineState | undefined) ??
  ((globalThis as Record<string, unknown>).__nabyEmbeddings = {
    status: { state: 'off', model: embeddingModel().label, bytes: modelBytes(embeddingModel()) },
    consecutiveErrors: 0,
  } as EngineState);

export function modelDir(model: EmbeddingModel = embeddingModel(), home: string = nabyHomeDir()): string {
  return join(home, 'models', model.id.replace(/[^\w.@-]+/g, '_'));
}

function setStatus(patch: Partial<EmbeddingStatus>): void {
  const before = S.status.state;
  S.status = { ...S.status, ...patch };
  if (patch.state && patch.state !== 'error') delete S.status.error;
  if (before === 'ready' && patch.state === 'error') S.status.errorSeq = (S.status.errorSeq ?? 0) + 1;
}

function countToday(n: number): void {
  const key = new Date().toDateString();
  if (S.todayKey !== key) {
    S.todayKey = key;
    S.status.today = 0;
  }
  S.status.today = (S.status.today ?? 0) + n;
}

export function embeddingStatus(): EmbeddingStatus {
  return { ...S.status };
}

/** The model files are present and match their pinned hashes. */
export function modelFilesReady(model: EmbeddingModel = embeddingModel(), dir = modelDir(model)): boolean {
  return model.files.every((f) => {
    const p = join(dir, f.name);
    return existsSync(p) && statSync(p).size === f.bytes;
  });
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Download the model files (R56), reporting progress; each file is written to
 *  a `.part` file, checked against its sha256, then renamed. */
export async function downloadModel(model: EmbeddingModel = embeddingModel(), dir = modelDir(model), fetchImpl: typeof fetch = fetch): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const total = modelBytes(model);
  let done = 0;
  const abort = new AbortController();
  S.abortDownload = abort;
  setStatus({ state: 'downloading', progress: 0 });
  try {
  for (const f of model.files) {
    const dest = join(dir, f.name);
    if (existsSync(dest) && statSync(dest).size === f.bytes && sha256File(dest) === f.sha256) {
      done += f.bytes;
      setStatus({ progress: done / total });
      continue;
    }
    const res = await fetchImpl(f.url, { signal: abort.signal });
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status}) for ${f.name}`);
    const part = `${dest}.part`;
    const out = createWriteStream(part);
    const hash = createHash('sha256');
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      hash.update(value);
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      done += value.byteLength;
      setStatus({ progress: Math.min(1, done / total) });
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    const got = hash.digest('hex');
    if (got !== f.sha256) {
      rmSync(part, { force: true });
      throw new Error(`the downloaded ${f.name} does not match its checksum`);
    }
    renameSync(part, dest);
  }
  } catch (e) {
    // The caller reports the failure; the status must not stay "downloading".
    setStatus({ state: 'off', progress: undefined });
    throw e;
  } finally {
    S.abortDownload = undefined;
  }
}

const ORT_WASM = 'ort-wasm-simd-threaded.wasm';

/**
 * Where onnxruntime-web's wasm is, in the packaging rule's order
 * (packaging-path-resolution §2): `NABY_APP_ROOT/shell/node_modules`, then
 * `COCKPIT_ROOT/node_modules`, and only then this module's own location (which
 * the Next bundle freezes to the build machine). Never `process.cwd()`.
 */
export function ortWasmCandidates(): string[] {
  const rel = ['onnxruntime-web', 'dist', ORT_WASM];
  const out: string[] = [];
  const add = (p: string) => {
    if (!out.includes(p)) out.push(p);
  };
  if (process.env.NABY_APP_ROOT) add(join(process.env.NABY_APP_ROOT, 'shell', 'node_modules', ...rel));
  if (process.env.COCKPIT_ROOT) add(join(process.env.COCKPIT_ROOT, 'node_modules', ...rel));
  let dir: string | undefined;
  try {
    dir = dirname(fileURLToPath(import.meta.url));
  } catch {
    dir = undefined;
  }
  for (let i = 0; dir !== undefined && i < 10; i += 1) {
    add(join(dir, 'node_modules', ...rel));
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

/**
 * onnxruntime-web's and the tokenizer's ESM entries, next to the wasm the
 * packaging rule found (`<node_modules>/onnxruntime-web/dist/<wasm>`): the
 * worker cannot use the Next bundle's module resolution.
 */
export function embeddingWorkerEntries(wasmPath: string): { ortEntry: string; tokenizersEntry: string } {
  const nodeModules = dirname(dirname(dirname(wasmPath)));
  return {
    ortEntry: join(nodeModules, 'onnxruntime-web', 'dist', 'ort.wasm.bundle.min.mjs'),
    tokenizersEntry: join(nodeModules, '@huggingface', 'tokenizers', 'dist', 'tokenizers.mjs'),
  };
}

/** Start the model's worker and wait until it has loaded the model. */
function spawnEmbedder(model: EmbeddingModel, data: EmbeddingWorkerData): Promise<Loaded> {
  return new Promise<Loaded>((resolve, reject) => {
    const worker = new Worker(EMBEDDING_WORKER_SOURCE, { eval: true, workerData: data });
    worker.unref(); // never holds a server shutdown
    const pending = new Map<number, { ok: (v: Float32Array) => void; no: (e: Error) => void }>();
    let nextId = 0;
    let booted = false;
    let dead: Error | undefined;
    let lastUse = Date.now();
    // Unload when unused: terminating the worker gives its memory back to the
    // OS (measured: ~990 MB → ~240 MB process footprint), a released session
    // inside a live worker does not. Never while a request or an index pass runs.
    const idle = setInterval(() => {
      if (dead || pending.size > 0 || Date.now() - lastUse < EMBED_IDLE_MS) return;
      if (S.loaded === loaded) void unloadEmbeddingModel();
    }, Math.min(60_000, EMBED_IDLE_MS));
    idle.unref?.();
    const loaded: Loaded = {
      model,
      embed: (text) =>
        dead
          ? Promise.reject(dead)
          : new Promise<Float32Array>((ok, no) => {
              const id = ++nextId;
              lastUse = Date.now();
              pending.set(id, { ok, no });
              worker.postMessage({ id, text });
            }),
      close: async () => {
        dead ??= new Error('the embedding model was unloaded');
        clearInterval(idle);
        await worker.terminate();
      },
    };
    const die = (e: Error) => {
      clearInterval(idle);
      dead ??= e;
      for (const p of pending.values()) p.no(e);
      pending.clear();
      if (!booted) reject(e);
      // A model that dies after loading reads as an error; the timed retry reloads it.
      else if (S.loaded === loaded) fail(e.message);
    };
    worker.on('message', (m: { type?: string; error?: string; id?: number; vector?: Float32Array }) => {
      if (m.type === 'ready') {
        booted = true;
        resolve(loaded);
        return;
      }
      if (m.type === 'boot-error') {
        die(new Error(m.error ?? 'the embedding model did not load'));
        void worker.terminate();
        return;
      }
      const p = m.id === undefined ? undefined : pending.get(m.id);
      if (!p) return;
      pending.delete(m.id!);
      if (m.vector) p.ok(m.vector);
      else p.no(new Error(m.error ?? 'embedding failed'));
    });
    worker.on('error', (e) => die(e instanceof Error ? e : new Error(String(e))));
    worker.on('exit', (code) => die(new Error(`the embedding worker stopped (exit ${code})`)));
  });
}

/** Load the runtime and the model (lazily, once). */
async function load(model: EmbeddingModel = embeddingModel()): Promise<Loaded> {
  if (S.loaded && S.loaded.model.id === model.id) return S.loaded;
  if (S.loading) return S.loading;
  S.loading = (async () => {
    const dir = modelDir(model);
    if (!modelFilesReady(model, dir)) throw new Error('the model files are missing or damaged — download them again');
    const wasmPath = ortWasmCandidates().find((p) => existsSync(p));
    if (!wasmPath) throw new Error('the embedding runtime (onnxruntime-web) is missing from this install');
    const entries = embeddingWorkerEntries(wasmPath);
    if (!existsSync(entries.ortEntry) || !existsSync(entries.tokenizersEntry)) {
      throw new Error('the embedding runtime (onnxruntime-web or the tokenizer) is incomplete in this install');
    }
    const previous = S.loaded;
    S.loaded = undefined;
    void previous?.close().catch(() => undefined);
    const loaded = await spawnEmbedder(model, {
      ...entries,
      wasmPath,
      modelPath: join(dir, 'model.onnx'),
      tokenizerJson: join(dir, 'tokenizer.json'),
      tokenizerConfig: join(dir, 'tokenizer_config.json'),
      maxTokens: model.maxTokens,
    });
    S.loaded = loaded;
    return loaded;
  })().finally(() => {
    S.loading = undefined;
  });
  return S.loading;
}

/** Whether the model is loaded right now (it is unloaded after EMBED_IDLE_MS unused). */
export function embeddingModelLoaded(): boolean {
  return S.loaded !== undefined;
}

/** Unload the model now, unless an index pass is using it. The status stays as
 *  it is: the next search or index pass loads it again. */
export async function unloadEmbeddingModel(): Promise<boolean> {
  const l = S.loaded;
  if (!l || S.indexing || S.loading) return false;
  S.loaded = undefined;
  await l.close().catch(() => undefined);
  return true;
}

/**
 * The id of the model that would embed right now, or undefined when semantic
 * search is not usable. NEVER loads it: periodic work asks this first, so that
 * looking for something to embed does not itself keep the model in memory.
 */
export function usableEmbeddingModelId(): string | undefined {
  const st = S.status.state;
  if (st !== 'ready' && st !== 'degraded' && st !== 'indexing') return undefined;
  if (S.loaded) return S.loaded.model.id;
  const store = S.storeRef;
  if (store && !readEmbeddingsEnabled(store)) return undefined;
  return embeddingModel(store?.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY)).id;
}

/** The model for a search or an index pass, loading it again if it was unloaded
 *  while idle. Undefined when semantic search is not usable right now. */
async function usableModel(): Promise<Loaded | undefined> {
  const st = S.status.state;
  if (st !== 'ready' && st !== 'degraded' && st !== 'indexing') return undefined;
  if (S.loaded) return S.loaded;
  const store = S.storeRef;
  if (store && !readEmbeddingsEnabled(store)) return undefined;
  try {
    return await load(embeddingModel(store?.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY)));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return undefined;
  }
}

/** Embed one text → unit vector (mean pooling over the tokens, in the worker). */
async function embedWith(l: Loaded, text: string): Promise<Float32Array> {
  const v = await l.embed(text);
  if (!normalize(v)) throw new Error('the model returned an empty vector');
  return v;
}

/** R58a: one short text; right size, finite, under 5 s. */
async function selfCheck(l: Loaded): Promise<string | undefined> {
  const t0 = Date.now();
  let v: Float32Array | undefined;
  try {
    v = await embedWith(l, 'naby self check — 나비 자가 점검');
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  S.lastCheckAt = Date.now();
  return selfCheckProblem(v, l.model.dims, Date.now() - t0);
}

function fail(reason: string): void {
  S.consecutiveErrors += 1;
  const retryAt = Date.now() + embeddingRetryDelayMs(S.consecutiveErrors);
  setStatus({ state: 'error', error: reason, retryAt });
  void S.loaded?.close().catch(() => undefined);
  S.loaded = undefined;
  console.warn(`[embeddings] ${reason} — lexical search only; retry at ${new Date(retryAt).toISOString()}`);
}

/** Bring it up: load, self-check, then index. Never throws. */
async function start(store: Store): Promise<void> {
  S.storeRef = store;
  const model = embeddingModel(store.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY));
  // Loading and the first index pass read as "indexing" until ready.
  setStatus({ model: model.label, bytes: modelBytes(model), state: 'indexing', progress: undefined });
  try {
    const l = await load(model);
    const problem = await selfCheck(l);
    if (problem) return fail(problem);
    S.consecutiveErrors = 0;
    // Embeddings of another model are useless once the model changed (R58).
    store.deleteMemoryEmbeddings({ exceptModelId: model.id });
    void indexPass(store);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  ensureTimer(store);
}

function ensureTimer(store: Store): void {
  if (S.timer) return;
  S.timer = setInterval(() => void tick(store), INDEX_TICK_MS);
  S.timer.unref?.();
}

async function tick(store: Store): Promise<void> {
  if (!readEmbeddingsEnabled(store)) return;
  const st = S.status.state;
  if (st === 'error') {
    // The timed retry only re-loads; it never downloads (see retryEmbeddings).
    if ((S.status.retryAt ?? 0) <= Date.now() && modelFilesReady()) await start(store);
    return;
  }
  if (st === 'downloading') return;
  if (S.loaded && Date.now() - (S.lastCheckAt ?? 0) > SELF_CHECK_EVERY_MS) {
    const problem = await selfCheck(S.loaded);
    if (problem) return fail(problem);
  }
  void indexPass(store);
}

/** Embed what is missing or changed, drop what is gone (R58). One at a time,
 *  pausing between texts and while a turn runs. */
function indexPass(store: Store): Promise<void> {
  if (S.indexing) return S.indexing;
  S.indexing = (async () => {
    const st = S.status.state;
    if (st !== 'ready' && st !== 'degraded' && st !== 'indexing') return;
    // Work out what is missing BEFORE loading: an idle-unloaded model is only
    // brought back when there is something to embed.
    const modelId = embeddingModel(store.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY)).id;
    const { todo, gone, total } = embeddingWork(store, modelId);
    for (const g of gone) store.deleteMemoryEmbeddings({ modelId, targetKind: g.kind, targetIds: [g.id] });
    if (todo.length === 0) {
      setStatus({ state: (S.status.failures ?? 0) > 0 ? 'degraded' : 'ready', indexed: total, total });
      return;
    }
    const l = S.loaded ?? (await load(embeddingModel(store.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY))));
    let failures = 0;
    setStatus({ state: 'indexing', indexed: total - todo.length, total, failures: 0 });
    for (const t of todo) {
      while (anyRunActive()) await new Promise((r) => setTimeout(r, 1000));
      try {
        const v = await embedWith(l, `${l.model.passagePrefix}${t.text}`);
        store.putMemoryEmbedding({ targetKind: t.kind, targetId: t.id, modelId: l.model.id, contentHash: t.hash, vector: v });
        countToday(1);
      } catch {
        failures += 1;
      }
      setStatus({ indexed: (S.status.indexed ?? 0) + 1, failures });
      await new Promise((r) => setTimeout(r, INDEX_PAUSE_MS));
      if (!readEmbeddingsEnabled(store) || S.loaded !== l) return;
    }
    setStatus({ state: failures > 0 ? 'degraded' : 'ready', indexed: total, total, failures });
  })()
    .catch((e) => fail(e instanceof Error ? e.message : String(e)))
    .finally(() => {
      S.indexing = undefined;
    });
  return S.indexing;
}

/** At boot: resume when the user had it on. Never throws. */
export function resumeEmbeddings(store: Store): void {
  try {
    if (readEmbeddingsEnabled(store)) void start(store);
  } catch {
    /* never holds the boot */
  }
}

/** Turn on (R56): download if needed, then start. Resolves when started or failed. */
export async function enableEmbeddings(store: Store): Promise<EmbeddingStatus> {
  store.setSetting(MEMORY_EMBEDDINGS_ENABLED_KEY, 'true');
  const model = embeddingModel(store.getSetting(MEMORY_EMBEDDINGS_MODEL_KEY));
  if (!modelFilesReady(model)) {
    try {
      await downloadModel(model);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
      return embeddingStatus();
    }
  }
  void start(store);
  return embeddingStatus();
}

/** Turn off; `removeFiles` deletes the downloaded model too. */
export async function disableEmbeddings(store: Store, removeFiles = false): Promise<EmbeddingStatus> {
  store.setSetting(MEMORY_EMBEDDINGS_ENABLED_KEY, 'false');
  S.abortDownload?.abort();
  try {
    await S.loaded?.close();
  } catch {
    /* already gone */
  }
  S.loaded = undefined;
  if (removeFiles) {
    rmSync(modelDir(), { recursive: true, force: true });
    store.deleteMemoryEmbeddings({});
  }
  S.consecutiveErrors = 0;
  setStatus({ state: 'off', progress: undefined, indexed: undefined, total: undefined, failures: undefined, retryAt: undefined });
  return embeddingStatus();
}

/** Retry now after an error (the status line's button). */
export async function retryEmbeddings(store: Store): Promise<EmbeddingStatus> {
  S.consecutiveErrors = 0;
  // Never a silent 164 MB download: damaged or missing files are an error the
  // user answers with "download the model again".
  if (!modelFilesReady()) {
    fail('the model files are missing or damaged — download the model again');
    return embeddingStatus();
  }
  await start(store);
  return embeddingStatus();
}

/** R59: id → cosine of the query against stored fact and page embeddings, or
 *  undefined when semantic search is not usable right now (lexical only). */
export async function semanticScores(store: Store, query: string): Promise<Map<string, number> | undefined> {
  if (!query.trim()) return undefined;
  const t0 = Date.now();
  const l = await usableModel();
  if (!l) return undefined;
  try {
    const q = await embedWith(l, `${l.model.queryPrefix}${query.slice(0, 2000)}`);
    const scores = scoreEmbeddings(q, store.listMemoryEmbeddings({ modelId: l.model.id }));
    setStatus({ lastSearchAt: Date.now(), lastSearchMs: Date.now() - t0 });
    countToday(1);
    return scores;
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return undefined;
  }
}

/**
 * Embed texts with the model memory search already has loaded, for Teams
 * conversation chunks (teams-graph §5c.3). Same model, same switch: when
 * semantic search is off or broken this answers undefined and Teams search
 * stays lexical. Texts are embedded one by one with a short pause, like the
 * memory index pass, so a backlog never hogs the server's event loop.
 */
export async function embedTextsForTeams(
  texts: string[],
  kind: 'query' | 'passage',
): Promise<{ modelId: string; vectors: Float32Array[] } | undefined> {
  const l = await usableModel();
  if (!l) return undefined;
  const prefix = kind === 'query' ? l.model.queryPrefix : l.model.passagePrefix;
  const vectors: Float32Array[] = [];
  try {
    for (const t of texts) {
      vectors.push(await embedWith(l, `${prefix}${t.slice(0, 6000)}`));
      if (texts.length > 1) await new Promise((r) => setTimeout(r, INDEX_PAUSE_MS));
    }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return undefined;
  }
  return { modelId: l.model.id, vectors };
}

/** For naby_memory_search: the best ids for a query. */
export async function semanticSearch(store: Store, query: string, limit: number): Promise<{ id: string; score: number }[] | undefined> {
  const scores = await semanticScores(store, query);
  return scores ? topScores(scores, limit) : undefined;
}

export type { MemoryEmbedding };

// ---------------------------------------------------------------------------
// `/api/memory` embeddings.* actions (R58a)
// ---------------------------------------------------------------------------

export type EmbeddingsAction =
  | { action: 'embeddings.status' }
  | { action: 'embeddings.enable' }
  | { action: 'embeddings.disable'; removeFiles?: boolean }
  | { action: 'embeddings.retry' };

export function isEmbeddingsAction(action: unknown): action is EmbeddingsAction['action'] {
  return typeof action === 'string' && action.startsWith('embeddings.');
}

export type EmbeddingsView = EmbeddingStatus & { enabled: boolean; filesReady: boolean };

export function embeddingsView(store: Store): EmbeddingsView {
  return { ...embeddingStatus(), enabled: readEmbeddingsEnabled(store), filesReady: modelFilesReady() };
}

/** Enable starts the download in the background and answers at once; the
 *  screen polls the status for progress. */
export async function runEmbeddingsAction(body: EmbeddingsAction, store: Store): Promise<{ ok: true; embeddings: EmbeddingsView } | { ok: false; error: string }> {
  switch (body.action) {
    case 'embeddings.status':
      return { ok: true, embeddings: embeddingsView(store) };
    case 'embeddings.enable':
      void enableEmbeddings(store);
      await new Promise((r) => setTimeout(r, 50));
      return { ok: true, embeddings: embeddingsView(store) };
    case 'embeddings.disable':
      await disableEmbeddings(store, body.removeFiles === true);
      return { ok: true, embeddings: embeddingsView(store) };
    case 'embeddings.retry':
      void retryEmbeddings(store);
      await new Promise((r) => setTimeout(r, 50));
      return { ok: true, embeddings: embeddingsView(store) };
    default:
      return { ok: false, error: 'unknown action' };
  }
}
