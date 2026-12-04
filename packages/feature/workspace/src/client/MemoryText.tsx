'use client';

import { memo, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { splitSentences, techSpans } from './memoryProse';

/** Over three lines at the width these cards have (memory-auto-apply R46). The
 *  same test as the runtime's `memoryNeedsSummary`; a client bundle cannot import
 *  the runtime. */
function overThreeLines(value: string): boolean {
  return value.length > 120 || value.split('\n').length > 3;
}

/** Plain text with its technical tokens in code type and its dates muted
 *  (memoryProse.ts `techSpans`). */
function renderPlain(text: string, key: () => number): ReactNode[] {
  const spans = techSpans(text);
  if (spans.length === 0) return [text];
  const out: ReactNode[] = [];
  let last = 0;
  for (const sp of spans) {
    if (sp.start > last) out.push(text.slice(last, sp.start));
    const token = text.slice(sp.start, sp.end);
    out.push(
      sp.kind === 'date' ? (
        <span key={key()} className="whitespace-nowrap tabular-nums text-muted-foreground">
          {token}
        </span>
      ) : (
        <code key={key()} className="break-all rounded bg-muted px-1 py-px font-mono text-[0.88em]">
          {token}
        </code>
      ),
    );
    last = sp.end;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * The inline Markdown a memory carries — `**bold**`, `*italic*`, `` `code` ``
 * and `[text](url)` — as elements, with technical tokens and dates in the
 * plain runs set apart (2026-12-04: Settings shows memory to read, not
 * markup). No HTML is ever interpreted; a link is shown as its text, never
 * followed from here.
 */
export function renderInlineMarkdown(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|(?<![*\w])\*([^*\s][^*]*?)\*(?![*\w]))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  const key = () => k++;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(...renderPlain(text.slice(last, m.index), key));
    if (m[2] !== undefined) out.push(<strong key={key()} className="font-semibold">{m[2]}</strong>);
    else if (m[3] !== undefined) out.push(<code key={key()} className="break-all rounded bg-muted px-1 py-px font-mono text-[0.88em]">{m[3]}</code>);
    else if (m[4] !== undefined) out.push(<span key={key()} className="underline decoration-dotted underline-offset-2" title={m[5]}>{m[4]}</span>);
    else if (m[6] !== undefined) out.push(<em key={key()}>{m[6]}</em>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...renderPlain(text.slice(last), key));
  return out;
}

/**
 * A memory laid out for reading (2026-12-04). The stored text is untouched:
 *   - text with line breaks → blocks (headings, lists, paragraphs);
 *   - one sentence → itself;
 *   - several → the first as the lead, the rest as a list under it.
 */
export const MemoryProse = memo(function MemoryProse({ value, className = '' }: { value: string; className?: string }) {
  const sentences = useMemo(() => splitSentences(value), [value]);
  if (value.includes('\n')) return <MemoryMarkdownBlock text={value} />;
  if (sentences.length <= 1) {
    return <div className={`break-words leading-relaxed ${className}`}>{renderInlineMarkdown(value)}</div>;
  }
  return (
    <div className={`break-words leading-relaxed ${className}`} data-testid="memory-prose">
      <div>{renderInlineMarkdown(sentences[0]!)}</div>
      <ul className="mt-1 ml-4 list-disc space-y-0.5 text-[0.95em] text-foreground/80 marker:text-muted-foreground">
        {sentences.slice(1).map((sentence, i) => (
          <li key={i}>{renderInlineMarkdown(sentence)}</li>
        ))}
      </ul>
    </div>
  );
});

/**
 * A memory's text in a list (R47: never taller than its lead until asked): the
 * summary when there is one, otherwise the first sentence; "more" shows the
 * whole memory laid out by `MemoryProse`.
 */
export const MemoryText = memo(function MemoryText({
  value,
  summary,
  className,
}: {
  value: string;
  summary?: string;
  className: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const sentences = useMemo(() => splitSentences(value), [value]);
  const multi = sentences.length > 1 || value.includes('\n');
  const lead = summary ?? (value.includes('\n') ? value.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? value : sentences[0] ?? value);
  const collapsible = Boolean(summary) || multi || overThreeLines(value);
  const label = summary
    ? t(open ? 'memoryReview.hideOriginal' : 'memoryReview.showOriginal')
    : multi && !value.includes('\n')
      ? t(open ? 'memoryReview.showLess' : 'memoryReview.showMore', { count: sentences.length - 1 })
      : t(open ? 'memoryReview.hideOriginal' : 'memoryReview.showOriginal');
  return (
    <>
      {open ? (
        <div className={className} data-testid="memory-text">
          <MemoryProse value={value} />
        </div>
      ) : (
        <div className={`${className} break-words leading-relaxed line-clamp-3`} data-testid="memory-text">
          {renderInlineMarkdown(lead)}
        </div>
      )}
      {collapsible && (open || lead !== value) ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-[0.714rem] text-muted-foreground underline hover:text-foreground"
        >
          {label}
        </button>
      ) : null}
    </>
  );
});

/**
 * An imported page's Markdown as blocks — headings, bullet lists, paragraphs,
 * table rows kept as monospace lines — with the inline marks rendered. Light on
 * purpose: these are memory notes, not documents, and it needs no theme or
 * highlighter (2026-12-04).
 */
export const MemoryMarkdownBlock = memo(function MemoryMarkdownBlock({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: ReactNode[] = [];
    let list: string[] = [];
    let para: string[] = [];
    let k = 0;
    const flushList = () => {
      if (list.length) {
        const items = list;
        out.push(
          <ul key={k++} className="ml-4 list-disc space-y-0.5">
            {items.map((l, i) => (
              <li key={i}>{renderInlineMarkdown(l)}</li>
            ))}
          </ul>,
        );
      }
      list = [];
    };
    const flushPara = () => {
      if (para.length) out.push(<p key={k++}>{renderInlineMarkdown(para.join(' '))}</p>);
      para = [];
    };
    for (const raw of text.split('\n')) {
      const line = raw.trimEnd();
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      const bullet = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
      if (!line.trim() || /^-{3,}$/.test(line.trim())) {
        flushList();
        flushPara();
      } else if (heading) {
        flushList();
        flushPara();
        const level = heading[1]!.length;
        out.push(
          <div key={k++} className={level <= 1 ? 'pt-1 text-sm font-bold text-foreground' : 'pt-1 font-semibold text-foreground'}>
            {renderInlineMarkdown(heading[2]!)}
          </div>,
        );
      } else if (bullet) {
        flushPara();
        list.push(bullet[1]!);
      } else if (line.trimStart().startsWith('|')) {
        flushList();
        flushPara();
        out.push(
          <div key={k++} className="whitespace-pre font-mono text-[0.92em] text-muted-foreground">
            {line}
          </div>,
        );
      } else {
        flushList();
        para.push(line.trim());
      }
    }
    flushList();
    flushPara();
    return out;
  }, [text]);
  return <div className="space-y-1.5 leading-relaxed text-foreground">{blocks}</div>;
});
