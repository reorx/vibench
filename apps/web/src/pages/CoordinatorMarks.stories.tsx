import type { Box, PagePlace } from '@vibench/connection/page-marks';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { storyRouter } from '@/storybook/route.ts';
import { annotationDrafts, server } from '@/storybook/runtime.ts';
import {
  brokenPageWorld,
  ITEMS,
  MARKS_ID,
  marksWorld,
  PAGE,
  PICTURE,
  saying,
  TEXT,
} from '@/storybook/scenes/coordinator-marks.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Marking places of the files shown (kb/docs/coordinator/ui/02-work.md「标注」), through the app's routes and data layer. In
// a web page the marking script is the real one, but for the press itself (scenes/coordinator-marks.ts); presses and what
// is drawn in the page: test/build/page-marks-*.test.ts.

const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: 'Coordinator/在文件上标注',
  id: 'coordinator-marks',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(MARKS_ID), world: marksWorld(), rails: ['components'] },
  globals: wide,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ByHand: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 网页、图片、结果页和带图的 Markdown 一起请你看',
};

export const PhoneByHand: Story = { tags: ['!test'], name: '手机，自己走一遍', globals: phone };

// A picture of a page is drawn by the browser, which takes its time on a busy machine.
const LONG = { timeout: 8000 };
const body = within(document.body);
const button = (name: string | RegExp) => body.findByRole('button', { name }, LONG);
const press = async (name: string | RegExp) => userEvent.click(await button(name));
const file = (id: string) => `[data-artifact="${id.split('-')[0]}"]`;
const open = async (id: string) =>
  userEvent.click(await waitFor(() => document.querySelector<HTMLElement>(`${file(id)}`)!, LONG));
const tab = (id: string) =>
  within(body.getByRole('navigation', { name: '这次请你看的文件' })).getByRole('button', { name: new RegExp(id) });
const review = async () => {
  await press('去审阅');
  await waitFor(() => expect(tab(PAGE)).toHaveAttribute('aria-current', 'true'), LONG);
};
const frame = () => document.querySelector<HTMLIFrameElement>('.file iframe:not([hidden] *)')!;
const field = () => body.findByRole('textbox', { name: '对这一处的意见' }, LONG);
const marks = () => [...document.querySelectorAll<HTMLElement>('[aria-label="没发的标注"] li')];
/** Of the picture taken of the mark: it is there to be seen. */
const taken = (holder: () => Element | null | undefined) =>
  waitFor(() => expect(holder()?.querySelector('img')?.naturalWidth).toBeGreaterThan(0), LONG);
const drafts = (id: string) => annotationDrafts.get(MARKS_ID, id).marks;
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');

const place = (words: string, near: string, path: number[], selector: string, w: number, h: number): PagePlace => ({
  anchor: { path, words, near },
  ...{ words, selector, rect: { x: -3, y: -3, w, h }, strokes: [], pageWidth: 1152 },
});
/** Two places of the page, as the marking script names them. */
const LOCKED = place('不能关', '逾期提醒 不能关', [1, 0, 2, 0, 1, 0, 1], 'div.row:nth-of-type(2) > div > small', 45, 22);
const SAVE = place('保存', '改完马上生效，只管你自己收到的提醒。 保存', [1, 0, 2, 1, 1], 'button.save', 76, 44);
const pick = async (place: PagePlace, box: Box) => {
  saying(frame(), { type: 'picked', fresh: true, place, box });
  await waitFor(async () => expect(await field()).toHaveFocus(), LONG);
};
/** A frame of the picture of a file or an item, dragged as the browser drags it: shares of its sides. */
const drag = async (layer: HTMLElement, [x, y, w, h]: [number, number, number, number]) => {
  const { left, top, width, height } = layer.getBoundingClientRect();
  const at = (x: number, y: number) => ({
    ...{ pointerId: 1, button: 0, isPrimary: true, pointerType: 'mouse' },
    ...{ clientX: left + x * width, clientY: top + y * height },
  });
  await fireEvent.pointerDown(layer, at(x, y));
  await fireEvent.pointerMove(layer, at(x + w, y + h));
  await fireEvent.pointerUp(layer, at(x + w, y + h));
};
const layerIn = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`${selector} .mk-layer`);
    expect(found?.offsetWidth).toBeGreaterThan(0);
    return found!;
  }, LONG);
const save = () => userEvent.keyboard('{Meta>}{Enter}{/Meta}');

export const Marks: Story = {
  name: '网页上标两处，图片、结果页的「现在」图、Markdown 里的图各标一处，都带截图；一起发出后编号变蓝、只能看；取消发送，标注和截图回到原处',
  play: async () => {
    await review();
    await press('标注');
    await body.findByText('点一处，或拖一个框，写你的意见', undefined, LONG);
    await pick(LOCKED, { x: 60, y: 200, w: 45, h: 22 });
    expect(body.getByRole('dialog', { name: '标注' })).toHaveTextContent('1「不能关」，会带上这里的截图');
    await userEvent.type(await field(), '写清楚为什么');
    // A press elsewhere keeps what is written, and the next one has the next number.
    await pick(SAVE, { x: 500, y: 300, w: 76, h: 44 });
    expect(body.getByRole('dialog', { name: '标注' })).toHaveTextContent('2「保存」，会带上这里的截图');
    await userEvent.type(await field(), '去掉这个按钮');
    await save();
    await waitFor(() => expect(marks()).toHaveLength(2), LONG);
    for (const at of [0, 1]) await taken(() => marks()[at]);
    await press('完成');
    expect(await button('标注')).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(tab(PICTURE));
    const whole = await layerIn('.file');
    await press('标注');
    await drag(whole, [0.05, 0.4, 0.5, 0.05]);
    await userEvent.type(await field(), '放大一号');
    await save();
    await taken(() => marks()[0]);
    expect(drafts(PICTURE)[0]!.spot.rect).toMatchObject({ x: expect.closeTo(0.05, 2), w: expect.closeTo(0.5, 2) });

    await userEvent.click(tab(ITEMS));
    const now = await layerIn('[data-item="C1"] figure.now');
    await press('标注');
    await drag(now, [0.05, 0.5, 0.4, 0.1]);
    await userEvent.type(await field(), '再短一点');
    await save();
    await waitFor(() => expect(marks()[0]).toHaveTextContent('每种提醒写明什么时候发：现在的图里的一块'), LONG);
    await taken(() => marks()[0]);

    await userEvent.click(tab(TEXT));
    const inText = await layerIn('.file .md');
    await press('标注');
    await drag(inText, [0.05, 0.5, 0.4, 0.1]);
    await userEvent.type(await field(), '这里也是');
    await save();
    await waitFor(() => expect(marks()[0]).toHaveTextContent('图 now.webp 里的一块'), LONG);
    await taken(() => marks()[0]);

    await press('Send 4 份');
    await waitFor(() => expect(document.querySelector('[data-viewer-head]')).toBeNull(), LONG);
    const { refs = [], files = [] } = sent()[0]!;
    // Each picture goes once, with the mark it is of.
    expect(refs.map((ref) => [ref.to, 'spot' in ref && files[ref.spot.shot!]])).toEqual([
      [PAGE, `${PAGE}-spot-1.png`],
      [PAGE, `${PAGE}-spot-2.png`],
      [TEXT, `${TEXT}-spot-1.png`],
      [PICTURE, `${PICTURE}-spot-1.png`],
      [ITEMS, `${ITEMS}-spot-1.png`],
    ]);
    expect(files).toHaveLength(5);

    await open(PAGE);
    const gone = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[aria-label="已发的意见"]');
      expect(found).toHaveTextContent('写清楚为什么');
      return found!;
    }, LONG);
    expect(within(gone).queryByRole('button', { name: '修改' })).toBeNull();
    await press('关闭');
    await press('取消发送');
    await waitFor(() => expect(drafts(PAGE)).toHaveLength(2), LONG);
    await open(PAGE);
    await waitFor(() => expect(marks()).toHaveLength(2), LONG);
    await taken(() => marks()[0]);
  },
};

export const DeskWidth: Story = {
  name: '手机：「电脑宽度」先看全貌，点一处放大到原始大小；标注时转到「原始」；返回一层退一层，网页一直没有重新加载',
  globals: phone,
  play: async ({ canvasElement }) => {
    // Of any frame: a page is loaded anew if ever its frame is moved.
    const loads: Event[] = [];
    const loaded = (event: Event) => event.target instanceof HTMLIFrameElement && loads.push(event);
    canvasElement.ownerDocument.addEventListener('load', loaded, true);
    await press(`审阅 ${PAGE}`);
    const bar = () => document.querySelector<HTMLElement>('.rv-bar')!.getBoundingClientRect();
    await button('写意见');
    const { top, height } = bar();
    await waitFor(() => expect(loads).toHaveLength(1), LONG);
    const page = frame();
    const look = () => document.querySelector('.rv-desk')!.getAttribute('data-look');
    const scroller = () => document.querySelector<HTMLElement>('.rv-desk-scroll')!;

    await press('按电脑宽度看');
    const pick = await button('点一处，放大看那里');
    expect([bar().top, bar().height]).toEqual([top, height]);
    expect(page.offsetWidth).toBe(1280);
    const whole = page.getBoundingClientRect();
    expect(whole.width).toBeCloseTo(innerWidth - 16, 0);
    expect(document.querySelector('.rv-head')).not.toBeVisible();

    // A place on the right comes to the middle, as large as on a desktop.
    await fireEvent.click(pick, { detail: 1, clientX: whole.left + whole.width * 0.6, clientY: whole.top + 20 });
    await waitFor(() => expect(look()).toBe('full'), LONG);
    expect(page.getBoundingClientRect().width).toBe(1280);
    await waitFor(() => expect(scroller().scrollLeft).toBeCloseTo(1280 * 0.6 - innerWidth / 2, -1), LONG);
    expect(await body.findByText('拖动看别处，点按照常操作')).toBeInTheDocument();
    const { scrollLeft } = scroller();
    await press('缩放');
    await waitFor(() => expect(document.querySelector('.rv-desk-seen')).toBeVisible(), LONG);

    // Marked at its own size, where it was.
    await press('写意见');
    await press('在页面上标注');
    await body.findByText('两根手指滚动', undefined, LONG);
    expect(look()).toBe('full');
    expect(scroller().scrollLeft).toBeCloseTo(scrollLeft, 0);
    expect([bar().top, bar().height]).toEqual([top, height]);
    saying(page, { type: 'panned', left: -100, top: 0 });
    await waitFor(() => expect(scroller().scrollLeft).toBeCloseTo(scrollLeft - 100, 0), LONG);

    await storyRouter.current!.navigate(-1);
    await button('原始');
    expect(look()).toBe('full');
    await storyRouter.current!.navigate(-1);
    await button('按电脑宽度看');
    expect(look()).toBe('off');
    expect(document.querySelector('.rv-head')).toBeVisible();
    expect(page.offsetWidth).toBe(innerWidth);
    expect(frame()).toBe(page);
    expect(loads).toHaveLength(1);
    canvasElement.ownerDocument.removeEventListener('load', loaded, true);
  },
};

export const Phone: Story = {
  name: '手机：从「写意见」里开始标注，底部栏换成提示，高度不变；写到一半按返回只退出标注，字和截图都还在',
  globals: phone,
  play: async () => {
    await press(`审阅 ${PAGE}`);
    const bar = () => document.querySelector<HTMLElement>('.rv-bar')!.getBoundingClientRect();
    await button('写意见');
    const { top, height } = bar();
    await press('写意见');
    await press('在页面上标注');
    await body.findByText('两根手指滚动', undefined, LONG);
    expect([bar().top, bar().height]).toEqual([top, height]);
    await pick(LOCKED, { x: 20, y: 200, w: 45, h: 22 });
    await taken(() => document.querySelector('.mk-taken'));
    await userEvent.type(await field(), '写了一半');
    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(document.querySelector('.mk-bar')).toBeNull(), LONG);
    // The viewer is still there.
    await userEvent.click(document.querySelector<HTMLElement>('.rv-bar .write')!);
    await waitFor(() => expect(marks()[0]).toHaveTextContent('写了一半'), LONG);
    await taken(() => marks()[0]);
  },
};

export const ScriptErrors: Story = {
  name: '网页的脚本出错：底部写出报错，只当文字；标注时让开，关掉后同一句不再出来，新的一句单独出来，换个文件就没有了',
  parameters: { world: brokenPageWorld() },
  play: async () => {
    await review();
    const note = () => document.querySelector<HTMLElement>('.pg-err');
    // The real one, of the real script in the page.
    await waitFor(() => expect(note()).toHaveTextContent('SecurityError'), LONG);
    expect(note()).toHaveTextContent('网页的脚本出错了，有些功能可能用不了');
    saying(frame(), { type: 'failed', text: '<img src=x onerror=alert(1)>' });
    await waitFor(() => expect(note()!.querySelectorAll('li')).toHaveLength(2), LONG);
    expect(note()).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(note()!.querySelector('img')).toBeNull();

    await press('标注');
    await waitFor(() => expect(note()).toBeNull());
    await press('完成');
    await waitFor(() => expect(note()).not.toBeNull());

    await press('关闭提示');
    await waitFor(() => expect(note()).toBeNull());
    saying(frame(), { type: 'failed', text: '<img src=x onerror=alert(1)>' });
    saying(frame(), { type: 'failed', text: 'ReferenceError: saveSettings is not defined' });
    await waitFor(() => expect(note()!.querySelectorAll('li')).toHaveLength(1), LONG);
    expect(note()).toHaveTextContent('ReferenceError: saveSettings is not defined');

    await userEvent.click(tab(PICTURE));
    await waitFor(() => expect(note()).toBeNull(), LONG);
  },
};

export const PhoneScriptErrors: Story = {
  ...ScriptErrors,
  tags: ['!test'],
  name: '手机，网页的脚本出错',
  globals: phone,
  play: undefined,
};
