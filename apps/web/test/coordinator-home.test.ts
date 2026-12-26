import { describe, expect, it } from 'vitest';
import { homeAgo, homeLists, homeRow, inboxCount, inboxGroups } from '../src/lib/coordinator-home.ts';
import { coordRow } from '../src/storybook/coordinator/build.ts';

// Local times: the home page reads days the way the user's clock does.
const NOW = new Date(2026, 11, 3, 16, 0);
const at = (hour: number, minute = 0, day = 3) => new Date(2026, 11, day, hour, minute).toISOString();
const stopped = {
  state: 'stopped',
  reason: { code: 'turn_error', entry: 9, error: 'overloaded_error（529）', final: true },
  since: at(15, 38),
  session: { n: 2, id: 'as_r' },
};

describe('homeLists：进行中的和已结束的分开，最近有活动的在上', () => {
  it('按最后活动倒排，没有活动按创建时间，同时间按 ID', () => {
    const rows = [
      coordRow('c1', { lastActivityAt: at(10) }),
      coordRow('c2', { lastActivityAt: null, createdAt: at(15) }),
      coordRow('c3', { state: 'ended', endedAt: at(12), lastActivityAt: at(11) }),
      coordRow('c4', { lastActivityAt: at(14) }),
      coordRow('c0', { lastActivityAt: at(14) }),
    ];
    const { open, ended } = homeLists(rows);
    expect(open.map((row) => row.id)).toEqual(['c2', 'c0', 'c4', 'c1']);
    expect(ended.map((row) => row.id)).toEqual(['c3']);
  });

  // A fixed-seed draw: whatever the rows and their order, the two lists split them all and come out the same.
  it('property：两组合起来正好是全部，组内有序，输入的先后不影响结果', () => {
    const next = rng(20261203);
    const times = [at(9), at(10), at(10), at(13, 5), at(16), null];
    for (let run = 0; run < 300; run += 1) {
      const rows = Array.from({ length: Math.floor(next() * 9) }, (_, index) =>
        coordRow(`c${Math.floor(next() * 6)}${index}`, {
          state: next() < 0.3 ? 'ended' : 'open',
          createdAt: at(8, index),
          lastActivityAt: times[Math.floor(next() * times.length)]!,
        }),
      );
      const lists = homeLists(rows);
      expect([...lists.open, ...lists.ended].map((row) => row.id).sort()).toEqual(rows.map((row) => row.id).sort());
      expect(lists.open.every((row) => row.state === 'open')).toBe(true);
      expect(lists.ended.every((row) => row.state === 'ended')).toBe(true);
      for (const list of [lists.open, lists.ended])
        for (let index = 1; index < list.length; index += 1) {
          const [a, b] = [list[index - 1]!, list[index]!];
          const [ta, tb] = [a.lastActivityAt ?? a.createdAt, b.lastActivityAt ?? b.createdAt];
          expect(ta > tb || (ta === tb && a.id < b.id)).toBe(true);
        }
      const shuffled = [...rows].sort(() => next() - 0.5);
      expect(homeLists(shuffled)).toEqual(lists);
    }
  });
});

describe('homeRow：列表里一行写什么', () => {
  it('刚建、还没发过话：新的 Coordinator，项目 · 还没开始', () => {
    const look = homeRow(coordRow('c1', { title: null, started: false, createdAt: at(15, 58) }), NOW);
    expect(look).toMatchObject({
      title: '新的 Coordinator',
      untitled: true,
      line: 'vibench · 还没开始',
      wait: null,
      icon: 'idle',
      ago: '2m',
    });
  });

  it('有 Worker 在工作：项目 · N 个在工作；没有就只写项目', () => {
    expect(homeRow(coordRow('c1', { working: 2 }), NOW)).toMatchObject({ line: 'vibench · 2 个在工作', icon: 'working' });
    expect(homeRow(coordRow('c1', { working: 0 }), NOW)).toMatchObject({ line: 'vibench', icon: 'idle' });
  });

  it('挡路的 Flag 是琥珀色的「等你 N」，Router 停下了是红色的，红色优先', () => {
    const flag = { kind: 'flag' as const, n: 2, title: 'node 连不上', impact: '验不了', since: at(15) };
    expect(homeRow(coordRow('c1', { attention: [flag], working: 1 }), NOW)).toMatchObject({
      icon: 'waiting_user',
      wait: { text: '等你 1', tone: 'amber' },
    });
    const both = coordRow('c1', { router: stopped, attention: [{ kind: 'router', since: at(15, 38) }, flag] });
    expect(homeRow(both, NOW)).toMatchObject({ icon: 'error', wait: { text: 'Coordinator 停下了', tone: 'red' } });
  });

  it('已结束：灰的图标，第二行写哪天 end 的，不写等你', () => {
    const look = homeRow(coordRow('c1', { state: 'ended', endedAt: at(15, 40), lastActivityAt: at(15, 40) }), NOW);
    expect(look).toMatchObject({ icon: 'ended', line: 'vibench · 今天 15:40 end', wait: null });
    const yesterday = homeRow(coordRow('c1', { state: 'ended', endedAt: at(9, 5, 2) }), NOW);
    expect(yesterday.line).toBe('vibench · 昨天 09:05 end');
  });
});

describe('homeAgo：右边多久以前', () => {
  it('今天写多久，昨天写「昨天」，更早写日期', () => {
    expect(homeAgo(at(15, 21), NOW)).toBe('39m');
    expect(homeAgo(at(13, 15), NOW)).toBe('2h45m');
    expect(homeAgo(at(22, 0, 2), NOW)).toBe('昨天');
    expect(homeAgo(at(10, 0, 1), NOW)).toBe('12月1日');
  });
});

describe('inboxGroups：等你处理', () => {
  const flag = (n: number, since: string) => ({ kind: 'flag' as const, n, title: `F${n} 的标题`, impact: '挡着 T3', since });

  it('按 Coordinator 分组，Router 停下了在前，写原因和怎么办；Flag 写挡着工作和影响', () => {
    const groups = inboxGroups(
      [
        coordRow('c1', {
          title: 'Issue 全文搜索',
          router: stopped,
          attention: [{ kind: 'router', since: at(15, 38) }, flag(2, at(15, 10))],
        }),
      ],
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: 'c1', title: 'Issue 全文搜索', project: 'vibench' });
    expect(groups[0]!.items).toEqual([
      {
        key: 'router',
        kind: 'router',
        report: null,
        id: null,
        title: 'Coordinator 停下了',
        sub: '这一批没有得到回复：overloaded_error（529）。程序不再自动重试。',
        ago: '22m',
        target: { kind: 'router' },
      },
      {
        key: 'F2',
        kind: 'flag',
        report: null,
        id: 'F2',
        title: 'F2 的标题',
        sub: '挡着工作 · 挡着 T3',
        ago: '50m',
        target: { kind: 'flag', n: 2 },
      },
    ]);
    expect(inboxCount(groups)).toBe(2);
  });

  it('有新事的组在上；没有事的、已结束的不列', () => {
    const groups = inboxGroups(
      [
        coordRow('old', { attention: [flag(1, at(9))] }),
        coordRow('new', { attention: [flag(4, at(8)), flag(5, at(15))] }),
        coordRow('quiet', {}),
        coordRow('ended', { state: 'ended', attention: [] }),
      ],
      NOW,
    );
    expect(groups.map((group) => group.id)).toEqual(['new', 'old']);
    expect(inboxCount([])).toBe(0);
  });
});

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// The Router's item in `attention` is the server's routerNeedsUser: a Router still retrying by itself is not there.
describe('Router 要不要人管看 attention 里有没有它（10a）', () => {
  const routerItem = { kind: 'router' as const, since: at(15, 38) };
  const flag = { kind: 'flag' as const, n: 2, title: 'node 连不上', impact: '验不了', since: at(15) };
  const retrying = { state: 'stopped', reason: { code: 'turn_error', entry: 9, error: 'overloaded_error（529）' } };
  const usage = {
    state: 'waiting',
    reason: { code: 'usage_limit', entry: 9, manual: true, manualReason: 'reset_unknown' as const },
  };

  it('还在自动重试的停下：不标红，不减一，照别的情况画', () => {
    const look = homeRow(coordRow('c1', { router: retrying, attention: [flag], working: 1 }), NOW);
    expect(look).toMatchObject({ icon: 'waiting_user', wait: { text: '等你 1', tone: 'amber' } });
    expect(homeRow(coordRow('c1', { router: retrying, working: 1 }), NOW)).toMatchObject({ icon: 'working', wait: null });
    expect(inboxGroups([coordRow('c1', { router: retrying, attention: [flag] })], NOW)[0]!.items.map((item) => item.kind)).toEqual([
      'flag',
    ]);
  });

  it('请你审阅的一条：标题写第一个，另外几个写个数；第二行写要看什么，没写就用 Coordinator 补的那句；同一种的前面写是哪一种', () => {
    const kinded = (kind: 'plan' | 'result' | null, forUser: string | null, note: string | null, ...more: string[]) => {
      const artifacts = ['截图', ...more].map((title, index) => ({
        id: `A${index + 3}-1`,
        title,
        kind,
        forUser,
      }));
      const review = { kind: 'review', entry: 12, artifacts, note, since: at(15), due: null } as const;
      const [item] = inboxGroups([coordRow('c1', { attention: [review] })], NOW)[0]!.items;
      return [item!.title, item!.sub, item!.target];
    };
    const asked = (...of: [string | null, string | null, ...string[]]) => kinded(null, ...of);
    const target = { kind: 'review', artifact: 'A3-1' };
    expect(asked('按钮的文字', '看完就发', '说明', '日志')).toEqual(['截图，另有 2 个文件', '要你看：按钮的文字', target]);
    expect(asked(null, '看完就发')).toEqual(['截图', '看完就发', target]);
    expect(asked(null, null)).toEqual(['截图', '等你审阅', target]);
    expect(kinded('result', '按钮的文字', '看完就发')).toEqual(['截图', '结果等你看 · 要你看：按钮的文字', target]);
    expect(kinded('plan', null, '看完就发', '说明')).toEqual([
      '截图，另有 1 个文件',
      '2 份方案等你批准 · 看完就发',
      target,
    ]);
    expect(kinded('plan', null, null)).toEqual(['截图', '方案等你批准', target]);
  });

  it('final 的停下：红色「Coordinator 停下了」，等你的数字不含它', () => {
    const row = coordRow('c1', { router: stopped, attention: [routerItem, flag] });
    expect(homeRow(row, NOW)).toMatchObject({ icon: 'error', wait: { text: 'Coordinator 停下了', tone: 'red' } });
    const [item] = inboxGroups([row], NOW)[0]!.items;
    expect(item).toMatchObject({ title: 'Coordinator 停下了', sub: '这一批没有得到回复：overloaded_error（529）。程序不再自动重试。' });
  });

  it('等额度要人来管：红色「Coordinator 在等额度」，第二行说该点什么', () => {
    const row = coordRow('c1', { router: usage, attention: [routerItem] });
    expect(homeRow(row, NOW)).toMatchObject({ icon: 'error', wait: { text: 'Coordinator 在等额度', tone: 'red' } });
    const [item] = inboxGroups([row], NOW)[0]!.items;
    expect(item).toMatchObject({
      kind: 'router',
      title: 'Coordinator 在等额度',
      sub: '读不出额度什么时候恢复。恢复之后点重试。',
    });
    expect(item!.sub).not.toContain('进去点重试');
  });
});
