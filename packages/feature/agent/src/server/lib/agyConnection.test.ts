import { describe, it, expect, beforeEach, vi } from 'vitest';
import { agyRunnerFor, agyStatus, clearAgyStatusCache, readAgySettings, writeAgySettings } from './agyConnection';

/** specs/agy-subagent.md §4.1: the path, the cached status, and the runner check. Settings only connects — no switch. */

function memStore() {
  const m = new Map<string, string>();
  return { getSetting: (k: string) => m.get(k), setSetting: (k: string, v: string) => void m.set(k, v) };
}

beforeEach(() => clearAgyStatusCache());

describe('agy settings', () => {
  it('has no path until the user sets one', () => {
    const s = memStore();
    expect(readAgySettings(s)).toEqual({ binaryPath: '' });
    expect(writeAgySettings(s, { binaryPath: '  /opt/agy  ' })).toEqual({ binaryPath: '/opt/agy' });
  });
});

describe('agyRunnerFor', () => {
  it('runs as soon as agy is found — there is no separate switch', () => {
    expect(agyRunnerFor(memStore(), () => '/bin/agy')).toEqual({ ok: true, binary: '/bin/agy' });
  });
  it('refuses when no binary is found, naming the set path', () => {
    const s = memStore();
    writeAgySettings(s, { binaryPath: '/nope/agy' });
    const r = agyRunnerFor(s, () => undefined);
    expect(r).toEqual({ ok: false, reason: expect.stringContaining('/nope/agy') });
  });
  it('passes the set path to the finder and returns the binary', () => {
    const s = memStore();
    writeAgySettings(s, { binaryPath: '/opt/agy' });
    const find = vi.fn(() => '/opt/agy');
    expect(agyRunnerFor(s, find)).toEqual({ ok: true, binary: '/opt/agy' });
    expect(find).toHaveBeenCalledWith({ override: '/opt/agy' });
  });
});

describe('agyStatus', () => {
  it('caches for a minute, refreshes on demand, and re-probes when the path changes', async () => {
    const s = memStore();
    let t = 1_000;
    const probe = vi.fn(async () => ({ state: 'not-installed' as const, checkedAt: t }));
    await agyStatus(s, { probe, now: () => t });
    await agyStatus(s, { probe, now: () => t + 30_000 });
    expect(probe).toHaveBeenCalledTimes(1);
    await agyStatus(s, { probe, now: () => t + 30_000, refresh: true });
    expect(probe).toHaveBeenCalledTimes(2);
    t += 120_000;
    await agyStatus(s, { probe, now: () => t });
    expect(probe).toHaveBeenCalledTimes(3);
    writeAgySettings(s, { binaryPath: '/opt/agy' });
    await agyStatus(s, { probe, now: () => t });
    expect(probe).toHaveBeenLastCalledWith({ override: '/opt/agy' });
  });
});
