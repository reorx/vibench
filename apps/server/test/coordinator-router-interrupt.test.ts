import type {
  CoordinatorBlockResponse,
  CoordinatorRetryResponse,
  CoordinatorThreadPageVNext,
  CoordinatorUpdatedEvent,
} from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { claude, type NativeEvent } from '@vibench/sessions/testing';
import { coordinatorProject, started } from './support/coordinator.ts';
import { waitFor } from './support/harness.ts';
import { fullOverview } from './support/overview.ts';

// The user stops the Router (kb/plans/2026-12-23-router-interrupt/index.md) over HTTP and the device. What a stop does
// to the batch, the queue and the wait is tested in packages/coordinator/test/router-interrupt.test.ts.

const refused = (status: number, code: string) => ({ status, body: { error: { code } } });

async function setup() {
  const { server, dispatcher, project, host, user } = await coordinatorProject();
  const { api } = server;
  const id = await host.create(project.id, user);
  const path = `/api/coordinators/${id}`;
  const say = (text: string) => api.post(`${path}/messages`, { text });
  const stop = (batch: unknown = 1) => api.post<CoordinatorRetryResponse>(`${path}/router/interrupt`, { batch });
  const router = async () => (await fullOverview(api, path)).body.router;
  const block = async (n: number) => (await api.get<CoordinatorBlockResponse>(`${path}/blocks/${n}`)).body;
  const thread = async () =>
    (await api.get<CoordinatorThreadPageVNext>(`${path}/thread?after=0&limit=200`)).body.entries;
  await say('Tell search to use Meilisearch');
  const session = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  const plays = async (events: NativeEvent[]) => {
    let last = 0;
    for (const event of events) {
      const fixture = event.name === 'session.message' ? 'event.session.message.assistant' : `event.${event.name}`;
      last = dispatcher.emit(fixture, { sessionId: session, name: event.name, payload: event.payload } as never).seq;
    }
    await dispatcher.waitForAck(session, last);
  };
  return { server, dispatcher, id, path, say, stop, router, block, thread, session, plays };
}

it('stops the Router on its block, tells the page, and gives it the words that waited', async () => {
  const { server, dispatcher, id, say, stop, router, block, thread, session, plays } = await setup();
  await started(dispatcher, session);
  const first = (await dispatcher.waitForCommand('session.send')).payload;
  await plays(claude.taken(first.inputId!, first.text));
  await say('No: Postgres');
  expect(await router()).toMatchObject({ state: 'processing', interrupting: false, holdUntil: null, currentBlock: 1 });

  const updates: CoordinatorUpdatedEvent[] = [];
  onUpdates(server, id, updates);
  expect(await stop()).toMatchObject({
    status: 200,
    body: {
      rev: expect.any(Number),
      summary: { router: { state: 'processing' } },
      router: { interrupting: true, currentBlock: 1 },
    },
  });
  await waitFor(() => updates.length > 0, 'the stop pushed');
  expect((await dispatcher.waitForCommand('session.interrupt')).payload.sessionId).toBe(session);
  expect(await stop()).toMatchObject({ status: 200, body: { router: { interrupting: true } } });
  expect(dispatcher.commandsNamed('session.interrupt')).toHaveLength(1);

  await plays(claude.turn({ inputs: [first.inputId!], end: 'interrupted' }));
  const second = (await dispatcher.waitForCommand('session.send', 1)).payload;
  expect(second).toMatchObject({ sessionId: session, text: expect.stringContaining('No: Postgres') });
  expect(await block(1)).toMatchObject({ block: { state: 'interrupted' }, attempts: [{ outcome: 'interrupted' }] });
  expect(await router()).toMatchObject({ state: 'processing', interrupting: false, holdUntil: null, currentBlock: 2 });
  const said = (await thread()).filter((entry) => entry.kind === 'user.message').map((entry) => entry.seq);
  expect((await thread()).filter((entry) => entry.kind === 'system.event')).toMatchObject([
    {
      from: 'system',
      to: 'router',
      expects: 'info',
      content: { event: 'router_interrupted', batch: 1, words: [said[0]], calls: [], left: [] },
      placement: { inBatch: 2 },
    },
  ]);

  // Late, for the block that is over: nothing changes. The next one, with nothing waiting: it waits for the user.
  expect(await stop(1)).toMatchObject({ status: 200, body: { router: { interrupting: false, currentBlock: 2 } } });
  expect(await stop(2)).toMatchObject({ status: 200, body: { router: { interrupting: true } } });
  await plays(claude.turn({ inputs: [second.inputId!], end: 'interrupted' }));
  await waitFor(async () => (await router()).state === 'idle', 'stopped');
  const { interrupting, holdUntil, since } = await router();
  expect(interrupting).toBe(false);
  // The harness's clock moves on by itself.
  expect(Math.round((Date.parse(holdUntil!) - Date.parse(since)) / 1000)).toBe(300);
});

it('refuses to stop what is not at work, and a request it cannot read', async () => {
  const { server, dispatcher, path, stop, router, session, plays } = await setup();
  for (const batch of [0, 1.5, '1', null]) expect(await stop(batch)).toMatchObject(refused(400, 'invalid_request'));
  expect(await server.api.post('/api/coordinators/crd_missing/router/interrupt', { batch: 1 })).toMatchObject(
    refused(404, 'not_found'),
  );
  await started(dispatcher, session);
  const { inputId } = (await dispatcher.waitForCommand('session.send')).payload;
  await plays(claude.turn({ inputs: [inputId!], end: 'error' }));
  await waitFor(async () => (await router()).state === 'stopped', 'the Router stopped');
  expect(await stop()).toMatchObject(refused(409, 'coordinator_router_not_processing'));
  await server.api.post(`${path}/end`);
  expect(await stop()).toMatchObject(refused(409, 'coordinator_ended'));
});

function onUpdates(server: Awaited<ReturnType<typeof setup>>['server'], id: string, into: CoordinatorUpdatedEvent[]) {
  server.runtime.bus.subscribe((event) => {
    if (event.type === 'coordinator.updated' && event.summary.id === id) into.push(event);
  });
}
