import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { API_VERSION } from '@vibench/connection/version';
import type { UpdateStatus } from '@vibench/http';
import { paths, v1 } from '@/app/paths.ts';
import meta from '@/features/update/Update.stories.tsx';
import { HANDOVER_KEY } from '@/lib/connection/reload-drafts.ts';
import { startServer, stopServer, tellUpdate } from '@/storybook/fake-server/update.ts';
import { STORY_VERSIONS } from '@/storybook/fake-server/version.ts';
import { server, stream, unsavedEdits, updateClock, updateMarks, updateWatch } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { fits, openMenu, place } from '@/storybook/update-page.ts';
import { got, newer, release, updatesAt } from '@/storybook/updates.ts';

// Going through an update of Vibench on the real pages (kb/plans/2026-12-23-in-app-update/pages.md): the states by
// themselves are the stories (features/update/Update.stories.tsx).

const LONG = { timeout: 4000 };
const DESKTOP = [1280, 800] as const;
const PHONE = [390, 844] as const;
const WORK = paths.coordinator('c-search');
const ROUTER = '对 Coordinator 说，或用 @名字 对某个 Worker 说';
const { status, run, ready } = updatesAt(Date.now());
const NEXT = { ...STORY_VERSIONS, build: 'next' };
const NEXT_API = { ...NEXT, apiVersion: API_VERSION + 1 };

const canvas = () => within(document.body);
const strip = () => place.strip()?.querySelector('b')?.textContent;
const button = (name: string | RegExp, inside: HTMLElement = document.body) =>
  within(inside).findByRole('button', { name }, LONG);
const named = (name: string) => canvas().findByRole('dialog', { name }, LONG);

async function open(url: string, update: Partial<UpdateStatus>, [width, height]: readonly [number, number] = DESKTOP) {
  await page.viewport(width, height);
  await composeStory({ parameters: { url, world: coordinatorWorld({ update: status(update) }) } }, meta).run();
}

/** The Server's word of the run under way. */
const goesOn = (changes: Parameters<typeof run>[0]) =>
  tellUpdate(server, { run: { ...server.world.update!.run!, ...changes } });

async function downloads() {
  await waitFor(() => expect(server.world.update?.run).toMatchObject({ state: 'running', kind: 'download' }), LONG);
  goesOn({ download: got(12) });
}
const downloaded = () => {
  const { id, to, notes, skipped } = server.world.update!.run!;
  const at = Date.now();
  tellUpdate(server, {
    run: { ...run({ kind: 'download', state: 'succeeded', finishedAt: at }), id, to, notes, skipped },
    ready: { version: to, notes: notes ?? '', skipped, affectsPhone: false, downloadedAt: at },
  });
};

for (const [screen, size] of [
  ['桌面', DESKTOP],
  ['手机', PHONE],
] as const) {
  const phone = size === PHONE;

  test(`${screen}：下载、以后再说，提示、卡片和菜单都能再打开，重启后自己刷新一次，草稿还在`, async () => {
    await open(phone ? paths.phoneHome() : paths.deck(), { latest: release }, size);
    await userEvent.click(await button('下载更新'));
    await downloads();
    await canvas().findByText('正在下载 1.4.0 · 12 / 62 MB', undefined, LONG);
    // It begins at what there is, and does not slide back to it from the one that only moves.
    expect(place.card()!.querySelector('.u-bar i')!.getAnimations()).toEqual([]);
    goesOn({ step: 'checking', download: null });
    await canvas().findByText('正在检查安装包', undefined, LONG);
    downloaded();
    await waitFor(() => expect(strip()).toBe('1.4.0 已下载好，现在重启更新吗？'), LONG);
    expect(place.card()).toBeNull();
    const asked = '1.4.0 已下载好，现在重启更新吗？';
    if (phone) {
      await userEvent.click(place.strip()!.querySelector<HTMLElement>('.line')!);
      await userEvent.click(await button('以后再说', await named(asked)));
    } else await userEvent.click(await button('以后再说', place.strip()!));
    await waitFor(() => expect(place.strip()).toBeNull(), LONG);

    // The three ways back, none of which downloads it anew.
    const opened = async (press: () => Promise<void>) => {
      await press();
      await button('重启更新', await named(asked));
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(place.panel()).toBeNull(), LONG);
    };
    await opened(async () => userEvent.click(place.chip()!));
    await opened(async () => userEvent.click(await button('重启更新…', place.card()!)));
    await opened(async () => userEvent.click((await openMenu()).querySelector<HTMLElement>('.u-row')!));
    expect(server.world.update?.run).toMatchObject({ kind: 'download', state: 'succeeded' });

    await userEvent.click(place.chip()!);
    await userEvent.click(await button('重启更新', await named(asked)));
    await waitFor(() => expect(strip()).toBe('正在做重启前的检查'), LONG);
    goesOn({ step: 'restarting' });
    await waitFor(() => expect(strip()).toBe('正在更新到 1.4.0，马上自动连上'), LONG);
    stopServer(server);
    await updateClock.pass(6);
    expect(document.querySelector('[data-slot="connection-toast"], [data-slot="connection-line"]')).toBeNull();
    startServer(server, { current: '1.4.0', latest: null, ready: null, run: run({ state: 'succeeded' }) }, NEXT);
    await updateClock.pass(4);
    await waitFor(() => expect(server.reloads).toBe(1), LONG);
    await updateClock.pass(10);
    expect(server.reloads).toBe(1);
    expect(strip()).toBe('正在更新到 1.4.0，马上自动连上');
  });
}

test('Coordinator 工作页上没发出的话，重启后刷新前存好', async () => {
  await open(WORK, { latest: release, ready, run: run() });
  await userEvent.fill(await canvas().findByRole('textbox', { name: ROUTER }, LONG), '先只做标题和描述');
  await waitFor(() => expect(strip()).toBe('正在做重启前的检查'), LONG);
  stopServer(server);
  await waitFor(() => expect(updateWatch.quiet).toBe(true), LONG);
  startServer(server, { current: '1.4.0', ready: null, run: run({ state: 'succeeded' }) }, NEXT_API);
  await updateClock.pass(4);
  await waitFor(() => expect(server.reloads).toBe(1), LONG);
  expect(window.sessionStorage.getItem(HANDOVER_KEY)).toContain('先只做标题和描述');
});

test('正在打字时来了询问：光标还在原处，回车只作用于输入框；从提示打开面板，回车不会重启', async () => {
  await open(WORK, { latest: release });
  const input = await canvas().findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  await userEvent.click(input);
  await userEvent.keyboard('接着做');
  const before = input.getBoundingClientRect();
  tellUpdate(server, { ready });
  await waitFor(() => expect(strip()).toContain('现在重启更新吗'), LONG);
  expect(document.activeElement).toBe(input);
  await userEvent.keyboard(' T4');
  expect(input.value).toBe('接着做 T4');
  expect(input.getBoundingClientRect().bottom).toBe(before.bottom);
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(server.coordinatorWrites.map(({ call }) => call)).toEqual(['send']), LONG);
  expect(server.world.update?.run).toBeNull();

  await userEvent.click(await button('以后再说', place.strip()!));
  await waitFor(() => expect(place.chip()).not.toBeNull(), LONG);
  await userEvent.click(place.chip()!);
  await named('1.4.0 已下载好，现在重启更新吗？');
  await userEvent.keyboard('{Enter}');
  expect(place.panel()).not.toBeNull();
  expect(server.world.update?.run).toBeNull();
});

test('每一页同时只有一处在问，换状态时顶部一条一样高', async () => {
  const downloading = run({ kind: 'download', step: 'downloading', download: got(12) });
  const states: [string, Partial<UpdateStatus>][] = [
    ['有新版', { latest: release }],
    ['下载', { latest: release, run: downloading }],
    ['询问', { latest: release, ready }],
    ['又出了一版', { latest: newer, ready }],
    ['检查', { latest: release, ready, run: run() }],
    ['没成功', { latest: release, run: run({ state: 'failed', finishedAt: Date.now(), failure: FAILED }) }],
    ['最新', {}],
  ];
  // Where each is said: the strip, else the card, else the chip or the dot. A home page draws the card.
  const spoken = (home: boolean, noMenu: boolean) => ({
    有新版: home ? 'card' : noMenu ? '' : 'dot',
    下载: home ? 'card' : noMenu ? '' : 'chip',
    询问: 'strip',
    又出了一版: 'strip',
    检查: 'strip',
    没成功: 'strip',
    最新: '',
  });
  const wrong: string[] = [];
  for (const [width, height] of [DESKTOP, PHONE])
    for (const url of [
      paths.deck(),
      paths.deck('p-vibench'),
      ...(width < 768 ? [paths.phoneHome()] : []),
      WORK,
      paths.storage(),
      paths.devices(),
      paths.models(),
      v1.home(),
    ]) {
      const old = url === v1.home();
      await open(url, {}, [width, height]);
      await waitFor(() => expect(document.querySelector('main, .crd, .dk')).not.toBeNull(), LONG);
      // On a phone `/` is the lists, which have the menu's dot; the card is on the pages with an input.
      const home = width < 768 ? url === paths.phoneHome() : url === paths.deck();
      for (const [name, changes] of states) {
        tellUpdate(server, { latest: null, ready: null, run: null, ...changes });
        const wanted = spoken(home, old)[name as keyof ReturnType<typeof spoken>];
        const seen = () =>
          (['strip', 'card', 'chip', 'dot'] as const).filter((where) => place[where]() !== null).join(' ');
        await waitFor(() => expect(seen()).toBe(wanted), { timeout: 1500 }).catch(() =>
          wrong.push(`${width} ${url} ${name}：${seen() || '无'}，应为 ${wanted || '无'}`),
        );
        fits(width < 768);
      }
    }
  expect(wrong).toEqual([]);
}, 60_000);

const FAILED = { code: 'verify', outcome: 'unchanged', message: '已经删掉。什么都没动，还是 1.3.1。' } as const;

test('别的标签页答过「以后再说」，这一页也收起；同一版重新下载过再问一次', async () => {
  await open(paths.storage(), { latest: release, ready });
  await waitFor(() => expect(strip()).toContain('现在重启更新吗'), LONG);
  localStorage.setItem('vibench.update.v1', JSON.stringify({ asked: `1.4.0@${ready.downloadedAt}` }));
  updateMarks.follow({ key: 'vibench.update.v1' });
  await waitFor(() => expect(place.strip()).toBeNull(), LONG);
  expect(place.chip()).not.toBeNull();
  tellUpdate(server, { ready: { ...ready, downloadedAt: Date.now() } });
  await waitFor(() => expect(strip()).toContain('现在重启更新吗'), LONG);
});

test('点「下载更新」时又出了一版：不下载，面板换成新的说明', async () => {
  await open(paths.deck(), { latest: release });
  await button('下载更新');
  server.quietly((world) => {
    world.update = status({ latest: newer });
  });
  await userEvent.click(await button('下载更新'));
  const panel = await named('Vibench 1.4.1 可以更新');
  await within(panel).findByText('刚刚又出了 1.4.1，看过说明再下载。');
  expect(server.world.update?.run).toBeNull();
});

test('点了没送到、更新程序起不来：按钮恢复，写明原因', async () => {
  await open(paths.storage(), { latest: release, ready });
  await button('重启更新');
  server.world.answers.restartUpdate = { fail: { status: 0, code: 'network_error', message: '连不上' } };
  await userEvent.click(await button('重启更新'));
  await waitFor(() => expect(place.strip()?.textContent).toContain('没连上，还没有开始。再点一次。'), LONG);
  server.world.answers.restartUpdate = {
    fail: { status: 502, code: 'update_start_failed', message: '更新程序没有启动。什么都没动，再试一次。' },
  };
  await userEvent.click(await button('重启更新'));
  await waitFor(() => expect(place.strip()?.textContent).toContain('更新程序没有启动'), LONG);
  delete server.world.answers.restartUpdate;
  await userEvent.click(await button('重启更新'));
  await waitFor(() => expect(strip()).toBe('正在做重启前的检查'), LONG);
});

for (const [api, versions, says] of [
  ['没变', NEXT, '你改的提示词还没保存。先保存，再刷新。'],
  ['变了', NEXT_API, '你改的提示词还没保存，现在保存不了。先复制要留的内容，再刷新。'],
] as const)
  test(`正在改提示词的网页（接口版本${api}）：先催着保存，更新后不自己刷新，等用户点`, async () => {
    await open(v1.prompt('merge'), { latest: release, ready });
    const input = await canvas().findByRole('textbox', { name: '内容' }, LONG);
    await userEvent.click(input);
    await userEvent.keyboard('只合并我说的那几个');
    await waitFor(
      () => expect(place.strip()?.textContent).toContain('这个网页上有没保存的提示词，先保存再重启。'),
      LONG,
    );
    // Asked for on a phone.
    tellUpdate(server, { run: run() });
    await waitFor(() => expect(strip()).toBe('马上要重启，请现在保存提示词'), LONG);
    stopServer(server);
    await waitFor(() => expect(updateWatch.quiet).toBe(true), LONG);
    startServer(server, { current: '1.4.0', ready: null, latest: null, run: run({ state: 'succeeded' }) }, versions);
    await updateClock.pass(4);
    await waitFor(() => expect(place.strip()?.textContent).toContain(says), LONG);
    expect(strip()).toBe(
      api === '没变' ? '已更新到 1.4.0，这个网页还要刷新一次' : 'Vibench 已经是 1.4.0，这个网页还要刷新一次',
    );
    expect(server.reloads).toBe(0);
    expect(input.textContent).toContain('只合并我说的那几个');
    if (api === '没变') {
      // Saved, it still waits for the user.
      const undo = await canvas().findAllByRole<HTMLButtonElement>('button', { name: '撤销修改' }, LONG);
      await userEvent.click(undo.find((each) => !each.disabled)!);
      await waitFor(() => expect(place.strip()?.textContent).toContain('没发出的内容会先存好，刷新后还在。'), LONG);
      expect(server.reloads).toBe(0);
    }
    await userEvent.click(await button('刷新'));
    await waitFor(() => expect(server.reloads).toBe(1), LONG);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    expect(unsavedEdits.letGo).toBe(true);
  });

test('换不回去、新版本照常开着：从头到尾没有写过「已更新到 1.4.0」', async () => {
  const seen = new Set<string>();
  await open(WORK, { latest: release, ready, run: run({ step: 'restarting' }) });
  const look = new MutationObserver(() => seen.add(strip() ?? ''));
  look.observe(document.body, { childList: true, subtree: true, characterData: true });
  await waitFor(() => expect(strip()).toBe('正在更新到 1.4.0，马上自动连上'), LONG);
  stopServer(server);
  await updateClock.pass(4);
  const stuck = run({
    state: 'failed',
    step: 'reverting',
    finishedAt: Date.now(),
    failure: { code: 'start_server', outcome: 'stuck', message: '换回 1.3.1 没有成功，现在先用 1.4.0 运行。' },
  });
  const blocked = {
    code: 'unfinished',
    message: '上次的更新没有正常结束，要先处理它。',
    command: '~/.vibench/bin/vibench upgrade --recover',
  };
  startServer(server, { current: '1.4.0', ready: null, latest: null, run: stuck, blocked } as Partial<UpdateStatus>);
  await updateClock.pass(4);
  await waitFor(() => expect(strip()).toBe('更新没有正常结束，现在运行的是 1.4.0'), LONG);
  look.disconnect();
  expect([...seen].filter((title) => title.includes('已更新到'))).toEqual([]);
});

test('过了时限没连上，写明去哪里看；连上后自己恢复', async () => {
  await open(WORK, { latest: release, ready, run: run({ step: 'restarting' }) });
  await waitFor(() => expect(strip()).toContain('正在更新到'), LONG);
  stopServer(server);
  await updateClock.pass(160);
  await waitFor(() => expect(strip()).toBe('更新后一直没有连上'), LONG);
  startServer(server, {
    current: '1.4.0',
    ready: null,
    latest: null,
    run: run({ state: 'succeeded', finishedAt: Date.now() }),
  });
  await updateClock.pass(4);
  await waitFor(() => expect(strip()).toBe('已更新到 1.4.0'), LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
});

test('登录页不问也不提示，只在重启期间说一句', async () => {
  await open(paths.login(), { latest: release, ready });
  await canvas().findByRole('button', { name: '登录' }, LONG);
  expect([place.strip(), place.chip(), place.dot()]).toEqual([null, null, null]);
  stopServer(server, 'updating');
  await updateClock.pass(4);
  await waitFor(() => expect(strip()).toBe('正在更新 Vibench，马上自动连上'), LONG);
  expect(within(place.strip()!).queryAllByRole('button')).toEqual([]);
  startServer(server, { current: '1.4.0' });
  await updateClock.pass(4);
  await waitFor(() => expect(place.strip()).toBeNull(), LONG);
});

test('最窄的手机：等重启和下载时页头都放得下', async () => {
  for (const url of [paths.deck(), paths.phoneHome(), paths.deck('p-vibench'), WORK, paths.storage()]) {
    await open(url, { latest: release, ready }, [320, 640]);
    localStorage.setItem('vibench.update.v1', JSON.stringify({ asked: `1.4.0@${ready.downloadedAt}` }));
    updateMarks.follow({ key: 'vibench.update.v1' });
    await waitFor(() => expect(place.chip()?.innerText.trim()).toBe('等重启'), LONG);
    fits(true);
  }
});

test('面板开着时窗口跨过手机的宽度，还是同一个面板，再拉宽也一样', async () => {
  await open(paths.deck(), { latest: release });
  await openMenu();
  await userEvent.click(await canvas().findByRole('menuitem', { name: /可以更新到 1\.4\.0/ }, LONG));
  const panel = await named('Vibench 1.4.0 可以更新');
  for (const [width, height] of [PHONE, DESKTOP]) {
    await page.viewport(width, height);
    // The page behind it has changed over to the other layout.
    const bar = () => document.querySelector('.ph-bot');
    await waitFor(() => expect(bar() !== null).toBe(width === PHONE[0]), LONG);
    expect(place.panel()).toBe(panel);
  }
});
