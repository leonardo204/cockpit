import { describe, it, expect, beforeEach } from 'vitest';
import { GET, POST } from './route';

/**
 * /api/screen-presence (browser-access R18–R20): screens report, then every
 * screen asks the same question and exactly one gets "notify".
 */

const report = (body: unknown) =>
  POST(new Request('http://127.0.0.1/api/screen-presence', { method: 'POST', body: JSON.stringify(body) }));
const ask = async (screenId: string, kind: string) =>
  (await (await GET(new Request(`http://127.0.0.1/api/screen-presence?screenId=${screenId}&kind=${kind}`))).json()) as {
    notify: boolean;
  };

beforeEach(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('naby.screenPresence')];
});

describe('/api/screen-presence', () => {
  it('with no active screen, only the app notifies', async () => {
    await report({ screenId: 'a', kind: 'app', active: false });
    await report({ screenId: 'b', kind: 'browser', active: false, permission: 'granted' });
    expect(await ask('a', 'app')).toEqual({ notify: true });
    expect(await ask('b', 'browser')).toEqual({ notify: false });
  });

  it('an active browser with permission notifies instead of the app', async () => {
    await report({ screenId: 'a', kind: 'app', active: false });
    await report({ screenId: 'b', kind: 'browser', active: true, permission: 'granted' });
    expect(await ask('a', 'app')).toEqual({ notify: false });
    expect(await ask('b', 'browser')).toEqual({ notify: true });
  });

  it('an active phone page (/m) keeps the app quiet (device-handoff R3)', async () => {
    await report({ screenId: 'a', kind: 'app', active: false });
    await report({ screenId: 'm', kind: 'mobile', active: true });
    expect(await ask('a', 'app')).toEqual({ notify: false });
  });

  it('refuses a malformed report and a malformed question', async () => {
    expect((await report({ screenId: 'a', kind: 'tv', active: true })).status).toBe(400);
    expect((await GET(new Request('http://127.0.0.1/api/screen-presence?screenId=a&kind=tv'))).status).toBe(400);
  });
});
