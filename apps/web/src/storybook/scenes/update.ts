import { API_VERSION } from '@vibench/connection/version';
import { expect, waitFor } from 'storybook/test';
import type { UpdateStatus } from '@vibench/http';
import { paths, v1 } from '@/app/paths.ts';
import { askKey, type Unsaved } from '@/lib/update-view.ts';
import { STORY_VERSIONS } from '../fake-server/version.ts';
import type { World } from '../fake-server.ts';
import { server } from '../runtime.ts';
import { release, unfinished, updatesAt } from '../updates.ts';
import { coordinatorWorld } from './coordinators.ts';

// An update of Vibench (kb/plans/2026-12-23-in-app-update/pages.md) in each shape a page gives it: a card, a strip, a
// chip, a panel. What every other state says is in test/update-view.test.ts.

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
const restarting = run({ step: 'restarting' });
const NEW = 'Vibench 1.4.0 可以更新';
const ASK = '1.4.0 已下载好，现在重启更新吗？';
const LATER = { putOff: true } as const;
/** What a browser keeps where 以后再说 was answered to 1.4.0. */
export const PUT_OFF = askKey(ready);

const underWay = () => waitFor(() => expect(document.querySelector('.u-strip')).not.toBeNull(), { timeout: 4000 });

export const UPDATE_SCENES = {
  newVersion: scene(HOME, { latest: release }, { card: NEW, row: '可以更新到 1.4.0 现在 1.3.1' }),
  notFromHere: scene(
    HOME,
    {
      latest: release,
      blocked: {
        code: 'needs_earlier_version',
        message: '1.4.0 不能从 1.3.1 直接更新，要先更新到 1.3.9。',
        command: '~/.vibench/bin/vibench upgrade',
      },
    },
    { card: NEW, row: '可以更新到 1.4.0 现在 1.3.1', panel: [NEW, '复制', '检查更新'] },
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
} satisfies Record<string, UpdateScene>;

/** Every way not to go through, one after another on one page: the run, the title of the strip and its buttons. */
export const ENDS: [Partial<UpdateStatus>, title: string, ...buttons: string[]][] = [
  [{ latest: release, run: failed('download') }, '1.4.0 没有下载完', '详细信息', '再试一次'],
  [{ latest: release, run: failed('verify') }, '1.4.0 的安装包没有通过检查', '详细信息', '再试一次'],
  [
    { latest: release, run: disk('download', '还差 2.1 GB。什么都没动，还是 1.3.1。') },
    '磁盘空间不够，没有下载',
    '详细信息',
    '再试一次',
  ],
  [
    { latest: release, ready, run: disk('upgrade', '还差 2.1 GB。什么都没动，下载好的留着，腾出空间再点。') },
    '磁盘空间不够，没有更新',
    '详细信息',
    '重启更新…',
  ],
  [{ latest: release, run: failed('rehearse') }, '1.4.0 处理不了现有的数据', '详细信息'],
  [{ latest: release, run: failed('damaged') }, '下载好的 1.4.0 不能用了', '详细信息', '重新下载'],
  [{ latest: null, run: failed('withdrawn') }, '1.4.0 已撤回，没有更新', '详细信息'],
  [{ latest: release, ready, run: failed('crashed') }, '没有更新成功，现在仍是 1.3.1', '详细信息', '重启更新…'],
  [{ latest: release, run: run({ step: 'reverting' }) }, '新版本没能正常启动，正在换回 1.3.1'],
  [{ latest: release, run: failed('reverted') }, '没有更新成功，现在仍是 1.3.1', '详细信息', '重新下载'],
  [
    { current: '1.4.0', latest: null, blocked: unfinished, run: failed('stuck') },
    '更新没有正常结束，现在运行的是 1.4.0',
    '详细信息',
    '复制命令',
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
