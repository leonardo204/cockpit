import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chatFolderName, createChatProjectDir, isChatOnlyProject } from '../../../agent/src/server/lib/chatProjects';

/**
 * "New project → Open a folder / Chat only" (2026-12-16, from a VOC: "do I have
 * to open a project folder just to chat?"), and the notes feature removed.
 */

const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

describe('chat-only projects', () => {
  it('naby makes the folder under its home, a taken name gets a number', () => {
    const home = mkdtempSync(join(tmpdir(), 'naby-chat-'));
    const a = createChatProjectDir('아이디어', home);
    const b = createChatProjectDir('아이디어', home);
    expect(a).toBe(join(home, 'chats', '아이디어'));
    expect(b).toBe(join(home, 'chats', '아이디어 2'));
    expect(existsSync(b)).toBe(true);
    expect(isChatOnlyProject(a, home)).toBe(true);
    expect(isChatOnlyProject(join(home, 'teams'), home)).toBe(true);
    expect(isChatOnlyProject(join(home, 'chats'), home)).toBe(false);
    mkdirSync(join(a, 'sub'));
    expect(isChatOnlyProject(join(a, 'sub'), home)).toBe(false);
    expect(isChatOnlyProject('/Users/someone/work/app', home)).toBe(false);
  });

  it('a typed name becomes a safe folder name', () => {
    expect(chatFolderName('  업무/잡담 \n ')).toBe('업무 잡담');
    expect(chatFolderName('../x')).toBe('x');
    expect(chatFolderName('///')).toBe('chat');
  });

  it('the API makes one on kind "chat" and the project list marks it', () => {
    const create = read('../../../../../src/app/api/create-project/route.ts');
    expect(create).toMatch(/if \(body\.kind === "chat"\)/);
    expect(create).toMatch(/getStore\(\)\.upsertProject\(dir, \{ title: name \}\)/);
    const projects = read('../../../../../src/app/api/projects/route.ts');
    expect(projects).toMatch(/isChatOnlyProject\(p\.cwd\) \? \{ chatOnly: true \} : \{\}/);
  });
});

describe('the sidebar', () => {
  const sidebar = read('ProjectSidebar.tsx');
  it('opens "New project" with two choices: a folder, or chat only', () => {
    expect(sidebar).toContain('data-testid="sidebar-new-project-folder"');
    expect(sidebar).toContain('data-testid="sidebar-new-project-chat"');
    expect(sidebar).toMatch(/const err = await onCreateChatProject\(chatName\)/);
    expect(sidebar).toContain('chatOnly={project.chatOnly === true}');
  });
  it('has no recent / pinned session shortcuts and no notes', () => {
    expect(sidebar).not.toContain('<GlobalSessionMonitor');
    expect(sidebar).not.toContain('<PinnedSessionsPanel');
    expect(sidebar).not.toMatch(/workspace\.notes|onOpenNote/);
  });
  it('the home screen offers chat only beside the folder location', () => {
    expect(read('EmptyState.tsx')).toContain('data-testid="home-create-chat"');
  });
});

describe('notes are gone', () => {
  it('no note modal, no note API, no note button', () => {
    expect(existsSync(join(__dirname, 'NoteModal.tsx'))).toBe(false);
    expect(existsSync(join(__dirname, '../../../../../src/app/api/note/route.ts'))).toBe(false);
    expect(read('../../../agent/src/client/ChatInput.tsx')).not.toContain('onOpenNote');
    expect(read('Workspace.tsx')).not.toContain('NoteModal');
  });
});

describe('a chat-only project hides the folder (R7)', () => {
  it('the project page decides it on the server and the top bar shows the name, no files/git', () => {
    expect(read('../../../../../src/app/project/page.tsx')).toMatch(/const chatOnly = !!cwd && isChatOnlyProject\(cwd\)/);
    const tm = read('TabManager.tsx');
    expect(tm).toContain('initialCwd && !chatOnly ? () => setRightPanel((p) => (p === \'files\'');
    expect(tm).toContain('initialCwd && !chatOnly ? () => setRightPanel((p) => (p === \'git\'');
    expect(tm).toContain('{initialCwd && !chatOnly && rightPanel !== null && (');
    expect(read('TabManagerTopBar.tsx')).toContain('data-testid="topbar-chat-only-name"');
  });
});
