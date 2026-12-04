import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryMarkdownBlock, renderInlineMarkdown } from './MemoryText';

const html = (s: string) => renderToStaticMarkup(<>{renderInlineMarkdown(s)}</>);

describe('memory text renders its inline Markdown (2026-12-04)', () => {
  it('bold label, code, link text, italic', () => {
    const out = html('**Tables**: use `width: 100%`, see [the guide](https://x.test) and *always* check');
    expect(out).toContain('<strong class="font-semibold">Tables</strong>:');
    expect(out).toContain('<code');
    expect(out).toContain('width: 100%</code>');
    expect(out).toContain('title="https://x.test">the guide</span>');
    expect(out).toContain('<em>always</em>');
    expect(out).not.toContain('**');
    expect(out).not.toContain('<a ');
  });
  it('never interprets HTML; plain text and lone asterisks stay as they are', () => {
    expect(html('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(html('2 * 3 = 6')).toBe('2 * 3 = 6');
  });
  it('an imported page renders as headings, lists and paragraphs, not raw markup', () => {
    const out = renderToStaticMarkup(<MemoryMarkdownBlock text={'# Memory Briefing\n\n## Operating conventions\n\n**Files**: stay clean.\n\n- one\n- two'} />);
    expect(out).toContain('Memory Briefing</div>');
    expect(out).toContain('<strong class="font-semibold">Files</strong>: stay clean.');
    expect(out).toContain('<ul class="ml-4 list-disc space-y-0.5"><li>one</li><li>two</li></ul>');
    expect(out).not.toContain('#');
  });
});
