import { describe, it, expect, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { BriefsPane, MemoryTreeNav, PageViewPane, PagesSettingsPane, RevisionList, TaxonomyPane } from './MemoryPagesModal';
import {
  categoryAcceptsNewPage,
  factTakesBrief,
  journalByDay,
  moveTargets,
  revisionText,
  visibleCategories,
  type FactWire,
  type PageViewWire,
  type RevisionWire,
  type TreeWire,
} from './memoryPagesUi';

/** memory-pages MP-M2 — the pages window, rendered statically, and its rules. */

const render = (node: ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const noop = () => {};

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

const tree: TreeWire = {
  categories: [
    { id: 'me', scope: 'user', fixed: true, readOnly: false, pages: [{ id: 'p-me', category: 'me', title: '나', slug: 'me', scope: 'user', scopeKey: 'local', origin: 'naby', facts: 3, anchored: 1, hasNote: false }] },
    { id: 'agent', scope: 'user', fixed: true, readOnly: false, pages: [] },
    { id: 'projects', scope: 'project', fixed: true, readOnly: false, pages: [{ id: 'p-naby', category: 'projects', title: 'naby', slug: 'project', scope: 'project', scopeKey: '/w/naby', origin: 'naby', facts: 5, anchored: 0, hasNote: true }] },
    { id: 'concepts', scope: 'user', fixed: false, readOnly: false, pages: [{ id: 'p-c', category: 'concepts', title: '보고서 형식', slug: 'r', scope: 'user', scopeKey: 'local', origin: 'naby', facts: 1, anchored: 0, hasNote: false }] },
    { id: 'people', scope: 'user', fixed: false, readOnly: false, pages: [] },
    { id: 'org', scope: 'org', fixed: true, readOnly: true, pages: [] },
  ],
  unfiled: [{ scope: 'user', scopeKey: 'local', count: 2 }],
  archivedPages: 1,
};

const fact = (over: Partial<FactWire> = {}): FactWire => ({
  id: 'f1',
  scope: 'user',
  scopeKey: 'local',
  type: 'semantic',
  key: 'k',
  value: '표로 정리하는 걸 좋아함',
  status: 'confirmed',
  tier: 'long',
  brief: 'auto',
  provenance: { source: 'user', evidenceQuote: '표로 해줘' },
  updatedAt: 1,
  ...over,
});

const rev = (over: Partial<RevisionWire> = {}): RevisionWire => ({
  id: 'r1',
  at: new Date(2026, 11, 4, 14, 10).getTime(),
  targetKind: 'fact',
  targetId: 'f1',
  op: 'edit',
  actor: 'user',
  before: { value: 'A' },
  after: { value: 'B' },
  revertible: true,
  ...over,
});

describe('memory pages rules', () => {
  it('visible categories: ones with pages plus the fixed ones (org shows its empty state)', () => {
    expect(visibleCategories(tree).map((c) => c.id)).toEqual(['me', 'agent', 'projects', 'concepts', 'org']);
  });
  it('new pages only in user categories that are not me/agent/read-only', () => {
    expect(categoryAcceptsNewPage({ id: 'concepts', readOnly: false, scope: 'user' })).toBe(true);
    expect(categoryAcceptsNewPage({ id: 'me', readOnly: false, scope: 'user' })).toBe(false);
    expect(categoryAcceptsNewPage({ id: 'org', readOnly: true, scope: 'org' })).toBe(false);
    expect(categoryAcceptsNewPage({ id: 'projects', readOnly: false, scope: 'project' })).toBe(false);
  });
  it('brief switch only on confirmed user facts; move targets stay in scope', () => {
    expect(factTakesBrief(fact())).toBe(true);
    expect(factTakesBrief(fact({ scope: 'project' }))).toBe(false);
    expect(factTakesBrief(fact({ status: 'proposed' }))).toBe(false);
    expect(moveTargets(tree, fact(), 'p-me').map((p) => p.id)).toEqual(['p-c']);
    expect(moveTargets(tree, fact({ scope: 'project', scopeKey: '/w/naby' })).map((p) => p.id)).toEqual(['p-naby']);
  });
  it('a revision reads as time · who · what — before → after', () => {
    const line = revisionText(i18n.t.bind(i18n), rev());
    expect(line.when).toBe('12/04 14:10');
    expect(line.who).toBe('내가');
    expect(line.what).toBe('바꿈');
    expect(line.detail).toBe('A → B');
    expect(revisionText(i18n.t.bind(i18n), rev({ targetKind: 'page', op: 'create', before: undefined, after: { title: 'X' }, targetLabel: 'X' })).what).toBe('문서 만듦');
  });
  it('journal entries group by day, newest first', () => {
    const g = journalByDay([
      { id: 'a', day: '2026-12-03', at: 1, title: 'a', body: '', origin: 'naby' },
      { id: 'b', day: '2026-12-04', at: 2, title: 'b', body: '', origin: 'naby' },
    ]);
    expect(g.map((d) => d.day)).toEqual(['2026-12-04', '2026-12-03']);
  });
});

describe('memory pages window', () => {
  it('the tree shows briefs, categories with counts, the project title, the org empty state, unfiled and the tail nodes', () => {
    const html = render(<MemoryTreeNav tree={tree} projectTitles={{ '/w/naby': 'naby 앱' }} selected="briefs" onSelect={noop} onAddPage={noop} />);
    expect(html).toContain('매번 읽는 요약');
    expect(html).toContain('naby 앱');
    expect(html).toContain('memory-category-empty-org');
    expect(html).toContain('data-memory-node="unfiled:user:local"');
    expect(html).toContain('memory-add-page-concepts');
    expect(html).not.toContain('memory-add-page-me');
    expect(html).toContain('최근 변경');
  });

  it('a page shows the note box, the facts with tier, brief and move controls, and the add box', () => {
    const view: PageViewWire = {
      page: { id: 'p-me', category: 'me', slug: 'me', title: '나', aliases: [], scope: 'user', scopeKey: 'local', origin: 'naby', userCreated: false },
      facts: [fact({ tier: 'anchored', id: 'f0' }), fact()],
      revisions: [rev()],
    };
    const html = render(
      <PageViewPane
        view={view}
        tree={tree}
        projectTitles={{}}
        busy={false}
        confirmingDeleteId={null}
        confirmForceId={null}
        onSaveMeta={noop}
        onAddFact={noop}
        onFactAction={noop}
        onRevert={noop}
        onArchive={noop}
      />,
    );
    expect(html).toContain('memory-page-note');
    expect(html).toContain('data-tier="anchored"');
    expect(html).toContain('memory-fact-brief');
    expect(html).toContain('memory-fact-move');
    expect(html).toContain('memory-add-fact');
    expect(html).not.toContain('memory-page-archive'); // the me page cannot be archived
    expect(html).toContain('“표로 해줘”');
  });

  it('a read-only org page shows the imported body and no write controls', () => {
    const view: PageViewWire = {
      page: { id: 'o', category: 'org', slug: 'org', title: '공용', aliases: [], scope: 'org', scopeKey: 'default', origin: 'org', importedBody: '사내 규칙', userCreated: false },
      facts: [fact({ scope: 'org', scopeKey: 'default' })],
      revisions: [],
    };
    const html = render(
      <PageViewPane view={view} tree={tree} projectTitles={{}} busy={false} confirmingDeleteId={null} confirmForceId={null} onSaveMeta={noop} onAddFact={noop} onFactAction={noop} onRevert={noop} onArchive={noop} />,
    );
    expect(html).toContain('사내 규칙');
    expect(html).not.toContain('memory-add-fact');
    expect(html).not.toContain('memory-fact-delete');
    expect(html).not.toContain('memory-page-note');
  });

  it('history: undo button, and "undo anyway" after a later-changes refusal', () => {
    expect(render(<RevisionList revisions={[rev()]} busy={false} confirmForceId={null} onRevert={noop} />)).toContain('>되돌리기<');
    expect(render(<RevisionList revisions={[rev()]} busy={false} confirmForceId="r1" onRevert={noop} />)).toContain('그래도 되돌리기');
    expect(render(<RevisionList revisions={[rev({ revertible: false, op: 'delete' })]} busy={false} confirmForceId={null} onRevert={noop} />)).not.toContain('memory-revert');
  });

  it('briefs show usage against the cap and the cap selector', () => {
    const b = { kind: 'me' as const, tokens: 1999, cap: 2000, lines: [{ id: 'x', value: '한국어로 답한다', tokens: 5, reason: 'anchored' }], overflow: 34, withheld: 31 };
    const html = render(<BriefsPane briefs={{ me: b, agent: { ...b, kind: 'agent' } }} busy={false} onSetCap={noop} />);
    expect(html).toContain('1줄 · 1999/2000토큰');
    expect(html).toContain('상한을 넘어 빠진 기억 34개');
    expect(html).toContain('memory-brief-cap');
  });
});

describe('grouped revisions (R41)', () => {
  it('a grouped line says it undoes the whole group', () => {
    const html = render(<RevisionList revisions={[rev({ groupId: 'g', groupSize: 566 })]} busy={false} confirmForceId={null} onRevert={noop} />);
    expect(html).toContain('묶음 되돌리기 (566건)');
    expect(html).toContain('한 번에 566건');
  });
});

describe('filing rules and page settings panes', () => {
  it('the tree lists the filing rules and settings nodes', () => {
    const html = render(<MemoryTreeNav tree={tree} projectTitles={{}} selected="taxonomy" onSelect={noop} onAddPage={noop} />);
    expect(html).toContain('data-memory-node="taxonomy"');
    expect(html).toContain('data-memory-node="pageSettings"');
  });
  it('taxonomy: text area, reset only when customised', () => {
    const base = { text: '# rules', custom: false, defaultText: '# rules', max: 8000 };
    expect(render(<TaxonomyPane taxonomy={base} busy={false} onSave={noop} />)).not.toContain('memory-taxonomy-reset');
    expect(render(<TaxonomyPane taxonomy={{ ...base, custom: true, text: 'mine' }} busy={false} onSave={noop} />)).toContain('memory-taxonomy-reset');
  });
  it('settings: two switches and the retention choice', () => {
    const html = render(<PagesSettingsPane settings={{ filingEnabled: true, journalEnabled: false, journalRetentionDays: 0 }} busy={false} onChange={noop} />);
    expect(html).toContain('기억을 문서로 나누기');
    expect(html).toContain('일지 쓰기');
    expect(html).toContain('계속 보관');
  });
});
