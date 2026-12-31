import { composeStory } from '@storybook/react-vite';
import { QueryClientProvider } from '@tanstack/react-query';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { userEvent, waitFor, within } from 'storybook/test';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import phone, { Lists } from '@/features/sidebar/PhoneShell.stories.tsx';
import { ProjectPicker } from '@/features/issue-form/ProjectPicker.tsx';
import { project, world } from '@/storybook/fixtures.ts';
import { queryClient, server } from '@/storybook/runtime.ts';
import { fakeViewport, pushPage } from './support/viewport.ts';

// Safari's keyboard, which Chromium does not have: the viewport's numbers are given, and the page pushed up by hand
// (kb/plans/2026-12-30-keyboard-inset/index.md). What Safari itself does was looked at in the simulator.

let mounted: { root: Root; host: HTMLElement } | undefined;
let restore: (() => void)[] = [];

afterEach(() => {
  flushSync(() => mounted?.root.unmount());
  mounted?.host.remove();
  mounted = undefined;
  for (const undo of restore) undo();
  restore = [];
  vi.useRealTimers();
});

const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

function Inset() {
  return <output>{useKeyboardInset()}</output>;
}

function drawInset() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  flushSync(() => root.render(<Inset />));
  return () => Number(host.textContent);
}

test('键盘弹起和收起都等 50 毫秒再算；页面一动就立刻算，不再等', async () => {
  await page.viewport(402, 714);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const viewport = fakeViewport({ height: 714, offsetTop: 0 });
  restore.push(viewport.restore);
  const inset = drawInset();
  expect(inset()).toBe(0);
  const pass = (ms: number) => flushSync(() => void vi.advanceTimersByTime(ms));

  flushSync(() => viewport.tell('resize', { height: 377 }));
  pass(49);
  expect(inset()).toBe(0);
  // Another height meanwhile: waited for again.
  flushSync(() => viewport.tell('resize', { height: 400 }));
  pass(49);
  expect(inset()).toBe(0);
  pass(1);
  expect(inset()).toBe(314);
  flushSync(() => viewport.tell('resize', { height: 714 }));
  pass(50);
  expect(inset()).toBe(0);

  // The height first, then the page pushed all the way: never lifted in between, and nothing left waiting.
  flushSync(() => viewport.tell('resize', { height: 377 }));
  pass(30);
  const undo = pushPage(337);
  restore.push(undo);
  flushSync(() => void window.dispatchEvent(new Event('scroll')));
  expect(inset()).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  flushSync(() => viewport.tell('scroll', { offsetTop: 337 }));
  expect(inset()).toBe(0);
  undo();
  flushSync(() => viewport.tell('scroll', { offsetTop: 0 }));
  expect(inset()).toBe(337);
});

test('卸载以后不再听，也不留下等着的计算', async () => {
  await page.viewport(402, 714);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const viewport = fakeViewport({ height: 714, offsetTop: 0 });
  restore.push(viewport.restore);
  drawInset();
  flushSync(() => viewport.tell('resize', { height: 377 }));
  expect(vi.getTimerCount()).toBe(1);
  flushSync(() => mounted!.root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  viewport.tell('resize', { height: 500 });
  viewport.tell('scroll', { offsetTop: 10 });
  window.dispatchEvent(new Event('scroll'));
  expect(vi.getTimerCount()).toBe(0);
});

test('旧版选项目的列表，页面被推上去时也不伸到键盘后面', async () => {
  await page.viewport(402, 714);
  const viewport = fakeViewport({ height: 377, offsetTop: 75 });
  restore.push(viewport.restore, pushPage(75));
  const projects = Array.from({ length: 9 }, (_, n) => project({ id: 'p' + n, name: '项目 ' + n }));
  server.reset(world({ projects }));
  const host = document.createElement('div');
  // 100 below the top of what is seen.
  host.style.cssText = 'position:fixed;top:175px;left:150px';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  root.render(
    <QueryClientProvider client={queryClient}>
      <ProjectPicker value="p0" onChange={() => {}} />
    </QueryClientProvider>,
  );
  const trigger = await within(host).findByRole('button', { name: '项目：项目 0' });
  await waitFor(() => expect(trigger).toBeEnabled());
  await userEvent.click(trigger);
  const list = within(host).getByRole('listbox');
  await frames();
  expect(list.getBoundingClientRect().bottom).toBeLessThanOrEqual(377);
});

async function openDialog() {
  await composeStory({ ...Lists, play: undefined }, phone).run();
  const body = within(document.body);
  await userEvent.click(await body.findByRole('button', { name: '新开一个 Coordinator' }));
  const dialog = await body.findByRole('dialog', { name: '新开一个 Coordinator' });
  const input = dialog.querySelector('textarea')!;
  const go = within(dialog).getByRole('button', { name: /开工/ });
  await waitFor(() => expect(dialog.getAnimations()).toEqual([]));
  const write = async (lines: number) => {
    await userEvent.clear(input);
    await userEvent.click(input);
    await userEvent.paste(Array.from({ length: lines }, (_, n) => 'line ' + (n + 1)).join('\n'));
    await frames();
  };
  return { input, go, write };
}

test.each([
  ['没有推', 0],
  ['推了一点', 75],
  ['推到底', 337],
])('键盘开着，页面%s：写多少行「开工」都看得见，输入框最多约 6 行', async (_name, push) => {
  await page.viewport(402, 714);
  const viewport = fakeViewport({ height: 377, offsetTop: push });
  restore.push(viewport.restore, pushPage(push));
  const { input, go, write } = await openDialog();
  for (const lines of [2, 6, 8, 12]) {
    await write(lines);
    const { top, bottom } = go.getBoundingClientRect();
    expect(bottom, lines + ' 行').toBeLessThanOrEqual(377);
    expect(top, lines + ' 行').toBeGreaterThan(0);
    expect(input.clientHeight, lines + ' 行').toBe(Math.min(lines * 24, 151));
  }
});

test('键盘收着，输入框还是最多 8 行', async () => {
  await page.viewport(402, 714);
  const { input, write } = await openDialog();
  await write(12);
  expect(input.clientHeight).toBe(192);
});
