// packages/feature/agent/src/server/lib/speechCorrection.ts
//
// THE SPEECH CORRECTION CALL (specs/speech-input.md §5).
//
// A dictated message is corrected by Haiku before it is sent: recognition errors
// only, never meaning. The runtime owns the rules (runtime/speech-correction.ts:
// prompt, parse, verdict); this owns what only the shell can do — choose a
// backend, drive it, gather context from the store, and log the spend.
//
// THE MODEL IS FIXED, THE PROVIDER IS NOT CHOSEN BY THE USER. Unlike the naby
// layer (which follows the user's judge provider), this call is pinned to Haiku:
// it is a mechanical fix that must be fast, and only Claude is on the table. So:
//
//   1. an Anthropic API key (the default `anthropic` profile, vault or env) →
//      `claude-haiku-5-5` through the ai-sdk engine;
//   2. else a Claude sign-in → the Agent SDK, `haiku` alias, toolless;
//   3. else nothing: the message goes as dictated, status `skipped`.
//
// It drives the engine directly, not `runTurn`, for the reason voice.ts gives:
// this prompt must not appear in the user's transcript or usage table. The
// activity log row is where its cost is counted.
//
// IT CANNOT FAIL A SEND. Every path returns a text — the correction or the
// original — and a status the chat shows (§5.7).

import { basename } from 'node:path';
import {
  AiSdkEngine,
  apiKeyCredential,
  buildSpeechCorrectionPrompt,
  ClaudeAgentSdkEngine,
  correctionStatus,
  gatherSkillCandidates,
  isClaudeAgentSdkAvailable,
  logActivity,
  makeModelResolver,
  mergeGlossary,
  parseGlossary,
  parseSpeechCorrection,
  resolveProviderCredential,
  verifySpeechCorrection,
  SPEECH_CONTEXT_TURNS,
  SPEECH_CORRECTION_MODEL,
  SPEECH_CORRECTION_SDK_MODEL,
  SPEECH_CORRECTION_TIMEOUT_MS,
  type Engine,
  type ModelSelection,
  type RecentTurn,
  type SpeechCorrectionStatus,
  type Store,
  type Usage,
} from '../../../../../../../dist/naby-runtime.mjs';

/** Settings row holding the user's glossary (`[{written, heard?}]`). */
export const SPEECH_GLOSSARY_KEY = 'speech.glossary';
/** Settings row: '0' turns correction off (settings › 음성, S4). */
export const SPEECH_CORRECTION_ENABLED_KEY = 'speech.correction';

/** A well-formed `speech` field from a request body, or undefined. */
export function speechMetaFrom(v: unknown): { raw: string; status: SpeechCorrectionStatus } | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const { raw, status } = v as { raw?: unknown; status?: unknown };
  if (typeof raw !== 'string' || !raw || raw.length > 8_000) return undefined;
  if (status !== 'applied' && status !== 'unchanged' && status !== 'fallback' && status !== 'skipped') return undefined;
  return { raw, status };
}

export type SpeechCorrectionResult = {
  /** What to send: the correction, or the dictated text. */
  text: string;
  status: SpeechCorrectionStatus;
  /** Why a correction was not used (log and debugging; not shown verbatim). */
  reason?: string;
  model?: string;
};

type Backend = { engine: Engine; model: ModelSelection; label: string };

async function resolveBackend(): Promise<Backend | undefined> {
  const res = await resolveProviderCredential({ providerId: 'anthropic', requestedModel: SPEECH_CORRECTION_MODEL });
  if (res.ok && res.value.profile.kind === 'anthropic') {
    const { profile, apiKey } = res.value;
    const base = makeModelResolver([profile], () => apiKeyCredential(apiKey));
    return {
      engine: new AiSdkEngine({ resolveModel: (sel) => base(sel.providerId, sel.model) }),
      model: { providerId: profile.id, model: SPEECH_CORRECTION_MODEL },
      label: 'ai-sdk (anthropic)',
    };
  }
  if (isClaudeAgentSdkAvailable()) {
    return {
      engine: new ClaudeAgentSdkEngine({ toolless: true }),
      model: { providerId: 'dev-claude', model: SPEECH_CORRECTION_SDK_MODEL },
      label: 'claude-agent-sdk (subscription)',
    };
  }
  return undefined;
}

async function callBackend(
  backend: Backend,
  prompt: { system: string; user: string },
  signal: AbortSignal,
): Promise<{ text: string; usage: Usage | undefined; model: string | undefined }> {
  let text = '';
  let usage: Usage | undefined;
  let model: string | undefined = backend.model.model;
  for await (const event of backend.engine.run({
    model: backend.model,
    messages: [{ role: 'user', content: prompt.user }],
    system: prompt.system,
    toolSchemas: [],
    gate: async () => ({ behavior: 'deny' as const, reason: 'speech correction runs without tools' }),
    executors: {},
    signal,
  })) {
    if (event.kind === 'init' && event.model) model = event.model;
    else if (event.kind === 'text' && event.role === 'assistant' && !event.partial) text += event.text;
    else if (event.kind === 'result') {
      usage = event.usage;
      if (event.contextModel) model = event.contextModel;
    }
  }
  return { text, usage, model };
}

/** The last few user/assistant lines of the session, oldest first. */
function recentTurns(store: Pick<Store, 'getMessages'>, sessionId: string | undefined): RecentTurn[] {
  if (!sessionId) return [];
  try {
    const out: RecentTurn[] = [];
    for (const m of store.getMessages(sessionId)) {
      if ((m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim()) {
        out.push({ role: m.role, text: m.content });
      }
    }
    return out.slice(-SPEECH_CONTEXT_TURNS * 2);
  } catch {
    return [];
  }
}

/**
 * The glossary's automatic half (§5.6): names the user is likely to say and the
 * recogniser cannot spell — the project folder, the enabled skills, the MCP
 * servers. Best effort: a store that cannot list them contributes nothing.
 */
export function automaticSpeechTerms(store: Partial<Pick<Store, 'listHarness' | 'listMcpEntries'>>, cwd?: string): string[] {
  const terms: string[] = [];
  if (cwd) terms.push(basename(cwd));
  try {
    if (store.listHarness) {
      for (const item of gatherSkillCandidates(store as Store, { userText: '', tokenBudget: 0, ...(cwd ? { cwd } : {}) })) {
        terms.push(item.name);
      }
    }
  } catch {
    // skills are a nicety here
  }
  try {
    for (const e of store.listMcpEntries?.() ?? []) terms.push(e.name);
  } catch {
    // so are MCP names
  }
  return terms;
}

export type SpeechCorrectionDeps = {
  store: Pick<Store, 'getMessages' | 'getSetting'> & Partial<Pick<Store, 'listHarness' | 'listMcpEntries'>>;
  /** Overridable in tests. */
  resolve?: () => Promise<Backend | undefined>;
  timeoutMs?: number;
};

export async function correctSpeechTranscript(
  input: { text: string; sessionId?: string; cwd?: string },
  deps: SpeechCorrectionDeps,
): Promise<SpeechCorrectionResult> {
  const original = input.text;
  if (!original.trim()) return { text: original, status: 'skipped', reason: 'empty' };
  try {
    if (deps.store.getSetting(SPEECH_CORRECTION_ENABLED_KEY) === '0') {
      return { text: original, status: 'skipped', reason: 'disabled' };
    }
    const backend = await (deps.resolve ?? resolveBackend)();
    if (!backend) return { text: original, status: 'skipped', reason: 'no Claude credential' };

    const glossary = mergeGlossary(
      parseGlossary(deps.store.getSetting(SPEECH_GLOSSARY_KEY)),
      automaticSpeechTerms(deps.store, input.cwd),
    );
    const prompt = buildSpeechCorrectionPrompt({
      transcript: original,
      glossary,
      recent: recentTurns(deps.store, input.sessionId),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? SPEECH_CORRECTION_TIMEOUT_MS);
    const started = Date.now();
    let reply: Awaited<ReturnType<typeof callBackend>>;
    try {
      reply = await callBackend(backend, prompt, controller.signal);
    } catch (e) {
      const reason = controller.signal.aborted ? 'timeout' : `error: ${(e as Error).message}`;
      logActivity('speech_correction', { sessionId: input.sessionId, status: 'fallback', reason, backend: backend.label });
      return { text: original, status: 'fallback', reason };
    } finally {
      clearTimeout(timer);
    }

    const corrected = parseSpeechCorrection(reply.text);
    const verdict = corrected === undefined ? { ok: false as const, reason: 'no <corrected> block' } : verifySpeechCorrection(original, corrected);
    const status: SpeechCorrectionStatus = verdict.ok ? correctionStatus(original, corrected!) : 'fallback';
    const text = verdict.ok ? corrected! : original;
    logActivity('speech_correction', {
      sessionId: input.sessionId,
      status,
      ...(verdict.ok ? {} : { reason: verdict.reason }),
      backend: backend.label,
      ...(reply.model ? { model: reply.model } : {}),
      ms: Date.now() - started,
      before: original,
      after: text,
      ...(reply.usage
        ? {
            inputTokens: reply.usage.inputTokens ?? 0,
            outputTokens: reply.usage.outputTokens ?? 0,
            cachedInputTokens: reply.usage.cachedInputTokens ?? 0,
          }
        : {}),
    });
    return verdict.ok
      ? { text, status, ...(reply.model ? { model: reply.model } : {}) }
      : { text, status, reason: verdict.reason };
  } catch (e) {
    // The case nobody thought of still sends what the user said.
    return { text: original, status: 'fallback', reason: `error: ${(e as Error).message}` };
  }
}
