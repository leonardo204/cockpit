import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const embeddings = vi.hoisted(() => ({
  usableEmbeddingModelId: vi.fn<() => string | undefined>(),
  embedTextsForTeams: vi.fn(async (texts: string[]) => ({ modelId: 'm1', vectors: texts.map(() => new Float32Array([1, 0])) })),
}));
vi.mock('../memoryEmbeddings', () => embeddings);

import { TeamsDb } from './db';
import { buildChunks, embedPendingChunks } from './sync';

function dbWithOneChunk(): TeamsDb {
  const d = new TeamsDb(join(mkdtempSync(join(tmpdir(), 'naby-teamsembed-')), 'teams.db'));
  d.upsertMessages([
    { roomId: 'room1', messageId: '1', senderName: '김OO', createdAt: '2026-12-01T01:00:00Z', text: '배포 일정 공유드립니다', mentionsMe: false },
  ]);
  d.replaceChunks('room1', buildChunks('Room', d.roomMessages('room1')));
  return d;
}

describe('embedPendingChunks (runs on every Teams check)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    embeddings.usableEmbeddingModelId.mockReturnValue('m1');
  });

  it('embeds what is pending, then never touches the model while nothing is', async () => {
    const d = dbWithOneChunk();
    expect(await embedPendingChunks(d)).toBe(1);
    expect(embeddings.embedTextsForTeams).toHaveBeenCalledTimes(1);
    // Using the model restarts its idle clock, so a check with no work must not.
    expect(await embedPendingChunks(d)).toBe(0);
    expect(await embedPendingChunks(d)).toBe(0);
    expect(embeddings.embedTextsForTeams).toHaveBeenCalledTimes(1);
  });

  it('does nothing while semantic search is off', async () => {
    embeddings.usableEmbeddingModelId.mockReturnValue(undefined);
    expect(await embedPendingChunks(dbWithOneChunk())).toBe(0);
    expect(embeddings.embedTextsForTeams).not.toHaveBeenCalled();
  });
});
