import type { AutopilotSettings, CoordinatorMeta, CoordinatorQuestion, DayPart } from '../../lib/api/types.ts';
import {
  decided,
  decision,
  idle,
  left,
  question,
  routerCall,
  systemEvent,
  task,
  worker,
  working,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { ago, submitting } from '../coordinator/submitting.ts';
import { levelNow } from '../fake-server/autopilot.ts';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Autopilot in its levels (kb/plans/2026-12-30-autopilot-levels/index.md): a search in the making. Its stories open at
// noon (storybook/clock.ts), so the times count back from there, in minutes.
//
// - `morning`: the night went by on 推到底: one Question taken without being sure, one sent back and asked again, a
//   release, a plan work began on; 09:00 the rest was over and the Coordinator told of it.
// - `plan`: a plan work went on with at 11:20, one item of it left to the user as a Question.

export const AUTOPILOT_ID = 'crd_autopilot';
export const PLAN_ID = 'A3-1';
const API = 'search-api';
const TASKS = { T1: '搜索接口和索引', T2: '搜索结果页' };

/** Work from 09:00 to 01:00, at night 推到底; and a day with its rest at noon. */
export const NIGHT: DayPart[] = [
  { from: '01:00', rest: 'high' },
  { from: '09:00', rest: null },
];
export const NOON: DayPart[] = [
  { from: '01:00', rest: 'high' },
  { from: '09:00', rest: null },
  { from: '11:30', rest: 'mid' },
  { from: '14:00', rest: null },
];

/** What a user might write for the deputy; long enough not to fit on the page. */
export const PREFERENCES = `# 怎么替我判断

我更在意**以后好不好改**，不太在意现在多写几行。

## 推荐多半不合我意的时候

- 推荐的理由只有「更简单」，没说少了什么
- 为了统一，把已经能用的东西重写一遍
- 界面上多加一个设置项，让用户自己选

## 不算的情况

- 测试里的写法、内部的命名
- 只改提示文字，意思没有变

## 留给我

1. 首页和列表的排法
2. 价格，以及任何和收费有关的字
3. 要删掉一个现有功能

## 碰到两难时

先做能撤回的那个，写一条 Decision，说清楚另一个为什么没选。
`;

type Fields = Partial<CoordinatorQuestion>;
const pick = (names: [string, string], impact: string): Fields => ({
  options: names.map((name) => ({ name })),
  recommend: names[0],
  impact,
});

export type AutopilotScene = 'morning' | 'plan' | 'looking';

function autopilotCoordinator(scene: AutopilotScene, on?: CoordinatorMeta['autopilot']) {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(AUTOPILOT_ID, 'p-vibench', 'dev_local', where, new Date());
  const thread = submitting(TASKS);
  const { add, says, submits, tells, asks, replies } = thread;
  const questions: CoordinatorQuestion[] = [];
  /** Nobody has to do anything about it: it goes along with what comes next. */
  const switched = (minutes: number, content: Parameters<typeof systemEvent>[2]) =>
    add((seq) => ({ ...systemEvent(seq, ago(minutes), content, thread.batch() + 1), expects: 'info' }));
  const asking = (minutes: number, ...each: [n: number, words: string, Fields][]) => {
    const ids = each.map(([n]) => `Q${n}`);
    const askedEntry = add((seq) => routerCall(seq, ago(minutes), thread.batch(), 'ask_user', {}, ids));
    for (const [n, words, fields] of each)
      questions.push(
        question(n, words, { askedEntry, forWorker: API, links: [API], createdAt: ago(minutes), ...fields }),
      );
    return askedEntry;
  };
  const plan = (minutes: number, words: string) =>
    submits(minutes, words, [
      [
        3,
        1,
        {
          worker: API,
          task: 'T2',
          title: '搜索结果页的方案',
          name: 'results-plan.md',
          text: '# 搜索结果页\n\n结果按相关度排，标题里有的排在前面。\n',
          kind: 'plan',
          forUser: '看排序和空结果的样子',
        },
      ],
    ]);

  const night = scene === 'morning';
  says(night ? 670 : 120, night ? '给 Issue 加全文搜索，我去睡了，你往下做' : '给 Issue 加全文搜索，方案出来先给我看');
  replies(night ? 669 : 119, `分成接口和结果页两个 Task，交给 ${API} 了。`);
  if (night) {
    switched(660, { event: 'autopilot_switched', level: 'high', by: 'schedule', until: ago(180) });
    submits(612, '索引建好了，有两件事要定。', [], { worker: API, task: 'T1' });
    const group = asking(
      611,
      [1, '搜索结果一页显示多少条？', pick(['20 条', '50 条'], '一屏能看到多少。')],
      [2, '中文分词用什么？', pick(['SQLite 自带的 trigram', '单独跑一个分词服务'], '两个字的词搜得准不准。')],
    );
    const why = ['和 Issue 列表一样，以后改一个数字就行', '照 D1 先不加新的服务。不过你没说过更看重准还是快'];
    const entry = tells(609, {
        event: 'question_decided',
        group,
        decided: [
          { n: 1, option: '20 条', why: why[0]!, sure: 92 },
          { n: 2, option: 'SQLite 自带的 trigram', why: why[1]!, sure: 62 },
        ],
        left: [],
      });
    Object.assign(questions[0]!, decided('20 条', why[0]!, 92, entry), { statusSince: ago(609) });
    Object.assign(questions[1]!, decided('SQLite 自带的 trigram', why[1]!, 62, entry), { statusSince: ago(609) });
    replies(608, `Q1、Q2 按 deputy 选的告诉 ${API} 了。`);

    submits(500, '接口做完了，可以发布。', [], { worker: API, task: 'T1' });
    const missing = '没写万一出错怎么退回，也没说演练过没有';
    const release = pick(['发布', '等明天再说'], '线上的人什么时候用得到搜索。');
    const first = asking(499, [3, '现在发布 1.5.0 吗？', release]);
    const sent = tells(497, {
        event: 'question_decided',
        group: first,
        decided: [],
        left: [],
        returned: [{ n: 3, missing }],
      });
    Object.assign(questions[2]!, {
      status: 'cancelled',
      statusSince: ago(497),
      cancelledBy: 'deputy',
      cancelReason: missing,
      deputy: { state: 'returned', touches: 'live', missing, why: null, sure: null, entry: sent },
    } satisfies Fields);
    replies(496, '补上再问：先备份线上的数据库，再在测试环境从 1.4.2 升到 1.5.0、退回 1.4.2 各走一遍。');
    submits(440, '备份好了，升级和退回都演练过，退回要 3 分钟。', [], { worker: API, task: 'T1' });
    const second = asking(439, [4, '备份和演练都通过了，现在发布 1.5.0 吗？', release]);
    const go = '备份和演练都通过，出问题退回 1.4.2 要 3 分钟';
    const took = tells(437, {
        event: 'question_decided',
        group: second,
        decided: [{ n: 4, option: '发布', why: go, sure: 84 }],
        left: [],
      });
    const { deputy, ...answered } = decided('发布', go, 84, took);
    Object.assign(questions[3]!, answered, {
      statusSince: ago(437),
      deputy: { ...deputy!, touches: 'live', again: 3 },
    } satisfies Fields);
    replies(436, '1.5.0 已发布。线上搜了 20 个词都对，没有新的报错。');
  }

  const shown = night ? 300 : 42;
  plan(shown, '搜索结果页的方案写好了。');
  asks(shown - 1, [PLAN_ID]);
  if (scene !== 'looking') {
    const leave = [{ item: 'C4', touches: 'yours' as const, missing: '接搜索服务每月要 40 元' }];
    tells(shown - 2, { event: 'file_reviewed', id: PLAN_ID, leave }, [PLAN_ID]);
    asking(shown - 3, [
      5,
      '要接每月 40 元的搜索服务吗？',
      {
        ...pick(['先不接，用自带的', '接上，结果更准'], '多花一笔钱，换两个字的词搜得更准。'),
        links: [API, PLAN_ID],
        ...left('要花钱', 90),
      },
    ]);
    replies(shown - 3, `${PLAN_ID} 先开工了，你看过有意见再改。只有 C4 没动：接搜索服务每月要 40 元，问了 Q5。`);
  }
  if (night) {
    switched(180, { event: 'autopilot_switched', level: 'off', by: 'schedule', until: ago(-780) });
    tells(180, { event: 'autopilot_report', unsure: [2], live: [4], started: [PLAN_ID], taken: [1] });
    replies(
      179,
      `你不在的时候：

- 没把握，请看一眼：Q2 中文分词选了「SQLite 自带的 trigram」
- 改了线上：发布了 1.5.0（Q4）。要退回就说一声，3 分钟能回到 1.4.2
- 没等你看就开工：${PLAN_ID} 搜索结果页的方案，做到一半
- 另外替你定了 Q1`,
    );
  }

  const demo: DemoCoordinator = {
    ...record,
    script: 'none',
    autopilot: on,
    deputyFiles: {
      3:
        scene === 'looking'
          ? { deputy: { state: 'looking', since: ago(shown - 1), version: 1, choices: [] }, started: null }
          : {
              deputy: {
                state: 'done',
                since: ago(shown - 1),
                version: 1,
                choices: [{ item: 'C4', touches: 'yours', missing: '接搜索服务每月要 40 元' }],
              },
              started: ago(shown - 2),
            },
    },
    demo: {
      ...record.demo,
      work: {
        ...record.demo.work,
        title: 'Issue 全文搜索',
        status: { goal: null, summary: null, next: '接口和索引已经交了，接着做结果页。', updatedAt: ago(shown - 3) },
        workers: [
          worker(API, working(ago(shown - 3)), { role: 'execute' }),
          worker('deputy', idle(ago(shown - 2)), { role: 'deputy', fullContext: true }),
        ],
        tasks: Object.entries(TASKS).map(([key, title]) =>
          task(Number(key.slice(1)), title, { status: 'doing', createdAt: ago(119), updatedAt: ago(20) }),
        ),
        decisions: [decision(1, '搜索先只用 SQLite', '不多跑一个服务，数据量在一万条左右够用')],
        artifacts: thread.artifacts,
        questions,
        entries: thread.entries,
        blocks: Array.from({ length: thread.batch() }, (_, index) => ({ n: index + 1, state: 'done' as const })),
      },
    },
  };
  return { demo, texts: thread.texts };
}

/** What an autopilot is on at noon of that day, moved by hand to `manual` for so many minutes. */
export function atNoonOf(day: DayPart[], manual?: { level: 'off' | 'low' | 'mid' | 'high'; minutes: number }) {
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  const until = manual && new Date(noon.getTime() + manual.minutes * 60_000).toISOString();
  const now = levelNow(day, manual ? { level: manual.level, until: until! } : null, noon);
  // The world moves with the clock to noon (atNoon): written as if noon were now.
  return { ...now, until: new Date(Date.parse(now.until) - noon.getTime() + Date.now()).toISOString() };
}

export function autopilotWorld(
  scene: AutopilotScene,
  autopilot: Partial<Omit<AutopilotSettings, 'coordinators'>> = { day: NIGHT },
  on = atNoonOf(autopilot.day ?? NIGHT),
  parts: Partial<World> = {},
): World {
  const { demo, texts } = autopilotCoordinator(scene, on);
  const usual = coordinatorWorld();
  return coordinatorWorld({
    coordinators: [demo, ...(usual.coordinators ?? [])],
    coordinatorTexts: { ...usual.coordinatorTexts, ...texts },
    autopilot,
    ...parts,
  });
}
