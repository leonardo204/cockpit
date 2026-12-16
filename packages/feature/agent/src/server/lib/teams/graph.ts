// packages/feature/agent/src/server/lib/teams/graph.ts
//
// THE MICROSOFT GRAPH CALLS (specs/teams-graph.md §4).
//
// Plain fetch with an injectable implementation, so every call is testable on
// canned responses. 429 and 503 honour Retry-After (seconds), otherwise back off
// 1s → 2s → 4s, three retries at most. Paging follows `@odata.nextLink`.
//
// NOTHING HERE LOGS A MESSAGE BODY OR A TOKEN (§10). Errors carry the status and
// Graph's error code, never the request's headers.

export const GRAPH_BASE = 'https://graph.microsoft.com/v1.0';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface GraphDeps {
  token: () => Promise<string>;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long to wait before retry `attempt` (0-based). */
export function retryDelayMs(retryAfter: string | null, attempt: number): number {
  const secs = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 120) * 1000;
  return 1000 * 2 ** attempt;
}

export async function graphRequest<T>(
  deps: GraphDeps,
  pathOrUrl: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const doFetch = deps.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const sleep = deps.sleep ?? realSleep;
  const max = deps.maxRetries ?? 3;
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${GRAPH_BASE}${pathOrUrl}`;
  for (let attempt = 0; ; attempt++) {
    const token = await deps.token();
    const res = await doFetch(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (res.ok) {
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    }
    if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < max) {
      await sleep(retryDelayMs(res.headers.get('Retry-After'), attempt));
      continue;
    }
    let code = 'unknown';
    let message = `Graph ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { code?: string; message?: string } };
      code = body?.error?.code ?? code;
      message = `Graph ${res.status} ${code}: ${(body?.error?.message ?? '').slice(0, 200)}`;
    } catch {
      /* a non-JSON error body says nothing more than the status */
    }
    throw new GraphError(res.status, code, message);
  }
}

/** Follow `@odata.nextLink` until `max` items or the end. */
export async function graphList<T>(deps: GraphDeps, path: string, max = 500): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  while (next && out.length < max) {
    const page: { value?: T[]; '@odata.nextLink'?: string } = await graphRequest(deps, next);
    out.push(...(page.value ?? []));
    next = page['@odata.nextLink'];
  }
  return out.slice(0, max);
}

// ── shapes (only the fields naby reads) ──────────────────────────────────────

export interface GraphMe {
  id: string;
  displayName?: string;
  mail?: string | null;
  userPrincipalName?: string;
}

export interface GraphChat {
  id: string;
  topic?: string | null;
  chatType?: 'oneOnOne' | 'group' | 'meeting' | string;
  webUrl?: string;
  lastUpdatedDateTime?: string;
  viewpoint?: { isHidden?: boolean; lastMessageReadDateTime?: string } | null;
  lastMessagePreview?: {
    id?: string;
    createdDateTime?: string;
    isDeleted?: boolean;
    messageType?: string;
    from?: { user?: { id?: string; displayName?: string } | null } | null;
  } | null;
}

export const getMe = (deps: GraphDeps) => graphRequest<GraphMe>(deps, '/me?$select=id,displayName,mail,userPrincipalName');

export const listChats = (deps: GraphDeps, max = 50) =>
  graphList<GraphChat>(deps, `/me/chats?$expand=lastMessagePreview&$top=${Math.min(50, max)}`, max);

export const listJoinedTeams = (deps: GraphDeps) =>
  graphList<{ id: string; displayName?: string }>(deps, '/me/joinedTeams?$select=id,displayName', 200);

/**
 * Is a chat unread for me? Unread when the last message is newer than my read
 * marker and I did not send it. No marker at all (the field missing) answers
 * undefined — the caller falls back to its own last-seen time (§6.2).
 */
export function isChatUnread(chat: GraphChat, myId: string): boolean | undefined {
  const last = chat.lastMessagePreview;
  if (!last?.createdDateTime || last.isDeleted) return false;
  if (last.from?.user?.id && last.from.user.id === myId) return false;
  if (last.messageType && last.messageType !== 'message') return false;
  const read = chat.viewpoint?.lastMessageReadDateTime;
  if (!read) return undefined;
  return Date.parse(last.createdDateTime) > Date.parse(read);
}

export interface TeamsProbe {
  me: { id: string; displayName?: string; mail?: string };
  chats: {
    sampled: number;
    withReadMarker: number;
    withPreview: number;
    unread: number;
    byType: Record<string, number>;
  };
  teams: { count: number } | { error: string };
}

/**
 * The first-login check (§13): who signed in, whether chats carry the read
 * marker the unread logic depends on, and whether channel listing works. Counts
 * only — no names, no message text.
 */
export async function probeTeams(deps: GraphDeps): Promise<TeamsProbe> {
  const me = await getMe(deps);
  const chats = await listChats(deps, 50);
  const byType: Record<string, number> = {};
  let withReadMarker = 0;
  let withPreview = 0;
  let unread = 0;
  for (const c of chats) {
    byType[c.chatType ?? 'unknown'] = (byType[c.chatType ?? 'unknown'] ?? 0) + 1;
    if (c.viewpoint?.lastMessageReadDateTime) withReadMarker++;
    if (c.lastMessagePreview?.createdDateTime) withPreview++;
    if (isChatUnread(c, me.id) === true) unread++;
  }
  let teams: TeamsProbe['teams'];
  try {
    teams = { count: (await listJoinedTeams(deps)).length };
  } catch (err) {
    teams = { error: err instanceof GraphError ? err.message : String(err) };
  }
  return {
    me: {
      id: me.id,
      ...(me.displayName ? { displayName: me.displayName } : {}),
      ...(me.mail || me.userPrincipalName ? { mail: (me.mail || me.userPrincipalName)! } : {}),
    },
    chats: { sampled: chats.length, withReadMarker, withPreview, unread, byType },
    teams,
  };
}
