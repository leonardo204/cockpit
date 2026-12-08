import { describe, it, expect } from 'vitest';
import { statusWriteAllowed } from './global-state';

// device-handoff R20: the phone's "read" is a compare-and-set, so it can only
// turn `unread` into `normal` — never wipe a running session's `loading`.
describe('statusWriteAllowed', () => {
  it('without ifStatus every write goes through (unchanged desktop behaviour)', () => {
    expect(statusWriteAllowed('loading', undefined)).toBe(true);
    expect(statusWriteAllowed(undefined, undefined)).toBe(true);
  });

  it('with ifStatus only a matching current status is overwritten', () => {
    expect(statusWriteAllowed('unread', 'unread')).toBe(true);
    expect(statusWriteAllowed('loading', 'unread')).toBe(false);
    expect(statusWriteAllowed('normal', 'unread')).toBe(false);
  });

  it('an unset status counts as normal', () => {
    expect(statusWriteAllowed(undefined, 'unread')).toBe(false);
    expect(statusWriteAllowed(undefined, 'normal')).toBe(true);
  });
});
