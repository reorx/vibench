import type { Meta, StoryObj } from '@storybook/react-vite';
import { paths } from '@/app/paths.ts';
import {
  flag,
  idle,
  questionGroup,
  routerCall,
  routerReply,
  userSays,
  worker,
  workerReply,
  working,
} from '@/storybook/coordinator/build.ts';
import { appStart, freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import type { World } from '@/storybook/fake-server.ts';
import { project } from '@/storybook/fixtures.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 博客《Vibench 的全平台客户端架构》配图里各台设备的画面：电脑上是一个 Coordinator 的对话，手机上是按项目分组的
// 列表。项目和内容都是编的。怎么拍见同目录的 shots.py，它把浏览器的时间定在 2026-12-03 16:36（东八区）。

/** 当天东八区的几点几分。 */
const at = (hour: number, minute: number, day = 3) => new Date(Date.UTC(2026, 11, day, hour - 8, minute)).toISOString();

interface Row {
  id: string;
  project: string;
  title: string;
  since: string;
  /** 在干活的 Worker 的名字；没有就是空闲。 */
  busy?: string;
  /** 等你处理的几件事。 */
  waits?: number;
}
const ROWS: Row[] = [
  { id: 'c-reconnect', project: 'p-vibench', title: '断线后自动重连', since: at(15, 58), busy: 'reconnect' },
  { id: 'c-merge', project: 'p-vibench', title: '同类通知合成一条', since: at(15, 12), busy: 'notices' },
  { id: 'c-export', project: 'p-vibench', title: '导出工作报告', since: at(14, 10) },
  { id: 'c-toc', project: 'p-notes', title: '目录跟随阅读进度', since: at(16, 5), waits: 1 },
  { id: 'c-font', project: 'p-notes', title: '换正文字体', since: at(11, 32) },
  { id: 'c-import', project: 'recipe-box', title: '从网页导入菜谱', since: at(16, 21), busy: 'importer' },
  { id: 'c-list', project: 'recipe-box', title: '购物清单按货架排', since: at(13, 47), busy: 'shelves' },
  { id: 'c-rss', project: 'blog', title: 'RSS 输出全文', since: at(10, 15) },
  { id: 'c-cover', project: 'blog', title: '封面图自动压缩', since: at(9, 48) },
];

function shotWorld(): World {
  const search = appStart().coordinators.find((row) => row.id === 'c-search')!;
  const now = new Date(at(16, 36));
  search.demo.now = now;
  search.createdAt = at(15, 20);
  search.script = 'none';
  const { work } = search.demo;
  work.entries = [
    userSays(1, at(15, 20), '给 Issue 加全文搜索，网页上要有搜索框和结果页。', 1),
    routerReply(
      2,
      at(15, 23),
      1,
      '分成两块同时做：search-index 做 T2，建索引表。search-api 做 T3，写搜索接口和排序。T4 的搜索框等 T3 的接口定了再开。',
    ),
    userSays(3, at(15, 41), '中文也要搜得到，旧的 Issue 一起补上。', 2),
    routerCall(4, at(15, 41), 2, 'message_worker', {
      name: 'search-index',
      message: '加两条要求：中文搜得到，旧数据一起补上',
    }),
    routerReply(5, at(15, 42), 2, '记进 T2 了，search-index 接着做。'),
    workerReply(6, at(16, 28), 'search-index', '索引建好了，旧数据也补上了，测试都过。', {
      inBatch: 3,
      task: 'T2',
      git: { branch: 'main', head: 'a41c9e2f00', dirty: 0, headChanged: true },
      role: 'execute',
    }),
    routerReply(7, at(16, 29), 3, 'T2 做完了，旧 Issue 现在也搜得到。T3 有两处要你定，定完就接着写。'),
    routerCall(8, at(16, 30), null, 'ask_user', {}, ['Q1', 'Q2']),
  ];
  work.blocks = [1, 2, 3].map((n) => ({ n, state: 'done' as const }));
  work.questions = questionGroup(1, { askedEntry: 8, forWorker: 'search-api', createdAt: at(16, 30) }, [
    ['搜索结果先按相关程度排，还是先看最近更新？'],
    ['已经结束的 Issue 要不要一起搜出来？'],
  ]);
  work.flags = [];
  work.workers = [
    worker('search-index', idle(at(16, 28)), { role: 'execute' }),
    worker('search-api', working(at(15, 22)), { role: 'execute' }),
  ];
  const rows = ROWS.map((row) => {
    const name = { 'p-vibench': 'vibench', 'p-notes': 'notes-site' }[row.project] ?? row.project;
    const where = { project: name, device: 'Atlas', cwd: '~/code/' + name };
    const made = freshCoordinator(row.id, row.project, 'dev_local', where, new Date(row.since));
    made.script = 'none';
    made.demo.now = now;
    made.demo.work.title = row.title;
    if (row.busy) made.demo.work.workers = [worker(row.busy, working(row.since))];
    made.demo.work.flags = Array.from({ length: row.waits ?? 0 }, (_, i) =>
      flag(i + 1, '旧文章没有小节标题，目录怎么办', { blocking: true, createdAt: row.since }),
    );
    return made;
  });
  const base = coordinatorWorld();
  const here = {
    id: 'psub_here',
    name: 'Chrome',
    endpoint: 'https://fcm.googleapis.com/fcm/send/blog-shots',
    createdAt: at(9, 0),
    lastSuccessAt: at(9, 0),
    lastFailureAt: null,
    lastFailure: null,
    deliveryScope: 'local' as const,
    hostId: null,
    requiresReenable: false,
    goneAt: null,
  };
  return coordinatorWorld({
    projects: [
      ...base.projects,
      ...['recipe-box', 'blog'].map((name) =>
        project({ id: name, name, path: '~/Code/' + name, deviceId: 'dev_local' }),
      ),
    ],
    coordinators: [search, ...rows],
    // 通知已经开好，侧边栏底下不留「开启通知」。
    push: { subscriptions: [here], environment: { permission: 'granted' }, local: { endpoint: here.endpoint } },
    deckLayout: { projects: ['p-vibench', 'p-notes', 'recipe-box', 'blog'] },
  });
}

const meta = {
  title: '博客配图/全平台客户端',
  id: 'blog-shots',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator('c-search'), world: shotWorld() },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Wide: Story = { name: '电脑：Coordinator 的对话' };
export const Phone: Story = { name: '手机：按项目分组', parameters: { url: paths.coordinators() } };
