import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { deckExample, workerMessageExample } from '../../../packages/http/test/fixtures/deck.ts';
import {
  flag,
  question,
  refusedCall,
  routerCall,
  workerReply,
  workerWrite,
} from '../src/storybook/coordinator/build.ts';
import type { CoordinatorDetail } from '../src/lib/api/types.ts';
import { issueCall, issueCallWords } from '../src/lib/coordinator-issue-card.ts';
import type { HomeTarget } from '../src/lib/coordinator-home.ts';
import { countWords, threadView, toolLabel } from '../src/lib/coordinator-thread.ts';
import {
  attentionItem,
  coordinatorLine,
  deckOrigin,
  firstMessage,
  focusState,
  holdRows,
  workSearch,
} from '../src/lib/deck-work.ts';

it('留在原处的行用最新内容，暂时没有的留原样，松开就回到当前列表', () => {
  const key = (row: { id: number }) => row.id;
  const held = [{ id: 2 }, { id: 1 }];
  const rows = [{ id: 1, changed: true }, { id: 3 }];
  expect(holdRows(held, rows, key)).toEqual([held[0], rows[0]]);
  expect(holdRows(undefined, rows, key)).toBe(rows);
  const ids = fc.uniqueArray(fc.integer({ min: 0, max: 15 }));
  fc.assert(
    fc.property(ids, ids, (before, after) => {
      const old = before.map((id) => ({ id, changed: false }));
      const live = after.map((id) => ({ id, changed: true }));
      expect(holdRows(old, live, key)).toEqual(before.map((id) => ({ id, changed: after.includes(id) })));
    }),
  );
});

const example = deckExample();
const { entry } = example.full;
const detail = example.started.coordinator;
const row = example.coordinators.rows[0]!;
const q = example.attention.rows[0]!;

it('全部显式保留 null，通知、书签和旧首页直达都回本项目', () => {
  expect(deckOrigin({ deck: { projectId: null } }, 'p')).toBeNull();
  expect(deckOrigin({ deck: { projectId: 'source' } }, 'p')).toBe('source');
  for (const state of [null, { fromHome: true }, { deck: {} }, { deck: { projectId: 1 } }])
    expect(deckOrigin(state, 'p')).toBe('p');
});

it('切 Worker、会话、Task 和清定位都替换当前历史记录，保留来源和无关参数', () => {
  const state = { deck: { projectId: null }, fromHome: true };
  const search = new URLSearchParams('question=4&tag=1&workerSession=2');
  const worker = workSearch(search, state, { worker: 'next', workerSession: null });
  const session = workSearch(worker[0], state, { workerSession: 5 });
  const task = workSearch(session[0], state, { task: 3 });
  const cleared = workSearch(task[0], state, { task: null });
  for (const [, opts] of [worker, session, task, cleared])
    expect(opts).toEqual({ state, replace: true, preventScrollReset: true });
  expect(cleared[0].toString()).toBe('tag=1&worker=next&workerSession=5');
  expect(search.toString()).toBe('question=4&tag=1&workerSession=2');
});

it('题号写还在等的范围，目标指向其中第一题，Flag 和手动额度各有落点', () => {
  expect(attentionItem(q)).toMatchObject({ label: 'Q2–Q3', target: { kind: 'question', n: 2 }, title: q.question });
  expect(attentionItem({ ...q, kind: 'flag', n: 7, title: '路径' })).toMatchObject({
    label: 'F7',
    target: { kind: 'flag', n: 7 },
    title: '路径',
  });
  const files = ['截图', '说明'].map((title, n) => ({
    id: `A${n + 3}-1`,
    title,
    kind: null,
    forUser: n ? null : '按钮的文字',
  }));
  expect(attentionItem({ ...q, kind: 'review', entry: 12, artifacts: files, note: null })).toMatchObject({
    label: 'A3-1',
    title: '截图，另有 1 个文件',
    ask: '要你看：按钮的文字',
    waits: null,
    target: { kind: 'review', artifact: 'A3-1' },
  });
  const results = files.map((each) => ({ ...each, kind: 'result' as const }));
  expect(attentionItem({ ...q, kind: 'review', entry: 12, artifacts: results, note: null })).toMatchObject({
    report: 'result',
    waits: '2 份结果等你看',
    ask: '要你看：按钮的文字',
  });
  expect(attentionItem({ ...q, kind: 'router', router: { ...q.router, state: 'waiting' } })).toMatchObject({
    target: { kind: 'router' },
    title: 'Coordinator 在等额度',
  });
});

it('整组都不等了、Flag 不再阻塞、停下的又能走了才算处理完，写明是哪件、怎么了', () => {
  const at = (target: HomeTarget, change: Partial<CoordinatorDetail>) => focusState(target, { ...detail, ...change });
  const waits = { waits: true, handled: null };
  const handled = (words: string) => ({ waits: false, handled: words });
  const ended = { summary: { ...detail.summary, state: 'ended' } } as const;

  const q1 = { kind: 'question', n: 1 } as const;
  const cancelled = question(1, '已取消', { status: 'cancelled' });
  const answered = question(2, '答了', { status: 'answered' });
  const skipped = question(3, '没写', { status: 'skipped' });
  expect(at(q1, { questions: [cancelled, question(2, '仍需回答')] })).toEqual(waits);
  expect(at(q1, { questions: [question(1, '单题', { status: 'answered' })] })).toEqual(handled('Q1 已经回答过了'));
  expect(at(q1, { questions: [cancelled, answered, skipped] })).toEqual(handled('Q1–Q3 已经回答过了'));
  expect(at(q1, { questions: [cancelled] })).toEqual(handled('Q1 已经取消了，不用再回答'));
  expect(at({ kind: 'question', n: 3 }, { questions: [skipped] })).toEqual(handled('Q3 已经提交过了，当时没有回答'));
  expect(at(q1, { ...ended, questions: [question(1, '没答')] })).toEqual(
    handled('Coordinator 已经结束了，Q1 不用再回答'),
  );
  expect(at(q1, { ...ended, questions: [cancelled, answered] })).toEqual(handled('Q1–Q2 已经回答过了'));

  const f2 = { kind: 'flag', n: 2 } as const;
  const blocking = flag(2, '路径', { blocking: true });
  expect(at(f2, { flags: [blocking] })).toEqual(waits);
  expect(at(f2, { flags: [flag(2, '路径')] })).toEqual(handled('F2 现在不用你处理了'));
  const reported = { entry: 9, at: '2026-12-24T08:02:00.000Z', checking: false };
  expect(at(f2, { flags: [{ ...blocking, reported }] })).toEqual(handled('F2 已经报告处理了'));
  expect(at(f2, { flags: [flag(2, '路径', { status: 'closed', blocking: true })] })).toEqual(handled('F2 已经关闭了'));
  expect(at(f2, { ...ended, flags: [blocking] })).toEqual(handled('Coordinator 已经结束了，F2 不用再处理'));

  const router = { kind: 'router' } as const;
  expect(at(router, { router: { ...detail.router, needsUser: true } })).toEqual(waits);
  expect(at(router, {})).toEqual(handled('Coordinator 之前停下过，现在不用你处理了'));
  expect(at(router, ended)).toEqual(handled('Coordinator 已经结束了'));
});

it('还没读到的题和 Flag 不说处理过了，也不算在等', () => {
  const empty = { ...detail, questions: [], flags: [] };
  for (const target of [
    { kind: 'question', n: 9 },
    { kind: 'flag', n: 9 },
  ] as const)
    expect(focusState(target, empty)).toEqual({ waits: false, handled: null });
});

it('停止或人工额度优先于等待、工作和空闲，附上全部关联编号', () => {
  const active = { ...row, workingWorkerCount: 2, issues: [...row.issues, { id: 'b', title: '已关', number: 13 }] };
  const line = coordinatorLine(active, new Date(row.createdAt));
  expect(line).toMatchObject({ icon: 'waiting_user', tags: '#12 #13', line: '2 个在工作', wait: { text: '等你 1' } });
  for (const state of ['stopped', 'waiting'] as const)
    expect(
      coordinatorLine({ ...active, routerNeedsUser: true, router: { ...row.router, state } }, new Date(row.createdAt)),
    ).toMatchObject({ icon: 'error', wait: { text: state === 'waiting' ? 'Coordinator 在等额度' : 'Coordinator 停下了' } });
  expect(coordinatorLine({ ...active, attentionCount: 0 }, new Date(row.createdAt)).icon).toBe('working');
  expect(coordinatorLine({ ...row, attentionCount: 0 }, new Date(row.createdAt)).icon).toBe('idle');
});

it('结束的写什么时候结束', () => {
  const ended = { ...row, state: 'ended', endedAt: row.createdAt };
  expect(coordinatorLine(ended, new Date(row.createdAt))).toMatchObject({ icon: 'ended', wait: null });
  expect(coordinatorLine(ended, new Date(row.createdAt)).line).toMatch(/ 结束$/);
});

it('历史里的首条只按元数据分段，截在分隔处不把省略号当原文，全文不丢空白', () => {
  expect(firstMessage(example.page.entries[0]!)).toEqual({
    issues: entry.deckStart.issues,
    prefix: 'Work on #12.',
    text: '  🚀 #34',
  });
  expect(firstMessage(entry)?.text).toBe(example.start.text);
  for (const cut of [3, 12, 13, 14])
    expect(
      firstMessage({ ...entry, truncated: true, content: { text: entry.content.text.slice(0, cut) + '…' } })?.text,
    ).toBe('');
  expect(firstMessage({ ...entry, seq: 10 })).toBeNull();
  expect(firstMessage({ ...entry, deckStart: undefined })).toBeNull();
});

it('固定种子下，多标签、Unicode、空白和手写前缀逐字保留，首条序号不必是 1', () => {
  let seed = 121305;
  const chars = ['🚀', '…', '\r\n', '  ', '#12', '\t', '**', 'Work on #12.', '字'];
  const issues = [{ id: 'i', title: '🚀', number: 77 }, ...entry.deckStart.issues];
  for (let i = 0; i < 100; i++) {
    const text = Array.from({ length: i % 23 }, () => chars[(seed = (seed * 16807) % 2147483647) % chars.length]).join(
      '',
    );
    const prefix = '🚀 #77 #12';
    const start = prefix + (text ? '\n\n' : '');
    const deckStart = { firstSeq: 8, issues, prefixEnd: prefix.length, userTextStart: start.length };
    expect(firstMessage({ ...entry, seq: 8, deckStart, content: { text: start + text } })).toEqual({
      issues,
      prefix,
      text,
    });
  }
});

it('回合中通知单独排着，入批后与最终回复各算一条 Worker 消息', () => {
  const pending = workerMessageExample();
  expect(countWords([pending])).toBe('1 条 Worker 消息');
  expect(threadView([pending], [])).toEqual([{ kind: 'queued', entries: [pending] }]);
  const sent = workerMessageExample(2);
  const reply = workerReply(sent.seq + 1, sent.at, sent.from, '完成', { inBatch: 2 });
  expect(threadView([sent, reply], [])).toMatchObject([{ inputs: [sent, reply], caption: '收到 2 条 Worker 消息' }]);
});

it('改状态只认成功回执上的 #N，批内、批外、Worker 一致，拒绝不画成成功', () => {
  for (const [state, label] of [
    ['done', '做完了'],
    ['dropped', '不做了'],
    ['open', '打开'],
  ] as const) {
    const args = { issue: 17, state };
    const tool = 'set_issue_state';
    const result = '#17 is already ' + state + '. No change.';
    const inside = routerCall(2, entry.at, 1, tool, args, ['#17'], { result });
    const outside = routerCall(3, entry.at, null, tool, args, ['#17'], { result });
    const worker = workerWrite(4, entry.at, 'guide', tool, args, result, ['#17']);
    expect(threadView([inside, outside, worker], [])).toMatchObject([
      { actions: [{ kind: 'issue' }] },
      { kind: 'between' },
      { kind: 'between' },
    ]);
    for (const e of [inside, outside, worker]) {
      expect(issueCallWords(issueCall(e)!)).toBe('#17 · ' + label);
      expect(issueCall(e)?.worker).toBe(e === worker ? 'guide' : null);
    }
    const refused = refusedCall(5, entry.at, 'guide', tool, args, '拒绝');
    expect(issueCall({ ...refused, links: ['#17'] })).toBeNull();
    expect(toolLabel(refused)).toContain('被拒绝');
    expect(issueCall(routerCall(6, entry.at, 1, tool, args, []))).toBeNull();
  }
});
