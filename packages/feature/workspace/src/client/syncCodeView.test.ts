import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import i18n from '@cockpit/shared-i18n';
import { codeIndicatorText, projectCodeText } from './syncCodeView';
import { syncStatusText } from './SyncStatusLine';

/** What the sync screens say about a project's code (plan-naby 2.3b). */

const ko = i18n.getFixedT('ko') as unknown as (k: string, o?: Record<string, unknown>) => string;

describe('a project line in Settings › Account and sync', () => {
  it('in step: nothing', () => {
    expect(projectCodeText({}, ko)).toBeNull();
    expect(projectCodeText({ code: { dirty: 0, ahead: 0, behind: 0 } }, ko)).toBeNull();
  });

  it('uncommitted and unpushed: counts, and that commit + push is what makes it reach other devices', () => {
    const r = projectCodeText({ code: { dirty: 3, ahead: 1, behind: 0 } }, ko)!;
    expect(r.tone).toBe('warn');
    expect(r.text).toContain('커밋하지 않은 변경 3개');
    expect(r.text).toContain('푸시하지 않은 커밋 1개');
    expect(r.text).toContain('커밋하고 푸시해야');
  });

  it('new commits not taken, and why', () => {
    expect(projectCodeText({ code: { dirty: 1, ahead: 0, behind: 2, blocked: 'dirty' } }, ko)!.text).toContain('새 커밋 2개를 받지 못했어요');
    expect(projectCodeText({ code: { dirty: 0, ahead: 1, behind: 2, blocked: 'diverged' } }, ko)!.text).toContain('직접 합쳐야');
  });

  it('cloning, failed clone, pulled', () => {
    expect(projectCodeText({ cloning: true }, ko)).toEqual({ text: '이 PC로 가져오는 중이에요', tone: 'info' });
    expect(projectCodeText({ cloneError: 'auth' }, ko)!.text).toContain('Git 로그인');
    expect(projectCodeText({ cloneError: 'weird' }, ko)!.text).toContain('Git 오류');
    expect(projectCodeText({ code: { dirty: 0, ahead: 0, behind: 0, pulled: 2 } }, ko)).toEqual({ text: '새 커밋 2개를 받았어요', tone: 'info' });
  });
});

describe('the sidebar status line', () => {
  it('conversations done, code not: says so instead of "finished"', () => {
    const s = syncStatusText({ state: 'code', at: Date.now(), unsynced: 2, blocked: 0, failed: 0, cloning: 0 }, Date.now(), ko, 'ko');
    expect(s).toBe('대화는 동기화했지만, 올리지 않은 코드가 있는 프로젝트가 2개 있어요');
  });

  it('priority: unsynced, blocked, failed, cloning', () => {
    expect(codeIndicatorText({ unsynced: 0, blocked: 1, failed: 1, cloning: 1 }, ko)).toContain('새 코드를 받지 못한');
    expect(codeIndicatorText({ unsynced: 0, blocked: 0, failed: 1, cloning: 1 }, ko)).toContain('가져오지 못한');
    expect(codeIndicatorText({ unsynced: 0, blocked: 0, failed: 0, cloning: 3 }, ko)).toContain('가져오고 있어요');
  });
});

describe('an unlinked project: the composer works, the first send picks a folder', () => {
  const code = (f: string) =>
    readFileSync(join(__dirname, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replace(/^\s*\/\/.*$/gm, '');
  const chat = code('../../../agent/src/client/Chat.tsx');

  it('the composer is no longer replaced by a note', () => {
    expect(chat).toMatch(/onSend=\{isUnlinkedProjectCwd\(initialCwd\) \? handleUnlinkedSend : wrappedHandleSend\}/);
    expect(chat).toContain('data-testid="chat-unlinked-note"');
  });

  it('send puts the text back and asks the top bar for a folder', () => {
    expect(chat).toMatch(/handleUnlinkedSend[\s\S]{0,400}setComposerRestore\([\s\S]{0,200}LINK_UNLINKED_PROJECT_EVENT/);
  });

  it('the top bar answers that request with its own folder link', () => {
    const tm = code('TabManager.tsx');
    expect(tm).toMatch(/addEventListener\(LINK_UNLINKED_PROJECT_EVENT[\s\S]{0,40}\)/);
    expect(tm).toMatch(/cwd === initialCwd && !linking\) void linkFolder\(\)/);
  });

  it('the note says the files are not here and what sending does', () => {
    expect(ko('sync.unlinkedComposer')).toContain('파일은 이 PC에 연결되지 않았어요');
    expect(ko('sync.unlinkedComposer')).toContain('폴더를 먼저 고르게');
  });
});
