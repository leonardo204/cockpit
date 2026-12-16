'use client';

// packages/feature/workspace/src/client/NabyTeamsSettings.tsx
//
// Settings → Connections → Microsoft Teams (specs/teams-graph.md §3.3).
//
// Sign in, sign out, the account and what the tenant actually granted, and a
// "check connection" that runs the first-login probe (§13): does /me answer,
// do chats carry the read marker the unread logic needs, does channel listing
// work. The app ids are folded under "Advanced": the defaults are the
// organization's registered app, and most people never touch them.

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface TeamsStatusView {
  available: boolean;
  secure: boolean;
  phase: 'idle' | 'signing-in' | 'error';
  error?: string;
  account?: { username: string; name?: string };
  grantedScopes?: string[];
  config: { clientId: string; tenantId: string; isDefault: boolean };
}

interface TeamsProbeView {
  me: { displayName?: string; mail?: string };
  chats: { sampled: number; withReadMarker: number; withPreview: number; unread: number };
  teams: { count: number } | { error: string };
}

async function post<T>(body: Record<string, unknown>): Promise<({ ok: true } & T) | { ok: false; error: string }> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return (await res.json()) as ({ ok: true } & T) | { ok: false; error: string };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

export function NabyTeamsSettings({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<TeamsStatusView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [probe, setProbe] = useState<TeamsProbeView | null>(null);
  const [clientId, setClientId] = useState('');
  const [tenantId, setTenantId] = useState('');

  const reload = useCallback(async () => {
    const r = await post<{ teams: TeamsStatusView }>({ action: 'teams.status' });
    if (r.ok) setStatus(r.teams);
  }, []);

  useEffect(() => {
    if (isOpen) void reload();
  }, [isOpen, reload]);

  // While the browser sign-in is open, watch for it to finish.
  useEffect(() => {
    if (status?.phase !== 'signing-in') return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [status?.phase, reload]);

  const login = useCallback(async () => {
    setError(null);
    setProbe(null);
    const r = await post<{ started: boolean }>({ action: 'teams.login' });
    if (!r.ok) setError(r.error);
    await reload();
  }, [reload]);

  const logout = useCallback(async () => {
    setBusy(true);
    setError(null);
    setProbe(null);
    const r = await post({ action: 'teams.logout' });
    if (!r.ok) setError(r.error);
    await reload();
    setBusy(false);
  }, [reload]);

  const check = useCallback(async () => {
    setBusy(true);
    setError(null);
    const r = await post<{ teamsProbe: TeamsProbeView }>({ action: 'teams.probe' });
    if (r.ok) setProbe(r.teamsProbe);
    else setError(r.error);
    await reload();
    setBusy(false);
  }, [reload]);

  const saveIds = useCallback(async () => {
    setError(null);
    // Only the fields typed in: an untouched field must not reset to the default.
    const r = await post<{ teams: TeamsStatusView }>({
      action: 'teams.config.set',
      ...(clientId.trim() ? { clientId } : {}),
      ...(tenantId.trim() ? { tenantId } : {}),
    });
    if (r.ok) {
      setStatus(r.teams);
      setClientId('');
      setTenantId('');
    } else setError(r.error);
  }, [clientId, tenantId]);

  if (!status) return <div className="text-xs text-muted-foreground">{t('teamsSettings.loading')}</div>;

  if (!status.available) {
    return <p className="text-xs text-muted-foreground leading-relaxed">{t('teamsSettings.desktopOnly')}</p>;
  }

  const connected = !!status.account;
  const channelGranted = status.grantedScopes?.some((s) => /ChannelMessage\.Read\.All$/i.test(s));

  return (
    <div className="space-y-3" data-testid="teams-settings">
      <p className="text-xs text-muted-foreground leading-relaxed">{t('teamsSettings.description')}</p>

      <div className="flex items-center gap-2 text-xs">
        {status.phase === 'signing-in' ? (
          <span className="text-[0.714rem] px-1.5 py-0.5 rounded-full bg-muted text-foreground">{t('teamsSettings.signingIn')}</span>
        ) : connected ? (
          <span className="text-[0.714rem] px-1.5 py-0.5 rounded-full bg-success/15 text-success">
            {t('teamsSettings.connected', { account: status.account!.name || status.account!.username })}
          </span>
        ) : (
          <span className="text-[0.714rem] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">{t('teamsSettings.notConnected')}</span>
        )}
        {connected && <span className="text-muted-foreground">{status.account!.username}</span>}
      </div>

      {!status.secure && <p className="text-xs text-destructive">{t('teamsSettings.insecure')}</p>}
      {status.phase === 'signing-in' && <p className="text-xs text-muted-foreground">{t('teamsSettings.signingInHint')}</p>}
      {status.phase === 'error' && status.error && (
        <p className="text-xs text-destructive break-words">{t('teamsSettings.signInFailed', { error: status.error })}</p>
      )}
      {error && <p className="text-xs text-destructive break-words">{error}</p>}

      <div className="flex gap-2 flex-wrap">
        {!connected ? (
          <button
            onClick={() => void login()}
            disabled={status.phase === 'signing-in' || !status.secure}
            className="text-xs px-3 py-1 rounded bg-brand text-white hover:opacity-90 disabled:opacity-50"
            data-testid="teams-login"
          >
            {t('teamsSettings.signIn')}
          </button>
        ) : (
          <>
            <button
              onClick={() => void check()}
              disabled={busy}
              className="text-xs px-3 py-1 rounded border border-border text-foreground hover:bg-muted disabled:opacity-50"
              data-testid="teams-check"
            >
              {t('teamsSettings.check')}
            </button>
            <button
              onClick={() => void logout()}
              disabled={busy}
              className="text-xs px-3 py-1 rounded border border-border text-foreground hover:bg-muted disabled:opacity-50"
            >
              {t('teamsSettings.signOut')}
            </button>
          </>
        )}
      </div>

      {connected && status.grantedScopes && (
        <div className="text-[0.714rem] text-muted-foreground">
          {t('teamsSettings.channels')}: {channelGranted ? t('teamsSettings.channelsOn') : t('teamsSettings.channelsOff')}
        </div>
      )}

      {probe && (
        <div className="text-xs rounded border border-border p-2 space-y-1" data-testid="teams-probe">
          <div>{t('teamsSettings.probeMe', { name: probe.me.displayName ?? '', mail: probe.me.mail ?? '' })}</div>
          <div>
            {t('teamsSettings.probeChats', {
              sampled: probe.chats.sampled,
              marker: probe.chats.withReadMarker,
              unread: probe.chats.unread,
            })}
          </div>
          <div>
            {'count' in probe.teams
              ? t('teamsSettings.probeTeams', { count: probe.teams.count })
              : t('teamsSettings.probeTeamsFailed', { error: probe.teams.error })}
          </div>
          {probe.chats.sampled > 0 && probe.chats.withReadMarker === 0 && (
            <div className="text-amber-600 dark:text-amber-400">{t('teamsSettings.probeNoMarker')}</div>
          )}
        </div>
      )}

      <p className="text-[0.714rem] text-muted-foreground leading-relaxed">{t('teamsSettings.dataNote')}</p>

      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">{t('teamsSettings.advanced')}</summary>
        <div className="mt-2 space-y-2">
          <div className="text-[0.714rem] text-muted-foreground font-mono break-all">
            Client ID {status.config.clientId}
            <br />
            Tenant ID {status.config.tenantId}
            {status.config.isDefault ? ` (${t('teamsSettings.default')})` : ''}
          </div>
          <input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Client ID"
            className="w-full text-xs px-2 py-1 rounded border border-border bg-background text-foreground font-mono"
          />
          <input
            value={tenantId}
            onChange={(e) => setTenantId(e.target.value)}
            placeholder="Tenant ID"
            className="w-full text-xs px-2 py-1 rounded border border-border bg-background text-foreground font-mono"
          />
          <div className="flex gap-2 items-center">
            <button
              onClick={() => void saveIds()}
              disabled={!clientId.trim() && !tenantId.trim()}
              className="text-xs px-2 py-1 rounded border border-border text-foreground hover:bg-muted disabled:opacity-50"
            >
              {t('teamsSettings.saveIds')}
            </button>
            <span className="text-[0.714rem] text-muted-foreground">{t('teamsSettings.idsHint')}</span>
          </div>
        </div>
      </details>
    </div>
  );
}
