// packages/feature/agent/src/server/lib/teams/text.ts
//
// Teams message bodies are HTML. Before naby reads them they become plain text
// (specs/teams-graph.md §4): mentions as `@name`, attachments as
// `[attachment: name]`, quotes as `> ` lines, images as `[image]`, the rest of the
// markup dropped and entities decoded. A rules version is exported so stored
// text can be re-derived when these rules change (§5c R-R1).

export const HTML_TO_TEXT_VERSION = 1;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html;
  // Mentions: <at id="0">홍길동</at>
  s = s.replace(/<at\b[^>]*>([\s\S]*?)<\/at>/gi, (_m, name: string) => `@${name.replace(/<[^>]+>/g, '').trim()}`);
  // Attachment placeholders: <attachment id="..."></attachment>
  s = s.replace(/<attachment\b[^>]*>\s*<\/attachment>/gi, '[attachment]');
  s = s.replace(/<img\b[^>]*>/gi, '[image]');
  // Quotes: one "> " per line of the quoted block.
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const text = htmlToText(inner);
    return `\n${text
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n')}\n`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '- ');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  return s
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Attachment names from a Graph chatMessage, for the `[attachment]` markers. */
export function attachmentNames(attachments: unknown): string[] {
  if (!Array.isArray(attachments)) return [];
  return attachments
    .map((a) => (a && typeof a === 'object' ? (a as { name?: unknown }).name : undefined))
    .filter((n): n is string => typeof n === 'string' && n.length > 0);
}
