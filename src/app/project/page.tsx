import { Metadata } from 'next';
import { TabManager } from '@cockpit/feature-workspace';
import { appTitleForCwd, isUnlinkedProjectCwd } from '@cockpit/shared-utils';
import { getStore } from '@cockpit/feature-agent/server/engines/naby';
import { isChatOnlyProject } from '@cockpit/feature-agent/server/lib/chatProjects';

// Disable static pre-rendering; use dynamic rendering (fixes SSR hooks issues)
export const dynamic = 'force-dynamic';

interface ProjectPageProps {
  searchParams: Promise<{ cwd?: string; sessionId?: string }>;
}

export async function generateMetadata({ searchParams }: ProjectPageProps): Promise<Metadata> {
  const params = await searchParams;
  // This page renders INSIDE the workspace iframe, so its title is not what the
  // OS window shows (the parent's is). Kept correct anyway: it is what a
  // developer sees when opening /project directly.
  return { title: appTitleForCwd(params.cwd) };
}

export default async function ProjectPage({ searchParams }: ProjectPageProps) {
  const params = await searchParams;
  const { cwd, sessionId } = params;

  // A chat-only project shows no folder path and no files/git panels
  // (specs/chat-only-projects.md R7).
  const chatOnly = !!cwd && isChatOnlyProject(cwd);
  // A project synced from another device, not linked to a folder here yet
  // (plan-naby 2.3): no folder to show either, and read only until linked.
  const unlinked = isUnlinkedProjectCwd(cwd);
  const projectTitle =
    chatOnly || unlinked ? getStore().listProjects().find((p) => p.cwd === cwd)?.title ?? undefined : undefined;
  return (
    <TabManager
      initialCwd={cwd}
      initialSessionId={sessionId}
      chatOnly={chatOnly || unlinked}
      unlinked={unlinked}
      {...(projectTitle ? { projectTitle } : {})}
    />
  );
}
