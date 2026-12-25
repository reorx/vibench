import fc from 'fast-check';
import * as projectRules from '../src/domain/project-folder.ts';
import { startedBy } from './support/engine.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { sessions } from '../src/db/schema.ts';
import { setRunStatus } from '../src/domain/issue-sessions/runs.ts';
import { createIssue, createProject, getIssue, settle, startSession, startTestServer } from './support/harness.ts';
import { loadFixture } from './support/fixtures.ts';
import type { Hello } from '@vibench/protocol';

// hello overrides are shallow: each connection needs the full nested dispatcher identity.
function helloFor(id: string): Partial<Hello> {
  return { dispatcher: { ...loadFixture<Hello>('hello').dispatcher, id, name: id } };
}

describe('添加项目（PRD 5.1）', () => {
  it('路径通过 Dispatcher 校验后保存，保存的是仓库根目录', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.on('repo.validate', () => ({
      kind: 'result',
      name: 'repo.validate',
      ok: true,
      payload: { dir: '/Users/me/Code/demo/src', gitRoot: '/Users/me/Code/demo', currentBranch: 'main' },
    }));

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo/src' });

    expect(response.status).toBe(201);
    expect(response.body.dir).toBe('/Users/me/Code/demo/src');
    expect(response.body.project).toMatchObject({
      deviceId: 'dsp_macmini',
      name: 'demo',
      git: true,
      path: '/Users/me/Code/demo',
      currentBranch: 'main',
    });
    expect(dispatcher.commandsNamed('repo.validate')[0]?.payload).toEqual({ path: '/Users/me/Code/demo/src' });
    const list = await server.api.get('/api/projects');
    expect(list.body.projects.map((project: any) => project.id)).toEqual([response.body.project.id]);
  });

  it('按需刷新 git，普通读取不访问设备，刷新后列表也显示最新结果', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const project = await createProject(server);
    const url = '/api/projects/' + project.id;
    let gitRoot: string | null = null;
    dispatcher.on('repo.validate', () => ({
      kind: 'result', name: 'repo.validate', ok: true, payload: { dir: project.path, gitRoot, currentBranch: null },
    }));
    expect((await server.api.get(url)).body.project.git).toBe(true);
    expect(dispatcher.commandsNamed('repo.validate')).toHaveLength(1);
    expect((await server.api.get(url + '?refreshGit=1')).body.project.git).toBe(false);
    gitRoot = project.path;
    expect((await server.api.get(url + '?refreshGit=1')).body.project.git).toBe(true);
    expect((await server.api.get('/api/projects')).body.projects[0].git).toBe(true);
  });

  it('可以自己起名字', async () => {
    const server = await startTestServer();
    await server.connectDispatcher();

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo', name: '演示项目' });

    expect(response.body.project.name).toBe('演示项目');
  });

  it('HEAD 处于分离状态的仓库也能添加', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.replyWith('repo.validate', 'result.repo.validate.detached');

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo' });

    expect(response.status).toBe(201);
    expect(response.body.project.currentBranch).toBeNull();
  });

  it('普通文件夹按真实路径保存，启动时重新检查仓库根目录', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    const dir = "/Users/me/周'报";
    let gitRoot: string | null = null;
    dispatcher.on('repo.validate', () => ({
      kind: 'result', name: 'repo.validate', ok: true, payload: { dir, gitRoot, currentBranch: null },
    }));
    const project = await createProject(server, dir);
    expect(project).toMatchObject({ path: dir, git: false });
    const issue = await createIssue(server, project.id);
    const start = () => startedBy(server, server.api.post(`/api/issues/${issue.id}/start`, {}));
    for (gitRoot of [null, '/Users/me']) {
      const response = await start();
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('project_not_git');
      expect(response.body.error.message).toContain('Mac mini');
      expect(response.body.error.message).toContain("git init '/Users/me/周'\\''报'");
      expect(server.runtime.db.select().from(sessions).all()).toHaveLength(0);
    }
    gitRoot = dir;
    expect((await start()).status).toBe(200);
    expect((await server.api.get('/api/projects')).body.projects[0].git).toBe(true);
  });

  it('拒绝家目录、系统目录、整盘和落在家目录仓库的子目录', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    dispatcher.on('repo.validate', ({ payload: { path: dir } }) => ({
      kind: 'result', name: 'repo.validate', ok: true,
      payload: { dir, gitRoot: dir.endsWith('/src') ? '/Users/me' : null, currentBranch: null },
    }));
    for (const path of ['/Users/me', '/', '/Users', '/Users/other', '/Volumes/X', '/Applications', '/Users/me/src']) {
      const response = await server.api.post('/api/projects', { path });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe('path_too_broad');
      expect(response.body.error.message).toContain(path.endsWith('/src') ? '仓库的根目录' : '~/Documents/周报');
    }
    expect((await server.api.get('/api/projects')).body.projects).toEqual([]);
  });

  it('按目录深度、位置和设备家目录判断范围', () => {
    const part = fc.constantFrom('Users', 'Volumes', 'tmp', 'abc', '周报');
    fc.assert(fc.property(fc.array(part, { maxLength: 7 }), fc.boolean(), (parts, home) => {
      const path = '/' + parts.join('/');
      expect(projectRules.broadPath(path, home ? path : null)).toBe(
        home || parts.length <= 1 || (parts.length === 2 && ['Users', 'Volumes'].includes(parts[0]!)),
      );
    }), { seed: 20261219 });
  });

  it('不是绝对路径时直接拒绝，不去问 Dispatcher', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();

    const response = await server.api.post('/api/projects', { path: 'Code/demo' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('invalid_request');
    expect(dispatcher.commandsNamed('repo.validate')).toEqual([]);
  });

  it('Dispatcher 不在线时添加失败', async () => {
    const server = await startTestServer();
    const dispatcher = await server.connectDispatcher();
    await dispatcher.close();

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo' });

    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('dispatcher_offline');
  });

  it('还没有任何 Dispatcher 连接过时添加失败', async () => {
    const server = await startTestServer();

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('no_device');
  });

  it('同一个仓库不能添加两次', async () => {
    const server = await startTestServer();
    await server.connectDispatcher();
    await createProject(server);

    const response = await server.api.post('/api/projects', { path: '/Users/me/Code/demo' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('project_exists');
  });

  it('项目不存在时得到 404', async () => {
    const server = await startTestServer();

    const response = await server.api.get('/api/projects/prj_missing');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('not_found');
  });

  it('指定 B 仅向 B 验证路径，保存 B 的绑定；相同根路径可分属 A/B，同设备重复拒绝', async () => {
    const server = await startTestServer();
    const a = await server.connectDispatcher({ hello: helloFor('dsp_a') });
    const b = await server.connectDispatcher({ hello: helloFor('dsp_b') });
    expect((await server.api.get('/api/devices')).body.devices.map((device: any) => device.id)).toEqual(['dsp_a', 'dsp_b']);
    b.on('repo.validate', () => ({
      kind: 'result', name: 'repo.validate', ok: true,
      payload: { dir: '/Users/me/Code/demo/src', gitRoot: '/Users/me/Code/demo', currentBranch: 'b-branch' },
    }));
    const selected = await server.api.post('/api/projects', { path: '/Users/me/Code/demo/src', name: ' B 的项目 ', deviceId: 'dsp_b' });
    expect(selected.status).toBe(201);
    expect(selected.body.project).toMatchObject({ deviceId: 'dsp_b', path: '/Users/me/Code/demo', name: ' B 的项目 ', currentBranch: 'b-branch' });
    expect(a.commandsNamed('repo.validate')).toEqual([]);
    expect(b.commandsNamed('repo.validate').map(command => command.payload)).toEqual([{ path: '/Users/me/Code/demo/src' }]);
    const other = await server.api.post('/api/projects', { path: '/Users/me/Code/demo', deviceId: 'dsp_a' });
    expect(other.status).toBe(201);
    expect(other.body.project.deviceId).toBe('dsp_a');
    const duplicate = await server.api.post('/api/projects', { path: '/Users/me/Code/demo/src', deviceId: 'dsp_b' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('project_exists');
    expect(a.commandsNamed('repo.validate')).toHaveLength(1);
    expect(b.commandsNamed('repo.validate')).toHaveLength(2);
    expect((await server.api.get('/api/projects')).body.projects.map((project: any) => project.deviceId)).toEqual(['dsp_b', 'dsp_a']);
  });

  it('B 已登记但离线时，不改发 A；缺少 ID 或未知 ID 都不发验证命令', async () => {
    const server = await startTestServer();
    const a = await server.connectDispatcher({ hello: helloFor('dsp_a') });
    const b = await server.connectDispatcher({ hello: helloFor('dsp_b') });
    await b.close();
    const offline = await server.api.post('/api/projects', { path: '/Users/me/Code/demo', deviceId: 'dsp_b' });
    expect(offline.status).toBe(503);
    expect(offline.body.error.code).toBe('dispatcher_offline');
    const ambiguous = await server.api.post('/api/projects', { path: '/Users/me/Code/demo' });
    expect(ambiguous.status).toBe(400);
    expect(ambiguous.body.error.code).toBe('device_required');
    const missing = await server.api.post('/api/projects', { path: '/Users/me/Code/demo', deviceId: 'missing' });
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('not_found');
    expect(a.commandsNamed('repo.validate')).toEqual([]);
    expect(b.commandsNamed('repo.validate')).toEqual([]);
    expect((await server.api.get('/api/projects')).body.projects).toEqual([]);
  });
});

// The project list counts each project's issues per category and says when it last had activity,
// for the home page and the project list (kb/plans/2026-10-27-nav-redesign/home-and-projects.md).
describe('项目列表的统计', () => {
  async function listed(server: Awaited<ReturnType<typeof startTestServer>>) {
    const projects: any[] = (await server.api.get('/api/projects')).body.projects;
    return new Map(projects.map((project) => [project.id, project]));
  }

  it('每个项目列出全部五个类别的 Issue 数，没有 Issue 的类别为 0，与按类别查到的 Issue 一致', async () => {
    const server = await startTestServer();
    await server.connectDispatcher();
    const demo = await createProject(server);
    const empty = await createProject(server, '/Users/me/Code/empty');
    const columns: any[] = (await server.api.get(`/api/projects/${demo.id}/categories`)).body.categories;
    const category = (type: string) => columns.find((c) => c.type === type)!;
    await createIssue(server, demo.id);
    await createIssue(server, demo.id);
    const todo = await createIssue(server, demo.id);
    await server.api.post(`/api/issues/${todo.id}/move`, { categoryId: category('todo').id });
    await startedBy(server, createIssue(server, demo.id, { start: true }));
    const review = await createIssue(server, demo.id);
    const done = await createIssue(server, demo.id);
    const cancelled = await createIssue(server, demo.id);
    const timestamp = server.clock.now().toISOString();
    server.runtime.db.transaction((tx) => {
      setRunStatus(tx, review.id, { status: 'pending_acceptance', errorText: null }, timestamp);
    });
    await server.api.post('/api/issues/' + done.id + '/accept');
    await server.api.post('/api/issues/' + cancelled.id + '/cancel');

    const projects = await listed(server);

    expect(projects.get(demo.id).categoryCounts).toEqual(
      columns.map(({ id, type, name, position }) => ({ categoryId: id, type, name, position, count: { backlog: 2, todo: 1, in_progress: 1, in_review: 1, to_merge: 0, done: 2 }[type as string] })),
    );
    const issues: any[] = (await server.api.get(`/api/projects/${demo.id}/issues`)).body.issues;
    for (const count of projects.get(demo.id).categoryCounts)
      expect(count.count).toBe(issues.filter((issue) => issue.board.categoryId === count.categoryId).length);
    expect(projects.get(empty.id).categoryCounts.map((c: any) => [c.type, c.count])).toEqual([
      ['backlog', 0], ['todo', 0], ['in_progress', 0], ['in_review', 0], ['to_merge', 0], ['done', 0],
    ]);
    // The rest of the project is as before.
    expect(projects.get(demo.id)).toMatchObject(demo);
  });

  it('最近动静取 Issue 的 revision 和会话的 updatedAt 里最晚的一个，Side Agent 的会话不算；还没有 Issue 时为 null', async () => {
    const server = await startTestServer();
    const { dispatcher, project, issue, sessionId } = await startSession(server);
    const empty = await createProject(server, '/Users/me/Code/empty');
    expect((await listed(server)).get(empty.id).lastActivityAt).toBeNull();

    server.clock.advance(60_000);
    dispatcher.emit('event.session.message.assistant', { sessionId, seq: 2 });
    await settle(dispatcher, sessionId, 2);
    const session = (await server.api.get(`/api/sessions/${sessionId}`)).body.session;
    expect(session.updatedAt > (await getIssue(server, issue.id)).revision).toBe(true);
    expect((await listed(server)).get(project.id).lastActivityAt).toBe(session.updatedAt);

    server.clock.advance(60_000);
    const draft = await createIssue(server, project.id);
    expect((await listed(server)).get(project.id).lastActivityAt).toBe(draft.revision);

    const row = server.runtime.db.select().from(sessions).all().find((s) => s.id === sessionId)!;
    const later = new Date(server.clock.now().getTime() + 60_000).toISOString();
    server.runtime.db.insert(sessions).values({
      id: 'ses_side', issueId: issue.id, deviceId: row.deviceId, role: 'side', cwd: row.cwd,
      prompt: 'Find the summary file of the session.', planMode: false, name: 'summary', source: 'summary',
      status: 'running', createdAt: later, updatedAt: later,
    }).run();
    expect((await listed(server)).get(project.id).lastActivityAt).toBe(draft.revision);
    expect((await listed(server)).get(empty.id).lastActivityAt).toBeNull();
  });

  it('最近新建取项目里 Issue 的 createdAt 最大值，Issue 被修改、会话有动静都不影响；还没有 Issue 时为 null', async () => {
    const server = await startTestServer();
    const { dispatcher, project, issue, sessionId } = await startSession(server);
    const empty = await createProject(server, '/Users/me/Code/empty');
    expect((await listed(server)).get(empty.id).lastIssueCreatedAt).toBeNull();
    expect((await listed(server)).get(project.id).lastIssueCreatedAt).toBe(issue.createdAt);

    server.clock.advance(60_000);
    const later = await createIssue(server, project.id);
    expect(later.createdAt > issue.createdAt).toBe(true);
    expect((await listed(server)).get(project.id).lastIssueCreatedAt).toBe(later.createdAt);

    server.clock.advance(60_000);
    expect((await server.api.patchCurrentIssue(`/api/issues/${later.id}`, { title: '改个标题' })).status).toBe(200);
    dispatcher.emit('event.session.message.assistant', { sessionId, seq: 2 });
    await settle(dispatcher, sessionId, 2);
    const listedNow = (await listed(server)).get(project.id);
    expect(listedNow.lastActivityAt > later.createdAt).toBe(true);
    expect(listedNow.lastIssueCreatedAt).toBe(later.createdAt);
    expect((await listed(server)).get(empty.id).lastIssueCreatedAt).toBeNull();
  });
});
