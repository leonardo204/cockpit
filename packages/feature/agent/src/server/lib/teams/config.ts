// packages/feature/agent/src/server/lib/teams/config.ts
//
// Which Azure app naby signs in to Teams with (specs/teams-graph.md §2, §3.3).
//
// The ids are SETTINGS, not constants: an organization other than the one that
// registered the app can point naby at its own registration. The registered
// values below are only the defaults (user instruction 2026-12-16) — they are
// public identifiers of a public client with no secret, so shipping them is not
// a leak, and they are never the only possible values.

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';

export const TEAMS_CLIENT_ID_KEY = 'teams.clientId';
export const TEAMS_TENANT_ID_KEY = 'teams.tenantId';

/** The organization's registered public-client app (naby-desktop-teams). */
export const TEAMS_DEFAULT_CLIENT_ID = '2232fce0-f6df-4adb-b71a-6ea0821d9cce';
export const TEAMS_DEFAULT_TENANT_ID = '265f3020-194a-49de-b3a7-d8153a210f8e';

/** Delegated scopes, exactly the ones the admin consented to. Asking for one
 *  more would put a consent screen in front of the user. */
export const TEAMS_SCOPES = [
  'User.Read',
  'offline_access',
  'Chat.Read',
  'ChatMessage.Send',
  'Team.ReadBasic.All',
  'Channel.ReadBasic.All',
  'ChannelMessage.Read.All',
] as const;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isGuid(raw: unknown): raw is string {
  return typeof raw === 'string' && GUID.test(raw.trim());
}

export interface TeamsAppConfig {
  clientId: string;
  tenantId: string;
  /** True when both come from the defaults (nothing stored). */
  isDefault: boolean;
}

export function readTeamsConfig(store: Pick<Store, 'getSetting'>): TeamsAppConfig {
  const c = store.getSetting(TEAMS_CLIENT_ID_KEY)?.trim();
  const t = store.getSetting(TEAMS_TENANT_ID_KEY)?.trim();
  const clientId = isGuid(c) ? c : TEAMS_DEFAULT_CLIENT_ID;
  const tenantId = isGuid(t) ? t : TEAMS_DEFAULT_TENANT_ID;
  return { clientId, tenantId, isDefault: clientId === TEAMS_DEFAULT_CLIENT_ID && tenantId === TEAMS_DEFAULT_TENANT_ID };
}

/** Store new ids. An empty value clears back to the default; anything that is
 *  not a GUID is refused rather than stored and failed on later. */
export function writeTeamsConfig(
  store: Pick<Store, 'setSetting'>,
  input: { clientId?: string; tenantId?: string },
): { ok: true } | { ok: false; error: string } {
  for (const [key, value] of [
    [TEAMS_CLIENT_ID_KEY, input.clientId],
    [TEAMS_TENANT_ID_KEY, input.tenantId],
  ] as const) {
    if (value === undefined) continue;
    const v = value.trim();
    if (v && !isGuid(v)) return { ok: false, error: `${key} must be a GUID` };
  }
  for (const [key, value] of [
    [TEAMS_CLIENT_ID_KEY, input.clientId],
    [TEAMS_TENANT_ID_KEY, input.tenantId],
  ] as const) {
    if (value === undefined) continue;
    const v = value.trim();
    // The store has no delete; an empty value reads back as "use the default".
    store.setSetting(key, v);
  }
  return { ok: true };
}

export function authorityFor(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}`;
}
