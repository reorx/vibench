import { QueryClientProvider } from '@tanstack/react-query';
import { type RefObject, useMemo, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createBrowserRouter, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { useStepBack } from '@/features/coordinator/use-step-back.ts';
import { goOnBack, Markable, usePageMarks } from '@/features/files/markable.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MARKS_ID, marksWorld, PAGE } from '@/storybook/scenes/coordinator-marks.ts';
import '@/index.css';

// Leaving the viewer over the browser's own history, with a prototype in it that goes on by its address
// (kb/plans/2026-12-30-prototype-back/index.md). The page is served at an address of its own (vitest.config.ts), as the
// host's: a blob: page is refused `location.hash = …`. What the script in it does in each engine:
// test/build/page-steps-checks.ts.

const LONG = { timeout: 5000 };
const body = within(document.body);
const PHONE = [390, 800] as const;
const DESKTOP = [1400, 860] as const;
type Way = 'push' | 'link' | 'hash';
const WAYS: Way[] = ['push', 'link', 'hash'];

let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createBrowserRouter>;
let told: { n: number; hash: string; y: number } | undefined;
const listen = ({ data }: MessageEvent) => {
  if (data?.steps) told = data.steps;
};
beforeEach(() => window.addEventListener('message', listen));
afterEach(() => {
  vi.useRealTimers();
  window.removeEventListener('message', listen);
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  router.dispose();
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  keepOpen();
});

const viewer = () => document.querySelector<HTMLElement>('.rv-viewer');
const frame = () => document.querySelector<HTMLIFrameElement>('.rv-body > .file iframe:not([hidden] *)')!;
const button = (name: string | RegExp) => body.findByRole('button', { name }, LONG);
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const here = () => router.state.location;
const state = () => here().state as { layers?: string[]; desk?: boolean; marking?: boolean } | null;

/** The viewer over the work page, come to from the list, with the prototype in it. */
async function open([width, height]: readonly [number, number], address = '/__steps.html') {
  await page.viewport(width, height);
  const world = marksWorld();
  const id = Object.entries(world.coordinatorTexts!).find(([, text]) => text.includes('vibenchMark'))![0];
  world.fileUrls = { ...world.fileUrls, [id]: address };
  server.reset(world);
  keepOpen('components');
  openVersions();
  stream.start();
  window.history.pushState(null, '', paths.coordinators());
  router = createBrowserRouter(routes);
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  mounted = { root: createRoot(host), host };
  mounted.root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await router.navigate(paths.coordinator(MARKS_ID), { state: { fromHome: true } });
  await press(width > 640 ? '去审阅' : `审阅 ${PAGE}`);
  await waitFor(() => expect(frame()).not.toBeNull(), LONG);
  await proto({ ask: true });
}
/** Asks the prototype, and waits for its answer. */
async function proto(asked: { ask?: true; way?: Way; y?: number }, of = frame()) {
  told = undefined;
  await waitFor(() => {
    // Until it is loaded nobody hears.
    if (asked.ask) of.contentWindow!.postMessage(asked, '*');
    expect(told).toBeDefined();
  }, LONG);
  return told!;
}
/** Three steps on, and scrolled some way down. */
async function goOn(way: Way) {
  for (let n = 2; n <= 4; n++) {
    told = undefined;
    frame().contentWindow!.postMessage({ way }, '*');
    await waitFor(() => expect(told?.n).toBe(n), LONG);
  }
  frame().contentWindow!.postMessage({ y: 700 }, '*');
  await waitFor(async () => expect(await proto({ ask: true })).toEqual({ n: 4, hash: '#step-4', y: 700 }), LONG);
}
/** Nothing goes on back any more. */
const still = () => new Promise((done) => setTimeout(done, 120));
async function atWork() {
  await waitFor(() => expect(viewer()).toBeNull(), LONG);
  await still();
  expect(here().pathname).toBe(paths.coordinator(MARKS_ID));
  expect(state()?.layers ?? []).toEqual([]);
}

test.each(WAYS)('手机，原型走三步（%s）：按一次 × 就关掉，回到打开前的地方', async (way) => {
  await open(PHONE);
  await goOn(way);
  await press('关闭');
  await atWork();
});

test.each(WAYS)('手机，走三步（%s）再切到别的文件：按一次系统的返回也关掉', async (way) => {
  await open(PHONE);
  await goOn(way);
  await userEvent.click(document.querySelectorAll('.rv-tab')[1]!);
  await waitFor(() => expect(frame()).toBeNull(), LONG);
  window.history.back();
  await atWork();
});

test.each(WAYS)('手机「电脑宽度」和标注里走三步（%s）：按一次只退出这一层，原型还在那一屏、那个位置，没有重新加载', async (way) => {
  await open(PHONE);
  const held = frame();
  await press('按电脑宽度看');
  await waitFor(() => expect(state()?.desk).toBe(true), LONG);
  await goOn(way);
  const bar = document.querySelector<HTMLElement>('.rv-bar')!;
  await userEvent.click(within(bar).getByRole('button', { name: '返回' }));
  await waitFor(() => expect(state()?.desk).toBeUndefined(), LONG);
  await still();
  expect(state()?.layers).toEqual(['viewer']);
  expect(frame()).toBe(held);
  expect(await proto({ ask: true })).toMatchObject({ n: 4, hash: '#step-4' });

  await press('写意见');
  await press('在页面上标注');
  await waitFor(() => expect(state()?.marking).toBe(true), LONG);
  // What is clicked is being marked, so a link leads nowhere now. The page may still go on by itself.
  frame().contentWindow!.postMessage({ way: way === 'link' ? 'hash' : way }, '*');
  await waitFor(() => expect(told?.n).toBe(5), LONG);
  await press('完成');
  await waitFor(() => expect(state()?.marking).toBeUndefined(), LONG);
  await still();
  expect(state()?.layers).toEqual(['viewer']);
  expect(await proto({ ask: true })).toMatchObject({ n: 5, hash: '#step-5' });
  await press('关闭');
  await atWork();
});

function Layers() {
  const back = useStepBack();
  const steps = useRef<HTMLIFrameElement>(null);
  const markable = useMemo<Markable>(() => ({ page: () => {}, heard: goOnBack, over: () => null }), []);
  return (
    <Markable.Provider value={markable}>
      <button onClick={() => back(2)}>退两层</button>
      {useLocation().pathname > '/a' && <PageIn frame={steps} />}
    </Markable.Provider>
  );
}
function PageIn({ frame }: { frame: RefObject<HTMLIFrameElement | null> }) {
  const shown = usePageMarks(frame);
  return <iframe ref={frame} title="原型" sandbox="allow-scripts" src="/__steps.html" onLoad={shown} />;
}

test('一次退两层，中间隔着原型的步骤：正好到那一层，连按也不多退', async () => {
  window.history.pushState(null, '', '/start');
  router = createBrowserRouter([{ path: '*', element: <Layers /> }]);
  const host = document.createElement('div');
  document.body.append(host);
  mounted = { root: createRoot(host), host };
  mounted.root.render(<RouterProvider router={router} />);
  const steps = () => document.querySelector('iframe')!;
  const on = async (n: number) => {
    told = undefined;
    steps().contentWindow!.postMessage({ way: 'hash' }, '*');
    await waitFor(() => expect(told?.n).toBe(n), LONG);
  };
  await router.navigate('/a');
  await router.navigate('/b');
  await waitFor(() => expect(steps()).not.toBeNull(), LONG);
  await proto({ ask: true }, steps());
  await on(2);
  await router.navigate('/c');
  await on(3);
  await on(4);
  const both = await button('退两层');
  both.click();
  both.click();
  await waitFor(() => expect(here().pathname).toBe('/a'), LONG);
  await still();
  expect(here().pathname).toBe('/a');
});

test.each(WAYS)('电脑，走三步（%s）再切到别的文件：按一次浏览器的返回就离开；正看着原型时也是', async (way) => {
  for (const away of [true, false]) {
    await open(DESKTOP);
    await goOn(way);
    if (away) {
      await userEvent.click(document.querySelectorAll('.rv-tab')[1]!);
      await waitFor(() => expect(frame()).toBeNull(), LONG);
    }
    window.history.back();
    await waitFor(() => expect(here().pathname).toBe(paths.coordinators()), LONG);
    if (!away) break;
    mounted!.root.unmount();
    mounted!.host.remove();
    router.dispose();
  }
});

test('没有标注脚本的网页占了那一步：一秒内再按 × 不多退，之后再按就关掉', async () => {
  await open(PHONE, '/__steps.html?plain');
  told = undefined;
  frame().contentWindow!.postMessage({ way: 'hash' }, '*');
  await waitFor(() => expect(told?.n).toBe(2), LONG);
  vi.useFakeTimers({ toFake: ['Date'] });
  const { key } = here();
  await press('关闭');
  await waitFor(async () => expect((await proto({ ask: true })).hash).toBe(''), LONG);
  vi.advanceTimersByTime(999);
  await press('关闭');
  await still();
  expect(here().key).toBe(key);
  vi.advanceTimersByTime(1);
  await press('关闭');
  await atWork();
});
