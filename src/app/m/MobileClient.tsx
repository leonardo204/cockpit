'use client';

// Client boundary for the mobile route. The server page.tsx renders this, so
// the @cockpit/feature-agent barrel (which re-exports client-only hooks) is
// entered from within a "use client" module — mirroring how the desktop page
// reaches feature code through the client <Workspace>. Importing the barrel
// directly from the server page pulls client hooks into the server graph and
// fails the production build.
import type { ComponentProps } from 'react';
import { MobileApp } from '@cockpit/feature-agent';
import { SettingsModal } from '@cockpit/feature-workspace';
import { useReloadOnNewBuild } from '@cockpit/shared-ui';

interface MobileClientProps {
  initialCwd?: string;
  initialSessionId?: string;
  // SSR session-list snapshot from page.tsx (typed via MobileApp so the server
  // page never needs to reach into client-only modules for the type).
  initialSessions?: ComponentProps<typeof MobileApp>['initialSessions'];
}

// The phone's settings are the desktop's, full screen (specs/mobile-ui.md §8).
// Injected here because feature-agent may not import feature-workspace.
const renderSettings: NonNullable<ComponentProps<typeof MobileApp>['renderSettings']> = ({ onClose, mode, rail, cwd, sessionId }) => (
  <SettingsModal isOpen onClose={onClose} mobile={mode} mobileRail={rail} {...(cwd ? { cwd } : {})} {...(sessionId ? { sessionId } : {})} />
);

export default function MobileClient(props: MobileClientProps) {
  // A phone tab left open across an app update reloads instead of going blank.
  useReloadOnNewBuild();
  return <MobileApp {...props} renderSettings={renderSettings} />;
}
