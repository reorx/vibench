import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { forgetRedraws, redraws } from '@/lib/redraws.ts';
import { flag, question, task, worker } from '@/storybook/coordinator/build.ts';
import { keepOpen } from '@/storybook/rails.ts';
import {
  answerDrafts,
  coordinatorDrafts,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { coordinatorWorld, LONG_ID as ID, longCoordinator } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// On the phone the work page draws the Thread first and the two columns under it once the Thread is there, or at
// once when the user goes to one before that (MobileWork.tsx, `SideColumn`). An archived Worker's row out of view
// is not laid out, on the desktop too (coordinator.css). kb/plans/2026-12-22-ui-speed.md.

const LONG = { timeout: 4000 };
/** As many archived Workers as the live Coordinator this was measured on. */
const ARCHIVED = 152;
const AT = Date.UTC(2026, 11, 3, 7, 0);
const LAST_REPLY = '第 60 个回答';
const INPUT = '对 Coordinator 说，或用 @名字 对某个 Worker 说';

const frames = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
};

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
  coordinatorDrafts.clear();
  answerDrafts.clearAll();
  keepOpen();
});

function world(threadHeld: boolean, archived: number) {
  const record = longCoordinator();
  const { work } = record.demo;
  work.workers = Array.from({ length: archived }, (_, index) => {
    const at = new Date(AT + index * 60_000).toISOString();
    return worker(`done-${index + 1}`, null, {
      status: 'archived',
      role: 'execute',
      archivedAt: at,
      lastMessage: {
        seq: 2,
        at,
        text: `第 ${index + 1} 件事做完了，测试和类型检查都通过，改动已经合并，没有留下要接着做的事。`,
      },
    });
  });
  work.tasks = [task(1, '还在做的事', { status: 'doing' }), task(2, '做完的事', { status: 'done' })];
  work.flags = [flag(1, '测试机连不上', { impact: '远程测试跑不了' })];
  work.questions = [question(1, '评论要不要一起搜？', { askedEntry: 119 })];
  record.readSeq = 120;
  const held = coordinatorWorld({ coordinators: [record] });
  held.answers = Object.fromEntries(Object.keys(server.api).map((call) => [call, { delayMs: 0 }]));
  if (threadHeld) held.answers.getCoordinatorThread = { holdResponse: true };
  return held;
}

const crd = () => document.querySelector<HTMLElement>('.crd:not([data-kept-hidden] *)')!;
const left = () => document.querySelector<HTMLElement>('.crd:not([data-kept-hidden] *) > .left');
const right = () => document.querySelector<HTMLElement>('.crd:not([data-kept-hidden] *) > .right');
const thread = () => document.querySelector<HTMLElement>('.th-scroll')!;
const rows = () => [...right()!.querySelectorAll<HTMLElement>('.wrow')];

/** `archived`: few where their number is not the point, so that the test does not draw a long list. */
function open(target: string, { width = 390, threadHeld = false, archived = 20 } = {}) {
  server.reset(world(threadHeld, archived));
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  const router = createMemoryRouter(routes, { initialEntries: [paths.coordinator(ID) + target] });
  return page.viewport(width, 844).then(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <RouterProvider router={router} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    return { host, router, canvas: within(host) };
  });
}

/** Runs `look` in the very commit that first draws the Thread's entries, before the browser paints it. */
function atFirstThread<T>(look: () => T): Promise<T> {
  return new Promise((resolve) => {
    const seen = new MutationObserver(() => {
      if (!thread()?.textContent?.includes(LAST_REPLY)) return;
      seen.disconnect();
      resolve(look());
    });
    seen.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
}

test('手机第一次画出 Thread 时只有它自己，随后补上两栏，内容完整', async () => {
  const first = atFirstThread(() => ({
    elements: mounted!.host.querySelectorAll('*').length,
    composer: !!document.querySelector('.crd:not([data-kept-hidden] *) .composer textarea'),
    head: !!document.querySelector('.crd:not([data-kept-hidden] *) .center > .head'),
    sides: [left(), right()].filter(Boolean).length,
  }));
  await open('', { archived: ARCHIVED });
  const drawn = await first;
  expect.soft(drawn.elements).toBeLessThanOrEqual(1200);
  expect(drawn).toMatchObject({ composer: true, head: true, sides: 0 });

  await waitFor(() => expect(left() && right()).toBeTruthy(), LONG);
  // All of them archived: the group stands open, the latest first.
  const group = right()!.querySelector<HTMLElement>('section[aria-label="已归档"]')!;
  expect(group.querySelector('.sec-h')!.textContent).toBe('已归档· 152');
  expect(group.querySelector('.sec-h')).toHaveAttribute('aria-expanded', 'true');
  expect(rows().map((row) => row.querySelector('.nm')!.textContent)).toEqual(
    Array.from({ length: ARCHIVED }, (_, index) => `done-${ARCHIVED - index}`),
  );
  expect(rows()[0]!.textContent).toContain('第 152 件事做完了');
  expect([...left()!.querySelectorAll('.sec')].map((section) => section.getAttribute('aria-label'))).toEqual([
    'Status',
    'Flags',
    'Questions',
    'Tasks',
    'Artifacts',
    'Decisions',
  ]);
  // Still under the Thread, in their order around it.
  expect(getComputedStyle(right()!).visibility).toBe('hidden');
  expect([...crd().querySelectorAll(':scope > .col')].map((column) => column.classList[1])).toEqual([
    'left',
    'center',
    'right',
  ]);
});

test('补画之前打开左栏或 Worker 栏，内容立刻在；画过就留着，展开和选中的 Worker 不丢', async () => {
  const { canvas } = await open('', { threadHeld: true });
  (await canvas.findByRole('button', { name: '查看全局' }, LONG)).click();
  await waitFor(() => expect(crd().dataset.surface).toBe('global'), LONG);
  const column = left();
  // The Thread's entries are kept back, so their coming has not drawn it.
  await waitFor(() => expect(server.responseHeld('getCoordinatorThread')).toBe(true), LONG);
  expect(thread().textContent).not.toContain(LAST_REPLY);
  within(column!)
    .getByRole('button', { name: /已完成 1/ })
    .click();
  await within(column!).findByText('做完的事', undefined, LONG);
  expect(right()).toBeNull();

  canvas.getByRole('button', { name: '关闭全局' }).click();
  await waitFor(() => expect(crd().dataset.surface).toBeUndefined(), LONG);
  canvas.getByRole('button', { name: /全部 Worker/ }).click();
  await waitFor(() => expect(crd().dataset.surface).toBe('workers'), LONG);
  expect(rows()).toHaveLength(20);
  const workers = right();
  rows()[3]!.querySelector('button')!.click();
  await within(workers!).findByRole('button', { name: 'done-17 的信息' }, LONG);

  // The Thread comes: both columns are the ones already drawn.
  server.releaseResponse('getCoordinatorThread');
  await canvas.findByText(LAST_REPLY, undefined, LONG);
  await frames();
  expect(left()).toBe(column);
  expect(within(column!).getByText('做完的事')).toBeInTheDocument();
  expect(right()).toBe(workers);
  expect(within(workers!).getByRole('button', { name: 'done-17 的信息' })).toBeVisible();
});

test.each([
  ['Worker', '?worker=done-3', () => within(right()!).getByRole('button', { name: 'done-3 的信息' })],
  ['Task', '?task=2', () => within(left()!).getByText('做完的事')],
  ['Flag', '?flag=1', () => within(document.querySelector<HTMLElement>('.mob-flag')!).getByText('远程测试跑不了')],
  [
    'Question',
    '?question=1',
    () => within(document.querySelector<HTMLElement>('.mob-tray')!).getByRole('region', { name: 'Question Q1' }),
  ],
])('地址带 %s 时直接打开那一层，不等 Thread', async (_, target, there) => {
  await open(target, { threadHeld: true });
  await waitFor(() => expect(there()).toBeVisible(), LONG);
  // The Thread's entries are kept back, so its coming has not drawn the layer.
  await waitFor(() => expect(server.responseHeld('getCoordinatorThread')).toBe(true), LONG);
  expect(thread().textContent).not.toContain(LAST_REPLY);
});

test('补画两栏时 Thread 不动也不重画，正在写的话和焦点还在', async () => {
  let anchor!: HTMLElement;
  const offset = () => anchor.getBoundingClientRect().top - thread().getBoundingClientRect().top;
  const first = atFirstThread(() => {
    const input = document.querySelector<HTMLTextAreaElement>('.crd:not([data-kept-hidden] *) .composer textarea')!;
    input.focus();
    thread().scrollTop = 300;
    anchor = [...thread().querySelectorAll<HTMLElement>('[data-anchor]')].find(
      (mark) => mark.getBoundingClientRect().bottom > thread().getBoundingClientRect().top,
    )!;
    forgetRedraws();
    return { input, offset: offset(), sides: left() ?? right() };
  });
  await open('');
  const before = await first;
  expect(before.sides).toBeNull();
  await (cdp() as unknown as { send: (method: string, params: object) => Promise<unknown> }).send('Input.insertText', {
    text: '写到一半',
  });
  await waitFor(() => expect(left() && right()).toBeTruthy(), LONG);
  await frames();
  expect(Math.abs(offset() - before.offset)).toBeLessThan(2);
  expect(document.activeElement).toBe(before.input);
  expect(document.activeElement).toHaveAccessibleName(INPUT);
  expect(before.input.value).toBe('写到一半');
  expect(redraws('ThreadPiece')).toEqual([]);
  expect(redraws('Rich')).toEqual([]);
});

test.each([
  ['手机', 390],
  ['桌面', 1440],
])('%s：视口外的归档 Worker 不排版，估的高度就是一行的高度，滚到时照常画', async (_, width) => {
  keepOpen('workers');
  const { canvas } = await open('', { width, archived: ARCHIVED });
  await canvas.findByText(LAST_REPLY, undefined, LONG);
  await waitFor(() => expect(right()).not.toBeNull(), LONG);
  if (width === 390) canvas.getByRole('button', { name: /全部 Worker/ }).click();
  await waitFor(() => expect(getComputedStyle(right()!).visibility).toBe('visible'), LONG);
  await frames();
  const list = right()!.querySelector<HTMLElement>('.wklist')!;
  const laidOut = (row: HTMLElement) => row.querySelector('.nm')!.checkVisibility({ contentVisibilityAuto: true });
  expect(laidOut(rows()[0]!)).toBe(true);
  expect(laidOut(rows().at(-1)!)).toBe(false);
  expect(rows().filter(laidOut).length).toBeLessThan(ARCHIVED / 3);

  // The rows out of view stand at the height they will have: the list is as long as with all of them laid out.
  const estimated = list.scrollHeight;
  const all = document.createElement('style');
  all.textContent = '.crd .wklist * { content-visibility: visible !important }';
  document.head.append(all);
  const real = list.scrollHeight;
  all.remove();
  expect(Math.abs(estimated - real)).toBeLessThanOrEqual(2);

  // The browser's own find reaches a row that is not laid out.
  expect((window as unknown as { find: (words: string) => boolean }).find('第 1 件事做完了')).toBe(true);
  list.scrollTop = list.scrollHeight;
  await waitFor(() => expect(laidOut(rows().at(-1)!)).toBe(true), LONG);
  // What a row draws past its text (the ground under the pointer, the ring of the focus) is not cut off.
  const row = rows().at(-1)!.querySelector('button')!.getBoundingClientRect();
  const box = rows().at(-1)!.parentElement!.getBoundingClientRect();
  expect(row.left).toBeGreaterThanOrEqual(box.left);
  expect(row.right).toBeLessThanOrEqual(box.right);
});
