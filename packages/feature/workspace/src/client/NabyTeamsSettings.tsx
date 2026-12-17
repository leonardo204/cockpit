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
  deviceCode?: { userCode: string; verificationUri: string; expiresAt: number };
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

interface NotifyPrefsView {
  enabled: boolean;
  intervalMin: number;
  delayMin: number;
  oneOnOne: boolean;
  mentions: boolean;
  watched: boolean;
}
interface NotifyView {
  prefs: NotifyPrefsView;
  last?: { at: number; checkedChats: number; notified: number; error?: string; skipped?: string };
  check?: { checkedChats: number; notified: number; skipped?: string };
}

interface StorageView {
  retentionDays: number;
  rooms: {
    roomId: string;
    name: string;
    count: number;
    oldest: string | null;
    keepAll: boolean;
    bytes: number;
    external: number;
    backfill?: { state: string; fetched: number; error?: string };
  }[];
  total: number;
  chunks: { total: number; embedded: number } | null;
  fileBytes: number;
  unwatched: { roomId: string; name: string; count: number; bytes: number }[];
}

/** 1.2 MB, 340 KB: what a person reads at a glance. */
function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** Settings → Connections → Teams → what is stored for search (teams-graph §5c.5). */
function TeamsStorageSettings() {
  const { t } = useTranslation();
  const [view, setView] = useState<StorageView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const run = useCallback(async (body: Record<string, unknown>, tag: string) => {
    setBusy(tag);
    setNote(null);
    const r = await post<{ teamsStorage: StorageView }>(body);
    setBusy(null);
    if (r.ok) setView(r.teamsStorage);
    else setNote(r.error);
  }, []);
  useEffect(() => {
    void run({ action: 'teams.storage' }, '');
  }, [run]);
  // While a full-history fetch runs, keep its count moving.
  const anyRunning = view?.rooms.some((r) => r.backfill?.state === 'running') ?? false;
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => {
      void post<{ teamsStorage: StorageView }>({ action: 'teams.storage' }).then((r) => {
        if (r.ok) setView(r.teamsStorage);
      });
    }, 3000);
    return () => clearInterval(timer);
  }, [anyRunning]);
  // CLEARING THE INDEX (2026-12-17): one room, what is older than N days, or all.
  // The sign-in, the watched rooms and the room notes stay; new messages keep
  // arriving; cleared history comes back only through "fetch older history".
  const [olderDays, setOlderDays] = useState(90);
  const clear = useCallback(
    async (body: Record<string, unknown>, confirmText: string, tag: string) => {
      if (!window.confirm(confirmText)) return;
      setBusy(tag);
      setNote(null);
      const r = await post<{ teamsStorage: StorageView; cleared?: number }>({ action: 'teams.storage.clear', ...body });
      setBusy(null);
      if (r.ok) {
        setView(r.teamsStorage);
        setNote(t('teamsSettings.storage.cleared', { count: r.cleared ?? 0 }));
      } else setNote(r.error);
    },
    [t],
  );
  if (!view) return null;
  return (
    <div className="space-y-2 rounded border border-border p-2" data-testid="teams-storage-settings">
      <div className="text-xs font-medium text-foreground">{t('teamsSettings.storage.title')}</div>
      <p className="text-[0.714rem] text-muted-foreground leading-relaxed">{t('teamsSettings.storage.description')}</p>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className="flex items-center gap-1">
          {t('teamsSettings.storage.retention')}
          <select
            value={view.retentionDays}
            onChange={(e) => void run({ action: 'teams.storage.set', retentionDays: Number(e.target.value) }, 'ret')}
            className="text-xs px-1 py-0.5 rounded border border-border bg-background"
          >
            {[30, 90, 180, 365].map((d) => (
              <option key={d} value={d}>
                {t('teamsSettings.storage.days', { count: d })}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => void run({ action: 'teams.sync.now' }, 'sync')}
          disabled={busy !== null}
          className="text-xs px-2 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50"
        >
          {busy === 'sync' ? t('teamsSettings.storage.syncing') : t('teamsSettings.storage.syncNow')}
        </button>
        <span className="text-muted-foreground" data-testid="teams-storage-size">
          {t('teamsSettings.storage.onDisk', { size: formatBytes(view.fileBytes) })}
          {' · '}
          {t('teamsSettings.storage.total', { count: view.total })}
          {view.chunks
            ? ` · ${t('teamsSettings.storage.embedded', { done: view.chunks.embedded, total: view.chunks.total })}`
            : ''}
        </span>
      </div>
      {view.chunks && view.chunks.total > 0 && view.chunks.embedded === 0 && (
        <div className="text-[0.714rem] text-muted-foreground">{t('teamsSettings.storage.semanticOff')}</div>
      )}
      {view.rooms.length === 0 ? (
        <div className="text-[0.714rem] text-muted-foreground">{t('teamsSettings.storage.noRooms')}</div>
      ) : (
        <div className="space-y-1">
          {view.rooms.map((r) => (
            <div key={r.roomId} className="flex items-center gap-2 text-xs">
              <span className="flex-1 min-w-0 truncate">
                {r.name}
                {r.external > 0 && <span className="ml-1 text-[0.65rem] text-amber-600">{t('teamsSettings.storage.external', { count: r.external })}</span>}
              </span>
              <span className="text-muted-foreground whitespace-nowrap">
                {t('teamsSettings.storage.roomCount', { count: r.count })}
                {r.oldest ? ` · ${r.oldest.slice(0, 10)}~` : ''}
                {r.bytes > 0 ? ` · ${formatBytes(r.bytes)}` : ''}
              </span>
              {r.count > 0 && (
                <button
                  onClick={() => void clear({ scope: 'room', roomId: r.roomId }, t('teamsSettings.storage.clearRoomConfirm', { name: r.name }), `clear:${r.roomId}`)}
                  disabled={busy !== null}
                  data-testid="teams-storage-clear-room"
                  className="text-[0.714rem] px-1.5 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50 whitespace-nowrap"
                >
                  {t('teamsSettings.storage.clearRoom')}
                </button>
              )}
              {r.backfill?.state === 'running' ? (
                <span className="text-[0.714rem] text-muted-foreground whitespace-nowrap">
                  {t('teamsSettings.storage.fullRunning', { count: r.backfill.fetched })}
                </span>
              ) : (
                <>
                  {!r.keepAll && (
                    <button
                      onClick={() => void run({ action: 'teams.backfill', roomId: r.roomId }, r.roomId)}
                      disabled={busy !== null}
                      className="text-[0.714rem] px-1.5 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50 whitespace-nowrap"
                    >
                      {busy === r.roomId ? t('teamsSettings.storage.syncing') : t('teamsSettings.storage.backfill')}
                    </button>
                  )}
                  <label className="flex items-center gap-1 text-[0.714rem] whitespace-nowrap" title={t('teamsSettings.storage.keepAllHint')}>
                    <input
                      type="checkbox"
                      checked={r.keepAll}
                      onChange={(e) => void run({ action: 'teams.keepAll', roomId: r.roomId, keep: e.target.checked }, r.roomId)}
                    />
                    {t('teamsSettings.storage.keepAll')}
                  </label>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {view.unwatched.length > 0 && (
        <div className="space-y-1" data-testid="teams-storage-unwatched">
          <div className="text-[0.714rem] text-muted-foreground">{t('teamsSettings.storage.unwatchedTitle')}</div>
          {view.unwatched.map((r) => (
            <div key={r.roomId} className="flex items-center gap-2 text-xs">
              <span className="flex-1 min-w-0 truncate text-muted-foreground">{r.name}</span>
              <span className="text-muted-foreground whitespace-nowrap">
                {t('teamsSettings.storage.roomCount', { count: r.count })} · {formatBytes(r.bytes)}
              </span>
              <button
                onClick={() => void clear({ scope: 'room', roomId: r.roomId }, t('teamsSettings.storage.clearRoomConfirm', { name: r.name }), `clear:${r.roomId}`)}
                disabled={busy !== null}
                className="text-[0.714rem] px-1.5 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50 whitespace-nowrap"
              >
                {t('teamsSettings.storage.clearRoom')}
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2 text-xs" data-testid="teams-storage-clear">
        <span className="text-muted-foreground">{t('teamsSettings.storage.clearTitle')}</span>
        <select
          value={olderDays}
          onChange={(e) => setOlderDays(Number(e.target.value))}
          className="text-xs px-1 py-0.5 rounded border border-border bg-background"
        >
          {[7, 30, 90, 180].map((d) => (
            <option key={d} value={d}>
              {t('teamsSettings.storage.olderThan', { count: d })}
            </option>
          ))}
        </select>
        <button
          onClick={() => void clear({ scope: 'older', olderThanDays: olderDays }, t('teamsSettings.storage.clearOlderConfirm', { count: olderDays }), 'clear:older')}
          disabled={busy !== null || view.total === 0}
          data-testid="teams-storage-clear-older"
          className="text-xs px-2 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50"
        >
          {t('teamsSettings.storage.clearOlder')}
        </button>
        <button
          onClick={() => void clear({ scope: 'all' }, t('teamsSettings.storage.clearAllConfirm'), 'clear:all')}
          disabled={busy !== null || view.fileBytes === 0}
          data-testid="teams-storage-clear-all"
          className="text-xs px-2 py-0.5 rounded border border-destructive/40 text-destructive hover:bg-destructive/10 disabled:opacity-50"
        >
          {busy === 'clear:all' ? t('teamsSettings.storage.clearing') : t('teamsSettings.storage.clearAll')}
        </button>
      </div>
      <p className="text-[0.714rem] text-muted-foreground leading-relaxed">{t('teamsSettings.storage.clearNote')}</p>
      {note && <div className="text-[0.714rem] text-muted-foreground break-words" data-testid="teams-storage-note">{note}</div>}
    </div>
  );
}

/** Settings → Connections → Teams → the morning briefing (teams-graph §5.4). */
function TeamsBriefingSettings() {
  const { t } = useTranslation();
  const [sched, setSched] = useState<{ enabled: boolean; time: string; weekdaysOnly: boolean } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    void post<{ teamsBriefingSchedule: { enabled: boolean; time: string; weekdaysOnly: boolean } }>({
      action: 'teams.briefing.schedule.get',
    }).then((r) => {
      if (r.ok) setSched(r.teamsBriefingSchedule);
    });
  }, []);
  const save = useCallback(async (next: { enabled: boolean; time: string; weekdaysOnly: boolean }) => {
    setSched(next);
    const r = await post({ action: 'teams.briefing.schedule.set', ...next });
    setNote(r.ok ? null : r.error);
  }, []);
  if (!sched) return null;
  return (
    <div className="space-y-2 rounded border border-border p-2" data-testid="teams-briefing-settings">
      <label className="flex items-center gap-2 text-xs font-medium text-foreground">
        <input type="checkbox" checked={sched.enabled} onChange={(e) => void save({ ...sched, enabled: e.target.checked })} />
        {t('teamsSettings.briefing.enabled')}
      </label>
      <p className="text-[0.714rem] text-muted-foreground leading-relaxed">{t('teamsSettings.briefing.description')}</p>
      <div className="flex flex-wrap items-center gap-3 pl-5 text-xs">
        <input
          type="time"
          value={sched.time}
          disabled={!sched.enabled}
          onChange={(e) => void save({ ...sched, time: e.target.value })}
          className="text-xs px-1 py-0.5 rounded border border-border bg-background"
        />
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            checked={sched.weekdaysOnly}
            disabled={!sched.enabled}
            onChange={(e) => void save({ ...sched, weekdaysOnly: e.target.checked })}
          />
          {t('teamsSettings.briefing.weekdaysOnly')}
        </label>
      </div>
      {note && <div className="pl-5 text-[0.714rem] text-destructive">{note}</div>}
    </div>
  );
}

/** Settings → Connections → Teams → missed-message banners (teams-graph §6). */
function TeamsNotifySettings() {
  const { t } = useTranslation();
  const [view, setView] = useState<NotifyView | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkNote, setCheckNote] = useState<string | null>(null);

  useEffect(() => {
    void post<{ teamsNotify: NotifyView }>({ action: 'teams.notify.get' }).then((r) => {
      if (r.ok) setView(r.teamsNotify);
    });
  }, []);

  const set = useCallback(async (patch: Partial<NotifyPrefsView>) => {
    setView((v) => (v ? { ...v, prefs: { ...v.prefs, ...patch } } : v));
    const r = await post<{ teamsNotify: NotifyView }>({ action: 'teams.notify.set', ...patch });
    if (r.ok) setView(r.teamsNotify);
  }, []);

  const checkNow = useCallback(async () => {
    setChecking(true);
    setCheckNote(null);
    const r = await post<{ teamsNotify: NotifyView }>({ action: 'teams.notify.check' });
    setChecking(false);
    if (!r.ok) setCheckNote(r.error);
    else if (r.teamsNotify.check?.skipped) setCheckNote(t(`teamsSettings.notify.skipped.${r.teamsNotify.check.skipped}`));
    else
      setCheckNote(
        t('teamsSettings.notify.checked', {
          chats: r.teamsNotify.check?.checkedChats ?? 0,
          count: r.teamsNotify.check?.notified ?? 0,
        }),
      );
  }, [t]);

  if (!view) return null;
  const p = view.prefs;
  const box = (key: 'oneOnOne' | 'mentions' | 'watched') => (
    <label className="flex items-center gap-2 text-xs text-foreground">
      <input type="checkbox" checked={p[key]} disabled={!p.enabled} onChange={(e) => void set({ [key]: e.target.checked })} />
      {t(`teamsSettings.notify.${key}`)}
    </label>
  );
  return (
    <div className="space-y-2 rounded border border-border p-2" data-testid="teams-notify-settings">
      <label className="flex items-center gap-2 text-xs font-medium text-foreground">
        <input type="checkbox" checked={p.enabled} onChange={(e) => void set({ enabled: e.target.checked })} />
        {t('teamsSettings.notify.enabled')}
      </label>
      <p className="text-[0.714rem] text-muted-foreground leading-relaxed">{t('teamsSettings.notify.description')}</p>
      <div className="flex flex-col gap-1 pl-5">
        {box('oneOnOne')}
        {box('mentions')}
        {box('watched')}
      </div>
      <div className="flex flex-wrap items-center gap-3 pl-5 text-xs">
        <label className="flex items-center gap-1">
          {t('teamsSettings.notify.delay')}
          <select
            value={p.delayMin}
            disabled={!p.enabled}
            onChange={(e) => void set({ delayMin: Number(e.target.value) })}
            className="text-xs px-1 py-0.5 rounded border border-border bg-background"
          >
            {[0, 5, 10, 30, 60].map((m) => (
              <option key={m} value={m}>
                {m === 0 ? t('teamsSettings.notify.immediately') : t('teamsSettings.notify.minutes', { count: m })}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          {t('teamsSettings.notify.interval')}
          <select
            value={p.intervalMin}
            disabled={!p.enabled}
            onChange={(e) => void set({ intervalMin: Number(e.target.value) })}
            className="text-xs px-1 py-0.5 rounded border border-border bg-background"
          >
            {[1, 2, 5, 10].map((m) => (
              <option key={m} value={m}>
                {t('teamsSettings.notify.minutes', { count: m })}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => void checkNow()}
          disabled={checking || !p.enabled}
          className="text-xs px-2 py-0.5 rounded border border-border hover:bg-muted disabled:opacity-50"
          data-testid="teams-notify-check"
        >
          {t('teamsSettings.notify.checkNow')}
        </button>
      </div>
      {checkNote && <div className="pl-5 text-[0.714rem] text-muted-foreground">{checkNote}</div>}
      {!checkNote && view.last?.error && (
        <div className="pl-5 text-[0.714rem] text-destructive break-words">{t('teamsSettings.notify.lastError', { error: view.last.error })}</div>
      )}
    </div>
  );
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

  const login = useCallback(async (method: 'browser' | 'device' = 'browser') => {
    setError(null);
    setProbe(null);
    const r = await post<{ started: boolean }>({ action: 'teams.login', method });
    if (!r.ok) setError(r.error);
    await reload();
  }, [reload]);

  const [wipeAsk, setWipeAsk] = useState<{ todos: number; watchedChats: number; storedMessages: number } | null>(null);

  const askWipe = useCallback(async () => {
    const r = await post<{ teamsWipe: { todos: number; watchedChats: number; storedMessages: number } }>({ action: 'teams.wipe.preview' });
    if (r.ok) setWipeAsk(r.teamsWipe);
    else setError(r.error);
  }, []);

  const logout = useCallback(async (wipe = false) => {
    setBusy(true);
    setError(null);
    setProbe(null);
    setWipeAsk(null);
    const r = await post({ action: 'teams.logout', ...(wipe ? { wipe: true } : {}) });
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
      {status.phase === 'signing-in' && !status.deviceCode && (
        <p className="text-xs text-muted-foreground">{t('teamsSettings.signingInHint')}</p>
      )}
      {status.phase === 'signing-in' && status.deviceCode && (
        <div className="text-xs rounded border border-border p-2 space-y-1" data-testid="teams-device-code">
          <div>{t('teamsSettings.deviceCodeHint')}</div>
          <div className="flex items-center gap-2">
            <code className="text-base font-mono tracking-widest px-2 py-0.5 rounded bg-muted">{status.deviceCode.userCode}</code>
            <a
              href={status.deviceCode.verificationUri}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-brand underline"
            >
              {status.deviceCode.verificationUri}
            </a>
          </div>
        </div>
      )}
      {status.phase === 'error' && status.error && (
        <p className="text-xs text-destructive break-words">{t('teamsSettings.signInFailed', { error: status.error })}</p>
      )}
      {error && <p className="text-xs text-destructive break-words">{error}</p>}

      <div className="flex gap-2 flex-wrap">
        {!connected ? (
          <>
            <button
              onClick={() => void login('browser')}
              disabled={status.phase === 'signing-in' || !status.secure}
              className="text-xs px-3 py-1 rounded bg-brand text-white hover:opacity-90 disabled:opacity-50"
              data-testid="teams-login"
            >
              {t('teamsSettings.signIn')}
            </button>
            <button
              onClick={() => void login('device')}
              disabled={status.phase === 'signing-in' || !status.secure}
              className="text-xs px-2 py-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-50"
              title={t('teamsSettings.signInWithCodeHint')}
            >
              {t('teamsSettings.signInWithCode')}
            </button>
          </>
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
            <button
              onClick={() => void askWipe()}
              disabled={busy}
              className="text-xs px-3 py-1 rounded border border-border text-destructive hover:bg-muted disabled:opacity-50"
            >
              {t('teamsSettings.signOutWipe')}
            </button>
          </>
        )}
      </div>

      {wipeAsk && (
        <div className="text-xs rounded border border-destructive/50 p-2 space-y-2" data-testid="teams-wipe-confirm">
          <div>{t('teamsSettings.wipeConfirm', wipeAsk)}</div>
          <div className="flex gap-2">
            <button
              onClick={() => void logout(true)}
              disabled={busy}
              className="text-xs px-3 py-1 rounded bg-destructive text-destructive-foreground hover:opacity-90 disabled:opacity-50"
            >
              {t('teamsSettings.wipeYes')}
            </button>
            <button onClick={() => setWipeAsk(null)} className="text-xs px-3 py-1 rounded border border-border hover:bg-muted">
              {t('teamsSettings.wipeNo')}
            </button>
          </div>
        </div>
      )}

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

      {connected && <TeamsNotifySettings />}
      {connected && <TeamsBriefingSettings />}
      {connected && <TeamsStorageSettings />}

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
