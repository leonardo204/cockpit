// packages/feature/agent/src/server/lib/chatProjects.ts
//
// CHAT-ONLY PROJECTS (2026-12-16 user decision, from a VOC: "do I have to open
// a project folder just to chat?").
//
// Every conversation in naby belongs to a project, and a project is a working
// directory — the engines, the gate and the memory scopes all key on it. So a
// project "without a folder" is a project whose folder naby keeps for the user:
// `<naby home>/chats/<name>`. The user never picks or sees a location; what they
// say there is remembered like anywhere else (user memory is global, project
// memory keys on this folder).
//
// The Teams project (`<naby home>/teams`) is the same kind of thing and is
// reported the same way.

import { existsSync, mkdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { nabyHomeDir } from '../../../../../../../dist/naby-runtime.mjs';

export function chatProjectsRoot(home: string = nabyHomeDir()): string {
  return join(home, 'chats');
}

/** Whether a project is one naby keeps the folder for (chat-only, or Teams). */
export function isChatOnlyProject(cwd: string, home: string = nabyHomeDir()): boolean {
  const abs = resolve(cwd);
  if (abs === resolve(join(home, 'teams'))) return true;
  const rel = relative(resolve(chatProjectsRoot(home)), abs);
  return rel !== '' && !rel.startsWith('..') && !rel.includes(sep);
}

/** A folder name made from what the user typed: separators and control characters out. */
export function chatFolderName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[/\\\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[.-]+/, '').slice(0, 80).trim();
  return cleaned || 'chat';
}

/**
 * Make the folder for a new chat-only project. A name already taken gets " 2",
 * " 3"… — two chats may share a name; they must not share a folder.
 */
export function createChatProjectDir(name: string, home: string = nabyHomeDir()): string {
  const root = chatProjectsRoot(home);
  mkdirSync(root, { recursive: true });
  const base = chatFolderName(name);
  for (let i = 1; i < 1000; i++) {
    const dir = join(root, i === 1 ? base : `${base} ${i}`);
    if (!existsSync(dir)) {
      mkdirSync(dir);
      return dir;
    }
  }
  throw new Error('no free folder name for this chat project');
}
