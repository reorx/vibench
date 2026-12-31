import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { READ_GAP_MS } from '@/lib/session-makeup.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import type { DeviceContext } from '@/storybook/fake-server/world.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { AGY, DETAIL_ID, detailUrl, detailWorld, TOTAL_ONLY, usageOf, WORKER } from '@/storybook/scenes/session-detail.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 「会话详情」, from the title menu and the Worker's card: nothing is read before its button is pressed, and what is
// shown when there is something to count, only a total, or nothing (kb/plans/2026-12-26-session-inspect/index.md).

const WIDE = { viewport: { value: 'wide', isRotated: false } };
const PHONE = { viewport: { value: 'phone', isRotated: false } };
const NAME = 'worktree-removal';

const meta = {
  title: 'Coordinator/会话详情',
  id: 'coordinator-session-detail',
  component: CoordinatorPage,
  parameters: { url: detailUrl(NAME), world: detailWorld() },
  globals: WIDE,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const page = () => within(document.body);
const back = () => storyRouter.current!.navigate(-1);

async function openWorkerCard(name = NAME) {
  await userEvent.click(await page().findByRole('button', { name: `${name} 的信息` }, LONG));
  return page().findByRole('dialog', { name: 'Worker 信息' });
}

async function openTitleMenu() {
  // Not the menu of its row in the sidebar, 「…」的操作.
  await userEvent.click(await page().findByRole('button', { expanded: false, name: /全文搜索(?!」)/ }, LONG));
  return page().findByRole('dialog', { name: 'Coordinator 的菜单' });
}

const detailButton = (card: HTMLElement) => within(card).getByRole('button', { name: '会话详情' });
const detail = (name: string | RegExp = NAME) => page().findByRole('dialog', { name });
/** The numbers are there; the kinds alone are drawn before them. */
const read = (dialog: HTMLElement) => within(dialog).findByRole('region', { name: '哪些工具返回得多' });
const closed = (name: string | RegExp = NAME) =>
  waitFor(() => expect(page().queryByRole('dialog', { name })).toBeNull());

/** The card as it was before: no squares, kinds or tools, and nothing asked of the device. */
function nothingMore(card: HTMLElement) {
  expect(card.textContent).not.toMatch(/工具返回|系统说明|一格/);
  expect(document.querySelector('.mu')).toBeNull();
  expect(server.contextReads).toEqual([]);
}

/** The clock as it is once the time between two reads is over; returns what puts it right. */
function pastTheGap(): () => void {
  const { now } = Date;
  Date.now = () => now() + READ_GAP_MS;
  return () => {
    Date.now = now;
  };
}

const fits = (within: HTMLElement) => {
  for (const element of [within, ...within.querySelectorAll<HTMLElement>('.mu, .mu-more')])
    expect(element.scrollWidth, element.className).toBeLessThanOrEqual(element.clientWidth + 1);
};

/** Five Workers: Claude Code, one that was compacted, Codex, Antigravity, and one archived long ago. */
export const Browse: Story = { tags: ['!test'], name: '自己走一遍：五个 Worker 和 Coordinator', parameters: { url: detailUrl() } };

export const OfWorker: Story = {
  name: 'Worker 卡片：点了才读，展开工具和说明，关掉后卡片还在',
  play: async () => {
    const card = await openWorkerCard();
    nothingMore(card);
    const button = detailButton(card);
    await userEvent.click(button);
    const dialog = await detail();
    const list = within(dialog);
    await read(dialog);
    expect(server.contextReads).toEqual([`as_${NAME}`]);
    expect(dialog).toHaveTextContent('332,382 token，占 33%');
    expect(dialog).toHaveTextContent('opus-5-6');
    expect(dialog).toHaveTextContent('满 400K 就自动换会话');
    expect(dialog).not.toHaveTextContent('压缩后的摘要');
    expect(dialog.querySelectorAll('.mu-grid i')).toHaveLength(200);
    // As tall as what is in it, not the strip that a container measured by its size alone would leave.
    expect(dialog.clientHeight).toBeGreaterThan(400);

    await userEvent.click(list.getByRole('button', { name: /^工具说明/ }));
    expect(dialog).toHaveTextContent('context7 的（你接的 MCP）');
    expect(dialog).toHaveTextContent('现在不占。第一次用到时，会多占下面这些。');
    await userEvent.click(list.getByRole('button', { name: /^再看 8 个/ }));
    list.getByText('read_status', { selector: '.mu-group *' });
    await userEvent.click(list.getByRole('button', { name: /^项目和你的说明/ }));
    list.getByText('~/.claude/CLAUDE.md');
    await userEvent.click(list.getByRole('button', { name: /^Bash/ }));
    expect(dialog).toHaveTextContent('最大的 3 次');
    fits(dialog);

    // Only the detail closes; the card is under it, with the button it was opened by.
    await userEvent.keyboard('{Escape}');
    await closed();
    expect(card).toBeVisible();
    await waitFor(() => expect(button).toHaveFocus());

    // Opened again nothing is unfolded, and it is counted anew.
    await userEvent.click(button);
    const again = await detail();
    await read(again);
    expect(within(again).getByRole('button', { name: /^Bash/ })).toHaveAttribute('aria-expanded', 'false');
    expect(server.contextReads).toHaveLength(2);
    await userEvent.click(within(again).getByRole('button', { name: /关闭/ }));
    await closed();
    expect(card).toBeVisible();
  },
};

export const OfCoordinator: Story = {
  name: '标题菜单：点了才读，写收到的是谁的话',
  parameters: { url: detailUrl() },
  play: async () => {
    const menu = await openTitleMenu();
    nothingMore(menu);
    await userEvent.click(detailButton(menu));
    const dialog = await detail(/全文搜索/);
    await read(dialog);
    expect(server.contextReads).toHaveLength(1);
    expect(dialog).toHaveTextContent('你的话、Worker 的回报、简报');
    expect(dialog).not.toHaveTextContent('项目和你的说明');
    expect(dialog).toHaveTextContent('其余 17 种');
    expect(dialog.textContent).not.toMatch(/router/i);
    await userEvent.keyboard('{Escape}');
    await closed(/全文搜索/);
    expect(menu).toBeVisible();
  },
};

export const WhileItWorks: Story = {
  name: '会话在干活：数会更新，展开的行和滚动位置不变',
  play: async () => {
    await userEvent.click(detailButton(await openWorkerCard()));
    const dialog = await detail();
    await userEvent.click(await within(dialog).findByRole('button', { name: /^工具说明/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /^Bash/ }));
    const pane = [dialog, ...dialog.querySelectorAll<HTMLElement>('*')].find(
      (each) => each.scrollHeight > each.clientHeight + 40 && getComputedStyle(each).overflowY === 'auto',
    )!;
    pane.scrollTop = 200;
    const top = pane.scrollTop;
    expect(top).toBeGreaterThan(0);

    const more = { ...WORKER, usedTokens: WORKER.usedTokens + 9000, output: WORKER.output + 9000 };
    server.world.contexts![`as_${NAME}`] = more;
    // As if the time between two reads were over.
    const inTime = pastTheGap();
    playCoordinator(server, DETAIL_ID, (demo) => ({
      ...demo,
      work: {
        ...demo.work,
        workers: demo.work.workers.map((held) =>
          held.name === NAME ? { ...held, contextUsage: usageOf(more, new Date().toISOString()) } : held,
        ),
      },
    }));
    await waitFor(() => expect(dialog).toHaveTextContent('341,382 token')).finally(inTime);
    expect(server.contextReads).toHaveLength(2);
    for (const name of [/^工具说明/, /^Bash/])
      expect(within(dialog).getByRole('button', { name })).toHaveAttribute('aria-expanded', 'true');
    expect(pane.scrollTop).toBe(top);
  },
};

const counted = (state: Exclude<DeviceContext['state'], 'available'>, usedTokens: number | null = 332_382): DeviceContext => ({
  state,
  usedTokens,
  windowTokens: 1_000_000,
});

export const NothingToCount: Story = {
  name: '看不到明细的每种情形：写原因，Agent、模型和总数都在',
  play: async () => {
    const card = await openWorkerCard();
    const { contexts, answers } = server.world;
    const says = async (...words: (string | RegExp)[]) => {
      await userEvent.click(detailButton(card));
      const dialog = await detail();
      for (const each of words) await waitFor(() => expect(dialog).toHaveTextContent(each));
      expect(dialog).toHaveTextContent('Claude Code');
      expect(dialog).toHaveTextContent('opus-5-6');
      expect(dialog).toHaveTextContent('xhigh');
      expect(dialog).not.toHaveTextContent('哪些工具返回得多');
      return dialog;
    };
    const shut = async () => {
      await userEvent.keyboard('{Escape}');
      await closed();
    };
    const total = '332,382 token，占 33%';
    for (const [context, ...words] of [
      [counted('expired'), total, '明细已经清理', '会话结束 7 天后只保留总数。'],
      [counted('missing'), total, 'Atlas 上找不到这条会话', '只剩总数'],
      [counted('unsupported'), total, '看不到明细', 'Vibench 还不能给 Claude Code 的会话分类。'],
      [counted('empty', null), '还没有读数', '它下一次回应以后就会显示。'],
      [counted('compacted', null), '刚压缩完，还没有新的读数'],
    ] as [DeviceContext, ...string[]][]) {
      contexts![`as_${NAME}`] = context;
      await says(...words);
      await shut();
    }

    // Away: it comes by itself once the device is back.
    contexts![`as_${NAME}`] = WORKER;
    const device = server.world.devices.find(({ id }) => id === 'dev_local')!;
    server.setDevice(device, { online: false });
    const away = await says(total, '连不上 Atlas', '它连上以后会自动显示');
    const inTime = pastTheGap();
    server.setDevice(device, { online: true });
    await read(away).finally(inTime);
    await shut();

    answers.inspectContext = { fail: { status: 500, code: 'internal', message: '出错了' } };
    const failed = await says(total, '明细没有读出来');
    delete answers.inspectContext;
    await userEvent.click(within(failed).getByRole('button', { name: '再读一次' }));
    await read(failed);
  },
};

export const TotalOnly: Story = {
  name: '开工前那部分只有合计，写原因；没报的项不占位',
  parameters: { url: detailUrl('blog-draft-neon') },
  play: async () => {
    const card = await openWorkerCard('blog-draft-neon');
    await userEvent.click(detailButton(card));
    const agy = await detail('blog-draft-neon');
    await waitFor(() => expect(agy).toHaveTextContent('只有合计。Antigravity 不提供这部分的明细。'));
    expect(agy).not.toHaveTextContent('系统说明');
    await userEvent.keyboard('{Escape}');
    await closed('blog-draft-neon');

    server.world.contexts!['as_blog-draft-neon'] = { ...AGY, start: { tokens: 0, parts: [] }, output: AGY.output + AGY.start.tokens };
    await userEvent.click(detailButton(card));
    const none = await detail('blog-draft-neon');
    await read(none);
    expect(none).not.toHaveTextContent('开工前就占着的');
  },
};

export const TotalOnlyClaude: Story = {
  name: '没报明细的 Claude 会话：只有合计，换一条会话后通常就有',
  parameters: { world: { ...detailWorld(), contexts: { [`as_${NAME}`]: { ...TOTAL_ONLY, windowTokens: null } } } },
  play: async () => {
    await userEvent.click(detailButton(await openWorkerCard()));
    const dialog = await detail();
    await waitFor(() => expect(dialog).toHaveTextContent('这条会话没有报这部分的明细，换一条会话后通常就有。'));
  },
};

export const Phone: Story = {
  name: '手机：两处都能打开，返回键先关弹窗',
  globals: PHONE,
  play: async () => {
    const card = await openWorkerCard();
    nothingMore(card);
    await userEvent.click(detailButton(card));
    const dialog = await detail();
    await userEvent.click(await within(dialog).findByRole('button', { name: /^工具说明/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: /^Bash/ }));
    fits(dialog);
    await back();
    await closed();
    expect(await page().findByRole('dialog', { name: 'Worker 信息' })).toBeVisible();
  },
};

export const PhoneCoordinator: Story = {
  name: '手机：标题菜单里打开，返回键回到菜单',
  globals: PHONE,
  parameters: { url: detailUrl() },
  play: async () => {
    const menu = await openTitleMenu();
    nothingMore(menu);
    await userEvent.click(detailButton(menu));
    const dialog = await detail(/全文搜索/);
    await read(dialog);
    fits(dialog);
    await back();
    await closed(/全文搜索/);
    expect(await page().findByRole('dialog', { name: 'Coordinator 的菜单' })).toBeVisible();
  },
};
