import { expect, it } from 'vitest';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import type { DeckActivity, DeckExecution, DeckIssueDetail, DeckIssueRow } from '../src/lib/api/types.ts';
import {
  closure,
  findIssueComment,
  closurePage,
  coordinatorStatus,
  drawerEscape,
  drawerEvent,
  executionNote,
  hasExecution,
  issueGroups,
  issueTag,
  rowMeta,
} from '../src/lib/deck-issues.ts';

const { issues, detail, changes } = deckExample();
const row: DeckIssueRow = issues.rows[0]!;
const issue: DeckIssueDetail = detail.issue;
const ref = issue.coordinators[0]!;
const run: DeckExecution = { ...issue.execution, attention: null, status: 'running' };
const event = detail.activities[0]!;

it('没有关闭时间的旧 Issue 不用创建日冒充关闭日', () => {
  expect(rowMeta({ ...row, state: 'done', endedAt: null }, row.projectId)).toBe('做完了');
});

it('Esc 只收起一层，输入法、已处理和长按不再关抽屉', () => {
  const key = { key: 'Escape', keyCode: 27, isComposing: false, repeat: false, defaultPrevented: false };
  expect(drawerEscape(key)).toBe(true);
  for (const flag of ['isComposing', 'repeat', 'defaultPrevented'])
    expect(drawerEscape({ ...key, [flag]: true })).toBe(false);
  expect(drawerEscape({ ...key, keyCode: 229 })).toBe(false);
  expect(drawerEscape({ ...key, key: 'Enter' })).toBe(false);
});

it('首页写项目，项目的页面不写，关闭历史注明两种结果和关闭时间', () => {
  expect(rowMeta(row, null)).toBe('Demo');
  expect(rowMeta(row, row.projectId)).toBe('');
  expect(rowMeta({ ...row, state: 'dropped' }, null)).toBe('不做了 · Demo');
  const endedAt = '2026-11-20T12:00:00Z';
  expect(rowMeta({ ...row, state: 'done', endedAt }, row.projectId)).toBe('做完了 · 11-20');
});

it('同时间、多项目、多关系，按服务端顺序互斥归组；开关、标记和关系变化不丢行', () => {
  let seed = 236;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const rows = Array.from({ length: 90 }, (_, n) => ({
    ...row,
    id: String(n),
    projectId: 'p' + (n % 3),
    openCoordinators: [ref],
  }));
  for (let step = 0; step < 180; step++) {
    const r = rows[next() % rows.length]!;
    r.state = ['open', 'done', 'dropped'][next() % 3]!;
    r.planned = next() % 3 > 0;
    r.openCoordinators = Array.from({ length: next() % 4 }, (_, i) => ({ ...ref, id: 'c' + i }));
    const groups = issueGroups(rows);
    for (const [name, list] of Object.entries(groups)) {
      expect(list.map((i: DeckIssueRow) => i.id)).toEqual(
        rows
          .filter(
            (i) =>
              i.state === 'open' && (i.openCoordinators.length ? '正在进行' : i.planned ? '准备做' : '其余') === name,
          )
          .map((i) => i.id),
      );
    }
    expect(Object.values(groups).flat()).toHaveLength(rows.filter((i) => i.state === 'open').length);
  }
});

it('#236 两个 open 都可开工，关 Issue 不再显示在做，重开后仍有两个，标签不含详情或历史', () => {
  const second = { ...ref, id: 'second' };
  const linked = { ...issue, number: 236, coordinators: [ref, { ...ref, state: 'ended' }, second] };
  expect(issueTag(linked)).toEqual({
    id: issue.id,
    number: 236,
    title: issue.title,
    projectId: issue.projectId,
    projectName: issue.projectName,
    openCoordinators: [ref, second],
  });
  expect(issueTag({ ...linked, state: 'done' })).toBeNull();
  expect(issueTag(linked)?.openCoordinators).toHaveLength(2);
  expect(coordinatorStatus({ ...ref, workingWorkerCount: 1 }).icon).toBe('waiting_user');
  expect(coordinatorStatus({ ...ref, routerNeedsUser: true }).icon).toBe('error');
  expect(coordinatorStatus({ ...ref, attentionCount: 0, workingWorkerCount: 1 }).text).toBe('在工作');
  expect(coordinatorStatus({ ...ref, attentionCount: 0 }).text).toBe('空闲');
});

it('P10 草稿提示先重开；四种排队说清撤哪项，失败的队列和关后新排都不撤', () => {
  expect(executionNote({ ...run, status: 'draft' }, true)).toContain('重新打开');
  for (const [kind, label] of [
    ['execute', 'plan V3'],
    ['merge', '自动合并'],
    ['session', '测试'],
    ['start', '启动'],
  ] as const) {
    const queue = { kind, auto: true, version: 3, sessionName: '测试', position: 1, failure: null };
    const waiting = { ...run, status: 'waiting', queue };
    expect(executionNote(waiting, true)).toContain('撤掉');
    expect(executionNote(waiting, true)).toContain(label);
    expect(executionNote(waiting, false)).not.toContain('撤掉');
    const failure = { code: 'error', message: 'failed', at: row.createdAt };
    expect(executionNote({ ...run, queue: { ...queue, position: null, failure } }, true)).toContain('失败记录会保留');
  }
});

it('P11 工作、等人、空闲释放、手动与自动额度分别说明', () => {
  expect(executionNote(run, true)).toContain('执行仍会继续');
  expect(executionNote(issue.execution, true)).toContain('plan 审阅仍等你处理');
  expect(executionNote({ ...run, session: { ...run.session!, paused: true } }, true)).toContain('不会唤醒');
  const usageLimit = {
    phase: 'waiting',
    continueAt: row.createdAt,
    resetsAt: null,
    hitAt: row.createdAt,
    window: null,
    manualReason: null,
  } as const;
  const limited = { ...run, status: 'usage_limited', session: { ...run.session!, usageLimit } };
  const now = Date.parse(row.createdAt);
  expect(executionNote(limited, true, now)).toContain('到时仍会继续');
  expect(executionNote(limited, true, now + 121000)).toContain('等设备连上后继续');
  expect(executionNote({ ...limited, session: null }, false)).toContain('手动');
});

it('P12 提示执行待验收、待合并和主分支占用，P13 重新打开 Issue 不会重启执行', () => {
  const mainHold = { deviceId: 'd', cwd: '/a', since: row.createdAt, queuedBehind: 0 };
  expect(executionNote({ ...run, mainHold, status: 'pending_acceptance' }, false)).toMatch(
    /执行仍待验收。仍占用主分支.*释放主分支/,
  );
  expect(executionNote({ ...run, status: 'pending_merge' }, true)).toContain('合并');
  expect(executionNote({ ...run, status: 'cancelled' }, false)).toContain('只重新打开 Issue');
});

it('启动过或正在排队才有执行记录，提示都指向 Signal Box', () => {
  const none = { ...run, status: 'draft', session: null, queue: null };
  const queue = { kind: 'start', auto: true, version: null, sessionName: null, position: 1, failure: null } as const;
  expect(hasExecution(none)).toBe(false);
  expect(hasExecution({ ...none, status: 'waiting', queue })).toBe(true);
  expect(hasExecution({ ...none, status: 'cancelled', session: run.session })).toBe(true);
  const mainHold = { deviceId: 'd', cwd: '/a', since: row.createdAt, queuedBehind: 0 };
  for (const note of [executionNote({ ...run, status: 'done' }, true), executionNote({ ...run, mainHold }, true)]) {
    expect(note).toContain('到 Signal Box');
    expect(note).not.toMatch(/原来的|原页/);
  }
});

it('关闭作者只认同一关法、同一结束时间，缺失或旧页记录不猜作者', () => {
  const data = changes.state_changed;
  const a: DeckActivity = { ...event, kind: 'state_changed', data };
  const closed = { ...issue, state: data.to, endedAt: a.createdAt };
  expect(closure(closed, [a])?.by).toEqual(data.by);
  expect(closure({ ...closed, endedAt: 'later' }, [a])).toBeUndefined();
  expect(closure({ ...closed, state: 'open' }, [a])).toBeUndefined();
  expect(closure(closed, [])).toBeUndefined();
});

it('活动保留评论原文、角色和标题快照，区分开始、结束、重开、改关法', () => {
  expect(drawerEvent(detail.activities[2]!)).toMatchObject({ body: '  原样\n', by: { type: 'user' } });
  expect(drawerEvent(detail.activities[1]!)).toMatchObject({ coordinator: changes.coordinator_started });
  expect(drawerEvent({ ...event, kind: 'coordinator_ended', data: changes.coordinator_ended })?.text).toContain('结束');
  expect(
    drawerEvent({ ...event, kind: 'coordinator_started', data: { ...changes.coordinator_started, reopened: true } })
      ?.text,
  ).toContain('重新打开');
  const data = { from: 'done', to: 'dropped', by: changes.state_changed.by } as const;
  expect(drawerEvent({ ...event, kind: 'state_changed', data })).toMatchObject({
    text: expect.stringMatching(/改.*不做了/),
    by: data.by,
  });
});

it('旧页的正文编辑、完成、取消和重开能看见，跳过 To Merge 和撤队等纯执行记录', () => {
  const activity = (kind: string, data = {}) => drawerEvent({ ...event, kind, data });
  expect(activity('accepted', { stage: 'to_merge' })).toBeNull();
  expect(activity('accepted', { stage: 'merged' })?.text).toContain('做完了');
  expect(activity('cancelled')?.text).toContain('不做了');
  expect(activity('reopened')?.text).toContain('重新打开 Issue');
  expect(activity('dequeued', { kind: 'merge', outcome: 'dropped' })).toBeNull();
  expect(activity('session_started')).toBeNull();
  const edit = (field: string) => activity('edited', { changes: [{ field, before: 'a', after: 'b' }] });
  expect(edit('title')?.text).toContain('标题');
  expect(edit('model')).toBeNull();
  expect(activity('future')?.text).toContain('future');
});

it('从 Thread 找评论时核对 Coordinator、Worker 和未裁剪的原文，没找到才继续往前读', () => {
  let seed = 3721;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < 60; i++) {
    const worker = i % 2 ? 'guide' : null;
    const text = ' '.repeat(1 + (random() % 6)) + '原文\n' + random();
    const target = { coordinatorId: 'here', worker, text };
    const author = { type: 'coordinator', coordinatorId: 'here', title: null, sessionId: 's', worker } as const;
    const hit = { ...event, id: 'wanted', kind: 'comment', data: { author, text } } as const;
    const activities: DeckActivity[] = [
      { ...hit, id: 'elsewhere', data: { text, author: { ...author, coordinatorId: 'other' } } },
      { ...hit, id: 'other', data: { text, author: { ...author, worker: worker ? null : 'guide' } } },
      { ...hit, id: 'trimmed', data: { text: text.trim(), author } },
      { ...hit, id: 'user', data: { text, author: { type: 'user' } } },
    ];
    const query = {
      data: { ...detail, issue: { ...issue, state: 'open' as const }, activities, nextBefore: 77 },
      isPaused: false,
      isRefetching: false,
      error: null,
    };
    expect(findIssueComment(activities, target)).toBeUndefined();
    expect(closurePage(query, target)).toBe(77);
    expect(closurePage({ ...query, isPaused: true }, target)).toBeNull();
    activities.splice(random() % 5, 0, hit);
    expect(findIssueComment(activities, target)).toBe('wanted');
    expect(closurePage(query, target)).toBeNull();
  }
});
