import type { CoordinatorArtifact, CoordinatorEntryVNext } from '../../lib/api/types.ts';
import {
  artifact,
  idle,
  itemsOf,
  questionGroup,
  routerCall,
  routerReply,
  task,
  userGroupAnswers,
  userPoints,
  userReplies,
  userSays,
  worker,
  workerMessage,
  workerReply,
  working,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// Words that point at something (kb/plans/2026-12-21-worker-questions-and-artifact-loop/pointed-messages.md),
// after its mockup: a Coordinator asked something early on that nobody answered, some sixty entries ago; a Worker
// asks in the middle of its turn; and a plan is in its second version, with a Question asking to approve it. The page reads the
// latest fifty entries, so what the user replies to early on is not there until it is read.

export const POINTED_ID = 'crd_pointed';
/** The Coordinator's reply nobody answered, before what the page reads first. */
export const EARLY = 2;
export const EARLY_WORDS =
  '做全文搜索的话，现在按标题筛选的框要不要去掉？两个输入框放在一起容易用错。不急，开工前定就行。';
export const ASKING = 'search-cli';
export const ASKED = '`--json` 要不要支持？列表命令都有，search 不加的话脚本里没法用。';
const PLANNER = 'search-api';

export const PLAN = 'A3-2';
export const PLAN_TITLE = '搜索接口的 plan';

const at = (hour: number, minute: number) => new Date(Date.UTC(2026, 11, 22, hour - 8, minute)).toISOString();

const planText = (rows: number, backfill: string) => `# 搜索接口的 plan

给 Issue 加全文搜索，Server、Web、CLI 用同一个接口。标题、正文和评论都能搜到。

## 索引

用 SQLite 的 **FTS5**，分词器选 \`trigram\`，中文不用另外装分词库。索引和写入放在同一个事务里，删掉的 Issue 也从索引里拿掉。

${backfill}

## 接口

\`GET /api/search?q=\` 返回 Issue 的编号、标题和命中的一段正文，按相关度排序。一次最多 ${rows} 条，先不分页。

- 空的 \`q\` 返回 400
- 两个字以下的词退回按标题找

跨项目搜索放到下一期。

## 步骤

| 步骤 | 做什么 |
|---|---|
| 1 | 建表和触发器 |
| 2 | 分批回填 |
| 3 | 接口和测试 |

\`\`\`sql
CREATE VIRTUAL TABLE issue_fts USING fts5(title, body, tokenize='trigram');
\`\`\`

## 风险

索引会让数据库变大，估计多出正文的三倍。每个项目的旧数据量不同，回填时间要在真实的库上量一次。
`;

const planVersion = (version: number, entry: number, createdAt: string): CoordinatorArtifact =>
  artifact(3, PLAN_TITLE, {
    version,
    entry,
    turnEndEntry: entry,
    worker: PLANNER,
    name: 'search-plan.md',
    path: '/Users/me/code/vibench/kb/search-plan.md',
    mime: 'text/markdown',
    createdAt,
  });

/** What went on between the early question and now: a Worker's report and the Coordinator's word on it, over and over. */
function filler(from: number, until: number): CoordinatorEntryVNext[] {
  const entries: CoordinatorEntryVNext[] = [];
  for (let seq = from; seq <= until; seq += 2) {
    const n = (seq - from) / 2 + 2;
    const minute = seq - from;
    entries.push(
      workerReply(seq, at(9, minute), PLANNER, `第 ${n} 步做完了，测试都过。`, { inBatch: n, task: 'T1' }),
      routerReply(seq + 1, at(9, minute), n, `第 ${n} 步收下了，${PLANNER} 接着做。`),
    );
  }
  return entries;
}

function pointedCoordinator(): DemoCoordinator {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(POINTED_ID, 'p-vibench', 'dev_local', where, new Date(at(8, 50)));
  const now = new Date(at(15, 20));
  // Entries 3 to 62 are blocks 2 to 31.
  const last = 62;
  const cli = { id: `as_${ASKING}`, n: 1, who: ASKING };
  const asking = workerMessage(last + 1, at(13, 30), cli, 2, ASKED);
  const versions = [planVersion(1, last + 3, at(14, 10)), planVersion(2, last + 6, at(15, 2))];
  const submitted = (seq: number, minute: number, version: number, words: string, inBatch: number) => {
    const reply = workerReply(seq, at(version === 1 ? 14 : 15, minute), PLANNER, words, {
      inBatch,
      task: 'T1',
      git: { branch: 'full-text-search', head: '4f245c1ab0', headChanged: true, dirty: 0 },
    });
    const artifacts = [{ id: `A3-${version}`, title: PLAN_TITLE, path: versions[version - 1]!.path }];
    return { ...reply, content: { ...reply.content, artifacts } } as CoordinatorEntryVNext;
  };
  const entries = [
    userSays(1, at(8, 52), 'Issue 要能搜正文，现在只能按标题筛选。', 1),
    routerReply(EARLY, at(8, 53), 1, `${EARLY_WORDS}\n\n办法我看了三种，建议用 SQLite 自带的全文索引。`),
    ...filler(3, last),
    { ...asking, placement: { ...asking.placement, inBatch: 32 } },
    routerReply(last + 2, at(13, 31), 32, `**${ASKING}** 在问 \`--json\` 要不要，我让它先按支持做，你有别的要求再说。`),
    submitted(last + 3, 10, 1, 'plan 写好了，交成 A3-1。索引用 FTS5 trigram，回填一次做完。', 33),
    routerReply(last + 4, at(14, 11), 33, `${PLANNER} 交了 plan A3-1，等你批准。`),
    userReplies(last + 5, at(14, 40), '回填要分批，一次做完会挡住写入。', last + 3, 34),
    submitted(last + 6, 2, 2, 'plan 改好了，交成 A3-2。回填分批做，按相关度排序。', 34),
    routerCall(last + 7, at(15, 3), 34, 'ask_user', {}, ['Q1']),
    routerReply(last + 8, at(15, 3), 34, `${PLANNER} 改好了 plan（A3-2），回填分批、按相关度排序。请再看一遍。`),
  ];
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now,
      work: {
        ...record.demo.work,
        title: 'Issue 全文搜索',
        workers: [
          worker(PLANNER, idle(at(15, 2)), { role: 'develop' }),
          worker(ASKING, working(at(13, 20)), { role: 'develop' }),
        ],
        tasks: [
          task(1, '搜索的索引和接口', { status: 'doing' }),
          task(3, 'CLI 的 search 命令', { status: 'doing' }),
        ],
        artifacts: versions,
        questions: questionGroup(
          1,
          { askedEntry: last + 7, forWorker: PLANNER, links: [PLANNER, PLAN], createdAt: at(15, 3) },
          [
            [
              `${PLAN_TITLE}可以开始实现了吗？`,
              { options: [{ name: '可以，照这样做' }, { name: '要改' }], recommend: '可以，照这样做' },
            ],
          ],
        ),
        entries,
        blocks: Array.from({ length: 34 }, (_, index) => ({ n: index + 1, state: 'done' as const })),
      },
    },
  };
}

export function pointedWorld(): World {
  const record = pointedCoordinator();
  return {
    ...coordinatorWorld({
      coordinators: [record],
      items: {
        [`as_${PLANNER}`]: [
          itemsOf(`as_${PLANNER}`).text(at(15, 2), '搜索接口的 plan 改好了，交成 A3-2。'),
        ],
        [`as_${ASKING}`]: [],
      },
    }),
    coordinatorTexts: {
      cfl_a3: planText(20, '旧数据一次回填完，回填期间搜索结果可能不全。'),
      cfl_a3_2: planText(
        20,
        '旧数据分批回填，每批 500 条，批与批之间让出写锁 50 毫秒。回填期间搜索结果可能不全，页面上写明「索引还在建」。',
      ),
    },
  };
}

/** The user's own words of every shape at the end of the same Thread, by their seq. */
export const OWN = { answer: 71, direct: 72, short: 73, both: 74, comments: 75, waiting: 76 } as const;

/**
 * The user answered the Question, spoke to a Worker by name, said something short, replied to that with a comment on
 * the plan, commented on it with no words, and has words still waiting.
 */
export function ownWordsWorld(): World {
  const world = pointedWorld();
  const { work } = world.coordinators![0]!.demo;
  const [asked] = work.questions;
  work.questions = [{ ...asked!, status: 'answered', answer: { option: '可以，照这样做' }, answeredBy: 'user' }];
  work.entries = [
    ...work.entries,
    userGroupAnswers(OWN.answer, at(15, 6), [{ n: 1, option: '可以，照这样做' }], 35),
    { ...userSays(OWN.direct, at(15, 8), `@${ASKING} --json 也支持，字段和列表命令一样，输出按更新时间倒序。`, 36), to: ASKING },
    userSays(OWN.short, at(15, 10), '好', 36),
    userPoints(userSays(OWN.both, at(15, 11), '分批可以，两处小改动。', 36), [
      { to: `E:${OWN.short}` },
      { to: PLAN, quote: '一次最多 20 条', text: '改成 50 条' },
    ]),
    userPoints(userSays(OWN.comments, at(15, 11), '', 36), [{ to: PLAN, quote: '空的 `q` 返回 400', text: '返回空列表' }]),
    userSays(OWN.waiting, at(15, 12), '英文按整个词搜。'),
  ];
  work.blocks = [...work.blocks, { n: 35, state: 'done' }, { n: 36, state: 'done' }];
  return world;
}
