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
import { userSays } from '@/storybook/coordinator/build.ts';
import { holdFile } from '@/storybook/fake-server/files.ts';
import { keepOpen } from '@/storybook/rails.ts';
import { openVersions, queryClient, server, stream, sync } from '@/storybook/runtime.ts';
import { FLAGS_ID, flagsWorld } from '@/storybook/scenes/coordinator-flags.ts';
import { ISSUES_ID, issuesWorld } from '@/storybook/scenes/coordinator-issues.ts';
import '@/index.css';

// The dialogs of a Coordinator's page keep to it (features/coordinator/PageDialog.tsx): the sidebar is not dimmed and
// goes on working. The clicks and keys are the browser's own, so that what lies on top is what gets them.

const LONG = { timeout: 5000 };
const body = within(document.body);
let mounted: { root: Root; host: HTMLElement } | undefined;
let router: ReturnType<typeof createMemoryRouter>;
const { name: windowName } = window;

function close() {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted = undefined;
  router.dispose();
  stream.stop();
  sync.dispose();
  queryClient.clear();
  keepOpen();
  localStorage.removeItem(SIDEBAR_KEY);
  window.name = windowName;
}
afterEach(close);

function world() {
  const flags = flagsWorld();
  const issues = issuesWorld();
  const made = { ...flags, issues: issues.issues, coordinators: [...flags.coordinators!, ...issues.coordinators!] };
  const { work } = made.coordinators.find(({ id }) => id === FLAGS_ID)!.demo;
  const last = work.entries.at(-1)!;
  work.entries = [...work.entries, userSays(last.seq + 1, last.at, '一行\n'.repeat(80), 3)];
  work.blocks = [...work.blocks, { n: 3, state: 'done' }];
  const issue = made.issues[0]!;
  const file = holdFile(
    made,
    { file: () => 'fil_one', item: () => 'ii_one', version: () => 'iiv_one' },
    { name: '结果.png', mime: 'image/png', size: 48213, stored: true },
    { issueId: issue.id, deviceId: null, path: null, at: issue.createdAt, width: 720, height: 480 },
  );
  const { name, mime, size } = file;
  issue.attachments = [
    { id: 'ii_one', fileId: file.id, name, mime, size, width: 720, height: 480, createdAt: issue.createdAt },
  ];
  return made;
}

async function open(address: string, [width, height] = [1440, 860]) {
  await page.viewport(width!, height!);
  server.reset(world());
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

const at = () => router.state.location.pathname + router.state.location.search;
const dialog = (name: string | RegExp) => body.findByRole('dialog', { name }, LONG);
const gone = () => waitFor(() => expect(body.queryByRole('dialog')).toBeNull(), LONG);
const escape = () => userEvent.keyboard('{Escape}');
const box = (element: Element) => {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return [left, top, right, bottom].map(Math.round);
};
const WINDOW = () => [0, 0, innerWidth, innerHeight];
const onTop = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};
const rowOf = (id: string) => document.querySelector<HTMLElement>(`.sb a[href^="${paths.coordinator(id)}"]`)!;
const wait = async (words: RegExp) => {
  await userEvent.click(await waitFor(() => document.querySelector<HTMLElement>('#sb-tab-waits')!, LONG));
  return waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('#sb-list .sb-hit')].find((each) =>
      words.test(each.textContent!),
    );
    expect(found).toBeDefined();
    return found!;
  }, LONG);
};
const thread = () => body.findByRole('main', { name: 'Thread' }, LONG);

/** It and its shade are over the page, all of it, and nothing of the sidebar. */
function besideTheSidebar(shown: HTMLElement) {
  const sheet = document.querySelector('.mn-sheet')!;
  const [left, top, right, bottom] = box(sheet);
  expect(left).toBe(Math.round(document.querySelector('.sb')!.getBoundingClientRect().right));
  expect(box(document.querySelector('.page-shade')!)).toEqual([left, top, right, bottom]);
  const own = box(shown);
  expect(own[0]).toBeGreaterThan(left!);
  expect(own[2]).toBeLessThan(right!);
  expect(own[1]).toBeGreaterThanOrEqual(top!);
  expect(own[3]).toBeLessThanOrEqual(bottom!);
  expect(Math.abs(own[0]! - left! - (right! - own[2]!))).toBeLessThanOrEqual(1);
  expect(onTop(document.querySelector('.sb-hit')!)).toBe(true);
  expect(document.querySelector('.mn-sheet > [inert]')).not.toBeNull();
}

test('待处理里点 Flag：到它的 Coordinator，只盖住右边；接着点别的都直接走', async () => {
  await open(paths.coordinator(ISSUES_ID));
  await thread();
  await userEvent.click(await wait(/在 Safari 和 iPhone/));
  const first = await dialog('Flag F13');
  expect(at()).toBe(paths.coordinator(FLAGS_ID, { target: { kind: 'flag', n: 13 } }));
  besideTheSidebar(first);
  await waitFor(() => expect(first.contains(document.activeElement)).toBe(true));

  // The next one of the same Coordinator takes its place.
  await userEvent.click(await wait(/导入只用副本/));
  besideTheSidebar(await dialog('Flag F15'));
  expect(body.getAllByRole('dialog')).toHaveLength(1);
  expect(at()).toContain('flag=15');
  expect(document.querySelector('#sb-list [aria-current="page"]')!.textContent).toContain('导入只用副本');

  // The Coordinator that is lit: back to its Thread.
  await userEvent.click(document.querySelector<HTMLElement>('#sb-tab-coordinators')!);
  await userEvent.click(await waitFor(() => rowOf(FLAGS_ID), LONG));
  await gone();
  expect(at()).not.toContain('flag');
  await waitFor(() => expect(document.querySelector('.mn-sheet > [inert]')).toBeNull());
  expect(onTop(await thread())).toBe(true);
});

test('左栏的详情、Status、界面设置、消息全文都只盖住右边；点阴影或 Esc 关掉，光标回到原处', async () => {
  await open(paths.coordinator(FLAGS_ID));
  await thread();
  const region = async (name: string) => within(await body.findByRole('region', { name }, LONG));
  for (const [opener, name] of [
    [(await region('Flags')).getByText(/导入只用副本/), 'Flag F15'],
    [(await region('Tasks')).getByText('在新窗口里打开文件'), 'Task T31'],
    [(await region('Decisions')).getByText('发完意见就关掉查看器'), 'Decision D4'],
    [document.querySelector<HTMLElement>('.st-hit')!, 'Status'],
    [document.querySelector<HTMLElement>('.view-settings')!, 'Coordinator 界面设置'],
    [(await body.findAllByRole('button', { name: /查看全文/ }, LONG))[0]!, '你发的消息'],
  ] as const) {
    const button = opener.closest('button')!;
    await userEvent.click(button);
    besideTheSidebar(await dialog(name));
    const [left, top] = box(document.querySelector('.page-shade')!);
    if (name.startsWith('Task')) await escape();
    else await userEvent.click(document.querySelector('.page-shade')!, { position: { x: 12, y: 400 } });
    expect([left, top]).toEqual(box(document.querySelector('.mn-sheet')!).slice(0, 2));
    await gone();
    await waitFor(() => expect(document.activeElement, name).toBe(button));
  }
});

test('Issue 和从它打开的附件：都只盖住右边，写到一半的评论还在；点亮着的那一行就关掉', async () => {
  await open(paths.coordinator(ISSUES_ID) + '?issue=123');
  const issue = await dialog('Issue #123');
  besideTheSidebar(issue);
  // As wide as the page has room for, and in two columns by that width, not the window's.
  expect(issue.offsetWidth).toBe(980);
  const comment = await within(issue).findByRole('textbox', { name: '写评论' }, LONG);
  await userEvent.type(comment, '写到一半');
  await userEvent.click(await within(issue).findByRole('button', { name: '查看附件 结果.png' }, LONG));
  const file = await dialog(/结果.png/);
  expect(box(file)).toEqual(box(document.querySelector('.mn-sheet')!));
  expect(onTop(file)).toBe(true);
  expect(issue.closest('[inert]')).not.toBeNull();
  await escape();
  await waitFor(() => expect(file.isConnected).toBe(false), LONG);
  await waitFor(() => expect(issue.closest('[inert]')).toBeNull());
  expect(comment).toHaveValue('写到一半');

  await page.viewport(1100, 860);
  const side = within(issue).getByRole('complementary', { name: '操作和信息' });
  await waitFor(() => expect(issue.offsetWidth).toBe(720));
  expect(getComputedStyle(side).position).toBe('static');
  besideTheSidebar(issue);

  await userEvent.click(rowOf(ISSUES_ID));
  await gone();
  expect(at()).toBe(paths.coordinator(ISSUES_ID));
  expect(onTop(await thread())).toBe(true);
});

test('开着 Issue 换到别的 Coordinator：弹窗不跟过去，页面点得到', async () => {
  await open(paths.coordinator(ISSUES_ID) + '?issue=123');
  await dialog('Issue #123');
  await userEvent.click(rowOf(FLAGS_ID));
  await waitFor(() => expect(at()).toBe(paths.coordinator(FLAGS_ID)), LONG);
  await gone();
  const input = await body.findByRole('textbox', { name: /对 Coordinator 说/ }, LONG);
  await userEvent.click(input);
  await waitFor(() => expect(document.activeElement).toBe(input));
  await userEvent.click(rowOf(ISSUES_ID));
  besideTheSidebar(await dialog('Issue #123'));
});

test('侧栏旁边放不下、单独窗口、手机：和以前一样盖住整个窗口', async () => {
  const flag = paths.coordinator(FLAGS_ID, { target: { kind: 'flag', n: 13 } });
  await open(flag, [900, 860]);
  const shown = await dialog('Flag F13');
  await waitFor(() => expect(box(document.querySelector('.page-shade')!)).toEqual(WINDOW()));
  await userEvent.click(within(shown).getByRole('textbox', { name: '附言' }));
  await userEvent.keyboard('试过了');
  await page.viewport(1440, 860);
  await waitFor(() => besideTheSidebar(shown));
  expect(within(shown).getByRole('textbox', { name: '附言' })).toHaveValue('试过了');
  close();

  window.name = 'coordinator-test';
  await open(flag);
  await dialog('Flag F13');
  await waitFor(() => expect(box(document.querySelector('.page-shade')!)).toEqual(WINDOW()));
  close();

  await open(paths.coordinator(FLAGS_ID), [390, 844]);
  await userEvent.click((await body.findAllByRole('button', { name: '查看 F13' }, LONG))[0]!);
  const sheet = await dialog('Flag F13');
  expect(document.querySelector('.page-shade')).toBeNull();
  await waitFor(() => expect([box(sheet)[0], box(sheet)[2], box(sheet)[3]]).toEqual([0, 390, 844]));
});
