import { createHash } from 'node:crypto';
import { storageResult } from '../src/domain/storage.ts';
import { fullOverview } from './support/overview.ts';
import { crdEntries, crdReplyFiles } from '@vibench/coordinator';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import type {
  CoordinatorArtifactAnnotationsResponse,
  CoordinatorEntryResponse,
  CoordinatorMessageResponseVNext,
} from '@vibench/http';
import { expect, it } from '@vibench/test-kit';
import { purgeExpiredArtifacts, coordinatorFile, coordinatorFilesHost } from '../src/domain/coordinator-files.ts';
import { attachmentUploads, coordinatorFileBytes } from '../src/db/schema.ts';
import { coordinatorProject, started } from './support/coordinator.ts';
import { FAKE_ATTACHMENT_ROOT } from './support/fake-dispatcher.ts';
import type { TestServer } from './support/harness.ts';
import { waitFor } from './support/harness.ts';

// A Coordinator's files on the Server (kb/plans/coordinator/artifacts.md「审阅之后的修订」, 9b of
// coordinator-interactions.md): the user's words with attachments, Artifacts' snapshots, the files a
// Worker's reply mentions; the routes that read them and the read model.

const root = '/api/coordinators';

async function upload(server: TestServer, name: string, content: string | Buffer) {
  const response = await fetch(`${server.url}/api/attachments?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...server.api.headers(), 'content-type': 'application/octet-stream' },
    body: Buffer.from(content),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { upload: { id: string } }).upload.id;
}

async function setup() {
  const env = await coordinatorProject();
  const { host, project, user, dispatcher } = env;
  const id = await host.create(project.id, user);
  const other = await host.create(project.id, user);
  const path = `${root}/${id}`;
  return { ...env, id, other, path, start: () => dispatcher.waitForCommand('session.start') };
}

it('takes the user’s words with attachments: held, delivered, then sent with the paths; the files are read by id', async () => {
  const { server, dispatcher, id, other, path } = await setup();
  const a = await upload(server, 'notes.md', '# notes');
  const b = await upload(server, 'log.txt', 'line');
  const said = await server.api.post<CoordinatorMessageResponseVNext>(`${path}/messages`, {
    text: '  ',
    attachments: [a, b],
  });
  expect(said.status).toBe(201);
  const entry = said.body.entry;
  expect(entry).toMatchObject({
    kind: 'user.message',
    content: { text: '  ', attachments: [expect.stringMatching(/^cfl_/), expect.stringMatching(/^cfl_/)] },
    placement: { held: 'attachments', heldDetail: null },
    attachments: [
      { name: 'notes.md', mime: 'text/markdown', size: 7, delivered: false },
      { name: 'log.txt', mime: 'text/plain', size: 4, delivered: false },
    ],
  });
  // The uploads moved: they cannot be given again.
  expect(server.runtime.db.select().from(attachmentUploads).all()).toEqual([]);
  const sessionId = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, sessionId);
  const sent = await dispatcher.waitForCommand('session.send');
  expect(sent.payload.text).toContain(`${FAKE_ATTACHMENT_ROOT}/${id}/`);
  expect(sent.payload.text).toContain('/notes.md]');
  const read = (await server.api.get<CoordinatorEntryResponse>(`${path}/thread/${entry.seq}`)).body.entry;
  expect(read.placement).toMatchObject({ held: null });
  expect(read.attachments!.map((f) => f.delivered)).toEqual([true, true]);

  const fileId = read.attachments![0]!.fileId;
  const file = await fetch(`${server.url}${path}/files/${fileId}`, { headers: server.api.headers() });
  expect(file.status).toBe(200);
  expect(await file.text()).toBe('# notes');
  expect(file.headers.get('content-security-policy')).toBe('sandbox');
  const etag = file.headers.get('etag')!;
  const cached = await fetch(`${server.url}${path}/files/${fileId}`, {
    headers: { ...server.api.headers(), 'if-none-match': etag },
  });
  expect(cached.status).toBe(304);
  const ranged = await fetch(`${server.url}${path}/files/${fileId}`, {
    headers: { ...server.api.headers(), range: 'bytes=2-4' },
  });
  expect([ranged.status, await ranged.text()]).toEqual([206, 'not']);
  expect((await server.api.get(`${root}/${other}/files/${fileId}`)).status).toBe(404);
  expect((await server.anonymous().get(`${path}/files/${fileId}`)).status).toBe(401);
  // As an <img src> or a new tab reads it: the login cookie and the versions in the query, no headers.
  const versions = `apiVersion=${API_VERSION}&tunnelVersion=${TUNNEL_VERSION}`;
  const opened = await fetch(`${server.url}${path}/files/${fileId}?${versions}`, {
    headers: { cookie: server.api.cookie! },
  });
  expect([opened.status, await opened.text()]).toEqual([200, '# notes']);
  expect((await fetch(`${server.url}${path}/files/${fileId}?${versions}`)).status).toBe(401);
});

it('refuses words without text or attachments, and attachments that are not this login’s to give', async () => {
  const { server, path } = await setup();
  expect(await server.api.post(`${path}/messages`, { text: ' ' })).toMatchObject({
    status: 400,
    body: { error: { code: 'invalid_request' } },
  });
  const a = await upload(server, 'a.md', 'a');
  const twin = await upload(server, 'a.md', 'again');
  const invalid = { status: 409, body: { error: { code: 'attachments_invalid' } } };
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: [a, a] })).toMatchObject(invalid);
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: ['upl_missing'] })).toMatchObject(invalid);
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: [a, twin] })).toMatchObject(invalid);
  server.runtime.db.update(attachmentUploads).set({ ownerId: 'usr_someone_else' }).run();
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: [a] })).toMatchObject(invalid);
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: Array(21).fill(a) })).toMatchObject({
    status: 400,
  });
  // Nothing was said, and the uploads are still there.
  expect(server.runtime.db.select().from(attachmentUploads).all()).toHaveLength(2);
});

it('an attachment of code or a diff opens as text, like an Artifact of the same name (S3)', async () => {
  const { server, path } = await setup();
  const diff = await upload(server, 'change.diff', '--- a\n+++ b\n');
  const code = await upload(server, 'main.ts', 'export {};');
  const said = await server.api.post<CoordinatorMessageResponseVNext>(`${path}/messages`, {
    text: 'see',
    attachments: [diff, code],
  });
  expect(said.body.entry.attachments?.map((a) => a.mime)).toEqual(['text/x-diff', 'text/plain']);
  const file = await fetch(`${server.url}${path}/files/${said.body.entry.attachments![0]!.fileId}`, {
    headers: server.api.headers(),
  });
  expect(file.headers.get('content-type')).toBe('text/x-diff; charset=utf-8');
});

it('an expired upload is refused, and words to an ended Coordinator keep the uploads (S5)', async () => {
  const { server, path } = await setup();
  const old = await upload(server, 'old.md', 'old');
  server.runtime.db.update(attachmentUploads).set({ createdAt: '2026-01-01T00:00:00.000Z' }).run();
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: [old] })).toMatchObject({
    status: 409,
    body: { error: { code: 'attachments_invalid' } },
  });
  const fresh = await upload(server, 'fresh.md', 'fresh');
  expect((await server.api.post(`${path}/end`, {})).status).toBe(200);
  expect(await server.api.post(`${path}/messages`, { text: 'x', attachments: [fresh] })).toMatchObject({
    status: 409,
    body: { error: { code: 'coordinator_ended' } },
  });
  expect(
    server.runtime.db
      .select({ id: attachmentUploads.id })
      .from(attachmentUploads)
      .all()
      .map((row) => row.id),
  ).toContain(fresh);
});

it('accepts annotation-only messages and reads notes by exact version and Coordinator', async () => {
  const { server, path, other } = await bundled();
  const ref = { to: 'A1-1', quote: 'rendered', text: '  改  ' };
  const send = (body: unknown) => server.api.post<CoordinatorMessageResponseVNext>(path + '/messages', body);
  const sent = await send({ text: '', refs: [ref] });
  expect(sent.status).toBe(201);
  const { seq, at, content } = sent.body.entry;
  expect(content).toEqual({ text: '', refs: [ref] });
  const url = '/artifacts/A1-1/annotations';
  expect((await server.api.get(path + url)).body).toEqual({
    annotations: [{ entry: seq, at, quote: ref.quote, item: null, file: null, spot: null, text: ref.text, images: [] }],
  });
  expect((await server.api.get(root + '/' + other + url)).status).toBe(404);
  for (const body of [
    { text: '', refs: [{ to: 'E:1' }] },
    { text: 'reply', refs: [{ ...ref, extra: true }] },
    { text: 'reply', refs: [{ ...ref, to: 'A1-9' }] },
    { text: '@builder', refs: [ref] },
    { text: 'reply', refs: [ref], to: 'builder' },
  ])
    expect((await send(body)).status).toBe(400);
});

it('takes comments with pictures: said with nothing else, read back with each comment’s own', async () => {
  const { server, path } = await bundled();
  // What they are is read from their bytes.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const files = [
    await upload(server, 'a.png', png),
    await upload(server, 'b.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    await upload(server, 'c.txt', 'text'),
  ];
  const send = (refs: unknown[]) =>
    server.api.post<CoordinatorMessageResponseVNext>(path + '/messages', { text: '', attachments: files, refs });
  const invalid = { status: 400, body: { error: { code: 'invalid_request' } } };
  const whole = { to: 'A1-1', text: '' };
  for (const images of [[], [2], [3], [0, 0], [-1], [0.5], ['0'], Array(21).fill(0)])
    expect(await send([{ ...whole, images }])).toMatchObject(invalid);
  expect(await send([{ to: 'E:1', images: [0] }])).toMatchObject(invalid);

  const quote = { to: 'A1-1', quote: 'rendered', text: '像这样' };
  const sent = await send([{ ...whole, images: [1] }, { ...quote, images: [0] }]);
  expect(sent).toMatchObject({ status: 201 });
  const { attachments } = sent.body.entry;
  const read = await server.api.get<CoordinatorArtifactAnnotationsResponse>(path + '/artifacts/A1-1/annotations');
  const said = (found: typeof read) => found.body.annotations.map(({ text, images }) => ({ text, images }));
  // Delivered or not is as it is when it is read.
  const pictures = said(read).flatMap(({ images }) => images);
  expect(pictures.map(({ delivered: _, ...file }) => file)).toEqual(
    [attachments![1]!, attachments![0]!].map(({ delivered: _, ...file }) => file),
  );
  expect(said(read).map(({ text, images }) => [text, images.map(({ name, mime }) => [name, mime])])).toEqual([
    ['', [['b.jpg', 'image/jpeg']]],
    ['像这样', [['a.png', 'image/png']]],
  ]);
});

it('takes what was marked on a file, and reads it back with the file of its picture', async () => {
  const { server, path } = await bundled();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const attachments = [await upload(server, 'A1-1-spot-1.png', png)];
  const send = (refs: unknown[]) =>
    server.api.post<CoordinatorMessageResponseVNext>(path + '/messages', { text: '', attachments, refs });
  const spot = {
    element: { words: '保存', selector: 'button.save' },
    rect: { x: -3, y: 0.5, w: 66, h: 38 },
    pageWidth: 1004,
    shot: 0,
  };
  const ref = { to: 'A1-1', spot, text: '去掉' };
  for (const change of [
    { shot: 1 },
    { shot: undefined },
    { shot: 0.5 },
    { rect: { x: 0, y: 0, w: 1 } },
    { rect: { ...spot.rect, w: '1' } },
    { element: { words: '保存' } },
    { element: { words: '字'.repeat(121), selector: 'a' } },
    { picture: { item: 'C1', side: 'now' } },
    { picture: { item: 'C1', side: 'left' } },
    { file: 'nowhere.html' },
    { more: 1 },
  ])
    expect(await send([{ ...ref, spot: { ...spot, ...change } }])).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_request' } },
    });
  const sent = await send([ref]);
  expect(sent).toMatchObject({ status: 201 });
  expect(sent.body.entry.content).toMatchObject({ refs: [ref] });
  const { annotations } = (
    await server.api.get<CoordinatorArtifactAnnotationsResponse>(path + '/artifacts/A1-1/annotations')
  ).body;
  // Its picture is as the message has it, and no more: the row says where it is on the device.
  // It may have been put there since.
  const shot = { ...sent.body.entry.attachments![0]!, delivered: expect.any(Boolean) };
  expect(shot.name).toBe('A1-1-spot-1.png');
  expect(annotations).toMatchObject([{ quote: null, item: null, file: null, text: '去掉', images: [] }]);
  expect(annotations[0]!.spot).toEqual({ ...spot, shot });
});

async function bundled() {
  const env = await setup();
  const { dispatcher, id, coordinators } = env;
  coordinators.say(id, 'go');
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', { name: 'builder', message: 'go' })
      .ok,
  ).toBe(true);
  const sessionId = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  const html = '<link href="assets/a%20b.css"><script src="app.js"></script>';
  for (const [name, text] of Object.entries({ 'page.html': html, 'assets/a b.css': 'body{}', 'app.js': 'void 0' }))
    dispatcher.files.set('/work/' + name, {
      bytes: Buffer.from(text),
      modifiedAt: env.server.clock.now().toISOString(),
    });
  expect(
    await coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', {
      kind: 'other',
      path: '/work/page.html',
      title: 'Page',
    }),
  ).toMatchObject({ ok: true });
  dispatcher.files.clear();
  return { ...env, html, tree: env.path + '/artifacts/A1-1/tree/' };
}

it('keeps the same content once: a file goes and another still reads it, the bytes go with the last one', async () => {
  const { server, id, other, path } = await setup();
  const { db } = server.runtime;
  const host = coordinatorFilesHost(db, () => server.clock.now());
  const put = (coordinatorId: string, name: string, text: string) => {
    const bytes = Buffer.from(text);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return db.transaction((tx) => host.put(tx as never, coordinatorId, { name, bytes, sha256 })).id;
  };
  const kept = () => db.select().from(coordinatorFileBytes).all().map((row) => row.bytes.toString());
  // As an Artifact is: purgeExpiredArtifacts goes by the package's rows.
  const artifact = (coordinatorId: string, fileId: string, n: number) =>
    db.$client
      .prepare(`INSERT INTO crd_artifacts (coordinator_id, n, version, worker, file_id, title, path, name, mime, size, sha256, session_id, entry, created_at)
        VALUES (?, ?, 1, 'w', ?, 't', '/p', 'p', 'text/plain', 4, 'x', 's', ?, '2026-12-25T00:00:00.000Z')`)
      .run(coordinatorId, n, fileId, n);
  const one = put(id, 'one.txt', 'same');
  const two = put(other, 'two.txt', 'same');
  const lone = put(id, 'lone.txt', 'lone');
  expect(kept().sort()).toEqual(['lone', 'same']);
  // The user gives the same content again, as an attachment.
  const said = await server.api.post<CoordinatorMessageResponseVNext>(`${path}/messages`, {
    text: 'see',
    attachments: [await upload(server, 'three.txt', 'same')],
  });
  const three = said.body.entry.attachments![0]!.fileId;
  expect(kept().sort()).toEqual(['lone', 'same']);
  for (const [who, fileId, name] of [[id, one, 'one.txt'], [other, two, 'two.txt'], [id, three, 'three.txt']] as const)
    expect(coordinatorFile(db, who, fileId)).toMatchObject({ name, size: 4, bytes: Buffer.from('same') });

  artifact(id, one, 1);
  artifact(id, lone, 2);
  artifact(other, two, 1);
  // On the storage page the content an Artifact has is the Artifact's; nobody is counted it twice.
  const stored = storageResult(
    db,
    server.runtime.config,
    'host',
    true,
    { root: '/root', diskTotalBytes: 5000, diskFreeBytes: 1024, store: null, entries: [] },
    'now',
  );
  expect(stored.items.find((item) => item.kind === 'artifact')).toMatchObject({ count: 3 });
  expect(stored.items.find((item) => item.kind === 'coordinatorAttachment')).toMatchObject({ count: 1, bytes: 0 });
  expect(stored.largest.map((row) => [row.id, row.fileBytes]).sort()).toEqual([[id, 8], [other, 4]].sort());
  const purge = (coordinatorId: string) => {
    db.$client
      .prepare("UPDATE crd_coordinators SET status = 'ended', ended_at = '2026-01-01T00:00:00.000Z' WHERE id = ?")
      .run(coordinatorId);
    return purgeExpiredArtifacts(db, server.clock.now(), 1);
  };
  expect(purge(id)).toEqual({ coordinators: 1, files: 2, bytes: 4 });
  expect(coordinatorFile(db, id, one)).toBeUndefined();
  expect(coordinatorFile(db, other, two)?.bytes.toString()).toBe('same');
  expect(kept()).toEqual(['same']);
  expect(purge(other)).toEqual({ coordinators: 1, files: 1, bytes: 0 });
  expect(coordinatorFile(db, id, three)?.bytes.toString()).toBe('same');
});

it('rolls back the main file and all members together on a member write error', async () => {
  const { server, coordinators, id, dispatcher } = await bundled();
  const db = server.runtime.db.$client;
  const count = () => db.prepare('SELECT count(*) n FROM coordinator_files').get()!.n;
  const before = count();
  const sessionId = coordinators.artifacts(id)[0]!.sessionId;
  db.exec("CREATE TRIGGER fail_member BEFORE INSERT ON crd_artifact_files BEGIN SELECT RAISE(ABORT, 'broken'); END");
  for (const [name, text] of Object.entries({ 'page.html': '<img src="pic.png">', 'pic.png': 'pic' }))
    dispatcher.files.set('/work/' + name, { bytes: Buffer.from(text), modifiedAt: server.clock.now().toISOString() });
  const result = await coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', {
    kind: 'other',
    path: '/work/page.html',
    title: 'Page',
  });
  expect(result.ok).toBe(false);
  expect(coordinators.artifacts(id)).toHaveLength(1);
  expect(count()).toBe(before);
});

it('serves only the requested Coordinator and version’s tree with the snapshot headers', async () => {
  const { server, other, tree, html, path } = await bundled();
  const get = (url: string) => fetch(server.url + url, { headers: server.api.headers() });
  const versions = 'apiVersion=' + API_VERSION + '&tunnelVersion=' + TUNNEL_VERSION;
  const native = (suffix: string, method = 'GET') =>
    fetch(server.url + tree + suffix, { method, headers: { cookie: server.api.cookie! } });
  const page = await native('page.html?view=page&' + versions);
  expect((await native('app.js?' + versions, 'HEAD')).status).toBe(200);
  expect((await native('app.js')).status).toBe(428);
  expect((await native('app.js?apiVersion=1&tunnelVersion=' + TUNNEL_VERSION)).status).toBe(409);
  expect((await fetch(server.url + tree + 'app.js?' + versions)).status).toBe(401);
  expect(page.status).toBe(200);
  expect(page.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
  expect((await page.text()).endsWith(html)).toBe(true);
  const css = await get(tree + 'assets/a%20b.css');
  expect(css.headers.get('content-type')).toContain('text/css');
  expect(css.headers.get('x-content-type-options')).toBe('nosniff');
  expect(await css.text()).toBe('body{}');
  expect((await get(tree + 'app.js')).headers.get('content-type')).toContain('javascript');
  const detail = (await fullOverview(server.api, path)).body;
  expect(detail.artifacts[0]!.files).toEqual(
    expect.arrayContaining([
      { path: 'assets/a b.css', fileId: expect.stringMatching(/^cfl_/), name: 'a b.css', mime: 'text/css', size: 6 },
    ]),
  );
  for (const url of [
    tree + 'missing',
    tree + '..%2Fapp.js',
    tree + 'assets%2F..%2Fapp.js',
    tree.replace('A1-1', 'A1-2') + 'app.js',
    root + '/' + other + '/artifacts/A1-1/tree/app.js',
  ])
    expect((await get(url)).status).toBe(404);
});

it('clears the whole snapshot once and keeps its manifest and 410s', async () => {
  const { server, coordinators, id, path, tree, html } = await bundled();
  const files = coordinators.artifacts(id)[0]!.files;
  coordinators.end(id);
  const now = new Date(server.clock.now().getTime() + 2 * 86_400_000);
  const purge = () => purgeExpiredArtifacts(server.runtime.db, now, 1);
  expect(purge()).toEqual({ coordinators: 1, files: 3, bytes: html.length + 12 });
  expect(purge().files).toBe(0);
  expect(coordinators.artifacts(id)[0]!.files).toEqual(files);
  for (const url of [tree + 'page.html', tree + 'app.js', ...files.map((f) => path + '/files/' + f.fileId)])
    expect(await server.api.get(url)).toMatchObject({ status: 410, body: { error: { code: 'artifact_cleared' } } });
});

it('counts the extra files as Artifact storage, leaving attachment bytes at zero', async () => {
  const { server } = await bundled();
  const { db, config } = server.runtime;
  const result = storageResult(
    db,
    config,
    'host',
    true,
    {
      root: '/root',
      diskTotalBytes: 5000,
      diskFreeBytes: 1024,
      store: { bytes: 100, freeBytes: 0, sessions: [] },
      entries: [],
    },
    'now',
  );
  expect(result.items.find((i) => i.kind === 'artifact')).toMatchObject({ count: 3 });
  expect(result.items.find((i) => i.kind === 'coordinatorAttachment')).toMatchObject({ count: 0, bytes: 0 });
});

it('clears all versions only after a full retention period since the last end, preserving attachments', async () => {
  const { server, dispatcher, coordinators, id, path } = await setup();
  const {
    clock,
    runtime: { db },
  } = server;
  clock.freeze();
  const day = 86_400_000;
  // Move only the cleanup clock by months. The fake device's heartbeat stays current.
  const after = (elapsed: number) => new Date(clock.now().getTime() + elapsed);
  const purge = (elapsed: number, days = 60) => purgeExpiredArtifacts(db, after(elapsed), days);
  const empty = { coordinators: 0, files: 0, bytes: 0 };
  const attachment = await upload(server, 'keep.txt', 'keep');
  const said = await server.api.post<CoordinatorMessageResponseVNext>(`${path}/messages`, {
    text: 'go',
    attachments: [attachment],
  });
  const keep = said.body.entry.attachments![0]!.fileId;
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', {
      name: 'builder',
      message: 'go',
    }).ok,
  ).toBe(true);
  const sessionId = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  const submit = async (text: string) => {
    const file = '/work/report.txt';
    dispatcher.files.set(file, { bytes: Buffer.from(text), modifiedAt: clock.now().toISOString() });
    expect(
      await coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', {
        kind: 'other',
        path: file,
        title: 'Report',
      }),
    ).toMatchObject({ ok: true });
  };
  await submit('one');
  await submit('two');
  const before = coordinators.artifacts(id);
  expect(before).toHaveLength(2);
  coordinators.end(id);
  expect(purge(59 * day)).toEqual(empty);
  coordinators.reopen(id);
  expect(purge(60 * day)).toEqual(empty);
  clock.advance(1000);
  coordinators.end(id);
  expect(purge(60 * day - 1)).toEqual(empty);
  expect(purge(60 * day, 0)).toEqual(empty);
  expect(purge(60 * day)).toEqual({ coordinators: 1, files: 2, bytes: 6 });
  expect(purge(60 * day)).toEqual(empty);
  const cleared = before.map((row) => ({ ...row, clearedAt: after(60 * day).toISOString() }));
  expect(coordinators.artifacts(id)).toEqual(cleared);
  for (const row of cleared) {
    expect(coordinatorFile(db, id, row.fileId)).toBeUndefined();
    expect(await server.api.get(`${path}/files/${row.fileId}`)).toMatchObject({
      status: 410,
      body: { error: { code: 'artifact_cleared' } },
    });
  }
  const kept = await fetch(`${server.url}${path}/files/${keep}`, { headers: server.api.headers() });
  expect(await kept.text()).toBe('keep');
  coordinators.reopen(id);
  await submit('two');
  const latest = coordinators.artifacts(id)[2]!;
  expect(latest).toMatchObject({ n: 1, version: 3, clearedAt: null });
  expect(coordinatorFile(db, id, latest.fileId)?.bytes.toString()).toBe('two');
  coordinators.end(id);
  expect(purge(10 * day)).toEqual(empty);
  expect(purge(10 * day, 10)).toEqual({ coordinators: 1, files: 1, bytes: 3 });
  expect(coordinators.artifacts(id)).toEqual([...cleared, { ...latest, clearedAt: after(10 * day).toISOString() }]);
});

it('keeps an Artifact’s snapshot, lists it, and reads the files a reply mentions as they are now', async () => {
  const { server, dispatcher, coordinators, id, other, path } = await setup();
  coordinators.say(id, 'go');
  const router = (await dispatcher.waitForCommand('session.start')).payload.sessionId;
  await started(dispatcher, router);
  await dispatcher.waitForCommand('session.send');
  expect(
    coordinators.callTool({ coordinatorId: id, sessionId: router }, 'open_worker', { name: 'builder', message: 'go' })
      .ok,
  ).toBe(true);
  const worker = (await dispatcher.waitForCommand('session.start', 1)).payload.sessionId;
  const at = '2026-12-08T00:00:00.000Z';
  dispatcher.files.set('/work/report.html', { bytes: Buffer.from('<p>v1</p>'), modifiedAt: at });
  const submitted = await coordinators.callToolAsync({ coordinatorId: id, sessionId: worker }, 'submit_artifact', {
    kind: 'other',
    path: '/work/report.html',
    title: 'Report',
  });
  expect(submitted).toMatchObject({ ok: true, text: expect.stringMatching(/^A1-1\./) });
  dispatcher.files.set('/work/report.html', { bytes: Buffer.from('<p>v2</p>'), modifiedAt: at });

  const detail = (await fullOverview(server.api, path)).body;
  expect(detail.artifacts).toEqual([
    {
      n: 1,
      version: 1,
      clearedAt: null,
      title: 'Report',
      worker: 'builder',
      sessionNumber: 1,
      turn: expect.anything(),
      turnEndEntry: null,
      entry: expect.any(Number),
      path: '/work/report.html',
      name: 'report.html',
      mime: 'text/html',
      size: 9,
      files: [],
      fileId: expect.stringMatching(/^cfl_/),
      createdAt: expect.any(String),
      forUser: null,
      kind: null,
      follows: null,
      followedBy: [],
      about: { task: null, text: 'go' },
      page: null,
      unopened: false,
    },
  ]);
  expect(detail.tasks.every((t) => Array.isArray(t.evidence))).toBe(true);
  const snapshot = await fetch(`${server.url}${path}/files/${detail.artifacts[0]!.fileId}?view=page`, {
    headers: server.api.headers(),
  });
  const page = await snapshot.text();
  expect(page.endsWith('<p>v1</p>')).toBe(true);
  expect(snapshot.headers.get('content-security-policy')).toContain('sandbox allow-scripts');

  // A reply that mentions the file: its row is the package's; read by number, never by path.
  server.runtime.db
    .insert(crdEntries)
    .values({
      coordinatorId: id,
      seq: 900,
      at,
      kind: 'worker.turn_end',
      from: 'builder',
      to: null,
      expects: 'info',
      links: [],
      content: { reply: 'see /work/report.html' },
      sessionId: worker,
      turn: 1,
      filesCheckedAt: at,
    })
    .run();
  server.runtime.db
    .insert(crdReplyFiles)
    .values({ coordinatorId: id, n: 1, entry: 900, path: '/work/report.html', artifact: 1, artifactVersion: 1 })
    .run();
  const entry = (await server.api.get<CoordinatorEntryResponse>(`${path}/thread/900`)).body.entry;
  expect(entry).toMatchObject({
    replyFiles: [{ n: 1, path: '/work/report.html', name: 'report.html', artifact: 1, artifactVersion: 1 }],
    replyFilesChecked: true,
  });
  const now = await fetch(`${server.url}${path}/reply-files/1`, { headers: server.api.headers() });
  expect([now.status, await now.text()]).toEqual([200, '<p>v2</p>']);
  // Opened in a new tab: the versions in the query. Its state is read with headers, as before.
  const versions = `apiVersion=${API_VERSION}&tunnelVersion=${TUNNEL_VERSION}`;
  const tab = await fetch(`${server.url}${path}/reply-files/1?${versions}`, {
    headers: { cookie: server.api.cookie! },
  });
  expect([tab.status, await tab.text()]).toEqual([200, '<p>v2</p>']);
  const state = await fetch(`${server.url}${path}/reply-files/1/state?${versions}`, {
    headers: { cookie: server.api.cookie! },
  });
  expect(state.status).toBe(428);
  expect(now.headers.get('x-file-changed')).toBeNull();
  expect((await server.api.get(`${path}/reply-files/1/state`)).body).toEqual({
    state: 'live',
    size: 9,
    modifiedAt: at,
  });
  dispatcher.files.delete('/work/report.html');
  expect((await server.api.get(`${path}/reply-files/1/state`)).body).toEqual({ state: 'gone' });
  expect((await server.api.get(`${path}/reply-files/1`)).status).toBe(410);
  expect((await server.api.get(`${path}/reply-files/2`)).status).toBe(404);
  expect((await server.api.get(`${root}/${other}/reply-files/1`)).status).toBe(404);
  const fileId = detail.artifacts[0]!.fileId;
  const db = server.runtime.db.$client;
  db.prepare('DELETE FROM coordinator_files WHERE id = ?').run(fileId);
  db.prepare('UPDATE crd_artifacts SET cleared_at = ? WHERE file_id = ?').run(at, fileId);
  expect(await server.api.get(`${path}/files/${fileId}`)).toMatchObject({
    status: 410,
    body: { error: { code: 'artifact_cleared' } },
  });
  expect((await server.api.get(`${root}/${other}/files/${fileId}`)).status).toBe(404);
  expect((await server.api.get(`${path}/files/unknown`)).status).toBe(404);
  await waitFor(() => true);
});
