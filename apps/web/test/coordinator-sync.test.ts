import { overviewFixture } from './support/coordinator-overview.ts';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { overviewView } from '../src/storybook/coordinator/project.ts';
import { CoordinatorSync, type CoordinatorApi } from '../src/lib/coordinator-sync.ts';
import { CancelledError, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type {
  CoordinatorDetail,
  CoordinatorSummary,
  CoordinatorThreadPage,
  CoordinatorThreadQuery,
  Item,
} from '../src/lib/api/types.ts';
import { threadEntries } from '../src/lib/coordinator-thread-cache.ts';
import { ApiError, createApiClient } from '../src/lib/api/client.ts';
import { createOutbox } from '../src/lib/coordinator-outbox.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import type { Timeline } from '../src/lib/timeline.ts';
import {
  blockSummary,
  detailOf,
  idle,
  summaryOf,
  systemEvent,
  userPoints,
  userSays,
  userTalks,
  worker,
  working,
} from '../src/storybook/coordinator/build.ts';

// The Coordinator pages' data (kb/plans/coordinator/first-ui.md「粗刷新、分页和连接代次」): what the sync
// reads, what it keeps and what it drops. The server is played by hand, so each response lands when
// the test says.

const AT = '2026-12-03T07:00:00.000Z';
const ID = 'crd_1';

interface Call {
  name: string;
  args: unknown[];
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

function harness() {
  const calls: Call[] = [];
  const call =
    (name: string) =>
    (...args: unknown[]) =>
      new Promise((resolve, reject) => calls.push({ name, args, resolve, reject }));
  const api = {
    inspectContext: () => ({ directory: call('directory') }),
    listItems: call('listItems'),
    listCoordinators: call('list'),
    markCoordinatorRead: call('read'),
    markCoordinatorDeputySeen: call('seen'),
    markCoordinatorArtifactOpened: call('opened'),
    getCoordinator: (...args: unknown[]) => call('detail')(...args).then(overviewFixture),
    getCoordinatorThread: call('thread'),
    getCoordinatorBlock: call('block'),
    sendCoordinatorMessage: call('send'),
    takeOverCoordinatorWorker: call('takeOver'),
    handBackCoordinatorWorker: call('handBack'),
    interruptCoordinatorWorker: call('interrupt'),
    archiveCoordinatorWorker: call('archive'),
    cancelCoordinatorMessage: call('cancel'),
    getCoordinatorEntry: call('entry'),
    renameCoordinator: call('rename'),
    reloadCoordinatorPreference: call('reload'),
  };
  const queryClient = new QueryClient();
  const sync = new ServerSync(queryClient, api as never);
  /** The oldest call of this name still waiting, taken off the list. */
  const take = async (name: string): Promise<Call> => {
    for (let turn = 0; turn < 50; turn += 1) {
      const at = calls.findIndex((each) => each.name === name);
      if (at >= 0) return calls.splice(at, 1)[0]!;
      await Promise.resolve();
    }
    throw new Error(`no ${name} call; waiting: ${calls.map((each) => each.name).join(', ')}`);
  };
  /** Lets every response handled so far run on. */
  const settle = async () => {
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  };
  return { sync, coordinators: sync.coordinators, queryClient, calls, take, settle };
}

type Harness = ReturnType<typeof harness>;

it('打开过的一版只报一次；没报成的下次再报，换了账号的重新报', async () => {
  const { coordinators, calls, take, settle } = harness();
  const [a, newer] = [
    { n: 9, version: 1 },
    { n: 9, version: 2 },
  ];
  const told = () => calls.filter(({ name }) => name === 'opened').length;
  const first = coordinators.markArtifactOpened(ID, a);
  // Shown again while the first is on its way, and after.
  await coordinators.markArtifactOpened(ID, a);
  const call = await take('opened');
  expect(call.args).toEqual([ID, a]);
  expect(told()).toBe(0);
  call.resolve({});
  await first;
  await coordinators.markArtifactOpened(ID, { ...a });
  await settle();
  expect(told()).toBe(0);

  const failed = coordinators.markArtifactOpened(ID, newer);
  (await take('opened')).reject(new Error('offline'));
  await expect(failed).rejects.toThrow('offline');
  const again = coordinators.markArtifactOpened(ID, newer);
  (await take('opened')).resolve({});
  await again;
  // The same number in another Coordinator is another file.
  void coordinators.markArtifactOpened('crd_other', a);
  expect((await take('opened')).args).toEqual(['crd_other', a]);
  coordinators.forget();
  void coordinators.markArtifactOpened(ID, a);
  expect((await take('opened')).args).toEqual([ID, a]);
});

it('context reads survive opening the push stream but cannot cross a logout', async () => {
  const { coordinators, take } = harness();
  const read = () => coordinators.inspect(ID, new AbortController().signal, (api) => api.directory());
  const initial = read();
  const request = await take('directory');
  coordinators.ready();
  request.resolve({ sessions: [] });
  await expect(initial).resolves.toEqual({ sessions: [] });
  const late = read();
  const stale = await take('directory');
  coordinators.forget();
  stale.resolve({ sessions: [] });
  await expect(late).rejects.toMatchObject({ name: 'AbortError' });
});

const said = (seq: number, text = `m${seq}`, inBatch: number | null = null) => userSays(seq, AT, text, inBatch);

function page(
  rev: number,
  entries: CoordinatorThreadPage['entries'],
  fields: Partial<CoordinatorThreadPage> = {},
): CoordinatorThreadPage {
  return { rev, entries, blocks: [], hasBefore: false, hasAfter: false, lastSeq: null, stableSeq: null, ...fields };
}

const detail = (rev: number, fields: Partial<CoordinatorDetail> = {}, summary: Partial<CoordinatorSummary> = {}) =>
  detailOf(summaryOf(ID, summary), { rev, ...fields });

const shown = (h: Harness) => threadEntries(h.coordinators.thread(ID)).map((entry) => entry.seq);
const queryOf = (call: Call) => call.args[1] as CoordinatorThreadQuery;

async function observedPage() {
  const client = new QueryClient();
  let snapshot = detail(1, { lastSeq: 1, stableSeq: 1, readSeq: 1 }, { readSeq: 1 });
  const api = {
    getCoordinator: async (_id, have) => overviewView(snapshot, have),
    getCoordinatorThread: async () =>
      page(snapshot.rev, [said(snapshot.lastSeq!)], {
        stableSeq: snapshot.stableSeq,
        lastSeq: snapshot.lastSeq,
      }),
    markCoordinatorRead: async (_id, { seq }) => ({ readSeq: seq }),
  } satisfies Partial<CoordinatorApi>;
  const c = new CoordinatorSync(client, api as unknown as CoordinatorApi, async () => {});
  await c.loadDetail(ID);
  const before = c.detail(ID)!;
  const view = client.getQueryData(queryKeys.coordinator(ID));
  const thread = c.thread(ID);
  const notifications = { overview: 0, thread: 0 };
  client.getQueryCache().subscribe(({ query }) => {
    if (query.queryKey[0] === 'coordinator') notifications.overview++;
    if (query.queryKey[0] === 'coordinator-thread') notifications.thread++;
  });
  const push = (summary = structuredClone(snapshot.summary)) =>
    c.updated({ type: 'coordinator.updated', rev: 5, summary });
  const refresh = (fields: Partial<CoordinatorDetail> = {}) => {
    snapshot = { ...snapshot, rev: snapshot.rev + 1, ...fields };
    return c.refresh(ID);
  };
  return { c, before, thread, notifications, push, refresh, view, client };
}

it.each(['推送', '补读', '重复已读后补读', '推送后迟到的读取'])('%s 没有新内容时两个查询都安静', async (step) => {
  const { c, before, thread, notifications, push, refresh, client, view } = await observedPage();
  if (step.startsWith('推送')) push();
  if (step.startsWith('重复')) await c.markRead(ID, 1);
  if (step !== '推送') await refresh(step.endsWith('读取') ? { summary: summaryOf(ID, { title: '旧标题' }) } : {});
  expect(c.detail(ID)!.detail.summary.title).toBe(before.detail.summary.title);
  expect(notifications).toEqual({ overview: 0, thread: 0 });
  expect(c.detail(ID)).toBe(before);
  expect(client.getQueryData(queryKeys.coordinator(ID))).toBe(view);
  expect(c.thread(ID)).toBe(thread);
});

it('每次打开只在第一次读完时改变信号', async () => {
  const { c, refresh, notifications } = await observedPage();
  for (let i = 1; i <= 2; i++) {
    const initial = c.detail(ID)!.reads;
    const leave = c.watch(ID);
    await refresh();
    const first = c.detail(ID)!;
    expect(first.reads).not.toBe(initial);
    await refresh();
    expect(c.detail(ID)).toBe(first);
    expect(notifications).toEqual({ overview: i, thread: 0 });
    leave();
  }
});

it.each(['summary', 'router', 'status', '新条目', '已读前进'])(
  '%s 变化时通知对应查询，后续空轮不通知',
  async (step) => {
    const { c, before, notifications, push, refresh } = await observedPage();
    const { summary, router, status } = before.detail;
    if (step === 'summary') push({ ...summary, title: '新标题' });
    if (step === 'router') await refresh({ router: { ...router, autoRetries: 1 } });
    if (step === 'status') await refresh({ status: { ...status, goal: '新目标' } });
    if (step === '新条目') await refresh({ lastSeq: 2, stableSeq: 2 });
    if (step === '已读前进') await c.markRead(ID, 2);
    expect(c.detail(ID)).not.toBe(before);
    if (step === '新条目') expect(threadEntries(c.thread(ID)).map((e) => e.seq)).toEqual([1, 2]);
    const counts = { ...notifications };
    expect(counts.overview).toBe(1);
    expect(counts.thread > 0).toBe(step === '新条目');
    await refresh();
    expect(notifications).toEqual(counts);
  },
);

it('已读独立取大，空广播、旧列表、迟到回执不能覆盖新候选，换代和退出丢掉旧请求', async () => {
  const h = harness();
  const c = h.coordinators;
  const list = c.loadList();
  (await h.take('list')).resolve({ rev: 1, coordinators: [summaryOf(ID, { readSeq: 2 })] });
  await list;
  const opened = c.loadDetail(ID);
  (await h.take('detail')).resolve(detail(2, { readSeq: 3 }, { readSeq: 3 }));
  (await h.take('thread')).resolve(page(2, []));
  await opened;
  const first = c.markRead(ID, 4);
  const call = await h.take('read');
  const settledReply = { seq: 8, at: AT, preview: '新回复' };
  c.updated({ type: 'coordinator.updated', rev: 9, summary: summaryOf(ID, { settledReply }) });
  expect(c.list()?.[0]?.readSeq).toBe(3);
  const refresh = c.refreshList();
  (await h.take('list')).resolve({ rev: 6, coordinators: [summaryOf(ID, { readSeq: 7 })] });
  await refresh;
  call.resolve({ readSeq: 4 });
  await first;
  for (const drop of [() => c.ready(), () => c.forget()]) {
    const late = c.markRead(ID, 8);
    const pending = await h.take('read');
    drop();
    pending.resolve({ readSeq: 8 });
    await late;
    expect(c.list()?.[0]).toMatchObject({ readSeq: 7, settledReply });
    expect(c.detail(ID)?.detail).toMatchObject({ readSeq: 7, summary: { readSeq: 7, settledReply } });
  }
});

it('deputy 定的看到哪里也是个人的：空广播、旧列表不退回去；看过以后几题归零，之后新定的照读到的算', async () => {
  const h = harness();
  const c = h.coordinators;
  const list = c.loadList();
  const took = (deputySeenSeq: number | null, deputyUnseen: number | null) => ({ deputySeenSeq, deputyUnseen });
  (await h.take('list')).resolve({ rev: 1, coordinators: [summaryOf(ID, took(null, 4))] });
  await list;
  const opened = c.loadDetail(ID);
  (await h.take('detail')).resolve(detail(2, {}, took(null, 4)));
  (await h.take('thread')).resolve(page(2, []));
  await opened;
  const both = (marks: object) => {
    expect(c.list()?.[0]).toMatchObject(marks);
    expect(c.detail(ID)?.detail.summary).toMatchObject(marks);
  };
  c.updated({ type: 'coordinator.updated', rev: 3, summary: summaryOf(ID, { title: '新' }) });
  both({ title: '新', ...took(null, 4) });
  const seen = c.markDeputySeen(ID, 20);
  const call = await h.take('seen');
  expect(call.args).toEqual([ID, { seq: 20 }]);
  const refresh = c.refreshList();
  call.resolve({ deputySeenSeq: 20 });
  await seen;
  both(took(20, 0));
  // A list asked for before that says the old count.
  (await h.take('list')).resolve({ rev: 4, coordinators: [summaryOf(ID, took(null, 4))] });
  await refresh;
  both(took(20, 0));
  c.updated({ type: 'coordinator.updated', rev: 5, summary: summaryOf(ID) });
  both(took(20, 0));
  const again = c.refreshList();
  (await h.take('list')).resolve({ rev: 6, coordinators: [summaryOf(ID, took(20, 1))] });
  await again;
  expect(c.list()?.[0]).toMatchObject(took(20, 1));
});

it('迟到的概况只推进个人已读，不采用旧摘要，也不保留已变的汇总摘要', async () => {
  const h = harness();
  const c = h.coordinators;
  const old = c.confirmOverview(ID);
  const delayed = await h.take('detail');
  const latest = c.confirmOverview(ID);
  (await h.take('detail')).resolve(detail(5, { readSeq: 3 }, { readSeq: 3, title: '新' }));
  await latest;
  delayed.resolve(detail(4, { readSeq: 6 }, { readSeq: 6, title: '旧' }));
  await old;
  const held = c.detail(ID)!;
  expect(held.detail).toMatchObject({ rev: 5, readSeq: 6, summary: { title: '新', readSeq: 6 } });
  expect(held.digests.summary).toBeUndefined();
  expect(held.digests.meta).toBe('meta5');
});

describe('进工作页', () => {
  it('全貌和末尾页并行读，读回后两者都在', async () => {
    const h = harness();
    const loaded = h.coordinators.loadDetail(ID);
    const detailCall = await h.take('detail');
    const latest = await h.take('thread');
    expect(queryOf(latest)).toEqual({});
    detailCall.resolve(detail(1, { lastSeq: 2, stableSeq: 2 }));
    latest.resolve(page(2, [said(1, 'a', 1), said(2, 'b', 1)], { lastSeq: 2, stableSeq: 2 }));
    await loaded;
    expect(shown(h)).toEqual([1, 2]);
    expect(h.coordinators.thread(ID).verified).toBe(2);
    expect(h.calls).toEqual([]);
  });

  it('换代之前发出的回包什么都不写；新的一代另读', async () => {
    const h = harness();
    h.coordinators.ready();
    h.coordinators.watch(ID);
    void h.coordinators.refresh(ID);
    const oldDetail = await h.take('detail');
    const oldPage = await h.take('thread');
    h.coordinators.ready();
    const newDetail = await h.take('detail');
    const newPage = await h.take('thread');
    newDetail.resolve(detail(1, { lastSeq: 1, stableSeq: 1 }, { title: '新的' }));
    newPage.resolve(page(2, [said(1, '新', 1)], { lastSeq: 1, stableSeq: 1 }));
    await h.settle();
    // The old connection's answers, with higher revs, arrive late.
    oldDetail.resolve(detail(99, { lastSeq: 1, stableSeq: 1 }, { title: '旧的' }));
    oldPage.resolve(page(99, [said(1, '旧', 1)], { lastSeq: 1, stableSeq: 1 }));
    await h.settle();
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('新的');
    expect(threadEntries(h.coordinators.thread(ID))[0]!.content).toEqual({ text: '新' });
  });

  it('同时至多一轮重读：期间来的新目标只尾随一轮', async () => {
    const h = harness();
    h.coordinators.watch(ID);
    void h.coordinators.refresh(ID);
    const first = await h.take('detail');
    const latest = await h.take('thread');
    h.coordinators.poke();
    h.coordinators.poke();
    h.coordinators.poke();
    await h.settle();
    expect(h.calls.filter((call) => call.name === 'detail')).toEqual([]);
    first.resolve(detail(1));
    latest.resolve(page(2, []));
    const trailing = await h.take('detail');
    trailing.resolve(detail(3));
    await h.settle();
    expect(h.calls).toEqual([]);
  });
});

describe('推送通道第一次就绪时，第一次读取还在途', () => {
  const firstRead = async (h: Harness) => {
    const loaded = h.coordinators.loadDetail(ID);
    return { loaded, detail: await h.take('detail'), thread: await h.take('thread') };
  };
  const text = (h: Harness) => threadEntries(h.coordinators.thread(ID)).map((entry) => entry.content);

  it('正在看的：在途的照样写入，页面的首读等到它，之后只补读一轮，中间的变化显示出来', async () => {
    const h = harness();
    const first = await firstRead(h);
    h.coordinators.watch(ID);
    h.coordinators.ready();
    h.coordinators.poke();
    await h.settle();
    expect(h.calls).toEqual([]);

    first.detail.resolve(detail(1, { lastSeq: 1, stableSeq: 1 }, { title: '旧标题' }));
    first.thread.resolve(page(1, [said(1, '第一条', 1)], { lastSeq: 1, stableSeq: 1 }));
    await first.loaded;
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('旧标题');
    expect(text(h)).toEqual([{ text: '第一条' }]);

    (await h.take('detail')).resolve(detail(2, { lastSeq: 2, stableSeq: 2 }, { title: '新标题' }));
    const rest = await h.take('thread');
    expect(queryOf(rest)).toEqual({ after: 1, limit: 1 });
    rest.resolve(page(2, [said(2, '第二条', 1)], { lastSeq: 2, stableSeq: 2 }));
    await h.settle();
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('新标题');
    expect(text(h)).toEqual([{ text: '第一条' }, { text: '第二条' }]);
    expect(h.calls).toEqual([]);
  });

  it('没人看的（提前读的）：在途的照样写入，不补读；打开它时再读', async () => {
    const h = harness();
    const first = await firstRead(h);
    h.coordinators.ready();
    first.detail.resolve(detail(1, { lastSeq: 1, stableSeq: 1 }));
    first.thread.resolve(page(1, [said(1, '第一条', 1)], { lastSeq: 1, stableSeq: 1 }));
    await first.loaded;
    await h.settle();
    expect(text(h)).toEqual([{ text: '第一条' }]);
    expect(h.calls).toEqual([]);
  });

  it('就绪之后的推送比在途的回答新，在途的 rev 再大也不盖过它', async () => {
    const h = harness();
    const list = h.coordinators.loadList();
    const listed = await h.take('list');
    const first = await firstRead(h);
    h.coordinators.ready();
    h.coordinators.updated({ type: 'coordinator.updated', rev: 2, summary: summaryOf(ID, { title: '推送的' }) });
    listed.resolve({ rev: 99, coordinators: [summaryOf(ID, { title: '旧的' })] });
    await list;
    expect(h.coordinators.list()?.map((row) => row.title)).toEqual(['推送的']);
    first.detail.resolve(detail(99, {}, { title: '旧的' }));
    first.thread.resolve(page(99, []));
    await first.loaded;
    // The next read, of this connection, wins over the first although its rev is lower.
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(3, {}, { title: '新读的' }));
    await h.settle();
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('新读的');
  });

  it('在途的失败了：由补读的那一轮接上，页面的首读不报错', async () => {
    const h = harness();
    const first = await firstRead(h);
    h.coordinators.watch(ID);
    h.coordinators.ready();
    first.detail.reject(new Error('lost'));
    first.thread.resolve(page(1, []));
    (await h.take('detail')).resolve(detail(2, {}, { title: '补上的' }));
    (await h.take('thread')).resolve(page(2, []));
    await first.loaded;
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('补上的');
  });

  it('列表：在途的先写入，正在看就再读一次；第二次就绪（重连）仍然丢弃在途的', async () => {
    const h = harness();
    const loaded = h.coordinators.loadList();
    const first = await h.take('list');
    h.coordinators.watchList();
    h.coordinators.ready();
    first.resolve({ rev: 1, coordinators: [summaryOf(ID, { title: '一' })] });
    await expect(loaded).resolves.toMatchObject({ coordinators: [{ title: '一' }] });

    const second = await h.take('list');
    h.coordinators.ready();
    const third = await h.take('list');
    second.resolve({ rev: 9, coordinators: [summaryOf(ID, { title: '二' })] });
    await h.settle();
    expect(h.coordinators.list()?.map((row) => row.title)).toEqual(['一']);
    third.resolve({ rev: 1, coordinators: [summaryOf(ID, { title: '三' })] });
    await h.settle();
    expect(h.coordinators.list()?.map((row) => row.title)).toEqual(['三']);
    expect(h.calls).toEqual([]);
  });

  it('同页重新登录后，旧列表和详情的首读都到此为止，不重读、不混进新列表', async () => {
    const h = harness();
    const list = h.coordinators.loadList();
    const old = await h.take('list');
    const first = await firstRead(h);
    const results = Promise.allSettled([list, first.loaded]);
    h.coordinators.ready();
    h.coordinators.forget();
    h.queryClient.clear();
    h.coordinators.ready();
    old.resolve({ rev: 9, coordinators: [summaryOf(ID)] });
    first.detail.resolve(detail(1));
    first.thread.resolve(page(1, []));
    await h.settle();
    expect(h.calls.map((call) => call.name)).toEqual([]);
    for (const result of await results)
      expect(result).toMatchObject({ status: 'rejected', reason: expect.any(CancelledError) });
    expect(h.coordinators.detail(ID)).toBeUndefined();
    const fresh = h.coordinators.loadList();
    (await h.take('list')).resolve({ rev: 1, coordinators: [] });
    await fresh;
    expect(h.coordinators.list()).toEqual([]);
  });

  it('换了配对，旧主机翻页、定位和改名的回答不能让新主机再读一次', async () => {
    const h = harness();
    const c = h.coordinators;
    const pending = Promise.all([c.loadLatest(ID), c.loadBlock(ID, 3), c.rename(ID, '旧标题')]);
    const thread = await h.take('thread');
    const block = await h.take('block');
    const rename = await h.take('rename');
    c.forget();
    h.queryClient.clear();
    c.ready();
    thread.resolve(page(2, [said(1)]));
    block.resolve({ block: blockSummary(3, 'done', { inputs: { firstSeq: 5, lastSeq: 5, count: 1 } }) });
    rename.resolve({ rev: 3, summary: summaryOf(ID), meta: detail(3).meta });
    await h.settle();
    expect(h.calls.map((call) => call.name)).toEqual([]);
    await pending;
    expect(h.queryClient.getQueryCache().getAll()).toEqual([]);
  });
});

describe('首读加入在途的那一轮', () => {
  it('ready 已经在读时，页面的首读只是等它，不另尾随一轮', async () => {
    const h = harness();
    h.coordinators.watch(ID);
    h.coordinators.ready();
    const loaded = h.coordinators.loadDetail(ID);
    (await h.take('detail')).resolve(detail(1));
    (await h.take('thread')).resolve(page(2, []));
    await loaded;
    await h.settle();
    expect(h.calls).toEqual([]);
  });
});

describe('给量测记录器看的轮次', () => {
  it('每一轮开始时问一次，结束时说读完了没有：读完、被新连接作废、读失败', async () => {
    const h = harness();
    h.coordinators.ready();
    const seen: string[] = [];
    h.coordinators.observe({
      asked: () => undefined,
      round: (name) => {
        seen.push(`start ${name}`);
        return (completed) => seen.push(`${completed ? 'done' : 'dropped'} ${name}`);
      },
    });
    h.coordinators.watch(ID);

    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(1));
    (await h.take('thread')).resolve(page(2, []));
    await h.settle();
    void h.coordinators.refresh(ID);
    await h.take('detail');
    h.coordinators.ready();
    const failing = await h.take('detail');
    failing.reject(new Error('lost'));
    await h.settle();

    expect(seen).toEqual([
      `start coordinator ${ID}`,
      `done coordinator ${ID}`,
      `start coordinator ${ID}`,
      `dropped coordinator ${ID}`,
      `start coordinator ${ID}`,
      `dropped coordinator ${ID}`,
    ]);
  });

  it('在途时又要读：不另开一轮，尾随的那一轮另问一次', async () => {
    const h = harness();
    const starts: string[] = [];
    h.coordinators.observe({
      asked: () => undefined,
      round: (name) => {
        starts.push(name);
        return () => undefined;
      },
    });
    h.coordinators.watch(ID);
    void h.coordinators.refresh(ID);
    const first = await h.take('detail');
    const latest = await h.take('thread');
    h.coordinators.poke();
    expect(starts).toEqual([`coordinator ${ID}`]);
    first.resolve(detail(1));
    latest.resolve(page(2, []));
    (await h.take('detail')).resolve(detail(3));
    await h.settle();
    expect(starts).toEqual([`coordinator ${ID}`, `coordinator ${ID}`]);
  });
});

describe('给量测记录器看的推送', () => {
  it('只有打开着的 Coordinator 的推送要了一轮补读才告诉它；没打开的不算', async () => {
    const h = harness();
    const asked: string[] = [];
    h.coordinators.observe({ asked: (name) => asked.push(name), round: () => undefined });
    const pushed = (id: string, rev: number) =>
      h.coordinators.updated({ type: 'coordinator.updated', rev, summary: summaryOf(id) });

    pushed('crd_other', 1);
    h.coordinators.watch(ID);
    pushed(ID, 2);
    pushed('crd_other', 3);

    expect(asked).toEqual([`coordinator ${ID}`]);
  });
});

describe('补读：推送漏掉时水位还能追上', () => {
  /** Loaded to #99 with the first fifty still unchecked: S stayed at 0. */
  async function loadedUnchecked(h: Harness) {
    void h.coordinators.refresh(ID);
    const first = await h.take('detail');
    const latest = await h.take('thread');
    first.resolve(detail(1, { lastSeq: 99, stableSeq: 0 }));
    latest.resolve(
      page(
        2,
        Array.from({ length: 99 }, (_, at) => said(at + 1)),
        { lastSeq: 99, stableSeq: 0 },
      ),
    );
    await h.settle();
  }

  it('页间水位推进、没有推送：自己再读一轮，重读第一页后 S 才到 100', async () => {
    const h = harness();
    await loadedUnchecked(h);
    expect(h.coordinators.thread(ID).verified).toBe(0);
    h.coordinators.watch(ID);
    h.coordinators.poke();
    const round = await h.take('detail');
    round.resolve(detail(3, { lastSeq: 99, stableSeq: 0 }));
    const one = await h.take('thread');
    expect(queryOf(one)).toMatchObject({ after: 0 });
    one.resolve(
      page(
        4,
        Array.from({ length: 50 }, (_, at) => said(at + 1)),
        { hasAfter: true, lastSeq: 99, stableSeq: 0 },
      ),
    );
    const two = await h.take('thread');
    expect(queryOf(two)).toMatchObject({ after: 50 });
    // Between the two pages #1 went into a block and #100 ended it.
    two.resolve(
      page(
        5,
        Array.from({ length: 49 }, (_, at) => said(at + 51)),
        { hasAfter: true, lastSeq: 100, stableSeq: 100 },
      ),
    );
    // No push at all: the higher watermark alone asks for another round.
    const next = await h.take('detail');
    expect(h.coordinators.thread(ID).verified).toBe(0);
    next.resolve(detail(6, { lastSeq: 100, stableSeq: 100 }));
    const again = await h.take('thread');
    expect(queryOf(again)).toMatchObject({ after: 0 });
    again.resolve(
      page(
        7,
        Array.from({ length: 100 }, (_, at) => said(at + 1, `m${at + 1}`, 1)),
        {
          blocks: [blockSummary(1, 'done')],
          lastSeq: 100,
          stableSeq: 100,
        },
      ),
    );
    await h.settle();
    expect(h.coordinators.thread(ID).verified).toBe(100);
    const first = threadEntries(h.coordinators.thread(ID))[0]!;
    expect(first.placement.inBatch).toBe(1);
    expect(shown(h).filter((seq) => seq === 1)).toEqual([1]);
  });

  it('页读失败时已验证水位不动，下一次补读接着做', async () => {
    const h = harness();
    await loadedUnchecked(h);
    const failed = h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(3, { lastSeq: 99, stableSeq: 99 }));
    (await h.take('thread')).reject(new Error('lost'));
    await expect(failed).rejects.toThrow('lost');
    expect(h.coordinators.thread(ID).verified).toBe(0);
    expect(shown(h)).toHaveLength(99);
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(4, { lastSeq: 99, stableSeq: 99 }));
    expect(queryOf(await h.take('thread'))).toMatchObject({ after: 0 });
  });
});

describe('超出每次约 1000 条的预算', () => {
  const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, at) => said(from + at));
  const slice = (call: Call, last: number, stable = last) => {
    const { after = 0, limit = 200 } = queryOf(call);
    const to = Math.min(last, after + limit);
    return page(100, many(after + 1, to), {
      hasBefore: after > 0,
      hasAfter: to < last,
      lastSeq: last,
      stableSeq: stable,
    });
  };

  /** 1,500 entries loaded and none of them checked yet. */
  async function long(h: Harness) {
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(1, { lastSeq: 1500, stableSeq: 0 }));
    (await h.take('thread')).resolve(page(2, many(1, 1500), { lastSeq: 1500, stableSeq: 0 }));
    await h.settle();
  }

  async function readRound(h: Harness, last: number, stable = last): Promise<CoordinatorThreadQuery[]> {
    const asked: CoordinatorThreadQuery[] = [];
    for (;;) {
      await h.settle();
      const at = h.calls.findIndex((call) => call.name === 'thread');
      if (at < 0) return asked;
      const [call] = h.calls.splice(at, 1);
      asked.push(queryOf(call!));
      call!.resolve(slice(call!, last, stable));
    }
  }

  it('读到预算就停，水位不动、历史还在；下一次补读从剩下的地方接着读，期间新增的也不落下', async () => {
    const h = harness();
    await long(h);
    h.coordinators.watch(ID);
    h.coordinators.poke();
    (await h.take('detail')).resolve(detail(3, { lastSeq: 1500, stableSeq: 1500 }));
    expect((await readRound(h, 1500)).map((query) => query.after)).toEqual([0, 200, 400, 600, 800]);
    expect(h.coordinators.thread(ID).verified).toBe(0);
    expect(shown(h)).toHaveLength(1500);

    // Ten more were written before the next catch-up, all still queued: the watermark stays at 1,500.
    h.coordinators.poke();
    (await h.take('detail')).resolve(detail(4, { lastSeq: 1510, stableSeq: 1500 }));
    expect((await readRound(h, 1510, 1500)).map((query) => query.after).slice(0, 3)).toEqual([1000, 1200, 1400]);
    // The round it resumed ended at 1,500: another one goes on to the new end by itself.
    (await h.take('detail')).resolve(detail(5, { lastSeq: 1510, stableSeq: 1500 }));
    await readRound(h, 1510, 1500);
    expect(h.coordinators.thread(ID).verified).toBe(1500);
    expect(shown(h)).toHaveLength(1510);
  });

  it('先读正在看的那一段，再从头补其余的', async () => {
    const h = harness();
    await long(h);
    h.coordinators.viewport(ID, { from: 1300, to: 1310, atEnd: false });
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(3, { lastSeq: 1500, stableSeq: 1500 }));
    // From what is in view to the end, then from the start, until the budget is spent.
    expect((await readRound(h, 1500)).map((query) => query.after)).toEqual([1299, 1499, 0, 200, 400, 600]);
  });
});

describe('首页', () => {
  const list = (rev: number, ...coordinators: CoordinatorSummary[]) => ({ rev, coordinators });

  it('旧列表不抹掉后到的新行，更高 rev 的推送保持最新', async () => {
    const h = harness();
    const loaded = h.coordinators.loadList();
    (await h.take('list')).resolve(list(1, summaryOf('crd_1')));
    await loaded;
    h.coordinators.watchList();
    h.coordinators.poke();
    const slow = await h.take('list');
    h.sync.applyPush({ type: 'coordinator.updated', rev: 5, summary: summaryOf('crd_2', { title: '别处新建的' }) });
    h.sync.applyPush({ type: 'coordinator.updated', rev: 6, summary: summaryOf('crd_1', { title: '改过名' }) });
    slow.resolve(list(4, summaryOf('crd_1', { title: '旧名' })));
    await h.settle();
    expect(h.coordinators.list()?.map((row) => [row.id, row.title])).toEqual([
      ['crd_1', '改过名'],
      ['crd_2', '别处新建的'],
    ]);
  });

  it('漏掉的新建在补读时出现', async () => {
    const h = harness();
    const loaded = h.coordinators.loadList();
    (await h.take('list')).resolve(list(1));
    await loaded;
    h.coordinators.watchList();
    h.coordinators.poke();
    (await h.take('list')).resolve(list(2, summaryOf('crd_9')));
    await h.settle();
    expect(h.coordinators.list()?.map((row) => row.id)).toEqual(['crd_9']);
  });

  it('没在看的首页不补读', async () => {
    const h = harness();
    const release = h.coordinators.watchList();
    release();
    h.coordinators.poke();
    await h.settle();
    expect(h.calls).toEqual([]);
  });
});

describe('命令的回包', () => {
  async function opened(h: Harness) {
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(1, {}, { title: '原名' }));
    (await h.take('thread')).resolve(page(2, []));
    await h.settle();
  }

  it('发话的回执按 seq 合进 Thread，再用新读确认归属', async () => {
    const h = harness();
    await opened(h);
    const sent = h.coordinators.send(ID, '  话\n');
    const call = await h.take('send');
    // Without files the words go alone (the client leaves `attachments` out of the body).
    expect(call.args).toEqual([ID, '  话\n', []]);
    call.resolve({ rev: 3, entry: said(1, '  话\n') });
    await sent;
    expect(shown(h)).toEqual([1]);
    (await h.take('detail')).resolve(detail(4, { lastSeq: 1, stableSeq: 0 }));
    (await h.take('thread')).resolve(page(5, [said(1, '  话\n')], { lastSeq: 1, stableSeq: 0 }));
    await h.settle();
    expect(shown(h)).toEqual([1]);
  });

  it('发给 Worker、交回、打断和归档的回执按 seq 合进 Thread，再读一次确认', async () => {
    const h = harness();
    await opened(h);
    const sent = h.coordinators.send(ID, '  话\n', [], { to: 'builder', via: 'session' });
    const call = await h.take('send');
    expect(call.args).toEqual([ID, '  话\n', [], { to: 'builder', via: 'session' }]);
    const held = [userTalks(1, AT, 'builder', '  话\n', true)];
    call.resolve({ rev: 3, entry: held[0] });
    // The page reads whom the words went to off the entry (web.md P8).
    expect(await sent).toEqual(held[0]);
    expect(shown(h)).toEqual([1]);
    (await h.take('detail')).resolve(detail(4, { lastSeq: 1, stableSeq: 0 }));
    (await h.take('thread')).resolve(page(5, [...held], { lastSeq: 1, stableSeq: 0 }));
    await h.settle();
    for (const [name, run] of [
      ['handBack', () => h.coordinators.handBack(ID, 'builder')],
      ['interrupt', () => h.coordinators.interruptWorker(ID, 'builder')],
      ['archive', () => h.coordinators.archiveWorker(ID, 'builder')],
    ] as const) {
      const done = run();
      const action = await h.take(name);
      expect(action.args).toEqual(name === 'handBack' ? [ID, 'builder', true] : [ID, 'builder']);
      const seq = held.length + 1;
      const record = systemEvent(seq, AT, {
        event: name === 'archive' ? 'worker_archived' : name === 'interrupt' ? 'interrupt_requested' : 'handed_back',
        worker: 'builder',
      });
      held.push(record);
      action.resolve({ rev: 10 + seq, entry: record });
      await done;
      expect(shown(h)).toEqual(held.map((entry) => entry.seq));
      (await h.take('detail')).resolve(detail(20 + seq, { lastSeq: seq, stableSeq: 0 }));
      (await h.take('thread')).resolve(page(21 + seq, [...held], { lastSeq: seq, stableSeq: 0 }));
      await h.settle();
    }
  });

  it('带批注的话：回执一到就进那几版已发的批注；没读过的版本不凭空写；取消后重读', async () => {
    const h = harness();
    await opened(h);
    const read = queryKeys.coordinatorAnnotations(ID, 'A3-2');
    const other = queryKeys.coordinatorAnnotations(ID, 'A4-1');
    const before = { entry: 1, at: AT, quote: '旧的一段', text: '旧的' };
    h.queryClient.setQueryData(read, { annotations: [before] });
    const refs = [
      { to: 'A3-2', quote: '一次回填完', text: '分批做' },
      { to: 'A4-1', quote: '没读过的版本', text: '好' },
      { to: 'A3-2', quote: '空的 q', text: '返回空列表' },
      { to: 'A3-2', spot: { rect: { x: 0, y: 0, w: 1, h: 0.5 }, shot: null }, text: '这一半不要' },
    ];
    const words = userPoints(userSays(2, AT, ''), refs);
    const sent = h.coordinators.send(ID, '', [], { refs });
    const call = await h.take('send');
    expect(call.args).toEqual([ID, '', [], { refs }]);
    call.resolve({ rev: 3, entry: words });
    await sent;
    expect(h.queryClient.getQueryData(read)).toEqual({
      annotations: [
        before,
        { entry: 2, at: AT, quote: '一次回填完', item: null, file: null, spot: null, text: '分批做', images: [] },
        { entry: 2, at: AT, quote: '空的 q', item: null, file: null, spot: null, text: '返回空列表', images: [] },
        { entry: 2, at: AT, quote: null, item: null, file: null, spot: refs[3]!.spot, text: '这一半不要', images: [] },
      ],
    });
    expect(h.queryClient.getQueryData(other)).toBeUndefined();
    h.queryClient.setQueryData(read, h.queryClient.getQueryData(read));
    expect(h.queryClient.getQueryState(read)!.isInvalidated).toBe(false);
    const done = h.coordinators.cancelMessage(ID, 2);
    (await h.take('cancel')).resolve({ rev: 8, entry: words });
    await done;
    expect(h.queryClient.getQueryState(read)!.isInvalidated).toBe(true);
  });

  it('验收页上写着「你上次说」：提了意见、点了 LGTM、取消发送，这个 Coordinator 的页都要再读', async () => {
    const h = harness();
    await opened(h);
    const page = queryKeys.coordinatorPage(ID, 'A9-2');
    const others = queryKeys.coordinatorPage('crd_2', 'A9-2');
    const stale = () => [page, others].map((key) => h.queryClient.getQueryState(key)!.isInvalidated);
    const say = async (seq: number, target: Parameters<typeof h.coordinators.send>[3]) => {
      for (const key of [page, others]) h.queryClient.setQueryData(key, { said: [] });
      const sent = h.coordinators.send(ID, '', [], target);
      (await h.take('send')).resolve({ rev: 2 + seq, entry: userSays(seq, AT, '') });
      await sent;
      return stale();
    };
    expect(await say(2, { refs: [{ to: 'A9-1', item: 'C5', text: '太长' }] })).toEqual([true, false]);
    expect(await say(3, { review: [{ artifact: 'A9-1', verdict: 'lgtm' }] })).toEqual([true, false]);
    expect(await say(4, { to: 'builder' })).toEqual([false, false]);
    const done = h.coordinators.cancelMessage(ID, 3);
    (await h.take('cancel')).resolve({ rev: 9, entry: userSays(3, AT, '') });
    await done;
    expect(stale()).toEqual([true, false]);
  });

  it('取消发送：回执里的 entry 换掉原来那条；晚了一步也再读一次，显示最新的样子', async () => {
    const h = harness();
    await opened(h);
    const words = userSays(1, AT, '不要了');
    const sent = h.coordinators.send(ID, '不要了');
    (await h.take('send')).resolve({ rev: 3, entry: words });
    await sent;
    (await h.take('detail')).resolve(detail(4, { lastSeq: 1, stableSeq: 0 }));
    (await h.take('thread')).resolve(page(5, [words], { lastSeq: 1, stableSeq: 0 }));
    await h.settle();
    const late = h.coordinators.cancelMessage(ID, 1);
    const refused = expect(late).rejects.toThrow('late');
    const call = await h.take('cancel');
    expect(call.args).toEqual([ID, 1]);
    call.reject(new Error('late'));
    await refused;
    (await h.take('detail')).resolve(detail(6, { lastSeq: 1, stableSeq: 0 }));
    (await h.take('thread')).resolve(page(7, [userSays(1, AT, '不要了', 1)], { lastSeq: 1, stableSeq: 0 }));
    await h.settle();
    const first = () => threadEntries(h.coordinators.thread(ID))[0]!;
    expect(first().placement.inBatch).toBe(1);
    const done = h.coordinators.cancelMessage(ID, 1);
    const heldDetail = { kind: 'cancelled' as const, at: AT };
    const entry = { ...words, placement: { ...words.placement, held: 'dropped' as const, heldDetail } };
    (await h.take('cancel')).resolve({ rev: 8, entry });
    expect(await done).toEqual(entry);
    expect(first().placement.heldDetail).toEqual(heldDetail);
  });

  describe('取消带批注的话，告诉批注的草稿', () => {
    const refs = [{ to: 'A3-2', quote: '一次回填完', text: '分批做' }];
    const words = userPoints(userSays(1, AT, '一句'), refs);
    const gone = {
      ...words,
      placement: { ...words.placement, held: 'dropped' as const, heldDetail: { kind: 'cancelled' as const, at: AT } },
    };
    const read = queryKeys.coordinatorAnnotations(ID, 'A3-2');
    const kept = { entry: 7, at: AT, quote: '别的消息', text: '还在' };

    /** Cancels message 1; what the drafts are told. */
    async function cancelling() {
      const h = harness();
      await opened(h);
      h.queryClient.setQueryData(read, { annotations: [kept, { entry: 1, at: AT, ...refs[0]! }] });
      const taken: unknown[] = [];
      const done = h.coordinators.cancelMessage(ID, 1, (entry) => taken.push(entry));
      done.catch(() => undefined);
      return { h, taken, done, call: await h.take('cancel') };
    }
    /** What a round of reading brings after the command. */
    async function reads(h: Harness, rev: number, entry: CoordinatorThreadPage['entries'][number]) {
      (await h.take('detail')).resolve(detail(rev, { lastSeq: 1, stableSeq: 0 }));
      (await h.take('thread')).resolve(page(rev + 1, [entry], { lastSeq: 1, stableSeq: 0 }));
      await h.settle();
    }

    it('成了：告诉一次，已发的里不再有它', async () => {
      const { h, taken, done, call } = await cancelling();
      call.resolve({ rev: 3, entry: gone });
      await done;
      expect(taken).toEqual([gone]);
      expect(h.queryClient.getQueryData(read)).toEqual({ annotations: [kept] });
      await reads(h, 4, gone);
      expect(taken).toHaveLength(1);
    });

    it('晚了一步，消息已经送出：不告诉，已发的还是已发', async () => {
      const { h, taken, done, call } = await cancelling();
      call.reject(new ApiError(409, 'coordinator_message_already_sent', 'the message was already sent'));
      await expect(done).rejects.toThrow();
      await reads(h, 4, userPoints(userSays(1, AT, '一句', 1), refs));
      expect(taken).toEqual([]);
      expect(h.queryClient.getQueryData(read)).toEqual({ annotations: [kept, { entry: 1, at: AT, ...refs[0]! }] });
    });

    it('没收到答复：Thread 读回来是取消了的，这时才告诉；还排着就不告诉', async () => {
      const { h, taken, done, call } = await cancelling();
      call.reject(new ApiError(0, 'outcome_unknown', '连接断了'));
      await expect(done).rejects.toThrow();
      // Too long for a page: what is put back is read in full.
      const cut = { truncated: true as const, content: { ...gone.content, text: '一' } };
      await reads(h, 4, { ...words, ...cut } as never);
      expect(taken).toEqual([]);
      void h.coordinators.refresh(ID);
      await reads(h, 6, { ...gone, ...cut } as never);
      (await h.take('entry')).resolve({ rev: 8, entry: gone, blocks: [] });
      await h.settle();
      expect(taken).toEqual([gone]);
      expect(h.queryClient.getQueryData(read)).toEqual({ annotations: [kept] });
    });

    it('答复到之前退出了登录：不告诉下一个账号的草稿', async () => {
      const { h, taken, done, call } = await cancelling();
      h.coordinators.forget();
      call.resolve({ rev: 3, entry: gone });
      await done;
      expect(taken).toEqual([]);
    });

    it('答复到之前换了连接：仍然告诉', async () => {
      const { h, taken, done, call } = await cancelling();
      h.coordinators.ready();
      call.resolve({ rev: 3, entry: gone });
      await done;
      expect(taken).toEqual([gone]);
    });
  });

  it('重新读取配置，回包里的 meta 直接写进缓存，再读一次全貌', async () => {
    const h = harness();
    await opened(h);
    const choice = { agent: 'claude' as const, model: 'claude-opus-5-5', effort: null };
    const saved = h.coordinators.reloadPreference(ID);
    const call = await h.take('reload');
    expect(call.args).toEqual([ID]);
    const meta = { ...detail(9).meta, defaults: { router: choice, default: choice } };
    call.resolve({ rev: 9, summary: summaryOf(ID, { title: '原名' }), meta, dropped: ['guidelines'] });
    expect(await saved).toEqual(['guidelines']);
    expect(h.coordinators.detail(ID)?.detail.meta.defaults).toEqual(meta.defaults);
    expect(h.calls.map((each) => each.name)).toContain('detail');
  });

  it('换代之后才到的回包不写缓存，靠重读确认；命令不补发', async () => {
    const h = harness();
    await opened(h);
    const renamed = h.coordinators.rename(ID, '新名');
    const call = await h.take('rename');
    h.coordinators.ready();
    call.resolve({ rev: 9, summary: summaryOf(ID, { title: '新名' }), meta: detail(9).meta });
    await renamed;
    expect(h.coordinators.detail(ID)?.detail.summary.title).toBe('原名');
    expect(h.calls.map((each) => each.name)).toContain('detail');
    expect(h.calls.map((each) => each.name)).not.toContain('rename');
  });
});

describe('列表里结束之前读一次', () => {
  const at = (n: number) => new Date(Date.parse(AT) + n * 60_000).toISOString();
  const facts = (fields: Partial<CoordinatorDetail>) => detail(5, fields);

  it('给出 Worker 的状态、Coordinator 忙不忙和提醒；不写缓存，也不接着读 Thread', async () => {
    const h = harness();
    void h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(1, {}, { title: '原名' }));
    (await h.take('thread')).resolve(page(2, []));
    await h.settle();
    const held = h.coordinators.detail(ID);
    const reminder = { id: 'R1', dueAt: at(30), text: '看 CI', createdAt: AT };
    const views = [worker('api', working(AT)), worker('docs', idle(AT))];
    const reading = h.coordinators.endFacts(ID);
    (await h.take('detail')).resolve(facts({ workers: views, workerStates: views, reminders: [reminder] }));
    const read = await reading;
    expect(read.workers.map((each) => [each.name, each.state?.state])).toEqual([
      ['api', 'working'],
      ['docs', 'idle'],
    ]);
    expect(read).toMatchObject({ routerBusy: false, reminders: [reminder] });
    await h.settle();
    expect(h.coordinators.detail(ID)).toBe(held);
    expect(h.calls).toEqual([]);
  });

  it('正在处理、有排着的话都算忙；没打开过的也能读，读完不留缓存；读不到就抛出', async () => {
    const h = harness();
    const { router } = detail(1);
    for (const [change, routerBusy] of [
      [{ state: 'processing' }, true],
      [{ pending: { count: 2 } }, true],
      [{}, false],
    ] as const) {
      const reading = h.coordinators.endFacts(ID);
      (await h.take('detail')).resolve(facts({ router: { ...router, ...change } }));
      expect((await reading).routerBusy).toBe(routerBusy);
    }
    expect(h.coordinators.detail(ID)).toBeUndefined();
    const reading = h.coordinators.endFacts(ID);
    (await h.take('detail')).reject(new Error('连不上'));
    await expect(reading).rejects.toThrow('连不上');
  });
});

describe('Worker 会话的补读', () => {
  const call = (sessionId: string, id: number, state: 'running' | 'done', updatedAt: string): Item => ({
    id,
    sessionId,
    seq: null,
    createdAt: AT,
    updatedAt,
    kind: 'tool_call',
    toolUseId: `tu_${id}`,
    name: 'Bash',
    summary: 'pnpm test',
    state,
  });

  it('旧 item 的最后一次更新漏了：补读时原位改掉，只出现一次；同数字 ID 的别的会话不动', async () => {
    const h = harness();
    const early = '2026-12-03T07:00:00.000Z';
    const late = '2026-12-03T07:05:00.000Z';
    const items = (sessionId: string, from: number, to: number, state: 'running' | 'done') =>
      Array.from({ length: to - from + 1 }, (_, at) => call(sessionId, from + at, state, early));
    const search = queryKeys.timeline('as_search');
    h.queryClient.setQueryData<Timeline>(search, {
      items: items('as_search', 7, 260, 'running'),
      hasOlder: true,
      turnsBefore: 1,
    });
    h.queryClient.setQueryData<Timeline>(queryKeys.timeline('as_other'), {
      items: items('as_other', 7, 7, 'running'),
      hasOlder: false,
      turnsBefore: 0,
    });
    h.coordinators.watchSession('as_search');
    h.coordinators.poke();
    const newest = await h.take('listItems');
    expect(newest.args).toEqual(['as_search', { limit: 200 }]);
    newest.resolve({ items: items('as_search', 61, 260, 'running'), hasMore: true, turnsBefore: 2 });
    const older = await h.take('listItems');
    expect(older.args).toEqual(['as_search', { limit: 200, before: 61 }]);
    older.resolve({
      items: [call('as_search', 7, 'done', late), ...items('as_search', 8, 60, 'running')],
      hasMore: true,
      turnsBefore: 1,
    });
    await h.settle();
    const held = h.queryClient.getQueryData<Timeline>(search)!;
    expect(held.items.filter((item) => item.id === 7)).toMatchObject([{ state: 'done' }]);
    expect(h.queryClient.getQueryData<Timeline>(queryKeys.timeline('as_other'))!.items).toMatchObject([
      { state: 'running' },
    ]);
    expect(h.calls).toEqual([]);
  });

  it('同一会话正在补读就合并，晚到的触发尾随一轮', async () => {
    const h = harness();
    h.queryClient.setQueryData<Timeline>(queryKeys.timeline('as_a'), {
      items: [call('as_a', 1, 'running', AT)],
      hasOlder: false,
      turnsBefore: 0,
    });
    h.coordinators.watchSession('as_a');
    h.coordinators.poke();
    const first = await h.take('listItems');
    h.coordinators.poke();
    h.coordinators.poke();
    await h.settle();
    expect(h.calls).toEqual([]);
    first.resolve({ items: [call('as_a', 1, 'running', AT)], hasMore: false, turnsBefore: 0 });
    (await h.take('listItems')).resolve({ items: [call('as_a', 1, 'done', AT)], hasMore: false, turnsBefore: 0 });
    await h.settle();
    expect(h.calls).toEqual([]);
  });
});

describe('发话已经落库、回执正文读断（直连）', () => {
  it('不知道送到没有：随后的重读带出那一条，靠编号认出来，不再发第二次', async () => {
    const stored: ReturnType<typeof userSays>[] = [];
    let posts = 0;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    const api = createApiClient({
      fetch: async (path, init) => {
        if (init?.method === 'POST') {
          posts += 1;
          const { text, sendId } = JSON.parse(init.body as string) as { text: string; sendId: string };
          stored.push({ ...userSays(1, AT, text), sendId });
          const cut = new ReadableStream({ pull: (c) => c.error(new TypeError('network error')) });
          return new Response(cut, { status: 201 });
        }
        const lastSeq = stored.at(-1)?.seq ?? null;
        const marks = { lastSeq, stableSeq: lastSeq === null ? null : 0 };
        if (path.includes('/thread'))
          return json({ rev: 5, entries: stored, blocks: [], hasBefore: false, hasAfter: false, ...marks });
        return json(overviewFixture({ ...detailOf(summaryOf(ID), marks), rev: 5 }));
      },
    });
    const sync = new ServerSync(new QueryClient(), api);
    sync.coordinators.watch(ID);
    const timers = new Set<() => void>();
    const outbox = createOutbox({
      deliver: (id, row, signal) => sync.coordinators.deliver(id, row, signal),
      clock: {
        now: () => 0,
        after: (_, run) => {
          timers.add(run);
          return () => timers.delete(run);
        },
      },
      connection: { downSince: () => undefined, watch: () => () => {} },
      surelyUnsent: () => false,
      storage: () => undefined,
      newId: () => 'send-1',
    });
    const words = '  CLI 也要能搜  ';
    outbox.send(ID, { text: words, attachments: [] });
    // No answer: it may have arrived, and waits to go again.
    await expect.poll(() => outbox.rows(ID)).toMatchObject([{ state: 'waiting', left: true, text: words }]);
    const read = () => threadEntries(sync.coordinators.thread(ID));
    await expect.poll(() => read().map((entry) => entry.content)).toEqual([{ text: words }]);
    outbox.settle(ID, read());
    expect(outbox.rows(ID)).toEqual([]);
    for (const run of [...timers]) run();
    expect(posts).toBe(1);
  });
});

it('推送首轮立即读，每秒最多一次，最后一次必读，命令和重连无需等', async () => {
  vi.useFakeTimers();
  const h = harness();
  const c = h.coordinators;
  c.watch(ID);
  let rev = 0;
  const push = () => c.updated({ type: 'coordinator.updated', rev: ++rev, summary: summaryOf(ID) });
  const finish = async () => {
    (await h.take('detail')).resolve(detail(++rev));
    if (h.calls.some((call) => call.name === 'thread')) (await h.take('thread')).resolve(page(rev, []));
    await h.settle();
  };
  try {
    push();
    await finish();
    for (let i = 0; i < 2; i++) {
      push();
      await vi.advanceTimersByTimeAsync(999);
      push();
      expect(h.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await finish();
    }
    push();
    const command = c.rename(ID, 'new');
    (await h.take('rename')).resolve({ rev: ++rev, summary: summaryOf(ID, { title: 'new' }) });
    await command;
    await finish();
    c.ready();
    await finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.calls).toEqual([]);
  } finally {
    c.dispose();
    vi.useRealTimers();
  }
});

it('任意变化、命令、迟到的读取和重连后，已保存的摘要值对应缓存，补读等于全读', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom('change', 'push', 'start', 'finish', 'rename', 'ready', 'read'), {
        minLength: 5,
        maxLength: 32,
      }),
      async (steps) => {
        let rev = 0;
        let title = '0';
        let goal = '0';
        const snapshot = () => {
          const d = detail(++rev, {}, { title });
          return { ...d, status: { ...d.status, goal }, meta: { ...d.meta, title } };
        };
        const requests: (() => void)[] = [];
        let delay = false;
        const api = {
          getCoordinator: async (_id, have) => {
            const result = overviewView(snapshot(), have);
            if (delay) await new Promise<void>((resolve) => requests.push(resolve));
            return result;
          },
          getCoordinatorThread: async () => page(++rev, []),
          renameCoordinator: async (_id, next) => {
            title = next;
            const { rev, summary, meta } = snapshot();
            return { rev, summary, meta };
          },
        } satisfies Partial<CoordinatorApi>;
        const c = new CoordinatorSync(new QueryClient(), api as unknown as CoordinatorApi, async () => {});
        const pending: Promise<unknown>[] = [];
        await c.confirmOverview(ID);
        for (const step of steps) {
          if (step === 'change') goal = String(++rev);
          if (step === 'push') {
            title = String(++rev);
            c.updated({ type: 'coordinator.updated', rev: ++rev, summary: summaryOf(ID, { title }) });
            expect(c.detail(ID)!.digests.summary).toBeUndefined();
          }
          if (step === 'start') {
            delay = true;
            pending.push(c.confirmOverview(ID).catch((error) => expect(error).toBeInstanceOf(CancelledError)));
            delay = false;
          }
          if (step === 'finish') requests.pop()?.();
          if (step === 'ready') c.ready();
          if (step === 'rename') {
            delay = true;
            await c.rename(ID, String(++rev));
            expect(c.detail(ID)!.digests.meta).toBeUndefined();
            delay = false;
          }
          if (step === 'read') await c.confirmOverview(ID);
          const held = c.detail(ID)!;
          const actual = await overviewView(held.detail);
          expect(actual.digests).toMatchObject(held.digests);
        }
        requests.reverse().forEach((release) => release());
        await Promise.all(pending);
        await c.confirmOverview(ID);
        const held = c.detail(ID)!;
        expect(held.detail).toEqual({ ...snapshot(), rev: held.detail.rev });
        expect(held.digests).toEqual((await overviewView(held.detail)).digests);
        c.dispose();
      },
    ),
    { seed: 20261217, numRuns: 60 },
  );
});

describe('工作页的消息回收', () => {
  const messages = (from: number, last: number) =>
    Array.from({ length: last - from + 1 }, (_, i) => said(i + from, 'a', 1));
  async function receive(h: Harness, from: number, last: number) {
    const reading = h.coordinators.refresh(ID);
    const marks = { stableSeq: last, lastSeq: last };
    (await h.take('detail')).resolve(detail(last, marks));
    const call = await h.take('thread');
    call.resolve(page(last, messages(from, last), { ...marks, hasBefore: from > 1 }));
    await reading;
    return queryOf(call);
  }

  it('留着的页面收掉远处的历史；丢掉页面后只留末尾', async () => {
    const h = harness();
    const c = h.coordinators;
    const drop = c.keep(ID, Object.assign(new EventTarget(), { visibilityState: 'visible' }));
    const leave = c.watch(ID);
    await receive(h, 1, 200);
    c.viewport(ID, { from: 51, to: 60, atEnd: false });
    leave();
    expect(shown(h)[0]).toBe(26);
    await receive(h, 201, 250);
    expect(shown(h)).toContain(51);
    drop();
    expect(shown(h)).toHaveLength(50);
  });

  it('后台收到推送每 30 秒至多读一次；网页藏起来不读，回到前台补读，放掉后不读', async () => {
    vi.useFakeTimers();
    const h = harness();
    const c = h.coordinators;
    const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const drop = c.keep(ID, tab);
    const push = (rev: number) => c.updated({ type: 'coordinator.updated', rev, summary: summaryOf(ID) });
    try {
      push(1);
      (await h.take('detail')).resolve(detail(1, { lastSeq: 1, stableSeq: 1 }));
      (await h.take('thread')).resolve(page(1, [said(1)], { lastSeq: 1, stableSeq: 1 }));
      await h.settle();
      push(2);
      await vi.advanceTimersByTimeAsync(29999);
      expect(h.calls.filter((call) => call.name === 'detail')).toHaveLength(0);
      tab.visibilityState = 'hidden';
      await vi.advanceTimersByTimeAsync(1);
      push(3);
      expect(h.calls.filter((call) => call.name === 'detail')).toHaveLength(0);
      tab.visibilityState = 'visible';
      tab.dispatchEvent(new Event('visibilitychange'));
      await h.take('detail');
      drop();
      push(4);
      await vi.advanceTimersByTimeAsync(30000);
      expect(h.calls.filter((call) => call.name === 'detail')).toHaveLength(0);
    } finally {
      drop();
      vi.useRealTimers();
    }
  });

  it('到 200 不动，最后一个人离开才收；后台再读也收', async () => {
    const h = harness();
    const a = h.coordinators.watch(ID);
    const b = h.coordinators.watch(ID);
    await receive(h, 1, 200);
    h.coordinators.backToLatest(ID);
    expect(shown(h)).toHaveLength(200);
    a();
    expect(shown(h)).toHaveLength(200);
    b();
    expect(shown(h)).toHaveLength(50);
    await receive(h, 201, 250);
    expect(shown(h)).toEqual(messages(201, 250).map((e) => e.seq));
  });

  it('贴底时一批来了 190 条，先保护旧画面，跟到新末尾后再收', async () => {
    const h = harness();
    const c = h.coordinators;
    c.watch(ID);
    await receive(h, 1, 50);
    c.viewport(ID, { from: 40, to: 50, atEnd: true });
    await receive(h, 51, 240);
    expect(shown(h)).toContain(40);
    c.viewport(ID, { from: 230, to: 240, atEnd: true });
    expect(shown(h)).toEqual(messages(191, 240).map((e) => e.seq));
  });

  it('看着旧消息收进新消息，缺口从两边补，回到最新立即放掉历史', async () => {
    const h = harness();
    const c = h.coordinators;
    c.watch(ID);
    await receive(h, 1, 100);
    c.viewport(ID, { from: 1, to: 20, atEnd: false });
    await receive(h, 101, 300);
    await receive(h, 301, 400);
    expect(c.thread(ID).segments).toEqual([
      { from: 1, to: 100, tail: false },
      { from: 351, to: 400, tail: true },
    ]);
    const upper = c.loadGap(ID, 100);
    const lower = c.loadGapEnd(ID, 351);
    for (const [from, query] of [
      [101, { after: 100 }],
      [301, { before: 351 }],
    ] as const) {
      const call = await h.take('thread');
      expect(queryOf(call)).toEqual(query);
      call.resolve(
        page(400, messages(from, from + 49), { lastSeq: 400, stableSeq: 400, hasBefore: true, hasAfter: true }),
      );
    }
    await Promise.all([upper, lower]);
    expect(c.thread(ID).entries.size).toBe(250);
    c.backToLatest(ID);
    expect(shown(h)).toHaveLength(50);
  });

  it('排着的输入即使早于睡醒后读到的一页，切走也不能扔', async () => {
    const h = harness();
    const release = h.coordinators.watch(ID);
    await receive(h, 1, 50);
    const reading = h.coordinators.refresh(ID);
    (await h.take('detail')).resolve(detail(51, { stableSeq: 50, lastSeq: 51 }));
    (await h.take('thread')).resolve(
      page(51, [userSays(51, AT, '排队')], { lastSeq: 51, stableSeq: 50, hasBefore: true }),
    );
    await reading;
    await receive(h, 1001, 1050);
    release();
    expect(shown(h)).toContain(51);
    expect(shown(h)).toContain(1050);
  });

  it('睡醒时直接换最新一页，核对过的历史仍在，中间没有一刻丢了末尾', async () => {
    const h = harness();
    h.coordinators.watch(ID);
    await receive(h, 1, 50);
    h.coordinators.viewport(ID, { from: 3, to: 20, atEnd: false });
    const tails: boolean[] = [];
    const stop = h.queryClient
      .getQueryCache()
      .subscribe(() => tails.push(h.coordinators.thread(ID).segments.some((s) => s.tail)));
    expect(await receive(h, 1001, 1050)).toEqual({});
    stop();
    expect(tails).not.toContain(false);
    expect(h.calls).toHaveLength(0);
    expect(shown(h)).toHaveLength(100);
    expect(h.coordinators.thread(ID).verified).toBe(1050);
  });
});
