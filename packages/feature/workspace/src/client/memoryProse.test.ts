import { describe, it, expect } from 'vitest';
import { splitSentences, techSpans } from './memoryProse';
import { projectGroups } from './MemoryPagesModal';

const tokens = (s: string, kind: 'code' | 'date' = 'code') => techSpans(s).filter((x) => x.kind === kind).map((x) => s.slice(x.start, x.end));

describe('memory prose layout (2026-12-04)', () => {
  it('splits a flattened memory into sentences, not inside brackets, decimals or versions', () => {
    const s =
      'Skill Hub(skills.altimedia.com)는 2026-10-30부터 VM이 아니라 사내 k8s에서 운영한다. ArgoCD 앱이 자동 동기화(Prune·SelfHeal. 확인됨)하고, 사내 DNS는 10.255.0.233을 가리킨다. zeroPlayer 2.1.2(빌드 5)는 이미 제출됐다.';
    expect(splitSentences(s)).toEqual([
      'Skill Hub(skills.altimedia.com)는 2026-10-30부터 VM이 아니라 사내 k8s에서 운영한다.',
      'ArgoCD 앱이 자동 동기화(Prune·SelfHeal. 확인됨)하고, 사내 DNS는 10.255.0.233을 가리킨다.',
      'zeroPlayer 2.1.2(빌드 5)는 이미 제출됐다.',
    ]);
  });
  it('keeps abbreviations and one-sentence memories whole; text with line breaks is left to the block renderer', () => {
    expect(splitSentences('Use e.g. tables vs. prose for specs.')).toHaveLength(1);
    expect(splitSentences('항상 한국어로 답한다')).toEqual(['항상 한국어로 답한다']);
    expect(splitSentences('a.\nb.')).toHaveLength(1);
  });
  it('sets technical tokens apart: paths, files, URLs, IPs, ENV names; leaves prose slashes alone', () => {
    const s = 'ai-dashboard src/revenue.ts 는 GET /api/briefing 을 쓰고 secrets/briefing.env 의 BRIEFING_TOKEN, 221.146.174.216:7022, https://mcp.atlassian.com/v1/mcp. market/competition/BM 은 산문이다.';
    expect(tokens(s)).toEqual(['src/revenue.ts', '/api/briefing', 'secrets/briefing.env', 'BRIEFING_TOKEN', '221.146.174.216:7022', 'https://mcp.atlassian.com/v1/mcp']);
    expect(tokens('(2026-11-13 변경, 11-16 확인)', 'date')).toEqual(['2026-11-13']);
    expect(tokens('API GET /api/briefing?date=YYYY-MM-DD 가 있다')).toEqual(['/api/briefing?date=YYYY-MM-DD']);
  });
  it('groups project pages under their project: its own page, then the subject pages by title', () => {
    const g = projectGroups([
      { scopeKey: '/w/tarotaro', slug: 'project', id: 'a' },
      { scopeKey: '/w/tarotaro', slug: 'aside-review', id: 'b' },
      { scopeKey: '/w/clip', slug: 'aside-x', id: 'c' },
    ]);
    expect(g.map((x) => [x.scopeKey, x.main?.id, x.subs.map((p) => p.id)])).toEqual([
      ['/w/tarotaro', 'a', ['b']],
      ['/w/clip', undefined, ['c']],
    ]);
  });
});
