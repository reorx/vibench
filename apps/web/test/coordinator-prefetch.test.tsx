import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { COORDINATOR_LIST_KEY } from '@/lib/coordinator-list.ts';
import { dock, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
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

beforeEach(() => {
  for (const type of POINTER) window.addEventListener(type, onlyOurs, true);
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
  localStorage.removeItem(COORDINATOR_LIST_KEY);
  root?.unmount();
  router?.dispose();
  stream.stop();
  sync.dispose();
  dock.reset();
  queryClient.clear();
  document.body.replaceChildren();
});

/** The page with its rows read; from then on the clock is the test's and every read is counted. */
async function opened(url: string, width: number, rows: string, name: RegExp) {
  await page.viewport(width, 844);
  router = createMemoryRouter(routes, { initialEntries: [url] });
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
  const { row, calls, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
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
  const { row, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
  const other = [...document.querySelectorAll('a.row')].find((each) => each.textContent!.includes('Dispatcher'))!;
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
  const { row, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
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
  const { row, calls, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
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
  const { row, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
  enter(row);
  await pass(50);
  await router!.navigate(paths.account());
  for (let tries = 0; tries < 60 && row.isConnected; tries += 1) await frames();
  expect(row.isConnected).toBe(false);
  await pass(1000);
  expect(asked()).toEqual([]);
});

it('连接不可用时不排队等着读', async () => {
  const { row, asked } = await opened(paths.deck(), 1440, 'a.row', GOING);
  const { onlineManager } = await import('@tanstack/react-query');
  onlineManager.setOnline(false);
  enter(row);
  await pass(1000);
  onlineManager.setOnline(true);
  await pass(1000);
  expect(asked()).toEqual([]);
});

for (const [where, rows, name, another] of [
  ['Coordinator 列表', 'button.row', GOING, /Dispatcher/],
  ['等你处理', 'button.mob-item', /Dispatcher|停/, GOING],
] as const) {
  it(`手机的${where}：按住 100 毫秒或抬起就读，变成滚动就不读`, async () => {
    const { row, asked } = await opened(paths.deck(), 390, rows, name);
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
    press([...document.querySelectorAll('button.row')].find((each) => another.test(each.textContent!))!);
    await pass(99);
    expect(asked()).toHaveLength(1);
    await pass(1);
    expect(new Set(asked()).size).toBe(2);
  });
}

it('工作页左侧的列表：别的 Coordinator 停留就读，正打开的不读', async () => {
  localStorage.setItem(COORDINATOR_LIST_KEY, 'true');
  const { asked } = await opened(paths.coordinator('c-search'), 1440, '.clist a.row', /Dispatcher/);
  const rows = [...document.querySelectorAll<HTMLElement>('.clist a.row')];
  const own = rows.find((each) => each.getAttribute('aria-current') === 'true')!;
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
