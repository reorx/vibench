import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { storyRouter } from '@/storybook/route.ts';
import { sync } from '@/storybook/runtime.ts';
import { FIRST_WORDS, SEARCH_ID, searchWorld } from '@/storybook/scenes/coordinator-search.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

// 搜索消息（kb/docs/coordinator/ui/02-work.md「搜索消息」）：在整个历史里找一句话并跳过去。场景里要找的话都在
// 打开时还没读到的那一段。搜索的规则在 lib/coordinator-search.ts 的测试和假 Server 的对照测试里，这里只看页面走得通。

const meta = {
  title: 'Coordinator/搜索消息',
  id: 'coordinator-search',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator(SEARCH_ID), world: searchWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = () => within(document.body);
const click = async (name: string | RegExp) => userEvent.click(await body().findByRole('button', { name }));
const box = () => body().findByRole('searchbox', { name: '搜索消息' });
const scope = (name: string) => body().findByRole('radio', { name: new RegExp(`^${name}`) });
const results = () => body().queryAllByRole('option');
const lit = () => document.querySelector<HTMLElement>('.th [data-lit]');
const original = () => body().queryByRole('dialog', { name: '搜到的原文' });
/** The words marked in the Thread. */
const inThread = () => [...(CSS.highlights.get('found') ?? [])].map(String);
/** Whether the first word marked in the original is inside what is seen of it. */
const markSeen = () => {
  const view = original()!.querySelector('.words')!.getBoundingClientRect();
  const first = original()!.querySelector('mark')!.getBoundingClientRect();
  return first.top >= view.top && first.bottom <= view.bottom;
};
/** On the desktop: opened, these words looked for in this scope, and the one result there is. */
async function find(words: string, where?: string) {
  await click('搜索消息');
  if (where) await userEvent.click(await scope(where));
  await userEvent.type(await box(), words);
  await waitFor(() => {
    expect(document.querySelector('.find-list.found')).not.toBeNull();
    expect(results()).toHaveLength(1);
  });
  return results()[0]!;
}

export const Walk: Story = { tags: ['!test'], name: '自己走一遍 · 点「搜索消息」' };

export const InReply: Story = {
  name: '切到「全部消息」搜一个词：跳到没读过的长回复，字标黄，滚到看得见',
  play: async () => {
    await click('搜索消息');
    expect(await scope('我的消息')).toBeChecked();
    // The latest is at the top.
    await waitFor(() => expect(results().length).toBeGreaterThan(3));
    expect(results().at(-1)).toHaveTextContent(FIRST_WORDS);
    await userEvent.click(await scope('全部消息'));
    expect(await box()).toHaveFocus();
    await userEvent.type(await box(), '反向代理');
    await waitFor(() => expect(results()).toHaveLength(1));
    expect(results()[0]).toHaveTextContent('Coordinator回复');
    expect(within(results()[0]!).getByText('反向代理', { selector: 'mark' })).toBeInTheDocument();
    expect(sync.coordinators.thread(SEARCH_ID).segments[0]!.from).toBeGreaterThan(100);
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(lit()).toHaveAttribute('data-anchor', '4'));
    await waitFor(() => expect(inThread()).toEqual(['反向代理']));
    const [first] = [...CSS.highlights.get('found')!] as Range[];
    const view = document.querySelector('.th-scroll')!.getBoundingClientRect();
    expect(first!.getBoundingClientRect().top).toBeGreaterThan(view.top);
    expect(first!.getBoundingClientRect().bottom).toBeLessThan(view.bottom);
    expect(original()).toBeNull();
  },
};

export const UnderLine: Story = {
  name: 'Worker 的交回只画一行：下面浮出原文，按 Esc 收起；跳走后再打开还是刚才的结果，回到最新就清空',
  play: async () => {
    await userEvent.click(await find('灰度发布', '发给我的'));
    await waitFor(() => expect(original()).not.toBeNull());
    expect(lit()).toHaveTextContent('首页和目录页都好了');
    expect(original()).toHaveTextContent('docs-site交回 T1');
    expect(original()).toHaveTextContent('- 手机上目录收在左上角');
    expect(within(original()!).getByText('灰度发布', { selector: 'mark' })).toBeInTheDocument();
    // Far down in it: the card opens at the words.
    await waitFor(() => expect(markSeen()).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(original()).toBeNull());
    await click('「灰度发布」的结果');
    expect(await box()).toHaveValue('灰度发布');
    expect(await scope('发给我的')).toBeChecked();
    expect(results()[0]).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Escape}');
    await click('回到最新');
    await click('搜索消息');
    expect(await box()).toHaveValue('');
    expect(await scope('我的消息')).toBeChecked();
  },
};

export const DirectTalk: Story = {
  name: '在 Worker 会话里说的话：落到「你开始和 docs-site 直接谈」，下面写着那一句，能打开它的会话',
  play: async () => {
    const said = await find('侧边栏的字', '全部消息');
    expect(said).toHaveTextContent('你在 docs-site 的会话里说');
    await userEvent.click(said);
    await waitFor(() => expect(original()).toHaveTextContent('侧边栏的字再大一号'));
    expect(lit()).toHaveTextContent('你开始和 docs-site 直接谈');
    await click('打开 docs-site 的会话');
    await waitFor(() => expect(original()).toBeNull());
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?worker=docs-site&workerSession=1'));
  },
};

export const InSession: Story = {
  name: 'Worker 在会话里写的中间文字：跳到那一回合的交回，下面写着整段；回合还没有交回的直接打开它的会话',
  play: async () => {
    const wrote = await find('二元切分', '全部消息');
    expect(wrote).toHaveTextContent('docs-site在自己的会话里写的');
    expect(wrote).toHaveTextContent('点了跳到这一回合的交回');
    await userEvent.click(wrote);
    await waitFor(() => expect(original()).toHaveTextContent('先看旧文档的目录'));
    expect(lit()).toHaveTextContent('首页和目录页都好了');
    expect(original()).toHaveTextContent('不用装词典');
    await waitFor(() => expect(markSeen()).toBe(true));
    await click('打开 docs-site 的会话');
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?worker=docs-site&workerSession=1'));
    await click('回到最新');
    await userEvent.click(await find('游标的写法', '全部消息'));
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?worker=search-api&workerSession=1'));
    expect(original()).toBeNull();
  },
};

export const Folded: Story = {
  name: '折着的长消息展开；提交 Artifact 落到那一回合的交回；选项里的字不在组卡上，浮出原文',
  play: async () => {
    await userEvent.click(await find('证书再过九天', '发给我的'));
    await waitFor(() => expect(inThread()).toEqual(['证书再过九天']));
    expect(lit()!.querySelector('.more')).toHaveAttribute('aria-expanded', 'true');
    await click('回到最新');
    await userEvent.click(await find('首页截图', '全部消息'));
    await waitFor(() => expect(lit()).toHaveTextContent('首页和目录页都好了'));
    await waitFor(() => expect(inThread()).toEqual(['首页截图']));
    expect(original()).toBeNull();
    await click('回到最新');
    await userEvent.click(await find('备案', '全部消息'));
    await waitFor(() => expect(original()).toHaveTextContent('要多等备案'));
    expect(lit()).toHaveTextContent('文档站用哪个域名？');
  },
};

export const NotHere: Story = {
  name: '「我的消息」里没有的词：写明这里没有，一点换到「全部消息」；哪里都没有时直说',
  play: async () => {
    await click('搜索消息');
    await userEvent.type(await box(), '反向代理');
    await userEvent.click(await body().findByRole('button', { name: '看「全部消息」里的 1 条' }));
    await waitFor(() => expect(results()).toHaveLength(1));
    expect(await scope('全部消息')).toBeChecked();
    await userEvent.type(await box(), ' 登录页');
    await body().findByText(/整个历史里都没有/);
    expect(document.querySelector('.find-none')).toHaveTextContent('可以少写一个词');
  },
};

export const Failed: Story = {
  name: '没有搜成：写明原因，能再试',
  parameters: {
    world: {
      ...searchWorld(),
      answers: { searchCoordinator: { fail: { status: 500, code: 'internal_error', message: '读取失败' } } },
    },
  },
  play: async () => {
    await click('搜索消息');
    expect(await body().findByRole('alert')).toHaveTextContent('没有搜成：');
    await body().findByRole('button', { name: '再试一次' });
  },
};

export const Ended: Story = {
  name: '已经 end 的也能搜',
  parameters: { world: searchWorld({ ended: true }) },
  play: async () => {
    await userEvent.click(await find('反向代理', '全部消息'));
    await waitFor(() => expect(inThread()).toEqual(['反向代理']));
  },
};

export const Phone: Story = {
  name: '手机：从标题菜单打开，选一条后收起并跳过去；标签回到结果，× 结束这次搜索',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async () => {
    const menu = async () => {
      await click(/^文档站和全文搜索/);
      await click('搜索消息');
    };
    await menu();
    await waitFor(() => expect(results().length).toBeGreaterThan(3));
    expect(await box()).not.toHaveFocus();
    await userEvent.click(await scope('全部消息'));
    await userEvent.type(await box(), '静态导出');
    await waitFor(() => expect(results()).toHaveLength(1));
    await userEvent.click(results()[0]!);
    await waitFor(() => expect(body().queryByRole('searchbox')).toBeNull());
    await waitFor(() => expect(original()).toHaveTextContent('用 Astro 搭，首页放搜索框。'));
    await click('回到「静态导出」的搜索结果');
    expect(await box()).toHaveValue('静态导出');
    await waitFor(() => expect(document.querySelector('.find-row.seen')).not.toBeNull());
    await click('关闭');
    await click('结束这次搜索');
    expect(body().queryByRole('button', { name: '回到「静态导出」的搜索结果' })).toBeNull();
    await menu();
    expect(await box()).toHaveValue('');
  },
};
