import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { fireEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { PAGES_ID, pagesWorld, WRAP } from '@/storybook/scenes/coordinator-acceptance-page.ts';
import { CHECK, PLANS_ID, plansWorld, REVISED, SQLITE } from '@/storybook/scenes/coordinator-plan-page.ts';
import '@/index.css';

// The viewer on a page of its own says in its address which file that came along is open, so that a new window and a
// reload show the same one. Each test starts from an address, which a story has only one of.

const LONG = { timeout: 5000 };
const SILENT = 'plan/silent-worker.md';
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

async function open(
  artifact: string,
  file?: string,
  { id = PLANS_ID, world = plansWorld('all'), size = [1280, 860] as [number, number] } = {},
) {
  await page.viewport(...size);
  server.reset(world);
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [paths.coordinatorArtifact(id, artifact, file)] });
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
  const at = () => Object.fromEntries(new URLSearchParams(router.state.location.search));
  return { router, at };
}

const body = within(document.body);
const whole = (heading: string) => body.findByRole('heading', { level: 1, name: heading }, LONG);
const SILENT_HEADING = 'Worker 太久没动静时提醒';
const paged = () =>
  waitFor(() => {
    expect(document.querySelector('.ap-main')).toBeVisible();
    expect(document.querySelector('.an-text:not([hidden] *)')).toBeNull();
  }, LONG);
const tab = async (id: string) => {
  const tabs = await body.findByRole('navigation', { name: '这次请你看的文件' }, LONG);
  fireEvent.click(within(tabs).getByRole('button', { name: new RegExp(id) }));
};

test('按带文件的地址打开：直接是 spec，地址不变；返回方案后地址里没有它，不多一条历史', async () => {
  const { at, router } = await open(REVISED, SILENT);
  await whole(SILENT_HEADING);
  expect(at()).toEqual({ artifact: REVISED, file: SILENT });
  fireEvent.click(await body.findByRole('button', { name: '返回方案' }, LONG));
  await paged();
  await waitFor(() => expect(at()).toEqual({ artifact: REVISED }), LONG);
  expect(router.state.historyAction).toBe('REPLACE');
  // Opened again, it is in the address again.
  fireEvent.click(body.getByRole('button', { name: '查看详细 spec' }));
  await whole(SILENT_HEADING);
  await waitFor(() => expect(at()).toEqual({ artifact: REVISED, file: SILENT }), LONG);
});

test('换版本：另一版有同一个文件就还看它，地址写的是那一版', async () => {
  const { at } = await open(REVISED, SILENT);
  await whole(SILENT_HEADING);
  const trigger = await body.findByRole('button', { name: /换一版/ }, LONG);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  const menu = await body.findByRole('menu', { name: /正在看|这个文件的各版/ }, LONG);
  fireEvent.click(within(menu).getByRole('menuitemradio', { name: /A12-1/ }));
  await waitFor(() => expect(at()).toEqual({ artifact: 'A12-1', file: SILENT }), LONG);
  await waitFor(() => expect(document.querySelector('.an-text:not([hidden] *)')!.textContent).toContain('10 分钟没有新的输出'), LONG);
});

test('换标签：另一份先看它的页，地址里没有文件；换回来还是刚才看的全文', async () => {
  const file = 'plan/coordinator-self-check.md';
  const { at } = await open(CHECK, file);
  await whole('没人管的 Task 和 Flag，到点提醒 Coordinator');
  await tab(SQLITE);
  await waitFor(() => expect(at()).toEqual({ artifact: SQLITE }), LONG);
  await paged();
  await tab(CHECK);
  await whole('没人管的 Task 和 Flag，到点提醒 Coordinator');
  await waitFor(() => expect(at()).toEqual({ artifact: CHECK, file }), LONG);
});

test('地址里的文件这一版没有：打开主文件，不报错，地址里去掉它', async () => {
  const { at } = await open(REVISED, 'plan/../../nothing.md');
  await paged();
  await waitFor(() => expect(at()).toEqual({ artifact: REVISED }), LONG);
  expect(body.queryByRole('alert')).toBeNull();
});

/** From the last line of a result page to the reply that says how it was checked, in the Worker's session. */
const toReply = async () => {
  fireEvent.click(await body.findByRole('button', { name: 'label-wrap-check 的回复' }, LONG));
  await waitFor(() => {
    const lit = document.querySelector('.session-scroll [data-lit]');
    expect(lit?.textContent).toContain('没验的');
    const [reply, pane] = [lit!, lit!.closest('.session-scroll')!].map((each) => each.getBoundingClientRect());
    expect(Math.abs(reply!.top - pane!.top - 16)).toBeLessThan(2);
  }, LONG);
};
const pages = { id: PAGES_ID, world: pagesWorld('quiet') };
const threadLit = () => expect(document.querySelector('.th [data-lit]')?.textContent).toContain('独立验证通过');

test('单独打开的结果页，点「的回复」：Thread 停在那一条，右栏打开那个 Worker、停在全文；地址里不留回合', async () => {
  const { at } = await open(WRAP, undefined, pages);
  await toReply();
  await waitFor(threadLit, LONG);
  await waitFor(() => expect(at()).toEqual({ worker: 'label-wrap-check', workerSession: '1' }), LONG);
});

test('手机上点「的回复」：打开 Worker 的会话、停在全文；返回后 Thread 停在那一条', async () => {
  const { at, router } = await open(WRAP, undefined, { ...pages, size: [390, 844] });
  await toReply();
  await waitFor(() => expect(at()).toEqual({ worker: 'label-wrap-check', workerSession: '1' }), LONG);
  await router.navigate(-1);
  await waitFor(() => {
    expect(at()).toEqual({});
    threadLit();
    const row = document.querySelector('.th [data-lit]')!.getBoundingClientRect();
    expect(document.elementFromPoint(row.left + 20, row.top + row.height / 2)?.closest('[data-lit]')).not.toBeNull();
  }, LONG);
});
