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
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { MARKS_ID, marksWorld, PAGE, PICTURE, saying } from '@/storybook/scenes/coordinator-marks.ts';
import '@/index.css';

// The viewer over the work page and on a page of its own (features/coordinator/CoordinatorFileViewer.tsx): it covers
// the page, and Escape closes one thing at a time, the viewer last. The keys are the browser's own, so that what has the
// focus is what gets them. What a web page says of Escape is said here for it: test/build/page-marks-*.test.ts.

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
  keepOpen();
});

async function open(address: string) {
  await page.viewport(1400, 860);
  server.reset(marksWorld());
  keepOpen('components');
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

const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
const shown = async (id: string) => {
  await waitFor(() => expect(viewer()?.querySelector('[data-viewer-head]')?.textContent).toContain(id), LONG);
  return viewer()!;
};
const gone = () => waitFor(() => expect(viewer()).toBeNull(), LONG);
const row = (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-artifact="${id.split('-')[0]}"]`);
    expect(found).not.toBeNull();
    return found!;
  }, LONG);
/** From the list at the left of the work page. */
async function openRow(id: string) {
  await open(paths.coordinator(MARKS_ID));
  await userEvent.click(await row(id));
  return shown(id);
}
const escape = () => userEvent.keyboard('{Escape}');
const asked = () => body.findByRole('alertdialog', undefined, LONG);
/** The field for what is said of the whole file. Its panel is there already for a file with comments. */
async function whole() {
  const held = () => body.queryByRole('textbox', { name: '整体意见' });
  if (!held()) await userEvent.click(within(viewer()!).getByRole('button', { name: '写意见' }));
  const field = await body.findByRole('textbox', { name: '整体意见' }, LONG);
  await userEvent.click(field);
  return field;
}

test('从工作页点开正好盖住右边的页面，没有灰底、边距和圆角；按 Esc 关掉，回到刚才点的那一条', async () => {
  const dialog = await openRow(PICTURE);
  const { left, top, width, height } = dialog.getBoundingClientRect();
  const side = document.querySelector('.sb')!.getBoundingClientRect().width;
  expect([left, top, width, height]).toEqual([side, 0, innerWidth - side, innerHeight]);
  const { borderRadius, borderTopWidth, boxShadow } = getComputedStyle(dialog);
  expect([borderRadius, borderTopWidth, boxShadow]).toEqual(['0px', '0px', 'none']);
  // The sidebar's grip lies over the first few pixels, and still drags.
  expect(document.elementsFromPoint(side + 12, 1)[0]).toSatisfy((top: Element) => dialog.contains(top));
  await escape();
  await gone();
  await waitFor(async () => expect(await row(PICTURE)).toHaveFocus());
});

test('在输入框里按 Esc：只离开输入框，写的字还在；再按才关，有没发的先问；再按只收起那个问题', async () => {
  await openRow(PICTURE);
  const field = await whole();
  await userEvent.type(field, '颜色再深一点');
  expect(field).toHaveFocus();

  // Escape puts away what the input method offers: it says nothing to the viewer.
  fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
  fireEvent.keyDown(field, { key: 'Escape', keyCode: 229 });
  expect(field).toHaveFocus();

  await escape();
  expect(field).not.toHaveFocus();
  // To close it would have asked at once: the next Escape finds nothing asked yet.
  expect(body.queryByRole('alertdialog')).toBeNull();
  expect(field).toHaveValue('颜色再深一点');
  expect(viewer()!.contains(document.activeElement)).toBe(true);

  await escape();
  expect((await asked()).textContent).toContain('先不发也不会丢');
  await escape();
  await waitFor(() => expect(body.queryByRole('alertdialog')).toBeNull(), LONG);
  expect(viewer()).toBeVisible();
});

test('按住 Esc 不放：只算第一下，不接着往下关', async () => {
  await openRow(PICTURE);
  await userEvent.type(await whole(), '颜色再深一点');
  await escape();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape', repeat: true });
  // Had it counted, the question would be there by now, and this Escape would put it away.
  await escape();
  expect((await asked()).textContent).toContain('先不发也不会丢');
});

test('焦点在网页里按 Esc：在标注时先结束标注，再按关掉查看器，有没发的照旧先问', async () => {
  const dialog = await openRow(PAGE);
  const frame = () => dialog.querySelector<HTMLIFrameElement>('.file iframe')!;
  const marking = within(dialog).getByRole('button', { name: '标注' });
  await waitFor(() => expect(marking).toBeEnabled(), LONG);
  await userEvent.click(marking);
  await waitFor(() => expect(marking).toHaveAttribute('aria-pressed', 'true'), LONG);
  saying(frame(), { type: 'escaped' });
  await waitFor(() => expect(marking).toHaveAttribute('aria-pressed', 'false'), LONG);
  expect(viewer()).toBeVisible();

  await userEvent.type(await whole(), '标题太小');
  saying(frame(), { type: 'escaped' });
  await userEvent.click(within(await asked()).getByRole('button', { name: '先不发' }));
  await gone();
});

test('自己的地址打开：有「在新窗口打开」；按 Esc 回到 Coordinator', async () => {
  const router = await open(paths.coordinatorArtifact(MARKS_ID, PICTURE));
  const dialog = await shown(PICTURE);
  expect(within(dialog).getByRole('link', { name: '在新窗口打开' })).toBeVisible();
  await escape();
  await gone();
  expect(router.state.location.search).toBe('');
});
