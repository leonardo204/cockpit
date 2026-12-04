import { describe, it, expect, beforeEach } from 'vitest';
import { getStore } from '../engines/naby';
import { runMemoryPagesAction } from './memoryPagesApi';
import { POST } from '../api/memory';
import { MEMORY_PAGES_MIGRATED_KEY, migrateMemoryToPages, type MemoryItem } from '../../../../../../../dist/naby-runtime.mjs';

/**
 * memory-pages MP-M1 — the `/api/memory` page actions, against the throwaway
 * database vitest.setup.ts points NABY_DB_PATH at.
 */

let seq = 0;
function fact(over: Partial<Parameters<ReturnType<typeof getStore>['putMemory']>[0]> = {}): MemoryItem {
  seq += 1;
  return getStore().putMemory({
    scope: 'user',
    scopeKey: 'local',
    type: 'semantic',
    key: `pages-api-${Date.now().toString(36)}-${seq}`,
    value: `fact ${seq}`,
    provenance: { source: 'user', basisKind: 'stated', evidenceQuote: 'x' },
    confidence: 1,
    requestedStatus: 'confirmed',
    ...over,
  } as never);
}

const run = (body: Parameters<typeof runMemoryPagesAction>[0]) =>
  getStore().runAsMemoryActor({ actor: 'user' }, () => runMemoryPagesAction(body, getStore()));

beforeEach(() => {
  getStore().setSetting(MEMORY_PAGES_MIGRATED_KEY, '');
});

describe('memory pages actions', () => {
  it('the tree lists the fixed pages after the migration, with fact counts', () => {
    const f = fact();
    migrateMemoryToPages(getStore());
    const r = run({ action: 'pages.tree' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const me = r.tree!.categories.find((c) => c.id === 'me')!.pages[0];
    expect(me?.facts).toBeGreaterThan(0);
    const view = run({ action: 'pages.get', id: me!.id });
    expect(view.ok && view.view!.facts.some((x) => x.id === f.id)).toBe(true);
  });

  it('a page the user makes, a fact added to it, the brief mode, and the history labelled user', () => {
    const made = run({ action: 'pages.put', category: 'concepts', title: '보고서 형식', userNote: '내 메모' });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const pageId = made.page!.id;
    expect(made.page!.userCreated).toBe(true);
    const added = run({ action: 'facts.add', pageId, value: '결론을 먼저 쓴다' });
    expect(added.ok).toBe(true);
    const view = run({ action: 'pages.get', id: pageId });
    if (!view.ok) throw new Error(view.error);
    const factId = view.view!.facts[0]!.id;
    expect(run({ action: 'facts.brief', id: factId, mode: 'on' }).ok).toBe(true);
    const hist = run({ action: 'history.list', targetId: factId });
    expect(hist.ok && hist.revisions!.every((r) => r.actor === 'user')).toBe(true);
    expect(hist.ok && hist.revisions!.some((r) => r.op === 'create' && r.targetLabel === '결론을 먼저 쓴다')).toBe(true);
  });

  it('refuses a move across scopes and an over-long note; the me page cannot be archived', () => {
    migrateMemoryToPages(getStore(), { force: true });
    const p = fact({ scope: 'project', scopeKey: '/tmp/pages-api-proj' });
    const concept = run({ action: 'pages.put', category: 'concepts', title: `c-${seq}` });
    if (!concept.ok) throw new Error(concept.error);
    expect(run({ action: 'facts.move', ids: [p.id], pageId: concept.page!.id }).ok).toBe(false);
    expect(run({ action: 'pages.put', id: concept.page!.id, userNote: 'x'.repeat(2001) }).ok).toBe(false);
    const tree = run({ action: 'pages.tree' });
    if (!tree.ok) throw new Error(tree.error);
    const me = tree.tree!.categories.find((c) => c.id === 'me')!.pages[0]!;
    expect(run({ action: 'pages.archive', id: me.id }).ok).toBe(false);
  });

  it('history.revert undoes an edit, and says so when it changed again since', () => {
    const f = fact({ value: 'first' });
    getStore().runAsMemoryActor({ actor: 'user' }, () => getStore().updateMemoryValue(f.id, 'second'));
    getStore().runAsMemoryActor({ actor: 'user' }, () => getStore().updateMemoryValue(f.id, 'third'));
    const hist = run({ action: 'history.list', targetId: f.id });
    if (!hist.ok) throw new Error(hist.error);
    const firstEdit = hist.revisions!.find((r) => r.op === 'edit' && r.after?.value === 'second')!;
    const refused = run({ action: 'history.revert', id: firstEdit.id });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.reason).toBe('later-changes');
    expect(run({ action: 'history.revert', id: firstEdit.id, force: true }).ok).toBe(true);
    expect(getStore().getMemoryById(f.id)?.value).toBe('first');
  });

  it('brief.get answers both briefs with their token counts', () => {
    const r = run({ action: 'brief.get' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.briefs!.me.cap).toBe(2000);
      expect(typeof r.briefs!.agent.tokens).toBe('number');
    }
  });

  it('brief.setCap clamps to 500–4,000 and answers with the new cap', () => {
    const r = run({ action: 'brief.setCap', tokens: 99999 });
    expect(r.ok && r.briefs!.me.cap).toBe(4000);
    const low = run({ action: 'brief.setCap', tokens: 10 });
    expect(low.ok && low.briefs!.agent.cap).toBe(500);
    getStore().setSetting('memory.brief.tokens', '');
  });

  it('the route labels a plain edit as the user', async () => {
    const f = fact({ value: 'via route' });
    const res = await POST(
      new Request('http://localhost/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'edit', id: f.id, value: 'edited via route' }),
      }) as never,
    );
    expect(res.status).toBe(200);
    const rev = getStore().listMemoryRevisions({ targetKind: 'fact', targetIds: [f.id] })[0];
    expect(rev?.op).toBe('edit');
    expect(rev?.actor).toBe('user');
  });
});
