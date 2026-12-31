import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, expect, test, vi } from 'vitest';
import { cdp, page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { ApiError } from '@/lib/api/client.ts';
import { routes } from '@/app/routes.tsx';
import { ThemeProvider } from '@/app/theme.tsx';
import { CoordinatorWorkPage } from '@/features/coordinator/CoordinatorWorkPage.tsx';
import { useDraftStore } from '@/features/coordinator/use-draft-store.ts';
import { useStoryOutbox } from '@/storybook/coordinator/outbox.ts';
import { userSays } from '@/storybook/coordinator/build.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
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
import { demoStart } from '@/storybook/coordinator/work-demo.ts';
import { GROUPED_ID, groupedWorld, PLANNER } from '@/storybook/scenes/coordinator-questions.ts';
import '@/index.css';

// One press of Enter sends once, in the three inputs of the Coordinator's page, with the browser's own
// key events: held down, with an input method at work, and while the answer to a send is on its way.

const LONG = { timeout: 4000 };
const WORDS = '也要创建 issue, 优先级是把人脸放最后';
const ROUTER = '对 Coordinator 说，或用 @名字 对某个 Worker 说';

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
/** Enter going down; `held` is the keyboard repeating it. */
const enter = (held = false) => press('Enter', 13, held ? { autoRepeat: true } : {});
const repeats = async (times = 6) => {
  for (let i = 0; i < times; i += 1) await enter(true);
};
const insert = (text: string) => session().send('Input.insertText', { text });
const compose = (text: string) =>
  session().send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });

let mounted: { root: Root; host: HTMLElement } | undefined;

function mount() {
  const host = document.createElement('div');
  host.style.height = '100vh';
  document.body.append(host);
  const root = createRoot(host);
  mounted = { root, host };
  return root;
}

afterEach(() => {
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

interface Sent {
  text: string;
  ok: () => void;
  fail: () => void;
}

function WorkPage({ sent }: { sent: Sent[] }) {
  const [demo] = useState(demoStart);
  const drafts = useDraftStore();
  const outbox = useStoryOutbox(
    (_, { text, sendId }) =>
      new Promise<ThreadEntry>((ok, reject) =>
        sent.push({
          text,
          // The Thread does not have it yet: the words stay where they are.
          ok: () => ok({ ...userSays(10_000 + sent.length, demo.now.toISOString(), text), sendId }),
          fail: () => reject(new ApiError(500, 'internal_error', '服务器出错')),
        }),
      ),
  );
  return (
    <CoordinatorWorkPage
      work={{ ...demo.work, renderThought: () => null }}
      now={demo.now}
      openWorker={null}
      session={null}
      onOpenWorker={() => {}}
      drafts={drafts}
      draftKey="work"
      onDraft={(text) => drafts.edit('work', text)}
      onCompose={() => drafts.compose('work')}
      outbox={outbox}
      onSend={() => {
        const content = drafts.take('work');
        if (content) outbox.send('work', content);
      }}
    />
  );
}

/** The Router's input alone, each send waiting until the test answers it. */
async function routerInput(words = WORDS) {
  await page.viewport(1440, 900);
  const sent: Sent[] = [];
  mount().render(<WorkPage sent={sent} />);
  const input = await within(mounted!.host).findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
  input.focus();
  if (words) await insert(words);
  await expect.poll(() => input.value).toBe(words);
  return { input, sent, texts: () => sent.map((each) => each.text) };
}

/** The app at an address. */
async function app(url: string, [width, height] = [1440, 900]) {
  await page.viewport(width, height);
  // A late reply after unmount can start another read. Drop it before reset cancels its response.
  sync.dispose();
  server.reset(groupedWorld());
  openVersions();
  stream.start();
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  mount().render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return within(mounted!.host);
}
/** The first send is refused before the server takes its uploads, when the test says so. */
function refuseFirstSend() {
  let refuse: (() => void) | undefined;
  vi.spyOn(api, 'sendCoordinatorMessage').mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        refuse = () => reject(new ApiError(500, 'internal_error', '服务器出错'));
      }),
  );
  return () => refuse!();
}

/** The answer to a send has gone through the page. */
const settled = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const putBack = async (scope = within(mounted!.host)) =>
  userEvent.click(await scope.findByRole('button', { name: '放回输入框' }, LONG));

const writes = (call: string) => server.coordinatorWrites.filter((write) => write.call === call);

test('按住 Enter、答复前输入法冒出一个字母又撤掉：只发一条，发完框里是空的', async () => {
  const { input, sent, texts } = await routerInput();
  await enter();
  await compose('l');
  await compose('');
  await repeats(2);
  await waitFor(() => expect(sent).toHaveLength(1));
  sent[0]!.ok();
  await repeats();
  expect(texts()).toEqual([WORDS]);
  expect(input.value).toBe('');
});

test('答复前改过又改回：发出的字已经不在框里，下一次 Enter 不会再发一遍', async () => {
  const { input, sent, texts } = await routerInput();
  await enter();
  expect(input.value).toBe('');
  await insert('x');
  await press('Backspace', 8);
  sent[0]!.ok();
  await enter();
  expect(texts()).toEqual([WORDS]);
  expect(input.value).toBe('');
});

test('只按住 Enter：发一条，松手前写进来的字不被发走，也不多出换行', async () => {
  const { input, sent, texts } = await routerInput();
  await enter();
  sent[0]!.ok();
  await repeats();
  expect(input.value).toBe('');
  await insert('下一句');
  await repeats();
  expect(texts()).toEqual([WORDS]);
  expect(input.value).toBe('下一句');
  await enter();
  expect(texts()).toEqual([WORDS, '下一句']);
});

test('输入法选字时的 Enter 不发送', async () => {
  const { input, sent } = await routerInput('');
  await compose('shi');
  await press('Enter', 229);
  expect(sent).toHaveLength(0);
  await insert('是');
  expect(input.value).toBe('是');
  await enter();
  expect(sent.map((each) => each.text)).toEqual(['是']);
});

test('上一条还没答复：接着写的照样能发，等上一条到了才走', async () => {
  const { input, sent, texts } = await routerInput('一');
  await enter();
  await insert('二');
  await enter();
  await insert('三');
  await enter();
  expect(input.value).toBe('');
  expect(texts()).toEqual(['一']);
  expect([...mounted!.host.querySelectorAll('.ub-out .ub')].map((bubble) => bubble.textContent)).toEqual(['一', '二', '三']);
  sent[0]!.ok();
  await expect.poll(texts).toEqual(['一', '二']);
  sent[1]!.ok();
  await expect.poll(texts).toEqual(['一', '二', '三']);
});

test('没发出去，放回输入框：原话回到新写的前面，光标还在刚才写到的地方，再按 Enter 一起发', async () => {
  const { input, sent, texts } = await routerInput('@search');
  await press('Escape', 27);
  await enter();
  await insert('新的');
  await press('ArrowLeft', 37, { commands: ['moveLeft'] });
  await session().send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  expect(input.selectionStart).toBe(1);
  sent[0]!.fail();
  await within(mounted!.host).findByText('没发出去：服务器出错', undefined, LONG);
  expect(input.value).toBe('新的');
  await putBack();
  await expect.poll(() => input.value).toBe('@search\n新的');
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe('@search\n新'.length);
  await enter();
  expect(texts()).toEqual(['@search', '@search\n新的']);
  expect(input.value).toBe('');
});

test('选字中收到发送失败：选字不断，原话留在会话末尾，框里只有选完的字', async () => {
  const { input, sent } = await routerInput('原话');
  await enter();
  await compose('shi');
  sent[0]!.fail();
  await within(mounted!.host).findByText('没发出去：服务器出错', undefined, LONG);
  expect(input.value).toBe('shi');
  await compose('shijie');
  expect(input.value).toBe('shijie');
  await insert('世界');
  await settled();
  expect(input.value).toBe('世界');
});

test('选字中点放回输入框：选字先结束，原话再回到前面，再按 Enter 一起发', async () => {
  const { input, sent, texts } = await routerInput('原话');
  await enter();
  await compose('shi');
  sent[0]!.fail();
  await putBack();
  await expect.poll(() => input.value).toBe('原话\nshi');
  await enter();
  expect(texts()).toEqual(['原话', '原话\nshi']);
});

test('选字中收到发送成功：选字不断，框里只有选完的字', async () => {
  const { input, sent, texts } = await routerInput('原话');
  await enter();
  await compose('shi');
  sent[0]!.ok();
  await settled();
  await insert('世界');
  await settled();
  expect(input.value).toBe('世界');
  await enter();
  expect(texts()).toEqual(['原话', '世界']);
});

test('对 Worker 说：选字中收到发送失败，选字不断；放回输入框，原话和附件都回来', async () => {
  const canvas = await app(`${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}`);
  const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${PLANNER} 说` }, LONG);
  const workers = within(canvas.getByRole('complementary', { name: 'Workers' }));
  input.focus();
  await insert('看这份：');
  await userEvent.upload(workers.getByLabelText('选择附件'), new File(['x'], 'notes.txt', { type: 'text/plain' }));
  const button = await workers.findByRole('button', { name: `发送给 ${PLANNER}` }, LONG);
  await waitFor(() => expect(button).toBeEnabled(), LONG);
  const refuse = refuseFirstSend();
  input.focus();
  await enter();
  expect(input.value).toBe('');
  await compose('shi');
  refuse();
  await workers.findByText('没发出去：服务器出错', undefined, LONG);
  expect(input.value).toBe('shi');
  expect(workers.queryByRole('region', { name: '附件' })).toBeNull();
  await insert('世界');
  await putBack(workers);
  await expect.poll(() => input.value).toBe('看这份：![[notes.txt]]\n世界');
  expect(document.activeElement).toBe(input);
  expect(workers.getByRole('region', { name: '附件' }).textContent).toContain('notes.txt');
});

test('对 Worker 说：按住 Enter 只发一条，不把新写的发走，也不多出换行', async () => {
  const canvas = await app(`${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}`);
  const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: `对 ${PLANNER} 说` }, LONG);
  input.focus();
  await insert('先看日志');
  await enter();
  await waitFor(() => expect(writes('send')).toHaveLength(1), LONG);
  expect(input.value).toBe('');
  await waitFor(() => expect(coordinatorDrafts.unsent()).toBeUndefined(), LONG);
  await insert('下一句');
  await repeats();
  expect(writes('send').map((write) => 'text' in write && write.text)).toEqual(['先看日志']);
  expect(input.value).toBe('下一句');
});

test('答题：按住 Enter 只前进一题；到了核对页也不会按下提交', async () => {
  const canvas = await app(paths.coordinator(GROUPED_ID, { target: { kind: 'question', n: 4 } }));
  const panel = within(await canvas.findByRole('region', { name: '回答问题' }, LONG));
  const write = async (n: number) => {
    await userEvent.click(panel.getByRole('button', { name: `Q${n}` }));
    const own = panel.getByRole('region', { name: `Question Q${n}` });
    await userEvent.click(panel.getByRole('button', { name: '写一段话' }));
    const field = within(own).getByRole<HTMLTextAreaElement>('textbox', { name: '自己写回答' });
    await expect.poll(() => document.activeElement).toBe(field);
    await insert('我来定');
    return field;
  };
  const at = () => panel.getByRole('navigation', { name: '选择题目' }).querySelector('[aria-current]')!.textContent;
  // A repeat alone is not an answer, and leaves no new line.
  const first = await write(4);
  await repeats();
  expect(at()).toBe('Q4');
  expect(first.value).toBe('我来定');
  await enter();
  await expect.poll(at).toBe('Q5');
  await repeats();
  expect(at()).toBe('Q5');

  // The last one leads to the review, whose 提交 has the focus: the key still down does not press it.
  await write(5);
  await enter();
  await expect.poll(() => document.activeElement?.textContent).toBe('提交');
  await repeats();
  expect(writes('answer')).toHaveLength(0);
  expect(panel.getByRole('button', { name: '提交' })).toBeEnabled();
  await enter();
  await waitFor(() => expect(writes('answer')).toHaveLength(1), LONG);
});

for (const [name, size] of [
  ['桌面', [1440, 900]],
  ['手机', [390, 844]],
] as const)
  test(`${name}：没发出去的放回输入框，文字和附件都回来，和等答复时加的同名附件不撞名，再发一起走`, async () => {
    const canvas = await app(paths.coordinator(GROUPED_ID), [...size]);
    const input = await canvas.findByRole<HTMLTextAreaElement>('textbox', { name: ROUTER }, LONG);
    const thread = within(canvas.getByRole('main', { name: 'Thread' }));
    const attach = async () => {
      await userEvent.upload(thread.getByLabelText('选择附件'), new File(['x'], 'notes.txt', { type: 'text/plain' }));
    };
    const send = () => userEvent.click(thread.getByRole('button', { name: '发送消息' }));
    input.focus();
    await insert('看这份：');
    await attach();
    await waitFor(() => expect(thread.getByRole('button', { name: '发送消息' })).toBeEnabled(), LONG);
    const refuse = refuseFirstSend();
    await send();
    expect(input.value).toBe('');
    expect(thread.queryByRole('region', { name: '附件' })).toBeNull();
    await attach();
    await expect.poll(() => input.value).toBe('![[notes-2.txt]]');
    refuse();
    await thread.findByText('没发出去：服务器出错', undefined, LONG);
    expect(input.value).toBe('![[notes-2.txt]]');
    await putBack(thread);
    expect(input.value).toBe('看这份：![[notes.txt]]\n![[notes-2.txt]]');
    await waitFor(() => expect(thread.getByRole('button', { name: '发送消息' })).toBeEnabled(), LONG);
    await send();
    expect(input.value).toBe('');
    await waitFor(() => expect(writes('send')).toHaveLength(1), LONG);
    expect(writes('send')[0]).toMatchObject({ files: ['notes.txt', 'notes-2.txt'] });
    await waitFor(() => expect(coordinatorDrafts.unsent()).toBeUndefined(), LONG);
  });
