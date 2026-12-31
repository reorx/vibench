import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';
import { appStart } from '@/storybook/coordinator/home-demo.ts';
import { userSays } from '@/storybook/coordinator/build.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { annotationDrafts, openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { DESIGN, REVIEW_ID, reviewWorld } from '@/storybook/scenes/coordinator-review.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import '@/index.css';

// Where a file is looked at (kb/plans/2026-12-30-viewer-area/index.md): over the page beside the sidebar, which goes on
// working, or over the whole window by 「最大化」. The clicks and keys are the browser's own, so that what lies on top is
// what gets them.

type DemoWork = NonNullable<ReturnType<typeof reviewWorld>['coordinators']>[number]['demo']['work'];
const LONG = { timeout: 5000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;
const { name: windowName } = window;
let listening = new AbortController();

afterEach(() => {
  listening.abort();
  listening = new AbortController();
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  router.dispose();
  stream.stop();
  sync.dispose();
  queryClient.clear();
  annotationDrafts.clear();
  keepOpen();
  localStorage.removeItem(SIDEBAR_KEY);
  window.name = windowName;
});

async function open(
  address = paths.coordinator(REVIEW_ID),
  [width, height] = [1440, 860],
  change?: (work: DemoWork) => void,
) {
  await page.viewport(width!, height!);
  const reviewing = reviewWorld('many');
  change?.(reviewing.coordinators![0]!.demo.work);
  server.reset(
    coordinatorWorld({ ...reviewing, coordinators: [...appStart().coordinators, ...reviewing.coordinators!] }),
  );
  keepOpen('components');
  openVersions();
  stream.start();
  router = createMemoryRouter(routes, { initialEntries: [address] });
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
}

const there = <T extends Element = HTMLElement>(selector: string) =>
  waitFor(() => {
    const found = document.querySelector<T>(selector);
    expect(found, selector).not.toBeNull();
    return found!;
  }, LONG);
const viewer = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
const shown = async (words: string) => {
  await waitFor(() => expect(viewer()?.querySelector('[data-viewer-head]')?.textContent).toContain(words), LONG);
  return viewer()!;
};
const gone = () => waitFor(() => expect(viewer()).toBeNull(), LONG);
const file = async (n: number) => userEvent.click(await there(`[data-artifact="A${n}"]`));
const box = (element: Element) => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return [left, top, right, bottom].map(Math.round);
};
const sheet = () => box(document.querySelector('.mn-sheet')!);
const WINDOW = () => [0, 0, innerWidth, innerHeight];
const size = (name: '最大化' | '退出最大化') => body.getByRole('button', { name });
const escape = () => userEvent.keyboard('{Escape}');
const at = () => router.state.location.pathname + router.state.location.search;
const thread = () => body.findByRole('main', { name: 'Thread' }, LONG);
/** Whether what is seen at its middle is this. */
const onTop = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};
const rowOf = (id: string) => document.querySelector<HTMLElement>(`.sb a[href="${paths.coordinator(id)}"]`)!;
const wait = async (words: RegExp) => {
  await userEvent.click(await there('#sb-tab-waits'));
  return waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('#sb-list .sb-hit')].find((each) =>
      words.test(each.textContent!),
    );
    expect(found).toBeDefined();
    return found!;
  }, LONG);
};
const lit = () => document.querySelector('#sb-list [aria-current="page"]')?.textContent;
/** Writes something about the file that is not sent. */
async function say(words: string) {
  const held = () => body.queryByRole('textbox', { name: '整体意见' });
  if (!held()) await userEvent.click(within(viewer()!).getByRole('button', { name: '写意见' }));
  const field = await body.findByRole('textbox', { name: '整体意见' }, LONG);
  await userEvent.click(field);
  await userEvent.type(field, words);
  return field;
}

const beside = async () => {
  expect(box(viewer()!)).toEqual(sheet());
  expect(sheet()[0]).toBe(Math.round(document.querySelector('.sb')!.getBoundingClientRect().right));
  // The page under it is out of reach, the sidebar is not.
  expect(onTop(document.querySelector('.sb-hit')!)).toBe(true);
  expect(document.querySelector('.mn-sheet > [inert]')).not.toBeNull();
  const top = document.elementFromPoint(sheet()[0]! + 60, 400);
  expect(viewer()!.contains(top)).toBe(true);
};

test('从左栏、待处理、地址打开：都只盖住右边，左侧栏照样点得到', async () => {
  await open();
  await file(10);
  await shown('A10-1');
  await beside();
  await userEvent.click(within(viewer()!).getByRole('button', { name: '关闭' }));
  await gone();
  await waitFor(() => expect(document.activeElement?.closest('[data-artifact="A10"]')).not.toBeNull(), LONG);

  await userEvent.click(await wait(/搜索接口的 plan/));
  await shown('搜索接口的 plan');
  await beside();
  expect(at()).toContain('artifact=');
});

test('从对话里的编号、消息里的附件打开也一样', async () => {
  await open(undefined, undefined, (work) => {
    const at = work.entries.at(-1)!;
    const file = { fileId: 'cfl_log', name: '记录.txt', mime: 'text/plain', size: 500, width: null, height: null };
    const said = userSays(at.seq + 1, at.at, '按这份记录查一下', null);
    work.entries = [...work.entries, { ...said, attachments: [{ ...file, delivered: true }] }];
  });
  const said = within(await thread());
  const [number] = await said.findAllByRole('button', { name: /^查看 A1[0-2]$/ }, LONG);
  await userEvent.click(number!);
  await waitFor(() => expect(viewer()).not.toBeNull(), LONG);
  await beside();
  await escape();
  await gone();

  await userEvent.click(await said.findByRole('button', { name: '查看附件 记录.txt' }, LONG));
  await shown('记录.txt');
  await beside();
  expect(size('最大化').textContent).toBe('最大化');
  await escape();
  await gone();
});

test('从 Task 详情里打开文件：详情先让开，关掉文件后还在，滚到的位置不变', async () => {
  await open(undefined, [1440, 600], ({ tasks }) => {
    Object.assign(tasks.find(({ n }) => n === 6)!, {
      content: Array.from({ length: 60 }, (_, i) => `- 第 ${i + 1} 项`).join('\n'),
      approvalEntry: 1,
      approval: { kind: 'user', by: null, staleSince: null },
      evidence: ['A10-1'],
    });
  });
  await userEvent.click(within(await body.findByRole('region', { name: 'Tasks' }, LONG)).getByText('搜索二期的规划'));
  const detail = () => body.findByRole('dialog', { name: /T6/ }, LONG);
  const scroller = async () => (await detail()).querySelector<HTMLElement>('.overflow-y-auto')!;
  await waitFor(async () => expect((await scroller()).scrollHeight).toBeGreaterThan(1000), LONG);
  (await scroller()).scrollTop = 40;
  expect((await scroller()).scrollTop).toBe(40);
  await userEvent.click(within(await detail()).getByRole('button', { name: /A10-1/ }));
  await waitFor(() => expect(viewer()).not.toBeNull(), LONG);
  await beside();
  expect(body.getAllByRole('dialog')).toHaveLength(1);
  await escape();
  await gone();
  await waitFor(async () => expect((await scroller()).scrollTop).toBe(40), LONG);
});

test('没发的附件：也在页面的位置，有「最大化」；点左侧栏亮着的那一行就关掉', async () => {
  await open();
  await userEvent.upload(
    within(await thread()).getByLabelText('选择附件'),
    new File(['第一行'], 'notes.txt', { type: 'text/plain' }),
  );
  await userEvent.click(await body.findByRole('button', { name: '查看附件 notes.txt' }, LONG));
  const dialog = await body.findByRole('dialog', { name: 'notes.txt' }, LONG);
  expect(box(dialog)).toEqual(sheet());
  await userEvent.click(size('最大化'));
  expect(box(dialog)).toEqual(WINDOW());
  await escape();
  expect(box(dialog)).toEqual(sheet());
  await userEvent.click(rowOf(REVIEW_ID));
  await waitFor(() => expect(body.queryByRole('dialog', { name: 'notes.txt' })).toBeNull(), LONG);
});

test('「最大化」紧跟「在新窗口打开」：盖住窗口再回来，网页不重新加载，写到一半的字还在', async () => {
  const loaded: (EventTarget | null)[] = [];
  document.addEventListener('load', (event) => loaded.push(event.target), { capture: true, signal: listening.signal });
  const loads = (of: Element) => loaded.filter((target) => target === of).length;
  await open(paths.coordinatorArtifact(REVIEW_ID, DESIGN));
  await shown(DESIGN);
  const frame = await there<HTMLIFrameElement>('.rv-viewer iframe');
  await waitFor(() => expect(loads(frame)).toBeGreaterThan(0), LONG);
  const before = loads(frame);
  const field = await say('写到一半');
  const link = body.getByRole('link', { name: '在新窗口打开' });
  expect(link.nextElementSibling).toBe(size('最大化'));
  expect(size('最大化').textContent).toBe('最大化');

  await userEvent.click(size('最大化'));
  expect(box(viewer()!)).toEqual(WINDOW());
  expect(onTop(rowOf(REVIEW_ID))).toBe(false);
  expect(size('退出最大化').textContent).toBe('退出最大化');
  await userEvent.click(size('退出最大化'));
  expect(box(viewer()!)).toEqual(sheet());
  expect(document.querySelector('.rv-viewer iframe')).toBe(frame);
  expect(loads(frame)).toBe(before);
  expect(field.isConnected).toBe(true);
  expect(field).toHaveValue('写到一半');
});

test('最大化时换标签仍是最大化；关掉再打开是普通大小', async () => {
  await open();
  await file(10);
  await shown('A10-1');
  await userEvent.click(size('最大化'));
  const tabs = await body.findByRole('navigation', { name: '这次请你看的文件' }, LONG);
  await userEvent.click(within(tabs).getAllByRole('button')[1]!);
  await shown('A11-1');
  expect(box(viewer()!)).toEqual(WINDOW());
  await userEvent.click(within(viewer()!).getByRole('button', { name: '关闭' }));
  await gone();
  await file(10);
  await shown('A10-1');
  expect(box(viewer()!)).toEqual(sheet());
});

test('Esc 一次退一层：离开输入框，退出最大化，再按才关，有没发的先问', async () => {
  await open();
  await file(5);
  await shown('A5-1');
  const field = await say('颜色再深一点');
  await userEvent.click(size('最大化'));
  await userEvent.click(field);
  await escape();
  expect(field).not.toHaveFocus();
  expect(box(viewer()!)).toEqual(WINDOW());
  await escape();
  expect(box(viewer()!)).toEqual(sheet());
  expect(body.queryByRole('alertdialog')).toBeNull();
  await escape();
  expect((await body.findByRole('alertdialog', undefined, LONG)).textContent).toContain('先不发也不会丢');
});

test('点别的 Coordinator 直接换过去，回来时文件已打开，意见还在', async () => {
  await open();
  await file(5);
  await shown('A5-1');
  await say('颜色再深一点');
  await userEvent.click(rowOf('c-proc'));
  await gone();
  expect(body.queryByRole('alertdialog')).toBeNull();
  await waitFor(() => expect(at()).toBe(paths.coordinator('c-proc')), LONG);
  await userEvent.click(rowOf(REVIEW_ID));
  await waitFor(() => expect(at()).toBe(paths.coordinator(REVIEW_ID)), LONG);
  await shown('A5-1');
  await beside();
  await waitFor(() => expect(viewer()!.textContent).toContain('颜色再深一点'), LONG);
});

test('点首页、项目：直接过去，不问没发的意见', async () => {
  for (const [name, to] of [
    ['首页', paths.home()],
    ['项目', paths.projects()],
  ] as const) {
    await open();
    await file(5);
    await shown('A5-1');
    await say('颜色再深一点');
    await userEvent.click(within(document.querySelector<HTMLElement>('.sb')!).getByRole('link', { name }));
    await gone();
    expect(body.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(at()).toBe(to), LONG);
    mounted!.root.unmount();
    mounted!.host.remove();
    router.dispose();
  }
});

test('点正亮着的那个 Coordinator：关掉文件回到对话，从页面里和从地址打开的都一样', async () => {
  await open();
  await file(10);
  await shown('A10-1');
  await userEvent.click(rowOf(REVIEW_ID));
  await gone();
  expect(onTop(await thread())).toBe(true);

  await router.navigate(paths.coordinatorArtifact(REVIEW_ID, 'A10-1'));
  await shown('A10-1');
  await userEvent.click(rowOf(REVIEW_ID));
  await gone();
  await thread();
  expect(at()).not.toContain('artifact');
});

test('待处理：亮着的是正在看的那份；点另一份在原处打开，点问题就关掉文件去回答', async () => {
  await open();
  await file(10);
  await shown('A10-1');
  await wait(/搜索二期/);
  expect(lit()).toMatch(/搜索二期/);
  await userEvent.click(await wait(/搜索接口的 plan/));
  await shown('搜索接口的 plan');
  expect(box(viewer()!)).toEqual(sheet());
  await waitFor(() => expect(lit()).toMatch(/搜索接口的 plan/), LONG);
  await userEvent.click(await wait(/两个字以下的词怎么搜/));
  await gone();
  await body.findByRole('region', { name: '回答问题' }, LONG);

  // The same from a file opened on the page, which its address does not name.
  await file(10);
  await shown('A10-1');
  await userEvent.click(await wait(/两个字以下的词怎么搜/));
  await gone();
  expect(onTop(await body.findByRole('region', { name: '回答问题' }, LONG))).toBe(true);
});

test('窗口 1440 → 900 → 390 → 1440：先占满窗口，再回到页面的位置，写到一半的字还在', async () => {
  await open();
  await file(5);
  await shown('A5-1');
  await say('写到一半');
  const same = viewer();
  await page.viewport(900, 860);
  await waitFor(() => expect(box(viewer()!)).toEqual(WINDOW()), LONG);
  expect(body.queryByRole('button', { name: /最大化/ })).toBeNull();
  await page.viewport(390, 844);
  await waitFor(() => expect(box(viewer()!)).toEqual(WINDOW()), LONG);
  await page.viewport(1440, 860);
  await waitFor(() => expect(box(viewer()!)).toEqual(sheet()), LONG);
  expect(viewer()).toBe(same);
  await waitFor(() => expect(viewer()!.querySelector('textarea[data-overall]')).toHaveValue('写到一半'), LONG);
});

test('头部窄于 940：两个按钮都只剩图标，鼠标停上去写出名字', async () => {
  await open(undefined, [1100, 860]);
  await file(10);
  await shown('A10-1');
  for (const [button, name] of [
    [body.getByRole('link', { name: '在新窗口打开' }), '在新窗口打开'],
    [size('最大化'), '最大化'],
  ] as const) {
    expect(button.querySelector<HTMLElement>('.lb')!.offsetWidth).toBe(0);
    await userEvent.hover(button);
    await waitFor(() => expect(document.querySelector('.crd.tip')?.textContent).toContain(name), LONG);
    await userEvent.unhover(button);
  }
});

test('单独窗口和手机：占满窗口，没有「最大化」', async () => {
  window.name = 'coordinator-test';
  await open(paths.coordinatorArtifact(REVIEW_ID, 'A10-1'));
  await shown('A10-1');
  expect(box(viewer()!)).toEqual(WINDOW());
  expect(body.queryByRole('button', { name: /最大化/ })).toBeNull();
  window.name = windowName;
  mounted!.root.unmount();
  mounted!.host.remove();
  router.dispose();

  await open(paths.coordinatorArtifact(REVIEW_ID, 'A10-1'), [390, 844]);
  await shown('A10-1');
  expect(box(viewer()!)).toEqual(WINDOW());
  expect(body.queryByRole('button', { name: /最大化/ })).toBeNull();
});
