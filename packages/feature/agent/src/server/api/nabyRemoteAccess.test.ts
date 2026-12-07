import { describe, it, expect, afterEach } from 'vitest';
import { runNabyAction, runRemoteAccessAction } from './naby';
import {
  installRemoteAccessBridge,
  type RemoteAccessBridge,
  type RemoteDevice,
} from '../../../../../../../dist/naby-runtime.mjs';

/**
 * remote-access R14 — the paired-device list over `/api/naby`, for a remote
 * screen that has no preload bridge. The bridge is the one main installs on
 * globalThis; here a fake stands in for it.
 */

function fakeBridge(initial: RemoteDevice[]): RemoteAccessBridge & { devices: RemoteDevice[] } {
  const b = {
    devices: [...initial],
    listDevices: () => [...b.devices],
    revokeDevice: (id: string) => {
      const before = b.devices.length;
      b.devices = b.devices.filter((d) => d.id !== id);
      return b.devices.length < before;
    },
    revokeAllDevices: () => {
      const n = b.devices.length;
      b.devices = [];
      return n;
    },
  };
  return b;
}

const phone: RemoteDevice = { id: 'd1', name: 'phone', pairedAt: 1, lastSeenAt: 2, expiresAt: 3 };
const home: RemoteDevice = { id: 'd2', name: 'home PC', pairedAt: 1, lastSeenAt: 2, lastNode: 'home', expiresAt: 3 };

afterEach(() => installRemoteAccessBridge(undefined));

describe('remoteAccess actions', () => {
  it('lists nothing when main has installed no bridge', async () => {
    expect(await runNabyAction({ action: 'remoteAccess.devices' }, { principal: 'remote' })).toEqual({
      ok: true,
      remoteDevices: [],
    });
  });

  it('lists the bridge devices', () => {
    installRemoteAccessBridge(fakeBridge([phone, home]));
    const r = runRemoteAccessAction({ action: 'remoteAccess.devices' }, { principal: 'remote' });
    expect(r).toEqual({ ok: true, remoteDevices: [phone, home] });
  });

  it('a remote screen can cut one device off, and gets the list back', () => {
    installRemoteAccessBridge(fakeBridge([phone, home]));
    const r = runRemoteAccessAction({ action: 'remoteAccess.revokeDevice', id: 'd1' }, { principal: 'remote' });
    expect(r).toEqual({ ok: true, remoteDevices: [home], revoked: 1 });
    const again = runRemoteAccessAction({ action: 'remoteAccess.revokeDevice', id: 'd1' }, { principal: 'remote' });
    expect(again).toMatchObject({ ok: true, revoked: 0 });
  });

  it('refuses a revoke without an id', () => {
    installRemoteAccessBridge(fakeBridge([phone]));
    const r = runRemoteAccessAction(
      { action: 'remoteAccess.revokeDevice', id: '' },
      { principal: 'window' },
    );
    expect(r).toMatchObject({ ok: false });
  });

  it('cuts every device off', () => {
    installRemoteAccessBridge(fakeBridge([phone, home]));
    const r = runRemoteAccessAction({ action: 'remoteAccess.revokeAll' }, { principal: 'browser' });
    expect(r).toEqual({ ok: true, remoteDevices: [], revoked: 2 });
  });

  it('refuses a public (token-less) request', () => {
    installRemoteAccessBridge(fakeBridge([phone]));
    expect(runRemoteAccessAction({ action: 'remoteAccess.devices' }, { principal: 'public' })).toMatchObject({
      ok: false,
    });
  });

  it('whoami answers the stamped principal, and nothing outside the app', () => {
    expect(runRemoteAccessAction({ action: 'remoteAccess.whoami' }, { principal: 'remote' })).toEqual({
      ok: true,
      principal: 'remote',
    });
    expect(runRemoteAccessAction({ action: 'remoteAccess.whoami' }, {})).toEqual({ ok: true });
  });

  it('leaves every other action to the main switch', () => {
    expect(runRemoteAccessAction({ action: 'learning.get' }, {})).toBeUndefined();
  });
});
