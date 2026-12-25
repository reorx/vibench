import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ApiError, OutcomeUnknownError } from '../src/lib/api/client.ts';
import type { Appearance, AppearanceSettings, SaveAppearanceInput } from '../src/lib/api/types.ts';
import { appearanceSaveOptions } from '../src/lib/appearance-save.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import { DEFAULT_APPEARANCE } from '../src/lib/signal-scheme.ts';
import { ServerSync } from '../src/lib/sync.ts';

// The account's appearance in the cache (kb/plans/2026-11-10-theme-settings/appearance-settings.md 决策 6、7):
// pushed whole after every save, from this device or another; saved whole on every change, shown at
// once, the saves leaving one after another in the order made, the last one's answer what stays. A
// save that fails goes back to what the server last said and reads it again.

const teal: AppearanceSettings = { preset: 'signal', colors: { work: 'teal' }, reasons: {} };
const pink: AppearanceSettings = { preset: 'signal', colors: { work: 'teal', ask: 'pink' }, reasons: {} };
const saved = (settings: AppearanceSettings | null, at = '2026-11-11T02:00:00.000Z'): Appearance =>
  settings ? { settings, customized: true, updatedAt: at } : { settings: DEFAULT_APPEARANCE, customized: false, updatedAt: null };
const START = saved(null);

/** A server whose answers the check releases one by one, in the order the saves reached it. */
function server() {
  const reached: Array<{ input: SaveAppearanceInput; answer(appearance: Appearance): void; fail(error: Error): void }> = [];
  const save = (input: SaveAppearanceInput) =>
    new Promise<Appearance>((answer, fail) => reached.push({ input, answer, fail }));
  return { reached, save };
}

async function setup(start: Appearance | undefined = START) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const sync = new ServerSync(queryClient, { listItems: async () => ({ items: [], hasMore: false, turnsBefore: 0 }) });
  const at = server();
  const reads: Appearance[] = [];
  let nextRead: Appearance | undefined = start;
  // The page's query, as app/queries.ts useAppearance has it: what a read says goes through the sync.
  const query = new QueryObserver(queryClient, {
    queryKey: queryKeys.appearance,
    queryFn: async () => {
      reads.push(nextRead!);
      return sync.appearance.heard(nextRead!);
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
  const unsubscribe = query.subscribe(() => {});
  if (start) await expect.poll(() => query.getCurrentResult().data).toEqual(start);
  const shown = () => queryClient.getQueryData<Appearance>(queryKeys.appearance);
  /** One click on the page: a mutation of its own, as each useSaveAppearance().mutate is. */
  const click = (settings: AppearanceSettings | null) => {
    const observer = new MutationObserver(queryClient, appearanceSaveOptions(at.save, sync.appearance));
    return observer.mutate(settings).catch(() => undefined);
  };
  const serverWillSay = (appearance: Appearance) => {
    nextRead = appearance;
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { queryClient, sync, at, reads, shown, click, serverWillSay, tick, unsubscribe };
}

describe('外观的推送', () => {
  it('appearance.updated 写进缓存，不管是哪台设备存的；后到的为准，不比 updatedAt', async () => {
    const { sync, shown } = await setup();
    sync.applyPush({ type: 'appearance.updated', appearance: saved(teal, '2026-11-11T03:00:00.000Z') });
    expect(shown()).toEqual(saved(teal, '2026-11-11T03:00:00.000Z'));
    // Back to the default on another device: no updatedAt, and it still wins.
    sync.applyPush({ type: 'appearance.updated', appearance: saved(null) });
    expect(shown()).toEqual(START);
  });

  it('缺了 settings 的推送不用', async () => {
    const { sync, shown } = await setup();
    for (const appearance of [null, {}, { settings: null }, { settings: 'teal' }])
      sync.applyPush({ type: 'appearance.updated', appearance } as never);
    expect(shown()).toEqual(START);
  });
});

describe('保存外观', () => {
  it('点了马上显示新的，PUT 发完整的设置；回答到了以回答为准', async () => {
    const { at, shown, click, tick } = await setup();
    const done = click(teal);
    await tick();
    expect(shown()).toEqual({ settings: teal, customized: true, updatedAt: null });
    expect(at.reached.map(({ input }) => input)).toEqual([{ settings: teal }]);
    at.reached[0]!.answer(saved(teal));
    await done;
    expect(shown()).toEqual(saved(teal));
  });

  it('恢复默认发的是 null，马上显示信号楼', async () => {
    const { at, shown, click, sync, tick } = await setup();
    sync.applyPush({ type: 'appearance.updated', appearance: saved(teal) });
    const done = click(null);
    await tick();
    expect(shown()).toEqual(START);
    expect(at.reached.map(({ input }) => input)).toEqual([{ settings: null }]);
    at.reached[0]!.answer(START);
    await done;
    expect(shown()).toEqual(START);
  });

  it('连点两次：第二次等第一次回来才发；中间第一次的回答和推送不显示，最后是第二次的', async () => {
    const { at, shown, click, sync, tick } = await setup();
    const first = click(teal);
    const second = click(pink);
    await tick();
    // Both shown at once, the last on top; only the first has left.
    expect(shown()?.settings).toEqual(pink);
    expect(at.reached).toHaveLength(1);

    // The first's push and answer arrive: the page keeps showing the second.
    sync.applyPush({ type: 'appearance.updated', appearance: saved(teal, '2026-11-11T02:00:01.000Z') });
    expect(shown()?.settings).toEqual(pink);
    at.reached[0]!.answer(saved(teal, '2026-11-11T02:00:01.000Z'));
    await first;
    expect(shown()?.settings).toEqual(pink);

    // Then the second leaves, and its answer is what stays.
    await expect.poll(() => at.reached.length).toBe(2);
    expect(at.reached[1]!.input).toEqual({ settings: pink });
    at.reached[1]!.answer(saved(pink, '2026-11-11T02:00:02.000Z'));
    await second;
    expect(shown()).toEqual(saved(pink, '2026-11-11T02:00:02.000Z'));
  });

  it('保存失败：改回服务器上一次说的样子，再读一次，以读到的为准', async () => {
    const { at, shown, click, reads, serverWillSay, tick } = await setup();
    const done = click(teal);
    await tick();
    expect(shown()?.settings).toEqual(teal);
    serverWillSay(START);
    at.reached[0]!.fail(new ApiError(500, 'internal', '连不上主机'));
    await done;
    expect(shown()).toEqual(START);
    await expect.poll(() => reads.length).toBe(2);
    expect(shown()).toEqual(START);
  });

  it('连点两次、第一次失败：改回第一次之前的样子（不是第一次自己显示的），第二次回来后以它的回答为准', async () => {
    const { at, shown, click, sync, serverWillSay, tick } = await setup();
    // What the server said before: teal, saved on another device.
    sync.applyPush({ type: 'appearance.updated', appearance: saved(teal) });
    serverWillSay(saved(teal));
    const first = click({ ...teal, colors: { work: 'indigo' } });
    const second = click(pink);
    await tick();
    at.reached[0]!.fail(new ApiError(400, 'invalid_request', 'bad'));
    await first;
    expect(shown()).toEqual(saved(teal));
    await expect.poll(() => at.reached.length).toBe(2);
    at.reached[1]!.answer(saved(pink, '2026-11-11T02:00:03.000Z'));
    await second;
    expect(shown()).toEqual(saved(pink, '2026-11-11T02:00:03.000Z'));
  });

  it('保存期间读到、推来的是服务器的最新样子：失败时改回的是它', async () => {
    const { at, shown, click, sync, serverWillSay, tick } = await setup();
    const done = click(pink);
    await tick();
    // Another device saved teal meanwhile.
    serverWillSay(saved(teal));
    sync.applyPush({ type: 'appearance.updated', appearance: saved(teal) });
    expect(shown()?.settings).toEqual(pink);
    at.reached[0]!.fail(new ApiError(500, 'internal', 'boom'));
    await done;
    expect(shown()).toEqual(saved(teal));
  });

  it('不确定有没有保存上（托管页面的连接断了）：不改回去，读一次，以读到的为准', async () => {
    const { at, shown, click, reads, serverWillSay, tick } = await setup();
    const done = click(teal);
    await tick();
    serverWillSay(saved(teal));
    at.reached[0]!.fail(new OutcomeUnknownError());
    await done;
    expect(shown()?.settings).toEqual(teal);
    await expect.poll(() => reads.length).toBe(2);
    await expect.poll(() => shown()).toEqual(saved(teal));
  });

  it('保存期间重新读取（重连）：页面仍显示正在存的，读到的留着失败时改回', async () => {
    const { at, shown, click, queryClient, reads, serverWillSay, tick } = await setup();
    const done = click(teal);
    await tick();
    serverWillSay(saved(pink));
    await queryClient.invalidateQueries({ queryKey: queryKeys.appearance });
    expect(reads).toHaveLength(2);
    expect(shown()?.settings).toEqual(teal);
    serverWillSay(saved(pink));
    at.reached[0]!.fail(new ApiError(500, 'internal', 'boom'));
    await done;
    expect(shown()).toEqual(saved(pink));
  });

  it('dispose 之后才到的回答不写进缓存（故事之间换了 Server）', async () => {
    const { at, shown, click, sync, tick } = await setup();
    const done = click(teal);
    await tick();
    sync.dispose();
    sync.applyPush({ type: 'appearance.updated', appearance: saved(pink) });
    at.reached[0]!.answer(saved(teal));
    await done;
    expect(shown()).toEqual(saved(pink));
  });
});
