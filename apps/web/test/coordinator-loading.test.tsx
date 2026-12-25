import { QueryClientProvider } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { API_VERSION } from '@vibench/connection/version';
import { clickEntry } from '@/lib/notice-intent.ts';
import { LOCAL_OWNER } from '@/lib/push-notice.ts';
import { nextPathFrom } from '@/lib/auth-redirect.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { AppLayout } from '@/app/AppLayout.tsx';
import { firstPage, pageCode, startFirstReads } from '@/app/first-reads.ts';
import { paths, v1 } from '@/app/paths.ts';
import { lazyPages, routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { CoordinatorLoading } from '@/features/coordinator/CoordinatorLoading.tsx';
import { THEME_KEY } from '@/lib/theme.ts';
import { api, dock, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';

// What stands on the screen while a page's code is fetched (kb/plans/2026-12-04-hosted-direct-connect/
// coordinator-page-loading.md): the Coordinator pages never show the rest of the app's stand-in, and one of
// them having arrived, the other is there too. The app's own routes and their real dynamic imports.

const LONG = { timeout: 4000 };

let root: Root | undefined;
let router: ReturnType<typeof createMemoryRouter> | undefined;
let observer: MutationObserver | undefined;
beforeEach(async () => {
  stream.stop();
  sync.dispose();
  queryClient.clear();
  server.reset(coordinatorWorld());
  dock.reset();
  openVersions();
  await page.viewport(1280, 800);
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(THEME_KEY);
  vi.useRealTimers();
  observer?.disconnect();
  root?.unmount();
  router?.dispose();
  stream.stop();
  dock.reset();
  queryClient.clear();
  document.body.replaceChildren();
});

function open(url: string, table: RouteObject[] = routes) {
  router = createMemoryRouter(table, { initialEntries: [url] });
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

/** Which stand-ins have been on the screen from now on, however briefly. */
function watchStandIns() {
  const seen = { page: false, coordinator: false };
  observer = new MutationObserver(() => {
    seen.page ||= document.body.textContent?.includes('正在加载页面') ?? false;
    seen.coordinator ||= document.querySelector('[data-slot="coordinator-loading"]') !== null;
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return seen;
}

const body = () => within(document.body);
const themeColor = () => document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content;
const list = () => body().findByRole('complementary', { name: '所有 Coordinator' }, LONG);
const thread = () => body().findByRole('main', { name: 'Thread' }, LONG);
const projectsDrawn = async () =>
  within(await body().findByRole('navigation', { name: 'Project' }, LONG)).findByRole('link', { name: /notes-site/ }, LONG);

// The first test of the file: the Coordinator pages' code has not been fetched yet.
it('第一次进 Coordinator 首页：代码到达之前只有 Coordinator 的占位', async () => {
  open(paths.deck());
  await projectsDrawn();
  const seen = watchStandIns();

  await router!.navigate(paths.newCoordinator());
  await list();
  expect(themeColor()).toBe('#ffffff');

  expect(seen).toEqual({ page: false, coordinator: true });
});

it('首页的代码到了，打开和新建都直接是工作页，不经过任何占位', async () => {
  open(paths.newCoordinator());
  const home = await list();
  const row = await within(home).findByRole('button', { name: /Issue 全文搜索/ }, LONG);
  const seen = watchStandIns();

  await userEvent.click(row);
  await thread();
  expect(themeColor()).toBe('#ffffff');
  expect(seen).toEqual({ page: false, coordinator: false });

  await router!.navigate(paths.newCoordinator());
  await userEvent.click(within(await list()).getByRole('button', { name: '新建 Coordinator' }));
  const menu = await body().findByRole('menu', { name: '选项目' });
  const pick = await within(menu).findByRole('menuitem', { name: /notes-site/ });
  await waitFor(() => expect(pick).toBeEnabled(), LONG);
  await userEvent.click(pick);
  await body().findByText('对 Coordinator 说要做的事', undefined, LONG);
  expect(seen).toEqual({ page: false, coordinator: false });
});

it('页面画出来之前代码已经到了（打开时就下载）：直接是页面，不经过占位', async () => {
  const code = pageCode(async () => ({ Ahead: () => <p>提前到的页面</p> }));
  await code();
  const seen = watchStandIns();
  open('/ahead', [{ path: '/ahead', Component: lazyPages(code, <CoordinatorLoading />)('Ahead') }]);
  await body().findByText('提前到的页面', undefined, LONG);
  expect(seen).toEqual({ page: false, coordinator: false });
});

// first-reads.ts says by itself which page an address opens: it and the routes must agree.
it.each([
  [1280, '/', 'deck'],
  [1280, '/?new=1', 'coordinators'],
  [1280, '/projects/:project', 'deck'],
  [1280, '/coordinators/:coordinator', 'coordinator'],
  [390, '/', 'coordinators'],
  [390, '/projects/:project', 'coordinators'],
  [390, '/coordinators/:coordinator', 'coordinator'],
])('宽 %i 打开 %s：抢先读的每一份都是画出来的页面在用的', async (width, address, kind) => {
  await page.viewport(width, 844);
  const { coordinators } = await server.api.listCoordinators();
  const [project] = await server.api.listProjects();
  const url = address.replace(':project', project!.id).replace(':coordinator', coordinators[0]!.id);
  const first = firstPage(new URL(url, location.origin), width < 768);
  expect(first.kind).toBe(kind);
  startFirstReads(first, { queryClient, api, sync, stream });
  const cache = queryClient.getQueryCache();
  const ahead = cache.getAll().map((query) => query.queryKey);
  expect(ahead.length).toBeGreaterThan(1);

  open(url);

  const unused = () => ahead.filter((queryKey) => !cache.find({ queryKey })?.isActive());
  await waitFor(() => expect(unused()).toEqual([]), LONG);
});

it('PWA 标题栏跟随 Deck 的主题、窄屏旧首页和 Coordinator，新版下的共用页也是灰的，切回旧页面恢复原色', async () => {
  const me = server.api.me;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const login = vi.spyOn(server.api, 'me').mockImplementationOnce(async () => {
    await pending;
    return me();
  });
  open(paths.deck());
  await waitFor(() => expect(login).toHaveBeenCalled(), LONG);
  expect(themeColor()).toBe('#ffffff');
  release();
  await projectsDrawn();
  expect(themeColor()).toBe('#ffffff');
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  await userEvent.click(await body().findByRole('menuitemradio', { name: '深色' }));
  await userEvent.keyboard('{Escape}');
  expect(themeColor()).toBe('#1b1b1b');

  await page.viewport(390, 844);
  await list();
  expect(themeColor()).toBe('#1b1b1b');

  await router!.navigate(v1.home());
  await body().findByRole('region', { name: '轮到你' }, LONG);
  expect(themeColor()).toBe('#121a1e');
  // A page both interfaces share is in the greys under the Coordinator's address, ground past its ends included.
  await router!.navigate(paths.devices());
  await body().findByRole('heading', { name: /台设备/ }, LONG);
  expect(themeColor()).toBe('#1b1b1b');
  expect(getComputedStyle(document.body).backgroundColor).toBe('rgb(27, 27, 27)');
  // The same page under /v1: the heading is already there from the page before, so wait for the colour.
  await router!.navigate(v1.devices());
  await waitFor(() => expect(themeColor()).toBe('#121a1e'), LONG);
  expect(getComputedStyle(document.body).backgroundColor).not.toBe('rgb(27, 27, 27)');
  await page.viewport(1280, 800);
  await router!.navigate(paths.home());
  await projectsDrawn();
  expect(themeColor()).toBe('#1b1b1b');
});

// The stand-ins (the code's and the data's) stand in CoordinatorFrame, whose ground is a second writing of
// coordinator.css's --bg.
it('占位所在的外框和 Coordinator 页面同一个底色，浅色和深色', async () => {
  open(paths.newCoordinator());
  await list();
  const sheet = document.querySelector<HTMLElement>('.crd')!;
  const frame = sheet.parentElement!.parentElement!;
  const ground = (element: HTMLElement) => getComputedStyle(element).backgroundColor;
  const grounds: string[] = [];

  for (const theme of ['light', 'dark']) {
    document.documentElement.dataset.theme = theme;
    expect(ground(frame)).toBe(ground(sheet));
    grounds.push(ground(frame));
  }
  document.documentElement.dataset.theme = 'light';
  expect(grounds).toEqual(['rgb(255, 255, 255)', 'rgb(27, 27, 27)']);
});

it('别的页面照旧：代码到达之前是带顶栏的占位', async () => {
  open(paths.deck());
  await projectsDrawn();
  const seen = watchStandIns();

  await router!.navigate(v1.project('p-notes'));
  await body().findByRole('region', { name: 'Issue 列表' }, LONG);

  expect(seen).toEqual({ page: true, coordinator: false });
});

/** A route behind CoordinatorLoading whose code arrives only when the test says so, and a page to come from. */
function held() {
  let arrive!: () => void;
  const code = new Promise<{ Held: ComponentType }>((resolve) => {
    arrive = () => resolve({ Held: () => <main aria-label="到了的页面" /> });
  });
  const Held = lazyPages(() => code, <CoordinatorLoading />)('Held');
  const table: RouteObject[] = [
    {
      Component: AppLayout,
      children: [
        { index: true, Component: () => <p>起点</p> },
        { path: 'held', Component: Held },
      ],
    },
  ];
  return { table, arrive };
}

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/** React renders and runs its effects without the timers the test holds: a few frames are enough. */
async function until(there: () => boolean) {
  for (let tries = 0; tries < 60 && !there(); tries += 1) await frames();
  expect(there()).toBe(true);
}

const standIn = () => document.querySelector<HTMLElement>('[data-slot="coordinator-loading"]');

it('代码没到时是整屏的空白、没有顶栏，300 毫秒后说正在加载；代码到了就是页面', async () => {
  const late = held();
  open('/', late.table);
  await body().findByText('起点', undefined, LONG);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  await router!.navigate('/held');
  await until(() => standIn() !== null);
  await frames();
  const said = within(standIn()!).getByRole('status');
  expect(themeColor()).toBe('#ffffff');
  expect(body().queryByRole('banner')).toBeNull();
  expect(document.body.textContent).not.toContain('正在加载');
  expect(standIn()!.getBoundingClientRect().height).toBe(window.innerHeight);

  await vi.advanceTimersByTimeAsync(299);
  await frames();
  expect(said.textContent).toBe('');
  await vi.advanceTimersByTimeAsync(1);
  await until(() => said.textContent === '正在加载…');

  vi.useRealTimers();
  late.arrive();
  await body().findByRole('main', { name: '到了的页面' }, LONG);
  expect(standIn()).toBeNull();
  // Only Signal Box's layout brings the enamel back; a page outside it stays in the greys.
  expect(themeColor()).toBe('#ffffff');
});

it('手机使用同一个不带顶栏的懒加载占位', async () => {
  await page.viewport(390, 844);
  const late = held();
  open('/held', late.table);

  await until(() => standIn() !== null);
  expect(body().queryByRole('banner')).toBeNull();
  expect(document.body.textContent).not.toContain('正在加载');
});

for (const width of [390, 1440]) {
  it(`旧书签逐条替换历史项，保留参数、锚点和来源（${width}）`, async () => {
    await page.viewport(width, 840);
    open('/account');
    const legacy = [
      '/projects/p/board', '/projects/p/issues/new', '/issues/i', '/issues/i/edit',
      '/issues/i/sessions/s', '/issues/i/items/t/versions/2', '/workbench',
      '/workbench/issues/i', '/workbench/issues/i/items/t/versions/2', '/herdr', '/herdr/d/p%3A1',
      '/prompts', '/prompts/templates/new', '/prompts/templates/t',
      '/prompts/review', '/agents', '/appearance',
    ];
    for (const [from, pathname] of [
      ...legacy.map((path) => [path, '/v1' + path] as const),
      ['/home', '/v1'], ['/coordinators', '/'],
      ['/projects/p/deck', '/projects/p'], ['/projects/p', '/v1/projects/p'],
    ] as const) {
      const search = from === '/projects/p' ? '?state=all' : '?new=1&q=%23';
      const state = { from };
      // A desktop session or an exited herdr pane may immediately replace the converted URL again.
      const replacements: unknown[] = [];
      const unsubscribe = router!.subscribe((next) => {
        if (next.historyAction === 'REPLACE') replacements.push(next.location);
      });
      await router!.navigate(from + search + '#here', { state });
      await expect.poll(() => replacements[0]).toMatchObject({ pathname, search, hash: '#here', state });
      unsubscribe();
      await router!.navigate(-1);
      expect(router!.state.location.pathname).toBe('/account');
    }
  });
}

function links(root: ParentNode) {
  return [...root.querySelectorAll<HTMLAnchorElement>('a[href]')]
    .map((link) => link.getAttribute('href')!)
    .filter((href) => href.startsWith('/'));
}

function checkContent(old: boolean) {
  expect(links(document).filter((href) => /^\/v1(?:\/|$)/.test(href) !== old)).toEqual([]);
}

async function menuLinks(phone: boolean, old: boolean) {
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  const menu = phone && old
    ? await body().findByRole('dialog', { name: '导航与账号' })
    : await body().findByRole('menu');
  const urls = links(menu);
  if (old) {
    expect(urls).toEqual([
      v1.connection(), ...(urls.includes(v1.herdr()) ? [v1.herdr()] : []), paths.home(),
      ...(phone ? [v1.projects()] : []), v1.prompts(), v1.agents(), v1.devices(), v1.appearance(), v1.notifications(), v1.account(),
    ]);
  } else {
    expect(urls).toEqual([
      ...[paths.projects(), paths.account(), paths.notifications(), paths.devices(), paths.models(), paths.storage()],
      paths.connection(),
      v1.home(),
    ]);
    expect(within(menu).getByRole('menuitem', { name: '登录' })).toHaveAttribute('href', paths.account());
    expect(within(menu).getByRole('menuitem', { name: /^通知/ })).toHaveAttribute('href', paths.notifications());
    expect(within(menu).getByRole('menuitem', { name: /连接方式.*本机访问/ })).toHaveAttribute(
      'href',
      paths.connection(),
    );
  }
  return menu;
}

for (const width of [390, 1440]) {
  const phone = width === 390;
  it('主要页面的链接、两边菜单顺序和共用页归属 ' + width, async () => {
    await page.viewport(width, 840);
    open(paths.home());
    if (phone) await list();
    else await projectsDrawn();
    checkContent(false);
    const menu = await menuLinks(phone, false);
    await userEvent.click(within(menu).getByText('旧版'));
    await body().findByRole('region', { name: '轮到你' }, LONG);
    checkContent(true);
    if (!phone) expect(within(body().getByRole('banner')).getByRole('link', { name: '项目' })).toHaveAttribute('href', v1.projects());
    for (const side of [v1, paths]) {
      const old = side === v1;
      if (!old) {
        await router!.navigate(paths.projectSettings('p-notes'));
        await body().findByRole('textbox', { name: '名字' }, LONG);
        checkContent(false);
        await router!.navigate(paths.coordinator('c-search'));
        await thread();
        checkContent(false);
        if (!phone) {
          await router!.navigate(paths.deck('p-notes'));
          await body().findByRole('textbox', { name: '筛选 Issue' }, LONG);
          checkContent(false);
        }
        await router!.navigate(paths.projects());
        await body().findByRole('searchbox', { name: '按名字或路径找 Project' }, LONG);
        checkContent(false);
      }
      for (const [path, title] of [[side.account(), '账号'], [side.notifications(), '通知'], [side.connection(), '连接']] as const) {
        const menu = await menuLinks(phone, old);
        await userEvent.click(menu.querySelector('a[href="' + path + '"]')!);
        await body().findByRole('heading', { name: title, level: 1 }, LONG);
        expect(router!.state.location.pathname).toBe(path);
        checkContent(old);
      }
      await router!.navigate(side.cliAuthorize());
      await body().findByRole('heading', { name: '批准命令行客户端', level: 1 }, LONG);
      checkContent(old);
      expect(links(document)).toContain(side.account());
    }
    await router!.navigate(v1.projects());
    await body().findByText(/^\d+ 个项目$/, undefined, LONG);
    checkContent(true);
    await router!.navigate(v1.project('p-notes'));
    await body().findByRole('region', { name: 'Issue 列表' }, LONG);
    checkContent(true);
  });

  it('通过通知入口打开新旧通知 ' + width, async () => {
    await page.viewport(width, 840);
    open(paths.account());
    for (const [path, expected] of [
      ['/issues/iss_1', '/v1/issues/iss_1'], ['/herdr/d/p', '/v1/herdr/d/p'],
      ['/v1/issues/iss_1', '/v1/issues/iss_1'], ['/v1/herdr/d/p', '/v1/herdr/d/p'],
      ['/coordinators/crd_1', '/coordinators/crd_1'],
    ] as const) {
      const entry = clickEntry({ kind: 'vibench-notice', hostId: null, apiVersion: API_VERSION, path }, LOCAL_OWNER);
      const visited: string[] = [];
      const unsubscribe = router!.subscribe(({ location }) => visited.push(location.pathname));
      await router!.navigate(entry);
      await expect.poll(() => visited).toContain(expected);
      unsubscribe();
    }
  });

  for (const side of [v1, paths]) {
    it('主动退出后登录回到 ' + side.home() + ' ' + width + '，读过的列表和 Coordinator 都不留', async () => {
      await page.viewport(width, 840);
      await queryClient.prefetchQuery({
        queryKey: queryKeys.coordinators,
        queryFn: () => sync.coordinators.loadList(),
        gcTime: Infinity,
      });
      const { id } = sync.coordinators.list()![0]!;
      await queryClient.prefetchQuery({
        queryKey: queryKeys.coordinator(id),
        queryFn: () => sync.coordinators.loadDetail(id),
      });
      expect(sync.coordinators.detail(id)).toBeDefined();
      open(side.connection());
      await body().findByRole('heading', { name: '连接', level: 1 }, LONG);
      const menu = await menuLinks(phone, side === v1);
      await userEvent.click(within(menu).getByText('退出登录'));
      await expect.poll(() => router!.state.location.pathname).toBe(paths.login());
      expect(nextPathFrom(router!.state.location.search)).toBe(side.home());
      await waitFor(() => expect(sync.coordinators.list()).toBeUndefined(), LONG);
      expect(sync.coordinators.detail(id)).toBeUndefined();
      expect(queryClient.getQueryData(queryKeys.coordinatorThread(id))).toBeUndefined();
    });
  }
}

it('手机没有项目时从首页直接添加 Project', async () => {
  await page.viewport(390, 844);
  server.reset(coordinatorWorld({ projects: [], coordinators: [] }));
  open(paths.home());
  await userEvent.click(await body().findByRole('button', { name: '添加 Project' }, LONG));
  await body().findByRole('dialog', { name: '添加 Project' }, LONG);
});
