import { expect, it } from '@vibench/test-kit';
import { PROTOCOL_VERSION, type Hello } from '@vibench/protocol';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer } from './support/harness.ts';
import { FakeDispatcher } from './support/fake-dispatcher.ts';

it('prechecks legacy hello, preserves first mismatch time and clears upgrade on compatible hello', async () => {
  const s = await startTestServer();
  const d = await s.connectDispatcher({
    hello: { dispatcher: { ...loadFixture<Hello>('hello').dispatcher, autoUpdate: true } },
  });
  const id = (await s.api.get('/api/devices')).body.devices[0].id;
  await d.close();
  s.clock.freeze();
  const mismatch = async () => {
    const old = await FakeDispatcher.open({ url: s.wsUrl, secret: s.runtime.config.dispatcherSecret! });
    old.send({ kind: 'hello', protocolVersion: 1, dispatcher: { id, version: 'legacy' } });
    expect(await old.waitForClose()).toEqual({
      code: 4426,
      reason: `server speaks protocol version ${PROTOCOL_VERSION}`,
    });
  };
  await mismatch();
  expect((await s.api.get(`/api/devices/${id}`)).body.device.upgrade).toEqual({
    state: 'upgrading',
    from: 'legacy',
    downloadFailed: null,
    since: s.clock.now().toISOString(),
  });
  const since = s.clock.now().toISOString();
  s.clock.advance(600_000);
  await mismatch();
  expect((await s.api.get(`/api/devices/${id}`)).body.device.upgrade).toEqual({
    state: 'incomplete',
    from: 'legacy',
    downloadFailed: null,
    since,
  });
  await s.connectDispatcher();
  expect((await s.api.get(`/api/devices/${id}`)).body.device.upgrade).toBeNull();
});
it('does not let a credential mismatch mark another device as upgrading', async () => {
  const s = await startTestServer({ publicUrl: 'https://example.test' });
  await s.connectDispatcher();
  const id = (await s.api.get('/api/devices')).body.devices[0].id;
  const { code } = (await s.api.post('/api/devices/pairings', {})).body;
  const p = (await s.anonymous().post('/dispatcher/pair', { code, name: 'B', version: 'old', os: 'darwin', arch: 'arm64' })).body;
  const bad = await FakeDispatcher.open({ url: s.wsUrl, secret: p.token });
  bad.send({ kind: 'hello', protocolVersion: 1, dispatcher: { id, version: 'old' } });
  expect((await bad.waitForClose()).code).toBe(4401);
  expect((await s.api.get(`/api/devices/${id}`)).body.device.upgrade).toBeNull();
});
it('serves an unauthenticated installation script using public URL, and explains missing configuration', async () => {
  const s = await startTestServer({ publicUrl: "https://example.test" });
  const r = await fetch(s.url + '/dispatcher/install.sh');
  expect(r.status).toBe(200);
  expect(r.headers.get('cache-control')).toBe('no-store');
  const script = await r.text();
  expect(script).toContain('https://example.test');
  expect(script).toContain('shasum');
  expect(script).toContain('service install');
  const missing = await startTestServer();
  expect((await fetch(missing.url + '/dispatcher/install.sh')).status).toBe(503);
});
