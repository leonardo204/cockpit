import { describe, it, expect, beforeEach } from 'vitest';
import { getStore } from '../engines/naby';
import { MEMORY_JOB_EXECUTORS, type MemoryModelPort } from './memoryJobs';
import { runMemoryPagesAction } from './memoryPagesApi';
import {
  MEMORY_FILING_CURSOR_KEY,
  MEMORY_PAGES_MIGRATED_KEY,
  migrateMemoryToPages,
  type MemoryItem,
} from '../../../../../../../dist/naby-runtime.mjs';

/**
 * memory-pages §11 — the filing and journal jobs, driven through the real
 * executors with a scripted model port, on the throwaway database.
 */

let seq = 0;
const fact = (over: Record<string, unknown> = {}): MemoryItem =>
  getStore().putMemory({
    scope: 'user',
    scopeKey: 'local',
    type: 'semantic',
    key: `pj-${Date.now().toString(36)}-${(seq += 1)}`,
    value: `fact ${seq}`,
    provenance: { source: 'user', basisKind: 'stated', evidenceQuote: 'x' },
    confidence: 1,
    requestedStatus: 'confirmed',
    ...over,
  } as never);

function port(answer: (system: string) => string, seen: string[] = []): MemoryModelPort {
  return {
    async call(_target, prompt) {
      seen.push(prompt.system);
      return { text: answer(prompt.system), label: 'fake' };
    },
  };
}

const ctx = (p: MemoryModelPort, now = Date.now()) =>
  ({ store: getStore(), job: { kind: 'filing', reason: 'test', enqueuedAt: now, attempts: 0, notBefore: 0 }, port: p, now }) as never;

beforeEach(() => {
  const s = getStore();
  s.setSetting('memory.learningEnabled', 'true');
  s.setSetting(MEMORY_FILING_CURSOR_KEY, String(Date.now() - 1000));
  s.setSetting(MEMORY_PAGES_MIGRATED_KEY, '');
});

describe('filing job', () => {
  it('asks once, creates the page the model chose and moves the facts; no call when nothing is due', async () => {
    migrateMemoryToPages(getStore(), { force: true });
    const a = fact({ value: 'Report format: conclusion first' });
    const b = fact({ value: 'Report format: sources last' });
    const seen: string[] = [];
    const out = await MEMORY_JOB_EXECUTORS.filing!(
      ctx(
        port(() => JSON.stringify({ assignments: [{ fact: a.id, newPage: { ref: 'n', category: 'concepts', title: '보고서 형식' } }, { fact: b.id, newPageRef: 'n' }] }), seen),
      ),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain('Report format: conclusion first');
    expect(out.counts.pages).toBe(1);
    const page = getStore().listMemoryPages({ category: 'concepts' }).find((p) => p.title === '보고서 형식');
    expect(page).toBeTruthy();
    expect(getStore().listMemoryMemberships([a.id, b.id]).every((m) => m.pageId === page!.id)).toBe(true);
    const again: string[] = [];
    await MEMORY_JOB_EXECUTORS.filing!(ctx(port(() => '{}', again)));
    expect(again).toHaveLength(0);
  });

  it('asks the provider the user picked, not the first stored key (Claude subscription → dev-claude)', async () => {
    // 2026-12-10 field case: a Claude-subscription user with an old Azure
    // profile had every filing and journal call sent to Azure (ENOTFOUND).
    migrateMemoryToPages(getStore(), { force: true });
    fact({ value: 'Prefers tables over lists' });
    const s = getStore();
    const before = s.getSetting('engine.preference');
    s.setSetting('engine.preference', 'dev-claude');
    const targets: unknown[] = [];
    const recording: MemoryModelPort = {
      async call(target) {
        targets.push(target);
        return { text: '{}', label: 'fake' };
      },
    };
    try {
      await MEMORY_JOB_EXECUTORS.filing!(ctx(recording));
    } finally {
      s.setSetting('engine.preference', before ?? '');
    }
    expect(targets).toEqual([{ kind: 'judge', providerId: 'dev-claude' }]);
  });

  it('with filing switched off it does not call the model', async () => {
    migrateMemoryToPages(getStore(), { force: true });
    fact();
    getStore().setSetting('memory.filing.enabled', 'false');
    const seen: string[] = [];
    await MEMORY_JOB_EXECUTORS.filing!(ctx(port(() => '{}', seen)));
    expect(seen).toHaveLength(0);
    getStore().setSetting('memory.filing.enabled', '');
  });
});

describe('journal job', () => {
  it('writes the parsed entries for a quiet session and moves its cursor', async () => {
    migrateMemoryToPages(getStore(), { force: true });
    const sid = getStore().createSession('', 'journal test').sessionId;
    getStore().appendMessage(sid, { role: 'user', content: '금요일에 배포하기로 했어' });
    getStore().appendMessage(sid, { role: 'assistant', content: '알겠습니다.' });
    const seen: string[] = [];
    const out = await MEMORY_JOB_EXECUTORS.journal!(
      ctx(port(() => JSON.stringify({ entries: [{ title: '금요일 배포로 결정', body: '사용자가 금요일 배포를 정했다.' }] }), seen), Date.now() + 11 * 60_000),
    );
    expect(seen.some((s) => s.includes('금요일에 배포하기로 했어'))).toBe(true);
    expect(out.counts.entries).toBeGreaterThanOrEqual(1);
    expect(getStore().listMemoryJournal().some((e) => e.title === '금요일 배포로 결정' && e.sessionId === sid)).toBe(true);
    const again: string[] = [];
    await MEMORY_JOB_EXECUTORS.journal!(ctx(port(() => '{}', again), Date.now() + 12 * 60_000));
    expect(again.some((s) => s.includes('금요일에 배포하기로 했어'))).toBe(false);
  });
});

describe('taxonomy and page settings actions', () => {
  it('taxonomy: default per language, a saved edit is recorded, empty resets', () => {
    const s = getStore();
    const def = runMemoryPagesAction({ action: 'taxonomy.get' }, s, 'en');
    expect(def.ok && def.taxonomy!.text.startsWith('# Memory filing rules')).toBe(true);
    const saved = s.runAsMemoryActor({ actor: 'user' }, () => runMemoryPagesAction({ action: 'taxonomy.set', text: '회의록은 따로' }, s, 'ko'));
    expect(saved.ok && saved.taxonomy!.custom).toBe(true);
    expect(s.listMemoryRevisions({ targetKind: 'taxonomy' })[0]?.actor).toBe('user');
    const reset = runMemoryPagesAction({ action: 'taxonomy.set', text: '' }, s, 'ko');
    expect(reset.ok && reset.taxonomy!.custom).toBe(false);
  });
  it('page settings: switches and retention, with bad values refused', () => {
    const s = getStore();
    const r = runMemoryPagesAction({ action: 'pagesSettings.set', journalEnabled: false, journalRetentionDays: 90 }, s);
    expect(r.ok && r.pagesSettings).toEqual({ filingEnabled: true, journalEnabled: false, journalRetentionDays: 90 });
    expect(runMemoryPagesAction({ action: 'pagesSettings.set', journalRetentionDays: 7 }, s).ok).toBe(false);
    runMemoryPagesAction({ action: 'pagesSettings.set', journalEnabled: true, journalRetentionDays: 180 }, s);
  });
});
