import { updateDeckIssue } from '../src/domain/deck/issue-writes.ts';
import { runOf } from '../src/domain/issue-sessions/runs.ts';
import { crdWorkerSessions } from '@vibench/coordinator';
import { DEFAULTS, type SessionEvent } from '@vibench/sessions';
import { loadFixture } from './support/fixtures.ts';
import { agentComments } from '../src/domain/issue-views/agent-api.ts';
import { commentsOf } from '../src/domain/issues/comments.ts';
import { attachmentUploads, coordinatorIssues, issueActivities, issueChoices, issueRuns } from '../src/db/schema.ts';
import { createHash } from 'node:crypto';
import { expect, it } from '@vibench/test-kit';
import { eq, isNull, like, sql } from 'drizzle-orm';
import { files, issueItemVersions as versions, issues, sessions } from '../src/db/schema.ts';
import { coordinatorProject, deviceId, started, hello } from './support/coordinator.ts';
import { createIssue, createProject, waitFor } from './support/harness.ts';
import { seedMaterials } from './support/materials.ts';

async function setup() {
  const { server, dispatcher, project, host, user, coordinators } = await coordinatorProject();
  dispatcher.files.set(project.path + '/.agents/coordinator.yaml', {
    modifiedAt: new Date().toISOString(),
    bytes: new TextEncoder().encode(
      'roles: [{name: advisor, description: Advice, read_only: true, full_context: true}]',
    ),
  });
  const db = server.runtime.db;
  async function open(projectId: string) {
    const id = await host.create(projectId, user);
    const index = dispatcher.commandsNamed('session.start').length;
    coordinators.say(id, 'go');
    const { payload } = await dispatcher.waitForCommand('session.start', index);
    await started(dispatcher, payload.sessionId);
    return { coordinatorId: id, sessionId: payload.sessionId, prompt: payload.systemPrompt! };
  }
  const target = await createIssue(server, project.id, {
    title: 'A-title',
    description: '  A-body\n',
    extraRequirements: 'A-extra',
  });
  const router = await open(project.id);
  const timestamp = server.clock.now().toISOString();
  db.insert(sessions)
    .values({
      id: 'ses_materials',
      issueId: target.id,
      deviceId,
      role: 'coding',
      source: 'start',
      status: 'ended',
      cwd: project.path,
      prompt: 'private conversation',
      planMode: false,
      name: 'designer',
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    .run();
  const write = seedMaterials(server, target.id, 'ses_materials');
  const plans = () => db.select().from(versions).where(isNull(versions.fileId)).orderBy(versions.version).all();
  const at = plans()[0]!.createdAt;
  db.update(versions)
    .set({
      annotations: [{ id: 'ann', quote: 'v1', comment: 'A-note', start: 2, end: 4, createdAt: at, updatedAt: at }],
    })
    .where(eq(versions.id, plans()[0]!.id))
    .run();
  db.update(files).set({ mime: 'image/png' }).where(like(files.name, '%.png')).run();
  const issue = target.number;
  const call = (tool: string, args: Record<string, unknown>, caller = router) =>
    coordinators.callToolAsync(caller, tool, args);
  const read = (path: string, caller = router) => call('read_issue_file', { issue, path }, caller);
  const thread = () => coordinators.thread(router.coordinatorId);
  const commands = () =>
    dispatcher.commands.filter(
      (c) =>
        c.name.startsWith('attachment.') ||
        (c.name === 'fs.stat' && !c.payload.path.endsWith('/.agents/coordinator.yaml')),
    );
  async function guide() {
    const index = dispatcher.commandsNamed('session.start').length;
    expect(
      await call('open_worker', {
        name: 'guide',
        role: 'advisor',
        agent: 'claude',
        model: 'claude-sonnet-5-5',
        message: 'go',
      }),
    ).toMatchObject({ ok: true });
    const { payload } = await dispatcher.waitForCommand('session.start', index);
    await started(dispatcher, payload.sessionId);
    return { ...router, sessionId: payload.sessionId };
  }
  const pushed: string[] = [];
  server.runtime.bus.subscribe((e) => {
    if (e.type.startsWith('issue.') || (e.type === 'deck.changed' && e.issueIds?.length)) pushed.push(e.type);
  });
  const counts = () => [
    db.select().from(issues).all().length,
    db.select().from(issueActivities).all().length,
    db.select().from(attachmentUploads).all().length,
    pushed.length,
  ];
  return {
    guide,
    counts,
    coordinators,
    user,
    pushed,
    server,
    project,
    dispatcher,
    db,
    write,
    target,
    issue,
    plans,
    open,
    router,
    call,
    read,
    thread,
    commands,
  };
}

it('Router receives project context, attributes, chronological comments, paths and status filtering without storing results', async () => {
  const { server, db, target, router, project, issue, call, read, thread, commands } = await setup();
  for (const part of [project.name, project.path, hello.dispatcher.name, '#N', 'Vibench'])
    expect(router.prompt).toContain(part);
  for (const text of ['  first\nline  ', 'second']) {
    expect((await server.api.post(`/api/issues/${target.id}/comments`, { text })).status).toBe(201);
  }
  const row = runOf(db, target.id);
  expect(await call('list_issues', { status: [row.status] })).toMatchObject({
    ok: false,
    reason: expect.stringContaining('Call list_issues without a filter'),
  });
  const list = await call('list_issues', { status: ['open', 'done'] });
  expect(list).toMatchObject({ ok: true, text: expect.stringContaining(`#${issue} A-title [open]`) });
  expect(JSON.stringify(list)).toContain(row.updatedAt);
  expect(JSON.stringify(await call('list_issues', { status: ['done'] }))).not.toContain('A-title');
  const result = await call('read_issue', { issue });
  if (!result.ok) throw Error(result.reason);
  for (const part of [
    'A-title [open]',
    '  A-body\n',
    'A-extra',
    'main',
    '  first\nline  ',
    'second',
    'attachments/mobile-reference.png',
    'plan/v1',
    'plan/v2',
    'artifacts/1/layout-a.html',
    'artifacts/2/layout-a.html',
    'legacy-artifacts/v1/old-shot.png',
    'verifications/1/verification-plan',
    'verifications/1/evidence/step-1.png',
    'reviews/1/report',
    'reviews/1/evidence/diff.txt',
  ]) {
    expect(result.text).toContain(part);
  }
  expect(result.text).not.toContain('private conversation');
  expect(result.text.indexOf('  first')).toBeLessThan(result.text.indexOf('second'));
  expect(await read('verifications/1/verification-plan')).toEqual({ ok: true, text: 'verification-list.md' });
  expect(await read('reviews/1/report')).toEqual({ ok: true, text: 'review-report.md' });
  expect(await read('plan/../plan/v1')).toMatchObject({ ok: false, reason: expect.stringContaining('read_issue') });
  expect(commands()).toEqual([]);
  const entry = thread().find((e) => e.content.tool === 'read_issue')!;
  expect(entry.links).toEqual(['#' + issue]);
  expect(entry.content).toEqual({ tool: 'read_issue', args: { issue }, returned: entry.links });
  expect(JSON.stringify(thread())).not.toMatch(/A-body|A-title|first\\nline|review-report.md/);
});

it('scopes identical numbers and refuses absent numbers identically before delivery', async () => {
  const { server, open, call, issue, dispatcher } = await setup();
  const other = await createProject(server, '/Users/me/Code/other');
  const b = await open(other.id);
  await createIssue(server, other.id, { title: 'B-only' });
  await createIssue(server, other.id);
  expect(JSON.stringify(await call('read_issue', { issue }, b))).toContain('B-only');
  expect(JSON.stringify(await call('read_issue', { issue }))).not.toContain('B-only');
  expect(JSON.stringify(await call('list_issues', {}))).not.toContain('B-only');
  const before = dispatcher.commands.length;
  for (const name of ['read_issue', 'read_issue_file']) {
    for (const n of [issue + 1, issue + 2]) {
      const args = name === 'read_issue' ? { issue: n } : { issue: n, path: 'attachments/mobile-reference.png' };
      expect(await call(name, args)).toEqual({
        ok: false,
        reason: `This project has no Issue #${n}. Use list_issues to see its Issues.`,
      });
    }
  }
  expect(dispatcher.commands).toHaveLength(before);
});

it('advisor reads annotated plan, Codex reads exact HTML versions, one evidence file costs one delivery, no Worker audit', async () => {
  const { dispatcher, call, read, thread, router, commands, project } = await setup();
  async function worker(name: string, options: object) {
    const index = dispatcher.commandsNamed('session.start').length;
    expect(await call('open_worker', { name, message: 'read', ...options })).toMatchObject({ ok: true });
    const { payload } = await dispatcher.waitForCommand('session.start', index);
    expect(payload.systemAppend).toContain(project.path);
    await started(dispatcher, payload.sessionId);
    return { ...router, sessionId: payload.sessionId };
  }
  const guide = await worker('guide', { role: 'advisor', agent: 'claude', model: 'claude-sonnet-5-5' });
  const coder = await worker('coder', { agent: 'codex', model: 'gpt-6.1-sol' });
  const before = thread().length;
  const plan = await read('plan/v1', guide);
  if (!plan.ok) throw Error(plan.reason);
  for (const part of ['# v1\n', 'revised', 'A-note']) expect(plan.text).toContain(part);
  expect(commands()).toEqual([]);
  for (const n of [2, 1]) {
    const result = await read(`artifacts/${n}/layout-a.html`, coder);
    if (!result.ok) throw Error(result.reason);
    const file = [...dispatcher.attachments].find(([path]) => result.text.includes(path));
    expect(file?.[1].bytes.toString()).toBe('layout-a.html v' + n);
  }
  expect(thread()).toHaveLength(before);
  const offset = commands().length;
  expect((await read('verifications/1/evidence/step-1.png')).ok).toBe(true);
  expect(
    commands()
      .slice(offset)
      .map((c) => c.name),
  ).toEqual(['attachment.stat', 'attachment.write']);
  expect(dispatcher.commandsNamed('attachment.stat').map((c) => c.payload.name)).toEqual([
    'layout-a.html',
    'layout-a.html',
    'step-1.png',
  ]);
  expect(thread().at(-1)!.links).toEqual(['#1']);
});

it('two concurrent large UTF-8 plans use distinct version snapshots and exact bytes', async () => {
  const { db, plans, read, dispatcher } = await setup();
  const inputs = plans().map((p) => ({ ...p, content: '界'.repeat(21845) + ':' + p.version }));
  for (const p of inputs) db.update(versions).set({ content: p.content }).where(eq(versions.id, p.id)).run();
  const results = await Promise.all(inputs.map((p) => read('plan/v' + p.version)));
  for (const [i, p] of inputs.entries()) {
    const result = results[i]!;
    if (!result.ok) throw Error(result.reason);
    const file = [...dispatcher.attachments].find(([path]) => result.text.includes(path));
    expect(file?.[0].split('/').at(-1)).toContain(p.id);
    expect(file?.[1].bytes.toString()).toBe(p.content);
  }
});

const limit = 16 * 1024;

it('delivers a plan below the old limit, keeping its annotations visible', async () => {
  const { db, plans, read, dispatcher } = await setup();
  const content = 'a'.repeat(62104);
  db.update(versions).set({ content }).where(eq(versions.id, plans()[0]!.id)).run();
  const result = await read('plan/v1');
  if (!result.ok) throw Error(result.reason);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
  expect(result.text).toContain('A-note');
  expect([...dispatcher.attachments].find(([path]) => result.text.includes(path))?.[1].bytes.toString()).toBe(content);
});

it('moves oversized plan feedback into the same snapshot as the body', async () => {
  const { db, plans, read, dispatcher } = await setup();
  const comment = '字'.repeat(6000);
  db.update(versions).set({ comment }).where(eq(versions.id, plans()[0]!.id)).run();
  const result = await read('plan/v1');
  if (!result.ok) throw Error(result.reason);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
  const file = [...dispatcher.attachments].find(([path]) => result.text.includes(path));
  for (const part of ['# v1', 'A-note', comment]) expect(file?.[1].bytes.toString()).toContain(part);
});

it('keeps the latest complete comments and links a stable full snapshot in chronological order', async () => {
  const { server, target, dispatcher, call, issue } = await setup();
  const texts = Array.from({ length: 10 }, (_, n) => '  note-' + n + '\n' + '界'.repeat(2000) + '  ');
  for (const text of texts)
    expect((await server.api.post(`/api/issues/${target.id}/comments`, { text })).status).toBe(201);
  const result = await call('read_issue', { issue });
  if (!result.ok) throw Error(result.reason);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
  for (const part of ['A-body', 'plan/v2', '10', 'Worker', texts[8]!, texts[9]!]) expect(result.text).toContain(part);
  expect(result.text).not.toContain('note-7');
  const file = [...dispatcher.attachments].find(([path]) => result.text.includes(path))!;
  const snapshot = file[1].bytes.toString();
  let offset = -1;
  for (const text of texts) {
    expect(snapshot.indexOf(text)).toBeGreaterThan(offset);
    offset = snapshot.indexOf(text);
  }
  await server.api.post(`/api/issues/${target.id}/comments`, { text: 'later' });
  const next = await call('read_issue', { issue });
  if (!next.ok) throw Error(next.reason);
  expect(next.text).toContain('later');
  expect(next.text).not.toContain(file[0]);
  expect(dispatcher.attachments.get(file[0])?.bytes.toString()).toBe(snapshot);
});

it('delivers the full Issue if even its description alone exceeds the limit', async () => {
  const { db, target, issue, dispatcher, call } = await setup();
  const description = '字'.repeat(6000);
  db.update(issues).set({ description }).where(eq(issues.id, target.id)).run();
  const result = await call('read_issue', { issue });
  if (!result.ok) throw Error(result.reason);
  expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
  const file = [...dispatcher.attachments].find(([path]) => result.text.includes(path));
  for (const part of [description, 'plan/v2', 'A-title [open]']) expect(file?.[1].bytes.toString()).toContain(part);
});

it('offline reads count plan status and annotations at the UTF-8 boundary', async () => {
  const { db, plans, read, dispatcher, server } = await setup();
  const p = plans()[0]!;
  const initial = await read('plan/v1');
  if (!initial.ok) throw Error(initial.reason);
  const remaining = limit - Buffer.byteLength(initial.text);
  const content = p.content + '界'.repeat(Math.floor(remaining / 3)) + '.'.repeat(remaining % 3);
  db.update(versions).set({ content }).where(eq(versions.id, p.id)).run();
  await dispatcher.close();
  await waitFor(() => !server.runtime.gateway.isOnline(deviceId), 'offline');
  expect(await read('plan/v1')).toMatchObject({ ok: true, text: expect.stringContaining(content) });
  expect((await read('reviews/1/report')).ok).toBe(true);
  db.update(versions)
    .set({ content: content + '!' })
    .where(eq(versions.id, p.id))
    .run();
  for (const path of ['artifacts/1/layout-a.html', 'plan/v1']) {
    expect(await read(path)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/deliver.*(offline|unreachable|离线|连接)/i),
    });
  }
});

it('every printed path resolves to its own id (seed 409)', async () => {
  const { db, dispatcher, write, issue, call, read, plans } = await setup();
  let seed = 409;
  const alphabet = ['a', '界', ' ', '%', '#', '😺', '.', 'é', '-', '【', '】'];
  for (let n = 3; n <= 24; n++) {
    const name =
      Array.from({ length: n }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return alphabet[seed % alphabet.length];
      }).join('') + '.txt';
    write.artifacts(n, 'batch', [name], n);
  }
  const rows = db.select().from(files).orderBy(sql`rowid`).all();
  for (const row of rows) {
    const bytes = Buffer.from(row.id);
    db.update(files)
      .set({ mime: 'text/plain', bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      .where(eq(files.id, row.id))
      .run();
  }
  for (const p of plans()) db.update(versions).set({ content: p.id }).where(eq(versions.id, p.id)).run();
  const result = await call('read_issue', { issue });
  if (!result.ok) throw Error(result.reason);
  const paths = result.text
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).split('\t')[0]!);
  const ids = [...rows.map((r) => r.id), ...plans().map((p) => p.id)];
  expect(new Set(paths).size).toBe(ids.length);
  const expected = new Map(plans().map((p) => ['plan/v' + p.version, p.id]));
  const fixturePaths = [
    'legacy-artifacts/v1/old-shot.png',
    'attachments/mobile-reference.png',
    'artifacts/1/layout-a.html',
    'artifacts/1/layout-b.html',
    'artifacts/2/layout-a.html',
    'verifications/1/verification-plan',
    'verifications/1/report',
    'verifications/1/evidence/step-2.png',
    'verifications/1/evidence/step-1.png',
    'verifications/1/evidence/log.txt',
    'verifications/2/evidence/phone.png',
    'verifications/3/report',
    'reviews/1/report',
    'reviews/1/evidence/diff.txt',
  ];
  for (const [i, row] of rows.entries()) {
    const filename = row.name.replaceAll('%', '%25').replaceAll('#', '%23');
    expected.set(fixturePaths[i] ?? 'artifacts/' + (i - fixturePaths.length + 3) + '/' + filename, row.id);
  }
  for (const path of paths) {
    const output = await read(path);
    if (!output.ok) throw Error(output.reason);
    const text =
      [...dispatcher.attachments].find(([name]) => output.text.includes(name))?.[1].bytes.toString() ?? output.text;
    expect(text.match(/(?:fil|iiv)_tree\d+/)?.[0], path).toBe(expected.get(path));
  }
});

it('keeps Markdown at the byte limit inline and delivers only the longer text', async () => {
  const { db, read, dispatcher, commands } = await setup();
  const content = '界'.repeat(Math.floor(limit / 3)) + '.'.repeat(limit % 3);
  for (const [name, text] of [
    ['diff.txt', content],
    ['log.txt', content + '!'],
  ] as const) {
    const bytes = Buffer.from(text);
    db.update(files)
      .set({
        mime: name === 'diff.txt' ? 'text/markdown' : 'text/plain',
        bytes,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
      .where(eq(files.name, name))
      .run();
  }
  const short = await read('reviews/1/evidence/diff.txt');
  expect(short.ok && short.text === content).toBe(true);
  expect(commands()).toHaveLength(0);
  const long = await read('verifications/1/evidence/log.txt');
  expect(long.ok && long.text.endsWith('/log.txt')).toBe(true);
  expect(dispatcher.attachments.size).toBe(1);
});

const draft = { title: '  More ', description: '  details\n' };

it('lists no links and groups escaped material keys by submission without hiding duplicates', async () => {
  const { db, thread, call, issue, read } = await setup();
  await call('list_issues', {});
  expect(thread().at(-1)).toMatchObject({ links: [], content: { returned: [] } });
  db.update(files).set({ name: 'x/%~2\n.txt', mime: 'text/plain' }).where(like(files.name, 'step-%.png')).run();
  const result = await call('read_issue', { issue });
  if (!result.ok) throw Error(result.reason);
  expect(result.text.indexOf('artifacts/1/layout-b.html')).toBeLessThan(
    result.text.indexOf('artifacts/2/layout-a.html'),
  );
  const path = 'verifications/1/evidence/x%2F%25~2%0A.txt';
  expect(result.text).toContain(path + '%~2');
  expect(await read(path)).toEqual({ ok: true, text: 'step-2.png' });
  expect(await read(path + '%~2')).toEqual({ ok: true, text: 'step-1.png' });
});

it('scopes comments, preserves text and snapshots both kinds of author, including advisor audit', async () => {
  const { call, issue, router, coordinators, guide, thread, target, server, open, db, pushed } = await setup();
  const other = await createProject(server, '/Users/me/Code/B');
  const b = await open(other.id);
  const same = await createIssue(server, other.id);
  await createIssue(server, other.id);
  pushed.length = 0;
  const worker = await guide();
  coordinators.rename(router.coordinatorId, '设计');
  for (const [text, reason] of [
    [' \n', '空白'],
    ['x'.repeat(8193), '8192'],
  ] as const) {
    expect(await call('comment_issue', { issue, text }, worker)).toMatchObject({
      ok: false,
      reason: expect.stringContaining(reason),
    });
    expect(thread().at(-1)).toMatchObject({
      kind: 'worker.call',
      links: [],
      rejected: true,
      content: { rejection: expect.any(String) },
    });
  }
  for (const n of [2, 3]) {
    expect(await call('comment_issue', { issue: n, text: 'x' })).toEqual(await call('read_issue', { issue: n }));
  }
  const text = ' \n' + 'x'.repeat(8189) + ' ';
  expect((await call('comment_issue', { issue, text }, worker)).ok).toBe(true);
  expect(thread().at(-1)).toMatchObject({
    kind: 'worker.call',
    links: ['guide', '#1'],
    content: { result: expect.stringContaining('#1') },
  });
  coordinators.rename(router.coordinatorId, '新');
  expect((await call('comment_issue', { issue, text: 'router' })).ok).toBe(true);
  expect(pushed).toEqual(['issue.activity.updated', 'deck.changed', 'issue.activity.updated', 'deck.changed']);
  expect(commentsOf(db, target.id)[0]!.data).toEqual({
    text,
    author: {
      type: 'coordinator',
      title: '设计',
      worker: 'guide',
      sessionId: worker.sessionId,
      coordinatorId: router.coordinatorId,
    },
  });
  expect(agentComments(db, target.id).map((c) => c.author)).toEqual([
    { type: 'coordinator', title: '设计', worker: 'guide' },
    { type: 'coordinator', title: '新', worker: null },
  ]);
  expect(JSON.stringify(await call('read_issue', { issue }))).toContain('Coordinator『设计』的 Worker guide');
  expect(commentsOf(db, same.id)).toEqual([]);
  expect((await call('create_issue', draft, b)).ok).toBe(true);
  expect(
    db
      .select()
      .from(issues)
      .where(eq(issues.title, draft.title))
      .all()
      .map((i) => runOf(db, i.id)),
  ).toMatchObject([{ projectId: other.id, status: 'draft' }]);
});

it('creates an open Issue without a run or a link, rejects blank descriptions and never accepts Router attachments', async () => {
  const { db, call, router, coordinators, counts, thread, dispatcher } = await setup();
  db.delete(issueChoices).run();
  const tool = coordinators.toolsFor(router).find((t) => t.name === 'create_issue');
  expect(tool).toBeDefined();
  expect(JSON.stringify(tool)).not.toContain('attachments');
  const before = counts();
  for (const description of ['', ' \n']) {
    expect(await call('create_issue', { ...draft, description })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('description'),
    });
  }
  expect((await call('create_issue', { ...draft, attachments: ['/secret'] })).ok).toBe(false);
  expect(counts()).toEqual(before);
  const first = await call('create_issue', draft);
  expect(first).toMatchObject({ ok: true, text: expect.stringContaining('#2 (open)') });
  expect(db.select().from(issueRuns).all()).toHaveLength(1);
  expect(db.select().from(coordinatorIssues).all()).toEqual([]);
  expect(await call('create_issue', draft)).toEqual(first);
  expect(thread().at(-1)).toMatchObject({
    kind: 'router.call',
    links: ['#2'],
    content: { result: expect.stringContaining('#2') },
  });
  expect(runOf(db, db.select().from(issues).where(eq(issues.number, 2)).get()!.id)).toMatchObject({
    ...draft,
    agent: 'claude',
    model: 'opus',
    initialKind: 'planning',
    planMode: true,
    status: 'draft',
  });
  expect(db.select().from(issueChoices).all()).toEqual([]);
  expect(dispatcher.commandsNamed('session.start')).toHaveLength(1);
  expect(counts()).toEqual([2, 2, 0, 3]);
});

it('scopes both roles, records state authors and rejects invalid writes without Issue effects', async () => {
  const { server, project, target, db, issue, router, guide, call, thread, coordinators, counts } = await setup();
  const worker = await guide();
  const other = await createProject(server, '/projects/elsewhere');
  const same = await createIssue(server, other.id);
  await createIssue(server, other.id);
  const deck: unknown[] = [];
  server.runtime.bus.subscribe((e) => {
    if (e.type === 'deck.changed') deck.push(e);
  });
  for (const caller of [router, worker]) {
    const tool = coordinators.toolsFor(caller).find((t) => t.name === 'set_issue_state');
    expect(tool?.inputSchema).toMatchObject({ properties: { state: { enum: ['open', 'done', 'dropped'] } } });
    const before = counts();
    for (const n of [2, 3])
      expect(await call('set_issue_state', { issue: n, state: 'done' }, caller)).toEqual(
        await call('read_issue', { issue: n }, caller),
      );
    for (const args of [
      { issue: 0, state: 'open' },
      { issue, state: 'running' },
      { issue, state: 'done', by: 'user' },
    ]) {
      expect((await call('set_issue_state', args, caller)).ok).toBe(false);
      expect(thread().at(-1)).toMatchObject({ rejected: true, links: [], content: { tool: 'set_issue_state' } });
    }
    expect(counts()).toEqual(before);
  }
  expect(deck).toEqual([]);
  for (const [caller, state, name] of [
    [worker, 'done', 'guide'],
    [router, 'dropped', null],
    [worker, 'open', 'guide'],
  ] as const) {
    coordinators.rename(router.coordinatorId, state);
    const set = () => call('set_issue_state', { issue, state }, caller);
    expect(await set()).toMatchObject({ ok: true, text: expect.stringContaining('Set #1 to ' + state) });
    expect(thread().at(-1)).toMatchObject({
      kind: name ? 'worker.call' : 'router.call',
      rejected: false,
      links: name ? [name, '#1'] : ['#1'],
      content: { tool: 'set_issue_state' },
    });
    expect(db.select().from(issueActivities).orderBy(issueActivities.position).all().at(-1)?.data).toMatchObject({
      to: state,
      by: {
        type: 'coordinator',
        title: state,
        worker: name,
        sessionId: caller.sessionId,
        coordinatorId: router.coordinatorId,
      },
    });
    const before = counts();
    expect(await set()).toMatchObject({ ok: true, text: expect.stringContaining('No change') });
    expect(counts()).toEqual(before);
    expect(JSON.stringify(await call('list_issues', { status: [state] }))).toContain('A-title [' + state + ']');
  }
  expect(deck).toEqual(Array(3).fill({ type: 'deck.changed', projectId: project.id, issueIds: [target.id] }));
  expect(db.select().from(coordinatorIssues).all()).toEqual([]);
  expect(runOf(db, same.id).state).toBe('open');
  const read = await call('read_issue', { issue });
  if (!read.ok) throw Error(read.reason);
  expect(read.text).toContain('open → done by Coordinator『done』的 Worker guide');
  expect(read.text).toContain('done → dropped by Coordinator『dropped』的 Router');
  expect(read.text).toContain('dropped → open');
});

it('shows only linked lifecycle history and real dependency states, also in the full snapshot', async () => {
  const { server, project, target, user, db, issue, call, dispatcher } = await setup();
  const dependency = await createIssue(server, project.id, { title: 'dep' });
  db.transaction((tx) =>
    updateDeckIssue(
      tx,
      target.id,
      {
        expectedUpdatedAt: runOf(tx, target.id).updatedAt,
        dependsOn: [dependency.id],
      },
      user,
      server.clock.now(),
    ),
  );
  expect((await call('set_issue_state', { issue: dependency.number, state: 'dropped' })).ok).toBe(true);
  const host = server.runtime.coordinator;
  const result = await host.startDeck({ projectId: project.id, issueIds: [target.id], text: 'private Thread' }, user);
  host.lifecycle(result.coordinator.summary.id, 'end', user);
  const read = await call('read_issue', { issue });
  if (!read.ok) throw Error(read.reason);
  for (const part of ['#2 dep [dropped]', 'Coordinator “A-title” started', 'Coordinator “A-title” ended'])
    expect(read.text).toContain(part);
  expect(read.text).not.toMatch(/private Thread|private conversation/);
  db.update(issues)
    .set({ description: '字'.repeat(6000) })
    .where(eq(issues.id, target.id))
    .run();
  const big = await call('read_issue', { issue });
  if (!big.ok) throw Error(big.reason);
  const snapshot = [...dispatcher.attachments].find(([path]) => big.text.includes(path))![1].bytes.toString();
  expect(snapshot).toContain('#2 dep [dropped]');
  expect(snapshot).toContain('Coordinator “A-title” ended');
});

async function switchGuide(t: Awaited<ReturnType<typeof setup>>, sessionId: string) {
  const { dispatcher, server, coordinators, router, user, call } = t;
  const input = (await dispatcher.waitForCommand('session.send', 1)).payload.inputId;
  const { payload } = loadFixture<Extract<SessionEvent, { name: 'session.message' }>>('event.session.message.result');
  const event = dispatcher.emitMessage(sessionId, { ...payload.message, user_message_uuids: [input] });
  await dispatcher.waitForAck(sessionId, event.seq);
  server.clock.advance(DEFAULTS.settleMs + 1);
  dispatcher.tick(server.clock.now());
  await waitFor(() => server.runtime.agentSessions.sessions.get(sessionId)?.busySince === null, 'Worker idle');
  await waitFor(() => t.thread().some((e) => e.kind === 'worker.turn_end'), 'Worker settled');
  coordinators.switchWorkerSession(router.coordinatorId, 'guide', user);
  expect((await call('message_worker', { name: 'guide', message: 'next' })).ok).toBe(true);
  const next = t.db.select().from(crdWorkerSessions).where(isNull(crdWorkerSessions.endedAt)).get()!.sessionId;
  expect(next).not.toBe(sessionId);
  return { ...router, sessionId: next };
}

it('limits each session separately, ignores last execution choices, permits a new session and user drafts', async () => {
  const t = await setup();
  const { call, db, router, server, project } = t;
  const worker = await t.guide();
  for (const caller of [router, worker]) {
    for (let i = 1; i <= 10; i++)
      expect((await call('create_issue', { ...draft, title: String(i) }, caller)).ok).toBe(true);
    expect(await call('create_issue', draft, caller)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('10'),
    });
    expect((await call('create_issue', { ...draft, title: '10' }, caller)).ok).toBe(true);
  }
  expect(db.select().from(issueRuns).all()).toHaveLength(1);
  expect((await call('create_issue', draft, await switchGuide(t, worker.sessionId))).ok).toBe(true);
  expect((await createIssue(server, project.id)).number).toBe(23);
  expect(db.select().from(issueActivities).where(eq(issueActivities.kind, 'issue_created')).all()).toEqual([]);
});

const attached = { ...draft, attachments: ['/tmp/a.txt', '/outside/b.txt'] };
function fileResult(text: string) {
  const bytes = Buffer.from(text);
  return {
    ok: true as const,
    value: { bytes, size: bytes.length, modifiedAt: '', sha256: createHash('sha256').update(bytes).digest('hex') },
  };
}

it('shares a deadline across reads, checks again before staging and publishes nothing on timeout', async () => {
  const { server, counts, call, guide } = await setup();
  const worker = await guide();
  server.clock.freeze();
  const budgets: number[] = [];
  server.runtime.agentSessions.sessions.readFile = async (_, path, options) => {
    expect(options.maxBytes).toBe(16 * 1024 * 1024);
    budgets.push(options.deadlineMs);
    server.clock.advance(25000);
    return fileResult(path);
  };
  const before = counts();
  expect((await call('create_issue', { ...draft, attachments: Array(21).fill('/x') }, worker)).ok).toBe(false);
  expect(await call('create_issue', attached, worker)).toMatchObject({
    ok: false,
    reason: expect.stringContaining('timed out'),
  });
  expect(budgets).toEqual([50000, 25000]);
  expect(counts()).toEqual(before);
});

it('deduplicates concurrent writes by turn and content, with one creation event and one list update', async () => {
  const { server, counts, call, guide, thread, db, pushed } = await setup();
  const worker = await guide();
  const sessions = server.runtime.agentSessions.sessions;
  let content = 'first';
  let turn = 2;
  sessions.readFile = async () => fileResult(content);
  sessions.currentTurn = () => turn;
  const create = () => call('create_issue', attached, worker);
  const [first, second] = await Promise.all([create(), create()]);
  expect(first.ok).toBe(true);
  expect(second).toEqual(first);
  expect(thread().at(-1)).toMatchObject({
    kind: 'worker.call',
    links: ['guide', '#2'],
    content: { result: expect.stringContaining('#2') },
  });
  expect(counts()).toEqual([2, 2, 0, 3]);
  expect(pushed).toEqual(['issue.activity.updated', 'issue.updated', 'deck.changed']);
  expect(db.select().from(files).where(eq(files.name, 'b.txt')).get()?.bytes?.toString()).toBe(content);
  expect(db.select().from(issueActivities).all().at(-1)?.data).toMatchObject({
    by: { type: 'coordinator', worker: 'guide', sessionId: worker.sessionId },
  });
  content = 'other';
  expect((await create()).ok).toBe(true);
  turn++;
  expect((await create()).ok).toBe(true);
  expect(counts()).toEqual([4, 4, 0, 9]);
});

it('rolls back staged files, Issue, receipt and pushes when filling the call fails', async () => {
  const { db, guide, call, counts, server } = await setup();
  const worker = await guide();
  server.runtime.agentSessions.sessions.readFile = async () => fileResult('text');
  const before = counts();
  db.$client.exec(
    "CREATE TRIGGER fail_fill BEFORE UPDATE ON crd_entries BEGIN SELECT RAISE(ABORT, 'fill failed'); END",
  );
  await expect(call('create_issue', attached, worker)).rejects.toThrow();
  expect(counts()).toEqual(before);
  db.$client.exec('DROP TRIGGER fail_fill');
  expect((await call('create_issue', attached, worker)).ok).toBe(true);
  expect(counts()).toEqual([2, 2, 0, 3]);
});

for (const reason of ['switch', 'end']) {
  it('discards late attachment bytes after ' + reason, async () => {
    const t = await setup();
    const worker = await t.guide();
    const pending = Promise.withResolvers<ReturnType<typeof fileResult>>();
    let reading = false;
    t.server.runtime.agentSessions.sessions.readFile = () => {
      reading = true;
      return pending.promise;
    };
    const before = t.counts();
    const result = t.call('create_issue', { ...draft, attachments: ['/a'] }, worker);
    expect(reading).toBe(true);
    if (reason === 'switch') await switchGuide(t, worker.sessionId);
    else t.coordinators.end(t.router.coordinatorId);
    pending.resolve(fileResult('late'));
    expect((await result).ok).toBe(false);
    expect(t.counts()).toEqual(before);
  });
}
