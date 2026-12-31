import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  crdArtifacts,
  crdAttachments,
  crdBatchAttempts,
  crdBatches,
  crdCoordinators,
  crdEntries,
  crdQuestions,
  crdReviews,
  crdRouterSessions,
  crdWorkerSessions,
  crdWorkers,
} from '@vibench/coordinator';
import { asReplicaSessions } from '@vibench/sessions';
import { afterAll, beforeAll, describe, expect, it } from '@vibench/test-kit';
import { type CostEvent, coordinatorIdOf, costOf } from '../src/cli/coordinator-inspect.ts';
import { openDatabase } from '../src/db/client.ts';
import { writeDeviceStore } from './support/device-store.ts';

const command = promisify(execFile);
const C = 'crd_T';
const at = (minute: number, second = 0) =>
  `2026-12-04T08:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;

// The events of the two sessions the summary below shows, which the device's store has (writeDeviceStore).
const result = (total: number | null): CostEvent => ({ name: 'session.message', type: 'result', total });
const started: CostEvent = { name: 'session.started', type: null, total: null };
const assistant: CostEvent = { name: 'session.message', type: 'assistant', total: null };
const ROUTER_EVENTS: CostEvent[] = [result(0.1), result(0.25)];
const WORKER_EVENTS: CostEvent[] = [started, result(1), result(1.5), started, result(2), assistant];

describe('costOf', () => {
  it('takes the last reported total, even after a restart or a drop', () => {
    expect(costOf(ROUTER_EVENTS)).toEqual({ cost: 0.25, lastTurnOpen: false });
    expect(costOf(WORKER_EVENTS)).toEqual({ cost: 2, lastTurnOpen: true });
    expect(costOf([result(2.78569), started, result(1.92579)]).cost).toBe(1.92579);
    expect(costOf([result(2), result(0)]).cost).toBe(0);
  });

  it('keeps the last valid cost independently of whether the last turn ended', () => {
    expect(costOf([])).toEqual({ cost: null, lastTurnOpen: false });
    expect(costOf([started, assistant])).toEqual({ cost: null, lastTurnOpen: true });
    expect(costOf([result(1), started, assistant, result(null)])).toEqual({ cost: 1, lastTurnOpen: false });
    expect(costOf([result(1), result(-1), result(Infinity), result(NaN)]).cost).toBe(1);
  });

  it('ignores any previous runs and any starts without a new report', () => {
    let seed = 0xc0de;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 16;
    };
    for (let i = 0; i < 300; i++) {
      const rows = Array.from({ length: next() % 20 }, () => (next() % 3 ? result(next() / 100) : started));
      const last = next() / 100;
      expect(costOf([...rows, result(last), started, result(null)]).cost).toBe(last);
    }
  });
});

describe('coordinatorIdOf', () => {
  it('takes an ID or the page address the user pasted', () => {
    expect(coordinatorIdOf('crd_01ABC')).toBe('crd_01ABC');
    expect(coordinatorIdOf('https://vibench-dev.localhost/coordinators/crd_01ABC')).toBe('crd_01ABC');
    expect(coordinatorIdOf('https://app.vibench.dev/h/x/coordinators/crd_01ABC?q=2#t')).toBe('crd_01ABC');
    expect(() => coordinatorIdOf('as_01ABC')).toThrow();
  });
});

describe('coordinator:inspect', () => {
  let tmp: string;
  let dbPath: string;
  let storePath: string;
  const inspect = async (...args: string[]) =>
    (
      await command(process.execPath, [
        join(import.meta.dirname, '../src/cli/coordinator-inspect.ts'),
        ...args,
        '--db',
        dbPath,
        '--device-db',
        storePath,
      ])
    ).stdout;
  /** Without a device store of this machine: the home holds none. */
  const inspectWithoutStore = async (...args: string[]) =>
    (
      await command(
        process.execPath,
        [join(import.meta.dirname, '../src/cli/coordinator-inspect.ts'), ...args, '--db', dbPath],
        { env: { ...process.env, VIBENCH_HOME: join(tmp, 'no-home') } },
      )
    ).stdout;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'vibench-coordinator-review-'));
    dbPath = join(tmp, 'server.sqlite');
    storePath = join(tmp, 'sessions.sqlite');
    // Their events, as the device stored them: the Router's two results, the Worker's two runs with a turn cut off.
    const stored = (events: CostEvent[]) =>
      events.map((event, index) => ({
        seq: index + 1,
        name: event.name,
        at: at(10, index + 1),
        payload: event.type === null ? {} : { message: { type: event.type, total_cost_usd: event.total } },
      }));
    writeDeviceStore(storePath, [
      { id: 'as_r', events: stored(ROUTER_EVENTS) },
      { id: 'as_w', events: stored(WORKER_EVENTS) },
    ]);
    const db = openDatabase(dbPath);
    try {
      seed(db);
    } finally {
      // The commands below open the file from other processes; Bun's close() alone is deferred to garbage collection.
      // Live may predate the checkout's latest migration.
      for (const column of ['long_turn_key', 'long_turn_count', 'long_turn_next_at'])
        db.$client.exec('ALTER TABLE crd_workers DROP COLUMN ' + column);
      db.$client.exec('PRAGMA journal_mode = DELETE');
      db.$client.close();
    }
  });
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('reads a thread on the older database and keeps only related batches when filtering', async () => {
    const full = await inspect(C, 'thread');
    expect(full).toContain('batch 4 attempt 2: 10');
    expect(full).toContain('rejected: bad');
    expect(full).toContain('→ Accepted');
    expect(full).toContain('临时目录');
    const part = await inspect(C, 'thread', '--who', 'x-advisor', '--seq', '3-6', '--short');
    expect(part).toContain('batch 2: 4');
    expect(part).not.toContain('batch 1:');
    expect(part).toContain('@x-advisor: 有两个问题');
    expect(part.match(/^\d+ \d\d:\d\d/gm)).toHaveLength(1);
    await expect(inspect(C, 'thread', '--json')).rejects.toThrow('flow --json');
    await expect(inspect('crd_UNKNOWN', 'thread')).rejects.toThrow(dbPath);
  });

  it('keeps the same ordered entries in both views, with every original speech in full', async () => {
    const path = join(tmp, 'history.sqlite');
    const db = openDatabase(path);
    seed(db);
    let state = 51;
    const words: string[] = [];
    for (let seq = 15; seq <= 100; seq++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const kind = (['user.message', 'worker.turn_end', 'worker.call', 'system.event', 'router.turn_end'] as const)[
        state % 5
      ]!;
      const text = '原文' + seq + '\n' + '字'.repeat(state % 500) + '  ';
      const content =
        kind === 'worker.call'
          ? { tool: 'read', args: { id: 'T1' } }
          : kind === 'system.event'
            ? { event: 'test' }
            : kind === 'user.message'
              ? { text, via: 'session', attachments: [] }
              : { reply: text, outcome: 'failed', error: 'turn error' };
      if ('text' in content || 'reply' in content) words.push(text);
      db.insert(crdEntries)
        .values({
          coordinatorId: C,
          seq,
          kind,
          from: kind.startsWith('worker') ? 'dev' : kind.split('.')[0]!,
          at: '2026-12-07T00:00:00Z',
          links: [],
          content,
          ...(seq === 22 ? { held: 'dropped' as const, heldDetail: { kind: 'cancelled' as const, at: at(2) } } : {}),
        })
        .run();
    }
    db.insert(crdAttachments)
      .values({
        coordinatorId: C,
        entry: 20,
        fileId: 'f',
        position: 0,
        name: 'doc',
        mime: 'text/plain',
        size: 1,
        sha256: 'x',
        path: '/device/doc',
      })
      .run();
    db.$client.exec('PRAGMA journal_mode = DELETE');
    db.$client.close();
    const run = async (...args: string[]) =>
      (
        await command(process.execPath, [
          join(import.meta.dirname, '../src/cli/coordinator-inspect.ts'),
          C,
          'thread',
          '--db',
          path,
          ...args,
        ])
      ).stdout;
    const full = await run();
    const short = await run('--short');
    for (const output of [full, short])
      expect([...output.matchAll(/^(\d+) \d\d:\d\d/gm)].map((m) => Number(m[1]))).toEqual(
        Array.from({ length: 100 }, (_, i) => i + 1),
      );
    for (const text of words) expect(full.replace(/\n  /g, '\n')).toContain(text);
    for (const token of ['[private] USER:', '[cancelled] USER:', 'turn error', '@dev read(', '/device/doc', 'SYSTEM:'])
      expect(full).toContain(token);
    expect(full.match(/^\[\d{4}-/gm)).toHaveLength(2);
    expect(short).toMatch(/ …$/m);
    expect(short).toMatch(/\d+ chars omitted/);
  });

  it('lists the Coordinators when no ID is given', async () => {
    const out = await inspect();
    expect(out).toContain(C);
    expect(out).toContain('下载功能');
  });

  it('explains why an expired session is excluded from the cost total', async () => {
    const path = join(tmp, 'expired.sqlite');
    const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
    writeDeviceStore(path, [
      { id: 'as_r', endedAt: ago(8) },
      {
        id: 'as_w',
        endedAt: ago(6),
        events: [
          { seq: 1, at: ago(6), name: 'session.message', payload: { message: { type: 'result', total_cost_usd: 3 } } },
        ],
      },
    ]);
    const { stdout } = await command(process.execPath, [
      join(import.meta.dirname, '../src/cli/coordinator-inspect.ts'),
      C,
      '--db',
      dbPath,
      '--device-db',
      path,
    ]);
    expect(stdout).toMatch(/花费读不到（Router #1）.*超过 7 天/);
    expect(stdout).toMatch(/合计 \$3\.00.*不含/);
  });

  it('summarizes the models, sessions, costs, Questions and what is worth a look', async () => {
    const out = await inspect(`https://vibench-dev.localhost/coordinators/${C}`);
    expect(out).toContain('下载功能');
    expect(out).toMatch(/router\s+claude\s+claude-sonnet-5-5/);
    expect(out).toMatch(/advisor\s+claude\s+claude-opus-5-5\s+xhigh/);
    // A role without a key runs on the Worker's, and the listing says it follows.
    expect(out).toMatch(/verify\s+claude\s+claude-opus-5-5\s+xhigh\s+跟着 Worker/);
    expect(out).not.toMatch(/advisor\s+claude\s+claude-opus-5-5\s+xhigh\s+跟着 Worker/);
    // Router: the last cumulative total. Worker: two runs, the last turn cut off.
    expect(out).toMatch(/Router #1.*\$0\.25/);
    expect(out).toMatch(/x-advisor.*\$2\.00/);
    expect(out).toContain('最后一个回合没跑完');
    expect(out).toContain('合计 $2.25');
    expect(out).not.toContain('花费读不到');
    expect(out).toContain('Q1 answered');
    expect(out).toContain('Q1、Q2 在 B2 里一起提出，回答分 2 次送达（B3、B4）');
    expect(out).toContain('重试 1');
    expect(out).toContain('被拒绝的调用 1 次');
    expect(out).toContain('x-advisor 的名字里带着 role（advisor）');
    expect(out).toContain('flow --who y-advisor');
    expect(out).not.toContain('y-advisor 的名字里带着 role（advisor）');
    expect(out).toContain('pnpm session:inspect as_w items');
  });

  it('shows the flow in time order with the batch each entry went in or came from', async () => {
    const out = await inspect(C, 'flow');
    const lines = out.split('\n');
    const index = (text: string) => lines.findIndex((line) => line.includes(text));
    expect(index('B1 建成')).toBeGreaterThan(-1);
    expect(index('B1 建成')).toBeLessThan(index('open_worker'));
    expect(index('open_worker')).toBeLessThan(index('x-advisor 的会话 1 开始'));
    expect(out).toMatch(/E:5 .*ask_user.*要先做哪个/);
    expect(out).toMatch(/B4\.1 结束 failed/);
    expect(out).toMatch(/E:11 .*write_status.*被拒绝/);

    const worker = await inspect(C, 'flow', '--who', 'x-advisor');
    expect(worker).toContain('E:4');
    expect(worker).toContain('x-advisor 的会话 1 结束，花费 $2.00');
    expect(worker).not.toContain('E:8');
  });

  it('prints the whole inspection as JSON', async () => {
    const data = JSON.parse(await inspect(C, '--json'));
    expect(data.coordinator.id).toBe(C);
    expect(data.sessions.find((s: { name: string }) => s.name === 'x-advisor')).toMatchObject({
      cost: 2,
      costNote: null,
      lastTurnCut: true,
    });
  });

  it('says why the cost is unknown when the sessions are on a device this machine has no store of', async () => {
    const out = await inspectWithoutStore(C);
    expect(out).toMatch(/Router #1.*\s-\s/);
    expect(out).toContain('合计 $0.00');
    expect(out).toContain('花费读不到（Router #1、x-advisor #1）：本机没有设备库');
    const data = JSON.parse(await inspectWithoutStore(C, '--json'));
    expect(data.sessions.find((s: { name: string }) => s.name === 'x-advisor')).toMatchObject({ cost: null });
    expect(data.sessions[0].costNote).toContain('本机没有设备库');
  });

  it('passes --device-db on in the commands it suggests', async () => {
    expect(await inspect(C)).toContain(`pnpm session:inspect as_w items --db ${dbPath} --device-db ${storePath}`);
  });

  it('shows grouped answers and skips without treating them as separate Router deliveries', async () => {
    const summary = await inspect(C);
    expect(summary).toMatch(/Q4 skipped.*没回答/);
    expect(summary).toContain('Q1、Q2 在 B2 里一起提出，回答分 2 次送达');
    expect(summary).not.toContain('Q3、Q4 在 B4 里一起提出，回答分');
    const flow = await inspect(C, 'flow');
    expect(flow).toMatch(/E:14 .*Q3.*临时目录.*Q4.*没回答/);
  });

  it('shows the files the user was asked to review, and what they did with them; nothing on a database before that', async () => {
    const path = join(tmp, 'reviews.sqlite');
    const db = openDatabase(path);
    const run = async (...args: string[]) =>
      (
        await command(process.execPath, [
          join(import.meta.dirname, '../src/cli/coordinator-inspect.ts'),
          C,
          ...args,
          '--db',
          path,
          '--device-db',
          storePath,
        ])
      ).stdout;
    const close = () => {
      db.$client.exec('PRAGMA journal_mode = DELETE');
      db.$client.close();
    };
    try {
      seed(db);
      seedReviews(db);
    } finally {
      close();
    }
    const summary = await run();
    expect(summary).toContain('请用户审阅过或用户提过意见的文件：3 个');
    expect(summary).toMatch(/A1-1 lgtm +总 plan（E:16，请求在 E:15）\n +要看什么：先后和范围/);
    expect(summary).toMatch(/A2-1 shelved +第一期（E:16，请求在 E:15）/);
    expect(summary).toMatch(/A3-1 comments +笔记（E:16）/);
    const flow = await run('flow');
    expect(flow).toMatch(/E:15 .*request_review artifacts=\["A1-1","A2-1"\] note=批准后开始做/);
    expect(flow).toMatch(/E:16 .*user：LGTM A1-1；搁置 A2-1；对 A3-1 的意见「太长」；对 A4-2 的 C5 的意见「短一点」；对 A5-1 的 plan\/index.md 的意见「先做这个」；先这样/);
    expect(JSON.parse(await run('--json')).reviews).toHaveLength(3);
    expect(summary).toMatch(/验收页：1 份\n  A4-2 2 项做到了、1 项没验到、1 项要用户看  能看到新版本（x-advisor）\n/);
    expect(summary).not.toContain('C2 现在的原文');
    expect(summary).toMatch(
      /plan 页：1 份\n  A5-1 1 项打算做、1 项要用户看、1 项没把握、1 项这次不做  以后能看到新版本（x-advisor）\n +页上标着没核对上：C1 做完以后的图\n/,
    );

    const older = openDatabase(path);
    older.$client.exec('DROP TABLE crd_reviews; ALTER TABLE crd_artifacts DROP COLUMN for_user; ALTER TABLE crd_artifacts DROP COLUMN page; ALTER TABLE crd_artifacts DROP COLUMN page_checks;');
    older.$client.exec('PRAGMA journal_mode = DELETE');
    older.$client.close();
    expect(await run()).not.toMatch(/审阅|验收页|plan 页/);
  });
});

/** Three files: one approved, one shelved, one nobody asked about commented on, all in one message. */
function seedReviews(db: ReturnType<typeof openDatabase>) {
  const file = (n: number, title: string, forUser: string | null) => ({
    coordinatorId: C,
    n,
    version: 1,
    title,
    forUser,
    worker: 'x-advisor',
    sessionId: 'as_w',
    turn: 1,
    entry: 4,
    path: `/repo/${n}.md`,
    name: `${n}.md`,
    mime: 'text/markdown',
    size: 1,
    sha256: String(n),
    fileId: `cfl_${n}`,
    createdAt: at(5),
  });
  const item = <T extends string>(id: string, result: T) => ({ id, title: id, result });
  const page = {
    format: 1 as const,
    summary: '能看出有没有新版本。',
    items: [item('C1', 'done'), item('C2', 'done'), item('C3', 'not_checked'), item('C5', 'needs_user')],
  };
  const planPage = {
    format: 1 as const,
    plan: '/repo/index.md',
    summary: '现在看不出有没有新版本。',
    items: [item('C1', 'planned'), item('C2', 'needs_user'), item('C3', 'unsure'), item('C4', 'left_out')],
  };
  db.insert(crdArtifacts)
    .values([
      file(1, '总 plan', '先后和范围'),
      file(2, '第一期', null),
      file(3, '笔记', null),
      { ...file(4, '旧的一版', null), page },
      {
        ...file(4, '能看到新版本', 'C5'),
        version: 2,
        page,
        pageChecks: { changedAt: {}, unmatched: [{ item: 'C2', side: 'now', kind: 'text' }] },
      },
      {
        ...file(5, '以后能看到新版本', 'C2'),
        page: planPage,
        pageChecks: { changedAt: {}, unmatched: [{ item: 'C1', side: 'after', kind: 'image' }] },
      },
    ])
    .run();
  const artifacts = ['A1-1', 'A2-1'];
  db.insert(crdEntries)
    .values([
      {
        coordinatorId: C,
        seq: 15,
        at: at(11),
        kind: 'router.call',
        from: 'router',
        links: artifacts,
        content: { tool: 'request_review', args: { artifacts, note: '批准后开始做' }, result: 'Asked.' },
      },
      {
        coordinatorId: C,
        seq: 16,
        at: at(12),
        kind: 'user.message',
        from: 'user',
        to: 'router',
        expects: 'reply',
        links: [...artifacts, 'A3-1'],
        content: {
          text: '先这样',
          review: [
            { artifact: 'A1-1', verdict: 'lgtm' },
            { artifact: 'A2-1', verdict: 'shelved' },
          ],
          refs: [
            { to: 'A3-1', text: '太长' },
            { to: 'A4-2', item: 'C5', text: '短一点' },
            { to: 'A5-1', file: 'plan/index.md', quote: '一期', text: '先做这个' },
          ],
        },
      },
    ])
    .run();
  const review = { coordinatorId: C, version: 1, stateEntry: 16 };
  db.insert(crdReviews)
    .values([
      { ...review, n: 1, state: 'lgtm', requestEntry: 15 },
      { ...review, n: 2, state: 'shelved', requestEntry: 15 },
      { ...review, n: 3, state: 'comments', requestEntry: null },
    ])
    .run();
}

function seed(db: ReturnType<typeof openDatabase>) {
  const opus = { agent: 'claude' as const, model: 'claude-opus-5-5', effort: 'xhigh' };
  db.insert(crdCoordinators)
    .values({
      id: C,
      hostTag: 'prj_T',
      createdBy: 'usr_T',
      deviceId: 'dsp_T',
      cwd: '/repo',
      status: 'open',
      title: '下载功能',
      routerMode: 'isolated',
      features: {},
      defaults: { router: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null }, default: opus, advisor: opus },
      goal: '加一个下载功能',
      routerState: 'idle',
      routerStateSince: at(30),
      createdAt: at(0),
      updatedAt: at(30),
    })
    .run();
  const session = (id: string, model: string, effort: string | null) => ({
    id,
    owner: 'coordinator',
    deviceId: 'dsp_T',
    cwd: '/repo',
    agent: 'claude' as const,
    model,
    effort,
    launch: {},
    observeGit: false,
    status: 'ended' as const,
    createdAt: at(1),
    updatedAt: at(30),
  });
  db.insert(asReplicaSessions)
    .values([session('as_r', 'claude-sonnet-5-5', null), session('as_w', 'claude-opus-5-5', 'xhigh')])
    .run();
  db.insert(crdRouterSessions)
    .values({ coordinatorId: C, n: 1, sessionId: 'as_r', mode: 'isolated', startedAt: at(1) })
    .run();
  const advisor: typeof crdWorkers.$inferInsert = {
    coordinatorId: C,
    name: 'x-advisor',
    role: 'advisor',
    fullContext: true,
    cwd: '/repo',
    agent: 'claude',
    model: 'claude-opus-5-5',
    effort: 'xhigh',
    canWriteTasks: true,
    status: 'archived',
    createdAt: at(2),
    archivedAt: at(29),
  };
  db.insert(crdWorkers)
    .values([advisor, { ...advisor, name: 'y-advisor', fullContext: false }])
    .run();
  db.insert(crdWorkerSessions)
    .values({ coordinatorId: C, name: 'x-advisor', n: 1, sessionId: 'as_w', startedAt: at(2, 30), endedAt: at(29) })
    .run();
  type E = typeof crdEntries.$inferInsert;
  const entry = (
    seq: number,
    minute: number,
    kind: E['kind'],
    from: string,
    content: Record<string, unknown>,
    more: Partial<E> = {},
  ) => ({
    coordinatorId: C,
    seq,
    at: at(minute, seq),
    kind,
    from,
    links: [],
    content,
    ...more,
  });
  const by = (batch: number, attempt = 1) => ({ byBatch: batch, byAttempt: attempt });
  db.insert(crdEntries)
    .values([
      entry(1, 1, 'user.message', 'user', { text: '加一个下载功能' }, { to: 'router', expects: 'reply', inBatch: 1 }),
      entry(
        2,
        2,
        'router.call',
        'router',
        { tool: 'open_worker', args: { name: 'x-advisor', role: 'advisor', message: '调查' }, result: 'Accepted' },
        { ...by(1), links: ['x-advisor'] },
      ),
      entry(3, 2, 'router.turn_end', 'router', { reply: '交给了 x-advisor' }, by(1)),
      entry(
        4,
        5,
        'worker.turn_end',
        'x-advisor',
        { reply: '有两个问题' },
        { to: 'router', expects: 'reply', inBatch: 2, links: ['x-advisor'] },
      ),
      entry(
        5,
        6,
        'router.call',
        'router',
        { tool: 'ask_user', args: { question: '要先做哪个？', options: [] }, result: 'Asked Q1.' },
        by(2),
      ),
      entry(
        6,
        6,
        'router.call',
        'router',
        { tool: 'ask_user', args: { question: '放在哪里？', options: [] }, result: 'Asked Q2.' },
        by(2),
      ),
      entry(7, 6, 'router.turn_end', 'router', { reply: '有两个问题等你' }, by(2)),
      entry(
        8,
        8,
        'user.answer',
        'user',
        { option: '先做后台' },
        { to: 'router', expects: 'reply', inBatch: 3, links: ['Q1'] },
      ),
      entry(9, 8, 'router.turn_end', 'router', { reply: '记下了 Q1' }, by(3)),
      entry(
        10,
        9,
        'user.answer',
        'user',
        { option: '放在根目录' },
        { to: 'router', expects: 'reply', inBatch: 4, links: ['Q2'] },
      ),
      entry(
        11,
        9,
        'router.call',
        'router',
        { tool: 'write_status', args: { summary: 'x' }, rejection: 'bad' },
        { ...by(4, 2), rejected: true },
      ),
      entry(12, 9, 'router.turn_end', 'router', { reply: '都记下了' }, by(4, 2)),
      entry(
        13,
        9,
        'router.call',
        'router',
        { tool: 'ask_user', args: { questions: [{ question: '目录？' }, { question: '命名？' }] }, result: 'Q3, Q4' },
        { ...by(4, 2), links: ['Q3', 'Q4'] },
      ),
      entry(
        14,
        10,
        'user.answer',
        'user',
        {
          answers: [
            { n: 3, text: '临时目录' },
            { n: 4, skipped: true },
          ],
        },
        { to: 'router', expects: 'reply', inBatch: 5, links: ['Q3', 'Q4'] },
      ),
    ])
    .run();
  const batch = (n: number, minute: number, through: number) => ({
    coordinatorId: C,
    n,
    createdAt: at(minute, through - 1),
    state: 'done' as const,
    throughEntry: through,
    text: `batch ${n}`,
  });
  db.insert(crdBatches)
    .values([batch(1, 1, 1), batch(2, 5, 4), batch(3, 8, 8), batch(4, 9, 10), batch(5, 10, 14)])
    .run();
  const attempt = (b: number, n: number, minute: number, outcome: 'replied' | 'failed', reason?: string) => ({
    coordinatorId: C,
    batch: b,
    n,
    routerSession: 1,
    text: `batch ${b}`,
    via: 'deliver' as const,
    startedAt: at(minute, 20 + n),
    endedAt: at(minute, 40 + n),
    outcome,
    reason: reason ?? null,
  });
  db.insert(crdBatchAttempts)
    .values([
      attempt(1, 1, 1, 'replied'),
      attempt(2, 1, 6, 'replied'),
      attempt(3, 1, 8, 'replied'),
      attempt(4, 1, 9, 'failed', 'turn_error'),
      attempt(4, 2, 9, 'replied'),
      attempt(5, 1, 10, 'replied'),
    ])
    .run();
  const question = (n: number, asked: number, answeredMinute: number, option: string) => ({
    coordinatorId: C,
    n,
    question: n === 1 ? '要先做哪个？' : '放在哪里？',
    impact: '范围',
    options: [{ name: option }],
    recommend: option,
    forWorker: 'x-advisor',
    links: [],
    askedEntry: asked,
    status: 'answered' as const,
    statusSince: at(answeredMinute),
    answer: { option },
    answeredBy: 'usr_T',
    createdAt: at(6, asked),
    updatedAt: at(answeredMinute),
  });
  db.insert(crdQuestions)
    .values([
      question(1, 5, 8, '先做后台'),
      question(2, 6, 9, '放在根目录'),
      { ...question(3, 13, 10, '临时目录'), question: '目录？', answer: { text: '临时目录' } },
      { ...question(4, 13, 10, '默认'), question: '命名？', status: 'skipped', answer: null },
    ])
    .run();
}
