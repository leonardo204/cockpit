// How a memory's text is LAID OUT for reading (2026-12-04).
//
// Memories are stored as one line — a model wrote them, or an Aside paragraph
// was flattened — and a 400-character run of sentences, paths and dates is
// hard to read. Nothing here changes what is stored: it only decides how the
// same words are shown.
//
//   splitSentences  one line → its sentences (a lead and the rest), never
//                   cutting inside brackets, a decimal, a version, a path or a
//                   common abbreviation.
//   techSpans       the parts of plain text that are technical tokens (URLs,
//                   paths, file names, IPs, ENV_NAMES) or dates, so they can be
//                   set in code type / muted.
//
// Pure, so the rules are testable without a renderer.

/** Words after which a period does not end a sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'cf', 'no', 'dr', 'mr', 'ms', 'st', 'approx', 'incl', 'ex']);

/**
 * The sentences of one line. A sentence ends at `.`, `!`, `?` or `。` that is
 * outside brackets/quotes and followed by whitespace; a period after a lone
 * letter or an abbreviation (`e.g.`, `vs.`) does not end one. Text with line
 * breaks is not split here (it already has a layout).
 */
export function splitSentences(text: string): string[] {
  const s = text.trim();
  if (!s || s.includes('\n')) return s ? [s] : [];
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]!;
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if ((c === ')' || c === ']' || c === '}') && depth > 0) depth -= 1;
    else if (c === '"' || c === '“' || c === '”') quote = c === '"' ? !quote : c === '“';
    if (depth > 0 || quote) continue;
    if (c !== '.' && c !== '!' && c !== '?' && c !== '。') continue;
    const next = s[i + 1];
    if (next !== undefined && !/\s/.test(next)) continue;
    if (c === '.') {
      const word = /([A-Za-z.]+)$/.exec(s.slice(start, i))?.[1]?.toLowerCase() ?? '';
      if (word.length === 1 || ABBREVIATIONS.has(word)) continue;
    }
    const piece = s.slice(start, i + 1).trim();
    if (piece) out.push(piece);
    start = i + 1;
  }
  const rest = s.slice(start).trim();
  if (rest) out.push(rest);
  // A "sentence" of a few characters (a stray "OK.") reads better joined back.
  const merged: string[] = [];
  for (const p of out) {
    if (merged.length && p.replace(/[*_`]/g, '').length < 6) merged[merged.length - 1] += ` ${p}`;
    else merged.push(p);
  }
  return merged;
}

export type TechSpan = { start: number; end: number; kind: 'code' | 'date' };

const TECH_RE = new RegExp(
  [
    // URLs
    String.raw`https?:\/\/[^\s)"'<>]+`,
    // IPv4 with optional port
    String.raw`\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b`,
    // paths: ~/x, ./x, /x/y, a/b/c (at least one slash and a word on both sides)
    String.raw`(?:~|\.{1,2})?\/?[\w.@-]+(?:\/[\w.@*-]+)+\/?(?:\?[\w=&%.-]+)?`,
    // file names with a known extension
    String.raw`\b[\w.-]+\.(?:ts|tsx|js|mjs|cjs|jsx|py|md|json|ya?ml|env|swift|sh|sql|toml|html|css|p12|cer|zip|db|txt|log)\b`,
    // ENV_NAMES / CONSTANTS (two parts or more)
    String.raw`\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b`,
  ].join('|'),
  'g',
);
const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b(?:~\d{1,2}(?:-\d{2})?)?/g;

/** Technical tokens and dates in plain text, non-overlapping, in order. */
export function techSpans(text: string): TechSpan[] {
  const spans: TechSpan[] = [];
  for (const m of text.matchAll(DATE_RE)) spans.push({ start: m.index!, end: m.index! + m[0].length, kind: 'date' });
  for (const m of text.matchAll(TECH_RE)) {
    let token = m[0];
    // A trailing sentence mark or bracket belongs to the prose, not the token.
    token = token.replace(/[.,;:!?)\]]+$/, '');
    if (token.length < 3) continue;
    // "a/b/c" between plain words ("DEV/STG/PRD", "market/competition/BM") is
    // prose, not a path: a path starts with / ~ . or has a dot in it.
    if (token.includes('/') && !/^(?:https?:|[~./])/.test(token) && !token.includes('.')) continue;
    const start = m.index!;
    const end = start + token.length;
    if (spans.some((s) => start < s.end && end > s.start)) continue;
    spans.push({ start, end, kind: 'code' });
  }
  return spans.sort((a, b) => a.start - b.start);
}
