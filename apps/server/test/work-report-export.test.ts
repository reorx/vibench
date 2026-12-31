import { expect, it } from '@vibench/test-kit';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DATA_MARK } from '@vibench/work-report/template.ts';
import { cliCredential } from '../src/domain/agent-access.ts';
import { coordinatorProject, started } from './support/coordinator.ts';
import type { AddressInfo } from 'node:net';
import { ApiClient, createIssue, removeAfter, startTestServer } from './support/harness.ts';
import { startedBy } from './support/engine.ts';

const current = '/api/coordinators/current/work-report/export';

it('reads the report once per export and still reads it for a standalone commits request', async () => {
  const { server, host, project, user, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const report = coordinators.workReport(id)!;
  report.workers.push({ name: 'builder', agent: 'claude', role: null, open: [], spans: [] });
  let reads = 0;
  coordinators.workReport = () => {
    reads++;
    return report;
  };
  for (const suffix of ['/commits', '/export?html=0', '/export?html=0&internal=1']) {
    reads = 0;
    expect((await server.api.get('/api/coordinators/' + id + '/work-report' + suffix)).status).toBe(200);
    expect(reads).toBe(1);
  }
});

it('exports raw fields separately and never changes the labels or public export', async () => {
  const { server, host, project, user, coordinators } = await coordinatorProject();
  const id = await host.create(project.id, user);
  const path = '/api/coordinators/' + id + '/work-report';
  const url = path + '/export';
  const get = (query = '') => server.api.get(url + query);
  expect(await get()).toMatchObject({ status: 409, body: { error: { code: 'report_empty' } } });
  const report = coordinators.workReport(id)!;
  const at = report.createdAt;
  report.title = 'privateReport';
  report.workers.push({
    name: 'privateWorker',
    role: 'privateRole',
    agent: 'claude',
    open: [{ from: at, to: null }],
    spans: [],
  });
  report.tasks.push({ n: 1, title: 'privateTask', createdAt: at, moves: [], assigned: [] });
  report.artifacts.push({ n: 1, version: 1, title: 'privateArtifact', worker: 'privateWorker', at });
  coordinators.workReport = () => report;
  host.workReportCommits = async () => ({
    state: 'ready',
    elsewhere: 0,
    commits: [{ at, worker: 'privateWorker', title: 'privateCommit', tasks: [1], code: true }],
  });
  expect(await get()).toMatchObject({ status: 503, body: { error: { code: 'report_template_missing' } } });
  const file = join(removeAfter(mkdtempSync(join(tmpdir(), 'report-'))), 'template.html');
  writeFileSync(file, '<script>' + DATA_MARK + '</script>');
  server.runtime.config.workReportTemplate = file;
  for (const value of ['0', 'true', '', '1&internal=0', '1&internal=1'])
    expect((await get('?internal=' + value)).status).toBe(400);
  const db = server.runtime.db.$client;
  db.prepare(
    "INSERT INTO coordinator_report_labels (coordinator_id,subject,source,text,hidden,allowed,`check`,`by`,updated_at) VALUES (?, 'task:1','privateTask','draft',0,0,0,'user',?)",
  ).run(id, at);
  const labels = () => db.prepare('SELECT * FROM coordinator_report_labels').all();
  const before = labels();
  const first = (await get()).body;
  expect(first).toMatchObject({
    internal: false,
    title: '工作报告',
    titles: { unconfirmed: 1, released: 0 },
    summary: { commits: 1 },
  });
  expect(first.html).toContain('未公开的任务');
  expect(JSON.stringify(first)).not.toMatch(/private|draft/);
  const full = (await get('?internal=1')).body;
  expect(full).toMatchObject({ internal: true, titles: null, fileBase: 'privateReport（含内部标题）' });
  for (const marker of ['Report', 'Task', 'Worker', 'Role', 'Artifact', 'Commit'])
    expect(full.html).toContain('private' + marker);
  expect(full.html).toContain(at);
  expect(labels()).toEqual(before);
  expect((await get()).body).toEqual(first);
  db.prepare('UPDATE coordinator_report_labels SET confirmed_text=text,confirmed_at=?').run(at);
  expect((await get()).body.html).toContain('draft');
  host.workReportCommits = async () => ({ state: 'unavailable', reason: 'offline' });
  expect((await get('?html=0')).body).toMatchObject({
    html: null,
    commits: { reason: 'offline' },
    summary: { commits: null },
  });
});

it('limits sessions to the current Worker coordinator and lets all client permissions read exports', async () => {
  const { server, host, project, user, coordinators, dispatcher } = await coordinatorProject(
    await startTestServer({ deviceBind: '127.0.0.1', devicePort: 0, publicUrl: 'http://mini.tailnet.test:4631' }),
  );
  const id = await host.create(project.id, user);
  const path = '/api/coordinators/' + id;
  await server.api.post(path + '/messages', { text: 'start' });
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
      name: 'builder',
      message: 'begin',
    }).ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  host.workReportCommits = async () => ({ state: 'none' });
  function session(id: string) {
    const api = server.anonymous();
    api.extraHeaders['X-Vibench-Session'] = id;
    api.extraHeaders.Authorization = 'Bearer ' + cliCredential(server.runtime.config.agentKey, id);
    return api;
  }
  expect((await session(worker).get(current + '?html=0')).status).toBe(200);
  const { port } = server.runtime.deviceServer!.address() as AddressInfo;
  const remote = new ApiClient('http://127.0.0.1:' + port, session(worker).extraHeaders);
  expect((await remote.get(current + '?html=0')).status).toBe(200);
  expect((await remote.get('/api/coordinators')).status).toBe(404);
  expect((await session(worker).get(current.replace('current', id))).status).toBe(403);
  expect((await session(worker).get(current.replace('current', 'other'))).status).toBe(403);
  expect((await session(router).get(current)).status).toBe(403);
  const denied = async (api: ApiClient, base = path + '/work-report') => {
    const label = { subject: 'coordinator', text: 'test' };
    expect((await api.put(base + '/confirmed', { labels: [label] })).status).toBe(403);
    expect((await api.delete(base + '/confirmed')).status).toBe(403);
    expect((await api.put(base + '/labels', { labels: [{ ...label, allowed: false, hidden: false }] })).status).toBe(
      403,
    );
    expect((await api.post(base + '/rewrite', {})).status).toBe(403);
  };
  await denied(session(worker), '/api/coordinators/current/work-report');
  await denied(session(worker));
  await denied(session(router));
  const issue = await startedBy(
    server,
    createIssue(server, project.id, {
      start: true,
      agent: 'claude',
      model: 'claude-sonnet-5-5',
      effort: 'high',
    }),
    dispatcher,
  );
  await denied(session(issue.run.session.id));
  for (const permission of ['read', 'write', 'start']) {
    const cli = server.anonymous();
    const { userCode, deviceCode } = (await cli.post('/api/cli/authorizations', { name: 'Bench' })).body;
    await server.api.post('/api/cli/authorizations/' + userCode + '/approve', { permission });
    cli.extraHeaders.Authorization =
      'Bearer ' + (await cli.post('/api/cli/authorizations/token', { deviceCode })).body.token;
    expect((await cli.get('/api/coordinators')).status).toBe(200);
    expect((await cli.get(path + '/work-report/export?html=0')).status).toBe(200);
    await denied(cli);
  }
});
