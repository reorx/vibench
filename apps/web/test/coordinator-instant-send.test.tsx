import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import {
  answerDrafts,
  api,
  coordinatorDrafts,
  coordinatorOutbox,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { GROUPED_ID, groupedWorld, PLANNER } from '@/storybook/scenes/coordinator-questions.ts';
import '@/index.css';

// The user's words are in the conversation from the moment they are pressed (kb/plans/2026-12-22-instant-send),
// with the Router and in a Worker's session: what is drawn, where the page stands, and what the host has at the end.
// What is said when, and what goes again, is counted on a fake clock in coordinator-outbox.test.ts.

const LONG = { timeout: 4000 };
const ROUTER = '对 Coordinator 说，或用 @名字 对某个 Worker 说';
const SIZES = [
  ['桌面', [1440, 620]],
  ['手机', [390, 700]],
] as const;

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

// Loaded here, not within the time a test waits for the page.
await import('@/pages/CoordinatorPage.tsx');

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
  coordinatorOutbox.clear();
  answerDrafts.clearAll();
});

async function app(url: string, [width, height]: readonly [number, number]) {
  await page.viewport(width, height);
  server.reset(groupedWorld());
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
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [url] })} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  return within(host);
}

/** Each message waits before it reaches the server, until the test lets the next one through. */
function slowly() {
  const send = api.sendCoordinatorMessage;
  const waiting: (() => void)[] = [];
  vi.spyOn(api, 'sendCoordinatorMessage').mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => waiting.push(resolve));
    return send(...args);
  });
  return {
    waiting,
    next: async () => {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0), LONG);
      waiting.shift()!();
    },
  };
}

const out = () => [...mounted!.host.querySelectorAll<HTMLElement>('.ub-out')];
const texts = (column: HTMLElement) => [...column.querySelectorAll('.ub')].map((bubble) => bubble.textContent);
const said = () =>
  server.world
    .coordinators!.find(({ demo }) => demo.work.entries.some((entry) => entry.sendId !== undefined))
    ?.demo.work.entries.filter((entry) => entry.sendId !== undefined)
    .map((entry) => (entry.kind === 'user.message' ? entry.content.text : '')) ?? [];

for (const [name, size] of SIZES) {
  test(`${name}：按下就在末尾，空心；0.6 秒后写「发送中」，后一条等着；送到后填实，位置不跳，各一条`, async () => {
    const canvas = await app(paths.coordinator(GROUPED_ID), size);
    const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
    const input = await within(thread).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
    const view = thread.querySelector<HTMLElement>('.th-scroll')!;
    const below = () => view.scrollHeight - view.clientHeight - view.scrollTop;
    await waitFor(() => expect(view.scrollHeight).toBeGreaterThan(view.clientHeight + 100), LONG);
    const line = slowly();
    const press = async () => {
      if (name === '桌面') await userEvent.keyboard('{Enter}');
      else await userEvent.click(within(thread).getByRole('button', { name: '发送消息' }));
    };
    await userEvent.fill(input, '第一句');
    await press();
    expect(input.value).toBe('');
    expect(out().map((row) => row.dataset.state)).toEqual(['sending']);
    const bubble = () => out()[0]!.querySelector<HTMLElement>('.ub')!;
    await waitFor(() => expect(getComputedStyle(bubble()).backgroundColor).toBe('rgba(0, 0, 0, 0)'));
    await frames();
    expect(below()).toBeLessThanOrEqual(2);
    await within(out()[0]!).findByText('发送中', undefined, LONG);
    await userEvent.fill(input, '第二句');
    await press();
    await within(out()[1]!).findByText('等上一条发出', undefined, LONG);
    // On its way the first cannot be taken back; the second can.
    expect(within(out()[0]!).queryByRole('button', { name: '放回输入框' })).toBeNull();
    expect(within(out()[1]!).getByRole('button', { name: '放回输入框' })).toBeTruthy();

    await line.next();
    await waitFor(() => expect(out()).toHaveLength(1), LONG);
    expect(texts(thread).slice(-2)).toEqual(['第一句', '第二句']);
    await waitFor(() => expect(within(out()[0]!).queryByText('等上一条发出')).toBeNull(), LONG);
    await within(out()[0]!).findByText('发送中', undefined, LONG);
    const place = () => [...thread.querySelectorAll('.ub')].at(-1)!.getBoundingClientRect().top;
    const before = place();
    const last = () => [...thread.querySelectorAll<HTMLElement>('.ub-wrap')].at(-1)!;
    const height = last().offsetHeight;
    await line.next();
    await waitFor(() => expect(out()).toHaveLength(0), LONG);
    await frames();
    expect(below()).toBeLessThanOrEqual(2);
    // 「取消发送」 is on the line 「发送中」 was on.
    expect(Math.abs(place() - before), '气泡没有动').toBeLessThanOrEqual(name === '手机' ? 20 : 2);
    // The line under it is there from the start: nothing after it moves.
    expect(last().offsetHeight, '气泡下面那一行一样高').toBe(height);
    expect(texts(thread).slice(-2)).toEqual(['第一句', '第二句']);
    expect(said()).toEqual(['第一句', '第二句']);
  });

  test(`${name}：@名字 直接发的，路上气泡上面的小框就写「直接发给 …」，送到后改成「直接发给了 …」，气泡不动`, async () => {
    const canvas = await app(paths.coordinator(GROUPED_ID), size);
    const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
    const input = await within(thread).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
    const line = slowly();
    const press = async (text: string) => {
      await userEvent.fill(input, text);
      if (name === '桌面') await userEvent.keyboard('{Enter}');
      else await userEvent.click(within(thread).getByRole('button', { name: '发送消息' }));
    };
    // One waits already: the line over those that wait is there.
    await press('第一句');
    await line.next();
    await waitFor(() => expect(out()).toHaveLength(0), LONG);
    await press(`@${PLANNER} 先看这个`);
    await waitFor(() => expect(out()).toHaveLength(1), LONG);
    await within(out()[0]!).findByText('发送中', undefined, LONG);
    await frames();
    const last = () => [...thread.querySelectorAll<HTMLElement>('.ub-wrap')].at(-1)!;
    const says = () => last().querySelector('.refbox')!;
    // From the column's lower end: what is said over the input once they are there takes its height off the column.
    const view = thread.querySelector<HTMLElement>('.th-scroll')!;
    const place = () => view.getBoundingClientRect().bottom - last().querySelector('.ub')!.getBoundingClientRect().top;
    expect(says().textContent).toBe(`直接发给 ${PLANNER}`);
    const [before, left] = [place(), says().getBoundingClientRect().left];
    await line.next();
    await waitFor(() => expect(out()).toHaveLength(0), LONG);
    await frames();
    expect(says().textContent).toBe(`直接发给了 ${PLANNER}`);
    expect(says().getBoundingClientRect().left).toBe(left);
    // Nothing to cancel here: on the phone the line under it goes, and what is over it comes down by its height.
    expect(Math.abs(place() - before), '气泡没有动').toBeLessThanOrEqual(name === '手机' ? 38 : 2);
  });

  test(`${name}：在 Worker 的会话里按下就在末尾，时间线上有了才让位；路上不能交回`, async () => {
    const canvas = await app(`${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}`, size);
    const workers = await canvas.findByRole('complementary', { name: 'Workers' }, LONG);
    const input = await within(workers).findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${PLANNER} 说` }, LONG);
    const line = slowly();
    const press = async (text: string) => {
      await userEvent.fill(input, text);
      await userEvent.click(input);
      if (name === '桌面') await userEvent.keyboard('{Enter}');
      else await userEvent.click(within(workers).getByRole('button', { name: `发送给 ${PLANNER}` }));
    };
    await press('继续');
    await press('继续');
    expect(out().map((row) => row.querySelector('.ub')!.textContent)).toEqual(['继续', '继续']);
    await within(out()[0]!).findByText('发送中', undefined, LONG);
    await within(out()[1]!).findByText('等上一条发出', undefined, LONG);
    const back = within(workers).queryByRole<HTMLButtonElement>('button', { name: '交回' });
    if (back) expect(back.disabled).toBe(true);
    await line.next();
    await waitFor(() => expect(out()).toHaveLength(1), LONG);
    expect(texts(workers).filter((text) => text === '继续')).toHaveLength(2);
    await line.next();
    await waitFor(() => expect(out()).toHaveLength(0), LONG);
    expect(texts(workers).filter((text) => text === '继续')).toHaveLength(2);
    expect(said()).toEqual(['继续', '继续']);
    if (back) await waitFor(() => expect(back.disabled).toBe(false), LONG);
  });
}

test('断开时按下，写明恢复后自动发送，能放回；恢复后自己送到，只有一条', async () => {
  const canvas = await app(paths.coordinator(GROUPED_ID), [1440, 620]);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const input = await within(thread).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  server.world.stream = 'connecting';
  stream.reconnect();
  await waitFor(() => expect(stream.state).not.toBe('open'), LONG);
  await userEvent.fill(input, '断开时说的');
  await userEvent.click(input);
  await userEvent.keyboard('{Enter}');
  const row = within(out()[0]!);
  await row.findByText('连接断开，恢复后自动发送', undefined, LONG);
  expect(row.getByRole('button', { name: '放回输入框' })).toBeTruthy();
  expect(server.coordinatorWrites).toEqual([]);
  server.world.stream = 'open';
  stream.reconnect();
  await waitFor(() => expect(out()).toHaveLength(0), LONG);
  expect(said()).toEqual(['断开时说的']);
  expect(server.coordinatorWrites.filter(({ call }) => call === 'send')).toHaveLength(1);
});

test('往上翻着时按下：停在原处，输入框上方写着，点「查看」到那一条', async () => {
  const canvas = await app(paths.coordinator(GROUPED_ID), [1440, 620]);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const input = await within(thread).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  const view = thread.querySelector<HTMLElement>('.th-scroll')!;
  await waitFor(() => expect(view.scrollHeight).toBeGreaterThan(view.clientHeight + 100), LONG);
  await frames();
  view.scrollTop = 0;
  await frames();
  const line = slowly();
  await userEvent.fill(input, '翻着说的');
  await userEvent.click(input);
  await userEvent.keyboard('{Enter}');
  const note = await within(thread).findByText('1 条消息发送中', undefined, LONG);
  expect(view.scrollTop).toBeLessThanOrEqual(2);
  await userEvent.click(within(note.closest<HTMLElement>('.out-away')!).getByRole('button', { name: '查看' }));
  await waitFor(() => expect(within(thread).queryByText('1 条消息发送中')).toBeNull(), LONG);
  const box = out()[0]!.getBoundingClientRect();
  expect(box.bottom).toBeLessThanOrEqual(view.getBoundingClientRect().bottom + 1);
  await line.next();
  await waitFor(() => expect(out()).toHaveLength(0), LONG);
  expect(said()).toEqual(['翻着说的']);
});

test('带图片：在路上画本地的图，送到后还是它垫着，不空一下', async () => {
  const canvas = await app(paths.coordinator(GROUPED_ID), [1440, 900]);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const input = await within(thread).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  const canvasOf = document.createElement('canvas');
  canvasOf.width = canvasOf.height = 8;
  canvasOf.getContext('2d')!.fillRect(0, 0, 8, 8);
  const blob = await new Promise<Blob>((resolve) => canvasOf.toBlob((made) => resolve(made!), 'image/png'));
  await userEvent.upload(
    within(thread).getByLabelText('选择附件'),
    new File([blob], '截图.png', { type: 'image/png' }),
  );
  await waitFor(
    () => expect(within(thread).getByRole<HTMLButtonElement>('button', { name: '发送消息' }).disabled).toBe(false),
    LONG,
  );
  const line = slowly();
  await userEvent.click(input);
  await userEvent.keyboard('{Enter}');
  const own = out()[0]!.querySelector('img')!.src;
  expect(own).toMatch(/^blob:/);
  // Nothing of it opens before the host has it.
  expect(within(out()[0]!).queryByRole('button', { name: /附件/ })).toBeNull();
  await line.next();
  await waitFor(() => expect(out()).toHaveLength(0), LONG);
  const tile = [...thread.querySelectorAll<HTMLImageElement>('ul[aria-label="附件"] img')].at(-1)!;
  expect(tile.style.backgroundImage).toBe(`url("${own}")`);
  expect(said()).toEqual(['![[截图.png]]']);
});
