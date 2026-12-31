import { expect, it } from 'vitest';
import type { DeckAttentionRow } from '../src/lib/api/types.ts';
import { coordinatorModes, phaseSpan, rowLook, waitLine, waitModes, waitWhy } from '../src/lib/sidebar-words.ts';

const row: Parameters<typeof rowLook>[0] = {
  state: 'open',
  routerNeedsUser: false,
  router: { state: 'idle' } as Parameters<typeof rowLook>[0]['router'],
  attentionCount: 0,
  pendingToolConfirmations: 0,
  workingWorkerCount: 0,
  unread: false,
};
const look = (change: Partial<typeof row>) => {
  const { icon, count, words } = rowLook({ ...row, ...change });
  return [icon, count, words];
};

it('图标只说一种状态，数字说有几件等你', () => {
  expect(look({})).toEqual(['idle', 0, '空闲']);
  expect(look({ unread: true })).toEqual(['unread', 0, '做完了，你还没看']);
  expect(look({ attentionCount: 2, unread: true })).toEqual(['waiting_user', 2, '2 件等你处理']);
  expect(look({ attentionCount: 1, workingWorkerCount: 3 })).toEqual([
    'working',
    1,
    '3 个 Worker 在工作，1 件等你处理',
  ]);
  expect(look({ pendingToolConfirmations: 1 })).toEqual(['waiting_user', 0, '广播模型等你确认']);
  expect(look({ state: 'ended', attentionCount: 2, unread: true })).toEqual(['ended', 0, '已结束']);
});

it('停下了排在别的前面，它自己那一件不重复说', () => {
  const stopped = { routerNeedsUser: true, attentionCount: 1 };
  expect(look(stopped)).toEqual(['error', 1, 'Coordinator 停下了']);
  expect(look({ ...stopped, attentionCount: 3, workingWorkerCount: 1 })).toEqual([
    'error',
    3,
    'Coordinator 停下了，1 个 Worker 在工作，另有 2 件等你处理',
  ]);
});

const now = new Date('2026-12-29T12:00:00Z');
it('时间说的是进入这个状态有多久', () => {
  const since = '2026-12-29T10:00:00Z';
  const say = (kind: 'waiting' | 'working' | 'idle') => phaseSpan({ phase: { kind, since } }, now);
  expect([say('waiting'), say('working'), say('idle')]).toEqual(['等了 2 小时', '做了 2 小时', '2 小时前']);
  expect(phaseSpan({ phase: null }, now)).toBe('');
});

it('待处理的一行：是什么、等了多久、为什么要你', () => {
  const wait = (part: object) => ({ since: '2026-12-29T11:30:00Z', ...part }) as DeckAttentionRow;
  const question = wait({ kind: 'question', impact: '定了才能接着写' });
  expect(waitLine(question, 'Q3', now)).toBe('Q3 · 等了 30 分钟');
  expect(waitWhy(question)).toEqual(['定了才能接着写']);
  expect(waitLine(wait({ kind: 'router' }), '', now)).toBe('等了 30 分钟');
  const file = (id: string, forUser: string | null) => ({ id, title: `图 ${id}`, forUser });
  const review = (artifacts: object[], note: string | null = null) => waitWhy(wait({ kind: 'review', artifacts, note }));
  expect(review([file('A1-1', '颜色')])).toEqual(['要你看：颜色']);
  expect(review([file('A1-1', '颜色'), file('A2-1', null)], '不错')).toEqual([
    'A1-1 图 A1-1：要你看：颜色',
    'A2-1 图 A2-1：没写要你看什么',
    '看过以后：不错',
  ]);
});

it('两个按钮说现在是什么样，点两次回到原样', () => {
  const list = { group: 'project', order: 'new', folded: [] } as const;
  expect(coordinatorModes(list).map(({ tip }) => tip)).toEqual([
    '按项目分组 · 点击换成按状态分组',
    '最近的在上 · 点击换成最久的在上',
  ]);
  const waits = { group: true, order: 'old' } as const;
  expect(waitModes(waits).map(({ tip }) => tip)).toEqual([
    '按 Coordinator 分组 · 点击换成不分组',
    '等得最久的在上 · 点击换成刚来的在上',
  ]);
  for (const at of [0, 1]) {
    expect(coordinatorModes(coordinatorModes(list)[at]!.next)[at]!.next).toEqual(list);
    expect(waitModes(waitModes(waits)[at]!.next)[at]!.next).toEqual(waits);
  }
});
