import type { CoordinatorAcceptancePage } from '../../lib/api/types.ts';
import { idle, systemEvent, task, worker } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, type Submission as Submitted, submitting } from '../coordinator/submitting.ts';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Files submitted for the user that they have not opened (kb/plans/2026-12-25-unreviewed-artifacts), among every other
// state a file can have: the work on a search again, twelve files.
//
// - `ASKED` waits for the user, a page with nothing to judge: they never saw a plan for it. A2 they shelved.
// - A4 to A8 were not opened and nobody asked the user to look: four pages, and a text that says what to check.
//   Older than what is listed at first: 「显示其余 6 个」 shows them.
// - A3 they gave LGTM and have not opened since its new version. A1 and A12 they opened.
// - A10 and A11, the last submitted, are not for the user: a picture, a log.
// - Three are plans (A2, A3, A6), of two formats; A10 and A11 have no type; the others are result pages.
// - The check of the files told the Coordinator of `CHECKED`, which left them to the user: all come from the plan.

export const UNOPENED_ID = 'crd_unopened';
export const ASKED = 'A9-1';
/** Not opened, as listed: the last submitted first. */
export const UNOPENED = ['A8', 'A7', 'A6', 'A5', 'A4'];
/** Every file by time: what waits and what is shelved first. The first six are listed. */
export const BY_TIME = ['A9', 'A2', 'A12', 'A11', 'A10', 'A3', ...UNOPENED, 'A1'];
/** Told by the check of the files. */
export const CHECKED = ['A4-1', 'A5-1', 'A6-1'];
/** Its earlier version was opened, its latest not. */
export const AGAIN = 'A7';

const TASKS = {
  T1: '搜索框换到顶栏中间',
  T2: '搜索结果页的样子',
  T3: '搜索接口',
  T4: '没有结果时的页面',
  T5: '结果的先后',
  T6: '上线搜索',
  T7: '手机上的搜索',
  T8: 'Worker 下面 Task 的连线',
};
type TaskKey = keyof typeof TASKS;
type Submission = Submitted<TaskKey>;
type Items = CoordinatorAcceptancePage['items'];

const page = (summary: string, items: Items, kind: CoordinatorAcceptancePage['kind'] = 'acceptance') => ({
  kind,
  format: 1 as const,
  summary: `${summary}这次没有发布，你现在用的版本里还看不到。`,
  items,
});
const done = (id: string, title: string, now?: string): Items[number] => ({
  id,
  title,
  result: 'done',
  ...(now && { now: { text: now } }),
});

const PAGES = {
  box: page('搜索框从侧栏搬到了顶栏中间，在哪一页都能搜。', [
    done('C1', '每一页的顶栏中间都有搜索框', '搜 Issue、评论和文件　⌘K'),
  ]),
  api: (paging: string) =>
    page(
      '搜索要能搜正文，一万条 Issue 里不到半秒出结果。',
      [
        { id: 'C1', title: '搜正文和评论，不只搜标题', result: 'planned', after: { text: '搜「重连」\n3 条结果' } },
        { id: 'C2', title: paging, result: 'planned' },
      ],
      'plan',
    ),
  empty: page('没有结果时，页面写着换个词再试，不再是一片空白。', [
    done('C1', '没有结果时写着下一步怎么办', '没有找到「dispathcer」\n换个词，或者去掉项目筛选再试'),
    done('C2', '筛选过的，旁边有「去掉项目筛选」'),
  ]),
  order: page('结果按和搜的词有多相关来排，同样相关的新的在前。', [
    done('C1', '标题里有这个词的排在最前', '1. 断线重连\n2. 托管 Web 断线后自动重连'),
    { id: 'C2', title: '只搜一个字时还是按时间排', result: 'not_done', note: '要换一种索引，另开一件事做。' },
  ]),
  phone: (where: string) =>
    page('手机上打字时，搜索框一直看得见。', [
      done('C1', where, '搜索框在键盘上方，打字时不动'),
      { id: 'C2', title: '真的 iPhone 上的样子', result: 'not_checked' },
    ]),
  speed: page('搜索快了一倍，一万条 Issue 里不到半秒。', [
    done('C1', '一万条 Issue 里搜「重连」，不到半秒出结果', '以前 0.92 秒\n现在 0.41 秒'),
    done('C2', '结果的先后和以前一样'),
  ]),
  lines: page('右边 Worker 列表里，一个 Worker 下面的几个 Task 用一条线连着。', [
    done('C1', '几个 Task 连成一条线，最后一个收在拐角', 'search-web\n├ T2 搜索结果页的样子\n└ T8 连线'),
    done('C2', '只有一个 Task 时没有竖线'),
  ]),
  cli: page('命令行也能搜了，和网页搜到的一样。', [done('C1', 'vibench search 列出找到的 Issue', '#212 断线重连')]),
} satisfies Record<string, unknown>;

function unopenedCoordinator() {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(UNOPENED_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { says, submits, asks, replies, entries, artifacts, texts, pages } = thread;
  const checked = CHECKED.map((id) => ({ id, page: null, task: null, submittedAt: ago(300), dealt: null }));
  const made = (
    n: number,
    version: number,
    task: TaskKey,
    worker: string,
    title: string,
    page: CoordinatorAcceptancePage,
    unopened = false,
  ): [number, number, Submission] => [
    n,
    version,
    { task, worker, title, name: `a${n}.${page.kind}.json`, text: '', page, unopened },
  ];

  says(620, 'Issue 要能搜正文，搜索的界面一起改。先出方案和设计稿，我看过再写。');
  replies(619, '分成几个 Task，要你看的文件交上来就请你看。');
  submits(600, '搜索框搬好了。', [made(1, 1, 'T1', 'search-web', '搜索框在顶栏中间，每一页都能搜', PAGES.box)]);
  replies(599, '搜索框搬到顶栏中间了，前后对比在 A1-1。');
  submits(560, '结果页画了一版。', [
    [
      2,
      1,
      {
        task: 'T2',
        worker: 'search-design',
        title: '搜索结果页的设计稿',
        name: 'results.md',
        text: '# 搜索结果页的设计稿\n\n一条结果写标题、命中的那一句和编号。\n',
        forUser: '一条结果里放的东西够不够',
        kind: 'plan',
      },
    ],
  ]);
  asks(559, ['A2-1']);
  says(540, '', [], [{ artifact: 'A2-1', verdict: 'shelved' }]);
  replies(539, '设计稿先放着，接口照方案做。');
  submits(520, '接口的方案写好了。', [
    made(3, 1, 'T3', 'search-plan', '搜索能搜正文，不到半秒出结果', PAGES.api('结果一次全部列出')),
  ]);
  asks(519, ['A3-1']);
  says(500, '', [], [{ artifact: 'A3-1', verdict: 'lgtm' }]);
  replies(499, '照这份方案做。');

  submits(300, '空结果的页面写好了。', [made(4, 1, 'T4', 'search-web', '没有结果时写着换个词再试', PAGES.empty, true)]);
  replies(299, '没有结果时现在写着怎么办，见 A4-1。');
  submits(270, '先后改好了，只搜一个字的还没有。', [
    made(5, 1, 'T5', 'search-api', '搜到的结果按相关的程度排', PAGES.order, true),
  ]);
  submits(240, '上线的步骤写好了。', [
    [
      6,
      1,
      {
        task: 'T6',
        worker: 'search-api',
        title: '搜索上线的步骤',
        name: 'rollout.md',
        text: '# 搜索上线的步骤\n\n1. 先建索引，旧数据分批回填\n2. 再换网页\n',
        forUser: '先建索引还是先换网页',
        kind: 'plan',
        unopened: true,
      },
    ],
  ]);
  replies(239, '先后和上线的步骤都交了（A5-1、A6-1）。');
  submits(210, '手机上搜索框跟着键盘走了。', [
    made(7, 1, 'T7', 'search-web', '手机上打字时看得见搜索框', PAGES.phone('搜索框贴着键盘')),
  ]);
  submits(200, '验证的人说会跳，改成不动了。', [
    made(7, 2, 'T7', 'search-web', '手机上打字时搜索框不动', PAGES.phone('搜索框停在键盘上方'), true),
  ]);
  thread.add((seq) =>
    systemEvent(seq, ago(170), { event: 'file_check', everyMs: 3_600_000, files: checked }, thread.batch(), CHECKED),
  );
  replies(169, '这三份都是照你同意的方案做完的，不另外请你看，左边标着「没看过」，有空再看。');
  submits(150, '快了一倍。', [made(8, 1, 'T3', 'search-api', '搜索快了一倍，不到半秒出结果', PAGES.speed, true)]);
  replies(149, '搜索不到半秒出结果了，见 A8-1。');
  submits(120, '翻页加进方案了。', [
    made(3, 2, 'T3', 'search-plan', '搜索能搜正文，结果分页', PAGES.api('结果一页 20 条'), true),
  ]);
  says(90, 'Worker 下面有几个 Task 时，用一条线连起来，最后一个收在拐角。');
  submits(60, '连好了，几种个数都看过。', [
    made(9, 1, 'T8', 'task-lines', 'Worker 下面的几个 Task 连成一条线', PAGES.lines, true),
  ]);
  asks(59, [ASKED]);
  replies(59, 'Task 的连线改好了，这是你第一次看到结果，请你看一下 A9-1。');
  submits(30, '截图和压测的记录。', [
    [
      10,
      1,
      { task: 'T2', worker: 'search-web', title: '结果页的截图', name: 'results.png', mime: 'image/png', text: '' },
    ],
    [
      11,
      1,
      {
        task: 'T3',
        worker: 'search-web',
        title: '压测的原始记录',
        name: 'perf.log',
        mime: 'text/plain',
        text: '0.41s',
      },
    ],
  ]);
  submits(12, '命令行也能搜了。', [made(12, 1, 'T3', 'search-cli', '命令行也能搜 Issue 的正文', PAGES.cli)]);
  replies(11, '命令行也能搜了，见 A12-1。');

  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    pages,
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...record.demo.work,
        title: 'Issue 全文搜索',
        workers: [...new Set(artifacts.map((each) => each.worker))].map((name) => worker(name, idle(ago(12)))),
        tasks: Object.entries(TASKS).map(([key, title]) =>
          task(Number(key.slice(1)), title, {
            createdAt: ago(619),
            updatedAt: ago(12),
            statusSince: ago(60),
            status: key === 'T2' ? 'doing' : 'done',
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

export function unopenedWorld(parts: Partial<World> = {}): World {
  const { demo, texts } = unopenedCoordinator();
  return coordinatorWorld({ coordinators: [demo], coordinatorTexts: texts, ...parts });
}
