// @cockpit/feature-agent (client) — Agent / Chat panel client-side entry

// Components
export { Chat } from './Chat';
export { ChatPanel } from './ChatPanel';
export { ChatInput } from './ChatInput';
export { hasComposerDraft, hasSessionWork } from './composerDrafts';
// The file-browser panel (workspace) inserts a path reference into the active
// chat input through this same-window channel.
export {
  fetchJobDetail,
  getJobsById,
  getJobsSnapshot,
  refreshJobs,
  subscribeJobs,
  type JobActivity,
  type JobDetail,
  type JobRow,
  type JobsSnapshot,
} from './jobStore';
export { TaskActivityList } from './TaskActivityList';
export {
  insertFileRef,
  insertFileRefWhenReady,
  cancelPendingFileRef,
  FILE_REF_MIME,
  osFilePath,
  quotePath,
  noteOutgoingFileDrag,
  claimOutgoingFileDrag,
} from './fileRefBus';
export { setActiveDocOpener, clearActiveDocOpener, type DocOpenRequest } from './docOpenBus';
export { ChatHeader } from './ChatHeader';
export { TokenUsageBar } from './TokenUsageBar';
export { MessageList, type MessageListHandle } from './MessageList';
export { MessageBubble } from './MessageBubble';
export { ProjectSessionsModal } from './ProjectSessionsModal';
export { RecentSessionsModal } from './RecentSessionsModal';
export { TodoViewerModal } from './TodoViewerModal';
export { UserMessagesModal } from './UserMessagesModal';
export { AskQuestionViewerModal } from './AskQuestionViewerModal';
export { ToolCallModal } from './ToolCallModal';

// Mobile (/m) — recent-sessions list + single chat, no desktop 3-panel layout
export { MobileApp } from './mobile/MobileApp';
export { MobileSideRail, type RailItem } from './mobile/MobileSideRail';

// Workspace sidebar contributions (chat-domain panels mounted by app's Workspace)
export { PinnedSessionsPanel } from './PinnedSessionsPanel';
export { ScheduledTasksPanel, openScheduledTasksSettings } from './ScheduledTasksPanel';
export * from './scheduledTaskView';
export { GlobalSessionMonitor, type GlobalSession } from './GlobalSessionMonitor';
// The × on a recent-sessions row: the shared control plus the pure rules behind
// it. `withoutRecentSession` is exported because the OWNER of the recents array
// (the workspace sidebar) performs the optimistic removal.
export { RecentSessionDeleteButton } from './RecentSessionDeleteButton';
export {
  withoutRecentSession,
  type RecentDeleteTarget,
} from './recentSessionDelete';
export { SessionCompleteToastContainer, showSessionCompleteToast } from './SessionCompleteToast';

// Chat ancillary UI
export { ScheduleTaskPopover } from './ScheduleTaskPopover';
export { TokenStatsModal } from './TokenStatsModal';

// Context
export { ChatProvider, useChatContext, useChatContextOptional } from './ChatContext';

// Hooks
export { usePushSubscription, type PushPermission } from './usePushSubscription';
export { useChatHistory } from './useChatHistory';
export { useChatStream } from './useChatStream';
export { useChatSearch } from './useChatSearch';
export { usePinnedSessions } from './usePinnedSessions';
export { useScheduledTasks } from './useScheduledTasks';
export type { ScheduledTask } from './useScheduledTasks';
// The account's plan windows — a shared store, not per-tab state. See the
// module header for why, and for when it refetches.
export { useSubscriptionUsage, refreshSubscriptionUsage } from './subscriptionUsage';
// The chat status bar (Atlassian / Skill Hub) and the org harness update popup
// (org-harness-sync §3.1, §3.9). The Settings card's sign-in button shares the
// sign-in requests; the workspace draws the popup from the global-state push.
export { ConnectionStatusBar } from './ConnectionStatusBar';
export { refreshConnectionStatus } from './connectionStatus';
export {
  announceConnectionsChanged,
  cancelAtlassianLoginFlow,
  readOrgHarnessForLogin,
  startAtlassianLoginFlow,
} from './atlassianLogin';
// Browser sign-in for any remote MCP (mcp-oauth-catalog §4.1): quick connect,
// the add form's URL check, and the general list's per-row login.
export {
  cancelMcpOAuthLoginFlow,
  disconnectMcpOAuth,
  probeMcpOAuthUrl,
  readMcpOAuthStatus,
  startMcpOAuthLoginFlow,
  type McpOAuthCatalogView,
  type McpOAuthProbeView,
  type McpOAuthReply,
  type McpOAuthServerView,
  type McpOAuthStatusView,
} from './mcpOAuthLogin';
export { OrgUpdateToast } from './OrgUpdateToast';
export {
  orgUpdateFromPush,
  visibleOrgUpdate,
  type ConnectionsStatusView,
  type OrgUpdateNoticeView,
} from './connectionStatusView';

// Types
export type {
  MessageRole,
  ToolCallInfo,
  ImageMediaType,
  ImageInfo,
  MessageImage,
  ChatMessage,
  ChatSession,
  TokenUsage,
  ApiRetryInfo,
  RateLimitInfo,
  // The POLLED plan windows. A different thing from `RateLimitInfo`, which is the
  // mid-turn push — see the note above them in types.ts, and mind that their two
  // utilization fields are on different scales.
  UsageWindow,
  SubscriptionUsage,
  UsageLimitsSnapshot,
  ChatEngine,
} from './types';
// multi-agent-chat (MAC-M3): what Settings' participant section shares with the
// chat — one avatar look, one read of a participant row, one change signal, and
// the stored-model picker list (no `auto`, see modelCatalog.ts).
export { ParticipantAvatar } from './ParticipantAvatar';
export { announceParticipantsChanged, PARTICIPANTS_CHANGED_EVENT } from './ParticipantsContext';
export {
  participantInfoFrom,
  participantInfosFrom,
  pinnedFrom,
  type ParticipantAvatar as ParticipantAvatarData,
  type ParticipantInfo,
} from './participants';
export { CLAUDE_MODELS_FOR_AGENTS, type ModelOption } from './modelCatalog';
// MAC-M5a (§8.12): the identity rules the Settings editor and naby's draft card
// share, so both refuse the same handle, avatar and colour.
export {
  AVATAR_PRESETS,
  COLOR_PRESETS,
  PARTICIPANT_HEX,
  participantNameError,
  type DraftFields as ParticipantDraftFields,
} from './participantDraft';
// MAC-M7 (§8.14): a participant's permission tier — the wire shape and the copy
// the editor, the roster badge and the draft card share.
export {
  PERMISSION_LEVEL_CHOICES,
  PERMISSION_LEVEL_COPY,
  permissionIsRisky,
  permissionLabel,
  permissionValueFrom,
  type ParticipantPermissionValue,
  type PermissionApproval,
  type PermissionLevel,
  type PermissionLevelChoice,
} from './participantPermission';
// MAC-M6 (§8.13): the recommendation a `new` chip opens Settings on — the editor
// reads it with the same parser the roster uses.
export {
  RECOMMENDATION_ANCHOR_PREFIX,
  RECOMMENDATION_SETTINGS_SECTION,
  recommendationAnchor,
  recommendationIdFromAnchor,
  recommendationInfoFrom,
  recommendationInfosFrom,
  type RecommendationInfo,
} from './recommendations';

// Voice input settings (specs/speech-input.md §8), mounted by the Settings modal.
export { SpeechSettingsPanel, SpeechGlossaryPanel } from './speech/SpeechSettingsPanel';
// The todo list popover (specs/teams-graph.md §5a.3 R-S12).
export { TodosPanel } from './TodosPanel';
export { useTodos } from './useTodos';
export * from './todoList';
export { TeamsPanel, orderTeamsChats } from './TeamsPanel';
