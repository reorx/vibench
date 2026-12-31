import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { storyRouter } from '@/storybook/route.ts';
import { artifacts, server } from '@/storybook/runtime.ts';
import { CLEARED, MODELS, PAGES_ID, pagesWorld, REVISED, SPEED, WRAP } from '@/storybook/scenes/coordinator-acceptance-page.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Acceptance pages (kb/docs/coordinator/ui/02-work.md「结果页」), through the app's routes and data layer: in the
// viewer, a Task's details, the Thread and the left column, on the desktop and the phone.

const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: 'Coordinator/结果页',
  id: 'coordinator-acceptance-page',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(PAGES_ID), world: pagesWorld('all'), rails: ['components'] },
  globals: wide,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Work: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 六页都在：要你看的、原文的、没做到的、返工的、已清理的',
};

const LONG = { timeout: 4000 };
const body = within(document.body);
const viewer = (id: string) =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]:has([data-acceptance-page])');
    expect(found).toHaveTextContent(id);
    // Its pictures are read, and stand where they stay.
    expect(found!.querySelector('.ap-main')).not.toBeNull();
    expect(found!.querySelector('.measuring')).toBeNull();
    return found!;
  }, LONG);
const noViewer = () => waitFor(() => expect(document.querySelector('[data-viewer-head]')).toBeNull(), LONG);
const row = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-artifact="${id.split('-')[0]}"]`);
  expect(found).not.toBeNull();
  return found!;
};
const open = async (id: string) => {
  await userEvent.click(await waitFor(() => row(id), LONG));
  return viewer(id);
};
const item = (page: HTMLElement, id: string) => page.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
const order = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('[data-item]')].map(({ dataset }) => dataset.item);
/** What can be done with the page shown. */
/** The numbers the user sees, in the same order. */
const numbers = (page: HTMLElement) => [...page.querySelectorAll('[data-item] > .head .id')].map(({ textContent }) => textContent);
const acts = (page: HTMLElement) => [...page.querySelectorAll('.rv-dec button')].map(({ textContent }) => textContent);
const layouts = (page: HTMLElement) => [...page.querySelectorAll('.show')].map(({ className }) => className.replace('show ', ''));
const asks = () => body.findByRole('group', { name: '需要你审阅' }, LONG);
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');
/** Writes on an item: in its place on the desktop, in a sheet on the phone. */
const say = async (page: HTMLElement, id: string, words: string) => {
  await userEvent.click(within(item(page, id)).getByRole('button', { name: /提意见$/ }));
  const field = await body.findByRole('textbox', { name: '对这一项的意见' }, LONG);
  await waitFor(() => expect(field).toHaveFocus());
  await userEvent.type(field, words);
  await userEvent.click(body.getByRole('button', { name: '保存意见' }));
};

/** The Thread and the Worker's session both stand at the reply, lit; the session has more after it. */
const atReply = async () => {
  await waitFor(() => {
    for (const [place, words] of [['.th', '独立验证通过'], ['.session-scroll', '没验的']] as const) {
      const pane = document.querySelector<HTMLElement>(place)!;
      const lit = pane.querySelector<HTMLElement>('[data-lit]');
      expect(lit).toHaveTextContent(words);
      const [reply, seen] = [lit!.getBoundingClientRect(), pane.getBoundingClientRect()];
      expect(reply.top).toBeGreaterThanOrEqual(seen.top);
      expect(reply.top).toBeLessThan(seen.bottom);
    }
  }, LONG);
};

export const Quiet: Story = {
  name: '没有要你看的：没验到的在结果前面，只有「写意见」；图点开能看大图；Task 详情最上面也能打开，再从最后一行到验的人的回复：Thread 停在那一行，右栏打开会话、停在全文',
  parameters: { world: pagesWorld('quiet') },
  play: async () => {
    const line = await waitFor(() => row(WRAP), LONG);
    expect(line).not.toHaveTextContent('另带');
    expect(document.querySelectorAll('[data-artifact]')).toHaveLength(1);
    expect(body.queryByRole('group', { name: '需要你审阅' })).toBeNull();
    const page = await open(WRAP);
    expect(page.querySelector('.rv-ask')).toHaveTextContent('没有要你判断的');
    expect(page.querySelector('.rv-ask')).not.toHaveClass('on');
    expect(page).not.toHaveTextContent('没人请你审阅');
    expect(page).not.toHaveTextContent('没有列出没做到或没验到的');
    expect(order(page)).toEqual(['C4', 'C1', 'C2', 'C3']);
    expect(numbers(page)).toEqual(order(page));
    expect(acts(page)).toEqual(['写意见']);
    await userEvent.click(within(item(page, 'C3')).getByRole('button', { name: /看对比/ }));
    // Side by side, and one under the other for what is too wide for half of the page.
    await waitFor(() => expect(layouts(page)).toEqual(['side', 'column']), LONG);

    await userEvent.click(within(item(page, 'C1')).getAllByRole('button', { name: /^看大图/ })[1]!);
    const large = await body.findByRole('dialog', { name: /只占一行/ }, LONG);
    expect(within(large).getByRole('button', { name: '现在' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.keyboard('{ArrowLeft}');
    await waitFor(() => expect(within(large).getByRole('button', { name: '以前' })).toHaveAttribute('aria-pressed', 'true'));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(large).not.toBeInTheDocument());
    await userEvent.click(within(page).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(await body.findByRole('button', { name: /已完成 1/ }, LONG));
    await userEvent.click(document.querySelector<HTMLElement>('[data-task="T4"]')!);
    const task = await body.findByRole('dialog', { name: 'Task T4' }, LONG);
    await userEvent.click(within(task).getByRole('button', { name: /长 Task 标题在 Worker 列表里只占一行/ }));
    // From there to the reply that says how it was checked: nothing stays over the Thread.
    await userEvent.click(within(await viewer(WRAP)).getByRole('button', { name: 'label-wrap-check 的回复' }));
    await noViewer();
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull(), LONG);
    await atReply();
  },
};

export const Asked: Story = {
  name: '有要你看的：上方多一行，打开是蓝底，写着要你看几项、是哪几项；对两项各提一条，和别的意见一样发出；取消后放回，点已读从上方消失',
  parameters: { world: pagesWorld('asked') },
  play: async () => {
    await waitFor(() => expect(row(MODELS)).toHaveTextContent('等你审阅'), LONG);
    expect(await body.findByRole('group', { name: 'model-page-dev 这一回合交的文件' }, LONG)).toHaveTextContent(
      '要你看 1 项',
    );
    await userEvent.click(within(await asks()).getByRole('button', { name: /模型页面能看到/ }));
    let page = await viewer(MODELS);
    expect(page.querySelector('.rv-ask')).toHaveClass('on');
    expect(page.querySelector('.rv-ask')).toHaveTextContent('要你看 1 项我自己加的两句提示，请看措辞');
    expect(order(page)).toEqual(['C6', 'C7', 'C1', 'C5', 'C2', 'C3', 'C4']);
    // Told on the item, also where its picture is folded.
    expect(item(page, 'C3')).toHaveTextContent('没有打开看过这张图');
    expect(item(page, 'C5')).toHaveTextContent('不知道更新有没有成功');
    expect(item(page, 'C5').querySelector('.ap-mark')).toBeNull();
    expect(page.querySelectorAll('.ap-mark')).toHaveLength(1);
    await say(page, 'C5', '「不知道」改成「没法确认」');
    await say(page, 'C6', '上线前找一台真机试');
    const panel = within(page).getByRole('complementary', { name: '意见' });
    expect(panel).toHaveTextContent('我自己加的两句提示，请看措辞');
    await userEvent.click(within(page).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()[0]).toMatchObject({
      refs: [
        { to: MODELS, item: 'C5', text: '「不知道」改成「没法确认」' },
        { to: MODELS, item: 'C6', text: '上线前找一台真机试' },
      ],
    });
    await waitFor(() => expect(row(MODELS)).toHaveTextContent('提过意见'), LONG);
    await userEvent.click(await body.findByRole('button', { name: '取消发送' }, LONG));
    // The comments are back before it waits again, which moves its row to the top: another element.
    await waitFor(() => expect(row(MODELS)).toHaveTextContent(/等你审阅.*2 条意见没发/), LONG);
    page = await open(MODELS);
    expect(item(page, 'C5')).toHaveTextContent('「不知道」改成「没法确认」');
    for (const button of within(item(page, 'C5')).getAllByRole('button', { name: '删除' }))
      await userEvent.click(button);
    await userEvent.click(within(item(page, 'C6')).getByRole('button', { name: '删除' }));
    expect(within(page).queryByRole('button', { name: /LGTM|搁置/ })).toBeNull();
    await userEvent.click(await within(page).findByRole('button', { name: '已读' }));
    expect(sent()[1]).toMatchObject({ review: [{ artifact: MODELS, verdict: 'read' }] });
    await noViewer();
    await waitFor(() => expect(body.queryByRole('group', { name: '需要你审阅' })).toBeNull(), LONG);
  },
};

export const Returned: Story = {
  name: '返工的新版：你提过意见的项在最前，写着「你上次说」，没提到的那一项还在、仍要你看，对整页说的在开头下面，这一版没有的写明；没做到的摊开；清理过的只剩文字',
  play: async () => {
    let page = await open(REVISED);
    expect(page).toHaveTextContent('没有列出没做到或没验到的');
    expect(order(page)[0]).toBe('C1');
    expect(item(page, 'C1')).toHaveTextContent('你上次说：看全名要点两次太麻烦，点一下就该能看。');
    expect(page.querySelector('.rv-ask')).toHaveTextContent('要你看 2 项点一下看得到全名，再点收起 · 放不下的字换成「…」，字号不变');
    expect(item(page, 'C5')).toHaveTextContent('要你看');
    const quotes = [...page.querySelectorAll('.ap-main > .ap-quote')].map(({ textContent }) => textContent);
    expect(quotes).toEqual([
      '你上次说：先把手机上做好，电脑上现在这样就行。',
      '你上次说：复制用不上，去掉吧。说的是 C3「按住标题能复制全名」。这一版没有写到它。',
    ]);
    await userEvent.click(within(page).getByRole('button', { name: '关闭' }));
    await noViewer();

    expect(row(SPEED)).toHaveTextContent('没做到 1 项');
    page = await open(SPEED);
    expect(order(page)).toEqual(['C2', 'C4', 'C1', 'C3']);
    expect(item(page, 'C2')).toHaveTextContent('要换一种索引才行');
    await userEvent.click(within(page).getByRole('button', { name: '关闭' }));
    await noViewer();

    page = await open(CLEARED);
    expect(item(page, 'C1')).toHaveTextContent('以前图已清理现在图已清理');
    expect(within(page).queryByRole('button', { name: /提意见$/ })).toBeNull();
  },
};

export const Phone: Story = {
  name: '手机：矮的一对上下摆，高的一对切换着看，整页不用左右滑；对一项提意见从底部升起',
  globals: phone,
  parameters: { url: paths.coordinatorArtifact(PAGES_ID, WRAP) },
  play: async () => {
    let page = await viewer(WRAP);
    await userEvent.click(within(item(page, 'C2')).getByRole('button', { name: /看对比/ }));
    await waitFor(() => expect(layouts(page)).toEqual(['column', 'switch']), LONG);
    const pair = within(item(page, 'C2'));
    expect(pair.getAllByRole('img', { name: /，(以前|现在)$/ }).map((each) => each.getAttribute('alt')!.slice(-2))).toEqual(['现在']);
    await userEvent.click(pair.getByRole('button', { name: '以前' }));
    expect(pair.getAllByRole('img', { name: /，(以前|现在)$/ }).map((each) => each.getAttribute('alt')!.slice(-2))).toEqual(['以前']);
    const area = page.querySelector<HTMLElement>('.ap')!;
    expect(area.scrollWidth).toBe(area.clientWidth);
    await say(page, 'C2', '全名放在第一下');
    await userEvent.click(await within(page).findByRole('button', { name: 'Send' }, LONG));
    await waitFor(() => expect(sent()[0]).toMatchObject({ refs: [{ to: WRAP, item: 'C2', text: '全名放在第一下' }] }));
    await noViewer();
    await storyRouter.current!.navigate(paths.coordinatorArtifact(PAGES_ID, WRAP));
    page = await viewer(WRAP);
    await waitFor(() => expect(item(page, 'C2')).toHaveTextContent(/发给 Coordinator/), LONG);
  },
};

export const PhoneAsk: Story = {
  name: '手机：上方写着要你看几项、是哪几项，长了折行，不截断也不撑宽',
  globals: phone,
  parameters: { url: paths.coordinatorArtifact(PAGES_ID, REVISED) },
  play: async () => {
    const page = await viewer(REVISED);
    expect(numbers(page)).toEqual(order(page));
    const strip = page.querySelector<HTMLElement>('.rv-ask')!;
    expect(strip).toHaveTextContent('要你看 2 项点一下看得到全名，再点收起 · 放不下的字换成「…」，字号不变');
    const line = parseFloat(getComputedStyle(strip).lineHeight);
    expect(strip.querySelector('dl')!.clientHeight).toBeGreaterThan(line * 1.5);
    expect(strip.scrollWidth).toBe(strip.clientWidth);
  },
};

/** Of a picture read through the tunnel the first time. */
const tunnel = { fails: '' };
const unread = () => {
  throw new Error('nothing is downloaded here');
};

export const Hosted: Story = {
  name: '托管页面的手机上：图经隧道读，没读出来的能再试，别的照常',
  globals: phone,
  parameters: { url: paths.coordinatorArtifact(PAGES_ID, WRAP), world: pagesWorld('quiet') },
  beforeEach: () => {
    tunnel.fails = 'phone-after';
    artifacts.access = {
      kind: 'tunnel',
      previews: new PreviewLoader({
        fetch: async (address, init) => {
          if (tunnel.fails && String(address).includes(tunnel.fails)) throw new TypeError('the connection was lost');
          return fetch(address, init);
        },
        createObjectURL: (blob) => URL.createObjectURL(blob),
        revokeObjectURL: (address) => URL.revokeObjectURL(address),
        rasterize: () => Promise.reject(new Error('no SVG here')),
      }),
      downloads: { start: unread, abortAll: () => {} },
      sandbox: undefined,
    };
    return () => {
      artifacts.access = { kind: 'url' };
    };
  },
  play: async () => {
    const page = await viewer(WRAP);
    const picture = (id: string) => item(page, id).querySelector<HTMLImageElement>('.now img');
    await waitFor(() => expect(picture('C1')!.naturalWidth).toBeGreaterThan(0), LONG);
    expect(picture('C1')!.src).toMatch(/^blob:/);

    await userEvent.click(within(item(page, 'C2')).getByRole('button', { name: /看对比/ }));
    const lost = await within(item(page, 'C2')).findByRole('button', { name: '再试一次' }, LONG);
    expect(item(page, 'C2')).toHaveTextContent('这张图没读出来');
    tunnel.fails = '';
    await userEvent.click(lost);
    await waitFor(() => expect(picture('C2')!.naturalWidth).toBeGreaterThan(0), LONG);
    expect(within(item(page, 'C2')).queryByRole('button', { name: '再试一次' })).toBeNull();

    await userEvent.click(within(item(page, 'C1')).getByRole('button', { name: /^看大图.*，现在$/ }));
    const large = await body.findByRole('dialog', { name: /只占一行/ }, LONG);
    await waitFor(() => expect(large.querySelector('img')!.src).toMatch(/^blob:/), LONG);
  },
};
