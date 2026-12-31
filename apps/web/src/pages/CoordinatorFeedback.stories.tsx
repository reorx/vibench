import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { looked } from '@/storybook/fake-server/question-feedback.ts';
import { openWaits } from '@/storybook/sidebar-parts.ts';
import { server } from '@/storybook/runtime.ts';
import {
  ALWAYS,
  answeredFeedbackWorld,
  FEEDBACK_ID,
  feedbackWorld,
  SAYS,
} from '@/storybook/scenes/coordinator-feedback.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 标注这道题（kb/docs/coordinator/ui/02-work.md「标注这道题」）：答题卡、核对页、题目详情和 Thread 里的卡片，走应用的
// 数据层，连假 Server。

const meta = {
  title: 'Coordinator/标注这道题',
  id: 'coordinator-feedback',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(FEEDBACK_ID), world: feedbackWorld(), rails: ['components'] },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  beforeEach: openWaits,
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const look = { tags: ['!test'] };
const phone = { viewport: { value: 'phone', isRotated: false } };
const onPhone = { url: `${paths.coordinator(FEEDBACK_ID)}?question=5`, world: feedbackWorld() };

const canvasOf = (element: HTMLElement) => within(element.ownerDocument.body);
const panelOf = (element: HTMLElement) => canvasOf(element).findByRole('region', { name: '回答问题' }, LONG);
const strip = (root: HTMLElement, n: number) => within(root).findByRole('group', { name: `标注 Q${n}` }, LONG);
const press = async (root: HTMLElement, name: string | RegExp) =>
  userEvent.click(await within(root).findByRole('button', { name }, LONG));
const looking = () => coordinatorOf(server, FEEDBACK_ID).demo.work.questions.some((q) => q.deputy?.state === 'looking');
/** The page says it looks as soon as it is asked to: the server has to have taken that before anything comes of it. */
const looks = async (results = SAYS) => {
  await waitFor(() => expect(looking()).toBe(true), LONG);
  playCoordinator(server, FEEDBACK_ID, looked(results));
};
const writes = (call: string) => server.coordinatorWrites.filter((write) => write.call === call);
/** The card's button in the Thread, which opens the panel. */
const openPanel = async (element: HTMLElement) => {
  await press(await canvasOf(element).findByRole('main', { name: 'Thread' }, LONG), '去回答');
  return panelOf(element);
};
const option = (panel: HTMLElement, name: RegExp) => press(panel, name);

export const Plain: Story = {
  ...look,
  name: '样子：平时只有一行',
  play: async ({ canvasElement }) => void (await openPanel(canvasElement)),
};

export const Look: Story = {
  ...look,
  name: '样子：展开写偏好',
  play: async ({ canvasElement }) => press(await openPanel(canvasElement), '写偏好'),
};

export const LongLook: Story = {
  ...look,
  name: '样子：题很长时展开',
  parameters: { world: feedbackWorld({ long: true }) },
  play: Look.play,
};

export const PhoneLook: Story = {
  ...look,
  name: '样子：手机',
  parameters: onPhone,
  globals: phone,
  play: async ({ canvasElement }) => press(await panelOf(canvasElement), '写偏好'),
};

export const PhoneLong: Story = {
  ...look,
  name: '样子：手机，题很长',
  parameters: { ...onPhone, world: feedbackWorld({ long: true }) },
  globals: phone,
  play: PhoneLook.play,
};

export const Heights: Story = {
  name: '展开时题目区至少 120px，标题、Tab、标注行和底部按钮不变',
  parameters: { world: feedbackWorld({ long: true }) },
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    const height = (selector: string) => panel.querySelector(selector)!.getBoundingClientRect().height;
    const fixed = () => ['.qp-head', '.qp-tabs', '.lb-row', '.qp-foot'].map(height);
    const page = panel.querySelector<HTMLElement>('.qp-page[data-shown]')!;
    const column = panel.closest<HTMLElement>('.col')!;
    const before = fixed();
    for (const what of ['写偏好', '帮 deputy 学会替你决定']) {
      await press(panel, what);
      // The room is measured: the window gets lower and higher after that.
      for (const room of ['', '520px', '900px', '']) {
        column.style.height = room;
        await waitFor(() => expect(height('.qp-pages')).toBeGreaterThanOrEqual(120));
        expect(fixed()).toEqual(before);
        expect(page.scrollHeight).toBeGreaterThan(page.clientHeight);
        const foot = panel.querySelector('.qp-foot')!.getBoundingClientRect();
        expect(foot.bottom).toBeLessThanOrEqual(panel.getBoundingClientRect().bottom + 1);
      }
    }
  },
};

export const Reason: Story = {
  name: '没照建议选：左边换成问为什么，写的和答案一起交',
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    await option(panel, /两个模型都只跑 1 组/);
    await press(panel, 'Q5');
    const line = await strip(panel, 5);
    await press(line, '没选建议的 A，为什么？');
    await press(line, '建议不合适');
    await userEvent.type(within(line).getByRole('textbox', { name: '原因' }), '先省着用');
    await press(line, '记下');
    expect(await within(line).findByRole('button', { name: '原因：建议不合适，先省着用' })).toBeVisible();
    await press(line, '不该问我');
    // Nothing of it is on its way before the answer is.
    expect(writes('feedback')).toEqual([]);
    await press(panel, 'Q6');
    await press(await strip(panel, 6), '不该问我');
    await press(panel, '核对');
    expect(await within(panel).findByText('标注：不该问我 · 原因：建议不合适，先省着用')).toBeVisible();
    await press(panel, '提交');
    await waitFor(() => expect(writes('answer')).toHaveLength(1), LONG);
    // Q6 was left without an answer, which could not carry it.
    expect(writes('feedback')).toMatchObject([{ seq: 6, feedback: { needless: true } }]);
    expect(writes('answer')[0]!.answers).toEqual([
      { n: 5, option: '两个模型都只跑 1 组', needless: true, differs: 'advice', why: '先省着用' },
    ]);
    const thread = canvasOf(canvasElement).getByRole('main', { name: 'Thread' });
    for (const words of ['标注：不该问我 · 原因：建议不合适，先省着用', '标注：不该问我'])
      await waitFor(() => expect(within(thread).getByText(words)).toBeVisible(), LONG);
  },
};

export const Preference: Story = {
  name: '写偏好：记下就生效，可以撤销；被改过的不能撤销',
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    const line = await strip(panel, 5);
    await press(line, '写偏好');
    const field = within(line).getByRole('textbox', { name: '偏好' });
    // The letters are words here, not the options above.
    await userEvent.type(field, 'abc 选最省额度的');
    expect(panel.querySelectorAll('.qp-opt.chosen')).toHaveLength(0);
    await press(line, 'vibench');
    expect(within(line).getByText('记进偏好，deputy 判断 vibench 的题时会看')).toBeVisible();
    await press(line, '记下');
    await press(line, '偏好 1 条');
    expect(server.autopilotWrites).toEqual([
      { passage: { text: 'abc 选最省额度的', projectOnly: true, coordinatorId: FEEDBACK_ID, question: 5 } },
    ]);
    expect(await within(line).findByText('只用于 vibench · 已经生效')).toBeVisible();
    await press(line, '撤销');
    expect(await within(line).findByRole('button', { name: '写偏好' })).toBeVisible();
    await userEvent.type(within(line).getByRole('textbox', { name: '偏好' }), '第二条');
    await press(line, '记下');
    await press(line, '偏好 1 条');
    server.world.autopilot = { ...server.world.autopilot, preferences: '都改掉了' };
    await press(line, '撤销');
    expect(await within(line).findByRole('alert')).toHaveTextContent('已经改过，去偏好里改');
    expect(within(line).getByRole('link', { name: '打开判断偏好' })).toHaveAttribute('href', '/autopilot');
  },
};

export const Trial: Story = {
  name: 'deputy 试答：等它、三行结果、「不对」马上能写原因',
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    const line = await strip(panel, 5);
    await press(line, 'deputy 试答');
    expect(await within(line).findByText('deputy 在看这道题。你可以先答，它不会替你定。')).toBeVisible();
    await looks();
    expect(await within(line).findByText('会选 A，没把握（58%）', {}, LONG)).toBeVisible();
    expect(within(line).getByText('「少问我」时会留给你，「开发不问」起替你选 A')).toBeVisible();
    // All three were looked at in one go; only the one the user looks at is shown.
    expect(writes('look')).toHaveLength(1);
    expect(writes('shown').map(({ seq }) => seq)).toEqual([5]);
    await press(line, '不对');
    await userEvent.type(await within(line).findByRole('textbox', { name: '原因' }, LONG), '额度快用完了');
    await press(line, '记下');
    expect(await within(line).findByRole('button', { name: '改' })).toBeVisible();
    expect(within(line).getByRole('button', { name: '原因：额度快用完了' })).toBeVisible();
    expect(writes('feedback')).toMatchObject([{ seq: 5, feedback: { deputy: 'wrong' } }]);
    await option(panel, /两个模型都只跑 1 组/);
    await press(panel, 'Q5');
    const again = await strip(panel, 5);
    await press(again, 'deputy 试答');
    // Having chosen another option, the kinder word is that its choice would do too.
    expect(await within(again).findByRole('button', { name: '也可以' })).toBeVisible();
  },
};

export const TrialFailed: Story = {
  name: 'deputy 没看成：可以再试',
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    const line = await strip(panel, 5);
    await press(line, 'deputy 试答');
    await within(line).findByText(/deputy 在看这道题/);
    await looks({});
    await press(line, '再试');
    await waitFor(() => expect(writes('look')).toHaveLength(2));
    expect(await within(line).findByText(/deputy 在看这道题/)).toBeVisible();
  },
};

export const NoModel: Story = {
  name: '没有能用的模型：按钮是灰的，点开写着原因',
  parameters: {
    world: feedbackWorld({}, { autopilot: { deputy: { ready: false, reason: '没有能运行 deputy 的模型' } } }),
  },
  play: async ({ canvasElement }) => {
    const line = await strip(await openPanel(canvasElement), 5);
    await waitFor(() => expect(within(line).getByRole('button', { name: 'deputy 试答' })).toHaveClass('off'), LONG);
    await press(line, 'deputy 试答');
    expect(await within(line).findByText('现在不能试答：没有能运行 deputy 的模型。')).toBeVisible();
    expect(writes('look')).toEqual([]);
  },
};

export const Always: Story = {
  name: '每道题都试答：提交前不提示，提交后 Thread 里多一行',
  parameters: { world: feedbackWorld({ change: ({ n }) => ({ deputy: ALWAYS[n]! }) }) },
  play: async ({ canvasElement }) => {
    const panel = await openPanel(canvasElement);
    await option(panel, /两个模型都只跑 1 组/);
    await option(panel, /最近一周你答过的题/);
    // Nothing on the page says that it has an answer.
    expect(canvasOf(canvasElement).queryByText(/会选|替你选/)).toBeNull();
    await press(panel, '核对');
    await press(panel, '提交');
    const thread = canvasOf(canvasElement).getByRole('main', { name: 'Thread' });
    await press(thread, 'deputy 试答：会选 A，没把握（58%）');
    expect(await within(thread).findByText('建议的 A：Opus 跑 4 组，neon 跑 1 组')).toBeVisible();
    // The same as the user says so and asks nothing.
    const same = within(thread).getByRole('button', { name: 'deputy 试答：也会选 A，把握 93%' });
    expect(within(same.parentElement!).queryByRole('button', { name: '不对' })).toBeNull();
    await press(thread, '不对');
    expect(await within(thread).findByText('哪里不对？', {}, LONG)).toBeVisible();
    await userEvent.type(within(thread).getByRole('textbox', { name: '原因' }), '先省着用');
    await press(thread, '记下');
    expect(await within(thread).findByText('标注：原因：先省着用', {}, LONG)).toBeVisible();
  },
};

export const Thread: Story = {
  ...look,
  name: '样子：答完以后的 Thread',
  parameters: { world: answeredFeedbackWorld() },
};

export const PhoneThread: Story = {
  ...Thread,
  ...look,
  name: '样子：手机上答完以后的 Thread',
  globals: phone,
};

export const Later: Story = {
  name: '旧题补标：打开题目详情，和答题时同一行',
  parameters: { world: answeredFeedbackWorld() },
  play: async ({ canvasElement }) => {
    const thread = await canvasOf(canvasElement).findByRole('main', { name: 'Thread' }, LONG);
    await press(thread, /复核时两个模型各跑几组题/);
    const dialog = await canvasOf(canvasElement).findByRole('dialog', {}, LONG);
    const line = await strip(dialog, 5);
    await press(line, '不该问我');
    await waitFor(() => expect(writes('feedback')).toMatchObject([{ seq: 5, feedback: { needless: true } }]));
    await press(line, '没选建议的 A，为什么？');
    await userEvent.type(within(line).getByRole('textbox', { name: '原因' }), '额度不够');
    // Escape puts away what is open, not the whole detail.
    await userEvent.keyboard('{Escape}');
    expect(within(line).queryByRole('textbox')).toBeNull();
    await press(line, '没选建议的 A，为什么？');
    expect(within(line).getByRole('textbox', { name: '原因' })).toHaveValue('额度不够');
    await press(line, '记下');
    await waitFor(() => expect(writes('feedback')[1]).toMatchObject({ feedback: { why: '额度不够' } }));
    expect(await within(line).findByRole('button', { name: '原因：额度不够' })).toBeVisible();
  },
};
