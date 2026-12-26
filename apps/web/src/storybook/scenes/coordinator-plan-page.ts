import type { CoordinatorAcceptancePage, CoordinatorArtifact } from '../../lib/api/types.ts';
import { idle, task, worker } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, type Submission, submitting } from '../coordinator/submitting.ts';
import searchAfter from '../data/plan-page/search-after.webp';
import searchJump from '../data/plan-page/search-jump.webp';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Plan pages (kb/plans/2026-12-22-plan-page/index.md), each with the whole plan along with it. The first three are the
// examples the user approved, word for word (its mockups/); the plans behind them are short stand-ins.
//
// - `CHECK`: a change told as one real case, before and after; three items for the user.
// - `SEARCH`: pictures, and a plan of several files with a picture of its own.
// - `SQLITE`: a change nobody sees; two for the user, three unsure.
// - `REVISED`: a second version, with what the user said of the first: on an item, on the whole page, on one gone, and
//   on a passage of the plan.
// - `QUIET`: nothing for the user, nothing unsure; it waits for their LGTM all the same.
// - `CLEARED`: its files were deleted since; the user gave it LGTM, and `MADE` is the result page of what was made by it.
//
// `one` has SEARCH alone, waiting for the user; `all` every one of them.

export const PLANS_ID = 'crd_plans';
export type PlanScene = 'one' | 'all';

export const CHECK = 'A7-1';
export const SEARCH = 'A4-1';
export const SQLITE = 'A9-1';
export const REVISED = 'A12-2';
export const QUIET = 'A15-1';
export const CLEARED = 'A2-1';
export const MADE = 'A16-1';

const TASKS = {
  T2: '规划：空列表的说明',
  T4: '规划：在整个历史里搜消息',
  T7: '规划：没人管的 Task 和 Flag，到点提醒 Coordinator',
  T9: '规划：自带 SQLite',
  T12: '规划：Worker 太久没动静时告诉我',
  T15: '规划：命令行里的日期带上星期',
};

const pageOf = (
  plan: string,
  summary: string,
  items: CoordinatorAcceptancePage['items'],
): CoordinatorAcceptancePage => ({ kind: 'plan', plan: `plan/${plan}`, format: 1, summary, items });

const SEARCH_PAGE = pageOf(
  'index.md',
  '现在「我的消息」只能找你发过的话，还得先往前翻页读到它。改完后由服务器在这个 Coordinator 的整个历史里搜，点一条就跳过去。',
  [
    {
      id: 'C1',
      title: '「我的消息」改成「搜索消息」，分三个范围',
      result: 'planned',
      note: '「全部消息」还含提问、Task 和 Worker 干活途中说的话。手机也能用，设备离线照常搜。',
      before: { text: '只列你发过的话和回答\n\n列表顶上：\n更早的还没读到 · 往前读一页' },
      after: { image: 'after.webp' },
    },
    {
      id: 'C2',
      title: '跳过去能看到搜的那句话，还能回到结果',
      result: 'planned',
      note: '只显示一行的条目，下面浮出原文。原来的按钮变成「「文档站」的结果」，点开接着找。',
      after: { image: 'jump.webp' },
    },
    {
      id: 'C3',
      title: 'Coordinator 也能回头搜历史',
      result: 'planned',
      note: '先搜出几条，再看前后文。还能搜同一项目的其他 Coordinator，只读不改。',
      after: {
        text: '你问：某某功能是在哪个 Task 里讨论的？\n它搜整个项目，答出是哪个 Coordinator 的哪个 Task。',
      },
    },
    {
      id: 'C4',
      title: '结果从新到旧排，最新的在最上面',
      result: 'needs_user',
      note: '这样往下读更早的不会跳动。照旧把最新放最下面，你不用改习惯，但接着读时列表会跳。',
    },
    {
      id: 'C5',
      title: '「发给我的」不含 Worker 之间互发的消息',
      result: 'needs_user',
      note: '那里只留说给你的话。放进来可以少换一次范围，但会混进很多不是给你看的内容。',
    },
    {
      id: 'C6',
      title: 'Coordinator 搜不到 Worker 干活途中的话',
      result: 'needs_user',
      note: '它只看每次交回的结果。开放能多查到细节，但可能让它读到你和 Worker 私下说的内容。',
    },
    {
      id: 'C7',
      title: 'Coordinator 会不会想到用搜索，没试过',
      result: 'unsure',
      note: '不用的话，几千条历史它只能一页页翻。上线前实际问它几次，不行就告诉你。',
    },
    {
      id: 'C8',
      title: '历史很长时够不够快，整体还没量',
      result: 'unsure',
      note: '现在光扫一遍要 24 毫秒。超过 50 毫秒就停下问你，免得服务器卡住别的操作。',
    },
    {
      id: 'C9',
      title: '没有模糊、拼音和语义搜索',
      result: 'left_out',
      note: '只按原文找。空格分开的几个词，要在同一条消息里都出现。',
    },
    {
      id: 'C10',
      title: '搜不到命令输出、文件内容和系统记录',
      result: 'left_out',
      note: '工具的输入输出大多是噪声；「提醒到点」这类系统记录也不搜。',
    },
  ],
);

const CHECK_PAGE = pageOf(
  'coordinator-self-check.md',
  'Coordinator 只顾着推进最新的事时，别的 Task 会停在那里没人管。以后每个 Task 单独计时，停满 20 分钟就提醒它回头看，不用等你发现。',
  [
    {
      id: 'C1',
      title: 'Task 停满 20 分钟没人做，就提醒 Coordinator',
      result: 'planned',
      note: '拿 12 月 20 日真实的一次来比：',
      before: {
        text: '12-20 18:26  Worker 交回「回顾 1.1.1」\n        ……   没有人再提起它\n12-21 22:06  过了 27 小时才标完成',
      },
      after: {
        text: '12-20 18:26  Worker 交回「回顾 1.1.1」\n12-20 18:46  Task 检查：T76 超过 20 分钟没人在做，已让 Coordinator 看一下\n12-20 18:47  Coordinator 把它标为完成',
      },
    },
    {
      id: 'C2',
      title: '夜里也照常检查 Task',
      result: 'needs_user',
      note: '没人看着时最容易忘事，而且检查引起的回复不发通知。只在白天查的话，夜里停住的要到早上才会提。',
    },
    {
      id: 'C3',
      title: '静音最长 24 小时，Flag 最长 7 天',
      result: 'needs_user',
      note: '你要的静音，多久由它自己定。不设上限的话，它可能就此不再管一个 Task。到期后还能再静音一次。',
    },
    {
      id: 'C4',
      title: '12 月 18 日定的「Worker 闲着不叫 Coordinator」要改',
      result: 'needs_user',
      note: '那时 10 分钟就叫，七成叫了没用。这次满 20 分钟才叫，正当等着的都不叫。不改的话，停住的仍然没人管。',
    },
    { id: 'C5', title: '在等你回答、被 Flag 挡住、排在别的 Task 后面的，不提醒', result: 'planned' },
    {
      id: 'C6',
      title: '开着的 Flag 每 3 小时查一次，只在 9 点到 23 点',
      result: 'planned',
      note: '13 点到 15 点休息，也不查。现在有 6 个 Flag 开了 3 天以上，多半是忘了关。',
    },
    {
      id: 'C7',
      title: '20 分钟、3 小时和时段都能在配置文件里改',
      result: 'planned',
      after: {
        text: `coordinator:
  work_hours: ["09:00-13:00", "15:00-23:00"]
  checks:
    task_after: 20m      # Task 没人做多久提醒
    flag_every: 3h       # 隔多久看一遍 Flag
    mute_task_max: 24h   # Task 最长多久先不用管
    mute_flag_max: 7d    # Flag 最长多久先不用管`,
      },
    },
    {
      id: 'C8',
      title: '会挡住工作的 Flag，必须写明挡的是哪个 Task',
      result: 'planned',
      note: '不写就提不了。不然不知道哪个 Task 是正当地停着。',
    },
    {
      id: 'C9',
      title: '会多叫 Coordinator 多少次，只有估算',
      result: 'unsure',
      note: '按这 4 天的记录，一天最多多叫约 19 次，约占平时的 4%。上线一周后回看，一半以上没用就改。',
    },
    { id: 'C10', title: '不查等你回答很久的问题：那个已有再次通知', result: 'left_out' },
    { id: 'C11', title: '页面上满 10 分钟就记的「空闲」不变', result: 'left_out' },
  ],
);

const SQLITE_PAGE = pageOf(
  'bundled-sqlite.md',
  '现在 Vibench 用 macOS 自带的 SQLite，版本跟着系统走，已经出过两次问题。做完以后安装包自带一份，每台 Mac 都是同一版。',
  [
    {
      id: 'C1',
      title: 'macOS 15 和 26 上跑的是同一份 SQLite',
      result: 'planned',
      before: {
        text: '一台 macOS 15 的 Mac 装了 Vibench\n→ 用的是系统的 SQLite 3.43.2\n→ 我们开发测试用的是 3.51.0\n→ 1.2.4、1.2.5 装完起不来\n→ 有些 Agent 文字，后半段搜不到',
      },
      after: {
        text: '一台 macOS 15 的 Mac 装了 Vibench\n→ 用的是安装包里带的 SQLite 3.55\n→ 我们开发测试用的也是它\n→ Agent 文字能完整搜到\n→ 升级 macOS 也不会换掉它',
      },
    },
    {
      id: 'C2',
      title: '自带的库坏了或丢了，Vibench 就不启动',
      result: 'needs_user',
      note: '若退回系统那份，能照常启动，但又成了两种版本，出问题看不出来。日志会写缺哪个文件、怎么装回。',
    },
    {
      id: 'C3',
      title: '断电保护和现在一样开着',
      result: 'planned',
      note: '每次小写入因此慢约 0.04 毫秒，换来断电时数据库更不容易坏。',
    },
    {
      id: 'C4',
      title: '只有头一版还能换回系统那份，往后不能',
      result: 'needs_user',
      note: '自带的万一出问题，头一版可以再发一版换回去。往后改数据库会用上新写法，就换不回了。要一直能换回，每次改数据库都得避开新写法。',
    },
    {
      id: 'C5',
      title: '安装和升级照旧，子设备自动更新',
      result: 'planned',
      note: '还是一条命令。子设备自动从主机取这份库。安装包大约多 0.9 MB（1%）。',
    },
    {
      id: 'C6',
      title: '页面读取和会话写入不明显变慢',
      result: 'planned',
      note: '试过：读取总耗时是现在的 92%。最多允许到 110%。',
    },
    { id: 'C7', title: '启动日志里能看到用的是哪一版', result: 'planned' },
    {
      id: 'C8',
      title: '从现在的旧版升级上来还没实测',
      result: 'unsure',
      note: '只读过代码。若走不通，现有安装可能升不上来，要改好升级办法才发布。',
    },
    {
      id: 'C9',
      title: '还没在真的 macOS 15 上加载过这份库',
      result: 'unsure',
      note: '若加载不了，macOS 15 上 Vibench 起不来。在 GitHub 的机器上验过才发布。',
    },
    {
      id: 'C10',
      title: '写入快慢是在很忙的机器上量的',
      result: 'unsure',
      note: '忙时量到每次小写入慢约 0.04 毫秒。空闲时重量，若慢得多、想关掉保护，会先问你。',
    },
    {
      id: 'C12',
      title: '不加「平时用旧版 SQLite 跑测试」的检查',
      result: 'left_out',
      note: '自带以后 Vibench 不再用系统那份，这层检查用不上了。',
    },
  ],
);

/** A passage of the plan behind `REVISED` the user wrote on. */
const PASSAGE = '10 分钟没有新的输出，就算没动静';
const SILENT_PAGE = pageOf(
  'silent-worker.md',
  '现在 Worker 卡住了，要你点进去才看得出来。以后它太久没动静，左栏会写明，也给你发一次通知。',
  [
    {
      id: 'C1',
      title: '左栏写着「12 分钟没动静」',
      result: 'planned',
      before: { text: 'search-api  正在工作' },
      after: { text: 'search-api  正在工作 · 12 分钟没动静' },
    },
    {
      id: 'C2',
      title: '10 分钟没有新的输出就提醒',
      result: 'needs_user',
      note: '短了会误报：编译和跑测试常有几分钟没输出。长了你知道得晚。',
    },
    { id: 'C3', title: '网页开着时再弹一个提示', result: 'planned', note: '停 5 秒自己消失。' },
    { id: 'C4', title: '手机上会不会一次来好几条通知', result: 'unsure', note: '几个 Worker 一起卡住时会。没试过。' },
  ],
);
const SILENT_AGAIN = pageOf(
  'silent-worker.md',
  '现在 Worker 卡住了，要你点进去才看得出来。以后它太久没动静，左栏会写明，也给你发一次通知。',
  [
    {
      id: 'C1',
      title: '左栏写着「32 分钟没动静」',
      result: 'planned',
      before: { text: 'search-api  正在工作' },
      after: { text: 'search-api  正在工作 · 32 分钟没动静' },
    },
    {
      id: 'C2',
      title: '30 分钟没有新的输出才提醒',
      result: 'needs_user',
      note: '按你说的从 10 分钟改成 30 分钟。编译和跑测试都在这以内，真卡住了会晚 20 分钟知道。',
    },
    {
      id: 'C5',
      title: '夜里不发通知，早上 9 点一起告诉你',
      result: 'needs_user',
      note: '夜里发，你能马上处理，但会吵醒你。',
    },
    { id: 'C4', title: '几个 Worker 一起卡住时，手机上只来一条通知', result: 'planned' },
  ],
);

const WEEKDAY_PAGE = pageOf(
  'weekday.md',
  '现在命令行里的日期只有月和日，跨周时看不出是哪天。以后后面带上星期，和网页上一样。',
  [
    {
      id: 'C1',
      title: '列表里的日期后面带上星期',
      result: 'planned',
      before: { text: '#12  搜索换成全文索引   12-18 更新' },
      after: { text: '#12  搜索换成全文索引   12-18 周五更新' },
    },
    { id: 'C2', title: '加了 --json 的输出不变', result: 'planned', note: '脚本照旧能读。' },
    { id: 'C3', title: '不跟着系统语言换成英文', result: 'left_out', note: '命令行现在只有中文。' },
  ],
);

const EMPTY_PAGE = pageOf('empty-lists.md', '现在列表是空的时候只有一片白。以后写着为什么空、下一步点哪里。', [
  {
    id: 'C1',
    title: '没有 Issue 时写着「还没有 Issue」和怎么建一个',
    result: 'planned',
    before: { image: 'empty-before.png' },
    after: { image: 'empty-after.png' },
  },
  {
    id: 'C2',
    title: '筛选后没有结果时，不放「新建 Issue」',
    result: 'needs_user',
    note: '那时多半是条件太严，不是没有。放上也行，但会让人以为真的没有。',
  },
]);

const EMPTY_RESULT: CoordinatorAcceptancePage = {
  kind: 'acceptance',
  format: 1,
  follows: CLEARED,
  summary: '列表是空的时候写着为什么空、下一步点哪里。还没有发布，你现在用的版本里看不到。',
  items: [
    {
      id: 'C1',
      title: '没有 Issue 时写着「还没有 Issue」和怎么建一个',
      result: 'done',
      now: { text: '还没有 Issue\n按 C 新建一个，或者从命令行运行 vibench issue create' },
    },
    { id: 'C2', title: '筛选后没有结果时，不放「新建 Issue」', result: 'done' },
  ],
};

const FLOW = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="560" height="96" font-family="-apple-system,PingFang SC,sans-serif" font-size="14" fill="#17181a"><g fill="#f3f4f6" stroke="#7d858f"><rect x="1" y="28" width="130" height="40" rx="8"/><rect x="215" y="28" width="130" height="40" rx="8"/><rect x="429" y="28" width="130" height="40" rx="8"/></g><path d="M133 48h76M347 48h76" stroke="#7d858f" stroke-width="2"/><text x="24" y="53">输入几个字</text><text x="238" y="53">Server 里搜</text><text x="452" y="53">跳到那一条</text></svg>',
)}`;

/** By page, the files that came along: a text, or an image by its address (empty: gone). */
const FILES: Record<string, Record<string, { text: string } | { url: string }>> = {
  [SEARCH]: {
    'after.webp': { url: searchAfter },
    'jump.webp': { url: searchJump },
    'plan/index.md': {
      text: `# 消息搜索：「我的消息」改成搜整个历史的入口

你在一个 Coordinator 里输入几个字，就能在它的全部历史里找到对应的消息并跳过去，不管页面读到了哪里。

![搜索的三步](img/flow.svg)

## 三个范围

| 范围 | 包括 |
|---|---|
| 我的消息 | 你在 Thread 里说的话、你的回答 |
| 发给我的 | Coordinator 的回复、Worker 的交回 |
| 全部消息 | 上面两类，再加提问、Task 和 Worker 干活途中的话 |

按原文找连续的字，不分词，英文不分大小写。用空格分开的几个词要都出现在同一条里。

## 分期

- [一期：在 Thread 里搜](thread-search.md)
- [二期：给 Coordinator 的搜索工具](router-search-tool.md)

## 验收标准

1. 三天前说过的一句话，不往前翻页就能搜到。
2. 设备离线时照常搜。
3. 几千条历史里搜一次，不超过 50 毫秒。
`,
    },
    'plan/thread-search.md': {
      text: `# 一期：在 Thread 里搜

接口：\`GET /api/coordinators/:id/search?q=&scope=&before=\`，一次 30 条，从新到旧。

## 实现

按原文找连续的字，不分词，英文不分大小写。扫一遍要 24 毫秒，先不建索引。

跳过去时，只显示一行的条目下面浮出原文，搜的字标黄。

回到[总的 plan](index.md)。
`,
    },
    'plan/router-search-tool.md': {
      text: '# 二期：给 Coordinator 的搜索工具\n\n先返回编号和一行摘要，要看前后文再读一次。只读，不能改别的 Coordinator。\n',
    },
    'plan/img/flow.svg': { url: FLOW },
  },
  [CHECK]: {
    'plan/coordinator-self-check.md': {
      text: '# 没人管的 Task 和 Flag，到点提醒 Coordinator\n\n每个 Task 单独计时。满 20 分钟没有 Worker 在做、也没有正当的理由停着，就让 Coordinator 看一下。\n\n## 正当地停着\n\n- 在等用户回答\n- 被开着的 Flag 挡住\n- 排在别的 Task 后面\n\n提醒的原话见[怎么写](reminder-words.md)。\n',
    },
    'plan/reminder-words.md': {
      text: '# 提醒怎么写\n\n只写编号、标题和停了多久，不替 Coordinator 出主意。\n',
    },
  },
  [SQLITE]: {
    'plan/bundled-sqlite.md': {
      text: '# 自带 SQLite\n\n安装包里带一份 3.55 的动态库，Server 和 Dispatcher 启动时加载它，加载不了就退出并写明缺哪个文件。\n',
    },
  },
  'A12-1': {
    'plan/silent-worker.md': { text: `# Worker 太久没动静时提醒\n\n${PASSAGE}。编译和跑测试也按这个算。\n` },
  },
  [REVISED]: {
    'plan/silent-worker.md': {
      text: '# Worker 太久没动静时提醒\n\n30 分钟没有新的输出，就算没动静。编译和跑测试也按这个算。\n',
    },
  },
  [QUIET]: {
    'plan/weekday.md': { text: '# 命令行里的日期带上星期\n\n列表和详情共用一个日期函数，只改这一处。\n' },
  },
  [CLEARED]: {
    'empty-before.png': { url: '' },
    'empty-after.png': { url: '' },
    'plan/empty-lists.md': { url: '' },
  },
};

const TYPES: Record<string, string> = { md: 'text/markdown', svg: 'image/svg+xml' };
const fileId = (id: string, path: string) => `cfl_${id}_${path.replaceAll('/', '_')}`;
const filesOf = (id: string): CoordinatorArtifact['files'] =>
  Object.entries(FILES[id] ?? {}).map(([path, file]) => {
    const type = path.split('.').at(-1)!;
    return {
      path,
      fileId: fileId(id, path),
      name: path.split('/').at(-1)!,
      mime: TYPES[type] ?? `image/${type}`,
      size: 'text' in file ? new Blob([file.text]).size : 24 * 1024,
    };
  });

function plansCoordinator(scene: PlanScene) {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(PLANS_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { says, submits, asks, replies } = thread;
  const submission = (
    n: number,
    version: number,
    task: keyof typeof TASKS,
    worker: string,
    title: string,
    page: CoordinatorAcceptancePage,
  ): [number, number, Submission<keyof typeof TASKS>] => [
    n,
    version,
    {
      worker,
      task,
      title,
      name: page.plan!.replace('plan/', '').replace(/\.md$/, '.plan.json'),
      page,
      text: '',
      files: filesOf(`A${n}-${version}`),
    },
  ];

  says(400, '这几件先各写一份方案，我看过再动手。');
  replies(399, '好，写好一份请你看一份。');

  if (scene === 'all') {
    submits(380, '方案写好了。', [submission(2, 1, 'T2', 'empty-lists', '列表是空的时候，写着为什么空', EMPTY_PAGE)]);
    asks(379, [CLEARED]);
    replies(379, '空列表的方案请你看（A2-1）。');
    says(370, '', [], [{ artifact: CLEARED, verdict: 'lgtm' }]);
    replies(369, '好，开始做了。');
    submits(300, '做完了。', [
      [16, 1, { worker: 'empty-lists', task: 'T2', title: '列表是空的时候，写着为什么空', name: 'empty-lists.acceptance.json', page: EMPTY_RESULT, text: '' }],
    ]);
    asks(299, [MADE]);
    replies(299, '空列表的说明做完了，请你看（A16-1）。');
    says(290, '', [], [{ artifact: MADE, verdict: 'lgtm' }]);
    replies(289, '好，T2 完成了。');

    submits(150, '方案写好了。', [submission(12, 1, 'T12', 'silent-worker', 'Worker 太久没动静时告诉你', SILENT_PAGE)]);
    asks(149, ['A12-1']);
    replies(149, 'Worker 没动静时怎么告诉你，方案请你看（A12-1）。');
    says(140, '', [
      { to: 'A12-1', text: '只要手机上有通知，网页上先不弹。' },
      { to: 'A12-1', item: 'C2', text: '10 分钟太短，编译都不止，30 分钟吧。' },
      { to: 'A12-1', item: 'C3', text: '这个不要。' },
      { to: 'A12-1', file: 'plan/silent-worker.md', quote: PASSAGE, text: '跑测试的时候单独算。' },
    ]);
    replies(139, '意见转给 silent-worker 了。');
    submits(60, '方案写好了，没有要你定的。', [
      submission(15, 1, 'T15', 'cli-dates', '命令行里的日期带上星期', WEEKDAY_PAGE),
    ]);
    asks(59, [QUIET]);
    replies(59, '命令行的日期带上星期，方案请你看（A15-1）。没有要你定的，点了 LGTM 就开工。');
    submits(40, '方案写好了，三处请你看。', [
      submission(7, 1, 'T7', 'self-check', '没人管的 Task，到点提醒 Coordinator', CHECK_PAGE),
      submission(9, 1, 'T9', 'bundled-sqlite', '安装包自带 SQLite，不再用系统那份', SQLITE_PAGE),
    ]);
    asks(39, [CHECK, SQLITE]);
    replies(39, '两份方案请你看：没人管的 Task 怎么提醒（A7-1），自带 SQLite（A9-1）。');
  }

  submits(20, '方案写好了，完整的方案附在里面。', [
    submission(4, 1, 'T4', 'message-search', '在整个历史里搜消息，点一条就跳过去', SEARCH_PAGE),
  ]);
  asks(19, [SEARCH]);
  replies(19, '搜消息的方案请你看（A4-1），有三处是先替你定的。');

  if (scene === 'all') {
    submits(8, '照意见改好了。', [
      submission(12, 2, 'T12', 'silent-worker', 'Worker 太久没动静时告诉你', SILENT_AGAIN),
    ]);
    asks(7, [REVISED]);
    replies(7, '照你说的改成 30 分钟，网页上不弹了，请再看一次（A12-2）。');
  }

  const { entries, artifacts, pages, texts } = thread;
  if (scene === 'all') artifacts.find((each) => each.n === 2)!.clearedAt = ago(100);
  const names = scene === 'all' ? Object.keys(TASKS) : ['T4'];
  const workers = [...new Set(artifacts.map((each) => each.worker))];
  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    pages,
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...record.demo.work,
        title: '几件事的方案',
        workers: workers.map((name) => worker(name, idle(ago(8)))),
        tasks: names.map((key) =>
          task(Number(key.slice(1)), TASKS[key as keyof typeof TASKS], {
            createdAt: ago(399),
            updatedAt: ago(8),
            statusSince: ago(399),
            status: 'doing',
          }),
        ),
        artifacts,
        entries,
        blocks: Array.from({ length: thread.batch() }, (_, at) => ({ n: at + 1, state: 'done' as const })),
      },
    },
  };
  return { demo, texts };
}

export function plansWorld(scene: PlanScene, parts: Partial<World> = {}): World {
  const { demo, texts } = plansCoordinator(scene);
  const along = Object.entries(FILES).flatMap(([id, held]) =>
    Object.entries(held).map(([path, file]) => ({ id: fileId(id, path), file })),
  );
  return coordinatorWorld({
    coordinators: [demo],
    coordinatorTexts: {
      ...texts,
      ...Object.fromEntries(along.flatMap(({ id, file }) => ('text' in file ? [[id, file.text]] : []))),
    },
    fileUrls: Object.fromEntries(along.flatMap(({ id, file }) => ('url' in file && file.url ? [[id, file.url]] : []))),
    ...parts,
  });
}
