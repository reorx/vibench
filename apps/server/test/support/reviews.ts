import { expect } from '@vibench/test-kit';
import type { FakeDispatcher } from './fake-dispatcher.ts';
import type { TestServer } from './harness.ts';
import { coordinatorProject, started } from './coordinator.ts';

type Env = Awaited<ReturnType<typeof coordinatorProject>>;

/**
 * A Coordinator whose Router is in its first turn, so that words said now wait for the next batch, with a Worker
 * `builder` that submits files the user is asked to review.
 */
export async function reviewing(env: Env) {
  const { dispatcher, host, project, user, coordinators, server } = env;
  const start = async (from: number) =>
    (await dispatcher.waitForCommand('session.start', from)).payload.sessionId as string;
  const id = await host.create(project.id, user);
  const before = dispatcher.commandsNamed('session.start').length;
  const sends = dispatcher.commandsNamed('session.send').length;
  host.say(id, { text: 'Start' }, user);
  const router = await start(before);
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send', sends);
  const call = (tool: string, args: unknown) =>
    coordinators.callTool({ coordinatorId: id, sessionId: router }, tool, args);
  expect(call('open_worker', { name: 'builder', message: 'Write the files.\nAll of them.' }).ok).toBe(true);
  const worker = await start(before + 1);
  const submit = (
    path: string,
    more: { title?: string; for_user?: string; kind?: 'plan' | 'result' | 'other' } = {},
    text = `# ${Math.random()}`,
  ) => submitFile({ dispatcher, server, coordinators }, { coordinatorId: id, sessionId: worker }, path, more, text);
  return { id, path: `/api/coordinators/${id}`, router, worker, call, submit };
}

async function submitFile(
  env: { dispatcher: FakeDispatcher; server: TestServer; coordinators: Env['coordinators'] },
  caller: { coordinatorId: string; sessionId: string },
  name: string,
  { title = name, ...more }: { title?: string; for_user?: string; kind?: 'plan' | 'result' | 'other' },
  text: string,
): Promise<string> {
  const path = '/work/' + name;
  env.dispatcher.files.set(path, { bytes: Buffer.from(text), modifiedAt: env.server.clock.now().toISOString() });
  const result = await env.coordinators.callToolAsync(caller, 'submit_artifact', {
    ...(!['.plan.json', '.acceptance.json'].some((end) => name.endsWith(end)) && { kind: 'other' }),
    path,
    title,
    ...more,
  });
  expect(result).toMatchObject({ ok: true });
  return /^A\d+-\d+/.exec(result.ok ? result.text : '')![0];
}
