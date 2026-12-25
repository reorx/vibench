import { QueryClientProvider } from '@tanstack/react-query';
import { composeStory } from '@storybook/react-vite';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test } from 'vitest';
import { cdp, page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import {
  answerDrafts,
  coordinatorDrafts,
  coordinatorOutbox,
  openVersions,
  queryClient,
  server,
  stream,
  sync,
} from '@/storybook/runtime.ts';
import { GROUPED_ID, groupedWorld, PLANNER } from '@/storybook/scenes/coordinator-questions.ts';
import issueMeta, { Desktop } from '@/pages/CoordinatorIssueDialog.stories.tsx';
import deckMeta, { Project } from '@/features/deck/DeckPage.stories.tsx';
import '@/index.css';

// A long text pasted into an input that takes files (features/coordinator/PasteAsk.tsx): how it goes in is asked, and
// until the user chose nothing of it is in the draft and nothing is sent. With the browser's own key events.

const Issue = composeStory({ ...Desktop, play: async () => {} }, issueMeta);
const Start = composeStory({ ...Project, play: async () => {} }, deckMeta);
const LONG = { timeout: 4000 };
const ROUTER = '对 Coordinator 说，或用 @名字 对某个 Worker 说';
const LOG = Array.from({ length: 34 }, (_, at) => `10:42:${String(at).padStart(2, '0')} 第 ${at + 1} 行\t"原样"`).join('\n');

const session = () => cdp() as unknown as { send: (method: string, params?: object) => Promise<unknown> };
const press = (key: string, code: number, extra: object = {}) =>
  session().send('Input.dispatchKeyEvent', {
    type: code === 13 ? 'keyDown' : 'rawKeyDown',
    key,
    code: key,
    windowsVirtualKeyCode: code,
    ...(code === 13 && { text: '\r', unmodifiedText: '\r' }),
    ...extra,
  });
const enter = (extra: object = {}) => press('Enter', 13, extra);
const down = () => press('ArrowDown', 40);
const escape = () => press('Escape', 27);
const insert = (text: string) => session().send('Input.insertText', { text });
const compose = (text: string) =>
  session().send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });

/** What the browser tells the page of a paste. Taken by nobody, it would put the text in itself. */
function paste(field: HTMLElement, text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  return !field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

let mounted: { root: Root; host: HTMLElement } | undefined;

afterEach(async () => {
  // A message on its way, and what is read after it: the next world would drop the answer, and its page wait for it.
  await waitFor(() => {
    expect(document.querySelector('.ub-out')).toBeNull();
    expect(queryClient.isFetching()).toBe(0);
  }, LONG);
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

async function app(url: string, [width, height] = [1440, 900]) {
  await page.viewport(width!, height!);
  server.reset(groupedWorld());
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  root.render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return { canvas: within(host), router };
}

const body = () => within(document.body);
const ask = () => body().queryByRole('group', { name: '粘贴的内容较长' });
const asked = () => body().findByRole('group', { name: '粘贴的内容较长' }, LONG);
const gone = () => waitFor(() => expect(ask()).toBeNull());
const sends = () => server.coordinatorWrites.filter((write) => write.call === 'send');
const FILE = /!\[\[paste-[\d-]+\.txt\]\]/;

async function routerInput(words = '') {
  const { canvas, router } = await app(paths.coordinator(GROUPED_ID));
  const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  input.focus();
  if (words) await insert(words);
  await expect.poll(() => input.value).toBe(words);
  return { canvas, router, input, send: () => canvas.getByRole('button', { name: '发送消息' }) };
}

test('粘贴长文字：先问，框里没有变；回车选附件，光标处是占位，不发送，再回车才发', async () => {
  const { canvas, input, send } = await routerInput('看一下，谢谢');
  input.setSelectionRange(4, 4);
  expect(paste(input, LOG)).toBe(true);
  const prompt = await asked();
  expect(prompt.textContent).toContain(`34 行，${LOG.length} 字`);
  expect(within(prompt).getAllByRole('option').map((each) => each.getAttribute('aria-selected'))).toEqual(['true', 'false']);
  expect(input.value).toBe('看一下，谢谢');
  expect(document.activeElement).toBe(input);
  await enter();
  await gone();
  await expect.poll(() => input.value).toMatch(new RegExp(`^看一下，${FILE.source}谢谢$`));
  expect(within(canvas.getByRole('region', { name: '附件' })).getByText(/\.txt/)).toBeVisible();
  expect(sends()).toHaveLength(0);
  expect(document.activeElement).toBe(input);
  // With a file there is a button, and it waits for the next text too.
  await waitFor(() => expect(send()).toBeEnabled(), LONG);
  paste(input, LOG);
  await asked();
  expect(send()).toBeDisabled();
  await escape();
  await gone();
  expect(send()).toBeEnabled();
  await enter();
  await waitFor(() => expect(sends()).toHaveLength(1), LONG);
  expect(input.value).toBe('');
});

test('↓ 再回车作为文字：全文换掉选中的字，能撤销，不发送', async () => {
  const { canvas, input } = await routerInput('前中后');
  input.setSelectionRange(1, 2);
  paste(input, LOG);
  await asked();
  await down();
  await enter();
  await gone();
  await expect.poll(() => input.value).toBe(`前${LOG}后`);
  expect(input.selectionStart).toBe(1 + LOG.length);
  expect(canvas.queryByRole('region', { name: '附件' })).toBeNull();
  expect(sends()).toHaveLength(0);
  document.execCommand('undo');
  await expect.poll(() => input.value).toBe('前中后');
});

test('Esc 和「不粘贴」：框里不变，之后的 Enter 照常发送', async () => {
  const { input } = await routerInput('原来的字');
  paste(input, LOG);
  await asked();
  await escape();
  await gone();
  expect(input.value).toBe('原来的字');
  paste(input, LOG);
  await userEvent.click(within(await asked()).getByRole('button', { name: /不粘贴/ }));
  await gone();
  expect(input.value).toBe('原来的字');
  expect(document.activeElement).toBe(input);
  await enter();
  await waitFor(() => expect(sends()).toHaveLength(1), LONG);
});

test('选好以前接着写：字进输入框，短的粘贴直接进去，@ 的候选不出来，再粘长的换掉前一份', async () => {
  const { input } = await routerInput();
  paste(input, LOG);
  await asked();
  await insert('接着写 @');
  expect(input.value).toBe('接着写 @');
  expect(body().queryAllByRole('listbox')).toHaveLength(1);
  expect(paste(input, '短的')).toBe(false);
  expect(paste(input, `${LOG}\n又一行`)).toBe(true);
  await waitFor(() => expect(ask()?.textContent).toContain('35 行'));
  await down();
  await enter();
  await expect.poll(() => input.value).toBe(`接着写 @${LOG}\n又一行`);
});

test('按住的 Enter 和输入法选字时的 Enter 都不算选', async () => {
  const { input } = await routerInput();
  paste(input, LOG);
  await asked();
  await enter({ autoRepeat: true });
  await compose('shi');
  await press('Enter', 229);
  await insert('是');
  expect(ask()).not.toBeNull();
  expect(input.value).toBe('是');
  expect(sends()).toHaveLength(0);
});

test('点输入框以外的地方，问题还在；换到 Worker 的输入框是另一处，互不影响', async () => {
  const { canvas } = await app(`${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}`);
  const worker = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${PLANNER} 说` }, LONG);
  worker.focus();
  await insert('先看日志');
  paste(worker, LOG);
  await asked();
  await userEvent.click(canvas.getByRole('textbox', { name: ROUTER }));
  expect(ask()).not.toBeNull();
  await userEvent.click(within(ask()!).getByRole('option', { name: /作为附件插入/ }));
  await gone();
  await expect.poll(() => worker.value).toMatch(new RegExp(`^先看日志${FILE.source}$`));
  expect(document.activeElement).toBe(worker);
});

test('离开这个 Coordinator 就不再问，回来框里还是原来的字', async () => {
  const { canvas, router, input } = await routerInput('原来的字');
  paste(input, LOG);
  await asked();
  await router.navigate('/');
  await gone();
  await router.navigate(paths.coordinator(GROUPED_ID));
  const back = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  expect(back.value).toBe('原来的字');
  expect(ask()).toBeNull();
});

test('手机：没有按键提示，两项都够手指点，选好以前发送按钮是灰的，点文字就放进去', async () => {
  const { canvas } = await app(paths.coordinator(GROUPED_ID), [390, 844]);
  const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  input.focus();
  await insert('先看这个：');
  const send = canvas.getByRole('button', { name: '发送消息' });
  await waitFor(() => expect(send).toBeEnabled());
  paste(input, LOG);
  const prompt = await asked();
  expect(send).toBeDisabled();
  expect(prompt.querySelector('kbd')).toBeNull();
  const options = within(prompt).getAllByRole('option');
  for (const option of options) expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  const { left, right, bottom } = prompt.getBoundingClientRect();
  expect(left).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(390);
  expect(bottom).toBeLessThanOrEqual(input.getBoundingClientRect().top);
  await userEvent.click(options[1]!);
  await expect.poll(() => input.value).toBe(`先看这个：${LOG}`);
  expect(send).toBeEnabled();
  expect(sends()).toHaveLength(0);
});

test('开工框：选好以前回车和按钮都不开工，选附件后占位在字后面', async () => {
  await page.viewport(1440, 900);
  await Start.run();
  const input = await body().findByRole<HTMLTextAreaElement>('textbox', { name: '写一句话开工，或者记成 Issue' }, LONG);
  input.focus();
  await insert('整理这份日志');
  paste(input, LOG);
  const prompt = await asked();
  const box = input.closest<HTMLElement>('.dk-start-box')!;
  const frame = box.getBoundingClientRect();
  // It grows into its place as it opens.
  await waitFor(() => expect(prompt.getBoundingClientRect().width).toBe(520));
  expect(prompt.getBoundingClientRect().left).toBeCloseTo(frame.left, 0);
  const start = within(box).getByRole('button', { name: /^开工/ });
  expect(start).toBeDisabled();
  await enter({ autoRepeat: true });
  expect(ask()).not.toBeNull();
  await enter();
  await expect.poll(() => input.value).toMatch(new RegExp(`^整理这份日志${FILE.source}$`));
  await waitFor(() => expect(start).toBeEnabled(), LONG);
});

test('Issue 弹窗里改描述：Esc 只关掉这一问，弹窗和写到一半的字都在', async () => {
  await page.viewport(1280, 920);
  await Issue.run();
  const modal = within(await body().findByRole('dialog', { name: 'Issue #123' }, LONG));
  await userEvent.click(await modal.findByRole('button', { name: '编辑描述' }, LONG));
  const input = modal.getByRole<HTMLTextAreaElement>('textbox', { name: '描述' });
  input.focus();
  const before = input.value;
  input.setSelectionRange(before.length, before.length);
  paste(input, LOG);
  await asked();
  expect(modal.getByRole('button', { name: '保存' })).toBeDisabled();
  await escape();
  await gone();
  expect(input).toBeInTheDocument();
  expect(input.value).toBe(before);
  paste(input, LOG);
  await userEvent.click(within(await asked()).getByRole('option', { name: /作为文字插入/ }));
  await expect.poll(() => input.value).toBe(before + LOG);
  expect(modal.getByRole('button', { name: '保存' })).toBeEnabled();
});
