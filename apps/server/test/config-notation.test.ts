// After the update to the version that reads an effort after a colon, the Server turns the coordinator.yaml files of its
// Mac, once (src/domain/config-notation.ts; kb/plans/2026-12-25-pi-support/notation.md「什么时候换」). What is turned in a
// file and what is not: packages/coordinator/test/preference/rewrite-models.property.test.ts.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { crdSettings } from '@vibench/coordinator';
import { eq } from 'drizzle-orm';
import type { Config } from '../src/config.ts';
import { coordinatorConfigRewrite, projects } from '../src/db/schema.ts';
import { ConfigNotation } from '../src/domain/config-notation.ts';
import { deviceId, hello, inspect } from './support/coordinator.ts';
import type { FakeDispatcher, ScriptedName } from './support/fake-dispatcher.ts';
import { removeAfter, startFileTestServer, type TestServer } from './support/harness.ts';
import { waitFor } from './support/wait.ts';

const HOME = '/Users/me';
const GLOBAL = HOME + '/.agents/coordinator.yaml';
const fileOf = (project: string) => `/Users/me/Code/${project}/.agents/coordinator.yaml`;
const VERSION = '1.6.0';

const text = (dispatcher: FakeDispatcher, path: string) => {
  const file = dispatcher.files.get(path);
  return file && Buffer.from(file.bytes).toString();
};
const write = (dispatcher: FakeDispatcher, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files))
    dispatcher.files.set(path, { bytes: Buffer.from(content), modifiedAt: new Date().toISOString() });
};
const paths = (dispatcher: FakeDispatcher, name: 'fs.replace' | 'fs.readBytes' | 'repo.validate') =>
  dispatcher.commandsNamed(name).map(({ payload }) => payload.path);
const failing = (name: ScriptedName, code: string) => ({
  kind: 'result',
  name,
  ok: false,
  error: { code, message: code },
});
const remaining = ({ runtime }: TestServer) => runtime.db.select().from(coordinatorConfigRewrite).get()?.remaining;

/** The Mac's Dispatcher, with what is on its disk. */
const connect = (server: TestServer, files: Record<string, string>, script?: (dispatcher: FakeDispatcher) => void) =>
  server.connectDispatcher({
    hello: { dispatcher: { ...hello.dispatcher, home: HOME, vibenchHome: HOME + '/.vibench' } },
    prepare: (dispatcher) => {
      dispatcher.ignore('device.check');
      dispatcher.replyWith('repo.status', 'result.repo.status');
      dispatcher.on('repo.validate', ({ name, payload: { path } }) => ({
        kind: 'result',
        name,
        ok: true,
        payload: { dir: path, gitRoot: path, currentBranch: 'main' },
      }));
      inspect(dispatcher);
      write(dispatcher, files);
      script?.(dispatcher);
    },
  });

function add(server: TestServer, ...names: string[]) {
  for (const name of names)
    server.runtime.db
      .insert(projects)
      .values({
        id: `prj_${name}`,
        deviceId,
        name,
        path: `/Users/me/Code/${name}`,
        createdAt: '2026-12-25T00:00:00.000Z',
      })
      .run();
}

/** A Server the upgrade has started and not confirmed yet, with Projects on its Mac. */
async function updated(
  files: Record<string, string>,
  names: string[] = [],
  { script, ...config }: Partial<Config> & { script?: (dispatcher: FakeDispatcher) => void } = {},
) {
  const dir = removeAfter(mkdtempSync(join(tmpdir(), 'vibench-colon-')));
  const marker = join(dir, 'upgrade.json');
  writeFileSync(marker, '{}');
  const database = join(dir, 'vibench.sqlite');
  const server = await startFileTestServer(
    database,
    { version: VERSION, heldBy: marker, localDispatcherId: deviceId, ...config },
    undefined,
    { heldPollMs: 5 },
  );
  const dispatcher = await connect(server, files, script);
  add(server, ...names);
  return {
    server,
    dispatcher,
    /** As the upgrade does once the new version is confirmed. */
    confirm: () => rmSync(marker),
    done: () => waitFor(() => remaining(server) ?? undefined, 'the files to be looked through'),
    /** The Server started once more on the same data; the disk is as the Dispatcher left it, or changed. */
    async restart(changed: Record<string, string> = {}, again?: (dispatcher: FakeDispatcher) => void) {
      await dispatcher.close();
      await server.close();
      const next = await startFileTestServer(database, { version: VERSION });
      const kept = Object.fromEntries([...dispatcher.files.keys()].map((path) => [path, text(dispatcher, path)!]));
      return { server: next, dispatcher: await connect(next, { ...kept, ...changed }, again) };
    },
  };
}

describe('work_hours', () => {
  it('模型记法已搬过且主机已有时段，只去掉旧字段', async () => {
    const before = 'router: {models: [opus/max], work_hours: []}';
    const { server, dispatcher, confirm } = await updated({ [GLOBAL]: before });
    const day = [{ from: '00:00', rest: null }];
    const { db } = server.runtime;
    db.update(coordinatorConfigRewrite).set({ remaining: [] }).run();
    db.insert(crdSettings).values({ id: 1, day }).run();
    confirm();
    await waitFor(() => db.select().from(coordinatorConfigRewrite).get()?.hoursRemaining ?? undefined, 'hours');
    await server.api.login();
    expect((await server.api.get('/api/autopilot')).body.day).toEqual(day);
    expect(text(dispatcher, GLOBAL)).toBe('router: {models: [opus/max]}');
  });

  it('只搬全局，保留注释和其他字节，项目里只删，第二次启动不再改', async () => {
    const before = '\uFEFF# 我的\r\ncoordinator:\r\n  work_hours: ["22:00-02:00"] # 夜班\r\n  notify: true\r\n';
    const project = 'coordinator: {work_hours: [], notify: false}';
    const { server, dispatcher, confirm, done, restart } = await updated(
      { [GLOBAL]: before, [fileOf('one')]: project },
      ['one'],
    );
    confirm();
    await done();
    expect(text(dispatcher, GLOBAL)).toBe(before.replace('work_hours: ["22:00-02:00"] ', ''));
    expect(text(dispatcher, fileOf('one'))).toBe('coordinator: {notify: false}');
    const day = [
      { from: '02:00', rest: 'off' },
      { from: '22:00', rest: null },
    ];
    await server.api.login();
    expect((await server.api.get('/api/autopilot')).body.day).toEqual(day);
    const again = await restart({ [GLOBAL]: before });
    await again.server.api.login();
    expect((await again.server.api.get('/api/autopilot')).body.day).toEqual(day);
    expect((await again.server.api.get('/api/deck/preference?projectId=prj_one')).body).toSatisfy((body: unknown) =>
      JSON.stringify(body).includes('autopilot 和工作时段'),
    );
    expect(paths(again.dispatcher, 'fs.replace')).toEqual([]);
  });

  it('只有项目设过，主机继续用默认时段', async () => {
    const { server, dispatcher, confirm, done } = await updated(
      {
        [GLOBAL]: 'coordinator: {notify: true}',
        [fileOf('one')]: 'coordinator:\n  work_hours: []\n',
      },
      ['one'],
    );
    confirm();
    await done();
    expect(paths(dispatcher, 'fs.replace')).toEqual([fileOf('one')]);
    await server.api.login();
    expect((await server.api.get('/api/autopilot')).body.day).toHaveLength(4);
  });
});

describe('更新确认以后换一次', () => {
  it('门没开，一个命令都不发；开了以后换全局的和每个项目的，别的字节不动', async () => {
    const own =
      '\uFEFF# 我的\r\ncoordinator: { models: ["opus/high", sonnet] } # opus/high\r\nworker:\r\n  models:\r\n    - codex/sol/high\r\n';
    const { server, dispatcher, confirm, done } = await updated(
      {
        [GLOBAL]: own,
        [fileOf('one')]: 'worker: {models: [sol/high]}',
        [fileOf('gone')]: 'worker: {models: [sol/high]}',
      },
      ['one', 'none', 'gone'],
    );
    server.runtime.db
      .update(projects)
      .set({ deletedAt: '2026-12-25T01:00:00.000Z' })
      .where(eq(projects.id, 'prj_gone'))
      .run();
    await dispatcher.heartbeat();
    for (const name of ['repo.validate', 'fs.readBytes', 'fs.replace'] as const)
      expect(paths(dispatcher, name)).toEqual([]);
    expect(remaining(server)).toBeNull();

    confirm();
    expect(await done()).toEqual([]);
    expect(text(dispatcher, GLOBAL)).toBe(own.replace('"opus/high"', '"opus:high"').replace('sol/high', 'sol:high'));
    expect(text(dispatcher, fileOf('one'))).toBe('worker: {models: [sol:high]}');
    expect(paths(dispatcher, 'fs.replace').sort()).toEqual([fileOf('one'), GLOBAL].sort());
    // Not the deleted one: it is asked for nothing.
    expect(paths(dispatcher, 'repo.validate').sort()).toEqual(['/Users/me/Code/none', '/Users/me/Code/one']);
    expect(dispatcher.files.has(fileOf('none'))).toBe(false);
  });

  it('换完就不再看：重启以后新写的斜线、后来加的项目都不换', async () => {
    const { confirm, done, restart } = await updated({ [GLOBAL]: 'worker: {models: [opus/high]}' });
    confirm();
    await done();
    const again = 'worker: {models: [opus:high, sonnet/high]}';
    const { server, dispatcher } = await restart({ [GLOBAL]: again, [fileOf('later')]: again });
    add(server, 'later');
    const { body } = await server.api.get('/api/deck/preference?projectId=prj_later');
    expect(body.preference.worker.models[1]).toEqual({ text: 'sonnet/high', choice: null, problem: 'slash_effort' });
    expect(paths(dispatcher, 'fs.replace')).toEqual([]);
    expect([text(dispatcher, GLOBAL), text(dispatcher, fileOf('later'))]).toEqual([again, again]);
  });

  it('两次之间被人改过：重新读再换，不盖掉别人写的', async () => {
    const theirs = 'worker: {models: [opus/high]}\nguidelines: 刚写的';
    let times = 0;
    const { dispatcher, confirm, done } = await updated({ [GLOBAL]: 'worker: {models: [opus/high]}' }, [], {
      script: (device) => {
        const replace = device.hold('fs.replace');
        void device.waitForCommand('fs.replace').then(() => {
          times += 1;
          write(device, { [GLOBAL]: theirs });
          replace();
        });
      },
    });
    confirm();
    expect(await done()).toEqual([]);
    expect(times).toBe(1);
    expect(paths(dispatcher, 'fs.replace')).toHaveLength(2);
    expect(text(dispatcher, GLOBAL)).toBe(theirs.replace('/high', ':high'));
  });

  it('总是被人改：三次以后留到下次启动', async () => {
    const { dispatcher, confirm, done } = await updated({ [GLOBAL]: 'worker: {models: [opus/high]}' }, [], {
      script: (device) => device.on('fs.replace', ({ name }) => failing(name, 'file_changed')),
    });
    confirm();
    expect(await done()).toEqual([{ path: GLOBAL, error: 'file_changed' }]);
    expect(paths(dispatcher, 'fs.replace')).toHaveLength(3);
  });

  it('格式错误的、认不出位置的不动，也不留给下次', async () => {
    const files = {
      [GLOBAL]: 'worker: {models: [opus/high]}\nroles: false',
      [fileOf('escaped')]: 'worker: {models: ["opus\\/high"]}',
    };
    const { dispatcher, confirm, done } = await updated(files, ['escaped']);
    confirm();
    expect(await done()).toEqual([]);
    expect(paths(dispatcher, 'fs.replace')).toEqual([]);
    for (const [path, content] of Object.entries(files)) expect(text(dispatcher, path)).toBe(content);
  });

  it('没写进去的留着，下次启动只试它；目录要授权的不去读', async () => {
    const old = 'worker: {models: [opus/high]}';
    const waits = (device: FakeDispatcher) =>
      device.on('repo.validate', ({ name, payload: { path } }) =>
        path.endsWith('/asked')
          ? failing(name, 'privacy_pending')
          : { kind: 'result', name, ok: false, error: { code: 'path_not_found', message: '' } },
      );
    const { server, dispatcher, confirm, done, restart } = await updated(
      { [GLOBAL]: old, [fileOf('locked')]: old, [fileOf('asked')]: old },
      ['locked', 'asked'],
      {
        script: (device) => {
          waits(device);
          device.on('fs.replace', ({ name, payload: { path, content } }) => {
            if (path === fileOf('locked')) return failing(name, 'internal');
            write(device, { [path]: content });
            return { kind: 'result', name, ok: true, payload: {} };
          });
        },
      },
    );
    confirm();
    const left = await done();
    expect(left).toHaveLength(2);
    expect(left).toEqual(
      expect.arrayContaining([
        { path: fileOf('locked'), error: 'internal' },
        { path: fileOf('asked'), error: 'privacy_pending' },
      ]),
    );
    expect(paths(dispatcher, 'fs.readBytes')).not.toContain(fileOf('asked'));
    expect(text(dispatcher, GLOBAL)).toBe('worker: {models: [opus:high]}');
    // Until then the entry is passed over, and the reason is there.
    await server.api.login();
    const { body } = await server.api.get('/api/deck/preference?projectId=prj_locked');
    expect(body.preference.worker.models[0].problem).toBe('slash_effort');

    const next = await restart({ [GLOBAL]: old });
    await waitFor(() => remaining(next.server)?.length === 0, 'the two to be turned');
    expect(paths(next.dispatcher, 'fs.replace').sort()).toEqual([fileOf('asked'), fileOf('locked')]);
    expect(text(next.dispatcher, fileOf('locked'))).toBe('worker: {models: [opus:high]}');
    expect(text(next.dispatcher, GLOBAL)).toBe(old);
  });

  it('换到一半断了线：接上以后换完', async () => {
    const old = 'worker: {models: [opus/high]}';
    const { server, dispatcher, confirm, done } = await updated({ [GLOBAL]: old }, [], {
      script: (device) => void device.hold('fs.replace'),
    });
    confirm();
    await dispatcher.waitForCommand('fs.replace');
    await dispatcher.close();
    expect(remaining(server)).toBeNull();
    const next = await connect(server, { [GLOBAL]: old });
    expect(await done()).toEqual([]);
    expect(text(next, GLOBAL)).toBe('worker: {models: [opus:high]}');
  });
});

describe('读配置要等它', () => {
  it('刚开门就读：等换完再读，选得出模型', async () => {
    let replace!: () => void;
    const { server, dispatcher, confirm } = await updated({ [GLOBAL]: 'router: {models: [opus/max]}' }, ['one'], {
      script: (device) => (replace = device.hold('fs.replace')),
    });
    confirm();
    await waitFor(async () => (await server.api.login()).status === 200, 'the doors to open');
    await dispatcher.waitForCommand('fs.replace');
    const ready = vi.spyOn(ConfigNotation.prototype, 'ready');
    const preview = server.api.get('/api/deck/preference?projectId=prj_one');
    await waitFor(() => ready.mock.calls.length > 0, 'the page to ask for the files');
    ready.mockRestore();
    // A look at the files would have come before the answer to this.
    await dispatcher.heartbeat();
    expect(dispatcher.commandsNamed('fs.stat')).toEqual([]);
    replace();
    expect((await preview).body.preference.router.models).toEqual([
      { text: 'opus:max', choice: { agent: 'claude', model: 'claude-opus-5-5', effort: 'max' }, problem: null },
    ]);
  });

  it('太久就不等了', async () => {
    const gateway = { localDeviceId: () => deviceId, sendCommand: () => new Promise(() => {}) };
    const { server } = await updated({});
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const notation = new ConfigNotation({
      db: server.runtime.db,
      gateway: gateway as never,
      version: VERSION,
      logger: log,
      waitMs: 1,
      importWorkHours: vi.fn(),
    });
    // Before the doors are open there is nothing to wait for.
    await notation.ready();
    notation.start();
    await notation.ready();
    expect(remaining(server)).toBeNull();
    notation.close();
  });
});

it('不是安装版：什么都不发，文件不动', async () => {
  const old = 'router: {models: [opus/max], work_hours: []}';
  const { server, dispatcher, confirm } = await updated({ [GLOBAL]: old }, ['one'], { version: undefined });
  confirm();
  await waitFor(async () => (await server.api.login()).status === 200, 'the doors to open');
  const { body } = await server.api.get('/api/deck/preference?projectId=prj_one');
  expect(body.preference.router.models).toEqual([{ text: 'opus/max', choice: null, problem: 'slash_effort' }]);
  // What the page reads, and nothing for the update.
  expect(paths(dispatcher, 'fs.readBytes')).toEqual([GLOBAL]);
  expect(paths(dispatcher, 'fs.replace')).toEqual([]);
  expect(remaining(server)).toBeNull();
  expect(text(dispatcher, GLOBAL)).toBe(old);
});
