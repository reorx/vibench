import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { pick, write } from '@/lib/coordinator-answers.ts';
import { answerDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { itemsOf } from '@/storybook/coordinator/build.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { DEPUTY_ID, deputyWorld, judged } from '@/storybook/scenes/coordinator-deputy.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import {
  GROUPED_ID,
  groupedCoordinator,
  groupedWorld,
  PLAN_REPLY,
  PLANNER,
  SUMMARY,
} from '@/storybook/scenes/coordinator-questions.ts';
import '@/index.css';

// Where the answer panel stands (grouped-questions.md「答题面板」): over the bottom of its column
// with its foot on the 「等你回答」 bar, the Thread above it still read and scrolled; and that what was
// chosen is there after the page is loaded again in the same tab.

const LONG = { timeout: 4000 };
const frames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

let mounted: { root: Root; host: HTMLElement } | undefined;

/** The app at an address, mounted anew: what a load of the page has, the tab's storage kept. */
function open(url: string) {
  unload();
  openVersions();
  stream.start();
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return within(host);
}

async function load(url: string) {
  const canvas = open(url);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  return { canvas, thread };
}

function unload() {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  stream.stop();
  sync.dispose();
  queryClient.clear();
}

beforeEach(() => {
  window.sessionStorage.clear();
  server.reset(groupedWorld());
});

afterEach(() => {
  unload();
  answerDrafts.clearAll();
});

const box = (element: Element) => element.getBoundingClientRect();
const row = (thread: HTMLElement, words: RegExp) =>
  within(within(thread).getByRole('group', { name: '等你回答' })).getByRole('button', { name: words });
const panelIn = (root: HTMLElement) => within(root).findByRole('region', { name: '回答问题' }, LONG);

test('面板按最高的一页定高，下沿贴着「等你回答」条；上面的 Thread 能读能滚', async () => {
  await page.viewport(1440, 900);
  const { thread } = await load(paths.coordinator(GROUPED_ID));
  await within(thread).findByText(SUMMARY, undefined, LONG);
  const scroll = thread.querySelector<HTMLElement>('.scroll')!;
  await waitFor(() => expect(within(thread).getByRole('group', { name: '等你回答' })).toBeVisible(), LONG);
  await userEvent.click(row(thread, /app-download-planning/));
  const panel = await panelIn(thread);
  await frames();
  const bar = within(thread).getByRole('group', { name: '等你回答' });
  expect(Math.abs(box(panel).bottom - box(bar).top)).toBeLessThanOrEqual(1);
  expect(box(panel).height).toBeLessThanOrEqual(box(thread).height * 0.64 + 1);
  const tabs = within(panel).getByRole('navigation', { name: '选择题目' });
  const top = box(tabs).top;
  await userEvent.click(within(tabs).getByRole('button', { name: 'Q2' }));
  expect(box(tabs).top).toBe(top);
  expect(getComputedStyle(panel).boxShadow).not.toBe('none');

  // The Router's summary was at the end: it is still above the panel, not under it.
  await waitFor(
    () => expect(box(within(thread).getByText(SUMMARY)).bottom).toBeLessThanOrEqual(box(panel).top),
    LONG,
  );
  expect(box(within(thread).getByText(SUMMARY)).top).toBeGreaterThanOrEqual(box(scroll).top);
  const at = scroll.scrollTop;
  scroll.scrollTop = at - 200;
  await frames();
  expect(scroll.scrollTop).toBe(at - 200);
});

test('在 Worker 的会话里开的面板在那一栏下部，离开那条会话就收起', async () => {
  await page.viewport(1440, 900);
  const { canvas, thread } = await load(`${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}`);
  const workers = canvas.getByRole('complementary', { name: 'Workers' });
  const card = await within(workers).findByRole('region', { name: '问题组 Q1–Q3' }, LONG);
  await userEvent.click(within(card).getByRole('button', { name: '去回答' }));
  const panel = await panelIn(workers);
  await frames();
  expect(canvas.getAllByRole('region', { name: '回答问题' })).toHaveLength(1);
  expect(box(panel).left).toBeGreaterThanOrEqual(box(workers).left);
  expect(box(panel).right).toBeLessThanOrEqual(box(workers).right);
  expect(Math.abs(box(workers).bottom - box(panel).bottom - 12)).toBeLessThanOrEqual(1);
  expect(box(panel).height).toBeLessThanOrEqual(box(workers).height * 0.64 + 1);
  await userEvent.click(within(panel).getByRole('button', { name: '最大化' }));
  const max = await panelIn(thread);
  // From line to line: the Thread's own edges.
  expect(box(max).left).toBe(box(thread).left + thread.clientLeft);
  expect(box(max).bottom).toBe(box(thread).bottom);
  expect(box(max).top).toBe(box(thread.querySelector('header')!).bottom);
  await userEvent.keyboard('a');
  await within(max).findByRole('region', { name: 'Question Q2' });
  await userEvent.keyboard('{ArrowRight}');
  await within(max).findByRole('region', { name: 'Question Q3' });
  await userEvent.keyboard('{Escape}');
  expect(within(await panelIn(workers)).getByRole('region', { name: 'Question Q3' })).toBeVisible();
  await userEvent.click(within(workers).getByRole('button', { name: 'Workers' }));
  await waitFor(() => expect(canvas.queryAllByRole('region', { name: '回答问题' })).toHaveLength(0), LONG);
});

test('答到一半刷新页面：再打开，选的、写的、跳过的都在', async () => {
  await page.viewport(1440, 900);
  const first = await load(paths.coordinator(GROUPED_ID));
  await waitFor(() => expect(row(first.thread, /app-download-planning/)).toBeVisible(), LONG);
  await userEvent.click(row(first.thread, /app-download-planning/));
  let panel = await panelIn(first.thread);
  await userEvent.click(await within(panel).findByRole('button', { name: /只做后台/ }, LONG));
  await userEvent.click(within(panel).getByRole('button', { name: '写一段话' }));
  await userEvent.type(await within(panel).findByRole('textbox', { name: '自己写回答' }, LONG), '  写到一半');
  await userEvent.click(within(panel).getByRole('button', { name: /^Q3/ }));
  await userEvent.click(within(panel).getByRole('button', { name: '跳过这题' }));

  // A real load starts with nothing in memory: what survives it is what the tab's storage holds.
  const kept = Object.entries(window.sessionStorage).filter(([key]) => key.startsWith('vibench:coordinator-answers:'));
  expect(kept).toHaveLength(1);
  expect(kept[0]![1]).toContain('只做后台');
  const { thread } = await load(paths.coordinator(GROUPED_ID));
  await waitFor(() => expect(row(thread, /app-download-planning/)).toBeVisible(), LONG);
  // The panel is a view of the page that was left; what was chosen is the tab's.
  expect(within(thread).queryByRole('region', { name: '回答问题' })).toBeNull();
  await userEvent.click(row(thread, /app-download-planning/));
  panel = await panelIn(thread);
  expect(within(panel).getByRole('button', { name: '改答 Q1' }).textContent).toContain('只做后台');
  expect(within(panel).getByRole('button', { name: '改答 Q3' }).textContent).toContain('没回答');
  // Q2 had words and so counted as answered; opened, they are as written.
  await userEvent.click(within(panel).getByRole('button', { name: /^Q2/ }));
  expect(within(panel).getByRole<HTMLTextAreaElement>('textbox', { name: '自己写回答' }).value).toBe('  写到一半');
  expect(within(panel).getByRole('button', { name: '核对' })).toHaveAttribute('aria-description', '已答 2 / 3');
  expect(server.coordinatorWrites).toEqual([]);
});

test.each([1440, 390])('%i 宽：完整消息紧挨 Worker，能跨页定位提问引用的回合', async (width) => {
  const record = groupedCoordinator();
  const id = 'as_' + PLANNER;
  const later = itemsOf(id, 3, 1);
  const at = '2026-12-03T08:00:00.000Z';
  record.demo.sessions[id] = [
    ...record.demo.sessions[id]!,
    ...Array.from({ length: 80 }, (_, i) => [
      later.input(at, '跟进 ' + i),
      later.text(at, '后续进展 ' + i),
      later.end(at),
    ]).flat(),
  ];
  server.reset(coordinatorWorld({ coordinators: [record] }));
  await page.viewport(width, 844);
  const { canvas } = await load(paths.coordinator(GROUPED_ID) + '?question=1');
  const panel = await canvas.findByRole('region', { name: '回答问题' }, LONG);
  const controls = within(panel);
  const worker = controls.getByRole('button', { name: new RegExp(PLANNER) });
  const more = controls.getByRole('button', { name: '查看完整消息' });
  expect(box(more).left - box(worker).right).toBeGreaterThanOrEqual(0);
  expect(box(more).left - box(worker).right).toBeLessThanOrEqual(10);
  expect(box(more).top).toBeLessThan(box(worker).bottom);
  expect(more.scrollWidth).toBeLessThanOrEqual(more.clientWidth);
  if (width === 390) await userEvent.click(controls.getByRole('button', { name: '最大化' }));
  await userEvent.click(controls.getByRole('button', { name: '查看完整消息' }));
  const workers = await canvas.findByRole('complementary', { name: 'Workers' }, LONG);
  const reply = await within(workers).findByText(PLAN_REPLY, undefined, LONG);
  const scroll = workers.querySelector('.session-scroll')!;
  await waitFor(() => {
    expect(box(reply).top).toBeGreaterThanOrEqual(box(scroll).top);
    expect(box(reply).bottom).toBeLessThanOrEqual(box(scroll).bottom);
  });
  if (width === 1440) expect(panel).not.toHaveAttribute('data-max');
});

test('最大化初次打开和换题时抽屉贴合当前页，补充或核对时增高', async () => {
  await page.viewport(1440, 900);
  const { canvas } = await load(paths.coordinator(GROUPED_ID) + '?question=1');
  const panel = await canvas.findByRole('region', { name: '回答问题' }, LONG);
  const click = (name: string) => userEvent.click(within(panel).getByRole('button', { name }));
  await click('最大化');
  const low = panel.querySelector('.qp-low')!;
  // The line 标注这道题 is the first thing under the Question, as high on every page.
  const gap = () => box(panel.querySelector('.lb')!).top - box(panel.querySelector('[data-shown] .qp-opts')!).bottom;
  const initial = box(low).height;
  expect(gap()).toBeLessThanOrEqual(12);
  await click('写一段话');
  expect(box(low).height).toBeGreaterThan(initial);
  await click('Q2');
  expect(panel.querySelector('header')).toHaveTextContent('Q2');
  expect(gap()).toBeLessThanOrEqual(12);
  await click('核对答案');
  expect(box(low).height).toBeGreaterThan(initial);
  await click('退出最大化');
  await click('最大化');
  expect(within(panel).getByRole('textbox', { name: '整组补充' })).toBeVisible();
});

test('取消时缩小高度、跨桌面断点再回手机，勾选、长原因和底栏保留', async () => {
  await page.viewport(390, 844);
  const { canvas } = await load(paths.coordinator(GROUPED_ID) + '?question=1');
  const click = async (name: string) => userEvent.click(await canvas.findByRole('button', { name }, LONG));
  await click('最大化');
  await click('核对答案');
  await click('取消问题');
  const choice = () => canvas.getByRole('checkbox', { name: /Q2/ });
  await userEvent.click(choice());
  const reason = '演示已经结束。'.repeat(60);
  const field = () => canvas.getByRole('textbox', { name: '取消原因（可选）' });
  await userEvent.fill(field(), reason);
  for (const [width, height] of [
    [390, 385],
    [1200, 850],
    [390, 844],
  ] as const) {
    await page.viewport(width, height);
    await frames();
    const confirm = await canvas.findByRole('button', { name: '确认取消 Q2' }, LONG);
    expect(choice()).toBeChecked();
    expect(field()).toHaveValue(reason);
    expect(box(confirm).bottom).toBeLessThanOrEqual(height);
    expect(box(confirm).right).toBeLessThanOrEqual(width);
    expect(confirm.closest('.apn')!.querySelector('.qp-page')!.clientHeight).toBeGreaterThan(0);
  }
  await click('返回核对');
  expect(canvas.getByRole('button', { name: '取消问题' })).toHaveFocus();
});

test('手机答题缩小窗口、切到桌面再回手机，原题、补充和滚动区保留', async () => {
  await page.viewport(390, 844);
  const url = paths.coordinator(GROUPED_ID) + '?question=1';
  const { canvas, thread } = await load(url);
  const click = async (name: string | RegExp) => userEvent.click(await canvas.findByRole('button', { name }, LONG));
  await click('最大化');
  const max = await canvas.findByRole('region', { name: '回答问题' });
  expect(box(max).height).toBe(window.innerHeight);
  await click(/只做后台/);
  await click('写一段话');
  await userEvent.type(await canvas.findByRole('textbox', { name: '自己写回答' }), '  半句 ');
  await page.viewport(320, 376);
  await frames();
  const action = await canvas.findByRole('button', { name: '核对答案' });
  expect(box(action).bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(box(thread.querySelector('.th-scroll')!).height).toBe(0);
  expect(canvas.queryByRole('region', { name: '完整消息' })).toBeNull();
  expect(document.querySelector('.apn')!.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await userEvent.click(action);
  await userEvent.type(await canvas.findByRole('textbox', { name: '整组补充' }), ' 整组 ');
  await page.viewport(1024, 768);
  await waitFor(() => expect(within(thread).getByRole('textbox', { name: '整组补充' })).toHaveValue(' 整组 '));
  await page.viewport(390, 844);
  await waitFor(() => expect(canvas.getByRole('main', { name: 'Thread' })).toBe(thread));
  expect((await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: '整组补充' })).value).toBe(' 整组 ');
  const again = await load(url);
  expect((await again.canvas.findByRole<HTMLTextAreaElement>('textbox', { name: '整组补充' }, LONG)).value).toBe(
    ' 整组 ',
  );
  await userEvent.click(again.canvas.getByRole('button', { name: '改答 Q2' }));
  expect(again.canvas.getByRole<HTMLTextAreaElement>('textbox', { name: '自己写回答' }).value).toBe('  半句 ');
  expect(server.coordinatorWrites).toEqual([]);
});

test('普通卡选完题签不挪动，键盘挤小窗口后仍看得见正在写的补充', async () => {
  await page.viewport(375, 812);
  const { canvas } = await load(paths.coordinator(GROUPED_ID) + '?question=1');
  const panel = await canvas.findByRole('region', { name: '回答问题' }, LONG);
  const here = within(panel);
  const tabs = here.getByRole('navigation');
  const top = box(tabs).top;
  await userEvent.click(here.getByRole('button', { name: /只做后台/ }));
  expect(box(tabs).top).toBe(top);
  await userEvent.click(here.getByRole('button', { name: 'Q1' }));
  await userEvent.click(here.getByRole('button', { name: '补充说明' }));
  const field = here.getByRole('textbox', { name: '自己写回答' });
  await userEvent.type(field, '保留原配色');
  await page.viewport(375, 390);
  await frames();
  expect(box(field).bottom).toBeLessThanOrEqual(box(panel.querySelector('footer')!).top + 1);
  expect(field).toHaveFocus();
  await userEvent.click(here.getByRole('button', { name: '清除选项' }));
  expect(field).toHaveValue('保留原配色');
  expect(here.getByRole('button', { name: /只做后台/ })).toHaveAttribute('aria-pressed', 'false');
});

test('退出登录清掉这个标签里的答题草稿', async () => {
  await page.viewport(1440, 900);
  answerDrafts.change(GROUPED_ID, 1, (draft) => pick(draft, 1, '只做后台'));
  const kept = () => Object.keys(window.sessionStorage).filter((key) => key.startsWith('vibench:coordinator-answers:'));
  expect(kept()).toHaveLength(1);
  const canvas = open(paths.home());
  await userEvent.click(await canvas.findByRole('button', { name: '导航与账号' }, LONG));
  await userEvent.click(await within(document.body).findByRole('menuitem', { name: '退出登录' }, LONG));
  await waitFor(() => expect(kept()).toEqual([]), LONG);
});

const change = (thread: HTMLElement, n: number) =>
  within(thread).findByRole('button', { name: `改 Q${n}` }, LONG);
const judge = () => playCoordinator(server, DEPUTY_ID, (demo) => ({ ...demo, work: judged(demo.work) }));

test('写到一半的题被 deputy 定了：重新加载后再开这一组，它和写的话都还在', async () => {
  await page.viewport(1440, 900);
  server.reset(deputyWorld());
  const { thread } = await load(paths.coordinator(DEPUTY_ID));
  await userEvent.click(await within(thread).findByRole('button', { name: '去回答' }, LONG));
  const panel = await panelIn(thread);
  await userEvent.click(within(panel).getByRole('button', { name: '写一段话' }));
  await userEvent.type(await within(panel).findByRole('textbox', { name: '自己写回答' }), '重试两次');
  judge();
  await change(thread, 1);

  const again = await load(paths.coordinator(DEPUTY_ID));
  await userEvent.click(await within(again.thread).findByRole('button', { name: '去回答' }, LONG));
  const reopened = await panelIn(again.thread);
  await userEvent.click(within(reopened).getByRole('button', { name: 'Q1' }));
  const first = await within(reopened).findByRole('region', { name: 'Question Q1' }, LONG);
  expect(within(first).getByRole('textbox', { name: '自己写回答' })).toHaveValue('重试两次');
});

test('只改一道：提交后同组别的题写的和整组补充都还在，另一道没写过的不进面板', async () => {
  await page.viewport(1440, 900);
  server.reset(deputyWorld(judged));
  const { thread } = await load(paths.coordinator(DEPUTY_ID));
  const group = coordinatorOf(server, DEPUTY_ID).demo.work.questions[0]!.askedEntry;
  await change(thread, 1);
  answerDrafts.change(DEPUTY_ID, group, (draft) => ({ ...write(draft, 3, '只给我看'), note: '先别上线' }));
  await userEvent.click(await change(thread, 1));
  const panel = await panelIn(thread);
  const tabs = within(panel).getByRole('navigation', { name: '选择题目' });
  expect(within(tabs).getAllByRole('button').map((tab) => tab.textContent)).toEqual(['Q1', '核对']);
  expect(within(panel).queryByRole('textbox', { name: '整组补充' })).toBeNull();
  await userEvent.click(within(panel).getByRole('button', { name: /不重试/ }));
  await userEvent.click(within(panel).getByRole('button', { name: '提交' }));
  await waitFor(() => expect(within(thread).queryByRole('region', { name: '回答问题' })).toBeNull(), LONG);
  const { questions } = coordinatorOf(server, DEPUTY_ID).demo.work;
  expect(questions.map(({ status }) => status)).toEqual(['answered', 'open', 'open']);
  expect(answerDrafts.draft(DEPUTY_ID, group, questions)).toMatchObject({ 3: { text: '只给我看' }, note: '先别上线' });
});

test('「deputy 替你定了」的列表和答题面板一样宽，下沿贴着那一行；两行之间没有缝', async () => {
  await page.viewport(1440, 900);
  server.reset(deputyWorld(judged));
  const { thread } = await load(paths.coordinator(DEPUTY_ID));
  const line = await within(thread).findByRole('button', { name: /deputy 替你定了 1 题/ }, LONG);
  const asks = within(thread).getByRole('group', { name: '等你回答' });
  const block = line.closest('.asks')!;
  expect(Math.abs(box(asks).bottom - box(block).top)).toBeLessThanOrEqual(1);
  await userEvent.click(line);
  const list = await within(document.body).findByRole('dialog', { name: 'deputy 替你定了 1 题' }, LONG);
  await waitFor(() => expect(Math.abs(box(list).bottom - box(asks).top)).toBeLessThanOrEqual(1), LONG);
  expect(Math.abs(box(list).width - box(asks).width)).toBeLessThanOrEqual(1);
});
