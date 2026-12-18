'use client';

/**
 * SETTINGS › SCHEDULED TASKS (specs/scheduled-tasks.md §7, user request
 * 2026-12-18: "scheduled tasks are a big feature — put them in Settings").
 *
 * The sidebar popover is a glance; this is where a task is managed. Every task,
 * active first, as a row that opens in place to show what it sends, when it runs,
 * how the last run went and what it does about missed runs, with the actions:
 * run now, edit, pause/resume, open its session, delete (asked twice).
 *
 * A row in the popover opens Settings here on that task (`scheduled-task:<id>`,
 * settingsFocus). The list is the same `useScheduledTasks` the sidebar uses, so a
 * change in either place shows in both.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatNextFire,
  formatSchedule,
  formatWhen,
  ScheduleTaskPopover,
  SCHEDULED_TASK_ANCHOR_PREFIX,
  scheduledTaskAnchor,
  STATUS_DOT,
  taskStatus,
  useScheduledTasks,
  type ScheduledTask,
} from '@cockpit/feature-agent';
import { projectNameFromCwd } from '@cockpit/shared-utils';
import { SETTINGS_FOCUS_EVENT, takeSettingsFocus } from './settingsFocus';

const MUTED = 'text-xs text-muted-foreground';
const BTN = 'rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent disabled:opacity-50';

type Props = {
  isOpen: boolean;
  /** Open the task's conversation (closes Settings). */
  onOpenSession?: (cwd: string, sessionId: string) => void;
};

function statusLabel(task: ScheduledTask, t: (k: string) => string): string {
  if (task.completed) return t('scheduledTasks.completed');
  if (task.paused) return t('scheduledTasks.paused');
  return t('common.running');
}

function resultLabel(task: ScheduledTask, t: (k: string) => string): string {
  if (task.lastResult === 'success') return t('scheduledTasks.success');
  if (task.lastResult === 'skipped') return t('scheduledTasks.skipped');
  return t('scheduledTasks.failure');
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2 py-1 text-sm">
      <div className={MUTED}>{label}</div>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

export function ScheduledTasksSettings({ isOpen, onOpenSession }: Props) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { tasks, reload, pauseTask, resumeTask, triggerTask, deleteTask, updateTask, markRead } = useScheduledTasks();
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    reload();
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [isOpen, reload]);

  // A popover row opened Settings on one task: open that row and scroll to it.
  const takeFocus = useCallback(() => {
    const anchor = takeSettingsFocus(SCHEDULED_TASK_ANCHOR_PREFIX);
    if (!anchor) return;
    const id = anchor.slice(SCHEDULED_TASK_ANCHOR_PREFIX.length);
    setOpenId(id);
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-settings-anchor="${CSS.escape(anchor)}"]`);
      el?.scrollIntoView({ block: 'center' });
    });
  }, []);
  useEffect(() => {
    if (!isOpen) return;
    takeFocus();
    window.addEventListener(SETTINGS_FOCUS_EVENT, takeFocus);
    return () => window.removeEventListener(SETTINGS_FOCUS_EVENT, takeFocus);
  }, [isOpen, takeFocus]);

  const active = useMemo(() => tasks.filter((x) => !x.completed), [tasks]);
  const done = useMemo(() => tasks.filter((x) => x.completed), [tasks]);

  const toggle = (task: ScheduledTask) => {
    setConfirmDelete(null);
    setOpenId((cur) => (cur === task.id ? null : task.id));
    if (task.unread) markRead(task.id);
  };

  const renderTask = (task: ScheduledTask) => {
    const open = openId === task.id;
    const status = taskStatus(task);
    return (
      <li
        key={task.id}
        data-testid="scheduled-task-settings-row"
        data-settings-anchor={scheduledTaskAnchor(task.id)}
        className={`rounded-lg border ${open ? 'border-brand/50 bg-accent/30' : 'border-border'} ${task.completed ? 'opacity-70' : ''}`}
      >
        <button
          type="button"
          onClick={() => toggle(task)}
          aria-expanded={open}
          className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left"
        >
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
          <span className="min-w-0 flex-1">
            <span className={`block text-sm text-foreground ${open ? '' : 'truncate'}`}>{task.message}</span>
            <span className={`mt-0.5 block ${MUTED}`}>
              {projectNameFromCwd(task.cwd) || task.cwd} · {formatSchedule(task, t, locale)} ·{' '}
              {task.completed
                ? resultLabel(task, t)
                : task.paused
                  ? t('scheduledTasks.paused')
                  : t('scheduledTasks.nextRun', { when: formatNextFire(task.nextFireTime, t, Date.now(), locale) })}
            </span>
          </span>
          {task.createdBy === 'naby' ? (
            <span className="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-[0.625rem] text-brand">{t('scheduledTasks.byNaby')}</span>
          ) : null}
        </button>

        {open ? (
          <div className="border-t border-border/60 px-3 pb-3 pt-2" data-testid="scheduled-task-detail">
            <Row label={t('scheduledTasks.fieldStatus')}>{statusLabel(task, t)}</Row>
            <Row label={t('scheduledTasks.fieldSchedule')}>
              {formatSchedule(task, t, locale)}
              {task.type === 'cron' && task.cron ? <span className={`ml-2 font-mono ${MUTED}`}>{task.cron}</span> : null}
            </Row>
            {!task.completed && !task.paused && task.nextFireTime ? (
              <Row label={t('scheduledTasks.fieldNext')}>{formatWhen(task.nextFireTime, locale)}</Row>
            ) : null}
            <Row label={t('scheduledTasks.fieldLast')}>
              {task.lastFiredAt ? (
                <>
                  {formatWhen(task.lastFiredAt, locale)} · {resultLabel(task, t)}
                  {task.lastLateBy && task.lastLateBy > 0 ? (
                    <span className={`ml-1 ${MUTED}`}>
                      ({t('scheduledTasks.ranLate', { minutes: Math.max(1, Math.round(task.lastLateBy / 60_000)) })})
                    </span>
                  ) : null}
                </>
              ) : (
                <span className={MUTED}>{t('scheduledTasks.neverRun')}</span>
              )}
            </Row>
            <Row label={t('scheduledTasks.fieldMissed')}>
              {task.missed === 'skip' ? t('scheduledTasks.missedSkip') : t('scheduledTasks.missedRunLate')}
            </Row>
            {task.until ? <Row label={t('scheduledTasks.fieldUntil')}>{task.until}</Row> : null}
            <Row label={t('scheduledTasks.fieldProject')}>
              <span className="font-mono text-xs">{task.cwd}</span>
            </Row>
            <Row label={t('scheduledTasks.fieldCreated')}>
              {formatWhen(task.createdAt, locale)}
              {task.createdBy === 'naby' ? ` · ${t('scheduledTasks.byNaby')}` : ''}
            </Row>

            <div className="mt-3 flex flex-wrap gap-2">
              {!task.completed ? (
                <>
                  <button type="button" className={BTN} onClick={() => triggerTask(task.id)} data-testid="scheduled-task-run">
                    {t('scheduledTasks.runNow')}
                  </button>
                  <button type="button" className={BTN} onClick={() => setEditing(task)} data-testid="scheduled-task-edit">
                    {t('common.edit')}
                  </button>
                  <button
                    type="button"
                    className={BTN}
                    onClick={() => (task.paused ? resumeTask(task.id) : pauseTask(task.id))}
                    data-testid="scheduled-task-pause"
                  >
                    {task.paused ? t('scheduledTasks.resume') : t('scheduledTasks.pause')}
                  </button>
                </>
              ) : null}
              {onOpenSession && task.sessionId ? (
                <button type="button" className={BTN} onClick={() => onOpenSession(task.cwd, task.sessionId)} data-testid="scheduled-task-open-session">
                  {t('scheduledTasks.openSession')}
                </button>
              ) : null}
              {confirmDelete === task.id ? (
                <>
                  <button
                    type="button"
                    className={`${BTN} border-destructive/60 text-destructive`}
                    onClick={() => {
                      setConfirmDelete(null);
                      setOpenId(null);
                      void deleteTask(task.id);
                    }}
                    data-testid="scheduled-task-delete-confirm"
                  >
                    {t('scheduledTasks.deleteConfirm')}
                  </button>
                  <button type="button" className={BTN} onClick={() => setConfirmDelete(null)}>
                    {t('common.cancel')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={`${BTN} text-destructive`}
                  onClick={() => setConfirmDelete(task.id)}
                  data-testid="scheduled-task-delete"
                >
                  {t('common.delete')}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div className="space-y-4" data-testid="scheduled-tasks-settings">
      <p className={MUTED}>{t('scheduledTasks.settingsIntro')}</p>

      {tasks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          {t('scheduledTasks.settingsEmpty')}
        </div>
      ) : (
        <>
          {active.length > 0 ? <ul className="space-y-2">{active.map(renderTask)}</ul> : null}
          {done.length > 0 ? (
            <div className="space-y-2">
              <div className={MUTED}>{t('scheduledTasks.completedCount', { count: done.length })}</div>
              <ul className="space-y-2">{done.map(renderTask)}</ul>
            </div>
          ) : null}
        </>
      )}

      {editing ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center">
          <div className="absolute inset-0 bg-black/30" onClick={() => setEditing(null)} />
          <div className="relative">
            <ScheduleTaskPopover
              onClose={() => setEditing(null)}
              onCreate={() => {}}
              editTask={{
                id: editing.id,
                message: editing.message,
                type: editing.type,
                delayMinutes: editing.delayMinutes,
                intervalMinutes: editing.intervalMinutes,
                activeFrom: editing.activeFrom,
                activeTo: editing.activeTo,
                cron: editing.cron,
                missed: editing.missed,
              }}
              onUpdate={(id, params) => {
                updateTask(id, params);
                setEditing(null);
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
