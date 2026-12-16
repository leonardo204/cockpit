// packages/feature/agent/src/server/lib/teams/watcher.ts
//
// MISSED TEAMS MESSAGES (specs/teams-graph.md §6, §8.2).
//
// A loop that runs while the desktop app is open and Teams is signed in. Every
// couple of minutes: one chat list call, then the messages of the unread chats
// that matter, then an OS banner per message the user has MISSED.
//
// "MISSED", NOT "NEW". Teams already pops a banner the moment a message lands;
// a second one from naby at the same instant would be noise. naby speaks up
// about a message that is still unread `delayMin` minutes (default 10) after it
// arrived — the one that slipped past while the user was in a meeting or in
// another window. `delayMin: 0` turns that into "as soon as naby sees it".
//
// WHICH MESSAGES. A 1:1 message, a message that @mentions the user, and any
// message in a chat the user watches — each switchable in settings. Never the
// user's own messages, never system events, never anything older than a day
// (a laptop opened on Monday must not read out the weekend).
//
// NO MODEL CALL, NO TURN (§5a.2 R-S6). This is Graph reads and rules; the only
// output is the banner. Message text is never logged.
//
// The loop is a no-op where there is no desktop host (server.mjs), and pauses
// while the machine sleeps or the screen is locked (electron/boot.ts calls the
// control object this module puts on globalThis).

import type { Store } from '../../../../../../../../dist/naby-runtime.mjs';
import { readAppLanguage } from '../appLanguage';
import { teamsHost, teamsSignedIn } from './auth';
import { graphDepsFor, myTeamsId } from './chats';
import { chatDisplayName, listChannelMessages, listChatMessages, listChats, listChatsWithMembers, type GraphChat, type GraphChatMessage, type GraphDeps } from './graph';
import { htmlToText } from './text';
import { pushTeamsEvent } from './push';
import { syncWatchedRooms } from './sync';
import { updateDueRoomNotes } from './notes';
import { dueNudges, nudgeLabel, readAskHours, readNudged, takeNudges } from './assist';
import { teamsDb } from './db';
import { readWatchedChats } from './watch';
import { parseChannelWatchId } from './channels';

export const TEAMS_NOTIFY_ENABLED_KEY = 'teams.notify.enabled';
export const TEAMS_NOTIFY_INTERVAL_KEY = 'teams.notify.intervalMin';
export const TEAMS_NOTIFY_DELAY_KEY = 'teams.notify.delayMin';
export const TEAMS_NOTIFY_ONE_ON_ONE_KEY = 'teams.notify.oneOnOne';
export const TEAMS_NOTIFY_MENTIONS_KEY = 'teams.notify.mentions';
export const TEAMS_NOTIFY_WATCHED_KEY = 'teams.notify.watched';
export const TEAMS_NOTIFIED_IDS_KEY = 'teams.notifiedIds';
/** Per watched channel: up to when mentions were already looked at (ISO). */
export const TEAMS_CHANNEL_SEEN_KEY = 'teams.channelSeen';

/** How many notified message ids are remembered. */
export const TEAMS_NOTIFIED_MAX = 500;
/** Banners one check may raise; they coalesce into one OS banner anyway. */
export const TEAMS_NOTIFY_PER_CHECK = 5;
/** Never notify about anything older than this. */
export const TEAMS_NOTIFY_MAX_AGE_MS = 24 * 3_600_000;
/** Messages read per candidate chat. */
const MESSAGES_PER_CHAT = 20;

export interface TeamsNotifyPrefs {
  enabled: boolean;
  intervalMin: number;
  delayMin: number;
  oneOnOne: boolean;
  mentions: boolean;
  watched: boolean;
}

function flag(raw: string | undefined, dflt: boolean): boolean {
  if (raw === undefined || raw === '') return dflt;
  return raw === '1' || raw === 'true';
}

function num(raw: string | undefined, dflt: number, min: number, max: number): number {
  const n = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : dflt;
}

export function readTeamsNotifyPrefs(store: Pick<Store, 'getSetting'>): TeamsNotifyPrefs {
  return {
    enabled: flag(store.getSetting(TEAMS_NOTIFY_ENABLED_KEY), true),
    intervalMin: num(store.getSetting(TEAMS_NOTIFY_INTERVAL_KEY), 2, 1, 10),
    delayMin: num(store.getSetting(TEAMS_NOTIFY_DELAY_KEY), 10, 0, 120),
    oneOnOne: flag(store.getSetting(TEAMS_NOTIFY_ONE_ON_ONE_KEY), true),
    mentions: flag(store.getSetting(TEAMS_NOTIFY_MENTIONS_KEY), true),
    watched: flag(store.getSetting(TEAMS_NOTIFY_WATCHED_KEY), true),
  };
}

export function writeTeamsNotifyPrefs(store: Pick<Store, 'setSetting'>, p: Partial<TeamsNotifyPrefs>): void {
  if (p.enabled !== undefined) store.setSetting(TEAMS_NOTIFY_ENABLED_KEY, p.enabled ? '1' : '0');
  if (p.intervalMin !== undefined) store.setSetting(TEAMS_NOTIFY_INTERVAL_KEY, String(num(String(p.intervalMin), 2, 1, 10)));
  if (p.delayMin !== undefined) store.setSetting(TEAMS_NOTIFY_DELAY_KEY, String(num(String(p.delayMin), 10, 0, 120)));
  if (p.oneOnOne !== undefined) store.setSetting(TEAMS_NOTIFY_ONE_ON_ONE_KEY, p.oneOnOne ? '1' : '0');
  if (p.mentions !== undefined) store.setSetting(TEAMS_NOTIFY_MENTIONS_KEY, p.mentions ? '1' : '0');
  if (p.watched !== undefined) store.setSetting(TEAMS_NOTIFY_WATCHED_KEY, p.watched ? '1' : '0');
}

function readNotified(store: Pick<Store, 'getSetting'>): string[] {
  try {
    const v = JSON.parse(store.getSetting(TEAMS_NOTIFIED_IDS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Mentions of the user in a watched channel's posts and replies, inside the
 * window (after, until]. Channels have no read marker (§9), so a channel speaks
 * up only for a mention — every post in a busy channel would be noise.
 */
export function channelMentions(input: {
  watchId: string;
  label: string;
  threads: { post: GraphChatMessage; replies: GraphChatMessage[] }[];
  myId: string;
  afterMs: number;
  untilMs: number;
  notified: ReadonlySet<string>;
}): MissedMessage[] {
  const out: MissedMessage[] = [];
  for (const { post, replies } of input.threads) {
    for (const m of [post, ...replies]) {
      if (!m.id || input.notified.has(m.id) || m.from?.user?.id === input.myId) continue;
      const at = Date.parse(m.createdDateTime ?? '');
      if (!Number.isFinite(at) || at <= input.afterMs || at > input.untilMs) continue;
      if (!(m.mentions ?? []).some((x) => x?.mentioned?.user?.id === input.myId)) continue;
      const text = m.body?.contentType === 'html' ? htmlToText(m.body.content ?? '') : (m.body?.content ?? '');
      out.push({
        chatId: input.watchId,
        chatName: input.label,
        messageId: m.id,
        from: m.from?.user?.displayName ?? '',
        preview: text.replace(/\s+/g, ' ').trim(),
        reason: 'mention',
        at: m.createdDateTime!,
      });
    }
  }
  return out;
}

export interface MissedMessage {
  chatId: string;
  chatName: string;
  messageId: string;
  from: string;
  preview: string;
  reason: 'oneOnOne' | 'mention' | 'watched';
  at: string;
}

/** Whether a chat is worth reading messages for at all (before any message call). */
export function isCandidateChat(chat: GraphChat, myId: string, watchedIds: ReadonlySet<string>, prefs: TeamsNotifyPrefs): boolean {
  const last = chat.lastMessagePreview;
  const read = chat.viewpoint?.lastMessageReadDateTime;
  if (!last?.createdDateTime || !read) return false;
  if (last.from?.user?.id === myId) return false;
  if (Date.parse(last.createdDateTime) <= Date.parse(read)) return false;
  if (prefs.watched && watchedIds.has(chat.id)) return true;
  if (prefs.oneOnOne && chat.chatType === 'oneOnOne') return true;
  // A group chat can only qualify by a mention, which needs its messages.
  return prefs.mentions;
}

/**
 * The pure decision: which of these messages are missed and not yet told.
 * Newest first is fine — the caller notifies oldest first.
 */
export function decideMissed(input: {
  chat: GraphChat;
  chatName: string;
  messages: GraphChatMessage[];
  myId: string;
  watched: boolean;
  prefs: TeamsNotifyPrefs;
  notified: ReadonlySet<string>;
  now: number;
}): MissedMessage[] {
  const read = Date.parse(input.chat.viewpoint?.lastMessageReadDateTime ?? '');
  if (!Number.isFinite(read)) return [];
  const out: MissedMessage[] = [];
  for (const m of input.messages) {
    if (!m.id || input.notified.has(m.id)) continue;
    if (m.deletedDateTime || (m.messageType && m.messageType !== 'message')) continue;
    if (m.from?.user?.id === input.myId) continue;
    const at = Date.parse(m.createdDateTime ?? '');
    if (!Number.isFinite(at) || at <= read) continue;
    if (input.now - at < input.prefs.delayMin * 60_000) continue;
    if (input.now - at > TEAMS_NOTIFY_MAX_AGE_MS) continue;
    const mentionsMe = (m.mentions ?? []).some((x) => x?.mentioned?.user?.id === input.myId);
    let reason: MissedMessage['reason'] | undefined;
    if (input.prefs.oneOnOne && input.chat.chatType === 'oneOnOne') reason = 'oneOnOne';
    else if (input.prefs.mentions && mentionsMe) reason = 'mention';
    else if (input.prefs.watched && input.watched) reason = 'watched';
    if (!reason) continue;
    const text = m.body?.contentType === 'html' ? htmlToText(m.body.content ?? '') : (m.body?.content ?? '');
    out.push({
      chatId: input.chat.id,
      chatName: input.chatName,
      messageId: m.id,
      from: m.from?.user?.displayName ?? m.from?.application?.displayName ?? '',
      preview: text.replace(/\s+/g, ' ').trim(),
      reason,
      at: m.createdDateTime!,
    });
  }
  return out;
}

/**
 * What the banner says about one message: who, where, the first words. Always
 * sender and chat first — the words after them are someone else's (§8.2), and
 * must never read as something naby is saying. 1:1 chats are named by the
 * sender, so the chat name is dropped there rather than said twice.
 */
export function bannerLabel(m: MissedMessage): string {
  const head = m.reason === 'oneOnOne' || m.chatName === m.from ? m.from : `${m.from} · ${m.chatName}`;
  const preview = m.preview.length > 60 ? `${m.preview.slice(0, 59)}…` : m.preview;
  return preview ? `${head}: ${preview}` : head;
}

export interface TeamsCheckResult {
  checkedChats: number;
  notified: number;
  skipped?: 'no-host' | 'signed-out' | 'disabled';
}

export async function checkMissedTeamsMessages(
  store: Pick<Store, 'getSetting' | 'setSetting'>,
  deps: {
    graph?: GraphDeps;
    notify?: (label: string, locale: 'ko' | 'en') => void;
    now?: () => number;
  } = {},
): Promise<TeamsCheckResult> {
  const host = teamsHost();
  const notify = deps.notify ?? host?.notify;
  if (!notify) return { checkedChats: 0, notified: 0, skipped: 'no-host' };
  const prefs = readTeamsNotifyPrefs(store);
  if (!prefs.enabled) return { checkedChats: 0, notified: 0, skipped: 'disabled' };
  if (!deps.graph && !(await teamsSignedIn(store))) return { checkedChats: 0, notified: 0, skipped: 'signed-out' };
  const graph = deps.graph ?? graphDepsFor(store);
  const now = (deps.now ?? Date.now)();
  const myId = await myTeamsId(graph);
  const watchedIds = new Set(readWatchedChats(store).map((w) => w.id));
  const chats = (await listChats(graph, 50)).filter((c) => isCandidateChat(c, myId, watchedIds, prefs));

  const notifiedList = readNotified(store);
  const notified = new Set(notifiedList);
  let names: Map<string, string> | undefined;
  const nameOf = async (chat: GraphChat): Promise<string> => {
    if (chat.topic?.trim()) return chat.topic.trim();
    if (!names) {
      names = new Map();
      for (const c of await listChatsWithMembers(graph, 50)) names.set(c.id, chatDisplayName(c, c.members, myId));
    }
    return names.get(chat.id) ?? '';
  };

  const missed: MissedMessage[] = [];
  for (const chat of chats) {
    const messages = await listChatMessages(graph, chat.id, {
      sinceIso: chat.viewpoint!.lastMessageReadDateTime!,
      max: MESSAGES_PER_CHAT,
    });
    missed.push(
      ...decideMissed({
        chat,
        chatName: await nameOf(chat),
        messages,
        myId,
        watched: watchedIds.has(chat.id),
        prefs,
        notified,
        now,
      }),
    );
  }
  // Watched channels: mentions only, in the window since the last look (§9).
  if (prefs.mentions) {
    let seen: Record<string, string> = {};
    try {
      seen = JSON.parse(store.getSetting(TEAMS_CHANNEL_SEEN_KEY) ?? '{}') as Record<string, string>;
    } catch {
      seen = {};
    }
    const untilMs = now - prefs.delayMin * 60_000;
    const watchedChannels = readWatchedChats(store).filter((w) => parseChannelWatchId(w.id));
    for (const w of watchedChannels) {
      const ids = parseChannelWatchId(w.id)!;
      const afterMs = Math.max(Date.parse(seen[w.id] ?? '') || 0, now - 60 * 60_000);
      const threads = await listChannelMessages(graph, ids.teamId, ids.channelId, {
        sinceIso: new Date(afterMs).toISOString(),
        max: 20,
      });
      missed.push(...channelMentions({ watchId: w.id, label: w.name, threads, myId, afterMs, untilMs, notified }));
      seen[w.id] = new Date(untilMs).toISOString();
    }
    if (watchedChannels.length) store.setSetting(TEAMS_CHANNEL_SEEN_KEY, JSON.stringify(seen));
  }
  missed.sort((a, b) => a.at.localeCompare(b.at));
  const locale = await readAppLanguage(store);
  // Remember EVERY qualifying id, including the ones beyond the per-check cap:
  // a pile of fifty must not drip out as banners for the next ten checks.
  for (const m of missed) notified.add(m.messageId);
  for (const m of missed.slice(-TEAMS_NOTIFY_PER_CHECK)) {
    try {
      notify(bannerLabel(m), locale);
    } catch {
      /* a banner that cannot be drawn is not a failed check */
    }
  }
  if (missed.length > 0) {
    const kept = [...notifiedList, ...missed.map((m) => m.messageId)].slice(-TEAMS_NOTIFIED_MAX);
    store.setSetting(TEAMS_NOTIFIED_IDS_KEY, JSON.stringify(kept));
  }
  return { checkedChats: chats.length, notified: Math.min(missed.length, TEAMS_NOTIFY_PER_CHECK) };
}

// ── the loop ────────────────────────────────────────────────────────────────

interface WatchState {
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  paused: boolean;
  failures: number;
  started: boolean;
  lastResult?: TeamsCheckResult & { at: number; error?: string };
}

type G = typeof globalThis & {
  __nabyTeamsWatch?: WatchState;
  __nabyTeamsWatchControl?: { pause(): void; resume(): void; checkNow(): void };
};

function watchState(): WatchState {
  const g = globalThis as G;
  return (g.__nabyTeamsWatch ??= { running: false, paused: false, failures: 0, started: false });
}

export function teamsWatchStatus(): WatchState['lastResult'] | undefined {
  return watchState().lastResult;
}

/**
 * Start the loop. Idempotent; a no-op without the desktop host. Never throws.
 * `getStore` is passed in so this module does not import the engine.
 */
/**
 * After a sync: bring the due room notes up to date (§5b.3), then raise the
 * banners the notes call for (§5b.4), within the daily cap.
 */
export async function runNotesAndNudges(
  store: Store,
  opts: { notify?: (label: string, locale: 'ko' | 'en') => void; now?: number; model?: import('./notes').NoteModel; graph?: GraphDeps } = {},
): Promise<{ notes: number; nudges: number }> {
  const now = opts.now ?? Date.now();
  const watched = readWatchedChats(store);
  if (watched.length === 0) return { notes: 0, nudges: 0 };
  let myId: string | undefined;
  try {
    myId = await myTeamsId(opts.graph ?? graphDepsFor(store));
  } catch {
    myId = undefined;
  }
  let notes = 0;
  try {
    const res = await updateDueRoomNotes(store, {
      watchedIds: watched.map((w) => w.id),
      watchedNames: Object.fromEntries(watched.map((w) => [w.id, w.name])),
      now,
      ...(myId ? { myId } : {}),
      ...(opts.model ? { model: opts.model } : {}),
    });
    notes = res.length;
    if (notes) console.log(`[teams] room notes updated: ${res.map((r) => `+${r.added}/~${r.changed}`).join(' ')}`);
  } catch (e) {
    console.warn(`[teams] room note update skipped: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
  }
  const notify = opts.notify ?? teamsHost()?.notify;
  if (!notify) return { notes, nudges: 0 };
  const db = teamsDb();
  const rooms = watched
    .map((w) => ({ w, room: db.getRoom(w.id) }))
    .filter((x) => x.room)
    .map(({ w, room }) => ({ roomId: w.id, name: w.name, oneOnOne: room!.chatType === 'oneOnOne' }));
  const candidates = dueNudges({
    rooms,
    itemsOf: (id) => db.roomItems(id),
    mentionedIds: new Set(rooms.flatMap((r) => [...db.mentionedIds(r.roomId)])),
    externalIds: new Set(
      rooms.flatMap((r) => [
        ...db.messageIdsFrom(
          r.roomId,
          (db.getRoom(r.roomId)?.members ?? []).filter((m) => m.external && m.userId).map((m) => m.userId!),
        ),
      ]),
    ),
    askHours: readAskHours(store),
    now,
    nudged: readNudged(store),
  });
  const taken = takeNudges(store, candidates, now);
  const locale = await readAppLanguage(store);
  for (const n of taken) {
    try {
      notify(nudgeLabel(n, locale), locale);
    } catch {
      /* not drawn is not failed */
    }
  }
  return { notes, nudges: taken.length };
}

/** A hook run after each successful sync — the room-note pass (§5b) plugs in here. */
let afterSync: ((store: Pick<Store, 'getSetting' | 'setSetting'>) => Promise<void>) | undefined;
export function setTeamsAfterSync(fn: typeof afterSync): void {
  afterSync = fn;
}

export function startTeamsWatch(getStore: () => Pick<Store, 'getSetting' | 'setSetting'>): void {
  try {
    if (!teamsHost()) return;
    const st = watchState();
    if (st.started) return;
    st.started = true;

    const schedule = (ms: number) => {
      if (st.timer) clearTimeout(st.timer);
      st.timer = setTimeout(() => void tick(), ms);
      st.timer.unref?.();
    };
    const tick = async () => {
      if (st.paused || st.running) return;
      st.running = true;
      let store: Pick<Store, 'getSetting' | 'setSetting'> | undefined;
      try {
        store = getStore();
        const r = await checkMissedTeamsMessages(store);
        st.failures = 0;
        st.lastResult = { ...r, at: Date.now() };
        if (!r.skipped) pushTeamsEvent({ type: 'teams-changed' });
        // Keep the watched rooms on this machine (§5c): due rooms only, then a
        // batch of embeddings. After the banner check, so a slow sync never
        // delays the one thing the user is waiting for.
        if (!r.skipped) {
          const sync = await syncWatchedRooms(store);
          if (sync.stored || sync.embedded) console.log(`[teams] stored ${sync.stored} message(s) from ${sync.rooms} room(s), embedded ${sync.embedded} chunk(s)`);
          await runNotesAndNudges(store as Store);
          await afterSync?.(store);
        }
        if (r.notified > 0) console.log(`[teams] ${r.notified} missed message(s) announced`);
      } catch (e) {
        st.failures += 1;
        const msg = e instanceof Error ? e.message : String(e);
        st.lastResult = { checkedChats: 0, notified: 0, at: Date.now(), error: msg.slice(0, 200) };
        if (st.failures === 1 || st.failures % 5 === 0) console.warn(`[teams] missed-message check failed (${st.failures}): ${msg.slice(0, 200)}`);
      } finally {
        st.running = false;
      }
      const base = (store ? readTeamsNotifyPrefs(store).intervalMin : 2) * 60_000;
      // Five failures in a row double the wait, up to ten minutes.
      const wait = st.failures >= 5 ? Math.min(10 * 60_000, base * 2 ** Math.min(3, Math.floor(st.failures / 5))) : base;
      if (!st.paused) schedule(wait);
    };

    // A click on a missed-message banner (electron/notifications.ts) opens the
    // Teams panel on every screen showing the sidebar.
    (globalThis as { __nabyTeamsOpenPanel?: () => void }).__nabyTeamsOpenPanel = () =>
      pushTeamsEvent({ type: 'teams-open-panel' });
    (globalThis as G).__nabyTeamsWatchControl = {
      pause: () => {
        st.paused = true;
        if (st.timer) clearTimeout(st.timer);
        st.timer = undefined;
      },
      resume: () => {
        if (!st.paused) return;
        st.paused = false;
        schedule(5_000);
      },
      checkNow: () => schedule(0),
    };
    // First look shortly after boot, not during it.
    schedule(30_000);
    console.log('[teams] missed-message watch armed');
  } catch (e) {
    console.warn(`[teams] watch not started: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function stopTeamsWatchForTests(): void {
  const st = watchState();
  if (st.timer) clearTimeout(st.timer);
  (globalThis as G).__nabyTeamsWatch = undefined;
  (globalThis as G).__nabyTeamsWatchControl = undefined;
}
