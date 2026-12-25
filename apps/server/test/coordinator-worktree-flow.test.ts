import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoordinatorThreadPageVNext } from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { storageResult } from '../src/domain/storage.ts';
import { deviceId, inspect, reportedHome, hello, started, userId } from './support/coordinator.ts';
import { createProject, startTestServer } from './support/harness.ts';
import { fullOverview } from './support/overview.ts';
import { commit, git, realWorktrees } from './support/real-worktrees.ts';

// The worktrees of a Coordinator from its tools to a disk and to the screens (kb/plans/2026-12-25-coordinator-worktrees.md
// 「验收标准」): a real repository under the Dispatcher's own commands, the sessions scripted.

const WORKER = 'coder';

async function setup() {
  const server = await startTestServer();
  const real = await realWorktrees();
  const { gateway } = server.runtime;
  const send = gateway.sendCommand.bind(gateway) as (...args: unknown[]) => unknown;
  gateway.sendCommand = ((device: string, name: string, ...rest: unknown[]) =>
    name.startsWith('worktree.')
      ? (real.sendCommand as (...args: unknown[]) => unknown)(device, name, ...rest)
      : send(device, name, ...rest)) as typeof gateway.sendCommand;
  const dispatcher = await server.connectDispatcher({
    hello: { dispatcher: { ...hello.dispatcher, vibenchHome: reportedHome } },
    prepare: (connected) => {
      connected.ignore('device.check');
      connected.replyWith('repo.status', 'result.repo.status');
      inspect(connected);
    },
  });
  const project = await createProject(server, real.repo);
  const { coordinators } = server.runtime.coordinator;
  /** A Coordinator with its Router at work, and its calls. */
  const coordinator = async (sessions: number) => {
    const id = await server.runtime.coordinator.create(project.id, userId(server));
    const path = `/api/coordinators/${id}`;
    await server.api.post(`${path}/messages`, { text: 'go' });
    const router = (await dispatcher.waitForCommand('session.start', sessions)).payload.sessionId;
    await started(dispatcher, router);
    const call = (tool: string, args: unknown, sessionId = router) =>
      coordinators.callToolAsync({ coordinatorId: id, sessionId }, tool, args);
    const does = async (...args: Parameters<typeof call>) => {
      const result = await call(...args);
      if (!result.ok) throw new Error(`${args[0]} was refused: ${result.reason}`);
      return result.text;
    };
    const worker = async (name = WORKER) =>
      (await fullOverview(server.api, path)).body.workers.find((w) => w.name === name)!;
    const events = async (event: string) =>
      (await server.api.get<CoordinatorThreadPageVNext>(`${path}/thread`)).body.entries.filter(
        (e) => e.kind === 'system.event' && (e.content as { event: string }).event === event,
      );
    const again = () => server.api.post(`${path}/messages`, { text: 'go on', to: WORKER, reactivate: true });
    return { id, path, call, does, worker, events, again };
  };
  return { server, dispatcher, project, real, coordinator, first: await coordinator(0) };
}

it('a Worker opened in a new worktree: made on the disk, on the screens, removed, and back when it is reactivated', async () => {
  const { server, dispatcher, project, real, first } = await setup();
  const before = await git(real.repo, 'status', '--porcelain', '--branch');
  await first.does('open_worker', { name: WORKER, message: 'go', new_worktree: 'export-page' });
  const at = join(real.root, 'app', 'export-page');
  const { payload } = await dispatcher.waitForCommand('session.start', 1);
  expect(payload.cwd).toBe(at);
  expect(await git(at, 'branch', '--show-current')).toBe('vibench/export-page');
  // The project directory is as it was.
  expect(await git(real.repo, 'status', '--porcelain', '--branch')).toBe(before);
  const place = { name: 'export-page', branch: 'vibench/export-page', target: 'master' };
  expect((await first.worker()).worktree).toEqual({
    ...place,
    state: 'active',
    ahead: 0,
    dirty: 0,
    integrated: null,
    observedAt: expect.any(String),
  });

  // Whose it is, on the storage page.
  const { db, config } = server.runtime;
  const report = { root: '/ext', entries: [{ source: 'worktrees', path: at, bytes: 5 }] };
  const owners = () =>
    storageResult(db, config, deviceId, false, report as never, 'now')
      .items.flatMap((item) => item.parts ?? [])
      .map((part) => part.owner);
  expect(owners()).toEqual([
    {
      kind: 'coordinator',
      id: first.id,
      number: null,
      title: expect.any(String),
      projectId: project.id,
      projectName: project.name,
      ended: false,
      worktree: { name: 'export-page', worker: null },
    },
  ]);

  await commit(at, 'page.ts');
  mkdirSync(join(at, 'tmp'));
  writeFileSync(join(at, 'tmp', 'shot.png'), 'shot');
  await started(dispatcher, payload.sessionId);
  expect(await first.call('remove_worktree', { name: 'export-page' })).toMatchObject({ ok: false });
  await first.does('archive_worker', { name: WORKER });
  expect(existsSync(at)).toBe(true);
  await first.does('remove_worktree', { name: 'export-page' });
  expect(existsSync(at)).toBe(false);
  // What git does not have is with the project, and the commit is on its branch.
  const [kept] = readdirSync(join(real.repo, 'tmp'));
  expect(kept).toMatch(/^\d{4}-\d\d-\d\d-export-page$/);
  expect(readFileSync(join(real.repo, 'tmp', kept!, 'shot.png'), 'utf8')).toBe('shot');
  expect((await first.worker()).worktree).toMatchObject({ ...place, state: 'recycled' });
  expect(owners()).toEqual([undefined]);

  // Its place is taken: the Worker stays archived, and the user reads why.
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'mine.txt'), 'mine');
  expect(await first.again()).toMatchObject({
    status: 409,
    body: { error: { code: 'coordinator_worktree_unavailable', message: expect.stringContaining(at) } },
  });
  expect((await first.worker()).status).toBe('archived');
  expect(readFileSync(join(at, 'mine.txt'), 'utf8')).toBe('mine');
  rmSync(at, { recursive: true });
  expect(await first.again()).toMatchObject({ status: 201 });
  expect(existsSync(join(at, 'page.ts'))).toBe(true);
  expect(await first.worker()).toMatchObject({
    status: 'active',
    cwd: at,
    worktree: { ...place, state: 'active', ahead: 1, integrated: false },
  });
});

it('a Coordinator reopened: what its Workers run in is back first, and one that is not is told of', async () => {
  const { server, real, first, coordinator } = await setup();
  await first.does('open_worker', { name: WORKER, message: 'go', new_worktree: 'export-page' });
  await first.does('open_worker', { name: 'checker', message: 'go', new_worktree: 'other-page' });
  const at = (name: string) => join(real.root, 'app', name);
  expect(await server.api.post(`${first.path}/end`)).toMatchObject({ status: 200 });
  const second = await coordinator(3);
  for (const name of ['export-page', 'other-page']) await second.does('remove_worktree', { name });
  writeFileSync(at('other-page'), 'in the way');
  expect(await server.api.post(`${first.path}/reopen`)).toMatchObject({ status: 200 });
  expect(await git(at('export-page'), 'branch', '--show-current')).toBe('vibench/export-page');
  expect(await first.events('worktree_restore_failed')).toMatchObject([
    { content: { name: 'other-page', path: at('other-page'), workers: ['checker'] } },
  ]);
  expect(await server.api.post(`${first.path}/reopen`)).toMatchObject({ status: 409 });
});
