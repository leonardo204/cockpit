import { describe, it, expect } from 'vitest';
import { initialMemoryTab, memoryTotals } from './memoryTabLayout';

describe('Settings › Memory layout (2026-12-04 redesign)', () => {
  it('decisions waiting open "to check"; otherwise the remembered tab, else the overview', () => {
    expect(initialMemoryTab(3, 'style')).toBe('inbox');
    expect(initialMemoryTab(0, 'pages')).toBe('pages');
    expect(initialMemoryTab(0, 'nonsense')).toBe('overview');
    expect(initialMemoryTab(0, null)).toBe('overview');
  });
  it('the memory card adds every scope up', () => {
    expect(
      memoryTotals([
        { scope: 'user', confirmed: 261, proposed: 2, anchored: 4, long: 244, short: 13 },
        { scope: 'project', confirmed: 72, proposed: 1, anchored: 0, long: 42, short: 30 },
      ]),
    ).toEqual({ total: 333, anchored: 4, long: 286, short: 43, proposed: 3 });
  });
});
