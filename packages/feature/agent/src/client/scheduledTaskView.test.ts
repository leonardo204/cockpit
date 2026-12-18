import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import i18n from '@cockpit/shared-i18n';
import {
  describeCron,
  formatNextFire,
  formatSchedule,
  scheduledTaskAnchor,
  SCHEDULED_TASKS_SETTINGS_SECTION,
  taskStatus,
} from './scheduledTaskView';

/** How a scheduled task reads on screen (specs/scheduled-tasks.md §7). */

const ko = i18n.getFixedT('ko') as unknown as (k: string, o?: Record<string, unknown>) => string;
const en = i18n.getFixedT('en') as unknown as (k: string, o?: Record<string, unknown>) => string;

describe('describeCron — the common shapes in words', () => {
  it('daily, weekdays, weekends, weekly, monthly (ko)', () => {
    expect(describeCron('0 9 * * *', ko, 'ko')).toBe('매일 09:00');
    expect(describeCron('0 9 * * 1-5', ko, 'ko')).toBe('평일 09:00');
    expect(describeCron('30 10 * * 0,6', ko, 'ko')).toBe('주말 10:30');
    expect(describeCron('0 9 * * 1', ko, 'ko')).toBe('매주 월 09:00');
    expect(describeCron('0 18 * * 1,3,5', ko, 'ko')).toBe('매주 월·수·금 18:00');
    expect(describeCron('0 9 1 * *', ko, 'ko')).toBe('매월 1일 09:00');
    expect(describeCron('0 9 * * 0-6', ko, 'ko')).toBe('매일 09:00');
    expect(describeCron('0 9 * * 7', ko, 'ko')).toBe('매주 일 09:00');
  });

  it('english too', () => {
    expect(describeCron('0 9 * * 1-5', en, 'en')).toBe('Weekdays 09:00');
    expect(describeCron('0 9 * * 2', en, 'en')).toBe('Every Tue 09:00');
  });

  it('anything else has no words — the caller shows the expression', () => {
    for (const c of ['*/15 * * * *', '0 9-17 * * *', '0 9 * 3 *', '0 9 1 * 1', '0 25 * * *', 'nonsense', '0 9 * * 1-9', '0 9 * * 5-1']) {
      expect(describeCron(c, ko, 'ko'), c).toBeUndefined();
    }
    expect(formatSchedule({ type: 'cron', cron: '*/15 * * * *' }, ko, 'ko')).toBe('*/15 * * * *');
    expect(formatSchedule({ type: 'cron', cron: '0 9 * * 1-5' }, ko, 'ko')).toBe('평일 09:00');
  });
});

describe('dates follow the screen language', () => {
  it('a run more than a day away is a date in Korean, not the old zh-CN "12月21日"', () => {
    const now = new Date(2026, 11, 18, 12, 0).getTime();
    const at = new Date(2026, 11, 21, 9, 0).getTime();
    const s = formatNextFire(at, ko, now, 'ko');
    expect(s).toContain('12월');
    expect(s).not.toContain('月');
    expect(s).toContain('09:00'); // 24-hour, no 오전/오후 in a one-line summary
  });

  it('inside a day it is relative', () => {
    expect(formatNextFire(10 * 60_000, ko, 0, 'ko')).toBe('10분 후');
  });

  it('no client file formats dates as zh-CN any more (scheduled tasks)', () => {
    for (const f of ['ScheduledTasksPanel.tsx', 'scheduledTaskView.ts']) {
      expect(readFileSync(join(__dirname, f), 'utf8'), f).not.toContain("'zh-CN'");
    }
  });
});

describe('status and anchors', () => {
  it('unread beats everything; error only for a live task', () => {
    expect(taskStatus({ unread: true, completed: true })).toBe('unread');
    expect(taskStatus({ completed: true, lastResult: 'error' })).toBe('completed');
    expect(taskStatus({ paused: true })).toBe('paused');
    expect(taskStatus({ lastResult: 'error' })).toBe('error');
    expect(taskStatus({})).toBe('active');
  });

  it('the settings section and anchor shape', () => {
    expect(SCHEDULED_TASKS_SETTINGS_SECTION).toBe('scheduled');
    expect(scheduledTaskAnchor('t-1')).toBe('scheduled-task:t-1');
  });
});

describe('the sidebar popover opens Settings, not the session', () => {
  const src = readFileSync(join(__dirname, 'ScheduledTasksPanel.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('a row click opens Settings on that task', () => {
    expect(src).toContain('openScheduledTasksSettings(task.id)');
    expect(src).not.toContain('onSwitchProject');
  });

  it('a footer link opens the section', () => {
    expect(src).toContain('data-testid="scheduled-tasks-manage"');
    expect(src).toContain("t('scheduledTasks.manageInSettings')");
  });

  it('the request is OpenSettings with the section and the task anchor', () => {
    expect(src).toMatch(/publishTopic\(Topics\.OpenSettings, \{\s*section: SCHEDULED_TASKS_SETTINGS_SECTION,\s*\.\.\.\(id \? \{ focus: scheduledTaskAnchor\(id\) \} : \{\}\),/);
  });
});
