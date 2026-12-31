import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { demoAnswer } from '@/storybook/coordinator/work-demo.ts';
import {
  answerDrafts,
  coordinatorDrafts,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { ASKING_ID, askingCoordinator } from '@/storybook/scenes/coordinator-questions.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// A link to a layer of the phone's work page (a notification, a row of the home page) draws the layer at once and
// gives the browser its two entries meanwhile: the work page, and the layer over it (use-mobile-work.ts). What is
// pressed before the page is drawn for the second one must not be lost, nor count from the wrong entry.
//
// The router is real; only what it tells the page is held back here, which keeps that moment for as long as a test
// needs it. On a page it lasts 6 to 70 ms.

const LONG = { timeout: 4000 };
const HOME = paths.coordinators();
const WORK = paths.coordinator(ASKING_ID);
const QUESTION = paths.coordinator(ASKING_ID, { target: { kind: 'question', n: 2 } });
const WORKER = `${WORK}?worker=search-api`;

let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;
let drawing: ReturnType<typeof holdDrawing>;

/** Holds back every location the router has from the first that `from` picks. */
function holdDrawing(from: (url: string) => boolean) {
  const subscribe = router.subscribe.bind(router);
  let holding = true;
  let held: (() => void)[] = [];
  router.subscribe = (draw) =>
    subscribe((state, options) => {
      const { pathname, search } = state.location;
      if (holding && (held.length || from(pathname + search))) held.push(() => draw(state, options));
      else draw(state, options);
    });
  /** Draws what was held back so far; what comes next is held back again. */
  const step = () => {
    const now = held;
    held = [];
    for (const draw of now) draw();
  };
  return {
    held: () => held.length > 0,
    step,
    /** From here on the page is drawn as it always is. */
    release: () => {
      holding = false;
      step();
    },
    /** Whatever the router has from here on is held back. */
    hold: () => {
      holding = true;
      from = () => true;
    },
  };
}

function askingWorld() {
  const record = askingCoordinator();
  const { work } = record.demo;
  // Q2 was asked for a Worker: its tray leads to that Worker, and to the Coordinator's reply of the same turn.
  work.questions = work.questions.map((each) => (each.n === 2 ? { ...each, forWorker: 'search-api' } : each));
  return coordinatorWorld({ coordinators: [record] });
}

/** The app at `url`, opened over the home page; the drawing is held back from the work page's own entry on. */
async function openApp(strict: boolean, url: string) {
  await page.viewport(390, 844);
  server.reset(askingWorld());
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  router = createMemoryRouter(routes, { initialEntries: url === HOME ? [HOME] : [HOME, url] });
  drawing = holdDrawing((at) => at === WORK);
  const app = (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider initial="light">
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  );
  root.render(strict ? <StrictMode>{app}</StrictMode> : app);
  return within(host);
}
type Canvas = Awaited<ReturnType<typeof openApp>>;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
  answerDrafts.clearAll();
});

const at = () => router.state.location.pathname + router.state.location.search;

/** The work page is there with nothing over it. */
async function onWorkPage(canvas: Canvas) {
  await waitFor(() => {
    expect(canvas.queryByRole('dialog', { name: '答题' })).toBeNull();
    expect(canvas.queryByRole('button', { name: '关闭Worker' })).toBeNull();
    expect(canvas.getByRole('button', { name: '返回' })).toBeVisible();
  }, LONG);
  expect(at()).toBe(WORK);
}

/** What the browser's back button goes through from here, the first page last. */
async function behind() {
  const seen: string[] = [];
  for (let key = ''; key !== router.state.location.key && seen.length < 6; ) {
    key = router.state.location.key;
    await router.navigate(-1);
    await new Promise((resolve) => setTimeout(resolve));
    await waitFor(() => expect(router.state.navigation.state).toBe('idle'), LONG);
    if (key !== router.state.location.key) seen.push(at());
  }
  return seen;
}

const LAYERS = [
  { layer: '答题层', url: QUESTION, close: '收起' },
  { layer: 'Worker 层', url: WORKER, close: '关闭Worker' },
] as const;

for (const [name, strict] of [
  ['开发模式（StrictMode）', true],
  ['构建出的页面', false],
] as const)
  describe(name, () => {
    for (const { layer, url, close } of LAYERS) {
      const presses = {
        Escape: () => userEvent.keyboard('{Escape}'),
        [`「${close}」`]: (canvas: Canvas) => userEvent.click(canvas.getByRole('button', { name: close })),
      };
      for (const [how, press] of Object.entries(presses)) {
        test(`${layer}一画出来就按 ${how}：关上，停在工作页`, async () => {
          const canvas = await openApp(strict, url);
          await canvas.findByRole('button', { name: close }, LONG);
          await press(canvas);
          drawing.release();
          await onWorkPage(canvas);
          expect(await behind()).toEqual([HOME]);
        });
      }
    }

    test('答题层一画出来就连按两次 Escape：只关一次，仍停在工作页', async () => {
      const canvas = await openApp(strict, QUESTION);
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.keyboard('{Escape}');
      await userEvent.keyboard('{Escape}');
      drawing.release();
      await onWorkPage(canvas);
      expect(await behind()).toEqual([HOME]);
    });

    test('答题层一画出来就按 Escape，层还没退下时再按一次：仍停在工作页', async () => {
      const canvas = await openApp(strict, QUESTION);
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.keyboard('{Escape}');
      // Now drawn for the layer's own entry, and the browser already back from it: not drawn yet.
      drawing.step();
      await waitFor(() => expect(drawing.held()).toBe(true), LONG);
      expect(canvas.getByRole('dialog', { name: '答题' })).toBeVisible();
      await userEvent.keyboard('{Escape}');
      drawing.release();
      await onWorkPage(canvas);
      expect(await behind()).toEqual([HOME]);
    });

    // The rest are asked of the development page alone, the stricter of the two: its effects run twice.
    test.runIf(strict)('答题层一画出来就按 Escape，这组题同时在别处答完：只关一次，仍停在工作页', async () => {
      const canvas = await openApp(strict, QUESTION);
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.keyboard('{Escape}');
      const { askedEntry } = server.world.coordinators![0]!.demo.work.questions[1]!;
      playCoordinator(server, ASKING_ID, (demo) => demoAnswer(demo, askedEntry, [{ n: 2, option: '是' }]));
      drawing.step();
      await waitFor(() => expect(drawing.held()).toBe(true), LONG);
      // The page closes a tray whose group is over by itself, in an effect of the drawing that says so.
      await canvas.findByRole('button', { name: '这组问题已结束，回到进展' }, LONG);
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      drawing.release();
      await onWorkPage(canvas);
      expect(await behind()).toEqual([HOME]);
    });

    test.runIf(strict)('答题层一画出来就按 Escape，紧接着点开另一条通知：新打开的层不会被关掉', async () => {
      const canvas = await openApp(strict, QUESTION);
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.keyboard('{Escape}');
      await router.navigate(WORKER);
      drawing.release();
      await waitFor(() => expect(router.state.location.state?.layers).toEqual(['worker']), LONG);
      expect(await canvas.findByRole('button', { name: '关闭Worker' }, LONG)).toBeVisible();
      await userEvent.click(canvas.getByRole('button', { name: '关闭Worker' }));
      await onWorkPage(canvas);
    });

    test.runIf(strict)('从工作页里点开的答题层，关上之前连按两次 Escape：仍停在工作页', async () => {
      const canvas = await openApp(strict, WORK);
      drawing.release();
      await canvas.findByRole('main', { name: 'Thread' }, LONG);
      const answer = () => mounted!.host.querySelector('.mob-need') ?? expect.fail('nothing to answer yet');
      await userEvent.click(await waitFor(answer, LONG));
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      drawing.hold();
      await userEvent.keyboard('{Escape}');
      await userEvent.keyboard('{Escape}');
      drawing.release();
      await onWorkPage(canvas);
      expect(await behind()).toEqual([HOME]);
    });

    test.runIf(strict)('从待处理点进答题层，马上点「返回」：回到列表', async () => {
      const canvas = await openApp(strict, HOME);
      await userEvent.click(await canvas.findByRole('tab', { name: /待处理/ }, LONG));
      await userEvent.click(await canvas.findByRole('link', { name: /高亮/ }, LONG));
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.click(canvas.getByRole('button', { name: '返回' }));
      drawing.release();
      await canvas.findByRole('tab', { name: /待处理/, selected: true }, LONG);
      expect(at()).toBe(HOME);
      expect(await behind()).toEqual([]);
    });

    test.runIf(strict)('答题层一画出来就点「查看完整消息」：到那条回复，下面不多留一页', async () => {
      const canvas = await openApp(strict, QUESTION);
      await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.click(canvas.getByRole('button', { name: '查看完整消息' }));
      await waitFor(() => expect(canvas.getByRole('button', { name: '查看完整消息' })).toBeEnabled(), LONG);
      drawing.release();
      const reply = server.world.coordinators![0]!.demo.work.entries.length;
      await waitFor(() => expect(at()).toBe(`${WORK}?reply=${reply}`), LONG);
      expect(await behind()).toEqual([HOME]);
    });

    test.runIf(strict)('答题层一画出来就点开 Worker：关上 Worker 回到工作页', async () => {
      const canvas = await openApp(strict, QUESTION);
      const tray = await canvas.findByRole('dialog', { name: '答题' }, LONG);
      await userEvent.click(within(tray).getByRole('button', { name: /search-api/ }));
      drawing.release();
      await userEvent.click(await canvas.findByRole('button', { name: '关闭Worker' }, LONG));
      await onWorkPage(canvas);
      expect(await behind()).toEqual([HOME]);
    });
  });
