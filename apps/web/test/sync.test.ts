import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { issueRef } from '@vibench/connection/issue-ref';
import { describe, expect, it, vi } from 'vitest';
import type {
  AgentEntry,
  AgentVersion,
  Device,
  Issue,
  IssueActivity,
  IssueItem,
  IssueItemVersion,
  IssueRef,
  Item,
  ItemPage,
  RequestItem,
  Session,
} from '../src/lib/api/types.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import type { Timeline } from '../src/lib/timeline.ts';
import {
  assistantText,
  at,
  device,
  issue,
  planItem,
  planVersion,
  session,
  toolCall,
  userMessage,
} from './support/items.ts';
import { agentDirectory } from '../src/storybook/fixtures.ts';
import { type IssueChanges, withChanges } from '../src/storybook/issue-changes.ts';

it.each([false, true])('收到生效回报后重读列表，删除后清除（首次读取尚在途：%s）', async (pending) => {
  const { queryClient, sync } = setup();
  const work = session();
  sync.storeSession(work);
  const key = queryKeys.sessionReports(work.id);
  const read = vi.fn(async () => ['new']);
  const first = Promise.withResolvers<string[]>();
  if (pending) read.mockImplementationOnce(() => first.promise);
  else queryClient.setQueryData(key, ['old']);
  const observer = new QueryObserver(queryClient, { queryKey: key, queryFn: read, staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  sync.applyPush({
    type: 'session.updated',
    session: {
      ...work,
      updatedAt: at(99),
      report: {
        turnItemId: 42,
        status: 'reported',
        error: null,
        id: 'new',
        development: 'done',
        verification: 'none',
        verdict: null,
        confirmItems: [],
        conclusion: '好',
        outcome: null,
        followUpAt: null,
        submissions: [],
        at: at(99),
      },
    },
  });
  first.resolve(['old']);
  await vi.waitFor(() => expect(queryClient.getQueryData(key)).toEqual(['new']));
  unsubscribe();
  sync.dropSessions(work.issueId, [work.id]);
  expect(queryClient.getQueryData(key)).toBeUndefined();
  sync.dispose();
});

it('补答推送确认后清掉本标签页的草稿，等待和取消时保留', () => {
  const { sync } = setup();
  const removeItem = vi.fn();
  vi.stubGlobal('window', { sessionStorage: { removeItem } });
  try {
    const push = (state: RequestItem['state'], requestId: string) => {
      const item: RequestItem = {
        ...assistantText(4),
        kind: 'request',
        requestId,
        state,
        detached: true,
        request: { kind: 'question', native: true },
        toolName: 'AskUserQuestion',
        toolUseId: null,
        input: {},
      };
      sync.applyPush({ type: 'session.item.updated', sessionId: item.sessionId, item });
    };
    push('cancelled', 'cancelled');
    push('pending', 'req_4');
    expect(removeItem).not.toHaveBeenCalled();
    push('answered', 'req_4');
    expect(removeItem).toHaveBeenCalledExactlyOnceWith('vibench:question-draft:ses_1:req_4');
  } finally {
    vi.unstubAllGlobals();
    sync.dispose();
  }
});

type Pager = (query: { before?: number; after?: number; limit?: number }) => ItemPage | Promise<ItemPage>;

describe('删除会话同步', () => {
  it('删除会话立即清空仍在观察的旧产物、版本、提交和文件，停用的查询也不残留', () => {
    const { queryClient, sync } = setup();
    const keys = [
      queryKeys.issueItems('iss_1'),
      queryKeys.itemVersion('iss_1', 'plan', '1'),
      queryKeys.submissions('iss_1'),
      queryKeys.fileText('iss_1', 'fil_1'),
      queryKeys.fileState('iss_1', 'fil_1'),
    ];
    const observers = keys.map((queryKey) => {
      queryClient.setQueryData(queryKey, { stale: true });
      const observer = new QueryObserver(queryClient, { queryKey, enabled: false });
      const unsubscribe = observer.subscribe(() => {});
      return { observer, unsubscribe };
    });
    sync.dropSessions('iss_1', ['ses_1']);
    for (const { observer, unsubscribe } of observers) {
      expect(observer.getCurrentResult().data).toBeUndefined();
      unsubscribe();
    }
    sync.dispose();
  });
  it('完整快照明确指定的主会话不被列表里另一条会话覆盖', () => {
    const { sync } = setup();
    const main = session({ id: 'main', createdAt: at(1) });
    const other = session({ id: 'other', createdAt: at(2) });
    const snapshot = issue({ run: { session: main, sessions: [main, other] } });
    sync.storeIssue(snapshot);
    expect(sync.freshIssue(snapshot).run.session?.id).toBe('main');
  });
  it('推送删除会话及相关缓存，墓碑阻止晚到会话、条目与旧快照复活', () => {
    const { queryClient, sync } = setup();
    const old = session({ id: 'old', updatedAt: at(1) });
    const main = session({ id: 'new', updatedAt: at(2), createdAt: at(2) });
    const held = issue({ updatedAt: at(3), run: { session: main, sessions: [old, main] } });
    sync.storeIssue(held);
    sync.storeSession(main);
    queryClient.setQueryData(queryKeys.timeline('new'), { items: [assistantText(1, '旧', 'new')] });
    queryClient.setQueryData(queryKeys.itemVersion(held.id, 'plan', '1'), { stale: true });
    sync.applyPush({ type: 'session.deleted', issueId: held.id, sessionIds: ['new'] });
    expect(queryClient.getQueryData(queryKeys.pushedSession('new'))).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.timeline('new'))).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.itemVersion(held.id, 'plan', '1'))).toBeUndefined();
    sync.applyPush({ type: 'session.updated', session: { ...main, updatedAt: at(99) } });
    sync.storeItem(assistantText(2, '晚到', 'new'));
    sync.storeIssue(held);
    const fresh = sync.freshIssue(held);
    expect(fresh.run.sessions.map((s) => s.id)).toEqual(['old']);
    expect(fresh.run.session?.id).toBe('old');
    expect(queryClient.getQueryData(queryKeys.pushedSession('new'))).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.timeline('new'))).toBeUndefined();
  });
  it('重连新快照缺失的旧会话被移除，并清理旧版本缓存；之后旧推送不复活', () => {
    const { queryClient, sync } = setup();
    const main = session({ updatedAt: at(2) });
    const held = issue({ updatedAt: at(3), run: { session: main, sessions: [main] } });
    sync.storeIssue(held);
    sync.storeSession(main);
    queryClient.setQueryData(queryKeys.itemVersion(held.id, 'plan', '1'), { stale: true });
    const incoming = withChanges(held, { updatedAt: at(10), run: { status: 'draft', session: null, sessions: [] } });
    expect(sync.freshIssue(incoming)).toMatchObject({ run: { status: 'draft', session: null, sessions: [] } });
    sync.storeIssue(incoming);
    sync.storeSession(main);
    expect(sync.freshIssue(held)).toMatchObject({ run: { status: 'draft', session: null, sessions: [] } });
    expect(queryClient.getQueryData(queryKeys.itemVersion(held.id, 'plan', '1'))).toBeUndefined();
  });
  it('删除在途第一页返回后不会重建时间线', async () => {
    let reply!: (page: ItemPage) => void;
    const { queryClient, sync, load } = setup(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const reading = load();
    sync.dropSessions('iss_1', ['ses_1']);
    reply({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 });
    await reading.catch(() => undefined);
    expect(queryClient.getQueryData(queryKeys.timeline('ses_1'))).toBeUndefined();
  });
});

it('等待摘要推送先到、旧 GET 后到不回退，旧规划摘要不替换执行会话', () => {
  const { queryClient, sync } = setup();
  const planning = session({ id: 'ses_plan', updatedAt: at(1), waitingForUser: 'plan' });
  const execution = session({
    id: 'ses_exec',
    previousSessionId: 'ses_plan',
    createdAt: at(2),
    updatedAt: at(2),
    busy: true,
    waitingForUser: null,
  });
  const initial = issue({ run: { session: execution, sessions: [planning, execution] } });
  sync.storeIssue(initial);
  queryClient.setQueryData(queryKeys.issues('prj_1'), [initial]);
  sync.applyPush({ type: 'session.updated', session: { ...execution, updatedAt: at(5), waitingForUser: 'question' } });
  sync.storeIssue(initial);
  queryClient.setQueryData(queryKeys.issues('prj_1'), sync.freshIssues('prj_1', [initial]));
  sync.applyPush({ type: 'session.updated', session: { ...planning, updatedAt: at(6), waitingForUser: 'plan' } });
  for (const held of [
    queryClient.getQueryData<Issue>(queryKeys.issue('iss_1')),
    queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'))?.[0],
  ]) {
    expect(held?.run.session).toMatchObject({ id: 'ses_exec', busy: true, waitingForUser: 'question', updatedAt: at(5) });
  }
});

function pageOf(items: Item[], query: { before?: number; limit?: number }): ItemPage {
  const earlier = items.filter((item) => query.before === undefined || item.id < query.before);
  const limit = query.limit ?? 50;
  return { items: earlier.slice(-limit), hasMore: earlier.length > limit, turnsBefore: 0 };
}

function setup(pager: Pager = () => ({ items: [], hasMore: false, turnsBefore: 0 })) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const listItems = vi.fn(async (_sessionId: string, query: { before?: number; after?: number; limit?: number } = {}) =>
    pager(query),
  );
  const sync = new ServerSync(queryClient, { listItems });
  const timeline = (sessionId = 'ses_1') => queryClient.getQueryData<Timeline>(queryKeys.timeline(sessionId));
  const ids = (sessionId = 'ses_1') => timeline(sessionId)?.items.map((item: Item) => item.id);
  /** Reads the first page the way the issue page does. */
  const load = (sessionId = 'ses_1') =>
    queryClient.fetchQuery({ queryKey: queryKeys.timeline(sessionId), queryFn: () => sync.loadTimeline(sessionId) });
  return { queryClient, sync, listItems, timeline, ids, load };
}

describe('推送的 Issue 和会话写进缓存', () => {
  it('Issue 的变化同时更新 Issue 页和项目的 Issue 列表', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue({ run: { status: 'draft' } }));
    queryClient.setQueryData(queryKeys.issues('prj_1'), [issue({ id: 'iss_2' }), issue({ run: { status: 'draft' } })]);

    sync.applyPush({ type: 'issue.updated', issue: issue({ updatedAt: at(5), run: { status: 'running' } }) });

    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))?.run.status).toBe('running');
    const list = queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'));
    expect(list?.map((item) => [item.id, item.run.status])).toEqual([
      ['iss_2', 'running'],
      ['iss_1', 'running'],
    ]);
  });

  it('列表里还没有的 Issue 按创建时间插到最前面', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issues('prj_1'), [issue({ id: 'iss_1', createdAt: at(1) })]);

    sync.applyPush({ type: 'issue.updated', issue: issue({ id: 'iss_9', createdAt: at(9) }) });

    const list = queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'));
    expect(list?.map((item) => item.id)).toEqual(['iss_9', 'iss_1']);
  });

  it('没有打开过的列表不凭空建出来，别的项目的列表不受影响', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issues('prj_2'), [issue({ id: 'iss_5', projectId: 'prj_2' })]);

    sync.applyPush({ type: 'issue.updated', issue: issue({ id: 'iss_9' }) });

    expect(queryClient.getQueryData(queryKeys.issues('prj_1'))).toBeUndefined();
    expect(queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_2'))?.map((item) => item.id)).toEqual(['iss_5']);
  });

  it('引用用的列表：推送更新标题、摘要和状态，新 Issue 按编号插进去，旧的推送不覆盖', () => {
    const { queryClient, sync } = setup();
    const push = (changes: IssueChanges) => sync.applyPush({ type: 'issue.updated', issue: issue(changes) });
    const refs = () => queryClient.getQueryData<IssueRef[]>(queryKeys.issueRefs('prj_1'));
    push({ id: 'iss_1', number: 1 });
    expect(refs()).toBeUndefined();
    queryClient.setQueryData(
      queryKeys.issueRefs('prj_1'),
      [issue({ id: 'iss_3', number: 3 }), issue({ id: 'iss_1', number: 1 })].map(issueRef),
    );

    push({ id: 'iss_1', number: 1, title: '改过', description: '字'.repeat(300), state: 'done', updatedAt: at(5) });
    push({ id: 'iss_1', number: 1, title: '更早的', updatedAt: at(4) });
    push({ id: 'iss_2', number: 2, title: '新的' });
    push({ id: 'iss_9', number: 9, title: '别的项目', projectId: 'prj_2' });

    expect(refs()?.map(({ number, title }) => [number, title])).toEqual([
      [3, issue().title],
      [2, '新的'],
      [1, '改过'],
    ]);
    expect(refs()?.[2]).toMatchObject({ summary: '字'.repeat(200), state: 'done' });
  });

  it('引用用的列表：读的途中推送过的留下较新的那份，读到的没有就是删了，会话的变化不碰它', () => {
    const { queryClient, sync } = setup();
    const read = [issue({ id: 'iss_1', number: 1, title: '读到的' }), issue({ id: 'iss_2', number: 2 })].map(issueRef);
    sync.applyPush({
      type: 'issue.updated',
      issue: issue({ id: 'iss_1', number: 1, title: '推送的', updatedAt: at(5) }),
    });
    sync.applyPush({ type: 'issue.updated', issue: issue({ id: 'iss_3', number: 3 }) });
    const fresh = sync.freshIssueRefs(read);
    expect(fresh.map(({ id, title }) => [id, title])).toEqual([
      ['iss_1', '推送的'],
      ['iss_2', issue().title],
    ]);
    const newer = { ...read[0]!, title: '更新的', updatedAt: at(9) };
    expect(sync.freshIssueRefs([newer])).toEqual([newer]);

    queryClient.setQueryData(queryKeys.issueRefs('prj_1'), fresh);
    sync.applyPush({ type: 'session.updated', session: session({ issueId: 'iss_1', updatedAt: at(9) }) });
    sync.dropSessions('iss_1', ['ses_1']);
    expect(queryClient.getQueryData(queryKeys.issueRefs('prj_1'))).toBe(fresh);
  });

  it('比缓存里旧的 Issue 不覆盖新的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue({ updatedAt: at(9), run: { status: 'error' } }));

    sync.storeIssue(issue({ updatedAt: at(3), run: { status: 'running' } }));

    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))?.run.status).toBe('error');
  });

  it('会话的变化写进它所属的 Issue', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue());
    queryClient.setQueryData(queryKeys.issues('prj_1'), [issue()]);

    sync.applyPush({ type: 'session.updated', session: session({ busy: false, status: 'ended', canResume: true }) });

    const expected = { busy: false, status: 'ended', canResume: true };
    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))?.run.session).toMatchObject(expected);
    expect(queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'))?.[0]?.run.session).toMatchObject(expected);
  });

  it('比缓存里旧的会话不覆盖新的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue({ run: { session: session({ busy: false, updatedAt: at(9) }) } }));
    queryClient.setQueryData(queryKeys.issues('prj_1'), [
      issue({ run: { session: session({ busy: false, updatedAt: at(9) }) } }),
    ]);

    sync.applyPush({ type: 'session.updated', session: session({ busy: true, updatedAt: at(3) }) });
    sync.storeSession(session({ busy: true, updatedAt: at(4) }));

    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))?.run.session?.busy).toBe(false);
    expect(queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'))?.[0]?.run.session?.busy).toBe(false);
  });

  it('Issue 比缓存里的新、它带的会话却更旧时，Issue 用新的，会话保留缓存里的', () => {
    const { queryClient, sync } = setup();
    const held = issue({ updatedAt: at(1), run: { session: session({ status: 'ended', updatedAt: at(9) }) } });
    queryClient.setQueryData(queryKeys.issue('iss_1'), held);
    queryClient.setQueryData(queryKeys.issues('prj_1'), [held]);

    sync.storeIssue(
      issue({ updatedAt: at(2), run: { status: 'error', session: session({ status: 'running', updatedAt: at(5) }) } }),
    );

    for (const stored of [
      queryClient.getQueryData<Issue>(queryKeys.issue('iss_1')),
      queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'))?.[0],
    ]) {
      expect(stored?.run.status).toBe('error');
      expect(stored?.run.session).toMatchObject({ status: 'ended', updatedAt: at(9) });
    }
  });

  it('会话的 updatedAt 相同时用新到的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue({ run: { session: session({ busy: true, updatedAt: at(5) }) } }));

    sync.storeSession(session({ busy: false, updatedAt: at(5) }));
    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))?.run.session?.busy).toBe(false);
  });

  it('重新读取的 Issue 比推送来的旧时，读取的结果不覆盖缓存里较新的 Issue 和会话', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(
      queryKeys.issue('iss_1'),
      issue({ updatedAt: at(8), run: { status: 'error', session: session({ busy: false, updatedAt: at(9) }) } }),
    );

    const read = sync.freshIssue(
      issue({ updatedAt: at(2), run: { status: 'running', session: session({ busy: true, updatedAt: at(3) }) } }),
    );

    expect(read).toMatchObject({ run: { status: 'error', session: { busy: false } } });
  });

  it('重新读取的 Issue 列表：每一条都与缓存里的比较，较新的留下', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issues('prj_1'), [
      issue({ id: 'iss_1', updatedAt: at(1), run: { session: session({ busy: false, updatedAt: at(9) }) } }),
    ]);

    const read = sync.freshIssues('prj_1', [
      issue({ id: 'iss_2', updatedAt: at(4), run: { session: null } }),
      issue({ id: 'iss_1', updatedAt: at(2), run: { session: session({ busy: true, updatedAt: at(3) }) } }),
    ]);

    expect(read.map((item) => [item.id, item.updatedAt, item.run.session?.busy])).toEqual([
      ['iss_2', at(4), undefined],
      ['iss_1', at(2), false],
    ]);
  });

  it('设备上线、离线更新设备列表，新设备加到后面', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData<Device[]>(queryKeys.devices, [device()]);

    sync.applyPush({ type: 'device.updated', device: device({ online: false }) });
    sync.applyPush({ type: 'device.updated', device: device({ id: 'dsp_2', name: 'MacBook' }) });

    const devices = queryClient.getQueryData<Device[]>(queryKeys.devices);
    expect(devices?.map((item) => [item.id, item.online])).toEqual([
      ['dsp_macmini', false],
      ['dsp_2', true],
    ]);
  });

  it('设备被移除：从设备列表里拿掉', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData<Device[]>(queryKeys.devices, [device(), device({ id: 'dsp_2', name: 'MacBook' })]);

    sync.applyPush({ type: 'device.updated', device: device({ id: 'dsp_2', name: 'MacBook', removed: true }) });

    expect(queryClient.getQueryData<Device[]>(queryKeys.devices)?.map((item) => item.id)).toEqual(['dsp_macmini']);
  });

  it('设备推送只带列表结构：读过的详情重新读取，其他设备的详情不动', async () => {
    const { queryClient, sync } = setup();
    let reads = 0;
    const detail = () =>
      queryClient.fetchQuery({ queryKey: queryKeys.device('dsp_macmini'), queryFn: async () => ++reads });
    await detail();
    queryClient.setQueryData(queryKeys.device('dsp_2'), 'other');

    sync.applyPush({ type: 'device.updated', device: device({ online: false }) });

    expect(queryClient.getQueryState(queryKeys.device('dsp_macmini'))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(queryKeys.device('dsp_2'))?.isInvalidated).toBe(false);
  });


  it('操作返回的设备详情：写进详情并更新列表里的这台，不再重新读取', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData<Device[]>(queryKeys.devices, [device(), device({ id: 'dsp_2', name: 'MacBook' })]);
    const detail = {
      ...device({ id: 'dsp_2', name: 'MacBook', readiness: { state: 'ready' as const, reasons: [] } }),
      access: { subDevices: [], masters: [] },
      agents: [],
      checks: [],
      permissions: null,
    };

    sync.storeDeviceDetail(detail);

    expect(queryClient.getQueryData(queryKeys.device('dsp_2'))).toEqual(detail);
    expect(queryClient.getQueryState(queryKeys.device('dsp_2'))?.isInvalidated).toBe(false);
    const listed = queryClient.getQueryData<Device[]>(queryKeys.devices)?.find((item) => item.id === 'dsp_2');
    expect(listed?.readiness.state).toBe('ready');
    expect(listed).not.toHaveProperty('checks');
  });

  it('不认识的消息和缺字段的消息被忽略，不会出错', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue());

    expect(() => {
      sync.applyPush({ type: 'card.created', card: {} } as never);
      sync.applyPush({ type: 'issue.updated' } as never);
      sync.applyPush({ type: 'session.item.created', sessionId: 'ses_1' } as never);
    }).not.toThrow();
    expect(queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'))).toEqual(issue());
  });
});

describe('一个 Issue 有多条会话（执行 plan 之后）', () => {
  // The planning session was created first; executing its plan ended it and started the execution session.
  const planning = (fields: Partial<Session> = {}) =>
    session({ id: 'ses_plan', planMode: true, createdAt: at(1), updatedAt: at(10), ...fields });
  const execution = (fields: Partial<Session> = {}) =>
    session({ id: 'ses_exec', previousSessionId: 'ses_plan', createdAt: at(20), updatedAt: at(21), ...fields });
  const executed = (fields: IssueChanges = {}) =>
    issue({
      updatedAt: at(20),
      ...fields,
      run: {
        session: execution(),
        sessions: [planning({ status: 'ended', endReason: 'stopped', updatedAt: at(19) }), execution()],
        ...fields.run,
      },
    });

  /** The issue as the issue page and the project's list hold it. */
  const stored = (queryClient: QueryClient) => [
    queryClient.getQueryData<Issue>(queryKeys.issue('iss_1')),
    queryClient.getQueryData<Issue[]>(queryKeys.issues('prj_1'))?.[0],
  ];

  it('推送来的旧会话只更新 sessions 里的那一条，Issue 上最新的会话还是执行会话', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), executed());
    queryClient.setQueryData(queryKeys.issues('prj_1'), [executed()]);

    sync.applyPush({
      type: 'session.updated',
      session: planning({ status: 'ended', endReason: 'stopped', endedAt: at(22), updatedAt: at(22) }),
    });

    for (const held of stored(queryClient)) {
      expect(held?.run.session?.id).toBe('ses_exec');
      expect(held?.run.sessions.map((one) => [one.id, one.endedAt])).toEqual([
        ['ses_plan', at(22)],
        ['ses_exec', null],
      ]);
    }
  });

  it('最新会话的变化同时写进 session 和 sessions 里的那一条', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), executed());
    queryClient.setQueryData(queryKeys.issues('prj_1'), [executed()]);

    sync.storeSession(execution({ busy: false, updatedAt: at(30) }));

    for (const held of stored(queryClient)) {
      expect(held?.run.session).toMatchObject({ id: 'ses_exec', busy: false });
      expect(held?.run.sessions.at(-1)).toMatchObject({ id: 'ses_exec', busy: false });
      expect(held?.run.sessions).toHaveLength(2);
    }
  });

  it('还没见过的、更晚创建的会话先推送到：它成为最新的会话，接在 sessions 后面', () => {
    const { queryClient, sync } = setup();
    const before = issue({ run: { session: planning(), sessions: [planning()] } });
    queryClient.setQueryData(queryKeys.issue('iss_1'), before);
    queryClient.setQueryData(queryKeys.issues('prj_1'), [before]);

    sync.storeSession(execution({ status: 'starting' }));

    for (const held of stored(queryClient)) {
      expect(held?.run.session).toMatchObject({ id: 'ses_exec', status: 'starting' });
      expect(held?.run.sessions.map((one) => one.id)).toEqual(['ses_plan', 'ses_exec']);
    }
  });

  it('执行之前读到的 Issue 晚到：最新的会话不会换回规划会话，sessions 不会少一条', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), executed());
    queryClient.setQueryData(queryKeys.issues('prj_1'), [executed()]);

    const stale = issue({
      updatedAt: at(5),
      run: {
        session: planning({ updatedAt: at(5) }),
        sessions: [planning({ updatedAt: at(5) })],
      },
    });
    sync.storeIssue(stale);
    const read = sync.freshIssue(stale);

    for (const held of [...stored(queryClient), read]) {
      expect(held?.run.session?.id).toBe('ses_exec');
      expect(held?.run.sessions.map((one) => [one.id, one.status])).toEqual([
        ['ses_plan', 'ended'],
        ['ses_exec', 'running'],
      ]);
    }
  });

  it('较新的 Issue 带来的会话里有较旧的副本：每一条会话各自留下较新的', () => {
    const { queryClient, sync } = setup();
    const held = executed({
      run: {
        sessions: [planning({ status: 'ended', updatedAt: at(19) }), execution({ busy: false, updatedAt: at(40) })],
        session: execution({ busy: false, updatedAt: at(40) }),
      },
    });
    queryClient.setQueryData(queryKeys.issue('iss_1'), held);

    sync.storeIssue(executed({ updatedAt: at(50), run: { status: 'error' } }));

    const stored = queryClient.getQueryData<Issue>(queryKeys.issue('iss_1'));
    expect(stored?.run.status).toBe('error');
    expect(stored?.run.session).toMatchObject({ id: 'ses_exec', busy: false });
    expect(stored?.run.sessions.map((one) => [one.id, one.busy])).toEqual([
      ['ses_plan', true],
      ['ses_exec', false],
    ]);
  });
});

describe('Issue 的 item（plan 和它的版本）', () => {
  // The plan of iss_1: V1 was sent back, V2 waits. A later copy differs in what V2 holds.
  const first = () => planVersion(1, { state: 'revised', decision: 'revise', decidedAt: at(5), updatedAt: at(5) });
  const second = (fields: Partial<IssueItemVersion> = {}) =>
    planVersion(2, { createdAt: at(10), updatedAt: at(10), ...fields });
  const annotation = {
    id: 'ann_1',
    quote: '第一项',
    start: 3,
    end: 6,
    comment: '要改',
    createdAt: at(11),
    updatedAt: at(11),
  };
  const held = (queryClient: QueryClient, issueId = 'iss_1') =>
    queryClient.getQueryData<IssueItem[]>(queryKeys.issueItems(issueId));

  it('推送的 item 替换列表里的那一个，连同它的全部版本', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first()])]);

    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: planItem([first(), second()]) });

    expect(held(queryClient)).toEqual([planItem([first(), second()])]);
  });

  it('列表里还没有的 item 按创建时间接在后面', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first()], { createdAt: at(1) })]);

    const another = planItem([planVersion(1, { id: 'iiv_b1', issueItemId: 'ii_2' })], {
      id: 'ii_2',
      createdAt: at(30),
    });
    const earlier = planItem([planVersion(1, { id: 'iiv_c1', issueItemId: 'ii_0' })], { id: 'ii_0', createdAt: at(0) });
    sync.storeIssueItem(another);
    sync.storeIssueItem(earlier);

    expect(held(queryClient)?.map((item) => item.id)).toEqual(['ii_0', 'ii_1', 'ii_2']);
  });

  it('比缓存里旧的 item 不覆盖新的', () => {
    const { queryClient, sync } = setup();
    const newer = planItem([first(), second({ annotations: [annotation], updatedAt: at(12) })]);
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [newer]);

    sync.storeIssueItem(planItem([first(), second()]));

    expect(held(queryClient)).toEqual([newer]);
  });

  it('item 比缓存里的新、它带的某一版却更旧时：item 用新的，每一版各自留下较新的', () => {
    const { queryClient, sync } = setup();
    // A save's response put the draft on V2 before the push of an earlier change came in.
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [
      planItem([first(), second({ annotations: [annotation], updatedAt: at(12) })], { updatedAt: at(10) }),
    ]);

    sync.storeIssueItem(planItem([first(), second({ updatedAt: at(10) })], { updatedAt: at(11) }));

    const [item] = held(queryClient)!;
    expect(item!.updatedAt).toBe(at(11));
    expect(item!.versions.map((version) => [version.version, version.annotations.length])).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it('updatedAt 相同时用新到的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first(), second()])]);

    sync.storeIssueItem(planItem([first(), second({ state: 'cancelled' })]));

    expect(held(queryClient)![0]!.versions[1]!.state).toBe('cancelled');
  });

  it('别的 Issue 的列表不受影响，没有读过的列表不凭空建出来', () => {
    const { queryClient, sync } = setup();
    const other = planItem([planVersion(1, { id: 'iiv_x', issueItemId: 'ii_x' })], { id: 'ii_x', issueId: 'iss_2' });
    queryClient.setQueryData(queryKeys.issueItems('iss_2'), [other]);

    sync.storeIssueItem(planItem([first(), second()]));

    expect(held(queryClient, 'iss_2')).toEqual([other]);
    expect(held(queryClient, 'iss_1')).toBeUndefined();
  });

  it('列表还没读回来时推送到的 item，在读回来之后合并进去：读取的结果更旧时不覆盖它', () => {
    const { queryClient, sync } = setup();

    // The read was answered before V2 arrived, and comes in after the push that brought it.
    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: planItem([first(), second()]) });
    const read = sync.freshIssueItems('iss_1', [planItem([planVersion(1)], { updatedAt: at(1) })]);

    expect(read).toEqual([planItem([first(), second()])]);
    // Used up: a later read that is newer stands as it is.
    const later = planItem([first(), second({ state: 'cancelled', updatedAt: at(20) })]);
    expect(sync.freshIssueItems('iss_1', [later])).toEqual([later]);
  });

  it('重新读取的列表比缓存里的旧时，不覆盖缓存里较新的版本；读到的新 item 留下', () => {
    const { queryClient, sync } = setup();
    const newer = planItem([first(), second({ annotations: [annotation], updatedAt: at(12) })]);
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [newer]);

    const another = planItem([planVersion(1, { id: 'iiv_b1', issueItemId: 'ii_2' })], {
      id: 'ii_2',
      createdAt: at(30),
    });
    const read = sync.freshIssueItems('iss_1', [planItem([first(), second()]), another]);

    expect(read).toEqual([newer, another]);
  });

  it('重新读取的列表和缓存里的 updatedAt 相同时用读到的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first(), second()])]);

    const read = sync.freshIssueItems('iss_1', [planItem([first(), second({ state: 'cancelled' })])]);

    expect(read[0]!.versions[1]!.state).toBe('cancelled');
  });

  it('保存草稿、发送、执行的响应里的那一版写进它的 item', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first(), second()])]);

    sync.storeVersion('iss_1', second({ annotations: [annotation], updatedAt: at(12) }));

    const [item] = held(queryClient)!;
    expect(item!.versions).toHaveLength(2);
    expect(item!.versions[1]).toMatchObject({ version: 2, annotations: [annotation], updatedAt: at(12) });
    expect(item!.versions[0]).toEqual(first());
  });

  it('响应比缓存里的旧（推送先到了）：不覆盖', () => {
    const { queryClient, sync } = setup();
    const executed = second({ state: 'executed', decision: 'execute', executionSessionId: 'ses_2', updatedAt: at(15) });
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first(), executed])]);

    sync.storeVersion('iss_1', second({ annotations: [annotation], updatedAt: at(12) }));

    expect(held(queryClient)![0]!.versions[1]).toEqual(executed);
  });

  it('响应里的版本带着全文时，全文不进列表', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first(), second()])]);

    sync.storeVersion('iss_1', { ...second({ updatedAt: at(12) }), content: '# plan\n' } as IssueItemVersion);

    expect(held(queryClient)![0]!.versions[1]).not.toHaveProperty('content');
  });

  it('时间线条目指向的版本不在列表里（推送丢了、顺序反了）：重新读取这个 Issue 的 items，同一份列表只读一次', () => {
    const { queryClient, sync } = setup();
    const key = queryKeys.issueItems('iss_1');
    queryClient.setQueryData(key, [planItem([first()])]);

    sync.ensureVersion('iss_1', 'iiv_2');
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);

    // The read comes back the same: asking again would go round in circles.
    queryClient.setQueryData(key, [planItem([first()])]);
    sync.ensureVersion('iss_1', 'iiv_2');
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);

    // The list changed and still lacks it: worth another read.
    sync.storeIssueItem(planItem([planVersion(1, { state: 'cancelled', updatedAt: at(40) })], { updatedAt: at(40) }));
    sync.ensureVersion('iss_1', 'iiv_2');
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('版本在列表里、列表还没读到：不重新读取', () => {
    const { queryClient, sync } = setup();
    const key = queryKeys.issueItems('iss_1');

    sync.ensureVersion('iss_1', 'iiv_2');
    expect(queryClient.getQueryState(key)).toBeUndefined();

    queryClient.setQueryData(key, [planItem([first(), second()])]);
    sync.ensureVersion('iss_1', 'iiv_2');
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('缺字段的推送被忽略', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first()])]);

    expect(() => {
      sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1' } as never);
      sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: { id: 'ii_1' } } as never);
      sync.applyPush({ type: 'issue.item.updated', item: { id: 'ii_1', versions: [] } } as never);
    }).not.toThrow();
    expect(held(queryClient)).toEqual([planItem([first()])]);
  });

  it('推送通道重新连上之后重新读取 Issue 的 items', async () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [planItem([first()])]);

    await sync.afterReady([]);

    expect(queryClient.getQueryState(queryKeys.issueItems('iss_1'))?.isInvalidated).toBe(true);
  });
});

describe('删除 plan 同步', () => {
  it('推送删除 plan：从 items 去掉，版本和动态的查询重读，墓碑挡住晚到的推送和读取', () => {
    const { queryClient, sync } = setup();
    const plan = planItem([planVersion(1), planVersion(2)]);
    const artifact = planItem([planVersion(1, { id: 'iiv_a', issueItemId: 'ii_a' })], { id: 'ii_a', type: 'artifact' });
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [plan, artifact]);
    const keys = [queryKeys.itemVersion('iss_1', 'ii_1', '2'), queryKeys.activities('iss_1')];
    for (const key of keys) queryClient.setQueryData(key, { stale: true });
    queryClient.setQueryData(queryKeys.itemVersion('iss_1', 'ii_a', '1'), { kept: true });

    sync.applyPush({ type: 'issue.item.deleted', issueId: 'iss_1', itemId: 'ii_1' });

    expect(queryClient.getQueryData<IssueItem[]>(queryKeys.issueItems('iss_1'))).toEqual([artifact]);
    for (const key of keys) expect(queryClient.getQueryData(key)).toBeUndefined();
    expect(queryClient.getQueryData(queryKeys.itemVersion('iss_1', 'ii_a', '1'))).toEqual({ kept: true });
    expect(sync.isDeletedItem('ii_1')).toBe(true);
    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: plan });
    sync.storeVersion('iss_1', planVersion(2, { updatedAt: at(99) }));
    expect(queryClient.getQueryData<IssueItem[]>(queryKeys.issueItems('iss_1'))).toEqual([artifact]);
    expect(sync.freshIssueItems('iss_1', [plan, artifact])).toEqual([artifact]);
  });
});

describe('删除一版同步（plan 的一版、一批产物带走的版本）', () => {
  const plan = () => planItem([planVersion(1), planVersion(2), planVersion(3)]);
  const items = (queryClient: QueryClient, key: readonly unknown[] = queryKeys.issueItems('iss_1')) =>
    queryClient.getQueryData<IssueItem[]>(key)?.map((item) => [item.id, item.versions.map((v) => v.version)]);

  it('推送删除版本：从 items 里滤掉这一版，其余版本和别的 item 不动；这一版的正文和草稿查询清掉，动态重读', () => {
    const { queryClient, sync } = setup();
    const artifact = planItem([planVersion(1, { id: 'iiv_a', issueItemId: 'ii_a' })], { id: 'ii_a', type: 'artifact' });
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [plan(), artifact]);
    queryClient.setQueryData(queryKeys.pushedIssueItems('iss_1'), [plan()]);
    const gone = [
      queryKeys.itemVersion('iss_1', 'ii_1', '2'),
      queryKeys.heldReview('iss_1', 'ii_1', 2),
      queryKeys.activities('iss_1'),
    ];
    for (const key of gone) queryClient.setQueryData(key, { stale: true });
    const kept = [queryKeys.itemVersion('iss_1', 'ii_1', '1'), queryKeys.itemVersion('iss_1', 'ii_a', '1')];
    for (const key of kept) queryClient.setQueryData(key, { kept: true });

    sync.applyPush({ type: 'issue.item.versions.deleted', issueId: 'iss_1', versionIds: ['iiv_2'] });

    expect(items(queryClient)).toEqual([
      ['ii_1', [1, 3]],
      ['ii_a', [1]],
    ]);
    expect(items(queryClient, queryKeys.pushedIssueItems('iss_1'))).toEqual([['ii_1', [1, 3]]]);
    for (const key of gone) expect(queryClient.getQueryData(key)).toBeUndefined();
    for (const key of kept) expect(queryClient.getQueryData(key)).toEqual({ kept: true });
    expect(sync.isDeletedVersion('iiv_2')).toBe(true);
    expect(sync.isDeletedVersion('iiv_1')).toBe(false);
    expect(sync.isDeletedItem('ii_1')).toBe(false);
    // By number too: the page whose address has it no longer finds the version itself.
    expect(sync.isDeletedNumber('ii_1', 2)).toBe(true);
    expect(sync.isDeletedNumber('ii_1', 1)).toBe(false);
    expect(sync.isDeletedNumber('ii_a', 2)).toBe(false);
  });

  it('墓碑挡住晚到的推送、写接口返回的版本和重读：被删的版本不回来，同一 item 的新版本照常进来', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [plan()]);
    sync.applyPush({ type: 'issue.item.versions.deleted', issueId: 'iss_1', versionIds: ['iiv_2'] });

    // The push of the item that still had V2, sent before the deletion, arrives after it.
    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: planItem([planVersion(1), planVersion(2, { updatedAt: at(99) }), planVersion(3)]) });
    sync.storeVersion('iss_1', planVersion(2, { updatedAt: at(99) }));
    expect(items(queryClient)).toEqual([['ii_1', [1, 3]]]);
    expect(sync.freshIssueItems('iss_1', [plan()]).map((item) => item.versions.map((v) => v.version))).toEqual([[1, 3]]);

    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: planItem([planVersion(1), planVersion(3), planVersion(4)]) });
    expect(items(queryClient)).toEqual([['ii_1', [1, 3, 4]]]);
  });

  it('列表还没读回来时：推送的副本也滤掉被删的版本；只剩被删版本的推送不凭空建出 item', () => {
    const { queryClient, sync } = setup();
    sync.applyPush({ type: 'issue.item.versions.deleted', issueId: 'iss_1', versionIds: ['iiv_1', 'iiv_2', 'iiv_3'] });
    sync.applyPush({ type: 'issue.item.updated', issueId: 'iss_1', item: plan() });
    expect(queryClient.getQueryData(queryKeys.pushedIssueItems('iss_1'))).toBeUndefined();
    expect(sync.freshIssueItems('iss_1', [plan()])).toEqual([]);
  });

  it('删掉的产物版本的文件：读过的正文和状态清掉（查看器重读后得知已删除），别的版本的文件不动', () => {
    const { queryClient, sync } = setup();
    const file = (id: string) => ({ id, path: `/repo/${id}`, mime: 'text/plain', size: 1, sha256: 'x', stored: true, deviceId: null, modifiedAt: null, width: null, height: null });
    const a = planItem(
      [
        planVersion(1, { id: 'iiv_a1', issueItemId: 'ii_a', file: file('fil_1') }),
        planVersion(2, { id: 'iiv_a2', issueItemId: 'ii_a', file: file('fil_2') }),
      ],
      { id: 'ii_a', type: 'artifact' },
    );
    const b = planItem([planVersion(1, { id: 'iiv_b1', issueItemId: 'ii_b', file: file('fil_3') })], { id: 'ii_b', type: 'artifact' });
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [a, b]);
    for (const id of ['fil_1', 'fil_2', 'fil_3']) {
      queryClient.setQueryData(queryKeys.fileText('iss_1', id), { text: id });
      queryClient.setQueryData(queryKeys.fileState('iss_1', id), { state: id });
    }

    sync.applyRemoval('iss_1', { itemIds: ['ii_b'], versionIds: ['iiv_a2'] });

    for (const id of ['fil_2', 'fil_3']) {
      expect(queryClient.getQueryData(queryKeys.fileText('iss_1', id))).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.fileState('iss_1', id))).toBeUndefined();
    }
    expect(queryClient.getQueryData(queryKeys.fileText('iss_1', 'fil_1'))).toEqual({ text: 'fil_1' });
  });

  it('applyRemoval：itemIds 整个删掉，versionIds 只删这几版', () => {
    const { queryClient, sync } = setup();
    const artifact = planItem([planVersion(1, { id: 'iiv_a', issueItemId: 'ii_a' })], { id: 'ii_a', type: 'artifact' });
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [plan(), artifact]);

    sync.applyRemoval('iss_1', { itemIds: ['ii_a'], versionIds: ['iiv_3'] });

    expect(items(queryClient)).toEqual([['ii_1', [1, 2]]]);
    expect(sync.isDeletedItem('ii_a')).toBe(true);
    expect(sync.isDeletedVersion('iiv_3')).toBe(true);
  });

  it('不认识的、缺字段的删除版本推送被忽略', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issueItems('iss_1'), [plan()]);
    sync.applyPush({ type: 'issue.item.versions.deleted', issueId: 'iss_1' } as never);
    sync.applyPush({ type: 'issue.item.versions.deleted', issueId: 'iss_1', versionIds: [1, 'iiv_2'] } as never);
    expect(items(queryClient)).toEqual([['ii_1', [1, 3]]]);
  });
});

describe('离开审阅页时还在保存的草稿', () => {
  const written = { annotations: [], comment: '先做第二步' };

  it('保存返回之前再打开这一版，拿到的是离开时页面上的草稿；保存结束后不再留着', () => {
    const { sync } = setup();
    expect(sync.heldReview('iss_1', 'ii_1', 2)).toBeUndefined();

    const hold = sync.holdReview('iss_1', 'ii_1', 2, written);

    expect(sync.heldReview('iss_1', 'ii_1', 2)).toEqual(written);
    sync.releaseReview('iss_1', 'ii_1', 2, hold);
    expect(sync.heldReview('iss_1', 'ii_1', 2)).toBeUndefined();
  });

  it('别的版本、别的 Issue 拿不到它', () => {
    const { sync } = setup();
    sync.holdReview('iss_1', 'ii_1', 2, written);

    expect(sync.heldReview('iss_1', 'ii_1', 1)).toBeUndefined();
    expect(sync.heldReview('iss_2', 'ii_1', 2)).toBeUndefined();
  });

  it('前一次保存结束时，这一版上已经留了更新的一份：更新的那份还在', () => {
    const { sync } = setup();
    const earlier = sync.holdReview('iss_1', 'ii_1', 2, written);
    const later = { annotations: [], comment: '先做第二步，再做第一步' };
    const hold = sync.holdReview('iss_1', 'ii_1', 2, later);

    sync.releaseReview('iss_1', 'ii_1', 2, earlier);

    expect(sync.heldReview('iss_1', 'ii_1', 2)).toEqual(later);
    sync.releaseReview('iss_1', 'ii_1', 2, hold);
    expect(sync.heldReview('iss_1', 'ii_1', 2)).toBeUndefined();
  });
});

describe('推送的时间线条目写进缓存', () => {
  it('新增的条目接到时间线后面，重复收到不会出现两次', async () => {
    const { load, sync, ids } = setup(() => ({
      items: [assistantText(1), assistantText(2)],
      hasMore: false,
      turnsBefore: 0,
    }));
    await load();

    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_1', item: assistantText(3) });
    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_1', item: assistantText(3) });

    expect(ids()).toEqual([1, 2, 3]);
  });

  it('已有条目的更新替换原来那条', async () => {
    const { load, sync, timeline } = setup(() => ({
      items: [toolCall(4, 'running', 't1')],
      hasMore: false,
      turnsBefore: 0,
    }));
    await load();

    sync.applyPush({ type: 'session.item.updated', sessionId: 'ses_1', item: toolCall(4, 'done', 't2') });

    expect(timeline()?.items[0]).toMatchObject({ id: 4, state: 'done' });
  });

  it('发消息的响应里的那条也写进时间线', async () => {
    const { load, sync, ids } = setup(() => ({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 }));
    await load();

    sync.storeItem(userMessage(2, 'delivered'));

    expect(ids()).toEqual([1, 2]);
  });

  it('第一页还没读回来时收到的条目，在读回来之后合并进去', async () => {
    let answer: (page: ItemPage) => void = () => {};
    const queryClient = new QueryClient();
    const listItems = vi.fn(() => new Promise<ItemPage>((resolve) => (answer = resolve)));
    const sync = new ServerSync(queryClient, { listItems });

    const loading = sync.loadTimeline('ses_1');
    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_1', item: assistantText(3) });
    sync.applyPush({ type: 'session.item.updated', sessionId: 'ses_1', item: toolCall(2, 'done', 't2') });
    answer({ items: [assistantText(1), toolCall(2, 'running', 't1')], hasMore: false, turnsBefore: 0 });
    const timeline = await loading;

    expect(timeline.items.map((item) => item.id)).toEqual([1, 2, 3]);
    expect(timeline.items[1]).toMatchObject({ state: 'done' });
  });

  it('只保留订阅中的会话在第一页读回来之前收到的条目', async () => {
    const { sync } = setup(() => ({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 }));

    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_1', item: assistantText(3) });
    sync.forget('ses_1');
    const timeline = await sync.loadTimeline('ses_1');

    expect(timeline.items.map((item) => item.id)).toEqual([1]);
  });
});

it('共享读者各释放一次，重复释放不清别的读者，最后释放仅清自己的会话', async () => {
  const { sync } = setup(() => ({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 }));
  const first = sync.retainTimeline('ses_1');
  const second = sync.retainTimeline('ses_1');
  const other = sync.retainTimeline('ses_2');
  sync.storeItem(assistantText(3));
  sync.storeItem(assistantText(3, '另一会话', 'ses_2'));
  first();
  first();
  expect((await sync.loadTimeline('ses_1')).items.map((i) => i.id)).toEqual([1, 3]);
  sync.storeItem(assistantText(4));
  second();
  expect((await sync.loadTimeline('ses_1')).items.map((i) => i.id)).toEqual([1]);
  expect((await sync.loadTimeline('ses_2')).items.map((i) => i.id)).toEqual([1, 3]);
  other();
});

describe('向上翻页', () => {
  it('读取最早一条之前的条目，放到前面', async () => {
    const pages: Record<string, ItemPage> = {
      newest: { items: [assistantText(10), assistantText(11)], hasMore: true, turnsBefore: 0 },
      'before=10': { items: [assistantText(4), assistantText(7)], hasMore: false, turnsBefore: 0 },
    };
    const { queryClient, load, sync, listItems, ids, timeline } = setup((query) =>
      query.before === undefined ? pages.newest! : pages[`before=${query.before}`]!,
    );
    await load();

    await sync.loadOlder('ses_1');

    expect(listItems).toHaveBeenLastCalledWith('ses_1', { before: 10 });
    expect(ids()).toEqual([4, 7, 10, 11]);
    expect(timeline()?.hasOlder).toBe(false);
  });

  it('turnsBefore 跟着持有的第一条：第一页读入，翻页后用较早那一页的，推送和重连补齐不改', async () => {
    const { load, sync, timeline } = setup((query) => {
      if (query.limit !== undefined) {
        return query.before === undefined
          ? { items: [assistantText(10), assistantText(11), assistantText(12)], hasMore: true, turnsBefore: 3 }
          : { items: [assistantText(4), assistantText(7)], hasMore: true, turnsBefore: 1 };
      }
      return query.before === undefined
        ? { items: [assistantText(10), assistantText(11)], hasMore: true, turnsBefore: 3 }
        : { items: [assistantText(4), assistantText(7)], hasMore: true, turnsBefore: 1 };
    });
    await load();
    expect(timeline()?.turnsBefore).toBe(3);

    sync.storeItem(assistantText(12));
    expect(timeline()?.turnsBefore).toBe(3);

    await sync.loadOlder('ses_1');
    expect(timeline()?.turnsBefore).toBe(1);

    await sync.afterReady(['ses_1']);
    expect(timeline()?.items.map((item) => item.id)).toEqual([4, 7, 10, 11, 12]);
    expect(timeline()?.turnsBefore).toBe(1);
  });

  it('没有更早的条目时不再请求', async () => {
    const { queryClient, load, sync, listItems } = setup(() => ({
      items: [assistantText(1)],
      hasMore: false,
      turnsBefore: 0,
    }));
    await load();

    await sync.loadOlder('ses_1');

    expect(listItems).toHaveBeenCalledTimes(1);
  });
});

describe('重连补齐已加载范围', () => {
  /** Settles to 'done', or to 'hung' when it has not after a moment. */
  const settles = (work: Promise<void>) =>
    Promise.race([work.then(() => 'done'), new Promise((resolve) => setTimeout(() => resolve('hung'), 200))]);

  // Storybook resets the pretend server, the cache and the push channel between stories, and calls
  // dispose() on the one ServerSync they share (sa-web F1, KI: ReconnectInterruptFailure).
  it('dispose 之后：上一个故事挂着的补齐不被复用，下一次重连照常读取并补齐', async () => {
    let hang = true;
    const latest = [toolCall(2, 'done', at(8))];
    const { load, sync, queryClient, listItems, timeline } = setup((query) => {
      if (query.limit === undefined) return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
      // The reset drops the pretend server's timer: that read never answers.
      if (hang) return new Promise<ItemPage>(() => {});
      return { items: latest, hasMore: false, turnsBefore: 0 };
    });
    await load();
    const before = sync.afterReady(['ses_1']);

    sync.dispose();
    queryClient.clear();
    hang = false;
    await load();
    const reads = listItems.mock.calls.length;
    expect(await settles(sync.afterReady(['ses_1']))).toBe('done');
    expect(listItems).toHaveBeenCalledTimes(reads + 1);
    expect(timeline()?.items).toEqual(latest);
    expect(await settles(before)).toBe('hung');
  });

  it('dispose 之后：上一个故事的补齐晚到也不注销下一次的补齐', async () => {
    const answers: ((page: ItemPage) => void)[] = [];
    const { load, sync, queryClient, listItems } = setup((query) => {
      if (query.limit === undefined) return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
      return new Promise<ItemPage>((resolve) => answers.push(resolve));
    });
    const page = { items: [toolCall(2, 'done', at(8))], hasMore: false, turnsBefore: 0 };
    await load();
    const before = sync.afterReady(['ses_1']);
    sync.dispose();
    queryClient.clear();
    await load();
    const current = sync.afterReady(['ses_1']);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    /** Answers every read but this story's first one until `work` settles. */
    const answerUntil = async (work: Promise<unknown>, keep: number) => {
      let answered = 0;
      while ((await settles(work.then(() => undefined))) === 'hung') {
        for (; answered < answers.length; answered++) if (answered !== keep) answers[answered]!(page);
      }
    };
    // The earlier story's catch-up runs to its end while this one is still reading.
    await answerUntil(before, 1);
    const reads = listItems.mock.calls.length;
    // Another ready joins this story's catch-up instead of starting one of its own.
    const joined = sync.afterReady(['ses_1']);
    expect(listItems).toHaveBeenCalledTimes(reads);
    answers[1]!(page);
    await answerUntil(Promise.all([current, joined]), -1);
  });

  it('dispose 之后：上一个故事留下的范围外推送不合并进下一次的时间线', async () => {
    const { load, sync, queryClient, timeline } = setup((query) =>
      query.before === undefined
        ? { items: [assistantText(50)], hasMore: true, turnsBefore: 0 }
        : { items: [assistantText(1)], hasMore: false, turnsBefore: 0 },
    );
    await load();
    // Out of the loaded range: held until its page is read.
    sync.storeItem({ ...assistantText(1), text: '上一个故事的推送', updatedAt: at(8) });
    sync.dispose();
    queryClient.clear();
    await load();
    await sync.loadOlder('ses_1');
    expect(timeline()?.items[0]).toEqual(assistantText(1));
  });

  it('范围外旧推送不拉低分页边界，稍后翻到该页仍合并最新值', async () => {
    const items = Array.from({ length: 10000 }, (_, i) => assistantText(i + 1));
    const { load, sync, timeline, listItems, ids } = setup((query) => pageOf(items, query));
    await load();
    const updated = { ...assistantText(1), text: '历史最新值', updatedAt: at(8) };
    sync.storeItem(updated);
    sync.storeItem({ ...updated, text: '乱序旧值', updatedAt: at(7) });
    sync.storeItem({ ...assistantText(9999), text: '已加载更新', updatedAt: at(8) });
    expect(ids()).toEqual(Array.from({ length: 50 }, (_, i) => i + 9951));
    expect(timeline()?.items.find((item) => item.id === 9999)).toMatchObject({ text: '已加载更新' });
    await sync.afterReady(['ses_1']);
    expect(listItems).toHaveBeenCalledTimes(2);
    await sync.loadOlder('ses_1');
    expect(listItems).toHaveBeenLastCalledWith('ses_1', { before: 9951 });
    expect(timeline()?.hasOlder).toBe(true);
    // Even an equal-time HTTP copy cannot replace the previously received update.
    items[0] = { ...updated, text: '相同时间的旧副本' };
    while (timeline()?.hasOlder) await sync.loadOlder('ses_1');
    expect(ids()).toEqual(items.map((item) => item.id));
    expect(timeline()?.items[0]).toEqual(updated);
  });

  it('首屏读取期间的范围外推送也不制造历史缺口', async () => {
    let answer!: (page: ItemPage) => void;
    const { load, sync, ids, timeline } = setup(
      () =>
        new Promise<ItemPage>((resolve) => {
          answer = resolve;
        }),
    );
    const loading = load();
    sync.storeItem({ ...assistantText(1), text: '旧条目更新', updatedAt: at(8) });
    answer({ items: [assistantText(50)], hasMore: true, turnsBefore: 0 });
    await loading;
    expect(ids()).toEqual([50]);
    const older = sync.loadOlder('ses_1');
    answer({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 });
    await older;
    expect(timeline()?.items[0]).toMatchObject({ text: '旧条目更新' });
  });

  it('旧补齐请求 reject 后，新 ready 仍重试并补齐；下轮可再次启动', async () => {
    let reject!: (error: Error) => void;
    let reads = 0;
    const { load, sync, timeline, listItems } = setup((query) => {
      if (query.limit === undefined) return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
      if (++reads === 1)
        return new Promise<ItemPage>((_resolve, fail) => {
          reject = fail;
        });
      return { items: [toolCall(2, 'done', at(8)), assistantText(3)], hasMore: false, turnsBefore: 0 };
    });
    await load();
    const first = sync.afterReady(['ses_1']);
    const second = sync.afterReady(['ses_1']);
    reject(new Error('old connection lost'));
    await Promise.all([first, second]);
    expect(timeline()?.items).toEqual([toolCall(2, 'done', at(8)), assistantText(3)]);
    expect(listItems).toHaveBeenCalledTimes(3);
    await sync.afterReady(['ses_1']);
    expect(listItems).toHaveBeenCalledTimes(4);
  });

  it('旧 interrupt 的错误、混合新增、跨页更新都补齐，重复推送不重复，保留向上翻页', async () => {
    const interrupt: Item = { ...assistantText(220), kind: 'interrupt' };
    const items: Item[] = Array.from({ length: 300 }, (_, i) => assistantText(i + 1));
    items[219] = interrupt;
    const { load, sync, timeline, listItems, ids } = setup((query) => pageOf(items, query));
    await load();
    await sync.loadOlder('ses_1');
    const failed: Item = { ...interrupt, updatedAt: at(5), error: '打断失败' };
    items[219] = failed;
    items.push(...Array.from({ length: 210 }, (_, i) => assistantText(i + 301)));
    await sync.afterReady(['ses_1']);
    expect(timeline()?.items.find((item) => item.id === 220)).toEqual(failed);
    sync.storeItem(failed);
    sync.storeItem(items[499]!);
    expect(ids()).toEqual(Array.from({ length: 310 }, (_, i) => i + 201));
    expect(timeline()?.hasOlder).toBe(true);
    expect(listItems.mock.calls.slice(2).map((call) => call[1])).toEqual([
      { limit: 120 },
      { limit: 200, before: 391 },
    ]);
  });

  it.each([at(5), at(6)])('旧 HTTP 响应不能覆盖读取期间的推送（推送时间 %s）', async (updatedAt) => {
    let answer!: (page: ItemPage) => void;
    const { load, sync, timeline } = setup((query) =>
      query.limit !== undefined
        ? new Promise<ItemPage>((resolve) => {
            answer = resolve;
          })
        : { items: [toolCall(2, 'running', at(5))], hasMore: false, turnsBefore: 0 },
    );
    await load();
    const pending = sync.afterReady(['ses_1']);
    sync.storeItem(toolCall(2, 'done', updatedAt));
    answer({ items: [toolCall(2, 'running', at(5))], hasMore: false, turnsBefore: 0 });
    await pending;
    expect(timeline()?.items[0]).toMatchObject({ state: 'done' });
  });

  it.each(['first', 'older'] as const)('重连跨过 %s 读取：读到的照样用，随后补读断线期间变了的', async (kind) => {
    let answer!: (page: ItemPage) => void;
    const reads: object[] = [];
    const { load, sync, timeline } = setup((query) => {
      reads.push(query);
      if (query.limit !== undefined)
        return { items: [toolCall(2, 'done', at(5)), assistantText(10)], hasMore: false, turnsBefore: 0 };
      if (kind === 'older' && query.before === undefined)
        return { items: [assistantText(10)], hasMore: true, turnsBefore: 0 };
      return new Promise<ItemPage>((resolve) => (answer = resolve));
    });
    if (kind === 'older') await load();
    const pending = kind === 'first' ? load() : sync.loadOlder('ses_1');
    await vi.waitFor(() => expect(answer).toBeDefined());
    await sync.afterReady(['ses_1']);
    answer({ items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 });
    await pending;
    expect(timeline()?.items.find((item) => item.id === 2)).toMatchObject({ state: 'running' });
    await vi.waitFor(() =>
      expect(timeline()?.items.find((item) => item.id === 2)).toMatchObject({ state: 'done' }),
    );
    // The page itself is not asked for again: only the catch-up says how much.
    const own = kind === 'first' ? {} : { before: 10 };
    expect(reads.filter((query) => JSON.stringify(query) === JSON.stringify(own))).toHaveLength(1);
  });

  it('补齐中再次重连合并执行，上一连接的慢响应不恢复旧状态', async () => {
    let answer!: (page: ItemPage) => void;
    let reads = 0;
    const { load, sync, timeline, listItems } = setup((query) => {
      if (query.limit === undefined) return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
      if (++reads === 1)
        return new Promise<ItemPage>((resolve) => {
          answer = resolve;
        });
      return { items: [toolCall(2, 'done', at(5)), assistantText(3)], hasMore: false, turnsBefore: 0 };
    });
    await load();
    const first = sync.afterReady(['ses_1']);
    const second = sync.afterReady(['ses_1']);
    expect(reads).toBe(1);
    answer({ items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 });
    await Promise.all([first, second]);
    expect(timeline()?.items).toEqual([toolCall(2, 'done', at(5)), assistantText(3)]);
    expect(listItems).toHaveBeenCalledTimes(3);
  });

  it('持续新增不会移动本轮补齐终点；未加载的历史不被扫描', async () => {
    let items = Array.from({ length: 1000 }, (_, i) => assistantText(i + 1));
    const { load, sync, timeline, listItems } = setup((query) => {
      const page = pageOf(items, query);
      if (query.limit !== undefined) {
        const next = assistantText(items.length + 1);
        items.push(next);
        sync.storeItem(next);
      }
      return page;
    });
    await load();
    await sync.afterReady(['ses_1']);
    expect(listItems).toHaveBeenCalledTimes(2);
    expect(timeline()?.items).toHaveLength(51);
    expect(timeline()?.items[0]?.id).toBe(951);
  });

  it('空缓存不补；空时间线会补；其他查询失效，时间线不整体替换', async () => {
    const { load, sync, queryClient, listItems } = setup(() => ({ items: [], hasMore: false, turnsBefore: 0 }));
    await sync.afterReady(['ses_1']);
    expect(listItems).not.toHaveBeenCalled();
    await load();
    queryClient.setQueryData(queryKeys.issue('iss_1'), issue());
    await sync.afterReady(['ses_1']);
    expect(listItems).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(queryKeys.issue('iss_1'))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(queryKeys.timeline('ses_1'))?.isInvalidated).toBe(false);
  });
});

describe('接收通知的设备', () => {
  const device = (id: string, name: string) => ({
    id,
    name,
    endpoint: `https://web.push.apple.com/${id}`,
    createdAt: '2026-10-28T10:00:00.000Z',
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailure: null,
    deliveryScope: 'local' as const,
    hostId: null,
    requiresReenable: false,
    goneAt: null,
  });

  it('开启、改名、测试的回答写进列表：同一 id 原地替换，新的接在最后', () => {
    const { sync, queryClient } = setup();
    queryClient.setQueryData(queryKeys.push, {
      publicKey: 'BKey',
      subscriptions: [device('psub_1', 'iPhone'), device('psub_2', 'Mac')],
    });
    sync.storePushSubscription(device('psub_1', 'iPhone 16'));
    sync.storePushSubscription(device('psub_3', 'iPad'));
    expect(queryClient.getQueryData(queryKeys.push)).toEqual({
      publicKey: 'BKey',
      subscriptions: [device('psub_1', 'iPhone 16'), device('psub_2', 'Mac'), device('psub_3', 'iPad')],
    });
  });

  it('移除的从列表里拿掉', () => {
    const { sync, queryClient } = setup();
    queryClient.setQueryData(queryKeys.push, {
      publicKey: 'BKey',
      subscriptions: [device('psub_1', 'iPhone'), device('psub_2', 'Mac')],
    });
    sync.dropPushSubscription('psub_1');
    expect(queryClient.getQueryData(queryKeys.push)).toEqual({
      publicKey: 'BKey',
      subscriptions: [device('psub_2', 'Mac')],
    });
  });

  it('还没读过列表时什么都不写', () => {
    const { sync, queryClient } = setup();
    sync.storePushSubscription(device('psub_1', 'iPhone'));
    sync.dropPushSubscription('psub_1');
    expect(queryClient.getQueryData(queryKeys.push)).toBeUndefined();
  });
});


describe('提交列表的重新读取', () => {
  /** An activity of the issue, of `kind`, as the push brings it. */
  const activity = (kind: string, issueId = 'iss_1', id = `act_${kind}`): IssueActivity =>
    ({
      id,
      issueId,
      sessionId: 'ses_1',
      sessionItemId: null,
      attention: null,
      kind,
      data: {},
      createdAt: at(1),
      updatedAt: at(1),
    }) as IssueActivity;

  it.each(['verification_submitted', 'review_submitted', 'artifacts_submitted', 'verification_plan_uploaded'])(
    '%s 的推送让这个 Issue 的提交列表重新读；别的 Issue 的不动',
    async (kind) => {
      vi.useFakeTimers();
      const { queryClient, sync } = setup();
      const mine = queryKeys.submissions('iss_1');
      const other = queryKeys.submissions('iss_2');
      for (const key of [mine, other]) queryClient.setQueryData(key, []);
      sync.storeActivity(activity(kind));
      await vi.advanceTimersByTimeAsync(301);
      expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
      sync.dispose();
      vi.useRealTimers();
    },
  );

  it('别的动态不读；同一阵里交了三种只读一次', async () => {
    vi.useFakeTimers();
    const { queryClient, sync } = setup();
    const key = queryKeys.submissions('iss_1');
    queryClient.setQueryData(key, []);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    sync.storeActivity(activity('agent_reply'));
    await vi.advanceTimersByTimeAsync(301);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    for (const kind of ['verification_submitted', 'review_submitted', 'artifacts_submitted'])
      sync.storeActivity(activity(kind));
    await vi.advanceTimersByTimeAsync(301);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    expect(invalidate.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'submissions')).toHaveLength(1);
    sync.dispose();
    vi.useRealTimers();
  });

  it.each([
    ['artifact', true],
    ['plan', false],
  ] as const)('%s 的 item 推送：提交列表重新读 = %s', async (type, read) => {
    vi.useFakeTimers();
    const { queryClient, sync } = setup();
    const key = queryKeys.submissions('iss_1');
    queryClient.setQueryData(key, []);
    sync.storeIssueItem({ ...planItem([]), type, issueId: 'iss_1' });
    await vi.advanceTimersByTimeAsync(301);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(read);
    sync.dispose();
    vi.useRealTimers();
  });
});

describe('刚存进去的 Issue（写完马上要知道主会话是哪条）', () => {
  // A page rendered with `before`; an answer to what it did is stored; before it renders again, the
  // page asks which session is the main one now (the phone goes to that session's page).
  const first = (fields: Partial<Session> = {}) =>
    session({ id: 'ses_first', status: 'ended', createdAt: at(1), updatedAt: at(5), ...fields });
  const before = () => issue({ updatedAt: at(5), run: { session: first(), sessions: [first()] } });

  it('新建了会话：读到刚存进去的 Issue，主会话是新会话，不是渲染时的那条', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), before());
    const made = session({ id: 'ses_made', previousSessionId: 'ses_first', createdAt: at(10), updatedAt: at(10) });
    sync.storeIssue(issue({ updatedAt: at(10), run: { session: made, sessions: [first(), made] } }));

    expect(sync.currentIssue(before()).run.session?.id).toBe('ses_made');
  });

  it('清空了会话：没有主会话', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.issue('iss_1'), before());
    sync.dropSessions('iss_1', ['ses_first']);
    sync.storeIssue(issue({ updatedAt: at(10), run: { status: 'draft', session: null, sessions: [] } }));

    expect(sync.currentIssue(before())).toMatchObject({ run: { status: 'draft', session: null, sessions: [] } });
  });

  it('只在 Workbench 的列表里：读到那里的', () => {
    const { queryClient, sync } = setup();
    queryClient.setQueryData(queryKeys.workbench, { cards: [{ issue: before() }] });
    const made = session({ id: 'ses_made', createdAt: at(10), updatedAt: at(10) });
    sync.storeIssue(issue({ updatedAt: at(10), run: { session: made, sessions: [first(), made] } }));

    expect(sync.currentIssue(before()).run.session?.id).toBe('ses_made');
  });

  it('缓存里没有这个 Issue：就是给的那份', () => {
    const { sync } = setup();
    const held = before();
    expect(sync.currentIssue(held)).toBe(held);
  });
});

/** Two session tables number their items on their own: an Issue's and a Coordinator's `as_` can both hold item 7. */
describe('两个会话的整数 item ID 相同：在途读取和推送按会话分开', () => {
  const of = (sessionId: string, id: number, minute = 0): Item => ({
    ...assistantText(id, `${sessionId} 的 ${id}`, sessionId),
    updatedAt: at(minute),
  });

  /** A server played by hand: each read waits until the test answers it with items of its own session. */
  function held() {
    const calls: { sessionId: string; resolve: (page: ItemPage) => void }[] = [];
    const queryClient = new QueryClient();
    const sync = new ServerSync(queryClient, {
      listItems: (sessionId: string) => new Promise<ItemPage>((resolve) => calls.push({ sessionId, resolve })),
    });
    const settle = async () => {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    };
    const answer = async (index: number, ids: number[], hasMore = false) => {
      const [call] = calls.splice(index, 1);
      call!.resolve({ items: ids.map((id) => of(call!.sessionId, id)), hasMore, turnsBefore: 0 });
      await settle();
    };
    const load = (sessionId: string, ids: number[]) =>
      queryClient.setQueryData<Timeline>(queryKeys.timeline(sessionId), {
        items: ids.map((id) => of(sessionId, id)),
        hasOlder: true,
        turnsBefore: 0,
      });
    const push = (sessionId: string, id: number, minute: number) =>
      sync.applyPush({ type: 'session.item.updated', sessionId, item: of(sessionId, id, minute) });
    /** Each held item as `id sessionId text`. */
    const rows = (sessionId: string) =>
      queryClient
        .getQueryData<Timeline>(queryKeys.timeline(sessionId))
        ?.items.map((item) => `${item.id} ${item.sessionId} ${item.kind === 'assistant_text' ? item.text : ''}`);
    return { sync, queryClient, calls, answer, load, push, rows, settle };
  }

  const row = (sessionId: string, id: number) => `${id} ${sessionId} ${sessionId} 的 ${id}`;

  it('翻更早的跨过一次重连，重发期间另一个会话推来同号 item：两边各是各的', async () => {
    const { sync, calls, answer, load, push, rows, settle } = held();
    load('as_a', [8]);
    load('ses_b', [7]);
    const older = sync.loadOlder('as_a');
    await settle();
    await sync.afterReady([]);
    await answer(0, [7]);
    expect(calls.map((call) => call.sessionId)).toEqual(['as_a']);
    push('ses_b', 7, 5);
    await answer(0, [7]);
    await older;
    expect(rows('as_a')).toEqual([row('as_a', 7), row('as_a', 8)]);
    expect(rows('ses_b')).toEqual([row('ses_b', 7)]);
  });

  it('首读在途时另一个会话推来同号 item：首读只带自己的', async () => {
    const { sync, answer, push, settle } = held();
    const loading = sync.loadTimeline('as_a');
    await settle();
    push('ses_b', 7, 5);
    await answer(0, [7]);
    const timeline = await loading;
    expect(timeline.items.map((item) => item.sessionId)).toEqual(['as_a']);
  });

  it('补读在途时另一个会话推来同号 item：补读只写自己的', async () => {
    const { sync, answer, load, push, rows, settle } = held();
    load('as_a', [7]);
    load('ses_b', [7]);
    const caught = sync.refreshTimeline('as_a');
    await settle();
    push('ses_b', 7, 5);
    await answer(0, [7]);
    await caught;
    expect(rows('as_a')).toEqual([row('as_a', 7)]);
    expect(rows('ses_b')).toEqual([row('ses_b', 7)]);
  });

  it('property（固定种子）：任意交错的翻页、推送、重连和回答，缓存里从不出现别的会话的条目', async () => {
    const sessions = ['ses_x', 'as_y', 'as_z'];
    const ids = [1, 2, 3, 4, 5];
    for (let seed = 1; seed <= 200; seed += 1) {
      let state = seed;
      const below = (n: number) => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      const { sync, calls, answer, load, push, rows, settle } = held();
      for (const sessionId of sessions) load(sessionId, [6]);
      const reads = sessions.map((sessionId) => sync.loadOlder(sessionId));
      await settle();
      for (let step = 0; step < 20 && calls.length > 0; step += 1) {
        const move = below(4);
        if (move === 0) await sync.afterReady([]);
        else if (move === 1) await answer(below(calls.length), ids);
        else push(sessions[below(3)]!, ids[below(5)]!, 1 + below(9));
      }
      while (calls.length > 0) await answer(0, ids);
      await Promise.all(reads);
      for (const sessionId of sessions)
        expect(rows(sessionId), `seed ${seed} ${sessionId}`).toEqual([...ids, 6].map((id) => row(sessionId, id)));
    }
  });
});

describe('不重连换订阅之后只补读新加的会话（afterSubscribed）', () => {
  it('已经读过的时间线：补读一轮；不换代，别的查询不重读，在途的别的读取照常有效', async () => {
    let answer!: (page: ItemPage) => void;
    const { load, sync, queryClient, listItems, timeline } = setup((query) => {
      if (query.limit !== undefined) return { items: [toolCall(2, 'done', at(8)), assistantText(3)], hasMore: false, turnsBefore: 0 };
      return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
    });
    await load('ses_1');
    // Another session's first read is on its way: a new generation would have it read again.
    listItems.mockImplementationOnce(() => new Promise<ItemPage>((resolve) => (answer = resolve)));
    const other = load('ses_2');
    await vi.waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    await sync.afterSubscribed(['ses_1']);
    answer({ items: [assistantText(7)], hasMore: false, turnsBefore: 0 });
    await other;

    expect(timeline('ses_1')?.items).toEqual([toolCall(2, 'done', at(8)), assistantText(3)]);
    expect(listItems.mock.calls.map(([id, query]) => [id, query])).toEqual([
      ['ses_1', undefined],
      ['ses_2', undefined],
      ['ses_1', { limit: 21 }],
    ]);
    expect(timeline('ses_2')?.items).toEqual([assistantText(7)]);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('不打扰 Coordinator 页面：不当作新连接', async () => {
    const { sync } = setup();
    const ready = vi.spyOn(sync.coordinators, 'ready');

    await sync.afterSubscribed(['ses_1']);

    expect(ready).not.toHaveBeenCalled();
  });

  it('首读还在途时订阅生效：读到的马上用，不重读第一页，随后补上两者之间的', async () => {
    const answers: ((page: ItemPage) => void)[] = [];
    const { load, sync, listItems, ids } = setup(() => new Promise<ItemPage>((resolve) => answers.push(resolve)));
    const loading = load();
    await vi.waitFor(() => expect(answers).toHaveLength(1));

    await sync.afterSubscribed(['ses_1']);
    // The first read was answered with what was there before the subscription took effect.
    answers[0]!({ items: [assistantText(1)], hasMore: false, turnsBefore: 0 });
    await loading;
    expect(ids()).toEqual([1]);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!({ items: [assistantText(1), assistantText(2)], hasMore: false, turnsBefore: 0 });
    await vi.waitFor(() => expect(ids()).toEqual([1, 2]));

    expect(listItems.mock.calls.map(([, query]) => query)).toEqual([undefined, { limit: 21 }]);
  });

  it('订阅一直不生效：第一页照样显示；生效后不清空、不重读第一页，只补读', async () => {
    const { load, sync, listItems, ids, timeline } = setup((query) =>
      query.limit === undefined
        ? { items: [assistantText(1), toolCall(2, 'running')], hasMore: false, turnsBefore: 0 }
        : { items: [assistantText(1), toolCall(2, 'done', at(8)), assistantText(3)], hasMore: false, turnsBefore: 0 },
    );
    await load();
    expect(ids()).toEqual([1, 2]);

    const caught = sync.afterSubscribed(['ses_1']);
    expect(ids()).toEqual([1, 2]);
    await caught;

    expect(timeline()?.items).toEqual([assistantText(1), toolCall(2, 'done', at(8)), assistantText(3)]);
    expect(listItems.mock.calls.map(([, query]) => query)).toEqual([undefined, { limit: 22 }]);
  });

  it('第一段和往前一段可以各说要几条', async () => {
    const items = Array.from({ length: 100 }, (_, i) => assistantText(i + 1));
    const { queryClient, sync, listItems, ids } = setup((query) => pageOf(items, query));
    await queryClient.fetchQuery({
      queryKey: queryKeys.timeline('ses_1'),
      queryFn: () => sync.loadTimeline('ses_1', undefined, 20),
    });
    await sync.loadOlder('ses_1', undefined, 30);
    expect(listItems.mock.calls.map(([, query]) => query)).toEqual([{ limit: 20 }, { limit: 30, before: 81 }]);
    expect(ids()).toEqual(items.slice(50).map((item) => item.id));
  });

  it('补读失败之前又要求补读：接着再补，不丢掉后来的那次', async () => {
    const answers: PromiseWithResolvers<ItemPage>[] = [];
    const { load, sync, timeline } = setup((query) => {
      if (query.limit === undefined) return { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 };
      answers.push(Promise.withResolvers<ItemPage>());
      return answers.at(-1)!.promise;
    });
    await load();
    const caught = sync.refreshTimeline('ses_1');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const subscribed = sync.afterSubscribed(['ses_1']);
    answers[0]!.reject(new Error('读不到'));
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!.resolve({ items: [toolCall(2, 'done', at(8))], hasMore: false, turnsBefore: 0 });
    await Promise.all([caught, subscribed]);
    expect(timeline()?.items).toEqual([toolCall(2, 'done', at(8))]);
  });

  it('补读还在途：读完之后再补一轮', async () => {
    const answers: ((page: ItemPage) => void)[] = [];
    const { load, sync, listItems, timeline } = setup((query) =>
      query.limit !== undefined
        ? new Promise<ItemPage>((resolve) => answers.push(resolve))
        : { items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 },
    );
    await load();
    const caught = sync.refreshTimeline('ses_1');
    await vi.waitFor(() => expect(answers).toHaveLength(1));

    const subscribed = sync.afterSubscribed(['ses_1']);
    answers[0]!({ items: [toolCall(2, 'running')], hasMore: false, turnsBefore: 0 });
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!({ items: [toolCall(2, 'done', at(8))], hasMore: false, turnsBefore: 0 });
    await Promise.all([caught, subscribed]);

    expect(timeline()?.items).toEqual([toolCall(2, 'done', at(8))]);
    expect(listItems).toHaveBeenCalledTimes(3);
  });

  it('补读和往前翻同时在途：往前翻那一页照样用，再补读一次，订阅生效前变了的旧条目补上', async () => {
    const newest = Array.from({ length: 50 }, (_, i) => assistantText(i + 51));
    const older = (state: 'running' | 'done') =>
      Array.from({ length: 50 }, (_, i) => (i + 1 === 30 ? toolCall(30, state, at(state === 'done' ? 8 : 1)) : assistantText(i + 1)));
    const catchUps: ((page: ItemPage) => void)[] = [];
    const olderReads: ((page: ItemPage) => void)[] = [];
    const { load, sync, timeline } = setup((query) => {
      if (query.limit !== undefined) return new Promise<ItemPage>((resolve) => catchUps.push(resolve));
      if (query.before === 51) return new Promise<ItemPage>((resolve) => olderReads.push(resolve));
      return { items: newest, hasMore: true, turnsBefore: 0 };
    });
    await load();
    const caught = sync.refreshTimeline('ses_1');
    const paged = sync.loadOlder('ses_1');
    await vi.waitFor(() => expect([catchUps.length, olderReads.length]).toEqual([1, 1]));

    const subscribed = sync.afterSubscribed(['ses_1']);
    // Both catch-up rounds end before the older page comes back: they only scan what was loaded.
    catchUps[0]!({ items: newest, hasMore: true, turnsBefore: 0 });
    await vi.waitFor(() => expect(catchUps).toHaveLength(2));
    catchUps[1]!({ items: newest, hasMore: true, turnsBefore: 0 });
    await Promise.all([caught, subscribed]);
    // The older page was read before #30 changed and the subscription took effect.
    olderReads[0]!({ items: older('running'), hasMore: false, turnsBefore: 0 });
    await paged;
    expect(timeline()?.items).toHaveLength(100);
    // The third round reaches back over the page just put in front.
    await vi.waitFor(() => expect(catchUps).toHaveLength(3));
    catchUps[2]!({ items: [...older('done'), ...newest], hasMore: false, turnsBefore: 0 });
    await vi.waitFor(() =>
      expect(timeline()?.items.find((item) => item.id === 30)).toMatchObject({ state: 'done' }),
    );
    expect(olderReads).toHaveLength(1);
  });

  it('换订阅前已排进队的、退订会话的条目照样到：只进它自己的缓存，正在看的会话不受影响', async () => {
    const { load, sync, timeline } = setup((query) =>
      query.limit !== undefined ? { items: [], hasMore: false, turnsBefore: 0 } : { items: [assistantText(1)], hasMore: false, turnsBefore: 0 },
    );
    await load('ses_new');
    const watched = timeline('ses_new');

    // ses_old was unsubscribed; its item, numbered as ses_new's is, was queued before the change.
    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_old', item: { ...assistantText(1), sessionId: 'ses_old', text: '旧会话的' } });
    sync.applyPush({ type: 'session.item.created', sessionId: 'ses_old', item: { ...assistantText(2), sessionId: 'ses_old' } });

    expect(timeline('ses_new')).toBe(watched);
    expect(timeline('ses_old')).toBeUndefined();
  });

  it('没读过也没在读的会话：什么都不读', async () => {
    const { sync, listItems } = setup();

    await sync.afterSubscribed(['ses_9']);

    expect(listItems).not.toHaveBeenCalled();
  });
});

it('模型页面刷新一个 Agent：在途的旧读取不盖掉结果，同设备的选择器重读，别的 Agent 和设备不动', async () => {
  const { queryClient, sync } = setup();
  const reads: string[] = [];
  const old = Promise.withResolvers<AgentEntry[]>();
  const watch = (name: string, queryKey: readonly unknown[], first?: Promise<AgentEntry[]>) => {
    if (!first) queryClient.setQueryData(queryKey, []);
    const queryFn = () => {
      reads.push(name);
      return first ?? Promise.resolve([]);
    };
    return new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {});
  };
  const checked = queryKeys.deviceAgent('dev_1', 'claude');
  const stops = [
    watch('claude', checked, old.promise),
    watch('codex', queryKeys.deviceAgent('dev_1', 'codex')),
    watch('picker', ['agents', 'dev_1', 'prj_1']),
    // Its command line may be another version now.
    watch('versions', queryKeys.agentVersions('dev_1')),
    watch('other device', ['agents', 'dev_2', null]),
  ];
  const found = agentDirectory().slice(0, 1);
  await sync.storeDeviceAgent('dev_1', 'claude', found);
  old.resolve([]);
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(reads).toEqual(['claude', 'picker', 'versions']);
  expect(queryClient.getQueryData(checked)).toEqual(found);
  for (const stop of stops) stop();
  sync.dispose();
});

it('设备上的 Agent 先后重新检查过：模型页面只重读查过的，选择器的目录合起来重读一次，已有的内容留着', async () => {
  vi.useFakeTimers();
  const { queryClient, sync } = setup();
  const agents = (['claude', 'codex'] as const).map((agent) => ({
    agent,
    installed: true,
    version: '1.0.0',
    authenticated: true,
    account: null,
    quota: { offline: false, windows: [] },
    checkedAt: '2026-12-22T05:00:00.000Z',
    stale: false,
  }));
  const held = device({ agents });
  queryClient.setQueryData<Device[]>(queryKeys.devices, [held]);
  const reads: string[] = [];
  const watch = (name: string, queryKey: readonly unknown[]) => {
    queryClient.setQueryData(queryKey, []);
    const queryFn = () => {
      reads.push(name);
      return [];
    };
    return new QueryObserver(queryClient, { queryKey, queryFn, staleTime: Infinity }).subscribe(() => {});
  };
  const stops = [
    watch('claude', queryKeys.deviceAgent(held.id, 'claude')),
    watch('codex', queryKeys.deviceAgent(held.id, 'codex')),
    watch('versions', queryKeys.agentVersions(held.id)),
    watch('picker', ['agents', held.id, 'prj_1']),
    watch('prompts page', ['agents', held.id, null]),
    watch('other device', ['agents', 'dev_other', null]),
  ];
  const checked = (names: string[]) =>
    agents.map((agent) => (names.includes(agent.agent) ? { ...agent, checkedAt: '2026-12-22T06:00:00.000Z' } : agent));
  sync.applyPush({ type: 'device.updated', device: { ...held, agents: checked(['claude']) } });
  sync.applyPush({ type: 'device.updated', device: { ...held, agents: checked(['claude']), online: false } });
  await vi.advanceTimersByTimeAsync(100);
  expect(reads).toEqual(['claude']);
  sync.applyPush({ type: 'device.updated', device: { ...held, agents: checked(['claude', 'codex']) } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toEqual(['claude', 'codex', 'picker', 'prompts page']);
  // Nothing checked since: what else changes on the device reads nothing.
  sync.applyPush({ type: 'device.updated', device: { ...held, agents: checked(['claude', 'codex']), online: false } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads).toHaveLength(4);
  for (const stop of stops) stop();
  sync.dispose();
  vi.useRealTimers();
});

it('选择器手动刷新的结果写进它自己的目录：在途的旧读取不盖掉它，别的项目不动', async () => {
  const { queryClient, sync } = setup();
  const own = queryKeys.agentDirectory('dev_1', 'prj_1');
  const other = queryKeys.agentDirectory('dev_1', undefined);
  queryClient.setQueryData(other, []);
  const old = Promise.withResolvers<AgentEntry[]>();
  const stop = new QueryObserver(queryClient, { queryKey: own, queryFn: () => old.promise }).subscribe(() => {});
  const found = agentDirectory();
  await sync.storeAgentDirectory('dev_1', 'prj_1', found);
  old.resolve([]);
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(queryClient.getQueryData(own)).toEqual(found);
  expect(queryClient.getQueryData(other)).toEqual([]);
  stop();
  sync.dispose();
});

it('模型页面开始更新一个 Agent：在途的旧版本读取不盖掉「正在更新」，别的 Agent 不动', async () => {
  const { queryClient, sync } = setup();
  const idle = (agent: AgentVersion['agent']): AgentVersion => ({
    agent,
    current: '1.0.0',
    latest: '1.1.0',
    checkedAt: null,
    sessions: 0,
    update: { state: 'idle' },
  });
  const queryKey = queryKeys.agentVersions('dev_1');
  queryClient.setQueryData(queryKey, [idle('claude'), idle('codex')]);
  const old = Promise.withResolvers<AgentVersion[]>();
  const stop = new QueryObserver(queryClient, { queryKey, queryFn: () => old.promise }).subscribe(() => {});
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(1));
  const running: AgentVersion = { ...idle('claude'), update: { state: 'running', startedAt: '2026-12-22T06:00:00.000Z' } };
  await sync.storeAgentVersion('dev_1', running);
  old.resolve([idle('claude'), idle('codex')]);
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(queryClient.getQueryData(queryKey)).toEqual([running, idle('codex')]);
  stop();
  sync.dispose();
});
