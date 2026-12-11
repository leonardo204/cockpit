import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The root layout inlines public/boot.js (mobile redirect + theme before first
// paint). The desktop app's cwd is the naby root in dev and `/` when packaged,
// so resolving the file from cwd alone dropped the script there: phones over
// remote access never reached /m. Both server entry points set COCKPIT_ROOT to
// the shell dir; the layout must look there first.
describe('boot.js lookup in the root layout', () => {
  const layout = readFileSync(join(__dirname, 'app', 'layout.tsx'), 'utf8');

  it('resolves public/boot.js from COCKPIT_ROOT before cwd', () => {
    expect(layout).toMatch(
      /join\(\s*process\.env\.COCKPIT_ROOT \|\| process\.cwd\(\),\s*"public",\s*"boot\.js"/,
    );
  });

  it('never reads boot.js from cwd alone', () => {
    expect(layout).not.toMatch(/join\(\s*process\.cwd\(\),\s*"public",\s*"boot\.js"/);
  });
});
