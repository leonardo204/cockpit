'use client';

import { toast } from '@cockpit/shared-ui';
import { APP_NAME } from '@cockpit/shared-utils';
import { useTranslation } from 'react-i18next';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { RunningJobsIndicator } from './RunningJobsIndicator';

// ============================================
// TopBar
// ============================================

interface TabManagerTopBarProps {
  initialCwd?: string;
  /** Whether the right-side file browser is open (drives the toggle's active
   *  styling). */
  filesOpen?: boolean;
  /** Toggle the file browser. Absent (undefined) with no project → button hidden. */
  onToggleFiles?: () => void;
  /** Whether the right-side git panel is the one showing. */
  gitOpen?: boolean;
  /** Toggle the git panel. Absent with no project → button hidden, same as files. */
  onToggleGit?: () => void;
  /** A chat-only project: show its name, not the folder naby keeps for it. */
  chatOnly?: boolean;
  /** The project's title, shown for a chat-only or unlinked project: a received
   *  chat project may live in "Naby 2" while its name is "Naby" (plan-naby 2.3). */
  projectTitle?: string;
}

// ============================================
// TabManagerTopBar
// ============================================

export function TabManagerTopBar({
  initialCwd,
  filesOpen,
  onToggleFiles,
  gitOpen,
  onToggleGit,
  chatOnly = false,
  projectTitle,
}: TabManagerTopBarProps) {
  const { t } = useTranslation();
  return (
    <div className="border-b border-border bg-card shrink-0">
      <div className="flex items-center justify-between px-4 py-2 relative">
        {/* Left: Logo + project path */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <img
              src="/icons/icon-72x72.png"
              alt={APP_NAME}
              className="w-6 h-6 cursor-pointer"
              data-tooltip={t('tabManagerTopBar.copyPageUrl')}
              onClick={() => {
                navigator.clipboard.writeText(window.location.href).then(() => {
                  toast(t('toast.copiedPageUrl'), 'success');
                });
              }}
            />
            {initialCwd && chatOnly ? (
              <span className="text-sm text-foreground max-w-md truncate" data-testid="topbar-chat-only-name">
                {projectTitle ?? initialCwd.split(/[\\/]/).filter(Boolean).pop()}
              </span>
            ) : initialCwd ? (
              <>
                <span
                  className="text-sm text-foreground max-w-md truncate cursor-help"
                  title={`CWD: ${initialCwd}`}
                >
                  {initialCwd}
                </span>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(initialCwd);
                    toast(t('toast.copiedDirPath'));
                  }}
                  className="p-1 text-muted-foreground hover:text-foreground hover:bg-accent rounded transition-colors"
                  data-tooltip={t('tabManagerTopBar.copyDirPath')}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                </button>
              </>
            ) : (
              <h1 className="text-lg font-semibold text-foreground">
                {APP_NAME}
              </h1>
            )}
          </div>
        </div>

        {/* Right: session-related */}
        <div className="flex items-center gap-2">
          {/* FIRST IN THE ROW, because it is the only control here that reports
              something happening RIGHT NOW. Always present — see the note in
              RunningJobsIndicator on why it stopped hiding while idle. */}
          {/* TOOLTIPS ON THIS ROW ARE `data-tooltip`, the app's own popover, not
              the native `title` attribute. The Windows build showed no native
              tooltips on these buttons at all, and the rest of the app already
              uses the provider — so this row now does too. */}
          {/* The open project, so the list can say which jobs are this
              project's and which belong to another window's work. */}
          <RunningJobsIndicator cwd={initialCwd} />
          {/* Toggle the right-side file browser (VSCode-style). */}
          {onToggleFiles && (
            <button
              onClick={onToggleFiles}
              className={`p-2 rounded-lg transition-colors hover:bg-accent ${
                filesOpen ? 'text-brand bg-accent' : 'text-muted-foreground hover:text-foreground'
              }`}
              data-tooltip={t('fileBrowser.toggle', { defaultValue: 'Toggle file browser' })}
              aria-pressed={filesOpen}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
            </button>
          )}
          {/* Toggle the right-side git panel. It shares the dock with the file
              browser — the two swap rather than stacking, so this button reads
              as active exactly when git is the panel showing. */}
          {onToggleGit && (
            <button
              onClick={onToggleGit}
              className={`p-2 rounded-lg transition-colors hover:bg-accent ${
                gitOpen ? 'text-brand bg-accent' : 'text-muted-foreground hover:text-foreground'
              }`}
              data-tooltip={t('git.toggle', { defaultValue: 'Toggle git panel' })}
              aria-pressed={gitOpen}
            >
              {/* A branch: a commit splitting off a line and rejoining it. Drawn
                  in the same outline style as its neighbours rather than pulled
                  from lucide, so the row does not end up half hand-drawn and
                  half library at two different stroke weights. */}
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6v10m0-4a6 6 0 016-6h2" />
                <circle cx="6" cy="18" r="2" strokeWidth={2} />
                <circle cx="18" cy="6" r="2" strokeWidth={2} />
              </svg>
            </button>
          )}
          {/* The reload button that sat here is gone (2026-12-16). It reloaded
              the whole document, which drops every live stream in the
              window: one click mid-answer cut the answer off. Folder and git
              panels have their own, scoped refresh buttons. */}
          {/* The harness map (specs/harness-map.md): who uses which MCP server,
              skill and subagent, drawn as lines. Four nodes joined by links —
              drawn in the row's own outline style. */}
          <button
            onClick={() => publishTopic(Topics.OpenHarnessMap, {})}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg transition-colors"
            data-tooltip={t('tabManagerTopBar.harnessMap', { defaultValue: 'Harness map' })}
            data-testid="open-harness-map"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <rect x="3" y="4" width="6" height="5" rx="1.5" strokeWidth={2} />
              <rect x="15" y="4" width="6" height="5" rx="1.5" strokeWidth={2} />
              <rect x="9" y="15" width="6" height="5" rx="1.5" strokeWidth={2} />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 6.5h6M6 9v2.5a2 2 0 002 2h1.5M18 9v2.5a2 2 0 01-2 2h-1.5" />
            </svg>
          </button>
          {/* Token stats */}
          <button
            onClick={() => publishTopic(Topics.OpenTokenStats, {})}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg transition-colors"
            data-tooltip={t('tabManagerTopBar.tokenStats')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </button>
          {/* A vendor promo button used to sit here, rendering <img src="https://surething.io/
              logo.png?from=cockpit">. Removed: this is a local-first app, and a remote image
              fetch to a vendor domain on every render is both an outbound beacon (it leaks
              usage to a third party) and the wrong brand to be putting in this toolbar. */}
        </div>
      </div>
    </div>
  );
}
