import type { CoordinatorAcceptancePage, CoordinatorArtifact, Item } from '../../lib/api/types.ts';
import { idle, itemsOf, task, worker } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, type Submission, submitting } from '../coordinator/submitting.ts';
import modelsBlocked from '../data/acceptance-page/models-c4-blocked.webp';
import modelsConfirm from '../data/acceptance-page/models-c2-confirm.webp';
import modelsNow from '../data/acceptance-page/models-c1-now.webp';
import modelsProgress from '../data/acceptance-page/models-c3-progress.webp';
import modelsWas from '../data/acceptance-page/models-c1-before.webp';
import wrapDesktopNow from '../data/acceptance-page/wrap-desktop-after.webp';
import wrapDesktopWas from '../data/acceptance-page/wrap-desktop-before.webp';
import wrapPhoneNow from '../data/acceptance-page/wrap-phone-after.webp';
import wrapPhoneWas from '../data/acceptance-page/wrap-phone-before.webp';
import wrapSessionNow from '../data/acceptance-page/wrap-session-after.webp';
import wrapSessionWas from '../data/acceptance-page/wrap-session-before.webp';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Acceptance pages (kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md). The first
// three were written by an agent for work that was really done, their pictures of pretend data:
//
// - `WRAP`: nothing for the user, checked independently; pairs of pictures that switch on a phone, or stand in a column.
// - `MODELS`: one item for the user, two not checked, a tall picture; a picture and a text no Worker looked at.
// - `CLI`: what a command prints, the first item for the user.
// - `SPEED`: one item not done; a pair of words.
// - `REVISED`: a second version, with what the user said of the first: on an item, on the whole page, on one gone. Two
//   for the user: one they commented on, and one they have said nothing of, which stays theirs to judge.
// - `CLEARED`: its pictures were deleted since; the user gave it LGTM.
//
// `quiet` has the first alone, `asked` the second as well, waiting for the user; `all` every one of them.

export const PAGES_ID = 'crd_pages';
export type PageScene = 'quiet' | 'asked' | 'all';

export const WRAP = 'A4-1';
export const MODELS = 'A9-1';
export const CLI = 'A12-1';
export const SPEED = 'A15-1';
export const REVISED = 'A6-2';
export const CLEARED = 'A2-1';

const TASKS = {
  T2: '空列表的说明文字',
  T4: '修复 T3 条目内容折行导致的样式不一致',
  T6: 'Worker 列表里看得到 Task 的全名',
  T11: '第二期前端：版本显示与更新',
  T15: '搜索一万条 Issue 要快',
  T16: '命令行：帮助重排、login 说明、vibench user 查看用户名与改名',
};

/** How `WRAP` was checked, as its Worker said it: a line in the Thread, whole in the Worker's session. */
const CHECKED = [
  '独立验证通过。用截图里的原标题在 320 到 1920 像素的宽度下都是一行，和页上的图一致。iPhone 真机没有验。',
  '## 看过的',
  '- 桌面 1920、1280、1024 像素：Worker 列表里 T3 的长标题只占一行，放不下的写成省略号\n- 手机 390、320 像素：同上，行尾的状态没有被挤出去\n- Worker 的会话里，顶上的 Task 标题和列表里的样子一样',
  '## 和页上写的对过',
  '四张对比图都打开看了，「现在」的两张和我自己截的一致。C4 写的是没验到，我这里也没有真机，结论不变。',
  '## 没验的',
  'iPhone 真机和 Safari。要确认的话，在手机上打开 Worker 列表，看 T3 那一行有没有折行。',
].join('\n\n');

/** The check, and what the Worker was asked after it: its session no longer ends with the reply. */
function checkSession(): Item[] {
  const make = itemsOf('as_label-wrap-check');
  return [
    make.input(ago(195), '照 A4-1 独立验证 T4：长 Task 标题在 Worker 列表里只占一行。'),
    ...[1920, 1280, 1024, 390, 320].map((width) => make.step(ago(190), 'Bash', `截图：Worker 列表，宽 ${width}`)),
    make.text(ago(180), CHECKED),
    make.end(ago(180)),
    make.input(ago(120), '再看一眼：标题里有英文长单词时，也是一行吗？'),
    make.step(ago(119), 'Bash', '截图：标题是一整个长单词'),
    make.text(
      ago(118),
      `也是一行。${'长单词不会把这一行撑宽，放不下的部分同样写成省略号，行尾的状态还在原来的位置。\n\n'.repeat(12)}`,
    ),
    make.end(ago(118)),
  ];
}

const pageOf = (summary: string, items: CoordinatorAcceptancePage['items']): CoordinatorAcceptancePage => ({
  kind: 'acceptance',
  format: 1,
  summary,
  items,
});

const WRAP_PAGE = pageOf(
  'Worker 列表里挂在 Worker 下面的长 Task 标题不再折行，放不下的部分用省略号。这次没有发布，你现在用的版本里还看不到。',
  [
    {
      id: 'C1',
      title: '电脑上，你指出的 T3（最后一行）现在和其他行一样，只占一行',
      result: 'done',
      note: '图里用的是你截图中的标题。鼠标停在标题上可以看到全文。',
      before: { image: 'desktop-before.webp' },
      now: { image: 'desktop-after.webp' },
    },
    {
      id: 'C2',
      title: '手机上每条也只占一行，“T1”“T3”不再被拆成上下两截',
      result: 'done',
      note: '手机上看全文要点两次：先点 Worker，再点里面的 Task 小条。',
      before: { image: 'phone-before.webp' },
      now: { image: 'phone-after.webp' },
    },
    {
      id: 'C3',
      title: '窄屏手机上，Worker 会话顶部的 Task 小条从四行变成两行',
      result: 'done',
      note: '标题和状态现在排在同一行，所以标题在这里露出的字比原来少。',
      before: { image: 'session-before.webp' },
      now: { image: 'session-after.webp' },
    },
    { id: 'C4', title: 'iPhone 真机和 Safari 上的显示', result: 'not_checked' },
  ],
);

const MODELS_PAGE = pageOf(
  '模型页面现在能看出每个 Agent 有没有新版本，并能直接点按钮更新。还没有发布到你在用的版本。下面的图是示例数据。',
  [
    {
      id: 'C1',
      title: '版本旁写明有没有新版本，有就能点更新',
      result: 'done',
      note: '改之前只有版本号。',
      before: { image: 'c1-before.webp' },
      now: { image: 'c1-now.webp' },
    },
    { id: 'C2', title: '更新前先确认，写明有几条会话在运行', result: 'done', now: { image: 'c2-confirm.webp' } },
    {
      id: 'C3',
      title: '更新中能看到进度，完成后标出新增的模型',
      result: 'done',
      note: '上图是更新中，离开页面再回来仍在；下图是更新完成。',
      now: { image: 'c3-progress.webp' },
    },
    {
      id: 'C4',
      title: '更新失败能看到原因并再试；暂停时说明为什么不能更新',
      result: 'done',
      now: { image: 'c4-blocked.webp' },
    },
    {
      id: 'C5',
      title: '我自己加的两句提示，请看措辞',
      result: 'needs_user',
      note: '方案里没写。连接断了或超时，命令可能还在设备上跑，所以我写“不知道”，不写失败。命令跑完版本没变，我照实写。这两种情况只在测试里出现过，没在界面上看过。',
      now: {
        text: '不知道更新有没有成功（14:32）\n和 Devbox 的连接断过，更新可能还在上面继续。点「刷新模型目录」看现在的版本，也可以再试。\n\n刚刚运行了 claude update · 版本没有变，还是 2.1.347。模型目录没有变化。',
      },
    },
    { id: 'C6', title: '没有对真实的 Agent 做过更新，只用模拟数据走过', result: 'not_checked' },
    {
      id: 'C7',
      title: '深色主题和几种提示还没在界面上看过',
      result: 'not_checked',
      note: '几种提示是：设备离线时、查不到最新版本时、点了更新但没能开始时页面上的说明，以及 Coordinator 设置里一个模型名对得上几个不同系列时的提示。',
    },
  ],
);

const CLI_PAGE = pageOf(
  '在自己的终端里运行 vibench --help，现在先看到管理这台 Mac 的命令；用户名可以查看，也可以改。代码已提交，正式安装的 Vibench 要等下次发版才有。',
  [
    {
      id: 'C1',
      title: '帮助开头先列 setup、status、user，login 排在后面',
      result: 'needs_user',
      note: '请看这个帮助的样子是否可以。原来第一条命令是 vibench login，这些管理命令一条都不列。另外我让 vibench help --all 不再重复这段短的：它直接以完整的管理命令开头。',
      now: {
        text: `管理这台 Mac 上的 Vibench：
  vibench setup             第一次设置，或补完没做完的步骤（账号、中转、后台服务）
  vibench status            版本、后台服务和设备是否正常
  vibench user [<用户名>]   查看登录网页用的用户名；带上用户名可重设密码或改名
  升级、回滚、卸载、日志、配置等全部命令：vibench help --all

命令行客户端：让你自己终端里的 Agent 或脚本读写 Vibench。
先运行 vibench login，再到 Vibench 网页上批准。它不是网页登录，只用网页和手机时不需要它。
  vibench login [--name <名字>] [--server <地址>] [--wait <秒>] [--new]
  …（其余客户端命令和会话里的命令）`,
      },
    },
    {
      id: 'C2',
      title: 'vibench user 能查看用户名',
      result: 'done',
      now: { text: '$ vibench user\n这台 Mac 上 Vibench 的用户名：alice\n重设密码：vibench user alice' },
    },
    {
      id: 'C3',
      title: '换一个名字会先确认，再设新密码并改名',
      result: 'done',
      note: '改名后旧名字登不上，新名字能登录。',
      now: {
        text: `$ vibench user bob
这台 Mac 已经有账号 alice（一台 Mac 只有一个账号）。把它改名为 bob 并设新密码吗？原来的登录都会退出。 [y/N] y
密码（至少 8 个字符，输入不显示）：
再输一次（输入不显示）：
账号已改名为 bob 并设了新密码，原来的登录都已退出。`,
      },
    },
    {
      id: 'C4',
      title: 'vibench setup 的账号一步没有真的跑过',
      result: 'not_checked',
      note: '应有的变化：问用户名前多一句说明；已有账号时直接显示现在的用户名，不再问用户名和密码。真跑会在这台 Mac 上注册后台服务，所以没跑，这里没有它的实际文字。',
    },
    {
      id: 'C5',
      title: 'vibench login 在验证码前的两行说明没有看到实际输出',
      result: 'not_checked',
      note: '应说明这是给终端里的 Agent 或脚本申请访问权限、不用输入用户名和密码，以及网页密码忘了怎么重设。',
    },
  ],
);

const SPEED_PAGE = pageOf('一万条 Issue 里搜一个词，从三秒多降到不到半秒。下次发版后你就能用上。', [
  {
    id: 'C1',
    title: '搜「重连」，按下回车到看见结果',
    result: 'done',
    before: { text: '3.2 秒' },
    now: { text: '0.4 秒' },
  },
  {
    id: 'C2',
    title: '只搜一个字，还是要等三秒',
    result: 'not_done',
    note: '要换一种索引才行，和这次的改法不是一回事，我没有接着做。',
  },
  { id: 'C3', title: '结果的先后和以前一样', result: 'done' },
  { id: 'C4', title: 'Intel 的 Mac 上有多快', result: 'not_checked' },
]);

/** For the user on the first page, who did not mention it: so on the second as well. */
const CUT: CoordinatorAcceptancePage['items'][number] = {
  id: 'C5',
  title: '放不下的字换成「…」，字号不变',
  result: 'needs_user',
  note: '你没说过放不下怎么办。缩小字号也放得下，但是手机上看不清。',
};
const NAMES_PAGE = pageOf('Worker 列表里点两下能看到 Task 的全名。这次没有发布，你现在用的版本里还看不到。', [
  {
    id: 'C1',
    title: '先点 Worker，再点里面的 Task 小条，看得到全名',
    result: 'needs_user',
    note: '点一下已经用来打开会话，所以我把全名放在第二下。',
    now: { image: 'two-taps.webp' },
  },
  CUT,
  { id: 'C2', title: '电脑上鼠标停在标题上，看得到全名', result: 'done' },
  { id: 'C3', title: '按住标题能复制全名', result: 'done' },
]);

const NAMES_AGAIN = pageOf('手机上点一下标题，就展开成全名。这次没有发布，你现在用的版本里还看不到。', [
  {
    id: 'C1',
    title: '点一下看得到全名，再点收起',
    result: 'needs_user',
    note: '展开后占两行，下面的条目会往下移一行。',
    before: { image: 'folded.webp' },
    now: { image: 'open.svg' },
  },
  CUT,
  { id: 'C2', title: '电脑上鼠标停在标题上，看得到全名', result: 'done' },
  { id: 'C4', title: '没点开时仍只占一行', result: 'done' },
]);

const EMPTY_PAGE = pageOf('列表是空的时候，现在写着为什么空、下一步点哪里。你在用的版本里已经有了。', [
  {
    id: 'C1',
    title: '没有 Issue 时写着「还没有 Issue」和怎么建一个',
    result: 'done',
    before: { image: 'empty-before.png' },
    now: { image: 'empty-now.png' },
  },
  { id: 'C2', title: '筛选后没有结果时，写的是「没有符合的 Issue」', result: 'done', now: { image: 'filtered.png' } },
]);

const row = (y: number, name: string, words: string[]) =>
  `<text x="16" y="${y}" font-size="14" font-weight="600" fill="#17181a">${name}</text><text x="100" y="${y}" font-size="11.5" fill="#666c75">execute</text>` +
  words
    .map(
      (line, at) => `<text x="${at ? 40 : 16}" y="${y + 22 + at * 18}" font-size="12.5" fill="#3d4147">${line}</text>`,
    )
    .join('');
/** The Worker list with one title unfolded, as drawn for the second version. */
const OPEN = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="430" viewBox="0 0 350 215" font-family="-apple-system,PingFang SC,sans-serif"><rect width="350" height="215" fill="#fff"/>${
    row(28, 'search-api', ['T1  搜索的索引和接口']) +
    row(86, 'tool-calls', ['T3  设计：Worker 会话中工具调用过程的', '渲染（外侧与展开态）']) +
    row(162, 'search-web', ['T5  没有结果时的页面'])
  }</svg>`,
)}`;

/** By page, the pictures it names. */
const PICTURES: Record<string, Record<string, string>> = {
  [WRAP]: {
    'desktop-before.webp': wrapDesktopWas,
    'desktop-after.webp': wrapDesktopNow,
    'phone-before.webp': wrapPhoneWas,
    'phone-after.webp': wrapPhoneNow,
    'session-before.webp': wrapSessionWas,
    'session-after.webp': wrapSessionNow,
  },
  [MODELS]: {
    'c1-before.webp': modelsWas,
    'c1-now.webp': modelsNow,
    'c2-confirm.webp': modelsConfirm,
    'c3-progress.webp': modelsProgress,
    'c4-blocked.webp': modelsBlocked,
  },
  'A6-1': { 'two-taps.webp': wrapSessionNow },
  [REVISED]: { 'folded.webp': wrapPhoneNow, 'open.svg': OPEN },
  [CLEARED]: { 'empty-before.png': '', 'empty-now.png': '', 'filtered.png': '' },
};

const fileId = (id: string, name: string) => `cfl_${id}_${name}`;
const picturesOf = (id: string): CoordinatorArtifact['files'] =>
  Object.keys(PICTURES[id] ?? {}).map((name) => ({
    path: name,
    fileId: fileId(id, name),
    name,
    mime: name.endsWith('.svg') ? 'image/svg+xml' : `image/${name.split('.').at(-1)}`,
    size: 24 * 1024,
  }));

function pagesCoordinator(scene: PageScene) {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(PAGES_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { says, submits, asks, replies } = thread;
  const submission = (
    n: number,
    version: number,
    fields: Omit<Submission<keyof typeof TASKS>, 'text' | 'files'>,
  ): [number, number, Submission<keyof typeof TASKS>] => [
    n,
    version,
    { ...fields, text: '', files: picturesOf(`A${n}-${version}`) },
  ];

  says(400, '这几件一起做。做完给我看结果就行。');
  replies(399, '分成几个 Task，各自做完就告诉你。');

  if (scene === 'all') {
    submits(380, '空列表的说明写好了。', [
      submission(2, 1, {
        worker: 'empty-lists',
        task: 'T2',
        title: '列表是空的时候，写着为什么空',
        name: 'empty.acceptance.json',
        page: EMPTY_PAGE,
      }),
    ]);
    asks(379, [CLEARED]);
    replies(379, '空列表现在写着为什么空、下一步点哪里（A2-1）。');
    says(370, '', [], [{ artifact: CLEARED, verdict: 'lgtm' }]);
    replies(369, '好，T2 做完了。');
  }

  submits(200, '改好了，三种宽度都看过。', [
    submission(4, 1, {
      worker: 'label-wrap-dev',
      task: 'T4',
      title: '长 Task 标题在 Worker 列表里只占一行，不再折行',
      name: 'task-title-one-line.acceptance.json',
      page: WRAP_PAGE,
    }),
  ]);
  const checkedAt = submits(
    180,
    CHECKED,
    [],
    { worker: 'label-wrap-check', task: 'T4' },
  );
  replies(179, '长 Task 标题在 Worker 列表里现在只占一行。还没有发布，前后对照见 A4-1。');

  if (scene === 'all') {
    submits(150, '点两下能看到全名。', [
      submission(6, 1, {
        worker: 'label-wrap-dev',
        task: 'T6',
        title: 'Worker 列表里看得到 Task 的全名',
        name: 'task-names.acceptance.json',
        page: NAMES_PAGE,
      }),
    ]);
    asks(149, ['A6-1']);
    replies(149, 'Worker 列表里能看到 Task 的全名了，怎么点请你看一下（A6-1）。');
    says(140, '', [
      { to: 'A6-1', item: 'C1', text: '看全名要点两次太麻烦，点一下就该能看。' },
      { to: 'A6-1', item: 'C3', text: '复制用不上，去掉吧。' },
      { to: 'A6-1', text: '先把手机上做好，电脑上现在这样就行。' },
    ]);
    replies(139, '意见转给 label-wrap-dev 了。');
    submits(60, '搜索快了，单个字的还没有。', [
      submission(15, 1, {
        worker: 'search-perf',
        task: 'T15',
        title: '一万条 Issue 里搜索，不到半秒出结果',
        name: 'search-speed.acceptance.json',
        page: SPEED_PAGE,
      }),
    ]);
    replies(59, '搜索从三秒多降到不到半秒（A15-1），下次发版后能用上。只搜一个字还是慢，要不要另开一件事做，你定。');
  }

  if (scene !== 'quiet') {
    submits(20, '页面做好了，更新的整个过程都能在上面走完。', [
      submission(9, 1, {
        worker: 'model-page-dev',
        task: 'T11',
        title: '模型页面能看到 Agent 有没有新版本，并直接更新',
        name: 'model-update.acceptance.json',
        page: MODELS_PAGE,
      }),
    ]);
    asks(19, [MODELS]);
    replies(19, '模型页面能直接更新 Agent 了，还没有发布。有两句提示的措辞请你看（A9-1）。');
  }

  if (scene === 'all') {
    submits(14, '帮助重新排过了。', [
      submission(12, 1, {
        worker: 'login-page-dev',
        task: 'T16',
        title: '帮助先列管理命令，可改用户名',
        name: 'cli-help-user.acceptance.json',
        page: CLI_PAGE,
      }),
    ]);
    asks(13, [CLI]);
    replies(13, 'vibench --help 现在先列管理命令，用户名也能改了（A12-1）。帮助的样子请你看。');
    submits(8, '改成点一下了，复制去掉了。', [
      submission(6, 2, {
        worker: 'label-wrap-dev',
        task: 'T6',
        title: '手机上点一下就看得到 Task 的全名',
        name: 'task-names.acceptance.json',
        page: NAMES_AGAIN,
      }),
    ]);
    asks(7, [REVISED]);
    replies(7, '照你说的改成点一下就看得到全名，请你再看一次（A6-2）。');
  }

  const { entries, artifacts, pages, texts } = thread;
  if (scene === 'all') artifacts.find((each) => each.n === 2)!.clearedAt = ago(100);
  const done: Record<string, { kind: 'independent' | 'user'; by: string | null }> = {
    T2: { kind: 'user', by: null },
    T4: { kind: 'independent', by: 'label-wrap-check' },
  };
  const names = scene === 'all' ? Object.keys(TASKS) : scene === 'asked' ? ['T4', 'T11'] : ['T4'];
  const workers = [...new Set([...artifacts.map((each) => each.worker), 'label-wrap-check'])];
  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    pages,
    pageChecks: { [WRAP]: { by: 'independent', worker: 'label-wrap-check', entry: checkedAt } },
    pageMarks: {
      [MODELS]: [
        { item: 'C3', side: 'now', kind: 'image' },
        { item: 'C5', side: 'now', kind: 'text' },
      ],
    },
    demo: {
      ...record.demo,
      now: new Date(),
      sessions: { 'as_label-wrap-check': checkSession() },
      work: {
        ...record.demo.work,
        title: '界面和命令行的几处改动',
        workers: workers.map((name) => worker(name, idle(ago(8)), { independentCheck: name === 'label-wrap-check' })),
        tasks: names.map((key) => {
          const approval = done[key];
          return task(Number(key.slice(1)), TASKS[key as keyof typeof TASKS], {
            createdAt: ago(399),
            updatedAt: ago(8),
            statusSince: ago(approval ? 170 : 399),
            status: approval ? 'done' : 'doing',
            ...(approval && { approval: { ...approval, staleSince: null } }),
          });
        }),
        artifacts,
        entries,
        blocks: Array.from({ length: thread.batch() }, (_, at) => ({ n: at + 1, state: 'done' as const })),
      },
    },
  };
  return { demo, texts };
}

export function pagesWorld(scene: PageScene, parts: Partial<World> = {}): World {
  const { demo, texts } = pagesCoordinator(scene);
  return coordinatorWorld({
    coordinators: [demo],
    coordinatorTexts: texts,
    fileUrls: Object.fromEntries(
      Object.entries(PICTURES).flatMap(([id, held]) =>
        Object.entries(held).flatMap(([name, url]) => (url ? [[fileId(id, name), url]] : [])),
      ),
    ),
    ...parts,
  });
}
