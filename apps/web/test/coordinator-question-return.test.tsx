import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Outlet, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { API_VERSION } from '@vibench/connection/version';
import { paths } from '@/app/paths.ts';
import { noticeEntryUrl } from '@/lib/notice-intent.ts';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import type { World } from '@/storybook/fake-server.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { demoAnswer, demoEnd, demoSend } from '@/storybook/coordinator/work-demo.ts';
import { flag, question } from '@/storybook/coordinator/build.ts';
import { coordinatorDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { sidebarParts } from '@/storybook/sidebar-parts.ts';
import { answeredWorld, ASKING_ID, askingCoordinator, askingWorld } from '@/storybook/scenes/coordinator-questions.ts';
import { coordinatorWorld, queuedWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// Back from home: an explicit target gets a fresh page, a plain return resumes the one left behind.
// What the address names may not be in the cache yet. The app is mounted as main.tsx mounts it, under a
// StrictMode at the root, which runs every effect of a mounting page twice; a story cannot (a
// StrictMode below the root does not). The same walk without it stands for a built page.

const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;

/**
 * The address the page is drawn for, next to it in the same commit. The router has a new one before that:
 * it is drawn as a transition, which every update of the page in between puts off.
 */
function Drawn() {
  return (
    <>
      <output data-drawn-for={useLocation().search} hidden />
      <Outlet />
    </>
  );
}
const drawnFor = () => mounted!.host.querySelector<HTMLElement>('[data-drawn-for]')!.dataset.drawnFor;

async function openApp(world: World, strict: boolean, start: string = paths.deck(), [width, height] = [1440, 900]) {
  await page.viewport(width, height);
  server.reset(world);
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  router = createMemoryRouter([{ element: <Drawn />, children: routes }], { initialEntries: [start] });
  const app = (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  root.render(strict ? <StrictMode>{app}</StrictMode> : app);
  return within(host);
}

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
  localStorage.removeItem(SIDEBAR_KEY);
});

type Canvas = Awaited<ReturnType<typeof openApp>>;

/** Clicks a row of 「待处理」 and returns the Thread's column once the work page is there. */
async function fromHome(canvas: Canvas, row: RegExp) {
  return fromSide(canvas, 'waits', row);
}

/** The same from the list of the Coordinators. */
const fromList = (canvas: Canvas, row: RegExp) => fromSide(canvas, 'coordinators', row);

async function fromSide(canvas: Canvas, tab: 'waits' | 'coordinators', row: RegExp) {
  await atHome(canvas);
  const side = sidebarParts(mounted!.host);
  await waitFor(() => expect(side.tab(tab)).not.toBeNull(), LONG);
  side.tab(tab).click();
  await userEvent.click(await within(side.list()).findByRole('link', { name: row }, LONG));
  return canvas.findByRole('main', { name: 'Thread' }, LONG);
}

const atHome = (canvas: Canvas) => canvas.findByRole('heading', { name: '首页' }, LONG);

/** To the work page with an address naming Q1, as an old link or a bookmark has it. */
async function toFirst(canvas: Canvas) {
  await atHome(canvas);
  await router.navigate(paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 1 } }));
  return canvas.findByRole('main', { name: 'Thread' }, LONG);
}

async function home(canvas: Canvas) {
  await userEvent.click(canvas.getByRole('link', { name: '首页' }));
  await atHome(canvas);
}

const scroller = (thread: HTMLElement) => thread.querySelector<HTMLElement>('.scroll')!;
const below = (scroll: HTMLElement) => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
const offset = (thread: HTMLElement, selector: string) =>
  thread.querySelector(selector)!.getBoundingClientRect().top - scroller(thread).getBoundingClientRect().top;

/** Every frame from here that has the card on the page: where it stands and whether it has the focus. */
function watchCard() {
  const seen: string[] = [];
  let watching = true;
  const tick = () => {
    if (!watching) return;
    const thread = mounted!.host.querySelector<HTMLElement>('main[aria-label="Thread"]:not([data-kept-hidden] *)');
    const card = thread?.querySelector(FIRST);
    if (card) seen.push(`${Math.round(offset(thread!, FIRST))} ${document.activeElement === card}`);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    watching = false;
    return [...new Set(seen)];
  };
}

/** Every notice that something was handled already drawn from here on, even for one frame. */
function watchNotice() {
  const { host } = mounted!;
  const seen = new Set<string>();
  const look = () => {
    for (const each of host.querySelectorAll(
      'main[aria-label="Thread"]:not([data-kept-hidden] *) .th-more[role=status]',
    ))
      seen.add(each.textContent);
  };
  const watch = new MutationObserver(look);
  watch.observe(host, { subtree: true, childList: true, characterData: true });
  return () => {
    look();
    return [...seen];
  };
}

/** The Questions waiting and a Flag that blocks. */
function flaggedWorld(): World {
  const record = askingCoordinator();
  record.demo.work.flags = [flag(1, 'SQLite 版本不明', { blocking: true })];
  return coordinatorWorld({ coordinators: [record] });
}

/** The card has the focus and stands 24 px under the top of the Thread's view, both at once. */
async function onCard(thread: HTMLElement) {
  const card = await within(thread).findByRole('region', { name: '问题组 Q1' }, LONG);
  await waitFor(() => expect(document.activeElement).toBe(card), LONG);
  await frames();
  expect(Math.abs(offset(thread, FIRST) - 24)).toBeLessThanOrEqual(1);
  expect(below(scroller(thread))).toBeGreaterThan(24);
  return card;
}

const FIRST = '[aria-label="问题组 Q1"]';

for (const [name, strict] of [
  ['开发模式（StrictMode）', true],
  ['构建出的页面', false],
] as const)
  describe(name, () => {
    test('回首页再去同一道答过的题：卡和焦点一起落定，停在末尾、停在中间离开都一样', async () => {
      const canvas = await openApp(answeredWorld(), strict);
      await onCard(await toFirst(canvas));
      for (const leftAt of ['end', 'middle'] as const) {
        const scroll = scroller(canvas.getByRole('main', { name: 'Thread' }));
        scroll.scrollTop = leftAt === 'end' ? scroll.scrollHeight : (scroll.scrollHeight - scroll.clientHeight) / 2;
        await frames();
        await home(canvas);
        const frameStates = watchCard();
        const thread = await toFirst(canvas);
        const card = await onCard(thread);
        // No frame shows the card elsewhere first, or there without the focus.
        expect(frameStates()).toEqual(['24 true']);
        // A reader brought to a card is not pulled to the end by what arrives after it.
        playCoordinator(server, ASKING_ID, (demo) => demoSend(demo, `离开时${leftAt}`));
        await within(thread).findByText(`离开时${leftAt}`, undefined, LONG);
        await frames();
        expect(document.activeElement).toBe(card);
        expect(Math.abs(offset(thread, FIRST) - 24)).toBeLessThanOrEqual(1);
      }
    });

    test('点开问题的通知：经通知入口到那一组的回答卡，再去首页', async () => {
      const target = { kind: 'coordinator' as const, coordinatorId: ASKING_ID, focus: { kind: 'question' as const, n: 1 } };
      const canvas = await openApp(answeredWorld(), strict, noticeEntryUrl({ host: 'local', version: API_VERSION, target }));
      const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
      expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
        paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 1 } }),
      );
      await onCard(thread);
      await home(canvas);
      expect(router.state.location.pathname).toBe(paths.deck());
    });

    test('手机上点开待答组的通知：答题层打开、正是那一组；返回到列表', async () => {
      // Q2 waits, a group of its own (the scene asks Q2–Q4 one call each); the notice names the group's first.
      const target = { kind: 'coordinator' as const, coordinatorId: ASKING_ID, focus: { kind: 'question' as const, n: 2 } };
      const entry = noticeEntryUrl({ host: 'local', version: API_VERSION, target });
      const canvas = await openApp(askingWorld(), strict, entry, [390, 844]);
      const tray = await canvas.findByRole('dialog', { name: '答题' }, LONG);
      expect(`${router.state.location.pathname}${router.state.location.search}`).toBe(
        paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 2 } }),
      );
      // That group alone, on its Question: none of the others waiting.
      expect(await within(tray).findByRole('region', { name: 'Question Q2' }, LONG)).toBeTruthy();
      const tabs = within(within(tray).getByRole('navigation', { name: '选择题目' })).getAllByRole('button', { name: /^Q\d$/ });
      expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-current')])).toEqual([['Q2', 'step']]);
      // Closing the tray leaves the work page under it; its back button goes to the list of every Coordinator.
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(canvas.queryByRole('dialog', { name: '答题' })).toBeNull(), LONG);
      expect(router.state.location.pathname).toBe(paths.coordinator(ASKING_ID));
      await userEvent.click(canvas.getByRole('button', { name: '返回' }));
      await canvas.findByRole('tab', { name: /^Coordinators/, selected: true }, LONG);
      expect(router.state.location.pathname).toBe(paths.coordinators());
    });

    test('缓存里还没有地址指的那题：读回来再打开它的面板', async () => {
      const canvas = await openApp(answeredWorld(), strict);
      await onCard(await toFirst(canvas));
      await home(canvas);
      // Asked while the page was away: the cached overview knows nothing of Q5.
      playCoordinator(server, ASKING_ID, (demo) => ({
        ...demo,
        work: {
          ...demo.work,
          questions: [...demo.work.questions, question(5, '日志留几天？', { askedEntry: 9000 })],
        },
      }));
      // The new overview is held until the page has been drawn from the cache without Q5.
      server.world.answers.getCoordinator = { holdResponse: true };
      const thread = await fromHome(canvas, /日志留几天/);
      await waitFor(() => expect(server.responseHeld('getCoordinator')).toBe(true), LONG);
      await frames();
      expect(within(thread).queryByRole('region', { name: '回答问题' })).toBeNull();
      expect(within(thread).queryByText(/已经(回答|取消|提交)/)).toBeNull();
      delete server.world.answers.getCoordinator;
      server.releaseResponse('getCoordinator');
      const panel = await within(thread).findByRole('region', { name: '回答问题' }, LONG);
      expect(await within(panel).findByRole('region', { name: 'Question Q5' }, LONG)).toBeTruthy();
    });

    test('进来时还等着的题，自己答完：地址里的题号去掉，不提示，Worker 留着；再点开旧通知才说已经回答过了', async () => {
      const canvas = await openApp(askingWorld(), strict, `${paths.coordinator(ASKING_ID)}?question=1&worker=search-api`);
      const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
      const told = watchNotice();
      const panel = await within(thread).findByRole('region', { name: '回答问题' }, LONG);
      await userEvent.click(await within(panel).findByRole('button', { name: /trigram/ }, LONG));
      expect(router.state.location.search).toBe('?question=1&worker=search-api');
      await userEvent.click(within(panel).getByRole('button', { name: '提交' }));
      // Asking for Q1 again before the page is drawn without it is not coming anew: it never left.
      await waitFor(() => expect(drawnFor()).toBe('?worker=search-api'), LONG);
      expect(within(thread).queryByRole('region', { name: '回答问题' })).toBeNull();
      expect(told()).toEqual([]);

      await router.navigate(paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 1 } }));
      const notice = await within(thread).findByText('Q1 已经回答过了', undefined, LONG);
      await userEvent.click(within(notice).getByRole('button', { name: '关闭' }));
      await waitFor(() => expect(router.state.location.search).toBe(''), LONG);
      expect(told()).toEqual(['Q1 已经回答过了关闭']);
    });

    test('进来时还等着，别处答完、Flag 关了、Coordinator 结束了：都只去掉地址里的目标', async () => {
      const canvas = await openApp(flaggedWorld(), strict, paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 1 } }));
      const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
      const told = watchNotice();
      await within(thread).findByRole('region', { name: '回答问题' }, LONG);
      const asked = server.world.coordinators![0]!.demo.work.questions[0]!.askedEntry;
      playCoordinator(server, ASKING_ID, (demo) => demoAnswer(demo, asked, [{ n: 1, option: 'trigram' }]));
      await waitFor(() => expect(router.state.location.search).toBe(''), LONG);

      await router.navigate(paths.coordinator(ASKING_ID, { target: { kind: 'flag', n: 1 } }));
      await within(document.body).findByRole('dialog', { name: 'Flag F1' }, LONG);
      playCoordinator(server, ASKING_ID, (demo) => ({
        ...demo,
        work: { ...demo.work, flags: demo.work.flags.map((each) => ({ ...each, status: 'closed' as const })) },
      }));
      await waitFor(() => expect(router.state.location.search).toBe(''), LONG);
      // Read to the end: what became of it is said where it is being read.
      const flag = within(document.body).getByRole('dialog', { name: 'Flag F1' });
      expect(flag.textContent).toContain('已关闭');
      await userEvent.click(within(flag).getByRole('button', { name: '关闭详情' }));

      await router.navigate(paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 2 } }));
      await within(thread).findByRole('region', { name: 'Question Q2' }, LONG);
      playCoordinator(server, ASKING_ID, (demo) => demoEnd(demo));
      await waitFor(() => expect(router.state.location.search).toBe(''), LONG);
      await frames();
      expect(router.state.location.pathname).toBe(paths.coordinator(ASKING_ID));
      expect(told()).toEqual([]);
    });

    test('缓存里那题还等着、读回来已经答过：算进来时已处理，写明是哪题', async () => {
      const canvas = await openApp(askingWorld(), strict, paths.coordinator(ASKING_ID));
      await canvas.findByRole('main', { name: 'Thread' }, LONG);
      await within(canvas.getByRole('main', { name: 'Thread' })).findByRole('group', { name: '等你回答' }, LONG);
      await home(canvas);
      // Answered elsewhere while the page is away: its cache still has Q1 waiting.
      const asked = server.world.coordinators![0]!.demo.work.questions[0]!.askedEntry;
      playCoordinator(
        server,
        ASKING_ID,
        (demo) => demoAnswer(demo, asked, [{ n: 1, option: 'trigram' }]),
        { quiet: true },
      );
      server.world.answers.getCoordinator = { holdResponse: true };
      const thread = await toFirst(canvas);
      await waitFor(() => expect(server.responseHeld('getCoordinator')).toBe(true), LONG);
      // How far the user read is written into the cached overview meanwhile: that is not reading it again.
      await sync.coordinators.markRead(ASKING_ID, server.world.coordinators![0]!.demo.work.entries.length);
      await frames();
      delete server.world.answers.getCoordinator;
      server.releaseResponse('getCoordinator');
      await within(thread).findByText('Q1 已经回答过了', undefined, LONG);
      expect(router.state.location.search).toBe('?question=1');
    });

    // These two are asked of the development page alone, the stricter of the two: its effects run twice.
    test.runIf(strict)('回到工作页、没点哪一题：留在读到的题，滚到末尾再回来才跟着新内容走', async () => {
      const canvas = await openApp(answeredWorld(), strict);
      const first = await toFirst(canvas);
      await onCard(first);
      await home(canvas);
      const returned = await fromList(canvas, /要你定几件事/);
      expect(returned).toBe(first);
      await frames();
      expect(Math.abs(offset(returned, FIRST) - 24)).toBeLessThanOrEqual(1);
      scroller(returned).scrollTop = scroller(returned).scrollHeight;
      await frames();
      await home(canvas);
      const thread = await fromList(canvas, /要你定几件事/);
      expect(thread).toBe(first);
      await waitFor(() => expect(below(scroller(thread))).toBeLessThanOrEqual(2), LONG);
      playCoordinator(server, ASKING_ID, (demo) => demoSend(demo, '末尾的新一句'));
      await within(thread).findByText('末尾的新一句', undefined, LONG);
      await frames();
      expect(below(scroller(thread))).toBeLessThanOrEqual(2);
    });

    test('停在末尾的人点靠近末尾的回答：视图动不了，焦点到组卡，之后的新内容照样跟', async () => {
      const canvas = await openApp(askingWorld(), strict);
      const thread = await fromList(canvas, /要你定几件事/);
      // The last card of the last turn: with the view at the end there is nowhere further to scroll.
      const last = await within(thread).findByRole('region', { name: '问题组 Q4' }, LONG);
      const scroll = scroller(thread);
      await page.viewport(1440, 1400);
      await waitFor(() => expect(below(scroll)).toBeLessThanOrEqual(2), LONG);
      await frames();
      const at = scroll.scrollTop;
      const asked = server.world.coordinators![0]!.demo.work.questions[3]!.askedEntry;
      playCoordinator(server, ASKING_ID, (demo) => demoAnswer(demo, asked, [{ n: 4, option: '是' }]));
      // Everything the answer brought is drawn and its scrolls are done: nothing is left to move the view.
      const note = await within(thread).findByRole('button', { name: /^回答 Q4/ }, LONG);
      await frames();
      await waitFor(() => expect(below(scroll)).toBeLessThanOrEqual(2), LONG);
      await userEvent.click(note);
      await waitFor(() => expect(document.activeElement).toBe(last), LONG);
      await frames();
      expect(below(scroll)).toBeLessThanOrEqual(2);
      expect(scroll.scrollTop).toBeGreaterThanOrEqual(at);
      playCoordinator(server, ASKING_ID, (demo) => demoSend(demo, '再补一句'));
      await within(thread).findByText('再补一句', undefined, LONG);
      await frames();
      expect(below(scroll)).toBeLessThanOrEqual(2);
    });

    test.runIf(strict)('「Coordinator 停下了」同样：第二次从首页进来，停下的那一块仍在视口里', async () => {
      const canvas = await openApp(queuedWorld(), strict);
      const inView = async (thread: HTMLElement) => {
        await within(thread).findByRole('article', { name: '第 1 块' }, LONG);
        await waitFor(() => {
          const view = scroller(thread).getBoundingClientRect();
          const block = thread.querySelector('[data-block="1"]')!.getBoundingClientRect();
          expect(block.bottom).toBeGreaterThan(view.top);
          expect(block.top).toBeLessThan(view.bottom);
        }, LONG);
        await frames();
        expect(offset(thread, '[data-block="1"]')).toBeGreaterThan(-1);
      };
      await inView(await fromHome(canvas, /Coordinator 停下了/));
      await home(canvas);
      expect(router.state.location.pathname).toBe(paths.deck());
      await inView(await fromHome(canvas, /Coordinator 停下了/));
    });
  });
