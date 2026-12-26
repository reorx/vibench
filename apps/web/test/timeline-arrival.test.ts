import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ItemsQuery } from '../src/lib/api/client.ts';
import type { Item, ItemPage } from '../src/lib/api/types.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { ServerSync } from '../src/lib/sync.ts';
import type { Timeline } from '../src/lib/timeline.ts';
import { assistantText } from './support/items.ts';

// The first page, the subscription taking effect, pushes and older pages reach the page in any order:
// the timeline ends up as one complete read at the end would have it. The server is played by hand:
// it answers a read with what it held when the read reached it, however late the answer arrives, and
// it pushes only while the session is subscribed, in order.

const SESSION = 'ses_1';
const SEEDS = 100;
/** Seeds in one test. It is all computing, some 2 ms a seed: ten times as many in one test took over 5 seconds on a busy machine. */
const EACH = 50;
/** Items in the first page: a catch-up always asks for more. */
const FIRST = 3;
const KEY = queryKeys.timeline(SESSION);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

interface Read {
  query: ItemsQuery;
  resolve: (page: ItemPage) => void;
  /** What the server answered, on its way back. */
  page?: ItemPage;
}

function play(seed: number) {
  let state = seed;
  const below = (n: number) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  let clock = 0;
  const stamp = () => new Date(Date.UTC(2026, 0, 1) + ++clock * 1000).toISOString();
  const write = (id: number): Item => ({ ...assistantText(id, `${id} 第 ${clock} 次`), updatedAt: stamp() });

  const items: Item[] = Array.from({ length: below(24) }, (_, index) => write(index + 1));
  const reads: Read[] = [];
  const asked: ItemsQuery[] = [];
  /** What the open channel still has to deliver: pushes, and the words that it carries the session now. */
  let channel: (() => void)[] = [];
  let subscribed = false;

  const pageAt = ({ limit = 4, before }: ItemsQuery): ItemPage => {
    const earlier = items.filter((item) => before === undefined || item.id < before);
    const page = earlier.slice(-limit);
    // Every item counts as a turn: what comes before a page is told from its first id.
    return { items: page, hasMore: earlier.length > limit, turnsBefore: page[0] ? page[0].id - 1 : 0 };
  };
  const queryClient = new QueryClient();
  const sync = new ServerSync(queryClient, {
    listItems: (_, query = {}) => {
      asked.push(query);
      return new Promise<ItemPage>((resolve) => reads.push({ query, resolve }));
    },
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const held = () => queryClient.getQueryData<Timeline>(KEY);

  const change = (item: Item) => {
    items[item.id - 1] = item;
    if (subscribed) channel.push(() => sync.applyPush({ type: 'session.item.updated', sessionId: SESSION, item }));
  };
  const moves: (() => void)[] = [
    () => change(write(items.length + 1)),
    () => void (items.length > 0 && change(write(1 + below(items.length)))),
    // The server reaches a read; its answer arrives.
    () => {
      const read = reads.filter((each) => !each.page)[0];
      if (read) read.page = pageAt(read.query);
    },
    () => {
      const answered = reads.filter((each) => each.page);
      const read = answered[below(answered.length)];
      if (!read) return;
      reads.splice(reads.indexOf(read), 1);
      read.resolve(read.page!);
    },
    () => channel.shift()?.(),
    () => void sync.loadOlder(SESSION, undefined, 1 + below(5)),
    // The subscription takes effect on the open connection, or with a new one.
    () => {
      if (subscribed) return;
      subscribed = true;
      const fresh = below(2) === 0;
      channel.push(() => void (fresh ? sync.afterReady([SESSION]) : sync.afterSubscribed([SESSION])));
    },
    // The connection drops, with what it still had to deliver.
    () => {
      if (below(2) > 0) return;
      subscribed = false;
      channel = [];
    },
  ];

  const first = () =>
    queryClient.fetchQuery({ queryKey: KEY, queryFn: () => sync.loadTimeline(SESSION, undefined, FIRST) });
  const arrive = async () => {
    while (reads.length > 0 || channel.length > 0) {
      channel.shift()?.();
      // The last answers come in any order too: an older page after the catch-ups, say.
      const [read] = reads.splice(below(reads.length), 1);
      read?.resolve(read.page ?? pageAt(read.query));
      await settle();
    }
  };
  return { below, moves, settle, first, arrive, held, items, asked, sync, subscribe: moves[6]! };
}

const firsts = Array.from({ length: SEEDS / EACH }, (_, index) => index * EACH + 1);
it.each(firsts)('property（固定种子，从 %i 起）：第一页、订阅生效、推送和更早的页以任意顺序到达，最后等于一次完整读取', async (first) => {
  for (let seed = first; seed < first + EACH; seed += 1) {
    const game = play(seed);
    void game.first();
    for (let step = 0; step < 60; step += 1) {
      game.moves[game.below(game.moves.length)]!();
      await game.settle();
    }
    game.subscribe();
    await game.arrive();

    expect(game.asked.filter(({ limit, before }) => limit === FIRST && before === undefined)).toHaveLength(1);
    const timeline = game.held()!;
    const from = timeline.items[0]?.id ?? 1;
    expect(timeline, `seed ${seed}`).toEqual({
      items: game.items.slice(from - 1),
      hasOlder: from > 1,
      turnsBefore: from - 1,
    });
    // Back to the first item, what was pushed for items not loaded yet is there as well.
    while (game.held()!.hasOlder) {
      void game.sync.loadOlder(SESSION);
      await game.settle();
      await game.arrive();
    }
    expect(game.held()!.items, `seed ${seed}`).toEqual(game.items);
    game.sync.dispose();
  }
});
