import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import type { LocalCommandPayload } from '@vibench/sessions';
import { workRefusalText } from '@vibench/prompts';
import { seam } from './support/world.ts';

it('preserves the next steps for empty model and effort lists', async () => {
  const replies = (['unknown_model', 'unsupported_effort'] as const).map((kind) =>
    workRefusalText({ kind, choices: [] }),
  );
  await expect(replies.join('\n')).toMatchFileSnapshot('./messages/worker-empty-options.txt');
});

it.each([
  ['advisor', true],
  ['advisor', false],
  ['plan', true],
  ['plan', false],
] as const)('sends %s methods matching can_write_tasks=%s at launch and in the first input', async (role, canWrite) => {
  const message = role === 'plan' ? 'Plan the change.' : '  Assess the project.\n ';
  const w = await seam();
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'Plan');
  await w.settle();
  const call = (tool: string, args: unknown) => w.call(id, tool, args);
  expect(
    call('open_worker', {
      name: role,
      role,
      can_write_tasks: canWrite,
      message,
    }).ok,
  ).toBe(true);
  const sessionId = w.coordinators.worker(id, role)!.sessions[0]!.sessionId;
  await w.settle();
  await w.started(id, { sessionId });
  const start = w.runner.of('start', sessionId)[0]!;
  const launch = (start.payload as LocalCommandPayload<'session.start'>).systemAppend!;
  const input = w.inputs(id, sessionId)[0]!.text;
  expect(input).toContain('Router message:\n' + message);
  for (const text of [launch, input]) {
    expect(text.includes('Keep verification in the Task being verified.')).toBe(canWrite);
    expect(text.includes('When asked to create Tasks')).toBe(canWrite);
  }
  const mode = canWrite ? 'write' : 'read';
  await expect(launch).toMatchFileSnapshot(`./messages/worker-${role}-${mode}-append.txt`);
  await expect(input).toMatchFileSnapshot(`./messages/worker-${role}-${mode}-first.txt`);
});

it('keeps the refusal after clipped arguments and explains how to read the full call', async () => {
  const w = await seam();
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  const call = (tool: string, args: unknown) => w.call(id, tool, args);
  expect(call('open_worker', { name: 'builder', message: 'Look once' }).ok).toBe(true);
  expect(call('archive_worker', { name: 'builder' }).ok).toBe(true);
  const duplicate = call('open_worker', { name: 'builder', message: '請💭'.repeat(100) });
  expect.soft(duplicate).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/permanent.*archiving.*new name.*without asking the user/i),
  });
  if (duplicate.ok) return;
  const idOfCall = 'E:' + w.thread(id).at(-1)!.seq;
  const list = call('list', { what: 'entries' });
  expect(list.ok).toBe(true);
  if (!list.ok) return;
  const line = list.text.split('\n').find((row) => row.startsWith(idOfCall.slice(2) + ' '));
  expect(list.text).toContain('In tools write entry 12 as E:12.');
  expect(line).toMatch(/\) rejected …$/);
  const read = call('read', { id: idOfCall });
  expect(read).toMatchObject({ ok: true, text: expect.stringContaining(duplicate.reason) });
  await expect([duplicate.reason, line].join('\n')).toMatchFileSnapshot('./messages/worker-duplicate-name.txt');
});
