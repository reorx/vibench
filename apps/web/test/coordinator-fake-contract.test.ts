import { expectedReviewContract, reviewContract } from './support/review-contract.ts';
import { assembleOverview } from '../src/lib/coordinator-sync.ts';
import { describe, expect, it, vi } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type {
  AssistantTextItem,
  CoordinatorAcceptancePage,
  CoordinatorCard,
  CoordinatorMessageReview,
  CoordinatorSearchInput,
  CoordinatorSearchResponse,
} from '../src/lib/api/types.ts';
import { myMessages } from '../src/lib/coordinator-my-messages.ts';
import { SEARCHED_TOOLS, wordRanges } from '../src/lib/coordinator-search.ts';
import { overviewReturned } from '../src/lib/coordinator-overview-card.ts';
import { cardState } from '../src/lib/coordinator-recap.ts';
import { isAside, type ThreadEntry, threadView } from '../src/lib/coordinator-thread.ts';
import type { World } from '../src/storybook/fake-server.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { lastSaid, pageFields } from '../src/storybook/coordinator/acceptance-pages.ts';
import {
  assignmentsOf,
  questionGroupDetail,
  questionMaterials,
  questionViews,
  unopenedNow,
} from '../src/storybook/coordinator/project.ts';
import { reviewsOf } from '../src/storybook/coordinator/reviews.ts';
import {
  task,
  artifact,
  blockSummary,
  btwReply,
  flag,
  idle,
  itemsOf,
  overviewWritten,
  question,
  recapWritten,
  refusedCall,
  routerCall,
  routerReply,
  systemEvent,
  userAnswers,
  userAsks,
  userGroupAnswers,
  userMentions,
  userOverview,
  userPoints,
  userRecap,
  userReviews,
  userSays,
  userTalks,
  worker,
  workerMessage,
  workerReply,
  workerSubmit,
  workerWrite,
  working,
} from '../src/storybook/coordinator/build.ts';
import { demoBtwAnswer, demoBtwArchived } from '../src/storybook/coordinator/btw-demo.ts';
import { freshCoordinator } from '../src/storybook/coordinator/home-demo.ts';
import { coordinatorOf, playCoordinator } from '../src/storybook/fake-server/coordinators.ts';
import { nextSeq, replyAdvance, takeQueued, type WorkDemo } from '../src/storybook/coordinator/work-demo.ts';
import { artifactId } from '../src/lib/coordinator-artifacts.ts';
import { ARTIFACTS_ID, artifactsWorld } from '../src/storybook/scenes/coordinator-artifacts.ts';
import { UNOPENED_ID, unopenedWorld } from '../src/storybook/scenes/coordinator-unopened.ts';
import { coordinatorWorld } from '../src/storybook/scenes/coordinators.ts';

// The samples the pretend server and the real one are held to (kb/plans/coordinator/first-ui.md
// 「测试与验证」). The real server's side of them is in apps/server/test/coordinator-api.test.ts,
// coordinator-desktop.test.ts and packages/coordinator/test/first-ui-core.test.ts; a rule changed
// there changes here.

// The real side is loaded with this file, not inside a test: the first to load it was charged a second of loading, over
// five on a busy machine. By a path worked out here, so that the Web's type check does not follow it into the packages.
const load = (path: string) => import(new URL(`../../../${path}`, import.meta.url).pathname);
const { questionReferences, questionGroup } = await load('packages/coordinator/src/reads.ts');
const realArtifacts = await load('packages/coordinator/src/components/artifacts.ts');
const { searchHistory, SEARCHED_CALLS } = await load('packages/coordinator/src/search.ts');
const realReviews = (await load('packages/coordinator/src/components/reviews.ts')) as {
  after: (before: object | undefined, entry: ThreadEntry, n: number) => object | undefined;
};
const { coordinatorSummaries, overviewRead, searchHitView } = await load('apps/server/src/domain/coordinator-views.ts');

const AT = '2026-12-03T07:00:00.000Z';
const ID = 'crd_t';

function server(change: (demo: WorkDemo) => WorkDemo = (demo) => demo, parts: Partial<World> = {}) {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(ID, 'p-vibench', 'dev_local', where, new Date(AT));
  record.script = 'none';
  record.demo = change(record.demo);
  const fake = new FakeServer(coordinatorWorld({ coordinators: [record], ...parts }));
  // Keep responses asynchronous without simulating network latency in contract tests.
  fake.later = (_ms, run) => queueMicrotask(run);
  return fake;
}

const withWork = (demo: WorkDemo, fields: Partial<WorkDemo['work']>): WorkDemo => ({
  ...demo,
  work: { ...demo.work, ...fields },
});

/** One turn of the Router: the words, a call, the reply. */
const oneTurn = (demo: WorkDemo) =>
  withWork(demo, {
    entries: [
      userSays(1, AT, '做一件事', 1),
      routerCall(2, AT, 1, 'write_status', {}),
      routerReply(3, AT, 1, '做完了'),
    ],
    blocks: [{ n: 1, state: 'done' }],
  });

it('上报操作只接受十分钟内的整毫秒，不改变已读位置', async () => {
  const { api } = server(oneTurn);
  for (const idleMs of [-1, 1.5, 600001])
    await expect(api.markCoordinatorActive(ID, { idleMs })).rejects.toMatchObject({ status: 400 });
  await expect(api.markCoordinatorActive('missing', { idleMs: 0 })).rejects.toMatchObject({ status: 404 });
  for (const idleMs of [0, 600000]) expect(await api.markCoordinatorActive(ID, { idleMs })).toEqual({});
  expect(assembleOverview(await api.getCoordinator(ID)).readSeq).toBeNull();
});

it('个人已读取大，越界拒绝，已结束仍能读，Thread 不变', async () => {
  const { api } = server(oneTurn);
  for (const seq of [0, 1.5, 4])
    await expect(api.markCoordinatorRead(ID, { seq })).rejects.toMatchObject({ status: 400 });
  await expect(api.markCoordinatorRead('missing', { seq: 1 })).rejects.toMatchObject({ status: 404 });
  await api.endCoordinator(ID);
  const before = (await api.getCoordinatorThread(ID)).entries;
  for (const seq of [3, 1]) expect(await api.markCoordinatorRead(ID, { seq })).toEqual({ readSeq: 3 });
  expect(assembleOverview(await api.getCoordinator(ID))).toMatchObject({ readSeq: 3, summary: { readSeq: 3 } });
  expect((await api.getCoordinatorThread(ID)).entries).toEqual(before);
});

it('同批多个回复和明确链接的题，真实 questionReferences 和假 Server 给出同样的消息和文件', async () => {
  const fake = new FakeServer(artifactsWorld());
  const record = coordinatorOf(fake, ARTIFACTS_ID);
  const questions = [
    question(1, '看 A1', { askedEntry: 4 }),
    question(2, '看 A3', { askedEntry: 5, links: ['other', 'E:2'] }),
    question(3, '照这些做吗？', { askedEntry: 4 }),
  ];
  const submitting = workerReply(1, AT, 'builder', '对比 A2 和 A3。', { inBatch: 1 });
  // Kept from before versions, and as kept now.
  const submitted = ['A1', 'A2-1'].map((id) => ({ id, title: id, path: '/d/' + id }));
  const turns = [
    { ...submitting, content: { ...submitting.content, artifacts: submitted } } as typeof submitting,
    workerReply(2, AT, 'other', '看 A4。', { inBatch: 1 }),
    workerReply(3, AT, 'third', '  ', { inBatch: 1 }),
    routerReply(6, AT, 1, '推荐 A3。'),
  ];
  const asked = [4, 5].map((seq) => routerCall(seq, AT, 1, 'ask_user', {}));
  record.demo = withWork(record.demo, { questions, entries: [...turns.slice(0, 3), ...asked, turns[3]!] });
  const replies = turns.map((entry) => ({ ...entry, ...entry.placement }));
  const rows = [
    questions,
    asked.map(({ seq }) => ({ seq, batch: 1 })),
    // Explicitly linked replies, replies in the batch (including the linked one), then the Router's turn.
    [replies[1]!],
    replies.slice(0, 3),
    replies.slice(3),
    record.demo.work.artifacts,
    record.demo.work.tasks,
    assignmentsOf(record),
  ];
  const db = { select: () => db, from: () => db, where: () => db, orderBy: () => db, all: () => rows.shift() };
  const real = [...questionReferences(db, ARTIFACTS_ID).values()];
  const detail = assembleOverview(await fake.api.getCoordinator(ARTIFACTS_ID));
  expect(detail.questions.map(({ sources, materials, about }) => ({ sources, materials, about }))).toEqual(real);
  const projected = detail.questions.map(({ sources, materials }) => ({ sources, materials }));
  // A1 and A3 are one file: the question that names A3 is asked with that version.
  expect(projected).toEqual([
    { sources: ['E:1', 'E:2', 'E:6'], materials: ['A1-1', 'A2-1'] },
    { sources: ['E:2', 'E:6'], materials: ['A3-1'] },
    { sources: ['E:1', 'E:2', 'E:6'], materials: ['A3-1', 'A2-1'] },
  ]);
});

it('任意的提问、交回和分派：真实的 questionReferences 和假 Server 认出同一个 Worker 和 Task', () => {
  const minute = (n: number) => `2026-12-03T07:${String(n).padStart(2, '0')}:00.000Z`;
  const name = fc.constantFrom('maker', 'tester');
  const said = fc.record({
    kind: fc.constant('reply' as const),
    name,
    text: fc.constantFrom('做完了', '做完了', ' '),
    batch: fc.integer({ min: 1, max: 3 }),
  });
  const given = fc.record({
    kind: fc.constant('give' as const),
    name,
    task: fc.integer({ min: 1, max: 3 }),
    tool: fc.constantFrom('open_worker', 'message_worker'),
  });
  const asks = fc.record({
    kind: fc.constant('ask' as const),
    name: fc.option(name),
    proposed: fc.boolean(),
    batch: fc.integer({ min: 1, max: 3 }),
  });
  const status = fc.record({
    status: fc.constantFrom('doing', 'done', 'dropped'),
    since: fc.integer({ min: 0, max: 20 }),
  });
  let named = 0;
  fc.assert(
    fc.property(
      fc.array(fc.oneof(said, given, asks), { minLength: 1, maxLength: 16 }),
      fc.array(status, { minLength: 3, maxLength: 3 }),
      (steps, held) => {
        const record = freshCoordinator(
          ID,
          'p-vibench',
          'dev_local',
          { project: 'vibench', device: 'Atlas', cwd: '~/code' },
          new Date(AT),
        );
        const entries: ThreadEntry[] = [];
        const questions: ReturnType<typeof question>[] = [];
        for (const [index, step] of steps.entries()) {
          const seq = index + 1;
          const at = minute(seq);
          if (step.kind === 'reply')
            entries.push(workerReply(seq, at, step.name, step.text, { inBatch: step.batch }));
          else if (step.kind === 'give')
            entries.push(routerCall(seq, at, 1, step.tool, { name: step.name, task: `T${step.task}` }));
          else {
            entries.push(routerCall(seq, at, step.batch, 'ask_user', {}));
            // Proposed a few steps before it was sent.
            const proposedEntry = step.name && step.proposed ? Math.max(1, seq - 4) : null;
            questions.push(
              question(questions.length + 1, '哪个？', {
                askedEntry: seq,
                proposedEntry,
                forWorker: step.name,
                createdAt: proposedEntry ? minute(proposedEntry) : at,
              }),
            );
          }
        }
        const tasks = held.map((each, index) =>
          task(index + 1, `任务 ${index + 1}`, { status: each.status, statusSince: minute(each.since) }),
        );
        record.demo = withWork(record.demo, { entries, questions, tasks, artifacts: [] });
        const rows = [
          questions,
          entries.map((entry) => ({ seq: entry.seq, batch: entry.placement.byBatch })),
          entries.filter(({ kind }) => kind === 'worker.turn_end').map((entry) => ({ ...entry, ...entry.placement })),
          [], // No Router turns. With no explicit links, the first lookup is skipped.
          [],
          tasks,
          assignmentsOf(record),
        ];
        const db = { select: () => db, from: () => db, where: () => db, orderBy: () => db, all: () => rows.shift() };
        const real = [...questionReferences(db, ID).values()].map(({ about }) => about);
        expect(questionViews(record).map(({ about }) => about)).toEqual(real);
        named += real.filter(({ task }) => task !== null).length;
      },
    ),
  );
  expect(named).toBeGreaterThan(20);
});

it('任意几份文件的各版、旧的裸编号和题目里写的编号：真实的 questionMaterials 和假 Server 选出同样的材料', async () => {
  const id = fc
    .tuple(fc.integer({ min: 1, max: 4 }), fc.option(fc.integer({ min: 1, max: 3 })))
    .map(([n, version]) => 'A' + n + (version === null ? '' : '-' + version));
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.record({ n: fc.integer({ min: 1, max: 4 }), path: fc.constantFrom('/a', '/b', '/c') }), {
        maxLength: 9,
        selector: ({ n, path }) => n + path,
      }),
      fc.array(id, { maxLength: 4 }),
      fc.array(fc.oneof(id, fc.constantFrom('A2x', 'A1-2-3', '和', '-', ' ')), { maxLength: 6 }),
      fc.integer({ min: 0, max: 10 }),
      (drawn, sources, words, askedEntry) => {
        const count = new Map<number, number>();
        const rows = drawn.map(({ n, path }, at) => {
          const version = (count.get(n) ?? 0) + 1;
          count.set(n, version);
          return artifact(n, path, { path, version, entry: at + 1 });
        });
        const text = words.join(' ');
        // The Server writes the IDs of its records in full before it picks (reads.ts).
        const held = new Set(sources.map((each) => realArtifacts.displayArtifact(each) as string));
        expect(questionMaterials(rows, sources, text, askedEntry)).toEqual(
          realArtifacts.questionMaterials(rows)(held, text, askedEntry),
        );
      },
    ),
  );
});

describe('搜索历史：真实的 searchHistory 和假 Server', () => {
  /**
   * The real search over these entries and what the Workers wrote: what the database lets through is judged again
   * there, so it gets them all. What it reads of them is told by the columns; the words in the sessions are found
   * by the sessions' own package, whose test has the rule.
   */
  async function real(entries: readonly ThreadEntry[], input: CoordinatorSearchInput, wrote: readonly AssistantTextItem[] = []) {
    const rows = [...entries]
      .sort((a, b) => b.seq - a.seq)
      .map((entry) => ({
        ...entry,
        ...entry.placement,
        sessionId: entry.session?.id ?? null,
        turn: entry.turn ?? null,
        content: { ...entry.content, ...(entry.attachments && { attachments: entry.attachments }) },
      }));
    const read = (all: () => unknown[]) => {
      const query = { from: () => query, where: () => query, orderBy: () => query, get: () => rows[0], all };
      return query;
    };
    const db = {
      select: (columns: object) =>
        read(() =>
          'name' in columns ? REGISTERED : 'content' in columns ? rows : rows.filter((row) => row.kind === 'worker.turn_end'),
        ),
    };
    const sessions = {
      said: (ids: string[], words: string[]) =>
        wrote.flatMap((item) =>
          item.kind === 'assistant_text' &&
          ids.includes(item.sessionId) &&
          words.every((word) => wordRanges(item.text, word).length > 0)
            ? [{ sessionId: item.sessionId, id: item.id, turn: item.turn ?? null, at: item.createdAt, text: item.text }]
            : [],
        ),
    };
    const deck = entries.find((entry) => entry.deckStart)?.deckStart;
    const start = deck && { seq: deck.firstSeq, userTextStart: deck.userTextStart };
    // As the Server answers (domain/coordinators.ts): what else the package tells is not in the response.
    const { hits, totals, before } = await searchHistory(db, sessions, { coordinatorId: ID, input, start });
    return { hits: hits.map(searchHitView), totals, before } as CoordinatorSearchResponse;
  }

  const words = fc
    .array(fc.constantFrom('文档站', '文档', 'Index', 'INDEX', ' ', '\n', '**', '"', '\\', '😀', '好', 'Q1'), { maxLength: 8 })
    .map((parts) => parts.join(''));
  // Several words, some of them inside others: which place counts when they overlap must agree too.
  const query = fc.oneof(
    fc.constant(''),
    words,
fc.array(fc.constantFrom('文档', '文档站', '档站', 'dex', 'Index', '**', '"'), { maxLength: 4 }).map((each) => each.join(' ')),
  );
  const long = fc.tuple(words, fc.nat(400), words).map(([a, n, b]) => a + '长'.repeat(n) + b);
  const text = fc.oneof(words, long);
  const session = { id: 'as_docs', n: 1, who: 'docs' };
  const REGISTERED = [
    { name: 'docs', n: 1, sessionId: 'as_docs' },
    { name: 'docs', n: 2, sessionId: 'as_docs_2' },
  ];
  const refs = [{ text: '引用', refs: ['T1'] }];
  /** A call of any tool, its fields filled from one stock: those searched and those not. */
  const callOf = (seq: number, by: 'router' | 'worker', tool: string, said: string): ThreadEntry => {
    const args = {
      ...Object.fromEntries(
        'message title content note reason chose why state impact goal summary next text description path headline role'
          .split(' ')
          .map((name, n) => [name, n % 3 === seq % 3 ? '' : `${name[0]} ${said}`]),
      ),
      ...(seq % 2 ? { new_task: { title: said, content: `内容 ${said}` } } : {}),
      questions: [{ question: said, impact: '影响', recommend: '是', options: [{ name: '是' }, { name: '否', description: said }] }],
      outcome: { text: said, refs: [] },
      done: refs,
      running: [{ text: said, refs: [] }],
    };
    // Questions a Worker proposed are released by their numbers alone.
    if (tool === 'ask_user' && seq % 3 === 0) return routerCall(seq, AT, 1, tool, { release: ['Q1'] }, ['Q1']);
    const overview = {
      highlight: seq % 2 ? { text: said, refs: [] } : null,
      waiting: [{ text: '等你', refs: [], tasks: [] }],
      lines: [{ name: '文档站', now: { text: said, refs: [] }, rows: [{ text: '首页', refs: [], tasks: [] }] }],
      unplaced: [],
      tasks: [],
      cited: {},
    };
    return by === 'worker'
      ? workerWrite(seq, AT, 'docs', tool, args, 'ok', ['T1'])
      : tool === 'write_overview'
        ? overviewWritten(seq, AT, 1, overview, args)
        : routerCall(seq, AT, 1, tool, args, ['T1']);
  };
  const KINDS = ['says', 'reviews', 'cancelled', 'recap', 'overview', 'mention', 'talk', 'answer', 'group', 'reply', 'end', 'asks', 'asks on'] as const;
  const entryOf = (seq: number, kind: string, said: string): ThreadEntry => {
    if (kind === 'says') return userSays(seq, AT, said);
    if (kind === 'reviews') return userReviews(userSays(seq, AT, said), [{ artifact: 'A1-1', verdict: 'lgtm' }]);
    if (kind === 'cancelled') {
      const entry = userSays(seq, AT, said);
      return { ...entry, placement: { ...entry.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT } } };
    }
    if (kind === 'recap') return userRecap(seq, AT, said);
    if (kind === 'overview') return userOverview(seq, AT, said);
    if (kind === 'mention') return userMentions(seq, AT, 'docs', said);
    if (kind === 'talk') return userTalks(seq, AT, 'docs', said);
    if (kind === 'answer') return userAnswers(seq, AT, 1, { option: '是', text: said });
    if (kind === 'group')
      return userGroupAnswers(seq, AT, [{ n: 1, option: said }, { n: 2, skipped: true }, { n: 3, text: said }], null, said);
    if (kind === 'reply') return routerReply(seq, AT, 1, said);
    if (kind === 'end') return { ...workerReply(seq, AT, 'docs', said), session, turn: seq };
    if (kind === 'asks') return userAsks(seq, AT, 'btw', `/btw ${said}`);
    if (kind === 'asks on') return userAsks(seq, AT, 'btw', said, { via: 'session' });
    if (kind === 'answered aside') return { ...btwReply(seq, AT, 'docs', said, [1]), session, turn: seq };
    if (kind === 'ended talk') return { ...workerReply(seq, AT, 'docs', said), session, turn: seq, expects: null };
    if (kind === 'message') return workerMessage(seq, AT, session, 1, said);
    if (kind === 'peer') return workerMessage(seq, AT, session, 1, said, { id: 'as_api', n: 1, who: 'api' });
    if (kind === 'refused') return refusedCall(seq, AT, 'router', 'create_task', { title: said }, '不行');
    return systemEvent(seq, AT, { event: 'worker_archived', worker: said } as never);
  };
  const tools = fc.constantFrom(
    ...SEARCHED_TOOLS.router.map((tool) => ['router', tool] as const),
    ...SEARCHED_TOOLS.worker.map((tool) => ['worker', tool] as const),
    ['router', 'archive_worker'] as const,
    ['worker', 'message_worker'] as const,
  );
  const one = fc.oneof(
    fc.tuple(fc.constantFrom(...KINDS, 'ended talk', 'answered aside', 'message', 'peer', 'refused', 'system'), text).map(
      ([kind, said]) => (seq: number) => entryOf(seq, kind, said),
    ),
    fc.tuple(tools, text).map(([[by, tool], said]) => (seq: number) => callOf(seq, by, tool, said)),
  );
  const threads = fc.array(one, { minLength: 1, maxLength: 12 }).map((each) => each.map((make, at) => make(at + 1)));
  const minuteOf = (minute: number) => `2026-12-03T07:${String(minute).padStart(2, '0')}:00.000Z`;
  /** The entries written one after another, a clock that at times goes back telling when. */
  const timed = (entries: ThreadEntry[], steps: number[]) => {
    let minute = 1;
    return entries.map((entry, n): ThreadEntry => ({
      ...entry,
      at: minuteOf((minute = Math.max(0, minute + steps[n]!))),
    }));
  };
  const scopes = fc.constantFrom('mine', 'received', 'all');
  /** Of the turns with a reply (`end`, whose turn is its seq) and of others; of a session of nobody's as well. */
  const written = fc
    .array(
      fc.record({
        sessionId: fc.constantFrom('as_docs', 'as_docs', 'as_docs_2', 'as_router'),
        kind: fc.constantFrom('assistant_text', 'assistant_text', 'assistant_text', 'user_message'),
        turn: fc.option(fc.integer({ min: 1, max: 12 }), { nil: null }),
        minute: fc.integer({ min: 0, max: 3 }),
        text,
      }),
      { maxLength: 8 },
    )
    .map((each) =>
      each.map(({ minute, ...item }, at) => {
        const time = minuteOf(minute);
        return { ...item, id: at + 1, seq: null, createdAt: time, updatedAt: time } as AssistantTextItem;
      }),
    );

  it('两张工具表收的是同样的工具', async () => {
    expect({ router: Object.keys(SEARCHED_CALLS.router), worker: Object.keys(SEARCHED_CALLS.worker) }).toEqual(
      SEARCHED_TOOLS,
    );
  });

  /** These items in the sessions of `docs`, both registered, and of the Router. */
  const wroteInSessions = (demo: WorkDemo, items: AssistantTextItem[]): WorkDemo => {
    const docs = worker('docs', idle(AT));
    const [first] = docs.sessions;
    docs.sessions = REGISTERED.map(({ n, sessionId }) => ({ ...first!, n, id: sessionId }));
    const of = (id: string) => [id, items.filter((item) => item.sessionId === id)];
    return {
      ...demo,
      work: { ...demo.work, workers: [docs] },
      sessions: Object.fromEntries(['as_docs', 'as_docs_2', 'as_router'].map(of)),
    };
  };

  it('任意条目、会话文字、搜索词、范围和分页：结果一样', async () => {
    // Passages of a turn with a reply; those of one without, before every entry listed and below some.
    const seen = { ended: 0, open: 0, among: 0 };
    await fc.assert(
      fc.asyncProperty(
        fc
          .tuple(threads, fc.constantFrom('end', 'ended talk'), text)
          .map(([each, kind, said]) => [...each, entryOf(each.length + 1, kind, said)]),
        written,
        query,
        fc.oneof(scopes, fc.constant('all')),
        fc.integer({ min: 1, max: 4 }),
        fc.option(fc.integer({ min: 1, max: 13 }), { nil: undefined, freq: 1 }),
        fc.array(fc.constantFrom(0, 1, 1, 2, -1), { minLength: 13, maxLength: 13 }),
        fc.constantFrom(0, 0, 0, 1, 2),
        async (drawn, wrote, query, scope, limit, from, steps, late) => {
          const entries = timed(drawn, steps);
          // Two in three have the words, half of these in a turn with a reply, which may say the same.
          const ends = entries.filter((entry) => entry.kind === 'worker.turn_end');
          const items = wrote.map((item, at): AssistantTextItem => {
            const end = ends[at % (ends.length || 1)];
            if (at % 3 === 0) return item;
            if (at % 2 === 0 || !end) return { ...item, text: `${query} ${item.text}` };
            const same = at % 5 === 0;
            return { ...item, sessionId: session.id, turn: end.turn, text: same ? end.content.reply : `${item.text} ${query}` };
          });
          let before = from === undefined ? undefined : `E:${from}`;
          let api!: FakeServer['api'];
          let below = false;
          for (let pages = 0; pages < 30; pages++) {
            // The last of them come only while the pages are read, one before each.
            const there = entries.slice(0, Math.max(1, entries.length - late + pages));
            if (pages <= late) ({ api } = server((demo) => wroteInSessions(withWork(demo, { entries: there }), items)));
            const input = { query, scope, limit, ...(before && { before }) } as CoordinatorSearchInput;
            const found = await api.searchCoordinator(ID, input, new AbortController().signal);
            expect(found).toEqual(await real(there, input, items));
            for (const { kind, seq } of found.hits) {
              if (kind !== 'session.text') below = true;
              else if (seq !== null) seen.ended++;
              else seen[below ? 'among' : 'open']++;
            }
            if (found.before === null) return;
            before = found.before;
          }
          throw new Error('the pages do not end');
        },
      ),
      { numRuns: 300 },
    );
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(50);
  });

  it('Server 的「我的消息」和刻度条的 myMessages 是同一组，每条的文字也一样；从 Deck 开始的只算你写的', async () => {
    const prefix = 'Work on #3.';
    await fc.assert(
      fc.asyncProperty(threads, words, async (entries, said) => {
        const first: ThreadEntry = {
          ...userSays(1, AT, `${prefix}\n\n${said}`, 1),
          deckStart: { issues: [], firstSeq: 1, prefixEnd: prefix.length, userTextStart: prefix.length + 2 },
        };
        const all = [first, ...entries.slice(1)];
        const { hits } = await real(all, { query: '', scope: 'mine', limit: 100 });
        const mine = myMessages(all).reverse();
        expect(hits.map((hit) => hit.seq)).toEqual(mine.map((item) => item.seq));
        for (const [at, hit] of hits.entries())
          expect(hit.text).toBe([...mine[at]!.text].slice(0, 300).join(''));
      }),
    );
  });

  it('不存在 404；词太长、范围或游标不认识、条数不对 400；已结束照常能搜', async () => {
    const { api } = server(oneTurn);
    const { signal } = new AbortController();
    const search = (input: Partial<CoordinatorSearchInput>, id = ID) =>
      api.searchCoordinator(id, { query: '', scope: 'all', ...input }, signal);
    await expect(search({}, 'missing')).rejects.toMatchObject({ status: 404 });
    for (const input of [{ query: 'x'.repeat(257) }, { scope: 'none' as never }, { before: 'x' }, { limit: 0 }, { limit: 101 }])
      await expect(search(input)).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    await api.endCoordinator(ID);
    expect(await search({ query: '做' })).toMatchObject({ totals: { mine: 1, received: 1, all: 2 }, before: null });
  });
});

// The real side: apps/server/test/coordinator-send-id.test.ts.
describe('同一个 sendId 再发一次', () => {
  const said = async (api: ReturnType<typeof server>['api']) =>
    (await api.getCoordinatorThread(ID)).entries.filter((entry) => entry.kind === 'user.message');

  it('只有一条，两次交回同一条；字一样、编号不同的是两条；没带编号的条目上没有', async () => {
    const { api } = server((demo) => withWork(demo, {}));
    const first = await api.sendCoordinatorMessage(ID, '继续', [], { sendId: 'one' });
    expect(first.entry).toMatchObject({ sendId: 'one', content: { text: '继续' } });
    const again = await api.sendCoordinatorMessage(ID, '继续', [], { sendId: 'one' });
    expect(again.entry.seq).toBe(first.entry.seq);
    await api.sendCoordinatorMessage(ID, '继续', [], { sendId: 'two' });
    const unnamed = await api.sendCoordinatorMessage(ID, '继续');
    expect(unnamed.entry).not.toHaveProperty('sendId');
    expect((await said(api)).map((entry) => entry.sendId)).toEqual(['one', 'two', undefined]);
  });

  it('之间 End 了、接管状态变了：照样交回那一条；没存过的编号照常被拒', async () => {
    const { api } = server((demo) => withWork(demo, { workers: [worker('builder', idle(AT))] }));
    const target = { to: 'builder', via: 'session', takenOver: false } as const;
    const { entry } = await api.sendCoordinatorMessage(ID, '停一下', [], { ...target, sendId: 'talk' });
    await api.takeOverCoordinatorWorker(ID, 'builder');
    expect((await api.sendCoordinatorMessage(ID, '停一下', [], { ...target, sendId: 'talk' })).entry.seq).toBe(entry.seq);
    await expect(api.sendCoordinatorMessage(ID, '停一下', [], { ...target, sendId: 'new' })).rejects.toMatchObject({
      code: 'coordinator_takeover_changed',
    });
    await api.endCoordinator(ID);
    expect((await api.sendCoordinatorMessage(ID, '停一下', [], { ...target, sendId: 'talk' })).entry.seq).toBe(entry.seq);
    await expect(api.sendCoordinatorMessage(ID, '还有', [], { sendId: 'late' })).rejects.toMatchObject({ status: 409 });
  });
});

// The real side: apps/server/test/coordinator-files.test.ts and packages/coordinator/test/pointed-messages.test.ts.
describe('带指向的话', () => {
  const pointed = () =>
    server((demo) =>
      withWork(demo, {
        workers: [worker('builder', idle(AT))],
        artifacts: [artifact(1, 'plan', { path: '/p.md', entry: 1 }), artifact(1, 'plan', { path: '/p.md', version: 2, entry: 2 })],
        entries: [
          workerReply(1, AT, 'builder', '交了 plan'),
          workerMessage(2, AT, { n: 1, id: 'as_builder', who: 'builder' }, 1, '先问一句'),
          userTalks(3, AT, 'builder', '私下说'),
        ],
      }),
    );
  const note = { to: 'A1-1', quote: '第三节', text: '  太长  ' };

  it('原话和指向原样留在条目上，目标在 links 里只列一次；没有指向的和以前一样', async () => {
    const { api } = pointed();
    const reply = await api.sendCoordinatorMessage(ID, ' 好\n', [], { refs: [{ to: 'E:1' }] });
    expect(reply.entry).toMatchObject({
      to: 'router',
      links: ['E:1'],
      content: { text: ' 好\n', refs: [{ to: 'E:1' }] },
    });
    const refs = [note, { ...note, text: '再短一点' }];
    const noted = await api.sendCoordinatorMessage(ID, '', [], { refs });
    expect(noted.entry).toMatchObject({ links: ['A1-1'], content: { text: '', refs } });
    const plain = await api.sendCoordinatorMessage(ID, '接着做', [], { refs: [] });
    expect(plain.entry).toMatchObject({ links: [], content: { text: '接着做' } });
    expect(plain.entry.content).not.toHaveProperty('refs');
  });

  it('某一版上已发的批注：按发的先后，各版不混；取消了的不算；没有这一版是 404', async () => {
    const { api } = pointed();
    const first = await api.sendCoordinatorMessage(ID, '', [], { refs: [note, { ...note, to: 'A1-2' }] });
    const whole = { to: 'A1-1', text: '整体太长' };
    const second = await api.sendCoordinatorMessage(ID, '还有', [], { refs: [{ ...note, text: '第二次' }, whole] });
    const at = expect.any(String);
    const { quote, text } = note;
    expect(await api.listCoordinatorAnnotations(ID, 'A1-1')).toEqual({
      annotations: [
        { entry: first.entry.seq, at, quote, item: null, file: null, spot: null, text, images: [] },
        { entry: second.entry.seq, at, quote, item: null, file: null, spot: null, text: '第二次', images: [] },
        { entry: second.entry.seq, at, quote: null, item: null, file: null, spot: null, text: whole.text, images: [] },
      ],
    });
    await api.cancelCoordinatorMessage(ID, first.entry.seq);
    expect(await api.listCoordinatorAnnotations(ID, 'A1-2')).toEqual({ annotations: [] });
    for (const id of ['A1-3', 'A1', 'A9-1'])
      await expect(api.listCoordinatorAnnotations(ID, id)).rejects.toMatchObject({ status: 404 });
  });

  // The real side: packages/coordinator/test/pointed-spots.test.ts and apps/server/test/coordinator-files.test.ts.
  it('标注：读回来带着截图那个文件；位置不对、说明太长、标在没有的文件或图上、截图用了两次的退回', async () => {
    const { api } = pointed();
    const shot = new File(['x'], 'A1-1-spot-1.png', { type: 'image/png' });
    const files = [(await api.uploadAttachment(shot, { name: shot.name, width: 10, height: 10 })).id];
    const spot = {
      element: { words: '保存', selector: 'button.save' },
      rect: { x: -3, y: -3, w: 66, h: 38 },
      pageWidth: 1004,
      shot: 0,
    };
    const mark = { to: 'A1-1', spot, text: '去掉' };
    for (const [refs, why] of [
      [[{ ...mark, spot: { ...spot, rect: { ...spot.rect, w: -1 } } }], '标注的位置不对'],
      [[{ ...mark, spot: { ...spot, pageWidth: 0 } }], '标注的位置不对'],
      [[{ ...mark, spot: { ...spot, element: { words: '字'.repeat(121), selector: 'a' } } }], '标注的元素说明太长'],
      [[{ ...mark, spot: { ...spot, file: 'nowhere.html' } }], 'A1-1 没有附带 nowhere.html'],
      [[{ ...mark, spot: { ...spot, picture: { item: 'C1', side: 'now' } } }], 'A1-1 的 C1 没有这张图'],
      [[{ ...mark, spot: { ...spot, shot: 1 } }], '意见里的图片不在这条消息的附件里'],
      [[mark, { ...mark, text: '也去掉' }], 'A1-1-spot-1.png 在意见里用了两次'],
      [[{ ...mark, text: '' }], '意见不能为空或超过 8,192 个字符'],
    ] as [(typeof mark)[], string][])
      await expect(api.sendCoordinatorMessage(ID, '', files, { refs })).rejects.toMatchObject({ status: 400, message: why });
    const { entry } = await api.sendCoordinatorMessage(ID, '', files, { refs: [mark] });
    expect((await api.listCoordinatorAnnotations(ID, 'A1-1')).annotations).toEqual([
      {
        ...{ entry: entry.seq, at: expect.any(String), quote: null, item: null, file: null, text: '去掉', images: [] },
        spot: { ...spot, shot: entry.attachments![0] },
      },
    ]);
  });

  // The real side: packages/coordinator/test/pointed-images.test.ts and apps/server/test/coordinator-files.test.ts.
  it('意见带图：没写字也收，读那一版的意见时各条带着自己的图，按写的先后；用了没有的、不是图的、用两次的退回', async () => {
    const { api } = pointed();
    const upload = async (name: string, type: string) =>
      (await api.uploadAttachment(new File(['x'], name, { type }), { name, width: null, height: null })).id;
    const files = [await upload('a.png', 'image/png'), await upload('b.jpg', 'image/jpeg'), await upload('c.txt', 'text/plain')];
    const whole = { to: 'A1-1', text: '' };
    for (const [refs, why] of [
      [[{ ...whole, images: [3] }], '意见里的图片不在这条消息的附件里'],
      [[{ ...whole, images: [2] }], 'c.txt 不是图片，不能放进意见'],
      [[{ ...whole, images: [0] }, { ...note, images: [0] }], 'a.png 在意见里用了两次'],
      [[{ ...whole, images: [] }], '意见不能为空或超过 8,192 个字符'],
    ] as const)
      await expect(
        api.sendCoordinatorMessage(ID, '', files, { refs: refs.map((ref) => ({ ...ref, images: [...ref.images] })) }),
      ).rejects.toMatchObject({ status: 400, message: why });
    const { entry } = await api.sendCoordinatorMessage(ID, '', files, {
      refs: [{ ...whole, images: [1] }, { ...note, images: [0] }],
    });
    const { annotations } = await api.listCoordinatorAnnotations(ID, 'A1-1');
    expect(annotations.map(({ text, images }) => [text, images.map(({ name }) => name)])).toEqual([
      ['', ['b.jpg']],
      [note.text, ['a.png']],
    ]);
    expect(annotations[1]!.images).toEqual([entry.attachments![0]]);
    expect(await (await api.readCoordinatorFile(ID, entry.attachments![0]!.fileId)).text()).toBe('x');
  });

  it('拒绝：发给 Worker 的、开头是 @名字 的、指着没有或看不见的、没写字的回复、超过长度和条数的', async () => {
    const { api } = pointed();
    const reply = [{ to: 'E:1' }];
    const refused = [
      ['@builder 好', reply, {}, '要直接对 builder 说，先取消回复'],
      ['@someone 好', reply, {}, '要直接对 someone 说，先取消回复'],
      ['@builder 好', [note], {}, '只发给 Coordinator'],
      ['', [{ to: 'A1-1', text: '@builder 好' }], {}, '只发给 Coordinator'],
      ['', [{ to: 'A1-1', text: ' ' }], {}, '意见不能为空'],
      ['好', reply, { to: 'builder' }, '回复只发给 Coordinator'],
      ['好', [{ to: 'E:3' }], {}, '回复的消息不存在'],
      ['好', [{ to: 'E:99' }], {}, '回复的消息不存在'],
      [' ', reply, {}, '不能'],
      ['', [{ ...note, to: 'A1-3' }], {}, 'Artifact 版本不存在'],
      ['', [{ ...note, quote: '长'.repeat(2001) }], {}, '2,000'],
      ['', [{ ...note, text: ' ' }], {}, '批注不能为空'],
      ['', Array.from({ length: 51 }, () => note), {}, '50'],
    ] as const;
    for (const [text, refs, target, why] of refused)
      await expect(api.sendCoordinatorMessage(ID, text, [], { ...target, refs: [...refs] })).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining(why),
      });
    const { entry } = await api.sendCoordinatorMessage(ID, '@builder 好');
    expect(entry.to).toBe('builder');
  });
});

// The real side: packages/coordinator/test/reviews.test.ts and apps/server/test/coordinator-reviews.test.ts.
describe('请用户审阅的文件', () => {
  const PLAN = 'A1-1';
  const asks = (seq: number, artifacts: string[], note = '') =>
    routerCall(seq, AT, 1, 'request_review', { artifacts, note }, artifacts);
  const withdraws = (seq: number, artifacts: string[], reason: string) =>
    routerCall(seq, AT, 1, 'withdraw_review', { artifacts, reason }, artifacts);
  const file = (n: number, version: number, worker: string) =>
    artifact(n, `文件 ${n}`, {
      path: `/${n}.md`,
      version,
      worker,
      entry: n * 10 + version,
      forUser: n === 1 ? '看第三节' : null,
      about: n === 1 ? { task: 'T5', text: '搜索接口' } : null,
    });
  const asked = (entries = [asks(1, ['A2-1', PLAN], '先看 plan')]) =>
    server((demo) =>
      withWork(demo, {
        workers: [worker('planner', idle(AT)), worker('builder', idle(AT))],
        artifacts: [file(1, 1, 'planner'), file(2, 1, 'builder'), file(2, 2, 'planner'), file(3, 1, 'builder')],
        entries,
      }),
    );
  const read = async ({ api }: FakeServer) => assembleOverview(await api.getCoordinator(ID));
  const shelve = (id: string): CoordinatorMessageReview => ({ artifact: id, verdict: 'shelved' });

  it('任意先后的请看、撤回、意见、LGTM、搁置和取消：每个文件的状态与真实的 after 一致', async () => {
    const ids = fc
      .uniqueArray(fc.integer({ min: 1, max: 3 }), { minLength: 1, maxLength: 3 })
      .chain((files) => fc.tuple(...files.map((n) => fc.integer({ min: 1, max: 3 }).map((v) => `A${n}-${v}`))));
    const one = fc.oneof(
      ids.map((files) => (seq: number) => asks(seq, files)),
      ids.map((files) => (seq: number): ThreadEntry => ({ ...asks(seq, files), rejected: true })),
      ids.map((files) => (seq: number) => withdraws(seq, files, '不用看了')),
      fc
        .tuple(ids, ids, fc.constantFrom('lgtm' as const, 'shelved' as const), fc.boolean(), fc.boolean())
        .map(([noted, done, verdict, both, dropped]) => (seq: number): ThreadEntry => {
          const refs = noted.map((to) => ({ to, text: '改短' }));
          const review = done.map((id) => ({ artifact: id, verdict }));
          const said = userReviews(userPoints(userSays(seq, AT, ''), refs), both ? review : []);
          return dropped ? { ...said, placement: { ...said.placement, held: 'dropped' } } : said;
        }),
    );
    fc.assert(
      fc.property(fc.array(one, { maxLength: 8 }), (made) => {
        const entries = made.map((make, at) => make(at + 1)) as ThreadEntry[];
        const heard = entries.filter((entry) => !entry.rejected && entry.placement.held !== 'dropped');
        const real = [1, 2, 3].flatMap((n) => {
          const last = heard.reduce<object | undefined>((before, entry) => realReviews.after(before, entry, n), undefined);
          return last ? [{ n, ...last }] : [];
        });
        const faked = reviewsOf(entries).map(({ n, state, version, request, entry }) => ({
          n,
          state,
          version,
          requestEntry: request?.entry ?? null,
          stateEntry: entry,
          dueEntry: null,
          deputy: null,
        }));
        expect(faked).toEqual(real);
      }),
    );
  });

  it('请用户看：reviews、等你处理的一条（最新版、照点名的先后）和 Worker 的状态', async () => {
    const { reviews, summary, workerStates } = await read(asked());
    const request = { entry: 1, at: AT, note: '先看 plan' };
    const since = { entry: 1, at: AT, deputy: null, started: null };
    const waiting = { state: 'waiting', version: 1, request, ...since, comments: 0, reason: null };
    expect(reviews).toEqual([
      { n: 1, ...waiting },
      { n: 2, ...waiting },
    ]);
    expect(summary.attention).toEqual([
      {
        kind: 'review',
        entry: 1,
        artifacts: [
          { id: 'A2-2', title: '文件 2', kind: null, forUser: null },
          { id: PLAN, title: '文件 1', kind: null, forUser: '看第三节' },
        ],
        note: '先看 plan',
        since: AT,
      },
    ]);
    const states = workerStates.map(({ name, state }) => [name, state?.state === 'waiting_user' && state.waitingFor]);
    expect(Object.fromEntries(states)).toEqual({ planner: 'review', builder: false });
  });

  it('和真实 HTTP 客户端走相同的审阅、取消、撤回与拒绝流程', async () => {
    const fake = server((demo) =>
      withWork(demo, { workers: [worker('builder', idle(AT))], artifacts: [], entries: [] }),
    );
    const record = coordinatorOf(fake, ID);
    const append = (entry: ThreadEntry) => {
      record.demo = withWork(record.demo, { entries: [...record.demo.work.entries, entry] });
    };
    const result = await reviewContract(fake.api, ID, {
      async submit(name, { title, forUser, kind }) {
        const { artifacts } = record.demo.work;
        const entry = nextSeq(record.demo);
        const prior = artifacts.findLast((file) => file.name === name);
        const file = artifact(prior?.n ?? artifacts.length + 1, title, {
          worker: 'builder',
          name,
          path: '/work/' + name,
          entry,
          forUser: forUser ?? null,
          kind: kind ?? null,
          version: (prior?.version ?? 0) + 1,
        });
        record.demo = withWork(record.demo, { artifacts: [...artifacts, file] });
        append(workerSubmit(entry, AT, 'builder', [artifactId(file)]));
        return artifactId(file);
      },
      ask: (artifacts, note) => append(asks(nextSeq(record.demo), artifacts, note)),
      withdraw: (artifacts, reason) => append(withdraws(nextSeq(record.demo), artifacts, reason)),
    });
    expect(result).toEqual(expectedReviewContract);
  });

  it('撤回的写着原因；`/overview` 记下写它时在等的和搁置的，每个是最新一版', async () => {
    const fake = asked([asks(1, [PLAN, 'A2-1', 'A3-1']), withdraws(2, ['A3-1'], '合进 plan 了')]);
    await fake.api.sendCoordinatorMessage(ID, '', [], { review: [shelve('A2-1')] });
    expect((await read(fake)).reviews.at(-1)).toMatchObject({ n: 3, state: 'withdrawn', reason: '合进 plan 了' });
    await fake.api.sendCoordinatorMessage(ID, '/overview');
    playCoordinator(fake, ID, replyAdvance);
    const { entries } = await fake.api.getCoordinatorThread(ID);
    const card = entries.flatMap((entry) => (entry.kind === 'router.call' && !entry.content.builtin && entry.content.overview) || []);
    expect(card.at(-1)).toMatchObject({
      reviews: [
        { artifact: PLAN, state: 'waiting', version: 1, title: '文件 1', task: 5 },
        { artifact: 'A2-2', state: 'shelved', version: 1, title: '文件 2', task: null },
      ],
    });
  });
});

// The real side: packages/coordinator/test/acceptance-page.test.ts and acceptance-page-said.property.test.ts.
describe('验收页', () => {
  const page = (ids: string[], version = 1): CoordinatorAcceptancePage => ({
    kind: 'acceptance',
    format: 1,
    summary: `第 ${version} 版`,
    items: ids.map((id) => ({ id, title: `${id} 在第 ${version} 版`, result: id === 'C2' ? 'needs_user' : 'done' })),
  });
  const file = (version: number, held: CoordinatorAcceptancePage | null, n = 1, task = 'T5') =>
    artifact(n, `文件 ${n}`, {
      version,
      entry: n * 10 + version,
      turnEndEntry: 99,
      about: { task, text: '搜索' },
      ...(held && pageFields(held)),
    });
  const submitted = () => {
    const fake = server((demo) =>
      withWork(demo, {
        tasks: [task(5, '搜索'), task(6, '搜索，再改一次'), task(7, '别的')],
        artifacts: [file(1, page(['C1', 'C2'])), file(2, page(['C1'], 2), 1, 'T6'), file(1, null, 2, 'T7')],
      }),
    );
    coordinatorOf(fake, ID).pages = { 'A1-1': page(['C1', 'C2']), 'A1-2': page(['C1'], 2) };
    return fake;
  };

  it('任意几版、任意先后的意见、LGTM、搁置和取消：「你上次说」与真实的 lastSaid 一字不差', async () => {
    const modulePath = new URL('../../../packages/coordinator/src/components/pages.ts', import.meta.url).pathname;
    const real = (await import(modulePath)) as { lastSaid: (tx: object, id: string, version: object) => unknown };
    /** The values a condition of the package compares with, in the order written. */
    const params = (condition: unknown): unknown[] => {
      const { queryChunks = [], value, encoder } = condition as { queryChunks?: unknown[]; value?: unknown; encoder?: unknown };
      return encoder ? [value] : queryChunks.flatMap((chunk) => (chunk && typeof chunk === 'object' ? params(chunk) : []));
    };
    const ref = fc.record(
      {
        version: fc.integer({ min: 1, max: 3 }),
        item: fc.constantFrom('C1', 'C2', 'C3', null),
        other: fc.boolean(),
        /** A passage of the main file, or of one that went along. */
        passage: fc.option(
          fc.record({
            quote: fc.constantFrom('一段', '另一段\n两行'),
            file: fc.option(fc.constantFrom('plan/new.md', 'b.md'), { freq: 2 }),
          }),
        ),
      },
    );
    const message = fc.record({
      refs: fc.array(ref, { maxLength: 3 }),
      verdict: fc.option(fc.record({ version: fc.integer({ min: 1, max: 3 }), verdict: fc.constantFrom('lgtm' as const, 'shelved' as const) })),
      dropped: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    });
    const items = fc.subarray(['C1', 'C2', 'C3'], { minLength: 1 });
    const seen = { items: 0, whole: 0, missing: 0, quoted: 0, along: 0 };
    fc.assert(
      fc.property(fc.tuple(items, items, items), fc.array(message, { maxLength: 7 }), (versions, messages) => {
        const pages = Object.fromEntries(versions.map((ids, at) => [`A1-${at + 1}`, page(ids, at + 1)]));
        const entries = messages.map(({ refs, verdict, dropped }, at): ThreadEntry => {
          const pointed = refs.map(({ version, item, other, passage }, n) => {
            const to = other ? 'A2-1' : `A1-${version}`;
            const there = !other && item !== null && versions[version - 1]!.includes(item);
            const text = `意见 ${at}-${n}`;
            if (there) return { to, item, text };
            return { to, ...(passage && { quote: passage.quote, ...(passage.file && { file: passage.file }) }), text };
          });
          const review = verdict ? [{ artifact: `A1-${verdict.version}`, verdict: verdict.verdict }] : [];
          const said = userReviews(userPoints(userSays(at + 1, AT, ''), pointed), review);
          return dropped ? { ...said, placement: { ...said.placement, held: 'dropped' } } : said;
        });
        for (const version of [1, 2, 3]) {
          const heard = entries.filter((entry) => entry.placement.held !== 'dropped');
          let where: unknown[] = [];
          const db = {
            select: () => db,
            from: () => db,
            where: (condition: unknown) => ((where = params(condition)), db),
            orderBy: () => db,
            all: () => heard,
            get: () => ({ page: pages[`A1-${where.at(-1)}`] }),
          };
          const row = { n: 1, version };
          const said = lastSaid(entries, pages, `A1-${version}`);
          expect(said).toEqual(real.lastSaid(db, ID, { row, page: pages[`A1-${version}`] }));
          seen.items += said.filter((each) => each.item && !each.missing).length;
          seen.whole += said.filter((each) => !each.item).length;
          seen.missing += said.filter((each) => each.missing).length;
          seen.quoted += said.filter((each) => each.quote && !each.file).length;
          seen.along += said.filter((each) => each.quote && each.file).length;
        }
      }),
    );
    for (const [what, times] of Object.entries(seen)) expect(times, what).toBeGreaterThan(20);
  });

  it('Task 的那一页是最新一版，为哪个 Task 交过就算哪个的；别的文件不是页', async () => {
    const { tasks } = assembleOverview(await submitted().api.getCoordinator(ID));
    expect(tasks.map(({ n, page: held }) => [n, held])).toEqual([
      [5, 'A1-2'],
      [6, 'A1-2'],
      [7, null],
    ]);
  });

  it('读一页：整页、上次说的、谁验的；不是页的 404。对没有的一项提意见 400', async () => {
    const { api } = submitted();
    const refs = [{ to: 'A1-1', item: 'C2', text: ' 太长 ' }];
    const { entry } = await api.sendCoordinatorMessage(ID, '', [], { refs });
    expect(entry).toMatchObject({ links: ['A1-1'], content: { text: '', refs } });
    expect(await api.getCoordinatorPage(ID, 'A1-2')).toEqual({
      page: page(['C1'], 2),
      said: [
        {
          entry: entry.seq,
          at: expect.any(String),
          artifact: 'A1-1',
          item: { id: 'C2', title: 'C2 在第 1 版' },
          missing: true,
          quote: null,
          file: null,
          spot: null,
          text: ' 太长 ',
          images: [],
        },
      ],
      checked: { by: 'self', worker: 'search-web', entry: 99 },
      unmatched: [],
    });
    for (const id of ['A2-1', 'A1-3', 'A1'])
      await expect(api.getCoordinatorPage(ID, id)).rejects.toMatchObject({ status: 404 });
    for (const to of ['A1-2', 'A2-1'])
      await expect(
        api.sendCoordinatorMessage(ID, '', [], { refs: [{ to, item: 'C2', text: '太长' }] }),
      ).rejects.toMatchObject({ status: 400, message: `${to} 上没有 C2 这一项` });
  });

  // The real side of `approved`: packages/coordinator/test/report-kind.test.ts.
  it('方案和结果互相指到：批准过那一版或更新的就算批准，每份结果只算最新一版', async () => {
    const plan: CoordinatorAcceptancePage = {
      kind: 'plan',
      format: 1,
      plan: 'plan/new.md',
      summary: '以后',
      items: [{ id: 'C1', title: '以后有', result: 'planned' }],
    };
    const made = (follows: string) => ({ ...page(['C1']), follows });
    const pages = {
      'A1-1': plan,
      'A1-2': plan,
      'A2-1': made('A1-1'),
      'A2-2': made('A1-2'),
      'A3-1': made('A1-1'),
      'A4-1': page(['C1']),
    };
    const files = Object.entries(pages).map(([id, held]) => {
      const [n, version] = id.slice(1).split('-').map(Number) as [number, number];
      return { ...file(version, held, n), path: `/${n}` };
    });
    const read = async (said: CoordinatorMessageReview[][]) => {
      const fake = server((demo) =>
        withWork(demo, {
          tasks: [task(5, '搜索')],
          artifacts: files,
          entries: said.map((each, at) => userReviews(userSays(at + 1, AT, '看过了', 1), each)),
        }),
      );
      coordinatorOf(fake, ID).pages = pages;
      const { artifacts } = assembleOverview(await fake.api.getCoordinator(ID));
      return new Map(artifacts.map((each) => [artifactId(each), each]));
    };
    const rows = files.map((each) => {
      const held: CoordinatorAcceptancePage = pages[artifactId(each) as keyof typeof pages];
      return { ...each, page: { ...held, plan: held.plan } };
    });
    const real = realArtifacts.followedBy(rows);
    const before = await read([]);
    for (const row of rows) expect(before.get(artifactId(row))!.followedBy).toEqual(real(row));
    expect(before.get('A1-1')!.followedBy).toEqual(['A2-2', 'A3-1']);
    expect([...before.values()].map(({ kind }) => kind)).toEqual(['plan', 'plan', 'result', 'result', 'result', 'result']);

    const approved = async (...verdicts: [string, 'lgtm' | 'shelved'][]) => {
      const held = await read(verdicts.map(([artifact, verdict]) => [{ artifact, verdict }]));
      return ['A2-2', 'A3-1', 'A4-1'].map((id) => held.get(id)!.follows?.approved ?? null);
    };
    expect(await approved()).toEqual([false, false, null]);
    expect(await approved(['A1-1', 'lgtm'])).toEqual([false, true, null]);
    expect(await approved(['A1-2', 'lgtm'], ['A1-2', 'shelved'])).toEqual([true, true, null]);
  });

  // The real side: packages/coordinator/test/plan-page.test.ts.
  it('plan 页：没有验收页时才算 Task 的那一页，没有谁验的；附带的 Markdown 能选一段写批注，别的退回', async () => {
    const plan: CoordinatorAcceptancePage = {
      kind: 'plan',
      format: 1,
      plan: 'plan/new.md',
      summary: '以后',
      items: [{ id: 'C1', title: '以后有', result: 'planned', after: { text: '有' } }],
    };
    const along = (path: string) => ({ path, fileId: `cfl_${path}`, name: path, mime: 'text/plain', size: 1 });
    const held = (n: number, taskId: string) => ({
      ...file(1, plan, n, taskId),
      files: [along('plan/new.md'), along('a.png')],
    });
    const fake = server((demo) =>
      withWork(demo, {
        tasks: [task(5, '搜索'), task(6, '还没做')],
        artifacts: [file(1, page(['C1'])), held(2, 'T5'), held(3, 'T6')],
      }),
    );
    coordinatorOf(fake, ID).pages = { 'A1-1': page(['C1']), 'A2-1': plan, 'A3-1': plan };
    const { tasks, artifacts } = assembleOverview(await fake.api.getCoordinator(ID));
    expect(tasks.map((each) => each.page)).toEqual(['A1-1', 'A3-1']);
    expect(artifacts[2]!.page).toMatchObject({ kind: 'plan', planned: 1, needs_user: 0, done: 0 });
    expect(await fake.api.getCoordinatorPage(ID, 'A3-1')).toMatchObject({ page: plan, checked: null });

    const say = (where: string) =>
      fake.api.sendCoordinatorMessage(ID, '', [], { refs: [{ to: 'A3-1', file: where, quote: '有', text: '改' }] });
    await say('plan/new.md');
    const { annotations } = await fake.api.listCoordinatorAnnotations(ID, 'A3-1');
    expect(annotations).toMatchObject([{ file: 'plan/new.md', quote: '有', item: null, text: '改' }]);
    await expect(say('new.md')).rejects.toMatchObject({ status: 400, message: 'A3-1 没有附带 new.md' });
    await expect(say('a.png')).rejects.toMatchObject({ status: 400, message: 'a.png 不是 Markdown，不能选一段写批注' });
  });
});

it('内容已清理的 Artifact：记录还在，读它是 410；从来没有的仍是 404', async () => {
  const world = artifactsWorld();
  world.coordinators![0]!.demo.work.artifacts[1]!.clearedAt = AT;
  const { api } = new FakeServer(world);
  const gone = { status: 410, code: 'artifact_cleared' };
  await expect(api.readCoordinatorFileText(ARTIFACTS_ID, 'cfl_a2', 16)).rejects.toMatchObject(gone);
  await expect(api.coordinatorFileInfo(ARTIFACTS_ID, 'cfl_a2')).rejects.toMatchObject(gone);
  await expect(api.coordinatorFileInfo(ARTIFACTS_ID, 'cfl_nobody')).rejects.toMatchObject({ status: 404 });
  expect(assembleOverview(await api.getCoordinator(ARTIFACTS_ID)).artifacts[1]).toMatchObject({ n: 2, clearedAt: AT });
});

it('同一份记录送给真实 coordinatorSummaries 和 FakeServer，比较个人游标、回复、截断和取消首题', async () => {
  // Run the Server projection itself. Only its synchronous Drizzle reads are replaced by fixture rows.
  const questions = [
    question(1, '第一题', { askedEntry: 2, status: 'cancelled' }),
    question(2, '第二题', {
      askedEntry: 2,
      deputy: { touches: null, missing: null, state: 'left', why: '说不准', sure: 40, entry: null },
    }),
    question(3, 'deputy 还在看', {
      askedEntry: 2,
      deputy: { touches: null, missing: null, state: 'judging', why: null, sure: null, entry: null },
    }),
    question(4, 'deputy 定了，还没看过', {
      ...{ askedEntry: 2, status: 'answered', answer: { option: 'a' }, answeredBy: 'deputy' },
      deputy: { touches: null, missing: null, state: 'decided', why: '好改', sure: 90, entry: 3 },
    }),
  ];
  const flags = Array.from({ length: 24 }, (_, n) => flag(n + 1, '等待', { blocking: n !== 0, canActSince: AT }));
  const fake = server((demo) => withWork(oneTurn(demo), { flags, questions }));
  const record = coordinatorOf(fake, ID);
  const { work } = record.demo;
  const settledReply = { seq: 3, at: AT, preview: '做完了' };
  record.settledReply = settledReply;
  record.readSeq = 1;
  record.deputySeenSeq = 2;
  record.autopilot = { level: 'low', until: AT, by: 'user', next: 'off', part: 'work' };
  record.noticeMute = { until: AT, since: AT };
  const row = {
    ...record,
    hostTag: record.projectId,
    status: work.life.state,
    endedAt: null,
    autopilotLevel: 'low',
    title: work.title,
    routerState: work.router.state,
    routerReason: work.router.reason,
    routerStateSince: work.router.since,
  };
  // Five reads, told apart by a column only one of them selects: the Thread's activity, what the deputy took, the
  // Flags, the files to review (none here; the subquery for the latest version is selected last), the Questions.
  let selected: object = {};
  const db = {
    select: (columns: object) => {
      selected = columns;
      return db;
    },
    from: () => db,
    where: () => db,
    // Both fixture questions share the one group with an open question.
    groupBy: () => db,
    as: () => db,
    innerJoin: () => db,
    leftJoin: () => db,
    orderBy: () => db,
    limit: () => db,
    all: () => {
      if ('started' in selected) return [{ id: ID, at: AT, lastUserAt: AT, started: 1 }];
      if ('unseen' in selected) return [{ id: ID, unseen: 1 }];
      if ('canActSince' in selected) return flags.map((f) => ({ ...f, coordinatorId: ID }));
      if ('version' in selected) return [];
      return questions.map((q) => ({ ...q, coordinatorId: ID, since: q.createdAt }));
    },
  };
  const counts = new Map([[ID, { active: 0, working: 0 }]]);
  const reader = { user: 'user-1', marks: new Map([[ID, { seq: 1, deputySeq: 2 }]]) };
  const [real] = coordinatorSummaries(db, {}, [row], reader, counts);
  expect((await fake.api.listCoordinators()).coordinators).toEqual([real]);
  expect(assembleOverview(await fake.api.getCoordinator(ID)).summary).toEqual(real);
});

// Same cases as the Server's coordinator-recovery-api tests.
describe('Router and Worker recovery fields', () => {
  const cases = [
    { state: 'stopped', reason: { code: 'turn_timeout', entry: 1 }, needsUser: false },
    { state: 'stopped', reason: { code: 'turn_timeout', entry: 1, final: true }, needsUser: true },
    { state: 'waiting', reason: { code: 'usage_limit', entry: 1, manual: true }, needsUser: true },
    { state: 'waiting', reason: { code: 'usage_limit', entry: 1, manual: false }, needsUser: false },
    { state: 'waiting', reason: { code: 'claude_halted', entry: 1 }, needsUser: false },
  ];

  it.each(cases)(
    'reports attention for $state $reason when needsUser is $needsUser',
    async ({ state, reason, needsUser }) => {
      const api = server((demo) =>
        withWork(demo, {
          workers: [worker('maker', idle(AT))],
          router: {
            ...demo.work.router,
            state,
            reason,
            session: { n: 1, id: 'as_router' } as NonNullable<WorkDemo['work']['router']['session']>,
            since: AT,
          },
        }),
      ).api;
      const detail = assembleOverview(await api.getCoordinator(ID));
      expect(detail.router).toMatchObject({
        needsUser,
        autoRetries: 0,
        switchRequested: false,
        session: { mode: 'isolated' },
      });
      expect(detail.workers).toMatchObject([{ switchRequested: false, sessions: [{ endedReason: null }] }]);
      expect(detail.workerStates).toMatchObject([{ failStreak: 0, failing: false, nextInputSwitch: null }]);
      const attention = needsUser ? [{ kind: 'router', since: AT }] : [];
      expect(detail.summary).toMatchObject({ attention, attentionCount: attention.length });
      expect((await api.listCoordinators()).coordinators[0]).toMatchObject({
        attention,
        attentionCount: attention.length,
      });
    },
  );
});

describe('Coordinator clock observations', () => {
  it('returns empty reminders and a nullable stall by default', async () => {
    const api = server((demo) => withWork(demo, { workers: [worker('maker', idle(AT))] })).api;
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.reminders).toEqual([]);
    expect(detail.workerStates).toMatchObject([{ name: 'maker', stalled: null, lastActivityAt: null }]);
  });

  it('projects the story’s stall on the observation and returns pending reminders in due order', async () => {
    const stall = { line: 'silent', since: AT } as const;
    const earlier = { id: 'R2', dueAt: '2026-12-03T07:04:00.000Z', text: 'Check CI', createdAt: AT };
    const later = { id: 'R1', dueAt: '2026-12-03T07:07:00.000Z', text: 'Check review', createdAt: AT };
    const api = server((demo) => ({
      ...withWork(demo, { workers: [worker('maker', working(AT), { stalled: stall, lastActivityAt: AT })] }),
      reminders: [later, earlier],
    })).api;
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.workerStates).toMatchObject([{ name: 'maker', stalled: stall, lastActivityAt: AT }]);
    expect(detail.workers[0]).not.toHaveProperty('stalled');
    expect(detail.workers[0]).not.toHaveProperty('lastActivityAt');
    expect(detail.reminders).toEqual([earlier, later]);
    expect(detail.summary.attention).toEqual([]);
  });
});

describe('Thread 分页', () => {
  it('空 Thread：两个水位为 null，两侧都不可翻', async () => {
    const api = server().api;
    expect(await api.getCoordinatorThread(ID)).toMatchObject({
      entries: [],
      blocks: [],
      hasBefore: false,
      hasAfter: false,
      lastSeq: null,
      stableSeq: null,
    });
    expect(assembleOverview(await api.getCoordinator(ID))).toMatchObject({
      summary: { started: false, lastActivityAt: null },
      lastSeq: null,
      stableSeq: null,
      readSeq: null,
      router: { currentBlock: null, pending: { count: 0 } },
    });
  });

  it('页首只有动作：块摘要仍给出完整的输入、输出和回复位置，两侧可翻', async () => {
    const page = await server(oneTurn).api.getCoordinatorThread(ID, { after: 1, limit: 1 });
    expect(page.entries.map((entry) => entry.seq)).toEqual([2]);
    expect(page.entries[0]!.placement).toMatchObject({ byBatch: 1, byAttempt: 1, inBatch: null });
    expect(page.blocks[0]).toMatchObject({
      n: 1,
      inputs: { firstSeq: 1, lastSeq: 1 },
      outputs: { firstSeq: 2, lastSeq: 3 },
      replySeq: 3,
    });
    expect(page).toMatchObject({ hasBefore: true, hasAfter: true });
  });

  it('越界给空页，按方向留住还能翻的一侧', async () => {
    const api = server(oneTurn).api;
    expect(await api.getCoordinatorThread(ID, { after: 3 })).toMatchObject({
      entries: [],
      hasBefore: true,
      hasAfter: false,
    });
    expect(await api.getCoordinatorThread(ID, { before: 1 })).toMatchObject({
      entries: [],
      hasBefore: false,
      hasAfter: true,
    });
  });

  it('排着的话进块：seq 不变，归属从排队变成 inBatch，水位随回复追上', async () => {
    const fake = server();
    const sent = await fake.api.sendCoordinatorMessage(ID, '  Keep these edges\n');
    expect(sent.entry).toMatchObject({ seq: 1, content: { text: '  Keep these edges\n' }, session: null });
    expect(sent.entry.placement.inBatch).toBeNull();
    expect(assembleOverview(await fake.api.getCoordinator(ID))).toMatchObject({
      lastSeq: 1,
      stableSeq: 0,
      router: { pending: { count: 1 } },
    });
    playCoordinator(fake, ID, (demo) => ({ ...demo, work: takeQueued(demo.work, 1, AT) }));
    const page = await fake.api.getCoordinatorThread(ID);
    expect(page.entries.map((entry) => [entry.seq, entry.placement.inBatch])).toEqual([[1, 1]]);
    expect(page).toMatchObject({ stableSeq: 0, blocks: [{ n: 1, state: 'processing' }] });
    expect(assembleOverview(await fake.api.getCoordinator(ID)).router).toMatchObject({
      currentBlock: 1,
      pending: { count: 0 },
    });
  });

  it('私聊消息仍在等待 Worker 或附件时，Thread 的稳定水位停在它前面', async () => {
    for (const held of ['worker', 'attachments'] as const) {
      const pending = userTalks(1, AT, 'builder', 'secret');
      pending.placement.held = held;
      const api = server((demo) => withWork(demo, { entries: [pending] })).api;
      expect(await api.getCoordinatorThread(ID)).toMatchObject({ lastSeq: 1, stableSeq: 0 });
    }
  });

  it('超长条目页里截断，单条读到全文', async () => {
    const long = '长'.repeat(40_000);
    const api = server((demo) => withWork(demo, { entries: [userSays(1, AT, long)] })).api;
    const [preview] = (await api.getCoordinatorThread(ID)).entries;
    expect(preview).toMatchObject({ truncated: true });
    const full = await api.getCoordinatorEntry(ID, 1);
    expect(full.entry.content).toEqual({ text: long });
    expect(full.entry).not.toHaveProperty('truncated');
    await expect(api.getCoordinatorEntry(ID, 999)).rejects.toMatchObject({ status: 404, code: 'entry_not_found' });
  });
});

// The server's sample: 'serves the same Question on the board, attention, answer response and Thread'
// (apps/server/test/coordinator-api.test.ts).
describe('Question', () => {
  const asked = (demo: WorkDemo) =>
    withWork(demo, {
      workers: [worker('maker', idle(AT))],
      questions: [
        question(1, 'Which?', {
          impact: 'Deploy waits.',
          options: [{ name: 'a', description: 'First' }, { name: 'b' }],
          recommend: 'a',
          forWorker: 'maker',
          askedEntry: 2,
          createdAt: '2026-12-03T07:05:00.000Z',
        }),
      ],
      entries: [userSays(1, AT, 'go', 1), routerCall(2, AT, 1, 'ask_user', {}, ['Q1'])],
      blocks: [{ n: 1, state: 'done' }],
    });

  it('全貌、汇总的等待项和 Worker 的 state 一起说在等；End 清掉等待项，Question 还在', async () => {
    const api = server(asked).api;
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.questions).toMatchObject([{ n: 1, status: 'open', answer: null }]);
    const attention = [
      {
        kind: 'question',
        n: 1,
        count: 1,
        question: 'Which?',
        impact: 'Deploy waits.',
        forWorker: 'maker',
        askedEntry: 2,
        since: detail.questions[0]!.statusSince,
      },
    ];
    expect(detail.summary).toMatchObject({ attention, attentionCount: 1 });
    expect((await api.listCoordinators()).coordinators[0]!.attention).toEqual(attention);
    expect(detail.workerStates[0]!.state).toEqual({
      state: 'waiting_user',
      waitingFor: 'question',
      reason: null,
      since: '2026-12-03T07:05:00.000Z',
    });
    await api.endCoordinator(ID);
    const ended = assembleOverview(await api.getCoordinator(ID));
    expect(ended.summary).toMatchObject({ attention: [], attentionCount: 0 });
    expect(ended.questions[0]!.status).toBe('open');
    await expect(api.answerCoordinatorQuestionGroup(ID, 2, { answers: [] })).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_ended',
    });
  });

  // The server's samples of a group (apps/server/test/coordinator-api.test.ts; the rules are
  // saveGroupAnswer's, packages/coordinator/src/components/questions.ts).
  const grouped = (demo: WorkDemo) => {
    const each = (n: number, fields: Parameters<typeof question>[2] = {}) =>
      question(n, `Which ${n}?`, {
        impact: `Impact ${n}`,
        options: [{ name: 'a' }, { name: 'b' }],
        recommend: 'a',
        askedEntry: 2,
        createdAt: '2026-12-03T07:05:00.000Z',
        ...fields,
      });
    return withWork(asked(demo), {
      questions: [
        each(1, { status: 'cancelled', cancelledBy: 'router', cancelReason: 'no longer' }),
        each(2),
        each(3),
        each(4, { askedEntry: 3, createdAt: '2026-12-03T07:06:00.000Z' }),
      ],
    });
  };

  it('用户取消与真实命令对照：同组校验、冲突、取消者、顺序和原因', async () => {
    const { bareDb } = await load('packages/coordinator/test/support/bare-db.ts');
    const { crdQuestions, crdNotices } = await load('packages/coordinator/src/schema.ts');
    const { cancelOpenQuestions } = await load('packages/coordinator/src/components/questions.ts');
    const fake = server(grouped);
    const { work, now } = coordinatorOf(fake, ID).demo;
    const db = bareDb(crdQuestions, crdNotices);
    db.insert(crdQuestions)
      .values(work.questions.map((q) => ({ ...q, coordinatorId: ID })))
      .run();
    const reason = '  演示结束\n ';
    const real = (numbers: number[]) => cancelOpenQuestions(db, ID, 2, numbers, reason, now.toISOString());
    const send = (numbers: number[]) => fake.api.cancelCoordinatorQuestions(ID, 2, { numbers, reason });
    for (const numbers of [[2, 1], [2, 4], [2, 2], []]) {
      expect(() => real(numbers)).toThrow();
      await expect(send(numbers)).rejects.toMatchObject({ status: numbers.includes(1) ? 409 : 400 });
    }
    const actual = await send([3, 2]);
    expect(actual.entry.links).toEqual(real([3, 2]));
    const rows = db.select().from(crdQuestions).all().slice(0, 3);
    expect(actual.questions).toMatchObject(
      rows.map(({ n, status, cancelledBy, cancelReason }: (typeof actual.questions)[number]) => ({
        n,
        status,
        cancelledBy,
        cancelReason,
      })),
    );
  });

  it('按组的读取：发出的时间、提交和整组补充，真实的 questionGroup 和假 Server 一样', async () => {
    const fake = server((demo) => {
      const { work } = grouped(demo);
      const held = { askedEntry: 1, proposedEntry: 1, status: 'proposed' as const, forWorker: 'maker' };
      return withWork(demo, { ...work, questions: [...work.questions, question(5, 'Which 5?', held)] });
    });
    const real = (group: number) => {
      const { entries, questions } = coordinatorOf(fake, ID).demo.work;
      const asked = questions.filter((q) => q.askedEntry === group);
      const rows = [
        entries.findLast((e) => e.kind === 'user.answer' && asked.some(({ n }) => e.links.includes(`Q${n}`))),
        entries.find((e) => e.seq === group),
      ];
      const db = {
        ...{ select: () => db, from: () => db, where: () => db, orderBy: () => db },
        ...{ all: () => asked, get: () => rows.shift() },
      };
      return questionGroup(db, ID, group);
    };
    const read = (group: number) => fake.api.getCoordinatorQuestionGroup(ID, group);
    const { entries } = coordinatorOf(fake, ID).demo.work;
    const askedAt = entries.find((e) => e.seq === 2)!.at;
    expect(await read(2)).toEqual({ askedAt, answer: null });
    expect(await read(1)).toEqual({ askedAt: null, answer: null });
    for (const group of [1, 2, 3]) expect(await read(group)).toEqual(real(group));
    const { entry } = await fake.api.answerCoordinatorQuestionGroup(ID, 2, {
      answers: [{ n: 3, option: 'b' }],
      note: ' 整组 ',
    });
    expect(await read(2)).toEqual({ askedAt, answer: { seq: entry.seq, note: ' 整组 ' } });
    for (const group of [1, 2, 3]) expect(await read(group)).toEqual(real(group));
    expect(questionGroupDetail(coordinatorOf(fake, ID), 9)).toBeNull();
    await expect(read(9)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(read(1.5)).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('组备注原样保留，空白省略', async () => {
    for (const note of ['  原话  ', '  ']) {
      const { entry } = await server(grouped).api.answerCoordinatorQuestionGroup(ID, 2, { answers: [], note });
      expect(entry.content).toEqual({
        answers: [
          { n: 2, skipped: true },
          { n: 3, skipped: true },
        ],
        ...(note.trim() && { note }),
      });
    }
  });

  it('摘要一组一条：只算还 open 的，题号和话取其中第一题', async () => {
    const { summary } = assembleOverview(await server(grouped).api.getCoordinator(ID));
    expect(summary.attention).toEqual([
      {
        kind: 'question',
        n: 2,
        askedEntry: 2,
        count: 2,
        question: 'Which 2?',
        impact: 'Impact 2',
        forWorker: null,
        since: '2026-12-03T07:05:00.000Z',
      },
      expect.objectContaining({ n: 4, askedEntry: 3, count: 1 }),
    ]);
    expect(summary.attentionCount).toBe(2);
  });

  it('坏的一项整组都不动：组外的题、重复的题、不认识的选项、空白', async () => {
    const api = server(grouped).api;
    for (const answers of [
      [
        { n: 2, text: 'ok' },
        { n: 4, text: 'other group' },
      ],
      [
        { n: 2, text: 'ok' },
        { n: 2, text: 'again' },
      ],
      [{ n: 2, text: 'ok' }, { n: 1 }, { n: 1 }],
      [
        { n: 2, text: 'ok' },
        { n: 3, option: 'wrong' },
      ],
      [
        { n: 2, text: 'ok' },
        { n: 3, text: ' \r\n ' },
      ],
      [{ n: 2, text: 'ok' }, { n: 3 }],
    ])
      await expect(api.answerCoordinatorQuestionGroup(ID, 2, { answers })).rejects.toMatchObject({
        status: 400,
        code: 'invalid_request',
      });
    await expect(api.answerCoordinatorQuestionGroup(ID, 9, { answers: [] })).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.questions.map((each) => each.status)).toEqual(['cancelled', 'open', 'open', 'open']);
    expect((await api.getCoordinatorThread(ID, {})).entries.filter((each) => each.kind === 'user.answer')).toEqual([]);
  });

  it('提交一次：指向取消题的项忽略，没列出的算跳过，一条 entry，原文逐字；再交 409', async () => {
    const api = server(grouped).api;
    const text = '  保留\r\n 原文  ';
    const response = await api.answerCoordinatorQuestionGroup(ID, 2, {
      answers: [
        { n: 1, option: 'stale' },
        { n: 2, option: 'b', text },
      ],
    });
    expect(response.questions.map((each) => [each.n, each.status, each.answer])).toEqual([
      [1, 'cancelled', null],
      [2, 'answered', { option: 'b', text }],
      [3, 'skipped', null],
    ]);
    expect(response.questions[2]!.answeredBy).not.toBeNull();
    expect(response.entry).toMatchObject({ kind: 'user.answer', to: 'router', links: ['Q2', 'Q3'] });
    expect(response.entry.content).toEqual({
      answers: [
        { n: 2, option: 'b', text },
        { n: 3, skipped: true },
      ],
    });
    const settled = assembleOverview(await api.getCoordinator(ID));
    expect(settled.questions.slice(0, 3)).toEqual(response.questions);
    expect(settled.summary.attention).toEqual([expect.objectContaining({ askedEntry: 3 })]);
    expect(settled.rev).toBeGreaterThan(response.rev);
    await expect(api.answerCoordinatorQuestionGroup(ID, 2, { answers: [] })).rejects.toMatchObject({
      status: 409,
      code: 'question_not_open',
    });
    expect((await api.getCoordinatorThread(ID, {})).entries.filter((each) => each.kind === 'user.answer')).toHaveLength(
      1,
    );
  });

  it('纯空白的文字当没写；空的回答是整组跳过；Router 收走后状态还在', async () => {
    const fake = server(grouped);
    const first = await fake.api.answerCoordinatorQuestionGroup(ID, 2, {
      answers: [{ n: 2, option: 'a', text: ' \n ' }],
    });
    expect(first.questions[1]!.answer).toEqual({ option: 'a' });
    const all = await fake.api.answerCoordinatorQuestionGroup(ID, 3, { answers: [] });
    expect(all.questions.map((each) => each.status)).toEqual(['skipped']);
    expect(all.entry.content).toEqual({ answers: [{ n: 4, skipped: true }] });
    playCoordinator(fake, ID, (demo) => ({ ...demo, work: takeQueued(demo.work, 2, AT) }));
    expect(assembleOverview(await fake.api.getCoordinator(ID)).questions.map((each) => each.status)).toEqual([
      'cancelled',
      'answered',
      'skipped',
      'skipped',
    ]);
  });
});

describe('Worker 会话', () => {
  it('Worker 显示设置与下一次全貌读取一致，归档不能置顶', async () => {
    const api = server((demo) =>
      withWork(demo, {
        workers: [worker('guide', idle(AT), { fullContext: true }), worker('gone', null, { status: 'archived' })],
      }),
    ).api;
    const { worker: saved } = await api.setCoordinatorWorkerDisplay(ID, 'guide', { pinned: true, color: 'green' });
    expect(saved).toMatchObject({
      pinnedAt: expect.any(String),
      color: 'green',
      contextSwitch: { tokens: 400000, cacheTokens: 30000 },
    });
    expect(assembleOverview(await api.getCoordinator(ID)).workers[0]).toEqual(saved);
    await expect(api.setCoordinatorWorkerDisplay(ID, 'gone', { pinned: true })).rejects.toMatchObject({ status: 409 });
    await expect(api.setCoordinatorWorkerDisplay(ID, 'guide', { color: 'red' })).rejects.toMatchObject({ status: 400 });
  });
  const twoWorkers = (demo: WorkDemo): WorkDemo => {
    // Both sessions count their items from 1, as an Issue's session may too.
    const a = itemsOf('as_a');
    const b = itemsOf('as_b');
    return {
      ...withWork(demo, { workers: [worker('a', idle(AT)), worker('b', idle(AT))] }),
      sessions: { as_a: [a.step(AT, 'Bash', 'echo a')], as_b: [b.text(AT, 'b 的话')] },
    };
  };

  it('两条会话同一个数字的 item 各自返回自己的内容；工具详情单条读到', async () => {
    // `details` is the Issue sessions' table: its item 1 is not any Coordinator session's.
    const fake = server(twoWorkers, {
      details: { 1: { input: { command: 'an Issue session' } } },
      sessionDetails: { as_a: { 1: { input: { command: 'echo a' } } } },
    });
    expect(await fake.api.getItem('as_b', 1)).toMatchObject({ kind: 'assistant_text', detail: null });
    expect((await fake.api.listItems('as_a')).items).toMatchObject([{ id: 1, sessionId: 'as_a', kind: 'tool_call' }]);
    expect((await fake.api.listItems('as_b')).items).toMatchObject([
      { id: 1, sessionId: 'as_b', kind: 'assistant_text' },
    ]);
    expect(await fake.api.getItem('as_a', 1)).toMatchObject({ detail: { input: { command: 'echo a' } } });
    await expect(fake.api.getItem('as_a', 2)).rejects.toMatchObject({ status: 404 });
    await expect(fake.api.listItems('as_nobody')).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });
});

describe('Worker 会话的工具详情', () => {
  it('两条会话都有工具步骤且数字相同：各自的详情', async () => {
    const same = (demo: WorkDemo): WorkDemo => ({
      ...withWork(demo, { workers: [worker('a', idle(AT)), worker('b', idle(AT))] }),
      sessions: {
        as_a: [itemsOf('as_a').step(AT, 'Bash', 'echo a')],
        as_b: [itemsOf('as_b').step(AT, 'Bash', 'echo b')],
      },
    });
    const fake = server(same, {
      sessionDetails: {
        as_a: { 1: { input: { command: 'echo a' } } },
        as_b: { 1: { input: { command: 'echo b' } } },
      },
    });
    expect(await fake.api.getItem('as_a', 1)).toMatchObject({ detail: { input: { command: 'echo a' } } });
    expect(await fake.api.getItem('as_b', 1)).toMatchObject({ detail: { input: { command: 'echo b' } } });
  });
});

// apps/server: POST …/messages marks `/recap`, GET …/:id gives the starts (packages/coordinator components/recap.ts).
describe('Recap（API 124）', () => {
  const start = async (api: ReturnType<typeof server>['api']) => assembleOverview(await api.getCoordinator(ID)).recap;

  it('最开头的 /recap 才算，后面是空白或者没有字；写错的、句子中间的、直通给 Worker 的不算', async () => {
    const { api } = server((demo) => withWork(demo, { workers: [worker('a', idle(AT))] }));
    const marked = async (text: string) => {
      const { entry } = await api.sendCoordinatorMessage(ID, text);
      return entry.kind === 'user.message' && entry.content.recap === true;
    };
    for (const text of ['/recap', '/recap 一小时前', '/recap\n只说等我处理的']) expect(await marked(text)).toBe(true);
    for (const text of ['/recapxx', ' /recap', '请 /recap', '@a /recap']) expect(await marked(text)).toBe(false);
  });

  it('默认起点和再往前两条只看手动消息：跳过 /recap、取消了的、会话里直接谈的；之后的条数算全部记录', async () => {
    const cancelled = { held: 'dropped' as const, heldDetail: { kind: 'cancelled' as const, at: AT } };
    const gone = userSays(7, AT, '不要了');
    const { api } = server((demo) =>
      withWork(demo, {
        entries: [
          userSays(1, AT, '一', 1),
          userSays(2, AT, '二', 1),
          userSays(3, AT, '三', 1),
          userSays(4, AT, '四', 1),
          userRecap(5, AT, '/recap', 1),
          userTalks(6, AT, 'a', '私下说', true),
          { ...gone, placement: { ...gone.placement, ...cancelled } },
          routerReply(8, AT, 1, '好'),
        ],
        blocks: [{ n: 1, state: 'done' }],
      }),
    );
    expect(await start(api)).toEqual({
      last: { seq: 4, at: AT, text: '四', after: 4 },
      earlier: [
        { seq: 3, at: AT, text: '三' },
        { seq: 2, at: AT, text: '二' },
      ],
      previous: { seq: 5, at: AT },
    });
  });

  it('什么都没说过：没有起点', async () => {
    expect(await start(server().api)).toEqual({ last: null, earlier: [], previous: null });
  });
});

describe('生命周期和拒绝', () => {
  it('新建 API Router 时预检 API 凭证，Worker 留在订阅上，拒绝时不新建', async () => {
    const { api } = server();
    await expect(api.createCoordinator('p-vibench', 'api')).rejects.toMatchObject({
      status: 409,
      code: 'claude_api_key_missing',
    });
    expect((await api.listCoordinators()).coordinators.map(({ id }) => id)).toEqual([ID]);
    await api.saveClaudeApiCredentials({ apiKey: 'sample-credential-1234' });
    const created = await api.createCoordinator('p-vibench', 'api');
    expect(created.meta.defaults).toStrictEqual({
      router: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null, provider: 'api' },
      default: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
    });
  });

  const stoppedBy =
    (code: string, state = 'stopped') =>
    (demo: WorkDemo) =>
      withWork(demo, {
        router: { ...demo.work.router, state, reason: { code, entry: 1 } },
        entries: [userSays(1, AT, 'x', 1)],
        blocks: [{ n: 1, state: 'processing' }],
      });

  it('Router 重试和重开保留全部会话登记，并为新会话分配新 ID', async () => {
    const previous = { n: 1, id: 'as_previous' };
    const current = { n: 2, id: 'as_current' };
    const { api } = server((demo) => {
      const stopped = stoppedBy('turn_error')(demo);
      return withWork(stopped, {
        router: {
          ...stopped.work.router,
          session: current as typeof stopped.work.router.session,
          sessions: [previous, current],
        },
      });
    });
    const retried = await api.retryCoordinatorRouter(ID);
    expect(retried.router.session).toMatchObject({ n: 3 });
    expect(retried.router.session?.id).not.toBe(current.id);
    const registration = (session: { n: number; id: string } | null) => session && { n: session.n, id: session.id };
    expect(retried.router.sessions).toEqual([previous, current, registration(retried.router.session)]);
    expect((await api.listItems(previous.id)).items).toEqual([]);
    expect((await api.endCoordinator(ID)).router.sessions).toEqual(retried.router.sessions);
    const reopened = await api.reopenCoordinator(ID);
    expect(reopened.router.session).toMatchObject({ n: 4 });
    expect(reopened.router.session?.id).not.toBe(retried.router.session?.id);
    expect(reopened.router.sessions).toEqual([...retried.router.sessions, registration(reopened.router.session)]);
    expect(assembleOverview(await api.getCoordinator(ID)).summary.router).not.toHaveProperty('sessions');
  });

  it('结束后的发话、重试、改名、再结束都是 409 coordinator_ended，读照常', async () => {
    const api = server().api;
    await api.endCoordinator(ID);
    for (const write of [
      () => api.sendCoordinatorMessage(ID, 'x'),
      () => api.retryCoordinatorRouter(ID),
      () => api.renameCoordinator(ID, 'x'),
      () => api.endCoordinator(ID),
    ])
      await expect(write()).rejects.toMatchObject({ status: 409, code: 'coordinator_ended' });
    expect(assembleOverview(await api.getCoordinator(ID)).summary.state).toBe('ended');
    expect((await api.reopenCoordinator(ID)).summary).toMatchObject({ state: 'open', endedAt: null });
    await expect(api.reopenCoordinator(ID)).rejects.toMatchObject({ status: 409, code: 'coordinator_not_ended' });
  });

  it('处理中 End 记为 end，Reopen 接着做；原本停下的和等额度的保留原因', async () => {
    const cut = server(stoppedBy('', 'processing')).api;
    expect((await cut.endCoordinator(ID)).router).toMatchObject({ state: 'stopped', reason: { code: 'end' } });
    expect((await cut.reopenCoordinator(ID)).router).toMatchObject({ state: 'processing', reason: null });

    for (const [code, state] of [
      ['uncertain', 'stopped'],
      ['usage_limit', 'waiting'],
    ] as const) {
      const api = server(stoppedBy(code, state)).api;
      expect((await api.endCoordinator(ID)).router).toMatchObject({ state, reason: { code } });
      expect((await api.reopenCoordinator(ID)).router).toMatchObject({ state, reason: { code } });
    }
  });

  it('等设备时重试被拒；空闲时没有可重试的', async () => {
    await expect(server(stoppedBy('device_offline', 'waiting')).api.retryCoordinatorRouter(ID)).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_retry_refused',
    });
    await expect(server().api.retryCoordinatorRouter(ID)).rejects.toMatchObject({ code: 'coordinator_retry_refused' });
  });

  // As the server's takeAttachments (coordinator-files.ts): the uploads become the Coordinator's files on
  // the entry, in the order given; a wrong list is refused whole and takes nothing.
  it('带附件的话：空白的文字也收，附件按给的顺序在 entry 上；对不上的整条 409，上传还在', async () => {
    const fake = server();
    const upload = (name: string) =>
      fake.api.uploadAttachment(new File(['x'], name, { type: 'image/png' }), { name, width: 4, height: 3 });
    const a = await upload('a.png');
    const b = await upload('b.png');
    await expect(fake.api.sendCoordinatorMessage(ID, '看图', [a.id, 'upl_nobody'])).rejects.toMatchObject({
      status: 409,
      code: 'attachments_invalid',
    });
    await expect(fake.api.sendCoordinatorMessage(ID, '看图', [a.id, a.id])).rejects.toMatchObject({
      code: 'attachments_invalid',
    });
    const sent = await fake.api.sendCoordinatorMessage(ID, ' ', [b.id, a.id]);
    expect(sent.entry).toMatchObject({ content: { text: ' ' } });
    expect(sent.entry.attachments?.map((file) => [file.name, file.mime, file.delivered])).toEqual([
      ['b.png', 'image/png', true],
      ['a.png', 'image/png', true],
    ]);
    expect(fake.api.coordinatorFileUrl(ID, sent.entry.attachments![0]!.fileId)).toMatch(/^blob:/);
    // Taken: the same uploads do not go twice.
    await expect(fake.api.sendCoordinatorMessage(ID, '再来', [a.id])).rejects.toMatchObject({
      code: 'attachments_invalid',
    });
  });

  // As the server's overview (apps/server/test/coordinator-files.test.ts): every submission with who
  // submitted it and its stored file, in the order submitted; the Artifacts a Question names are the server's to find.
  it('Artifact：总览里按交的先后给全部字段，Question 带着它的材料；文字按文件读，没有的是 404', async () => {
    const fake = new FakeServer(artifactsWorld());
    const detail = assembleOverview(await fake.api.getCoordinator(ARTIFACTS_ID));
    expect(detail.artifacts.map((each) => each.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(detail.artifacts[1]).toEqual({
      n: 2,
      title: '搜索接口的 plan',
      worker: 'search-split',
      sessionNumber: 1,
      turn: 1,
      version: 1,
      clearedAt: null,
      files: [],
      turnEndEntry: null,
      forUser: null,
      kind: null,
      follows: null,
      followedBy: [],
      about: null,
      page: null,
      unopened: false,
      entry: 2,
      path: '/Users/me/code/vibench/kb/plan.md',
      name: 'plan.md',
      mime: 'text/markdown',
      size: 2048,
      fileId: 'cfl_a2',
      createdAt: expect.any(String),
    });
    const refs = { sources: ['E:11', 'E:13'], materials: ['A7-1', 'A8-1', 'A9-1'] };
    expect(detail.questions).toMatchObject([refs, refs]);
    const receipt = await fake.api.answerCoordinatorQuestionGroup(ARTIFACTS_ID, 12, { answers: [] });
    expect(receipt.questions).toMatchObject([refs, refs]);
    await expect(fake.api.readCoordinatorFileText(ARTIFACTS_ID, 'cfl_a2', 16)).resolves.toEqual({
      text: '# 搜索接口',
      cut: true,
    });
    await expect(fake.api.readCoordinatorFileText(ARTIFACTS_ID, 'cfl_nobody', 16)).rejects.toMatchObject({
      status: 404,
    });
    // An address is no read: a page's is its text, same-origin; an image's a picture.
    expect(fake.api.coordinatorPageUrl(ARTIFACTS_ID, 'cfl_a7')).toMatch(/^blob:/);
    expect(fake.api.coordinatorFileUrl(ARTIFACTS_ID, 'cfl_a5')).toMatch(/^data:text\/x-diff/);
  });

  // As the server's (apps/server/test/coordinator-unopened.test.ts): the latest version of a file for the user, until
  // the viewer has shown that very version.
  it('没打开过的文件：只有最新版是；打开旧版不算，打开这一版就不是了，再开什么都不变；没有的是 404', async () => {
    const fake = new FakeServer(unopenedWorld());
    const open = (n: number, version: number) => fake.api.markCoordinatorArtifactOpened(UNOPENED_ID, { n, version });
    const unopened = async () => {
      const { artifacts } = assembleOverview(await fake.api.getCoordinator(UNOPENED_ID));
      return artifacts.filter((each) => each.unopened).map(({ n, version }) => `A${n}-${version}`);
    };
    const before = ['A4-1', 'A5-1', 'A6-1', 'A7-2', 'A8-1', 'A3-2', 'A9-1'];
    expect(await unopened()).toEqual(before);
    await expect(open(7, 1)).resolves.toEqual({});
    expect(await unopened()).toEqual(before);
    for (const _ of [1, 2]) {
      await expect(open(7, 2)).resolves.toEqual({});
      expect(await unopened()).toEqual(before.filter((id) => id !== 'A7-2'));
    }
    await expect(open(7, 3)).rejects.toMatchObject({ status: 404 });
    await expect(open(99, 1)).rejects.toMatchObject({ status: 404 });
  });

  it('没打开过的规则和 Coordinator 包的一样：任意几版、有没有要看的、清没清理', async () => {
    const { unopened, latestVersions } = await load('packages/coordinator/src/components/unopened.ts');
    const versions = fc.uniqueArray(
      fc.record({
        n: fc.integer({ min: 1, max: 3 }),
        version: fc.integer({ min: 1, max: 3 }),
        unopened: fc.boolean(),
        forUser: fc.constantFrom(null, '看这一段'),
        kind: fc.constantFrom(null, 'plan', 'result'),
        page: fc.constantFrom(null, { kind: 'plan' }),
        clearedAt: fc.constantFrom(null, '2026-12-25T00:00:00.000Z'),
      }),
      { selector: ({ n, version }) => `${n}-${version}`, maxLength: 9 },
    );
    fc.assert(
      fc.property(versions, (rows) => {
        const latest = latestVersions(rows);
        expect(unopenedNow(rows as never).map((each) => each.unopened)).toEqual(
          rows.map((row) => unopened({ ...row, openedAt: row.unopened ? null : 'then' }, latest.get(row.n))),
        );
      }),
      { seed: 20261225 },
    );
  });

  it('改名裁掉首尾空白，用户的名字优先；纯空白的话和空名字是 400', async () => {
    const fake = server();
    const renamed = await fake.api.renameCoordinator(ID, '  My title  ');
    expect(renamed).toMatchObject({ summary: { title: 'My title' }, meta: { title: 'My title', titleSetBy: 'user' } });
    expect(coordinatorOf(fake, ID).demo.work.title).toBe('My title');
    await expect(fake.api.sendCoordinatorMessage(ID, ' \n')).rejects.toMatchObject({ status: 400 });
    await expect(fake.api.renameCoordinator(ID, '  ')).rejects.toMatchObject({ status: 400 });
  });
});

// Same cases as the Server's coordinator-recovery-api tests (apps/server/test/coordinator-recovery-api.test.ts).
describe('Router 的模式和换会话（10a）', () => {
  const at = { n: 1, id: 'as_router' } as NonNullable<WorkDemo['work']['router']['session']>;

  it('新建时带模式，缺省按文件；PATCH 只能改标题', async () => {
    const { api } = server();
    expect((await api.createCoordinator('p-vibench')).meta.routerMode).toBe('in-project');
    const created = await api.createCoordinator('p-vibench', undefined, { routerMode: 'in-project' });
    expect(created.meta.routerMode).toBe('in-project');
    const id = created.summary.id;
    await expect(api.updateCoordinator(id, {} as never)).rejects.toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    await expect(api.updateCoordinator(id, { title: ' \n ' })).rejects.toMatchObject({
      status: 400,
      code: 'invalid_request',
    });
    expect(assembleOverview(await api.getCoordinator(id)).meta).toMatchObject({
      title: null,
      routerMode: 'in-project',
    });
    const both = await api.updateCoordinator(id, { title: '  New title  ' });
    expect(both.meta).toMatchObject({ title: 'New title', routerMode: 'in-project' });
    expect(both.summary.title).toBe('New title');
  });

  // Same rules as the Server's PATCH and packages/coordinator's setQuotaAlerts.
  it('额度提醒的开关：记一行，关的时候带上还在生效的提醒；没有变化不记，End 之后不收', async () => {
    const alert = {
      event: 'quota_alert' as const,
      agent: 'claude',
      window: 'seven_day',
      left: 4,
      below: 5,
      resetsAt: null,
      instructions: '不再用 Opus',
    };
    const { api } = server((demo) =>
      withWork(demo, { entries: [...demo.work.entries, systemEvent(90, '2026-12-03T07:00:00.000Z', alert)] }),
    );
    const last = async () => (await api.getCoordinatorThread(ID)).entries.at(-1)!;
    const before = await last();
    expect((await api.updateCoordinator(ID, { quotaAlerts: true })).meta.features.quota_alerts).toBe(true);
    expect((await last()).seq).toBe(before.seq);
    expect((await api.updateCoordinator(ID, { quotaAlerts: false })).meta.features.quota_alerts).toBe(false);
    const inForce = [{ agent: 'claude', window: 'seven_day', below: 5, alertSeq: 90 }];
    expect(await last()).toMatchObject({
      to: 'router',
      expects: 'info',
      content: { event: 'quota_alerts_switched', on: false, inForce },
    });
    await api.updateCoordinator(ID, { quotaAlerts: true });
    expect(await last()).toMatchObject({ to: null, expects: null, content: { on: true, inForce: [] } });
    // Told off once, that alert is in force no longer.
    await api.updateCoordinator(ID, { quotaAlerts: false });
    expect(await last()).toMatchObject({ to: null, expects: null, content: { on: false, inForce: [] } });
    await expect(api.updateCoordinator(ID, { quotaAlerts: 'on' } as never)).rejects.toMatchObject({ status: 400 });
    await api.endCoordinator(ID);
    await expect(api.updateCoordinator(ID, { quotaAlerts: true })).rejects.toMatchObject({ status: 409 });
  });

  // Same rules as the Server's PATCH and packages/coordinator's setAutopilot (apps/server/test/coordinator-autopilot.test.ts).
  it('autopilot 档位和时长，End 时关掉', async () => {
    const { api } = server();
    const held = async () => {
      const { meta, summary } = assembleOverview(await api.getCoordinator(ID));
      return { ...meta.autopilot, row: summary.autopilot };
    };
    const { lastSeq } = await api.getCoordinatorThread(ID);
    expect(await held()).toMatchObject({ level: 'off', row: false });
    await api.updateCoordinator(ID, { autopilot: { level: 'high', minutes: 30 } });
    expect(await held()).toMatchObject({ level: 'high', by: 'user', row: true });
    await api.updateCoordinator(ID, { autopilot: { follow: true } });
    expect(await held()).toMatchObject({ level: 'off', row: false });
    await api.updateCoordinator(ID, { autopilot: { level: 'low' } });
    for (const autopilot of [{}, { on: true }, { reviewMinutes: 30 }, { level: 'low', minutes: 10 }, { follow: false }])
      await expect(api.updateCoordinator(ID, { autopilot } as never)).rejects.toMatchObject({ status: 400 });
    // The Thread says each time it goes to another level, and only then.
    const { entries } = await api.getCoordinatorThread(ID);
    const switched = entries.flatMap(({ seq, kind, content }) =>
      seq > (lastSeq ?? 0) && kind === 'system.event' && content.event === 'autopilot_switched' ? [[content.level, content.by]] : [],
    );
    expect(switched).toEqual([
      ['high', 'user'],
      ['off', 'schedule'],
      ['low', 'user'],
    ]);
    await api.endCoordinator(ID);
    expect(await held()).toMatchObject({ level: 'off', row: false });
    await expect(api.updateCoordinator(ID, { autopilot: { level: 'mid' } })).rejects.toMatchObject({ status: 409 });
    await api.reopenCoordinator(ID);
    expect(await held()).toMatchObject({ level: 'off', row: false });
  });

  // Same rules as packages/coordinator's setNoticeMute (its test/notice-mute.test.ts and apps/server's of that name).
  it('静音通知：记下到什么时候和从什么时候起，不记进 Thread；过去的时间、已经结束的不收', async () => {
    // Something waits in it, as on every page that shows the mark.
    const { api } = server((demo) => withWork(demo, { questions: [question(1, 'Which?')] }));
    const held = async () => {
      const [detail, rows, waits] = await Promise.all([
        api.getCoordinator(ID),
        api.listDeckCoordinators(),
        api.getDeckAttention(),
      ]);
      return [
        assembleOverview(detail).summary.noticeMute,
        ...rows.rows.filter(({ id }) => id === ID).map(({ noticeMute }) => noticeMute),
        ...waits.rows.filter(({ coordinatorId }) => coordinatorId === ID).map(({ noticeMute }) => noticeMute),
      ];
    };
    const { lastSeq } = await api.getCoordinatorThread(ID);
    const none = await held();
    expect(none).toEqual([null, null, null]);
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const east = new Date(Date.parse(until) + 8 * 3_600_000).toISOString().replace('Z', '+08:00');
    const { noticeMute } = (await api.updateCoordinator(ID, { noticeMute: { until: east } })).summary;
    expect(noticeMute).toEqual({ until, since: expect.any(String) });
    expect(await held()).toEqual(none.map(() => noticeMute));
    const past = { until: new Date(Date.now() - 1000).toISOString() };
    const zoneless = { until: until.slice(0, -1) };
    for (const wrong of [past, zoneless, {}, { until: 'tomorrow' }, { until: 5 }, { until: null, since: until }, true])
      await expect(api.updateCoordinator(ID, { title: '别的', noticeMute: wrong } as never)).rejects.toMatchObject({
        status: 400,
      });
    expect(await held()).toEqual(none.map(() => noticeMute));
    expect((await api.updateCoordinator(ID, { noticeMute: { until: null } })).summary.noticeMute?.until).toBeNull();
    expect((await api.updateCoordinator(ID, { noticeMute: null })).summary.noticeMute).toBeNull();
    expect((await api.getCoordinatorThread(ID)).lastSeq).toBe(lastSeq);
    await api.endCoordinator(ID);
    await expect(api.updateCoordinator(ID, { noticeMute: null })).rejects.toMatchObject({ status: 409 });
  });

  it('自己的 Guidelines：整个列表换，旧列表对不上不收，和 Server 一样记一条', async () => {
    const { api } = server();
    const last = async () => (await api.getCoordinatorThread(ID)).entries.at(-1)!;
    const added = await api.setCoordinatorGuidelines(ID, { lines: ['甲', '乙'], was: [] });
    expect(added.meta.ownGuidelines).toEqual(['甲', '乙']);
    await api.setCoordinatorGuidelines(ID, { lines: ['甲', '乙乙'], was: ['甲', '乙'] });
    const entry = await last();
    expect(entry).toMatchObject({
      ...{ kind: 'system.event', from: 'system', to: 'router', expects: 'info' },
      content: {
        ...{ event: 'guidelines_changed', by: 'user', lines: ['甲', '乙乙'] },
        changes: [{ kind: 'changed', n: 2, text: '乙乙', from: '乙' }],
      },
    });
    // The same list writes nothing.
    await api.setCoordinatorGuidelines(ID, { lines: ['甲', '乙乙'], was: ['甲', '乙乙'] });
    expect((await last()).seq).toBe(entry.seq);
    await expect(api.setCoordinatorGuidelines(ID, { lines: [], was: ['甲'] })).rejects.toMatchObject({
      status: 409,
      code: 'guidelines_changed',
    });
    for (const lines of [[' '], Array.from({ length: 21 }, () => '条'), ['字'.repeat(4_001)]])
      await expect(api.setCoordinatorGuidelines(ID, { lines, was: ['甲', '乙乙'] })).rejects.toMatchObject({
        status: 400,
        code: 'invalid_request',
      });
    await api.endCoordinator(ID);
    await expect(api.setCoordinatorGuidelines(ID, { lines: [], was: ['甲', '乙乙'] })).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_ended',
    });
  });

  it('换模型和跟随配置文件各留一条记录', async () => {
    const api = server().api;
    const model = { agent: 'claude', model: 'claude-sonnet-5-5', effort: 'high' } as const;
    expect(await api.switchCoordinatorRouterModel(ID, { model })).toMatchObject({ switched: 'none' });
    expect((await api.getCoordinatorThread(ID)).entries.at(-1)).toMatchObject({
      to: null,
      expects: null,
      content: { model },
    });
    await api.switchCoordinatorRouterModel(ID, { followFile: true });
    expect((await api.getCoordinatorThread(ID)).entries.at(-1)).toMatchObject({
      to: null,
      expects: null,
      content: { followsFile: true },
    });
  });

  // Same inputs and observations as apps/server/test/coordinator-session-facts.test.ts.
  it('当前会话的阈值随详情返回，旧值冲突不覆盖，恢复可跨窗口', async () => {
    const session = {
      ...at,
      contextUsage: { usedTokens: 48731, windowTokens: 128000, percent: 38, at: '2026-12-20T00:00:00.000Z' },
      contextSwitch: { tokens: 90500, defaultTokens: 90500, overrideTokens: null, measured: true },
    };
    const { api } = server((demo) =>
      withWork(oneTurn(demo), { router: { ...demo.work.router, state: 'idle', session, sessions: [session] } }),
    );
    const input = { sessionId: at.id, expectedOverrideTokens: null, tokens: 120000, windowTokens: 128000 };
    const save = (patch: Partial<typeof input> = {}) => api.setCoordinatorRouterThreshold(ID, { ...input, ...patch });
    const before = assembleOverview(await api.getCoordinator(ID));
    await expect(save({ sessionId: '' })).rejects.toMatchObject({ status: 400 });
    await expect(save({ windowTokens: -1 })).rejects.toMatchObject({ status: 400 });
    await expect(save({ tokens: 128000 })).rejects.toMatchObject({ status: 400 });
    await expect(save({ windowTokens: 129000 })).rejects.toMatchObject({ code: 'router_threshold_changed' });
    const result = await save();
    expect(result).not.toHaveProperty('switched');
    expect(result.router.session?.contextSwitch).toEqual({
      ...session.contextSwitch,
      tokens: 120000,
      overrideTokens: 120000,
    });
    await expect(save()).rejects.toMatchObject({ code: 'router_threshold_changed' });
    expect(assembleOverview(await api.getCoordinator(ID))).toMatchObject({
      lastSeq: before.lastSeq,
      router: result.router,
    });
    const reset = await api.setCoordinatorRouterThreshold(ID, {
      ...input,
      tokens: null,
      expectedOverrideTokens: 120000,
      windowTokens: null,
    });
    expect(reset.router.session?.contextSwitch).toEqual(session.contextSwitch);
  });

  it('Router 换会话：还没开始是 none，停着是 now，别的记下是 next', async () => {
    const fresh = server().api;
    expect(await fresh.switchCoordinatorRouter(ID)).toMatchObject({
      switched: 'none',
      router: { switchRequested: false },
    });

    const going = server((demo) =>
      withWork(oneTurn(demo), { router: { ...demo.work.router, state: 'idle', session: at, sessions: [at] } }),
    ).api;
    const requests = async (api: typeof going) =>
      (await api.getCoordinatorThread(ID)).entries.filter(
        (entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === 'switch_requested',
      );
    const before = (await going.getCoordinatorThread(ID)).entries.length;
    const next = await going.switchCoordinatorRouter(ID);
    expect(next).toMatchObject({ switched: 'next', router: { switchRequested: true, session: { id: 'as_router' } } });
    expect(assembleOverview(await going.getCoordinator(ID)).router.switchRequested).toBe(true);
    // The real side: packages/coordinator/test/router-switch.test.ts (one switch_requested, for the user only, first time only).
    const thread = (await going.getCoordinatorThread(ID)).entries;
    expect(thread).toHaveLength(before + 1);
    expect(thread.at(-1)).toMatchObject({
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: null,
      links: [],
      content: { event: 'switch_requested', who: 'router' },
    });
    await going.switchCoordinatorRouter(ID);
    expect(await requests(going)).toHaveLength(1);
    expect(await requests(fresh)).toEqual([]);

    const halted = server((demo) =>
      withWork(demo, {
        router: {
          ...demo.work.router,
          state: 'stopped',
          reason: { code: 'turn_error', entry: 1, final: true },
          session: at,
          sessions: [at],
        },
        entries: [userSays(1, AT, 'x', 1)],
        blocks: [{ n: 1, state: 'processing' }],
      }),
    ).api;
    const now = await halted.switchCoordinatorRouter(ID);
    expect(now).toMatchObject({
      switched: 'now',
      router: { state: 'processing', switchRequested: false, session: { n: 2 } },
    });
    expect(await requests(halted)).toEqual([]);
  });

  describe('换出来的 Router 会话用哪种模式、Thread 里有没有换会话的记录', () => {
    const haltedServer = () =>
      server((demo) =>
        withWork(demo, {
          router: {
            ...demo.work.router,
            state: 'stopped',
            reason: { code: 'turn_error', entry: 1, final: true },
            session: at,
            sessions: [at],
          },
          entries: [userSays(1, AT, 'x', 1)],
          blocks: [{ n: 1, state: 'processing' }],
        }),
      );
    const halted = () => haltedServer().api;
    const switches = async (api: ReturnType<typeof halted>) =>
      (await api.getCoordinatorThread(ID)).entries
        .filter(
          (entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === 'session_switched',
        )
        .map((entry) => entry.content);

    it('建于配置文件之前，普通重试换新会话沿用原模式', async () => {
      const fake = haltedServer();
      const record = coordinatorOf(fake, ID);
      record.routerMode = 'in-project';
      record.routerSessionModes = { 1: 'isolated' };
      expect((await fake.api.retryCoordinatorRouter(ID)).router.session).toMatchObject({ n: 2, mode: 'isolated' });
    });

    it('重新读取后普通重试换新会话采用新模式，不记手动换会话', async () => {
      const api = halted();
      await api.reloadCoordinatorPreference(ID);
      const retried = await api.retryCoordinatorRouter(ID);
      expect(retried.router.session).toMatchObject({ n: 2, mode: 'in-project' });
      expect(assembleOverview(await api.getCoordinator(ID)).meta.routerMode).toBe('in-project');
      expect(await switches(api)).toEqual([]);
    });

    it('停着时当场换会话：新会话按现在的设置，Thread 记一条 requested 的换会话', async () => {
      const api = halted();
      await api.reloadCoordinatorPreference(ID);
      const now = await api.switchCoordinatorRouter(ID);
      expect(now.router.session).toMatchObject({ n: 2, mode: 'in-project' });
      expect(await switches(api)).toEqual([
        { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
      ]);
    });

    it('当场换会话但新会话开不出来：switched 仍是 now，要求留着，Router 停在 start_failed，不记换会话', async () => {
      const fake = server((demo) =>
        withWork(demo, {
          router: {
            ...demo.work.router,
            state: 'stopped',
            reason: { code: 'turn_error', entry: 1, final: true },
            session: at,
            sessions: [at],
          },
          entries: [userSays(1, AT, 'x', 1)],
          blocks: [{ n: 1, state: 'processing' }],
        }),
      );
      coordinatorOf(fake, ID).routerStartFails = '隔离目录给不出来';
      const now = await fake.api.switchCoordinatorRouter(ID);
      expect(now).toMatchObject({
        switched: 'now',
        router: {
          state: 'stopped',
          switchRequested: true,
          autoRetries: 0,
          reason: { code: 'start_failed', error: '隔离目录给不出来' },
          session: { n: 1 },
        },
      });
      expect(await switches(fake.api)).toEqual([]);
      const stops = (await fake.api.getCoordinatorThread(ID)).entries.filter(
        (entry) => entry.kind === 'system.event' && (entry.content as { event: string }).event === 'router_stopped',
      );
      expect(stops.map((entry) => entry.content)).toEqual([
        { event: 'router_stopped', reason: { code: 'start_failed', error: '隔离目录给不出来' }, batch: 1 },
      ]);
      expect(now.router.reason?.entry).toBe(stops[0]!.seq);
    });

    it('当前会话已收掉（final 时 retire）、登记还在：换会话和普通重试都接着最后的序号，采用新模式', async () => {
      const retired = (demo: WorkDemo) =>
        withWork(demo, {
          router: {
            ...demo.work.router,
            state: 'stopped',
            reason: { code: 'turn_error', entry: 1, final: true },
            session: null,
            sessions: [at],
          },
          entries: [userSays(1, AT, 'x', 1)],
          blocks: [{ n: 1, state: 'processing' }],
        });
      const switching = server(retired).api;
      await switching.reloadCoordinatorPreference(ID);
      expect((await switching.switchCoordinatorRouter(ID)).router.session).toMatchObject({ n: 2, mode: 'in-project' });
      expect(await switches(switching)).toEqual([
        { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
      ]);

      const retrying = server(retired).api;
      await retrying.reloadCoordinatorPreference(ID);
      expect((await retrying.retryCoordinatorRouter(ID)).router.session).toMatchObject({ n: 2, mode: 'in-project' });
      expect(await switches(retrying)).toEqual([]);
    });

    it('先记下要换、还没换成时停下了，再普通重试：这次就是那次换，按现在的设置，记 requested，要求清掉', async () => {
      const api = server((demo) =>
        withWork(demo, {
          router: {
            ...demo.work.router,
            state: 'stopped',
            reason: { code: 'turn_error', entry: 1, final: true },
            switchRequested: true,
            session: at,
            sessions: [at],
          },
          entries: [userSays(1, AT, 'x', 1)],
          blocks: [{ n: 1, state: 'processing' }],
        }),
      ).api;
      await api.reloadCoordinatorPreference(ID);
      const retried = await api.retryCoordinatorRouter(ID);
      expect(retried.router).toMatchObject({ switchRequested: false, session: { n: 2, mode: 'in-project' } });
      expect(await switches(api)).toEqual([
        { event: 'session_switched', who: 'router', reason: 'requested', from: 1, to: 2 },
      ]);
    });
  });

  // The real side: packages/coordinator workers/sessions.ts nextInputSwitch (the Server passes it through as it is);
  // its rules are tested in packages/coordinator/test/worker-switch.test.ts.
  it('Worker 的换会话预测照给的原样转出：已要求、空着而没有预测的只算登记；假 Server 自己换时按核心的规则算', async () => {
    const workers = [
      worker('held', idle(AT), { role: 'advisor', fullContext: true, switchRequested: true, nextInputSwitch: null }),
      worker('free', idle(AT), { role: 'advisor', fullContext: true }),
      worker('busy', working(AT), { role: 'advisor', fullContext: true }),
      worker('gone', idle(AT), { role: 'advisor', fullContext: true, nextInputSwitch: 'dead' }),
      worker('full', idle(AT), { role: 'advisor', fullContext: true, nextInputSwitch: 'tokens' }),
    ];
    const { api } = server((demo) => withWork(demo, { workers }));
    const predicted = async () =>
      Object.fromEntries(
        assembleOverview(await api.getCoordinator(ID)).workerStates.map(({ name, nextInputSwitch }) => [
          name,
          nextInputSwitch,
        ]),
      );
    expect(await predicted()).toEqual({ held: null, free: null, busy: null, gone: 'dead', full: 'tokens' });
    for (const name of ['free', 'busy', 'gone', 'full']) await api.switchCoordinatorWorker(ID, name);
    expect(await predicted()).toEqual({ held: null, free: 'requested', busy: null, gone: 'dead', full: 'requested' });
  });

  it('Worker 换会话：只有 active 的 advisor；不存在 404 说 Worker，别的 409；结束的 coordinator_ended', async () => {
    const workers = [
      worker('helper', idle(AT), { role: 'advisor', fullContext: true }),
      worker('builder', idle(AT), { role: 'execute' }),
      worker('archived', idle(AT), { role: 'advisor', fullContext: true, status: 'archived' }),
      worker('stuck', idle(AT), { role: 'advisor', fullContext: true, failing: true, failStreak: 3 }),
    ];
    const { api } = server((demo) => withWork(demo, { workers }));
    expect(await api.switchCoordinatorWorker(ID, 'helper')).toEqual({ rev: expect.any(Number) });
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.workers.find(({ name }) => name === 'helper')).toMatchObject({ switchRequested: true });
    expect(detail.workerStates.find(({ name }) => name === 'helper')).toMatchObject({ nextInputSwitch: 'requested' });
    // At the failure cap: the request is taken, the next input is refused (worker_failing), so no switch is predicted.
    expect(await api.switchCoordinatorWorker(ID, 'stuck')).toEqual({ rev: expect.any(Number) });
    const stuck = assembleOverview(await api.getCoordinator(ID));
    expect(stuck.workers.find(({ name }) => name === 'stuck')).toMatchObject({ switchRequested: true });
    expect(stuck.workerStates.find(({ name }) => name === 'stuck')).toMatchObject({
      failing: true,
      nextInputSwitch: null,
    });
    await expect(api.switchCoordinatorWorker(ID, 'missing')).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
      message: 'Worker不存在',
    });
    for (const name of ['builder', 'archived'])
      await expect(api.switchCoordinatorWorker(ID, name)).rejects.toMatchObject({
        status: 409,
        code: 'coordinator_switch_refused',
      });
    await api.endCoordinator(ID);
    for (const write of [
      () => api.switchCoordinatorWorker(ID, 'helper'),
      () => api.switchCoordinatorRouter(ID),
      () => api.reloadCoordinatorPreference(ID),
    ])
      await expect(write()).rejects.toMatchObject({ status: 409, code: 'coordinator_ended' });
  });
});

// The Server's samples: apps/server/test/coordinator-worker-actions.test.ts (API 98).
describe('顺便问（/btw）', () => {
  const text = '/btw 端口是多少？';
  const overview = async (api: FakeServer['api']) => assembleOverview(await api.getCoordinator(ID));

  it('新开一个只读 Worker 去答，Router 不动；答完一条带着问题的编号，不算排着的消息', async () => {
    const fake = server(oneTurn);
    const before = (await overview(fake.api)).router;
    const model = { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' } as const;
    const { entry } = await fake.api.sendCoordinatorMessage(ID, text, [], { model, sendId: 'one' });
    expect(entry).toMatchObject({ kind: 'user.message', to: 'btw', expects: null, content: { text, btw: true } });
    const asked = await overview(fake.api);
    expect(asked.router).toEqual(before);
    expect(asked.workers).toMatchObject([{ name: 'btw', role: 'btw', status: 'active', readOnly: true, ...model }]);
    expect(asked.summary).toMatchObject({ activeWorkerCount: 0, workingWorkerCount: 0 });
    playCoordinator(fake, ID, (demo) => demoBtwAnswer(demo, 'btw', '4630'));
    const { entries } = await fake.api.getCoordinatorThread(ID);
    expect(entries.at(-1)).toMatchObject({
      kind: 'worker.turn_end',
      from: 'btw',
      to: 'router',
      expects: 'info',
      content: { reply: '4630', btw: { asked: [`E:${entry.seq}`] } },
    });
    expect((await overview(fake.api)).router.pending.count).toBe(0);
  });

  it('同时问的各开一个；空的、指名的和别的话带模型的退回；不能接管，在 Thread 里 @ 它不算对它说', async () => {
    const { api } = server(oneTurn);
    expect((await api.sendCoordinatorMessage(ID, text)).entry.to).toBe('btw');
    expect((await api.sendCoordinatorMessage(ID, text.replace('btw', 'BTW'))).entry.to).toBe('btw-2');
    const invalid = { status: 400, code: 'invalid_message' };
    await expect(api.sendCoordinatorMessage(ID, '/btw  \n')).rejects.toMatchObject(invalid);
    await expect(api.sendCoordinatorMessage(ID, text, [], { to: 'btw' })).rejects.toMatchObject(invalid);
    const model = { agent: 'claude', model: 'claude-sonnet-5-6', effort: null } as const;
    await expect(api.sendCoordinatorMessage(ID, '做一件事', [], { model })).rejects.toMatchObject(invalid);
    const kept = { status: 409, code: 'coordinator_retry_refused' };
    await expect(api.takeOverCoordinatorWorker(ID, 'btw')).rejects.toMatchObject(kept);
    expect((await api.sendCoordinatorMessage(ID, '@btw 接着说')).entry.to).toBe('router');
  });

  it('接着问：归档的不用确认就启用，不记启用；再答一条只带后面的问题', async () => {
    const fake = server(oneTurn);
    await fake.api.sendCoordinatorMessage(ID, text);
    playCoordinator(fake, ID, (demo) => demoBtwArchived(demoBtwAnswer(demo, 'btw', '4630'), 'btw'));
    const further = await fake.api.sendCoordinatorMessage(ID, '哪天改的？', [], {
      to: 'btw',
      via: 'session',
      takenOver: false,
    });
    expect(further.entry).toMatchObject({ to: 'btw', expects: null, content: { text: '哪天改的？', btw: true, via: 'session' } });
    expect((await overview(fake.api)).workers).toMatchObject([{ name: 'btw', status: 'active' }]);
    playCoordinator(fake, ID, (demo) => demoBtwAnswer(demo, 'btw', '昨天'));
    const { entries } = await fake.api.getCoordinatorThread(ID);
    expect(entries.at(-1)).toMatchObject({ content: { btw: { asked: [`E:${further.entry.seq}`] } } });
    expect(entries.some((entry) => entry.kind === 'system.event')).toBe(false);
  });

  it('打断、归档和结束：没答的不给 Router，结束和归档记 ended', async () => {
    const fake = server(oneTurn);
    for (let n = 0; n < 3; n++) await fake.api.sendCoordinatorMessage(ID, text);
    await fake.api.interruptCoordinatorWorker(ID, 'btw');
    await fake.api.archiveCoordinatorWorker(ID, 'btw-2');
    await fake.api.endCoordinator(ID);
    const { entries } = await fake.api.getCoordinatorThread(ID);
    const left = entries.filter(isAside);
    expect(left).toMatchObject([
      { kind: 'worker.turn_end', from: 'btw', to: null, expects: null, content: { outcome: 'interrupted' } },
      { kind: 'system.event', to: null, content: { event: 'btw_failed', worker: 'btw-2', reason: 'ended' } },
      { kind: 'system.event', to: null, content: { event: 'btw_failed', worker: 'btw-3', reason: 'ended' } },
    ]);
    expect((await overview(fake.api)).workers.every(({ status }) => status === 'archived')).toBe(true);
  });
});

// Same cases as the Server's coordinator-recovery-api tests.
describe('直通、直接谈、交回和打断（API 98）', () => {
  const talkWorld =
    (fields: Parameters<typeof worker>[2] = {}) =>
    (demo: WorkDemo) =>
      withWork(demo, {
        workers: [worker('builder', working(AT), { interruptible: true, ...fields })],
        questions: [question(1, 'Which?', { forWorker: 'builder', askedEntry: 2, createdAt: AT })],
        entries: [userSays(1, AT, 'go', 1), routerCall(2, AT, 1, 'ask_user', {}, ['Q1'])],
        blocks: [{ n: 1, state: 'done' }],
      });
  const sessionItems = (api: FakeServer['api']) => api.listCoordinatorWorkerItems(ID, 'builder', 1, {});

  it('手动归档后保留问题和颜色、清置顶，只有一次叫醒 Coordinator 的记录', async () => {
    const { api } = server(talkWorld({ pinnedAt: AT, color: 'blue' }));
    const archived = await api.archiveCoordinatorWorker(ID, 'builder');
    expect(archived.entry).toMatchObject({
      kind: 'system.event',
      to: 'router',
      expects: 'act',
      links: ['builder', 'Q1'],
      content: { event: 'worker_archived', worker: 'builder' },
    });
    expect(assembleOverview(await api.getCoordinator(ID)).workers[0]).toMatchObject({
      status: 'archived',
      currentSession: null,
      pinnedAt: null,
      color: 'blue',
    });
    await expect(api.archiveCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_archived',
    });
  });

  it('在会话里说：entry 带 via 和 opens、对谁都不要回应；会话里多一条没有 origin 的输入；替它问的取消、记一条', async () => {
    const { api } = server(talkWorld());
    const text = '  @unknown Use A.\n';
    const { currentSession } = assembleOverview(await api.getCoordinator(ID)).workers[0]!;
    await api.takeOverCoordinatorWorker(ID, 'builder');
    const spoken = await api.sendCoordinatorMessage(ID, text, [], { to: 'builder', via: 'session', takenOver: true });
    expect(spoken).toMatchObject({
      rev: expect.any(Number),
      entry: {
        kind: 'user.message',
        from: 'user',
        to: 'builder',
        expects: null,
        content: { text, via: 'session' },
      },
    });
    // The Worker session the words went into, by its number and id (API 99).
    expect(spoken.entry.inputSession).toEqual(currentSession);
    const input = (await sessionItems(api)).items.findLast((item) => item.kind === 'user_message');
    expect(input).toMatchObject({ text });
    expect(input).not.toHaveProperty('origin');
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.questions).toMatchObject([{ status: 'cancelled', cancelledBy: 'system' }]);
    expect(detail.workerStates).toMatchObject([
      { name: 'builder', takeover: { since: expect.any(String), talked: true }, interruptible: true },
    ]);
    const entries = (await api.getCoordinatorThread(ID)).entries;
    expect(entries).toContainEqual(
      expect.objectContaining({
        kind: 'system.event',
        expects: 'info',
        content: { event: 'questions_cancelled', worker: 'builder', questions: ['Q1'] },
      }),
    );
    // Said again in the same talk: no opens.
    const again = await api.sendCoordinatorMessage(ID, 'more', [], { to: 'builder', via: 'session', takenOver: true });
    expect(again.entry.content).toEqual({ text: 'more', via: 'session' });
  });

  it('直接谈的 Worker 空下来是 waiting_user 的 conversation；接管期间有问题仍等用户', async () => {
    const saidAt = '2026-12-03T07:02:00.000Z';
    const idleTalk = (demo: WorkDemo) =>
      withWork(demo, {
        workers: [worker('builder', idle(AT), { takeover: { since: AT, talked: true } })],
        entries: [userTalks(1, saidAt, 'builder', 'Continue')],
      });
    expect(assembleOverview(await server(idleTalk).api.getCoordinator(ID)).workerStates).toMatchObject([
      {
        takeover: { since: AT, talked: true },
        interruptible: false,
        state: { state: 'waiting_user', waitingFor: 'conversation', reason: null, since: saidAt },
      },
    ]);
    const asked = (demo: WorkDemo) =>
      withWork(idleTalk(demo), {
        questions: [question(1, 'Which?', { forWorker: 'builder', askedEntry: 2, createdAt: AT })],
      });
    expect(assembleOverview(await server(asked).api.getCoordinator(ID)).workerStates).toMatchObject([
      { state: { state: 'waiting_user', waitingFor: 'conversation' } },
    ]);
  });

  it('@名字：发给那个 Worker、给 Router 参考；不带 via，替它问的不取消', async () => {
    const { api } = server(talkWorld());
    const mention = '@builder Continue with A.\n';
    const said = await api.sendCoordinatorMessage(ID, mention);
    expect(said.entry).toMatchObject({ to: 'builder', expects: 'info', content: { text: mention } });
    expect(said.entry.content).not.toHaveProperty('via');
    expect(said.entry.inputSession).toEqual(assembleOverview(await api.getCoordinator(ID)).workers[0]!.currentSession);
    expect((await api.sendCoordinatorMessage(ID, 'to the Router')).entry.inputSession).toBeNull();
    const detail = assembleOverview(await api.getCoordinator(ID));
    expect(detail.questions).toMatchObject([{ status: 'open' }]);
    expect(detail.workerStates).toMatchObject([{ takeover: null }]);
    // Not a Worker's name, or punctuation right after it: the Router's.
    expect((await api.sendCoordinatorMessage(ID, '@nobody hi')).entry.to).toBe('router');
    expect((await api.sendCoordinatorMessage(ID, '@builder：hi')).entry.to).toBe('router');
  });

  it('交回：只在直接谈时；记 handed_back、会话里多一条交回的输入；再交回 409', async () => {
    const { api } = server(talkWorld());
    await expect(api.handBackCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_nothing_to_hand_back',
    });
    await api.takeOverCoordinatorWorker(ID, 'builder');
    await api.sendCoordinatorMessage(ID, 'talk', [], { to: 'builder', via: 'session', takenOver: true });
    const handed = await api.handBackCoordinatorWorker(ID, 'builder');
    expect(handed).toMatchObject({
      rev: expect.any(Number),
      entry: { kind: 'system.event', expects: 'info', content: { event: 'handed_back', worker: 'builder' } },
    });
    const items = (await sessionItems(api)).items;
    expect(items.findLast((item) => item.kind === 'user_message')).toMatchObject({ origin: 'coordinator_handback' });
    expect(assembleOverview(await api.getCoordinator(ID)).workerStates).toMatchObject([{ takeover: null }]);
    await expect(api.handBackCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_nothing_to_hand_back',
    });
  });

  it('打断：在工作时记 interrupt_requested，那个回合以被打断结束；不在工作 409', async () => {
    const { api } = server(talkWorld());
    const interrupted = await api.interruptCoordinatorWorker(ID, 'builder');
    expect(interrupted).toMatchObject({
      entry: { kind: 'system.event', expects: 'info', content: { event: 'interrupt_requested', worker: 'builder' } },
    });
    expect((await sessionItems(api)).items.at(-1)).toMatchObject({ kind: 'turn_end', outcome: 'interrupted' });
    expect(assembleOverview(await api.getCoordinator(ID)).workerStates).toMatchObject([{ interruptible: false }]);
    await expect(api.interruptCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_not_working',
    });
  });

  it('拒绝：缺 to 的 via 和 reactivate 400、没有这个 Worker 404、无效附件 409；什么都没记', async () => {
    const { api } = server(talkWorld());
    const before = (await api.getCoordinatorThread(ID)).entries;
    for (const target of [{ via: 'session' as const }, { reactivate: false }])
      await expect(api.sendCoordinatorMessage(ID, 'Hi', [], target)).rejects.toMatchObject({
        status: 400,
        code: 'invalid_request',
      });
    await expect(api.sendCoordinatorMessage(ID, 'Hi', [], { to: 'missing' })).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    for (const name of ['missing'])
      for (const action of [api.interruptCoordinatorWorker, api.handBackCoordinatorWorker])
        await expect(action(ID, name)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    // As the server: the uploads are checked first (attachments_invalid), the receiver after; a refusal keeps them.
    const { id: upload } = await api.uploadAttachment(new File(['x'], 'a.png', { type: 'image/png' }), {
      name: 'a.png',
      width: 4,
      height: 3,
    });
    for (const target of [{ to: 'builder' }, {}]) {
      await expect(api.sendCoordinatorMessage(ID, '@builder Hi', ['upl_x'], target)).rejects.toMatchObject({
        status: 409,
        code: 'attachments_invalid',
      });
    }
    expect((await api.getCoordinatorThread(ID)).entries).toEqual(before);
    const mention = '@builder Hi ![[a.png]]\n';
    const { entry } = await api.sendCoordinatorMessage(ID, mention, [upload]);
    const fileId = entry.attachments?.[0]?.fileId;
    expect(entry).toMatchObject({
      to: 'builder',
      content: { text: mention, attachments: [expect.stringMatching(/^cfl_/)] },
      attachments: [{ fileId, name: 'a.png', delivered: true }],
    });
    const image = (await sessionItems(api)).items.findLast((item) => item.kind === 'user_message');
    expect(image).toMatchObject({
      text: `@builder Hi [Image: /Users/me/.vibench/attachments/${ID}/${fileId}/a.png]\n`,
    });
  });

  it('取消还没送出的话：写成 cancelled，再取消一次不变，不算排着；晚了 409，没有这条 404，别的原因没送出 409', async () => {
    const fake = server(talkWorld());
    const { api } = fake;
    const { entry: said } = await api.sendCoordinatorMessage(ID, '不要了');
    const { entry: kept } = await api.sendCoordinatorMessage(ID, '这句要');
    const pending = async () => assembleOverview(await api.getCoordinator(ID)).router.pending.count;
    const before = await pending();
    const gone = await api.cancelCoordinatorMessage(ID, said.seq);
    expect(gone.entry).toMatchObject({
      seq: said.seq,
      content: { text: '不要了' },
      placement: { inBatch: null, held: 'dropped', heldDetail: { kind: 'cancelled', at: expect.any(String) } },
    });
    expect((await api.cancelCoordinatorMessage(ID, said.seq)).entry).toEqual(gone.entry);
    expect(await pending()).toBe(before - 1);

    playCoordinator(fake, ID, (demo) => ({ ...demo, work: takeQueued(demo.work, 1, AT) }));
    const page = await api.getCoordinatorThread(ID);
    expect(page.entries.find(({ seq }) => seq === said.seq)?.placement.inBatch).toBeNull();
    const refuse = (seq: number, status: number, code: string) =>
      expect(api.cancelCoordinatorMessage(ID, seq)).rejects.toMatchObject({ status, code });
    await refuse(kept.seq, 409, 'coordinator_message_already_sent');
    await refuse(9_999, 404, 'entry_not_found');
    // Straight into the Worker's session: too late at once.
    const { entry: direct } = await api.sendCoordinatorMessage(ID, '@builder 看看');
    await refuse(direct.seq, 409, 'coordinator_message_already_sent');
    for (const held of ['attachments', 'worker', 'dropped'] as const) {
      const seq = Math.max(...(await api.getCoordinatorThread(ID)).entries.map((entry) => entry.seq)) + 1;
      const waiting = userTalks(seq, AT, 'builder', 'secret');
      waiting.placement.held = held;
      playCoordinator(fake, ID, (demo) => withWork(demo, { entries: [...demo.work.entries, waiting] }));
      if (held === 'dropped') await refuse(seq, 409, 'coordinator_message_not_sent');
      else expect((await api.cancelCoordinatorMessage(ID, seq)).entry.placement.heldDetail?.kind).toBe('cancelled');
    }
    await api.endCoordinator(ID);
    await refuse(said.seq, 409, 'coordinator_ended');
  });

  it('连着失败到线的 Worker：用户对它说话（会话里或 @名字）或交回，计数清零、不再说到线（sendToWorker 的 human）', async () => {
    const failing = { failStreak: 3, failing: true } as const;
    for (const send of [
      (api: FakeServer['api']) =>
        api.sendCoordinatorMessage(ID, 'again', [], { to: 'builder', via: 'session', takenOver: false }),
      (api: FakeServer['api']) => api.sendCoordinatorMessage(ID, '@builder again'),
    ]) {
      const { api } = server(talkWorld(failing));
      await send(api);
      expect(assembleOverview(await api.getCoordinator(ID)).workerStates).toMatchObject([
        { failStreak: 0, failing: false },
      ]);
    }
    const { api } = server(talkWorld({ ...failing, takeover: { since: AT, talked: true } }));
    await api.handBackCoordinatorWorker(ID, 'builder');
    expect(assembleOverview(await api.getCoordinator(ID)).workerStates).toMatchObject([
      { failStreak: 0, failing: false },
    ]);
  });

  it('归档的 Worker：不带 reactivate 409，@名字也一样；明确带了就回到 active、记 worker_reactivated；打断和交回 409', async () => {
    const { api } = server(talkWorld({ status: 'archived', interruptible: false }));
    expect(assembleOverview(await api.getCoordinator(ID)).workerStates).toMatchObject([
      { takeover: null, interruptible: false },
    ]);
    const before = (await api.getCoordinatorThread(ID)).entries;
    await expect(api.sendCoordinatorMessage(ID, 'Hi', [], { to: 'builder' })).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_archived',
    });
    await expect(api.sendCoordinatorMessage(ID, '@builder Hi')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_archived',
    });
    await expect(api.interruptCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_not_working',
    });
    await expect(api.handBackCoordinatorWorker(ID, 'builder')).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_nothing_to_hand_back',
    });
    expect((await api.getCoordinatorThread(ID)).entries).toEqual(before);
    const file = await api.uploadAttachment(new File(['x'], 'notes.txt'), {
      name: 'notes.txt',
      width: null,
      height: null,
    });
    await expect(api.sendCoordinatorMessage(ID, '@builder Hi', [file.id])).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_worker_archived',
    });
    const back = await api.sendCoordinatorMessage(ID, ' ', [file.id], {
      to: 'builder',
      via: 'session',
      takenOver: false,
      reactivate: true,
    });
    expect(back.entry).toMatchObject({
      to: 'builder',
      content: { text: ' ', via: 'session' },
      attachments: [{ name: 'notes.txt', delivered: true }],
    });
    expect(assembleOverview(await api.getCoordinator(ID)).workers).toMatchObject([{ status: 'active' }]);
    expect((await api.getCoordinatorThread(ID)).entries).toContainEqual(
      expect.objectContaining({ kind: 'system.event', content: { event: 'worker_reactivated', worker: 'builder' } }),
    );
  });

  it('结束之后三处都是 409 coordinator_ended', async () => {
    const { api } = server(talkWorld());
    await api.endCoordinator(ID);
    await expect(
      api.sendCoordinatorMessage(ID, 'Hi', [], { to: 'builder', via: 'session', takenOver: false, reactivate: true }),
    ).rejects.toMatchObject({ status: 409, code: 'coordinator_ended' });
    for (const action of [api.interruptCoordinatorWorker, api.handBackCoordinatorWorker])
      await expect(action(ID, 'builder')).rejects.toMatchObject({ status: 409, code: 'coordinator_ended' });
  });
});

// The Server's samples: apps/server/test/coordinator-router-interrupt.test.ts (API 192).
describe('打断 Coordinator 的一轮（API 192）', () => {
  /** The Router at work on the user's first words. */
  const atWork =
    (...queued: ThreadEntry[]) =>
    (demo: WorkDemo) =>
      withWork(demo, {
        router: { ...demo.work.router, state: 'processing', since: AT },
        entries: [userSays(1, AT, 'Tell search to use Meilisearch', 1), ...queued],
        blocks: [{ n: 1, state: 'processing', createdAt: AT }],
      });
  const router = async (api: FakeServer['api']) => assembleOverview(await api.getCoordinator(ID)).router;

  it('排着用户的话：那一轮以被打断结束、记一条，话马上进下一轮；过时的批号什么都不变', async () => {
    const { api } = server(atWork(userSays(2, AT, 'No: Postgres')));
    expect(await api.interruptCoordinatorRouter(ID, { batch: 1 })).toMatchObject({
      rev: expect.any(Number),
      summary: { router: { state: 'processing' } },
      router: { interrupting: true, currentBlock: 1 },
    });
    await vi.waitFor(async () => expect((await router(api)).currentBlock).toBe(2));
    expect(await router(api)).toMatchObject({ state: 'processing', interrupting: false, holdUntil: null });
    const { entries, blocks } = await api.getCoordinatorThread(ID, { after: 0 });
    expect(blocks.find((block) => block.n === 1)).toMatchObject({ state: 'interrupted' });
    expect(entries.filter((entry) => entry.kind === 'system.event')).toMatchObject([
      {
        from: 'system',
        to: 'router',
        expects: 'info',
        content: { event: 'router_interrupted', batch: 1, words: [1], calls: [], left: [] },
        placement: { inBatch: 2 },
      },
    ]);
    expect(await api.interruptCoordinatorRouter(ID, { batch: 1 })).toMatchObject({
      router: { interrupting: false, currentBlock: 2 },
    });
  });

  it('什么都没排着：停下后等用户 5 分钟，那条记录不算排着的消息', async () => {
    const { api } = server(atWork());
    await api.interruptCoordinatorRouter(ID, { batch: 1 });
    await vi.waitFor(async () => expect((await router(api)).state).toBe('idle'));
    const { holdUntil, ...stopped } = await router(api);
    expect(stopped).toMatchObject({ interrupting: false, currentBlock: null, pending: { count: 0 } });
    expect(Math.round((Date.parse(holdUntil!) - Date.now()) / 1000)).toBe(300);
  });

  it('不在处理时 409，结束之后也是 409', async () => {
    const { api } = server((demo) =>
      withWork(atWork()(demo), {
        router: { ...demo.work.router, state: 'stopped', reason: { code: 'turn_failed', manual: true, entry: 1 } },
      }),
    );
    await expect(api.interruptCoordinatorRouter(ID, { batch: 1 })).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_router_not_processing',
    });
    await api.endCoordinator(ID);
    await expect(api.interruptCoordinatorRouter(ID, { batch: 1 })).rejects.toMatchObject({
      status: 409,
      code: 'coordinator_ended',
    });
  });
});

it('只有实际强度变化时，与 Server 同样只更新 workerStates，归档无当前会话时清空', async () => {
  const fake = server((demo) =>
    withWork(demo, {
      workers: [
        worker('helper', idle(AT), { effort: 'high' }),
        worker('past', idle(AT), { status: 'archived', observedEffort: 'low' }),
      ],
    }),
  );
  const before = await fake.api.getCoordinator(ID);
  expect(before.parts.workerStates).toMatchObject([{ observedEffort: null }]);
  expect(before.parts.archivedWorkerStates).toMatchObject([{ observedEffort: null }]);
  expect(before.parts.workers![0]).not.toHaveProperty('observedEffort');
  const full = assembleOverview(before);
  coordinatorOf(fake, ID).demo.work.workers[0]!.observedEffort = 'xhigh';
  const after = await fake.api.getCoordinator(ID, before.digests);
  full.workerStates[0]!.observedEffort = 'xhigh';
  expect(after).toEqual(overviewRead({ ...full, rev: after.rev }, before.digests));
  expect(after.parts).toEqual({ workerStates: [full.workerStates[0]] });
});

it('Codex 开始重试时，与 Server 同样只更新它所在的那一份：Worker 的在 workerStates，Router 的在 router', async () => {
  const retrying = { cause: 'unreachable', since: AT };
  const fake = server((demo) =>
    withWork(demo, {
      workers: [
        worker('helper', working(AT), { agent: 'codex' }),
        worker('past', idle(AT), { status: 'archived', retrying }),
      ],
    }),
  );
  const before = await fake.api.getCoordinator(ID);
  expect(before.parts.router).toMatchObject({ retrying: null });
  expect(before.parts.workerStates).toMatchObject([{ retrying: null }]);
  expect(before.parts.archivedWorkerStates).toMatchObject([{ retrying: null }]);
  expect(before.parts.workers![0]).not.toHaveProperty('retrying');
  const full = assembleOverview(before);
  const { work } = coordinatorOf(fake, ID).demo;

  work.workers[0]!.retrying = retrying;
  full.workerStates[0]!.retrying = retrying;
  const worked = await fake.api.getCoordinator(ID, before.digests);
  expect(worked).toEqual(overviewRead({ ...full, rev: worked.rev }, before.digests));
  expect(worked.parts).toEqual({ workerStates: [full.workerStates[0]] });

  work.router.retrying = retrying;
  full.router.retrying = retrying;
  const routed = await fake.api.getCoordinator(ID, worked.digests);
  expect(routed).toEqual(overviewRead({ ...full, rev: routed.rev }, worked.digests));
  expect(routed.parts).toEqual({ router: full.router });
});

it('概况分开已归档观测，只回有变化的份，正文和全部备注另读', async () => {
  const content = '正文'.repeat(300);
  const { api } = server((demo) =>
    withWork(demo, {
      workers: [
        worker('done', idle(AT), { status: 'archived', lastMessage: { text: '一行\n下一行', seq: 1, at: AT } }),
      ],
      tasks: [task(1, '工作', { content, note: '进展' })],
    }),
  );
  const read = await api.getCoordinator(ID);
  const full = assembleOverview(read);
  expect(read).toEqual(overviewRead(full));
  expect(read.parts.workerStates).toEqual([]);
  expect(read.parts.archivedWorkerStates).toMatchObject([{ lastMessage: { text: '一行' } }]);
  expect(read.parts.tasks![0]).toMatchObject({ summary: content.slice(0, 200), latestNote: { text: '进展' } });
  expect(read.parts.tasks![0]).not.toHaveProperty('content');
  expect(read.parts.tasks![0]).not.toHaveProperty('notes');
  const again = await api.getCoordinator(ID, read.digests);
  expect(again.parts).toEqual({});
  expect(again).toEqual(overviewRead({ ...full, rev: again.rev }, read.digests));
  expect(read.parts.tasks![0]!.approval).toBeNull();
  expect(await api.getCoordinatorTask(ID, 1)).toMatchObject({ content, approval: null, notes: [{ text: '进展' }] });
  await expect(api.getCoordinatorTask(ID, 2)).rejects.toMatchObject({ status: 404 });
  await expect(api.getCoordinatorTask(ID, 0)).rejects.toMatchObject({ status: 400 });
});

it('任意几批 Recap 和 Overview：真实的 writtenCards、假 Server 和 Thread 里画出来的卡片是同一组', async () => {
  const { bareDb } = await load('packages/coordinator/test/support/bare-db.ts');
  const { writtenCards } = await load('packages/coordinator/src/components/cards.ts');
  const schema = await load('packages/coordinator/src/schema.ts');
  const db = bareDb(schema.crdEntries, schema.crdBatches);
  const words = fc.constantFrom('', '一句', '**重点**');
  const batch = fc.record({
    kind: fc.constantFrom('recap', 'overview'),
    asked: fc.integer({ min: 0, max: 2 }),
    wrote: fc.array(
      fc.record({
        refused: fc.constantFrom(false, false, true),
        returned: fc.boolean(),
        headline: words,
        names: fc.array(fc.constantFrom('', '落地页', '分发'), { maxLength: 2 }),
        raw: fc.constantFrom(undefined, '\n 第一行 \n第二行'),
      }),
      { maxLength: 3 },
    ),
    ended: fc.boolean(),
  });
  let listed = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(batch, { minLength: 1, maxLength: 5 }), async (batches) => {
      const entries: ThreadEntry[] = [];
      const next = () => entries.length + 1;
      const at = () => `2026-12-03T07:${String(next()).padStart(2, '0')}:00.000Z`;
      const blocks = batches.map(({ kind, asked, wrote, ended }, index) => {
        const n = index + 1;
        for (let i = 0; i < asked; i++)
          entries.push((kind === 'recap' ? userRecap : userOverview)(next(), at(), `/${kind}`, n));
        for (const { refused, returned, headline, names, raw } of wrote) {
          const card = {
            highlight: headline ? { text: headline, refs: [] } : null,
            waiting: [],
            lines: names.map((name) => ({ name, now: null, rows: [] })),
            unplaced: [],
            tasks: [],
            cited: {},
            ...(raw === undefined ? {} : { raw }),
            ...(returned ? { returned: true as const } : {}),
          };
          entries.push(
            refused
              ? refusedCall(next(), at(), 'router', `write_${kind}`, { headline }, '不行', n)
              : kind === 'recap'
                ? recapWritten(next(), at(), n, { headline }, { from: 1, until: 1 })
                : overviewWritten(next(), at(), n, card),
          );
        }
        // Only the last can still be going on.
        const done = ended || n < batches.length;
        if (done) entries.push(routerReply(next(), at(), n, '好了'));
        return { n, state: done ? 'done' : 'processing' } as const;
      });
      db.delete(schema.crdEntries).run();
      db.delete(schema.crdBatches).run();
      for (const { placement, session: _session, ...entry } of entries)
        db.insert(schema.crdEntries).values({ ...entry, ...placement, coordinatorId: ID, sessionId: null }).run();
      for (const { n, state } of blocks)
        db.insert(schema.crdBatches).values({ coordinatorId: ID, n, state, createdAt: AT, throughEntry: 1, text: '' }).run();
      const { api } = server((demo) => withWork(demo, { entries, blocks }));
      const items = threadView(entries, blocks.map(({ n, state }) => blockSummary(n, state)));
      for (const kind of ['recap', 'overview'] as const) {
        const real = writtenCards(db, ID, kind) as CoordinatorCard[];
        expect((await api.listCoordinatorCards(ID, kind)).cards).toEqual(real);
        const drawn = items.flatMap((item) => {
          if (item.kind !== 'block') return [];
          const returned = kind === 'overview' && overviewReturned(item.overview);
          const state = cardState(item[kind], item, { halted: false, gaps: [] }, returned);
          return state === 'written' ? [item[kind]!.written!.seq] : [];
        });
        expect(real.map(({ seq }) => seq)).toEqual(drawn.reverse());
        listed += real.length;
      }
    }),
  );
  expect(listed).toBeGreaterThan(50);
});
