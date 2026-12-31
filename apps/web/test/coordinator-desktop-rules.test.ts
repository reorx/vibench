import { overviewFixture } from './support/coordinator-overview.ts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { CoordinatorEntryVNext } from '../src/lib/api/types.ts';
import { createReloadDrafts } from '../src/lib/connection/reload-drafts.ts';
import { createKeptDraftStore } from '../src/lib/coordinator-draft.ts';
import { systemWords, threadView, withGaps } from '../src/lib/coordinator-thread.ts';
import {
  applyEntry,
  applyRead,
  emptyThreadCache,
  hasNewer,
  threadEntries,
} from '../src/lib/coordinator-thread-cache.ts';
import type { CoordinatorThreadCache } from '../src/lib/coordinator-sync.ts';
import { workerSessionId, workerViews } from '../src/lib/coordinator-view.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import { blockSummary, detailOf, routerCall, summaryOf, userSays, worker } from '../src/storybook/coordinator/build.ts';
import { device, project } from '../src/storybook/fixtures.ts';

const AT = '2026-12-03T07:00:00.000Z';
const said = (seq: number, inBatch: number | null = null) => userSays(seq, AT, `m${seq}`, inBatch);

const record = (seq: number, content: Record<string, unknown>, from = 'system') =>
  ({ ...said(seq), kind: 'system.event', from, to: null, expects: null, content }) as CoordinatorEntryVNext;

describe('threadView：排队看持久化字段', () => {
  it('没进块、又要 Router 做事的才排着；只写给 router 的记录不算', () => {
    const note = { ...record(2, { event: 'coordinator_reopened' }), to: 'router' };
    const view = threadView([said(1), note], []);
    expect(view.map((item) => item.kind)).toEqual(['between', 'queued']);
  });

  it('被拒绝的调用不画成开了 Worker，标出被拒绝', () => {
    const refused = { ...routerCall(2, AT, 1, 'open_worker', { name: 'x' }, ['x']), rejected: true };
    const [block] = threadView([said(1, 1), refused], [{ n: 1, state: 'done' }]);
    expect(block?.kind === 'block' && block.actions).toMatchObject([
      { kind: 'tools', labels: ['open_worker（被拒绝）'] },
    ]);
  });

  it('系统记录说成一句话', () => {
    expect(systemWords(record(1, { event: 'coordinator_ended' }))).toBe('这个 Coordinator end 了');
    expect(systemWords(record(1, { event: 'coordinator_ended', cause: 'system_upgrade' }))).toBe(
      '系统升级，这个 Coordinator 已结束，可以 Reopen',
    );
    // A cause this build does not know says no more than that it ended.
    expect(systemWords(record(1, { event: 'coordinator_ended', cause: 'something_new' }))).toBe(
      '这个 Coordinator end 了',
    );
    expect(
      systemWords(record(1, { event: 'waiting', wait: 'usage_limit', workerSession: 'as_builder' }, 'builder')),
    ).toBe('builder 在等额度');
    expect(systemWords(record(1, { event: 'something_new' }))).toBe('something_new');
  });

  it('缺口画在第一段越过它的内容之前', () => {
    const view = threadView([said(1, 1), said(2, 2), said(9, 3), said(10, 4)], []);
    expect(withGaps(view, [2]).map((item) => (item.kind === 'block' ? item.n : item.kind))).toEqual([
      1,
      2,
      'gap',
      3,
      4,
    ]);
  });
});

describe('单条合进缓存', () => {
  it('发送回执和全文不算已读范围：下一轮照样要读', () => {
    const read = applyRead(emptyThreadCache<CoordinatorEntryVNext, never>(), {
      gen: 0,
      rev: 1,
      stableSeq: 1,
      lastSeq: 1,
      entries: [said(1, 1)],
      blocks: [],
      covers: [1, 1],
      tail: true,
    });
    const sent = applyEntry(read, { gen: 0, rev: 2, entry: said(3), blocks: [] });
    expect(sent.segments).toEqual(read.segments);
    expect(threadEntries(sent).map((entry) => entry.seq)).toEqual([1, 3]);
    expect(applyEntry(sent, { gen: 7, rev: 9, entry: said(4), blocks: [] })).toBe(sent);
  });
});

/**
 * Two tabs that loaded different ranges (first-ui.md「测试与验证」): one holds the segment at the end,
 * one only history. Entries move into a block while they are offline and new ones are written.
 */
describe('两个标签页的加载范围不同，断线再恢复', () => {
  const history = Array.from({ length: 10 }, (_, at) => said(at + 1));
  const settled = Array.from({ length: 12 }, (_, at) => said(at + 1, 1));

  function tab(covers: readonly [number, number], tail: boolean) {
    const calls: { name: string; query: unknown; resolve: (value: unknown) => void }[] = [];
    const call = (name: string) => (_id: string, query?: unknown) =>
      new Promise((resolve) => calls.push({ name, query, resolve }));
    const queryClient = new QueryClient();
    const sync = new ServerSync(queryClient, {
      listItems: call('listItems') as never,
      getCoordinator: call('detail') as never,
      getCoordinatorThread: call('thread') as never,
    });
    queryClient.setQueryData<CoordinatorThreadCache>(
      queryKeys.coordinatorThread('c'),
      applyRead(emptyThreadCache(), {
        gen: 0,
        rev: 1,
        stableSeq: 0,
        lastSeq: 10,
        entries: history.slice(covers[0] - 1, covers[1]),
        blocks: [],
        covers,
        tail,
      }),
    );
    sync.coordinators.watch('c');
    const next = async (name: string) => {
      for (let turn = 0; turn < 50; turn += 1) {
        const at = calls.findIndex((each) => each.name === name);
        if (at >= 0) return calls.splice(at, 1)[0]!;
        await Promise.resolve();
      }
      throw new Error(`no ${name}`);
    };
    return { sync, calls, next };
  }

  const detail = (rev: number) => overviewFixture(detailOf(summaryOf('c'), { rev, lastSeq: 12, stableSeq: 12 }));
  const page = (from: number, to: number, hasAfter: boolean) => ({
    rev: 10,
    entries: settled.slice(from - 1, to),
    blocks: [blockSummary(1, 'done')],
    hasBefore: from > 1,
    hasAfter,
    lastSeq: 12,
    stableSeq: 12,
  });
  const settle = async () => {
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  };

  it('贴末尾的一页纠正旧归属，补到新末尾', async () => {
    const { sync, next } = tab([6, 10], true);
    sync.coordinators.ready();
    (await next('detail')).resolve(detail(2));
    const read = await next('thread');
    expect(read.query).toEqual({ after: 5, limit: 7 });
    read.resolve(page(6, 12, false));
    await settle();
    const cache = sync.coordinators.thread('c');
    expect(threadEntries(cache).map((entry) => [entry.seq, entry.placement.inBatch])).toEqual(
      [6, 7, 8, 9, 10, 11, 12].map((seq) => [seq, 1]),
    );
    expect(cache.verified).toBe(12);
    expect(hasNewer(cache)).toBe(false);
  });

  it('只有历史的一页纠正那一段、记下新末尾并提示；点了提示才读最新，历史段和空隙都留着', async () => {
    const { sync, calls, next } = tab([1, 5], false);
    sync.coordinators.ready();
    (await next('detail')).resolve(detail(2));
    const read = await next('thread');
    expect(read.query).toEqual({ after: 0, limit: 5 });
    read.resolve(page(1, 5, true));
    await settle();
    expect(calls).toEqual([]);
    let cache = sync.coordinators.thread('c');
    expect(threadEntries(cache).map((entry) => [entry.seq, entry.placement.inBatch])).toEqual(
      [1, 2, 3, 4, 5].map((seq) => [seq, 1]),
    );
    expect(cache.lastSeq).toBe(12);
    expect(hasNewer(cache)).toBe(true);

    void sync.coordinators.loadLatest('c');
    const latest = await next('thread');
    expect(latest.query).toEqual({});
    latest.resolve(page(9, 12, false));
    await settle();
    cache = sync.coordinators.thread('c');
    expect(cache.segments).toEqual([
      { from: 1, to: 5, tail: false },
      { from: 9, to: 12, tail: true },
    ]);
    expect(hasNewer(cache)).toBe(false);
    expect(threadEntries(cache).map((entry) => entry.seq)).toEqual([1, 2, 3, 4, 5, 9, 10, 11, 12]);
  });
});

describe('草稿：版本换了要刷新时，每个 Coordinator 的都带过去', () => {
  function storage() {
    const held = new Map<string, string>();
    return {
      getItem: (key: string) => held.get(key) ?? null,
      setItem: (key: string, value: string) => void held.set(key, value),
      removeItem: (key: string) => void held.delete(key),
    };
  }

  it('刷新前写下没发出的草稿，刷新后原样回来；没有草稿就什么都不写', () => {
    const tab = storage();
    const before = createReloadDrafts(tab);
    const store = createKeptDraftStore(before);
    store.edit('a', '  给 a 的话\n');
    store.edit('b', '');
    expect(before.flush()).toBe(true);
    const after = createKeptDraftStore(createReloadDrafts(tab));
    expect(after.get('a').text).toBe('  给 a 的话\n');
    expect(after.get('b').text).toBe('');
    after.clear();
    expect(after.unsent()).toBeUndefined();
  });
});

describe('页面从全貌里拼出来的东西', () => {
  it('Worker 是注册加同名的观测；右栏读当前会话，归档的读最后一条', () => {
    const view = worker('builder', null);
    const {
      state,
      takeover,
      takeoverAsked,
      interruptible,
      failStreak,
      failing,
      nextInputSwitch,
      stalled,
      longTurnSince,
      authSource,
      authMismatch,
      retrying,
      activity,
      lastMessage,
      backgroundTasks,
      lastTurnEndedAt,
      observedEffort,
      lastActivityAt,
      contextUsage,
      ...registration
    } = view;
    const [joined] = workerViews(
      [registration],
      [
        {
          name: 'builder',
          state: null,
          takeover,
          takeoverAsked,
          interruptible,
          failStreak,
          failing,
          nextInputSwitch,
          stalled,
          longTurnSince,
          authSource,
          authMismatch,
          retrying,
          activity: { text: 'Bash x', since: AT },
          lastMessage,
          backgroundTasks,
          lastTurnEndedAt,
          observedEffort,
          lastActivityAt,
          contextUsage,
        },
      ],
    );
    expect(joined!.activity?.text).toBe('Bash x');
    expect(workerSessionId(joined!)).toBe('as_builder');
    expect(
      workerSessionId({
        currentSession: null,
        sessions: [{ n: 1, id: 'as_old', startedAt: AT, endedAt: AT, endedReason: null }],
      }),
    ).toBe('as_old');
  });
});
