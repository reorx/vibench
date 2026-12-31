import { composeStory } from '@storybook/react-vite';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { readable } from '@/features/coordinator/use-thread-read.ts';
import meta from '@/pages/CoordinatorMobile.stories.tsx';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { server, sync } from '@/storybook/runtime.ts';
import { storyRouter } from '@/storybook/route.ts';
import { coordinatorWorld, longCoordinator, LONG_ID } from '@/storybook/scenes/coordinators.ts';
import { fakeViewport, pushPage } from './support/viewport.ts';

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const canvas = () => within(document.body);
const go = async (seq?: number) => {
  const record = longCoordinator();
  record.settledReply = { seq: 10, at: record.createdAt, preview: '第五轮已完成' };
  const url = paths.coordinator(LONG_ID, { target: seq ? { kind: 'reply', n: seq } : undefined });
  const Work = composeStory({ parameters: { url, world: coordinatorWorld({ coordinators: [record] }) } }, meta);
  await Work.run();
  await canvas().findByRole('button', { name: '查看全局' });
  await canvas().findByText('第 ' + (seq ? seq / 2 : 60) + ' 个回答');
  await frames();
  return document.querySelector<HTMLElement>('.th-scroll')!;
};

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

function visibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

async function advance(ms: number) {
  await frames();
  await vi.advanceTimersByTimeAsync(ms);
  await frames();
}

test('面板和后台不读，合并滚动；读旧回复时新候选到达，旧回执不清新候选', async () => {
  await page.viewport(375, 812);
  visibility('hidden');
  const view = await go(10);
  const record = coordinatorOf(server, LONG_ID);
  await userEvent.click(canvas().getByRole('button', { name: '查看全局' }));
  await canvas().findByRole('button', { name: '关闭全局' });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  visibility('visible');
  await advance(600);
  expect(record.readSeq).toBeUndefined();
  visibility('hidden');
  await storyRouter.current!.navigate(-1);
  await advance(600);
  expect(record.readSeq).toBeUndefined();
  server.world.answers.markCoordinatorRead = { holdResponse: true };
  visibility('visible');
  for (let n = 0; n < 10; n++) view.dispatchEvent(new Event('scroll'));
  await advance(249);
  expect(record.readSeq).toBeUndefined();
  await advance(300);
  expect(server.responseHeld('markCoordinatorRead')).toBe(true);
  const held = record.readSeq!;
  expect(held).toBeGreaterThanOrEqual(10);
  expect(held).toBeLessThan(120);
  record.settledReply = { seq: 120, at: record.createdAt, preview: '最后一条' };
  playCoordinator(server, LONG_ID, (demo) => demo);
  server.releaseResponse('markCoordinatorRead');
  await advance(500);
  expect(sync.coordinators.detail(LONG_ID)?.detail.summary).toMatchObject({
    readSeq: held,
    settledReply: { seq: 120 },
  });
  expect(server.coordinatorWrites).toEqual([]);
});

test('键盘开着、页面被推上去：看得见的消息算看过，键盘后面的不算', async () => {
  await page.viewport(375, 812);
  const undo = pushPage(300);
  const viewport = fakeViewport({ height: 400, offsetTop: 300 });
  try {
    const view = await go(20);
    const at = (y: number) => {
      const mark = document.elementFromPoint(187, y)?.closest<HTMLElement>('.th-scroll [data-anchor]');
      return mark && Number(mark.dataset.anchor);
    };
    const seen = new Set(Array.from({ length: 30 }, (_, n) => at(20 + n * 10)).filter((seq) => !!seq));
    expect(seen.size).toBeGreaterThan(1);
    const read = readable(view);
    // A sliver at either edge may be seen and not count.
    expect(read.length).toBeGreaterThanOrEqual(seen.size - 2);
    expect(read.filter((seq) => !seen.has(seq))).toEqual([]);
  } finally {
    viewport.restore();
    undo();
  }
});

test('越过未渲染的候选只能读到它之前，回到原处补页后才可越过', async () => {
  await page.viewport(430, 812);
  visibility('hidden');
  await go(120);
  expect(canvas().queryByText('第 5 个回答')).toBeNull();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  visibility('visible');
  await advance(600);
  const record = coordinatorOf(server, LONG_ID);
  expect(record.readSeq).toBe(9);
  await storyRouter.current!.navigate(paths.coordinator(LONG_ID, { target: { kind: 'reply', n: 10 } }));
  await advance(300);
  await advance(500);
  expect(canvas().getByText('第 5 个回答')).toBeVisible();
  expect(record.readSeq).toBeGreaterThanOrEqual(10);
});

test('阻塞原因和 Worker 数量随可用宽度重新计算，收起再展开，回到看过的位置', async () => {
  const Dashboard = composeStory({ parameters: { url: paths.coordinators() } }, meta);
  await page.viewport(320, 700);
  await Dashboard.run();
  await userEvent.click(await canvas().findByRole('link', { name: /^Issue 全文搜索/ }));
  const button = (name: string) => canvas().findByRole('button', { name });
  const fold = await button('收起进展');
  // Make the Thread just longer than its viewport. Folding returns scrollTop to zero
  // through layout alone, without the reader scrolling back to the beginning.
  const view = document.querySelector<HTMLElement>('.th-scroll')!;
  await frames();
  await page.viewport(320, window.innerHeight + view.scrollHeight - view.clientHeight - 16);
  await frames();
  view.scrollTop = view.scrollHeight;
  await frames();
  expect(view.scrollTop).toBeGreaterThan(0);
  await userEvent.click(fold);
  await frames();
  expect(view.scrollTop).toBe(0);
  await waitFor(() => expect(document.querySelector('.mob-strip')).toBeNull());
  await userEvent.click(await button('展开进展'));
  const counts: number[] = [];
  for (const width of [320, 640, 320]) {
    await page.viewport(width, 700);
    await frames();
    const row = document.querySelector<HTMLElement>('.mob-strip')!;
    expect(row.scrollWidth).toBe(row.clientWidth);
    const shown = row.querySelectorAll(':scope > .mob-chip:not(.amber)').length;
    counts.push(shown);
    expect(row.querySelector(':scope > .mob-more')?.textContent).toContain('另有 ' + (6-shown) + ' 个');
  }
  expect(counts[1]).toBeGreaterThan(counts[0]!);
  expect(counts[2]).toBe(counts[0]);
  await userEvent.click(await button('查看全局'));
  await userEvent.click(await canvas().findByRole('button', { name: /F2.*性能验证被阻塞.*挡着工作/ }));
  const detail = await canvas().findByRole('dialog', { name: 'Flag F2' });
  expect(within(detail).getByRole('heading', { name: '性能验证被阻塞' })).toBeVisible();
  expect(within(detail).getByText('挡着工作')).toBeVisible();
  await storyRouter.current!.navigate(-1);
  await waitFor(() => expect(canvas().queryByRole('dialog', { name: 'Flag F2' })).toBeNull());
  await userEvent.click(await button('关闭全局'));
  await button('查看全局');
  const strip = within(document.querySelector<HTMLElement>('.mob-strip')!);
  await userEvent.click(strip.getByRole('button', { name: /F2.*性能验证被阻塞/ }));
  await canvas().findByText(/尚未解除/);
  await storyRouter.current!.navigate(-1);
  await canvas().findByRole('tablist', { name: '列表' });
});

test('767 → 768 → 767 保留同一条 Thread、草稿和读到的消息，不开第二条连接或重读', async () => {
  await page.viewport(767, 810);
  const view = await go();
  const input = canvas().getByRole<HTMLTextAreaElement>('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
  await userEvent.type(input, '跨断点草稿');
  view.scrollTop = 510;
  await frames();
  const reads = server.threadReads.length;
  const streams = server.streamUrls.length;
  const anchor = () =>
    Array.from(view.querySelectorAll<HTMLElement>('[data-anchor]')).find(
      (node) => node.getBoundingClientRect().bottom > view.getBoundingClientRect().top,
    )!;
  const held = anchor();
  const offset = () => held.getBoundingClientRect().top - view.getBoundingClientRect().top;
  const before = offset();
  for (const width of [768, 767]) {
    await page.viewport(width, 810);
    await waitFor(() => expect(!!document.querySelector('.crd:not([data-kept-hidden] *).mobile')).toBe(width === 767));
    await frames();
    expect(document.querySelector('.th-scroll')).toBe(view);
    expect(anchor()).toBe(held);
    expect(input.value).toBe('跨断点草稿');
    expect(server.streamUrls).toHaveLength(streams);
    expect(server.threadReads).toHaveLength(reads);
  }
  expect(Math.abs(offset() - before)).toBeLessThan(2);
});
