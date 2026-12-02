import { describe, it, expect } from 'vitest';
import { adoptParentNabyBridge } from './nabyBridgeShim';

describe('the /project iframe borrows the parent bridge (nabyBridgeShim)', () => {
  it('copies the parent bridge when the frame has none', () => {
    const parentBridge = { getPathForFile: () => '/x' };
    const parent = { naby: parentBridge } as unknown as Window;
    const frame = { parent } as unknown as Window & { naby?: unknown };
    expect(adoptParentNabyBridge(frame)).toBe(true);
    expect(frame.naby).toBe(parentBridge);
  });

  it('keeps its own bridge, and does nothing at the top or without a parent bridge', () => {
    const own = { mine: true };
    const frame = { naby: own, parent: { naby: { theirs: true } } } as unknown as Window & { naby?: unknown };
    expect(adoptParentNabyBridge(frame)).toBe(false);
    expect(frame.naby).toBe(own);
    const top = {} as Window & { parent?: unknown };
    (top as { parent: unknown }).parent = top;
    expect(adoptParentNabyBridge(top)).toBe(false);
    expect(adoptParentNabyBridge({ parent: {} } as unknown as Window)).toBe(false);
  });

  it('a cross-origin parent is left alone', () => {
    const parent = {};
    Object.defineProperty(parent, 'naby', { get() { throw new Error('SecurityError'); } });
    expect(adoptParentNabyBridge({ parent } as unknown as Window)).toBe(false);
  });
});
