import { composeStory } from '@storybook/react-vite';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { ConnectionGate } from '@/app/ConnectionGate.tsx';
import { paths, v1 } from '@/app/paths.ts';
import type { ConnectionControl, ConnectionState } from '@/lib/tunnel/connection.ts';
import type { PathChoice } from '@/lib/tunnel/path.ts';
import home from '@/pages/HomePage.stories.tsx';
import type { World } from '@/storybook/fake-server.ts';
import { hosted, server } from '@/storybook/runtime.ts';
import { appWorld } from '@/storybook/scenes/setup-guide.ts';

// The hosted page's way to its host on the page (kb/plans/2026-12-04-hosted-direct-connect/direct-connection.md
// D5): the connection page's 中转 | 直连 switch, and 改用中转 on the whole page and the floating notice
// when direct cannot reach the Mac. The connection is a stand-in set by hand, as in connection-toast.test.tsx.
// Screenshots (light, 390 wide and desktop) go to apps/web/.vitest/screenshots/.

const Home = composeStory({ parameters: { url: v1.home() } }, home);

const DIRECT = 'wss://atlas.example.ts.net/vibench/AbCd1234';
const LONG = { timeout: 4000 };
const body = () => within(document.body);
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const shot = (name: string) => page.screenshot({ path: `../.vitest/screenshots/connection-page-${name}.png` });

function hostedConnection(initial: Partial<ConnectionState> = {}, directUrl: string | null = DIRECT) {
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
  let direct = directUrl;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const usePath = vi.fn((_choice: PathChoice) => {});
  const offer = vi.fn((url: string | null) => {
    direct = url;
    changed();
  });
  const retry = vi.fn();
  const control: ConnectionControl = {
    get state() {
      return state;
    },
    generation: 1,
    hostId: 'rh_AbCd1234story',
    relayUrl: 'wss://relay.vibench.dev/ws',
    get directUrl() {
      return direct;
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    retry,
    acknowledge: () => {},
    networkLost: () => undefined,
    resume: async () => {},
    logout: async () => ({ local: 'cleared', host: 'ended' }),
    disconnect: async () => {},
    close: () => {},
    usePath,
    offer,
  };
  hosted.connection = control;
  return {
    control,
    usePath,
    offer,
    retry,
    set: (changes: Partial<ConnectionState>) => {
      state = { ...state, ...changes };
      changed();
    },
  };
}

let root: Root | undefined;
/** The stories' own roots, put out of sight while the gate has the page. */
let hidden: HTMLElement[] = [];

afterEach(() => {
  root?.unmount();
  root = undefined;
  for (const element of hidden) element.style.display = '';
  hidden = [];
  document.querySelector('[data-testid="gate"]')?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  hosted.connection = undefined;
});

/** Opens the home page; then the host's direct address is `direct` (the story's world is reset as it opens). */
async function openHome(direct: string | null, region = '轮到你'): Promise<void> {
  await Home.run();
  await body().findByRole('region', { name: region }, LONG);
  server.world.relayStatus = { direct: direct === null ? null : { url: direct } };
}

/** Into the connection page the way a user goes: the menu's first line. */
async function openConnectionPage(): Promise<HTMLElement> {
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  const menu = await body().findByRole('dialog', { name: '导航与账号' });
  const row = within(menu).getAllByRole('link')[0]!;
  await waitFor(() => expect(row).toBeVisible());
  await userEvent.click(row);
  return await body().findByRole('radiogroup', { name: '连接方式' }, LONG);
}

const way = (name: '中转' | '直连') => body().getByRole('radio', { name });

// ---- 安装 App (kb/plans/2026-12-25-install-app/index.md): the last step of 设置向导 again ----

const openConnection = (world: World) =>
  composeStory({ parameters: { url: paths.connection(), world } }, home).run();
const told = () => server.setupDecisions.filter(({ action }) => action === 'app_installed');

test('这台 Mac 自己的连接页：没加入中转时指向账号页；点「安装」装好，向导的那一步也算做完', async () => {
  await page.viewport(1440, 900);
  await openConnection(appWorld());
  const here = await body().findByRole('region', { name: '安装 App' }, LONG);
  const elsewhere = body().getByRole('region', { name: '在手机或另一台电脑上用' });
  const join = await within(elsewhere).findByRole('link', { name: '去账号页加入' }, LONG);
  expect(join.getAttribute('href')).toBe(paths.account());
  await frames();
  await shot('install-desktop');

  await userEvent.click(within(here).getByRole('button', { name: '安装' }));
  await within(here).findByText('App 已经安装好了');
  await waitFor(() => expect(told()).toHaveLength(1));
});

test('托管页面的连接页：装的是手机上的 App，不告诉这台 Mac 它的 App 装好了', async () => {
  await page.viewport(390, 844);
  hostedConnection();
  await openConnection(appWorld({ joined: true, install: { installed: true } }));
  const here = await body().findByRole('region', { name: '安装 App' }, LONG);
  await within(here).findByText('App 已经安装好了');
  const elsewhere = body().getByRole('region', { name: '在手机或另一台电脑上用' });
  await within(elsewhere).findByText('「Atlas」已加入', undefined, LONG);
  expect(told()).toHaveLength(0);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await frames();
  await shot('install-390');
});

test('点了直连、新隧道还没握手完：直连那段先亮，下面写正在切换；连上后这一行消失', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection();
  await openHome(DIRECT);
  await openConnectionPage();
  await waitFor(() => expect(way('直连')).toBeEnabled());
  host.set({ switching: 'direct' });
  await waitFor(() => expect(way('直连').getAttribute('aria-checked')).toBe('true'));
  expect(way('中转').getAttribute('aria-checked')).toBe('false');
  const facts = body().getByRole('main');
  expect(facts.textContent).toContain('正在切换到直连，连上后自动换过去');
  await shot('switching-390');
  host.set({ switching: undefined, path: 'direct' });
  await waitFor(() => expect(facts.textContent).not.toContain('正在切换'));
  expect(way('直连').getAttribute('aria-checked')).toBe('true');
});

test('经中转、主机开了直连：两段都能选，中转亮着，写着两边的地址；点直连就改用直连；进连接页时问一次主机', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection({}, null);
  // The Mac turned direct on after the page was opened: the connection page asks again.
  await openHome(DIRECT);
  const asked = host.offer.mock.calls.length;
  const toggle = await openConnectionPage();
  await waitFor(() => expect(host.offer.mock.calls.length).toBe(asked + 1), LONG);
  expect(host.offer).toHaveBeenLastCalledWith(DIRECT);

  await waitFor(() => expect(way('直连')).toBeEnabled());
  expect(way('中转').getAttribute('aria-checked')).toBe('true');
  expect(way('直连').getAttribute('aria-checked')).toBe('false');
  const facts = body().getByRole('main');
  expect(facts.textContent).toContain('relay.vibench.dev');
  expect(facts.textContent).toContain('atlas.example.ts.net');
  expect(facts.textContent).not.toContain('还没开启直连');
  expect(toggle.getBoundingClientRect().right).toBeLessThanOrEqual(390);
  await frames();
  await shot('relay-390');

  await userEvent.click(way('直连'));
  expect(host.usePath).toHaveBeenCalledExactlyOnceWith('direct');
  // The lit one again: nothing.
  await userEvent.click(way('中转'));
  expect(host.usePath).toHaveBeenCalledTimes(1);
});

test('直连已连上：直连那段亮着，菜单行写直连；点中转就改用中转', async () => {
  await page.viewport(1440, 900);
  const host = hostedConnection({ path: 'direct', rttMs: 3 });
  await openHome(DIRECT, '轮到你');
  await userEvent.click(body().getByRole('button', { name: '导航与账号' }));
  const line = await body().findByRole('menuitem', { name: /直连 · 已连接/ });
  await userEvent.click(line);
  await body().findByRole('radiogroup', { name: '连接方式' }, LONG);

  expect(way('直连').getAttribute('aria-checked')).toBe('true');
  expect(way('直连')).toBeEnabled();
  const facts = body().getByRole('main');
  await waitFor(() => expect(facts.textContent).toContain('atlas.example.ts.net'), LONG);
  expect(facts.textContent).toContain('3 ms');
  await frames();
  await shot('direct-desktop');

  await userEvent.click(way('中转'));
  expect(host.usePath).toHaveBeenCalledExactlyOnceWith('relay');
});

test('主机没开直连：直连灰着，旁边写怎么在 Mac 上开启', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection({}, null);
  await openHome(null);
  await openConnectionPage();
  await waitFor(() => expect(host.offer).toHaveBeenLastCalledWith(null), LONG);

  expect(way('直连')).toBeDisabled();
  expect(way('中转').getAttribute('aria-checked')).toBe('true');
  const facts = body().getByRole('main');
  expect(facts.textContent).toContain('这台 Mac 还没开启直连。在 Mac 上运行 ~/.vibench/bin/vibench direct on 开启');
  expect(facts.textContent).not.toContain('ts.net');
  await frames();
  await shot('unavailable-390');
  way('直连').click();
  await frames();
  expect(host.usePath).not.toHaveBeenCalled();
});

test('打开页面就直连不上：整页说明，有现在重试和改用中转，点改用中转改用中转', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection({
    status: 'direct_unreachable',
    path: 'direct',
    connectedOnce: false,
    connectedAt: undefined,
    since: Date.now(),
    downSince: Date.now(),
    retryAt: Date.now() + 8_000,
  });
  const node = document.createElement('div');
  node.setAttribute('data-testid', 'gate');
  hidden = [...document.body.children].filter((element): element is HTMLElement => element instanceof HTMLElement);
  for (const element of hidden) element.style.display = 'none';
  document.body.append(node);
  root = createRoot(node);
  root.render(
    <ConnectionGate connection={host.control} unpaired={<p>没有配对</p>}>
      <p>页面</p>
    </ConnectionGate>,
  );
  const page_ = await body().findByRole('region', { name: '直连连不上 Atlas' }, LONG);
  expect(page_.textContent).toContain('这台设备到不了 Mac 的 Tailscale 地址');
  expect(page_.textContent).toContain('秒后自动重试');
  expect(body().queryByText('页面')).toBeNull();
  await frames();
  await shot('gate-390');

  await userEvent.click(within(page_).getByRole('button', { name: '现在重试' }));
  expect(host.retry).toHaveBeenCalledTimes(1);
  expect(host.usePath).not.toHaveBeenCalled();
  await userEvent.click(within(page_).getByRole('button', { name: '改用中转' }));
  expect(host.usePath).toHaveBeenCalledExactlyOnceWith('relay');
});

test('用着用着直连断了：浮层有改用中转，点了改用中转', async () => {
  await page.viewport(390, 844);
  const host = hostedConnection({ path: 'direct' });
  await Home.run();
  await body().findByRole('region', { name: '轮到你' }, LONG);

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  host.set({ status: 'direct_unreachable', since: Date.now(), downSince: Date.now(), retryAt: Date.now() + 8_000 });
  await vi.advanceTimersByTimeAsync(2000);
  await frames();
  const notice = body().getByRole('alert', { name: '连接提示' });
  expect(notice.textContent).toContain('直连连不上 Atlas');
  const relay = within(notice).getByRole('button', { name: '改用中转' });
  relay.click();
  await frames();
  expect(host.usePath).toHaveBeenCalledExactlyOnceWith('relay');
});
