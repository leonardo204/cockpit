'use client';

/**
 * EXTERNAL AGENT · ANTIGRAVITY CLI (specs/agy-subagent.md §4.1, §4.2).
 *
 * A card of its own under the provider settings — NOT a row in the engine
 * selector: agy only runs participants the user designates, never naby's main
 * turn, and the screen has to say so by where it sits.
 *
 * Settings only CONNECTS agy (2026-12-03 user rule). The user installs it and
 * signs in themselves; the card shows the official install commands and how to
 * sign in, the status (not installed / sign-in needed / connected / error), an
 * optional binary path, and the three-step connection test. Participants that
 * run on agy are made like any other, in the participant editor.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

type AgyModel = { id: string; name: string };
export type AgyStatusView =
  | { state: 'not-installed'; checkedAt: number }
  | { state: 'signed-out'; binary: string; version?: string; message: string; checkedAt: number }
  | { state: 'ready'; binary: string; version?: string; tier?: string; models: AgyModel[]; defaultModel?: string; checkedAt: number }
  | { state: 'error'; binary?: string; version?: string; message: string; checkedAt: number };
type AgySettingsView = { binaryPath: string };
type Step = { ok: boolean; ms: number; detail?: string };
type AgyTestView = {
  install: Step & { version?: string; binary?: string };
  signIn?: Step & { tier?: string; models?: AgyModel[] };
  reply?: Step & { text?: string; usage?: { inputTokens?: number; outputTokens?: number } };
};

type Reply = { ok: boolean; error?: string; agy?: { settings: AgySettingsView; status: AgyStatusView }; agyTest?: AgyTestView };

async function post(body: unknown): Promise<Reply> {
  try {
    const res = await fetch('/api/naby', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as Reply | null;
    if (!res.ok || !json) return { ok: false, error: json?.error ?? `request failed (${res.status})` };
    return json;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The official install commands (antigravity.google/docs/getting-started). */
export const AGY_INSTALL_COMMANDS = [
  { id: 'unix', labelKey: 'agySetup.installUnix', command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
  { id: 'windows', labelKey: 'agySetup.installWindows', command: 'irm https://antigravity.google/cli/install.ps1 | iex' },
] as const;

export const AGY_DOCS_URL = 'https://antigravity.google/docs/getting-started?tab=cli';

function CopyRow({ label, command, testId }: { label: string; command: string; testId: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the command is on screen; it can be selected by hand */
    }
  }, [command]);
  return (
    <div className="space-y-1" data-testid={testId}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="flex items-center gap-1">
        <code className="flex-1 px-2 py-1 rounded bg-secondary text-foreground text-xs break-all">{command}</code>
        <button
          type="button"
          onClick={() => void copy()}
          className="shrink-0 px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground"
        >
          {copied ? t('claudeInstall.copied') : t('claudeInstall.copy')}
        </button>
      </div>
    </div>
  );
}

function StepLine({ label, step, extra }: { label: string; step?: Step; extra?: string }) {
  const { t } = useTranslation();
  if (!step) return <li className="text-xs text-muted-foreground">· {label} — {t('agySetup.testSkipped')}</li>;
  return (
    <li className={`text-xs ${step.ok ? 'text-success' : 'text-destructive'}`}>
      {step.ok ? '✓' : '✗'} {label} ({(step.ms / 1000).toFixed(1)}s){extra ? ` — ${extra}` : ''}
      {!step.ok && step.detail ? <span className="block text-muted-foreground break-all">{step.detail}</span> : null}
    </li>
  );
}

export function AgySetupCard({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AgySettingsView | null>(null);
  const [status, setStatus] = useState<AgyStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const [test, setTest] = useState<AgyTestView | null>(null);
  const [testing, setTesting] = useState(false);

  const apply = useCallback((r: Reply) => {
    if (!r.ok || !r.agy) {
      setError(r.error ?? 'failed');
      return;
    }
    setError(null);
    setSettings(r.agy.settings);
    setStatus(r.agy.status);
    setPathDraft(r.agy.settings.binaryPath);
  }, []);

  const load = useCallback(
    async (refresh: boolean) => {
      setBusy(true);
      apply(await post({ action: 'agy.get', refresh }));
      setBusy(false);
    },
    [apply],
  );

  useEffect(() => {
    if (isOpen) void load(false);
  }, [isOpen, load]);


  const savePath = useCallback(async () => {
    setBusy(true);
    apply(await post({ action: 'agy.set', binaryPath: pathDraft }));
    setBusy(false);
  }, [apply, pathDraft]);

  const runTest = useCallback(
    async (reply: boolean) => {
      setTesting(true);
      setTest(null);
      const r = await post({ action: 'agy.test', reply });
      setTesting(false);
      if (r.ok && r.agyTest) setTest(r.agyTest);
      else setError(r.error ?? 'failed');
      void load(false);
    },
    [load],
  );

  const ready = status?.state === 'ready';
  const badge =
    status === null
      ? t('providerSetup.loading')
      : status.state === 'ready'
        ? t('agySetup.stateReady')
        : status.state === 'signed-out'
          ? t('agySetup.stateSignedOut')
          : status.state === 'not-installed'
            ? t('agySetup.stateNotInstalled')
            : t('agySetup.stateError');

  return (
    <div className="border border-border rounded p-2.5 space-y-2.5" data-testid="agy-setup-card">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm text-foreground font-medium">{t('agySetup.title')}</p>
          <p className="text-xs text-muted-foreground">{t('agySetup.subtitle')}</p>
        </div>
        <span
          className={`shrink-0 text-xs ${ready ? 'text-success' : status?.state === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}
          data-testid="agy-status"
        >
          {badge}
        </span>
      </div>

      {status?.state === 'ready' && (
        <p className="text-xs text-muted-foreground" data-testid="agy-ready-detail">
          {[status.tier, status.version ? `agy ${status.version}` : undefined, t('agySetup.modelCount', { count: status.models.length })]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}

      {status?.state === 'not-installed' && (
        <div className="border-l-2 border-warning/60 pl-2.5 space-y-2" data-testid="agy-install-guide">
          <p className="text-xs text-muted-foreground">{t('agySetup.installWhy')}</p>
          {AGY_INSTALL_COMMANDS.map((c) => (
            <CopyRow key={c.id} label={t(c.labelKey)} command={c.command} testId={`agy-install-${c.id}`} />
          ))}
          <a href={AGY_DOCS_URL} target="_blank" rel="noreferrer" className="inline-block text-xs text-brand underline">
            {t('agySetup.docsLink')}
          </a>
        </div>
      )}

      {(status?.state === 'signed-out' || status?.state === 'not-installed') && (
        <div className="border-l-2 border-warning/60 pl-2.5 space-y-2" data-testid="agy-login-guide">
          <p className="text-xs text-foreground">{t('agySetup.loginTitle')}</p>
          <p className="text-xs text-muted-foreground">{t('agySetup.loginSteps')}</p>
          <CopyRow label={t('agySetup.loginTerminal')} command="agy" testId="agy-login-terminal" />
          <CopyRow label={t('agySetup.loginHeadless')} command="agy acp --login" testId="agy-login-headless" />
          {status.state === 'signed-out' && <p className="text-xs text-muted-foreground break-all">{status.message}</p>}
        </div>
      )}

      {status?.state === 'error' && (
        <p className="text-xs text-destructive break-all" data-testid="agy-error">
          {status.message}
        </p>
      )}


      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => void load(true)}
          disabled={busy}
          className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground disabled:opacity-40"
          data-testid="agy-recheck"
        >
          {busy ? t('claudeInstall.rechecking') : t('agySetup.recheck')}
        </button>
        <button
          type="button"
          onClick={() => void runTest(true)}
          disabled={testing || status?.state === 'not-installed'}
          className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground disabled:opacity-40"
          data-testid="agy-test"
        >
          {testing ? t('agySetup.testing') : t('agySetup.test')}
        </button>
      </div>
      <p className="text-xs text-muted-foreground">{t('agySetup.testCost')}</p>

      {test && (
        <ul className="space-y-0.5" data-testid="agy-test-result">
          <StepLine label={t('agySetup.stepInstall')} step={test.install} extra={test.install.version ? `agy ${test.install.version}` : undefined} />
          <StepLine label={t('agySetup.stepSignIn')} step={test.signIn} extra={test.signIn?.tier} />
          <StepLine
            label={t('agySetup.stepReply')}
            step={test.reply}
            extra={test.reply?.ok ? `"${test.reply.text ?? ''}"${test.reply.usage?.outputTokens !== undefined ? ` · ${test.reply.usage.inputTokens ?? 0}/${test.reply.usage.outputTokens} tokens` : ''}` : undefined}
          />
        </ul>
      )}

      <details>
        <summary className="text-xs text-muted-foreground cursor-pointer">{t('agySetup.advanced')}</summary>
        <div className="mt-1.5 space-y-1">
          <p className="text-xs text-muted-foreground">{t('agySetup.pathHint')}</p>
          <div className="flex items-center gap-1">
            <input
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              placeholder={status && 'binary' in status && status.binary ? status.binary : '~/.local/bin/agy'}
              className="flex-1 px-2 py-1 text-xs rounded border border-border bg-background text-foreground"
              data-testid="agy-path"
            />
            <button
              type="button"
              onClick={() => void savePath()}
              disabled={busy || pathDraft === (settings?.binaryPath ?? '')}
              className="px-2 py-1 text-xs rounded border border-border text-muted-foreground hover:text-foreground disabled:opacity-40"
            >
              {t('agySetup.savePath')}
            </button>
          </div>
        </div>
      </details>

      {error && <p className="text-xs text-destructive break-all">{error}</p>}
    </div>
  );
}
