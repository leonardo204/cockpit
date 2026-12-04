import { describe, it, expect, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { MarkdownImportDialogView, defaultPick, type MarkdownPlanWire } from './MemoryMarkdown';

const render = (node: ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const noop = () => {};
beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

const plan: MarkdownPlanWire = {
  changes: [
    { id: 'e', kind: 'edit', pageTitle: '나', before: 'A', after: 'B' },
    { id: 'r', kind: 'remove', pageTitle: '나', value: 'gone line' },
    { id: 'n', kind: 'note', pageTitle: 'Reports', before: '', after: 'note' },
  ],
  skipped: [{ path: 'org/x.md', reason: 'read-only' }],
};

describe('Markdown import dialog (R81)', () => {
  it('deletions start unchecked', () => {
    expect(defaultPick(plan.changes)).toEqual(['e', 'n']);
  });
  it('shows each change, the skipped list and the apply count', () => {
    const html = render(<MarkdownImportDialogView plan={plan} pick={defaultPick(plan.changes)} busy={false} onToggle={noop} onApply={noop} onClose={noop} />);
    expect(html).toContain('나 — 기억 고침');
    expect(html).toContain('A → B');
    expect(html).toContain('나 — 기억 지움(보관)');
    expect(html).toContain('반영하지 않는 것 1개');
    expect(html).toContain('2개 반영');
  });
});
