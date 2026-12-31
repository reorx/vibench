import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { RECENT_KEY, type Visit } from '@/lib/recent-coordinators.ts';
import { prefetchCoordinator, warmRecent } from '@/app/coordinator-prefetch.ts';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { dock, openVersions, queryClient, recorder, server, stream, sync } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { waitsWorld } from '@/storybook/scenes/deck.ts';
import '@/index.css';

// A Coordinator is read before it is opened (kb/plans/2026-12-22-ui-speed.md「乙 · 回来就在」): from the rows of the
// app's own pages, by the events a browser sends, with the clock in the test's hands.

const LONG = { timeout: 10_000 };
const READS = ['getCoordinator', 'getCoordinatorThread'] as const;
const MARKS = ['markCoordinatorRead', 'markCoordinatorActive'] as const;

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter> | undefined;

// The real mouse stays where an earlier file left it, and the browser says it is over whatever is drawn there: a row
// it rests on would be read as well. Only the pointer events this file sends count.
const POINTER = ['pointerover', 'pointerout', 'pointermove'] as const;
const onlyOurs = (event: Event) => {
  if (event.isTrusted) event.stopImmediatePropagation();
};

// Storybook clears this key before every story in its own tab, on the same origin.
let visits: Visit[];
beforeEach(() => {
  for (const type of POINTER) window.addEventListener(type, onlyOurs, true);
  visits = [];
  const get = Storage.prototype.getItem;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    return this === window.localStorage && key === RECENT_KEY ? JSON.stringify(visits) : get.call(this, key);
  });
  stream.stop();
  sync.dispose();
  queryClient.clear();
  server.reset(coordinatorWorld());
  dock.reset();
  openVersions();
});
afterEach(() => {
  for (const type of POINTER) window.removeEventListener(type, onlyOurs, true);
  vi.restoreAllMocks();
  vi.useRealTimers();
  root?.unmount();
  router?.dispose();
  stream.stop();
  sync.dispose();
  dock.reset();
  queryClient.clear();
  localStorage.removeItem(SIDEBAR_KEY);
  document.body.replaceChildren();
});

/** The page with its rows read; from then on the clock is the test's and every read is counted. */
async function opened(url: string, width: number, rows: string, name: RegExp) {
  await page.viewport(width, 844);
  router = createMemoryRouter(routes, { initialEntries: [url] });
  const drawn = vi.spyOn(recorder, 'contentDrawn');
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider initial="light">
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  const row = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>(rows)].find((each) => name.test(each.textContent!));
    return found ?? expect.fail('no row yet');
  }, LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  await waitFor(() => expect(drawn).toHaveBeenCalled(), LONG);
  // The connection has the lists read once more: a read still on its way answers on the browser's clock, which
  // the test's own does not move.
  const list = sync.deck.read.coordinators(null).queryKey;
  await waitFor(
    () => expect(queryClient.getQueryState(list)).toMatchObject({ fetchStatus: 'idle', isInvalidated: false }),
    LONG,
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const calls = Object.fromEntries(
    [...READS, ...MARKS].map((call) => [call, vi.spyOn(server.api, call)]),
  ) as unknown as Record<(typeof READS)[number] | (typeof MARKS)[number], ReturnType<typeof vi.fn>>;
  return { row, calls, asked: () => calls.getCoordinator.mock.calls.map(([id]) => id) };
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function pointer(target: Element, type: string, pointerType: 'mouse' | 'touch') {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType, isPrimary: true }));
}
const enter = (target: Element) => pointer(target, 'pointerover', 'mouse');
const leave = (target: Element) => pointer(target, 'pointerout', 'mouse');
/** As a browser says a finger came down: over the row first, then pressed. */
function press(target: Element) {
  pointer(target, 'pointerover', 'touch');
  pointer(target, 'pointerdown', 'touch');
}

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const GOING = /Issue 全文搜索/;

it('鼠标停留 100 毫秒才读，只读一次；不改已读位置，不报告正在看', async () => {
  const { row, calls, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  enter(row);
  await pass(99);
  expect(asked()).toEqual([]);
  await pass(1);
  expect(asked()).toEqual(['c-search']);

  await pass(1000);
  expect(sync.coordinators.detail('c-search')).toBeDefined();
  expect(calls.getCoordinatorThread).toHaveBeenCalledTimes(1);
  // Read already: resting on it again asks for nothing.
  leave(row);
  enter(row);
  await pass(1000);
  expect(asked()).toEqual(['c-search']);
  for (const mark of MARKS) expect(calls[mark]).not.toHaveBeenCalled();
});

it('路过的行不读，只读停下来的那一行', async () => {
  const { row, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  const other = [...document.querySelectorAll('.sb a.sb-hit')].find((each) => each.textContent!.includes('Dispatcher'))!;
  enter(row);
  await pass(99);
  leave(row);
  await pass(1000);
  expect(asked()).toEqual([]);

  enter(row);
  await pass(60);
  leave(row);
  enter(other);
  await pass(100);
  expect(asked()).toHaveLength(1);
  expect(asked()).not.toContain('c-search');
});

it('键盘焦点停留 100 毫秒才读，用 Tab 走过去的不读', async () => {
  const { row, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  row.focus();
  await pass(99);
  row.blur();
  await pass(1000);
  expect(asked()).toEqual([]);
  row.focus();
  await pass(100);
  expect(asked()).toEqual(['c-search']);
});

it('预读还没回来就点开：同一份详情和 Thread 都只请求一次，页面照常画出来', async () => {
  const { row, calls, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  enter(row);
  await pass(110);
  expect(asked()).toEqual(['c-search']);
  expect(sync.coordinators.detail('c-search')).toBeUndefined();

  row.click();
  // The page before stays until this read is back (app/coordinator-switch.ts), which takes the clock.
  for (let tries = 0; tries < 60 && router!.state.location.pathname !== '/coordinators/c-search'; tries += 1) {
    await frames();
    await pass(10);
  }
  expect(sync.coordinators.detail('c-search')).toBeDefined();
  await frames();
  expect(asked()).toEqual(['c-search']);
  expect(calls.getCoordinatorThread).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
  await within(document.body).findByRole('main', { name: 'Thread' }, LONG);
});

it('停留没到时间就离开了这一页：不再读', async () => {
  const { row, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  enter(row);
  await pass(50);
  await router!.navigate(paths.account());
  for (let tries = 0; tries < 60 && row.isConnected; tries += 1) await frames();
  expect(row.isConnected).toBe(false);
  await pass(1000);
  expect(asked()).toEqual([]);
});

it('连接不可用时不排队等着读', async () => {
  const { row, asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  enter(row);
  await pass(1000);
  onlineManager.setOnline(true);
  await pass(1000);
  expect(asked()).toEqual([]);
});

for (const [where, tab, rows, name, another] of [
  ['Coordinators', 'coordinators', '.ph-list a.sb-hit', GOING, /Dispatcher/],
  ['待处理', 'waits', '.ph-list .sb-td a', /停下了/, /中文分词/],
] as const) {
  it(`手机的「${where}」：按住 100 毫秒或抬起就读，变成滚动就不读`, async () => {
    localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ tab }));
    server.reset(waitsWorld);
    const { row, asked } = await opened(paths.coordinators(), 390, rows, name);
    press(row);
    await pass(99);
    pointer(row, 'pointercancel', 'touch');
    pointer(row, 'pointerout', 'touch');
    await pass(1000);
    expect(asked()).toEqual([]);

    press(row);
    await pass(40);
    pointer(row, 'pointerup', 'touch');
    pointer(row, 'pointerout', 'touch');
    await pass(1);
    expect(asked()).toHaveLength(1);

    // Held on another one: read while the finger is still down.
    press([...document.querySelectorAll(rows)].find((each) => another.test(each.textContent!))!);
    await pass(99);
    expect(asked()).toHaveLength(1);
    await pass(1);
    expect(new Set(asked()).size).toBe(2);
  });
}

it('工作页旁边的侧栏：别的 Coordinator 停留就读，正打开的不读', async () => {
  const { asked } = await opened(paths.coordinator('c-search'), 1440, '.sb a.sb-hit', /Dispatcher/);
  const rows = [...document.querySelectorAll<HTMLElement>('.sb a.sb-hit')];
  const own = rows.find((each) => each.getAttribute('aria-current') === 'page')!;
  await pass(1000);
  const before = asked().length;
  enter(own);
  await pass(1000);
  leave(own);
  expect(asked().slice(before)).toEqual([]);
  enter(rows.find((each) => !each.getAttribute('href')!.includes('c-search'))!);
  await pass(100);
  expect(asked().slice(before)).toHaveLength(1);
});

it('读完十秒以后才刷新，页面正在看时不预读', async () => {
  const { asked } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  prefetchCoordinator('c-search');
  await pass(1000);
  now.mockReturnValue(11000);
  prefetchCoordinator('c-search');
  expect(asked()).toEqual(['c-search']);
  now.mockReturnValue(11001);
  prefetchCoordinator('c-search');
  await pass(1000);
  expect(asked()).toEqual(['c-search', 'c-search']);
  const release = sync.coordinators.watch('c-search');
  now.mockReturnValue(22000);
  prefetchCoordinator('c-search');
  expect(asked()).toHaveLength(2);
  release();
});

it('空闲两秒，按最近看过的次序逐个读，操作、切到后台和断线都让它停下来', async () => {
  const { asked, calls } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  visits = ['c-release', 'c-proc', 'missing', 'c-search'].map((id) => ({ id, search: '' }));
  const stop = warmRecent('c-release');
  await pass(1900);
  window.dispatchEvent(new Event('keydown'));
  await pass(1999);
  expect(asked()).toEqual([]);
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await pass(1);
  expect(asked()).toEqual([]);
  visible.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  await pass(2000);
  onlineManager.setOnline(true);
  expect(asked()).toEqual([]);
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(2000);
  expect(asked()).toEqual(['c-proc']);
  await pass(1000);
  expect(asked()).toEqual(['c-proc', 'c-search']);
  for (const mark of MARKS) expect(calls[mark]).not.toHaveBeenCalled();
  stop();
});

it('手机从列表打开网页，首屏画完后读上次访问过的工作页', async () => {
  // Mount in the background so the first idle interval starts entirely on the fake clock.
  // Other browser tests sharing this origin can also change which tab has the foreground.
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  visits = [{ id: 'c-search', search: '' }];
  const { asked } = await opened(paths.deck(), 390, '.ph-list a.sb-hit', GOING);
  await pass(2000);
  expect(asked()).toEqual([]);
  const reads = vi.spyOn(queryClient, 'prefetchQuery');
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(1999);
  expect(asked()).toEqual([]);
  await pass(1);
  expect(reads).toHaveBeenCalledWith(expect.objectContaining({ queryKey: sync.deck.read.coordinators(null).queryKey }));
  expect(asked()).toEqual(['c-search']);
});

it('桌面空闲后把最近的工作页画在后台，不打开文件、不报已读或正在看', async () => {
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  visits = [
    { id: 'c-proc', search: 'artifact=A1-1' },
    { id: 'c-search', search: '' },
  ];
  const { asked, calls } = await opened(paths.deck(), 1440, '.sb a.sb-hit', GOING);
  visible.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  await pass(3000);
  expect(asked()).toEqual(['c-proc', 'c-search']);
  await vi.waitFor(() => expect(document.querySelector('[data-kept-hidden] .th-scroll')).toBeTruthy(), LONG);
  expect(document.querySelectorAll('[data-kept-hidden]')).toHaveLength(1);
  for (const mark of MARKS) expect(calls[mark]).not.toHaveBeenCalled();
});
