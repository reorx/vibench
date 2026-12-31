import { crdCoordinators } from '@vibench/coordinator';
import type { ProjectDetailsResponse, ProjectListResponse } from '@vibench/http';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import type { WebEvent } from '../src/bus.ts';
import { categories, projects } from '../src/db/schema.ts';
import { factsOf } from '../src/domain/issue-sessions/facts.ts';
import { setRunStatus, updateAttention } from '../src/domain/issue-sessions/runs.ts';
import { requireSession } from '../src/domain/queries.ts';
import { API_ROUTES } from '../src/http/api-contract.ts';
import { coordinatorProject } from './support/coordinator.ts';
import { createIssue, createProject, getIssue, type TestServer } from './support/harness.ts';
import { bench, create, holding } from './support/queue.ts';

const url = (id: string, rest = '') => `/api/projects/${id}${rest}`;

async function details(server: TestServer, id: string): Promise<ProjectDetailsResponse> {
  const response = await server.api.get(url(id, '/details'));
  expect(response.status).toBe(200);
  return response.body;
}

/** As the page does it: what is running now is what the user agreed to. */
async function removal(server: TestServer, id: string) {
  const { use } = await details(server, id);
  return server.api.delete(url(id), {
    coordinatorIds: use.coordinators.map((c) => c.id),
    issueIds: use.issues.map((i) => i.id),
  });
}

const listed = async (server: TestServer): Promise<ProjectListResponse> =>
  (await server.api.get('/api/deck/project-list')).body;

/** The same in each: open, planned and closed Issues, an open and an ended Coordinator, and one of each waits for the user. */
async function furnish(server: TestServer, projectId: string, user: string, name: string) {
  await server.api.patch(url(projectId), { name });
  const open = await createIssue(server, projectId, { title: `${name} 的 Issue` });
  const planned = await createIssue(server, projectId, { title: `${name} 计划做的` });
  const closed = await createIssue(server, projectId, { title: `${name} 做完的` });
  const edit = async (id: string, path: string, body: object) => {
    const { issue } = (await server.api.get(`/api/deck/issues/${id}`)).body;
    const response = await server.api.put(`/api/deck/issues/${id}/${path}`, {
      ...body,
      expectedUpdatedAt: issue.updatedAt,
    });
    expect(response.status).toBe(200);
  };
  await edit(planned.id, 'planned', { planned: true });
  await edit(closed.id, 'state', { state: 'done' });
  const host = server.runtime.coordinator;
  const running = await host.create(projectId, user);
  const ended = await host.create(projectId, user);
  host.update(running, { title: `${name} 进行中` }, user);
  host.update(ended, { title: `${name} 结束了` }, user);
  host.lifecycle(ended, 'end', user);
  const { db } = server.runtime;
  const since = server.clock.now().toISOString();
  const routerReason = { code: 'uncertain' as const, entry: 1, final: true };
  db.update(crdCoordinators).set({ routerState: 'stopped', routerReason }).where(eq(crdCoordinators.id, running)).run();
  setRunStatus(db, open.id, { status: 'running', errorText: null }, since);
  updateAttention(db, open.id, { attentionReason: 'turn_end', attentionSince: since });
  return { open, running, ended };
}

describe('删除过的 Project 不在任何列表里', () => {
  /** Every GET route without a parameter, and those of a device. */
  const reads = API_ROUTES.filter(({ method }) => method === 'GET')
    .map(({ path }) => path as string)
    .filter((path) => !path.replace('/api/devices/:id', '').includes(':'));
  const queries: Record<string, string[]> = {
    '/api/deck/issues': ['?group=open', '?group=recent', '?group=closed', '?group=open&q=issue'],
    '/api/devices/:id/monitor/history': ['?range=24h'],
    '/api/devices/:id/agents': ['', '?agent=claude'],
  };
  // A stream, a Herdr or a command line client that is not there, or a read that names its Project after all.
  const skipped = new Set([
    '/api/stream',
    '/api/herdr',
    '/api/herdr/terminal/stream',
    '/api/cli/whoami',
    '/api/cli/logout',
    '/api/deck/preference',
    // They say that a folder was a Project before, on purpose (device-folders.test.ts).
    '/api/devices/:id/folders',
    '/api/devices/:id/folders/places',
    '/api/devices/:id/folders/check',
  ]);

  it('两个数据一样的 Project 删掉一个，不带 Project 的读取接口都不再提到它', async () => {
    const { server, project: kept, user } = await coordinatorProject();
    const gone = await createProject(server, '/Users/me/Code/gone');
    const names = { kept: '留下的', gone: '要删的' };
    await furnish(server, kept.id, user, names.kept);
    const { open, running, ended } = await furnish(server, gone.id, user, names.gone);
    const marks = [gone.id, names.gone, open.id, running, ended];
    const about = async () => {
      const found: string[] = [];
      const failed: string[] = [];
      for (const path of reads) {
        if (skipped.has(path)) continue;
        for (const query of queries[path] ?? ['']) {
          const response = await server.api.get(path.replace(':id', kept.deviceId) + query);
          if (response.status !== 200) failed.push(`${path}${query} ${response.status}`);
          if (marks.some((mark) => JSON.stringify(response.body).includes(mark))) found.push(path + query);
        }
      }
      return { found, failed };
    };

    const before = await about();
    expect(before.failed).toEqual([]);
    expect(before.found).toEqual(
      expect.arrayContaining([
        '/api/coordinators',
        '/api/deck/attention',
        '/api/deck/coordinators',
        '/api/deck/issue-events',
        '/api/deck/issues?group=open',
        '/api/deck/issues?group=recent',
        '/api/deck/issues?group=closed',
        '/api/deck/projects',
        '/api/deck/stats',
        '/api/devices',
        '/api/devices/:id',
        '/api/projects',
        '/api/workbench',
      ]),
    );
    const count = async () => (await server.api.get('/api/deck/projects')).body.totals;
    const both = await count();

    expect(await removal(server, gone.id)).toMatchObject({ status: 200, body: { restorable: true } });

    // Only 已删除的 has it, and the user's own order, by its ID alone: put back, it is where it was.
    expect((await about()).found).toEqual(['/api/deck/project-list', '/api/deck/layout']);
    const layout = JSON.stringify((await server.api.get('/api/deck/layout')).body);
    for (const mark of marks.slice(1)) expect(layout).not.toContain(mark);
    const list = await listed(server);
    expect(list.projects.map((p) => p.id)).toEqual([kept.id]);
    expect(list.deleted).toMatchObject([{ id: gone.id, name: names.gone, issueCount: 3, coordinatorCount: 2 }]);
    const left = await count();
    for (const name of ['openIssueCount', 'openCoordinatorCount', 'waitingCount', 'issueWaitingCount'])
      expect([name, left[name]]).toEqual([name, both[name] / 2]);
    const stats = (await server.api.get('/api/deck/stats')).body.totals;
    expect(stats).toMatchObject({ plannedCount: 1, doneThisWeekCount: 1 });
  });

  it('按 Project 读列表说它删除了，按地址读它的 Issue 和 Coordinator 照旧', async () => {
    const { server, project, user } = await coordinatorProject();
    const { open, running } = await furnish(server, project.id, user, '旧链接');
    await removal(server, project.id);
    for (const path of ['stats', 'coordinators', 'attention', 'issue-events', 'issues?group=open']) {
      const joined = path.includes('?') ? '&' : '?';
      expect(await server.api.get(`/api/deck/${path}${joined}projectId=${project.id}`)).toMatchObject({
        status: 404,
        body: { error: { code: 'project_deleted' } },
      });
    }
    expect(await server.api.get(url(project.id))).toMatchObject({
      status: 200,
      body: { project: { name: '旧链接', deletedAt: expect.any(String) } },
    });
    for (const path of [
      `/api/issues/${open.id}`,
      `/api/deck/issues/${open.id}`,
      `/api/coordinators/${running}`,
      `/api/coordinators/${running}/thread`,
    ])
      expect([path, (await server.api.get(path)).status]).toEqual([path, 200]);
  });
});

describe('改名', () => {
  it('只改显示的名字，空白不能存，通知别的窗口', async () => {
    const { server, project, pushes } = await bench();
    pushes.length = 0;
    expect(await server.api.patch(url(project.id), { name: ' 新名字 ' })).toMatchObject({
      status: 200,
      body: { project: { id: project.id, name: ' 新名字 ', path: project.path } },
    });
    expect(pushes).toEqual([{ type: 'deck.changed', projectId: project.id }]);
    for (const name of ['', '  \n'])
      expect(await server.api.patch(url(project.id), { name })).toMatchObject({ status: 400 });
    expect((await listed(server)).projects[0]!.name).toBe(' 新名字 ');
  });
});

describe('删除', () => {
  it('结束用户看到的 Coordinator，留下记录，电脑上什么都不做', async () => {
    const { server, project, user, dispatcher } = await coordinatorProject();
    const { running } = await furnish(server, project.id, user, 'demo');
    const seen = await details(server, project.id);
    expect(seen).toMatchObject({
      coordinators: { open: 1, ended: 1 },
      issues: { open: 2, closed: 1 },
      use: { coordinators: [{ id: running, title: 'demo 进行中' }], issues: [] },
    });
    const events: WebEvent[] = [];
    server.runtime.bus.subscribe((event) => events.push(event));
    const before = dispatcher.commands.length;
    expect(await removal(server, project.id)).toMatchObject({ status: 200, body: { restorable: true } });
    const coordinator = server.runtime.db.select().from(crdCoordinators).where(eq(crdCoordinators.id, running)).get()!;
    expect(coordinator.status).toBe('ended');
    expect(events).toContainEqual({ type: 'deck.changed', projectId: project.id });
    const onDisk = dispatcher.commands
      .slice(before)
      .filter(({ name }) => /^(fs|worktree|repo)\./.test(name) && name !== 'repo.validate');
    expect(onDisk).toEqual([]);
  });

  it('确认框开着时又开了一个 Coordinator：不删除，带回现在的清单', async () => {
    const { server, project, user, host } = await coordinatorProject();
    const first = await host.create(project.id, user);
    const { use } = await details(server, project.id);
    const second = await host.create(project.id, user);
    const seen = { coordinatorIds: use.coordinators.map((c) => c.id), issueIds: [] };
    const refused = await server.api.delete(url(project.id), seen);
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'project_in_use', use: { issues: [] } } } });
    const now = refused.body.error.use.coordinators.map((c: { id: string }) => c.id);
    expect(now.sort()).toEqual([first, second].sort());
    expect(host.list(user).coordinators.map((c) => c.state)).toEqual(['open', 'open']);
    // One that ended meanwhile is another list too: the user reads the question as it is now.
    host.lifecycle(first, 'end', user);
    expect((await server.api.delete(url(project.id), { coordinatorIds: now, issueIds: [] })).status).toBe(409);
    expect((await server.api.delete(url(project.id), { coordinatorIds: [second], issueIds: [] })).status).toBe(200);
  });

  it('中途失败，结束和删除都没有发生', async () => {
    const { server, project, user, host } = await coordinatorProject();
    const id = await host.create(project.id, user);
    vi.spyOn(server.runtime.issueSessions, 'leaveProject').mockImplementationOnce(() => {
      throw new Error('injected');
    });
    const events: WebEvent[] = [];
    server.runtime.bus.subscribe((event) => events.push(event));
    expect((await removal(server, project.id)).status).toBe(500);
    expect(host.list(user).coordinators).toMatchObject([{ id, state: 'open' }]);
    expect((await listed(server)).deleted).toEqual([]);
    expect(events.filter(({ type }) => type === 'deck.changed')).toEqual([]);
  });

  it('没有 Issue 和 Coordinator 的直接删干净，再添加是一个新的', async () => {
    const { server, project, db } = await bench();
    expect(await removal(server, project.id)).toMatchObject({ status: 200, body: { restorable: false } });
    expect(db.select().from(projects).all()).toEqual([]);
    expect(db.select().from(categories).all()).toEqual([]);
    expect(await listed(server)).toEqual({ projects: [], deleted: [] });
    expect((await server.api.get(url(project.id))).status).toBe(404);
    const again = await server.api.post('/api/projects', { path: project.path });
    expect(again).toMatchObject({ status: 201, body: { restored: false } });
    expect(again.body.project.id).not.toBe(project.id);
  });

  it('旧版 Issue：在跑的停下，排队的出队，都写在清单里；恢复后要自己继续', async () => {
    const b = await bench();
    const { server, dispatcher, project, db } = b;
    const running = await holding(b);
    const queued = (await create(b, { title: '排队的' })).body.issue;
    expect((await server.api.post(`/api/issues/${queued.id}/start`, {})).body.issue.run.status).toBe('waiting');
    await create(b, { title: '草稿' });
    const { use } = await details(server, project.id);
    expect(use.issues.map((i) => i.id)).toEqual([running.id, queued.id]);
    expect((await server.api.delete(url(project.id), { coordinatorIds: [], issueIds: [running.id] })).status).toBe(409);

    const sessionId = running.run.session.id;
    expect((await removal(server, project.id)).body).toEqual({ restorable: true });
    const facts = () => factsOf(db, requireSession(db, sessionId));
    await vi.waitFor(() => expect(facts()).toMatchObject({ status: 'ended', endReason: 'stopped' }));
    expect(dispatcher.commandsNamed('session.stop').map((c) => c.payload.sessionId)).toEqual([sessionId]);
    expect((await getIssue(server, queued.id)).run).toMatchObject({ status: 'draft', queue: null });

    expect((await server.api.post(url(project.id, '/restore'))).status).toBe(200);
    expect((await details(server, project.id)).use.issues).toEqual([]);
    expect((await getIssue(server, running.id)).run).toMatchObject({
      status: 'running',
      session: { status: 'ended' },
    });
  });
});

describe('恢复', () => {
  it('名字和记录都回来，被结束的 Coordinator 仍是结束的', async () => {
    const { server, project, user, host } = await coordinatorProject();
    const { running } = await furnish(server, project.id, user, 'demo');
    const issues = (await server.api.get(url(project.id, '/issues'))).body.issues.length;
    await removal(server, project.id);
    const restored = await server.api.post(url(project.id, '/restore'));
    expect(restored).toMatchObject({
      status: 200,
      body: { project: { id: project.id, name: 'demo', deletedAt: null } },
    });
    expect(await details(server, project.id)).toMatchObject({
      coordinators: { open: 0, ended: 2 },
      issues: { open: 2, closed: 1 },
    });
    expect((await server.api.get(url(project.id, '/issues'))).body.issues).toHaveLength(issues);
    // The user goes on with one by hand.
    await host.reopen(running, user);
    expect((await details(server, project.id)).coordinators).toEqual({ open: 1, ended: 1 });
    // Again: nothing to do.
    expect((await server.api.post(url(project.id, '/restore'))).status).toBe(200);
  });

  it('重新添加同一个文件夹就是恢复；没删除的说出是哪个', async () => {
    const { server, project } = await bench();
    const issue = await createIssue(server, project.id);
    await server.api.patch(url(project.id), { name: '原来的名字' });
    const twice = await server.api.post('/api/projects', { path: project.path });
    expect(twice).toMatchObject({ status: 409, body: { error: { code: 'project_exists', projectId: project.id } } });
    await removal(server, project.id);
    const again = await server.api.post('/api/projects', { path: project.path, name: '新起的' });
    expect(again).toMatchObject({
      status: 200,
      body: { restored: true, project: { id: project.id, name: '原来的名字', deletedAt: null } },
    });
    expect((await server.api.get(url(project.id, '/issues'))).body.issues.map((i: { id: string }) => i.id)).toEqual([
      issue.id,
    ]);
  });

  it('设备上的 Project 都删除后可以移除设备，之后恢复不了', async () => {
    const { server, project } = await bench();
    await createIssue(server, project.id);
    const device = `/api/devices/${project.deviceId}`;
    expect((await server.api.delete(device)).status).toBe(409);
    await removal(server, project.id);
    expect((await server.api.delete(device)).status).toBeLessThan(300);
    expect((await listed(server)).deleted).toMatchObject([{ id: project.id, deviceRemoved: true }]);
    expect(await server.api.post(url(project.id, '/restore'))).toMatchObject({
      status: 409,
      body: { error: { code: 'device_removed' } },
    });
  });
});

describe('删除后，记录里什么都不能再开始', () => {
  it('建 Issue、开工、发消息、重新打开、修改都说它删除了', async () => {
    const b = await bench();
    const { server, project } = b;
    const running = await holding(b);
    const draft = (await create(b, { title: '草稿' })).body.issue;
    const closed = (await create(b, { title: '关掉的' })).body.issue;
    expect((await server.api.post(`/api/issues/${closed.id}/cancel`, {})).status).toBe(200);
    const updated = async (id: string) => (await server.api.get(`/api/deck/issues/${id}`)).body.issue.updatedAt;
    await removal(server, project.id);
    const session = running.run.session.id;
    const at = { [draft.id]: await updated(draft.id), [closed.id]: await updated(closed.id) };
    const { api } = server;
    const attempts: Record<string, Promise<{ status: number; body: any }>> = {
      create: create(b),
      deckCreate: api.post('/api/deck/issues', { projectId: project.id, title: '新的', description: '' }),
      deckStart: api.post('/api/deck/start', { projectId: project.id, issueIds: [draft.id], text: '' }),
      coordinator: api.post('/api/coordinators', { projectId: project.id }),
      preference: api.get(`/api/deck/preference?projectId=${project.id}`),
      start: api.post(`/api/issues/${draft.id}/start`, {}),
      session: api.post(`/api/issues/${running.id}/sessions`, {
        goal: '继续',
        templateId: 'blank',
        prompt: '继续',
        agent: 'claude',
        model: 'claude-opus-5-5',
      }),
      send: api.post(`/api/sessions/${session}/messages`, { text: '继续' }),
      resume: api.post(`/api/sessions/${session}/resume`, {}),
      reopen: api.post(`/api/issues/${closed.id}/reopen`, {}),
      deckReopen: api.put(`/api/deck/issues/${closed.id}/state`, { state: 'open', expectedUpdatedAt: at[closed.id] }),
      deckEdit: api.patch(`/api/deck/issues/${draft.id}`, { title: '改', expectedUpdatedAt: at[draft.id] }),
      accept: api.post(`/api/issues/${running.id}/accept`, {}),
      comment: api.post(`/api/issues/${draft.id}/comments`, { text: '评论' }),
      rename: api.patch(url(project.id), { name: '改' }),
      details: api.get(url(project.id, '/details')),
      remove: api.delete(url(project.id), { coordinatorIds: [], issueIds: [] }),
    };
    const answers: Record<string, string> = {};
    for (const [name, answer] of Object.entries(attempts)) {
      const { status, body } = await answer;
      answers[name] = `${status} ${body.error?.code}`;
    }
    expect(answers).toEqual(Object.fromEntries(Object.keys(attempts).map((name) => [name, '409 project_deleted'])));
  });

  it('Coordinator 不能重新打开', async () => {
    const { server, project, user, host } = await coordinatorProject();
    const id = await host.create(project.id, user);
    await removal(server, project.id);
    expect(await server.api.post(`/api/coordinators/${id}/reopen`, {})).toMatchObject({
      status: 409,
      body: { error: { code: 'project_deleted' } },
    });
    expect((await server.api.post(`/api/coordinators/${id}/messages`, { text: '在吗' })).status).toBe(409);
  });
});

describe('文件夹在不在', () => {
  const folder = async (server: TestServer) => (await listed(server)).projects[0]!.folder;

  it('打开列表在后台看一眼，变了就推送；受 macOS 保护的打开设置才看', async () => {
    const { server, project, dispatcher, pushes } = await bench();
    server.clock.freeze();
    const looks = () => dispatcher.commandsNamed('repo.validate').length;
    let missing = true;
    dispatcher.on('repo.validate', ({ name, payload: { path } }) =>
      missing
        ? { kind: 'result', name, ok: false, error: { code: 'path_not_found', message: 'gone' } }
        : { kind: 'result', name, ok: true, payload: { dir: path, gitRoot: path, currentBranch: 'main' } },
    );
    const added = looks();
    pushes.length = 0;
    // The first answer does not wait for the device.
    expect(await folder(server)).toBeNull();
    await vi.waitFor(() => expect(pushes).toEqual([{ type: 'deck.changed', projectId: project.id }]));
    expect(await folder(server)).toBe('missing');
    expect(looks()).toBe(added + 1);
    // Back in its place: the list looks again soon while it says a folder is missing.
    missing = false;
    server.clock.advance(4_000);
    expect(await folder(server)).toBe('missing');
    await vi.waitFor(async () => expect(await folder(server)).toBe('ok'));
    expect(looks()).toBe(added + 2);
    // A folder that was there is left alone for longer; its settings still ask.
    server.clock.advance(4_000);
    expect(await folder(server)).toBe('ok');
    expect(looks()).toBe(added + 2);
    await details(server, project.id);
    await vi.waitFor(() => expect(looks()).toBe(added + 3));
  });

  it('列表不碰「文稿」里的文件夹', async () => {
    const { server, dispatcher } = await bench();
    const guarded = await createProject(server, '/Users/me/Documents/周报');
    const asked = () => dispatcher.commandsNamed('repo.validate').filter((c) => c.payload.path === guarded.path).length;
    const added = asked();
    await listed(server);
    await vi.waitFor(async () =>
      expect((await listed(server)).projects.map((p) => p.folder).sort()).toEqual([null, 'ok']),
    );
    expect(asked()).toBe(added);
    await details(server, guarded.id);
    await vi.waitFor(async () => expect((await details(server, guarded.id)).project.folder).toBe('ok'));
    expect(asked()).toBe(added + 1);
  });
});
