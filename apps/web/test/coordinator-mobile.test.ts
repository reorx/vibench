import { describe, expect, it } from 'vitest';
import { paths } from '../src/app/paths.ts';
import type { HomeAttention } from '../src/lib/coordinator-home.ts';
import {
  advanceRound,
  flagWorker,
  fullAttention,
  mobileInbox,
  nextKindWord,
  nextLabel,
  readThrough,
  startRound,
  workActions,
} from '../src/lib/coordinator-mobile.ts';
import { artifact, detailOf, flag, question, questionGroup, summaryOf } from '../src/storybook/coordinator/build.ts';

const now = new Date('2026-12-12T07:40:00Z');
const at = (minutes: number) => new Date(now.valueOf() - minutes * 60000).toISOString();
const reply = { seq: 5, at: at(50), preview: '完成' };
const names = new Map<string, string>();
const router = { kind: 'router', since: at(12) } as const;
const ask = {
  kind: 'question',
  n: 2,
  askedEntry: 7,
  count: 2,
  question: '选择',
  impact: '',
  forWorker: null,
  since: at(39),
} as const;
const block = { kind: 'flag', n: 2, title: '阻塞', impact: '', since: at(32) } as const;

describe('手机待办', () => {
  it('列表未就绪时仍从全貌拿本轮主操作，首题取消仍定位同组开放题', () => {
    const summary = summaryOf('a', { attention: [ask] });
    const round = startRound(mobileInbox([summary], names, now).items, JSON.stringify(['a', 'question', 7]))!;
    const attention = fullAttention(
      detailOf(summary, {
        questions: [
          question(2, '首题', { askedEntry: 7, status: 'cancelled' }),
          question(3, '次题', { askedEntry: 7 }),
        ],
      }),
    );
    expect(attention).toMatchObject([{ n: 3, count: 1, question: '次题' }]);
    const local = mobileInbox([{ ...summary, attention }], names, now).items;
    expect(workActions(local, { current: round.current, flag: 0, reply: 0 }).lead?.target).toEqual({
      kind: 'question',
      n: 3,
    });
  });

  it('报告过已处理的 Flag 不在待办里，没报告的照旧', () => {
    const reported = { entry: 9, at: at(1), checking: false };
    const flags = [
      flag(1, '报告过', { blocking: true, reported }),
      flag(2, '正在验证', { blocking: true, reported: { ...reported, checking: true } }),
      flag(3, '还等着', { blocking: true }),
    ];
    expect(fullAttention(detailOf(summaryOf('a'), { flags }))).toMatchObject([{ kind: 'flag', n: 3 }]);
  });

  it('各取一件再轮转，回复最后，已读、结束不再列，取消首题保持同一组', () => {
    const search = summaryOf('a', { attention: [ask, block], attentionCount: 2 });
    const release = summaryOf('b', { attention: [router], attentionCount: 1 });
    const rows = [
      release,
      search,
      summaryOf('c', { settledReply: reply }),
      summaryOf('d', { settledReply: reply, readSeq: 5 }),
      summaryOf('e', { settledReply: reply, state: 'ended' }),
    ];
    const { items, total } = mobileInbox(rows, names, now);
    expect(total).toBe(4);
    expect(items.map((i) => i.kind)).toEqual(['question', 'router', 'flag', 'reply']);
    expect(paths.coordinator('c', { target: items[3]!.target })).toBe('/coordinators/c?reply=5');
    const changed = mobileInbox([{ ...search, attention: [{ ...ask, n: 3 }, block] }], names, now);
    expect(changed.items[0]!.key).toBe(items[0]!.key);
    expect(changed.items[0]!.target).toEqual({ kind: 'question', n: 3 });
    expect(mobileInbox([{ ...release, attention: [{ ...router, since: at(1) }] }], names, now).items[0]!.key).not.toBe(
      items[1]!.key,
    );
  });

  it('每一件都带着它的 Coordinator 的静音', () => {
    const noticeMute = { until: null, since: at(5) };
    const muted = summaryOf('a', { attention: [ask, block], settledReply: reply, noticeMute });
    const { items } = mobileInbox([muted, summaryOf('b', { attention: [router] })], names, now);
    expect(items.map((item) => [item.coordinator, item.noticeMute])).toEqual([
      ['a', noticeMute],
      ['b', null],
      ['a', noticeMute],
      ['a', noticeMute],
    ]);
  });

  it('固定种子，跨项目同号、截断、同时结束和新增，任意起点只走一轮，略过不改变清单', () => {
    let seed = 121203;
    const random = (max: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % max;
    for (let trial = 0; trial < 36; trial++) {
      const rows = Array.from({ length: 2 + random(4) }, (_, i) => {
        const flags = Array.from({ length: 21 + random(9) }, (_, j) =>
          flag(j + 1, 'F', { blocking: true, createdAt: at(random(10)) }),
        );
        const questions = [
          question(2, '首题', { askedEntry: 7, status: 'cancelled' }),
          question(3, '次题', { askedEntry: 7 }),
        ];
        const summary = summaryOf(String(i), { projectId: 'p' + i, attentionCount: flags.length + 1 });
        return { ...summary, attention: fullAttention(detailOf(summary, { questions, flags })) };
      });
      const inbox = mobileInbox(rows, names, now);
      const capped = mobileInbox(
        rows.map((r) => ({ ...r, attention: r.attention.slice(0, 20) })),
        names,
        now,
      );
      expect(capped.total).toBe(rows.reduce((n, r) => n + r.attentionCount, 0));
      expect(capped.missing.length).toBe(rows.length);
      expect(new Set(inbox.items.map((i) => i.key)).size).toBe(capped.total);
      const first = inbox.items[random(inbox.items.length)]!;
      let round = startRound(inbox.items, first.key);
      const latest = inbox.items.filter((i) => i === first || random(4) !== 1);
      const snapshot = structuredClone(latest);
      latest.push({ ...first, key: '刚到' });
      const seen: string[] = [];
      while (round && seen.length <= inbox.total) {
        seen.push(round.current);
        round = advanceRound(round, latest);
      }
      expect(seen[0]).toBe(first.key);
      expect(seen.sort()).toEqual(snapshot.map((i) => i.key).sort());
      expect(latest.slice(0, -1)).toEqual(snapshot);
    }
  });
});

describe('输入框上方的待办', () => {
  const second = { ...ask, n: 4, askedEntry: 9, since: at(20) } as const;
  const other = { ...block, n: 3, since: at(5) } as const;
  const items = (...attention: HomeAttention[]) =>
    mobileInbox([summaryOf('a', { attention, settledReply: reply })], names, now).items;
  const key = (kind: string, identity: number) => JSON.stringify(['a', kind, identity]);
  const none = { flag: 0, reply: 0 };

  it('答完所点的一组，剩下的一组顶上来，和不在本轮里打开时一样', () => {
    const left = items(second, block);
    const inRound = workActions(left, { ...none, current: key('question', 7) });
    expect(inRound).toEqual(workActions(left, none));
    expect(inRound).toMatchObject({ pending: true, leadShown: false, lead: { target: { kind: 'question', n: 4 } } });
    expect(inRound.other.map((item) => item.kind)).toEqual(['flag', 'reply']);
  });

  it('只剩挡工作的 Flag 时它顶上来，地址已经指着它就不再列一遍', () => {
    const current = key('question', 7);
    expect(workActions(items(block, other), { ...none, current })).toMatchObject({
      pending: true,
      leadShown: false,
      lead: { target: { kind: 'flag', n: 2 } },
    });
    const shown = workActions(items(block, other), { ...none, current, flag: 3 });
    expect(shown).toMatchObject({ pending: true, leadShown: true, lead: { target: { kind: 'flag', n: 3 } } });
    expect(shown.other.map((item) => item.key)).toEqual([key('flag', 2), key('reply', 5)]);
  });

  it('不挡工作的 Flag 不算待处理，未读回复也不算', () => {
    const summary = summaryOf('a', { settledReply: reply });
    const attention = fullAttention(detailOf(summary, { flags: [flag(2, '只是提醒')] }));
    const left = mobileInbox([{ ...summary, attention }], names, now).items;
    expect(workActions(left, { ...none, current: key('question', 7) })).toMatchObject({
      pending: false,
      lead: undefined,
      other: [{ kind: 'reply' }],
    });
    expect(workActions(left, none)).toMatchObject({ pending: false, lead: { kind: 'reply' }, other: [] });
  });

  const files: Extract<HomeAttention, { kind: 'review' }> = {
    kind: 'review',
    entry: 12,
    artifacts: [
      { id: 'A3-1', title: 'plan', kind: null, forUser: '分页的取舍' },
      { id: 'A5-1', title: '截图', kind: null, forUser: null },
    ],
    note: null,
    since: at(60),
    due: null,
  };

  it('要审阅的文件另有自己的卡片：旁边只再放一件问题，Flag 和回复收进「其他待办」', () => {
    const [item] = items(files);
    expect(item).toMatchObject({ title: '请你审阅 2 个文件', sub: 'A3-1 plan · 要你看：分页的取舍', report: null });
    const [plans] = items({ ...files, artifacts: files.artifacts.map((each) => ({ ...each, kind: 'plan' })) });
    expect(plans).toMatchObject({
      title: '2 份方案等你批准',
      sub: 'A3-1 plan · 要你看：分页的取舍',
      report: 'plan',
    });
    const drawn = (...attention: HomeAttention[]) => {
      const { pending, lead, other } = workActions(items(...attention), none);
      return [pending, lead?.kind, other.map(({ kind }) => kind)];
    };
    expect(drawn(files, ask, block)).toEqual([true, 'question', ['flag', 'reply']]);
    expect(drawn(files, block)).toEqual([true, undefined, ['flag', 'reply']]);
    expect(drawn(files)).toEqual([true, undefined, ['reply']]);
    // The one the address already points at stays in sight.
    expect(workActions(items(files, block), { ...none, flag: 2 })).toMatchObject({ leadShown: true });
  });

  it('摘要只列到上限时，从全貌补齐在等的文件', () => {
    const list = [artifact(3, 'plan', { forUser: '分页的取舍' }), artifact(5, '截图')];
    const review = (n: number, state: 'waiting' | 'shelved') => ({
      ...{ n, state, version: 1, request: { entry: 12, at: files.since, note: null } },
      ...{ entry: 12, at: files.since, comments: 0, reason: null, due: null, started: null },
    });
    const all = (...reviews: ReturnType<typeof review>[]) =>
      fullAttention(detailOf(summaryOf('a', {}), { artifacts: list, reviews }));
    expect(all(review(3, 'waiting'), review(5, 'waiting'))).toEqual([files]);
    expect(all(review(3, 'shelved'))).toEqual([]);
  });

  it('固定种子，任意组合和任意当前项：有待处理就有一件在外面，有问题时在外面的是问题，一件不丢', () => {
    let seed = 121793;
    const random = (max: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % max;
    for (let trial = 0; trial < 300; trial++) {
      const summary = summaryOf('a', { settledReply: random(2) ? reply : null });
      const questions = Array.from({ length: random(4) }, (_, i) =>
        questionGroup(10 * i + 1, { askedEntry: i + 1, createdAt: at(random(50)) }, [['一'], ['二']]),
      ).flat();
      const flags = Array.from({ length: random(4) }, (_, i) =>
        flag(i + 1, 'F', { blocking: random(3) > 0, createdAt: at(random(50)) }),
      );
      const attention = fullAttention(detailOf(summary, { questions, flags }));
      if (random(4) === 0) attention.unshift(router);
      const local = mobileInbox([{ ...summary, attention }], names, now).items;
      const seen = { flag: random(5), reply: random(2) * 5 };
      const current = random(2) ? (local[random(local.length + 1)]?.key ?? key('question', 99)) : undefined;
      const { pending, lead, other } = workActions(local, { current, ...seen });
      expect(pending).toBe(attention.length > 0);
      if (pending) expect(lead).toBeDefined();
      const stopped = attention.some((item) => item.kind === 'router');
      if (stopped) expect(lead?.kind).toBe('router');
      else if (questions.length) expect(lead?.kind).toBe('question');
      const onScreen = local.filter(
        ({ target }) =>
          (target.kind === 'flag' && target.n === seen.flag) || (target.kind === 'reply' && target.n === seen.reply),
      );
      expect(new Set([lead, ...onScreen, ...other].filter(Boolean))).toEqual(new Set(local));
      expect(other).not.toContain(lead);
    }
  });
});

it('只有前台未遮挡的可读消息才能推进，不能越过没看到的回复', () => {
  const summary = summaryOf('a', { settledReply: reply, readSeq: 2 });
  expect(readThrough(summary, [7], false, false)).toBeNull();
  expect(readThrough(summary, [7], true, true)).toBeNull();
  expect(readThrough(summary, [], true, false)).toBeNull();
  expect(readThrough(summary, [2, 7], true, false)).toBe(4);
  expect(readThrough(summary, [5, 7], true, false)).toBe(7);
  expect(readThrough({ ...summary, settledReply: { ...reply, seq: 6 } }, [5, 7], true, false)).toBe(5);
});

describe('Flag 卡片指向的 Worker', () => {
  const two = [{ name: 'search-api' }, { name: 'fts5-check' }];
  const words = (title: string, impact = '', state: string | null = null) => ({ title, impact, state });

  it('三段文字里只提到一个就是它，提到两个就没有', () => {
    expect(flagWorker(words('索引挡住了', 'search-api 停在建表'), two)).toBe('search-api');
    expect(flagWorker(words('search-api 卡住', '', 'search-api 还在等'), two)).toBe('search-api');
    expect(flagWorker(words('search-api 等 fts5-check'), two)).toBeNull();
    expect(flagWorker(words('索引', '', '现状：fts5-check 在跑\n第二行 search-api'), two)).toBeNull();
  });

  it('一个都没提时，只有一个 Worker 就是它，好几个就没有，没有 Worker 就没有', () => {
    expect(flagWorker(words('索引挡住了'), [{ name: 'fts5-check' }])).toBe('fts5-check');
    expect(flagWorker(words('索引挡住了'), two)).toBeNull();
    expect(flagWorker(words('fts5-check 卡住'), [])).toBeNull();
  });

  it('路径里的名字不算，整个在反引号里或加粗里的算', () => {
    expect(flagWorker(words('改 docs/search-api.md'), two)).toBeNull();
    expect(flagWorker(words('等 `fts5-check` 跑完'), two)).toBe('fts5-check');
    expect(flagWorker(words('改 `docs/search-api.md`'), two)).toBeNull();
    expect(flagWorker(words('**search-api** 停了'), two)).toBe('search-api');
    expect(flagWorker(words('**search-api 停了**'), two)).toBe('search-api');
    expect(flagWorker(words('**docs/search-api.md**'), two)).toBeNull();
  });

  it('state 是空时只看标题和影响', () => {
    expect(flagWorker(words('索引', 'fts5-check 慢', null), two)).toBe('fts5-check');
    expect(flagWorker(words('索引', '', ''), two)).toBeNull();
  });
});

describe('输入框上方指向下一件的一行', () => {
  const waiting = { state: 'waiting', reason: null, since: at(12) } as const;
  const rows = [
    summaryOf('a', { title: '示例 Coordinator', attention: [ask, block], attentionCount: 2 }),
    summaryOf('b', { attention: [router], attentionCount: 1 }),
    summaryOf('c', { attention: [router], attentionCount: 1, router: waiting }),
    summaryOf('d', { settledReply: reply }),
  ];
  const items = mobileInbox(rows, names, now).items;
  const of = (coordinator: string, kind: string) =>
    items.find((item) => item.coordinator === coordinator && item.kind === kind)!;

  it('行尾一个词说是什么事：Flag、问题、停下或等额度、新回复', () => {
    expect(nextKindWord(of('a', 'flag'))).toBe('Flag');
    expect(nextKindWord(of('a', 'question'))).toBe('问题');
    expect(nextKindWord(of('b', 'router'))).toBe('停下了');
    expect(nextKindWord(of('c', 'router'))).toBe('在等额度');
    expect(nextKindWord(of('d', 'reply'))).toBe('新回复');
  });

  it('看得见的只有 Coordinator 名，读屏念出名字、项目和完整标题', () => {
    const next = of('a', 'flag');
    expect(next.name).toBe('示例 Coordinator');
    expect(of('b', 'router').name).toBe('新的 Coordinator');
    expect(nextLabel(next)).toBe('前往下一件：示例 Coordinator · ' + next.owner.split(' · ')[1] + ' · F2 · 阻塞');
  });
});
