import { API_VERSION } from '@vibench/connection/version';
import { expect, waitFor } from 'storybook/test';
import type { UpdateStatus } from '@vibench/http';
import { paths, v1 } from '@/app/paths.ts';
import { askKey, type Unsaved } from '@/lib/update-view.ts';
import { RESTART_KEY } from '@/lib/update-watch.ts';
import { STORY_VERSIONS } from '../fake-server/version.ts';
import { startServer, stopServer } from '../fake-server/update.ts';
import type { World } from '../fake-server.ts';
import { coordinatorDrafts, server, updateClock, updateWatch } from '../runtime.ts';
import {
  afterEight,
  afterThree,
  FAILURES,
  forLinux,
  got,
  newer,
  ownBuild,
  release,
  unfinished,
  updatesAt,
} from '../updates.ts';
import { coordinatorWorld } from './coordinators.ts';

// Every state of an update of Vibench (kb/plans/2026-12-23-in-app-update/pages.md), each on a page that shows it, and
// what is to be seen there: the stories draw them at both widths (features/update/Update.stories.tsx).

export interface UpdateScene {
  url: string;
  world: World;
  /** Something on this page is not saved. */
  unsaved?: Unsaved;
  /** 以后再说 was answered here already. */
  putOff?: true;
  /** What happens once the page is there. */
  then?: () => void | Promise<void>;
  shows: Shows;
}

/** What the user reads in each place; a place that is not named has nothing. */
export interface Shows {
  /** The line across the top: its title, the second line on a desktop and on a phone, a phone's own title. */
  strip?: [title: string, detail: string, phone: string, phoneTitle?: string];
  /** Beside the menu button or the way home: as in the wide pages, and where there is little room. */
  chip?: [text: string, short: string];
  /** The home page's card: its title. */
  card?: string;
  /** The dot at the corner of the menu button or of the way home. */
  dot?: true;
  /** What the strip, else the chip, else the menu's line opens: its title and its buttons. */
  panel?: [title: string, ...buttons: string[]];
  /** The menu's line. */
  row?: string;
}

const { status, run, failed, ready } = updatesAt(Date.now());

const HOME = paths.coordinators();
const WORK = paths.coordinator('c-search');
const STORAGE = paths.storage();
/** A page where a prompt is changed: only the old interface has them. */
const PROMPT = v1.prompt('merge');

function scene(
  url: string,
  update: Partial<UpdateStatus>,
  shows: Shows,
  more: Omit<Partial<UpdateScene>, 'world'> & { world?: Partial<World> } = {},
): UpdateScene {
  const { world, ...rest } = more;
  return { url, shows, ...rest, world: coordinatorWorld({ update: status(update), ...world }) };
}

/** A version whose API is another: the page of the one before can read nothing. */
const OTHER_API = { ...STORY_VERSIONS, apiVersion: API_VERSION + 1, build: 'next' };
/** A repair: the same API, another page. */
const OTHER_BUILD = { ...STORY_VERSIONS, build: 'next' };

const remembered = {
  id: 'run-1',
  kind: 'upgrade',
  from: '1.3.1',
  to: '1.4.0',
  limitMs: 150_000,
  since: Date.now(),
  reverting: false,
  seenAt: Date.now(),
};

const downloading = run({ kind: 'download', step: 'downloading', download: got(12) });
const restarting = run({ step: 'restarting' });
const succeeded = run({ state: 'succeeded', step: 'confirming', finishedAt: Date.now() - 5000 });
const upgraded = { current: '1.4.0', run: succeeded };

const NEW = 'Vibench 1.4.0 可以更新';
const ASK = '1.4.0 已下载好，现在重启更新吗？';
const LATER = { putOff: true } as const;
/** What a browser keeps where 以后再说 was answered to 1.4.0. */
export const PUT_OFF = askKey(ready);

const underWay = () => waitFor(() => expect(document.querySelector('.u-strip')).not.toBeNull(), { timeout: 4000 });

const stopped = (seconds: number, how?: 'offline' | 'updating') => async () => {
  await underWay();
  stopServer(server, how);
  await updateClock.pass(seconds);
};

/** Goes through while the page looks on, with this in the Router's composer. */
const upgradesOver = (words: string) => async () => {
  await underWay();
  coordinatorDrafts.edit('c-search', words);
  stopServer(server);
  await waitFor(() => expect(updateWatch.quiet).toBe(true));
  startServer(server, { ...upgraded, latest: null, ready: null }, OTHER_BUILD);
  await updateClock.pass(4);
};

/** In the background while another tab saw the update through: back, and nothing here can be read any more. */
const sleptThrough = async () => {
  await waitFor(() => expect(document.querySelector('.crd textarea')).not.toBeNull(), { timeout: 4000 });
  localStorage.setItem(`${RESTART_KEY}:local`, JSON.stringify({ ...remembered, over: true }));
  server.upgrade(OTHER_API);
};

/** How an update ended that did not go through. */
const ended = (
  how: keyof typeof FAILURES,
  update: Partial<UpdateStatus>,
  strip: Shows['strip'],
  panel: Shows['panel'],
) => scene(STORAGE, { latest: release, run: failed(how), ...update }, { strip, panel });

export const UPDATE_SCENES = {
  newVersion: scene(HOME, { latest: release }, { card: NEW, row: '可以更新到 1.4.0 现在 1.3.1' }),
  newElsewhere: scene(
    STORAGE,
    { latest: release },
    { dot: true, row: '可以更新到 1.4.0 现在 1.3.1', panel: [NEW, '检查更新', '下载更新'] },
  ),
  newAtWork: scene(WORK, { latest: release }, { dot: true }),
  afterThree: scene(HOME, { latest: afterThree }, { card: NEW, panel: [NEW, '检查更新', '下载更新'] }),
  afterEight: scene(STORAGE, { latest: afterEight }, { dot: true, panel: [NEW, '检查更新', '下载更新'] }),
  waitsForLinux: scene(
    HOME,
    { waiting: forLinux },
    { row: 'Vibench 1.3.1 检查更新', panel: ['Vibench 1.3.1', '检查更新'] },
  ),
  withoutLinux: scene(HOME, { latest: release, waiting: forLinux }, { card: NEW, panel: [NEW, '检查更新', '下载更新'] }),
  notFromHere: scene(
    HOME,
    {
      latest: release,
      blocked: {
        code: 'needs_earlier_version',
        message: '1.4.0 不能从 1.3.1 直接更新，要先更新到 1.3.9。',
        command: 'vibench upgrade',
      },
    },
    { card: NEW, row: '可以更新到 1.4.0 现在 1.3.1', panel: [NEW, '复制', '检查更新'] },
  ),
  downloading: scene(
    HOME,
    { latest: release, run: downloading },
    { card: '正在下载 1.4.0 · 12 / 62 MB', row: '正在下载 1.4.0 19%', panel: ['正在下载 1.4.0', '取消下载'] },
  ),
  downloadingAtWork: scene(
    WORK,
    { latest: release, run: downloading },
    { chip: ['正在下载 1.4.0 · 19%', '下载 19%'], panel: ['正在下载 1.4.0', '取消下载'] },
  ),
  checkingPackage: scene(
    HOME,
    { latest: release, run: run({ kind: 'download' }) },
    { card: '正在检查安装包', row: '正在检查 1.4.0', panel: ['正在检查安装包', '取消'] },
  ),
  fromTerminal: scene(
    HOME,
    {
      latest: release,
      run: downloading,
      blocked: { code: 'busy', message: '正在终端里更新 Vibench。', command: null },
    },
    { card: '正在下载 1.4.0 · 12 / 62 MB', row: '正在下载 1.4.0 19%', panel: ['正在下载 1.4.0'] },
  ),
  ask: scene(
    WORK,
    { latest: release, ready },
    {
      strip: [
        ASK,
        '会打断 2 条在工作的会话，更新后自动接着做；会话留在后台运行的命令会停掉。约半分钟连不上网页。在等你的 3 条会话不受影响。',
        '会打断 2 条在工作的会话',
      ],
      panel: [ASK, '以后再说', '重启更新'],
    },
  ),
  askIdle: scene(
    HOME,
    { latest: release, ready, impact: { working: 0, waiting: 0, resumes: true } },
    {
      strip: [ASK, '现在没有会话在工作。重启通常不到半分钟，期间网页连不上。', '现在没有会话在工作'],
      row: '重启并更新到 1.4.0 已下载',
      panel: [ASK, '以后再说', '重启更新'],
    },
  ),
  askByHand: scene(
    STORAGE,
    { latest: release, ready, impact: { working: 2, waiting: 3, resumes: false } },
    {
      strip: [
        ASK,
        '会打断 2 条在工作的会话，更新后要到会话里发一条消息才会继续；会话留在后台运行的命令会停掉。约半分钟连不上网页。',
        '会打断 2 条在工作的会话',
      ],
      panel: [ASK, '以后再说', '重启更新'],
    },
  ),
  askUnsaved: scene(
    PROMPT,
    { latest: release, ready },
    {
      strip: [
        ASK,
        '这个网页上有没保存的提示词，先保存再重启。会打断 2 条在工作的会话，更新后自动接着做。',
        '这个网页上有没保存的提示词',
      ],
      panel: [ASK, '以后再说', '重启更新'],
    },
    { unsaved: 'prompt' },
  ),
  waiting: scene(
    HOME,
    { latest: release, ready },
    {
      card: '重启后换上 1.4.0',
      chip: ['1.4.0 已下载，等重启', '1.4.0 等重启'],
      row: '重启并更新到 1.4.0 已下载',
      panel: [ASK, '以后再说', '重启更新'],
    },
    LATER,
  ),
  waitingAtWork: scene(
    WORK,
    { latest: release, ready },
    { chip: ['1.4.0 已下载，等重启', '1.4.0 等重启'], panel: [ASK, '以后再说', '重启更新'] },
    LATER,
  ),
  newerOut: scene(
    STORAGE,
    { latest: newer, ready },
    {
      chip: ['1.4.0 已下载，等重启', '1.4.0 等重启'],
      row: '重启并更新到 1.4.0 已下载',
      panel: [ASK, '改下 1.4.1', '以后再说', '重启更新'],
    },
    LATER,
  ),
  newerComing: scene(
    STORAGE,
    { latest: newer, ready, run: run({ ...downloading, to: '1.4.1', notes: newer.notes }) },
    {
      chip: ['1.4.0 已下载，等重启', '1.4.0 等重启'],
      row: '重启并更新到 1.4.0 已下载',
      panel: [ASK, '取消', '以后再说', '重启更新'],
    },
    LATER,
  ),
  checks: scene(
    WORK,
    { latest: release, ready, run: run() },
    {
      strip: ['正在做重启前的检查', '通常几秒，数据多时约半分钟。还没有重启，可以照常使用。', '还没有重启，照常使用'],
      panel: ['正在做重启前的检查', '取消，先不重启'],
    },
  ),
  checksUnsaved: scene(
    PROMPT,
    { latest: release, ready, run: run() },
    {
      strip: [
        '马上要重启，请现在保存提示词',
        '正在做重启前的检查，做完就重启，之后可能保存不了。来不及就先取消。',
        '做完重启前的检查就重启',
      ],
      panel: ['马上要重启，请现在保存提示词', '取消重启', '去保存'],
    },
    { unsaved: 'prompt' },
  ),
  restarting: scene(
    WORK,
    { latest: release, ready, run: restarting },
    {
      strip: [
        '正在更新到 1.4.0，马上自动连上',
        '通常不到半分钟，已经 12 秒。没发出的内容都还在。',
        '通常不到半分钟，已经 12 秒',
      ],
    },
    { then: stopped(12) },
  ),
  restartingLong: scene(
    WORK,
    { latest: release, ready, run: restarting },
    {
      strip: [
        '正在更新到 1.4.0，马上自动连上',
        '这次要久一些，已经 45 秒。起不来会自动换回 1.3.1。',
        '这次要久一些，已经 45 秒',
      ],
    },
    { then: stopped(45, 'updating') },
  ),
  openedMeanwhile: scene(
    HOME,
    {},
    {
      strip: [
        '正在更新 Vibench，马上自动连上',
        '通常不到半分钟，已经 4 秒。没发出的内容都还在。',
        '通常不到半分钟，已经 4 秒',
      ],
    },
    { world: { versionQuery: 'updating', stream: 'connecting' }, then: () => underWay().then(() => updateClock.pass(4)) },
  ),
  reverting: scene(
    WORK,
    { latest: release, run: run({ step: 'reverting' }) },
    {
      strip: [
        '新版本没能正常启动，正在换回 1.3.1',
        '换好后自动连上，数据和重启前一样。',
        '换好后自动连上，数据和重启前一样',
      ],
    },
  ),
  rollback: scene(
    WORK,
    { run: run({ kind: 'rollback', from: '1.4.0', to: '1.3.1', step: 'restarting', notes: null }), current: '1.4.0' },
    {
      strip: [
        '正在换回 1.3.1，马上自动连上',
        '通常不到半分钟，已经 8 秒。没发出的内容都还在。',
        '通常不到半分钟，已经 8 秒',
      ],
    },
    { then: stopped(8) },
  ),
  done: scene(WORK, upgraded, {
    strip: ['已更新到 1.4.0', '网页已经换成新版，没发出的内容都还在。', '看这一版更新了什么'],
    panel: ['已更新到 1.4.0', '知道了'],
  }),
  doneOwn: scene(
    STORAGE,
    { current: '1.4.0-local.202612241010', run: { ...succeeded, to: '1.4.0-local.202612241010', notes: null } },
    {
      strip: ['已更新到 1.4.0-local.202612241010', '网页已经换成新版，没发出的内容都还在。', '没发出的内容都还在'],
    },
  ),
  doneBack: scene(
    WORK,
    { run: { ...succeeded, kind: 'rollback', from: '1.4.0', to: '1.3.1', notes: null } },
    { strip: ['已换回 1.3.1', '网页已经换成这一版，没发出的内容都还在。', '没发出的内容都还在'] },
  ),
  // Not looking while it was updated: back, and another version runs.
  reloadOnce: scene(
    WORK,
    upgraded,
    {
      strip: [
        '已更新到 1.4.0，这个网页还要刷新一次',
        '没发出的内容会先存好，刷新后还在。',
        '没发出的内容会先存好，刷新后还在',
      ],
      panel: ['这个网页还要刷新一次', '刷新'],
    },
    { world: { versions: OTHER_BUILD } },
  ),
  reloadOtherApi: scene(
    WORK,
    {},
    {
      strip: [
        'Vibench 已经是 1.4.0，这个网页还要刷新一次',
        '没发出的内容会先存好，刷新后还在。',
        '没发出的内容会先存好，刷新后还在',
        'Vibench 已经是 1.4.0，还要刷新一次',
      ],
      panel: ['这个网页还要刷新一次', '刷新'],
    },
    { then: sleptThrough },
  ),
  reloadUnsaved: scene(
    PROMPT,
    upgraded,
    {
      strip: ['已更新到 1.4.0，这个网页还要刷新一次', '你改的提示词还没保存。先保存，再刷新。', '先保存提示词，再刷新'],
      panel: ['这个网页还要刷新一次', '先去保存', '刷新'],
    },
    { world: { versions: OTHER_BUILD }, unsaved: 'prompt' },
  ),
  reloadUnsavedOtherApi: scene(
    PROMPT,
    { ready, run: restarting },
    {
      strip: [
        'Vibench 已经是 1.4.0，这个网页还要刷新一次',
        '你改的提示词还没保存，现在保存不了。先复制要留的内容，再刷新。',
        '先复制没保存的提示词，再刷新',
        'Vibench 已经是 1.4.0，还要刷新一次',
      ],
      panel: ['这个网页还要刷新一次', '先去复制', '刷新'],
    },
    { unsaved: 'prompt', then: () => underWay().then(() => server.upgrade(OTHER_API)) },
  ),
  reloadDrafts: scene(
    WORK,
    { latest: release, ready, run: run() },
    {
      strip: [
        '已更新到 1.4.0，这个网页还要刷新一次',
        '没发出的内容没能存下，刷新会丢。先复制要留的内容，再刷新。',
        '先复制没发出的内容，再刷新',
      ],
      panel: ['这个网页还要刷新一次', '先去复制', '刷新'],
    },
    { world: { tabStorage: 'full' }, then: upgradesOver('先只做标题和描述，评论下一轮再说') },
  ),
  notDownloaded: ended(
    'download',
    {},
    ['1.4.0 没有下载完', FAILURES.download.message, '网络断了，自动重试了 3 次'],
    ['1.4.0 没有下载完', '复制', '复制', '知道了', '再试一次'],
  ),
  reverted: ended(
    'reverted',
    {},
    ['没有更新成功，现在仍是 1.3.1', FAILURES.reverted.message, '1.4.0 没能正常启动，已经自动换回'],
    ['没有更新成功，现在仍是 1.3.1', '复制', '知道了', '重新下载'],
  ),
  stuck: ended(
    'stuck',
    { current: '1.4.0', latest: null, blocked: unfinished },
    ['更新没有正常结束，现在运行的是 1.4.0', FAILURES.stuck.message, '换回 1.3.1 没有成功，现在先用 1.4.0 运行'],
    ['更新没有正常结束，现在运行的是 1.4.0', '复制', '复制', '知道了'],
  ),
  lost: scene(
    WORK,
    { latest: release, ready, run: restarting },
    {
      strip: [
        '更新后一直没有连上',
        '请在这台 Mac 的终端运行 vibench status，看停在哪一步。连上后这里自动恢复。',
        '要到 Mac 的终端看一下',
      ],
      panel: ['更新后一直没有连上', '复制'],
    },
    { then: stopped(152) },
  ),
  upToDate: scene(STORAGE, {}, { row: 'Vibench 1.3.1 检查更新', panel: ['Vibench 1.3.1', '检查更新'] }),
  notLooked: scene(
    STORAGE,
    { checkedAt: null, error: '连不上', daily: false },
    { row: 'Vibench 1.3.1 检查更新', panel: ['Vibench 1.3.1', '复制', '检查更新'] },
  ),
  ownBuild: scene(
    HOME,
    { current: '1.2.12-local.202612231423', blocked: ownBuild },
    { row: 'Vibench 1.2.12-local.202612231423' },
  ),
} satisfies Record<string, UpdateScene>;

/** The other ends, one after another on one page: the run, and what is there to be done after it. */
export const OTHER_ENDS: [Partial<UpdateStatus>, title: string, button?: string][] = [
  [{ latest: release, run: failed('verify') }, '1.4.0 的安装包没有通过检查', '再试一次'],
  [
    { latest: release, run: disk('download', '还差 2.1 GB。什么都没动，还是 1.3.1。') },
    '磁盘空间不够，没有下载',
    '再试一次',
  ],
  [
    { latest: release, ready, run: disk('upgrade', '还差 2.1 GB。什么都没动，下载好的留着，腾出空间再点。') },
    '磁盘空间不够，没有更新',
    '重启更新…',
  ],
  [{ latest: release, run: failed('rehearse') }, '1.4.0 处理不了现有的数据'],
  [{ latest: release, run: failed('damaged') }, '下载好的 1.4.0 不能用了', '重新下载'],
  [{ latest: null, run: failed('withdrawn') }, '1.4.0 已撤回，没有更新'],
  [{ latest: release, ready, run: failed('crashed') }, '没有更新成功，现在仍是 1.3.1', '重启更新…'],
  [
    {
      latest: release,
      run: {
        ...failed('download'),
        failure: {
          code: 'crashed',
          outcome: 'unchanged',
          message: '更新程序意外停止。什么都没动，还是 1.3.1。',
        },
      },
    },
    '1.4.0 没有下载完',
    '再试一次',
  ],
];

function disk(kind: 'download' | 'upgrade', message: string) {
  return run({
    kind,
    state: 'failed',
    step: kind === 'download' ? 'downloading' : 'checking',
    finishedAt: Date.now() - 5000,
    failure: { code: 'disk', outcome: 'unchanged', message },
  });
}
