import { describe, it, expect, beforeAll } from 'vitest';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import { EmbeddingStatusRowView, embeddingStatusCopy, type EmbeddingsWire } from './EmbeddingStatus';

/** memory-pages §9a R58a — the semantic search status, every state. */

const render = (node: ReactNode) => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{node}</I18nextProvider>);
const noop = () => {};
const base: EmbeddingsWire = { state: 'off', model: 'bekko-embedding-v1-a8m', bytes: 164_509_155, enabled: false, filesReady: false };

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

describe('semantic search status', () => {
  const t = i18n.t.bind(i18n);
  it('every state has its words (R58a table)', () => {
    expect(embeddingStatusCopy(base, t).label).toBe('꺼짐 — 단어 검색만 씁니다');
    expect(embeddingStatusCopy({ ...base, state: 'downloading', progress: 0.62 }, t).label).toBe('모델 내려받는 중 62%');
    expect(embeddingStatusCopy({ ...base, state: 'indexing', indexed: 412, total: 890 }, t).label).toBe('색인 중 412/890');
    const now = Date.now();
    const ready = embeddingStatusCopy({ ...base, state: 'ready', total: 890, lastSearchAt: now - 120_000, lastSearchMs: 6, today: 31 }, t, now);
    expect(ready.label).toBe('동작 중');
    expect(ready.detail).toContain('색인 890개');
    expect(ready.detail).toContain('마지막 검색 2분 전(6ms)');
    expect(embeddingStatusCopy({ ...base, state: 'degraded', failures: 3 }, t).detail).toBe('색인하지 못한 항목 3개');
    const err = embeddingStatusCopy({ ...base, state: 'error', error: 'the model files are missing or damaged', retryAt: now + 4 * 60_000 }, t, now);
    expect(err.label).toBe('장애 — 단어 검색으로 대신하고 있습니다');
    expect(err.detail).toContain('the model files are missing');
    expect(err.detail).toContain('4분 뒤 다시 시도');
    expect(err.tone).toBe('bad');
  });
  it('the row offers turn on with the size when off, retry and download again on error', () => {
    expect(render(<EmbeddingStatusRowView status={base} onAction={noop} />)).toContain('켜기 (약 165MB 내려받기)');
    const html = render(<EmbeddingStatusRowView status={{ ...base, state: 'error', error: 'x', enabled: true }} onAction={noop} />);
    expect(html).toContain('embedding-retry');
    expect(html).toContain('embedding-redownload');
    expect(html).toContain('embedding-disable');
  });
});

describe('where the embedding model lives (settings-ia-reorg §3.8)', () => {
  it('the AI model page has its own section; memory keeps a pointer to it', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const modal = readFileSync(join(__dirname, 'SettingsModal.tsx'), 'utf8');
    const provider = modal.slice(modal.indexOf("{section === 'provider'"), modal.indexOf("{section === 'connections'"));
    expect(provider).toContain("t('embeddings.sectionTitle')");
    expect(provider).toContain('<EmbeddingModelPanel />');
    const memory = readFileSync(join(__dirname, 'NabyMemoryReview.tsx'), 'utf8');
    expect(memory).not.toContain('<EmbeddingStatusRow');
    expect(memory).toContain("section: 'provider', focus: EMBEDDING_MODEL_ANCHOR");
  });
});
