import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { paste, screenshot } from '@/storybook/pictures.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MODELS, PAGES_ID, pagesWorld, SPEED } from '@/storybook/scenes/coordinator-acceptance-page.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// A picture shown large, or drawn on, has the place of the file it was opened from (features/coordinator/
// PictureDialog.tsx): beside the sidebar, which goes on working, or the whole window. The clicks and keys are the
// browser's own, so that what lies on top is what gets them.

const LONG = { timeout: 5000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;
const { name: windowName } = window;

function close() {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  router.dispose();
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  keepOpen();
  localStorage.removeItem(SIDEBAR_KEY);
  window.name = windowName;
}
afterEach(close);

async function open([width, height] = [1440, 860], artifact = MODELS) {
  await page.viewport(width!, height!);
  const pages = pagesWorld('all');
  server.reset(coordinatorWorld({ ...pages, coordinators: [...appStart().coordinators, ...pages.coordinators!] }));
  keepOpen('components');
  openVersions();
  stream.start();
  router = createMemoryRouter(routes, { initialEntries: [paths.coordinatorArtifact(PAGES_ID, artifact)] });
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
}

const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
const layer = () => document.querySelector<HTMLElement>('.ap-large');
const box = (element: Element) => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return [left, top, right, bottom].map(Math.round);
};
const sheet = () => box(document.querySelector('.mn-sheet')!);
const WINDOW = () => [0, 0, innerWidth, innerHeight];
const onTop = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};
const rowOf = (id: string) => document.querySelector<HTMLElement>(`.sb a[href^="${paths.coordinator(id)}"]`)!;
const escape = () => userEvent.keyboard('{Escape}');
const size = (name: '最大化' | '退出最大化') => body.getByRole('button', { name });
const thumb = () =>
  waitFor(() => {
    expect(viewer()?.querySelector('.ap-main')).toBeTruthy();
    expect(viewer()!.querySelector('.measuring')).toBeNull();
    return within(viewer()!.querySelector<HTMLElement>('[data-item="C1"]')!).getByRole('button', {
      name: /^看大图.*，以前$/,
    });
  }, LONG);

async function openLarge() {
  await userEvent.click(await thumb());
  await waitFor(() => {
    const shown = layer()!.querySelector('.ap-large-one:not([aria-hidden]) img')!;
    expect(shown.getBoundingClientRect().width).toBeGreaterThan(100);
  }, LONG);
  return layer()!;
}
const closed = () => waitFor(() => expect(layer()).toBeNull(), LONG);

/** Puts a picture into the comment on the whole page, and opens it to draw on. */
async function openDrawing() {
  await thumb();
  await userEvent.click(within(viewer()!).getByRole('button', { name: '写意见' }));
  const field = await body.findByRole('textbox', { name: '整体意见' }, LONG);
  paste(field, await screenshot('现在.png'));
  await userEvent.click(await body.findByRole('button', { name: /^看大图，在上面画/ }, LONG));
  const shown = await body.findByRole('dialog', { name: '在图上画' }, LONG);
  return { shown, ink: await within(shown).findByRole('img', { name: '画的线' }, LONG) };
}
const strokes = (ink: Element) => ink.querySelectorAll('g').length;
const drag = (ink: Element) =>
  userEvent.dragAndDrop(ink, ink, { sourcePosition: { x: 20, y: 20 }, targetPosition: { x: 120, y: 90 } });

/** It is over the page, all of it, and nothing of the sidebar; the viewer under it is out of reach. */
function besideTheSidebar(shown: HTMLElement) {
  expect(box(shown)).toEqual(sheet());
  expect(sheet()[0]).toBe(Math.round(document.querySelector('.sb')!.getBoundingClientRect().right));
  expect(onTop(shown)).toBe(true);
  expect(onTop(document.querySelector('.sb-hit')!)).toBe(true);
  expect(viewer()!.closest('[inert]')).not.toBeNull();
}

test('大图：只盖住侧栏右边；关掉后光标回到那张图；文件最大化时盖住整个窗口', async () => {
  await open();
  const opener = await thumb();
  const shown = await openLarge();
  besideTheSidebar(shown);
  await waitFor(() => expect(shown.contains(document.activeElement)).toBe(true));

  // Nothing of the sidebar that goes nowhere closes it, and its edge can be moved.
  await userEvent.click(document.querySelector<HTMLElement>('#sb-tab-waits')!);
  expect(layer()).toBe(shown);
  await page.viewport(1200, 860);
  await waitFor(() => besideTheSidebar(shown));
  await userEvent.click(within(shown).getByRole('button', { name: '现在' }));
  await escape();
  await closed();
  expect(viewer()!.closest('[inert]')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(opener));

  await userEvent.click(size('最大化'));
  expect(box(await openLarge())).toEqual(WINDOW());
  expect(onTop(layer()!)).toBe(true);
  await escape();
  await closed();
  expect(box(viewer()!)).toEqual(WINDOW());
  await userEvent.click(size('退出最大化'));
  besideTheSidebar(await openLarge());
});

test('开着大图点侧栏：待处理里的另一份文件在原处打开，亮着的那个 Coordinator 回到对话，大图都不留下', async () => {
  await open();
  await openLarge();
  // As a row of 待处理 does.
  await router.navigate(paths.coordinatorArtifact(PAGES_ID, SPEED));
  await closed();
  await waitFor(() => expect(viewer()?.querySelector('[data-viewer-head]')?.textContent).toContain(SPEED), LONG);
  expect(viewer()!.closest('[inert]')).toBeNull();

  await router.navigate(paths.coordinatorArtifact(PAGES_ID, MODELS));
  await openLarge();
  await userEvent.click(rowOf(PAGES_ID));
  await closed();
  await waitFor(() => expect(viewer()).toBeNull(), LONG);
  expect(onTop(await body.findByRole('main', { name: 'Thread' }, LONG))).toBe(true);
});

test('在图上画：只盖住侧栏右边，拉窄再拉宽画的还在，合成到图上；最大化时盖住整个窗口', async () => {
  await open();
  const { shown, ink } = await openDrawing();
  besideTheSidebar(shown);
  await drag(ink);
  expect(strokes(ink)).toBe(1);
  await page.viewport(900, 700);
  await waitFor(() => expect(box(shown)).toEqual(WINDOW()));
  await page.viewport(1440, 860);
  await waitFor(() => besideTheSidebar(shown));
  const image = shown.querySelector('.an-drawing-area > img')!;
  await waitFor(() => expect(box(ink)).toEqual(box(image)));
  await drag(ink);
  expect(strokes(ink)).toBe(2);
  const plain = document.querySelector<HTMLImageElement>('.an-held img')!.src;
  await userEvent.click(within(shown).getByRole('button', { name: '好了' }));
  await closed();
  await waitFor(() => expect(document.querySelector<HTMLImageElement>('.an-held img')!.src).not.toBe(plain), LONG);

  await userEvent.click(size('最大化'));
  await userEvent.click(await body.findByRole('button', { name: /^看大图，在上面画/ }, LONG));
  expect(box(await body.findByRole('dialog', { name: '在图上画' }, LONG))).toEqual(WINDOW());
});

test('侧栏旁边放不下、单独窗口、手机：和以前一样盖住整个窗口', async () => {
  await open([900, 860]);
  expect(box(await openLarge())).toEqual(WINDOW());
  close();

  window.name = 'coordinator-test';
  await open();
  expect(box(await openLarge())).toEqual(WINDOW());
  close();

  await open([390, 844]);
  await userEvent.click(
    await waitFor(() => {
      const found = viewer()?.querySelector<HTMLElement>('[data-item="C1"] button[aria-label^="看大图"]');
      expect(found).toBeTruthy();
      return found!;
    }, LONG),
  );
  await waitFor(() => expect(box(layer()!)).toEqual(WINDOW()), LONG);
  expect(layer()!.closest('.mn-viewer')).toBeNull();
});
