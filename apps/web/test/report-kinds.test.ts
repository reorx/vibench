import { describe, expect, it } from 'vitest';
import type { CoordinatorArtifact, CoordinatorReview } from '../src/lib/api/types.ts';
import { kindLine, kindTies } from '../src/lib/coordinator-reviews.ts';
import { bunchOf, remindWords, requestWords, waitWords } from '../src/lib/report-kinds.ts';
import { artifact } from '../src/storybook/coordinator/build.ts';

const clock = (hour: number, minute: number, day = 22) => new Date(2026, 11, day, hour, minute).toISOString();
const NOW = new Date(2026, 11, 22, 22, 40);

type Kind = 'plan' | 'result' | null;
const file = (n: number, kind: Kind, fields: Partial<CoordinatorArtifact> = {}) =>
  artifact(n, `文件 ${n}`, { path: `/docs/${n}`, entry: n * 10 + (fields.version ?? 1), kind, ...fields });

const review = (state: CoordinatorReview['state'], fields: Partial<CoordinatorReview> = {}): CoordinatorReview => ({
  n: 1,
  state,
  version: 1,
  request: { entry: 100, at: clock(15, 0), note: null },
  entry: 200,
  at: clock(20, 19),
  comments: 0,
  reason: null,
  deputy: null,
  started: null,
  ...fields,
});

describe('打开之前写的字：同一种写种类，两种都有或没有类型时只写几个文件', () => {
  const words = (...kinds: Kind[]) => {
    const files = bunchOf(kinds.map((kind) => ({ kind })));
    return [waitWords(files), requestWords(files), remindWords(files)];
  };

  it('一份、几份、不同种', () => {
    expect(words('plan')).toEqual(['方案等你批准', '请你批准 1 份方案', '方案还在等你批准']);
    expect(words('plan', 'plan')).toEqual(['2 份方案等你批准', '请你批准 2 份方案', '2 份方案还在等你批准']);
    expect(words('result')).toEqual(['结果等你看', '请你看 1 份结果', '结果还在等你看']);
    expect(words('result', 'result', 'result')).toEqual(['3 份结果等你看', '请你看 3 份结果', '3 份结果还在等你看']);
    expect(words(null)).toEqual(['请你审阅 1 个文件', '请你审阅 1 个文件', '1 个文件还在等你审阅']);
    for (const mixed of [
      ['plan', 'result'],
      ['plan', null],
      [null, null],
    ] satisfies Kind[][])
      expect(words(...mixed)).toEqual(['请你审阅 2 个文件', '请你审阅 2 个文件', '2 个文件还在等你审阅']);
  });
});

describe('类型格：做了没有', () => {
  const line = (
    shown: CoordinatorArtifact,
    its: CoordinatorReview | null = null,
    { list = [shown], ended = false }: { list?: CoordinatorArtifact[]; ended?: boolean } = {},
  ) => kindLine(shown, { reviews: its ? [its] : [], list, ended, now: NOW });

  it('没有类型的文件没有这一格', () => {
    expect(line(file(1, null))).toBeNull();
    expect(line(file(1, null), review('waiting'))).toBeNull();
  });

  it('方案：没请看、等批准、批准过', () => {
    const plan = file(1, 'plan');
    expect(line(plan)).toEqual({ words: '还没开始做', entry: null });
    expect(line(plan, review('waiting'))).toEqual({ words: '还没开始做，等你批准', entry: null });
    expect(line(plan, review('lgtm'))).toEqual({ words: '你 20:19 批准了', entry: 200 });
    expect(line(plan, review('lgtm', { at: clock(20, 19, 21) }))!.words).toBe('你昨天 20:19 批准了');
    for (const state of ['comments', 'shelved', 'withdrawn'] as const)
      expect(line(plan, review(state))).toEqual({ words: '还没开始做', entry: null });
  });

  it('方案：批准的是以前的版本，写明是哪一版', () => {
    const before = file(1, 'plan');
    const now = file(1, 'plan', { version: 2 });
    expect(line(now, review('lgtm'), { list: [before, now] })).toEqual({ words: '你批准的是 A1-1', entry: 200 });
  });

  it('结果：已读和过去的 LGTM 显示看过的时间', () => {
    const result = file(1, 'result');
    expect(line(result)!.words).toBe('已经做完');
    expect(line(result, review('waiting'))!.words).toBe('已经做完，等你看');
    for (const state of ['lgtm', 'read'] as const)
      expect(line(result, review(state))).toEqual({ words: '已经做完，你 20:19 看过', entry: 200 });
    for (const state of ['comments', 'shelved', 'withdrawn'] as const)
      expect(line(result, review(state))).toEqual({ words: '已经做完', entry: null });
  });

  it('旧版只写旧版；Coordinator 结束以后不写等你', () => {
    for (const kind of ['plan', 'result'] as const) {
      const old = file(1, kind);
      const now = file(1, kind, { version: 2 });
      expect(line(old, review('waiting'), { list: [old, now] })).toEqual({ words: '旧版', entry: null });
    }
    expect(line(file(1, 'plan'), review('waiting'), { ended: true })!.words).toBe('还没开始做');
    expect(line(file(1, 'result'), review('waiting'), { ended: true })!.words).toBe('已经做完');
  });

  describe('有结果指到的方案', () => {
    const plan = file(1, 'plan', { followedBy: ['A2-1'] });
    const madeOf = (follows: string, approved: boolean) =>
      file(2, 'result', { follows: { artifact: follows, approved } });

    it('没批准过，写明', () => {
      const list = [plan, madeOf('A1-1', false)];
      for (const its of [null, review('waiting'), review('comments'), review('shelved')])
        expect(line(plan, its, { list })).toEqual({ words: '已经照它做了，你没有批准过', entry: null });
      expect(line(plan, review('lgtm'), { list })!.words).toBe('你 20:19 批准了');
    });

    it('批准过又提了意见的，不说没批准过', () => {
      expect(line(plan, review('comments'), { list: [plan, madeOf('A1-1', true)] })!.words).toBe('已经照它做了');
    });

    it('结果照的是以前的版本，新的一版还没开始做', () => {
      const now = file(1, 'plan', { version: 2, followedBy: ['A2-1'] });
      const list = [file(1, 'plan', { followedBy: ['A2-1'] }), now, madeOf('A1-1', true)];
      expect(line(now, review('waiting', { version: 2 }), { list })!.words).toBe('还没开始做，等你批准');
    });
  });
});

describe('方案和结果互相指到', () => {
  const said = (shown: CoordinatorArtifact) => {
    const ties = kindTies(shown);
    return ties && `${ties.before}${ties.ids.join('、')}${ties.after}`;
  };

  it('结果写照哪份方案做的，批没批准过', () => {
    expect(said(file(5, 'result', { follows: { artifact: 'A4-3', approved: true } }))).toBe('照你批准的方案 A4-3 做的');
    expect(said(file(5, 'result', { follows: { artifact: 'A4-3', approved: false } }))).toBe(
      '照方案 A4-3 做的，这份方案你没有批准过',
    );
  });

  it('方案写做完的结果；没有的不写', () => {
    expect(said(file(4, 'plan', { followedBy: ['A5-1', 'A7-2'] }))).toBe('做完的结果 A5-1、A7-2');
    expect(said(file(4, 'plan'))).toBeNull();
    expect(said(file(5, 'result'))).toBeNull();
  });
});
