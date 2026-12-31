import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { VIEW_SETTINGS_KEY } from '@/features/coordinator/ViewSettings.tsx';
import type { RailSide } from '@/lib/work-rails.ts';
import meta from '@/pages/CoordinatorCalls.stories.tsx';
import { callsCoordinator } from '@/storybook/scenes/coordinator-calls.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';

// Where the reader is when the calls of the Thread are folded, unfolded, or one line of them is opened
// (plan 2026-12-16-topbar-quota A): what they read stays, the end stays the end, and the line pressed stays
// under the pointer. Only a browser lays this out.

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const canvas = () => within(document.body);
const LONG = { timeout: 4000 };
const scroller = () => document.querySelector<HTMLElement>('main[aria-label="Thread"] .scroll')!;
const below = () => scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop;
const offset = (element: Element) => element.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
/**
 * A reader's scroll is told in the frame that moves the pane. One made here is told a frame later, and a redraw
 * in between would put the pane back where it was: tell it at once.
 */
const scrollTo = (top: number) => {
  scroller().scrollTop = top;
  scroller().dispatchEvent(new Event('scroll'));
};
const button = (name: string) => canvas().findByRole('button', { name }, LONG);

interface Opening {
  folded?: boolean;
  readSeq?: (seqs: number[]) => number;
  /** The columns open beside the Thread. */
  rails?: RailSide[];
}

async function open({ folded = false, readSeq, rails }: Opening = {}) {
  const record = callsCoordinator({ earlier: 8 });
  const seqs = record.demo.work.entries.filter((entry) => entry.kind === 'router.call').map((entry) => entry.seq);
  if (readSeq) record.readSeq = readSeq(seqs);
  const Page = composeStory(
    {
      parameters: { ...meta.parameters, world: coordinatorWorld({ coordinators: [record] }), rails },
      beforeEach: () => localStorage.setItem(VIEW_SETTINGS_KEY, JSON.stringify({ calls: !folded })),
    },
    meta,
  );
  await Page.run();
  await canvas().findByText(/代码核对完/, undefined, LONG);
  await waitFor(() => expect(scroller().scrollHeight).toBeGreaterThan(scroller().clientHeight + 400));
  await frames();
  return record;
}

/** The first thing in view the reader reads that is no call: it must stay. */
function reading(): HTMLElement {
  return [...scroller().querySelectorAll<HTMLElement>('[data-anchor]:not([data-call])')].find(
    (marked) => offset(marked) + marked.getBoundingClientRect().height > 0,
  )!;
}

test('在中间切换：正在看的那条留在原处，来回都一样', async () => {
  await page.viewport(1440, 700);
  await open();
  for (const part of [0.25, 0.4, 0.55]) {
    scrollTo((scroller().scrollHeight - scroller().clientHeight) * part);
    await frames();
    for (const name of ['收起调用细节', '展开调用细节']) {
      const held = reading();
      const before = offset(held);
      await userEvent.click(await button(name));
      await frames();
      expect(held.isConnected).toBe(true);
      expect(Math.abs(offset(held) - before), `${name} ${part}`).toBeLessThanOrEqual(1);
    }
  }
});

test('停在最底部切换：仍在最底部，之后来的也跟着', async () => {
  await page.viewport(1440, 700);
  await open();
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
  for (const name of ['收起调用细节', '展开调用细节', '收起调用细节']) {
    await userEvent.click(await button(name));
    await frames();
    expect(below(), name).toBeLessThanOrEqual(2);
  }
  await page.viewport(1440, 500);
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
});

test('点开一处、再收起：点的那一行不动，停在最底部时也不动', async () => {
  await page.viewport(1440, 700);
  await open({ folded: true });
  const lines = () => [...scroller().querySelectorAll<HTMLElement>('.th-fold')];
  const visible = (line: HTMLElement) => offset(line) > 10 && offset(line) < scroller().clientHeight - 40;
  const press = async (line: HTMLElement) => {
    const before = offset(line);
    await userEvent.click(line);
    await frames();
    expect(Math.abs(offset(line) - before), line.textContent!).toBeLessThanOrEqual(1);
  };
  await waitFor(() => expect(below()).toBeLessThanOrEqual(2));
  const last = lines().findLast(visible)!;
  await press(last);
  expect(below()).toBeGreaterThan(24);
  await press(last);
  expect(below()).toBeLessThanOrEqual(2);

  scrollTo(300);
  await frames();
  const middle = lines().find(visible)!;
  await press(middle);
  expect(middle).toHaveAttribute('aria-expanded', 'true');
  // The place is taken anew: what is above growing or a narrower window starts from here.
  const held = reading();
  const before = offset(held);
  await userEvent.click(await button('展开调用细节'));
  await frames();
  expect(Math.abs(offset(held) - before)).toBeLessThanOrEqual(1);
});

test('手机：「上次看到这里」落在收起的行里时在那一行下面，点开后在原来的那一次下面；在设置里切换不跳', async () => {
  await page.viewport(390, 812);
  let read = 0;
  // The third of a block's four calls, in the middle of the Thread.
  await open({ folded: true, readSeq: (seqs) => (read = seqs[4 * 4 + 2]!) });
  const mark = () => scroller().querySelector<HTMLElement>('[data-last-read]');
  await waitFor(() => expect(mark()).not.toBeNull(), LONG);
  expect(scroller().querySelectorAll('[data-last-read]')).toHaveLength(1);
  const line = mark()!.querySelector<HTMLElement>('.th-fold')!;
  expect(mark()!.dataset.holds!.split(' ')).toContain(String(read));
  const top = offset(line);
  expect(top).toBeGreaterThanOrEqual(0);
  await userEvent.click(line);
  await frames();
  expect(Math.abs(offset(line) - top)).toBeLessThanOrEqual(1);
  expect(mark()!.dataset.anchor).toBe(String(read));
  expect(scroller().querySelectorAll('[data-last-read]')).toHaveLength(1);

  // The marker above the reader moves from a row to a line and back.
  scrollTo(scroller().scrollTop + 260);
  await frames();
  for (const calls of [true, false]) {
    const held = reading();
    const before = offset(held);
    expect(offset(mark()!)).toBeLessThan(0);
    await userEvent.click(await button('查看全局'));
    await userEvent.click(await button('界面设置'));
    await userEvent.click(await canvas().findByRole('checkbox', { name: '显示调用细节' }));
    await frames();
    expect(localStorage.getItem(VIEW_SETTINGS_KEY)).toContain(`"calls":${calls}`);
    expect(Math.abs(offset(held) - before), `calls ${calls}`).toBeLessThanOrEqual(1);
    await userEvent.click(await button('关闭界面设置'));
    await userEvent.click(await button('关闭全局'));
  }
});

test('Workers 展开着，顶栏在窗口 1024、1280、1440 都不溢出，标题和状态的字看得到', async () => {
  await page.viewport(1440, 700);
  await open({ rails: ['workers'] });
  for (const width of [1440, 1280, 1024]) {
    await page.viewport(width, 700);
    await frames();
    const head = document.querySelector<HTMLElement>('.col.center > .head')!;
    expect(head.scrollWidth, `${width}`).toBeLessThanOrEqual(head.clientWidth);
    expect(head.clientHeight, `${width}`).toBeLessThanOrEqual(52);
    expect(head.querySelector('.title-btn')!.getBoundingClientRect().width).toBeGreaterThanOrEqual(76);
    const state = head.querySelector<HTMLElement>('.rstate')!;
    expect(state.textContent).toMatch(/^处理中/);
    expect(state.querySelector('.w')!.getBoundingClientRect().width, `${width}`).toBeGreaterThan(1);
    const fold = (await button('收起调用细节')).getBoundingClientRect();
    expect(head.getBoundingClientRect().right - fold.right, `${width}`).toBeLessThanOrEqual(12);
  }
});
