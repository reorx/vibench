import { expect, it } from '@vibench/test-kit';
import { PROTOCOL_VERSION, type Hello } from '@vibench/protocol';
import {
  proxyPermissionChanges,
  expectedProxyChanges,
} from '../../../packages/http/test/fixtures/device-update-proxy.ts';
import type { Device } from '@vibench/http';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer } from './support/harness.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';

const proxy = 'http://127.0.0.1:7890';
const plain = `server speaks protocol version ${PROTOCOL_VERSION}`;
const allowed = plain + '; claude_proxy allowed';
async function setup() {
  const s = await startTestServer();
  const dispatcher = { ...loadFixture<Hello>('hello').dispatcher, os: 'linux', autoUpdate: true, claudeProxy: proxy };
  const { id } = dispatcher;
  const path = '/api/devices/' + id;
  const d = await s.connectDispatcher({ hello: { dispatcher } });
  await d.close();
  s.clock.freeze();
  const updates: Device[] = [];
  s.runtime.bus.subscribe((event) => {
    if (event.type === 'device.updated' && event.device.id === id) updates.push(event.device);
  });
  async function report(downloadFailed?: string, claudeProxy?: string) {
    const old = await FakeDispatcher.open({ url: s.wsUrl, secret: s.runtime.config.dispatcherSecret! });
    old.send({ kind: 'hello', protocolVersion: 1, dispatcher: { id, version: 'old', downloadFailed, claudeProxy } });
    const closed = await old.waitForClose();
    expect(closed.code).toBe(4426);
    return closed.reason;
  }
  const get = async (): Promise<Device> => (await s.api.get(path)).body.device;
  const allow = async (updateProxyAllowed: boolean): Promise<Device> =>
    (await s.api.patch(path, { updateProxyAllowed })).body.device;
  return { s, dispatcher, updates, report, get, allow, path };
}

it('one permission covers later upgrades, never changes a legacy close, and is cleared on removal', async () => {
  const { s, dispatcher, report, get, allow, path, updates } = await setup();
  expect((await get()).updateProxyAllowed).toBe(false);
  expect(await report('direct', proxy)).toBe(plain);
  expect((await get()).upgrade).toMatchObject({ state: 'incomplete', downloadFailed: 'direct' });
  s.clock.advance(700000);
  expect((await allow(true)).upgrade?.state).toBe('upgrading');
  const count = updates.length;
  await allow(true);
  expect(await report()).toBe(plain);
  expect(await report('unknown')).toBe(plain);
  expect(await report('direct', proxy)).toBe(allowed);
  expect(updates.length).toBe(count);
  s.clock.advance(599999);
  expect((await get()).upgrade?.state).toBe('upgrading');
  s.clock.advance(1);
  expect((await get()).upgrade?.state).toBe('incomplete');
  const d = await s.connectDispatcher({ hello: { dispatcher } });
  expect(await get()).toMatchObject({ upgrade: null, updateProxyAllowed: true });
  await d.close();
  expect(await report()).toBe(plain);
  expect(await report('direct', proxy)).toBe(allowed);
  expect((await get()).upgrade?.state).toBe('upgrading');
  expect((await s.api.delete(path)).status).toBe(204);
  expect(updates.at(-1)).toMatchObject({ removed: true, updateProxyAllowed: false });
});

it('keeps the proxy failure through retries until revoked and ignores the stale report afterwards', async () => {
  const { report, get, allow, updates } = await setup();
  await allow(true);
  await report('proxy', proxy);
  expect(updates.at(-1)?.upgrade).toMatchObject({ state: 'incomplete', downloadFailed: 'proxy' });
  const count = updates.length;
  await report('direct', proxy);
  expect(updates.length).toBe(count);
  expect(await proxyPermissionChanges(allow)).toEqual(expectedProxyChanges);
  expect((await allow(false)).upgrade?.downloadFailed).toBe('direct');
  expect(await report('proxy', proxy)).toBe(plain);
  expect((await get()).upgrade?.downloadFailed).toBe('direct');
});

it('accepts only redacted origins during mismatch and detects a proxy added while offline', async () => {
  const { report, get, allow, updates } = await setup();
  await allow(true);
  await report('direct', 'none');
  expect((await get()).upgrade?.state).toBe('incomplete');
  for (const invalid of ['http://user:SECRET@host', 'https://host/path', 'socks://host', 'bad']) {
    await report('direct', invalid);
    expect((await get()).claudeProxy).toBe('none');
  }
  expect(JSON.stringify(updates)).not.toContain('SECRET');
  expect(await report('direct', proxy)).toBe(allowed);
  expect(await get()).toMatchObject({ claudeProxy: proxy, upgrade: { state: 'upgrading' } });
});

it('patch accepts either or both settings, validates them before saving, and keeps SSH unchanged on a toggle', async () => {
  const { s, get, path, allow } = await setup();
  for (const body of [{}, { updateProxyAllowed: 1 }, { sshTarget: 'bad', updateProxyAllowed: true }])
    expect((await s.api.patch(path, body)).status).toBe(400);
  expect((await get()).updateProxyAllowed).toBe(false);
  const settings = { sshTarget: 'user@host', updateProxyAllowed: true };
  expect((await s.api.patch(path, settings)).body.device).toMatchObject(settings);
  expect((await allow(false)).sshTarget).toBe(settings.sshTarget);
});
