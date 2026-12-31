import { HANDLED_DEFAULT_NOTE, isBlank } from '@vibench/prompts';
import type {
  CoordinatorGuidelineChange,
  CoordinatorAttachment,
  CoordinatorDetail,
  CoordinatorEntryVNext,
  CoordinatorFlag,
  CoordinatorMessageReview,
  CoordinatorOverviewCard,
  CoordinatorQuestion,
  CoordinatorQuestionGroupAnswerInput,
  CoordinatorRef,
  Item,
} from '../../lib/api/types.ts';
import type { CoordinatorWork as PageWork } from '../../features/coordinator/CoordinatorWorkPage.tsx';
import { changeable, isJudging } from '../../lib/coordinator-question.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { excerpt, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import {
  type DemoTask,
  decision,
  flag,
  idle,
  itemsOf,
  overviewMaterials,
  overviewWritten,
  routerCall,
  routerReply,
  task,
  recapMaterials,
  recapWritten,
  userGroupAnswers,
  userHandled,
  userOverview,
  userRecap,
  userPoints,
  userReviews,
  userSays,
  worker,
  workerReply,
  working,
} from './build.ts';
import { continuingTask } from '../../lib/coordinator-reviews.ts';
import { overviewReviews, reviewsOf } from './reviews.ts';

// The Coordinator work page's story: one piece of work already going (Issue 全文搜索), and the user
// carrying on with one more thing. The fixture holds the interaction: what the user sends is queued
// for the Router, and each demo step plays what the server would push next: the Router takes the
// batch and adds a Task, opens a Worker, the Worker works and replies, the Router reports. The page
// only gets the data and the actions (send, open a Worker, rename, End, Reopen, retry); the lifecycle
// helpers at the end play what the server does for those, and the home page's story reuses them.

type CoordinatorWork = Omit<PageWork, 'tasks'> & { tasks: readonly DemoTask[] };

export interface WorkDemo {
  work: CoordinatorWork;
  /** Pending reminders supplied by the story. */
  reminders?: CoordinatorDetail['reminders'];
  sessions: Record<string, Item[]>;
  now: Date;
  /** How far the scripted part has got: 0 before the user said anything. */
  step: number;
  /** Tasks changed by the last step. */
  fresh: number[];
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

/** The Router as the overview gives it; the demo counts nothing pending, the page counts what it holds. */
export function routerAt(state: string, since: string, session: { n: number; id: string } | null) {
  return {
    state,
    reason: null,
    since,
    needsUser: false,
    autoRetries: 0,
    switchRequested: false,
    interrupting: false,
    holdUntil: null,
    session,
    sessions: session ? [session] : [],
    authSource: null,
    authMismatch: false,
    retrying: null,
    currentBlock: null,
    pending: { count: 0 },
  } as CoordinatorWork['router'];
}

/** Register a new session while keeping the earlier IDs available to the item API. */
export function registerRouter(router: CoordinatorWork['router'], id: string): CoordinatorWork['router'] {
  // What it was opened with is the projection's to say (project.ts).
  const entry = { n: (router.sessions.at(-1)?.n ?? 0) + 1, id };
  const session = { ...entry, startedAt: router.since } as NonNullable<CoordinatorWork['router']['session']>;
  const unseen = { authSource: null, authMismatch: false, retrying: null };
  return { ...router, session, sessions: [...router.sessions, entry], ...unseen };
}

function restartRouter(router: CoordinatorWork['router'], since: string): CoordinatorWork['router'] {
  const latest = router.sessions.at(-1);
  const restarted = {
    ...router,
    state: 'processing',
    reason: null,
    since,
    needsUser: false,
    autoRetries: 0,
    switchRequested: false,
  };
  return latest ? registerRouter(restarted, `${router.sessions[0]!.id}_retry_${latest.n + 1}`) : restarted;
}

const STATUS_GOAL =
  '给 Vibench 加 Issue 的全文搜索：Server 建索引、出搜索接口，Web 有搜索框和结果页。中文要搜得到，一万条 Issue 内 200ms 返回。';

export function demoStart(): WorkDemo {
  const index = itemsOf('as_search-index');
  const api = itemsOf('as_search-api');
  const entries: CoordinatorEntryVNext[] = [
    userSays(1, at(0), '给 Issue 加全文搜索：Server 建索引、出搜索接口，Web 有搜索框和结果页。中文要搜得到。', 1),
    routerCall(2, at(1), 1, 'write_status', {}),
    routerCall(3, at(1), 1, 'create_task', {}, ['T1']),
    routerCall(4, at(1), 1, 'create_task', {}, ['T2']),
    routerCall(5, at(1), 1, 'create_task', {}, ['T3']),
    routerCall(6, at(1), 1, 'create_task', {}, ['T4']),
    routerCall(
      7,
      at(2),
      1,
      'open_worker',
      { name: 'search-index', role: 'execute', task: 'T2', message: '做 T2：建 FTS5 索引表和迁移' },
      ['search-index', 'T2'],
    ),
    routerCall(
      8,
      at(2),
      1,
      'open_worker',
      { name: 'search-api', role: 'execute', task: 'T3', message: '做 T3：搜索接口和排序，等 T2 的表' },
      ['search-api', 'T3'],
    ),
    routerReply(
      9,
      at(3),
      1,
      '拆成了四个 Task，方案按 D1 用 FTS5 的 trigram。\n\n- search-index 做 T2：索引表和迁移\n- search-api 做 T3：搜索接口和排序\n\nT4 的 Web 等 T3 的接口定了再开。',
    ),
    workerReply(10, at(10), 'search-index', 'T2 做完了。新表 issues_fts、comments_fts，迁移 0042，14 个单测都过了。', {
      inBatch: 2,
      task: 'T2',
      git: { branch: 'main', head: 'a41c9e2f00', dirty: 0, headChanged: true },
      role: 'execute',
    }),
    routerCall(11, at(11), 2, 'set_task_status', {}, ['T2']),
    routerReply(
      12,
      at(11),
      2,
      'search-index 交了 T2，在 main 上提交了 a41c9e2：`issues_fts`、`comments_fts` 两张索引表和迁移 0042。\n\n- T2 改成 submitted，等 T3 做完一起 review\n- search-api 在写 T3 的查询',
    ),
  ];
  return {
    now: new Date(Date.UTC(2026, 11, 3, 7, 20)),
    step: 0,
    fresh: [],
    work: {
      title: 'Issue 全文搜索',
      titleSetBy: 'router',
      life: { state: 'open', endedAt: null },
      where: VIBENCH,
      router: routerAt('idle', at(11), { n: 1, id: 'as_router' }),
      status: {
        goal: STATUS_GOAL,
        summary: [
          '- 方案已定（D1）',
          '- T2 索引和迁移已交，等和 T3 一起 review',
          '- search-api 在写 T3 的查询',
          '- T4 等 T3 的接口',
        ].join('\n'),
        next: [
          '**接着做**',
          '- 等 search-api 交 T3',
          '- 把 T2、T3 一起交给 review',
          '',
          '**以后**',
          '- T4：命令行接上搜索接口',
        ].join('\n'),
        updatedAt: at(11),
      },
      flags: [
        flag(1, 'node 的 SQLite 版本不明', {
          impact: 'node 上的 SQLite 要是不带 FTS5，搜索在那台机器上起不来',
          createdAt: at(4),
        }),
      ],
      tasks: [
        task(1, '方案：FTS5 还是外部引擎', { status: 'done', statusSince: at(1) }),
        task(2, 'Server：建索引和迁移', {
          status: 'submitted',
          statusSince: at(11),
          workers: ['search-index'],
          note: '两张索引表和迁移已交，单测过了',
        }),
        task(3, 'Server：搜索接口和排序', {
          status: 'doing',
          statusSince: at(2),
          workers: ['search-api'],
          note: '接口草案出来了，在写查询',
        }),
        task(4, 'Web：搜索框和结果页', { status: 'todo', statusSince: at(1), dependsOn: [3], ready: false }),
      ],
      decisions: [decision(1, '用 SQLite FTS5 的 trigram', '不加依赖；两个字以上的中文能搜到')],
      artifacts: [],
      reviews: [],
      workers: [
        worker('search-index', idle(at(10)), { role: 'execute' }),
        worker('search-api', working(at(14)), {
          role: 'execute',
          activity: { text: 'Edit apps/server/src/search/query.ts', since: at(18) },
        }),
      ],
      entries,
      questions: [],
      blocks: [
        { n: 1, state: 'done' },
        { n: 2, state: 'done' },
      ],
    },
    sessions: {
      'as_search-index': [
        index.input(at(2), '做 T2：建 FTS5 索引表和迁移'),
        index.step(at(3), 'Read', 'apps/server/src/db/schema.ts'),
        index.step(at(4), 'Write', 'apps/server/src/db/migrations/0042_search_index.sql'),
        index.step(at(6), 'Edit', 'apps/server/src/db/schema.ts'),
        index.step(at(8), 'Bash', 'pnpm test test/search-index.test.ts'),
        index.text(at(10), 'T2 做完了。新表 `issues_fts`、`comments_fts`，迁移 0042，14 个单测都过了。'),
        index.end(at(10)),
      ],
      'as_search-api': [
        api.input(at(2), '做 T3：搜索接口和排序，等 T2 的表'),
        api.step(at(3), 'Read', 'apps/server/src/http/app.ts'),
        api.step(at(5), 'Write', 'docs/search-api.md'),
        api.text(at(12), '接口草案在 docs/search-api.md，开始写查询。'),
        api.step(at(18), 'Edit', 'apps/server/src/search/query.ts', 'running'),
      ],
    },
  };
}

export const VIBENCH = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };

/** What the next demo step does, or null when there is nothing to play. */
export function demoNext(demo: WorkDemo): string | null {
  if (!playing(demo)) return null;
  const queued = demo.work.entries.some(wakesRouter);
  if (demo.step === 0) return queued ? 'Coordinator 收下这一批，建 T5' : null;
  if (demo.step === 1) return 'Coordinator 开 search-cli 做 T5，回复';
  if (demo.step === 2) return 'search-cli 写完 T5，回复 Coordinator';
  if (demo.step === 3) return 'Coordinator 汇报 T5';
  return replyNext(demo);
}

/** The last thing the user said, with what its sender calls it, as the Server keeps it (API 185). */
export function sentAs(entries: readonly ThreadEntry[], sendId: string | undefined): ThreadEntry[] {
  const last = entries.at(-1);
  return last?.kind === 'user.message' && sendId !== undefined
    ? [...entries.slice(0, -1), { ...last, sendId }]
    : [...entries];
}

/** The user's words, exactly as typed: queued for the Router. */
export function demoSend(
  demo: WorkDemo,
  text: string,
  attachments: CoordinatorAttachment[] = [],
  refs: CoordinatorRef[] = [],
  review: CoordinatorMessageReview[] = [],
  sendId?: string,
): WorkDemo {
  const seq = nextSeq(demo);
  // The Server marks what it takes for a Recap or an Overview by this rule (packages/coordinator commands.ts say).
  const at = demo.now.toISOString();
  const read =
    review[0]?.verdict === 'read' && demo.work.artifacts.find((a) => `A${a.n}-${a.version}` === review[0]!.artifact);
  const resumes = !!read && !!continuingTask(read, reviewsOf(demo.work.entries), demo.work.tasks);
  const said = /^\/recap(?:\s|$)/.test(text)
    ? userRecap(seq, at, text)
    : /^\/overview(?:\s|$)/.test(text)
      ? userOverview(seq, at, text)
      : userReviews(userPoints(userSays(seq, at, text), refs), review, resumes);
  if (said.kind === 'user.message' && /^\/broadcast_model\s+\S/u.test(text)) said.content.broadcastModel = true;
  return {
    ...demo,
    fresh: [],
    work: {
      ...demo.work,
      entries: sentAs([...demo.work.entries, attachments.length > 0 ? { ...said, attachments } : said], sendId),
    },
  };
}

export function demoShelf(
  demo: WorkDemo,
  { n, title }: CoordinatorFlag,
  on: boolean,
  text: string,
  sendId?: string,
): WorkDemo {
  const seq = nextSeq(demo);
  const at = demo.now.toISOString();
  const said = userSays(seq, at, text);
  const flag = 'F' + n;
  if (said.kind === 'user.message') {
    said.content.shelved = { flag, title, on };
    said.links = [flag];
    if (isBlank(text)) said.expects = 'info';
  }
  return {
    ...demo,
    fresh: [],
    work: {
      ...demo.work,
      entries: sentAs([...demo.work.entries, said], sendId),
      flags: demo.work.flags.map((f) => (f.n === n ? { ...f, shelved: on ? { entry: seq, at } : null } : f)),
    },
  };
}

/** The user reports a Flag as handled (packages/coordinator commands.ts reportHandled). */
export function demoReport(demo: WorkDemo, { n, title }: CoordinatorFlag, note: string, sendId?: string): WorkDemo {
  const seq = nextSeq(demo);
  const at = demo.now.toISOString();
  const said = userHandled(seq, at, { flag: `F${n}`, title }, isBlank(note) ? HANDLED_DEFAULT_NOTE : note);
  const reported = { entry: seq, at, checking: false };
  return {
    ...demo,
    fresh: [],
    work: {
      ...demo.work,
      entries: sentAs([...demo.work.entries, said], sendId),
      flags: demo.work.flags.map((held) =>
        held.n === n && held.status === 'open' ? { ...held, reported, shelved: null } : held,
      ),
    },
  };
}

/**
 * The user's submission of the group asked at `group`: each of its open Questions is answered as
 * listed or skipped, in one entry that waits for the Router. Items for others are ignored.
 */
export function demoAnswer(
  demo: WorkDemo,
  group: number,
  answers: CoordinatorQuestionGroupAnswerInput['answers'],
  note?: string,
  change = false,
): WorkDemo {
  const iso = demo.now.toISOString();
  const given = new Map(
    answers.map(({ n, needless: _needless, differs: _differs, why: _why, ...answer }) => [n, answer]),
  );
  // Said with the answer; what was said before stays.
  const said = new Map(
    answers.map(({ n, needless, differs, why }) => [
      n,
      { ...(needless && { needless }), ...(differs && { differs }), ...(why && { why }) },
    ]),
  );
  // Not answered, those the deputy has stay with it; `change`: all of them stay as they are.
  const closes = (each: CoordinatorQuestion) =>
    given.has(each.n)
      ? each.status === 'open' || changeable(each)
      : each.status === 'open' && !change && !isJudging(each);
  const open = demo.work.questions
    .filter((each) => each.askedEntry === group && closes(each))
    .sort((a, b) => a.n - b.n);
  const closing = new Set(open.map(({ n }) => n));
  const changed = open.flatMap((each) =>
    changeable(each) && given.get(each.n)?.option !== each.answer?.option
      ? [{ n: each.n, from: each.answer!.option! }]
      : [],
  );
  return {
    ...demo,
    fresh: [],
    work: {
      ...demo.work,
      questions: demo.work.questions.map((each) =>
        closing.has(each.n)
          ? {
              ...each,
              status: given.has(each.n) ? 'answered' : 'skipped',
              answer: given.get(each.n) ?? null,
              ...(Object.keys(said.get(each.n) ?? {}).length > 0 && {
                feedback: { ...each.feedback, at: iso, ...said.get(each.n) },
              }),
              answeredBy: 'demo',
              statusSince: iso,
              updatedAt: iso,
            }
          : each,
      ),
      entries: [
        ...demo.work.entries,
        userGroupAnswers(
          nextSeq(demo),
          iso,
          open.map(({ n }) => (given.has(n) ? { n, ...given.get(n) } : { n, skipped: true as const })),
          null,
          note,
          changed,
        ),
      ],
    },
  };
}

/** Plays the next step; unchanged when there is none. */
export function demoAdvance(demo: WorkDemo): WorkDemo {
  if (demoNext(demo) === null) return demo;
  if (demo.step >= 4) return replyAdvance(demo);
  const now = new Date(demo.now.getTime() + 60_000 * (demo.step === 2 ? 4 : 1));
  const iso = now.toISOString();
  const work = demo.work;
  const seq = nextSeq(demo);
  const batch = Math.max(...work.blocks.map((block) => block.n)) + 1;

  if (demo.step === 0) {
    const taken = takeQueued(work, batch, iso);
    return {
      ...demo,
      now,
      step: 1,
      fresh: [5],
      work: {
        ...taken,
        entries: [...taken.entries, routerCall(seq, iso, batch, 'create_task', {}, ['T5'])],
        tasks: [...work.tasks, task(5, 'CLI：vibench search', { status: 'todo', statusSince: iso, createdAt: iso })],
      },
    };
  }
  if (demo.step === 1) {
    const current = batch - 1;
    const cli = itemsOf('as_search-cli');
    return {
      ...demo,
      now,
      step: 2,
      fresh: [5],
      work: {
        ...work,
        router: { ...work.router, state: 'idle', since: iso },
        entries: [
          ...work.entries,
          routerCall(
            seq,
            iso,
            current,
            'open_worker',
            {
              name: 'search-cli',
              role: 'execute',
              task: 'T5',
              agent: 'codex',
              message: '做 T5：CLI 的 vibench search，调 T3 的接口',
            },
            ['search-cli', 'T5'],
          ),
          routerReply(
            seq + 1,
            iso,
            current,
            '开了 search-cli 做 T5，CLI 的 `vibench search <词>` 调 T3 的接口，它用 Codex。\n\nsearch-api 还在写 T3 的查询，T5 先按 docs/search-api.md 的草案写。',
          ),
        ],
        blocks: done(work.blocks, current),
        tasks: setTask(work.tasks, 5, { status: 'doing', statusSince: iso, workers: ['search-cli'] }),
        workers: [
          ...work.workers,
          worker('search-cli', working(iso), {
            role: 'execute',
            agent: 'codex',
            activity: { text: 'Read apps/cli/src/main.ts', since: iso },
          }),
        ],
      },
      sessions: {
        ...demo.sessions,
        'as_search-cli': [
          cli.input(iso, '做 T5：CLI 的 vibench search，调 T3 的接口'),
          cli.step(iso, 'Read', 'apps/cli/src/main.ts', 'running'),
        ],
      },
    };
  }
  if (demo.step === 2) {
    const before = demo.sessions['as_search-cli'] ?? [];
    const cli = itemsOf('as_search-cli', before.length);
    const reply = 'T5 写完了：`vibench search <词>`，支持 --project 和 --json，9 个用例都过了。';
    const sessions = {
      ...demo.sessions,
      'as_search-cli': [
        ...before.map((item) =>
          item.kind === 'tool_call' && item.state === 'running' ? { ...item, state: 'done' } : item,
        ),
        cli.step(iso, 'Write', 'apps/cli/src/commands/search.ts'),
        cli.step(iso, 'Edit', 'apps/cli/src/main.ts'),
        cli.step(iso, 'Write', 'apps/cli/test/search.test.ts'),
        cli.step(iso, 'Bash', 'bun test test/search.test.ts'),
        cli.text(iso, reply),
        cli.end(iso),
      ],
    };
    const withReply: CoordinatorWork = {
      ...work,
      entries: [
        ...work.entries,
        workerReply(seq, iso, 'search-cli', reply, {
          task: 'T5',
          git: { branch: 'main', head: null, dirty: 3, headChanged: false },
          role: 'execute',
        }),
      ],
    };
    const taken = takeQueued(withReply, batch, iso);
    return {
      ...demo,
      now,
      step: 3,
      fresh: [5],
      sessions,
      work: {
        ...taken,
        tasks: setTask(work.tasks, 5, { status: 'submitted', statusSince: iso, note: '命令和 9 个用例都写好了' }),
        workers: setWorker(work.workers, 'search-cli', idle(iso)),
      },
    };
  }
  const current = batch - 1;
  return {
    ...demo,
    now,
    step: 4,
    fresh: [],
    work: {
      ...work,
      router: { ...work.router, state: 'idle', since: iso },
      entries: [
        ...work.entries,
        routerCall(seq, iso, current, 'set_task_status', {}, ['T5']),
        routerCall(seq + 1, iso, current, 'write_status', {}),
        routerReply(
          seq + 2,
          iso,
          current,
          'search-cli 交了 T5：`vibench search <词>`，9 个用例都过了，改动还没提交。\n\n- T5 改成 submitted，和 T2、T3 一起等 review\n- search-api 交了 T3 之后开 review',
        ),
      ],
      blocks: done(work.blocks, current),
      status: { ...work.status, next: '- 等 search-api 交 T3\n- 把 T2、T3、T5 一起交给 review', updatedAt: iso },
    },
  };
}

// After a script, or when a story has none: the Router answers whatever reached it, one step a block.

/** Steps only play while the Router can work: not once ended, stopped or waiting. */
export function playing(demo: WorkDemo): boolean {
  const { life, router } = demo.work;
  return life.state !== 'ended' && router.state !== 'stopped' && router.state !== 'waiting';
}

// A mid-turn report travels with the next batch, without scheduling one on its own.
export function wakesRouter(entry: CoordinatorEntryVNext) {
  return (entry.expects === 'reply' || entry.expects === 'act') && waiting(entry);
}

export function replyNext(demo: WorkDemo): string | null {
  if (!playing(demo)) return null;
  if (demo.work.router.state === 'processing' && demo.work.blocks.some((block) => block.state === 'processing'))
    return 'Coordinator 回复这一批';
  return demo.work.entries.some(wakesRouter) && !holding(demo.work) ? 'Coordinator 收下排着的话，回复' : null;
}

/** Stopped by the user, the Router takes nothing before they speak or the wait is over. */
const holding = ({ router, entries }: CoordinatorWork) => router.holdUntil !== null && !entries.some(wordsWaiting);

/** The user's words that wait for the Router: a stopped one goes on with them at once. */
const wordsWaiting = (entry: CoordinatorEntryVNext) =>
  waiting(entry) && entry.placement.held === null && (entry.kind === 'user.answer' || entry.expects === 'reply');

/** The Router replies to the block it is on, or takes what is queued and replies to it. */
export function replyAdvance(demo: WorkDemo, reply?: (said: string | null) => string): WorkDemo {
  const now = new Date(demo.now.getTime() + 60_000);
  const iso = now.toISOString();
  const current = demo.work.blocks.find((block) => block.state === 'processing');
  const n = current?.n ?? Math.max(0, ...demo.work.blocks.map((block) => block.n)) + 1;
  const work = current ? demo.work : takeQueued(demo.work, n, iso);
  // Files shelved with nothing said are only taken along.
  const said = work.entries.find(
    (entry) => entry.placement.inBatch === n && entry.kind === 'user.message' && entry.expects !== 'info',
  );
  const text = said?.kind === 'user.message' ? excerpt(said.content.text) : null;
  const recap = said?.kind === 'user.message' && said.content.recap && !reply;
  const overview = said?.kind === 'user.message' && said.content.overview && !reply;
  const seq = nextSeq({ ...demo, work });
  const made = recap ? demoRecap(work, said.seq, seq, iso, n) : overview ? demoOverview(work, seq, iso, n) : [];
  const words = reply
    ? reply(text)
    : recap
      ? 'recap 写好了。'
      : overview
        ? 'Overview 写好了。'
        : text
          ? `收到「${text}」，记下了。演示到这里。`
          : '收到，接着做。';
  return {
    ...demo,
    now,
    step: demo.step + 1,
    fresh: [],
    work: {
      ...work,
      router: { ...work.router, state: 'idle', reason: null, since: iso },
      entries: [...work.entries, ...made, routerReply(seq + made.length, iso, n, words)],
      blocks: done(work.blocks, n),
    },
  };
}

/** What the Router does for a `/recap` in the demo: reads since the user's last words, writes what it replied to them. */
function demoRecap(work: CoordinatorWork, request: number, seq: number, iso: string, n: number) {
  const before = work.entries.filter((entry) => entry.seq < request);
  const start = before.findLast((entry) => entry.kind === 'user.message' && !entry.content.recap);
  const replied = before.findLast((entry) => entry.kind === 'router.turn_end');
  const range = { from: start?.seq ?? request, until: start ? request - 1 : request };
  return [
    recapMaterials(seq, iso, n, range),
    recapWritten(
      seq + 1,
      iso,
      n,
      {
        headline: '演示：这段时间的事都在这里。',
        outcome: {
          text: replied?.kind === 'router.turn_end' ? excerpt(replied.content.reply) : '还没有回复。',
          refs: replied ? [`E:${replied.seq}`] : [],
        },
        running: work.tasks
          .filter((each) => each.status === 'doing')
          .map((each) => ({ text: each.title, refs: [`T${each.n}`] })),
      },
      range,
    ),
  ];
}

/** What the Router does for an `/overview` in the demo: every Task in one line, as the records stand. */
function demoOverview(work: CoordinatorWork, seq: number, iso: string, n: number) {
  const card: CoordinatorOverviewCard = {
    highlight: { text: '演示：所有工作都在这里。', refs: [] },
    waiting: [],
    lines: [
      {
        name: '演示',
        now: { text: `一共 ${work.tasks.length} 个 Task`, refs: [] },
        rows: work.tasks.map((each) => ({ text: '', refs: [], tasks: [each.n] })),
      },
    ],
    unplaced: [],
    tasks: work.tasks.map(({ n, status, workers }) => ({ n, status, workers })),
    reviews: overviewReviews(work.entries, work.artifacts),
    cited: {},
  };
  return [overviewMaterials(seq, iso, n), overviewWritten(seq + 1, iso, n, card)];
}

// The lifecycle, as the server plays it (kb/plans/coordinator/first-ui.md「生命周期」).

/** The user's name wins over the Router's from now on; the server trims it. */
export function demoRename(demo: WorkDemo, text: string): WorkDemo {
  const title = text.trim();
  return { ...demo, work: { ...demo.work, title, titleSetBy: 'user' } };
}

/**
 * The user turned the quota alerts on or off (packages/coordinator setQuotaAlerts). Off with an alert in force, the
 * Router is told, for its reference, that what it was asked for then no longer holds.
 */
export function demoQuotaAlerts(demo: WorkDemo, on: boolean, by: string): WorkDemo {
  const inForce = on ? [] : alertsInForce(demo.work.entries);
  const record = systemRecord(nextSeq(demo), demo.now.toISOString(), {
    event: 'quota_alerts_switched',
    on,
    by,
    inForce,
  });
  const told = inForce.length > 0 && { to: 'router', expects: 'info' as const };
  return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, { ...record, ...told }] } };
}

/** The user changed the guidelines of its own (packages/coordinator writeGuidelines): the Router is told all of them. */
export function demoGuidelines(demo: WorkDemo, lines: string[], changes: CoordinatorGuidelineChange[]): WorkDemo {
  const content = { event: 'guidelines_changed' as const, by: 'user' as const, lines, changes };
  const record = systemRecord(nextSeq(demo), demo.now.toISOString(), content);
  const told = { ...record, to: 'router', expects: 'info' as const };
  return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, told] } };
}

/** The alerts whose quota was not reset since, and that no turning off took back. */
function alertsInForce(entries: readonly ThreadEntry[]) {
  const held = new Map<number, { agent: string; window: string; below: number; alertSeq: number }>();
  for (const { kind, seq, content } of [...entries].sort((a, b) => a.seq - b.seq)) {
    if (kind !== 'system.event') continue;
    if (content.event === 'quota_alert') {
      const { agent, window, below } = content;
      held.set(seq, { agent, window, below, alertSeq: seq });
    } else if (content.event === 'quota_recovered') held.delete(content.alertSeq);
    else if (content.event === 'quota_alerts_switched') held.clear();
  }
  return [...held.values()];
}

/**
 * End: the Router's turn is cut (stopped, reason end) and the working Workers' processes stop, so
 * they read idle; registrations, the queue and the Thread stay as they are. A Router already
 * stopped keeps why, and one waiting for the usage limit keeps waiting. cause: the Server ended it by
 * itself, which the record says; the page's End gives none.
 */
export function demoEnd(demo: WorkDemo, cause?: 'system_upgrade'): WorkDemo {
  const iso = demo.now.toISOString();
  const work = demo.work;
  const cut =
    work.router.state === 'processing' ||
    (work.router.state === 'waiting' && work.router.reason?.code !== 'usage_limit');
  const stopped = work.workers.filter((each) => each.status !== 'archived' && each.state?.state === 'working');
  return {
    ...demo,
    fresh: [],
    work: {
      ...work,
      life: { state: 'ended', endedAt: iso },
      entries: [
        ...work.entries,
        systemRecord(nextSeq(demo), iso, { event: 'coordinator_ended', ...(cause && { cause }) }),
      ],
      router: cut
        ? { ...work.router, state: 'stopped', reason: { code: 'end', entry: nextSeq(demo) }, since: iso }
        : work.router,
      workers: stopped.reduce((all, each) => setWorker(all, each.name, idle(iso)), [...work.workers]),
    },
  };
}

/** Reopen: input again; a turn the End cut is sent again, the rest goes the way it was. */
export function demoReopen(demo: WorkDemo): WorkDemo {
  const iso = demo.now.toISOString();
  const work = demo.work;
  const resend = work.router.state === 'stopped' && work.router.reason?.code === 'end';
  return {
    ...demo,
    work: {
      ...work,
      life: { state: 'open', endedAt: null },
      entries: [...work.entries, systemRecord(nextSeq(demo), iso, { event: 'coordinator_reopened' })],
      router: resend ? restartRouter(work.router, iso) : work.router,
    },
  };
}

/** The Router stopped or waits and the user asks for another try: it starts on the same block. */
export function demoRetry(demo: WorkDemo): WorkDemo {
  return {
    ...demo,
    work: {
      ...demo.work,
      router: restartRouter(demo.work.router, demo.now.toISOString()),
    },
  };
}

/**
 * A person's retry whose new session did not open (packages/coordinator delivery.ts failAttempt with
 * start_failed): stopped on the same batch, the retries counted from zero, the session it was on kept, the
 * stop recorded. switchRequested: the request for a new session, kept when there was one.
 */
export function demoStartFailed(demo: WorkDemo, error: string, switchRequested: boolean): WorkDemo {
  const iso = demo.now.toISOString();
  const seq = nextSeq(demo);
  const batch = demo.work.blocks.find((block) => block.state === 'processing')?.n;
  const reason = { code: 'start_failed', error };
  const content = { event: 'router_stopped' as const, reason, ...(batch !== undefined && { batch }) };
  const router = {
    ...demo.work.router,
    state: 'stopped',
    reason: { ...reason, entry: seq },
    since: iso,
    needsUser: false,
    autoRetries: 0,
    switchRequested,
  };
  return { ...demo, work: { ...demo.work, router, entries: [...demo.work.entries, systemRecord(seq, iso, content)] } };
}

/**
 * The Router's session switched on the user's request, for the user (packages/coordinator delivery.ts
 * recordSwitch): from the session it was on to the one it is on now; nothing when it did not change.
 */
export function demoSwitched(demo: WorkDemo, from: number): WorkDemo {
  const to = demo.work.router.session;
  if (!to || to.n === from) return demo;
  const content = { event: 'session_switched' as const, who: 'router', reason: 'requested' as const, from, to: to.n };
  const entries = [...demo.work.entries, systemRecord(nextSeq(demo), demo.now.toISOString(), content)];
  return { ...demo, work: { ...demo.work, entries } };
}

/**
 * The user asked for a new Router session that waits for the next batch (packages/coordinator commands.ts
 * switchRouterSession's next, the first time): the request noted and its record for the user.
 */
export function demoSwitchRequested(demo: WorkDemo): WorkDemo {
  const content = { event: 'switch_requested' as const, who: 'router' };
  const entries = [...demo.work.entries, systemRecord(nextSeq(demo), demo.now.toISOString(), content)];
  return { ...demo, work: { ...demo.work, router: { ...demo.work.router, switchRequested: true }, entries } };
}

export function nextSeq(demo: WorkDemo): number {
  return Math.max(0, ...demo.work.entries.map((entry) => entry.seq)) + 1;
}

/** The Router takes what is queued for it as batch `n` and starts on it. */
export function takeQueued(work: CoordinatorWork, n: number, iso: string): CoordinatorWork {
  return {
    ...work,
    router: { ...work.router, state: 'processing', since: iso, holdUntil: null },
    entries: work.entries.map((entry) =>
      waiting(entry) ? { ...entry, placement: { ...entry.placement, inBatch: n } } : entry,
    ),
    blocks: [...work.blocks, { n, state: 'processing', createdAt: iso }],
  };
}

export function done(blocks: CoordinatorWork['blocks'], n: number): CoordinatorWork['blocks'] {
  return blocks.map((block) => (block.n === n ? { ...block, state: 'done' } : block));
}

export function setTask(
  tasks: readonly DemoTask[],
  n: number,
  { note, ...fields }: Partial<DemoTask> & { note?: string },
): DemoTask[] {
  return tasks.map((each) => {
    if (each.n !== n) return each;
    const notes = note
      ? [...each.notes, { by: null, at: fields.statusSince ?? each.updatedAt, text: note }]
      : each.notes;
    return { ...each, ...fields, notes, latestNote: notes.at(-1) ?? null };
  });
}

export function setWorker(workers: readonly WorkerView[], name: string, state: WorkerView['state']): WorkerView[] {
  return workers.map((each) => (each.name === name ? { ...each, state, activity: null } : each));
}

/** The user asks for the Router's turn to stop (packages/coordinator commands.ts interruptRouter). */
export function demoInterruptRouter(demo: WorkDemo): WorkDemo {
  return { ...demo, work: { ...demo.work, router: { ...demo.work.router, interrupting: true } } };
}

/**
 * The turn the user stopped has ended (packages/coordinator delivery.ts closeInterrupted): its block is over, the
 * record says what it leaves, and the Router takes the user's words that wait or waits 5 minutes for them to speak,
 * by the page's own `clock`.
 */
export function demoRouterStopped(demo: WorkDemo, clock = Date.now()): WorkDemo {
  const { work } = demo;
  const { n } = work.blocks.find((block) => block.state === 'processing')!;
  const now = new Date(demo.now.getTime() + 1_000);
  const iso = now.toISOString();
  const inputs = work.entries.filter((entry) => entry.placement.inBatch === n);
  const before = inputs.flatMap((entry) => (isInterruption(entry) ? [entry.content] : []));
  const seqs = (entries: readonly CoordinatorEntryVNext[]) => entries.map((entry) => entry.seq);
  const content = {
    event: 'router_interrupted' as const,
    batch: n,
    words: [...before.flatMap((each) => each.words), ...seqs(inputs.filter((entry) => entry.kind === 'user.message'))],
    calls: seqs(work.entries.filter((entry) => entry.placement.byBatch === n && entry.kind === 'router.call')),
    left: [
      ...before.flatMap((each) => each.left),
      ...seqs(
        inputs.filter(
          (entry) =>
            entry.kind !== 'user.message' &&
            !isInterruption(entry) &&
            (entry.expects === 'act' || entry.expects === 'reply'),
        ),
      ),
    ],
  };
  const record: CoordinatorEntryVNext = {
    ...systemRecord(nextSeq(demo), iso, content),
    to: 'router',
    expects: content.left.length > 0 ? 'act' : 'info',
    links: content.left.map((seq) => `E:${seq}`),
  };
  const stopped: CoordinatorWork = {
    ...work,
    router: {
      ...work.router,
      state: 'idle',
      reason: null,
      since: iso,
      interrupting: false,
      holdUntil: new Date(clock + 5 * 60_000).toISOString(),
    },
    entries: [...work.entries, record],
    blocks: work.blocks.map((block) => (block.n === n ? { ...block, state: 'interrupted' } : block)),
  };
  const words = stopped.entries.some(wordsWaiting);
  return { ...demo, now, fresh: [], work: words ? takeQueued(stopped, n + 1, iso) : stopped };
}

type Interruption = Extract<CoordinatorEntryVNext, { kind: 'system.event' }> & {
  content: { event: 'router_interrupted'; words: number[]; left: number[] };
};

export function isInterruption(entry: CoordinatorEntryVNext): entry is Interruption {
  return entry.kind === 'system.event' && entry.content.event === 'router_interrupted';
}

/** Not in a batch yet and expecting something of the Router. */
export function waiting(entry: CoordinatorEntryVNext): boolean {
  const { inBatch, byBatch, held } = entry.placement;
  return inBatch === null && byBatch === null && entry.expects !== null && held !== 'dropped';
}

function systemRecord(
  seq: number,
  at: string,
  content: Extract<CoordinatorEntryVNext, { kind: 'system.event' }>['content'],
): CoordinatorEntryVNext {
  const placement = { inBatch: null, byBatch: null, byAttempt: null, held: null, heldDetail: null };
  const base = {
    seq,
    at,
    from: 'system',
    to: null,
    expects: null,
    links: [],
    session: null,
    inputSession: null,
    turn: null,
    rejected: false,
  };
  return { ...base, placement, kind: 'system.event', content };
}
