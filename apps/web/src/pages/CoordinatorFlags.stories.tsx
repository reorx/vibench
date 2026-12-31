import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import type { CoordinatorFlag } from '@/lib/api/types.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { sidebarParts } from '@/storybook/sidebar-parts.ts';
import { FLAGS_ID, flagsWorld, LEFT } from '@/storybook/scenes/coordinator-flags.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// 「已处理」 on a Flag (kb/plans/2026-12-24-flag-handled/index.md).

const size = (width: number, height: number, type: 'mobile' | 'desktop', theme = 'light') => ({
  globals: { viewport: { value: 'screen', isRotated: false }, theme },
  parameters: {
    url: paths.coordinator(FLAGS_ID),
    viewport: { options: { screen: { name: 'x', styles: { width: width + 'px', height: height + 'px' }, type } } },
  },
});
const desk = size(1360, 860, 'desktop');
const phone = size(390, 844, 'mobile');
const at = <T extends typeof desk>(held: T, search: string) => ({
  ...held,
  parameters: { ...held.parameters, url: paths.coordinator(FLAGS_ID) + search },
});

const meta = {
  title: 'Coordinator/Flag 报告已处理',
  id: 'coordinator-flags',
  component: CoordinatorPage,
  parameters: { world: flagsWorld(), rails: ['components'] },
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-flag=${id}]`)!;
const dialog = (name = 'Flag F13') => body().findByRole('dialog', { name });
const gone = () => waitFor(() => expect(body().queryByRole('dialog')).toBeNull());
const height = (dialog: HTMLElement) => dialog.querySelector('footer')!.getBoundingClientRect().height;
const change = (fields: Partial<CoordinatorFlag>) =>
  playCoordinator(server, FLAGS_ID, (demo) => ({
    ...demo,
    work: { ...demo.work, flags: demo.work.flags.map((held) => (held.n === 13 ? { ...held, ...fields } : held)) },
  }));
const sends = () =>
  server.coordinatorWrites.filter(({ call }) => call === 'send').map(({ text, handled }) => [handled, text]);

export const Report: Story = {
  name: '没发出去就留在原处，再点一次发出；左栏换字，侧栏少一件，再打开看得到报告',
  ...at(desk, '?flag=13'),
  play: async ({ canvasElement }) => {
    const side = sidebarParts(canvasElement);
    const details = await dialog();
    const note = within(details).getByRole('textbox', { name: '附言' });
    expect(note).toHaveAttribute('placeholder', '附言（可选）');
    const before = height(details);
    server.world.answers.sendCoordinatorMessage = {
      fail: { status: 0, code: 'network_error', message: '连不上主机' },
    };
    await userEvent.type(note, '前两步都好。{Enter}第 3 步没找到按钮，**没做**');
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(await within(details).findByRole('alert')).toHaveTextContent('不确定送到没有：连不上主机');
    expect(note).toHaveValue('前两步都好。\n第 3 步没找到按钮，**没做**');
    delete server.world.answers.sendCoordinatorMessage;
    await userEvent.click(within(details).getByRole('button', { name: '已处理' }));
    await gone();
    const bubble = [...document.querySelectorAll<HTMLElement>('.ub')].at(-1)!;
    expect(bubble).toHaveTextContent('已处理 F13 在 Safari 和 iPhone 上各试一次新查看器');
    expect(bubble).toHaveTextContent('第 3 步没找到按钮，**没做**');
    expect(row('F13')).toHaveTextContent('已报告处理 · 等 Coordinator 确认');
    expect(row('F13').querySelector('.amber')).toBeNull();
    await userEvent.click(row('F13'));
    const again = await dialog();
    expect(again).toHaveTextContent('已报告处理');
    expect(again).toHaveTextContent(/\d\d:\d\d 报告了已处理，等 Coordinator 确认/);
    expect(height(again)).toBe(before);
    await userEvent.click(within(again).getByRole('button', { name: '看这条消息' }));
    await gone();
    await userEvent.click(side.tab('waits'));
    await side.wait('中文分词用 FTS5 trigram');
    expect(side.asks().join()).not.toContain('各试一次新查看器');
  },
};

export const Verifying: Story = {
  name: '不写附言带上默认的一句；正在验证；写明还差什么以后又能报；关闭后没有这一行',
  ...desk,
  play: async () => {
    await body().findByRole('main', { name: 'Thread' });
    await waitFor(() => expect(row('F13')).toBeTruthy());
    await userEvent.click(row('F13'));
    await userEvent.click(within(await dialog()).getByRole('button', { name: '已处理' }));
    await gone();
    expect(sends()).toEqual([['F13', '']]);
    expect([...document.querySelectorAll('.ub')].at(-1)).toHaveTextContent('请先验证一下，再决定要不要关。');
    const entry = 6;
    change({ reported: { entry, at: new Date().toISOString(), checking: true } });
    await waitFor(() => expect(row('F13')).toHaveTextContent('已报告处理 · Coordinator 正在验证'));
    await userEvent.click(row('F13'));
    const details = await dialog();
    expect(details).toHaveTextContent('报告了已处理，Coordinator 正在验证');
    change({ reported: null, state: LEFT, impact: '前两步过了，只剩 iPhone 那一步。' });
    await within(details).findByRole('button', { name: '已处理' });
    expect(details).toHaveTextContent('挡着工作');
    change({ status: 'closed' });
    await waitFor(() => expect(details.querySelector('footer')).toBeNull());
  },
};

export const Phone: Story = {
  name: '手机：卡片底部的「已处理」一直在，弹出层里写附言，发完一起收起',
  ...at(phone, '?flag=13'),
  play: async () => {
    const done = await body().findByRole('button', { name: '已处理' });
    const seen = done.getBoundingClientRect();
    expect(done.contains(document.elementFromPoint(seen.x + seen.width / 2, seen.y + seen.height / 2))).toBe(true);
    expect(document.querySelector('.mob-flag')).toHaveTextContent('Mac 的 Safari：打开 A9-1');
    await userEvent.click(done);
    const sheet = await dialog('F13 已处理');
    // No keyboard comes up by itself.
    expect(within(sheet).getByRole('textbox', { name: '附言' })).not.toHaveFocus();
    await storyRouter.current!.navigate(-1);
    await gone();
    await userEvent.click(await body().findByRole('button', { name: '已处理' }));
    await userEvent.click(within(await dialog('F13 已处理')).getByRole('button', { name: '发给 Coordinator' }));
    await gone();
    await waitFor(() => expect(document.querySelector('.mob-flag')).toBeNull());
    expect(storyRouter.current!.state.location.search).toBe('');
    expect(document.querySelector('.mob-strip')).not.toHaveTextContent('F13');
    expect(sends()).toEqual([['F13', '']]);
  },
};

export const PhoneDetails: Story = {
  name: '手机：从文字里的编号打开的详情，底部一行一样能报',
  ...phone,
  play: async () => {
    const [named] = await body().findAllByRole('button', { name: '查看 F13' });
    await userEvent.click(named!);
    const details = await dialog();
    expect(within(details).getByRole('textbox', { name: '附言' })).toHaveAttribute('placeholder', '附言（可选）');
    await userEvent.click(within(details).getByRole('button', { name: '已处理' }));
    await gone();
    expect(sends()).toEqual([['F13', '']]);
  },
};

export const Shelf: Story = {
  name: '搁置后只有旗子变灰，详情和对话都能取消',
  ...at(desk, '?flag=13'),
  play: async () => {
    const first = await dialog();
    const before = height(first);
    expect(first).toHaveTextContent('已处理：不写附言会请 Coordinator 先验证');
    await userEvent.click(within(first).getByRole('button', { name: '搁置' }));
    await gone();
    const line = await body().findByText(/你搁置了 F13/);
    expect(row('F13').querySelector('.ico.amber')).toBeNull();
    expect(row('F13').querySelector('.amber')).toHaveTextContent('挡着工作');
    expect(row('F15').querySelector('.ico.amber')).not.toBeNull();
    await userEvent.click(within(line).getByRole('button', { name: '取消搁置' }));
    await waitFor(() => expect(row('F13').querySelector('.ico.amber')).not.toBeNull());
    await userEvent.click(row('F13'));
    const next = await dialog();
    await userEvent.type(within(next).getByRole('textbox'), '明天再说');
    await userEvent.click(within(next).getByRole('button', { name: '搁置' }));
    await gone();
    expect([...document.querySelectorAll('.ub')].at(-1)).toHaveTextContent('明天再说');
    await userEvent.click(row('F13'));
    const held = await dialog();
    expect(held).toHaveTextContent('搁置了，不在「等你处理」里');
    expect(height(held)).toBe(before);
    await userEvent.click(within(held).getByRole('button', { name: '取消搁置' }));
    await within(held).findByRole('button', { name: '搁置' });
  },
};

export const PhoneShelf: Story = {
  name: '手机卡片点编号能看详情，搁置后轮到没有挡住工作的 Flag',
  ...at(phone, '?flag=13'),
  play: async () => {
    const button = await body().findByRole('button', { name: '搁置' });
    const card = button.closest('.mob-flag') as HTMLElement;
    const rect = button.getBoundingClientRect();
    expect(button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))).toBe(true);
    await userEvent.click(within(card).getByRole('button', { name: '查看 F13' }));
    await dialog();
    await userEvent.keyboard('{Escape}');
    await gone();
    await userEvent.click(await body().findByRole('button', { name: '搁置' }));
    const next = await body().findByRole('button', { name: '查看 F15' });
    expect(next.closest('.mob-flag')).not.toHaveTextContent('已阻塞');
    await body().findByText(/你搁置了 F13/);
  },
};

export const PhoneShelfWithNote: Story = {
  name: '手机从编号打开详情，写附言搁置后也换到下一张卡片',
  ...at(phone, '?flag=13'),
  play: async () => {
    const card = (await body().findByRole('button', { name: '搁置' })).closest('.mob-flag') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: '查看 F13' }));
    const details = await dialog();
    await userEvent.type(within(details).getByRole('textbox'), '明天再说');
    await userEvent.click(within(details).getByRole('button', { name: '搁置' }));
    await gone();
    await body().findByRole('button', { name: '查看 F15' });
    expect([...document.querySelectorAll('.ub')].at(-1)).toHaveTextContent('明天再说');
  },
};

/** The states as they stand, for looking at them. */
export const Details: Story = { tags: ['!test'], name: '详情（电脑）', ...at(desk, '?flag=13') };
export const Card: Story = { tags: ['!test'], name: '卡片（手机）', ...at(phone, '?flag=13') };
export const Dark: Story = {
  tags: ['!test'],
  name: '详情（深色）',
  ...at(size(1360, 860, 'desktop', 'dark'), '?flag=13'),
};
