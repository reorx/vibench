import type { CoordinatorEntryVNext, CoordinatorQuestion, DeputyAccuracy } from '../../lib/api/types.ts';
import {
  idle,
  itemsOf,
  questionGroup,
  routerCall,
  routerReply,
  userSays,
  worker,
  workerReply,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import type { World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// 「标注这道题」 (kb/plans/2026-12-30-deputy-data/index.md): three Questions about trying out the deputy, as in the
// approved prototype, Q5 to Q7. In every one the first option is the recommended one; `SAYS` is what the deputy makes of
// them, which a story brings in with `looked` (fake-server/question-feedback.ts).

export const FEEDBACK_ID = 'crd_feedback';
export const RECHECK = 'deputy-recheck';
export const FEEDBACK_GROUP = 41;

type Deputy = NonNullable<CoordinatorQuestion['deputy']>;

export const SAYS: Record<number, Partial<Deputy>> = {
  5: { touches: 'easy', sure: 58, why: '你最近两次都选了更省额度的做法，这次建议的是最贵的一项。' },
  6: { touches: 'easy', sure: 93, why: '你在 D6 里说过要用新样本复核，A 就是新样本。' },
  7: { touches: 'live', sure: 71, why: '这会改正式环境，写了怎么退回，也演练过。' },
};

/** Looked at without being asked, and not told: with 「每道题都让 deputy 试答」 on. */
export const ALWAYS = Object.fromEntries(
  Object.entries(SAYS).map(([n, says]) => [n, { state: 'left', look: 'always', ...says } as Deputy]),
);

const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

const ASKED: Parameters<typeof questionGroup>[2] = [
  [
    '复核时两个模型各跑几组题？',
    {
      impact: '回答前整批不开跑。neon 的周额度还剩 94%。',
      options: [
        { name: 'Opus 跑 4 组，neon 跑 1 组', description: 'Opus 约 25 美元，能看出偏好有没有帮助。' },
        { name: '两个模型都只跑 1 组', description: 'Opus 约 6.5 美元，最省，看不出偏好有没有帮助。' },
        { name: '抽 120 道，各跑 2 组', description: '有对照，样本少一半多。' },
      ],
      recommend: 'Opus 跑 4 组，neon 跑 1 组',
    },
  ],
  [
    '复核用的题从哪里挑？',
    {
      impact: '决定这次的结果能不能当作启用的依据。',
      options: [
        { name: '最近一周你答过的题', description: '没有拿来调过提示词，结果可信。' },
        { name: '从全部旧题里随机抽', description: '数量多，但混着调过提示词的题。' },
      ],
      recommend: '最近一周你答过的题',
    },
  ],
  [
    '过了门槛以后，什么时候给正式环境打开代答？',
    {
      impact: '打开以后，Autopilot 开着时 deputy 会真的替你答题。',
      options: [
        { name: '跟下一次发布一起打开', description: '少一次重启，出问题要跟着整版退回。' },
        { name: '先在这台 Mac 上试一周', description: '晚一周，能先看到真实的错法。' },
      ],
      recommend: '跟下一次发布一起打开',
    },
  ],
];

/** As much as one Question may have: four options that each take several lines, and a long impact. */
const LONG: Parameters<typeof questionGroup>[2] = [
  [
    '一次失败的导出留下来的半份文件，应该怎么处理？这件事还关系到下一次重试从哪里接着写、磁盘满了时先删谁',
    {
      impact:
        '定了才能写重试。现在失败以后半份文件留在下载目录里，用户会以为已经导完；直接删掉的话，大的对话要从头再来一次，慢的时候要等两三分钟。选了以后三处都会照着改：导出、重试，还有清理旧文件的那个任务。',
      options: [
        '留着半份，文件名后面加上「未完成」，重试时从断开的地方接着写',
        '删掉半份，每次都从头导出',
        '先放在隐藏的目录里，导完了才挪到下载目录',
        '每次问用户要不要留下来',
      ].map((name) => ({
        name,
        description: '用户看到的东西不一样，要写的代码也不一样；以后想换成别的做法，要把已经留下的文件一起迁过去。',
      })),
      recommend: '留着半份，文件名后面加上「未完成」，重试时从断开的地方接着写',
    },
  ],
];

interface Options {
  /** Only the first of the three. */
  one?: boolean;
  long?: boolean;
  change?: (question: CoordinatorQuestion) => Partial<CoordinatorQuestion>;
}

export function feedbackCoordinator({ one, long, change }: Options = {}): DemoCoordinator {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(FEEDBACK_ID, 'p-vibench', 'dev_local', where, new Date(at(30)));
  const entries: CoordinatorEntryVNext[] = [];
  const seq = () => entries.length + 1;
  for (let turn = 1; entries.length < FEEDBACK_GROUP - 3; turn += 1)
    entries.push(
      userSays(seq(), at(0), `第 ${turn} 句话`, turn),
      routerReply(seq() + 1, at(0), turn, `第 ${turn} 个回答`),
    );
  const turn = entries.length / 2 + 1;
  const asked = long ? LONG : one ? ASKED.slice(0, 1) : ASKED;
  const ids = asked.map((_, index) => `Q${5 + index}`);
  entries.push(
    userSays(seq(), at(20), '两个模型都复核一遍，题要用新的', turn),
    workerReply(seq() + 1, at(24), RECHECK, '复核的脚本准备好了，开跑前有几件事要定。', { inBatch: turn }),
    routerCall(FEEDBACK_GROUP, at(24), turn, 'ask_user', {}, ids),
    routerReply(
      FEEDBACK_GROUP + 1,
      at(24),
      turn,
      `开跑以前有${asked.length > 1 ? '三件' : '一件'}事要你定，是 ${RECHECK} 提的。`,
    ),
  );
  const session = itemsOf(`as_${RECHECK}`);
  const questions = questionGroup(
    5,
    { askedEntry: FEEDBACK_GROUP, forWorker: RECHECK, links: [RECHECK], createdAt: at(24) },
    asked,
  );
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      sessions: {
        [`as_${RECHECK}`]: [
          session.input(at(20), '准备两个模型的复核'),
          session.text(at(24), '复核的脚本准备好了，开跑前有几件事要定。'),
          session.end(at(24)),
        ],
      },
      work: {
        ...record.demo.work,
        title: 'deputy 代答复核',
        status: { goal: null, summary: null, next: '等你回答，定了就开跑。', updatedAt: at(24) },
        workers: [worker(RECHECK, idle(at(24)), { role: 'execute' })],
        questions: questions.map((each) => ({ ...each, ...change?.(each) })),
        entries,
        blocks: Array.from({ length: turn }, (_, index) => ({ n: index + 1, state: 'done' })),
      },
    },
  };
}

export const feedbackWorld = (options?: Options, world?: Partial<World>) => ({
  ...coordinatorWorld({ coordinators: [feedbackCoordinator(options)] }),
  ...world,
});

const chosen: Record<number, string> = {
  5: '两个模型都只跑 1 组',
  6: '最近一周你答过的题',
  7: '先在这台 Mac 上试一周',
};

/** All three answered, the deputy having looked at each one unasked. */
export const answeredFeedbackWorld = (world?: Partial<World>) =>
  feedbackWorld(
    {
      change: ({ n }) => ({
        status: 'answered',
        answer: { option: chosen[n]! },
        answeredBy: 'demo',
        statusSince: at(28),
        updatedAt: at(28),
        deputy: ALWAYS[n]!,
        ...(n === 7 && { feedback: { needless: true, differs: 'idea', at: at(28) } }),
      }),
    },
    world,
  );

type Compared = DeputyAccuracy['levels'][number]['questions'];

/** 100 counted, the numbers of the prototype. */
export const ACCURACY: DeputyAccuracy = {
  counted: 100,
  since: at(0),
  levels: (
    [
      ['low', 41, 2],
      ['mid', 78, 9],
      ['high', 86, 11],
    ] as const
  ).map(([level, taken, differs]) => ({
    level,
    taken,
    differs,
    excused: 6,
    questions: Array.from({ length: differs }, (_, index) => ({
      coordinatorId: FEEDBACK_ID,
      n: 5 + (index % 3),
      question: ASKED[index % 3]![0],
      title: 'deputy 代答复核',
      result: 'differs' as const,
    })) as Compared,
  })),
};
