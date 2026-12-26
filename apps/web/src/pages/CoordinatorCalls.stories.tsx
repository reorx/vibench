import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { VIEW_SETTINGS_KEY } from '@/features/coordinator/ViewSettings.tsx';
import { storyRouter } from '@/storybook/route.ts';
import { CALLS_ID, callsWorld } from '@/storybook/scenes/coordinator-calls.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// 工作页收起调用细节（kb/docs/coordinator/ui/02-work.md「展开和折叠」）：顶栏的按钮、点开一处、界面设置里的
// 同一个选项。场景照 2026-12-16「Coordinator 机制优化」的记录。滚动位置在 test/coordinator-call-fold.test.tsx。

const meta = {
  title: 'Coordinator/收起调用细节',
  id: 'coordinator-calls',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator(CALLS_ID), world: callsWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const button = (name: string | RegExp) => body().findByRole('button', { name });
const thread = () => body().findByRole('main', { name: 'Thread' });
/** What the Thread draws of single calls, the question cards aside. */
const calls = (root: HTMLElement) =>
  root.querySelectorAll('.th-row:is(.tool, .mk), .th-write:not(.th-calls), [data-call] > .th-row:not(.th-fold)');
/** A line's words, without the time it shows on hover. */
const words = (line: Element) => {
  const copy = line.cloneNode(true) as Element;
  for (const time of copy.querySelectorAll('time.tm')) time.remove();
  return copy.textContent;
};
const folds = (root: HTMLElement) => [...root.querySelectorAll('.th-fold')].map(words);
/** The folded line by its words; its name also has the time. */
const five = /^进行了 5 次调用/;
const saved = () => JSON.parse(localStorage.getItem(VIEW_SETTINGS_KEY) ?? '{}') as { calls?: boolean };
const startFolded = () => localStorage.setItem(VIEW_SETTINGS_KEY, JSON.stringify({ calls: false }));

const phone = (theme = 'light') => ({ viewport: { value: 'phone', isRotated: false }, theme });

export const DebugTools: Story = {
  name: 'Debug 逐个查看工具并把详情移到右栏',
  play: async () => {
    await userEvent.click(await button('界面设置'));
    await userEvent.click(await body().findByRole('checkbox', { name: 'Debug 模式' }));
    await userEvent.keyboard('{Escape}');
    const trigger = (await thread()).querySelector<HTMLButtonElement>('[data-inspect-call]');
    expect(trigger).toBeTruthy();
    await userEvent.click(trigger!);
    await userEvent.click(await button('在右侧查看'));
    await body().findByText(/调用参数/);
    expect(document.querySelector('.col.right')).toHaveAttribute('inert');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('.col.right')).not.toHaveAttribute('inert'));
  },
};
export const Work: Story = { tags: ['!test'], name: '自己走一遍 · 顶栏最右边收起，点一行展开一处' };

export const Folded: Story = {
  name: '收起后只剩调用的次数，话、交回、提问和回复都在；再展开和原来一样',
  play: async () => {
    const root = await thread();
    await button('收起调用细节');
    // ResizeObserver adds data-drawn independently of folding when the browser lays out a block.
    const markup = () => {
      const copy = root.querySelector('.th')!.cloneNode(true) as HTMLElement;
      for (const block of copy.children) block.removeAttribute('data-drawn');
      return copy.innerHTML;
    };
    const before = markup();
    expect(folds(root)).toEqual([]);

    await userEvent.click(await button('收起调用细节'));
    expect(calls(root)).toHaveLength(0);
    expect(folds(root)).toEqual([
      'agy-integration-plan进行了 3 次调用',
      '进行了 1 次调用',
      'recap-plan进行了 2 次调用',
      'sidebar-list-plan进行了 1 次调用',
      '进行了 5 次调用',
      '进行了 2 次调用',
      '进行了 1 次调用',
      '进行了 1 次调用',
      'agy-session-verify进行了 1 次调用',
    ]);
    for (const kept of [
      '锁下移到每个包的测试命令，单测速度保持现在',
      'T24 实测：原来的会话看不到新增工具，换会话后可调。',
      '已在全局 coordinator.yaml 的 guidelines 里加上工作流',
      '要不要把 design 角色的描述改得和新流程一致？',
      'Reopen 了，接着做',
      '处理中',
    ])
      expect(root).toHaveTextContent(kept);
    expect(saved().calls).toBe(false);

    await userEvent.click(await button('展开调用细节'));
    expect(markup()).toBe(before);
    expect(saved().calls).toBe(true);
  },
};

export const OneOpened: Story = {
  name: '收起后点一行只展开这一处，顶栏的按钮让各处归位',
  beforeEach: startFolded,
  play: async () => {
    const root = await thread();
    const line = await button(five);
    expect(calls(root)).toHaveLength(0);
    await userEvent.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'true');
    expect(line).toBeVisible();
    expect(within(root).getByText('create_task T34 · open_flag F3')).toBeVisible();
    expect(root.querySelectorAll('.th-fold[aria-expanded="true"]')).toHaveLength(1);
    await userEvent.click(await button('展开调用细节'));
    await userEvent.click(await button('收起调用细节'));
    expect(root.querySelectorAll('.th-fold[aria-expanded="true"]')).toHaveLength(0);
    await userEvent.click(await button(five));
  },
};

export const Settings: Story = {
  name: '界面设置里是同一个选项，改别的选项不丢它',
  play: async () => {
    const root = await thread();
    await userEvent.click(await button('收起调用细节'));
    await userEvent.click(await button('界面设置'));
    const choice = await body().findByRole('checkbox', { name: '显示调用细节' });
    expect(choice).not.toBeChecked();
    await userEvent.click(await body().findByRole('checkbox', { name: '显示工具调用' }));
    expect(saved()).toEqual({ calls: false, times: false, thought: true, tools: true, debug: false });
    await userEvent.click(choice);
    await waitFor(() => expect(folds(root)).toEqual([]));
    await userEvent.keyboard('{Escape}');
    await button('收起调用细节');
  },
};

export const Ended: Story = {
  name: '已经 End 的也能收起',
  parameters: { world: callsWorld({ ended: true }) },
  play: async () => {
    await userEvent.click(await button('收起调用细节'));
    await button(five);
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色，收起后展开一处',
  beforeEach: startFolded,
  globals: { ...meta.globals, theme: 'dark' },
  play: async () => userEvent.click(await button(five)),
};

export const Phone: Story = {
  name: '手机：顶栏没有这个按钮，在查看全局 → 界面设置里收起',
  globals: phone(),
  play: async () => {
    const root = await thread();
    expect(within(root).queryByRole('button', { name: '收起调用细节' })).toBeNull();
    await userEvent.click(await button('查看全局'));
    await userEvent.click(await button('界面设置'));
    await userEvent.click(await body().findByRole('checkbox', { name: '显示调用细节' }));
    await storyRouter.current!.navigate(-1);
    await userEvent.click(await button('关闭全局'));
    await userEvent.click(await button(five));
    expect(within(root).getByText('create_task T34 · open_flag F3')).toBeVisible();
    for (const element of document.querySelectorAll('.crd, .crd .scroll, .crd .center, .crd .head'))
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
  },
};

export const PhoneDark: Story = {
  tags: ['!test'],
  name: '手机，深色，收起后',
  beforeEach: startFolded,
  globals: phone('dark'),
};
