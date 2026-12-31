import { describe, expect, it } from 'vitest';
import { paths } from '../src/app/paths.ts';
import type { DeckAttentionRow } from '../src/lib/api/types.ts';
import {
  advanceRound,
  flagWorker,
  heldRound,
  localItems,
  type MobileItem,
  nextKindWord,
  nextLabel,
  ownWaits,
  readThrough,
  startRound,
  waitItem,
  workActions,
} from '../src/lib/coordinator-mobile.ts';
import { attentionKey } from '../src/lib/deck-work.ts';
import { waitOrder } from '../src/lib/sidebar-list.ts';
import { artifact, detailOf, flag, question, questionGroup, summaryOf } from '../src/storybook/coordinator/build.ts';

const now = new Date('2026-12-12T07:40:00Z');
const at = (minutes: number) => new Date(now.valueOf() - minutes * 60000).toISOString();
const reply = { seq: 5, at: at(50), preview: '完成' };
const owner = (coordinatorId: string, title: string | null = null) =>
  ({
    coordinatorId,
    coordinatorTitle: title,
    projectId: 'p-vibench',
    projectName: 'vibench',
    noticeMute: null,
    router: { state: 'stopped', reason: null, since: '2026-12-12T07:00:00Z' },
  }) as const;
const router = (id: string, minutes = 12): DeckAttentionRow => ({ ...owner(id), kind: 'router', since: at(minutes) });
const block = (id: string, n = 2, minutes = 32): DeckAttentionRow => ({
  ...owner(id),
  ...{ kind: 'flag', n, title: '阻塞', impact: '', since: at(minutes) },
});
const ask = (id: string, n = 2, askedEntry = 7, minutes = 39): DeckAttentionRow => ({
  ...owner(id),
  ...{ kind: 'question', n, firstN: n, lastN: n + 1, askedEntry, count: 2 },
  ...{ question: '选择', impact: '', forWorker: null, since: at(minutes) },
});
const names = (rows: readonly DeckAttentionRow[]) => rows.map(attentionKey);

describe('这个 Coordinator 上等你的', () => {
  it('首题取消仍是同一件，指向同组还开着的那题', () => {
    const [before] = names([ask('a')]);
    const rows = ownWaits(
      detailOf(summaryOf('a'), {
        questions: [
          question(2, '首题', { askedEntry: 7, status: 'cancelled' }),
          question(3, '次题', { askedEntry: 7 }),
        ],
      }),
      'vibench',
    );
    expect(rows).toMatchObject([{ n: 3, firstN: 3, lastN: 3, count: 1, question: '次题', projectName: 'vibench' }]);
    expect(names(rows)).toEqual([before]);
    expect(waitItem(rows[0]!).target).toEqual({ kind: 'question', n: 3 });
  });

  it('报告过已处理的 Flag 不算，没报告的照旧；结束了什么都不等', () => {
    const reported = { entry: 9, at: at(1), checking: false };
    const flags = [
      flag(1, '报告过', { blocking: true, reported }),
      flag(2, '正在验证', { blocking: true, reported: { ...reported, checking: true } }),
      flag(3, '还等着', { blocking: true }),
    ];
    expect(ownWaits(detailOf(summaryOf('a'), { flags }), 'vibench')).toMatchObject([{ kind: 'flag', n: 3 }]);
    expect(ownWaits(detailOf(summaryOf('a', { state: 'ended' }), { flags }), 'vibench')).toEqual([]);
  });

  it('要审阅的文件从全貌里拿，搁置的不算', () => {
    const since = at(60);
    const list = [artifact(3, 'plan', { forUser: '分页的取舍' }), artifact(5, '截图')];
    const review = (n: number, state: 'waiting' | 'shelved') => ({
      ...{ n, state, version: 1, request: { entry: 12, at: since, note: null } },
      ...{ entry: 12, at: since, comments: 0, reason: null, deputy: null, started: null },
    });
    const all = (...reviews: ReturnType<typeof review>[]) =>
      ownWaits(detailOf(summaryOf('a'), { artifacts: list, reviews }), 'vibench');
    expect(all(review(3, 'waiting'), review(5, 'waiting'))).toMatchObject([
      { kind: 'review', entry: 12, since, artifacts: [{ id: 'A3-1' }, { id: 'A5-1' }] },
    ]);
    expect(all(review(3, 'shelved'))).toEqual([]);
  });

  it('最要紧的在前，没读的回复排最后，读过就没有', () => {
    const stopped = { attention: [{ kind: 'router', since: at(1) }] } as const;
    const detail = (readSeq?: number) =>
      detailOf(summaryOf('a', { ...stopped, attention: [...stopped.attention], settledReply: reply, readSeq }), {
        questions: [question(1, '一', { askedEntry: 7 })],
        flags: [flag(2, '挡住了', { blocking: true, createdAt: at(50) })],
      });
    const items = localItems(detail(), 'vibench');
    expect(items.map(({ kind }) => kind)).toEqual(['router', 'question', 'flag', 'reply']);
    expect(paths.coordinator('a', { target: items[3]!.target })).toBe('/coordinators/a?reply=5');
    expect(localItems(detail(5), 'vibench').map(({ kind }) => kind)).toEqual(['router', 'question', 'flag']);
  });
});

describe('一件接一件：次序就是列表里看到的次序', () => {
  /** What the user comes past, starting at `key`. `between` stands in for what happens before each step. */
  const walk = (
    rows: readonly DeckAttentionRow[],
    key: string,
    between: (rows: readonly DeckAttentionRow[]) => readonly DeckAttentionRow[] = (same) => same,
  ) => {
    const seen: string[] = [];
    let round = startRound(rows, key);
    let latest = rows;
    while (round && seen.length <= rows.length) {
      seen.push(round.current);
      latest = between(latest);
      round = advanceRound(round, latest);
    }
    return { seen, latest };
  };

  it('从点的那件往下，到底再从最上面走到它；列表里没有的起不了头', () => {
    const rows = [router('a'), ask('b'), block('b'), block('c')];
    const keys = names(rows);
    expect(walk(rows, keys[2]!).seen).toEqual([keys[2], keys[3], keys[0], keys[1]]);
    expect(startRound(rows, 'gone')).toBeNull();
  });

  it('没处理就往下走的记作略过', () => {
    const rows = [router('a'), ask('b'), block('c')];
    const [first, second, third] = names(rows);
    const on = advanceRound(startRound(rows, first!)!, rows.slice(0, 2))!;
    expect(on).toEqual({ current: second, remaining: [], skipped: [first] });
    expect(third).toBeDefined();
    expect(advanceRound(on, [rows[0]!])).toBeNull();
  });

  it('旧版本留在浏览历史里的那一轮当没有，不报错', () => {
    const round = startRound([router('a')], names([router('a')])[0]!)!;
    expect(heldRound({ round })).toEqual(round);
    for (const state of [null, {}, { round: null }, { round: { ...round, current: '["a","router",""]' } }])
      expect(heldRound(state)).toBeUndefined();
  });

  it('固定种子：随便什么列表、分组和排序，从任何一件开始，每件正好走一次；中途来的不插队，别处处理掉的不再提，也不卡住', () => {
    let seed = 20261229;
    const random = (max: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % max;
    for (let trial = 0; trial < 300; trial++) {
      const all = Array.from({ length: 1 + random(5) }, (_, i) => {
        const id = 'c' + i;
        const flags = Array.from({ length: random(4) }, (_, n) => block(id, n + 1, random(50)));
        return [...(random(3) ? [] : [router(id, random(50))]), ask(id, 1, 7, random(50)), ...flags];
      }).flat();
      const view = { group: random(2) > 0, order: random(2) ? 'new' : 'old' } as const;
      const rows = waitOrder(all, view);
      expect(new Set(names(rows))).toEqual(new Set(names(all)));
      const start = random(rows.length);
      const keys = names(rows);
      expect(walk(rows, keys[start]!).seen).toEqual([...keys.slice(start), ...keys.slice(0, start)]);

      const gone = new Set<string>();
      let came = 0;
      const { seen, latest } = walk(rows, keys[start]!, (now) => {
        const answered = now[random(now.length + 1)];
        if (answered) gone.add(attentionKey(answered));
        const next = now.filter((row) => row !== answered);
        return random(2) ? [block('new' + came++, 1, 0), ...next] : next;
      });
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.every((key) => keys.includes(key))).toBe(true);
      // What the walk did not come past had been answered elsewhere before its turn.
      const left = names(latest).filter((key) => keys.includes(key));
      expect(left.every((key) => seen.includes(key))).toBe(true);
      expect(keys.every((key) => seen.includes(key) || gone.has(key))).toBe(true);
    }
  });
});

describe('输入框上方的待办', () => {
  const unread: MobileItem = {
    ...waitItem(block('a')),
    ...{ key: 'a:reply5', kind: 'reply', target: { kind: 'reply', n: 5 }, title: 'Coordinator 已回复' },
  };
  const items = (...rows: DeckAttentionRow[]) => [...rows.map(waitItem), unread];
  const first = attentionKey(ask('a'));
  const second = ask('a', 4, 9, 20);
  const none = { flag: 0, reply: 0 };

  it('答完所点的一组，剩下的一组顶上来，和不在本轮里打开时一样', () => {
    const left = items(second, block('a'));
    const inRound = workActions(left, { ...none, current: first });
    expect(inRound).toEqual(workActions(left, none));
    expect(inRound).toMatchObject({ pending: true, leadShown: false, lead: { target: { kind: 'question', n: 4 } } });
    expect(inRound.other.map((item) => item.kind)).toEqual(['flag', 'reply']);
  });

  it('只剩挡工作的 Flag 时它顶上来，地址已经指着它就不再列一遍', () => {
    const flags = items(block('a'), block('a', 3, 5));
    expect(workActions(flags, { ...none, current: first })).toMatchObject({
      pending: true,
      leadShown: false,
      lead: { target: { kind: 'flag', n: 2 } },
    });
    const shown = workActions(flags, { ...none, current: first, flag: 3 });
    expect(shown).toMatchObject({ pending: true, leadShown: true, lead: { target: { kind: 'flag', n: 3 } } });
    expect(shown.other).toEqual([flags[0], unread]);
  });

  it('只剩没读的回复不算待处理', () => {
    expect(workActions([unread], { ...none, current: first })).toMatchObject({
      pending: false,
      lead: undefined,
      other: [{ kind: 'reply' }],
    });
    expect(workActions([unread], none)).toMatchObject({ pending: false, lead: { kind: 'reply' }, other: [] });
  });

  const files = (kind: 'plan' | null = null): DeckAttentionRow => ({
    ...owner('a'),
    kind: 'review',
    entry: 12,
    artifacts: [
      { id: 'A3-1', title: 'plan', kind, forUser: '分页的取舍' },
      { id: 'A5-1', title: '截图', kind, forUser: null },
    ],
    note: null,
    since: at(60),
  });

  it('要审阅的文件另有自己的卡片：旁边只再放一件问题，Flag 和回复收进「其他待办」', () => {
    const sub = 'A3-1 plan · 要你看：分页的取舍';
    expect(waitItem(files())).toMatchObject({ title: '请你审阅 2 个文件', sub, report: null });
    expect(waitItem(files('plan'))).toMatchObject({ title: '2 份方案等你批准', sub, report: 'plan' });
    const drawn = (...rows: DeckAttentionRow[]) => {
      const { pending, lead, other } = workActions(items(...rows), none);
      return [pending, lead?.kind, other.map(({ kind }) => kind)];
    };
    expect(drawn(files(), ask('a'), block('a'))).toEqual([true, 'question', ['flag', 'reply']]);
    expect(drawn(files(), block('a'))).toEqual([true, undefined, ['flag', 'reply']]);
    expect(drawn(files())).toEqual([true, undefined, ['reply']]);
    // The one the address already points at stays in sight.
    expect(workActions(items(files(), block('a')), { ...none, flag: 2 })).toMatchObject({ leadShown: true });
  });

  it('固定种子，任意组合和任意当前项：有待处理就有一件在外面，有问题时在外面的是问题，一件不丢', () => {
    let seed = 121793;
    const random = (max: number) => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % max;
    for (let trial = 0; trial < 300; trial++) {
      const stopped = random(4) === 0;
      const summary = summaryOf('a', {
        settledReply: random(2) ? reply : null,
        attention: stopped ? [{ kind: 'router', since: at(12) }] : [],
      });
      const questions = Array.from({ length: random(4) }, (_, i) =>
        questionGroup(10 * i + 1, { askedEntry: i + 1, createdAt: at(random(50)) }, [['一'], ['二']]),
      ).flat();
      const flags = Array.from({ length: random(4) }, (_, i) =>
        flag(i + 1, 'F', { blocking: random(3) > 0, createdAt: at(random(50)) }),
      );
      const detail = detailOf(summary, { questions, flags });
      const local = localItems(detail, 'vibench');
      const seen = { flag: random(5), reply: random(2) * 5 };
      const current = random(2) ? (local[random(local.length + 1)]?.key ?? 'a:group99') : undefined;
      const { pending, lead, other } = workActions(local, { current, ...seen });
      expect(pending).toBe(ownWaits(detail, 'vibench').length > 0);
      if (pending) expect(lead).toBeDefined();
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
  it('行尾一个词说是什么事：Flag、问题、停下或等额度', () => {
    expect(nextKindWord(waitItem(block('a')))).toBe('Flag');
    expect(nextKindWord(waitItem(ask('a')))).toBe('问题');
    expect(nextKindWord(waitItem(router('b')))).toBe('停下了');
    expect(nextKindWord(waitItem({ ...router('c'), router: { state: 'waiting', reason: null, since: at(12) } }))).toBe('在等额度');
  });

  it('看得见的只有 Coordinator 名，读屏念出名字、项目和完整标题', () => {
    const next = waitItem({ ...block('a'), ...owner('a', '示例 Coordinator') });
    expect(next.name).toBe('示例 Coordinator');
    expect(waitItem(router('b')).name).toBe('新的 Coordinator');
    expect(nextLabel(next)).toBe('前往下一件：示例 Coordinator · vibench · F2 · 阻塞');
  });
});
