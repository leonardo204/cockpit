import { describe, it, expect } from 'vitest';
import { readSpeechSettings, writeSpeechSettings, cleanGlossary, SPEECH_GLOSSARY_USER_MAX } from './speechSettings';
import { automaticSpeechTerms } from './speechCorrection';

/** Settings › 음성 (specs/speech-input.md §8) and the glossary's automatic half (§5.6). */

function memStore() {
  const rows = new Map<string, string>();
  return {
    getSetting: (k: string) => rows.get(k),
    setSetting: (k: string, v: string) => void rows.set(k, v),
    rows,
  };
}

describe('speech settings', () => {
  it('defaults: mic shown, fill the box, 2 s silence, correction on', () => {
    expect(readSpeechSettings(memStore())).toEqual({
      enabled: true,
      autoSend: false,
      silenceMs: 2000,
      correction: true,
      micDeviceId: '',
      glossary: [],
    });
  });

  it('writes what is well-typed, clamps silence, ignores the rest', () => {
    const s = memStore();
    const out = writeSpeechSettings(s, {
      enabled: false,
      autoSend: true,
      silenceMs: 9_999,
      correction: 'no',
      micDeviceId: 'abc',
      bogus: 1,
    });
    expect(out).toMatchObject({ enabled: false, autoSend: true, silenceMs: 5000, correction: true, micDeviceId: 'abc' });
    expect(writeSpeechSettings(s, { silenceMs: 120 }).silenceMs).toBe(1000);
    expect(writeSpeechSettings(s, { silenceMs: 2_340 }).silenceMs).toBe(2300);
    expect([...s.rows.keys()].some((k) => k.includes('bogus'))).toBe(false);
  });

  it('cleans the glossary: trimmed, de-duplicated, bounded', () => {
    const g = cleanGlossary([
      { written: ' Confluence ', heard: [' 콘플루언스 ', '', '컨플루언스'] },
      { written: 'confluence' },
      { written: '' },
      { written: 'SSOT', heard: ['a', 'b', 'c', 'd', 'e', 'f'] },
      'junk',
    ]);
    expect(g).toEqual([
      { written: 'Confluence', heard: ['콘플루언스', '컨플루언스'] },
      { written: 'SSOT', heard: ['a', 'b', 'c', 'd', 'e'] },
    ]);
    expect(cleanGlossary(Array.from({ length: 500 }, (_, i) => ({ written: `t${i}` }))).length).toBe(SPEECH_GLOSSARY_USER_MAX);
    const s = memStore();
    writeSpeechSettings(s, { glossary: [{ written: 'Jira', heard: ['지라'] }] });
    expect(readSpeechSettings(s).glossary).toEqual([{ written: 'Jira', heard: ['지라'] }]);
  });
});

describe('automaticSpeechTerms', () => {
  it('takes the project folder, enabled skills and MCP server names', () => {
    const store = {
      listHarness: (scope: string) =>
        scope === 'user' ? [{ name: 'plain-korean-doc', kind: 'skill', status: 'enabled' }] : [{ name: 'release-notes', kind: 'skill', status: 'enabled' }],
      listMcpEntries: () => [{ name: 'atlassian' }, { name: 'mail-altimedia' }],
    };
    expect(automaticSpeechTerms(store as never, '/work/naby')).toEqual([
      'naby',
      'release-notes',
      'plain-korean-doc',
      'atlassian',
      'mail-altimedia',
    ]);
  });

  it('contributes what it can when the store cannot list', () => {
    const store = {
      listHarness: () => {
        throw new Error('no table');
      },
    };
    expect(automaticSpeechTerms(store as never, '/work/naby')).toEqual(['naby']);
    expect(automaticSpeechTerms({})).toEqual([]);
  });
});
