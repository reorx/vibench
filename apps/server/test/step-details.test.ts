import type { ItemPage, ItemWithDetail } from '@vibench/http';
import { MAX_SUMMARY_CHARS, type SessionEvent } from '@vibench/sessions';
import { expect, it } from '@vibench/test-kit';
import { readAgentItems } from '../src/cli/session-inspect.ts';
import { attributeCommits } from '../src/domain/work-report/commits.ts';
import { commandRecords } from '../src/domain/work-report/commits-read.ts';
import { coordinatorProject, started } from './support/coordinator.ts';
import { loadFixture } from './support/fixtures.ts';
import { startTestServer, waitFor } from './support/harness.ts';

// The input and output of old steps are cleared (kb/plans/2026-12-25-db-growth/index.md). The rule and the two sides are
// the package's tests; here what is read of a cleared step over HTTP, by the work report and by the inspect command.

const DAY = 24 * 60 * 60_000;

it('a Worker over for 7 days keeps the lines of its steps and its commits whole; the work report reads the same', async () => {
  const server = await startTestServer({ stepDetailRetentionDays: 7 });
  const { dispatcher, coordinators, host, project, user } = await coordinatorProject(server);
  const id = await host.create(project.id, user);
  await server.api.post(`/api/coordinators/${id}/messages`, { text: 'Open a Worker' });
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', { name: 'builder', message: 'go' })
      .ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  await started(dispatcher, worker);
  const input = (await dispatcher.waitForCommand('session.send', 1)).payload.inputId;
  const say = (role: 'assistant' | 'user', content: unknown[]) =>
    dispatcher.emitMessage(worker, { type: role, message: { role, content } });
  const steps: [string, string, string][] = [
    ['t1', 'pnpm test test/search.test.ts', '12 pass'],
    // The commit is past the summary and starts on a new line in the original input.
    ['t2', `echo ${'x'.repeat(MAX_SUMMARY_CHARS)}\ngit commit -m "feat: search"`, '[main abcdef1] feat: search'],
  ];
  for (const [toolId, command, output] of steps) {
    say('assistant', [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command } }]);
    say('user', [{ type: 'tool_result', tool_use_id: toolId, content: output }]);
  }
  const { payload } = loadFixture<Extract<SessionEvent, { name: 'session.message' }>>('event.session.message.result');
  dispatcher.emitMessage(worker, { ...payload.message, user_message_uuids: [input] });
  const ended = dispatcher.emit('event.session.ended.stopped', { sessionId: worker });
  await dispatcher.waitForAck(worker, ended.seq);
  const { sessions } = server.runtime.agentSessions;
  await waitFor(() => sessions.get(worker)?.status === 'ended', 'the Worker ended');
  sessions.tick();

  const items = async () =>
    (await server.api.get<ItemPage>(`/api/sessions/${worker}/items`)).body.items.filter(
      (item) => item.kind === 'tool_call',
    );
  const before = await items();
  expect(before).toHaveLength(2);
  const [test, commit] = before as [(typeof before)[number], (typeof before)[number]];
  const read = async (item: { id: number }) =>
    (await server.api.get<{ item: ItemWithDetail }>(`/api/sessions/${worker}/items/${item.id}`)).body.item;
  expect((await read(test)).detail).toMatchObject({ input: { command: steps[0]![1] }, result: { text: '12 pass' } });
  const history = [
    { commit: 'abcdef1234567', authoredAt: commit.createdAt, code: true, own: true, title: 'feat: search' },
  ];
  const report = async () => {
    const row = coordinators.workReport(id)!;
    const until = new Date(server.clock.now().getTime()).toISOString();
    const records = await commandRecords(
      server.runtime.db,
      id,
      coordinators.get(id)!.deviceId,
      row.createdAt,
      until,
      history,
    );
    return attributeCommits(row, history, records);
  };
  const attributed = await report();
  expect(attributed).toMatchObject({ state: 'ready', commits: [{ worker: 'builder', title: 'feat: search' }] });

  server.clock.advance(7 * DAY - 60_000);
  sessions.tick();
  expect((await read(test)).detail).toHaveProperty('input');
  server.clock.advance(60_000);
  sessions.tick();
  sessions.tick();
  server.clock.advance(DAY);
  sessions.tick();

  expect(await read(test)).toEqual({ ...test, detail: { cleared: true } });
  expect((await read(commit)).detail).toMatchObject({
    input: { command: steps[1]![1] },
    result: { text: '[main abcdef1] feat: search' },
  });
  expect(await items()).toEqual(before);
  expect(await report()).toEqual(attributed);
  const inspected = readAgentItems(server.runtime.db, worker).filter((entry) => entry.type === 'tool_call');
  expect(inspected[0]!.parts[0]!.text).toBe(`${steps[0]![1]}（完整输入和输出已到期清理）`);
  expect(inspected[1]!.parts[0]!.text).toContain('git commit');
});
