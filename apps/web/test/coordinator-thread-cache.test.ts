import { describe, expect, it } from 'vitest';
import type { CoordinatorEntryVNext } from '../src/lib/api/types.ts';
import {
  applyRead,
  emptyThreadCache,
  hasNewer,
  keepAround,
  letGoOfTail,
  applyEntry,
  newGeneration,
  nextRead,
  resumeRound,
  startRound,
  type ThreadCache,
  threadBlocks,
  threadEntries,
  type ThreadRead,
} from '../src/lib/coordinator-thread-cache.ts';
import { type BlockRef, threadView } from '../src/lib/coordinator-thread.ts';
import { routerReply, userSays, workerTaskOp } from '../src/storybook/coordinator/build.ts';

it('已核对到末尾的下一轮沿用缓存，重读只替换变过的条目', () => {
  const marks = { gen: 0, rev: 1, stableSeq: 2, lastSeq: 2 };
  const first = startRound(emptyThreadCache<Shown, BlockRef>(), marks);
  const loaded = applyRead(first, read({ ...marks, covers: [1, 2], entries: [queued(), filler(2)], tail: true }));
  expect.soft(startRound(loaded, { ...marks, rev: 2 }) === loaded).toBe(true);
  const again = applyRead(loaded, read({ ...marks, rev: 3, covers: [1, 2], entries: [placed(), filler(2)] }));
  expect(threadEntries(again)[0]).not.toBe(threadEntries(loaded)[0]);
  expect(threadEntries(again)[1]).toBe(threadEntries(loaded)[1]);
});
// The work page's Thread as it is read page by page (kb/plans/coordinator/first-ui.md「粗刷新、分页和连接
// 代次」3–4). Entries are the ones the page shows today; the cache does not care which shape they come in.

type Shown = CoordinatorEntryVNext & { truncated?: true };
type Cache = ThreadCache<Shown, BlockRef>;

const AT = '2026-12-04T02:00:00.000Z';
const WORDS = '把 Dispatcher 的进程登记改成按会话包的登记来认，子设备上也要验。'.repeat(4);
const filler = (seq: number): Shown => workerTaskOp(seq, AT, 'search-index', 'create_task', [`T${seq}`]);
const fillers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => filler(from + index));
const queued = (): Shown => userSays(1, AT, WORDS);
const placed = (): Shown => userSays(1, AT, WORDS, 1);
const reply = (): Shown => routerReply(100, AT, 1, '都收到了，这一批做完。');

function read(
  fields: Pick<ThreadRead<Shown, BlockRef>, 'gen' | 'rev' | 'covers'> & Partial<ThreadRead<Shown, BlockRef>>,
): ThreadRead<Shown, BlockRef> {
  return { stableSeq: 0, lastSeq: 0, entries: [], blocks: [], tail: false, ...fields };
}

/** Loaded #1–#99 at an older rev in generation 1, #1 still queued. */
function loaded(): Cache {
  const cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
  return applyRead(
    cache,
    read({ gen: 1, rev: 9, stableSeq: 0, lastSeq: 99, entries: [queued(), ...fillers(2, 99)], covers: [1, 99], tail: true }),
  );
}

describe('一轮补读：同一次全貌定下 R、T、L，整轮读齐才把已验证水位推到 T', () => {
  it('spec 的例子：#1–#99、后页看到 #100 和更高的水位，下一轮 #1 只在它的块里、全文还在', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 10, stableSeq: 0, lastSeq: 99 });
    expect(nextRead(cache)).toEqual({ after: 0, through: 99 });

    // Round 1: the first page still has #1 queued; the second already has it in block 1, done, with #100.
    cache = applyRead(
      cache,
      read({ gen: 1, rev: 10, stableSeq: 0, lastSeq: 99, entries: [queued(), ...fillers(2, 50)], covers: [1, 50] }),
    );
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 50, through: 99 });
    cache = applyRead(
      cache,
      read({
        gen: 1,
        rev: 11,
        stableSeq: 100,
        lastSeq: 100,
        entries: [...fillers(51, 99), reply()],
        blocks: [{ n: 1, state: 'done' }],
        covers: [51, 100],
        tail: true,
      }),
    );
    // The round was fixed at T=0: it does not jump to the 100 a later page saw, but keeps it as the next target.
    expect(cache.verified).toBe(0);
    expect(cache.round).toBeNull();
    expect(cache.nextTarget).toBe(100);

    // Round 2 from a new detail; the pages come back in the other order, the first one late.
    cache = startRound(cache, { gen: 1, rev: 12, stableSeq: 100, lastSeq: 100 });
    expect(nextRead(cache)).toEqual({ after: 0, through: 100 });
    cache = applyRead(
      cache,
      read({
        gen: 1,
        rev: 12,
        stableSeq: 100,
        lastSeq: 100,
        entries: [...fillers(51, 99), reply()],
        blocks: [{ n: 1, state: 'done' }],
        covers: [51, 100],
        tail: true,
      }),
    );
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 0, through: 50 });
    // #1 comes back in block 1 and cut short (truncated preview): its placement is the new one, the full text stays.
    const preview = { ...placed(), content: { text: WORDS.slice(0, 10) }, truncated: true } as Shown;
    cache = applyRead(
      cache,
      read({
        gen: 1,
        rev: 12,
        stableSeq: 100,
        lastSeq: 100,
        entries: [preview, ...fillers(2, 50)],
        blocks: [{ n: 1, state: 'done' }],
        covers: [1, 50],
      }),
    );
    expect(cache.verified).toBe(100);

    // What the work page draws from it: #1 only in its block, once; nothing queued; the block done.
    const entries = threadEntries(cache);
    expect(entries.map((entry) => entry.seq)).toEqual(Array.from({ length: 100 }, (_, index) => index + 1));
    const first = entries[0]!;
    expect(first.placement.inBatch).toBe(1);
    expect(first.kind === 'user.message' && first.content.text).toBe(WORDS);
    expect(first.truncated).toBeUndefined();
    const view = threadView(entries, threadBlocks(cache));
    expect(view.some((item) => item.kind === 'queued')).toBe(false);
    const block = view.find((item) => item.kind === 'block');
    expect(block).toMatchObject({ kind: 'block', n: 1, processing: false });
    expect(block?.kind === 'block' && block.inputs.map((entry) => entry.seq)).toEqual([1]);
    expect(block?.kind === 'block' && block.reply?.seq).toBe(100);
  });

  it('同一代里晚到的旧 rev 不覆盖新的：回复和块的状态不会退回上一次', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 12, stableSeq: 100, lastSeq: 100 });
    cache = applyRead(
      cache,
      read({
        gen: 1,
        rev: 12,
        stableSeq: 100,
        lastSeq: 100,
        entries: [placed(), ...fillers(2, 99), reply()],
        blocks: [{ n: 1, state: 'done' }],
        covers: [1, 100],
        tail: true,
      }),
    );
    const late = applyRead(
      cache,
      read({ gen: 1, rev: 11, stableSeq: 0, lastSeq: 99, entries: [queued()], blocks: [{ n: 1, state: 'processing' }], covers: [1, 1] }),
    );
    expect(threadEntries(late)[0]!.placement.inBatch).toBe(1);
    expect(threadBlocks(late)).toEqual([{ n: 1, state: 'done' }]);
    expect(late.verified).toBe(100);
  });

  it('旧水位的页不算验证：rev 低于 R 或 stableSeq 低于 T 的页读到了也还要读', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 12, stableSeq: 99, lastSeq: 99 });
    cache = applyRead(cache, read({ gen: 1, rev: 11, stableSeq: 99, lastSeq: 99, entries: fillers(2, 99), covers: [1, 99], tail: true }));
    cache = applyRead(cache, read({ gen: 1, rev: 12, stableSeq: 98, lastSeq: 99, entries: fillers(2, 99), covers: [1, 99], tail: true }));
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 0, through: 99 });
  });

  it('页读失败（没交给缓存）不推进；没有一轮时读到的页也不算验证', () => {
    const idle = applyRead(loaded(), read({ gen: 1, rev: 20, stableSeq: 99, lastSeq: 99, covers: [1, 99], tail: true }));
    expect(idle.verified).toBe(0);
    expect(idle.nextTarget).toBe(99);
  });
});

describe('连接代次：旧一代晚到的页不动数据，新一代留着已加载的和已补齐的水位', () => {
  it('换代后旧代的页原样丢掉；新一代的页不受上一代 rev 的比较', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 12, stableSeq: 99, lastSeq: 99 });
    cache = applyRead(cache, read({ gen: 1, rev: 12, stableSeq: 99, lastSeq: 99, entries: [queued(), ...fillers(2, 99)], covers: [1, 99], tail: true }));
    expect(cache.verified).toBe(99);

    const next = newGeneration(cache);
    expect(next.gen).toBe(2);
    expect(next.round).toBeNull();
    expect(next.verified).toBe(99);
    expect(threadEntries(next)).toHaveLength(99);
    expect(next.segments).toEqual(cache.segments);

    const late = read({ gen: 1, rev: 30, stableSeq: 200, lastSeq: 200, entries: [placed()], covers: [1, 1] });
    expect(applyRead(next, late)).toBe(next);
    expect(startRound(next, { gen: 1, rev: 30, stableSeq: 200, lastSeq: 200 })).toBe(next);

    // A page of the new generation with a lower rev than the old one stored still lands.
    const landed = applyRead(next, read({ gen: 2, rev: 5, stableSeq: 99, lastSeq: 99, entries: [placed()], covers: [1, 1] }));
    expect(threadEntries(landed)[0]!.placement.inBatch).toBe(1);
  });
});

describe('段、空隙和预算', () => {
  it('历史段之间的空隙不读也不算验证；只有历史段时有新内容就提示', () => {
    let cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
    cache = applyRead(cache, read({ gen: 1, rev: 3, stableSeq: 0, lastSeq: 60, entries: fillers(50, 60), covers: [50, 60], tail: true }));
    cache = applyRead(cache, read({ gen: 1, rev: 3, stableSeq: 0, lastSeq: 60, entries: fillers(10, 20), covers: [10, 20] }));
    expect(cache.segments).toEqual([
      { from: 10, to: 20, tail: false },
      { from: 50, to: 60, tail: true },
    ]);
    cache = startRound(cache, { gen: 1, rev: 4, stableSeq: 60, lastSeq: 60 });
    expect(nextRead(cache)).toEqual({ after: 9, through: 20 });
    cache = applyRead(cache, read({ gen: 1, rev: 4, stableSeq: 60, lastSeq: 60, entries: fillers(10, 20), covers: [10, 20] }));
    expect(nextRead(cache)).toEqual({ after: 49, through: 60 });
    cache = applyRead(cache, read({ gen: 1, rev: 4, stableSeq: 60, lastSeq: 60, entries: fillers(50, 60), covers: [50, 60], tail: true }));
    expect(cache.verified).toBe(60);
    expect(threadEntries(cache).some((entry) => entry.seq > 20 && entry.seq < 50)).toBe(false);
    expect(hasNewer(cache)).toBe(false);

    // Only history at hand: a newer lastSeq is a hint, not something to read on its own.
    const history = applyRead(
      newGeneration(emptyThreadCache<Shown, BlockRef>()),
      read({ gen: 1, rev: 5, stableSeq: 0, lastSeq: 80, entries: fillers(10, 20), covers: [10, 20] }),
    );
    expect(hasNewer(history)).toBe(true);
    // The latest page read on request joins the end; the history segment and the gap stay.
    const joined = applyRead(history, read({ gen: 1, rev: 6, stableSeq: 0, lastSeq: 80, entries: fillers(71, 80), covers: [71, 80], tail: true }));
    expect(hasNewer(joined)).toBe(false);
    expect(joined.segments).toEqual([
      { from: 10, to: 20, tail: false },
      { from: 71, to: 80, tail: true },
    ]);
  });

  it('空 Thread：末尾在 0 的空段，没有要读的就完成，第一条来了接在末尾', () => {
    let cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
    cache = applyRead(cache, read({ gen: 1, rev: 1, stableSeq: null, lastSeq: null, covers: [1, 0], tail: true }));
    expect(cache.segments).toEqual([{ from: 1, to: 0, tail: true }]);
    cache = startRound(cache, { gen: 1, rev: 1, stableSeq: null, lastSeq: null });
    expect(cache.round).toBeNull();
    expect(nextRead(cache)).toBeNull();
    cache = startRound(cache, { gen: 1, rev: 2, stableSeq: 0, lastSeq: 1 });
    expect(nextRead(cache)).toEqual({ after: 0, through: 1 });
    cache = applyRead(cache, read({ gen: 1, rev: 2, stableSeq: 0, lastSeq: 1, entries: [queued()], covers: [1, 1], tail: true }));
    expect(cache.segments).toEqual([{ from: 1, to: 1, tail: true }]);
    expect(cache.verified).toBe(0);
  });

  it('预算用完就停，没读的不算验证；下一次接着从剩下的地方读', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 10, stableSeq: 99, lastSeq: 99 }, 50);
    cache = applyRead(cache, read({ gen: 1, rev: 10, stableSeq: 99, lastSeq: 99, entries: [queued(), ...fillers(2, 50)], covers: [1, 50] }));
    expect(nextRead(cache)).toBeNull();
    expect(cache.verified).toBe(0);
    cache = resumeRound(cache);
    expect(nextRead(cache)).toEqual({ after: 50, through: 99 });
    cache = applyRead(cache, read({ gen: 1, rev: 10, stableSeq: 99, lastSeq: 99, entries: fillers(51, 99), covers: [51, 99], tail: true }));
    expect(cache.verified).toBe(99);
  });

  it('预算用完时用户自己翻到的页照样算：读到了就是证据', () => {
    let cache = startRound(loaded(), { gen: 1, rev: 10, stableSeq: 99, lastSeq: 99 }, 50);
    cache = applyRead(cache, read({ gen: 1, rev: 10, stableSeq: 99, lastSeq: 99, entries: [queued(), ...fillers(2, 50)], covers: [1, 50] }));
    expect(nextRead(cache)).toBeNull();
    cache = applyRead(cache, read({ gen: 1, rev: 11, stableSeq: 99, lastSeq: 99, entries: fillers(51, 99), covers: [51, 99], tail: true }));
    expect(cache.verified).toBe(99);
    expect(cache.round).toBeNull();
  });

  it('旧水位的页带进已验证范围里没见过的条目：那一段先重读', () => {
    const latest = read({ gen: 1, rev: 3, stableSeq: 60, lastSeq: 60, entries: fillers(50, 60), covers: [50, 60], tail: true });
    let cache = applyRead(newGeneration(emptyThreadCache<Shown, BlockRef>()), latest);
    cache = startRound(cache, { gen: 1, rev: 3, stableSeq: 60, lastSeq: 60 });
    expect(nextRead(cache)).toEqual({ after: 49, through: 60 });
    cache = applyRead(cache, latest);
    expect(cache.verified).toBe(60);
    cache = applyRead(cache, read({ gen: 1, rev: 3, stableSeq: 40, lastSeq: 60, entries: fillers(5, 9), covers: [5, 9] }));
    cache = startRound(cache, { gen: 1, rev: 4, stableSeq: 60, lastSeq: 60 });
    expect(nextRead(cache)).toEqual({ after: 4, through: 9 });
    cache = applyRead(cache, read({ gen: 1, rev: 4, stableSeq: 60, lastSeq: 60, entries: fillers(5, 9), covers: [5, 9] }));
    expect(cache.verified).toBe(60);
  });
});

describe('复核反例 1：首次进页全貌先到，最新页还没读到不能推进 S', () => {
  it('全貌先到：本轮先要最新页；最新页失败就保留旧 S 和重试；读到后照常结算', () => {
    let cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
    cache = startRound(cache, { gen: 1, rev: 10, stableSeq: 100, lastSeq: 100 });
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ latest: true });
    // The latest page failed: nothing handed in, the same ask stands.
    expect(nextRead(cache)).toEqual({ latest: true });
    cache = applyRead(
      cache,
      read({ gen: 1, rev: 10, stableSeq: 100, lastSeq: 100, entries: fillers(51, 100), covers: [51, 100], tail: true }),
    );
    expect(cache.verified).toBe(100);
    expect(cache.segments).toEqual([{ from: 51, to: 100, tail: true }]);
  });

  it('最新页比全貌旧：它接成末尾段，但不合格，再按游标读一次', () => {
    let cache = startRound(newGeneration(emptyThreadCache<Shown, BlockRef>()), { gen: 1, rev: 10, stableSeq: 100, lastSeq: 100 });
    cache = applyRead(cache, read({ gen: 1, rev: 9, stableSeq: 99, lastSeq: 99, entries: fillers(50, 99), covers: [50, 99], tail: true }));
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 49, through: 100 });
  });

  it('全貌先到、读到的是空 Thread：空尾段，S 照常', () => {
    let cache = startRound(newGeneration(emptyThreadCache<Shown, BlockRef>()), { gen: 1, rev: 1, stableSeq: null, lastSeq: null });
    expect(nextRead(cache)).toEqual({ latest: true });
    cache = applyRead(cache, read({ gen: 1, rev: 1, stableSeq: null, lastSeq: null, covers: [1, 0], tail: true }));
    expect(cache.segments).toEqual([{ from: 1, to: 0, tail: true }]);
    expect(cache.round).toBeNull();
    expect(cache.verified).toBe(0);
  });
});

describe('复核反例 2：开轮时承诺的范围到结算前都在', () => {
  it('并发读到不相邻的新尾页：原尾段 #51–100 仍要补，S 不提前到 100', () => {
    let cache = applyRead(
      newGeneration(emptyThreadCache<Shown, BlockRef>()),
      read({ gen: 1, rev: 9, stableSeq: 0, lastSeq: 50, entries: fillers(1, 50), covers: [1, 50], tail: true }),
    );
    cache = startRound(cache, { gen: 1, rev: 10, stableSeq: 100, lastSeq: 100 });
    cache = applyRead(
      cache,
      read({ gen: 1, rev: 11, stableSeq: 100, lastSeq: 200, entries: fillers(151, 200), covers: [151, 200], tail: true }),
    );
    cache = applyRead(cache, read({ gen: 1, rev: 11, stableSeq: 100, lastSeq: 200, entries: fillers(1, 50), covers: [1, 50] }));
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 50, through: 100 });
    cache = applyRead(cache, read({ gen: 1, rev: 11, stableSeq: 100, lastSeq: 200, entries: fillers(51, 100), covers: [51, 100] }));
    expect(cache.verified).toBe(100);
    // The gap the new tail left stays a gap.
    expect(cache.segments).toEqual([
      { from: 1, to: 100, tail: false },
      { from: 151, to: 200, tail: true },
    ]);
  });

  it('并发翻到的较旧范围加入本轮：读到的页不合格就再读，历史空隙照旧不填', () => {
    let cache = applyRead(
      newGeneration(emptyThreadCache<Shown, BlockRef>()),
      read({ gen: 1, rev: 3, stableSeq: 0, lastSeq: 60, entries: fillers(50, 60), covers: [50, 60], tail: true }),
    );
    cache = startRound(cache, { gen: 1, rev: 4, stableSeq: 60, lastSeq: 60 });
    cache = applyRead(cache, read({ gen: 1, rev: 3, stableSeq: 0, lastSeq: 60, entries: fillers(10, 20), covers: [10, 20] }));
    cache = applyRead(cache, read({ gen: 1, rev: 4, stableSeq: 60, lastSeq: 60, entries: fillers(50, 60), covers: [50, 60], tail: true }));
    expect(cache.verified).toBe(0);
    expect(nextRead(cache)).toEqual({ after: 9, through: 20 });
    cache = applyRead(cache, read({ gen: 1, rev: 4, stableSeq: 60, lastSeq: 60, entries: fillers(10, 20), covers: [10, 20] }));
    expect(cache.verified).toBe(60);
  });
});

describe('复核反例 3：同代晚到的旧全文补正文，归属和块留新的', () => {
  const full = (rev: number, text: string, batch?: number): ThreadRead<Shown, BlockRef> =>
    read({
      gen: 1,
      rev,
      entries: [{ ...(batch ? placed() : queued()), content: { text } } as Shown],
      blocks: batch ? [{ n: batch, state: `r${rev}` }] : [],
      covers: [1, 1],
    });
  const preview = (rev: number, text: string): ThreadRead<Shown, BlockRef> =>
    read({
      gen: 1,
      rev,
      entries: [{ ...placed(), content: { text: text.slice(0, 10) }, truncated: true } as Shown],
      blocks: [{ n: 1, state: `r${rev}` }],
      covers: [1, 1],
    });
  const start = () => newGeneration(emptyThreadCache<Shown, BlockRef>());

  it('rev 11 的截短预览先到、rev 10 的全文后到：#1 在块 1、块是 rev 11 的、正文是全文', () => {
    const cache = applyRead(applyRead(start(), preview(11, WORDS)), full(10, WORDS));
    const first = threadEntries(cache)[0]!;
    expect(first.placement.inBatch).toBe(1);
    expect(textOf(first)).toBe(WORDS);
    expect(first.truncated).toBeUndefined();
    expect(threadBlocks(cache)).toEqual([{ n: 1, state: 'r11' }]);
  });

  it('正文会变的 entry：已读到的新全文不被旧全文覆写；两份旧全文里留较新的那份', () => {
    const newer = applyRead(applyRead(start(), full(12, '第三版', 1)), full(10, '第一版'));
    expect(textOf(threadEntries(newer)[0]!)).toBe('第三版');
    const two = applyRead(applyRead(applyRead(start(), preview(11, WORDS)), full(10, '第二版')), full(9, '第一版'));
    expect(textOf(threadEntries(two)[0]!)).toBe('第二版');
    expect(threadEntries(two)[0]!.placement.inBatch).toBe(1);
  });

  it('上一代的全文照旧整条丢掉', () => {
    const old = full(10, WORDS);
    const cache = applyRead(newGeneration(applyRead(start(), read({ ...preview(3, WORDS), gen: 1 }))), { ...preview(11, WORDS), gen: 2 });
    const after = applyRead(cache, old);
    expect(after).toBe(cache);
    expect(threadEntries(after)[0]!.truncated).toBe(true);
  });
});

describe('property：固定种子随机切页、乱序合入', () => {
  it('每个 seq、每个块只留 rev 最高的那一份，和合入的先后无关', () => {
    const next = rng(20261204);
    for (let run = 0; run < 200; run += 1) {
      const size = 1 + Math.floor(next() * 40);
      const pages = Array.from({ length: 2 + Math.floor(next() * 6) }, () => {
        const from = 1 + Math.floor(next() * size);
        const to = from + Math.floor(next() * (size - from + 1));
        const rev = 1 + Math.floor(next() * 20);
        return read({
          gen: 1,
          rev,
          stableSeq: 0,
          lastSeq: size,
          entries: Array.from({ length: to - from + 1 }, (_, index) => version(from + index, rev)),
          blocks: [{ n: 1 + (from % 3), state: `r${rev}` }],
          covers: [from, to],
        });
      });
      let cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
      for (const page of shuffle(pages, next)) cache = applyRead(cache, page);
      const best = new Map<number, number>();
      const bestBlock = new Map<number, number>();
      for (const page of pages) {
        for (const entry of page.entries) best.set(entry.seq, Math.max(best.get(entry.seq) ?? 0, page.rev));
        for (const block of page.blocks) bestBlock.set(block.n, Math.max(bestBlock.get(block.n) ?? 0, page.rev));
      }
      expect(threadEntries(cache).map((entry) => [entry.seq, textOf(entry)])).toEqual(
        [...best].sort(([a], [b]) => a - b).map(([seq, rev]) => [seq, `${seq}@${rev}`]),
      );
      expect(threadBlocks(cache)).toEqual([...bestBlock].sort(([a], [b]) => a - b).map(([n, rev]) => ({ n, state: `r${rev}` })));
    }
  });

  it('水位只在本轮要读的范围全被合格的页盖住时推到 T，从不越过 T；没读的不冒充已验证，预算只管还去读什么', () => {
    const next = rng(4122026);
    for (let run = 0; run < 300; run += 1) {
      const last = 1 + Math.floor(next() * 60);
      const target = Math.floor(next() * (last + 1));
      const R = 10;
      let cache = newGeneration(emptyThreadCache<Shown, BlockRef>());
      cache = applyRead(cache, read({ gen: 1, rev: 1, stableSeq: 0, lastSeq: last, entries: fillers(1, last), covers: [1, last], tail: true }));
      const budget = next() < 0.3 ? 1 + Math.floor(next() * last) : 1000;
      cache = startRound(cache, { gen: 1, rev: R, stableSeq: target, lastSeq: last }, budget);
      const pages = Array.from({ length: Math.floor(next() * 6) }, () => {
        const from = 1 + Math.floor(next() * last);
        const to = from + Math.floor(next() * (last - from + 1));
        const rev = R - 1 + Math.floor(next() * 3);
        const stableSeq = Math.max(0, target - 1 + Math.floor(next() * 3));
        return read({ gen: 1, rev, stableSeq, lastSeq: last, entries: fillers(from, to), covers: [from, to], tail: to === last });
      });
      const covered = new Set<number>();
      let spent = 0;
      let done = false;
      for (const page of pages) {
        cache = applyRead(cache, page);
        // What the cache may count: a qualifying page while the round is open, inside the budget or not.
        if (!done && page.rev >= R && (page.stableSeq ?? 0) >= target) {
          for (let seq = page.covers[0]; seq <= page.covers[1]; seq += 1) covered.add(seq);
          spent += page.entries.length;
          if (covered.size === last) done = true;
        }
      }
      expect(cache.verified).toBe(done ? target : 0);
      expect(cache.verified).toBeLessThanOrEqual(target);
      expect(nextRead(cache) === null).toBe(done || spent >= budget);
    }
  });
});

function version(seq: number, rev: number): Shown {
  return userSays(seq, AT, `${seq}@${rev}`);
}

function textOf(entry: Shown): string {
  return entry.kind === 'user.message' ? entry.content.text : '';
}

function shuffle<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(next() * (index + 1));
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('只留在读的和最新的', () => {
  const add = (cache: Cache, from: number, to: number, last = to) =>
    applyRead(
      cache,
      read({
        gen: 0,
        rev: last,
        lastSeq: last,
        stableSeq: last,
        entries: fillers(from, to),
        covers: [from, to],
        tail: to === last,
      }),
    );
  const initial = (last: number) => add(emptyThreadCache<Shown, BlockRef>(), 1, last);
  const view = { from: 40, to: 60, atEnd: false, leftAt: 120 };

  it('末尾超过 200 才收，保住可见范围、排队消息和单条回执', () => {
    const short = initial(200);
    expect(keepAround(short, undefined, { open: true })).toBe(short);
    const cache = applyEntry(initial(201), { gen: 0, rev: 202, entry: filler(202), blocks: [] });
    expect(keepAround(cache, undefined, { open: true }).entries.size).toBe(51);
    expect(keepAround(cache, { ...view, atEnd: true }, { open: true }).segments[0]?.from).toBe(15);
    expect(keepAround(cache, undefined, { open: false, queued: [10] }).segments[0]?.from).toBe(10);
  });

  it('历史不单独回收，缺口两边可以再读，离开才放掉翻出来的', () => {
    const history = add(emptyThreadCache<Shown, BlockRef>(), 1, 120, 400);
    expect(keepAround(history, view, { open: false })).toBe(history);
    const cache = keepAround(initial(400), view, { open: true });
    expect(cache.segments).toEqual([
      { from: 1, to: 120, tail: false },
      { from: 351, to: 400, tail: true },
    ]);
    expect(keepAround(cache, view, { open: true })).toBe(cache);
    expect(keepAround(cache, view, { open: false }).segments[0]).toEqual({ from: 15, to: 110, tail: false });
    expect(letGoOfTail(cache, view, true).segments).toEqual([{ from: 1, to: 120, tail: false }]);
    const both = add(add(cache, 121, 170, 400), 301, 350, 400);
    expect(keepAround(both, { ...view, to: 165 }, { open: true }).entries.size).toBe(270);
    expect(add(both, 171, 300).segments).toHaveLength(1);
  });

  it('跨着缺口时两边都留，按下半屏算阈值，离开或补最新页也保住整个画面', () => {
    const split = keepAround(initial(400), view, { open: true });
    const across = { from: 110, to: 360, leftAt: 120, atEnd: false };
    const before = add(split, 401, 610);
    expect(keepAround(before, across, { open: true })).toBe(before);
    const more = add(before, 611, 700);
    const visible = [
      { from: 1, to: 120, tail: false },
      { from: 351, to: 410, tail: false },
    ];
    const left = [{ from: 85, to: 120, tail: false }, visible[1]!];
    const tail = { from: 651, to: 700, tail: true };
    expect(keepAround(more, across, { open: true }).segments).toEqual([...visible, tail]);
    expect(keepAround(more, across, { open: false }).segments).toEqual([...left, tail]);
    expect(letGoOfTail(more, across, true).segments).toEqual(visible);
    expect(letGoOfTail(more, across, false).segments).toEqual(left);
  });

  it('读到缺口下面，真正回收时才释放上一段，排队的单独留下', () => {
    const split = keepAround(initial(400), view, { open: true });
    const lower = { from: 365, to: 375, leftAt: 120, atEnd: false };
    expect(keepAround(split, lower, { open: true })).toBe(split);
    const more = add(split, 401, 700);
    const expected = [
      { from: 351, to: 425, tail: false },
      { from: 651, to: 700, tail: true },
    ];
    expect(keepAround(more, lower, { open: true }).segments).toEqual(expected);
    const pending = { from: 25, to: 40, tail: false };
    expect(keepAround(more, lower, { open: true, queued: [40, 25] }).segments).toEqual([pending, ...expected]);
    expect(letGoOfTail(more, lower, true, [40, 25]).segments).toEqual([pending, expected[0]]);
  });

  it('正在核对时只免掉被放掉的范围，余下的仍要读', () => {
    const round = startRound(initial(300), { gen: 0, rev: 301, stableSeq: 300, lastSeq: 300 });
    const trimmed = keepAround(round, undefined, { open: false });
    expect(nextRead(trimmed)).toEqual({ after: 250, through: 300 });
    expect(trimmed.verified).toBe(0);
    expect(add(trimmed, 251, 300, 301).verified).toBe(300);
  });

  it('固定种子，交替读和收都保住画面、以前读过的、排队的；补齐后和不收的一致', () => {
    let seed = 314159;
    const pick = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    let full = initial(60);
    let cut = full;
    let last = 60;
    let across = 0;
    for (let i = 0; i < 60; i++) {
      const index = pick(cut.segments.length);
      const first = cut.segments[index]!;
      const bottom = cut.segments[index + pick(Math.min(2, cut.segments.length - index))]!;
      if (bottom !== first) across++;
      const from = first.from + pick(first.to - first.from + 1);
      const to = Math.min(bottom.to, Math.max(from, bottom.from) + pick(15));
      const leftAt = first.to;
      const queued = pick(3) ? [] : [cut.segments[0]!.from];
      const end = last + 1 + pick(25);
      full = add(full, last + 1, end);
      cut = add(cut, last + 1, end);
      last = end;
      const open = !!pick(2);
      const before = cut;
      cut = keepAround(
        before,
        { from, to, leftAt, atEnd: false },
        { open, queued, over: 12, latest: 6, above: 2, below: 4 },
      );
      const ordinary = cut.segments.filter(
        (s) => !queued.some((n) => s.from <= n && n <= s.to) || s.tail || (s.to >= from && s.from <= to),
      );
      expect(ordinary.length).toBeLessThanOrEqual(bottom === first ? 2 : 3);
      expect(
        [...before.entries.keys()].every(
          (n) =>
            !((open && n >= first.from && n <= leftAt) || (n >= from && n <= to) || queued.includes(n)) ||
            cut.entries.has(n),
        ),
      ).toBe(true);
      const marks = { gen: 0, rev: last, lastSeq: last, stableSeq: last };
      const checked = cut.verified;
      cut = startRound(cut, marks);
      for (const segment of cut.segments) cut = add(cut, segment.from, segment.to, last);
      expect(cut.verified).toBeGreaterThanOrEqual(checked);
      expect(
        [...cut.entries].every(
          ([seq, entry]) => JSON.stringify(entry.value) === JSON.stringify(full.entries.get(seq)?.value),
        ),
      ).toBe(true);
      if (pick(3) === 0) cut = add(cut, 1, last);
    }
    expect(across).toBeGreaterThan(0);
  });
});
