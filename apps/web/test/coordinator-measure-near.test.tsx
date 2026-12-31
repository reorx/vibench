import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { readable } from '@/features/coordinator/use-thread-read.ts';
import { routerReply } from '@/storybook/coordinator/build.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import {
  answerDrafts,
  coordinatorDrafts,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { LONG_THREAD_ID as ID, longThreadCoordinator } from '@/storybook/scenes/coordinator-long-thread.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// Keeping the reader's place and reporting how far they read measure only what is near the view
// (kb/plans/2026-12-18-coordinator-page-render-cost.md, T136): the same Thread with about 50 entries read in
// and with about 900, the sizes read (getBoundingClientRect, elementFromPoint) for one scroll, one change of
// the content and one look at what is readable are counted. They do not grow with the Thread.

const LONG = { timeout: 8000 };
/**
 * At most this many sizes read for one scroll or one look, whatever the length of the Thread: with the view at
 * the Thread's end, 8 and 18 (2026-12-18); the old code read 617 and 627 with 900 entries.
 */
const BOUND = 60;
/**
 * And for one change: it sets off the place taken in the commit, again as the browser lays it out, and a report
 * of reading; how many of those fall in the count depends on the frames, so only the bound is the same. 48
 * (2026-12-18); the old code read 1865 with 900 entries.
 */
const CHANGE_BOUND = 150;

const frames = async (n = 3) => {
  for (let i = 0; i < n; i += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
};

let mounted: { root: Root; host: HTMLElement } | undefined;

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

/** Counts the sizes read while `run` goes, its own and what it sets off until it resolves. */
async function sizesRead(run: () => unknown): Promise<{ rects: number; points: number }> {
  const rect = Element.prototype.getBoundingClientRect;
  const point = Document.prototype.elementFromPoint;
  const counted = { rects: 0, points: 0 };
  Element.prototype.getBoundingClientRect = function (this: Element) {
    counted.rects += 1;
    return rect.call(this);
  };
  Document.prototype.elementFromPoint = function (this: Document, x: number, y: number) {
    counted.points += 1;
    return point.call(this, x, y);
  };
  try {
    await run();
  } finally {
    Element.prototype.getBoundingClientRect = rect;
    Document.prototype.elementFromPoint = point;
  }
  return counted;
}

/** The long Thread opened at its end, with its latest page read in, or all of it. */
async function opened(all: boolean) {
  await page.viewport(1440, 900);
  const record = longThreadCoordinator(190);
  const world = coordinatorWorld({ coordinators: [record] });
  world.answers = Object.fromEntries(Object.keys(server.api).map((call) => [call, { delayMs: 0 }]));
  server.reset(world);
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [paths.coordinator(ID)] })} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  const thread = await within(host).findByRole('main', { name: 'Thread' }, LONG);
  const scroll = thread.querySelector<HTMLElement>('.th-scroll')!;
  const first = () => sync.coordinators.thread(ID).segments[0];
  await waitFor(() => expect(first()).toBeDefined(), LONG);
  if (all) while (first()!.from > 1) await sync.coordinators.loadOlder(ID);
  await waitFor(() => expect(scroll.querySelectorAll('[data-anchor]').length).toBeGreaterThan(all ? 600 : 20), LONG);
  await frames();
  scroll.scrollTop = scroll.scrollHeight;
  await frames();
  return scroll;
}

/** One scroll, one new entry and one look at what is readable, each counted. */
async function measured(scroll: HTMLElement) {
  scroll.scrollTop -= 300;
  await frames();
  // The scroll's listeners, as the browser runs them.
  const scrolled = await sizesRead(() => scroll.dispatchEvent(new Event('scroll')));
  const changed = await sizesRead(async () => {
    playCoordinator(server, ID, (demo) => {
      const last = demo.work.entries.at(-1)!;
      return {
        ...demo,
        work: {
          ...demo.work,
          entries: [...demo.work.entries, routerReply(last.seq + 1, last.at, 190, '又补了一句。')],
        },
      };
    });
    await waitFor(() => expect(scroll.textContent).toContain('又补了一句。'), LONG);
    await frames();
  });
  const looked = await sizesRead(() => readable(scroll));
  return { scrolled, changed, looked, anchors: scroll.querySelectorAll('[data-anchor]').length };
}

test('约 50 条和约 900 条：一次滚动、一次读到哪里的检查读尺寸的次数一样；这两项和一次内容变化都不超过固定的数', async () => {
  const small = await measured(await opened(false));
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  const large = await measured(await opened(true));
  // What was drawn differs only by what lies above the view.
  expect(large.anchors).toBeGreaterThan(small.anchors * 10);
  for (const step of ['scrolled', 'looked'] as const) {
    expect.soft(large[step], step).toEqual(small[step]);
    expect.soft(large[step].rects + large[step].points, step).toBeLessThanOrEqual(BOUND);
  }
  for (const { changed } of [small, large])
    expect.soft(changed.rects + changed.points, 'changed').toBeLessThanOrEqual(CHANGE_BOUND);
});

test('往上读到中间时窗口变窄、再变宽、再到手机宽度：看着的那一条一直在原处', async () => {
  const scroll = await opened(true);
  scroll.scrollTop = Math.round(scroll.scrollHeight * 0.6);
  await frames();
  const top = () => scroll.getBoundingClientRect().top;
  const first = [...scroll.querySelectorAll<HTMLElement>('[data-anchor]')].find(
    (mark) => mark.getBoundingClientRect().bottom > top() + 1,
  )!;
  const key = first.dataset.anchor!;
  const offset = () =>
    scroll.querySelector(`[data-anchor="${key}"]`)!.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  const before = offset();
  for (const [width, height] of [
    [1000, 900],
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    await frames();
    await waitFor(() => expect(Math.abs(offset() - before), `${width}×${height}`).toBeLessThanOrEqual(2));
  }
});
