// packages/feature/agent/src/server/lib/embeddingWorkerSource.ts
//
// The embedding model's worker thread, as source text for `new Worker(src, { eval: true })`.
//
// WHY A WORKER (specs/memory-pages.md §9a, R55a): run in the app server's own
// thread, onnxruntime-web's WASM heap and the parsed tokenizer added ~500 MB to
// the main process for the app's whole life, and every embedding (~25 ms)
// blocked the server's event loop. In a worker the model costs ~120 MB and the
// loop stays free.
//
// WHY SOURCE TEXT: a separate worker file would be one more path to resolve in
// the packaged app (asar, the Next bundle freezing import.meta.url — see
// specs/packaging-path-resolution.md). The parent resolves every path with the
// packaging rule and hands them over in workerData; this code only imports
// absolute file URLs, which works from inside app.asar.
//
// Protocol: parent → { id, text }; worker → { id, vector } (Float32Array, mean
// pooled, not normalized) or { id, error }. Once at start: { type: 'ready' } or
// { type: 'boot-error', error }.

export type EmbeddingWorkerData = {
  ortEntry: string;
  tokenizersEntry: string;
  wasmPath: string;
  modelPath: string;
  tokenizerJson: string;
  tokenizerConfig: string;
  maxTokens: number;
};

export const EMBEDDING_WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const message = (e) => (e && e.message) || String(e);

async function boot() {
  const ort = await import(pathToFileURL(workerData.ortEntry).href);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = readFileSync(workerData.wasmPath);
  const { Tokenizer } = await import(pathToFileURL(workerData.tokenizersEntry).href);
  const tok = new Tokenizer(
    JSON.parse(readFileSync(workerData.tokenizerJson, 'utf8')),
    JSON.parse(readFileSync(workerData.tokenizerConfig, 'utf8')),
  );
  const session = await ort.InferenceSession.create(readFileSync(workerData.modelPath), { executionProviders: ['wasm'] });
  return { ort, tok, session };
}

async function embed(m, text) {
  const ids = m.tok.encode(text).ids.slice(0, workerData.maxTokens);
  const n = Math.max(1, ids.length);
  const feeds = {
    input_ids: new m.ort.Tensor('int64', BigInt64Array.from(ids.map((x) => BigInt(x))), [1, n]),
    attention_mask: new m.ort.Tensor('int64', BigInt64Array.from(Array.from({ length: n }, () => 1n)), [1, n]),
  };
  if (m.session.inputNames.includes('token_type_ids')) feeds.token_type_ids = new m.ort.Tensor('int64', new BigInt64Array(n), [1, n]);
  const out = (await m.session.run(feeds))[m.session.outputNames[0]];
  const dim = out.dims[out.dims.length - 1];
  const v = new Float32Array(dim);
  for (let i = 0; i < n; i += 1) for (let d = 0; d < dim; d += 1) v[d] += out.data[i * dim + d];
  for (let d = 0; d < dim; d += 1) v[d] /= n;
  return v;
}

const ready = boot();
ready.then(
  () => parentPort.postMessage({ type: 'ready' }),
  (e) => parentPort.postMessage({ type: 'boot-error', error: message(e) }),
);
parentPort.on('message', async (req) => {
  try {
    const v = await embed(await ready, req.text);
    parentPort.postMessage({ id: req.id, vector: v }, [v.buffer]);
  } catch (e) {
    parentPort.postMessage({ id: req.id, error: message(e) });
  }
});
`;
