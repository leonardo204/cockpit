// packages/feature/agent/src/server/lib/quietHarness.ts
//
// Agent SDK messages that are bookkeeping, not something the user needs to see
// (2026-12-16: "system/status", "system/thinking_tokens", "user/injected",
// "tool_progress", "system/background_tasks_changed", "system/permission_denied"
// stacked as raw chips above an answer). Dropped from the chat; the log keeps
// the turn's real record. A label that MEANS something to a reader (compaction,
// org harness, routing, api retry) is not in here and still shows.

const QUIET = new Set([
  'system/status',
  'system/thinking_tokens',
  'system/background_tasks_changed',
  'system/permission_denied',
  'system/hook_started',
  'system/hook_progress',
  'system/hook_response',
  'system/files_persisted',
  'user/injected',
  'tool_progress',
  'tool_use_summary',
  'auth_status',
  'prompt_suggestion',
]);

export function isQuietHarnessLabel(label: string | undefined): boolean {
  if (!label) return true;
  return QUIET.has(label);
}
