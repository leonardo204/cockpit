'use client';

/**
 * ACCOUNT AND SYNC — sign-in and device registration (plan-naby 2.2).
 *
 * One screen per phase the server reports (syncService.ts):
 *   signed out → sign in with the company account (browser);
 *   no account → start on this device → the recovery code, until "I stored it";
 *   account exists, this device unknown → ask to join → type the code shown on
 *     another device, or the recovery code;
 *   active → this account, the devices (approve a waiting one, revoke one),
 *     sign out.
 * The automatic sync itself, projects and storage come with plan-naby 2.4.
 *
 * Shown only with the preview switch on (labs.deviceSync, until release) and
 * acted on only from the desktop window; the server refuses the rest.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { Effect } from 'effect';
import { syncAction, type SyncAnswer, type SyncDeviceView, type SyncProjectView, type SyncStatusView } from './effect/syncClient';
import { projectCodeText } from './syncCodeView';

const POLL_MS = 3000;

type ActionBody = Parameters<typeof syncAction>[0];

async function call(body: ActionBody): Promise<SyncAnswer> {
  const exit = await BrowserRuntime.runPromise(syncAction(body).pipe(Effect.either));
  return exit._tag === 'Right' ? exit.right : { error: 'network' };
}

const btn = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-secondary disabled:opacity-50';
const primary = 'rounded-md bg-brand px-3 py-1.5 text-sm text-brand-foreground hover:opacity-90 disabled:opacity-50';

export function SyncSettingsPanel({ initial }: { initial?: SyncStatusView }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SyncStatusView | undefined>(initial);
  const [devices, setDevices] = useState<SyncDeviceView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [approving, setApproving] = useState<{ deviceId: string; code: string } | null>(null);

  const [projects, setProjects] = useState<SyncProjectView[]>([]);
  const [auto, setAuto] = useState(true);
  const [storage, setStorage] = useState<{ usedBytes: number; quotaBytes: number } | null>(null);
  const apply = useCallback((a: SyncAnswer) => {
    if (a.status) setStatus(a.status);
    if (a.devices) setDevices(a.devices);
    if (a.projects) setProjects(a.projects);
    if (typeof a.auto === 'boolean') setAuto(a.auto);
    if (a.storage) setStorage(a.storage);
    setError(a.error ?? null);
  }, []);

  const act = useCallback(
    async (body: ActionBody) => {
      setBusy(true);
      try {
        const a = await call(body);
        apply(a);
        return a;
      } finally {
        setBusy(false);
      }
    },
    [apply],
  );

  useEffect(() => {
    void call({ action: 'status' }).then(apply);
  }, [apply]);


  const phase = status?.phase;
  useEffect(() => {
    if (phase === 'active') {
      void call({ action: 'devices' }).then(apply);
      void call({ action: 'storage' }).then(apply);
    }
    if (phase === 'active' || phase === 'recovery-code') void call({ action: 'projects' }).then(apply);
  }, [phase, apply]);

  const toggleProject = useCallback(
    async (p: SyncProjectView) => {
      if (p.enabled) {
        // Off for every device; the server copy goes only if the user says so.
        const wipe = window.confirm(t('sync.projectOffConfirm', { project: p.title }));
        await act({ action: 'setProject', commonId: p.commonId, enabled: false, deleteServerData: wipe });
      } else {
        await act({ action: 'setProject', commonId: p.commonId, enabled: true });
      }
    },
    [act, t],
  );

  const projectList = (
    <div className="space-y-1" data-testid="sync-projects">
      <p className="text-sm font-medium">{t('sync.projectsTitle')}</p>
      <p className="text-xs text-muted-foreground">{t('sync.projectsNote')}</p>
      <ul className="divide-y divide-border rounded-md border border-border">
        {projects.map((p) => {
          const code = projectCodeText(p, t);
          return (
          <li key={p.commonId} className="flex items-center gap-2 px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{p.title}</span>
              {code ? (
                <span
                  className={`block text-xs ${code.tone === 'warn' ? 'text-amber-600' : 'text-muted-foreground'}`}
                  data-testid="sync-project-code"
                >
                  {code.text}
                </span>
              ) : null}
            </span>
            {p.unlinked && <span className="text-xs text-muted-foreground">{t('sync.linkFolderNeeded')}</span>}
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={p.enabled} disabled={busy} onChange={() => void toggleProject(p)} data-testid="sync-project-toggle" />
              {t('sync.projectOn')}
            </label>
          </li>
          );
        })}
        <li className="px-3 py-1.5 text-xs text-muted-foreground">{t('sync.teamsNotSynced')}</li>
      </ul>
    </div>
  );

  // A device that asks to join while this screen is open shows up without
  // reopening it (every 10 s; the account API allows 60 calls a minute).
  useEffect(() => {
    if (phase !== 'active') return;
    const id = setInterval(() => void call({ action: 'devices' }).then(apply), 10_000);
    return () => clearInterval(id);
  }, [phase, apply]);

  // The new device waits for its approver.
  useEffect(() => {
    if (phase !== 'pending' || !status?.awaitingApproval) return;
    const id = setInterval(() => void call({ action: 'checkPairing' }).then(apply), POLL_MS);
    return () => clearInterval(id);
  }, [phase, status?.awaitingApproval, apply]);

  // The approving device waits for the new device to type the code.
  useEffect(() => {
    if (!approving) return;
    const id = setInterval(async () => {
      const a = await call({ action: 'approveCheck', deviceId: approving.deviceId });
      if (a.result === 'approved' || a.result === 'expired') {
        setApproving(null);
        if (a.result === 'expired') setError('expired');
        apply(await call({ action: 'devices' }));
      } else if (a.error) setError(a.error);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [approving, apply]);

  const errorText = error ? t(`sync.error.${error.replace(/[:]/g, '_')}`, { defaultValue: t('sync.error.generic') }) : null;
  if (!status) return <div className="text-sm text-muted-foreground">{t('sync.loading')}</div>;

  const head = status.email ? (
    <p className="text-sm text-muted-foreground" data-testid="sync-account">
      {t('sync.signedInAs', { email: status.email, device: status.deviceName ?? '' })}
    </p>
  ) : null;

  return (
    <div className="space-y-3" data-testid="sync-panel" data-phase={status.phase}>
      {errorText && (
        <p role="alert" className="text-sm text-destructive" data-testid="sync-error">
          {errorText}
        </p>
      )}

      {status.phase === 'unavailable' && (
        <p className="text-sm text-muted-foreground">{t(status.reason === 'insecure' ? 'sync.insecure' : 'sync.desktopOnly')}</p>
      )}

      {(status.phase === 'signed-out' || status.phase === 'relogin') && (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">{t(status.phase === 'relogin' ? 'sync.relogin' : 'sync.intro')}</p>
          <button className={primary} disabled={busy} onClick={() => void act({ action: 'login' })} data-testid="sync-login">
            {t('sync.login')}
          </button>
        </div>
      )}

      {status.phase === 'unreachable' && (
        <div className="space-y-2">
          {head}
          <p className="text-sm text-muted-foreground">{t('sync.unreachable')}</p>
          <button className={btn} disabled={busy} onClick={() => void act({ action: 'status' })}>
            {t('sync.retry')}
          </button>
        </div>
      )}

      {status.phase === 'no-account' && (
        <div className="space-y-2">
          {head}
          <p className="text-sm text-muted-foreground">{t('sync.firstDeviceIntro')}</p>
          <button className={primary} disabled={busy} onClick={() => void act({ action: 'setupFirst' })} data-testid="sync-setup-first">
            {t('sync.startHere')}
          </button>
        </div>
      )}

      {status.phase === 'recovery-code' && (
        <div className="space-y-2">
          {head}
          <p className="text-sm">{t('sync.recoveryIntro')}</p>
          <p className="select-all rounded-md bg-muted px-3 py-2 font-mono text-base tracking-wider" data-testid="sync-recovery-code">
            {status.recoveryCode}
          </p>
          <p className="text-xs text-muted-foreground">{t('sync.recoveryWarning')}</p>
          <button className={primary} disabled={busy} onClick={() => void act({ action: 'confirmRecovery' })} data-testid="sync-recovery-saved">
            {t('sync.recoverySaved')}
          </button>
          <p className="text-xs text-muted-foreground">{t('sync.beforeFirstUpload')}</p>
          {projectList}
        </div>
      )}

      {status.phase === 'unregistered' && (
        <div className="space-y-2">
          {head}
          <p className="text-sm text-muted-foreground">{t('sync.joinIntro')}</p>
          <button className={primary} disabled={busy} onClick={() => void act({ action: 'requestDevice' })} data-testid="sync-request-device">
            {t('sync.requestJoin')}
          </button>
        </div>
      )}

      {status.phase === 'pending' && (
        <div className="space-y-3">
          {head}
          {status.awaitingApproval ? (
            <p className="text-sm text-muted-foreground" data-testid="sync-waiting">
              {t('sync.waitingApproval')}
            </p>
          ) : (
            <div className="space-y-1">
              <p className="text-sm">{t('sync.enterCodeIntro')}</p>
              <div className="flex gap-2">
                <input
                  className="flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-sm"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  data-testid="sync-code-input"
                />
                <button className={primary} disabled={busy || !code.trim()} onClick={() => void act({ action: 'enterCode', code })}>
                  {t('sync.confirm')}
                </button>
              </div>
            </div>
          )}
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">{t('sync.recoverIntro')}</p>
            <div className="flex gap-2">
              <input
                className="flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-sm"
                value={recovery}
                onChange={(e) => setRecovery(e.target.value)}
                data-testid="sync-recovery-input"
              />
              <button className={btn} disabled={busy || !recovery.trim()} onClick={() => void act({ action: 'recover', code: recovery })}>
                {t('sync.useRecovery')}
              </button>
            </div>
          </div>
        </div>
      )}

      {status.phase === 'revoked' && (
        <div className="space-y-2" data-testid="sync-revoked">
          {head}
          <p className="text-sm text-muted-foreground">{t('sync.revoked')}</p>
          <button className={btn} disabled={busy} onClick={() => void act({ action: 'requestDevice' })}>
            {t('sync.requestJoin')}
          </button>
        </div>
      )}

      {status.phase === 'active' && (
        <div className="space-y-3">
          {head}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={auto}
              disabled={busy}
              onChange={(e) => void act({ action: 'setAuto', on: e.target.checked })}
              data-testid="sync-auto"
            />
            {t('sync.autoSync')}
          </label>
          <p className="text-xs text-muted-foreground">{t('sync.autoSyncNote')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={primary}
              disabled={busy}
              onClick={async () => {
                await act({ action: 'runNow' });
                apply(await call({ action: 'projects' }));
                apply(await call({ action: 'storage' }));
              }}
              data-testid="sync-run-now"
            >
              {busy ? t('sync.running') : t('sync.runNow')}
            </button>
            {status.lastRun && (
              <span className="text-xs text-muted-foreground" data-testid="sync-last-run">
                {status.lastRun.error
                  ? t('sync.lastRunFailed', { time: new Date(status.lastRun.at).toLocaleTimeString() })
                  : t('sync.lastRun', {
                      time: new Date(status.lastRun.at).toLocaleTimeString(),
                      received: status.lastRun.received,
                      sent: status.lastRun.sent,
                    })}
                {status.lastRun.forked > 0 ? ` ${t('sync.lastRunForked', { count: status.lastRun.forked })}` : ''}
              </span>
            )}
          </div>
          <ul className="divide-y divide-border rounded-md border border-border" data-testid="sync-devices">
            {devices
              .filter((d) => d.status !== 'revoked')
              .map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{d.name}</span>
                  <span className="text-xs text-muted-foreground">{d.platform}</span>
                  {d.thisDevice && <span className="text-xs text-muted-foreground">{t('sync.thisDevice')}</span>}
                  {d.status === 'pending' && <span className="text-xs text-amber-600">{t('sync.waitingDevice')}</span>}
                  <span className="flex-1" />
                  {d.status === 'pending' &&
                    (approving?.deviceId === d.id ? (
                      <span className="font-mono text-sm tracking-wider" data-testid="sync-approval-code">
                        {approving.code}
                      </span>
                    ) : (
                      <button
                        className={primary}
                        disabled={busy}
                        data-testid="sync-approve"
                        onClick={async () => {
                          const a = await act({ action: 'approveStart', deviceId: d.id });
                          if (a.approval) setApproving({ deviceId: d.id, code: a.approval.code });
                        }}
                      >
                        {t('sync.approve')}
                      </button>
                    ))}
                  {d.status === 'active' && !d.thisDevice && (
                    <button
                      className={btn}
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(t('sync.revokeConfirm', { device: d.name }))) void act({ action: 'revoke', deviceId: d.id }).then(() => act({ action: 'devices' }));
                      }}
                    >
                      {t('sync.revoke')}
                    </button>
                  )}
                </li>
              ))}
          </ul>
          {approving && <p className="text-xs text-muted-foreground">{t('sync.approvalHint')}</p>}
          {projectList}
          <div className="space-y-1" data-testid="sync-storage">
            <p className="text-sm font-medium">{t('sync.storageTitle')}</p>
            {storage && (
              <p className="text-xs text-muted-foreground">
                {t('sync.storageUsed', { used: (storage.usedBytes / 1048576).toFixed(1), quota: Math.round(storage.quotaBytes / 1048576) })}
              </p>
            )}
            <button
              className={btn}
              disabled={busy}
              data-testid="sync-delete-account"
              onClick={() => {
                if (window.confirm(t('sync.deleteAccountConfirm')) && window.confirm(t('sync.deleteAccountConfirm2'))) void act({ action: 'deleteAccount' });
              }}
            >
              {t('sync.deleteAccount')}
            </button>
          </div>
          <button className={btn} disabled={busy} onClick={() => void act({ action: 'signOut' })} data-testid="sync-sign-out">
            {t('sync.signOut')}
          </button>
        </div>
      )}
    </div>
  );
}
