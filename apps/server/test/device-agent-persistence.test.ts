import { expect, it } from '@vibench/test-kit';
import { startTestServer } from './support/harness.ts';
import { DeviceService } from '../src/domain/devices.ts';
import { ProjectService } from '../src/domain/projects.ts';
import { AgentDirectory } from '../src/domain/agent-directory.ts';
import { agents } from '../src/agents/registry.ts';
import { deviceAgents } from '../src/db/schema.ts';

it('a new directory reads persisted offline accounts without inventing model capabilities; refresh replaces the account', async () => {
  const server = await startTestServer();
  const dispatcher = await server.connectDispatcher();
  const id = (await server.api.get('/api/devices')).body.devices[0].id;
  let label: string | null = 'first@example.test';
  dispatcher.on('agent.inspect', (c) => ({
    kind: 'result',
    name: c.name,
    ok: true,
    payload: {
      agent: c.payload.agent,
      installed: true,
      authenticated: label !== null,
      models: [],
      account: label ? { label, plan: 'unknown-new-plan' } : null,
    },
  }));
  let pushes = 0;
  const unsubscribe = server.runtime.bus.subscribe((event) => {
    if (event.type === 'device.updated') pushes++;
  });
  await server.api.get(`/api/devices/${id}/agents?refresh=1`);
  expect(pushes).toBe(4);
  label = 'second@example.test';
  await server.api.get(`/api/devices/${id}/agents?refresh=1`);
  expect(
    server.runtime.db
      .select()
      .from(deviceAgents)
      .all()
      .every((row) => row.account?.label === label),
  ).toBe(true);
  await dispatcher.close();
  const { db, gateway, bus } = server.runtime;
  const devices = new DeviceService(db, gateway, bus, server.clock.now);
  const directory = new AgentDirectory(
    gateway,
    devices,
    new ProjectService(db, gateway, devices, server.clock.now),
    agents,
    server.clock.now,
    { info() {}, warn() {}, error() {} },
  );
  const offline = await directory.list(id);
  expect(
    offline.agents.every(
      (row) => row.stale && row.inspection?.account?.label === label && row.inspection?.models.length === 0,
    ),
  ).toBe(true);
  const next = await server.connectDispatcher();
  next.on('agent.inspect', (c) => ({
    kind: 'result',
    name: c.name,
    ok: true,
    payload: { agent: c.payload.agent, installed: true, authenticated: false, models: [], account: null },
  }));
  await server.api.get(`/api/devices/${id}/agents?refresh=1`);
  expect(
    server.runtime.db
      .select()
      .from(deviceAgents)
      .all()
      .every((row) => row.account === null && !row.authenticated),
  ).toBe(true);
  unsubscribe();
});
