import { composeStory } from '@storybook/react-vite';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import { ApiError } from '@/lib/api/client.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import type { ConnectionControl, ConnectionState } from '@/lib/tunnel/connection.ts';
import coordinator from '@/pages/CoordinatorPages.stories.tsx';
import home from '@/pages/HomePage.stories.tsx';
import workbench from '@/pages/WorkbenchPage.stories.tsx';
import { api, hosted, queryClient, server, stream, webauthn } from '@/storybook/runtime.ts';
import { LONG_ID, longWorld } from '@/storybook/scenes/coordinators.ts';

// The connection notices on real pages (kb/plans/2026-12-04-hosted-direct-connect/connection-notices.md):
// they float over the page and move nothing, there is one at most, and the page stays usable. The
// two seconds pass on a fake clock; the hosted page's connection is a stand-in set by hand.

const Home = composeStory({ parameters: { url: v1.home() } }, home);
const Login = composeStory({ parameters: { url: paths.login() } }, home);
const Workbench = composeStory({ parameters: { url: v1.workbench('iss_turn') } }, workbench);
const Work = composeStory({ parameters: { url: paths.coordinator(LONG_ID), world: longWorld() } }, coordinator);

const body = () => within(document.body);
const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const notices = () => [...document.querySelectorAll<HTMLElement>('[aria-label="连接提示"]')];
const unconfirmed = () => body().queryByRole('alert', { name: '结果未确认' });
const dot = () => document.querySelector('[data-slot="connection-dot"]');
const line = () => document.querySelector<HTMLElement>('[data-slot="connection-line"]');
const visible = (element: Element | null) => element !== null && getComputedStyle(element).display !== 'none';

function hostedConnection(initial: Partial<ConnectionState> = {}) {
  let state: ConnectionState = {
    status: 'connected',
    path: 'relay',
    hostName: 'Atlas',
    since: Date.now(),
    retryAt: undefined,
    host: undefined,
    unknown: 0,
    stopped: false,
    connectedOnce: true,
    connectedAt: Date.now() - 12 * 60_000,
    rttMs: 82,
    reconnects: 0,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const retry = vi.fn();
  const set = (changes: Partial<ConnectionState>) => {
    state = { ...state, ...changes };
    for (const listener of listeners) listener();
  };
  const control: ConnectionControl = {
    get state() {
      return state;
    },
    generation: 1,
    hostId: 'rh_story',
    relayUrl: 'wss://relay.vibench.dev/ws',
    directUrl: null,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry,
    acknowledge: () => set({ unknown: 0 }),
    networkLost: () => undefined,
    resume: async () => {},
    logout: async () => ({ local: 'cleared', host: 'ended' }),
    disconnect: async () => {},
    close: () => {},
    usePath: () => {},
    offer: () => {},
  };
  hosted.connection = control;
  return { set, retry };
}

const offline = (): Partial<ConnectionState> => ({
  status: 'host_offline',
  since: Date.now(),
  downSince: Date.now(),
  retryAt: Date.now() + 60_000,
});

/** From here the page's timers and its idea of the time are the test's. */
function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

/** The element itself is what is hit at its own middle: nothing lies over it. */
function pressable(target: Element): boolean {
  const { left, top, width, height } = target.getBoundingClientRect();
  return target.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/** A click under the fake clock (the test library's own waits on timers): only if nothing lies over it. */
async function press(target: HTMLElement): Promise<void> {
  expect(pressable(target), target.textContent ?? '').toBe(true);
  target.click();
  await frames();
}

async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await frames();
}

function channel(to: 'open' | 'connecting'): void {
  server.world.stream = to;
  stream.reconnect();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  hosted.connection = undefined;
});

/** Where the things a notice must not move are. */
function geometry(content: Element) {
  const header = document.querySelector('header')!;
  const menu = body().getByRole('button', { name: '导航与账号' });
  return {
    header: header.getBoundingClientRect().height,
    content: content.getBoundingClientRect().top,
    menu: menu.getBoundingClientRect().width,
  };
}

test('推送通道断开：顶栏换色、菜单有灯、浮层盖在页面上，页面一处不动；恢复后说已重新连接再撤掉', async () => {
  await page.viewport(390, 844);
  await Home.run();
  const content = await body().findByRole('region', { name: '轮到你' }, LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  const header = document.querySelector('header')!;
  const edge = getComputedStyle(header).borderBottomColor;
  const before = geometry(content);

  fakeClock();
  channel('connecting');
  await pass(1999);
  expect(notices()).toHaveLength(0);
  expect(dot()).toBeNull();
  await pass(1);
  expect(notices()).toHaveLength(1);
  const warning = within(notices()[0]!);
  expect(warning.getByText('推送通道断开了，页面可能不是最新的')).toBeVisible();
  expect(pressable(warning.getByRole('button', { name: '反馈问题' }))).toBe(true);
  expect(getComputedStyle(header).borderBottomColor).not.toBe(edge);
  expect(visible(dot())).toBe(true);
  // A click on the dot is a click on the menu's button.
  const lamp = dot()!.getBoundingClientRect();
  const hit = document.elementFromPoint(lamp.left + lamp.width / 2, lamp.top + lamp.height / 2);
  expect(body().getByRole('button', { name: '导航与账号' }).contains(hit)).toBe(true);
  // The page has a top bar: no line besides it.
  expect(visible(line())).toBe(false);
  expect(geometry(content)).toEqual(before);
  const notice = notices()[0]!.getBoundingClientRect();
  expect(notice.top).toBeGreaterThanOrEqual(header.getBoundingClientRect().bottom);
  expect(notice.left).toBeGreaterThan(0);
  expect(notice.right).toBeLessThan(390);

  // The bar grows (a page hangs a strip under it) and shrinks again: the notice follows its edge.
  const gap = () => notices()[0]!.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  const under = gap();
  const strip = header.appendChild(Object.assign(document.createElement('div'), { style: 'height: 60px' }));
  // Frames, not waitFor: the clock is the test's here.
  await frames();
  expect(gap()).toBeCloseTo(under, 0);
  strip.remove();
  await frames();
  expect(gap()).toBeCloseTo(under, 0);

  channel('open');
  await pass(100);
  expect(notices()[0]!.textContent).toBe('已重新连接');
  expect(dot()).toBeNull();
  expect(getComputedStyle(header).borderBottomColor).toBe(edge);
  await pass(2000);
  expect(notices()).toHaveLength(0);
  expect(geometry(content)).toEqual(before);
});

test('托管页面 Mac 不在线：一条浮层，现在重试、收起、结果未确认要点知道了', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection();
  await Home.run();
  await body().findByRole('region', { name: '轮到你' }, LONG);

  fakeClock();
  host.set(offline());
  channel('connecting');
  await pass(2000);
  // The tunnel's notice only: the push channel is down with it.
  expect(notices()).toHaveLength(1);
  expect(notices()[0]!.textContent).toContain('Atlas 现在不在线');
  expect(notices()[0]!.textContent).toContain('秒后自动重试');
  await press(within(notices()[0]!).getByRole('button', { name: '现在重试' }));
  expect(host.retry).toHaveBeenCalledTimes(1);

  host.set({ unknown: 2 });
  await pass(0);
  expect(unconfirmed()!.textContent).toContain('2 个操作');
  expect(unconfirmed()!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    notices()[0]!.getBoundingClientRect().bottom,
  );

  await press(within(notices()[0]!).getByRole('button', { name: '收起' }));
  expect(notices()).toHaveLength(0);
  expect(visible(dot())).toBe(true);
  expect(unconfirmed()).not.toBeNull();
  await press(within(unconfirmed()!).getByRole('button', { name: '知道了' }));
  expect(unconfirmed()).toBeNull();

  // Another state floats again.
  host.set({ status: 'relay_unreachable' });
  await pass(0);
  expect(notices()[0]!.textContent).toContain('连不上中转服务');
});

test('菜单最上面是连接区，点进连接页，各项和连接一致', async () => {
  await page.viewport(390, 844);
  hostedConnection({ reconnects: 1, lastEnd: { status: 'host_offline', at: Date.now() - 3 * 60_000 } });
  await Home.run();
  await body().findByRole('region', { name: '轮到你' }, LONG);
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  const menu = await body().findByRole('dialog', { name: '导航与账号' });
  const row = within(menu).getAllByRole('link')[0]!;
  await waitFor(() => expect(row).toBeVisible());
  expect(row.textContent).toBe('经中转 · 已连接82 ms');
  expect(row.getAttribute('href')).toBe('/v1/connection');
  await userEvent.click(row);

  await body().findByText('relay.vibench.dev', { exact: false }, LONG);
  const facts = body().getByRole('main');
  // 连接方式 is the 中转 | 直连 switch (connection-page.test.tsx), the relay's address under it.
  expect(body().getByRole('radio', { name: '中转' }).getAttribute('aria-checked')).toBe('true');
  for (const text of [
    '中转 relay.vibench.dev',
    'Atlas',
    '已连接 12 分钟',
    '82 ms',
    '重连了 1 次',
    '3 分钟前 · Mac 不在线',
    '推送通道',
    '版本',
  ])
    expect(facts.textContent, text).toContain(text);
  expect(within(facts).queryByRole('button', { name: '现在重试' })).toBeNull();
});

test('本机入口：菜单写本机入口，连接页说不经中转', async () => {
  await page.viewport(1440, 900);
  await Home.run();
  await body().findByRole('region', { name: '轮到你' }, LONG);
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  const row = await body().findByRole('menuitem', { name: '本机入口' });
  await userEvent.click(row);
  await body().findByText('本机入口，直接连到 Server，不经中转', undefined, LONG);
  const facts = body().getByRole('main');
  expect(facts.textContent).toContain('推送通道已连接');
  expect(facts.textContent).not.toContain('延迟');
});

test('手机 Coordinator 工作页只在收起连接提示后保留细线，结果未确认不影响它', async () => {
  await page.viewport(393, 852);
  const host = hostedConnection();
  await Work.run();
  await body().findByText('第 60 个回答', undefined, LONG);
  const thread = body().getByRole('main', { name: 'Thread' });
  const title = thread.querySelector('.title-btn')!;
  const view = thread.querySelector<HTMLElement>('.scroll')!;
  const input = within(thread).getByRole<HTMLTextAreaElement>('textbox', {
    name: '对 Coordinator 说，或用 @名字 对某个 Worker 说',
  });
  await userEvent.type(input, '稍后再发');
  view.scrollTop = 200;
  await frames();
  const positions = () => [title.getBoundingClientRect().top, input.getBoundingClientRect().top, view.scrollTop];
  const before = positions();

  fakeClock();
  host.set({ status: 'reconnecting', since: Date.now(), downSince: Date.now() });
  await pass(1999);
  expect(notices()).toHaveLength(0);
  expect(visible(line())).toBe(false);
  await pass(1);
  expect(notices()).toHaveLength(1);
  expect(notices()[0]!.textContent).toContain('正在重新连接…');
  expect(pressable(within(notices()[0]!).getByRole('button', { name: '反馈问题' }))).toBe(true);
  expect(visible(line())).toBe(false);
  expect(positions()).toEqual(before);
  expect(input.value).toBe('稍后再发');

  await page.viewport(1440, 900);
  await frames();
  expect(visible(line())).toBe(true);
  await page.viewport(393, 852);
  await frames();
  expect(visible(line())).toBe(false);

  host.set(offline());
  await pass(0);
  expect(notices()[0]!.textContent).toContain('Atlas 现在不在线');
  expect(visible(line())).toBe(false);
  await press(within(notices()[0]!).getByRole('button', { name: '收起' }));
  expect(notices()).toHaveLength(0);
  expect(visible(line())).toBe(true);
  host.set({ unknown: 1 });
  await pass(0);
  expect(unconfirmed()).toBeVisible();
  expect(visible(line())).toBe(true);

  host.set({ status: 'connected', downSince: undefined });
  await pass(0);
  expect(visible(line())).toBe(false);
  expect(notices()[0]!.textContent).toBe('已重新连接');
  await pass(2000);
  expect(notices()).toHaveLength(0);
  expect(unconfirmed()).toBeVisible();
});

test('没有顶栏的 Workbench：顶端一道细线和浮层，页面不动，列头的按钮照样点得到', async () => {
  await page.viewport(1440, 900);
  const host = hostedConnection();
  await Workbench.run();
  const sidebar = await body().findByRole('navigation', { name: 'Issue 列表' }, LONG);
  await body().findByRole('region', { name: 'Issue' }, LONG);
  const menu = body().getByRole('button', { name: '导航与账号' });
  const top = sidebar.getBoundingClientRect().top;
  const width = menu.getBoundingClientRect().width;
  expect(visible(line())).toBe(false);

  fakeClock();
  host.set(offline());
  await pass(2000);
  expect(visible(line())).toBe(true);
  expect(line()!.getBoundingClientRect().top).toBe(0);
  expect(line()!.getBoundingClientRect().height).toBeLessThanOrEqual(3);
  expect(sidebar.getBoundingClientRect().top).toBe(top);
  expect(menu.getBoundingClientRect().width).toBe(width);
  expect(visible(dot())).toBe(true);
  // Over the page, and none of the columns' header buttons under it.
  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
    [768, 800],
  ] as const) {
    await page.viewport(w, h);
    await frames();
    const buttons = [...document.querySelectorAll<HTMLElement>('header button')].filter(
      (button) => button.getClientRects().length,
    );
    expect(buttons.length, `${w}`).toBeGreaterThan(2);
    for (const button of buttons)
      expect(pressable(button), `${w} ${button.getAttribute('aria-label') ?? button.textContent}`).toBe(true);
  }
});

test('账号信息还没读到时出的提示，读到之后不重新等 2 秒；之后重读失败页面留着', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection();
  let answer: (() => void) | undefined;
  const real = api.me;
  const me = vi
    .spyOn(api, 'me')
    .mockImplementation(() => new Promise((resolve, reject) => (answer = () => void real().then(resolve, reject))));
  fakeClock();
  host.set(offline());
  const running = Home.run();
  await vi.advanceTimersByTimeAsync(100);
  await running;
  await pass(2000);
  expect(notices()).toHaveLength(1);
  answer!();
  vi.useRealTimers();
  const content = await body().findByRole('region', { name: '轮到你' }, LONG);
  expect(notices()).toHaveLength(1);

  // The connection drops while the account is read again: what was read stays on the page.
  me.mockRejectedValue(new ApiError(0, 'network_error', '连不上主机', 'Atlas 现在不在线'));
  await queryClient.invalidateQueries({ queryKey: queryKeys.me });
  await frames();
  expect(queryClient.getQueryState(queryKeys.me)?.status).toBe('error');
  expect(content.isConnected).toBe(true);
  expect(body().queryByText('连不上主机')).toBeNull();
});

test('登录站点不匹配时解释如何重新配对，断开仍由用户点按确认', async () => {
  await page.viewport(390, 844);
  hostedConnection();
  const disconnect = vi.spyOn(hosted.connection!, 'disconnect');
  const forget = vi.spyOn(webauthn, 'forget');
  vi.spyOn(api, 'authMethods').mockResolvedValue({
    ingress: 'tunnel',
    password: false,
    passkey: true,
    webOrigin: 'https://nightly.vibench.dev',
    accountMissing: false,
  });
  vi.spyOn(api, 'passkeyLoginOptions').mockResolvedValue({ rpId: 'nightly.vibench.dev' });
  const error = new Error('The RP ID "nightly.vibench.dev" is invalid for this domain');
  vi.spyOn(webauthn, 'authenticate').mockRejectedValue(
    Object.assign(error, { name: 'SecurityError', code: 'ERROR_INVALID_RP_ID' }),
  );
  await Login.run();
  await userEvent.click(await body().findByRole('button', { name: '用通行密钥登录' }));
  const alert = await body().findByRole('alert');
  expect(alert.textContent).toContain('另一个登录站点');
  expect(alert.textContent).toContain('请点「断开这台主机」');
  expect(alert.textContent).toContain('用新链接重新配对');
  expect(document.body.innerText).not.toContain('RP ID');
  expect(body().queryByRole('dialog')).toBeNull();
  await userEvent.click(body().getByRole('button', { name: '断开这台主机' }));
  await body().findByRole('dialog', { name: '断开「Atlas」？' });
  expect(disconnect).not.toHaveBeenCalled();
  expect(forget).not.toHaveBeenCalled();
});

test('登录页说着什么时候能登录时不重复连接浮层，结果未确认照样要点', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection();
  vi.spyOn(api, 'authMethods').mockRejectedValue(new ApiError(0, 'network_error', '连不上主机', 'Atlas 现在不在线'));
  fakeClock();
  host.set({ ...offline(), unknown: 1 });
  const running = Login.run();
  await vi.advanceTimersByTimeAsync(100);
  await running;
  await pass(2000);
  vi.useRealTimers();
  await body().findByText('Atlas 回来后才能登录', { exact: false }, LONG);
  expect(notices().filter(visible)).toHaveLength(0);
  expect(unconfirmed()).not.toBeNull();
});
