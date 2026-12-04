import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * PINNED PARTICIPANTS (specs/multi-agent-chat.md §8.16) — one pin list shared by
 * the chat's `+` menu and Settings, and the new sessions it seats.
 *
 * Runs against the throwaway database vitest.setup.ts points NABY_DB_PATH at.
 */
vi.mock('../engines/orchestrator', () => ({
  dispatchChat: async () => ({ ok: false as const, status: 503, error: 'no engine in tests' }),
}));

import { runNabyAction } from './naby';
import { getStore } from '../engines/naby';
import {
  PARTICIPANTS_MAX_PER_SESSION_KEY,
  PARTICIPANTS_PINNED_KEY,
  readPinnedParticipants,
  seatPinnedParticipants,
  setParticipantPinned,
} from '../lib/participants';

let seq = 0;
const uid = (p: string) => `${p}-${Date.now().toString(36)}-${(seq += 1)}`;

async function createParticipant(name = uid('pp')) {
  const r = await runNabyAction({
    action: 'participant.put',
    name,
    description: 'Reviews things.',
    instructions: 'You review.',
    profile: {
      displayName: name,
      avatar: { kind: 'emoji', value: '🔍' },
      color: '#10B981',
      knowledge: [],
      guardrails: {},
      mcpServers: [],
      skills: [],
    },
  } as never);
  if (!r.ok) throw new Error(r.error);
  return r.participant!;
}

const rosterIds = (sessionId: string) =>
  getStore()
    .listSessionParticipants(sessionId)
    .filter((r) => r.status === 'active')
    .map((r) => r.agentId);

beforeEach(() => {
  const store = getStore();
  for (const a of store.listAgents()) if (a.kind === 'participant') store.removeAgent(a.id);
  store.setSetting(PARTICIPANTS_PINNED_KEY, '');
  store.setSetting(PARTICIPANTS_MAX_PER_SESSION_KEY, '');
});

describe('participants.pin', () => {
  it('pins and unpins one participant; participants.get reports the list', async () => {
    const a = await createParticipant();
    const b = await createParticipant();
    const r1 = await runNabyAction({ action: 'participants.pin', agentId: a.id, pinned: true });
    const r2 = await runNabyAction({ action: 'participants.pin', agentId: b.id, pinned: true });
    expect(r1.ok && r2.ok).toBe(true);
    if (r2.ok) expect(r2.participantSettings?.pinned).toEqual([a.id, b.id]);
    // Pinning twice is a no-op, not a duplicate.
    await runNabyAction({ action: 'participants.pin', agentId: a.id, pinned: true });
    const got = await runNabyAction({ action: 'participants.get' });
    if (got.ok) expect(got.participantSettings?.pinned).toEqual([a.id, b.id]);
    const off = await runNabyAction({ action: 'participants.pin', agentId: a.id, pinned: false });
    if (off.ok) expect(off.participantSettings?.pinned).toEqual([b.id]);
  });

  it('refuses to pin something that is not a participant, and a malformed body', async () => {
    expect((await runNabyAction({ action: 'participants.pin', agentId: 'nope', pinned: true })).ok).toBe(false);
    expect((await runNabyAction({ action: 'participants.pin', agentId: 'x', pinned: 'yes' } as never)).ok).toBe(false);
    expect((await runNabyAction({ action: 'participants.pin', pinned: true } as never)).ok).toBe(false);
    // Unpinning an unknown id is fine (it may have been deleted).
    expect((await runNabyAction({ action: 'participants.pin', agentId: 'gone', pinned: false })).ok).toBe(true);
  });

  it('deleting a participant drops its pin', async () => {
    const a = await createParticipant();
    await runNabyAction({ action: 'participants.pin', agentId: a.id, pinned: true });
    await runNabyAction({ action: 'participant.remove', id: a.id });
    expect(readPinnedParticipants(getStore())).toEqual([]);
  });

  it('a garbage stored value reads as no pins', () => {
    getStore().setSetting(PARTICIPANTS_PINNED_KEY, '{not json');
    expect(readPinnedParticipants(getStore())).toEqual([]);
    getStore().setSetting(PARTICIPANTS_PINNED_KEY, JSON.stringify(['a', 3, '', 'a']));
    expect(readPinnedParticipants(getStore())).toEqual(['a']);
  });
});

describe('seating pinned participants in a new session', () => {
  it('seatPinnedParticipants seats them in pin order, skips deleted ones, stops at the cap', async () => {
    const store = getStore();
    const a = await createParticipant();
    const b = await createParticipant();
    const c = await createParticipant();
    for (const id of [a.id, 'deleted-id', b.id, c.id]) setParticipantPinned(store, id, true);
    store.setSetting(PARTICIPANTS_MAX_PER_SESSION_KEY, '2');
    const sid = store.createSession('', undefined, undefined).sessionId;
    expect(seatPinnedParticipants(store, sid)).toEqual([a.id, b.id]);
    expect(rosterIds(sid)).toEqual([a.id, b.id]);
    expect(store.listSessionParticipants(sid).every((r) => r.addedBy === 'user')).toBe(true);
  });

  it('adding a participant before the first message mints the session with the pinned ones too', async () => {
    const picked = await createParticipant();
    const pinned = await createParticipant();
    setParticipantPinned(getStore(), pinned.id, true);
    const r = await runNabyAction({ action: 'session.participants.add', agentId: picked.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(typeof r.sessionId).toBe('string');
    expect(rosterIds(r.sessionId as string)).toEqual([picked.id, pinned.id]);
  });

  it('adding to an EXISTING session does not pull in the pins', async () => {
    const picked = await createParticipant();
    const pinned = await createParticipant();
    setParticipantPinned(getStore(), pinned.id, true);
    const sid = getStore().createSession('', undefined, undefined).sessionId;
    const r = await runNabyAction({ action: 'session.participants.add', sessionId: sid, agentId: picked.id });
    expect(r.ok).toBe(true);
    expect(rosterIds(sid)).toEqual([picked.id]);
  });

  it('opening an EXISTING session seats the pinned participants it has no row for (pinned elsewhere)', async () => {
    const store = getStore();
    const pinned = await createParticipant();
    const sid = store.createSession('', undefined, undefined).sessionId;
    setParticipantPinned(store, pinned.id, true);
    const r = await runNabyAction({ action: 'session.participants.list', sessionId: sid });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.participants as { id: string }[]).map((p) => p.id)).toEqual([pinned.id]);
    expect(rosterIds(sid)).toEqual([pinned.id]);
  });

  it('a pinned participant the user took out of a session stays out when it is opened again', async () => {
    const store = getStore();
    const pinned = await createParticipant();
    setParticipantPinned(store, pinned.id, true);
    const sid = store.createSession('', undefined, undefined).sessionId;
    await runNabyAction({ action: 'session.participants.list', sessionId: sid });
    await runNabyAction({ action: 'session.participants.remove', sessionId: sid, agentId: pinned.id });
    await runNabyAction({ action: 'session.participants.list', sessionId: sid });
    expect(rosterIds(sid)).toEqual([]);
  });

  it('listing an unknown session seats nothing', async () => {
    const pinned = await createParticipant();
    setParticipantPinned(getStore(), pinned.id, true);
    const r = await runNabyAction({ action: 'session.participants.list', sessionId: 'no-such-session' });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.participants).toEqual([]);
  });
});
