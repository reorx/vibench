import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { demoBtwAnswer } from '@/storybook/coordinator/btw-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { ANSWER, BTW_ID, btwWorld, QUESTION } from '@/storybook/scenes/coordinator-btw.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 顺便问（kb/plans/2026-12-30-btw/index.md）：`/btw` 或「顺便问」按钮，等回答的那几行，答完的卡片，没答成再问，接着问。

const meta = {
  title: 'Coordinator/顺便问',
  id: 'coordinator-btw',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(BTW_ID), world: btwWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const click = async (name: string | RegExp) => userEvent.click(await body().findByRole('button', { name }));
const input = () => body().findByRole('textbox', { name: /对 Coordinator 说/ });
const asking = () => body().findByRole('dialog', { name: '顺便问' });
const closed = () => waitFor(() => expect(body().queryByRole('dialog', { name: '顺便问' })).toBeNull());
const question = () => body().findByRole('textbox', { name: '要问的问题' });
const lines = () => within(body().getByRole('group', { name: '顺便问的，还在等回答' })).getAllByRole('button');
const waits = () => body().queryByRole('group', { name: '顺便问的，还在等回答' });
const card = () => body().findByRole('region', { name: '顺便问' });
const sends = () => server.coordinatorWrites.filter(({ call }) => call === 'send');
const answer = (name: string, reply = ANSWER) =>
  playCoordinator(server, BTW_ID, (demo) => demoBtwAnswer(demo, name, reply));
const fits = () => {
  for (const element of document.querySelectorAll('.crd:not(.sb), .crd .scroll, .crd .center, .btw, .rc-pop'))
    expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
};
const phone = (theme = 'light') => ({ viewport: { value: 'phone', isRotated: false }, theme });
const fromMenu = async () => {
  await click('命令');
  await userEvent.click(await body().findByRole('menuitem', { name: /顺便问/ }));
};

export const Work: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 打 /btw 或点「顺便问」，5 秒后有回答，再接着问',
  parameters: { world: btwWorld(undefined, { btwAnswersIn: 5000 }) },
};

export const Typed: Story = {
  name: '打 /btw：Coordinator 照做，不排队；答完成一张卡片，能收起',
  play: async () => {
    const field = await input();
    await userEvent.type(field, '/B');
    expect(await body().findByRole('option', { name: /\/btw/ })).toHaveTextContent('顺便问一句，不打断 Coordinator');
    await userEvent.keyboard('{Enter}');
    expect(field).toHaveValue('/btw ');
    // Nothing asked: it says what is missing, and the words stay.
    await userEvent.keyboard('{Enter}');
    await body().findByText('请在 /btw 后写上要问的问题。');
    expect(sends()).toEqual([]);
    await userEvent.type(field, `${QUESTION}{Enter}`);
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toHaveTextContent(`顺便问：${QUESTION}`);
    await waitFor(() => expect(lines()[0]).toHaveTextContent(/正在回答 \d+ 秒/));
    expect(sends()).toEqual([{ call: 'send', id: BTW_ID, text: `/btw ${QUESTION}` }]);
    expect(field).toHaveValue('');
    // The Router is where it was: nothing waits for it, and the question is not in the Thread yet.
    body().getByText('处理中', { selector: '.th-live span' });
    expect(body().queryByRole('region', { name: '排着' })).toBeNull();
    expect(body().queryByRole('region', { name: '顺便问' })).toBeNull();
    answer('btw');
    const said = await card();
    expect(waits()).toBeNull();
    expect(said).toHaveTextContent(/\d\d:\d\d 问，\d\d:\d\d 答完/);
    expect(said).toHaveTextContent(QUESTION);
    expect(said).toHaveTextContent('旧版界面叫 Signal Box');
    expect(said).toHaveTextContent('opus-5-6 · high');
    expect(said).not.toHaveTextContent('/btw');
    fits();
    await userEvent.click(within(said).getByRole('button', { expanded: true }));
    const folded = await card();
    expect(folded).toHaveTextContent(`顺便问：${QUESTION}`);
    expect(folded).not.toHaveTextContent('Signal Box');
    await userEvent.click(within(folded).getByRole('button', { expanded: false }));
    expect(await card()).toHaveTextContent('Signal Box');
  },
};

export const Panel: Story = {
  name: '点「顺便问」：默认是 Worker 的模型，换的只用于这一次；主输入框里写了一半的话不动',
  play: async () => {
    await userEvent.type(await input(), '写了一半');
    await click('顺便问');
    const window = await asking();
    await waitFor(async () => expect(await question()).toHaveFocus());
    expect(window).toHaveTextContent('Worker 的默认模型');
    await waitFor(() =>
      expect(within(window).getByRole('button', { name: /回答用的模型/ })).toHaveTextContent('Opus 5.6'),
    );
    expect(within(window).getByRole('button', { name: '提问' })).toBeDisabled();
    // Closed and opened again, the words are still there.
    await userEvent.type(await question(), '端口是多少');
    await userEvent.click(within(window).getByRole('button', { name: '关闭' }));
    await closed();
    await click('顺便问');
    expect(await question()).toHaveValue('端口是多少');
    await click(/回答用的模型/);
    const models = await body().findByRole('dialog', { name: '选 回答用的模型' });
    expect(within(models).queryByText('跟随配置文件')).toBeNull();
    await userEvent.click(await within(models).findByRole('radio', { name: /sonnet/i }));
    await waitFor(async () => expect(await asking()).toHaveTextContent('只用于这个问题'));
    if (body().queryByRole('dialog', { name: '选 回答用的模型' })) await click(/回答用的模型/);
    await userEvent.type(await question(), '{Enter}');
    await closed();
    expect(sends()).toEqual([
      expect.objectContaining({ text: '/btw 端口是多少', model: expect.objectContaining({ agent: 'claude', model: 'claude-sonnet-5-6', effort: 'medium' }) }),
    ]);
    expect(await input()).toHaveValue('写了一半');
    await waitFor(() => expect(lines()).toHaveLength(1));
    await click('顺便问');
    expect(await asking()).toHaveTextContent('Worker 的默认模型');
    expect(await question()).toHaveValue('');
  },
};

export const Refused: Story = {
  name: '没发出去：界面留着，写明原因，问题和选的模型都在',
  parameters: {
    world: btwWorld(undefined, {
      answers: { sendCoordinatorMessage: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    }),
  },
  play: async () => {
    await click('顺便问');
    await userEvent.type(await question(), '端口是多少{Enter}');
    expect(await within(await asking()).findByRole('alert')).toHaveTextContent('没发出去，原稿还在');
    expect(await question()).toHaveValue('端口是多少');
  },
};

export const Several: Story = {
  name: '连着问四个：同时回答，超过 3 行收起；谁先答完谁先出卡片；点一行打开那个 Worker',
  play: async () => {
    const field = await input();
    for (const each of ['第一个', '第二个', '第三个', '第四个']) await userEvent.type(field, `/btw ${each}{Enter}`);
    await click('还有 1 个');
    // One still on its way to the host is no button yet.
    await waitFor(() =>
      expect(lines().map((line) => line.textContent)).toEqual([
        expect.stringContaining('第一个'),
        expect.stringContaining('第二个'),
        expect.stringContaining('第三个'),
        expect.stringContaining('第四个'),
        '收起',
      ]),
    );
    answer('btw-2', '第二个先答完');
    expect(await card()).toHaveTextContent('第二个先答完');
    expect(lines()).toHaveLength(4);
    await userEvent.click(lines()[1]!);
    await body().findByRole('button', { name: 'btw-3 的信息' });
    const session = within(await body().findByRole('complementary', { name: 'Workers' }));
    await session.findByText(/在这里接着问/);
    expect(session.queryByRole('button', { name: '接管' })).toBeNull();
    // Interrupted there, the card says there is no answer.
    await userEvent.click(await session.findByRole('button', { name: '打断' }));
    await body().findByText('没有答成：你打断了它');
  },
};

export const NoAnswer: Story = {
  name: '没答成：写明原因，「再问一次」带着原来的问题打开界面',
  parameters: { world: btwWorld('start_failed') },
  play: async () => {
    const said = await card();
    expect(said).toHaveTextContent('没有答成：Worker 没能启动：Claude Code 没有登录');
    expect(within(said).queryByRole('button', { name: '接着问' })).toBeNull();
    await userEvent.click(within(said).getByRole('button', { name: '再问一次' }));
    await asking();
    expect(await question()).toHaveValue(QUESTION);
    await waitFor(async () => expect(((await question()) as HTMLTextAreaElement).selectionStart).toBe(QUESTION.length));
  },
};

export const FollowUp: Story = {
  name: '接着问：归档了也直接打字，不用确认，又成一张卡片',
  parameters: { world: btwWorld('archived') },
  play: async () => {
    await userEvent.click(within(await card()).getByRole('button', { name: '接着问' }));
    const field = await body().findByRole('textbox', { name: '对 btw 说' });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('placeholder', '接着问 btw，它记得前面的问答');
    await userEvent.type(field, '是哪天改的？{Enter}');
    await waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toHaveTextContent('是哪天改的？');
    expect(body().queryByRole('button', { name: '重新启用它并发送' })).toBeNull();
    answer('btw', '12 月 13 日。');
    await waitFor(() => expect(body().getAllByRole('region', { name: '顺便问' })).toHaveLength(2));
    const cards = body().getAllByRole('region', { name: '顺便问' });
    expect(cards[1]).toHaveTextContent('是哪天改的？');
    expect(cards[1]).toHaveTextContent('12 月 13 日。');
  },
};

export const Room: Story = {
  name: '四个按钮放得下就并排，放不下收成「命令」；变窄、变宽都跟着变',
  play: async () => {
    await input();
    const dock = document.querySelector<HTMLElement>('.dock-in')!;
    const under = document.querySelector<HTMLElement>('.under')!;
    const menu = under.querySelector<HTMLElement>('.cmd-btn')!;
    const column = document.querySelector<HTMLElement>('.col.center')!;
    const shown = () => [...under.querySelectorAll<HTMLElement>('.rc-btn')].filter((each) => each.offsetParent);
    const seen = new Set<boolean>();
    for (const width of [800, 700, 680, 660, 640, 600, 720, 500, 900]) {
      column.style.width = `${width}px`;
      await waitFor(() => expect(column.offsetWidth).toBe(width));
      const folded = menu.offsetParent !== null;
      expect(shown()).toHaveLength(folded ? 1 : 4);
      expect(under.scrollWidth).toBeLessThanOrEqual(under.clientWidth);
      // One line: nothing wrapped under the rest.
      expect(under.offsetHeight).toBeLessThanOrEqual(34);
      seen.add(folded);
      expect(dock.scrollWidth).toBeLessThanOrEqual(dock.clientWidth);
    }
    expect(seen.size).toBe(2);
  },
};

export const Answered: Story = { tags: ['!test'], name: '答完了', parameters: { world: btwWorld('answered') } };

export const Dark: Story = {
  name: '深色：卡片、等待的一行和界面',
  parameters: { world: btwWorld('answered') },
  globals: { ...meta.globals, theme: 'dark' },
  play: async () => {
    await card();
    await userEvent.type(await input(), '/btw T19 的验证跑到哪一步了？{Enter}');
    await waitFor(() => expect(lines()).toHaveLength(1));
    await click('顺便问');
    await asking();
  },
};

export const Phone: Story = {
  name: '手机：从「命令」打开，提问，等，看卡片，接着问',
  globals: phone(),
  play: async () => {
    await input();
    await fromMenu();
    await asking();
    expect(await question()).not.toHaveFocus();
    fits();
    await storyRouter.current!.navigate(-1);
    await closed();
    await fromMenu();
    await userEvent.type(await question(), QUESTION);
    await click('提问');
    await closed();
    await waitFor(() => expect(lines()).toHaveLength(1));
    fits();
    answer('btw');
    const said = await card();
    expect(within(said).getByText(/\d\d:\d\d 答完/)).toBeVisible();
    fits();
    await userEvent.click(within(said).getByRole('button', { name: '接着问' }));
    await body().findByRole('textbox', { name: '对 btw 说' });
  },
};
