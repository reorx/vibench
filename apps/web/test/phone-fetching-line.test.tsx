import { composeStory } from '@storybook/react-vite';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor } from 'storybook/test';
import phone, { Lists as lists } from '@/features/sidebar/PhoneShell.stories.tsx';
import type { ConnectionControl, ConnectionState } from '@/lib/tunnel/connection.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { phoneParts } from '@/storybook/phone-parts.ts';
import { api, hosted, presence, queryClient, server, stream } from '@/storybook/runtime.ts';

// Back on a phone after a while away (kb/plans/2026-12-30-phone-loading-line/index.md): the grey line while the list is
// the one of before, the connection's own line instead of it, and nothing on the page moves. The page's clock is the
// test's; the line's own wait is the CSS's, and is read from its transition.

const Phone = composeStory({ ...lists, play: undefined }, phone);
const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await frames();
};

const grey = () => document.querySelector<HTMLElement>('.fetching-line')!;
const yellow = () => document.querySelector('[data-slot="connection-line"]');
const said = () => document.querySelector('[data-slot="connection-toast"]')?.textContent ?? '';
const shows = () => grey().getAttribute('role') === 'progressbar';
const opacity = () => Number(getComputedStyle(grey()).opacity);
/** The line's fade: how long it waits, and then as if it were over. */
const faded = () => {
  const [fade] = grey().getAnimations();
  const delay = fade?.effect?.getTiming().delay;
  fade?.finish();
  return delay;
};
const firstRow = () => document.querySelector('.ph-list :is(.sb-r, .sb-td)')!.getBoundingClientRect().top;

/** The hosted page's connection, set by hand. */
function connection() {
  const listeners = new Set<() => void>();
  let state = { status: 'connected', path: 'relay', hostName: 'Atlas', since: Date.now(), unknown: 0, stopped: false };
  hosted.connection = {
    get state() {
      return state as unknown as ConnectionState;
    },
    watch: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    offer: () => {},
  } as unknown as ConnectionControl;
  return (changes: Partial<ConnectionState>) => {
    state = { ...state, ...changes } as typeof state;
    for (const listener of listeners) listener();
  };
}

/** From here each read of the two lists waits until it is let through. */
function holdReads() {
  const waiting: (() => void)[] = [];
  const hold = <T,>(real: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => waiting.push(() => void real().then(resolve, reject)));
  const { listDeckCoordinators, getDeckAttention } = api;
  vi.spyOn(api, 'listDeckCoordinators').mockImplementation((...args) => hold(() => listDeckCoordinators(...args)));
  vi.spyOn(api, 'getDeckAttention').mockImplementation((...args) => hold(() => getDeckAttention(...args)));
  return () => {
    for (const answer of waiting.splice(0)) answer();
  };
}

const reread = () => void queryClient.invalidateQueries({ queryKey: queryKeys.deck.all });

async function open() {
  await page.viewport(390, 844);
  await Phone.run();
  await phoneParts().row('Issue 全文搜索');
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0), LONG);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  hosted.connection = undefined;
});

test('切回来：先灰线，满 2 秒换成黄线，连上后又是灰线，读到就没有；第一行一直不动', async () => {
  const set = connection();
  await open();
  const top = firstRow();
  const arrive = holdReads();

  // In the background the lists are read all the time: nothing to see.
  reread();
  await pass(0);
  expect(queryClient.isFetching()).toBeGreaterThan(0);
  expect(shows()).toBe(false);
  arrive();
  await pass(50);

  await pass(11_000);
  set({ status: 'reconnecting', since: Date.now(), downSince: Date.now() });
  presence.cameBack();
  reread();
  await pass(0);
  expect(shows()).toBe(true);
  expect(grey().ariaLabel).toBe('正在获取最新的列表');
  expect(faded()).toBe(400);
  expect(opacity()).toBe(1);
  expect(grey().getBoundingClientRect()).toMatchObject({ top: 0, height: 2, width: 390 });
  expect(yellow()).toBeNull();
  expect(firstRow()).toBe(top);

  await pass(2000);
  expect(yellow()!.getBoundingClientRect()).toMatchObject({ top: 0, height: 2, width: 390 });
  expect(said()).toContain('正在重新连接…');
  // At once, not fading under the other.
  expect(grey().getAnimations()).toEqual([]);
  expect(opacity()).toBe(0);
  expect(firstRow()).toBe(top);

  set({ status: 'connected', downSince: undefined } as Partial<ConnectionState>);
  await pass(0);
  expect(yellow()).toBeNull();
  expect(said()).toBe('已重新连接');
  expect(shows()).toBe(true);
  expect(faded()).toBe(400);
  expect(firstRow()).toBe(top);

  arrive();
  await pass(50);
  expect(shows()).toBe(false);
  expect(faded()).toBe(0);
  expect(opacity()).toBe(0);
  expect(firstRow()).toBe(top);

  // Read again later, with nobody having been away.
  reread();
  await pass(0);
  expect(shows()).toBe(false);
});

test('推送通道连上后重新读，灰线不断；待处理也有；没读到就停下', async () => {
  await open();
  const arrive = holdReads();
  await pass(11_000);
  presence.cameBack();
  reread();
  await pass(0);
  expect(shows()).toBe(true);
  faded();

  // The channel opens again: what is on its way is dropped and asked for anew (DeckSync.ready).
  const changes: (string | null)[] = [];
  const watch = new MutationObserver(() => changes.push(grey().getAttribute('role')));
  watch.observe(grey(), { attributes: true });
  const asked = vi.mocked(api.listDeckCoordinators).mock.calls.length;
  stream.reconnect();
  await pass(100);
  expect(vi.mocked(api.listDeckCoordinators).mock.calls.length).toBeGreaterThan(asked);
  expect(changes).toEqual([]);
  expect(opacity()).toBe(1);
  watch.disconnect();

  // Not looked for with waits: the clock is the test's.
  document.querySelector<HTMLElement>('#ph-tab-waits')!.click();
  await frames();
  expect(document.querySelector('.ph-list .sb-td')).not.toBeNull();
  expect(shows()).toBe(true);

  const down = { fail: { status: 503, code: 'unavailable', message: '出错了' } };
  Object.assign(server.world.answers, { listDeckCoordinators: down, getDeckAttention: down });
  arrive();
  await pass(50);
  expect(queryClient.getQueryState(queryKeys.deck.attention(null))?.status).toBe('error');
  expect(shows()).toBe(false);
  expect(document.querySelector('.ph-list .sb-td')).not.toBeNull();
});
