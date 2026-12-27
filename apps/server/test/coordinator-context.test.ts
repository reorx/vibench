import { expect, it } from '@vibench/test-kit';
import type { ContextMakeup } from '@vibench/http';
import { briefRange, uniqueCall } from '../src/domain/coordinator-context.ts';
import { coordinatorProject, deviceId, started } from './support/coordinator.ts';

it('reads only its own retained batch without changing read marks or duplicating delivery', async () => {
  const { server, host, project, user, dispatcher } = await coordinatorProject();
  const a = await host.create(project.id, user),
    b = await host.create(project.id, user);
  const root = '/api/coordinators/' + a;
  const input = '核对🙂'.repeat(9000);
  await server.api.post(root + '/messages', { text: input });
  const { sessionId: sid } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sid);
  await dispatcher.waitForCommand('session.send');
  const path = root + '/context/sessions/' + sid;
  expect(await server.api.get('/api/coordinators/' + b + '/context/sessions/' + sid)).toMatchObject({ status: 404 });
  expect(await server.api.get(path + '?before=bogus')).toMatchObject({ status: 400 });
  const page = await server.api.get(path);
  expect(page).toMatchObject({
    status: 200,
    body: { availability: 'available', brief: { state: 'none' }, first: { kind: 'input' } },
  });
  const first = (page.body as { first: { key: string } }).first;
  const record = await server.api.get(path + '/records/' + first.key);
  const last = await server.api.get(path + '?limit=1');
  const token = (last.body as { before: string }).before;
  expect(token).toBeTruthy();
  expect(await server.api.get(path + '?limit=1&before=' + token)).toMatchObject({ status: 200 });
  expect(await server.api.get(path + '?around=e99999-0')).toMatchObject({ status: 404 });
  expect(await server.api.get(path + '/records/e99999-0')).toMatchObject({ status: 404 });
  expect(await server.api.get(path + '/records/attempt')).toMatchObject({ status: 404 });
  expect(await server.api.get(path + '/records/' + first.key + '?cursor=1')).toMatchObject({ status: 400 });
  const { row, next } = record.body as { row: { text: string }; next: number };
  expect(next).toBeGreaterThan(0);
  const suffix = await server.api.get(path + '/records/' + first.key + '?cursor=' + next);
  expect(row.text + (suffix.body as { row: { text: string } }).row.text).toContain(input);
  expect(await server.api.get(path + '/records/system?cursor=' + next)).toMatchObject({ status: 400 });
  expect(dispatcher.commandsNamed('session.send')).toHaveLength(1);
});

it('splits only the single whole recorded batch and preserves original whitespace', () => {
  const batch = '  Batch sent at\n用户🙂 ',
    prefix = ' \n## Task\nBatch sent at\n ',
    body = prefix + '\n\n' + batch + '\n\nalready executed';
  const check = (text: string, via = 'replace', recorded = text) =>
    briefRange(text, [{ via, text: recorded, batch }], true);
  expect(check(body)).toEqual({ state: 'confirmed', end: prefix.length });
  expect(check(batch, 'deliver')).toEqual({ state: 'none' });
  for (const x of [
    check(body + '\n\n' + batch),
    check(body, 'replace', body.trim()),
    briefRange(body, [], true),
    briefRange(body, [{ via: 'replace', text: body, batch }], false),
  ])
    expect(x.state).toBe('unknown');
});
it('never picks an adjacent call when identical invocations overlap', () => {
  const a = { x: 1, y: [' a ', 'b'] },
    b = { y: [' a ', 'b'], x: 1 };
  expect(uniqueCall(a, [b])).toBe(0);
  expect(uniqueCall(a, [a, b])).toBe(-1);
  expect(uniqueCall(a, [{ ...a, y: ['b', ' a '] }])).toBe(-1);
});
it('directory is read only and unknown session and malformed search fail closed', async () => {
  const { server, host, project, user, dispatcher } = await coordinatorProject();
  const path = '/api/coordinators/' + (await host.create(project.id, user)) + '/context';
  expect(await server.api.get(path)).toMatchObject({ status: 200, body: { sessions: [] } });
  expect(await server.api.get(path + '/sessions/not-here')).toMatchObject({ status: 404 });
  expect(await server.api.post(path + '/search', { query: 'secret', extra: 1 })).toMatchObject({ status: 400 });
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
});

it('counts what a session holds on its device at each request, and says why it cannot', async () => {
  const { server, host, project, user, dispatcher } = await coordinatorProject();
  const id = await host.create(project.id, user),
    other = await host.create(project.id, user);
  const root = '/api/coordinators/' + id;
  await server.api.post(root + '/messages', { text: '看一下' });
  const { sessionId: sid } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sid, { effort: 'high' });
  await dispatcher.waitForCommand('session.send');
  const path = root + '/context/sessions/' + sid + '/makeup';
  const read = async () => (await server.api.get(path)).body as ContextMakeup;
  const about = { agent: 'claude', effort: 'high', device: { id: deviceId, name: expect.any(String) } };
  expect(await read()).toMatchObject({ ...about, state: 'empty', usedTokens: null });

  const say = (id: string, tokens: number, ...content: object[]) =>
    dispatcher.emit('event.session.message.assistant', {
      sessionId: sid,
      payload: { message: { type: 'assistant', message: { id, model: 'claude-sonnet-5-5', usage: { input_tokens: tokens }, content } } },
    } as never);
  say('a', 1000, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls kb' } });
  dispatcher.emit('event.session.message.assistant', {
    sessionId: sid,
    payload: {
      message: {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(2200) }] },
      },
    },
  } as never);
  const { seq } = say('b', 3000);
  await dispatcher.waitForAck(sid, seq);
  const marks = await server.api.get(root);
  const answer = await read();
  if (answer.state !== 'available') throw Error(answer.state);
  expect(answer).toMatchObject({ ...about, usedTokens: 3000, tools: [{ name: 'Bash', calls: 1 }] });
  expect(answer.tools[0]!.largest[0]!.text).toBe('ls kb');
  const { start, input, output, summary, tools } = answer;
  expect(start.tokens + input + output + summary + tools.reduce((n, t) => n + t.tokens, 0)).toBe(3000);

  dispatcher.timeOut('sessions.context');
  expect(await read()).toMatchObject({ ...about, state: 'timeout', usedTokens: null, windowTokens: null });
  dispatcher.on('sessions.context', ({ name }) => ({
    kind: 'result',
    name,
    ok: false,
    error: { code: 'store_unavailable', message: 'cannot read events' },
  }));
  expect((await read()).state).toBe('failed');
  const asked = dispatcher.commandsNamed('sessions.context').length;
  expect(await server.api.get('/api/coordinators/' + other + '/context/sessions/' + sid + '/makeup')).toMatchObject({
    status: 404,
  });
  expect(dispatcher.commandsNamed('sessions.context')).toHaveLength(asked);
  const after = await server.api.get(root);
  const readMark = (page: typeof marks) => (page.body as { readSeq: unknown }).readSeq;
  expect(readMark(after)).toEqual(readMark(marks));
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
  expect(dispatcher.commandsNamed('session.send')).toHaveLength(1);
  await dispatcher.close();
  expect(await read()).toMatchObject({ ...about, state: 'offline', usedTokens: null });
});
