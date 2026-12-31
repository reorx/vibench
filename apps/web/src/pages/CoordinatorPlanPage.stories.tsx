import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { server } from '@/storybook/runtime.ts';
import { BUNDLES_ID, bundlesWorld } from '@/storybook/scenes/coordinator-artifacts.ts';
import {
  CHECK,
  CLEARED,
  MADE,
  PLANS_ID,
  plansWorld,
  QUIET,
  REVISED,
  SEARCH,
  SQLITE,
} from '@/storybook/scenes/coordinator-plan-page.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Plan pages (kb/docs/coordinator/ui/02-work.md「方案页」), and annotations in the Markdown files that came along with
// an Artifact (「写意见」), through the app's routes and data layer, on the desktop and the phone. The rest of the viewer
// is told by the stories of the acceptance pages and of the annotations.

const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: 'Coordinator/方案页',
  id: 'coordinator-plan-page',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(PLANS_ID), world: plansWorld('all'), rails: ['components'] },
  globals: wide,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Work: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 七页都在：三份例子、改过的一版、没有要你看的、已清理的和照它做完的结果',
};

const LONG = { timeout: 4000 };
const body = within(document.body);
const INDEX = 'plan/index.md';
const THREAD = 'plan/thread-search.md';
/** Both files of the plan say it. */
const SAME = '按原文找连续的字，不分词，英文不分大小写';

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])')!;
const viewer = (id: string) =>
  waitFor(() => {
    const found = dialog();
    expect(found).toHaveTextContent(id);
    expect(found.querySelector('.ap-main')).toBeVisible();
    expect(found.querySelector('.measuring')).toBeNull();
    return found;
  }, LONG);
const noViewer = () => waitFor(() => expect(dialog()).toBeNull(), LONG);
const row = (id: string) => {
  const found = document.querySelector<HTMLElement>(`[data-artifact="${id.split('-')[0]}"]`);
  expect(found).not.toBeNull();
  return found!;
};
const open = async (id: string) => {
  await userEvent.click(await waitFor(() => row(id), LONG));
  return viewer(id);
};
const shut = async (page: HTMLElement) => {
  await userEvent.click(within(page).getByRole('button', { name: '关闭' }));
  await noViewer();
};
const item = (page: HTMLElement, id: string) => page.querySelector<HTMLElement>(`[data-item="${id}"]`)!;
/** The page from top to bottom: the lines over the groups, and the items by their IDs. */
const told = (page: HTMLElement) =>
  [...page.querySelectorAll<HTMLElement>('.ap-group, .ap-item')].map(
    ({ dataset, textContent }) => dataset.item ?? textContent,
  );
const strip = (page: HTMLElement) => page.querySelector<HTMLElement>('.rv-ask')!;
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');
/** Of the file shown: those looked at before are there still, out of sight. */
const marks = () => document.querySelectorAll('.r6o-span-highlight-layer .r6o-annotation:not([hidden] *)');

/** The file that came along is drawn, and the page behind it is out of sight. */
const reading = (heading: string) =>
  waitFor(() => {
    expect(within(dialog()).getByRole('heading', { level: 1, name: heading })).toBeVisible();
    const page = dialog().querySelector('.ap-main');
    if (page) expect(page).not.toBeVisible();
  }, LONG);
const INDEX_HEADING = '消息搜索：「我的消息」改成搜整个历史的入口';
const THREAD_HEADING = '一期：在 Thread 里搜';
const wholePlan = async () => {
  await userEvent.click(within(dialog()).getByRole('button', { name: '查看详细 spec' }));
  await reading(INDEX_HEADING);
};
const back = (to: string) => userEvent.click(within(dialog()).getByRole('button', { name: to === '方案' ? '返回方案' : `返回 ${to}` }));

/** Selects a passage as the browser does: a press, the selection, the release; then writes on it. */
async function annotate(quote: string, words: string) {
  const text = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('.an-text:not([hidden] *) > div');
    expect(found).toHaveTextContent(quote);
    return found!;
  }, LONG);
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode() as Text;
  while (!node.data.includes(quote)) node = walker.nextNode() as Text;
  const from = node.data.indexOf(quote);
  node.parentElement!.scrollIntoView({ block: 'center' });
  fireEvent.pointerDown(node.parentElement!, { button: 0 });
  document.getSelection()!.setBaseAndExtent(node, from, node, from + quote.length);
  await waitFor(() => expect(document.getSelection()!.toString()).toBe(quote));
  fireEvent.pointerUp(node.parentElement!, { button: 0 });
  await userEvent.click(
    await waitFor(() => {
      const pick = document.querySelector<HTMLElement>('.an-pick');
      expect(pick).not.toBeNull();
      return pick!;
    }, LONG),
  );
  await userEvent.type(await body.findByRole('textbox', { name: '批注' }, LONG), words);
  await userEvent.click(body.getByRole('button', { name: '保存批注' }));
  await waitFor(() => expect(document.querySelector('.an-editor, .an-sheet')).toBeNull(), LONG);
}
const say = async (page: HTMLElement, id: string, words: string) => {
  await userEvent.click(within(item(page, id)).getByRole('button', { name: /提意见$/ }));
  await userEvent.type(await body.findByRole('textbox', { name: '对这一项的意见' }, LONG), words);
  await userEvent.click(body.getByRole('button', { name: '保存意见' }));
};

export const Examples: Story = {
  name: '三份例子：还没开始做、要你看哪几项；空心圈；现在和做完以后；没把握的摊开，这次不做的点开；没有要你看也没有没把握的',
  play: async () => {
    expect(await waitFor(() => within(row(SEARCH)).getByRole('img', { name: '方案' }), LONG)).toBeVisible();
    expect(row(SEARCH)).not.toHaveTextContent('另带');
    let page = await open(SEARCH);
    expect(strip(page)).toHaveClass('on');
    expect(strip(page)).toHaveTextContent('方案还没开始做，等你批准要你看 3 项结果从新到旧排，最新的在最上面 · ');
    expect(told(page)).toEqual([
      'C1',
      '先替你选好的，要改就写意见。点 LGTM 是同意这一整页',
      'C4',
      'C5',
      'C6',
      '另外还会做的',
      'C2',
      'C3',
      'C7',
      'C8',
      'C9',
      'C10',
    ]);
    for (const each of page.querySelectorAll<HTMLElement>('[data-item]'))
      expect(each.querySelector('.head .id')).toHaveTextContent(new RegExp(`^${each.dataset.item}$`));
    expect(item(page, 'C1')).toHaveTextContent('现在只列你发过的话和回答');
    expect(item(page, 'C1')).toHaveTextContent('做完以后');
    expect(within(item(page, 'C1')).getByRole('img', { name: '会做' })).toBeVisible();
    expect(page.querySelector('.tick')).toBeNull();
    expect(item(page, 'C7')).toHaveTextContent('不用的话，几千条历史它只能一页页翻');
    expect(item(page, 'C9')).toHaveTextContent('看说明');
    expect(item(page, 'C3')).toHaveTextContent('看例子');
    await shut(page);

    page = await open(CHECK);
    expect(strip(page)).toHaveTextContent('还没开始做，等你批准要你看 3 项');
    await shut(page);
    page = await open(SQLITE);
    expect(strip(page)).toHaveTextContent('还没开始做，等你批准要你看 2 项');
    await shut(page);

    page = await open(QUIET);
    expect(strip(page)).not.toHaveClass('on');
    expect(strip(page)).toHaveTextContent('还没开始做，等你批准没有要你判断的。点 LGTM 是同意照这一页做');
    expect(told(page)).toEqual(['C1', '另外还会做的', 'C2', '没把握Worker 说没有', 'C3']);
  },
};

export const Revised: Story = {
  name: '改过的一版：你提过意见的项在最前，写着「你上次说」，对 spec 说的写明是哪一段；清理过的只剩文字，spec 也说已清理',
  play: async () => {
    let page = await open(REVISED);
    expect(told(page)).toEqual([
      'C2',
      'C1',
      '先替你选好的，要改就写意见。点 LGTM 是同意这一整页',
      'C5',
      '另外还会做的',
      'C4',
      '没把握Worker 说没有',
    ]);
    expect(item(page, 'C2')).toHaveTextContent('你上次说：10 分钟太短，编译都不止，30 分钟吧。');
    const quotes = [...page.querySelectorAll('.ap-main > .ap-quote')].map(({ textContent }) => textContent);
    expect(quotes).toEqual([
      '你上次说：只要手机上有通知，网页上先不弹。',
      '你上次说：跑测试的时候单独算。说的是 spec 里的这一段：10 分钟没有新的输出，就算没动静',
      '你上次说：这个不要。说的是 C3「网页开着时再弹一个提示」。这一版没有写到它。',
    ]);
    // The version before keeps its words, on the colour of an older one.
    await userEvent.click(within(page).getByRole('button', { name: /^正在看 A12-2/ }));
    await userEvent.click(await body.findByRole('menuitemradio', { name: /A12-1/ }, LONG));
    // Until the menu has faded out, the viewer under it is hidden from the roles.
    await waitFor(() => expect(body.queryByRole('menu')).toBeNull(), LONG);
    await waitFor(() => expect(strip(page)).toHaveClass('old'), LONG);
    expect(strip(page)).toHaveTextContent('方案旧版');
    await shut(page);

    await userEvent.click(body.getByRole('button', { name: /显示其余/ }));
    page = await open(CLEARED);
    expect(item(page, 'C1')).toHaveTextContent('现在图已清理做完以后图已清理');
    // A plan they agreed to, and made: it is not a result for that, and says which file is.
    expect(strip(page)).toHaveTextContent(/^方案你.+ 批准了/);
    expect(strip(page)).toHaveTextContent('要你看 1 项');
    expect(strip(page)).toHaveTextContent(`做完的结果 ${MADE}`);
    expect(strip(page)).not.toHaveClass('on');
    await userEvent.click(within(page).getByRole('button', { name: '查看详细 spec' }));
    await waitFor(() => expect(within(page).getByText(/^内容已在.*清理$/)).toBeVisible(), LONG);
    expect(page).not.toHaveTextContent('原文件在');
    await back('方案');
    await viewer(CLEARED);
    await userEvent.click(within(strip(page)).getByRole('button', { name: `打开 ${MADE}` }));
    await waitFor(() => expect(dialog().querySelector('.rv-head')).toHaveTextContent(MADE), LONG);
    expect(strip(dialog())).toHaveTextContent('结果已经做完');
    expect(strip(dialog())).toHaveTextContent(`照你批准的方案 ${CLEARED} 做的`);
    await userEvent.click(within(strip(dialog())).getByRole('button', { name: `打开 ${CLEARED}` }));
    await viewer(CLEARED);
  },
};

export const WholePlan: Story = {
  name: '查看详细 spec：图在，链接打开同目录的文档，一层层返回，那一页还是离开时的样子；「在新窗口打开」开的是正在看的那个文件',
  parameters: { world: plansWorld('one') },
  play: async () => {
    const page = await open(SEARCH);
    await userEvent.click(within(item(page, 'C3')).getByRole('button', { name: /看例子/ }));
    const area = page.querySelector<HTMLElement>('.ap')!;
    area.scrollTop = area.scrollHeight;
    const left = area.scrollTop;
    expect(left).toBeGreaterThan(0);
    const away = () => within(page).getByRole('link', { name: '在新窗口打开' }).getAttribute('href');
    expect(away()).toBe(paths.coordinatorArtifact(PLANS_ID, SEARCH));
    await wholePlan();
    expect(away()).toBe(`${paths.coordinator(PLANS_ID)}?artifact=${SEARCH}&file=plan%2Findex.md`);
    expect(page.querySelector('[data-viewer-head]')).toHaveTextContent(INDEX);
    await userEvent.click(within(page).getByRole('button', { name: '文件信息' }));
    const info = await body.findByRole('dialog', { name: '文件信息' }, LONG);
    expect(within(info).getByRole('link', { name: '下载' })).toHaveAttribute('download', 'index.md');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog', { name: '文件信息' })).toBeNull(), LONG);
    await waitFor(
      () =>
        expect(within(page).getByRole<HTMLImageElement>('img', { name: '搜索的三步' }).naturalWidth).toBeGreaterThan(0),
      LONG,
    );
    await userEvent.click(within(page).getByRole('button', { name: '一期：在 Thread 里搜' }));
    await reading(THREAD_HEADING);
    expect(away()).toBe(paths.coordinatorArtifact(PLANS_ID, SEARCH, THREAD));
    await back(INDEX);
    await reading(INDEX_HEADING);
    await back('方案');
    await viewer(SEARCH);
    expect(away()).toBe(paths.coordinatorArtifact(PLANS_ID, SEARCH));
    expect(area.scrollTop).toBe(left);
    expect(item(page, 'C3')).toHaveTextContent('你问：某某功能是在哪个 Task 里讨论的？');
    // The page is read here alone: there is nothing of it to take.
    await userEvent.click(within(page).getByRole('button', { name: '文件信息' }));
    expect(within(await body.findByRole('dialog', { name: '文件信息' }, LONG)).queryByRole('link')).toBeNull();
  },
};

export const Annotated: Story = {
  name: '在附带的两份文件上各写一条，和对页的一起发，写明是哪个文件；点一条打开那个文件；取消后都放回，再打开标着已发',
  parameters: { world: plansWorld('one') },
  play: async () => {
    let page = await open(SEARCH);
    await say(page, 'C4', '照旧放最下面');
    await wholePlan();
    await annotate(SAME, '繁体也要搜得到');
    expect(marks().length).toBeGreaterThan(0);
    await userEvent.click(within(page).getByRole('button', { name: '一期：在 Thread 里搜' }));
    await reading(THREAD_HEADING);
    // The same words in the other file are not marked.
    expect(marks()).toHaveLength(0);
    await annotate('先不建索引', '超过一万条呢？');
    const region = (name: string) => within(body.getByRole('region', { name }));
    expect(region('没发的意见').getByRole('listitem')).toHaveTextContent('C4 结果从新到旧排，最新的在最上面照旧放最下面');
    expect(region(`没发的批注：${INDEX}`).getByRole('listitem')).toHaveTextContent('繁体也要搜得到');
    expect(region(`没发的批注：${THREAD}`).getByRole('listitem')).toHaveTextContent('超过一万条呢？');

    // One on another file opens it there; one on an item goes back to the page.
    await userEvent.click(body.getByRole('button', { name: `到 ${INDEX} 里这一处：${SAME}` }));
    await reading(INDEX_HEADING);
    await waitFor(() => expect(marks().length).toBeGreaterThan(0), LONG);
    await userEvent.click(body.getByRole('button', { name: /^到页上这一项：C4 结果从新到旧排/ }));
    await viewer(SEARCH);
    expect(item(page, 'C4')).toHaveClass('lit');

    await userEvent.click(within(page).getByRole('button', { name: 'Send' }));
    await noViewer();
    const refs = [
      { to: SEARCH, item: 'C4', text: '照旧放最下面' },
      { to: SEARCH, file: INDEX, quote: SAME, text: '繁体也要搜得到' },
      { to: SEARCH, file: THREAD, quote: '先不建索引', text: '超过一万条呢？' },
    ];
    expect(sent()[0]).toMatchObject({ refs });

    await userEvent.click(await body.findByRole('button', { name: '取消发送' }, LONG));
    await waitFor(() => expect(row(SEARCH)).toHaveTextContent('3 条意见没发'), LONG);
    page = await open(SEARCH);
    await userEvent.click(within(page).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()[1]).toMatchObject({ refs });

    page = await open(SEARCH);
    await waitFor(() => expect(item(page, 'C4')).toHaveTextContent('发给 Coordinator'), LONG);
    const group = within(await body.findByRole('region', { name: '已发的意见' }, LONG));
    expect(group.getAllByRole('listitem').map((each) => each.querySelector('.num')!.textContent)).toEqual([
      '1',
      '2',
      '3',
    ]);
    await userEvent.click(group.getByRole('button', { name: `到 ${THREAD} 里这一处：先不建索引` }));
    await reading(THREAD_HEADING);
    await waitFor(() => expect(marks().length).toBeGreaterThan(0), LONG);
  },
};

export const Together: Story = {
  name: '两份一起请你看：在一份的两个附带文件上和一项上各写一条，Review 里写明是哪个文件、哪一项',
  play: async () => {
    const page = await open(CHECK);
    await say(page, 'C1', '改成 30 分钟');
    await userEvent.click(within(page).getByRole('button', { name: '查看详细 spec' }));
    await reading('没人管的 Task 和 Flag，到点提醒 Coordinator');
    await annotate('在等用户回答', '等多久都算？');
    await annotate('每个 Task 单独计时', '换了 Worker 要不要重新计时？');
    await userEvent.click(within(page).getByRole('button', { name: '怎么写' }));
    await reading('提醒怎么写');
    await annotate('停了多久', '写到分钟');
    await userEvent.click(within(page).getByRole('button', { name: 'Review' }));
    const list = await body.findByRole('dialog', { name: '要发给 Coordinator 的' }, LONG);
    const said = [...list.querySelectorAll('.said-list .one')].map((one) =>
      [...one.childNodes].map(({ textContent }) => textContent),
    );
    expect(said).toEqual([
      ['C1 Task 停满 20 分钟没人做，就提醒 Coordinator', '改成 30 分钟'],
      ['plan/coordinator-self-check.md', '每个 Task 单独计时', '换了 Worker 要不要重新计时？'],
      ['在等用户回答', '等多久都算？'],
      ['plan/reminder-words.md', '停了多久', '写到分钟'],
    ]);
  },
};

export const Bundle: Story = {
  name: '别的带文件的 Artifact：主文件和附带的 Markdown 都能写，各归各的，一起发',
  parameters: { url: paths.coordinator(BUNDLES_ID), world: bundlesWorld() },
  play: async () => {
    await userEvent.click(await waitFor(() => row('A3-1'), LONG));
    await reading('搜索改版的 plan');
    const [main, spec] = ['总的思路在这里', '回到'];
    await annotate(main, '主文件上的');
    await userEvent.click(within(dialog()).getByRole('button', { name: '第一期的 spec' }));
    await reading('第一期 spec');
    expect(marks()).toHaveLength(0);
    await annotate(spec, '附带文件上的');
    await userEvent.click(body.getByRole('button', { name: `到正文里这一处：${main}` }));
    await reading('搜索改版的 plan');
    // The three files of the turn have a tab each.
    await userEvent.click(within(dialog()).getByRole('button', { name: 'Send 1 份' }));
    await waitFor(() =>
      expect(sent()[0]).toMatchObject({
        refs: [
          { to: 'A3-1', quote: main, text: '主文件上的' },
          { to: 'A3-1', file: 'spec-a.md', quote: spec, text: '附带文件上的' },
        ],
      }),
    );
  },
};

export const Phone: Story = {
  name: '手机：整页不用左右滑；查看详细 spec、选中一段写批注、从意见里回到那一处，和对页的一起发',
  globals: phone,
  parameters: { url: paths.coordinatorArtifact(PLANS_ID, SEARCH), world: plansWorld('one') },
  play: async () => {
    const page = await viewer(SEARCH);
    const area = page.querySelector<HTMLElement>('.ap')!;
    for (const each of within(area).queryAllByRole('button', { expanded: false })) await userEvent.click(each);
    await viewer(SEARCH);
    expect(area.scrollWidth).toBe(area.clientWidth);
    await say(page, 'C5', '放进来吧');
    await waitFor(() => expect(document.querySelector('.an-sheet')).toBeNull(), LONG);
    await wholePlan();
    // What is over the page on a phone is the page's own.
    expect(strip(page)).not.toBeVisible();
    await annotate(SAME, '繁体也要搜得到');
    await back('方案');
    await viewer(SEARCH);
    await userEvent.click(within(page).getByRole('button', { name: '2 条意见' }));
    const sheet = await body.findByRole('dialog', { name: /^意见/ }, LONG);
    await userEvent.click(within(sheet).getByRole('button', { name: `到 ${INDEX} 里这一处：${SAME}` }));
    await reading(INDEX_HEADING);
    await userEvent.click(await within(page).findByRole('button', { name: 'Send' }, LONG));
    await waitFor(() =>
      expect(sent()[0]).toMatchObject({
        refs: [
          { to: SEARCH, item: 'C5', text: '放进来吧' },
          { to: SEARCH, file: INDEX, quote: SAME, text: '繁体也要搜得到' },
        ],
      }),
    );
  },
};
