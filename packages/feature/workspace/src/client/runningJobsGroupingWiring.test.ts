import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import en from '../../../../shared/i18n/locales/en.json';
import ko from '../../../../shared/i18n/locales/ko.json';

/**
 * The grouping only helps if the indicator is TOLD which project is open, and
 * only stays honest if it never draws an affirmative "nothing here" line.
 *
 * Neither is visible to `jobGroups.test.ts` (a pure helper cannot know who
 * calls it) nor to jsdom (no layout, no tabs) — so both are source assertions,
 * the convention this directory's neighbours follow.
 */

const CLIENT = __dirname;
const read = (name: string) => readFileSync(join(CLIENT, name), 'utf8');

describe('background jobs — grouped by project', () => {
  it('the top bar hands the indicator the open project', () => {
    const src = read('TabManagerTopBar.tsx');
    expect(src).toContain('<RunningJobsIndicator cwd={initialCwd} />');
  });

  it('the popover draws a section per project rather than one flat list', () => {
    const src = read('RunningJobsIndicator.tsx');
    expect(src).toContain('groupJobsByProject(rows, cwd)');
    expect(src).toMatch(/groups\.map\(\(group\)/);
    expect(src, 'the full path belongs on the heading — basenames collide').toContain(
      'title={group.cwd}'
    );
    expect(src).toContain("t('jobs.thisProject'");
  });

  it('shows only the open project’s jobs, and hides other projects entirely', () => {
    // A project open → the rows are filtered to it BEFORE grouping, so another
    // project's work is not merely under a divider but absent. The home view
    // (no cwd) keeps everything.
    const src = read('RunningJobsIndicator.tsx');
    expect(src).toContain('cwd ? kept.filter((job) => isJobInProject(job, cwd)) : kept');
    // Headers only make sense in the home view — one open project needs none.
    expect(src).toContain('const showHeaders = !cwd');
    expect(src).toMatch(/showHeaders && \(/);
  });

  it('drops a succeeded job at once and lets a failed one linger, then clear', () => {
    const src = read('RunningJobsIndicator.tsx');
    // Succeeded → gone immediately; anything else → kept until its TTL passes.
    // A finished naby task lingers like a failed job (its activity is what the reader opens).
    expect(src).toContain("if (job.status === 'succeeded' && job.kind !== 'task') return false");
    expect(src).toContain('now - ended < FAILED_JOB_TTL_MS');
    // A single self-cancelling timer clears an expired row while the list is open.
    expect(src).toMatch(/setTimeout\(\(\) => setNow\(Date\.now\(\)\)/);
  });

  it('the badge counts the open project, and other projects get one line', () => {
    // Field report 2026-12-16: a spinning "1" over "no background jobs in this
    // project" read as a ghost job. The badge now has the list's scope.
    const src = read('RunningJobsIndicator.tsx');
    expect(src).toContain('const badgeCount = cwd ? runningHere : runningCount');
    expect(src).toContain('{badgeCount}</span>');
    expect(src).not.toContain('{runningCount}</span>');
    expect(src).toContain('runningElsewhere > 0 &&');
    expect(src).toContain("t('jobs.elsewhereNote'");
    for (const dict of [en, ko]) {
      expect((dict as { jobs: Record<string, string> }).jobs.elsewhereNote).toBeTruthy();
    }
  });

  it('when a project is open, the empty line is scoped to THIS project', () => {
    // The list now shows only the open project's jobs (field request 2026-09-09),
    // so its empty state names that scope — "no background jobs in this project"
    // — rather than the whole-list "nothing running". The wording is about
    // background JOBS specifically: an SDK-owned wait (a Monitor) lives in the
    // transcript and the running badge, not in this list, so this line does not
    // claim nothing is happening.
    const src = read('RunningJobsIndicator.tsx');
    expect(src).toContain('rows.length === 0');
    expect(src).toContain("t('jobs.noneHere'");
    for (const dict of [en, ko]) {
      const jobs = (dict as { jobs: Record<string, string> }).jobs;
      expect(jobs.noneHere).toBeTruthy();
      // Still scoped to jobs, never an absolute "nothing is happening".
      expect(jobs.none).toBeTruthy();
    }
  });

  it('both dictionaries carry the new keys', () => {
    for (const dict of [en, ko]) {
      const jobs = (dict as { jobs: Record<string, string> }).jobs;
      expect(jobs.thisProject).toBeTruthy();
      expect(jobs.runningElsewhere).toContain('{{count}}');
      expect(jobs.runningElsewhere).toContain('{{here}}');
    }
  });
});

describe('top bar — no whole-window reload button', () => {
  it('does not reload the document (it cut off a running answer)', () => {
    const src = read('TabManagerTopBar.tsx');
    expect(src).not.toContain('window.location.reload()');
  });
});

describe('naby tasks in the jobs panel, and rows that open (2026-12-16)', () => {
  const src = readFileSync(join(__dirname, 'RunningJobsIndicator.tsx'), 'utf8');
  const route = readFileSync(join(__dirname, '../../../../../src/app/api/jobs/route.ts'), 'utf8');
  it('the API lists naby tasks with the shell jobs and answers ?id= with a detail', () => {
    expect(route).toMatch(/running: \[\.\.\.tasks\.running, \.\.\.live\]/);
    expect(route).toMatch(/backgroundTaskDetail\(id\)/);
    expect(route).toMatch(/readJobOutput\(id, DETAIL_OUTPUT_CHARS\)/);
  });
  it('a row opens into its activity, re-read only while open and running', () => {
    expect(src).toMatch(/setOpenId\(\(cur\) => \(cur === job\.id \? null : job\.id\)\)/);
    expect(src).toMatch(/<JobDetailView detail=\{detail\}/);
    expect(src).toMatch(/if \(!openRunning\) return/);
  });
});
