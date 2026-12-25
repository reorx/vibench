import { describe, expect, it } from 'vitest';
import { type CardFold, cardFold, cardRow } from '../src/lib/coordinator-cards.ts';

const now = new Date(2026, 11, 25, 17, 0);
const at = (month: number, day: number, hour: number, minute: number, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).toISOString();

describe('cardRow：历史里的一条', () => {
  it('时间和 Thread 里同一套写法', () => {
    const time = (iso: string) => cardRow({ seq: 1, at: iso, headline: '一句' }, now).time;
    expect(time(at(12, 25, 14, 6))).toBe('14:06');
    expect(time(at(12, 24, 22, 15))).toBe('昨天 22:15');
    expect(time(at(12, 22, 18, 40))).toBe('12月22日 18:40');
    expect(time(at(12, 22, 18, 40, 2025))).toBe('2025年12月22日 18:40');
  });

  it('总结去掉 Markdown 的记号，写成一行', () => {
    expect(cardRow({ seq: 7, at: at(12, 25, 14, 6), headline: '**落地页**等你看，\n`T3` 还在做' }, now)).toEqual({
      seq: 7,
      time: '14:06',
      text: '落地页等你看， T3 还在做',
    });
  });
});

describe('cardFold：更早的卡片展开还是收起', () => {
  const folded: CardFold = { open: false, jump: null };

  it('跳到的展开；手动收起后不再自己展开，再跳一次又展开', () => {
    const there = cardFold(folded, 3);
    expect(there).toEqual({ open: true, jump: 3 });
    const closed = { ...there, open: false };
    expect(cardFold(closed, 3)).toBe(closed);
    expect(cardFold(closed, 4)).toEqual({ open: true, jump: 4 });
  });

  it('跳去别处：展开的还展开着，收起的还收着', () => {
    expect(cardFold(folded, null)).toBe(folded);
    const byHand = { open: true, jump: null };
    expect(cardFold(byHand, null)).toBe(byHand);
    const there = cardFold(folded, 3);
    expect(cardFold(there, null)).toBe(there);
  });
});
