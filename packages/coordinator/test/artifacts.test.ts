import { fc, runs } from './support/property.ts';
import { artifactId, parseArtifactId } from '../src/components/artifacts.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { artifactRefusalText } from '@vibench/prompts';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { crdArtifacts, crdBatches, crdEntries, crdWorkerSessions } from '../src/schema.ts';
import { currentSession, workerTurn } from '../src/workers/sessions.ts';
import { entryBody } from '../src/composer/batch.ts';
import { updateCoordinator } from '../src/store.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';

// kb/plans/coordinator/artifacts.md「测试与验证」and「审阅之后的修订」: submit_artifact, the turn's
// artifacts, reading them, and what a reply mentions.

async function world(
  options: { deviceHome?: string; artifactBundleMaxBytes?: number; artifactBundleMaxFiles?: number } = {},
  role?: string,
) {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const router = new ScriptedRouter();
  const w = await seam({ deviceFiles: device, files, ...options }, router);
  const id = w.create();
  w.say(id, 'start');
  await w.settle();
  const caller = router.unplayed()[0]!;
  const routerCall = (tool: string, args: unknown) => w.coordinators.callTool(caller, tool, args);
  if (role) expect(routerCall('create_task', { title: 'Draft', content: 'Prepare' }).ok).toBe(true);
  expect(routerCall('open_worker', { name: 'builder', message: 'go', ...(role && { role, task: 'T1' }) }).ok).toBe(
    true,
  );
  await w.settle();
  const sid = currentSession(w.db, id, 'builder')!.sessionId;
  const submit = (args: object, session = sid) =>
    w.coordinators.callToolAsync({ coordinatorId: id, sessionId: session }, 'submit_artifact', {
      kind: 'other',
      ...args,
    });
  const calls = () => w.thread(id).filter((e) => e.kind === 'worker.call');
  const artifacts = () =>
    w.db.select().from(crdArtifacts).where(eq(crdArtifacts.coordinatorId, id)).orderBy(asc(crdArtifacts.entry)).all();
  return { w, id, sid, device, files, submit, calls, artifacts, routerCall, caller, router };
}

describe('Task approval in the work page', () => {
  const approve = (t: Awaited<ReturnType<typeof world>>, seq: number) => {
    expect(t.routerCall('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:' + seq }).ok).toBe(true);
    return t.w.coordinators.tasksWithNotes(t.id)[0]!.approval;
  };

  it('links an independent check to the exact Artifact version of the approving turn', async () => {
    const t = await world({}, 'verify');
    t.device.write('/work/app/result.md', 'checked');
    expect((await t.submit({ path: 'result.md', title: 'Result' })).ok).toBe(true);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Passed' });
    const turn = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    expect(approve(t, turn.seq)).toEqual({ kind: 'independent', by: 'builder', staleSince: null });
    expect(t.w.coordinators.taskEvidence(t.id).get(1)).toEqual(['A1-1']);
  });

  for (const source of ['message', 'answer']) {
    it('recognizes a user ' + source, async () => {
      const t = await world({}, 'execute');
      if (source === 'message') t.w.say(t.id, '可以');
      else {
        const questions = [
          { question: 'Ready?', impact: 'Release', options: [{ name: 'yes' }, { name: 'no' }], recommend: 'yes' },
        ];
        expect(t.routerCall('ask_user', { questions }).ok).toBe(true);
        const group = t.w.coordinators.question(t.id, 1)!.askedEntry;
        t.w.coordinators.answerGroup(t.id, group, [{ n: 1, option: 'yes' }], 'alice');
      }
      const entry = t.w.thread(t.id).findLast((e) => e.kind === 'user.' + source)!;
      expect(approve(t, entry.seq)).toEqual({ kind: 'user', by: null, staleSince: null });
    });
  }

  for (const assigned of [true, false]) {
    it(
      assigned
        ? 'shows a self check without evidence'
        : 'does not attribute an unassigned reply to the user or implementer',
      async () => {
        const t = await world({}, assigned ? 'execute' : undefined);
        if (!assigned) expect(t.routerCall('create_task', { title: 'T', content: 'c' }).ok).toBe(true);
        await t.w.turn(t.id, { sessionId: t.sid, reply: 'Checked' });
        const turn = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
        expect(approve(t, turn.seq)).toEqual({
          kind: assigned ? 'self' : 'coordinator',
          by: 'builder',
          staleSince: null,
        });
        expect(t.w.coordinators.taskEvidence(t.id).get(1)).toEqual([]);
      },
    );
  }
});

describe('approval reminder', () => {
  async function delivered(role: string) {
    const t = await world({}, role);
    for (const body of ['draft', 'revision']) {
      t.device.write('/work/app/spec.md', body);
      expect((await t.submit({ path: 'spec.md', title: 'Spec' })).ok).toBe(true);
    }
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Ready' });
    t.router.play();
    await t.w.settle();
    expect(t.router.unplayed()[0]!.text).toContain('A1-2');
    return t;
  }

  for (const role of ['design', 'plan']) {
    it(`nudges once for ${role} after prose, even with a refused question and nonblocking Flag`, async () => {
      const t = await delivered(role);
      const options = [{ name: '批准，继续' }, { name: '要改' }];
      expect(
        t.routerCall('ask_user', {
          questions: [{ question: '批准吗？', impact: '实施前', options, recommend: '批准,继续' }],
        }).ok,
      ).toBe(false);
      expect(t.w.coordinators.questions(t.id)).toHaveLength(0);
      expect(t.routerCall('open_flag', { title: 'FYI', impact: 'later', blocking: false }).ok).toBe(true);
      t.router.play({ end: { replied: 'Please review' } });
      await t.w.settle();
      const reminder = t.router.unplayed()[0]?.text;
      expect(reminder).toContain('A1-2');
      expect(reminder).toContain('request_review');
      t.router.play();
      await t.w.settle();
      expect(t.router.unplayed()).toHaveLength(0);
    });
  }

  for (const scenario of ['review', 'question', 'blocking', 'dropped', 'execute']) {
    it(`skips the reminder for ${scenario}`, async () => {
      const t = await delivered(scenario === 'execute' ? 'execute' : 'design');
      if (scenario === 'review') expect(t.routerCall('request_review', { artifacts: ['A1-2'] }).ok).toBe(true);
      if (scenario === 'question') {
        const options = [{ name: 'Approve' }, { name: 'Revise' }];
        expect(
          t.routerCall('ask_user', {
            questions: [{ question: 'Approve?', impact: 'before work', options, recommend: 'Approve' }],
          }).ok,
        ).toBe(true);
      }
      if (scenario === 'blocking')
        expect(t.routerCall('open_flag', { title: 'Wait', impact: 'blocked', blocking: true, links: ['T1'] }).ok).toBe(true);
      if (scenario === 'dropped') expect(t.routerCall('drop_task', { id: 'T1' }).ok).toBe(true);
      t.router.play();
      await t.w.settle();
      expect(t.router.unplayed()).toHaveLength(0);
    });
  }
});

describe('submit_artifact', () => {
  it('keeps the main file and reports each skipped reference without reading outside the directory', async () => {
    const t = await world();
    t.device.write('/work/app/docs/page.html', '<img src="./one.png"><img src="../two.png">');
    expect(await t.submit({ path: 'docs/page.html', title: 'Page' })).toEqual({
      ok: true,
      text:
        'A1-1. Refer to it by this ID in your reply.\n' +
        'Included 0 referenced files.\nSkipped:\n' +
        '- "./one.png" (not found)\n- "../two.png" (outside the main file’s directory)',
    });
    expect(t.artifacts()).toHaveLength(1);
    expect(t.device.calls.filter((c) => c.kind === 'read').map((c) => c.path)).toEqual([
      '/work/app/docs/page.html',
      '/work/app/docs/one.png',
    ]);
  });

  it('snapshots two levels once, versions image-only changes, and exposes paths and counts', async () => {
    const t = await world();
    const submit = () => t.submit({ path: 'index.md', title: 'Plan' });
    t.device.write('/work/app/index.md', '[spec](d/spec.md) [style](a.css) [again](./a.css)');
    t.device.write('/work/app/d/spec.md', '![](../pic.png) [more](more.md) [home](../index.md)');
    t.device.write('/work/app/a.css', 'a{background:url(pic.png)}');
    t.device.write('/work/app/d/more.md', '[not scanned](deep.md)');
    t.device.write('/work/app/pic.png', 'old');
    expect(await submit()).toMatchObject({ text: expect.stringContaining('Included 4 referenced files.') });
    expect(t.device.count('read')).toBe(5);
    t.device.write('/work/app/pic.png', 'new');
    for (let i = 0; i < 2; i++) expect(await submit()).toMatchObject({ text: expect.stringMatching(/^A1-2\./) });
    const versions = t.w.coordinators.artifacts(t.id);
    expect(versions).toHaveLength(2);
    expect(
      versions.map((v) =>
        new TextDecoder().decode(t.files.read(t.id, v.files.find((f) => f.path === 'pic.png')!.fileId)),
      ),
    ).toEqual(['old', 'new']);
    expect(versions[0]!.bundleSize).toBe(versions[0]!.size + versions[0]!.files.reduce((n, f) => n + f.size, 0));
    expect(versions[0]!.bundleSha256).not.toBe(versions[1]!.bundleSha256);
    for (const call of [t.routerCall('read', { id: 'A1-1' }), t.routerCall('list', { what: 'artifacts' })])
      expect(call).toMatchObject({ text: expect.stringContaining('d/spec.md') });
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Plan' });
    const end = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    expect(end.content.artifacts).toMatchObject([{ id: 'A1-2', files: 4 }]);
    expect(entryBody(t.w.db, end, 6000)).toContain('A1-2 (+4 files)');
  });

  it('shares the deadline with the main file and reports timeouts without dropping it', async () => {
    const t = await world();
    t.device.write('/work/app/page.md', '![](x.png)');
    t.device.hold('read');
    const result = t.submit({ path: 'page.md', title: 'Page' });
    await t.w.settle();
    t.w.clock.advance(30_001);
    t.device.release('read');
    expect(await result).toMatchObject({ ok: true, text: expect.stringContaining('"x.png" (timed out)') });
    expect(t.device.deadlines()).toEqual([30_000]);
  });

  for (const limit of ['bytes', 'files']) {
    it('includes the main file in the limit on ' + limit + ' and stops in source order', async () => {
      const source = '![](z) ![](a) ![](b)';
      const t = await world(
        limit === 'bytes' ? { artifactBundleMaxBytes: source.length + 2 } : { artifactBundleMaxFiles: 2 },
      );
      t.device.write('/work/app/page.md', source);
      for (const name of ['z', 'a', 'b']) t.device.write('/work/app/' + name, name === 'a' ? 'aa' : name);
      const result = await t.submit({ path: 'page.md', title: 'Page' });
      expect(result).toMatchObject({
        ok: true,
        text: expect.stringMatching(/Included 1 referenced file\.\nSkipped:\n- "a" .*limit.*\n- "b" .*limit/),
      });
      expect(t.w.coordinators.artifacts(t.id)[0]!.files.map((f) => f.path)).toEqual(['z']);
    });
  }

  it('keeps a snapshot: A1, A2; the bytes, the Artifact and the call together', async () => {
    const t = await world();
    t.device.write('/work/app/report.html', '<p>one</p>');
    t.device.write('/tmp/shot.png', 'png');
    expect(await t.submit({ path: 'report.html', title: 'Report' })).toEqual({
      ok: true,
      text: 'A1-1. Refer to it by this ID in your reply.',
    });
    expect(await t.submit({ path: '/tmp/shot.png', title: 'Shot' })).toMatchObject({
      ok: true,
      text: expect.stringMatching(/^A2-1\./),
    });
    const [a1, a2] = t.artifacts();
    expect(a1).toMatchObject({
      n: 1,
      worker: 'builder',
      sessionId: t.sid,
      title: 'Report',
      path: '/work/app/report.html',
      name: 'report.html',
      mime: 'text/html',
      size: 10,
    });
    expect(new TextDecoder().decode(t.files.read(t.id, a1!.fileId))).toBe('<p>one</p>');
    expect(a2!.path).toBe('/tmp/shot.png');
    const calls = t.calls();
    expect(calls.map((c) => [c.content.tool, c.rejected, c.links])).toEqual([
      ['submit_artifact', false, ['builder', 'A1-1']],
      ['submit_artifact', false, ['builder', 'A2-1']],
    ]);
    expect(a1!.entry).toBe(calls[0]!.seq);
    // The file changes after: the snapshot does not; submitted again it is a new version.
    t.device.write('/work/app/report.html', '<p>two</p>');
    expect(new TextDecoder().decode(t.files.read(t.id, a1!.fileId))).toBe('<p>one</p>');
    expect((await t.submit({ path: 'report.html', title: 'Report' })).ok).toBe(true);
    expect(t.w.coordinators.artifacts(t.id).map((a) => [a.n, a.version])).toEqual([
      [1, 1],
      [2, 1],
      [1, 2],
    ]);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'ready' });
    expect(t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.content.artifacts).toMatchObject([
      { id: 'A2-1' },
      { id: 'A1-2' },
    ]);
  });

  it('refuses with the reason and the next step, a rejected call and no Artifact', async () => {
    const t = await world();
    t.device.dirs.add('/work/app/dir');
    t.device.write('/work/app/big.bin', 'x');
    const refused: [object, string][] = [
      [{ path: 'missing.md', title: 'x' }, artifactRefusalText({ kind: 'path_not_found' })],
      [{ path: 'dir', title: 'x' }, artifactRefusalText({ kind: 'not_a_file' })],
      [{ path: '~/x.md', title: 'x' }, artifactRefusalText({ kind: 'home_unknown' })],
    ];
    for (const [args, reason] of refused) expect(await t.submit(args)).toEqual({ ok: false, reason });
    for (const [code, kind] of [
      ['too_large', 'too_large'],
      ['changed', 'changed'],
      ['unreachable', 'unreachable'],
      ['timeout', 'timeout'],
      ['unreadable', 'unreadable'],
      ['internal_error', 'unreadable'],
    ] as const) {
      t.device.fail('read', code);
      const reason = artifactRefusalText(kind === 'too_large' ? { kind, maxBytes: 16 * 1024 * 1024 } : { kind });
      expect(await t.submit({ path: 'big.bin', title: 'x' })).toEqual({ ok: false, reason });
    }
    expect(t.artifacts()).toEqual([]);
    expect(t.calls().map((c) => [c.rejected, c.content.rejection])).toEqual(
      [
        ...refused.map(([, r]) => r),
        ...['too_large', 'changed', 'unreachable', 'timeout', 'unreadable', 'unreadable'].map((k) =>
          artifactRefusalText(k === 'too_large' ? { kind: k, maxBytes: 16 * 1024 * 1024 } : { kind: k as 'changed' }),
        ),
      ].map((r) => [true, r]),
    );
    // Wrong arguments: refused before anything is read.
    expect((await t.submit({ path: '' })).ok).toBe(false);
    expect(t.device.count('read')).toBe(6 + 2);
  });

  it('resolves ~/ with the device home', async () => {
    const t = await world({ deviceHome: '/Users/me' });
    t.device.write('/Users/me/notes/a.md', '# a');
    expect((await t.submit({ path: '~/notes/a.md', title: 'Notes' })).ok).toBe(true);
    expect(t.artifacts()[0]!.path).toBe('/Users/me/notes/a.md');
  });

  it('is every Worker’s and not the Router’s; the synchronous callTool does not run it', async () => {
    const t = await world();
    const names = (session: string) =>
      t.w.coordinators.toolsFor({ coordinatorId: t.id, sessionId: session }).map((tool) => tool.name);
    expect(names(t.sid)).toContain('submit_artifact');
    expect(names(t.caller.sessionId)).not.toContain('submit_artifact');
    const description = t.w.coordinators
      .toolsFor({ coordinatorId: t.id, sessionId: t.sid })
      .find((x) => x.name === 'submit_artifact')!.description;
    expect(description).not.toContain('Tasks you changed');
    expect(await t.w.coordinators.callToolAsync(t.caller, 'submit_artifact', { path: '/a', title: 'a' })).toMatchObject(
      { ok: false },
    );
    expect(t.w.thread(t.id).at(-1)).toMatchObject({ kind: 'router.call', rejected: true });
    t.device.write('/work/app/a.md', 'a');
    expect(() =>
      t.w.coordinators.callTool({ coordinatorId: t.id, sessionId: t.sid }, 'submit_artifact', {
        path: 'a.md',
        title: 'a',
      }),
    ).toThrow();
  });

  it('writes nothing when the coordinator ends or the session is replaced while the file is read', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.hold('read');
    const ended = t.submit({ path: 'a.md', title: 'a' });
    await t.w.settle();
    updateCoordinator(t.w.db, t.id, { status: 'ended' });
    t.device.release('read');
    expect(await ended).toMatchObject({ ok: false });
    updateCoordinator(t.w.db, t.id, { status: 'open' });
    t.device.hold('read');
    const replaced = t.submit({ path: 'a.md', title: 'a' });
    await t.w.settle();
    t.w.db
      .update(crdWorkerSessions)
      .set({ endedAt: t.w.clock.now().toISOString() })
      .where(eq(crdWorkerSessions.sessionId, t.sid))
      .run();
    t.device.release('read');
    expect(await replaced).toMatchObject({ ok: false, reason: expect.stringContaining('replaced') });
    expect(t.calls()).toEqual([]);
    expect(t.artifacts()).toEqual([]);
    expect(t.files.stored.size).toBe(0);
  });

  it('the same file submitted again in the same turn is the Artifact it already made', async () => {
    const t = await world();
    t.device.write('/work/app/r.md', 'one');
    const first = await t.submit({ path: 'r.md', title: 'Report' });
    expect(await t.submit({ path: '/work/app/r.md', title: 'Report' })).toEqual(first);
    expect(t.artifacts().map((a) => a.n)).toEqual([1]);
    expect(t.calls().map((c) => c.links)).toEqual([
      ['builder', 'A1-1'],
      ['builder', 'A1-1'],
    ]);
    // Another title, other content, or a later turn: a new one.
    expect((await t.submit({ path: 'r.md', title: 'Other' })).ok).toBe(true);
    t.device.write('/work/app/r.md', 'two');
    expect((await t.submit({ path: 'r.md', title: 'Report' })).ok).toBe(true);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'done' });
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'again' });
    expect((await t.submit({ path: 'r.md', title: 'Report' })).ok).toBe(true);
    expect(t.artifacts().map((a) => a.version)).toEqual([1, 2, 3, 4]);
  });

  it('a submission that ends after its turn did keeps the turn it was made in', async () => {
    const t = await world();
    t.device.write('/work/app/r.md', 'one');
    const turn = workerTurn(t.w.host, t.w.db, t.sid);
    t.device.hold('read');
    const late = t.submit({ path: 'r.md', title: 'Report' });
    await t.w.settle();
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'interrupted' });
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'next' });
    expect(workerTurn(t.w.host, t.w.db, t.sid)).not.toBe(turn);
    t.device.release('read');
    expect((await late).ok).toBe(true);
    expect(t.artifacts()[0]!.turn).toBe(turn);
    expect(t.calls()[0]!.turn).toBe(turn);
  });

  it('a JSON-RPC batch over MCP runs its calls one after another', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.write('/work/app/b.md', 'b');
    t.device.hold('read');
    const call = (id: number, path: string) => ({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'submit_artifact', arguments: { kind: 'other', path, title: path } },
    });
    const worker = { who: 'worker', name: 'builder', role: 'advisor' } as const;
    const out = t.w.coordinators.mcp(t.id, worker, t.sid, [call(1, 'a.md'), call(2, 'b.md')]);
    await t.w.settle();
    expect(t.device.count('read')).toBe(1);
    t.device.release('read');
    expect(await out).toMatchObject([
      { id: 1, result: { isError: false } },
      { id: 2, result: { isError: false } },
    ]);
    expect(t.artifacts().map((a) => a.path)).toEqual(['/work/app/a.md', '/work/app/b.md']);
  });

  it('mcp() itself runs a batch in order: a call after a waiting one waits too, whatever the tool (S4)', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.hold('read');
    const worker = { who: 'worker', name: 'builder', role: 'advisor' } as const;
    const out = t.w.coordinators.mcp(t.id, worker, t.sid, [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'submit_artifact', arguments: { kind: 'other', path: 'a.md', title: 'a' } },
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_task', arguments: {} } },
    ]);
    await t.w.settle();
    expect(t.calls()).toEqual([]);
    t.device.release('read');
    await out;
    expect(t.calls().map((c) => c.content.tool)).toEqual(['submit_artifact', 'create_task']);
  });

  it('a call queued behind another in the same session counts its time from when it came (S4)', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.write('/work/app/b.md', 'b');
    t.device.hold('read');
    const first = t.submit({ path: 'a.md', title: 'a' });
    const second = t.submit({ path: 'b.md', title: 'b' });
    await t.w.settle();
    t.w.clock.advance(20_000);
    t.device.release('read');
    await first;
    await second;
    expect(t.device.deadlines()).toEqual([30_000, 10_000]);
  });

  it('a host that cannot keep the bytes: the call is rejected and no Artifact stays', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.files.broken = true;
    expect((await t.submit({ path: 'a.md', title: 'a' })).ok).toBe(false);
    expect(t.artifacts()).toEqual([]);
    expect(t.calls().map((c) => c.rejected)).toEqual([true]);
  });
});

describe('the turn’s artifacts and reading them', () => {
  it('the turn_end lists those submitted this turn in order, the batch a line each; list, read and read_status', async () => {
    const t = await world();
    t.device.write('/work/app/one.html', '1');
    t.device.write('/work/app/two.md', '2');
    expect((await t.submit({ path: 'one.html', title: 'First page' })).ok).toBe(true);
    expect((await t.submit({ path: 'missing', title: 'x' })).ok).toBe(false);
    expect((await t.submit({ path: 'two.md', title: 'Plan' })).ok).toBe(true);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Done: A1 and A2.' });
    const end = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    expect(end.content.artifacts).toEqual([
      { id: 'A1-1', title: 'First page', path: '/work/app/one.html' },
      { id: 'A2-1', title: 'Plan', path: '/work/app/two.md' },
    ]);
    expect(end.links).toEqual(expect.arrayContaining(['A1-1', 'A2-1']));
    const batch = entryBody(t.w.db, end, 6000);
    expect(batch).toContain('Artifacts:\nA1-1 First page: /work/app/one.html\nA2-1 Plan: /work/app/two.md');

    const list = t.routerCall('list', { what: 'artifacts' });
    expect(list).toMatchObject({
      ok: true,
      text: expect.stringMatching(/^A2-1 Plan · builder · .*\nA1-1 First page · builder/),
    });
    const read = t.routerCall('read', { id: 'A1-1' });
    expect(read).toMatchObject({ ok: true });
    if (read.ok) {
      expect(read.text).toContain('/work/app/one.html');
      expect(read.text).toContain('E:' + end.seq);
      expect(read.text).not.toContain('\n1\n');
    }
    expect(t.routerCall('read', { id: 'A9' }).ok).toBe(false);
    const status = t.routerCall('read_status', {});
    expect(status.ok && status.text).toContain('## artifacts\nA2-1 Plan · builder');
    expect(t.routerCall('record_decision', { chose: 'use A1-1', why: 'w', links: ['A1-1'] }).ok).toBe(true);
    expect(t.routerCall('record_decision', { chose: 'x', why: 'w', links: ['A9'] }).ok).toBe(false);
    expect(t.routerCall('open_flag', { title: 'f', impact: 'i', blocking: false, links: ['A9'] }).ok).toBe(false);
  });

  it('keeps source submissions and question references, never IDs only in Worker or Router prose', async () => {
    const t = await world();
    for (const path of ['old.md', 'older.md', 'impact.md', 'option.md', 'description.md']) {
      t.device.write('/work/app/' + path, path);
      expect((await t.submit({ path, title: path })).ok).toBe(true);
    }
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'First draft.' });
    t.router.play();
    await t.w.settle();
    expect(t.routerCall('message_worker', { name: 'builder', message: 'Revise' }).ok).toBe(true);
    await t.w.settle();
    t.device.write('/work/app/new.md', 'new');
    expect((await t.submit({ path: 'new.md', title: 'Revision' })).ok).toBe(true);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Replaces A1.' });
    t.router.play();
    await t.w.settle();
    const worker = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    const questions = [
      {
        question: 'Use revision?',
        impact: 'See A3',
        options: [{ name: 'A4' }, { name: 'other', description: 'see A5' }],
        recommend: 'A4',
      },
    ];
    expect(t.routerCall('ask_user', { questions }).ok).toBe(true);
    expect(t.routerCall('ask_user', { questions, for_worker: 'builder' }).ok).toBe(true);
    expect(t.w.coordinators.questions(t.id)[1]!.links).toContain('E:' + worker.seq);
    t.router.play({ end: { replied: 'Earlier work in A2.' } });
    await t.w.settle();
    const router = t.w.thread(t.id).findLast((e) => e.kind === 'router.turn_end')!;
    const refs = t.w.coordinators.questionReferences(t.id);
    for (const n of [1, 2]) {
      expect(refs.get(n)).toEqual({
        sources: ['E:' + worker.seq, 'E:' + router.seq],
        materials: ['A6-1', 'A3-1', 'A4-1', 'A5-1'],
        about: { worker: 'builder', task: null },
      });
    }
  });

  it('materials: the Artifacts of the reply asked after and those the words name; evidence of a done Task', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.write('/work/app/b.md', 'b');
    expect((await t.submit({ path: 'a.md', title: 'A' })).ok).toBe(true);
    expect((await t.submit({ path: 'b.md', title: 'B' })).ok).toBe(true);
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Both ready.' });
    const reply = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    t.w.db
      .update(crdEntries)
      .set({ inBatch: 1 })
      .where(and(eq(crdEntries.coordinatorId, t.id), eq(crdEntries.seq, reply.seq)))
      .run();
    expect(
      t.routerCall('ask_user', {
        questions: [
          {
            question: 'Which, A2 or A1 on A4 paper or A9?',
            impact: 'i',
            options: [{ name: 'A2' }, { name: 'other', description: 'see A1' }],
            recommend: 'A2',
          },
        ],
      }).ok,
    ).toBe(true);
    const before = t.w.coordinators.questionReferences(t.id).get(1)!;
    expect(before.sources).toEqual(['E:' + reply.seq]);
    expect(before.materials).toEqual(['A1-1', 'A2-1']);
    expect(t.routerCall('create_task', { title: 'T', content: 'c' }).ok).toBe(true);
    expect(t.w.coordinators.taskEvidence(t.id).get(1)).toEqual([]);
    t.router.play({ end: { replied: 'Read A1 and A9.' } });
    await t.w.settle();
    const end = t.w.thread(t.id).findLast((entry) => entry.kind === 'router.turn_end')!;
    const after = t.w.coordinators.questionReferences(t.id).get(1)!;
    expect(after.sources).toEqual(['E:' + reply.seq, 'E:' + end.seq]);
    expect(after.materials).toEqual(before.materials);
  });
});

describe('the files a reply mentions', () => {
  it('does not flag a document included in the snapshot as missing', async () => {
    const t = await world();
    t.device.write('/work/app/index.md', '[Spec](spec.md)');
    t.device.write('/work/app/spec.md', 'draft');
    expect((await t.submit({ path: 'index.md', title: 'Plan' })).ok).toBe(true);
    t.w.clock.advance(5000);
    const stat = t.device.statFile.bind(t.device);
    t.device.statFile = async (id, path) => {
      const result = await stat(id, path);
      if (result.ok) result.value.modifiedAt = t.w.clock.now().toISOString();
      return result;
    };
    t.router.play();
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'See ./spec.md' });
    await t.w.settle();
    expect(t.w.batches(t.id)[1]!.text).not.toContain('Documents without an Artifact');
  });

  it('waits for stat and sends only missing documents before later user words', async () => {
    const t = await world();
    const names = ['draft.MD', 'new.html', 'old.pdf', 'code.ts', 'view.png', 'done.docx', 'copy.md'];
    for (const name of [...names, 'other/copy.md']) t.device.write('/work/app/' + name, 'a');
    for (const path of ['draft.MD', 'done.docx', 'other/copy.md'])
      expect((await t.submit({ path, title: path })).ok).toBe(true);
    expect((await t.submit({ path: 'draft.MD', title: 'Revision' })).ok).toBe(true);
    t.device.write('/work/app/draft.MD', 'ab');
    t.w.clock.advance(5000);
    const stat = t.device.statFile.bind(t.device);
    t.device.statFile = async (id, path) => {
      const result = await stat(id, path);
      if (result.ok)
        result.value.modifiedAt = path.endsWith('old.pdf') ? '2025-01-01T00:00:00Z' : t.w.clock.now().toISOString();
      return result;
    };
    t.router.play();
    t.device.hold('stat');
    await t.w.turn(t.id, { sessionId: t.sid, reply: names.map((name) => './' + name).join(' ') });
    t.w.say(t.id, 'later words');
    await t.w.settle();
    expect(t.w.batches(t.id)).toHaveLength(1);
    t.device.release('stat');
    await t.w.settle();
    const text = t.w.batches(t.id)[1]!.text;
    expect(text.indexOf('later words')).toBeGreaterThan(text.indexOf('Documents without'));
    expect(text.split('\n').find((line) => line.startsWith('Documents without'))).toBe(
      'Documents without an Artifact: /work/app/draft.MD (A1-2 is an earlier version), /work/app/new.html',
    );
    await expect(text).toMatchFileSnapshot('./messages/unsubmitted.txt');
  });

  it('shares one timeout and discards late results even on the last path', async () => {
    const t = await world();
    t.router.play();
    const budgets: number[] = [];
    t.device.statFile = async (_id, _path, options?: { timeoutMs?: number }) => {
      budgets.push(options?.timeoutMs ?? 0);
      t.w.clock.advance(1600);
      return { ok: true, value: { size: 100, modifiedAt: t.w.clock.now().toISOString() } };
    };
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'See ./plan.markdown ./draft.htm' });
    expect(budgets).toEqual([3000, 1400]);
    expect(t.w.batches(t.id)[1]!.text).not.toContain('Documents without');
  });

  for (const failure of ['timeout', 'unreachable', 'throw'] as const) {
    it('releases delivery and schedules retry on ' + failure, async () => {
      const t = await world();
      t.router.play();
      let attempts = 0;
      const stat = t.device.statFile.bind(t.device);
      if (failure !== 'throw') t.device.fail('stat', failure);
      t.device.statFile = async (id, path) => {
        if (++attempts === 1 && failure === 'throw') throw Error('offline');
        return stat(id, path);
      };
      await t.w.turn(t.id, { sessionId: t.sid, reply: 'See ./draft.md' });
      await t.w.tick(1000);
      expect(attempts).toBe(1);
      expect(t.w.batches(t.id)[1]!.text).toContain('See ./draft.md');
      expect(t.w.batches(t.id)[1]!.text).not.toContain('Documents without');
      await t.w.tick(60000);
      expect(attempts).toBe(2);
      expect(t.w.batches(t.id)).toHaveLength(2);
    });
  }

  it('records only the files, points at the latest Artifact of the same path, and holds the watermark until looked up', async () => {
    const t = await world();
    t.device.write('/work/app/out.html', 'x');
    t.device.write('/work/app/plan.md', 'p');
    t.device.dirs.add('/work/app/dir');
    expect((await t.submit({ path: 'plan.md', title: 'Plan' })).ok).toBe(true);
    t.device.write('/work/app/plan.md', 'p2');
    expect((await t.submit({ path: 'plan.md', title: 'Plan' })).ok).toBe(true);
    t.device.hold('stat');
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'See `out.html`, ./dir/, ./gone.md and [plan](plan.md).' });
    const end = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!;
    expect(end.filesCheckedAt).toBeNull();
    // Even once everything is sent, the reply holds the watermark until its paths are looked up.
    t.w.db.update(crdBatches).set({ state: 'done' }).where(eq(crdBatches.coordinatorId, t.id)).run();
    t.w.db
      .update(crdEntries)
      .set({ inBatch: 99 })
      .where(and(eq(crdEntries.coordinatorId, t.id), isNull(crdEntries.inBatch)))
      .run();
    expect(t.w.coordinators.threadState(t.id).stableSeq).toBe(end.seq - 1);
    t.device.release('stat');
    await t.w.settle();
    const files = t.w.coordinators.entryFiles(t.id, [end.seq]).replyFiles.get(end.seq);
    expect(files?.map((f) => [f.n, f.path, f.artifact, f.artifactVersion])).toEqual([
      [1, '/work/app/out.html', null, null],
      [2, '/work/app/plan.md', 1, 2],
    ]);
    expect(t.w.coordinators.replyFile(t.id, 2)?.path).toBe('/work/app/plan.md');
    expect(t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.filesCheckedAt).not.toBeNull();
    expect(t.w.coordinators.threadState(t.id).stableSeq).toBeGreaterThanOrEqual(end.seq);
  });

  it('a reply with no path is looked up when written; one that cannot reach the device is tried again, then given up on', async () => {
    const t = await world();
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Nothing to show.' });
    expect(t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.filesCheckedAt).not.toBeNull();
    t.device.write('/work/app/a.md', 'a');
    t.device.fail('stat', 'unreachable');
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Wrote ./a.md' });
    const seq = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.seq;
    expect(t.device.count('stat')).toBe(1);
    await t.w.tick(1_000);
    expect(t.device.count('stat')).toBe(1);
    await t.w.tick(60_000);
    expect(t.device.count('stat')).toBe(2);
    expect(
      t.w.coordinators
        .entryFiles(t.id, [seq])
        .replyFiles.get(seq)
        ?.map((f) => f.path),
    ).toEqual(['/work/app/a.md']);

    t.device.fail('stat', ...Array(50).fill('unreachable'));
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Wrote ./b.md' });
    const later = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.seq;
    await t.w.tick(25 * 60 * 60 * 1000);
    const row = t.w.thread(t.id).find((e) => e.seq === later)!;
    expect(row.filesCheckedAt).not.toBeNull();
    expect(t.w.coordinators.entryFiles(t.id, [later]).replyFiles.get(later)).toBeUndefined();
  });

  it('looked up after a restart, and only once', async () => {
    const t = await world();
    t.device.write('/work/app/a.md', 'a');
    t.device.hold('stat');
    await t.w.turn(t.id, { sessionId: t.sid, reply: 'Wrote ./a.md' });
    const seq = t.w.thread(t.id).findLast((e) => e.kind === 'worker.turn_end')!.seq;
    t.router.play();
    await t.w.settle();
    expect(t.w.batches(t.id)).toHaveLength(1);
    t.w.restart();
    t.device.release('stat');
    await t.w.settle();
    await t.w.tick(120_000);
    expect(t.w.batches(t.id)).toHaveLength(2);
    expect(
      t.w.coordinators
        .entryFiles(t.id, [seq])
        .replyFiles.get(seq)
        ?.map((f) => f.path),
    ).toEqual(['/work/app/a.md']);
  });
});

it('round trips positive Artifact numbers and versions, with an explicit first version alias', () => {
  const positive = fc.integer({ min: 1 });
  fc.assert(
    fc.property(positive, positive, (n, version) => {
      const id = artifactId(n, version);
      expect(parseArtifactId(id)).toEqual({ n, version });
      expect(parseArtifactId(artifactId(n, 1))).toEqual({ n, version: 1 });
    }),
    { seed: 7601 },
  );
  for (const id of ['A0', 'A01', 'A2-0', 'A2-01', 'A2-2x', 'A2-2-3', 'A9007199254740993'])
    expect(parseArtifactId(id)).toBeUndefined();
});

it('allocates consecutive versions and reads the latest by number, even on reverting in the same turn', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 12 }), async (paths) => {
      const t = await world();
      const versions = new Map<number, number>();
      const read = (id: string) => t.w.coordinators.callTool({ coordinatorId: t.id, sessionId: t.sid }, 'read', { id });
      for (const key of paths) {
        const path = key + '.md';
        const version = (versions.get(key) ?? 0) + 1;
        versions.set(key, version);
        const n = [...versions.keys()].indexOf(key) + 1;
        t.device.write('/work/app/' + path, String(version % 2));
        const result = await t.submit({ path, title: path });
        expect(result.ok && result.text.split('.')[0]).toBe(artifactId(n, version));
        expect(read('A' + n)).toEqual(read(artifactId(n, version)));
      }
      expect(t.artifacts()).toHaveLength(paths.length);
    }),
    { numRuns: runs(16), examples: [[[1, 1, 1]]] },
  );
});

it('shares versions across Workers, pins turn links, questions and Router links, and scopes versions by Coordinator', async () => {
  const t = await world();
  const { w, id, routerCall: call } = t;
  const args = { path: 'a.md', title: 'First' };
  t.device.write('/work/app/a.md', 'a');
  await t.submit(args);
  expect(call('open_worker', { name: 'writer', message: 'go' }).ok).toBe(true);
  await w.settle();
  const writer = currentSession(w.db, id, 'writer')!.sessionId;
  expect(await t.submit({ ...args, title: 'Second' }, writer)).toMatchObject({
    text: expect.stringMatching(/^A1-2.*A1-1/),
  });
  await w.turn(id, { sessionId: t.sid, reply: 'ready' });
  const turn = w.thread(id).findLast((e) => e.kind === 'worker.turn_end')!;
  expect(turn.content.artifacts).toMatchObject([{ id: 'A1-1' }]);
  expect(entryBody(w.db, turn, 6000)).toContain('A1-1 First');
  t.router.play();
  await w.settle();
  const ask = (question: string) =>
    call('ask_user', {
      for_worker: 'builder',
      questions: [{ question, impact: 'i', options: [{ name: 'yes' }, { name: 'no' }], recommend: 'yes' }],
    });
  expect(ask('OK?')).toMatchObject({ ok: true });
  expect(ask('A1-1 or A1?')).toMatchObject({ ok: true });
  expect(ask('Only A1-1?')).toMatchObject({ ok: true });
  for (const [tool, fields] of [
    ['record_decision', { chose: 'use', why: 'w' }],
    ['open_flag', { title: 'f', impact: 'i', blocking: false }],
  ] as const) {
    for (const ref of ['A1', 'A1-7'])
      expect(call(tool, { ...fields, links: [ref] })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/A1-1.*A1-2.*latest.*A1-2/i),
      });
    expect(call(tool, { ...fields, links: ['A1-2', 'A1-1', 'A1-2'] }).ok).toBe(true);
  }
  w.clock.advance(100);
  expect(await t.submit({ ...args, title: 'Third' })).toMatchObject({ text: expect.stringMatching(/^A1-3.*A1-2/) });
  const refs = w.coordinators.questionReferences(id);
  expect(refs.get(1)?.materials).toEqual(['A1-2']);
  expect(refs.get(2)?.materials.toSorted()).toEqual(['A1-1', 'A1-2']);
  expect(refs.get(3)?.materials).toEqual(['A1-1']);
  for (const row of [w.coordinators.decisions(id)[0], w.coordinators.flags(id)[0]])
    expect(row?.links).toEqual(['A1-2', 'A1-1', 'A1-2']);
  for (const result of [call('list', { what: 'artifacts' }), call('read_status', {})]) {
    expect(result.ok && result.text).toMatch(/A1-3 Third .*3 versions/);
    expect(result.ok && result.text).not.toContain('A1-2 Second');
  }
  const read = (id: string) => call('read', { id });
  for (const key of ['D1', 'F1']) expect(read(key)).toMatchObject({ text: expect.stringContaining('A1-1') });
  const latest = read('A1');
  expect(latest).toMatchObject({ ok: true, text: expect.stringMatching(/^A1-3[\s\S]*Third/) });
  expect(w.thread(id).at(-1)).toMatchObject({ links: ['A1-3'], content: { returned: ['A1-3'] } });
  expect(read('A1-9')).toMatchObject({
    ok: false,
    reason: expect.stringMatching(/A1-1.*A1-2.*A1-3.*latest.*A1-3/i),
  });
  expect(read('A1-2')).toMatchObject({ text: expect.stringMatching(/Second[\s\S]*versions: 3[\s\S]*latest: A1-3/) });
  expect(read('A1-1')).toMatchObject({ text: expect.not.stringContaining('Second') });
  const other = w.create();
  w.say(other, 'start');
  await w.settle();
  const caller = t.router.unplayed().find((x) => x.coordinatorId === other)!;
  expect(w.coordinators.callTool(caller, 'open_worker', { name: 'writer', message: 'go' }).ok).toBe(true);
  await w.settle();
  const sessionId = currentSession(w.db, other, 'writer')!.sessionId;
  expect(
    await w.coordinators.callToolAsync({ coordinatorId: other, sessionId }, 'submit_artifact', {
      kind: 'other',
      ...args,
    }),
  ).toMatchObject({ text: expect.stringMatching(/^A1-1\./) });
});

it('shows one current Artifact in recap and accepts every existing version in refs', async () => {
  const t = await world();
  t.device.write('/work/app/file.md', 'a');
  for (const title of ['First', 'Second']) await t.submit({ path: 'file.md', title });
  t.router.play();
  t.w.say(t.id, '/recap');
  await t.w.settle();
  const material = t.routerCall('get_recap_materials', {});
  expect(material.ok && material.text).toContain('A1-2 ');
  expect(material.ok && material.text).not.toContain('A1 ');
  const write = (...refs: string[]) => t.routerCall('write_recap', { headline: 'news', outcome: { text: 'ok', refs } });
  for (const ref of ['A1', 'A1-9'])
    expect(write(ref)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/A1-1.*A1-2.*latest.*A1-2/i),
    });
  expect(write('A1-1', 'A1-2').ok).toBe(true);
});

it('extends the highest historical number when the same path used to have multiple IDs', async () => {
  const t = await world();
  t.device.write('/work/app/a.md', 'a');
  t.device.write('/work/app/b.md', 'b');
  await t.submit({ path: 'a.md', title: 'A' });
  await t.submit({ path: 'b.md', title: 'B' });
  t.w.db.update(crdArtifacts).set({ path: '/work/app/a.md' }).where(eq(crdArtifacts.n, 2)).run();
  expect(await t.submit({ path: 'a.md', title: 'New' })).toMatchObject({ text: expect.stringMatching(/^A2-2\./) });
  expect(t.routerCall('list', { what: 'artifacts' })).toMatchObject({
    text: expect.stringMatching(/^A2-2 New [^\n]+$/),
  });
  expect(t.routerCall('read', { id: 'A1-1' })).toMatchObject({ text: expect.stringContaining('title: A') });
});
