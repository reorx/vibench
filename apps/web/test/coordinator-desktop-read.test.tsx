import { composeStory } from '@storybook/react-vite';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import meta from '@/pages/CoordinatorPages.stories.tsx';
import workMeta, { Walk } from '@/features/coordinator/CoordinatorWorkPage.stories.tsx';
import { routerReply, userSays } from '@/storybook/coordinator/build.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { server, stream, sync, userClock } from '@/storybook/runtime.ts';
import { coordinatorWorld, LONG_ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';
import { PRESENCE_MS } from '@/lib/user-presence.ts';

// The desktop work page reports how far the user has read only while they are there
// (kb/plans/2026-12-14-coordinator-walkthrough-fixes/desktop-read-position.md): the page in front, the
// window focused, something done within a minute. The clock and the focus are the runtime's stand-ins
// (userClock): the minute passes without waiting and the page under test need not hold the real focus.
// What the pretend server took is its record's readSeq; the report's own 250 ms run on fake timers, which
// also run with the real clock so that waitFor works (shouldAdvanceTime): what must not be reported is held
// back by presence, cover or scroll, never by a timer not having fired yet.

const AT = '2026-12-03T07:00:00.000Z';
const canvas = () => within(document.body);
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const LONG = { timeout: 4000 };

afterEach(() => {
  vi.useRealTimers();
});

/** The long Coordinator, its last reply (seq 120) the settled one, opened on the desktop at its end. */
async function open() {
  const record = longCoordinator();
  record.settledReply = { seq: 120, at: AT, preview: '第 60 个回答' };
  const Work = composeStory(
    { parameters: { url: paths.coordinator(LONG_ID), world: coordinatorWorld({ coordinators: [record] }) } },
    meta,
  );
  await page.viewport(1280, 800);
  // Every timer of the page is a fake one from the start, which still runs with the real clock: a report's
  // 250 ms from before could otherwise hold back the next until the real time has passed.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  await Work.run();
  await canvas().findByText('第 60 个回答', undefined, LONG);
  await waitFor(() => expect(stream.state).toBe('open'), LONG);
  const held = coordinatorOf(server, LONG_ID);
  // The first report's 250 ms on the fake timers, not waited for in real time.
  await advance(300);
  expect(held.readSeq).toBe(120);
  return held;
}

/** The Router answers once more: a new settled reply at the end, which the page follows to. */
async function replies() {
  playCoordinator(server, LONG_ID, (demo) => ({
    ...demo,
    work: {
      ...demo.work,
      entries: [...demo.work.entries, userSays(121, AT, '第 61 个问题', 61), routerReply(122, AT, 61, '第 61 个回答')],
      blocks: [...demo.work.blocks, { n: 61, state: 'done' }],
    },
  }));
  coordinatorOf(server, LONG_ID).settledReply = { seq: 122, at: AT, preview: '第 61 个回答' };
  playCoordinator(server, LONG_ID, (demo) => demo);
  await advance(0);
  await until(() => expect(canvas().getByText('第 61 个回答')).toBeVisible());
}

async function advance(ms: number) {
  await frames();
  await vi.advanceTimersByTimeAsync(ms);
  await frames();
}

/** waitFor's own timers are fake here: steps the fake ones on until `check` holds. */
async function until(check: () => void) {
  for (let step = 0; ; step++) {
    try {
      check();
      return;
    } catch (error) {
      if (step > 100) throw error;
      await advance(20);
    }
  }
}

const moved = () => document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, movementX: 4 }));

test('有焦点、刚打开、回复看得见：记成读过；离开一分钟以上来的回复不记，动一下鼠标就记', async () => {
  const record = await open();
  await replies();
  // Still within the minute since the page was opened: what came is read.
  await advance(600);
  expect(record.readSeq).toBe(122);

  playCoordinator(server, LONG_ID, (demo) => ({
    ...demo,
    work: {
      ...demo.work,
      entries: [...demo.work.entries, userSays(123, AT, '第 62 个问题', 62), routerReply(124, AT, 62, '第 62 个回答')],
      blocks: [...demo.work.blocks, { n: 62, state: 'done' }],
    },
  }));
  userClock.ahead += PRESENCE_MS + 1;
  record.settledReply = { seq: 124, at: AT, preview: '第 62 个回答' };
  playCoordinator(server, LONG_ID, (demo) => demo);
  await advance(0);
  await until(() => expect(canvas().getByText('第 62 个回答')).toBeVisible());
  await advance(1000);
  expect(record.readSeq).toBe(122);

  moved();
  await advance(300);
  expect(record.readSeq).toBe(124);
});

test('窗口没有焦点时来的回复不记，焦点回来、不做别的就记', async () => {
  const record = await open();
  userClock.focus = false;
  window.dispatchEvent(new Event('blur'));
  await replies();
  moved();
  await advance(1000);
  expect(record.readSeq).toBe(120);

  userClock.focus = true;
  window.dispatchEvent(new Event('focus'));
  await advance(300);
  expect(record.readSeq).toBe(122);
});

test('标题菜单开着、盖住 Thread 时来的回复不记，关掉菜单就记', async () => {
  const record = await open();
  const main = canvas().getByRole('main', { name: 'Thread' });
  await userEvent.click(within(main).getByRole('button', { name: /^很长的一条/ }));
  await canvas().findByRole('dialog', { name: 'Coordinator 的菜单' });
  await replies();
  await advance(1000);
  expect(record.readSeq).toBe(120);

  // Closing it moves nothing and changes no size: only the click itself asks for another look, within 250 ms.
  const back = canvas().getByRole('button', { name: '关掉菜单' });
  back.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  back.click();
  await advance(300);
  expect(canvas().queryByRole('dialog', { name: 'Coordinator 的菜单' })).toBeNull();
  expect(record.readSeq).toBe(122);
});

test('Thread 往上翻着、新回复不在可见区域里时不记，滚到看得见它就记', async () => {
  const record = await open();
  const view = document.querySelector<HTMLElement>('.th-scroll')!;
  view.scrollTop = 0;
  await advance(300);
  await replies();
  await advance(1000);
  expect(view.scrollTop).toBeLessThan(view.scrollHeight - view.clientHeight - 100);
  expect(record.readSeq).toBe(120);

  view.scrollTop = view.scrollHeight;
  await advance(300);
  expect(record.readSeq).toBe(122);
});

test('跨断点换规则：缩到手机宽度按手机的记（不看焦点），回到桌面宽度又要人在', async () => {
  const record = await open();
  userClock.focus = false;
  window.dispatchEvent(new Event('blur'));
  await page.viewport(767, 800);
  await until(() => expect(document.querySelector('.crd:not([data-kept-hidden] *).mobile')).not.toBeNull());
  await replies();
  await advance(600);
  expect(record.readSeq).toBe(122);

  await page.viewport(768, 800);
  await until(() => expect(document.querySelector('.crd:not([data-kept-hidden] *).mobile')).toBeNull());
  playCoordinator(server, LONG_ID, (demo) => ({
    ...demo,
    work: {
      ...demo.work,
      entries: [...demo.work.entries, userSays(123, AT, '第 62 个问题', 62), routerReply(124, AT, 62, '第 62 个回答')],
      blocks: [...demo.work.blocks, { n: 62, state: 'done' }],
    },
  }));
  record.settledReply = { seq: 124, at: AT, preview: '第 62 个回答' };
  playCoordinator(server, LONG_ID, (demo) => demo);
  await until(() => expect(canvas().getByText('第 62 个回答')).toBeVisible());
  await advance(1000);
  expect(record.readSeq).toBe(122);

  userClock.focus = true;
  window.dispatchEvent(new Event('focus'));
  await advance(300);
  expect(record.readSeq).toBe(124);
});

test('上报失败后连着按键不重发同一个位置；位置前进、人回来时再报', async () => {
  const record = await open();
  const markRead = vi.spyOn(sync.coordinators, 'markRead').mockRejectedValue(new Error('500'));
  await replies();
  await advance(300);
  expect(markRead.mock.calls).toEqual([[LONG_ID, 122]]);

  for (let i = 0; i < 5; i++) {
    document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    await advance(300);
  }
  expect(markRead).toHaveBeenCalledTimes(1);

  // Away and back: the same position is tried once more.
  userClock.focus = false;
  window.dispatchEvent(new Event('blur'));
  userClock.focus = true;
  window.dispatchEvent(new Event('focus'));
  await advance(300);
  expect(markRead.mock.calls).toEqual([
    [LONG_ID, 122],
    [LONG_ID, 122],
  ]);

  // A newer reply read: the position moved on, so it is reported.
  playCoordinator(server, LONG_ID, (demo) => ({
    ...demo,
    work: {
      ...demo.work,
      entries: [...demo.work.entries, userSays(123, AT, '第 62 个问题', 62), routerReply(124, AT, 62, '第 62 个回答')],
      blocks: [...demo.work.blocks, { n: 62, state: 'done' }],
    },
  }));
  record.settledReply = { seq: 124, at: AT, preview: '第 62 个回答' };
  playCoordinator(server, LONG_ID, (demo) => demo);
  await until(() => expect(canvas().getByText('第 62 个回答')).toBeVisible());
  await advance(300);
  expect(markRead.mock.calls.at(-1)).toEqual([LONG_ID, 124]);
  const calls = markRead.mock.calls.length;
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
  await advance(300);
  expect(markRead).toHaveBeenCalledTimes(calls);

  // The server is back: the next return of the user reports it.
  markRead.mockRestore();
  userClock.focus = false;
  window.dispatchEvent(new Event('blur'));
  userClock.focus = true;
  window.dispatchEvent(new Event('focus'));
  await advance(300);
  expect(record.readSeq).toBe(124);
});

test('只显示的工作页（没有给已读位置）什么都不记', async () => {
  const markRead = vi.spyOn(sync.coordinators, 'markRead');
  // A story whose play only looks: the page is what is under test, not the story's steps.
  const Plain = composeStory(Walk, workMeta);
  await page.viewport(1280, 800);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  await Plain.run();
  await canvas().findByRole('main', { name: 'Thread' }, LONG);
  moved();
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
  await advance(1000);
  expect(markRead).not.toHaveBeenCalled();
  markRead.mockRestore();
});
