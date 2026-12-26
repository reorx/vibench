import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CancelledError,
  onlineManager,
  QueryClient,
  QueryObserver,
  InfiniteQueryObserver,
} from '@tanstack/react-query';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { ApiError, createApiClient, OutcomeUnknownError } from '../src/lib/api/client.ts';
import type { DeckIssuesResponse } from '../src/lib/api/types.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import { issue } from '../src/storybook/fixtures.ts';

const s = deckExample();
const tick = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-01-01'));
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

function setup() {
  const api = createApiClient({
    fetch: async (path) => {
      throw Error(path);
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sync = new ServerSync(client, api);
  const { deck } = sync;
  const login = (id: string) => client.setQueryData(queryKeys.me, { id, username: id });
  login('one');
  const read = deck.read;
  return { api, client, sync, deck, read, login };
}

it('Deck 客户端按原文传递 12 个请求，范围、分页、路径转义、取消信号和移列白名单', async () => {
  const calls: [string, string, unknown][] = [];
  const signal = new AbortController().signal;
  const signals: (AbortSignal | null | undefined)[] = [];
  const api = createApiClient({
    fetch: async (url, options) => {
      signals.push(options?.signal);
      calls.push([options!.method!, url, options?.body ? JSON.parse(String(options.body)) : undefined]);
      return Response.json({});
    },
  });
  await api.getDeckProjects(signal);
  await api.listDeckIssues({ group: 'closed', projectId: 'a', cursor: 'x&y', limit: 2 }, signal);
  await api.getDeckIssue('i/d', { before: 9 }, signal);
  await api.listDeckCoordinators({}, signal);
  await api.getDeckAttention({ projectId: 'a' }, signal);
  await api.getDeckIssueEvents({}, signal);
  await api.getDeckStats({}, signal);
  await api.createDeckIssue(s.create);
  await api.updateDeckIssue('i/d', s.edit);
  await api.setDeckPlanned('i/d', s.planned);
  await api.setDeckState('i/d', s.close);
  await api.startDeck(s.start);
  await api.moveIssue('i', 'todo');
  expect(calls).toEqual([
    ['GET', '/api/deck/projects', undefined],
    ['GET', '/api/deck/issues?group=closed&projectId=a&cursor=x%26y&limit=2', undefined],
    ['GET', '/api/deck/issues/i%2Fd?before=9', undefined],
    ['GET', '/api/deck/coordinators', undefined],
    ['GET', '/api/deck/attention?projectId=a', undefined],
    ['GET', '/api/deck/issue-events', undefined],
    ['GET', '/api/deck/stats', undefined],
    ['POST', '/api/deck/issues', s.create],
    ['PATCH', '/api/deck/issues/i%2Fd', s.edit],
    ['PUT', '/api/deck/issues/i%2Fd/planned', s.planned],
    ['PUT', '/api/deck/issues/i%2Fd/state', s.close],
    ['POST', '/api/deck/start', s.start],
    ['POST', '/api/issues/i/move', { categoryId: 'todo' }],
  ]);
  expect(signals.slice(0, 7).every((held) => held === signal)).toBe(true);
});

it('切范围中止旧读，独立失败、成功空、后台失败保留内容，重连丢弃晚到的首读', async () => {
  const { client, api, read, sync } = setup();
  await sync.afterReady([]);
  const old = Promise.withResolvers<typeof s.stats>();
  const pending = Promise.withResolvers<typeof s.stats>();
  const stats = vi
    .spyOn(api, 'getDeckStats')
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ ...s.stats, rows: [] });
  vi.spyOn(api, 'getDeckAttention').mockRejectedValue(new ApiError(503, 'oops', '失败'));
  vi.spyOn(api, 'listDeckCoordinators').mockResolvedValue(s.coordinators);
  const a = new QueryObserver(client, read.stats(null));
  const stop = a.subscribe(() => {});
  a.setOptions(read.stats('b'));
  expect(stats.mock.calls[0]![1]?.aborted).toBe(true);
  expect(a.getCurrentResult().data).toBeUndefined();
  const b = new QueryObserver(client, read.attention('b'));
  const c = new QueryObserver(client, read.coordinators('b'));
  const off = [b.subscribe(() => {}), c.subscribe(() => {})];
  await tick();
  expect(b.getCurrentResult().isError).toBe(true);
  expect(c.getCurrentResult().data).toEqual(s.coordinators);
  await sync.afterReady([]);
  await tick();
  old.resolve(s.stats);
  pending.resolve(s.stats);
  await tick();
  expect(a.getCurrentResult().data?.rows).toEqual([]);
  stats.mockRejectedValue(new ApiError(503, 'oops', '断线'));
  await a.refetch();
  expect(a.getCurrentResult()).toMatchObject({ isRefetchError: true, data: { rows: [] } });
  stop();
  off.forEach((f) => f());
  client.clear();
});

it('通道第一次就绪：在途的首读留下，正在看的到了之后再读一次，提前读的不再读；期间的推送也不丢掉它', async () => {
  const { client, api, read, sync } = setup();
  const first = Promise.withResolvers<typeof s.stats>();
  const stats = vi
    .spyOn(api, 'getDeckStats')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ ...s.stats, rows: [] });
  const ahead = Promise.withResolvers<typeof s.attention>();
  const attention = vi.spyOn(api, 'getDeckAttention').mockReturnValueOnce(ahead.promise);
  const projects = vi.spyOn(api, 'getDeckProjects').mockResolvedValue(s.projects);
  await client.prefetchQuery(read.projects());
  const watched = new QueryObserver(client, read.stats(null));
  const seen: unknown[] = [];
  const off = watched.subscribe(({ data }) => data && seen.push(data.rows));
  void client.prefetchQuery(read.attention(null));

  await sync.afterReady([]);
  sync.applyPush(s.change);
  await tick();
  expect(stats).toHaveBeenCalledTimes(1);
  first.resolve(s.stats);
  ahead.resolve(s.attention);
  await tick();
  expect(seen[0]).toEqual(s.stats.rows);
  expect(watched.getCurrentResult().data?.rows).toEqual([]);
  expect(stats).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(read.attention(null).queryKey)).toEqual(s.attention);
  expect(attention).toHaveBeenCalledTimes(1);
  // Read before the channel was there and not looked at: read again when it is.
  expect(projects).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(read.projects().queryKey)?.isInvalidated).toBe(true);
  off();
  client.clear();
});

it('首读失败了：不当成要补读的，失败照样说出来', async () => {
  const { client, api, read, sync } = setup();
  const first = Promise.withResolvers<typeof s.stats>();
  const stats = vi
    .spyOn(api, 'getDeckStats')
    .mockReturnValueOnce(first.promise)
    .mockRejectedValue(new ApiError(503, 'oops', '失败'));
  const watched = new QueryObserver(client, read.stats(null));
  const off = watched.subscribe(() => {});
  await sync.afterReady([]);
  first.reject(new ApiError(503, 'oops', '失败'));
  await tick();
  expect(watched.getCurrentResult().isError).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(stats.mock.calls.length).toBeLessThanOrEqual(2);
  off();
  client.clear();
});

it('打开页面时问到的登录：同时发出的读取留下；换了人、退出、登录页写入的登录照旧清空', async () => {
  const { client, api, read, deck } = setup();
  vi.spyOn(api, 'getDeckStats').mockResolvedValue(s.stats);
  const key = read.stats(null).queryKey;
  // As on a page just opened: nobody known yet.
  const fresh = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const opened = new ServerSync(fresh, api).deck;
  const reading = fresh.prefetchQuery(opened.read.stats(null));
  const before = opened.epoch;
  await fresh.fetchQuery({ queryKey: queryKeys.me, queryFn: async () => ({ id: 'one', username: 'one' }) });
  await reading;
  expect(fresh.getQueryData(key)).toEqual(s.stats);
  expect(opened.epoch).toBe(before);
  // Later answers say who is there now.
  await fresh.fetchQuery({ queryKey: queryKeys.me, queryFn: async () => ({ id: 'two', username: 'two' }) });
  expect(fresh.getQueryData(key)).toBeUndefined();
  expect(opened.epoch).not.toBe(before);
  await fresh.prefetchQuery(opened.read.stats(null));
  fresh.removeQueries({ queryKey: queryKeys.me });
  expect(fresh.getQueryData(key)).toBeUndefined();

  await client.prefetchQuery(read.stats(null));
  const epoch = deck.epoch;
  client.setQueryData(queryKeys.me, { id: 'three', username: 'three' });
  expect(client.getQueryData(key)).toBeUndefined();
  expect(deck.epoch).not.toBe(epoch);
  fresh.clear();
  client.clear();
});

it('旧身份的 401 不影响新登录，当前范围被拒绝后撤下缓存，临时网络错误仍保留', async () => {
  let generation = 1;
  const unauthorized = vi.fn();
  const old = Promise.withResolvers<Response>();
  const remote = createApiClient({
    fetch: () => old.promise,
    sessionGeneration: () => generation,
    onUnauthorized: unauthorized,
  });
  const pending = remote.getDeckStats();
  generation++;
  old.resolve(Response.json({ error: { code: 'unauthorized', message: '请登录' } }, { status: 401 }));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  expect(unauthorized).not.toHaveBeenCalled();
  const { api, client, read } = setup();
  const stats = vi.spyOn(api, 'getDeckStats').mockResolvedValue(s.stats);
  const observer = new QueryObserver(client, read.stats('a'));
  const off = observer.subscribe(() => {});
  await tick();
  expect(observer.getCurrentResult().data).toEqual(s.stats);
  stats.mockRejectedValue(new ApiError(404, 'not_found', '不存在'));
  await observer.refetch();
  expect(observer.getCurrentResult().data).toBeUndefined();
  expect(observer.getCurrentResult().error).toMatchObject({ status: 404 });
  off();
  client.clear();
});

it.each(['issues', 'issueRefs'] as const)('项目的 %s 也按同批 deck.changed 合并重读', async (list) => {
  const { client, sync } = setup();
  const read = vi.fn(async () => [issue()]);
  const observer = new QueryObserver(client, { queryKey: queryKeys[list]('prj_a'), queryFn: read });
  const off = observer.subscribe(() => {});
  await tick();
  for (let n = 0; n < 6; n++) sync.applyPush(s.change);
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
  off();
  client.clear();
});

it('同 revision 的新评论刷新目录、两范围和抽屉，连续推送合并，读中再变补读且不动别的项目', async () => {
  const { client, api, read, sync } = setup();
  const held = Promise.withResolvers<typeof s.projects>();
  const projects = vi
    .spyOn(api, 'getDeckProjects')
    .mockResolvedValueOnce(s.projects)
    .mockReturnValueOnce(held.promise)
    .mockResolvedValue({ ...s.projects, rows: [] });
  const attention = vi.spyOn(api, 'getDeckAttention').mockResolvedValue(s.attention);
  const detail = vi.spyOn(api, 'getDeckIssue').mockResolvedValue(s.detail);
  const observers = [
    new QueryObserver(client, read.projects()),
    ...[null, 'prj_a', 'prj_b'].map((id) => new QueryObserver(client, read.attention(id))),
    new InfiniteQueryObserver(client, read.issue('iss_12')),
  ];
  const off = observers.map((o) => o.subscribe(() => {}));
  await tick();
  sync.applyPush({ type: 'issue.activity.updated', issueId: 'iss_12', activity: s.detail.activities[2]! });
  await tick();
  expect(projects).toHaveBeenCalledTimes(2);
  expect(detail).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 10; i++) sync.applyPush(s.change);
  await tick();
  held.resolve(s.projects);
  await tick();
  expect(projects).toHaveBeenCalledTimes(3);
  expect(client.getQueryData(read.projects().queryKey)).toMatchObject({ rows: [] });
  expect(attention.mock.calls.filter(([q]) => q?.projectId === 'prj_b')).toHaveLength(1);
  expect(attention.mock.calls.filter(([q]) => q?.projectId === 'prj_a').length).toBeGreaterThan(1);
  expect(attention.mock.calls.filter(([q]) => !q?.projectId).length).toBeGreaterThan(1);
  off.forEach((f) => f());
  client.clear();
});

it('按服务器时差到期，翻页游标不串组，卸载停止补读', async () => {
  const { client, api, read } = setup();
  const expires = new Date(Date.parse(s.issues.asOf) + 1000).toISOString();
  const list = vi.spyOn(api, 'listDeckIssues').mockImplementation(async ({ cursor }) => ({
    ...s.issues,
    nextChangeAt: expires,
    nextCursor: cursor ? null : 'next',
    rows: cursor ? [{ ...s.issues.rows[0]!, id: 'other' }] : s.issues.rows,
  }));
  const group = new InfiniteQueryObserver(client, read.issues(null, 'open'));
  const off = group.subscribe(() => {});
  await tick();
  await group.fetchNextPage();
  expect(group.getCurrentResult().data?.rows.map((r) => r.id)).toEqual(['iss_12', 'other']);
  await vi.advanceTimersByTimeAsync(1000);
  expect(list).toHaveBeenCalledTimes(4);
  group.setOptions(read.issues('a', 'closed', { enabled: false }));
  expect(group.getCurrentResult().data).toBeUndefined();
  off();
  await vi.advanceTimersByTimeAsync(2000);
  expect(list).toHaveBeenCalledTimes(4);
  client.clear();
});

it.each(['append', 'pending', 'failure'] as const)(
  '翻页 %s 不延后首页最近关闭到期，过界后丢弃旧追加响应',
  async (mode) => {
    const { client, api, read } = setup();
    const at = (ms: number) => new Date(Date.parse(s.issues.asOf) + ms).toISOString();
    const group = mode === 'failure' ? 'open' : 'recent';
    const head: DeckIssuesResponse = {
      ...s.issues,
      group,
      counts: { ...s.issues.counts, recent: 1 },
      nextCursor: 'more',
      nextChangeAt: at(1000),
    };
    const old = { ...head, asOf: at(900), nextCursor: null };
    const next = Promise.withResolvers<typeof old>();
    const fresh = {
      ...head,
      rows: [],
      counts: { ...head.counts, recent: 0 },
      nextCursor: null,
      nextChangeAt: null,
      asOf: at(1000),
    };
    const list = vi
      .spyOn(api, 'listDeckIssues')
      .mockResolvedValueOnce(head)
      .mockReturnValueOnce(next.promise)
      .mockResolvedValue(fresh);
    const observer = new InfiniteQueryObserver(client, read.issues(null, group));
    const off = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(900);
    const pending = observer.fetchNextPage();
    if (mode === 'append') next.resolve(old);
    if (mode === 'failure') next.reject(new ApiError(503, 'oops', '断线'));
    await vi.advanceTimersByTimeAsync(99);
    expect(list).toHaveBeenCalledTimes(2);
    expect(observer.getCurrentResult().data?.counts.recent).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    next.resolve(old);
    await pending;
    await tick();
    expect(list.mock.calls.map(([q]) => q.cursor)).toEqual([undefined, 'more', undefined]);
    expect(observer.getCurrentResult().data).toMatchObject({ counts: { recent: 0 }, rows: [] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(list).toHaveBeenCalledTimes(3);
    off();
    client.clear();
  },
);

it('按 position 合并评论页，不重复活动，薄响应不覆盖旧页完整 Issue', async () => {
  const { api, client, read, deck } = setup();
  const held = issue({ id: 'iss_12' });
  client.setQueryData(queryKeys.issue(held.id), held);
  vi.spyOn(api, 'getDeckIssue')
    .mockResolvedValueOnce({ ...s.detail, nextBefore: 2, activities: s.detail.activities.slice(1) })
    .mockResolvedValue(s.detail);
  const detail = new InfiniteQueryObserver(client, read.issue('iss_12'));
  const off = detail.subscribe(() => {});
  await tick();
  await detail.fetchNextPage();
  expect(detail.getCurrentResult().data?.activities.map((a) => a.position)).toEqual([1, 2, 3]);
  vi.spyOn(api, 'setDeckPlanned').mockResolvedValue(s.saved);
  await deck.planned(held.id, s.planned);
  await tick();
  expect(client.getQueryData(queryKeys.issue(held.id))).toEqual(held);
  expect(client.getQueryState(queryKeys.issue(held.id))?.isInvalidated).toBe(true);
  off();
  client.clear();
});

it.each(['logout', 'user', 'host'])('%s 隔离草稿和缓存，旧写回执不能解除新锁', async (why) => {
  const { api, client, read, deck, login } = setup();
  const slot = deck.drafts.slot<{ text: string }>('composer', null);
  const submitted = { text: '原文' };
  slot.set(submitted);
  slot.set({ text: '又写了' });
  slot.clearIf(submitted);
  expect(deck.drafts.slot('composer', null).get()).toEqual({ text: '又写了' });
  expect(deck.drafts.slot('composer', 'p').get()).toBeUndefined();
  const first = Promise.withResolvers<typeof s.started>();
  const second = Promise.withResolvers<typeof s.started>();
  const start = vi.spyOn(api, 'startDeck').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const result = deck.start(s.start);
  client.setQueryData(read.projects().queryKey, s.projects);
  if (why === 'logout') client.removeQueries({ queryKey: queryKeys.me });
  if (why === 'user') login('two');
  if (why === 'host') deck.setHost('another');
  expect(client.getQueryData(read.projects().queryKey)).toBeUndefined();
  slot.set(submitted);
  expect(deck.drafts.slot('composer', null).get()).toBeUndefined();
  if (why === 'logout') login('one');
  const now = deck.start(s.start);
  first.resolve(s.started);
  await expect(result).rejects.toBeInstanceOf(CancelledError);
  await expect(deck.start(s.start)).rejects.toMatchObject({ code: 'deck_busy' });
  expect(start).toHaveBeenCalledTimes(2);
  second.resolve(s.started);
  await expect(now).resolves.toEqual(s.started);
  client.clear();
});

it.each(['end', 'reopen'] as const)(
  '列表里的 %s：同时只发一次，离线不发，答复丢了算结果未知，成没成都重读这个项目',
  async (command) => {
    const { api, client, deck } = setup();
    const sent = vi.spyOn(api, command === 'end' ? 'endCoordinator' : 'reopenCoordinator');
    const refresh = vi.spyOn(deck, 'refresh');
    const run = () => deck[command]('crd_1', 'p');

    onlineManager.setOnline(false);
    await expect(run()).rejects.toMatchObject({ code: 'offline' });
    expect(sent).not.toHaveBeenCalled();
    onlineManager.setOnline(true);

    const { summary, meta, router, rev } = s.started.coordinator;
    const answer = Promise.withResolvers<never>();
    sent.mockReturnValueOnce(answer.promise);
    const first = run();
    await expect(run()).rejects.toMatchObject({ code: 'deck_busy' });
    expect(refresh).not.toHaveBeenCalled();
    answer.resolve({ rev, summary, meta, router } as never);
    await first;
    expect(sent.mock.calls).toEqual([['crd_1']]);
    expect(refresh.mock.calls).toEqual([['p']]);

    sent.mockRejectedValueOnce(new ApiError(409, 'coordinator_ended', '已经结束'));
    await expect(run()).rejects.toMatchObject({ code: 'coordinator_ended' });
    sent.mockRejectedValueOnce(new ApiError(0, 'network_error', '连不上 Server'));
    await expect(run()).rejects.toBeInstanceOf(OutcomeUnknownError);
    expect(sent).toHaveBeenCalledTimes(3);
    expect(refresh).toHaveBeenCalledTimes(3);
    client.clear();
  },
);

it('额度提醒的开关：只发开还是关，成没成都重读这个项目', async () => {
  const { api, client, deck } = setup();
  const { summary, meta, router, rev } = s.started.coordinator;
  const sent = vi.spyOn(api, 'updateCoordinator').mockResolvedValueOnce({ rev, summary, meta, router } as never);
  const refresh = vi.spyOn(deck, 'refresh');
  await deck.setQuotaAlerts('crd_1', 'p', false);
  sent.mockRejectedValueOnce(new ApiError(409, 'coordinator_ended', '已经结束'));
  await expect(deck.setQuotaAlerts('crd_1', 'p', true)).rejects.toMatchObject({ code: 'coordinator_ended' });
  expect(sent.mock.calls).toEqual([
    ['crd_1', { quotaAlerts: false }],
    ['crd_1', { quotaAlerts: true }],
  ]);
  expect(refresh.mock.calls).toEqual([['p'], ['p']]);
  client.clear();
});

it('静音一个 Coordinator 走同一个 PATCH，成没成都重读列表', async () => {
  const { api, client, deck } = setup();
  const { summary, meta, router, rev } = s.started.coordinator;
  const sent = vi.spyOn(api, 'updateCoordinator').mockResolvedValueOnce({ rev, summary, meta, router } as never);
  const refresh = vi.spyOn(deck, 'refresh');
  const until = '2026-12-25T11:27:00.000Z';
  await deck.setNoticeMute('crd_1', 'p', { until });
  sent.mockRejectedValueOnce(new ApiError(400, 'invalid_request', '选的时间已经过了'));
  await expect(deck.setNoticeMute('crd_1', 'p', null)).rejects.toMatchObject({ code: 'invalid_request' });
  expect(sent.mock.calls).toEqual([
    ['crd_1', { noticeMute: { until } }],
    ['crd_1', { noticeMute: null }],
  ]);
  expect(refresh.mock.calls).toEqual([['p'], ['p']]);
  client.clear();
});

it('离线不排队，结果未知或冲突只补读，绝不补发，写成功不等重读', async () => {
  const { api, client, deck, sync } = setup();
  const start = vi.spyOn(api, 'startDeck').mockRejectedValue(new OutcomeUnknownError());
  onlineManager.setOnline(false);
  await expect(deck.start(s.start)).rejects.toMatchObject({ code: 'offline' });
  onlineManager.setOnline(true);
  expect(start).not.toHaveBeenCalled();
  await expect(deck.start(s.start)).rejects.toBeInstanceOf(OutcomeUnknownError);
  const edit = vi.spyOn(api, 'updateDeckIssue').mockRejectedValue(new ApiError(409, 'issue_edit_conflict', '冲突'));
  await expect(deck.update('iss_12', s.edit)).rejects.toMatchObject({ code: 'issue_edit_conflict' });
  await sync.afterReady([]);
  await tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledTimes(1);
  client.clear();
});
