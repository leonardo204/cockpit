// packages/feature/agent/src/server/lib/agyConnection.ts
//
// THE ANTIGRAVITY CLI CONNECTION (specs/agy-subagent.md §4.1, §4.2).
//
// The user installs agy and signs in themselves; Settings only CONNECTS it
// (2026-12-03 user rule): this module remembers where the binary is (if the
// user set a path), reads the connection status (cached a minute — each check
// launches `agy acp` once), and runs the connection test. There is no separate
// on/off switch — a participant whose runner is agy is the user's choice to use
// it. The runtime does the talking (`probeAgy`, `testAgy`).
//
// agy is a PARTICIPANT RUNNER only — never the main engine, never a one-shot
// LLM call (§1). `agyRunnerFor` is the one place a speech asks "may this
// participant run on agy right now?".

import {
  findAgyBinary,
  probeAgy,
  testAgy,
  type AgyStatus,
  type AgyTestResult,
  type Store,
} from '../../../../../../../dist/naby-runtime.mjs';

export const AGY_BINARY_PATH_KEY = 'agy.binaryPath';

export type AgySettings = {
  /** A path the user set; '' = find it (PATH, then the installer's location). */
  binaryPath: string;
};

export function readAgySettings(store: Pick<Store, 'getSetting'>): AgySettings {
  return {
    binaryPath: (store.getSetting(AGY_BINARY_PATH_KEY) ?? '').trim(),
  };
}

export function writeAgySettings(
  store: Pick<Store, 'getSetting' | 'setSetting'>,
  input: { binaryPath?: string },
): AgySettings {
  if (typeof input.binaryPath === 'string') {
    store.setSetting(AGY_BINARY_PATH_KEY, input.binaryPath.trim());
    statusCache.value = undefined;
  }
  return readAgySettings(store);
}

const STATUS_TTL_MS = 60_000;

/** Pinned on globalThis so a dev hot reload does not fork it. */
const statusCache: { value?: { at: number; key: string; status: AgyStatus }; inflight?: Promise<AgyStatus> } =
  ((globalThis as Record<string, unknown>).__nabyAgyStatus as typeof statusCache | undefined) ??
  ((globalThis as Record<string, unknown>).__nabyAgyStatus = {});

/** The connection status, at most a minute old unless `refresh`. */
export async function agyStatus(
  store: Pick<Store, 'getSetting'>,
  opts?: { refresh?: boolean; probe?: typeof probeAgy; now?: () => number },
): Promise<AgyStatus> {
  const now = opts?.now ?? Date.now;
  const { binaryPath } = readAgySettings(store);
  const key = binaryPath;
  const cached = statusCache.value;
  if (!opts?.refresh && cached && cached.key === key && now() - cached.at < STATUS_TTL_MS) return cached.status;
  if (statusCache.inflight) return statusCache.inflight;
  const probe = opts?.probe ?? probeAgy;
  statusCache.inflight = probe(binaryPath ? { override: binaryPath } : undefined)
    .then((status) => {
      statusCache.value = { at: now(), key, status };
      return status;
    })
    .finally(() => {
      statusCache.inflight = undefined;
    });
  return statusCache.inflight;
}

/** Forget the cached status (tests, and after the user says they signed in). */
export function clearAgyStatusCache(): void {
  statusCache.value = undefined;
}

/** The connection test (§4.2). `reply` sends one tiny prompt — it costs a little quota. */
export async function runAgyTest(
  store: Pick<Store, 'getSetting'>,
  opts?: { reply?: boolean; test?: typeof testAgy },
): Promise<AgyTestResult> {
  const { binaryPath } = readAgySettings(store);
  const result = await (opts?.test ?? testAgy)({
    ...(binaryPath ? { override: binaryPath } : {}),
    reply: opts?.reply !== false,
  });
  clearAgyStatusCache();
  return result;
}

export type AgyRunner = { ok: true; binary: string } | { ok: false; reason: string };

/**
 * May a participant speak on agy now? Needs the binary.
 * Sign-in is NOT re-checked here (that would launch agy twice per speech); a
 * signed-out agy fails the speech with agy's own message, which says so.
 */
export function agyRunnerFor(
  store: Pick<Store, 'getSetting'>,
  find: typeof findAgyBinary = findAgyBinary,
): AgyRunner {
  const s = readAgySettings(store);
  const binary = find(s.binaryPath ? { override: s.binaryPath } : undefined);
  if (!binary) {
    return {
      ok: false,
      reason: s.binaryPath
        ? `Antigravity CLI was not found at ${s.binaryPath}.`
        : 'Antigravity CLI (agy) is not installed — Settings → AI providers → External agent.',
    };
  }
  return { ok: true, binary };
}
