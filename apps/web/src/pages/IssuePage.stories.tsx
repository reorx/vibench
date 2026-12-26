import { reportedSessions } from '@/storybook/scenes/reports.ts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { v1 } from '@/app/paths.ts';
import { QUESTION_WAIT_HINT } from '@/lib/question-wait.ts';
import type { World } from '@/storybook/fake-server.ts';
import { ISSUE_ID, issue } from '@/storybook/fixtures.ts';
import * as scenes from '@/storybook/scenes.ts';
import { normalTurn, opened } from '@/storybook/scenes/timeline.ts';
import { IssuePage } from './IssuePage.tsx';
import { withChanges } from '@/storybook/issue-changes.ts';

// The issue page: on a phone the issue column and the main session's bar at the bottom; from 1024px
// the issue column beside the session pane, as in the Workbench (kb/docs/web/workbench.md).
// Each story only checks that the page opens with its main content.

const meta = {
  title: '页面/Issue',
  id: 'page-issue',
  component: IssuePage,
  parameters: { url: v1.issue(ISSUE_ID) },
} satisfies Meta<typeof IssuePage>;

export default meta;
type Story = StoryObj<typeof meta>;

const DESKTOP = { viewport: { value: 'desktop', isRotated: false } };

/** The issue column's header, where what is to be done now stands out. */
async function findHeader(canvasElement: HTMLElement) {
  const column = await within(canvasElement).findByRole('region', { name: 'Issue' }, { timeout: 4000 });
  return within(column.querySelector<HTMLElement>('[data-issue-header]')!);
}

/** The issue brief on top of the column's content (issue header plan「5. Issue 概况」). */
async function findBrief(canvasElement: HTMLElement) {
  return within(await within(canvasElement).findByRole('group', { name: 'Issue 概况' }, { timeout: 4000 }));
}

/**
 * The header holds none of what the brief and Issue 信息 say: the queue marks, 无描述, 已搁置, how the
 * issue stands. The block navigation's note may say how long 待你处理 waited: that is the block's.
 */
async function headerSaysNoBrief(canvasElement: HTMLElement) {
  const column = await within(canvasElement).findByRole('region', { name: 'Issue' }, { timeout: 4000 });
  const header = column.querySelector<HTMLElement>('[data-issue-header]')!;
  await expect(header.querySelector('[data-queue-badge], [data-worktree-tag], [data-standing]')).toBeNull();
  const said = within(header).queryAllByText(/无描述|已搁置|还没启动|等了|已进行|更新$|完成$|取消$/);
  await expect(said.filter((element) => !element.closest('[data-block-nav]'))).toHaveLength(0);
}

/** The bar at the bottom of the issue page on a phone. */
const findBar = (canvasElement: HTMLElement) =>
  within(canvasElement).findByRole('region', { name: '主会话' }, { timeout: 4000 });

/** What opens over the page (a menu, the file viewer) fades in from opacity 0: visible a frame after it is there. */
const shown = (element: HTMLElement) => waitFor(() => expect(element).toBeVisible(), { timeout: 4000 });

/** The session ended and the issue done; on the way the user cleared claude's context once (/clear). */
function done(): World {
  const held = scenes.ended(normalTurn(opened()).user('/clear').contextCleared().turnEnd());
  const { board: _, state: _state, ...ended } = held.issues[0]!;
  held.issues[0] = issue({
    ...ended,
    endedAt: ended.run.session!.endedAt,
    run: { ...ended.run, status: 'done', endedAt: ended.run.session!.endedAt },
  });
  return held;
}

export const Working: Story = {
  tags: ['!test'],
  name: '手机：Agent 在工作',
  parameters: { world: scenes.working() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('region', { name: 'Issue' }, { timeout: 4000 })).toBeVisible();
    await expect(within(await findBar(canvasElement)).getByText('Agent 在工作')).toBeInTheDocument();
  },
};

/** A draft not yet described, in a worktree it has not made yet. */
function undescribedDraft(): World {
  const held = scenes.draft();
  held.issues[0] = withChanges(held.issues[0]!, { description: '', run: { workspace: 'worktree', worktree: null } });
  return held;
}

export const DraftBrief: Story = {
  name: '手机：草稿的概况：虚线的 worktree 标签点开详情，无描述，还没启动，创建时间；头部没有这些',
  parameters: { world: undescribedDraft() },
  play: async ({ canvasElement }) => {
    const brief = await findBrief(canvasElement);
    await expect(brief.getByText('无描述')).toBeVisible();
    await expect(brief.getByText('还没启动')).toBeVisible();
    await expect(brief.getByText(/^(今天|昨天) \d\d:\d\d 创建$/)).toBeVisible();
    await headerSaysNoBrief(canvasElement);
    await userEvent.click(brief.getByRole('button', { name: 'worktree：还没创建' }));
    const detail = await within(document.body).findByRole('dialog', { name: 'worktree 详情' });
    await shown(detail);
    await expect(within(detail).getByText('启动时在主设备上创建 worktree 和任务分支')).toBeVisible();
  },
};

export const WaitingQuestion: Story = {
  name: '手机：等你回答提问',
  parameters: { world: scenes.waitingQuestion() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pending = await canvas.findByRole('region', { name: '待你处理' }, { timeout: 4000 });
    await expect(await within(pending).findByText('开始之前有一个问题需要你决定。')).toBeVisible();
    await expect(await within(pending).findByRole('form', { name: '回答 Agent 的提问' })).toBeVisible();
    await expect(within(await findBar(canvasElement)).getByText('等你回复')).toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: /展开 #1 会话卡片/ }));
    await userEvent.click(await canvas.findByRole('button', { name: '去回答' }));
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-session-log] [data-lit]')).toHaveTextContent(/提了.*个问题/),
    );
    // KI-170: a message written now waits behind the question.
    const field = await canvas.findByRole('textbox', { name: '发给 Agent 的消息' });
    await expect(field).toHaveAccessibleDescription(QUESTION_WAIT_HINT);
    await expect(canvas.getByText(QUESTION_WAIT_HINT)).toBeVisible();
  },
};

export const DesktopWaitingPlan: Story = {
  name: '桌面：等你审阅 plan，Issue 栏和会话栏并排',
  parameters: { world: scenes.waitingPlan() },
  globals: DESKTOP,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const column = within(await canvas.findByRole('region', { name: 'Issue' }, { timeout: 4000 }));
    await expect(await column.findByRole('button', { name: '执行 Plan' })).toBeVisible();
    const pane = within(await canvas.findByRole('region', { name: '会话' }, { timeout: 4000 }));
    await expect(await pane.findByRole('heading', { level: 2, name: '#1 planning' }, { timeout: 4000 })).toBeVisible();
  },
};

export const Done: Story = {
  name: '手机：已结束，概况写哪天完成；头部露「重新打开」，ⓘ 只有图标，状态牌不在头部',
  parameters: { world: done() },
  play: async ({ canvasElement }) => {
    const header = await findHeader(canvasElement);
    await expect(await header.findByRole('button', { name: '重新打开' })).toBeVisible();
    await expect(header.getByRole('button', { name: /^Issue 信息：.*创建。点开查看$/ })).toHaveTextContent(/^$/);
    await expect(header.queryByText('Done')).toBeNull();
    await expect((await findBrief(canvasElement)).getByText(/^(今天|昨天|\d+月\d+日)完成$/)).toBeVisible();
    await headerSaysNoBrief(canvasElement);
  },
};

export const DesktopReports: Story = {
  name: '桌面：做事与验证回报、日志证据',
  globals: DESKTOP,
  parameters: { world: reportedSessions() },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const pane = within(await canvas.findByRole('region', { name: '会话' }, { timeout: 4000 }));
    const report = within(await pane.findByRole('region', { name: '回报' }));
    await expect(await report.findByText('待你确认 2 项')).toBeVisible();
    await expect(canvasElement.querySelector('[aria-label="会话概况"] [data-turn-report]')).toBeNull();
    // 待你处理 shows the report that raised it: which verification, the items to confirm, the evidence.
    const pending = within(await canvas.findByRole('region', { name: '待你处理' }));
    await expect(await pending.findByText(/第 1 次验证/)).toBeVisible();
    await expect(pending.getByText('还有 2 项要你确认')).toBeVisible();
    // In Review: confirming the verdict is 确认通过, in the header and in 待你处理; on the main branch it ends the issue.
    await expect(pending.getByRole('button', { name: '确认通过' })).toBeVisible();
    await expect((await findHeader(canvasElement)).getByRole('button', { name: '确认通过' })).toBeVisible();
    await expect(pending.getByText(/确认没有问题就点确认通过，结束这个 Issue。/)).toBeVisible();
    // Evidence only, no report file: the way to the record and the evidence under its heading.
    await expect(await pending.findByRole('list', { name: '验证记录中的证据' })).toBeVisible();
    await expect(pending.getByRole('button', { name: '看完整的验证记录' })).toBeVisible();
    const records = within(await canvas.findByRole('region', { name: '验证记录' }));
    // Only the agent's batches of artifacts can be deleted: a verification has no 「⋯」 of its own.
    await expect(records.queryByRole('button', { name: /的更多操作$/ })).toBeNull();
    await userEvent.click(await records.findByRole('button', { name: '查看 checks.log' }));
    const preview = within(await within(document.body).findByRole('dialog', { name: 'checks.log' }));
    await shown(await preview.findByText(/9 tests passed/));
  },
};

const plain = scenes.draft();
plain.projects[0]!.git = false;
export const NonGitDraft: Story = {
  parameters: { world: plain },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/Issue 不能单独开会话/)).toBeVisible();
    await expect((await findHeader(canvasElement)).queryByRole('button', { name: '启动' })).toBeNull();
    await expect(canvas.getByRole('button', { name: '复制' })).toBeVisible();
    await expect(canvas.getByRole('link', { name: '去开 Coordinator' })).toBeVisible();
  },
};
