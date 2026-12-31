import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { fireEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { PLANS_ID, plansWorld } from '@/storybook/scenes/coordinator-plan-page.ts';
import '@/index.css';

// The viewer opened on the desktop, and the window made as narrow as a phone and wide again: it stays open, at the same
// file, with what is being written. A story cannot change the size of its window.

const LONG = { timeout: 5000 };
let mounted: { root: Root; host: HTMLElement } | undefined;

const wide = () => page.viewport(1200, 860);
const narrow = () => page.viewport(390, 844);
const body = within(document.body);
const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
const shown = () => waitFor(() => expect(viewer()?.querySelector('.ap-main')).toBeVisible(), LONG);
const gone = () => waitFor(() => expect(viewer()).toBeNull(), LONG);
/** Long enough for what a change of the width sets going to have happened. */
const settled = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 50))));

beforeEach(async () => {
  await wide();
  server.reset(plansWorld('one'));
  keepOpen('components');
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [paths.coordinator(PLANS_ID)] });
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
  await openFile();
});

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  keepOpen();
});

async function openFile() {
  fireEvent.click(
    await waitFor(() => {
      const row = document.querySelector<HTMLElement>('[data-artifact="A4"]');
      expect(row).not.toBeNull();
      return row!;
    }, LONG),
  );
  await shown();
}

const close = () => fireEvent.click(within(viewer()!).getByRole('button', { name: '关闭' }));

test('在一项上写到一半，拉窄再拉宽，来回两次：查看器一直开着，点开的项和写的字都在', async () => {
  const item = (id: string) => viewer()!.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
  fireEvent.click(within(item('C3')).getByRole('button', { name: /看例子/ }));
  const opened = '你问：某某功能是在哪个 Task 里讨论的？';
  await waitFor(() => expect(item('C3').textContent).toContain(opened), LONG);
  fireEvent.click(within(item('C4')).getByRole('button', { name: /提意见$/ }));
  await userEvent.type(await body.findByRole('textbox', { name: '对这一项的意见' }, LONG), '写到一半');
  for (const size of [narrow, wide, narrow, wide]) {
    await size();
    await settled();
    await shown();
    expect(await body.findByRole('textbox', { name: '对这一项的意见' }, LONG)).toHaveValue('写到一半');
    expect(item('C3').textContent).toContain(opened);
  }
});

test('在 spec 的一段上写到一半，拉窄再拉宽：还是那个文件，写的字都在', async () => {
  fireEvent.click(within(viewer()!).getByRole('button', { name: '查看详细 spec' }));
  const heading = await body.findByRole('heading', { level: 2, name: '三个范围' }, LONG);
  fireEvent.pointerDown(heading, { button: 0 });
  document.getSelection()!.selectAllChildren(heading);
  await waitFor(() => expect(document.getSelection()!.toString()).toBe('三个范围'));
  await settled();
  fireEvent.pointerUp(heading, { button: 0 });
  await waitFor(() => expect(document.querySelector('.an-pick')).not.toBeNull(), LONG);
  fireEvent.click(document.querySelector('.an-pick')!);
  await userEvent.type(await body.findByRole('textbox', { name: '批注' }, LONG), '写到一半');
  for (const [size, box] of [
    [narrow, '.an-sheet'],
    [wide, '.an-pop'],
  ] as const) {
    await size();
    await waitFor(() => expect(document.querySelector(`${box} textarea`)).toHaveValue('写到一半'), LONG);
    expect(viewer()!.querySelector('[data-viewer-head]')!.textContent).toContain('plan/index.md');
  }
});

test('拉窄后点 ×：一次就关掉，拉宽后不再出现，再打开、再拉窄也一样', async () => {
  for (let time = 0; time < 2; time += 1) {
    await narrow();
    await settled();
    await shown();
    close();
    await gone();
    await wide();
    await settled();
    expect(viewer()).toBeNull();
    await openFile();
  }
});

test('拉窄又拉宽后在桌面上关掉，再打开一次、再拉窄：点一次 × 就关掉', async () => {
  await narrow();
  await settled();
  await shown();
  await wide();
  await settled();
  close();
  await gone();
  await openFile();
  await narrow();
  await settled();
  await shown();
  close();
  await gone();
});
for (const [size, resize] of [
  ['桌面', wide],
  ['手机', narrow],
] as const) {
  test(`${size}看图、放大、打开 spec 后返回方案，保留展开的图和滚动位置`, async () => {
    await resize();
    await settled();
    const item = () => within(viewer()!.querySelector<HTMLElement>('[data-item="C2"]')!);
    fireEvent.click(item().getByRole('button', { name: /看图/ }));
    fireEvent.click(await item().findByRole('button', { name: /^看大图/ }, LONG));
    await waitFor(() => expect(document.querySelector('.ap-large-one:not([aria-hidden]) img')).toBeVisible(), LONG);
    fireEvent.click(body.getByRole('button', { name: '关闭大图' }));
    await waitFor(() => expect(document.querySelector('.ap-large')).toBeNull(), LONG);
    const area = viewer()!.querySelector<HTMLElement>('.ap')!;
    area.scrollTop = area.scrollHeight;
    const left = area.scrollTop;
    expect(left).toBeGreaterThan(0);
    fireEvent.click(within(viewer()!).getByRole('button', { name: '查看详细 spec' }));
    await body.findByRole('heading', { level: 2, name: '三个范围' }, LONG);
    fireEvent.click(body.getByRole('button', { name: '返回方案' }));
    await shown();
    expect(item().getByRole('button', { name: /^看大图/ })).toBeVisible();
    expect(area.scrollTop).toBe(left);
  });
}
