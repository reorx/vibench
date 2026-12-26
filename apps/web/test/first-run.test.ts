import { describe, expect, it } from 'vitest';
import { firstRun, type FirstRunFacts } from '../src/lib/first-run.ts';

const facts = (change: Partial<FirstRunFacts> = {}): FirstRunFacts => ({
  completed: false,
  ended: false,
  router: { state: 'processing', reason: null },
  workers: [],
  asking: false,
  reviewing: null,
  agent: { id: 'claude', name: 'Claude Code' },
  startedAt: 0,
  now: 1000,
  ...change,
});
const worker = (state: string) =>
  ({ status: 'active', state: { state } }) as unknown as FirstRunFacts['workers'][number];
const text = (change: Partial<FirstRunFacts>) => {
  const run = firstRun(facts(change));
  return run.kind === 'running' ? run.text : run.kind;
};

describe('第 6 步的提示条', () => {
  it('跟着进度换话：启动、派了 Worker、Worker 读完、等你回答', () => {
    expect(text({})).toBe('Coordinator 正在启动。');
    expect(text({ workers: [worker('working')] })).toContain('派了一个 Worker');
    expect(text({ workers: [worker('idle')] })).toContain('正在整理');
    expect(text({ now: 60_000, router: { state: 'idle', reason: null }, asking: true })).toContain('问了你一个问题');
    expect(text({ now: 60_000, router: { state: 'idle', reason: null }, reviewing: { count: 2, kind: null } })).toBe(
      'Coordinator 请你审阅 2 个文件，看完它接着做。',
    );
    const plan = { count: 1, kind: 'plan' as const };
    expect(text({ now: 60_000, router: { state: 'idle', reason: null }, reviewing: plan })).toBe(
      'Coordinator 请你批准 1 份方案，看完它接着做。',
    );
  });

  it('启动超过 20 秒补一句，Antigravity 写明一分钟', () => {
    expect(text({ now: 20_000 })).toBe('Coordinator 正在启动。');
    expect(text({ now: 20_001, agent: { id: 'agy', name: 'Antigravity' } })).toBe(
      'Coordinator 正在启动。Antigravity 第一次启动可能要一分钟。',
    );
  });

  it('回了话却没派 Worker：说清楚还差什么', () => {
    expect(text({ now: 60_000, router: { state: 'idle', reason: null } })).toContain('还没有 Worker');
  });

  it('额度用完：写哪一家、什么时候恢复；程序自动等的和要你点的都算没跑起来', () => {
    const until = new Date(2026, 11, 17, 15, 40).toISOString();
    const run = firstRun(facts({ router: { state: 'waiting', reason: { code: 'usage_limit', until } as never } }));
    expect(run).toEqual({ kind: 'failed', title: '没跑起来：Claude Code 的额度用完了', text: '15:40 恢复后接着做', retry: true });
    const manual = firstRun(
      facts({
        agent: { id: 'agy', name: 'Antigravity' },
        router: { state: 'waiting', reason: { code: 'usage_limit', manual: true } as never },
      }),
    );
    expect(manual).toMatchObject({ kind: 'failed', title: '没跑起来：Antigravity 的额度用完了', retry: true });
  });

  it('停下了能再试；结束了只能回向导；自动重试时仍算在跑', () => {
    const stopped = { code: 'session_failed', final: true } as never;
    expect(firstRun(facts({ router: { state: 'stopped', reason: stopped } }))).toMatchObject({ kind: 'failed', retry: true });
    expect(firstRun(facts({ ended: true }))).toMatchObject({ kind: 'failed', retry: false });
    expect(firstRun(facts({ router: { state: 'stopped', reason: { code: 'session_failed' } as never } })).kind).toBe('running');
  });

  it('完成了就是完成，后来停下或结束都不改', () => {
    expect(firstRun(facts({ completed: true, ended: true }))).toEqual({ kind: 'done' });
  });
});
