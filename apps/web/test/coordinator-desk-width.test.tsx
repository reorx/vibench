import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fireEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MARKS_ID, marksWorld, PAGE } from '@/storybook/scenes/coordinator-marks.ts';
import '@/index.css';

// 「电脑宽度」 across the phone's breakpoint, and out of it (features/coordinator/use-desk.ts). What it looks like and
// marking in it: the story DeskWidth of CoordinatorMarks.

const LONG = { timeout: 5000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
});

async function open(address: string) {
  await page.viewport(402, 800);
  server.reset(marksWorld());
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [address] });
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
  return router;
}

const button = (name: string | RegExp) => body.findByRole('button', { name }, LONG);
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const viewer = () => document.querySelector<HTMLElement>('.rv-viewer');
const frame = () => document.querySelector<HTMLIFrameElement>('.file iframe:not([hidden] *)')!;
const scroller = () => document.querySelector<HTMLElement>('.rv-desk-scroll')!;
const look = () => document.querySelector('.rv-desk')?.getAttribute('data-look');
const looks = (as: string) => waitFor(() => expect(look()).toBe(as), LONG);

test('转成横屏还在「电脑宽度」里，看的还是那一处，转回来也是；横着退出，才是宽屏的样子。网页一直是同一个', async () => {
  const router = await open(paths.coordinator(MARKS_ID));
  await press(`审阅 ${PAGE}`);
  await press('按电脑宽度看');
  const pick = await button('点一处，放大看那里');
  const held = frame();
  const { left, top, width } = held.getBoundingClientRect();
  await fireEvent.click(pick, { detail: 1, clientX: left + width / 2, clientY: top + 40 });
  await looks('full');
  await waitFor(() => expect(scroller().scrollLeft).toBeCloseTo(640 - 201, -1), LONG);
  const { scrollLeft } = scroller();

  await page.viewport(874, 402);
  await waitFor(() => expect(scroller().scrollLeft).toBeCloseTo(640 - 437, -1), LONG);
  expect(look()).toBe('full');
  expect(await button('缩放')).toBeVisible();
  expect(document.querySelector('.rv-head')).not.toBeVisible();

  await page.viewport(402, 800);
  await waitFor(() => expect(scroller().scrollLeft).toBeCloseTo(scrollLeft, 0), LONG);

  await page.viewport(874, 402);
  await router.navigate(-1);
  await looks('off');
  expect(document.querySelector('.rv-head')).toBeVisible();
  expect(document.querySelector('.rv-bar')).toBeNull();
  expect(frame()).toBe(held);
});

test('按 Esc 先退出「电脑宽度」，再按才关查看器；从里面去 Thread 看发过的意见，查看器关掉，没有多出来的一层', async () => {
  const router = await open(paths.coordinator(MARKS_ID));
  await press(`审阅 ${PAGE}`);
  await press('写意见');
  await userEvent.type(await body.findByRole('textbox', { name: '整体意见' }, LONG), '开关再大一点');
  await press('好了');
  // With others asked for along with it, what is sent goes from Review.
  await press(/^Review/);
  await press(/^Send/);
  await waitFor(() => expect(server.coordinatorWrites.some(({ call }) => call === 'send')).toBe(true), LONG);
  // It goes on to the next, which is no web page.
  await waitFor(() => expect(document.querySelector('.rv-head h3')?.textContent).toContain('读者和馆员能改什么'), LONG);
  expect(body.queryByRole('button', { name: '按电脑宽度看' })).toBeNull();
  await userEvent.click(document.querySelector('.rv-tab')!);

  await press('按电脑宽度看');
  await looks('all');
  await userEvent.keyboard('{Escape}');
  await looks('off');
  expect(viewer()).not.toBeNull();

  await press('按电脑宽度看');
  await looks('all');
  // The page under it, out of reach, has a button of that name too.
  await userEvent.click(within(viewer()!).getByRole('button', { name: /写意见|条意见/ }));
  await press('在 Thread 里看');
  await waitFor(() => expect(viewer()).toBeNull(), LONG);
  const { state } = router.state.location;
  expect(state?.desk).toBeUndefined();
  expect(state?.layers ?? []).toEqual([]);
});
