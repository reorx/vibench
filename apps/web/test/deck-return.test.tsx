import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { LOGIN_PATH } from '@/lib/auth-redirect.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { issue } from '@/storybook/fixtures.ts';
import { dock, openVersions, queryClient, server, stream, sync, version } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// Back on the desktop home page after minutes elsewhere (kb/plans/2026-12-22-ui-speed.md「乙 · 回来就在」): what it
// read is still there and read again, and goes with the login.

const LONG = { timeout: 10_000 };
const AWAY_MS = 6 * 60_000;
const LISTS = [
  'getDeckProjects',
  'getDeckStats',
  'getDeckAttention',
  'listDeckCoordinators',
  'listDeckIssues',
] as const;

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter> | undefined;
let observer: MutationObserver | undefined;

beforeEach(async () => {
  stream.stop();
  sync.dispose();
  queryClient.clear();
  server.reset(
    coordinatorWorld({ issues: [issue({ id: 'i-search', projectId: 'p-vibench', title: '搜索要认拼音' })] }),
  );
  dock.reset();
  openVersions();
  await page.viewport(1440, 900);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  observer?.disconnect();
  root?.unmount();
  router?.dispose();
  stream.stop();
  sync.dispose();
  dock.reset();
  queryClient.clear();
  document.body.replaceChildren();
});

function open(url: string) {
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
}

const body = () => within(document.body);
/** The sidebar, which stands beside the home page alone here. */
const HOME = 'nav[aria-label="页面"]';
/** What each part of the home page says once it has been read. */
const parts = () => {
  const said = (selector: string) => document.querySelector(selector)?.textContent ?? '';
  return {
    projects: said('aside[aria-label="统计"]').includes('notes-site'),
    coordinators: said('.sb-list').includes('Issue 全文搜索'),
    waiting: /\d/.test(said('#sb-tab-waits')),
    issues: said('[aria-label="Issue"]').includes('搜索要认拼音'),
    reading: document.body.textContent!.includes('正在读取'),
  };
};
const READ = { projects: true, coordinators: true, waiting: true, issues: true, reading: false };

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** React works without the timers the test holds. */
async function until(there: () => boolean) {
  for (let tries = 0; tries < 60 && !there(); tries += 1) await frames();
  expect(there()).toBe(true);
}

const kinds = () =>
  new Set(
    queryClient
      .getQueryCache()
      .getAll()
      // One that is not to be read here holds nothing: the login page's of the update.
      .filter((query) => query.state.data !== undefined || query.state.fetchStatus !== 'idle')
      .map((query) => query.queryKey[0]),
  );
const holdCoordinator = () =>
  queryClient.prefetchQuery({
    queryKey: queryKeys.coordinator('c-search'),
    queryFn: () => sync.coordinators.loadDetail('c-search'),
  });

it('离开首页 6 分钟再回来：第一次画出来就有内容，没有加载占位，随后各补读一次', async () => {
  open(paths.deck());
  await waitFor(() => expect(parts()).toEqual(READ), LONG);

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  await router!.navigate(paths.account());
  await until(() => document.querySelector(HOME) === null);
  await vi.advanceTimersByTimeAsync(AWAY_MS);

  const reads = LISTS.map((name) => vi.spyOn(server.api, name));
  const drawn: ReturnType<typeof parts>[] = [];
  observer = new MutationObserver(() => {
    if (document.querySelector(HOME)) drawn.push(parts());
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });

  // The clock stands still: no answer can come, so all of it is what the page kept.
  await router!.navigate(-1);
  await until(() => drawn.length > 0);
  expect(drawn[0]).toEqual(READ);

  await vi.advanceTimersByTimeAsync(1000);
  await frames();
  expect(reads.map((read) => read.mock.calls.length)).toEqual(LISTS.map(() => 1));
  expect(drawn.every((each) => !each.reading)).toBe(true);
});

it('带搜索词的 Issue 列表和单个 Issue 没人看之后照旧清掉，不带词的留着', async () => {
  await version.check();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const { issues, issue: one } = sync.deck.read;
  const all = Promise.all([
    queryClient.prefetchInfiniteQuery(issues(null, 'open')),
    queryClient.prefetchInfiniteQuery(issues(null, 'open', { q: '拼音' })),
    queryClient.prefetchInfiniteQuery(one('i-search')),
  ]);
  await vi.advanceTimersByTimeAsync(1000);
  await all;
  const held = () =>
    [
      queryKeys.deck.issues(null, 'open'),
      queryKeys.deck.issues(null, 'open', '拼音'),
      queryKeys.deck.issue('i-search'),
    ].map((key) => queryClient.getQueryData(key) !== undefined);
  expect(held()).toEqual([true, true, true]);
  await vi.advanceTimersByTimeAsync(AWAY_MS);
  expect(held()).toEqual([true, false, false]);
});

it('退出登录：首页和预读过的 Coordinator 都不留', async () => {
  open(paths.deck());
  await waitFor(() => expect(parts()).toEqual(READ), LONG);
  await holdCoordinator();
  expect([...kinds()]).toEqual(expect.arrayContaining(['deck', 'coordinator', 'coordinator-thread']));

  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  await userEvent.click(await body().findByRole('menuitem', { name: '退出登录' }));
  await body().findByLabelText('用户名', undefined, LONG);
  await waitFor(() => expect([...kinds()]).toEqual(['auth-methods']), LONG);
});

it('登录过期后换一个账号登录：上一个账号读过的都不留', async () => {
  open(paths.deck());
  await waitFor(() => expect(parts()).toEqual(READ), LONG);
  await holdCoordinator();
  // As app/runtime.ts loginAgain does.
  stream.stop();
  queryClient.removeQueries({ queryKey: queryKeys.me });
  await router!.navigate(LOGIN_PATH);
  await userEvent.type(await body().findByLabelText('用户名', undefined, LONG), 'another');
  await userEvent.type(body().getByLabelText('密码'), 'secret');

  // Nothing is answered after the login: what the cache has is what was left in it.
  const login = server.api.login;
  vi.spyOn(server.api, 'login').mockImplementation(async (...sent) => {
    const user = await login(...sent);
    for (const name of [...LISTS, 'getCoordinator', 'getCoordinatorThread', 'listCoordinators'] as const)
      vi.spyOn(server.api, name).mockReturnValue(new Promise<never>(() => undefined));
    return { ...user, id: 'user_another' };
  });
  await userEvent.click(body().getByRole('button', { name: '登录' }));
  await waitFor(() => expect(document.querySelector(HOME)).not.toBeNull(), LONG);
  const left = queryClient
    .getQueryCache()
    .getAll()
    .filter(({ queryKey, state }) => /^(deck|coordinator)/.test(String(queryKey[0])) && state.data !== undefined);
  expect(left.map((query) => query.queryKey)).toEqual([]);
});
