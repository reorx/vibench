import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { drop, paste, screenshot } from '@/storybook/pictures.ts';
import { storyRouter } from '@/storybook/route.ts';
import { annotationDrafts, server } from '@/storybook/runtime.ts';
import { PLAN, PLAN_TITLE, POINTED_ID, pointedWorld } from '@/storybook/scenes/coordinator-pointed.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Writing on an Artifact nobody asked the user to review, a Markdown file in the viewer (kb/docs/coordinator/ui/02-work.md「写意见」), through the
// app's routes and data layer. A selection is made as the browser makes it: a press, the selection, the release.

const meta = {
  title: 'Coordinator/对 Artifact 写意见',
  id: 'coordinator-annotations',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(POINTED_ID), world: pointedWorld(), rails: ['components'] },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };
const OLD = 'A3-1';

/** Three passages of the plan: in a paragraph, across bold words, in a list. */
const BATCHES = '每批 500 条，批与批之间让出写锁 50 毫秒';
const INDEX = '用 SQLite 的 FTS5，分词器选 trigram';
const EMPTY_Q = '空的 q 返回 400';

const body = within(document.body);
const thread = () => document.querySelector<HTMLElement>('main')!;
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');
const viewer = async () => {
  const dialog = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
    expect(found).not.toBeNull();
    return found!;
  }, LONG);
  await waitFor(() => expect(dialog.querySelector('.an-text h1')).toBeVisible(), LONG);
  return dialog;
};
const noViewer = () => waitFor(() => expect(document.querySelector('[data-viewer-head]')).toBeNull(), LONG);
const send = () => body.getByRole('button', { name: 'Send' });
const list = () => body.queryByRole('complementary', { name: '意见' });
/** Sends what is written, which closes the viewer, and goes back to it from the box in the Thread. */
const sendAndReopen = async (id: string, count: number) => {
  await userEvent.click(send());
  await noViewer();
  await userEvent.click(await body.findByRole('button', { name: `给 ${id} ${PLAN_TITLE} 提了 ${count} 条意见` }, LONG));
  const dialog = await viewer();
  return { dialog, read: await body.findByRole('region', { name: '已发的意见' }, LONG) };
};
/** Closes the viewer with something not sent: it asks first. */
const leave = async (dialog: HTMLElement) => {
  await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
  await userEvent.click(await body.findByRole('button', { name: '先不发' }, LONG));
  await noViewer();
};
const chips = () => [...thread().querySelectorAll<HTMLElement>('.achip')];
const chip = (id: string) => chips().find((each) => each.textContent!.includes(id))!;
const openChip = async (id: string) => {
  await waitFor(() => expect(chip(id)).toBeDefined(), LONG);
  await userEvent.click(chip(id));
  return viewer();
};
const row = () => document.querySelector<HTMLElement>('[data-artifact="A3"]')!;
const pick = () => document.querySelector<HTMLButtonElement>('.an-pick');
const marks = (dialog: HTMLElement) => dialog.querySelectorAll('.r6o-span-highlight-layer .r6o-annotation');

function textOf(dialog: HTMLElement) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(dialog.querySelector('.an-text > div')!, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

/** The place of `at` in the text drawn, which may run over several nodes. */
function placeOf(nodes: Text[], at: number): [Text, number] {
  let before = 0;
  for (const node of nodes) {
    if (at <= before + node.length) return [node, at - before];
    before += node.length;
  }
  throw new Error('not in the text');
}

/** The mark of a passage on one line lies over its words, not between two lines. */
const marked = (dialog: HTMLElement, words: string) =>
  waitFor(() => {
    const { from, to } = rangeOf(dialog, words);
    const range = document.createRange();
    range.setStart(...from);
    range.setEnd(...to);
    const text = range.getBoundingClientRect();
    const rects = [...marks(dialog)].map((mark) => mark.getBoundingClientRect());
    const [mark] = rects.sort((a, b) => Math.abs(a.top - text.top) - Math.abs(b.top - text.top));
    expect(mark).toBeDefined();
    expect(Math.abs(mark!.top - text.top)).toBeLessThan(1);
    expect(Math.abs(mark!.left - text.left)).toBeLessThan(1);
  }, LONG);

function rangeOf(dialog: HTMLElement, words: string): { from: [Text, number]; to: [Text, number] } {
  const nodes = textOf(dialog);
  const start = nodes
    .map((node) => node.data)
    .join('')
    .indexOf(words);
  expect(start).toBeGreaterThanOrEqual(0);
  return { from: placeOf(nodes, start), to: placeOf(nodes, start + words.length) };
}

/** Moves the browser's selection, and waits until those that listen have dealt with it. */
async function selectionTo(from: [Text, number], to: [Text, number]) {
  const settled = new Promise<void>((resolve) =>
    document.addEventListener('selectionchange', () => setTimeout(resolve, 20), { once: true }),
  );
  document.getSelection()!.setBaseAndExtent(...from, ...to);
  await settled;
}

async function select(dialog: HTMLElement, words: string) {
  const { from, to } = rangeOf(dialog, words);
  from[0].parentElement!.scrollIntoView({ block: 'center' });
  fireEvent.pointerDown(from[0].parentElement!, { button: 0 });
  await selectionTo(from, to);
  fireEvent.pointerUp(to[0].parentElement!, { button: 0 });
  await waitFor(() => expect(pick()).not.toBeNull());
}

const whole = () => body.getByRole('textbox', { name: '整体意见' });
/** The annotations not sent, in the list beside the file. */
const unsent = () => within(body.getByRole('region', { name: '没发的批注' })).queryAllByRole('listitem');
const field = () => body.findByRole<HTMLTextAreaElement>('textbox', { name: '批注' });
/** The box is put away; the phone's sheet slides out first. */
const boxGone = () => waitFor(() => expect(document.querySelector('.an-editor, .an-sheet')).toBeNull(), LONG);
async function annotate(dialog: HTMLElement, words: string, text: string) {
  await select(dialog, words);
  await write(text);
}
/** Writes on the passage selected, and waits until the box is put away. */
async function write(text: string) {
  await userEvent.click(pick()!);
  const input = await field();
  expect(input).toHaveFocus();
  await userEvent.type(input, text);
  await userEvent.click(body.getByRole('button', { name: '保存批注' }));
  await boxGone();
}

/** What the drafts of the browser hold as the story opens. */
function heldBefore(artifact: string, texts: Record<string, string>) {
  Object.entries(texts).forEach(([quote, text], at) =>
    annotationDrafts.add(POINTED_ID, artifact, { id: `held${at}`, quote, start: 0, end: quote.length, text }),
  );
}

export const Desktop: Story = {
  name: '桌面：选三处各写一条，关掉再开都在，改、删、连同整体意见发出，Thread 的小框回到这几条',
  globals: wide,
  play: async () => {
    let dialog = await openChip(PLAN);
    // Nothing was said of it yet: no list, and no box until the button is pressed.
    expect(list()).toBeNull();
    await select(dialog, BATCHES);
    expect(body.queryByRole('textbox', { name: '批注' })).toBeNull();
    const below = pick()!.getBoundingClientRect().top;
    expect(below).toBeGreaterThan(document.getSelection()!.getRangeAt(0).getBoundingClientRect().bottom);
    await write('50 毫秒怎么定的？');
    await annotate(dialog, EMPTY_Q, '改成返回空列表。');
    await annotate(dialog, INDEX, '两个字的词搜不到，写进风险里。');
    await body.findByRole('complementary', { name: '意见' });
    // In the order of the text, not of the writing.
    expect([...document.querySelectorAll('.an-side .an-q')].map((each) => each.textContent)).toEqual([
      INDEX,
      BATCHES,
      EMPTY_Q,
    ]);
    await waitFor(() => expect(marks(dialog).length).toBeGreaterThanOrEqual(3));
    await marked(dialog, EMPTY_Q);
    expect(sent()).toEqual([]);
    // Put away it stays so, with more written too, until the viewer opens again.
    await userEvent.click(within(dialog).getByRole('button', { name: '3 条意见' }));
    expect(list()).toBeNull();
    await annotate(dialog, '跨项目搜索放到下一期', '先不做。');
    await within(dialog).findByRole('button', { name: '4 条意见' });
    expect(list()).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: '4 条意见' }));
    await userEvent.click(body.getByRole('button', { name: '删除第 4 条批注' }));
    await userEvent.click(body.getByRole('button', { name: '收起意见' }));

    // Esc puts away one thing at a time, the viewer last.
    await select(dialog, '跨项目搜索放到下一期');
    await userEvent.keyboard('{Escape}');
    expect(pick()).toBeNull();
    await userEvent.keyboard('{Escape}');
    const asked = await body.findByRole('alertdialog', { name: `${PLAN} 处理了，还没发` }, LONG);
    expect(asked).toHaveTextContent('先不发也不会丢，下次打开还在，只是 Coordinator 还不知道。');
    await userEvent.click(within(asked).getByRole('button', { name: '先不发' }));
    await noViewer();
    await waitFor(() => expect(chip(PLAN)).toHaveTextContent('3 条意见没发'));
    expect(row()).toHaveTextContent('3 条意见没发');
    expect(chip(OLD)).not.toHaveTextContent('没发');

    // From the reminder, with the list open.
    await userEvent.click(row());
    dialog = await viewer();
    await waitFor(() => expect(marks(dialog).length).toBeGreaterThanOrEqual(3));
    await userEvent.click(body.getByRole('button', { name: '修改第 1 条批注' }));
    const input = await field();
    await userEvent.clear(input);
    await userEvent.type(input, '两个字的词怎么搜？');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await userEvent.click(body.getByRole('button', { name: '删除第 3 条批注' }));
    await userEvent.type(whole(), '其余没问题。');
    // Of one file ⌘↵ sends, as Send does.
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    // Nobody asked for it: it closes all the same.
    await noViewer();
    // The quotes are what the page says there, to the letter.
    expect(sent()).toEqual([
      expect.objectContaining({
        text: '',
        refs: [
          { to: PLAN, text: '其余没问题。' },
          { to: PLAN, quote: INDEX, text: '两个字的词怎么搜？' },
          { to: PLAN, quote: BATCHES, text: '50 毫秒怎么定的？' },
        ],
      }),
    ]);

    expect(chip(PLAN)).not.toHaveTextContent('没发');
    expect(row()).not.toHaveTextContent('没发');
    // The Question on this version is as it was.
    body.getAllByText(`${PLAN_TITLE}可以开始实现了吗？`);
    expect(server.coordinatorWrites.filter((write) => write.call !== 'send')).toEqual([]);
    await userEvent.click(body.getByRole('button', { name: `给 ${PLAN} ${PLAN_TITLE} 提了 3 条意见` }));
    dialog = await viewer();
    const read = within(await body.findByRole('region', { name: '已发的意见' }, LONG));
    read.getByText('两个字的词怎么搜？');
    expect(read.queryByRole('button', { name: /修改|删除/ })).toBeNull();
    expect(unsent()).toHaveLength(0);
    await waitFor(() => expect(marks(dialog).length).toBeGreaterThanOrEqual(2));
    await userEvent.click(read.getByRole('button', { name: '在 Thread 里看' }));
    await noViewer();
  },
};

export const TooMany: Story = {
  name: '一次放不下的：先发 50 条，查看器不关，写明还有几条，再点一次发完才关上',
  globals: wide,
  play: async () => {
    heldBefore(PLAN, Object.fromEntries(Array.from({ length: 52 }, (_, n) => [`第 ${n + 1} 处`, `第 ${n + 1} 条`])));
    await waitFor(() => expect(row()).toHaveTextContent('52 条意见没发'), LONG);
    await userEvent.click(row());
    const dialog = await viewer();
    await userEvent.click(send());
    await within(dialog).findByText(`${PLAN} 已发 50 条，还有 2 条没发`, undefined, LONG);
    await waitFor(() => expect(send()).toBeEnabled(), LONG);
    await userEvent.click(send());
    await noViewer();
    expect(sent().map((write) => (write as { refs: unknown[] }).refs.length)).toEqual([50, 2]);
  },
};

export const OtherVersion: Story = {
  name: '批注跟着版本走：旧版没发的写明是哪一版，换到新版没有；Thread 里只有小框',
  globals: wide,
  play: async () => {
    let dialog = await openChip(OLD);
    await annotate(dialog, '回填期间搜索结果可能不全', '页面上要写明。');
    await leave(dialog);
    await waitFor(() => expect(row()).toHaveTextContent(`${OLD} 上 1 条意见没发`));
    expect(chip(OLD)).toHaveTextContent('1 条意见没发');
    expect(chip(PLAN)).not.toHaveTextContent('没发');
    dialog = await openChip(PLAN);
    await body.findByRole('button', { name: '写意见' }, LONG);
    // Those of the other version do not bring the list here.
    expect(list()).toBeNull();
    expect(marks(dialog)).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(row());
    await viewer();
    const { read } = await sendAndReopen(OLD, 1);
    await userEvent.click(within(read).getByRole('button', { name: '在 Thread 里看' }));
    await noViewer();
    const box = body.getByRole('button', { name: `给 ${OLD} ${PLAN_TITLE} 提了 1 条意见` });
    expect(box.parentElement!.querySelector('.bubble')).toBeNull();
    await openChip(PLAN);
    expect(list()).toBeNull();
    await userEvent.click(await body.findByRole('button', { name: '写意见' }, LONG));
    await body.findByText(/选中正文里的一段文字，就能给那一段写批注/);
  },
};

export const Refused: Story = {
  name: '发送失败：查看器不关，写的都还在，写明原因，再点一次就发；开头是 @名字 时不能发，也写明原因',
  globals: wide,
  parameters: {
    world: {
      ...pointedWorld(),
      answers: { sendCoordinatorMessage: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    },
  },
  play: async () => {
    heldBefore(PLAN, { [BATCHES]: '50 毫秒怎么定的？' });
    await waitFor(() => expect(row()).toHaveTextContent('1 条意见没发'), LONG);
    await userEvent.click(row());
    await viewer();
    const words = await body.findByRole('textbox', { name: '整体意见' });
    await userEvent.type(words, '@search-api 看一下');
    expect(send()).toBeDisabled();
    body.getByText('意见只发给 Coordinator。要直接对 search-api 说，请另发一条消息');
    await userEvent.clear(words);
    await userEvent.type(words, '看一下');
    await userEvent.click(send());
    await body.findByText(/你处理的都还在/, undefined, LONG);
    expect(words).toHaveValue('看一下');
    body.getByText('50 毫秒怎么定的？');
    server.world.answers = {};
    await userEvent.click(send());
    await noViewer();
    await waitFor(() => expect(row()).not.toHaveTextContent('没发'), LONG);
  },
};

const cancel = () => within(thread()).findByRole('button', { name: '取消发送' }, LONG);

export const Cancelled: Story = {
  name: '发出后取消：意见放回没发，和新写的并在一起，改了再发',
  globals: wide,
  play: async () => {
    let dialog = await openChip(PLAN);
    await annotate(dialog, EMPTY_Q, '改成返回空列表。');
    await annotate(dialog, BATCHES, '50 毫秒怎么定的？');
    await userEvent.type(whole(), '其余没问题。');
    ({ dialog } = await sendAndReopen(PLAN, 3));
    await annotate(dialog, INDEX, '两个字的词搜不到。');
    await leave(dialog);
    expect(chip(PLAN)).toHaveTextContent('1 条意见没发');

    await userEvent.click(await cancel());
    const line = await body.findByRole('button', { name: '已取消 1 条消息，3 条意见放回「没发」' }, LONG);
    expect(chip(PLAN)).toHaveTextContent('4 条意见没发');
    expect(row()).toHaveTextContent('4 条意见没发');
    await userEvent.click(line);
    await userEvent.click(body.getByRole('button', { name: `给 ${PLAN} ${PLAN_TITLE} 提了 3 条意见` }));
    dialog = await viewer();
    const list = within(await body.findByRole('region', { name: '没发的批注' }, LONG));
    expect([...document.querySelectorAll('.an-side .said')].map((each) => each.textContent)).toEqual([
      '两个字的词搜不到。',
      '50 毫秒怎么定的？',
      '改成返回空列表。',
    ]);
    expect(body.queryByRole('region', { name: '已发的意见' })).toBeNull();
    await waitFor(() => expect(marks(dialog).length).toBeGreaterThanOrEqual(3));
    expect(whole()).toHaveValue('其余没问题。');

    await userEvent.click(list.getByRole('button', { name: '修改第 3 条批注' }));
    const input = await field();
    await userEvent.clear(input);
    await userEvent.type(input, '空列表，不要报错。');
    await userEvent.click(body.getByRole('button', { name: '保存' }));
    await userEvent.click(list.getByRole('button', { name: '删除第 2 条批注' }));
    await userEvent.click(send());
    await noViewer();
    expect(sent().at(-1)).toMatchObject({
      refs: [
        { to: PLAN, text: '其余没问题。' },
        { to: PLAN, quote: INDEX, text: '两个字的词搜不到。' },
        { to: PLAN, quote: EMPTY_Q, text: '空列表，不要报错。' },
      ],
    });
    await body.findByRole('button', { name: '已取消 1 条消息' });
    expect(chip(PLAN)).not.toHaveTextContent('没发');
  },
};

export const TooLate: Story = {
  name: '取消晚了一步：写明取消不了，意见还是已发',
  globals: wide,
  parameters: {
    world: {
      ...pointedWorld(),
      answers: {
        cancelCoordinatorMessage: {
          fail: { status: 409, code: 'coordinator_message_already_sent', message: 'the message was already sent' },
        },
      },
    },
  },
  play: async () => {
    heldBefore(PLAN, { [BATCHES]: '50 毫秒怎么定的？' });
    await waitFor(() => expect(row()).toHaveTextContent('1 条意见没发'), LONG);
    await userEvent.click(row());
    await viewer();
    await userEvent.click(send());
    await noViewer();
    await userEvent.click(await cancel());
    await body.findByText('Coordinator 已经收到，取消不了', undefined, LONG);
    expect(chip(PLAN)).not.toHaveTextContent('没发');
    await userEvent.click(body.getByRole('button', { name: `给 ${PLAN} ${PLAN_TITLE} 提了 1 条意见` }));
    await viewer();
    await body.findByRole('region', { name: '已发的意见' }, LONG);
    expect(unsent()).toHaveLength(0);
  },
};

export const Phone: Story = {
  name: '手机：按钮跟着选区走，写、改、删，收起来再发，下方写着写好了几条',
  globals: phone,
  play: async () => {
    const dialog = await openChip(PLAN);
    await select(dialog, INDEX);
    // The end of the selection is dragged down: the button goes after it once it rests.
    const before = pick()!.getBoundingClientRect().top;
    await selectionTo(rangeOf(dialog, INDEX).from, rangeOf(dialog, '索引和写入放在同一个事务里').to);
    await waitFor(() => {
      const end = document.getSelection()!.getRangeAt(0).getBoundingClientRect().bottom;
      const { top } = pick()!.getBoundingClientRect();
      expect(top).toBeGreaterThan(before);
      expect(Math.abs(top - end - 10)).toBeLessThan(6);
    });
    fireEvent.click(pick()!);
    // In the same tap: iOS opens the keyboard for nothing later.
    expect(document.activeElement).toHaveAttribute('aria-label', '批注');
    const input = await field();
    await userEvent.type(input, '分词器先量一下大小。');
    await userEvent.click(body.getByRole('button', { name: '保存批注' }));
    await within(dialog).findByRole('button', { name: '1 条意见' }, LONG);
    await boxGone();
    await annotate(dialog, EMPTY_Q, '改成返回空列表。');
    await marked(dialog, EMPTY_Q);

    await userEvent.click(within(dialog).getByRole('button', { name: '2 条意见' }));
    await userEvent.click(await body.findByRole('button', { name: '修改第 1 条批注' }));
    const words = await field();
    await userEvent.type(words, '再定。');
    await userEvent.click(body.getByRole('button', { name: '保存' }));
    await userEvent.click(await body.findByRole('button', { name: '删除第 2 条批注' }));
    // The sheet is where one writes: what sends is under the file.
    await userEvent.click(await body.findByRole('button', { name: '好了' }));
    await boxGone();
    await userEvent.click(send());
    await waitFor(() => expect(sent()).toHaveLength(1));
    const [write] = sent();
    expect(write).toMatchObject({ text: '', refs: [{ to: PLAN, text: '分词器先量一下大小。再定。' }] });
    const [ref] = (write as { refs: { quote: string }[] }).refs;
    expect(ref!.quote.startsWith(INDEX)).toBe(true);
    expect(ref!.quote.endsWith('索引和写入放在同一个事务里')).toBe(true);

    // The sheet lies over the file: it waits for the press, but where the comments are what is opened.
    await noViewer();
    const again = await openChip(PLAN);
    await within(again).findByRole('button', { name: '写意见' }, LONG);
    expect(body.queryByRole('dialog', { name: /^意见/ })).toBeNull();
    await userEvent.click(within(again).getByRole('button', { name: '关闭' }));
    await noViewer();
    await userEvent.click(await body.findByRole('button', { name: `给 ${PLAN} ${PLAN_TITLE} 提了 1 条意见` }, LONG));
    const sheet = await body.findByRole('dialog', { name: /^意见/ }, LONG);
    await within(sheet).findByText('分词器先量一下大小。再定。', undefined, LONG);
  },
};

/** The phone's own way back closes the viewer: what was typed went with it (KI-203). */
export const PhoneBack: Story = {
  name: '手机：写到一半按返回，字还在，算没发的意见',
  globals: phone,
  play: async () => {
    const dialog = await openChip(PLAN);
    await select(dialog, EMPTY_Q);
    await userEvent.click(pick()!);
    await userEvent.type(await field(), '改成返回空');
    await storyRouter.current!.navigate(-1);
    await noViewer();
    await waitFor(() => expect(chip(PLAN)).toHaveTextContent('1 条意见没发'));
    const again = await openChip(PLAN);
    await userEvent.click(await within(again).findByRole('button', { name: '1 条意见' }, LONG));
    await userEvent.click(await body.findByRole('button', { name: '修改第 1 条批注' }));
    const words = await field();
    expect(words).toHaveValue('改成返回空');
    // One that is written on goes back the same way.
    await userEvent.type(words, '列表');
    await storyRouter.current!.navigate(-1);
    await noViewer();
    expect(annotationDrafts.get(POINTED_ID, PLAN).annotations).toMatchObject([{ quote: EMPTY_Q, text: '改成返回空列表' }]);
  },
};

const thumbs = (within: Element) => [...within.querySelectorAll<HTMLElement>('.an-pics .an-pic')];
/** Those of a comment being written are read before they are there. */
const holds = (within: Element, count: number) =>
  waitFor(() => {
    expect(thumbs(within)).toHaveLength(count);
    for (const thumb of thumbs(within)) expect(thumb.querySelector('img')?.naturalWidth).toBeGreaterThan(0);
  }, LONG);
const box = () => document.querySelector<HTMLElement>('.an-editor')!;
const large = () => body.findByRole('dialog', { name: '在图上画' }, LONG);
/** One arrow across the middle of the picture. */
async function draw(layer: HTMLElement) {
  const ink = await within(layer).findByRole('img', { name: '画的线' }, LONG);
  const { left, top, width, height } = ink.getBoundingClientRect();
  const at = (x: number, y: number) => ({ pointerId: 1, isPrimary: true, button: 0, clientX: left + width * x, clientY: top + height * y });
  fireEvent.pointerDown(ink, at(0.2, 0.3));
  fireEvent.pointerMove(ink, at(0.5, 0.5));
  fireEvent.pointerMove(ink, at(0.7, 0.6));
  fireEvent.pointerUp(ink, at(0.7, 0.6));
  expect(ink.querySelectorAll('g')).toHaveLength(1);
}

export const Pictures: Story = {
  name: '意见带图：粘贴、拖进来、在上面画、去掉；关掉再开还在；一起发出，每条带着自己的图，Thread 和已发的意见里点开看',
  globals: wide,
  play: async () => {
    let dialog = await openChip(PLAN);
    await userEvent.click(within(dialog).getByRole('button', { name: '写意见' }));
    const group = body.getByRole('region', { name: '整体意见' });
    paste(whole(), await screenshot('手机上.png'));
    await holds(group, 1);
    within(dialog).getByRole('button', { name: '1 条意见' });

    await select(dialog, EMPTY_Q);
    await userEvent.click(pick()!);
    const save = body.getByRole('button', { name: '保存批注' });
    expect(save).toBeDisabled();
    const notes = new File(['x'], 'notes.txt', { type: 'text/plain' });
    drop(box(), await screenshot('现在.png'), notes, await screenshot('多余.png'));
    await holds(box(), 2);
    within(box()).getByText('这里只能放图片，没放进来：notes.txt');
    // A picture alone says enough.
    expect(save).toBeEnabled();
    await userEvent.click(within(box()).getByRole('button', { name: '去掉这张图：多余.png' }));
    await holds(box(), 1);

    // Closed without a word, what was drawn is gone; 好了 makes it another picture.
    const thumb = () => within(box()).getByRole('button', { name: /^看大图，在上面画/ });
    const plain = thumb().querySelector('img')!.src;
    await userEvent.click(thumb());
    await draw(await large());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog', { name: '在图上画' })).toBeNull());
    expect(thumb().querySelector('img')!.src).toBe(plain);
    await userEvent.click(thumb());
    const layer = await large();
    await draw(layer);
    await userEvent.click(within(layer).getByRole('button', { name: '撤掉上一笔' }));
    expect(within(layer).getByRole('button', { name: '撤掉上一笔' })).toBeDisabled();
    await draw(layer);
    await userEvent.click(within(layer).getByRole('button', { name: '好了' }));
    await waitFor(() => expect(thumb().querySelector('img')!.src).not.toBe(plain), LONG);
    await userEvent.type(await field(), '像这样写。');
    await userEvent.click(save);
    await boxGone();
    await leave(dialog);
    await waitFor(() => expect(row()).toHaveTextContent('2 条意见没发'));

    await userEvent.click(row());
    dialog = await viewer();
    await holds(document.querySelector('.an-side')!, 2);
    const { read } = await sendAndReopen(PLAN, 2);
    await holds(read, 2);
    expect(sent()).toMatchObject([
      {
        text: '',
        refs: [
          { to: PLAN, text: '', images: [0] },
          { to: PLAN, quote: EMPTY_Q, text: '像这样写。', images: [1] },
        ],
      },
    ]);
    await userEvent.click(within(read).getByRole('button', { name: '看大图：手机上.png' }));
    await userEvent.click(within(await body.findByRole('dialog', { name: '手机上.png' })).getByRole('button', { name: '关闭大图' }));
    await userEvent.click(within(read).getByRole('button', { name: '在 Thread 里看' }));
    await noViewer();
    const said = body.getByRole('button', { name: `给 ${PLAN} ${PLAN_TITLE} 提了 2 条意见` }).parentElement!;
    expect(within(said).getAllByRole('button', { name: /^看大图/ })).toHaveLength(2);
    // They stand with the comments only.
    expect(thread().querySelector('[aria-label="附件"]')).toBeNull();
  },
};

export const PhonePictures: Story = {
  name: '手机：选图放进批注，在上面画，按返回图还在；没传成时都留着，再点 Send 就发出',
  globals: phone,
  parameters: {
    world: { ...pointedWorld(), answers: { uploadAttachment: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } } },
  },
  play: async () => {
    const dialog = await openChip(PLAN);
    await select(dialog, EMPTY_Q);
    await userEvent.click(pick()!);
    await field();
    await userEvent.upload(box().querySelector<HTMLInputElement>('input[type="file"]')!, await screenshot('手机上.png'));
    await holds(box(), 1);
    await userEvent.click(within(box()).getByRole('button', { name: /^看大图，在上面画/ }));
    const layer = await large();
    await draw(layer);
    await userEvent.click(within(layer).getByRole('button', { name: '好了' }));
    await waitFor(() => expect(body.queryByRole('dialog', { name: '在图上画' })).toBeNull(), LONG);
    await storyRouter.current!.navigate(-1);
    await noViewer();
    await waitFor(() => expect(chip(PLAN)).toHaveTextContent('1 条意见没发'));
    await openChip(PLAN);
    await userEvent.click(send());
    await body.findByText(/图片 手机上\.png 没传成/, undefined, LONG);
    expect(sent()).toEqual([]);
    server.world.answers = {};
    await userEvent.click(send());
    await noViewer();
    expect(sent()).toMatchObject([{ text: '', refs: [{ to: PLAN, quote: EMPTY_Q, text: '', images: [0] }] }]);
  },
};

/** For a real phone: a long press, the ends of the selection and the keyboard are the system's there. */
export const PhoneByHand: Story = {
  tags: ['!test'],
  name: '手机：留给真机手动试，点 A3-2 打开 plan，长按选字',
  globals: phone,
};

const over = pointedWorld();
over.coordinators![0]!.demo.work.life = { state: 'ended', endedAt: '2026-12-22T07:20:00.000Z' };

export const Ended: Story = {
  name: '已经结束：选中文字不出「批注」，没发的还能看、能删，写明 Reopen 之后才能发',
  globals: wide,
  parameters: { world: over },
  play: async () => {
    heldBefore(PLAN, { [BATCHES]: '50 毫秒怎么定的？' });
    await waitFor(() => expect(row()).toHaveTextContent('1 条意见没发'), LONG);
    await userEvent.click(row());
    const dialog = await viewer();
    await body.findByText('这个 Coordinator 已经 End，Reopen 之后才能发');
    expect(body.queryByRole('button', { name: /Send|LGTM|写意见/ })).toBeNull();
    const { from, to } = rangeOf(dialog, INDEX);
    fireEvent.pointerDown(from[0].parentElement!, { button: 0 });
    await selectionTo(from, to);
    fireEvent.pointerUp(to[0].parentElement!, { button: 0 });
    expect(pick()).toBeNull();
    await userEvent.click(body.getByRole('button', { name: '删除第 1 条批注' }));
    await waitFor(() => expect(row()).not.toHaveTextContent('没发'));
  },
};
