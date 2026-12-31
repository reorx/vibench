import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { QUESTIONS_CANCELLED_REASON } from '@vibench/prompts';
import { paths } from '@/app/paths.ts';
import { threadEntries } from '@/lib/coordinator-thread-cache.ts';
import { coordinatorOf, playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { panelClock, server, sync } from '@/storybook/runtime.ts';
import { openWaits, sidebarParts } from '@/storybook/sidebar-parts.ts';
import {
  ASKING_ID,
  answeredWorld,
  askingWorld,
  FIRST_QUESTION,
  GROUPED_ID,
  groupedCoordinator,
  groupedWorld,
  lookBackWorld,
  looseWorld,
  DESIGNER,
  PLAN_NOTE,
  PLAN_REPLY,
  PLAN_TASK,
  PLANNER,
  PROPOSED,
  PROPOSING_ID,
  proposingWorld,
  releaseProposed,
  SUMMARY,
} from '@/storybook/scenes/coordinator-questions.ts';
import {
  ASKED,
  DEPUTY_ID,
  deputyWorld,
  EXPORTER,
  judged,
  LEAST_SURE,
  LEFT_WHY,
  overnight,
  RETRY,
  turnedOff,
  undecided,
} from '@/storybook/scenes/coordinator-deputy.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import type { WorkDemo } from '@/storybook/coordinator/work-demo.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 成组提问的桌面路径（kb/docs/coordinator/ui/01-home.md、02-work.md「答题卡」「底部」），走应用的路由和
// 数据层，连假 Server：首页直达答题面板，逐题选、写、跳过再一次提交，换组留草稿，取消、失败、丢回执，
// End，Worker 的会话，和已经答完的历史题。

const meta = {
  title: 'Coordinator/提问和回答',
  id: 'coordinator-questions',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(GROUPED_ID), world: groupedWorld(), rails: ['components'] },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const PLAN_GROUP = `${PLANNER} 问了 3 个问题：下载做在哪一层？`;
const OWN_GROUP = 'Coordinator 问了 2 个问题：功能叫什么名字？';

async function workPage(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const workers = canvas.getByRole('complementary', { name: 'Workers' });
  return {
    canvas,
    thread,
    workers,
    card: (range: string, root = thread) => within(root).findByRole('region', { name: `问题组 ${range}` }, LONG),
    panel: (root = thread) => within(root).findByRole('region', { name: '回答问题' }, LONG),
    panels: () => canvas.queryAllByRole('region', { name: '回答问题' }),
    bar: () => within(thread).findByRole('group', { name: '等你回答' }, LONG),
    row: async (name: string) => within(await within(thread).findByRole('group', { name: '等你回答' }, LONG)).getByText(
      (_, element) => element?.classList.contains('ask-t') === true && element.textContent === name,
    ),
  };
}

type Panel = HTMLElement;

/** The current Question on the panel. */
const visibleQuestion = (panel: Panel, n: number) => within(panel).findByRole('region', { name: `Question Q${n}` }, LONG);
const option = (question: HTMLElement, name: RegExp) =>
  within(within(question).getByRole('group', { name: '选项' })).getByRole('button', { name });
const words = (question: HTMLElement) => within(question).getByRole('textbox', { name: '自己写回答' });
const tab = (panel: Panel, n: number) => within(panel).getByRole('button', { name: 'Q' + n });
const review = (panel: Panel) => userEvent.click(within(panel).getByRole('button', { name: '核对' }));
const write = (panel: Panel) => userEvent.click(within(panel).getByRole('button', { name: '写一段话' }));
const submit = (panel: Panel) => within(panel).getByRole('button', { name: /^(提交|正在提交)$/ });
const answerWrites = () => server.coordinatorWrites.filter((write) => write.call === 'answer');

const change = (id: string, questions: (each: WorkDemo['work']['questions'][number]) => object, quiet = false) =>
  playCoordinator(
    server,
    id,
    (demo) => ({
      ...demo,
      work: { ...demo.work, questions: demo.work.questions.map((each) => ({ ...each, ...questions(each) })) },
    }),
    { quiet },
  );
const cancel = (numbers: number[], quiet = false) =>
  change(
    GROUPED_ID,
    (each) => (numbers.includes(each.n) ? { status: 'cancelled', cancelledBy: 'router', cancelReason: '不用定了' } : {}),
    quiet,
  );

export const FromHome: Story = {
  name: '从「待处理」直达答题面板：每组一行，看提问时引的回复不进 Thread',
  beforeEach: openWaits,
  parameters: { url: paths.deck() },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    const row = await side.wait('下载做在哪一层');
    await expect(side.asks()).toHaveLength(2);
    await expect(row).not.toHaveTextContent('决定 T1 拆成几步。');
    await userEvent.click(row);
    const page = await workPage(canvasElement);
    await expect(storyRouter.current!.state.location.search).toBe('?question=1');
    const panel = await page.panel();
    await expect(panel).toHaveTextContent(`来自 ${PLANNER}`);
    await expect(panel).toHaveTextContent('3 个问题');
    const first = await visibleQuestion(panel, 1);
    await expect(first).toHaveTextContent('下载做在哪一层？');
    await expect(option(first, /后台和 Agent 都做/)).toHaveTextContent('建议');

    await userEvent.click(within(panel).getByRole('button', { name: '最大化' }));
    await expect(panel.querySelector('header')).toHaveTextContent('Q1');
    await expect(panel.querySelector('header')).not.toHaveTextContent(PLANNER);
    await expect(within(panel).getByRole('button', { name: '查看完整消息' })).toBeVisible();
    await expect(await within(panel).findByText(PLAN_REPLY, undefined, LONG)).toBeVisible();
    await userEvent.click(await within(panel).findByRole('radio', { name: 'Coordinator 的说明' }, LONG));
    await expect(within(panel).getByText(SUMMARY)).toBeVisible();
    await expect(within(panel).queryByRole('button', { name: /收起消息|展开消息/ })).toBeNull();
    await expect(within(panel).getByRole('region', { name: '完整消息' })).toBeVisible();
    await userEvent.click(within(panel).getByRole('button', { name: '退出最大化' }));
    await expect(within(page.thread).getByText(SUMMARY)).toBeVisible();
    await expect(within(page.workers).queryByRole('region', { name: '回答问题' })).toBeNull();
  },
};

export const SingleQuestion: Story = {
  tags: ['!test'],
  name: '单题：来源在题签上方',
  parameters: { url: paths.coordinator(ASKING_ID) + '?question=1', world: askingWorld() },
};

function downloadWorld() {
  const reply = [
    '**建议先做后台下载，安装包保留 7 天。**',
    '后台已经能列出每次构建的产物。用户选中一个版本，就能从详情页拿到下载链接。Agent 还需要一个按版本查询的命令。',
    '### 两种入口的区别',
    [
      '| 入口 | 适合的场景 | 还需要做的事 |',
      '| --- | --- | --- |',
      '| 后台 | 临时取一次安装包 | 在详情页放下载按钮 |',
      '| Agent | 脚本安装或批量更新 | 支持指定版本、校验和与失败重试 |',
    ].join('\n'),
    '### 下载中断后怎么办',
    '桌面端安装包约 200 MB。网络中断后，如果服务器支持断点续传，客户端只需要重新下载缺失的部分。',
    '### 文件要保留多久',
    '团队通常只用最近几天的测试版。建议保留一周，并在详情页写明到期时间。正式版仍然长期保存。',
    '请确认入口、续传和保留期限。确定后我会把实现和验证步骤写进 T1。',
  ].join('\n\n');
  const record = groupedCoordinator(reply);
  const { work } = record.demo;
  record.demo.work = {
    ...work,
    questions: work.questions.map((q) => q.n !== 1 ? q : {
      ...q,
      options: [
        { name: '后台和 Agent 都做', description: '支持手动下载和自动更新，需要新增命令和版本校验。' },
        { name: '只做后台', description: '从构建详情页直接下载，先满足测试人员的需要。' },
        { name: '只做 Agent', description: '优先支持脚本安装，手动下载仍需使用命令行。' },
      ],
      recommend: '只做后台',
    }),
  };
  return coordinatorWorld({ coordinators: [record] });
}

export const LongSource: Story = {
  tags: ['!test'],
  name: '三题：长原话和不同高度的选项',
  parameters: { url: paths.coordinator(GROUPED_ID) + '?question=1', world: downloadWorld() },
};

export const FollowRouter: Story = {
  ...LongSource,
  tags: [],
  name: '三题：最大化时上方原话可滚动，切换到 Router 说明后可以定位到 Thread',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const panel = await page.panel();
    await userEvent.click(within(panel).getByRole('button', { name: '最大化' }));
    await within(panel).findByText(/团队通常只用最近几天/, undefined, LONG);
    const source = panel.querySelector<HTMLElement>('.qp-src')!;
    await expect(source.scrollHeight).toBeGreaterThan(source.clientHeight);
    await expect(getComputedStyle(panel.querySelector('.qp-msg')!).borderTopWidth).toBe('0px');
    await userEvent.click(within(panel).getByRole('radio', { name: 'Coordinator 的说明' }));
    await userEvent.click(within(panel).getByRole('button', { name: '查看完整消息' }));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(within(page.thread).getByText(SUMMARY).closest('.th-entry')).toHaveFocus();
  },
};

export const Answering: Story = {
  name: '逐题选、写、跳过，一次提交：一个气泡，组卡写每题的结果，另一组还在条上',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const bar = await page.bar();
    await expect(within(bar).getAllByRole('button')).toHaveLength(2);
    // The card where it was asked cannot be answered.
    const card = await page.card('Q1–Q3');
    await expect(card).toHaveTextContent(`Coordinator 问了 3 个问题· 来自 ${PLANNER}`);
    await expect(within(card).queryByRole('textbox')).toBeNull();
    await expect(within(card).getByRole('button', { name: '去回答' })).toBeVisible();

    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await expect(within(panel).getByRole('button', { name: '核对' })).toHaveAttribute('aria-description', '已答 0 / 3');
    await expect(within(panel).queryByRole('button', { name: '提交' })).toBeNull();
    // Picking selects: nothing is sent, the Question folds and the next one unfolds.
    await userEvent.click(option(await visibleQuestion(panel, 1), /后台和 Agent 都做/));
    await expect(tab(panel, 1)).toHaveAttribute('aria-description', '后台和 Agent 都做');
    const second = await visibleQuestion(panel, 2);
    await expect(second).toHaveFocus();
    await expect(within(panel).getAllByRole('region', { name: /^Question Q/ })).toHaveLength(1);
    await expect(within(panel).getByRole('button', { name: '核对' })).toHaveAttribute('aria-description', '已答 1 / 3');
    await expect(answerWrites()).toEqual([]);

    const typed = '  先不做\n\n上线后再看  ';
    await write(panel);
    await userEvent.type(words(second), '  先不做{Shift>}{Enter}{Enter}{/Shift}上线后再看  {Enter}');
    // The line is the first of the words; the leading blanks are theirs and kept in the draft.
    await expect(tab(panel, 2)).toHaveAttribute('aria-description', '  先不做');
    await userEvent.click(within(panel).getByRole('button', { name: '跳过这题' }));
    await expect(tab(panel, 3)).toHaveAttribute('aria-description', '跳过');
    await expect(panel).toHaveTextContent('已答 2 / 3');
    await expect(panel).toHaveTextContent('还有 1 题没答，提交后 Coordinator 会看到「没回答」');

    // A previous question opens again to change: here an option beside the words.
    await userEvent.click(tab(panel, 2));
    const again = await visibleQuestion(panel, 2);
    await expect(words(again)).toHaveValue(typed);
    await userEvent.click(option(again, /不要/));
    await expect(tab(panel, 2)).toHaveAttribute('aria-description', '不要　  先不做');

    await userEvent.type(within(panel).getByRole('textbox', { name: '整组补充' }), '  一起上线  ');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toEqual([
      {
        call: 'answer',
        id: GROUPED_ID,
        group: expect.any(Number),
        note: '  一起上线  ',
        answers: [
          { n: 1, option: '后台和 Agent 都做' },
          { n: 2, option: '不要', text: typed },
        ],
      },
    ]);
    await waitFor(async () => expect(within(await page.bar()).getAllByRole('button')).toHaveLength(1), LONG);
    await expect(await page.bar()).toHaveTextContent(OWN_GROUP);

    // One bubble for the whole group, a line each.
    const queued = await within(page.thread).findByRole('region', { name: '排着' }, LONG);
    const note = within(queued).getByRole('button', { name: /^回答 Q1–Q3/ });
    const bubble = note.closest('.ub-wrap')!;
    await expect(bubble.querySelectorAll('.ub-line')).toHaveLength(4);
    await expect(bubble).toHaveTextContent('一起上线');
    await expect(bubble).toHaveTextContent('Q3没回答');
    await expect(card).toHaveTextContent('你选了 A：后台和 Agent 都做');
    await expect(card).toHaveTextContent('没回答');
    await expect(within(card).queryByRole('button', { name: '去回答' })).toBeNull();
    // Answered, the card opens nothing; the bubble leads back to it.
    await userEvent.click(card);
    await expect(page.panels()).toHaveLength(0);
    await userEvent.click(note);
    await waitFor(() => expect(card).toHaveFocus(), LONG);
    await expect(page.panels()).toHaveLength(0);
  },
};

export const Switching: Story = {
  name: '两组换着答：面板一次一组；收起、换组后草稿都在；组卡和短 ID 打开指定的那题',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    let panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await write(panel);
    await userEvent.type(words(await visibleQuestion(panel, 2)), '还没想好');

    await userEvent.click(await page.row(OWN_GROUP));
    panel = await page.panel();
    await expect(page.panels()).toHaveLength(1);
    await expect(panel).toHaveTextContent('Coordinator 的问题');
    await userEvent.click(within(panel).getByRole('button', { name: '跳过这题' }));

    await userEvent.click(within(panel).getByRole('button', { name: '收起' }));
    await expect(page.panels()).toHaveLength(0);
    // The whole card opens it too.
    await userEvent.click(within(await page.card('Q1–Q3')).getByText('安装包存多久？'));
    panel = await page.panel();
    await expect(tab(panel, 1)).toHaveAttribute('aria-description', '只做后台');
    await expect(tab(panel, 2)).toHaveAttribute('aria-description', '还没想好');
    await expect(words(await visibleQuestion(panel, 2))).toHaveValue('还没想好');

    await userEvent.click(await page.row(OWN_GROUP));
    panel = await page.panel();
    await expect(tab(panel, 4)).toHaveAttribute('aria-description', '跳过');
    await expect(await visibleQuestion(panel, 5)).toBeVisible();

    // A short ID where it is written opens its group at that very Question: Q2, though it has words
    // already and Q3 is the one the group would open at by itself.
    const left = page.canvas.getByRole('complementary', { name: 'Coordinator 的 component' });
    await userEvent.click(within(left).getByRole('button', { name: '查看 Q2' }));
    panel = await page.panel();
    await expect(panel).toHaveTextContent(`来自 ${PLANNER}`);
    await expect(panel).toHaveTextContent('3 个问题');
    await expect(words(await visibleQuestion(panel, 2))).toHaveValue('还没想好');
    await expect(tab(panel, 3)).toBeVisible();
    await expect(page.panels()).toHaveLength(1);
    await expect(answerWrites()).toEqual([]);
  },
};

export const Cancelled: Story = {
  name: '答题中途 Router 取消：那题变成「已取消」不挡提交；全部取消时说明原因，随后收起',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await visibleQuestion(panel, 2);
    cancel([2]);
    await waitFor(() => expect(panel).toHaveTextContent('Q2 已取消 · 不用定了'), LONG);
    await expect(await visibleQuestion(panel, 3)).toBeVisible();
    await review(panel);
    await expect(panel).toHaveTextContent('已答 1 / 2');
    await expect(submit(panel)).toBeEnabled();
    // The bar counts those that still wait.
    await expect(await page.bar()).toHaveTextContent(`${PLANNER} 问了 2 个问题：下载做在哪一层？`);

    cancel([1, 3]);
    await waitFor(() => expect(panel).toHaveTextContent('这组问题已经取消'), LONG);
    await expect(panel).toHaveTextContent('不用定了');
    await expect(within(panel).queryByRole('button', { name: '提交' })).toBeNull();
    await expect(await page.bar()).not.toHaveTextContent(PLANNER);
    // It closes after a while: the page's clock, fired here.
    await expect(page.panels()).toHaveLength(1);
    panelClock.fire();
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toEqual([]);
  },
};

export const FirstCancelled: Story = {
  tags: ['!test'],
  beforeEach: openWaits,
  name: '第一题取消了：侧栏、输入框上方和左栏都写第一道还在等的，左栏的编号照旧是整组；剩一题时照一题写',
  parameters: { url: paths.deck() },
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    await side.wait('下载做在哪一层');
    cancel([1]);
    const row = await side.wait('要不要支持断点续传');
    await expect(side.asks().join()).not.toContain('下载做在哪一层');
    await userEvent.click(row);
    const page = await workPage(canvasElement);
    await visibleQuestion(await page.panel(), 2);
    const bar = await page.bar();
    await expect(bar).toHaveTextContent(`${PLANNER} 问了 2 个问题：要不要支持断点续传`);
    const listed = canvasElement.querySelector('[data-question-group="Q1–Q3"]');
    await expect(listed).toHaveTextContent('等你回答 · 要不要支持断点续传');
    cancel([3]);
    await waitFor(() => expect(bar).toHaveTextContent(`${PLANNER} 问：要不要支持断点续传`), LONG);
  },
};

export const CancelledBySystem: Story = {
  tags: ['!test'],
  name: '答题中途用户在 Worker 会话里说了话、程序取消了：面板用中文说为什么，不画写给 Agent 的原因',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await visibleQuestion(panel, 1);
    const bySystem = (numbers: number[]) =>
      change(GROUPED_ID, (each) =>
        numbers.includes(each.n)
          ? { status: 'cancelled', cancelledBy: 'system', cancelReason: QUESTIONS_CANCELLED_REASON }
          : {},
      );
    const why = `你直接对 ${PLANNER} 说了话，程序取消了这个问题`;
    bySystem([2]);
    await waitFor(() => expect(panel).toHaveTextContent(`Q2 已取消 · ${why}`), LONG);
    bySystem([1, 3]);
    await waitFor(() => expect(panel).toHaveTextContent('这组问题已经取消'), LONG);
    await expect(panel).toHaveTextContent(why);
    await expect(panel).not.toHaveTextContent(QUESTIONS_CANCELLED_REASON);
  },
};

export const Refused: Story = {
  name: '提交失败：面板留着、写明原因，能再试；推送丢了而整组已取消时照实说',
  parameters: {
    world: {
      ...groupedWorld(),
      answers: { answerCoordinatorQuestionGroup: { fail: { status: 500, code: 'internal_error', message: '服务器出错' } } },
    },
  },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    let panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await review(panel);
    await userEvent.click(submit(panel));
    await expect(await within(panel).findByRole('alert', undefined, LONG)).toHaveTextContent('回答没成功：服务器出错');
    await expect(tab(panel, 1)).toHaveAttribute('aria-description', '只做后台');
    await expect(submit(panel)).toBeEnabled();
    delete server.world.answers.answerCoordinatorQuestionGroup;
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toHaveLength(2);

    // The Router cancels the other group while the answers are on their way, and the push is lost: in the
    // same turn as the click, so the fake server, which answers by the world as it is when the answer is due,
    // refuses the submission. Reads the page makes meanwhile (those that follow the first receipt) may show
    // the cancel before the refusal or after it: either way both are said.
    await userEvent.click(await page.row(OWN_GROUP));
    panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 4), /导出/));
    await review(panel);
    submit(panel).click();
    cancel([4, 5], true);
    await waitFor(() => expect(panel).toHaveTextContent('这组问题已经取消'), LONG);
    await waitFor(() => expect(panel).toHaveTextContent('这一组问题已经答过或取消了'), LONG);
    await expect(answerWrites()).toHaveLength(3);
  },
};

export const CancelSelected: Story = {
  name: '只取消失效的题，保留答案和整组补充',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    let panel = await page.panel();
    const click = (name: string) => userEvent.click(within(panel).getByRole('button', { name }));
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await review(panel);
    await userEvent.type(within(panel).getByRole('textbox', { name: '整组补充' }), '等下周');
    await click('取消问题');
    expect(within(panel).getByRole('button', { name: '确认取消' })).toBeDisabled();
    await userEvent.click(within(panel).getByRole('checkbox', { name: /Q1/ }));
    expect(panel).toHaveTextContent('Q1 的答案草稿会删除。');
    await userEvent.keyboard('{Escape}');
    expect(within(panel).getByRole('button', { name: '取消问题' })).toHaveFocus();
    await click('取消问题');
    await userEvent.click(within(panel).getByRole('checkbox', { name: /Q2/ }));
    await userEvent.type(within(panel).getByRole('textbox'), '  已过期{Enter}了');
    await click('收起');
    await userEvent.click(await page.row(PLAN_GROUP));
    panel = await page.panel();
    expect(within(panel).getByRole('textbox')).toHaveValue('  已过期\n了');
    await click('确认取消 Q2');
    await waitFor(() => expect(panel).toHaveTextContent('Q2 你已取消'), LONG);
    expect(within(panel).getByRole('textbox', { name: '整组补充' })).toHaveValue('等下周');
    expect(panel).toHaveTextContent('只做后台');
    expect(answerWrites()).toHaveLength(0);
    expect(server.coordinatorWrites.filter((w) => w.call === 'cancelQuestions')).toMatchObject([
      { numbers: [2], reason: '  已过期\n了' },
    ]);
  },
};

export const CancelConflict: Story = {
  name: '另一端先处理了一题，保留原因并要求重选',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await review(panel);
    await userEvent.click(within(panel).getByRole('button', { name: '取消问题' }));
    for (const box of within(panel).getAllByRole('checkbox')) await userEvent.click(box);
    await userEvent.type(within(panel).getByRole('textbox'), '演示结束');
    cancel([2], true);
    await userEvent.click(within(panel).getByRole('button', { name: '确认取消 3 题' }));
    await waitFor(() => expect(panel).toHaveTextContent('Q2 已处理'), LONG);
    expect(within(panel).getByRole('textbox')).toHaveValue('演示结束');
    expect(within(panel).getByRole('button', { name: '确认取消 3 题' })).toBeDisabled();
    expect(server.coordinatorWrites.filter((w) => w.call === 'cancelQuestions')).toHaveLength(1);
  },
};

export const CancelReceipt: Story = {
  name: '取消回执丢失时重读，不重发',
  parameters: { world: { ...groupedWorld(), answers: { cancelCoordinatorQuestions: { holdResponse: true } } } },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await review(panel);
    await userEvent.click(within(panel).getByRole('button', { name: '取消问题' }));
    await userEvent.click(within(panel).getByRole('checkbox', { name: /Q2/ }));
    await userEvent.click(within(panel).getByRole('button', { name: '确认取消 Q2' }));
    await waitFor(() => expect(server.responseHeld('cancelCoordinatorQuestions')).toBe(true), LONG);
    const offline = { status: 0, code: 'network_error', message: '网络断了' };
    server.world.answers.getCoordinatorThread = { fail: offline };
    server.releaseResponse('cancelCoordinatorQuestions', offline);
    const check = await within(panel).findByRole('button', { name: '重新核对' }, LONG);
    delete server.world.answers.getCoordinatorThread;
    await userEvent.click(check);
    await waitFor(() => expect(panel).toHaveTextContent('Q2 你已取消'), LONG);
    expect(server.coordinatorWrites.filter((w) => w.call === 'cancelQuestions')).toHaveLength(1);
  },
};

export const LostReceipt: Story = {
  name: '回执丢了而服务端已经记下：只重读不重发，面板收起，说不确定',
  parameters: { world: { ...groupedWorld(), answers: { answerCoordinatorQuestionGroup: { holdResponse: true } } } },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    const panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await review(panel);
    await userEvent.click(submit(panel));
    await waitFor(() => expect(server.responseHeld('answerCoordinatorQuestionGroup')).toBe(true), LONG);
    // The server has it and says so by a push, while the receipt is still on its way.
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    server.releaseResponse('answerCoordinatorQuestionGroup', { status: 0, code: 'network_error', message: '网络断了' });
    const alert = await within(page.thread).findByRole('alert', undefined, LONG);
    await expect(alert).toHaveTextContent('Q1–Q3：不确定这次回答成没成');
    await expect(alert).not.toHaveTextContent(/没成功|再试/);
    await expect(answerWrites()).toHaveLength(1);
  },
};

export const InFlight: Story = {
  name: '提交在途：换组、换回来仍是「正在提交」；前一组的回执不动后一组的面板和草稿',
  parameters: { world: { ...groupedWorld(), answers: { answerCoordinatorQuestionGroup: { delayMs: 60_000 } } } },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    let panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /只做后台/));
    await review(panel);
    await userEvent.click(submit(panel));
    await expect(submit(panel)).toHaveTextContent('正在提交');
    await expect(submit(panel)).toBeDisabled();

    await userEvent.click(await page.row(OWN_GROUP));
    panel = await page.panel();
    await expect(within(panel).getByRole('button', { name: '核对答案' })).toBeEnabled();
    await userEvent.click(option(await visibleQuestion(panel, 4), /导出/));

    await userEvent.click(await page.row(PLAN_GROUP));
    panel = await page.panel();
    await expect(submit(panel)).toBeDisabled();
    await expect(answerWrites()).toHaveLength(1);
  },
};

export const LateReceipt: Story = {
  name: '前一组晚到的回执：失败写明是哪几题，后一组的面板和草稿不动',
  parameters: { world: { ...groupedWorld(), answers: { answerCoordinatorQuestionGroup: { holdResponse: true } } } },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    await review(await page.panel());
    await userEvent.click(submit(await page.panel()));
    await waitFor(() => expect(server.responseHeld('answerCoordinatorQuestionGroup')).toBe(true), LONG);
    await userEvent.click(await page.row(OWN_GROUP));
    const panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 4), /导出/));
    server.releaseResponse('answerCoordinatorQuestionGroup', { status: 0, code: 'network_error', message: '网络断了' });
    await expect(await within(panel).findByRole('alert', undefined, LONG)).toHaveTextContent(
      'Q1–Q3：不确定这次回答成没成',
    );
    await expect(panel).toHaveTextContent('Coordinator 的问题');
    await expect(tab(panel, 4)).toHaveAttribute('aria-description', '导出');
    await expect(page.panels()).toHaveLength(1);
  },
};

export const EndAndReopen: Story = {
  name: 'End 之后没有面板和「等你回答」条，组卡点一题看它的详情；Reopen 后接着答，草稿还在',
  // With the Question still in the address: letting go of it must not keep the page from going home.
  parameters: { url: `${paths.coordinator(GROUPED_ID)}?question=1` },
  play: async ({ canvasElement }) => {
    const first = await workPage(canvasElement);
    await userEvent.click(option(await visibleQuestion(await first.panel(), 1), /只做后台/));
    await userEvent.click(within(first.thread).getByRole('button', { name: /下载功能怎么做/ }));
    await userEvent.click(await first.canvas.findByRole('button', { name: 'End' }));
    await userEvent.click(
      within(await first.canvas.findByRole('dialog', { name: 'End 这个 Coordinator' })).getByRole('button', {
        name: 'End',
      }),
    );
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.deck('p-vibench')), LONG);
    await storyRouter.current!.navigate(paths.coordinator(GROUPED_ID));
    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    await waitFor(() => expect(card).toHaveTextContent('end 时还没回答'), LONG);
    await expect(page.panels()).toHaveLength(0);
    await expect(within(page.thread).queryByRole('group', { name: '等你回答' })).toBeNull();
    await expect(within(card).queryByRole('button', { name: '去回答' })).toBeNull();
    // Its rows open what was asked, never a panel.
    await userEvent.click(within(card).getByText('安装包存多久？'));
    await expect(await detail('Question Q3')).toHaveTextContent('end 时还没回答');
    await expect(page.panels()).toHaveLength(0);
    await userEvent.keyboard('{Escape}');
    await noDetail();
    await userEvent.click(within(page.thread).getByRole('button', { name: 'Reopen' }));
    await userEvent.click(await within(card).findByRole('button', { name: '去回答' }, LONG));
    await expect(tab(await page.panel(), 1)).toHaveAttribute('aria-description', '只做后台');
  },
};

export const FromWorkerSession: Story = {
  name: '在 Worker 的会话里开同一组：面板在那一栏下部，只有一个，草稿是同一份',
  parameters: { url: `${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}` },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await page.row(PLAN_GROUP));
    await userEvent.click(option(await visibleQuestion(await page.panel(), 1), /只做后台/));
    const inSession = await page.card('Q1–Q3', page.workers);
    await expect(within(page.workers).queryByRole('region', { name: '问题组 Q4–Q5' })).toBeNull();
    await userEvent.click(within(inSession).getByRole('button', { name: '去回答' }));
    const panel = await page.panel(page.workers);
    await expect(page.panels()).toHaveLength(1);
    await expect(tab(panel, 1)).toHaveAttribute('aria-description', '只做后台');
    await userEvent.click(option(await visibleQuestion(panel, 2), /^B/));
    await review(panel);
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    const history = await within(page.workers).findByRole('button', { name: '已处理 3 个问题', expanded: false }, LONG);
    await expect(inSession).not.toBeInTheDocument();
    await userEvent.click(history);
    const result = await page.card('Q1–Q3', page.workers);
    await expect(result).toHaveTextContent('你选了 B：不要');
    await expect(result).toHaveTextContent('没回答');
    await expect(await page.card('Q1–Q3')).toHaveTextContent('你选了 B：不要');
    await waitFor(
      () => expect(coordinatorOf(server, GROUPED_ID).demo.work.questions[2]!.status).toBe('skipped'),
      LONG,
    );
    await expect(answerWrites()).toHaveLength(1);
  },
};

export const WorkerQuestionHistory: Story = {
  tags: ['!test'],
  name: '手机 Worker 会话里同组有取消和待答，展开历史不影响待答入口',
  globals: { viewport: { value: 'phone', isRotated: false } },
  parameters: { url: `${paths.coordinator(GROUPED_ID)}?worker=${PLANNER}` },
  play: async ({ canvasElement }) => {
    const column = await within(canvasElement).findByRole('complementary', { name: 'Workers' }, LONG);
    const workers = within(column);
    await workers.findByRole('region', { name: '问题组 Q1–Q3' }, LONG);
    cancel([1]);
    const history = await workers.findByRole('button', { name: '已处理 1 个问题', expanded: false }, LONG);
    await expect(column).not.toHaveTextContent('下载做在哪一层？');
    await userEvent.click(history);
    await expect(workers.getByRole('region', { name: '问题组 Q1' })).toHaveTextContent('已取消不用定了');
    await userEvent.click(history);
    await expect(workers.getByRole('region', { name: '问题组 Q2–Q3' })).toHaveTextContent('去回答');
  },
};

/** The card is in the Thread's view and has the focus. */
async function arrivedAt(thread: HTMLElement, card: HTMLElement) {
  await waitFor(() => expect(card).toHaveFocus(), LONG);
  const view = thread.querySelector('.scroll')!.getBoundingClientRect();
  await waitFor(() => {
    const top = card.getBoundingClientRect().top;
    expect(top).toBeGreaterThanOrEqual(view.top);
    expect(top).toBeLessThan(view.bottom);
  }, LONG);
}

export const History: Story = {
  name: '早已答过的单题：回答气泡和地址都回到提问处的组卡，不开面板',
  parameters: { url: `${paths.coordinator(ASKING_ID)}?question=1`, world: answeredWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    // Turn 20 of 45, in no page read at first.
    const card = await page.card('Q1');
    await arrivedAt(page.thread, card);
    await expect(card).toHaveTextContent('你选了 A：trigram');
    await expect(page.panels()).toHaveLength(0);

    const scroll = page.thread.querySelector<HTMLElement>('.scroll')!;
    scroll.scrollTop = scroll.scrollHeight;
    const note = within(page.thread).getByRole('button', { name: /^回答 Q1/ });
    await expect(note.closest('.ub-wrap')!).toHaveTextContent('A：trigram');
    await userEvent.click(note);
    await arrivedAt(page.thread, card);
    await expect(page.panels()).toHaveLength(0);
  },
};

export const AnsweredOnArrival: Story = {
  tags: ['!test'],
  name: '从旧链接进来、题早已答过：输入框上方写明是哪题，点「关闭」去掉',
  parameters: { url: `${paths.coordinator(ASKING_ID)}?question=1`, world: answeredWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const notice = await within(page.thread).findByText('Q1 已经回答过了', undefined, LONG);
    await arrivedAt(page.thread, await page.card('Q1'));
    await expect(within(notice).getByRole('button', { name: '关闭' })).toBeVisible();
  },
};

export const AskedBefore: Story = {
  name: '没读到的段里问的、还等着的单题：条上一行，面板里只有这一题和「核对」，回复不进 Thread',
  parameters: { world: askingWorld(), url: paths.coordinator(ASKING_ID) },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const bar = await page.bar();
    await expect(within(bar).getAllByRole('button')).toHaveLength(3);
    await expect(bar).toHaveTextContent('还有 1 组');
    await userEvent.click(await page.row(`search-api 问：${FIRST_QUESTION}`));
    const panel = await page.panel();
    await expect(panel).toHaveTextContent('来自 search-api');
    const first = await visibleQuestion(panel, 1);
    await userEvent.click(within(panel).getByRole('button', { name: '最大化' }));
    await waitFor(() => expect(panel.querySelector('.qp-msg .reply')).not.toBeNull(), LONG);
    await expect(threadEntries(sync.coordinators.thread(ASKING_ID)).map((entry) => entry.seq)).not.toContain(4);
    await userEvent.click(option(first, /trigram/));
    // Nothing more to unfold: the focus goes to 「提交」.
    await expect(submit(panel)).toHaveFocus();
    await expect(panel).toHaveTextContent('1 题都已回答');
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toMatchObject([{ answers: [{ n: 1, option: 'trigram' }] }]);
  },
};

export const OutsideBlock: Story = {
  beforeEach: openWaits,
  name: '没归进任何一块的提问：从侧栏打开面板，答完从气泡回到提问处唯一的组卡',
  parameters: { url: paths.deck(), world: looseWorld() },
  play: async ({ canvasElement }) => {
    await userEvent.click(await sidebarParts(canvasElement).wait('这次发布要不要带迁移'));
    const page = await workPage(canvasElement);
    await write(await page.panel());
    await userEvent.type(words(await visibleQuestion(await page.panel(), 1)), '这次不带{Enter}');
    await userEvent.click(submit(await page.panel()));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toMatchObject([{ answers: [{ n: 1, text: '这次不带' }] }]);

    // Asked far back: the answer's bubble reads that stretch and goes to the card.
    await userEvent.click(await within(page.thread).findByRole('button', { name: /^回答 Q1/ }, LONG));
    const card = await page.card('Q1');
    await arrivedAt(page.thread, card);
    await expect(within(page.thread).getAllByRole('region', { name: '问题组 Q1' })).toHaveLength(1);
    // No matching Worker reply: the Task write stays between turn 20 and the question.
    const task = page.thread.querySelector('[data-block="20"] + [data-anchor]');
    await expect(task).toHaveTextContent('search-api建了 T1');
    await expect(task?.nextElementSibling).toContainElement(card);
  },
};

const leftQuestions = (canvasElement: HTMLElement) =>
  within(
    within(within(canvasElement).getByRole('complementary', { name: 'Coordinator 的 component' })).getByRole('region', {
      name: 'Questions',
    }),
  );

// Looking back (kb/plans/2026-12-22-question-history/index.md 验收标准): the left column by group, the detail of a whole
// group and of one Question, and the way back to the Thread.

const detail = (name: string) => within(document.body).findByRole('dialog', { name }, LONG);
const noDetail = () => waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull(), LONG);

export const LookBack: Story = {
  name: '回看：答完的一组进「已结束」，点开看整组、跳回 Thread；在 Thread 里点一题只看那一题',
  parameters: { world: lookBackWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const left = leftQuestions(canvasElement);
    // A row for each group, whose it is and what work it was about.
    const row = await left.findByRole('button', { name: /Q1–Q3/ }, LONG);
    await expect(row).toHaveTextContent(`Q1–Q3${PLANNER}`);
    await expect(row).toHaveTextContent(`T1 ${PLAN_TASK}等你回答 · 下载做在哪一层？`);
    await expect(left.getByRole('button', { name: /^Questions/ })).toHaveTextContent('· 2 组');

    // What waits is answered as from the Thread; once submitted it is among those that are over.
    await userEvent.click(row);
    const panel = await page.panel();
    await userEvent.click(option(await visibleQuestion(panel, 1), /后台和 Agent 都做/));
    await write(panel);
    await userEvent.type(words(await visibleQuestion(panel, 2)), '上线后再看');
    await review(panel);
    await userEvent.type(within(panel).getByRole('textbox', { name: '整组补充' }), PLAN_NOTE);
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await userEvent.click(await left.findByRole('button', { name: '已结束 1 组' }, LONG));
    const past = left.getByRole('group', { name: /结束的问题$/ });

    await userEvent.click(within(past).getByRole('button', { name: /Q1–Q3/ }));
    let shown = await detail('Questions Q1–Q3');
    await expect(shown).toHaveTextContent('已答，其中 1 题没回答');
    await expect(shown).toHaveTextContent(`来自 ${PLANNER}T1 ${PLAN_TASK}`);
    const first = within(within(shown).getByRole('region', { name: 'Q1' }));
    await expect(first.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'A后台和 Agent 都做建议后台和 Agent 都做，改动小你选的',
      'B只做后台',
    ]);
    await expect(within(shown).getByRole('region', { name: 'Q2' })).toHaveTextContent('你写的回答上线后再看');
    await expect(within(shown).getByRole('region', { name: 'Q3' })).toHaveTextContent('没回答 你提交时这题空着');
    await expect(await within(shown).findByText(PLAN_NOTE, undefined, LONG)).toBeVisible();

    // Back to the answer and to the card.
    await userEvent.click(within(shown).getByRole('button', { name: '你回答了' }));
    await noDetail();
    await waitFor(() => expect(document.activeElement).toHaveTextContent('回答 Q1–Q3'), LONG);
    const bubble = document.activeElement as HTMLElement;
    await userEvent.click(within(past).getByRole('button', { name: /Q1–Q3/ }));
    shown = await detail('Questions Q1–Q3');
    await userEvent.click(within(shown).getByRole('button', { name: `Coordinator 替 ${PLANNER} 问你` }));
    const card = await page.card('Q1–Q3');
    await arrivedAt(page.thread, card);

    // One Question pressed in the Thread, on the card or in the answer, is that one alone.
    await userEvent.click(within(card).getByRole('button', { name: /安装包存多久/ }));
    shown = await detail('Question Q3');
    await expect(within(shown).getAllByRole('region')).toHaveLength(1);
    await userEvent.click(within(shown).getByRole('button', { name: '关闭详情' }));
    await noDetail();
    await userEvent.click(within(bubble).getByRole('button', { name: '查看 Q2' }));
    shown = await detail('Question Q2');
    await expect(shown).not.toHaveTextContent('下载做在哪一层？');
    await userEvent.click(within(shown).getByRole('button', { name: '查看整组 3 个问题（Q1–Q3）' }));
    await detail('Questions Q1–Q3');
    await expect(page.panels()).toHaveLength(0);
  },
};

export const LookBackOnPhone: Story = {
  name: '手机回看：「全局」里点开整组，返回先回到「全局」；点「你回答了」回到 Thread',
  parameters: { world: lookBackWorld({ answered: true }) },
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const body = within(document.body);
    await userEvent.click(await body.findByRole('button', { name: '查看全局' }, LONG));
    const layers = () => storyRouter.current!.state.location.state?.layers;
    await waitFor(() => expect(layers()).toEqual(['global']), LONG);
    const left = leftQuestions(canvasElement);
    await userEvent.click(await left.findByRole('button', { name: '已结束 1 组' }, LONG));
    await userEvent.click(left.getByRole('button', { name: /Q1–Q3/ }));
    const shown = await detail('Questions Q1–Q3');
    await waitFor(() => expect(shown).toHaveTextContent(`你给整组写的补充${PLAN_NOTE}`), LONG);
    await storyRouter.current!.navigate(-1);
    await noDetail();
    await expect(layers()).toEqual(['global']);
    await expect(left.getByRole('button', { name: /Q1–Q3/ })).toBeVisible();

    await userEvent.click(left.getByRole('button', { name: /Q1–Q3/ }));
    await userEvent.click(within(await detail('Questions Q1–Q3')).getByRole('button', { name: '你回答了' }));
    await noDetail();
    await waitFor(() => expect(layers()).toBeUndefined(), LONG);
    await waitFor(() => expect(document.activeElement).toHaveTextContent('回答 Q1–Q3'), LONG);
  },
};

// Questions a Worker proposed (kb/plans/2026-12-21-worker-questions-and-artifact-loop/worker-questions.md 验收标准 1、2):
// under its reply, and in the left column after what waits for the user; read only until the Coordinator sends them.

const PROPOSED_TAG = '提了 3 道题，还没发给你';
const SENT_TAG = '提的 3 道题已发给你';
export const ProposedNotSent: Story = {
  name: 'Worker 提了 3 道题还没发：回复下有标签、点开只读，左栏写还没发给你，没有「等你回答」',
  parameters: { url: paths.coordinator(PROPOSING_ID), world: proposingWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const tag = await within(page.thread).findByRole('button', { name: PROPOSED_TAG }, LONG);
    await expect(within(page.thread).queryByRole('group', { name: '等你回答' })).toBeNull();
    await expect(within(page.thread).queryByText(/propose_questions/)).toBeNull();
    await userEvent.click(tag);
    const list = await within(page.thread).findByRole('list', { name: 'Worker 提的题' }, LONG);
    await expect(list).toHaveTextContent(PROPOSED[0]!);
    await expect(list).toHaveTextContent('决定接下来细化哪一版。');
    await expect(list).toHaveTextContent('A 版：卡片建议');
    await expect(within(list).getAllByText('还没发给你')).toHaveLength(3);
    await expect(page.panels()).toHaveLength(0);

    const left = leftQuestions(canvasElement);
    const row = left.getByRole('button', { name: /Q1–Q3/ });
    await expect(row).toHaveTextContent(`Q1–Q3${DESIGNER}`);
    await expect(row).toHaveTextContent(`还没发给你 · ${PROPOSED[0]}`);
    await userEvent.click(row);
    const shown = await detail('Questions Q1–Q3');
    await expect(within(shown).getByRole('region', { name: 'Q2' })).toHaveTextContent('顶栏建议');
    await expect(within(shown).getAllByRole('listitem').at(-1)).toHaveTextContent(`${DESIGNER} 提出`);
    await expect(page.panels()).toHaveLength(0);
  },
};

export const ProposedThenSent: Story = {
  name: 'Coordinator 发出 Worker 提的题之后：标签写已发给你，点了打开答题面板里那一组，左栏改成等你回答',
  parameters: { url: paths.coordinator(PROPOSING_ID), world: proposingWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await within(page.thread).findByRole('button', { name: PROPOSED_TAG }, LONG);
    playCoordinator(server, PROPOSING_ID, (demo) => ({ ...demo, work: releaseProposed(demo.work) }));
    const tag = await within(page.thread).findByRole('button', { name: SENT_TAG }, LONG);
    await page.row(`${DESIGNER} 问了 3 个问题：${PROPOSED[0]}`);
    await expect(
      await within(page.thread).findByText(
        'Worker 提的 Q1、Q2、Q3 还没发给你，已提醒 Coordinator 处理',
        undefined,
        LONG,
      ),
    ).toBeVisible();
    await expect(leftQuestions(canvasElement).getByRole('button', { name: /Q1–Q3/ })).toHaveTextContent(
      `等你回答 · ${PROPOSED[0]}`,
    );

    await userEvent.click(tag);
    const panel = await page.panel();
    await expect(await visibleQuestion(panel, 1)).toHaveTextContent(PROPOSED[0]!);
    await expect(option(await visibleQuestion(panel, 1), /A 版：卡片/)).toHaveTextContent('建议');
  },
};

// Autopilot (kb/plans/2026-12-24-autopilot/deputy.md 验收标准 2、4–8、10): the deputy has the Questions first, takes what it
// is sure of and leaves the rest; the user can answer meanwhile, and change what was taken.

type Work = WorkDemo['work'];
const playDeputy = (next: (work: Work) => Work) =>
  playCoordinator(server, DEPUTY_ID, (demo) => ({ ...demo, work: next(demo.work) }));
const asks = (thread: HTMLElement) => within(thread).queryByRole('group', { name: '等你回答' });
const deputyRow = (thread: HTMLElement, name: RegExp) => within(thread).findByRole('button', { name }, LONG);
const taken = (n: number) => ({ name: `改 Q${n}` });

export const DeputyJudging: Story = {
  name: 'autopilot · deputy 在看：不算等你处理，用户能先答；同组还在看的题不变成没回答，答了的以用户为准',
  parameters: { url: paths.deck(), world: deputyWorld() },
  play: async ({ canvasElement }) => {
    const row = await sidebarParts(canvasElement).row('对话导出');
    await expect(row).not.toHaveAccessibleName(/等你/);
    await userEvent.click(row);

    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    await expect(within(card).getAllByText('deputy 在看')).toHaveLength(3);
    await expect(asks(page.thread)).toBeNull();
    await userEvent.click(within(card).getByRole('button', { name: '去回答' }));
    const panel = await page.panel();
    await userEvent.click(tab(panel, 2));
    await expect(await visibleQuestion(panel, 2)).toHaveTextContent('deputy 在看。你可以先答，以你的为准。');
    await userEvent.click(option(await visibleQuestion(panel, 2), /标题菜单里/));
    await userEvent.click(tab(panel, 1));
    await userEvent.click(option(await visibleQuestion(panel, 1), /^B/));
    await userEvent.click(within(panel).getByRole('button', { name: '核对' }));
    await expect(panel).toHaveTextContent('Q3 deputy 还在看，不算没答。');
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toEqual([
      expect.objectContaining({
        answers: [
          { n: 1, option: '不重试，直接写明原因' },
          { n: 2, option: '标题菜单里' },
        ],
      }),
    ]);
    await waitFor(() => expect(within(card).getAllByText('deputy 在看')).toHaveLength(1), LONG);

    // What it makes of them afterwards changes nothing of the user's.
    playDeputy(judged);
    await waitFor(() => expect(card).toHaveTextContent(`留给你定：${LEFT_WHY[1]}`), LONG);
    await expect(card).toHaveTextContent('你选了 B：不重试，直接写明原因');
    await expect(within(card).queryByRole('button', taken(1))).toBeNull();
    await expect(within(page.thread).queryByText(/替你选了/)).toBeNull();
  },
};

export const DeputyTook: Story = {
  name: 'autopilot · 定了一题、留了两题：题目卡写明选了什么和为什么留，Thread 一行，只有留下的在等你',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    await expect(asks(page.thread)).toBeNull();
    playDeputy(judged);
    await within(card).findByText(`deputy 选了 A：${RETRY}`, undefined, LONG);
    for (const why of LEFT_WHY) await expect(card).toHaveTextContent(`留给你定：${why}`);
    await expect(within(card).getAllByRole('button', { name: /^改 Q/ })).toHaveLength(1);
    await page.row(`${EXPORTER} 问了 2 个问题：${ASKED[1]}`);
    const line = (await within(page.thread).findByText('替你选了', { exact: false }, LONG)).closest('.th-row')!;
    await expect(line).toHaveTextContent('deputy替你选了 Q1；Q2、Q3 留给你');
    await deputyRow(page.thread, new RegExp(`deputy 替你定了 1 题：${ASKED[0]}`));
    await userEvent.click(leftQuestions(canvasElement).getByRole('button', { name: /Q1–Q3/ }));
    await expect(await visibleQuestion(await page.panel(), 2)).toHaveTextContent(`留给你定：${LEFT_WHY[0]}`);
  },
};

/** Left for a person to walk. */
export const DeputyMorning: Story = {
  tags: ['!test'],
  name: 'autopilot · 隔了一夜回来，自己走一遍',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(overnight) },
};

export const DeputyList: Story = {
  name: 'autopilot · 「deputy 替你定了 4 题」：最没把握的在前，看过就没了，左栏里还找得到',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(overnight) },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(await deputyRow(page.thread, new RegExp(`替你定了 4 题：${LEAST_SURE}`)));
    const list = await detail('deputy 替你定了 4 题');
    await expect(within(list).getAllByRole('listitem').map((row) => row.dataset.question)).toEqual(['5', '6', '4', '1']);
    await expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(
      `${LEAST_SURE}A：先不带，只导出你和 Coordinator 的对话文件小得多`,
    );
    await waitFor(() => expect(coordinatorOf(server, DEPUTY_ID).deputySeenSeq).toBe(11), LONG);
    await userEvent.click(within(list).getByRole('button', { name: '关闭' }));
    await noDetail();
    await expect(within(page.thread).queryByRole('button', { name: /替你定了/ })).toBeNull();
    await expect(asks(page.thread)).toBeVisible();

    const left = leftQuestions(canvasElement);
    await userEvent.click(left.getByRole('button', { name: /已结束/ }));
    await userEvent.click(left.getByRole('button', { name: /Q4–Q6/ }));
    const shown = await detail('Questions Q4–Q6');
    await expect(within(shown).getByRole('region', { name: 'Q5' })).toHaveTextContent('deputy 选的');
  },
};

export const DeputyChange: Story = {
  name: 'autopilot · 改一道已经定了的：面板里只有它，同组的草稿和没答的不动，记成「你改成了」',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(judged) },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    await userEvent.click(within(card).getByRole('button', { name: '去回答' }));
    await userEvent.click(option(await visibleQuestion(await page.panel(), 2), /标题菜单里/));
    await userEvent.click(within(await page.panel()).getByRole('button', { name: '收起' }));

    await userEvent.click(within(card).getByRole('button', taken(1)));
    const panel = await page.panel();
    const first = await visibleQuestion(panel, 1);
    await expect(first).toHaveTextContent(`deputy 选了 A：${RETRY}。在这里重新回答，提交后按你的来。`);
    await expect(within(panel).queryByRole('button', { name: 'Q2' })).toBeNull();
    await userEvent.click(option(first, /^B/));
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toEqual([
      expect.objectContaining({ answers: [{ n: 1, option: '不重试，直接写明原因' }], change: true }),
    ]);
    await waitFor(() => expect(card).toHaveTextContent('你改成了 B：不重试，直接写明原因'), LONG);
    await expect(within(card).queryByRole('button', taken(1))).toBeNull();
    await waitFor(() => expect(within(page.thread).getByText('改成 B：不重试，直接写明原因')).toBeVisible(), LONG);
    await expect(within(page.thread).queryByRole('button', { name: /替你定了/ })).toBeNull();

    // The other two still wait, with what was chosen there.
    await userEvent.click(await page.row(`${EXPORTER} 问了 2 个问题：${ASKED[1]}`));
    await userEvent.click(tab(await page.panel(), 2));
    await expect(option(await visibleQuestion(await page.panel(), 2), /标题菜单里/)).toHaveAttribute('aria-pressed', 'true');
  },
};

export const DeputyTakesWhileWriting: Story = {
  name: 'autopilot · 写到一半 deputy 定了：题留在面板里，写的还在，提交就算改',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld() },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(within(await page.card('Q1–Q3')).getByRole('button', { name: '去回答' }));
    const panel = await page.panel();
    const first = await visibleQuestion(panel, 1);
    await write(panel);
    await userEvent.type(words(first), '重试两次');
    playDeputy(judged);
    await waitFor(() => expect(first).toHaveTextContent(`deputy 选了 A：${RETRY}`), LONG);
    await expect(words(first)).toHaveValue('重试两次');
    await expect(words(first)).toHaveFocus();
    await userEvent.click(within(panel).getByRole('button', { name: '核对' }));
    await expect(panel).toHaveTextContent('还有 2 题没答');
    await userEvent.click(submit(panel));
    await waitFor(() => expect(page.panels()).toHaveLength(0), LONG);
    await expect(answerWrites()).toEqual([expect.objectContaining({ answers: [{ n: 1, text: '重试两次' }] })]);
    await waitFor(async () => expect(await page.card('Q1–Q3')).toHaveTextContent('你改成了：重试两次'), LONG);
  },
};

export const DeputyCouldNot: Story = {
  name: 'autopilot · deputy 没看成：等你定，和平时一样答；关掉以后定过的还能改，它的会话里没有接管和归档',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(), rails: ['workers'] },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    playDeputy(undecided);
    await waitFor(() => expect(within(card).getAllByText('deputy 没看成，等你定')).toHaveLength(3), LONG);
    await page.row(`${EXPORTER} 问了 3 个问题：${ASKED[0]}`);
    await expect(within(page.thread).queryByText(/替你选了/)).toBeNull();

    await userEvent.click(within(page.workers).getByRole('button', { name: /deputy/ }));
    await within(page.workers).findByText(/只在这条会话里算数/, undefined, LONG);
    await expect(within(page.workers).queryByRole('button', { name: '接管' })).toBeNull();
    await userEvent.click(await within(page.workers).findByRole('button', { name: /Worker 信息|opus/i }));
    const info = await within(page.workers).findByRole('dialog', { name: 'Worker 信息' }, LONG);
    await expect(within(info).queryByRole('button', { name: '归档 Worker' })).toBeNull();
  },
};

export const DeputyOff: Story = {
  name: 'autopilot · 关掉：Thread 写明，在看的题变回一直等，定过的还能改',
  parameters: { url: paths.coordinator(DEPUTY_ID), world: deputyWorld(judged) },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const card = await page.card('Q1–Q3');
    playDeputy(turnedOff);
    await within(page.thread).findByText(/^你关掉了，到 /, undefined, LONG);
    await expect(within(card).getByRole('button', taken(1))).toBeVisible();
    await expect(asks(page.thread)).toBeVisible();
    await userEvent.click(within(card).getByRole('button', taken(1)));
    await expect(await visibleQuestion(await page.panel(), 1)).toHaveTextContent('在这里重新回答');
  },
};
