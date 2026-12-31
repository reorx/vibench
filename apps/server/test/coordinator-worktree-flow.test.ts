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

it('same name in two repositories, scan and clean only the one merged after bypassing its target', async () => {
  const { server, dispatcher, real, first } = await setup();
  const { repo } = await realWorktrees('web');
  mkdirSync(join(repo, 'src'));
  const name = 'page';
  await first.does('create_worktree', { name });
  await git(repo, 'branch', 'next');
  await first.does('create_worktree', { name, repo: join(repo, 'src'), base: 'next' });
  await first.does('open_worker', { name: WORKER, message: 'go', worktree: name, repo });
  const { payload } = await dispatcher.waitForCommand('session.start', 1);
  const at = join(real.root, 'web', name);
  expect(payload.cwd).toBe(at);
  expect((await first.worker()).worktree).toMatchObject({ name, branch: 'vibench/page' });
  await started(dispatcher, payload.sessionId);
  await commit(at, 'new.ts');
  await git(repo, 'merge', '--ff-only', 'vibench/page');
  mkdirSync(join(at, 'tmp'));
  writeFileSync(join(at, 'tmp/file'), 'kept');
  await first.does('archive_worker', { name: WORKER });
  await first.does('remove_worktree', { name });
  expect(existsSync(at)).toBe(true);
  expect(existsSync(join(real.root, 'app', name))).toBe(false);
  const { db, coordinator } = server.runtime;
  db.run("UPDATE crd_workers SET archived_at = '2026-01-01T00:00:00.000Z'");
  db.run("UPDATE crd_worktree_uses SET at = '2026-01-01T00:00:00.000Z'");
  db.run("UPDATE crd_worktrees SET created_at = '2026-01-01T00:00:00.000Z'");
  const scan = (apply: boolean) => coordinator.coordinators.scanWorktrees(apply);
  expect(await scan(false)).toMatchObject([{ state: 'eligible', target: 'master', repoPath: repo }]);
  const result = await scan(true);
  expect(result).toMatchObject([{ state: 'removed', branchDeleted: true }]);
  expect(existsSync(at)).toBe(false);
  expect(result[0]!.preservedPath?.startsWith(join(repo, 'tmp/'))).toBe(true);
  expect(readFileSync(join(result[0]!.preservedPath!, 'file'), 'utf8')).toBe('kept');
});

it('two deleted levels: only remove after the actual commit reaches the project branch', async () => {
  const { server, real, first } = await setup();
  await first.does('create_worktree', { name: 'release' });
  await first.does('create_worktree', { name: 'middle', base: 'vibench/release' });
  await first.does('create_worktree', { name: 'leaf', base: 'vibench/middle' });
  const leaf = join(real.root, 'app', 'leaf');
  await commit(leaf, 'leaf.txt');
  await first.does('remove_worktree', { name: 'middle' });
  await first.does('remove_worktree', { name: 'release' });
  expect(await git(real.repo, 'branch', '--list', 'vibench/*', '--format=%(refname:short)')).toBe('vibench/leaf');
  const { db, coordinator } = server.runtime;
  db.run("UPDATE crd_worktrees SET created_at = '2000-01-01T00:00:00.000Z'");
  db.run("UPDATE crd_worktree_uses SET at = '2000-01-01T00:00:00.000Z'");
  const scan = (apply: boolean) => coordinator.coordinators.scanWorktrees(apply);
  expect(await scan(false)).toMatchObject([{ target: 'master', state: 'unmerged' }]);
  expect(existsSync(leaf)).toBe(true);
  await git(real.repo, 'merge', '--ff-only', 'vibench/leaf');
  expect(await scan(true)).toMatchObject([{ target: 'master', state: 'removed', branchDeleted: true }]);
  expect(existsSync(leaf)).toBe(false);
});

async function setup() {
  const server = await startTestServer();
  const real = await realWorktrees();
  const { gateway } = server.runtime;
  const send = gateway.sendCommand.bind(gateway) as (...args: unknown[]) => unknown;
  gateway.sendCommand = ((device: string, name: string, ...rest: unknown[]) =>
    name === 'repo.validate' || name.startsWith('worktree.')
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
