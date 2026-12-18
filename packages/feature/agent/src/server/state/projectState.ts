/**
 * projectState — what a POST to `/api/project-state` MEANS, as a pure function.
 *
 * The route (src/app/api/project-state/route.ts) keeps the HTTP: parse the JSON,
 * turn a rejection into a ValidationError, wrap the store work in Effect.try,
 * broadcast. Everything that decides *what happens* lives here, against an
 * injected store, so it is a unit rather than something only a running server
 * can answer.
 *
 * TWO REQUEST SHAPES, NOT ONE SHAPE WITH AN OPTIONAL cwd.
 *
 * A project save is what a tab writes: "these are my sessions in this project,
 * this one is active, these plan modes, and these I closed". It is meaningless
 * without a cwd, and that requirement is NOT relaxed here — a save whose cwd went
 * missing is still refused, because the alternative (link nothing, silently) is a
 * far worse bug than the one this file was reopened to fix.
 *
 * A PROJECTLESS CLOSE is a different sentence: "delete these session ids". It
 * carries no cwd because there is no project, and it carries no `sessions`
 * because there is no list to link. It is marked `scope: 'projectless'` rather
 * than being inferred from a missing cwd, so the two can never be confused:
 * a project save never sets `scope`, so a lost cwd can only ever land in the
 * project branch and fail there.
 *
 * WHY IT EXISTS AT ALL. Legacy rows arrive with `cwd === ''` and are deliberately
 * still listed in the recent views (recentFilter.ts). Removal has exactly one
 * channel — `closedSessionIds` on this route — and that channel used to be
 * addressable only through a project, so those rows could not be deleted at all;
 * the × on them was rendered disabled. The capability was never missing:
 * `store.deleteSession(sessionId)` takes an id and nothing else. Only the
 * REQUEST was shaped around a project. So this adds a shape, not a second route
 * and not a second removal path — both shapes end in the same deletion loop.
 */
import type { SessionRef, Store } from '../../../../../../../dist/naby-runtime.mjs';
import { conversationsOnly } from '../lib/conversationsOnly';
// The plan-mode setting key is OWNED by the handoff flow's module, which also
// writes one when a session is continued in a new tab. Imported rather than
// re-derived: a second copy of the key is how a continued session gets its plan
// mode stored where this reader never looks.
import { sessionPlanModeKey } from '../lib/sessionHandoff';
import { APP_SCREEN_KEY } from '@cockpit/shared-utils';

/** The slice of the store this route touches. Narrow on purpose: it is the whole
 *  contract, so a test can satisfy it without a database. */
export type ProjectStateStore = Pick<
  Store,
  | 'listSessionsByProject'
  | 'deleteSessionByUser'
  | 'getSession'
  | 'setSessionProject'
  | 'deleteSession'
  | 'getSetting'
  | 'setSetting'
>;

/** The wire state of one project — what a GET answers and a POST echoes back. */
export interface ProjectState {
  sessions: string[];
  activeSessionId?: string;
  planModes?: Record<string, boolean>;
}

/**
 * Where a screen's active session for `cwd` is stored (device-handoff R4).
 *
 * Every screen keeps its own: closing or switching a tab on the phone must not
 * move the office window. The desktop window (`app`) keeps the LEGACY key
 * `ui.activeSession.<cwd>` so an existing user's last state carries straight
 * over; a browser screen gets `ui.activeSession.<screen>.<cwd>`. A browser key
 * starts with `browser:`, which no cwd does, so the two families cannot collide.
 */
export const activeSessionKey = (cwd: string, screen: string = APP_SCREEN_KEY) =>
  screen === APP_SCREEN_KEY ? `ui.activeSession.${cwd}` : `ui.activeSession.${screen}.${cwd}`;
export const planModeKey = sessionPlanModeKey;

/**
 * A save from a project tab. `cwd` is REQUIRED and load-bearing: it is what the
 * incoming sessions get linked to, what the active session is keyed by, and what
 * the response is read back from.
 */
export interface ProjectSaveRequest {
  kind: 'project';
  cwd: string;
  sessions: string[];
  activeSessionId?: string;
  planModes: Record<string, boolean>;
  closedSessionIds: string[];
  /** The user asked to DELETE these (session list ×, popup discard), as
   *  opposed to closing a tab (plan-naby 2.4). */
  explicitDelete?: boolean;
}

/**
 * A removal with no project behind it. Deletion only — no cwd, no session list,
 * nothing to link. `closedSessionIds` is non-empty by construction: a request
 * that removes nothing has no reason to exist and would broadcast a change that
 * did not happen.
 */
export interface ProjectlessCloseRequest {
  kind: 'projectless';
  closedSessionIds: string[];
  explicitDelete?: boolean;
}

export type ProjectStateRequest = ProjectSaveRequest | ProjectlessCloseRequest;

/** Why a body was refused — the exact pair the route hands to ValidationError. */
export interface ProjectStateRequestError {
  field: string;
  reason: string;
}

export type ParsedProjectStateRequest =
  | { ok: true; request: ProjectStateRequest }
  | { ok: false; error: ProjectStateRequestError };

/** The discriminator that names a projectless close. */
export const PROJECTLESS_SCOPE = 'projectless';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string' && s.length > 0);

const fail = (field: string, reason: string): ParsedProjectStateRequest => ({
  ok: false,
  error: { field, reason },
});

/**
 * Interpret a POST body as one of the two shapes, or say why it is neither.
 *
 * Order matters and is the whole safety argument: `scope` is read FIRST, and
 * anything without it is a project save that must produce a cwd. A tab whose cwd
 * went missing therefore fails loudly here instead of being mistaken for a
 * projectless close and skipping every link it owed.
 *
 * The projectless branch is strict in the other direction: it refuses a `cwd` and
 * refuses a `sessions` list, so a project save cannot be mislabelled into it
 * either. The two shapes have no body that satisfies both.
 */
export function parseProjectStateRequest(body: unknown): ParsedProjectStateRequest {
  if (!isRecord(body)) return fail('body', 'must be an object');

  if (body.scope !== undefined) {
    if (body.scope !== PROJECTLESS_SCOPE) return fail('scope', 'unknown');
    // A projectless close is deletion and nothing else.
    if (body.cwd !== undefined) return fail('cwd', 'not allowed for a projectless close');
    if (body.sessions !== undefined) {
      return fail('sessions', 'not allowed for a projectless close');
    }
    if (!isStringArray(body.closedSessionIds) || body.closedSessionIds.length === 0) {
      return fail('closedSessionIds', 'must be a non-empty array of session ids');
    }
    return {
      ok: true,
      request: { kind: 'projectless', closedSessionIds: [...body.closedSessionIds], ...(body.explicitDelete === true ? { explicitDelete: true } : {}) },
    };
  }

  // ── a project save: the original contract, unrelaxed ──
  if (typeof body.cwd !== 'string' || body.cwd.length === 0) {
    return fail('cwd', 'missing');
  }
  if (!Array.isArray(body.sessions)) return fail('sessions', 'must be array');

  const closedSessionIds = Array.isArray(body.closedSessionIds)
    ? body.closedSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
    : [];
  const planModesIn = isRecord(body.planModes) ? body.planModes : {};
  const planModes: Record<string, boolean> = {};
  for (const [sid, on] of Object.entries(planModesIn)) planModes[sid] = Boolean(on);

  return {
    ok: true,
    request: {
      kind: 'project',
      cwd: body.cwd,
      sessions: body.sessions.filter((s): s is string => typeof s === 'string'),
      ...(typeof body.activeSessionId === 'string' ? { activeSessionId: body.activeSessionId } : {}),
      ...(body.explicitDelete === true ? { explicitDelete: true } : {}),
      planModes,
      closedSessionIds,
    },
  };
}

/**
 * The cwd a `project-state-changed` broadcast carries for this request.
 *
 * A projectless close announces `''` — the very cwd those sessions carry
 * everywhere else on the wire (recentSessions.ts normalises `ref.cwd ?? ''`).
 * The broadcast is NOT optional for them: a projectless session can be open in a
 * tab of any project, so its removal has to reach every viewer, and `''` matches
 * no viewer's own cwd by design — the client treats it as "applies to all"
 * (closedSessionIdsForViewer in projectSessionTree.ts).
 */
export function broadcastCwdOf(request: ProjectStateRequest): string {
  return request.kind === 'projectless' ? '' : request.cwd;
}

/**
 * Build the wire state for a project from the store: the MRU session list, the
 * stored/derived active session, and the per-session plan-mode flags for exactly
 * the sessions in the list.
 */
export function readProjectState(
  store: ProjectStateStore,
  cwd: string,
  screen: string = APP_SCREEN_KEY
): ProjectState {
  const sessions = conversationsOnly(store.listSessionsByProject(cwd)).map((s: SessionRef) => s.sessionId);
  const inSet = new Set(sessions);

  // This screen's own choice first. A browser screen that has none yet (or whose
  // session has since been deleted) starts where the desktop window is (R5), and
  // only then on the MRU head. The app reads the legacy key and nothing else.
  const candidates = [store.getSetting(activeSessionKey(cwd, screen))];
  if (screen !== APP_SCREEN_KEY) candidates.push(store.getSetting(activeSessionKey(cwd)));
  const activeSessionId = candidates.find((sid) => !!sid && inSet.has(sid)) ?? sessions[0];

  const planModes: Record<string, boolean> = {};
  for (const sid of sessions) {
    if (store.getSetting(planModeKey(sid)) === 'true') planModes[sid] = true;
  }

  return {
    sessions,
    ...(activeSessionId ? { activeSessionId } : {}),
    ...(Object.keys(planModes).length ? { planModes } : {}),
  };
}

/**
 * Apply a parsed request to the store and return what the caller reads back.
 *
 * ONE REMOVAL LOOP, shared by both shapes — `deleteSession` drops the session and
 * everything keyed to it, and it takes a session id and nothing else, which is
 * why a projectless close was always possible. It runs FIRST so a session that is
 * both listed and closed ends up closed.
 *
 * `screen` (device-handoff R4) only chooses WHICH active-session key is
 * written and read back. It does not gate `closedSessionIds`: an explicit
 * delete (the recent-list ×, the popup's discard) is legitimate from any
 * screen. A browser screen's plain tab close simply never queues one — that
 * rule lives on the client (useTabState), where "close" and "delete" are still
 * distinguishable.
 *
 * A projectless close answers with an empty list rather than with some project's
 * state: there is no project to read, and inventing one would be a lie the client
 * would then render.
 */
export function applyProjectStateRequest(
  store: ProjectStateStore,
  request: ProjectStateRequest,
  screen: string = APP_SCREEN_KEY
): ProjectState {
  // The user's own delete: the one place a deletion is recorded for device
  // sync (plan-naby 2.1). A rollback elsewhere calls deleteSession directly.
  for (const sid of request.closedSessionIds) store.deleteSessionByUser(sid);
  if (request.kind === 'projectless') return { sessions: [] };

  const { cwd } = request;
  const closed = new Set(request.closedSessionIds);

  // Link each incoming session to this project. Only for sessions that exist in
  // the store (a tab should not conjure a session row); linking is idempotent and
  // never touches messages/memory. This is the UNION add — sessions other tabs
  // linked stay linked.
  for (const sid of request.sessions) {
    if (closed.has(sid)) continue;
    if (store.getSession(sid)) store.setSessionProject(sid, cwd);
  }

  // Persist per-session plan-mode flags (skip closed/deleted ids).
  for (const [sid, on] of Object.entries(request.planModes)) {
    if (closed.has(sid)) continue;
    store.setSetting(planModeKey(sid), String(Boolean(on)));
  }

  // Persist the active session when it survives (present and not closed).
  const activeIn = request.activeSessionId;
  if (activeIn && !closed.has(activeIn) && store.getSession(activeIn)) {
    store.setSetting(activeSessionKey(cwd, screen), activeIn);
  }

  return readProjectState(store, cwd, screen);
}

/**
 * ON A DEVICE REGISTERED FOR SYNC, A CONTEXT CLEAR KEEPS THE CONVERSATION
 * (plan-naby 2.4; skill-hub-sync §5.4). Only an explicit delete — the session
 * list's ×, the popup's discard, and since 2026-12-18 the desktop window's tab
 * × (useTabState closeTab, a user decision) — removes one, and that removal
 * reaches the other devices. What still arrives here without `explicitDelete`
 * is a /clear, or a tab close from a screen running older code; on a synced
 * device those keep the conversation.
 *
 * A conversation with no messages yet is still removed on close: it was never
 * sent anywhere, and keeping every empty tab would only clutter the lists.
 */
export function effectiveCloseRequest<R extends ProjectStateRequest>(
  store: Pick<Store, 'countMessages'>,
  request: R,
  keepsClosedSessions: boolean,
): R {
  if (!keepsClosedSessions || request.explicitDelete === true || request.closedSessionIds.length === 0) return request;
  return { ...request, closedSessionIds: request.closedSessionIds.filter((id) => store.countMessages(id) === 0) };
}
