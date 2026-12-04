import { describe, it, expect, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { AsideImportDialogView, AsideImportPromptView, defaultSelection } from './AsideImport';

/** memory-pages §12a — the Aside prompt and preview, rendered statically. */

const render = (node: ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const noop = () => {};

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

const categories = [
  { id: 'me', files: 1, defaultOn: true, changed: 1 },
  { id: 'concepts', files: 7, defaultOn: true, changed: 7 },
  { id: 'routines', files: 4, defaultOn: false, changed: 4 },
];

describe('Aside import screens', () => {
  it('the prompt offers import, later and decline, and says Settings works later too', () => {
    const html = render(<AsideImportPromptView counts={{ pages: 56, journalDays: 55, journalEntries: 300, routines: 4 }} onImport={noop} onLater={noop} onDecline={noop} />);
    expect(html).toContain('주제 문서 56개와 일지 55일치');
    for (const id of ['aside-prompt-import', 'aside-prompt-later', 'aside-prompt-decline']) expect(html).toContain(id);
    expect(html).toContain('설정 › 기억에서도');
  });
  it('the preview lists categories, routines off by default, and states that importing means using it (R91a)', () => {
    expect(defaultSelection(categories)).toEqual(['me', 'concepts']);
    const html = render(
      <AsideImportDialogView
        preview={{ categories, counts: { pages: 8, journalDays: 2, journalEntries: 9, routines: 4 }, removed: 0, changed: 12 }}
        selected={defaultSelection(categories)}
        busy={false}
        onToggle={noop}
        onImport={noop}
        onClose={noop}
      />,
    );
    expect(html).toContain('바로 나비의 기억이 되어');
    expect(html).toContain('같은 내용이면 직접 하신 말이 남고');
    expect(html).toMatch(/data-aside-category="routines"[\s\S]*?기본으로 꺼짐/);
    expect(html).toContain('주제 문서 8개, 일지 2일치(9개)');
  });
});
