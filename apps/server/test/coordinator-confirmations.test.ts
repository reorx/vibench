import { expect, it } from '@vibench/test-kit';
import { ToolConfirmations } from '../src/domain/tool-confirmations.ts';
import { coordinatorProject } from './support/coordinator.ts';
import { ApiClient } from './support/harness.ts';
import { openStream } from './support/stream.ts';
import { hostedServer, registerDevice } from './support/passkeys.ts';

function request(coordinatorId: string, controller: AbortController) {
  return {
    coordinatorId,
    tool: 'broadcast_models',
    instruction: 'E:12',
    text: '/broadcast_model 恢复',
    deadline: performance.now() + 45_000,
    signal: controller.signal,
    preview: { mode: 'restore' as const, summary: ['恢复'], targets: [] },
  };
}

it('rejects a click at the monotonic deadline even if the timer did not fire', async () => {
  let time = 0;
  const registry = new ToolConfirmations(
    () => {},
    () => time,
  );
  const controller = new AbortController();
  const result = registry.wait({ ...request('a', controller), deadline: 50 });
  const { key } = registry.list('a')[0]!;
  time = 50;
  expect(registry.decide('a', key, 'approve')).toBe(false);
  controller.abort();
  expect(await result).toBe('reject');
  expect(registry.list('a')).toEqual([]);
});

it('keeps the count off a stream opened before the login was marked for agent checks', async () => {
  const { host, project, user, server } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const stream = await openStream(server);
  await server.api.post('/api/usage/pages', { page: '/v1/issues/:issueId', agentCheck: true });
  const controller = new AbortController();
  const result = host.confirmations.wait(request(id, controller));
  await stream.waitForEvent('deck.changed', (event) => event.coordinatorId === id);
  controller.abort();
  await result;
  await stream.close();
  expect(JSON.stringify(stream.events)).not.toContain('pendingToolConfirmations');
});

it('one decision wins across a phone tunnel and local Web, even with an authorized CLI present', async () => {
  const server = await hostedServer();
  const { device } = await registerDevice(server);
  const { host, project, user } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  const { api, url } = server;
  const path = '/api/coordinators/' + id;
  const controller = new AbortController();
  const result = host.confirmations.wait(request(id, controller));
  const { key } = (await device.json('GET', path)).body.parts.meta.toolConfirmations[0];
  expect(key).toEqual((await api.get(path)).body.parts.meta.toolConfirmations[0].key);
  const decide = path + '/tool-confirmations/' + key;
  const auth = '/api/cli/authorizations';
  for (const permission of ['read', 'write']) {
    const { deviceCode, userCode } = (await server.anonymous().post(auth, { name: permission })).body;
    await api.post(auth + '/' + userCode + '/approve', { permission });
    const { token } = (await server.anonymous().post(auth + '/token', { deviceCode })).body;
    const cli = new ApiClient(url, { Authorization: 'Bearer ' + token, origin: url });
    expect((await cli.get('/api/coordinators')).body.coordinators[0].pendingToolConfirmations).toBeUndefined();
    expect((await cli.post(decide, { decision: 'approve' })).status).toBe(403);
  }
  api.extraHeaders.origin = url;
  const [phone, local] = await Promise.all([
    device.json('POST', decide, { decision: 'reject' }),
    api.post(decide, { decision: 'approve' }),
  ]);
  expect([phone.status, local.status].sort()).toEqual([200, 409]);
  expect(await result).toBe(phone.status === 200 ? 'reject' : 'approve');
  controller.abort();
});

it('only a human Web login sees a pending request and can wake its caller once', async () => {
  const { host, project, user, server } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const { api, url } = server;
  const controller = new AbortController();
  const result = host.confirmations.wait(request(id, controller));
  const path = '/api/coordinators/' + id;
  const read = async (client = api) => (await client.get(path)).body.parts;
  const parts = await read();
  const [card] = parts.meta.toolConfirmations;
  expect(card).toMatchObject({ phase: 'pending', instruction: 'E:12', text: '/broadcast_model 恢复' });
  expect(parts.summary.pendingToolConfirmations).toBe(1);
  expect((await api.get('/api/coordinators')).body.coordinators[0].pendingToolConfirmations).toBe(1);
  expect((await api.get('/api/deck/coordinators')).body.rows[0]).toMatchObject({
    pendingToolConfirmations: 1,
    phase: { kind: 'waiting' },
  });
  expect(JSON.stringify(host.updated(id))).not.toContain(card.key);
  const decide = path + '/tool-confirmations/' + card.key;
  const body = { decision: 'approve' };
  const check = new ApiClient(url, { origin: url });
  expect((await check.post(decide, body)).status).toBe(401);
  await check.login();
  await check.post('/api/usage/pages', { page: '/v1/issues/:issueId', agentCheck: true });
  expect((await read(check)).meta.toolConfirmations).toBeUndefined();
  expect((await check.post(decide, body)).status).toBe(403);
  api.extraHeaders.origin = 'https://elsewhere.invalid';
  expect((await api.post(decide, body)).status).toBe(403);
  api.extraHeaders.origin = url;
  expect((await api.post(decide, { ...body, approved: true })).status).toBe(400);
  expect((await api.post(decide.replace(id, 'wrong'), body)).status).toBe(409);
  expect((await api.post(decide, body)).body).toEqual({ ok: true });
  expect(await result).toBe('approve');
  expect((await api.post(decide, { decision: 'reject' })).status).toBe(409);
  expect((await read()).meta.toolConfirmations[0].phase).toBe('checking');
  expect((await read()).summary.pendingToolConfirmations).toBeUndefined();
  controller.abort();
  expect((await read()).meta.toolConfirmations).toBeUndefined();
});
