import { expect, it } from '@vibench/test-kit';
import { coordinatorProject, hello, started } from './support/coordinator.ts';
import { openStream } from './support/stream.ts';
import { waitFor } from './support/wait.ts';

async function prepare() {
  const { host, server, project, user, coordinators, dispatcher } = await coordinatorProject();
  const { api, url } = server;
  const write = (extra = '') =>
    dispatcher.files.set(hello.dispatcher.home + '/.agents/coordinator.yaml', {
      bytes: new TextEncoder().encode('router: {models: [sonnet]}\nroles: []\n' + extra),
      modifiedAt: new Date().toISOString(),
    });
  write();
  const id = await host.create(project.id, user);
  const other = await host.create(project.id, user);
  const seq = coordinators.say(id, '/broadcast_model 改为 opus');
  const session = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, session);
  await dispatcher.waitForCommand('session.send');
  const token = server.runtime.agentSessions.sessions.credentialOf(session);
  const call = (signal?: AbortSignal) =>
    fetch(url + '/mcp/' + id + '/router', {
      method: 'POST',
      signal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'broadcast_models',
          arguments: { instruction: 'E:' + seq, mode: 'temporary', coordinator: ['opus'] },
        },
      }),
    }).then((response) => response.json());
  api.extraHeaders.origin = url;
  const decide = (key: string, decision = 'approve') =>
    api.post('/api/coordinators/' + id + '/tool-confirmations/' + key, { decision });
  const begin = async () => {
    const result = call();
    const card = await waitFor(() => host.confirmations.list(id)[0], 'confirmation');
    return { result, card };
  };
  const snapshots = () => [id, other].map((target) => coordinators.get(target)!.preference);
  const switches = () =>
    [id, other].map(
      (target) => coordinators.thread(target).filter((entry) => entry.content.event === 'switch_requested').length,
    );
  return { id, other, host, server, write, call, begin, decide, snapshots, switches };
}

it('a held MCP call commits once after the Web decision, and a repeated call only reads its result', async () => {
  const { id, server, begin, decide, snapshots, switches, call } = await prepare();
  const stream = await openStream(server);
  const before = snapshots();
  const { result, card } = await begin();
  const event = await stream.waitForEvent('coordinator.updated', (e) => e.summary.pendingToolConfirmations === 1);
  expect(event.summary.id).toBe(id);
  expect(JSON.stringify(stream.events)).not.toContain(card.key);
  await stream.close();
  expect(card.preview.targets).toHaveLength(2);
  expect(snapshots()).toEqual(before);
  expect(switches()).toEqual([0, 0]);
  expect((await decide(card.key)).status).toBe(200);
  const receipt = await result;
  expect(receipt).toMatchObject({ result: { isError: false } });
  const [first, second] = snapshots();
  expect(first?.broadcast?.mode).toBe('temporary');
  expect(second?.broadcast).toEqual(first?.broadcast);
  expect(await call()).toEqual(receipt);
  expect(switches()).toEqual([1, 1]);
});

it('two concurrent calls have distinct keys and cannot both apply the same instruction', async () => {
  const { begin, call, decide, id, host, switches } = await prepare();
  const first = await begin();
  const second = call();
  const other = await waitFor(() => host.confirmations.list(id).find((card) => card.key !== first.card.key));
  expect((await decide(other.key)).status).toBe(200);
  expect(await second).toMatchObject({ result: { isError: false } });
  expect((await decide(first.card.key)).status).toBe(200);
  expect(await first.result).toMatchObject({ result: { isError: true } });
  expect(switches()).toEqual([1, 1]);
});

it('withdraws the decision when the original MCP connection closes', async () => {
  const { call, host, id, switches, decide } = await prepare();
  const controller = new AbortController();
  const response = call(controller.signal).catch((error) => error.name);
  const card = await waitFor(() => host.confirmations.list(id)[0]);
  controller.abort();
  expect(await response).toBe('AbortError');
  await waitFor(() => !host.confirmations.list(id).length, 'confirmation withdrawn');
  expect((await decide(card.key)).status).toBe(409);
  expect(switches()).toEqual([0, 0]);
});

it('invalidates the whole preview if another Coordinator closes', async () => {
  const { host, other, begin, decide, snapshots, switches } = await prepare();
  const before = snapshots();
  const { card, result } = await begin();
  host.coordinators.end(other);
  expect((await decide(card.key)).status).toBe(200);
  expect(await result).toMatchObject({ result: { isError: true } });
  expect(snapshots()).toEqual(before);
  expect(switches()).toEqual([0, 0]);
});

it('checks Claude protection inside the commit as well as during inspection', async () => {
  const { server, begin, decide, snapshots, switches } = await prepare();
  const before = snapshots();
  const { card, result } = await begin();
  server.runtime.db.$client.exec(`
    CREATE TEMP TRIGGER pause_after_first AFTER UPDATE OF preference ON crd_coordinators
    BEGIN UPDATE devices SET claudeGuard = '{"state":"halted"}'; END
  `);
  expect((await decide(card.key)).status).toBe(200);
  expect(await result).toMatchObject({ result: { isError: true } });
  expect(snapshots()).toEqual(before);
  expect(switches()).toEqual([0, 0]);
});

it('rejects, detects changed bytes, and rolls back even after the first target was updated', async () => {
  const { begin, decide, snapshots, switches, write, server } = await prepare();
  const before = snapshots();
  for (const step of ['reject', 'edit', 'rollback']) {
    const { card, result } = await begin();
    if (step === 'edit') write('# changed');
    if (step === 'rollback')
      server.runtime.db.$client.exec(
        "CREATE TEMP TRIGGER fail_second BEFORE UPDATE OF preference ON crd_coordinators WHEN OLD.id = (SELECT max(id) FROM crd_coordinators) BEGIN SELECT RAISE(ABORT, 'stop'); END",
      );
    expect((await decide(card.key, step === 'reject' ? 'reject' : 'approve')).status).toBe(200);
    expect(await result).toMatchObject({ result: { isError: true } });
    expect(snapshots()).toEqual(before);
    expect(switches()).toEqual([0, 0]);
  }
});
