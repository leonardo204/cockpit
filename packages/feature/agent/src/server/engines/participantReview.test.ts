// The review gate's prompts, parsing and wording (participantReview.ts, §8.17).

import { describe, it, expect } from 'vitest';
import {
  checklistSystem,
  parseChecklist,
  parseReview,
  passLine,
  reviewSystem,
  revisionRequest,
  unresolvedLine,
} from './participantReview';

const LIST = { items: ['국내외 사례 3곳 이상', '각 사례의 출처', '도입 비용 비교'] };

describe('the checklist', () => {
  it('is built from the request and the recent conversation', () => {
    const s = checklistSystem({ userText: '경쟁사 사례 조사해줘', recent: [{ speaker: 'user', text: '경쟁사 사례 조사해줘' }], participant: 'researcher' });
    expect(s).toContain('경쟁사 사례 조사해줘');
    expect(s).toContain('@researcher');
    expect(s).toContain('2 to 5 items');
  });

  it('reads JSON inside prose or a fence, keeps at most five, drops blanks', () => {
    expect(parseChecklist('Here:\n```json\n{"items":["a","","b"]}\n```')).toEqual({ items: ['a', 'b'] });
    expect(parseChecklist('{"items":["1","2","3","4","5","6"]}')!.items).toHaveLength(5);
    expect(parseChecklist('no json')).toBeUndefined();
    expect(parseChecklist('{"items":[]}')).toBeUndefined();
  });
});

describe('the review', () => {
  it('passes only when every item is met', () => {
    const v = parseReview('{"results":[{"item":1,"met":true,"why":"ok"},{"item":2,"met":true,"why":"ok"},{"item":3,"met":true,"why":"ok"}],"feedback":""}', LIST)!;
    expect(v.pass).toBe(true);
    expect(v.feedback).toBe('');
  });

  it('an unmet item fails it and keeps the feedback', () => {
    const v = parseReview(
      '{"results":[{"item":1,"met":true,"why":"ok"},{"item":2,"met":false,"why":"출처 없음"},{"item":3,"met":true,"why":"ok"}],"feedback":"각 사례의 출처 링크를 붙여 주세요."}',
      LIST,
    )!;
    expect(v.pass).toBe(false);
    expect(v.results[1]).toEqual({ item: 2, met: false, why: '출처 없음' });
    expect(v.feedback).toContain('출처');
  });

  it('a verdict that skips an item, or says "partly", is unreadable — never a pass', () => {
    expect(parseReview('{"results":[{"item":1,"met":true},{"item":2,"met":true}]}', LIST)).toBeUndefined();
    expect(parseReview('{"results":[{"item":1,"met":"partly"},{"item":2,"met":true},{"item":3,"met":true}]}', LIST)).toBeUndefined();
  });

  it('the prompt carries the checklist and the end of a long answer', () => {
    const s = reviewSystem({ checklist: LIST, participant: 'researcher', answer: `${'x'.repeat(20_000)}THE END`, userText: '조사해줘' });
    expect(s).toContain('1. 국내외 사례 3곳 이상');
    expect(s).toContain('THE END');
    expect(s.length).toBeLessThan(16_000);
  });
});

describe('what naby says', () => {
  const failed = parseReview(
    '{"results":[{"item":1,"met":true,"why":"ok"},{"item":2,"met":false,"why":"출처 없음"},{"item":3,"met":false,"why":"비용 없음"}],"feedback":"출처와 비용을 더해 주세요."}',
    LIST,
  )!;

  it('a pass is one line, no summary, in the user’s language', () => {
    expect(passLine('Researcher', LIST, '조사해줘')).toBe('위 Researcher의 답변을 요청 기준 3개로 확인했어요. 모두 충족해요.');
    expect(passLine('Researcher', LIST, 'please research')).toMatch(/^I checked Researcher's answer above against 3 points/);
  });

  it('a revision names the participant at the start, lists what is missing, and briefs it', () => {
    const { line, brief } = revisionRequest('researcher', failed, LIST, '조사해줘');
    expect(line.split('\n')[0]).toMatch(/^@researcher /);
    expect(line).toContain('- 각 사례의 출처: 출처 없음');
    expect(line).toContain('- 도입 비용 비교: 비용 없음');
    expect(line).toContain('출처와 비용을 더해 주세요.');
    expect(brief).toContain('Missing:');
    expect(brief).toContain('출처와 비용을 더해 주세요.');
  });

  it('still missing after the last revision: tells the user, hands nothing over', () => {
    const line = unresolvedLine('Researcher', failed, LIST, '조사해줘');
    expect(line).toContain('아직 채워지지 않았어요');
    expect(line).not.toMatch(/^@/m);
  });
});
