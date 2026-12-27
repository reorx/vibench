import { expect, it } from '@vibench/test-kit';
import { startTestServer } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';
import type { Hello } from '@vibench/protocol';
import { FakeDispatcher } from './support/fake-dispatcher.ts';
import { waitFor } from './support/wait.ts';
import { deviceAgents } from '../src/db/schema.ts';

it('tracks the exact redeemed device for each code, including expiry, removal and authentication', async () => {
  const s = await startTestServer({ publicUrl: 'https://example.test' });
  const a = (await s.api.post('/api/devices/pairings', {})).body;
  const b = (await s.api.post('/api/devices/pairings', {})).body;
  expect(a.id).toEqual(expect.any(String));
  expect(a.id).not.toBe(b.id);
  const url = `/api/devices/pairings/${a.id}`;
  expect((await s.api.get(url)).body).toEqual({ id:a.id, expiresAt:a.expiresAt, usedAt:null, deviceId:null });
  expect((await s.anonymous().get(url)).status).toBe(401);
  expect((await s.api.get('/api/devices/pairings/absent')).status).toBe(404);
  const input = { name:'Same', version:'1', os:'darwin', arch:'arm64' };
  await s.anonymous().post('/dispatcher/pair', { ...input, code:b.code });
  expect((await s.api.get(url)).body.deviceId).toBeNull();
  const redeemed = (await s.anonymous().post('/dispatcher/pair', { ...input, code:a.code })).body;
  const used = (await s.api.get(url)).body;
  expect(used).toEqual({ id:a.id, expiresAt:a.expiresAt, usedAt:expect.any(String), deviceId:redeemed.deviceId });
  await fetch(`${s.url}/api/devices/${redeemed.deviceId}`, { method:'DELETE', headers:s.api.headers() });
  expect((await s.api.get(url)).body).toEqual(used);
  const expired = (await s.api.post('/api/devices/pairings', {})).body;
  s.clock.advance(15*60_000);
  expect((await s.api.get(`/api/devices/pairings/${expired.id}`)).body).toEqual({id:expired.id,expiresAt:expired.expiresAt,usedAt:null,deviceId:null});
});

it('suggests SSH using reported HOME and hostname, independent of display name and projects', async () => {
  const s = await startTestServer();
  const base = loadFixture<Hello>('hello').dispatcher;
  for (const [index, home, hostname, expected] of [
    [0, '/Users/alice', 'mini.local', 'alice@mini.local'],
    [1, '/home/bob/', 'mini.example.test', 'bob@mini.example.test'],
    [2, undefined, 'mini.local', null],
    [3, '/Users/alice', undefined, null],
    [4, '/', 'mini.local', null],
    [5, '/Users/bad user', 'mini.local', null],
    [6, '/Users/alice', 'bad host', null],
  ] as const) {
    await s.connectDispatcher({ hello:{dispatcher:{...base,id:`dsp_h${index}`,name:'Custom display name',autoUpdate:undefined,home,hostname} as Hello['dispatcher']} });
    const device = (await s.api.get(`/api/devices/dsp_h${index}`)).body.device;
    expect(device.sshTargetSuggestion).toBe(expected);
    expect(device.sshTarget).toBeNull();
    expect(device.autoUpdate).toBe(false);
  }
});

it('never presents a manual-update device as automatically upgrading after a version mismatch', async () => {
  const s = await startTestServer();
  const base = loadFixture<Hello>('hello').dispatcher;
  const d = await s.connectDispatcher({hello:{dispatcher:{...base,autoUpdate:false}}});
  await d.close();
  const old = await FakeDispatcher.open({url:s.wsUrl,secret:s.runtime.config.dispatcherSecret!});
  old.send({kind:'hello',protocolVersion:1,dispatcher:{id:base.id,version:'old'}});
  expect((await old.waitForClose()).code).toBe(4426);
  expect((await s.api.get(`/api/devices/${base.id}`)).body.device).toMatchObject({autoUpdate:false,upgrade:{state:'incomplete',from:'old'}});
});

it('uses the saved check time for protection, keeps change time separate and does not freshen on GET/offline', async () => {
  const s = await startTestServer();
  const changedAt = '2020-01-01T00:00:00.000Z';
  const d = await s.connectDispatcher({hello:{claudeGuard:{state:'clear',reason:'',changedAt}}, prepare:d=>{
    d.on('device.check', c=>({kind:'result',name:c.name,ok:true,payload:{items:[]}}));
    d.on('agent.inspect', c=>({kind:'result',name:c.name,ok:true,payload:{agent:c.payload.agent,installed:false,authenticated:false,models:[]}}));
  }});
  await waitFor(()=>s.runtime.db.select().from(deviceAgents).all().length===4,'automatic checks');
  const id = (await s.api.get('/api/devices')).body.devices[0].id;
  s.clock.advance(60_000); s.clock.freeze(); await d.heartbeat();
  const checked = (await s.api.post(`/api/devices/${id}/check`)).body.device;
  const guard = checked.checks.find((c:any)=>c.id==='claude_guard');
  expect(guard.checkedAt).toBe(s.clock.now().toISOString());
  expect(guard.detail).toContain(changedAt);
  s.clock.advance(60_000); await d.heartbeat();
  expect((await s.api.get(`/api/devices/${id}`)).body.device.checks.find((c:any)=>c.id==='claude_guard')).toEqual(guard);
  await d.close();
  expect((await s.api.get(`/api/devices/${id}`)).body.device.checks.find((c:any)=>c.id==='claude_guard')).toEqual({...guard,stale:true});
});
