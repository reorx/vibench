import type { CoordinatorOverviewCard } from '@/lib/api/types.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import {
  flag,
  overviewMaterials,
  overviewWritten,
  question,
  routerReply,
  task,
  userOverview,
  userSays,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { routerAt, VIBENCH } from '../coordinator/work-demo.ts';
import {
  NOON,
  NOON_CARD,
  NOON_NEW,
  NOW,
  RELEASE,
  RELEASE_CARD,
  RELEASE_NEW,
  type SceneTask,
} from './coordinator-overview-data.ts';
import { coordinatorWorld } from './coordinators.ts';

// Overview (kb/plans/2026-12-17-overview-command/index.md「界面」), on the records the approved mockup was drawn
// from: a Coordinator of 32 Tasks (`release`) and one of 108, later 111 (`noon`). `latest` is how the Overview
// asked for last stands; without it none was asked yet. Times count back from now.

export const OVERVIEW_ID = 'crd_overview';

export type LatestOverview =
  | 'written'
  | 'changed'
  | 'large'
  | 'large-changed'
  | 'all-done'
  | 'older'
  | 'writing'
  | 'returned'
  | 'failed'
  | 'queued'
  | 'unplaced'
  | 'raw';

/** The Tasks as they stand, `statuses` changed, `added` created since. */
function tasksOf(list: readonly SceneTask[], statuses: Record<number, string> = {}, added: readonly SceneTask[] = []) {
  return [...list, ...added].map(({ n, title, status, deps, workers }) =>
    task(n, title, { status: (statuses[n] ?? status) as never, dependsOn: deps, workers }),
  );
}

const RELEASE_CITED = { Q57: 'open', Q60: 'answered' };
const NOON_CITED = { Q179: 'open', F8: 'open' };
// The release card's highlight comes from the reply at seq 2.
const release: CoordinatorOverviewCard = {
  ...RELEASE_CARD,
  highlight: { ...RELEASE_CARD.highlight!, refs: [...RELEASE_CARD.highlight!.refs, 'E:2'] },
  cited: RELEASE_CITED,
};
const noon: CoordinatorOverviewCard = { ...NOON_CARD, cited: NOON_CITED };

/** 111 Tasks, all through: every line folds to one row where it stands. */
function allDone(): CoordinatorOverviewCard {
  const placed = new Set(noon.lines.flatMap((line) => line.rows.flatMap((row) => row.tasks)));
  const left = NOW.filter(({ n }) => !placed.has(n)).map(({ n }) => n);
  return {
    highlight: { text: '111 个 Task 全部了结，没有在做的。本地 master 上的改动还没发布，要发布时告诉我。', refs: [] },
    waiting: [],
    lines: noon.lines.map((line, index) => ({
      name: line.name,
      now: { text: '全部合入', refs: [] },
      rows: [
        { text: '', refs: [], tasks: line.rows.flatMap((row) => row.tasks) },
        ...(index === 1 ? [{ text: '', refs: [], tasks: left }] : []),
      ],
    })),
    unplaced: [],
    tasks: NOW.map(({ n, status, workers }) => ({ n, status, workers })),
    cited: {},
  };
}

function unplaced(): CoordinatorOverviewCard {
  const out = new Set([14, 20, 31]);
  return {
    ...release,
    lines: release.lines.map((line) => ({
      ...line,
      rows: line.rows.flatMap((row) => {
        if (row.tasks.length === 0) return [row];
        const tasks = row.tasks.filter((n) => !out.has(n));
        return tasks.length ? [{ ...row, tasks }] : [];
      }),
    })),
    unplaced: [...out],
  };
}

const RAW = {
  ...release,
  lines: [],
  raw: '落地页和调查页已经上线，第二轮改版在做。onboarding 的向导做完了，授权实测还没做，要等你到场。\n\n分发离 1.0.0 还差安装脚本和发布命令。文档一直没开，它不依赖任何实测，随时能开工。',
  unplaced: RELEASE.map(({ n }) => n),
};

function overviewCoordinator(latest?: LatestOverview): DemoCoordinator {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const now = ago(0);
  const large = latest === 'large' || latest === 'large-changed' || latest === 'all-done';
  const entries: ThreadEntry[] = [
    userSays(
      1,
      ago(180),
      large ? '把 Coordinator 机制里记下的问题一项项做完' : '把落地页、分发和 onboarding 推到 1.0.0',
      1,
    ),
    routerReply(2, ago(178), 1, '好，先拆成几条线，文档那条也算上。'),
  ];
  const blocks = [{ n: 1, state: 'done' }];
  let tasks = tasksOf(RELEASE);
  let questions = [
    question(57, '现场实测什么时候开始？', { askedEntry: 2 }),
    question(60, '落地页先画哪一节？', {
      askedEntry: 2,
      status: 'answered',
      answer: { text: '故事里的一天' } as never,
    }),
  ];
  let flags = [flag(8, '设置向导还没提交的改动挡着合入', { blocking: true })];
  /** The `/overview` of block `n` at seq `seq`, with what came of it. */
  const ask = (n: number, seq: number, at: string, card: CoordinatorOverviewCard | null, reply: string | null) => {
    entries.push(userOverview(seq, at, '/overview', n), overviewMaterials(seq + 1, at, n));
    if (card) entries.push(overviewWritten(seq + 2, at, n, card));
    if (reply) entries.push(routerReply(seq + 3, at, n, reply));
    blocks.push({ n, state: reply ? 'done' : 'processing' });
  };
  const said = 'Overview 写好了，最该先定的是文档那条线要不要开。';
  if (latest === 'older') {
    ask(2, 3, ago(90), release, said);
    entries.push(userSays(7, ago(30), '分发那条先放一放', 3), routerReply(8, ago(29), 3, '好，分发先停在这里。'));
    blocks.push({ n: 3, state: 'done' });
    ask(4, 9, now, release, said);
  } else if (latest === 'changed') {
    ask(2, 3, ago(40), release, said);
    tasks = tasksOf(RELEASE, { 28: 'done', 14: 'submitted', 12: 'doing' }, RELEASE_NEW);
  } else if (latest === 'large' || latest === 'large-changed') {
    ask(2, 3, ago(120), noon, '整理好了，T96 等你定。');
    tasks = tasksOf(NOON);
    questions = [question(179, 'Server 测试变慢怎么改？', { askedEntry: 2 })];
    if (latest === 'large-changed') {
      tasks = tasksOf(
        NOON,
        {
          96: 'dropped',
          97: 'done',
          98: 'done',
          99: 'done',
          100: 'done',
          101: 'done',
          102: 'done',
          106: 'done',
          107: 'done',
          108: 'done',
        },
        NOON_NEW,
      );
      questions = [question(179, 'Server 测试变慢怎么改？', { askedEntry: 2, status: 'answered' })];
      flags = [flag(8, '设置向导还没提交的改动挡着合入', { status: 'closed' })];
    }
  } else if (latest === 'all-done') {
    ask(2, 3, ago(5), allDone(), '都做完了。');
    tasks = tasksOf(NOW);
    questions = [];
    flags = [];
  } else if (latest === 'writing') ask(2, 3, now, null, null);
  else if (latest === 'returned') ask(2, 3, now, { ...release, returned: true }, null);
  else if (latest === 'failed') ask(2, 3, now, null, '各条线都在推进，文档那条还没开。');
  else if (latest === 'queued') {
    entries.push(userSays(3, ago(1), '看看 T14 的手机实测', 2), userOverview(4, now));
    blocks.push({ n: 2, state: 'processing' });
  } else if (latest === 'unplaced') ask(2, 3, now, unplaced(), said);
  else if (latest === 'raw') ask(2, 3, now, RAW, said);
  else if (latest === 'written') ask(2, 3, now, release, said);
  const busy = blocks.some((block) => block.state === 'processing');
  const record = freshCoordinator(OVERVIEW_ID, 'p-vibench', 'dev_local', VIBENCH, new Date(ago(200)));
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      now: new Date(now),
      work: {
        ...record.demo.work,
        title: large ? 'Coordinator 机制优化' : '1.0.0 发布',
        router: routerAt(busy ? 'processing' : 'idle', now, { n: 1, id: 'as_router' }),
        tasks,
        questions,
        flags,
        workers: [],
        entries,
        blocks,
      },
    },
  };
}

export function broadcastWorld(restore = false, checking = false) {
  const record = overviewCoordinator();
  const { work } = record.demo;
  const serverTime = new Date().toISOString();
  const text = '/broadcast_model ' + (restore ? '恢复到现在的全局配置' : 'Coordinator、plan 临时都用 astra:high');
  const instruction = userSays(3, serverTime, text, 2);
  if (instruction.kind === 'user.message') instruction.content.broadcastModel = true;
  record.demo.work = {
    ...work,
    entries: [...work.entries, instruction],
    blocks: [...work.blocks, { n: 2, state: 'processing' }],
    router: routerAt('processing', serverTime, { n: 1, id: 'as_router' }),
    questions: [],
    flags: [],
  };
  record.toolConfirmations = [
    {
      key: 'demo',
      tool: 'broadcast_models',
      instruction: 'E:3',
      text,
      phase: checking ? 'checking' : 'pending',
      serverTime,
      deadline: new Date(Date.parse(serverTime) + 42000).toISOString(),
      preview: {
        mode: restore ? 'restore' : 'temporary',
        summary: [
          restore ? 'Coordinator → opus:medium，plan → opus:xhigh' : 'Coordinator、plan → astra:high　无备选',
          '1 处　新 plan 可以创建和撤销任务',
          '1 处　下一次会话不再读取项目',
          '1 处　立即重试未完成的工作，可能重复操作',
        ],
        targets: [record.id, 'docs', 'site'].map((id, i) => ({
          id,
          title: ['1.0.0 发布', '文档整理', '网站上线'][i]!,
          switched: i === 2 ? 'now' : 'next',
          added: i === 0 ? ['design', 'advisor'] : [],
          removed: i === 0 ? ['release'] : [],
          changed: i === 0 ? ['plan 从不能建撤任务改为可以'] : [],
          settings: i === 0 ? ['下一次会话不再读取项目'] : [],
          models: restore
            ? ['Coordinator　astra:high → opus:medium', 'plan　astra:high → opus:xhigh']
            : ['Coordinator　opus:medium → astra:high', 'plan　opus:xhigh → astra:high'],
        })),
      },
    },
  ];
  return coordinatorWorld({ coordinators: [record] });
}

export const overviewWorld = (latest?: LatestOverview) =>
  coordinatorWorld({ coordinators: [overviewCoordinator(latest)] });
