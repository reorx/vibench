import { crdCoordinators, crdWorktrees } from '@vibench/coordinator';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { projects } from '../src/db/schema.ts';
import { coordinatorProject } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { createIssue, createProject, type TestServer } from './support/harness.ts';

// The folder of a Project was moved on the device, and the user says where it is now
// (kb/plans/2026-12-25-project-management/index.md「换文件夹」). What the Coordinators keep by its path is in
// packages/coordinator/test/project-moved.test.ts.

const TO = '/Users/me/Code/demo-moved';
const url = (id: string, rest = '') => `/api/projects/${id}${rest}`;
const move = (server: TestServer, id: string, path = TO) => server.api.patch(url(id), { path });

/** Every folder is the root of a repository on main, but what gone says is not there. */
function folders(dispatcher: FakeDispatcher, { git = true, gone = [] as string[] } = {}) {
  dispatcher.on('repo.validate', ({ name, payload: { path } }) =>
    gone.includes(path)
      ? { kind: 'result', name, ok: false, error: { code: 'path_not_found', message: 'not there' } }
      : {
          kind: 'result',
          name,
          ok: true,
          payload: { dir: path, gitRoot: git ? path : null, currentBranch: git ? 'main' : null },
        },
  );
  dispatcher.on('worktree.repair', ({ name }) => ({ kind: 'result', name, ok: true, payload: {} }));
}

async function setup() {
  const world = await coordinatorProject();
  const { server, dispatcher, project, host, user } = world;
  folders(dispatcher, { gone: [project.path] });
  const id = await host.create(project.id, user);
  const { db } = server.runtime;
  const cwd = () => db.select().from(crdCoordinators).where(eq(crdCoordinators.id, id)).get()!.cwd;
  const row = () => db.select().from(projects).where(eq(projects.id, project.id)).get()!;
  return { ...world, id, db, cwd, row, end: () => host.lifecycle(id, 'end', user) };
}

it('文件夹移走以后重新指给它：记录都跟着走，仓库的 worktree 修好，找不到的提示没了', async () => {
  const { server, dispatcher, project, id, db, cwd, row, end } = await setup();
  end();
  const inside = { name: 'hand', path: `${project.path}/.worktrees/hand`, branch: 'hand', target: 'main' };
  const made = { coordinatorId: id, createdBy: 'router', adopted: true, baseCommit: 'c1', createdAt: '2026-12-25' };
  db.insert(crdWorktrees)
    .values({ ...inside, ...made, deviceId: project.deviceId, repoPath: project.path })
    .run();
  expect(await move(server, project.id)).toMatchObject({
    status: 200,
    body: { project: { id: project.id, name: project.name, path: TO, git: true } },
  });
  expect([row().path, cwd()]).toEqual([TO, TO]);
  expect(row().currentBranch).toBe('main');
  expect(dispatcher.commandsNamed('worktree.repair').map(({ payload }) => payload)).toEqual([
    { repoPath: TO, paths: [`${TO}/.worktrees/hand`] },
  ]);
  expect((await server.api.get(url(project.id, '/details'))).body.project.folder).toBe('ok');
  // It is reopened, and what starts now starts there.
  expect((await server.api.post(`/api/coordinators/${id}/reopen`, {})).status).toBe(200);
});

it('有进行中的 Coordinator 时不换；查文件夹的时候刚开的也算', async () => {
  const { server, dispatcher, project, host, user, id, cwd, row, end } = await setup();
  const refused = { status: 409, body: { error: { code: 'project_in_use', use: { coordinators: [{ id }] } } } };
  const asked = () => dispatcher.commandsNamed('repo.validate').length;
  const before = asked();
  expect(await move(server, project.id)).toMatchObject(refused);
  expect(asked()).toBe(before);
  end();
  const release = dispatcher.hold('repo.validate');
  const moving = move(server, project.id);
  while (asked() === before) await new Promise((next) => setTimeout(next, 1));
  host.lifecycle(id, 'reopen', user);
  release();
  expect(await moving).toMatchObject(refused);
  expect([row().path, cwd()]).toEqual([project.path, project.path]);
  expect(dispatcher.commandsNamed('worktree.repair')).toEqual([]);
});

it('别的 Project 的文件夹、太大的、不在的都不让换，什么都没变', async () => {
  const { server, dispatcher, project, end, row, cwd } = await setup();
  end();
  const other = await createProject(server, '/Users/me/Code/other');
  expect(await move(server, project.id, other.path)).toMatchObject({
    status: 409,
    body: { error: { code: 'project_exists', projectId: other.id } },
  });
  await createIssue(server, other.id);
  await server.api.delete(url(other.id), { coordinatorIds: [], issueIds: [] });
  expect(await move(server, project.id, other.path)).toMatchObject({
    status: 409,
    body: { error: { code: 'project_deleted_there', message: expect.stringContaining(other.name) } },
  });
  expect(await move(server, project.id, '/Users/me')).toMatchObject({ body: { error: { code: 'path_too_broad' } } });
  expect(await move(server, project.id, project.path)).toMatchObject({ body: { error: { code: 'path_not_found' } } });
  expect((await server.api.patch(url(project.id), { path: TO, name: 'both' })).status).toBe(400);
  expect([row().path, cwd()]).toEqual([project.path, project.path]);
  expect(dispatcher.commandsNamed('worktree.repair')).toEqual([]);
});

it('不是 git 仓库的不去修 worktree；修不好不拦住换文件夹', async () => {
  const { server, dispatcher, project, end, row } = await setup();
  end();
  folders(dispatcher, { git: false });
  expect((await move(server, project.id, '/Users/me/plain')).status).toBe(200);
  expect(row()).toMatchObject({ path: '/Users/me/plain', git: false, currentBranch: null });
  expect(dispatcher.commandsNamed('worktree.repair')).toEqual([]);
  folders(dispatcher);
  const failed = { ok: false, error: { code: 'git_failed', message: 'broken' } };
  dispatcher.on('worktree.repair', ({ name }) => ({ kind: 'result', name, ...failed }));
  expect((await move(server, project.id)).status).toBe(200);
  expect(row().path).toBe(TO);
});
