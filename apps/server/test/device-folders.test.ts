import type { FolderCheckResponse, FolderDialogResponse, FolderPlacesResponse, FoldersResponse } from '@vibench/http';
import type { DevicePlace, ResultPayload } from '@vibench/protocol';
import { expect, describe, it } from '@vibench/test-kit';
import { DeviceFolders } from '../src/domain/device-folders.ts';
import { DeviceService } from '../src/domain/devices.ts';
import { deviceId, hello } from './support/coordinator.ts';
import type { FakeDispatcher } from './support/fake-dispatcher.ts';
import { ApiClient, createIssue, createProject, startTestServer, type TestServer } from './support/harness.ts';
import { hostedServer, registerDevice } from './support/passkeys.ts';
import { waitFor } from './support/wait.ts';

// Choosing a folder for a Project (kb/plans/2026-12-25-project-management/index.md「选文件夹」): what the device says is
// there, with what the Server knows of Projects. The device's side is in apps/dispatcher/test/folders.test.ts and
// folder-dialog.test.ts; no window of the system is opened here.

const HOME = '/Users/me';
const url = (rest = '', device = deviceId) => `/api/devices/${device}/folders${rest}`;
const at = (path: string) => encodeURIComponent(path);

type Recent = ResultPayload<'fs.recentFolders'>['folders'];

function answers(
  dispatcher: FakeDispatcher,
  { places = [{ kind: 'home', path: HOME }], recent = [] }: { places?: DevicePlace[]; recent?: Recent } = {},
) {
  dispatcher.on('fs.places', ({ name }) => ({ kind: 'result', name, ok: true, payload: { home: HOME, places } }));
  dispatcher.on('fs.recentFolders', ({ name }) => ({ kind: 'result', name, ok: true, payload: { folders: recent } }));
}

/** A repository root for each of these, and otherwise a folder that is none. */
function repositories(dispatcher: FakeDispatcher, roots: Record<string, string | null> = {}) {
  dispatcher.on('repo.validate', ({ name, payload: { path } }) => {
    const gitRoot = Object.keys(roots).find((root) => path === root || path.startsWith(root + '/')) ?? null;
    const currentBranch = gitRoot === null ? null : roots[gitRoot]!;
    return { kind: 'result', name, ok: true, payload: { dir: path, gitRoot, currentBranch } };
  });
}

async function setup(server?: TestServer) {
  server ??= await startTestServer();
  const dispatcher = await server.connectDispatcher();
  repositories(dispatcher);
  answers(dispatcher);
  return { server, dispatcher };
}

const remove = async (server: TestServer, id: string) =>
  expect((await server.api.delete(`/api/projects/${id}`, { coordinatorIds: [], issueIds: [] })).status).toBe(200);

async function placesOf(server: TestServer): Promise<FolderPlacesResponse> {
  const { status, body } = await server.api.get(url('/places'));
  expect(status).toBe(200);
  return body;
}

describe('窗口从哪里开始', () => {
  it('先是放着最多 Project 的上级文件夹，最多两个，再是设备上的位置', async () => {
    const { server, dispatcher } = await setup();
    const documents: DevicePlace = { kind: 'documents', path: `${HOME}/Documents` };
    answers(dispatcher, { places: [{ kind: 'home', path: HOME }, documents] });
    for (const path of [
      `${HOME}/work/a`,
      `${HOME}/Code/a`,
      `${HOME}/Code/b`,
      `${HOME}/Code/c`,
      `${HOME}/other/a`,
      `${HOME}/other/b`,
      // Already there, or too much.
      `${HOME}/Documents/a`,
      `${HOME}/Documents/b`,
      `${HOME}/Documents/c`,
      `${HOME}/Documents/d`,
      `${HOME}/top`,
      '/Volumes/disk/a',
      '/Volumes/disk/b',
      '/Volumes/disk/c',
    ])
      await createProject(server, path);
    expect((await placesOf(server)).places).toEqual([
      { kind: 'parent', path: `${HOME}/Code` },
      { kind: 'parent', path: `${HOME}/other` },
      { kind: 'home', path: HOME },
      documents,
    ]);
  });

  it('最近用过的去掉已经添加的和太大的，删除过的标出来；读不出来就当没有', async () => {
    const { server, dispatcher } = await setup();
    const paths = {
      added: `${HOME}/Code/added`,
      deleted: `${HOME}/Code/deleted`,
      fresh: `${HOME}/Documents/周报`,
    };
    await createProject(server, paths.added);
    const gone = await createProject(server, paths.deleted);
    // With an Issue its records are kept.
    await createIssue(server, gone.id);
    await remove(server, gone.id);
    const used = (path: string) => ({ path, by: 'claude' as const, at: '2026-12-24T10:00:00.000Z' });
    answers(dispatcher, { recent: [HOME, paths.added, paths.fresh, '/Volumes/disk', paths.deleted].map(used) });
    expect((await placesOf(server)).recent).toEqual([
      { ...used(paths.fresh), deleted: false },
      { ...used(paths.deleted), deleted: true },
    ]);
    dispatcher.on('fs.recentFolders', ({ name }) => ({
      kind: 'result',
      name,
      ok: false,
      error: { code: 'internal_error', message: 'broken' },
    }));
    expect(await placesOf(server)).toMatchObject({ places: [{ kind: 'parent' }, { kind: 'home' }], recent: [] });
  });
});

describe('一个文件夹里有什么', () => {
  it('写明哪些已经是 Project、哪些以前是；~ 由设备的家目录展开', async () => {
    const { server, dispatcher } = await setup();
    const project = await createProject(server, `${HOME}/Code/shop`);
    const folders = [
      { name: 'blog', git: true },
      { name: 'shop', git: null },
    ];
    dispatcher.on('fs.folders', ({ name, payload }) => ({
      kind: 'result',
      name,
      ok: true,
      payload: { path: payload.path, folders, truncated: true },
    }));
    const { body } = await server.api.get<FoldersResponse>(url(`?path=${at('~/Code')}&hidden=1`));
    expect(dispatcher.commandsNamed('fs.folders').map(({ payload }) => payload)).toEqual([
      { path: `${HOME}/Code`, hidden: true },
    ]);
    expect(body).toEqual({
      path: `${HOME}/Code`,
      truncated: true,
      folders: [
        { name: 'blog', path: `${HOME}/Code/blog`, git: true, project: null },
        {
          name: 'shop',
          path: `${HOME}/Code/shop`,
          git: null,
          project: { id: project.id, name: project.name, deleted: false },
        },
      ],
    });
    expect((await server.api.get(url('?path=Code'))).status).toBe(400);
    expect((await server.anonymous().get(url(`?path=${at(HOME)}`))).status).toBe(401);
    expect((await server.api.get(url(`?path=${at(HOME)}`, 'missing'))).status).toBe(404);
  });

  it.each(['privacy_pending', 'privacy_denied'])('macOS 还没放行：%s 原样给页面', async (code) => {
    const { server, dispatcher } = await setup();
    dispatcher.on('fs.folders', ({ name }) => ({ kind: 'result', name, ok: false, error: { code, message: '文稿' } }));
    expect(await server.api.get(url(`?path=${at('~/Documents')}`))).toMatchObject({
      status: 409,
      body: { error: { code, message: '文稿' } },
    });
  });
});

describe('选中一个以后', () => {
  it('说清楚会添加哪个文件夹，它是不是 git 仓库、太大、已经是 Project', async () => {
    const { server, dispatcher } = await setup();
    repositories(dispatcher, { [`${HOME}/Code/shop`]: 'main', [`${HOME}/dots`]: null });
    const project = await createProject(server, `${HOME}/Code/shop`);
    const none = { git: false, branch: null, tooBroad: false, project: null };
    const cases: [string, FolderCheckResponse][] = [
      [`${HOME}/Documents`, { ...none, path: `${HOME}/Documents`, root: `${HOME}/Documents` }],
      ['~', { ...none, path: HOME, root: HOME, tooBroad: true }],
      ['/Volumes/disk', { ...none, path: '/Volumes/disk', root: '/Volumes/disk', tooBroad: true }],
      ['~/dots', { ...none, path: `${HOME}/dots`, root: `${HOME}/dots`, git: true }],
      [
        '~/Code/shop/apps/web',
        {
          path: `${HOME}/Code/shop/apps/web`,
          root: `${HOME}/Code/shop`,
          git: true,
          branch: 'main',
          tooBroad: false,
          project: { id: project.id, name: project.name, deleted: false },
        },
      ],
    ];
    for (const [path, expected] of cases)
      expect((await server.api.get(url(`/check?path=${at(path)}`))).body).toEqual(expected);
  });

  it('新建文件夹：给出它的路径；不是名字的拒绝，已经有的说已经有了', async () => {
    const { server, dispatcher } = await setup();
    dispatcher.on('fs.createFolder', ({ name, payload: { parent, name: folder } }) =>
      folder === 'there'
        ? { kind: 'result', name, ok: false, error: { code: 'file_exists', message: 'there already' } }
        : { kind: 'result', name, ok: true, payload: { path: `${parent}/${folder}` } },
    );
    const make = (name: string) => server.api.post(url(), { parent: `${HOME}/Code`, name });
    expect(await make('新的 one')).toMatchObject({ status: 201, body: { path: `${HOME}/Code/新的 one` } });
    expect(await make('there')).toMatchObject({ status: 422, body: { error: { code: 'file_exists' } } });
    for (const name of ['', '.', '..', 'a/b']) expect((await make(name)).status).toBe(400);
    expect(dispatcher.commandsNamed('fs.createFolder')).toHaveLength(2);
  });
});

describe('系统选择器', () => {
  const open = (server: { api: ApiClient }, body: object = {}, device = deviceId) =>
    server.api.post(url('/dialog', device), body);
  const read = async (server: TestServer, id: string): Promise<FolderDialogResponse> =>
    (await server.api.get(url(`/dialog/${id}`))).body;
  const ended = (server: TestServer, id: string) =>
    waitFor(async () => {
      const dialog = await read(server, id);
      return dialog.state !== 'open' && dialog;
    }, 'the window to be over');

  const local = 'localhost:4620';
  it.each<[string, Record<string, string>, boolean]>([
    ['本机地址', { Host: local }, true],
    ['本机的反向代理', { Host: 'vibench-live.localhost', 'X-Forwarded-For': '127.0.0.1' }, true],
    ['局域网地址', { Host: '192.168.1.8:4620' }, false],
    ['Tailscale 转进来的', { Host: 'mini.tailnet.ts.net', 'X-Forwarded-For': '100.64.0.8' }, false],
    ['转进来的，自称本机', { Host: local, 'X-Forwarded-For': '100.64.0.8, 127.0.0.1' }, false],
  ])('从%s打开：给不给按钮、接口拒不拒是同一个判断', async (_, headers, allowed) => {
    const { server, dispatcher } = await setup();
    const release = dispatcher.hold('dialog.chooseFolder');
    const api = new ApiClient(server.api.baseUrl, headers);
    api.cookie = server.api.cookie;
    expect((await api.get(url('/places'))).body.systemDialog).toBe(allowed);
    expect((await open({ api })).status).toBe(allowed ? 202 : 403);
    if (allowed) await waitFor(() => dispatcher.commandsNamed('dialog.chooseFolder').length === 1, 'the window');
    else expect(dispatcher.commandsNamed('dialog.chooseFolder')).toEqual([]);
    release();
  });

  it('经中转的隧道进来的没有', async () => {
    const { server, dispatcher } = await setup(await hostedServer());
    const { device } = await registerDevice(server);
    expect(await device.json('GET', url('/places'))).toMatchObject({ status: 200, body: { systemDialog: false } });
    expect(await device.json('POST', url('/dialog'), {})).toMatchObject({
      status: 403,
      body: { error: { code: 'system_dialog_unavailable' } },
    });
    expect(dispatcher.commandsNamed('dialog.chooseFolder')).toEqual([]);
  });

  it.each<[string, Partial<typeof hello.dispatcher>, Record<string, string>]>([
    ['子设备', { id: 'dsp_sub' }, { Host: 'mini.tailnet.ts.net:4620' }],
    ['Linux', { id: 'dsp_sub', os: 'linux' }, {}],
  ])('%s上没有', async (_, dispatcher, headers) => {
    const { server } = await setup();
    const sub = await server.connectDispatcher({ hello: { dispatcher: { ...hello.dispatcher, ...dispatcher } }, headers });
    answers(sub);
    expect((await server.api.get(url('/places', 'dsp_sub'))).body.systemDialog).toBe(false);
    expect((await open(server, {}, 'dsp_sub')).status).toBe(403);
  });

  function options(server: TestServer) {
    const { db, gateway } = server.runtime;
    const devices = new DeviceService(db, gateway, server.runtime.bus, server.clock.now);
    return { db, gateway, devices, logger: { info() {}, warn() {}, error() {} } };
  }

  it('选好、取消、打不开、设备掉线，页面都问得到', async () => {
    const { server, dispatcher } = await setup();
    const project = await createProject(server);
    const over = async (reply?: object) => {
      const release = dispatcher.hold('dialog.chooseFolder');
      const { id } = (await open(server, { projectId: project.id, start: `${HOME}/Code` })).body;
      await waitFor(() => dispatcher.commandsNamed('dialog.chooseFolder').some((c) => c.payload.id === id), 'the window');
      expect(await read(server, id)).toEqual({ state: 'open', path: null });
      if (reply) release({ kind: 'result', name: 'dialog.chooseFolder', ...reply });
      else await dispatcher.close();
      return ended(server, id);
    };
    const path = `${HOME}/Code/here`;
    expect(await over({ ok: true, payload: { path } })).toEqual({ state: 'chosen', path });
    const [asked] = dispatcher.commandsNamed('dialog.chooseFolder');
    expect(asked!.payload).toMatchObject({ start: `${HOME}/Code`, message: expect.stringContaining(project.name) });
    expect(await over({ ok: true, payload: { path: null } })).toEqual({ state: 'cancelled', path: null });
    const error = { code: 'internal_error', message: 'no window' };
    expect(await over({ ok: false, error })).toMatchObject({ state: 'failed', path: null, error });
    expect(await over()).toMatchObject({ state: 'failed', error: { code: 'dispatcher_disconnected' } });
  });

  it('不用了就关掉；再开一次，先关掉上一个', async () => {
    const { server, dispatcher } = await setup();
    dispatcher.hold('dialog.chooseFolder');
    dispatcher.on('dialog.close', ({ name }) => ({ kind: 'result', name, ok: true, payload: {} }));
    const closed = () => dispatcher.commandsNamed('dialog.close').map(({ payload }) => payload.id);
    const first = (await open(server)).body.id;
    const second = (await open(server)).body.id;
    expect(closed()).toEqual([first]);
    expect((await server.api.get(url(`/dialog/${first}`))).status).toBe(404);
    expect((await server.api.delete(url(`/dialog/${first}`))).status).toBe(204);
    expect((await read(server, second)).state).toBe('open');
    expect((await server.api.delete(url(`/dialog/${second}`))).status).toBe(204);
    expect(closed()).toEqual([first, second]);
    expect((await server.api.get(url(`/dialog/${second}`))).status).toBe(404);
  });

  it('网页不再来问，窗口就关掉', async () => {
    const { server, dispatcher } = await setup();
    dispatcher.hold('dialog.chooseFolder');
    dispatcher.on('dialog.close', ({ name }) => ({ kind: 'result', name, ok: true, payload: {} }));
    const folders = new DeviceFolders({ ...options(server), dialogAloneMs: 1 });
    const { id } = await folders.openDialog(deviceId, {}, true);
    await waitFor(() => dispatcher.commandsNamed('dialog.close').length === 1, 'the window to be closed');
    expect(() => folders.dialog(deviceId, id)).toThrow('不存在');
  });
});
