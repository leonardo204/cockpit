import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import i18n from '@cockpit/shared-i18n';
import type { ScheduledTask } from '@cockpit/feature-agent';

/**
 * Settings › Scheduled tasks (specs/scheduled-tasks.md §7). Rendered statically
 * (this repo has no DOM harness); the wiring is checked against the source.
 */

const state: { tasks: ScheduledTask[] } = { tasks: [] };
vi.mock('@cockpit/feature-agent', async (orig) => {
  const real = await orig<typeof import('@cockpit/feature-agent')>();
  const noop = () => {};
  return {
    ...real,
    useScheduledTasks: () => ({
      tasks: state.tasks,
      unreadCount: 0,
      reload: noop,
      pauseTask: noop,
      resumeTask: noop,
      triggerTask: noop,
      deleteTask: async () => {},
      updateTask: noop,
      markRead: noop,
      markAllRead: noop,
      reorderTasks: noop,
      createTask: async () => null,
    }),
  };
});

const { ScheduledTasksSettings } = await import('./ScheduledTasksSettings');

const task = (over: Partial<ScheduledTask>): ScheduledTask => ({
  id: 't-1',
  cwd: '/Users/me/work/sample-app',
  tabId: 'tab',
  sessionId: 's-1',
  message: 'Summarise last week',
  type: 'cron',
  cron: '0 9 * * 1-5',
  nextFireTime: Date.now() + 3 * 86_400_000,
  paused: false,
  createdAt: Date.now() - 86_400_000,
  ...over,
});

const render = () =>
  renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ScheduledTasksSettings isOpen onOpenSession={() => {}} />
    </I18nextProvider>,
  );

beforeAll(async () => {
  await i18n.changeLanguage('ko');
});

describe('Settings › Scheduled tasks', () => {
  it('empty: says how to make one', () => {
    state.tasks = [];
    const html = render();
    expect(html).toContain('예약 작업이 없어요');
  });

  it('lists active first, then completed, with schedule in words and project name', () => {
    state.tasks = [
      task({ id: 'done', message: 'Old one', completed: true, lastResult: 'success', type: 'once', delayMinutes: 5 }),
      task({ id: 'live', createdBy: 'naby' }),
    ];
    const html = render();
    expect(html.indexOf('Summarise last week')).toBeLessThan(html.indexOf('Old one'));
    expect(html).toContain('평일 09:00');
    expect(html).toContain('sample-app');
    expect(html).toContain('나비가 만듦');
    expect(html).toContain('data-settings-anchor="scheduled-task:live"');
    expect(html).toContain('완료됨 (1)');
    // Rows start closed: no detail until one is selected.
    expect(html).not.toContain('scheduled-task-detail');
  });
});

describe('wiring', () => {
  const code = (f: string) =>
    readFileSync(join(__dirname, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');

  it('the section is in the nav and the modal renders it', () => {
    expect(code('settingsNav.tsx')).toContain("id: 'scheduled'");
    expect(code('SettingsModal.tsx')).toContain("section === 'scheduled'");
    expect(code('SettingsModal.tsx')).toContain('<ScheduledTasksSettings');
  });

  it('"open conversation" closes Settings and switches to the session', () => {
    expect(code('SettingsModal.tsx')).toMatch(/onClose\(\);\s*onOpenSession\(taskCwd, sid\);/);
    expect(code('Workspace.tsx')).toContain('onOpenSession={handleSwitchProject}');
  });

  it('a popover row lands on its task: the section takes the focus request', () => {
    const src = code('ScheduledTasksSettings.tsx');
    expect(src).toContain('takeSettingsFocus(SCHEDULED_TASK_ANCHOR_PREFIX)');
    expect(src).toContain('SETTINGS_FOCUS_EVENT');
  });

  it('delete asks twice', () => {
    const src = code('ScheduledTasksSettings.tsx');
    expect(src).toContain('scheduled-task-delete-confirm');
    expect(src).toMatch(/setConfirmDelete\(task\.id\)/);
  });

  it('the sidebar no longer hands the popover a session switch', () => {
    expect(code('ProjectSidebar.tsx')).not.toMatch(/<ScheduledTasksPanel[\s\S]{0,200}onSwitchProject/);
  });
});
