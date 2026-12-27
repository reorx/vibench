import { ROUTER_AGENTS } from '@vibench/coordinator';
import { asCommands } from '@vibench/sessions';
import { claude } from '@vibench/sessions/testing';
import { expect, it } from '@vibench/test-kit';
import { eq } from 'drizzle-orm';
import { attachmentUploads, coordinatorFiles, coordinatorIssues, issues, projects } from '../src/db/schema.ts';
import { stageUpload } from '../src/domain/issues/attachments.ts';
import { claudeModels, coordinatorProject, started } from './support/coordinator.ts';
import { createIssue, createProject, startTestServer } from './support/harness.ts';
import { changeState, history } from './support/issue-state.ts';

it('publishes one public Deck change for each old empty create, message, upgrade end and reopen', async () => {
  const { server, host, project, user, dispatcher, coordinators } = await coordinatorProject();
  const changes: unknown[] = [];
  server.runtime.bus.subscribe((e) => {
    if (e.type === 'deck.changed') changes.push(e);
  });
  const id = await host.create(project.id, user);
  expect(coordinators.thread(id)).toEqual([]);
  expect(dispatcher.commandsNamed('session.start')).toEqual([]);
  const event = { type: 'deck.changed', projectId: project.id, coordinatorId: id };
  expect(changes).toEqual([event]);
  host.say(id, { text: 'go' }, user);
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  host.endUpgraded((s) => s === router);
  host.lifecycle(id, 'reopen', user);
  host.lifecycle(id, 'end', user);
  const lifecycle = { ...event, issueIds: [] };
  expect(changes).toEqual([event, event, lifecycle, lifecycle, lifecycle]);
});

const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null } as const;
const codex = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' } as const;

it('applies the API provider to the Router alone', async () => {
  const { server, host, project, user, dispatcher, coordinators } = await coordinatorProject(
    await startTestServer({ claudeApiLoopback: true }),
  );
  const input = { projectId: project.id, text: 'go', issueIds: [], provider: 'api' } as const;
  const start = () => host.startDeck({ ...input, issueIds: [], routerModel: sonnet }, user);
  await expect(start()).rejects.toMatchObject({ code: 'claude_api_key_missing' });
  await server.api.put('/api/claude-api-credentials', { apiKey: 'synthetic-key' });
  dispatcher.on('agent.inspect', ({ name, payload }) => ({
    kind: 'result',
    name,
    ok: true,
    payload: {
      agent: payload.agent,
      installed: true,
      authenticated: payload.claudeAuth?.mode === 'api_key',
      models: claudeModels,
    },
  }));
  expect(coordinators.list()).toEqual([]);
  const { coordinator } = await start();
  expect(coordinator.meta.defaults).toMatchObject({ router: { ...sonnet, provider: 'api' }, default: sonnet });
  expect((await dispatcher.waitForCommand('session.start')).payload.claudeAuth?.mode).toBe('api_key');
});

it('validates role overrides and starts in the chosen directory with only explicit model keys', async () => {
  const { host, project, user, dispatcher, coordinators } = await coordinatorProject();
  const input = { projectId: project.id, text: '@nobody  #1\n ', issueIds: [] };
  const enabled = ROUTER_AGENTS as (typeof ROUTER_AGENTS)[number][];
  const saved = enabled.splice(0, enabled.length, 'claude');
  try {
    await expect(host.startDeck({ ...input, routerModel: codex }, user)).rejects.toMatchObject({
      code: 'invalid_request',
    });
  } finally {
    enabled.splice(0, enabled.length, ...saved);
  }
  await expect(host.startDeck({ ...input, routerModel: { ...sonnet, effort: 'max' } }, user)).rejects.toMatchObject({
    code: 'coordinator_model_unavailable',
  });
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    modifiedAt: new Date().toISOString(),
    bytes: new TextEncoder().encode(
      'worker: {models: [sol:high]}\nroles: [{name: advisor, description: ordinary, models: [sonnet]}, {name: execute, description: build, models: [sol:high]}]',
    ),
  });
  expect(coordinators.list()).toEqual([]);
  const router = { ...sonnet, effort: 'high' };
  const { coordinator, firstSeq } = await host.startDeck(
    {
      ...input,
      routerModel: router,
      routerMode: 'in-project',
      features: { notify_router: false },
    },
    user,
  );
  const id = coordinator.summary.id;
  expect(coordinator.meta.defaults).toEqual({ router, default: codex, advisor: sonnet, execute: codex });
  expect(coordinator.meta.features.notify_router).toBe(false);
  expect(coordinators.entry(id, firstSeq)).toMatchObject({ to: 'router', content: { text: input.text } });
  expect((await dispatcher.waitForCommand('session.start')).payload).toMatchObject({ cwd: project.path });
  expect(host.entry(id, firstSeq).entry.deckStart).toBeUndefined();
});

it('rejects a moved directory but accepts an unchanged directory without git', async () => {
  const { server, host, project, user, dispatcher } = await coordinatorProject();
  let dir = '/different/path';
  dispatcher.on('repo.validate', () => ({
    kind: 'result',
    name: 'repo.validate',
    ok: true,
    payload: { dir, gitRoot: null, currentBranch: null },
  }));
  const start = () => host.startDeck({ projectId: project.id, text: 'go', issueIds: [] }, user);
  await expect(start()).rejects.toMatchObject({ code: 'project_changed' });
  dir = project.path;
  await start();
  expect(server.runtime.db.select().from(projects).where(eq(projects.id, project.id)).get()).toMatchObject({
    git: false,
    gitCheckedAt: expect.any(String),
  });
});

it('checks the repository again and rejects a project changed while awaiting inspection', async () => {
  const { host, user, project, server, dispatcher, coordinators } = await coordinatorProject();
  const input = { projectId: project.id, issueIds: [], text: 'go' };
  const before = dispatcher.commandsNamed('repo.validate').length;
  const release = dispatcher.hold('agent.inspect');
  const result = host.startDeck(input, user);
  await dispatcher.waitForCommand('agent.inspect');
  server.runtime.db.update(projects).set({ path: '/elsewhere' }).where(eq(projects.id, project.id)).run();
  release();
  await expect(result).rejects.toMatchObject({ code: 'project_changed' });
  expect(dispatcher.commandsNamed('repo.validate')[before]?.payload.path).toBe(project.path);
  dispatcher.timeOut('repo.validate');
  await expect(host.startDeck(input, user)).rejects.toMatchObject({ code: 'command_timeout' });
  expect(coordinators.list()).toEqual([]);
});

it('persists only the ordered prefix and original text, with the same offsets in preview and full reads', async () => {
  const { project, user, server, host, dispatcher, coordinators } = await coordinatorProject();
  const db = server.runtime.db;
  const a = await createIssue(server, project.id, { title: 'first' });
  const b = await createIssue(server, project.id, { title: 'second' });
  const other = await createIssue(server, (await createProject(server, '/projects/other')).id);
  const text = ' \nWork on #12.\n\n🧪  \r\n';
  for (const issueIds of [[a.id, a.id], [other.id], ['missing'], []])
    await expect(host.startDeck({ projectId: project.id, issueIds, text: ' \n' }, user)).rejects.toMatchObject({
      code: 'invalid_request',
    });
  expect(coordinators.list()).toEqual([]);
  const issueIds = [b.id, a.id];
  const { coordinator, firstSeq } = await host.startDeck({ projectId: project.id, text, issueIds }, user);
  const id = coordinator.summary.id;
  expect(coordinator.summary.title).toBeNull();
  expect(coordinator.meta.features.notify_router).toBe(false);
  const prefix = 'Work on #2, #1.';
  const full = prefix + '\n\n' + text;
  const start = { firstSeq, prefixEnd: prefix.length, userTextStart: prefix.length + 2 };
  expect(db.select().from(coordinatorIssues).orderBy(coordinatorIssues.position).all()).toMatchObject(
    issueIds.map((issueId, position) => ({ ...start, issueId, position, coordinatorId: id })),
  );
  const first = {
    seq: firstSeq,
    kind: 'user.message',
    content: { text: full },
    deckStart: {
      ...start,
      issues: [
        { id: b.id, number: 2, title: 'second' },
        { id: a.id, number: 1, title: 'first' },
      ],
    },
  };
  const session = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, session);
  expect((await dispatcher.waitForCommand('session.send')).payload.text).toContain(full);
  const next = coordinators.say(id, full);
  expect(host.thread(id, { before: next, limit: 1 }).entries).toMatchObject([first]);
  expect(host.entry(id, firstSeq).entry).toMatchObject(first);
  expect(host.entry(id, next).entry.deckStart).toBeUndefined();
});

it('re-reads a single title and keeps the closed, planned Issue unchanged across repeated starts and upgrade', async () => {
  const { server, user, project, host, dispatcher, coordinators } = await coordinatorProject();
  const db = server.runtime.db;
  const a = await createIssue(server, project.id);
  const input = { projectId: project.id, issueIds: [a.id], text: '' };
  const release = dispatcher.hold('agent.inspect');
  const result = host.startDeck(input, user);
  await dispatcher.waitForCommand('agent.inspect');
  db.update(issues)
    .set({ title: ' X\n' + '😀'.repeat(90), planned: true })
    .where(eq(issues.id, a.id))
    .run();
  changeState(server, a.id, 'done');
  const snapshot = () => db.select().from(issues).get();
  const previous = snapshot();
  release();
  const { coordinator, firstSeq } = await result;
  const id = coordinator.summary.id;
  const title = 'X ' + '😀'.repeat(78);
  expect(coordinators.get(id)).toMatchObject({ title, titleSetBy: 'user' });
  expect(coordinators.entry(id, firstSeq)?.content.text).toBe('Work on #1.');
  expect(db.select().from(coordinatorIssues).get()).toMatchObject({ prefixEnd: 11, userTextStart: 11 });
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  const other = await host.startDeck(input, user);
  expect(other.coordinator.summary.id).not.toBe(id);
  coordinators.rename(id, 'renamed');
  host.endUpgraded((s) => s === router);
  expect(coordinators.thread(id).at(-1)?.content).toMatchObject({
    event: 'coordinator_ended',
    cause: 'system_upgrade',
  });
  expect(() => host.lifecycle(id, 'end', user)).toThrow();
  host.lifecycle(id, 'reopen', user);
  expect(() => host.lifecycle(id, 'reopen', user)).toThrow();
  host.lifecycle(id, 'end', user);
  const events = history(server, a.id).own.filter((row) => row.kind.startsWith('coordinator_'));
  expect(events.map((row) => row.data)).toEqual([
    { coordinatorId: id, title, reopened: false },
    { coordinatorId: other.coordinator.summary.id, title, reopened: false },
    { coordinatorId: id, title: 'renamed' },
    { coordinatorId: id, title: 'renamed', reopened: true },
    { coordinatorId: id, title: 'renamed' },
  ]);
  expect(snapshot()).toEqual(previous);
  expect(db.select().from(coordinatorIssues).all()).toHaveLength(2);
  expect(coordinators.thread(id).filter((e) => e.kind === 'user.message')).toHaveLength(1);
});

it('publishes a legacy rename and never replays a completed first batch after reopening', async () => {
  const { server, host, user, coordinatorId, dispatcher, coordinators, project } = await setupCompleted();
  const before = coordinators.recentBatches(coordinatorId, 2);
  expect(before).toMatchObject([{ batch: { state: 'done' } }]);
  const changes: unknown[] = [];
  server.runtime.bus.subscribe((e) => {
    if (e.type === 'deck.changed') changes.push(e);
  });
  host.update(coordinatorId, { title: 'renamed' }, user);
  host.lifecycle(coordinatorId, 'end', user);
  host.lifecycle(coordinatorId, 'reopen', user);
  expect(coordinators.recentBatches(coordinatorId, 2)).toEqual(before);
  expect(coordinators.thread(coordinatorId).filter((e) => e.kind === 'user.message')).toHaveLength(1);
  expect(server.runtime.db.select().from(coordinatorIssues).all()).toHaveLength(1);
  expect(dispatcher.commandsNamed('session.send')).toHaveLength(1);
  expect(changes).toHaveLength(3);
  expect(changes[0]).toEqual({ type: 'deck.changed', projectId: project.id, coordinatorId });
});

async function setupCompleted() {
  const env = await coordinatorProject();
  const { server, host, user, project, dispatcher } = env;
  const { id } = await createIssue(server, project.id);
  const { coordinator } = await host.startDeck({ projectId: project.id, issueIds: [id], text: '' }, user);
  const { sessionId } = (await dispatcher.waitForCommand('session.start')).payload;
  await started(dispatcher, sessionId);
  const { inputId } = (await dispatcher.waitForCommand('session.send')).payload;
  for (const event of claude.turn({ inputs: [inputId!], reply: 'Done' })) {
    const fixture = event.name === 'session.message' ? 'event.session.message.assistant' : `event.${event.name}`;
    const sent = dispatcher.emit(fixture, { sessionId, name: event.name, payload: event.payload } as never);
    await dispatcher.waitForAck(sessionId, sent.seq);
  }
  return { ...env, coordinatorId: coordinator.summary.id };
}

async function observed() {
  const pending = new Set<() => void>();
  const server = await startTestServer({}, undefined, {
    coordinatorPushSchedule: (callback) => {
      pending.add(callback);
      return () => {
        pending.delete(callback);
      };
    },
  });
  const env = await coordinatorProject(server);
  const { project, user, dispatcher } = env;
  const db = server.runtime.db;
  const issueIds = [(await createIssue(server, project.id)).id, (await createIssue(server, project.id)).id];
  const upload = stageUpload(
    db,
    { ownerId: user, name: 'sample.txt', bytes: Buffer.from('bytes'), width: null, height: null },
    server.clock.now(),
  );
  const input = { projectId: project.id, issueIds, text: '', attachments: [upload.id] };
  const pushes: string[] = [];
  server.runtime.bus.subscribe((e) => {
    if (/^(issue\.|coordinator\.|deck\.)/.test(e.type)) pushes.push(e.type);
  });
  const flush = async () => {
    await Promise.resolve();
    for (const callback of [...pending]) {
      pending.delete(callback);
      callback();
    }
  };
  const snapshot = () => ({
    coordinators: env.coordinators.list(),
    files: db.select().from(coordinatorFiles).all(),
    delivered: [...dispatcher.attachments.keys()],
    uploads: db.select().from(attachmentUploads).all(),
    links: db.select().from(coordinatorIssues).all(),
    commands: db.select().from(asCommands).all(),
    activities: issueIds.map((id) => history(server, id)),
    calls: dispatcher.commands.map((c) => c.name).filter((n) => /^(sessions?\.|attachment\.)/.test(n)),
  });
  return { ...env, input, pushes, db, snapshot, flush };
}

it('rolls back after create, upload binding and say without a file delivery, kick or push', async () => {
  const { db, host, input, user, snapshot, flush, pushes, coordinators } = await observed();
  const before = snapshot();
  const changes: string[] = [];
  coordinators.onChange((id) => changes.push(id));
  for (const operation of [
    'DELETE ON attachment_uploads',
    'INSERT ON coordinator_files',
    'INSERT ON crd_entries',
    'INSERT ON coordinator_issues',
    'INSERT ON issue_activities',
  ]) {
    db.$client.exec('CREATE TRIGGER fail_start BEFORE ' + operation + " BEGIN SELECT RAISE(ABORT, 'injected'); END");
    await expect(host.startDeck(input, user)).rejects.toThrow(/injected|Failed query/);
    db.$client.exec('DROP TRIGGER fail_start');
    await flush();
    expect(snapshot()).toEqual(before);
    expect(changes).toEqual([]);
    expect(pushes).toEqual([]);
  }
  db.update(attachmentUploads).set({ ownerId: 'usr_else' }).run();
  await expect(host.startDeck(input, user)).rejects.toMatchObject({ code: 'attachments_invalid' });
  expect(snapshot().coordinators).toHaveLength(0);
  expect(snapshot().uploads).toHaveLength(1);
});

it('holds attachment-only starts until delivery and never consumes the upload twice', async () => {
  const { dispatcher, host, input, user, coordinators } = await observed();
  input.issueIds = [];
  const release = dispatcher.hold('attachment.stat');
  const { coordinator, firstSeq } = await host.startDeck(input, user);
  await dispatcher.waitForCommand('attachment.stat');
  const id = coordinator.summary.id;
  expect(coordinators.entry(id, firstSeq)?.held).toBe('attachments');
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(0);
  release();
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  expect((await dispatcher.waitForCommand('session.send')).payload.text).toContain('/sample.txt]');
  await expect(host.startDeck(input, user)).rejects.toMatchObject({ code: 'attachments_invalid' });
  expect(coordinators.list()).toHaveLength(1);
});

it('rolls back the second linked activity including proxy stops, retries and broadcasts', async () => {
  const { host, input, user, dispatcher, coordinators, db, snapshot, flush, pushes } = await observed();
  const { coordinator } = await host.startDeck(input, user);
  const id = coordinator.summary.id;
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  for (const action of ['end', 'reopen'] as const) {
    await flush();
    pushes.length = 0;
    const before = snapshot();
    const thread = coordinators.thread(id);
    db.$client.exec(
      "CREATE TRIGGER fail_lifecycle BEFORE INSERT ON issue_activities WHEN NEW.issueId = '" +
        input.issueIds[1] +
        "' BEGIN SELECT RAISE(ABORT, 'injected'); END",
    );
    expect(() => host.lifecycle(id, action, user)).toThrow();
    db.$client.exec('DROP TRIGGER fail_lifecycle');
    await flush();
    expect(snapshot()).toEqual(before);
    expect(coordinators.thread(id)).toEqual(thread);
    expect(pushes).toEqual([]);
    host.lifecycle(id, action, user);
    await flush();
    expect(pushes.filter((t) => t === 'issue.activity.updated')).toHaveLength(2);
    expect(pushes.filter((t) => t === 'deck.changed')).toHaveLength(1);
    if (action === 'end') await dispatcher.waitForCommand('session.stop');
  }
  expect(coordinators.recentBatches(id, 2)).toHaveLength(1);
  expect(coordinators.batch(id, 1)?.attempts).toHaveLength(2);
  expect(coordinators.batch(id, 1)?.batch.autoRetries).toBe(0);
  expect(coordinators.thread(id).filter((e) => e.kind === 'user.message')).toHaveLength(1);
});
