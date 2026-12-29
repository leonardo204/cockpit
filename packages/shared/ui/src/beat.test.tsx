import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { acquireBeat, BEAT_ATTR, BEAT_MS, PulseDot } from './beat';

// The suite has no DOM environment: a document is only an element with attributes.
function fakeDoc() {
  const attrs = new Set<string>();
  const documentElement = {
    hasAttribute: (n: string) => attrs.has(n),
    removeAttribute: (n: string) => void attrs.delete(n),
    toggleAttribute: (n: string) => (attrs.has(n) ? (attrs.delete(n), false) : (attrs.add(n), true)),
  };
  return { documentElement, defaultView: globalThis } as unknown as Document;
}

describe('shared beat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('flips data-beat on <html> only while held', () => {
    const doc = fakeDoc();
    const on = () => doc.documentElement.hasAttribute(BEAT_ATTR);
    const release = acquireBeat(doc);
    expect(on()).toBe(false);
    vi.advanceTimersByTime(BEAT_MS);
    expect(on()).toBe(true);
    vi.advanceTimersByTime(BEAT_MS);
    expect(on()).toBe(false);
    vi.advanceTimersByTime(BEAT_MS);
    release();
    expect(on()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs one timer per document for many holders and stops after the last release', () => {
    const doc = fakeDoc();
    const a = acquireBeat(doc);
    const b = acquireBeat(doc);
    expect(vi.getTimerCount()).toBe(1);
    a();
    a(); // releasing the same hold twice is a no-op
    expect(vi.getTimerCount()).toBe(1);
    b();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps documents (project frames) apart', () => {
    const one = fakeDoc();
    const two = fakeDoc();
    const a = acquireBeat(one);
    const b = acquireBeat(two);
    expect(vi.getTimerCount()).toBe(2);
    a();
    expect(vi.getTimerCount()).toBe(1);
    b();
  });

  it('PulseDot renders the beat class instead of animate-pulse', () => {
    const html = renderToStaticMarkup(<PulseDot className="dot" data-testid="x" />);
    expect(html).toContain('beat-pulse dot');
    expect(html).toContain('data-testid="x"');
    expect(html).not.toContain('animate-pulse');
  });

  it('globals.css draws the indicators from data-beat, with no infinite animation', () => {
    const css = readFileSync(join(__dirname, '../../../../src/app/globals.css'), 'utf8');
    expect(css).toContain(':root[data-beat] .participant-speaking');
    expect(css).toContain(':root[data-beat] .beat-pulse');
    expect(css).not.toMatch(/\.participant-speaking\s*\{[^}]*animation/);
  });
});
