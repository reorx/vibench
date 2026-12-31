import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { worker, workerReply, workerTaskOp, workerWrite, working } from '@/storybook/coordinator/build.ts';
import { storyRouter } from '@/storybook/route.ts';
import { ISSUES_ID, issuesWorld } from '@/storybook/scenes/coordinator-issues.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Alongside the Router's calls, one Worker turn in a batch, one queued and one still working.
function groupedWorld() {
  const world = issuesWorld();
  const work = world.coordinators![0]!.demo.work;
  const session = { id: 'as_guide', n: 1, who: 'guide' };
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();
  work.entries = [
    ...work.entries.map((entry) => (entry.from === 'guide' ? { ...entry, session, turn: 1 } : entry)),
    { ...workerReply(14, at(10), 'guide', '建好了', { inBatch: 2 }), session, turn: 1 },
    { ...workerTaskOp(15, at(11), 'guide', 'drop_task', ['T1']), session, turn: 2 },
    { ...workerReply(16, at(12), 'guide', '不用再做了'), session, turn: 2 },
    {
      ...workerWrite(17, at(13), 'guide', 'comment_issue', { issue: 131, text: '正在复核' }, 'ok', ['#131']),
      session,
      turn: 3,
    },
  ];
  work.blocks = [...work.blocks, { n: 2, state: 'processing' }];
  work.workers = [worker('guide', working(at(13)), { role: 'reader', fullContext: true })];
  return world;
}

const meta = {
  title: 'Coordinator/Issue 操作',
  id: 'coordinator-issues',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(ISSUES_ID), world: groupedWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };

const where = () => storyRouter.current!.state.location.pathname;

/** The cards of the Thread, each with what it says, who did it, its title line and where it goes. */
function cards(thread: HTMLElement) {
  return [...thread.querySelectorAll<HTMLElement>('.th-issue')].map((card) => ({
    card,
    who: card.querySelector('.who')?.textContent ?? null,
    words: card.querySelector('.t')!.firstChild!.textContent,
    sub: card.querySelector('.issue-title')?.textContent ?? null,
    opens: card.tagName === 'BUTTON' && card.getAttribute('aria-haspopup') === 'dialog',
  }));
}

async function thread(canvasElement: HTMLElement) {
  const found = await within(canvasElement).findByRole('main', { name: 'Thread' }, LONG);
  // The project's Issues are read beside the Thread: the buttons appear once they are here.
  await waitFor(() => expect(found.querySelector('button.th-issue')).not.toBeNull(), LONG);
  return found;
}

export const Cards: Story = {
  name: 'Issue 和 Task 操作跟着交回，回合中的在末尾，点 Issue 开弹窗',
  play: async ({ canvasElement }) => {
    const shown = await thread(canvasElement);
    expect(cards(shown).map(({ card: _, ...rest }) => rest)).toEqual([
      // In the block, one after another: each its own card, in the order they were made.
      { who: null, words: '读了 #123', sub: 'Issue 全文搜索', opens: true },
      { who: null, words: '读了 #123 的 plan/v1', sub: 'Issue 全文搜索', opens: true },
      { who: null, words: '在 #123 留了评论', sub: 'Issue 全文搜索', opens: true },
      { who: null, words: '建了 #130', sub: '手机版的通知', opens: true },
      // Outside any block, on an Issue deleted since: the card stays, without a link.
      { who: null, words: '读了 #77', sub: '这个 Issue 已删除', opens: false },
      // A Worker's writes: its name, then the same words.
      { who: 'guide', words: '在 #123 留了评论', sub: 'Issue 全文搜索', opens: true },
      { who: 'guide', words: '建了 #131', sub: '搜索结果的高亮', opens: true },
      { who: 'guide', words: '在 #131 留了评论', sub: '搜索结果的高亮', opens: true },
    ]);

    // Listing the Issues names none: it stays a tool line. A refused call stays one too, marked.
    const tools = [...shown.querySelectorAll('.th-row.tool')].map((row) => {
      const copy = row.cloneNode(true) as Element;
      for (const time of copy.querySelectorAll('time.tm')) time.remove();
      return copy.textContent;
    });
    expect(tools).toEqual(['list_issues', 'comment_issue（被拒绝）', 'guidecreate_issue（被拒绝）']);
    const anchors = (root: Element) =>
      [...root.querySelectorAll<HTMLElement>('[data-anchor]')].map((el) => Number(el.dataset.anchor));
    const batch = shown.querySelector('[data-block="2"] .th-batch')!;
    expect(anchors(batch)).toEqual([10, 11, 13, 14]);
    expect(anchors(shown.querySelector('[aria-label="排着"]')!)).toEqual([15, 16]);
    expect(anchors(shown).at(-1)).toBe(17);
    expect(within(shown).getByText('回合中').closest('[data-anchor]')?.getAttribute('data-anchor')).toBe('17');
    expect(batch.textContent).toContain('建了 T1');
    expect(within(shown).getByText('不做 T1')).toBeInTheDocument();
    const rect = (seq: number) => shown.querySelector(`[data-anchor="${seq}"]`)!.getBoundingClientRect();
    expect(rect(10).height).toBe(28);
    expect(rect(11).top - rect(10).bottom).toBe(2);
    expect(rect(14).top - rect(13).bottom).toBe(2);
    expect(rect(10).left - rect(14).left).toBe(26);

    // Keep the Thread mounted and return focus to the action.
    await userEvent.click(within(shown).getByText('建了 #130'));
    const dialog = await within(document.body).findByRole('dialog', { name: 'Issue #130' });
    expect(where()).toBe(paths.coordinator(ISSUES_ID));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(cards(shown)[3]!.card).toHaveFocus());
  },
};

/** The phone: the Thread is the same; one back closes the dialog. */
export const Phone: Story = {
  name: '手机只写操作，点进 Issue 再返回 Thread',
  globals: { viewport: { value: 'screen', isRotated: false } },
  parameters: {
    viewport: {
      options: { screen: { name: '手机', styles: { width: '375px', height: '812px' }, type: 'mobile' } },
    },
  },
  play: async ({ canvasElement }) => {
    const shown = await thread(canvasElement);
    const drawn = cards(shown);
    expect(drawn.map(({ who, words }) => (who ? `${who} ${words}` : words))).toEqual([
      '读了 #123',
      '读了 #123 的 plan/v1',
      '在 #123 留了评论',
      '建了 #130',
      '读了 #77',
      'guide 在 #123 留了评论',
      'guide 建了 #131',
      'guide 在 #131 留了评论',
    ]);
    // Nothing runs past the screen's edge.
    for (const { card, opens } of drawn) {
      expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(375);
      if (opens) expect(card.querySelector('.issue-title')).not.toBeVisible();
      expect(card.getBoundingClientRect().height).toBe(28);
    }
    expect(within(shown).getByText('这个 Issue 已删除')).toBeVisible();

    const guide = drawn.find(({ who, words }) => who === 'guide' && words === '在 #123 留了评论')!.card;
    guide.scrollIntoView({ block: 'center' });
    // Expanding the next link's tap area must not steal the bottom of this one.
    const rect = guide.getBoundingClientRect();
    expect(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 1)?.closest('button')).toBe(guide);
    await userEvent.click(guide);
    const dialog = await within(document.body).findByRole('dialog', { name: 'Issue #123' });
    expect(storyRouter.current!.state.location.search).toBe('?issue=123');

    await storyRouter.current!.navigate(-1);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(where()).toBe(paths.coordinator(ISSUES_ID)));
    const again = await thread(canvasElement);
    expect(cards(again).map(({ words }) => words)).toContain('建了 #131');
  },
};
