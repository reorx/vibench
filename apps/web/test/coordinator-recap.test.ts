import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { CoordinatorRecap } from '../src/lib/api/types.ts';
import {
  latestRecap,
  type RecapChoices,
  recapFailed,
  recapLead,
  recapMessage,
  recapQuote,
  recapRange,
  recapRefs,
  recapSections,
  recapStarts,
  recapState,
  recapText,
} from '../src/lib/coordinator-recap.ts';
import { inlineTokens, type ThreadBlock, type ThreadEntry, threadView } from '../src/lib/coordinator-thread.ts';
import {
  blockSummary,
  recapMaterials,
  recapWritten,
  refusedCall,
  routerCall,
  routerReply,
  userRecap,
  userSays,
} from '../src/storybook/coordinator/build.ts';

/** Local wall-clock times: what the page prints is local. */
const local = (day: number, hour: number, minute: number) => new Date(2026, 11, day, hour, minute);
const iso = (day: number, hour: number, minute: number) => local(day, hour, minute).toISOString();
const now = local(16, 15, 42);

const choices = (fields: Partial<RecapChoices> = {}): RecapChoices => ({
  last: { seq: 20, at: iso(16, 15, 39), text: '当时把旧版命名为什么了？', after: 9 },
  earlier: [
    { seq: 12, at: iso(16, 15, 35), text: '两个事情：有个用户消息发了两遍' },
    { seq: 4, at: iso(16, 13, 40), text: '查一下有没有之前写好的对接 agy 的 plan 或 note' },
  ],
  previous: null,
  ...fields,
});

describe('recapStarts：弹框里的几行', () => {
  it('默认是你上一条消息，写明多久前、几点、之后有几条记录；再往前两条手动消息', () => {
    expect(recapStarts(choices(), now)).toEqual([
      {
        key: 'last',
        label: '你上一条消息，3 分钟前（15:39）',
        quote: '当时把旧版命名为什么了？',
        note: '之后有 9 条记录',
        send: '/recap',
      },
      {
        key: 'm12',
        label: '7 分钟前（15:35）',
        quote: '两个事情：有个用户消息发了两遍',
        note: null,
        send: '/recap 从「两个事情：有个用户消息发了两遍」这条消息开始',
      },
      {
        key: 'm4',
        label: '2 小时 2 分前（13:40）',
        quote: '查一下有没有之前写好的对接 agy 的 plan 或 note',
        note: null,
        send: '/recap 从「查一下有没有之前写好的对接 agy 的 plan 或 note」这条消息开始',
      },
    ]);
  });

  it('有过 recap 就加「上次 Recap 之后」，排在第二行，一共最多四行', () => {
    const starts = recapStarts(choices({ previous: { seq: 16, at: iso(16, 15, 36) } }), now);
    expect(starts.map((start) => start.key)).toEqual(['last', 'previous', 'm12', 'm4']);
    expect(starts[1]).toEqual({
      key: 'previous',
      label: '上次 Recap 之后，6 分钟前（15:36）',
      quote: null,
      note: null,
      send: '/recap 从上次 Recap 之后开始',
    });
  });

  it('不是今天的写上日期（昨天写「昨天」）；之后没有记录就说没有', () => {
    const last = { seq: 20, at: iso(15, 9, 5), text: '好', after: 0 };
    const [start] = recapStarts(choices({ last, earlier: [] }), now);
    expect(start!.label).toBe('你上一条消息，1 天 6 小时前（昨天 09:05）');
    expect(start!.note).toBe('之后还没有记录');
  });

  it('长的一条：框里给全文（界面截成两行），发出的只引前 40 字', () => {
    const text = '  ' + '一二三四五六七八九十'.repeat(6) + '\n第二行 ';
    const start = recapStarts(choices({ earlier: [{ seq: 12, at: iso(16, 15, 35), text }] }), now)[1]!;
    expect(start.quote).toBe(text.trim());
    expect(start.send).toBe(`/recap 从「${'一二三四五六七八九十'.repeat(4)}」这条消息开始`);
  });

  it('只有附件的消息没有字可引，用时间说是哪一条', () => {
    const earlier = [{ seq: 12, at: iso(16, 15, 35), text: ' \n' }];
    const start = recapStarts(choices({ earlier }), now)[1]!;
    expect(start.quote).toBe('只有附件');
    expect(start.send).toBe('/recap 从 12月16日 15:35 那条消息开始');
  });

  it('从 Deck 开始的第一条，前面是系统附加的字：只引你自己写的', () => {
    const text = '请处理这些 Issue：#3\n\n先看搜索慢在哪';
    const entry: ThreadEntry = {
      ...userSays(4, iso(16, 13, 40), text, 1),
      deckStart: { issues: [], firstSeq: 4, prefixEnd: 14, userTextStart: 16 },
    };
    const recap = choices({ last: { seq: 4, at: entry.at, text, after: 3 }, earlier: [] });
    expect(recapStarts(recap, now, (seq) => (seq === 4 ? entry : undefined))[0]!.quote).toBe('先看搜索慢在哪');
  });

  it('没发过消息就没有可选的', () => {
    expect(recapStarts(choices({ last: null, earlier: [] }), now)).toEqual([]);
  });
});

describe('recapQuote：引用的是原文的一段，后端按它找回那条消息', () => {
  it('超过 40 字取前 40 字，不加省略号', () => {
    const text = '一二三四五六七八九十'.repeat(5);
    expect(recapQuote(text)).toBe('一二三四五六七八九十'.repeat(4));
  });

  it('任意文字（含换行、表情、首尾空白）：一定是原文里连续的一段，不超过 40 字，首尾没有空白', () => {
    const unit = fc.constantFrom('a', '中', ' ', '\n', '「', '」', '😀', '👨‍👩‍👧', '\t', '。');
    fc.assert(
      fc.property(fc.array(unit, { maxLength: 80 }), (units) => {
        const text = units.join('');
        const quote = recapQuote(text);
        expect(text).toContain(quote);
        expect([...quote].length).toBeLessThanOrEqual(40);
        expect(quote).toBe(quote.trim());
        expect(quote === '').toBe(text.trim() === '');
        // Half of a surrogate pair would not be found in the stored text.
        expect(quote.isWellFormed()).toBe(true);
      }),
    );
  });
});

describe('recapText：将要发出的原文', () => {
  const start = { send: '/recap 从上次 Recap 之后开始' };
  it('写了就以写的为准，原样接在 /recap 后面；没写用选中的那一行', () => {
    expect(recapText(start, '')).toBe('/recap 从上次 Recap 之后开始');
    expect(recapText(start, ' \n ')).toBe('/recap 从上次 Recap 之后开始');
    expect(recapText(start, '从 agy 那条开始，\n重点说 agy ')).toBe('/recap 从 agy 那条开始，\n重点说 agy ');
  });

  it('任意写法发出去都会被认成 recap：开头是 /recap，后面是空白或者没有字', () => {
    fc.assert(
      fc.property(fc.string(), (written) => {
        expect(recapText(start, written)).toMatch(/^\/recap(?:\s|$)/);
      }),
    );
  });
});

const recap: CoordinatorRecap = {
  headline: 'agy 的调研早就找到了',
  outcome: { text: '有一篇调研笔记', refs: ['E:3'] },
  waiting: [{ text: '要不要接入 agy', refs: ['E:3', 'Q2'] }],
  done: [{ text: '发布到 live', refs: ['T1'] }],
};

/** One batch: the request, what the Router called for it, its reply. */
function block(entries: ThreadEntry[], state = 'completed'): ThreadBlock {
  const found = threadView(entries, [blockSummary(1, state)]).find((item) => item.kind === 'block');
  if (found?.kind !== 'block') throw new Error('no block');
  return found;
}
const request = userRecap(10, iso(16, 15, 33), '/recap', 1);
const materials = recapMaterials(11, iso(16, 15, 33), 1, { from: 2, until: 9 });
const written = recapWritten(14, iso(16, 15, 34), 1, recap, { from: 2, until: 9 });
const reply = routerReply(15, iso(16, 15, 34), 1, 'recap 写好了。');

describe('threadView：recap 的请求、取的材料和写出的内容归到那一块上', () => {
  it('成功的两次调用不再当工具行，中间的别的调用照常', () => {
    const read = routerCall(12, iso(16, 15, 33), 1, 'read', { id: 'T1' }, ['T1'], { read: true });
    const item = block([request, materials, read, written, reply]);
    expect(item.recap).toEqual({ request, materials, written });
    expect(item.actions).toEqual([{ kind: 'tools', entries: [read], labels: ['read T1'] }]);
  });

  it('被拒绝的 write_recap 还是工具行，不算写成', () => {
    const refused = refusedCall(12, iso(16, 15, 33), 'router', 'write_recap', { ...recap }, 'E:99 不存在', 1);
    const item = block([request, materials, refused, reply]);
    expect(item.recap?.written).toBeNull();
    expect(item.actions).toEqual([{ kind: 'tools', entries: [refused], labels: ['write_recap（被拒绝）'] }]);
  });

  it('没有 /recap 的一块没有这一项；写了两次以后一次为准', () => {
    expect(block([userSays(10, iso(16, 15, 33), '/recapxx', 1), reply]).recap).toBeUndefined();
    const again = recapWritten(16, iso(16, 15, 35), 1, { headline: '改过' }, { from: 2, until: 9 });
    expect(block([request, written, again]).recap?.written).toBe(again);
  });
});

describe('recapState：卡片的几种样子', () => {
  const state = (entries: ThreadEntry[], at = 'completed', more: { halted?: boolean; gaps?: number[] } = {}) =>
    recapState(block(entries, at), { halted: false, gaps: [], ...more });

  it('在处理、还没写：正在整理', () => {
    expect(state([request], 'processing')).toBe('writing');
    expect(state([request, materials], 'processing')).toBe('writing');
  });
  it('写出来了：写好了，不等回复', () => {
    expect(state([request, materials, written], 'processing')).toBe('written');
    expect(state([request, materials, written, reply])).toBe('written');
    // The page can begin past the request.
    expect(state([written, reply])).toBe('written');
  });
  it('回复了却没写：没写成', () => {
    expect(state([request, materials, reply])).toBe('failed');
  });
  it('中间有一段没读到，不能说没写成', () => {
    expect(state([request, reply], 'completed', { gaps: [10] })).toBeNull();
    expect(state([request, reply], 'completed', { gaps: [15] })).toBe('failed');
  });
  it('Router 停下或在等额度，沿用现有的提示，不画卡片；没有回复就结束的也不画', () => {
    expect(state([request], 'processing', { halted: true })).toBeNull();
    expect(state([request], 'failed')).toBeNull();
  });
  it('你打断了那一轮：没写出来的是已打断，写出来了的照旧', () => {
    expect(state([request, materials], 'interrupted')).toBe('interrupted');
    expect(state([request, materials, written], 'interrupted')).toBe('written');
  });
  it('排着的、取消了的没有卡片：它们不在任何一块里', () => {
    const waiting = userRecap(10, iso(16, 15, 33), '/recap');
    const items = threadView([waiting], []);
    expect(items.map((item) => item.kind)).toEqual(['queued']);
  });
});

describe('latestRecap：只有最新的一张展开', () => {
  const at = (n: number, state: 'writing' | 'written' | 'failed' | null) => ({ n, state });
  it('最后一块有卡片的；没写成的、正在整理的也算', () => {
    expect(latestRecap([at(1, 'written'), at(2, null), at(3, 'failed'), at(4, null)], { beyond: false })).toBe(3);
    expect(latestRecap([at(1, 'written'), at(5, 'writing')], { beyond: false })).toBe(5);
    expect(latestRecap([at(1, null)], { beyond: false })).toBeNull();
  });
  it('只读到历史、更新的一次 recap 在后面没读到：都收着', () => {
    expect(latestRecap([at(1, 'written')], { beyond: true })).toBeNull();
  });
});

describe('recapSections：顺序固定，空的一段不画', () => {
  it('等你处理 → 你该知道的 → 完成了 → 你定下的 → 还在做的', () => {
    const item = { text: 'x', refs: ['T1'] };
    const all = { headline: 'h', running: [item], decided: [item], done: [item], findings: [item], waiting: [item] };
    expect(recapSections(all).map((section) => section.name)).toEqual([
      '等你处理',
      '你该知道的',
      '完成了',
      '你定下的',
      '还在做的',
    ]);
    expect(recapSections({ ...recap, findings: [] }).map((section) => section.name)).toEqual(['等你处理', '完成了']);
    expect(recapSections({ headline: 'h' })).toEqual([]);
  });
});

describe('recapLead：「还在做的」一条里冒号前的引导语', () => {
  it.each([
    ['node 测试机规划：每晚 1:30–6:00 睡眠', 'node 测试机规划'],
    ['测试机规划: 正在写', '测试机规划'],
    ['测试机规划:node 正在试跑', '测试机规划'],
    ['T90：3 项还没跑', 'T90'],
    ['1:30 的试跑：等结果', '1:30 的试跑'],
    ['规划（来源：T90）：正在写', '规划（来源：T90）'],
    ['`pnpm test:stories` 提速：在试', '`pnpm test:stories` 提速'],
    ['**测试提速**：在写', '**测试提速**'],
    ['Test plan: waiting for the trial', 'Test plan'],
  ])('%s', (text, lead) => {
    expect(recapLead(text)).toBe(lead);
  });

  it.each([
    '三处措辞已合入 master，正在独立验证。',
    '每晚 1:30–6:00 睡眠，13：05 再看',
    '看 https://example.com/a 和 localhost:4630',
    '照 E:2144 的回复接着做',
    '正在跑 `node:fs` 的测试',
    '「规划：第一版」还在写',
    '**规划：**还在写',
    '还在跑。剩下的：两项',
    'Still running. Next: the report',
    '：没有引导语',
    '',
  ])('没有引导语：%s', (text) => {
    expect(recapLead(text)).toBe('');
  });

  it('任意文字：是开头的一段，后面紧跟冒号，自己不跨句；切成两段画，字和记号都不变', () => {
    const unit = fc.constantFrom('规划', 'T90', 'a', '1', '30', ':', '：', ' ', '。', '\n', '`', '**', '（', '）', '.');
    fc.assert(
      fc.property(fc.array(unit, { maxLength: 20 }), (units) => {
        const text = units.join('');
        const lead = recapLead(text);
        if (lead === '') return;
        const rest = text.slice(lead.length);
        expect(text.startsWith(lead)).toBe(true);
        expect(rest).toMatch(/^[:：]/);
        const marks = (line: string) => inlineTokens(line, []).filter((token) => token.kind !== 'text');
        expect([...marks(lead), ...marks(rest)]).toEqual(marks(text));
      }),
    );
  });
});

describe('recapRange：黑栏里的范围', () => {
  const range = (from: string, until: string) => recapRange({ from, until, now });
  it('今天的只写几点，另给多长；不是今天的带日期，同一天的只写一次，跨天的两头都写', () => {
    expect(range(iso(16, 13, 40), iso(16, 15, 33))).toEqual({ words: '13:40 到 15:33', length: '1 小时 53 分' });
    expect(range(iso(15, 22, 0), iso(16, 8, 0)).words).toBe('12月15日 22:00 到 12月16日 08:00');
    expect(range(iso(15, 13, 40), iso(15, 15, 33)).words).toBe('12月15日 13:40 到 15:33');
    expect(range(iso(14, 13, 40), iso(15, 15, 33)).words).toBe('12月14日 13:40 到 12月15日 15:33');
  });
});

describe('recapMessage：你上次说的那一句', () => {
  const start = userSays(2, iso(16, 13, 40), '查一下 agy');
  const since = (args: Record<string, unknown>) => recapMaterials(11, iso(16, 15, 33), 1, { from: 2, until: 9 }, args);
  it('从一条手动消息开始才有', () => {
    expect(recapMessage(materials, start)).toBe('查一下 agy');
    expect(recapMessage(since({ since_message: 'agy' }), start)).toBe('查一下 agy');
  });
  it('从某个时间开始、起点不是手动消息、材料或起点没读到：没有', () => {
    expect(recapMessage(since({ since_time: iso(16, 13, 40) }), start)).toBeNull();
    expect(recapMessage(materials, reply)).toBeNull();
    expect(recapMessage(materials, request)).toBeNull();
    expect(recapMessage(materials, undefined)).toBeNull();
    expect(recapMessage(null, start)).toBeNull();
  });
});

describe('recapRefs：每条后面的出处', () => {
  const entries = new Map<number, ThreadEntry>([
    [3, routerReply(3, iso(16, 13, 41), 1, '找到了')],
    [5, userSays(5, iso(15, 14, 5), '好')],
  ]);
  const find = (seq: number) => entries.get(seq);
  it('记录显示成时间，不是当天的带日期（昨天写「昨天」）；编号原样', () => {
    expect(recapRefs(['E:3', 'T18', 'E:5'], find, now)).toEqual([
      { kind: 'entry', seq: 3, label: '13:41' },
      { kind: 'object', id: 'T18' },
      { kind: 'entry', seq: 5, label: '昨天 14:05' },
    ]);
  });
  it('以前存的裸 Artifact 编号是第 1 版，写全', () => {
    expect(recapRefs(['A3', 'A3-2'], find, now)).toEqual([
      { kind: 'object', id: 'A3-1' },
      { kind: 'object', id: 'A3-2' },
    ]);
  });
  it('还没读到那条记录：先写「原文」，照样能点', () => {
    expect(recapRefs(['E:9'], find, now)).toEqual([{ kind: 'entry', seq: 9, label: '原文' }]);
  });
  it('「你上次说的」里写成一句话；不是回复的说记录', () => {
    expect(recapRefs(['E:3', 'E:5', 'E:9'], find, now, true).map((ref) => 'label' in ref && ref.label)).toEqual([
      '看 13:41 的回复',
      '看 昨天 14:05 的记录',
      '看原文',
    ]);
  });
});

describe('recapFailed：没写成那张的说法', () => {
  it('说 Coordinator，不说 Router', () => {
    expect(recapFailed).toEqual({ title: 'Recap 没写成', detail: 'Coordinator 回复了，但没有写出 recap' });
  });
});
