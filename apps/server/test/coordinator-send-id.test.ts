import type {
  CoordinatorEntryResponse,
  CoordinatorMessageResponseVNext,
  CoordinatorThreadPageVNext,
  CoordinatorWorkerActionResponse,
} from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { attachmentUploads } from '../src/db/schema.ts';
import { coordinatorProject, started } from './support/coordinator.ts';

// The page names each message it sends (sendId) and sends it again under the same name when no answer came
// (kb/plans/2026-12-22-instant-send). Whatever happened in between, the Thread has it once.

async function setup() {
  const env = await coordinatorProject();
  const { server, host, project, user, dispatcher, coordinators } = env;
  const id = await host.create(project.id, user);
  const path = `/api/coordinators/${id}`;
  const say = (body: Record<string, unknown>, at = path) =>
    server.api.post<CoordinatorMessageResponseVNext>(`${at}/messages`, body);
  const said = async (at = path) =>
    (await server.api.get<CoordinatorThreadPageVNext>(`${at}/thread`)).body.entries.filter(
      (entry) => entry.kind === 'user.message',
    );
  const upload = async (name: string) => {
    const response = await fetch(`${server.url}/api/attachments?name=${name}`, {
      method: 'POST',
      headers: { ...server.api.headers(), 'content-type': 'application/octet-stream' },
      body: Buffer.from('a file'),
    });
    return ((await response.json()) as { upload: { id: string } }).upload.id;
  };
  const worker = async () => {
    const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
    await started(dispatcher, router);
    await dispatcher.waitForCommand('session.send');
    const call = { coordinatorId: id, sessionId: router };
    expect(coordinators.callTool(call, 'open_worker', { name: 'builder', message: 'Begin' }).ok).toBe(true);
    await started(dispatcher, (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId);
  };
  return { ...env, id, path, say, said, upload, worker };
}

it('sends /BTW once with the requested Worker model and refuses model on ordinary messages', async () => {
  const { say, said, coordinators, id } = await setup();
  const model = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' };
  const input = { text: '/BTW version?', model, sendId: 'side' };
  expect(await say(input)).toMatchObject({
    status: 201,
    body: { entry: { to: 'btw', content: { text: input.text, btw: true } } },
  });
  await say(input);
  expect(coordinators.worker(id, 'btw')).toMatchObject(model);
  expect(await say({ text: 'ordinary', model })).toMatchObject({
    status: 400,
    body: { error: { code: 'invalid_message' } },
  });
  expect(await said()).toHaveLength(1);
});

it('keeps one message for one sendId, and answers the same entry again', async () => {
  const { say, said, server, path } = await setup();
  const first = await say({ text: '继续', sendId: 'one' });
  expect(first).toMatchObject({ status: 201, body: { entry: { sendId: 'one', content: { text: '继续' } } } });
  const again = await say({ text: '继续', sendId: 'one' });
  expect(again).toMatchObject({ status: 201, body: { entry: { seq: first.body.entry.seq, sendId: 'one' } } });
  // The same words under another name, or under none, are other messages.
  await say({ text: '继续', sendId: 'two' });
  const unnamed = await say({ text: '继续' });
  expect(unnamed.body.entry).not.toHaveProperty('sendId');
  await say({ text: '继续' });
  expect((await said()).map((entry) => entry.sendId)).toEqual(['one', 'two', undefined, undefined]);
  const read = await server.api.get<CoordinatorEntryResponse>(`${path}/thread/${first.body.entry.seq}`);
  expect(read.body.entry.sendId).toBe('one');
});

it('names messages within one Coordinator: another may have the same sendId', async () => {
  const { say, said, host, project, user } = await setup();
  const other = `/api/coordinators/${await host.create(project.id, user)}`;
  await say({ text: 'here', sendId: 'same' });
  await say({ text: 'there', sendId: 'same' }, other);
  expect((await said()).map(({ content }) => content)).toEqual([{ text: 'here' }]);
  expect((await said(other)).map(({ content }) => content)).toEqual([{ text: 'there' }]);
});

it('says the sendId on a preview cut short too', async () => {
  const { say, said } = await setup();
  await say({ text: 'x'.repeat(80_000), sendId: 'long' });
  expect(await said()).toMatchObject([{ truncated: true, sendId: 'long' }]);
});

it('answers the message sent with files although its uploads are used up', async () => {
  const { say, said, server, upload } = await setup();
  const attachments = [await upload('a.md')];
  const first = await say({ text: 'see', attachments, sendId: 'files' });
  expect(first.status).toBe(201);
  expect(server.runtime.db.select().from(attachmentUploads).all()).toEqual([]);
  const again = await say({ text: 'see', attachments, sendId: 'files' });
  expect(again).toMatchObject({ status: 201, body: { entry: { seq: first.body.entry.seq } } });
  expect(again.body.entry.attachments).toMatchObject([{ name: 'a.md' }]);
  expect(await said()).toHaveLength(1);
});

it('answers a message that arrived although the Coordinator ended since', async () => {
  const { say, said, server, path } = await setup();
  const first = await say({ text: 'last words', sendId: 'before' });
  expect((await server.api.post(`${path}/end`, {})).status).toBe(200);
  expect(await say({ text: 'last words', sendId: 'before' })).toMatchObject({
    status: 201,
    body: { entry: { seq: first.body.entry.seq } },
  });
  // One that never arrived is refused as before.
  expect(await say({ text: 'too late', sendId: 'after' })).toMatchObject({
    status: 409,
    body: { error: { code: 'coordinator_ended' } },
  });
  expect(await said()).toHaveLength(1);
});

it('answers words said in a Worker’s session although the takeover changed since; a refused one can go again', async () => {
  const { say, said, server, path, worker } = await setup();
  await say({ text: 'Start.' });
  await worker();
  const words = { text: 'look here', to: 'builder', via: 'session', takenOver: false };
  const first = await say({ ...words, sendId: 'w1' });
  expect(first).toMatchObject({ status: 201, body: { entry: { to: 'builder', sendId: 'w1' } } });
  const taken = await server.api.post<CoordinatorWorkerActionResponse>(`${path}/workers/builder/take-over`);
  expect(taken.status).toBeLessThan(300);
  expect(await say({ ...words, sendId: 'w1' })).toMatchObject({
    status: 201,
    body: { entry: { seq: first.body.entry.seq } },
  });
  // Refused, nothing is kept under the name: with what is true now it goes.
  expect(await say({ ...words, sendId: 'w2' })).toMatchObject({
    status: 409,
    body: { error: { code: 'coordinator_takeover_changed' } },
  });
  expect(await say({ ...words, takenOver: true, sendId: 'w2' })).toMatchObject({ status: 201 });
  expect((await said()).map((entry) => entry.sendId)).toEqual([undefined, 'w1', 'w2']);
});

it('refuses a sendId that is empty, too long or not text', async () => {
  const { say, said } = await setup();
  for (const sendId of ['', 'x'.repeat(65), 7])
    expect(await say({ text: 'hi', sendId })).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_request' } },
    });
  expect((await say({ text: 'hi', sendId: 'x'.repeat(64) })).status).toBe(201);
  expect(await said()).toHaveLength(1);
});
