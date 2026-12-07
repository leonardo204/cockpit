import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * browser-access BA-3 (R15, R16, §2.6) — source assertions.
 *
 * 1. ONE DETECTOR. Every client screen asks `desktopBridge()` / `isDesktopApp()`
 *    (shared-utils/desktopBridge.ts) whether it is in the desktop app. A screen
 *    that probes `window.naby` with its own rule is how one of them ends up
 *    believing the wrong thing — the very failure CLAUDE.md names for duplicate
 *    predicates. Only the detector itself and the iframe shim that copies the
 *    parent's bridge in may touch it.
 * 2. THE ELECTRON-ONLY ITEMS ARE GATED on that detector: the file menu's three
 *    OS hand-offs, the updates section, and the ChatGPT sign-in chip.
 */

const PACKAGES = join(__dirname, '..', '..', '..', '..');
const CLIENT_DIRS = [
  join(PACKAGES, 'feature', 'workspace', 'src', 'client'),
  join(PACKAGES, 'feature', 'agent', 'src', 'client'),
];
const ALLOWED = new Set(['nabyBridgeShim.ts']);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules') continue;
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Code only: line comments and block-comment lines are not reads. */
function codeLines(src: string): string[] {
  return src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .map((l) => l.replace(/\/\/.*$/, ''));
}

describe('browser-access — one desktop-app detector', () => {
  it('no client screen reads the preload bridge directly', () => {
    const offenders: string[] = [];
    for (const dir of CLIENT_DIRS) {
      for (const file of sources(dir)) {
        if (ALLOWED.has(file.split('/').pop()!)) continue;
        codeLines(readFileSync(file, 'utf8')).forEach((line, i) => {
          if (/\)\.naby\b|\bw\.naby\b|window\.naby\b|g\.naby\b|parent\.naby\b/.test(line)) {
            offenders.push(`${relative(PACKAGES, file)}:${i + 1}  ${line.trim()}`);
          }
        });
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('browser-access — Electron-only items are gated', () => {
  const read = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf8');

  it('the file menu hides open / open with / reveal without their handlers', () => {
    const menu = read('FileBrowserContextMenu.tsx');
    expect(menu).toMatch(/onOpen\?: \(target: MenuTarget\) => void/);
    expect(menu).toMatch(/onOpenWith\?: \(target: MenuTarget\) => void/);
    expect(menu).toMatch(/onReveal\?: \(target: MenuTarget\) => void/);
    expect(menu).toContain('{onOpen && (');
    expect(menu).toContain('{onReveal && (');
    expect(menu).toContain('{onOpenWith && (');
  });

  it('the panel passes them, and the double-click open, only in the desktop app', () => {
    const panel = read('FileBrowserPanel.tsx');
    expect(panel).toContain('useState(isDesktopApp)');
    expect(panel).toContain('onOpen={desktop ? onOpen : undefined}');
    expect(panel).toContain('onOpenWith={desktop ? onOpenWith : undefined}');
    expect(panel).toContain('onReveal={desktop ? onReveal : undefined}');
    expect(panel).toContain('openFile: desktop ? onOpen : () => {}');
  });

  it('settings hides the updates section in a browser', () => {
    expect(read('SettingsModal.tsx')).toMatch(/isDesktopApp\(\) \? \(\s*<SettingsSection title=\{t\('updates\.title'\)\}>/);
  });

  it('the ChatGPT sign-in chip renders nothing in a browser', () => {
    const chip = readFileSync(
      join(PACKAGES, 'feature', 'agent', 'src', 'client', 'ChatgptLoginStatus.tsx'),
      'utf8',
    );
    expect(chip).toContain('useState(isDesktopApp)');
    expect(chip).toContain('if (!desktop) return null;');
  });
});
