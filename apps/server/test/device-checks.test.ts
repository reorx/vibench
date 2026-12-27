import { expect, it, vi } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import type { DeviceCheck } from '@vibench/http';
import type { AgentInspection, Hello } from '@vibench/protocol';
import { devices, deviceAgents, deviceAccess } from '../src/db/schema.ts';
import type { DispatcherGateway } from '../src/gateway/gateway.ts';
import { inspect, pi } from './support/coordinator.ts';
import { noPi } from './support/fake-dispatcher.ts';
import { createProject, startTestServer } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';
import { waitFor } from './support/wait.ts';

const tools = ['git', 'git_identity', 'rsync', 'mise', 'uv', 'claude_proxy', 'remote_login'];
const report = () => ({ items: tools.map((id) => ({ id, status: 'pass' as const })) });
const inspection = (agent: string) => ({
  agent,
  installed: true,
  authenticated: true,
  models: [],
  account: { label: 'fixture@example.test', plan: 'prolite' },
});

/**
 * The Server lets a device go only when its own end of the socket closes (gateway.ts cleanUp), which
 * can come after the client's close() has returned: under load it does (KI-106, KI-115). Holding
 * that back 50 ms makes the order certain, so a check right after close() sees the device online.
 */
function lateDisconnects(gateway: DispatcherGateway): void {
  const target = gateway as unknown as { cleanUp(connection: unknown): void };
  const cleanUp = target.cleanUp.bind(gateway);
  target.cleanUp = (connection) => {
    setTimeout(() => cleanUp(connection), 50);
  };
}

it('the repairs of a Linux device are for Linux: no Homebrew, no Xcode, no System Settings', async () => {
  const server = await startTestServer();
  const { dispatcher: hello } = loadFixture<Hello>('hello');
  await server.connectDispatcher({
    hello: { dispatcher: { ...hello, os: 'linux', arch: 'x64' } },
    prepare: (d) =>
      void d.on('device.check', (c) => ({
        kind: 'result',
        name: c.name,
        ok: true,
        payload: { items: tools.map((id) => ({ id, status: 'missing' })) },
      })),
  });
  const read = async () => (await server.api.get(`/api/devices/${hello.id}`)).body.device.checks as DeviceCheck[];
  await vi.waitFor(async () => expect((await read())[0]!.checkedAt).not.toBeNull());
  const checks = await read();
  const fix = (id: string) => checks.find((check) => check.id === id)!.fix;
  expect(fix('git')).toBe('sudo apt install git');
  expect(fix('rsync')).toBe('sudo apt install rsync');
  expect(fix('mise')).toBe('curl https://mise.run | sh');
  expect(fix('uv')).toBe('curl -LsSf https://astral.sh/uv/install.sh | sh');
  for (const check of checks) expect(check.fix ?? '', check.id).not.toMatch(/brew|xcode|系统设置/);
});

it('hello sends checks without blocking welcome; detail persists accounts and presents repair instructions offline', async () => {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher({
    prepare: (d) => {
      d.on('device.check', (c) => ({
        kind: 'result',
        name: c.name,
        ok: true,
        payload: { items: tools.map((id) => ({ id, status: 'missing' })) },
      }));
      d.on('agent.inspect', (c) => ({ kind: 'result', name: c.name, ok: true, payload: inspection(c.payload.agent) }));
    },
  });
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  await waitFor(() => server.runtime.db.select().from(deviceAgents).all().length === 4, 'persisted agents');
  const detail = (await server.api.get(`/api/devices/${id}`)).body.device;
  expect(detail.agents).toHaveLength(4);
  expect(detail.agents[0]).toMatchObject({ account: { label: 'fixture@example.test', plan: 'prolite' }, stale: false });
  expect(detail.checks.find((x: any) => x.id === 'git')).toMatchObject({
    status: 'missing',
    fix: 'xcode-select --install',
  });
  expect(detail.checks.find((x: any) => x.id === 'remote_login').status).toBe('na');
  expect(dispatcher.commandsNamed('device.check')[0]?.payload).toEqual({ masters: [] });
  await dispatcher.close();
  const offline = (await server.api.get(`/api/devices/${id}`)).body.device;
  expect(offline.agents.every((x: any) => x.stale && x.account.label === 'fixture@example.test')).toBe(true);
  expect((await server.api.post(`/api/devices/${id}/check`)).status).toBe(503);
  expect((await server.anonymous().get(`/api/devices/${id}`)).status).toBe(401);
});

it('recheck replaces failures and persists latest account; unresponsive checks do not delay welcome', async () => {
  const server = await startTestServer({ commandTimeoutMs: 20 });
  const dispatcher = await server.connectDispatcher({ prepare: (d) => d.ignore('device.check') });
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  expect(dispatcher.welcome).toBeDefined();
  // Complete the automatic report so the explicit refresh can start a separate run.
  const first = await dispatcher.waitForCommand('device.check');
  dispatcher.send({ kind: 'result', id: first.id, name: first.name, ok: true, payload: report() });
  await waitFor(() => server.runtime.db.select().from(devices).get()?.checkReport, 'automatic report');
  dispatcher.on('device.check', (c) => {
    setTimeout(() => dispatcher.send({ kind: 'result', id: c.id, name: c.name, ok: true, payload: report() }), 60);
    return undefined;
  });
  const response = await server.api.post(`/api/devices/${id}/check`);
  expect(response.status).toBe(200);
  expect(response.body.device.checks.find((x: any) => x.id === 'git').status).toBe('pass');
});

it('project access allows master and authorized subdevice, but rejects absent and revoking access', async () => {
  const server = await startTestServer();
  await server.connectDispatcher();
  const project = await createProject(server);
  const hello = loadFixture<Hello>('hello');
  await server.connectDispatcher({ hello: { dispatcher: { ...hello.dispatcher, id: 'dsp_sub' } } });
  const url = `/api/devices/dsp_sub/agents?projectId=${project.id}`;
  expect((await server.api.get(url)).status).toBe(400);
  server.runtime.db
    .insert(deviceAccess)
    .values({
      subDeviceId: 'dsp_sub',
      masterDeviceId: project.deviceId,
      state: 'authorized',
      hostKeys: [],
      authorizedAt: new Date().toISOString(),
    })
    .run();
  expect((await server.api.get(url)).status).toBe(200);
  server.runtime.db.update(deviceAccess).set({ state: 'revoking' }).run();
  expect((await server.api.get(url)).status).toBe(400);
  expect((await server.api.get(`/api/devices/${project.deviceId}/agents?projectId=${project.id}`)).status).toBe(200);
});

it('readiness gates every subdevice requirement, while master ignores subdevice tools', async () => {
  const { DeviceChecks } = await import('../src/domain/device-checks.ts');
  const { DeviceService } = await import('../src/domain/devices.ts');
  const { ProjectService } = await import('../src/domain/projects.ts');
  const { AgentDirectory } = await import('../src/domain/agent-directory.ts');
  const { agents } = await import('../src/agents/registry.ts');
  const server = await startTestServer();
  const main = await server.connectDispatcher();
  const project = await createProject(server);
  const hello = loadFixture<Hello>('hello');
  const sub = await server.connectDispatcher({ hello: { dispatcher: { ...hello.dispatcher, id: 'dsp_sub' } } });
  const { db, gateway, bus } = server.runtime;
  lateDisconnects(gateway);
  const svc = new DeviceService(db, gateway, bus, server.clock.now);
  const directory = new AgentDirectory(
    gateway,
    svc,
    new ProjectService(db, gateway, svc, server.clock.now),
    agents,
    server.clock.now,
    { info() {}, warn() {}, error() {} },
  );
  const checks = new DeviceChecks(db, gateway, svc, directory, server.clock.now);
  await directory.list(project.deviceId);
  await directory.list('dsp_sub');
  await waitFor(() => db.select().from(deviceAgents).all().length === 8, 'automatic agents');
  const good = [
    ...report().items,
  ];
  const set = (items = good) =>
    db
      .update(devices)
      .set({ checkReport: { checkedAt: server.clock.now().toISOString(), items } })
      .where(eq(devices.id, 'dsp_sub'))
      .run();
  set();
  expect(checks.readiness('dsp_sub', 'codex').state).toBe('ready');
  for (const id of [
    'git',
    'git_identity',
    'rsync',
  ]) {
    set(good.map((i) => ({ ...i, status: i.id === id ? 'fail' : 'pass' })) as typeof good);
    expect(checks.readiness('dsp_sub', 'codex').reasons.some((r) => r.id === id)).toBe(true);
  }
  set(good.filter((i) => !['mise', 'uv'].includes(i.id)));
  expect(checks.readiness('dsp_sub', 'codex').reasons.some((r) => r.id === 'runtime')).toBe(true);
  set(good.filter((i) => i.id !== 'mise'));
  expect(checks.readiness('dsp_sub', 'codex').state).toBe('ready');
  set();
  db.update(devices).set({ checkReport: null }).where(eq(devices.id, project.deviceId)).run();
  expect(checks.readiness(project.deviceId, 'codex').state).toBe('ready');
  for (const change of [{ installed: false }, { authenticated: false }]) {
    db.update(deviceAgents)
      .set({ ...change })
      .where(eq(deviceAgents.agent, 'codex'))
      .run();
    expect(checks.readiness('dsp_sub', 'codex').state).toBe('blocked');
    db.update(deviceAgents).set({ installed: true, authenticated: true }).run();
  }
  db.update(devices)
    .set({ claudeGuard: { state: 'halted', reason: 'test', changedAt: server.clock.now().toISOString() } })
    .where(eq(devices.id, 'dsp_sub'))
    .run();
  expect(checks.readiness('dsp_sub', 'claude').reasons.some((r) => r.id === 'claude_guard')).toBe(true);
  expect(checks.readiness('dsp_sub', 'codex').state).toBe('ready');
  db.update(devices).set({ claudeGuard: hello.claudeGuard }).where(eq(devices.id, 'dsp_sub')).run();
  set(good.map((i) => ({ ...i, status: i.id === 'claude_proxy' ? 'fail' : 'pass' })) as typeof good);
  db.update(devices).set({ claudeProxy: 'http://127.0.0.1:1' }).where(eq(devices.id, 'dsp_sub')).run();
  expect(checks.readiness('dsp_sub', 'claude').reasons.some((r) => r.id === 'claude_proxy')).toBe(true);
  set();
  await main.close();
  await waitFor(() => !gateway.isOnline(project.deviceId), 'master offline');
  await sub.close();
  await waitFor(() => !gateway.isOnline('dsp_sub'), 'subdevice offline');
  expect(checks.readiness('dsp_sub', 'codex').reasons.some((r) => r.id === 'offline')).toBe(true);
});

it('whether a device is ready does not depend on Pi: none, not logged in, or silent', async () => {
  // Whoever waited for a silent Pi would wait longer than a test may run.
  const server = await startTestServer({ commandTimeoutMs: 60_000 });
  const state = async (onPi: Partial<AgentInspection> | 'silent', others = true) => {
    const dispatcher = await server.connectDispatcher({
      prepare: (d) => {
        d.on('device.check', (c) => ({ kind: 'result', name: c.name, ok: true, payload: report() }));
        const none = { installed: false, authenticated: false, models: [] };
        inspect(d, others ? {} : none, others ? {} : none, onPi, others ? {} : none);
      },
    });
    const id = server.runtime.db.select().from(devices).get()!.id;
    const answer = await server.api.post(`/api/devices/${id}/check`);
    expect(answer.status).toBe(200);
    const { checks, readiness } = answer.body.device;
    await dispatcher.close();
    await waitFor(() => !server.runtime.gateway.isOnline(id), 'the device to go');
    return { checks: checks.map(({ id, status }: DeviceCheck) => [id, status]), readiness };
  };
  const without = await state(noPi);
  expect(without.readiness.state).toBe('ready');
  expect(without.checks.filter(([id]: [string]) => /^pi_|_installed$/.test(id))).toEqual([
    ['claude_installed', 'pass'],
    ['codex_installed', 'pass'],
    ['agy_installed', 'pass'],
  ]);
  for (const onPi of ['silent', { ...noPi, installed: true }, pi] as const) expect(await state(onPi)).toEqual(without);
  // Nor is one with only Pi: no Issue can run there.
  expect((await state(pi, false)).readiness).toMatchObject({ state: 'blocked', reasons: [{ id: 'agent' }] });
});
