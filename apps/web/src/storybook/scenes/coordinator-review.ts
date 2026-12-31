import { idle, questionGroup, routerCall, task, worker } from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, type Submission as Submitted, submitting } from '../coordinator/submitting.ts';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Files the user is asked to review (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md),
// after its mockup: the work on a search. Times count back from now. What a file waits for, or was done with it, is
// read from the entries (coordinator/reviews.ts), so a scene is only what was said in order:
//
// - `one`: the screenshots of a search box (A5, a report with two images) wait.
// - `group`: a plan in three files (A10, A11, A12) waits, asked for in one call, with a word of the Coordinator.
// - `dealt`: that plan, dealt with and sent: LGTM, comments, shelved. Then one more turn of the same Worker and Task:
//   four files (A13 to A16), and only the last is to be reviewed.
// - `past`: nothing waits; one of each other state: LGTM, comments, shelved with a newer version, withdrawn.
// - `many`: all of the above, a plan commented on and asked for again (A3-2), an HTML design (A7), three Questions.
//
// The plans say they are plans, and what was made of the first that it is a result; the rest has no kind.

export const REVIEW_ID = 'crd_review';
export type ReviewScene = 'one' | 'group' | 'dealt' | 'past' | 'many' | 'result' | 'finished' | 'mixed';

export const SHOTS = 'A5-1';
export const PLAN = 'A3-2';
export const DESIGN = 'A7-1';
export const GROUP = ['A10-1', 'A11-1', 'A12-1'];
/** Two passages of A10 and A11, to annotate. */
export const PASSAGES = ['一期不改接口，先做', '同义词表是仓库里的一个文件'];

const PLAN_TEXT = (order: string, backfill: string) => `# 搜索接口的 plan

## 做法

- 索引用 **SQLite FTS5 trigram**，中文不用另外分词。
- 接口是 \`GET /api/search?q=\`，${order}，一页 20 条。
- 新写入的 Issue 和评论在同一个事务里进索引。

## 回填旧数据

${backfill}

## 不做的事

- 拼音搜索、同义词。
- 跨项目搜索。
`;

const SHOTS_TEXT = `# 窄屏搜索框的截图

390 像素宽。筛选收进右边的按钮，点了从底部弹出。

## 有结果

![有结果](results.png)

## 没有结果

![没有结果](empty.png)

没有结果时，原来的「筛选」换成「清空」；下面多一个「去掉项目筛选」。
`;

const TOTAL_TEXT = `# 搜索二期：总 plan

一期上线两周，搜得到但搜不准。二期分三步补上。

| 期 | 做什么 | 做到哪算完 |
|---|---|---|
| 一 | 拼音和同义词 | 打「ribao」能搜到「日报」 |
| 二 | 跨项目搜索 | 不选项目也能搜，结果写明是哪个项目 |

## 顺序

一期不改接口，先做。二期要给接口加一个参数，和一期互不影响。
`;

const PINYIN_TEXT = `# 一期：拼音和同义词

- 写入时多存一列拼音首字母和全拼，和正文一起进索引。
- 同义词表是仓库里的一个文件，改了要重建索引。

打「ribao」和「rb」都能搜到标题里有「日报」的 Issue。
`;

const CROSS_TEXT = `# 二期：跨项目搜索

- 不选项目时搜全部没归档的项目。
- 归档的项目默认不搜，页面底部写「另有 3 条在归档的项目里」。
`;

const DESIGN_PAGE = (extra = '') => `<!doctype html><html><head><meta charset="utf-8"><title>搜索结果页</title><style>
body{margin:0;padding:22px;font:14px/1.6 -apple-system,'PingFang SC',sans-serif;color:#1d1d1d;background:#fbfaf7}
h1{font-size:19px}.q,.r{padding:11px 14px;border:1px solid #dcd7ca;border-radius:10px;background:#fff;margin-bottom:12px}
.r p{margin:3px 0;color:#555}small{color:#8a8576}mark{background:#ffe48f}</style></head><body><h1 id="design">搜索结果</h1>
<div class="q">断线重连</div>
<div class="r"><b>托管 Web 断线后自动重连</b><p>…中转断开时先等 2 秒再<mark>重连</mark>，第三次失败才提示…</p><small>#212 · vibench${extra}</small></div>
<div class="r"><b>Dispatcher 掉线的提醒</b><p>…设备<mark>断线</mark>超过 5 分钟才写进设备页…</p><small>#198 · vibench${extra}</small></div>
</body></html>`;

const svg = (body: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="390" height="260" viewBox="0 0 260 173" font-family="-apple-system,sans-serif"><rect width="260" height="173" fill="#f6f6f6"/><rect x="14" y="14" width="232" height="30" rx="8" fill="#fff" stroke="#cfcfcf"/>${body}</svg>`)}`;
const word = (x: number, y: number, size: number, text: string, more = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="#222" ${more}>${text}</text>`;
const BUTTON = (label: string) =>
  `<rect x="196" y="19" width="44" height="20" rx="6" fill="#1d1d1d"/><text x="218" y="32.5" font-size="10" fill="#fff" text-anchor="middle">${label}</text>`;
const RESULTS_SHOT = svg(
  word(24, 33, 11, 'dispatcher') +
    BUTTON('筛选') +
    ['Dispatcher 断线后自动重连', 'Dispatcher 进程登记重构', '中转断开时的提示']
      .map((title, at) => word(16, 68 + at * 38, 11.5, title) + word(16, 83 + at * 38, 9.5, `#${212 + at} · vibench`))
      .join(''),
);
const EMPTY_SHOT = svg(
  word(24, 33, 11, 'dispathcer') +
    BUTTON('清空') +
    word(130, 92, 12, '没有找到「dispathcer」', 'text-anchor="middle"') +
    word(130, 110, 10, '换个词，或者去掉项目筛选再试', 'text-anchor="middle"') +
    `<rect x="86" y="124" width="88" height="24" rx="7" fill="#fff" stroke="#bbb"/>${word(130, 140, 10.5, '去掉项目筛选', 'text-anchor="middle"')}`,
);

const TASKS = {
  T1: '搜索的索引和接口',
  T2: '网页的搜索框',
  T3: '一万条 Issue 的搜索耗时',
  T4: '搜索结果页的样子',
  T5: '没有结果时的页面',
  T6: '搜索二期的规划',
};
type TaskKey = keyof typeof TASKS;

type Submission = Submitted<TaskKey>;

const shot = (path: string) => ({ path, fileId: `cfl_a5_${path}`, name: path, mime: 'image/png', size: 48 * 1024 });

function reviewCoordinator(scene: ReviewScene) {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(REVIEW_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { add, says, submits, asks, withdraws, replies, entries, artifacts: list, texts } = thread;
  const shelves = (minutes: number, id: string) => {
    says(minutes, '', [], [{ artifact: id, verdict: 'shelved' }]);
  };

  const plan = (version: number, order: string, backfill: string, forUser: string): [number, number, Submission] => [
    3,
    version,
    { worker: 'search-api', task: 'T1', title: '搜索接口的 plan', name: 'plan.md', text: PLAN_TEXT(order, backfill), kind: 'plan', forUser },
  ];
  const picture = (version: number, forUser: string): [number, number, Submission] => [
    8,
    version,
    { worker: 'search-design', task: 'T5', title: '空结果的插画', name: 'empty.png', mime: 'image/png', text: '', forUser },
  ];

  says(400, 'Issue 要能搜正文，现在只能按标题筛选。先出方案和界面，我看过再写。');
  replies(399, '分成六个 Task：方案对比、接口、搜索框、结果页、压测和二期规划。要你看的文件交上来就请你看。');

  if (scene === 'past' || scene === 'many') {
    submits(330, '对比写好了，建议用 FTS5。', [
      [
        2,
        1,
        {
          worker: 'search-research',
          task: null,
          asked: '查一下 SQLite FTS5 和 Meilisearch 哪个合适，写成一页给我',
          title: '全文搜索的方案对比',
          name: 'options.md',
          text: '# 全文搜索的方案对比\n\n数据量在一万条 Issue 左右，FTS5 够用，不用多跑一个服务。\n',
          forUser: '建议用 FTS5，看理由够不够',
        },
      ],
    ]);
    asks(329, ['A2-1']);
    replies(329, '方案对比（A2-1）交上来了，请你看。');
    says(300, '', [], [{ artifact: 'A2-1', verdict: 'lgtm' }]);
    replies(299, '按 FTS5 做，search-api 开始写接口的 plan。');

    submits(240, '插画画了一版。', [picture(1, '画风合不合适')]);
    asks(239, ['A8-1']);
    replies(239, '空结果的插画（A8-1）请你看。');
    shelves(230, 'A8-1');
    submits(200, '线条改成了深色。', [picture(2, '线条改成了深色')]);
    replies(199, '插画你先搁置了，T5 等着。新版是 A8-2，想看时再看。');

    submits(190, '压测的数据整理好了。', [
      [
        9,
        1,
        {
          worker: 'search-perf',
          task: 'T3',
          title: '压测的结论',
          name: 'perf.md',
          text: '# 压测的结论\n\n一万条 Issue，两个字的词 8 毫秒。\n',
          forUser: '8 毫秒够不够快',
        },
      ],
    ]);
    asks(189, ['A9-1']);
    replies(189, '压测的结论（A9-1）请你看。');
    says(180, '压测不用我看，你定。');
    withdraws(179, ['A9-1'], '你说压测由我定，8 毫秒够用');
    replies(179, '好，压测的结论我定了：够用。');

    submits(170, 'plan 写好了。', [
      plan(1, '按创建时间排序', '一次回填全部旧数据，回填期间暂停写入，预计 2 分钟。', '回填旧数据的做法，和结果怎么排序'),
    ]);
    asks(169, ['A3-1'], '你点了 LGTM，T1 就开工。');
    replies(169, '接口的 plan（A3-1）请你看。');
    says(150, '', [
      { to: 'A3-1', text: '方向可以，回填的部分重写一下。' },
      { to: 'A3-1', quote: '一次回填全部旧数据，回填期间暂停写入', text: '不能停写入，分批做。' },
    ]);
    replies(149, '意见转给 search-api 了。');
  }
  if (scene === 'many') {
    submits(38, '按意见改好了。', [
      plan(
        2,
        '按相关度排序，同分按更新时间',
        '旧数据分批回填，每批 500 条，批与批之间让出写锁 50 毫秒。回填期间搜索结果可能不全。',
        '回填改成了分批，排序改成了按相关度，看这两段',
      ),
    ]);
    asks(37, [PLAN], '你点了 LGTM，T1 就开工。');
    replies(37, '接口的 plan 改好了（A3-2），请你再看一次。');
    submits(20, '结果页的设计稿做好了。', [
      [
        7,
        1,
        {
          worker: 'search-design',
          task: 'T4',
          title: '搜索结果页的设计稿',
          name: 'results.html',
          mime: 'text/html',
          text: DESIGN_PAGE(),
          forUser: '一条结果里放的东西够不够',
        },
      ],
    ]);
    asks(19, [DESIGN]);
    replies(19, '结果页的设计稿（A7-1）请你看。');
  }
  const read = scene === 'result' || scene === 'finished' || scene === 'mixed';
  if (scene === 'one' || scene === 'many' || read) {
    submits(12, '窄屏的样子截好了，两张图在报告里。', [
      [
        5,
        1,
        {
          worker: 'search-web',
          task: 'T2',
          title: '窄屏搜索框的截图',
          name: 'narrow.md',
          text: SHOTS_TEXT,
          ...(read ? { kind: 'result' as const, unopened: true } : {}),
          forUser: '按钮的文字，和没有结果时的样子',
          files: [shot('results.png'), shot('empty.png')],
        },
      ],
    ]);
    if (scene === 'mixed') {
      submits(11, '二期的规划写好了。', [
        [
          10,
          1,
          {
            worker: 'search-plan',
            task: 'T6',
            title: '搜索二期方案',
            name: 'index.md',
            text: TOTAL_TEXT,
            kind: 'plan',
            forUser: '请确认分期和范围',
          },
        ],
      ]);
      asks(10, [SHOTS, 'A10-1']);
      replies(10, '先看窄屏上的搜索框，再看二期方案。');
    } else {
      asks(11, [SHOTS], scene === 'result' ? '看完没有要改的就合入。' : undefined);
      replies(11, '窄屏搜索框的截图（A5-1）请你看。');
    }
  }
  const grouped = scene === 'group' || scene === 'dealt' || scene === 'many';
  const of = { worker: 'search-plan', task: 'T6' as const };
  if (grouped) {
    submits(8, '二期的规划写好了，一份总的、两份分期的。', [
      [10, 1, { ...of, title: '搜索二期：总 plan', name: 'index.md', text: TOTAL_TEXT, kind: 'plan', forUser: '分期的先后，和每期做到哪算完' }],
      [11, 1, { ...of, title: '一期：拼音和同义词', name: 'pinyin.md', text: PINYIN_TEXT, kind: 'plan', forUser: '同义词表放在哪、谁来维护' }],
      [12, 1, { ...of, title: '二期：跨项目搜索', name: 'cross.md', text: CROSS_TEXT, kind: 'plan' }],
    ]);
    asks(7, GROUP, '三份一起看。总 plan 定了，另外两份才好开工。');
  }
  const questioned =
    scene === 'many' ? add((seq) => routerCall(seq, ago(6), thread.batch(), 'ask_user', {}, ['Q1', 'Q2', 'Q3'])) : 0;
  if (grouped) replies(6, '二期的规划（A10 到 A12）请你看。');
  if (scene === 'dealt') {
    says(
      5,
      '',
      [
        { to: 'A11-1', text: '同义词先放十个' },
        { to: 'A12-1', text: '月底再看' },
      ],
      [
        { artifact: 'A10-1', verdict: 'lgtm' },
        { artifact: 'A12-1', verdict: 'shelved' },
      ],
    );
    replies(5, '一期可以开工了，同义词先放十个。');
    submits(3, '一期做完了，上线的步骤要你看一下。', [
      [13, 1, { ...of, title: '一期的改动', name: 'changes.md', kind: 'result', text: '# 一期的改动\n\n拼音和同义词都能搜到了。\n' }],
      [14, 1, { ...of, title: '一期的验证记录', name: 'checks.md', text: '# 一期的验证记录\n\n四十个词都搜到了该有的结果。\n' }],
      [15, 1, { ...of, title: '一期前后的耗时', name: 'timing.md', text: '# 一期前后的耗时\n\n8 毫秒，加了拼音后 9 毫秒。\n' }],
      [16, 1, { ...of, title: '一期上线的步骤', name: 'rollout.md', text: '# 一期上线的步骤\n\n先建索引，再换网页。\n', forUser: '先后的次序' }],
    ]);
    asks(2, ['A16-1']);
    replies(2, '一期上线的步骤（A16-1）请你看。');
  }

  const shared = { askedEntry: questioned, createdAt: ago(6) };
  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now: new Date(),
      work: {
        ...record.demo.work,
        title: 'Issue 全文搜索',
        workers: [...new Set(list.map((each) => each.worker))].map((name) => worker(name, idle(ago(12)))),
        tasks: Object.entries(TASKS).map(([key, title]) =>
          task(Number(key.slice(1)), title, {
            createdAt: ago(399),
            updatedAt: ago(12),
            statusSince: ago(399),
            status:
              (key === 'T2' && scene === 'finished') || (key === 'T3' && (scene === 'past' || scene === 'many'))
                ? 'done'
                : 'doing',
          }),
        ),
        artifacts: list,
        questions: questioned
          ? questionGroup(1, shared, [
              [
                '两个字以下的词怎么搜？',
                { options: [{ name: '按标题找', description: '快，但正文里的搜不到' }, { name: '扫一遍正文' }], recommend: '按标题找' },
              ],
              ['删掉的 Issue 还能搜到吗？', { options: [{ name: '搜不到' }, { name: '能搜到，标明已删除' }], recommend: '搜不到' }],
              ['CLI 要不要一起做？', { options: [{ name: '一起做' }, { name: '先只做网页' }], recommend: '先只做网页' }],
            ])
          : [],
        entries,
        blocks: Array.from({ length: thread.batch() }, (_, at) => ({ n: at + 1, state: 'done' as const })),
      },
    },
  };
  return { demo, texts };
}

export function reviewWorld(scene: ReviewScene, parts: Partial<World> = {}): World {
  const { demo, texts } = reviewCoordinator(scene);
  return coordinatorWorld({
    coordinators: [demo],
    coordinatorTexts: texts,
    fileUrls: { [shot('results.png').fileId]: RESULTS_SHOT, [shot('empty.png').fileId]: EMPTY_SHOT },
    ...parts,
  });
}
