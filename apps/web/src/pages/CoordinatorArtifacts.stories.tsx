import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, spyOn, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { storyRouter } from '@/storybook/route.ts';
import { artifacts, server } from '@/storybook/runtime.ts';
import {
  API_WORKER,
  ARTIFACTS_ID,
  artifactsWorld,
  BUNDLES_ID,
  bundlesWorld,
  CHECKER,
  DESIGN_A,
  DESIGN_B,
  DESIGNER,
  LONG_TITLE,
  VERSIONS_ID,
  versionsWorld,
} from '@/storybook/scenes/coordinator-artifacts.ts';
import { AGAIN, ASKED, BY_TIME, CHECKED, UNOPENED, UNOPENED_ID, unopenedWorld } from '@/storybook/scenes/coordinator-unopened.ts';
import type { PreviewLoader } from '@/lib/tunnel/preview.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Artifact 的界面（kb/docs/coordinator/ui/02-work.md），走应用的路由和数据层，连假 Server：左栏第五节
// 的行和分组，查看器按类型显示、一起打开的几份各一个标签、编号按钮换版本，Worker 回复下面的标签和文字里的编号，
// 答题面板的参考文件，内容已清理的样子，交给用户看、他还没打开过的。

const meta = {
  title: 'Coordinator/Artifact',
  id: 'coordinator-artifacts',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(ARTIFACTS_ID), world: artifactsWorld(), rails: ['components'] },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };

async function workPage(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const thread = await canvas.findByRole('main', { name: 'Thread' }, LONG);
  const left = canvas.getByRole('complementary', { name: 'Coordinator 的 component' });
  const section = await within(left).findByRole('region', { name: 'Artifacts' }, LONG);
  await waitFor(() => expect(section.querySelector('[data-artifact]')).not.toBeNull(), LONG);
  return {
    canvas,
    thread,
    section,
    listed: () => [...section.querySelectorAll('[data-artifact]')].map((row) => row.getAttribute('data-artifact')),
    row: (id: string) => section.querySelector<HTMLElement>(`[data-artifact="${id}"]`)!,
    headings: () => [...section.querySelectorAll('.sec-sub')].map((each) => each.textContent),
  };
}

const openFacts = async (dialog: HTMLElement) => {
  await userEvent.click(within(head(dialog)).getByRole('button', { name: '文件信息' }));
  return within(document.body).findByRole('dialog', { name: '文件信息' }, LONG);
};

/** What 文件信息 in the head has folded away. */
async function facts(dialog: HTMLElement) {
  const words = (await openFacts(dialog)).textContent!;
  await userEvent.click(within(head(dialog)).getByRole('button', { name: '文件信息', hidden: true }));
  await waitFor(() => expect(within(document.body).queryByRole('dialog', { name: '文件信息' })).toBeNull(), LONG);
  return words;
}

/** The viewer once it has faded in: nothing in it counts as visible before that. */
const viewer = async () => {
  const dialog = await within(document.body).findByRole('dialog', undefined, LONG);
  await waitFor(() => expect(dialog).toBeVisible(), LONG);
  return dialog;
};
const noViewer = () => waitFor(() => expect(within(document.body).queryByRole('dialog')).toBeNull(), LONG);
/** The files opened together, a tab each: what the tabs say, the one shown with a `*`. */
const tabs = (dialog: HTMLElement) =>
  within(within(dialog).getByRole('navigation', { name: '一起打开的文件' })).getAllByRole('button');
const row = (dialog: HTMLElement) =>
  tabs(dialog).map((tab) => `${tab.getAttribute('aria-current') === 'true' ? '*' : ''}${tab.textContent}`);
const head = (dialog: HTMLElement) => dialog.querySelector<HTMLElement>('[data-viewer-head]')!;
/** Where the head, the row under it and the buttons in them stand. */
const places = (dialog: HTMLElement) =>
  ['.rv-head', '.do .send', '.rv-ask', '.rv-dec .write', '.rv-body'].map((part) => {
    const { left, top, width } = dialog.querySelector(part)!.getBoundingClientRect();
    return [part, left, top, width];
  });
/** The row under the head: what to check in the file, or that it is an old version. */
const told = (dialog: HTMLElement) => dialog.querySelector<HTMLElement>('.rv-ask')!;

/** Takes a format in the list's menu. */
async function chooseFormat(section: HTMLElement, name: RegExp) {
  await userEvent.click(within(section).getByRole('button', { name: /^格式/ }));
  const menu = await within(document.body).findByRole('menu', { name: '格式' }, LONG);
  await userEvent.click(within(menu).getByRole('menuitemradio', { name }));
  await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull(), LONG);
}

export const LeftSection: Story = {
  name: '左栏：一个文件一条，先显示 6 条；一个图标来回换分组；都没有类型时只能选格式',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.section).toHaveTextContent('Artifacts· 7');
    // Nine submissions, seven files (A7 was A3 and A1 before): the newest six, all of one day.
    await expect(page.listed()).toEqual(['A9', 'A8', 'A7', 'A6', 'A5', 'A4']);
    await expect(page.headings()).toEqual([]);
    await expect(page.row('A8').querySelector('.t2')).toHaveTextContent(new RegExp(`^${DESIGNER}$`));
    await expect(page.row('A7')).toHaveTextContent(`${DESIGNER} · 共 3 版`);

    // A long title keeps to one line, the whole of it a hover away.
    const long = page.row('A9');
    const words = long.querySelector<HTMLElement>('.t1')!;
    await expect(words.scrollWidth).toBeGreaterThan(words.clientWidth);
    await expect(words.getBoundingClientRect().height).toBeLessThan(24);
    await expect(long.title).toContain(LONG_TITLE);

    await userEvent.click(within(page.section).getByRole('button', { name: '显示其余 1 个' }));
    await expect(page.listed()).toEqual(['A9', 'A8', 'A7', 'A6', 'A5', 'A4', 'A2']);
    // Now two days are listed, each under its own.
    await expect(page.headings()).toHaveLength(2);

    // One icon at the end of the heading, over the times; the focus stays on it.
    const swap = () => within(page.section).getByRole('button', { name: /分组，点一下改成/ });
    await expect(swap()).toHaveAccessibleName('按时间分组，点一下改成按 Worker');
    await expect(swap().getBoundingClientRect().right - 4).toBeCloseTo(
      page.row('A9').querySelector('.tm')!.getBoundingClientRect().right,
    );
    await userEvent.click(swap());
    await expect(swap()).toHaveAccessibleName('按 Worker 分组，点一下改成按时间');
    await expect(swap()).toHaveFocus();
    await expect(page.headings()).toEqual([DESIGNER, 'search-split']);
    await expect(page.listed()).toEqual(['A9', 'A8', 'A7', 'A6', 'A4', 'A5', 'A2']);
    await userEvent.click(swap());
    await expect(page.listed()).toEqual(['A9', 'A8', 'A7', 'A6', 'A5', 'A4', 'A2']);

    await expect(within(page.section).queryByRole('group', { name: '类型' })).toBeNull();
    await chooseFormat(page.section, /^网页/);
    await expect(page.listed()).toEqual(['A8', 'A7']);
  },
};

export const Viewer: Story = {
  name: '查看器：谁交的，原路径收在「文件信息」里；旁边是同一回合交的几份，点标签和左右键都能换；页面、Markdown、zip、图片、diff 各照类型显示；关掉焦点回到那一条',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.row('A8'));
    let dialog = await viewer();
    await expect(head(dialog)).toHaveTextContent(`A8-1${DESIGN_B}`);
    await expect(within(head(dialog)).getByRole('button', { name: DESIGNER })).toBeVisible();
    await expect(row(dialog)).toEqual([`A7-1${DESIGN_A}`, `*A8-1${DESIGN_B}`, `A9-1${LONG_TITLE}`]);
    await expect(within(dialog).queryByRole('button', { name: /[上下]一个文件/ })).toBeNull();
    const folded = await facts(dialog);
    await expect(folded).toContain('/Users/me/code/vibench/design/home-b.html');
    await expect(folded).toContain('交的时候存下的，之后改了原文件这里也不变');
    await expect(within(dialog).getByTitle('home-b.html 的页面')).toHaveAttribute('sandbox', 'allow-scripts');

    // The next one, a Markdown file: typeset. After the last, round to the first, and never to another turn's.
    await userEvent.keyboard('{ArrowRight}');
    await expect(head(dialog)).toHaveTextContent('A9-1');
    await heading(dialog, LONG_TITLE);
    await userEvent.keyboard('{ArrowRight}');
    await expect(head(dialog)).toHaveTextContent('A7-1');
    await userEvent.keyboard('{Escape}');
    await noViewer();
    await expect(page.row('A8')).toHaveFocus();

    // An archive and an image, of another turn.
    await userEvent.click(page.row('A6'));
    dialog = await opened('A6-1');
    await expect(row(dialog)).toEqual(['A4-1结果页截图', '*A6-1素材包']);
    await waitFor(() => expect(within(dialog).getByText('这种类型的文件在页面里显示不了，可以下载后查看')).toBeVisible());
    await expect(within(dialog).getByRole('link', { name: '下载' })).toBeVisible();
    await userEvent.click(tabs(dialog)[0]!);
    await expect(head(dialog)).toHaveTextContent('A4-1');
    await waitFor(() => expect(within(dialog).getByRole('img', { name: 'results.png' })).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await noViewer();

    // Submitted alone: no tabs, and the keys go nowhere.
    await userEvent.click(page.row('A5'));
    dialog = await opened('A5-1');
    await expect(within(dialog).queryByRole('navigation')).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    await expect(head(dialog)).toHaveTextContent('A5-1');
    await waitFor(() => expect(dialog.querySelector('[data-diff="add"]')).not.toBeNull(), LONG);
    await expect(dialog.querySelector('[data-diff="add"]')).toHaveTextContent('+ return index.match(query);');
    await expect(dialog.querySelector('[data-diff="del"]')).toHaveTextContent('- return scan(query);');
    await expect(dialog.querySelector('[data-diff="hunk"]')).toHaveTextContent('@@ -1,3 +1,3 @@');
    await userEvent.keyboard('{Escape}');
    await noViewer();

    // The plan: its image is read as its description and fetches nothing, its table is a table.
    await userEvent.click(within(page.section).getByRole('button', { name: '显示其余 1 个' }));
    await userEvent.click(page.row('A2'));
    dialog = await opened('A2-1');
    const plan = await within(dialog).findByRole('heading', { level: 1, name: '搜索接口的 plan' }, LONG);
    const text = plan.closest<HTMLElement>('[data-text-as="markdown"]')!;
    await expect(text).toHaveTextContent('结构图');
    await expect(text.querySelector('img')).toBeNull();
    // A line of a document is 44 characters, however wide the viewer.
    await expect(plan.getBoundingClientRect().width).toBeCloseTo(660);
    await waitFor(() => expect(within(text).getByRole('table')).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await noViewer();

    // The Worker named in the head leads to its session.
    await userEvent.click(page.row('A8'));
    dialog = await viewer();
    await userEvent.click(within(head(dialog)).getByRole('button', { name: DESIGNER }));
    await noViewer();
    await expect(storyRouter.current!.state.location.search).toContain(`worker=${DESIGNER}`);
  },
};

export const ThreadTags: Story = {
  name: 'Thread：回复下面两个标签加「还有 1 个」，交的那次调用不成行，文字里的 A1 能点、没有这个编号的不是引用',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const tags = await within(page.thread).findByRole('group', { name: `${DESIGNER} 这一回合交的文件` }, LONG);
    await expect(
      within(tags)
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual(['A7-1首页设计 A', 'A8-1首页设计 B', '还有 1 个']);
    // Three were submitted; none of the calls is a row.
    await expect(page.thread.textContent).not.toMatch(/交了/);

    await userEvent.click(within(tags).getByRole('button', { name: '还有 1 个' }));
    let dialog = await viewer();
    await expect(head(dialog)).toHaveTextContent('A9-1');
    await expect(row(dialog)).toEqual([`A7-1${DESIGN_A}`, `A8-1${DESIGN_B}`, `*A9-1${LONG_TITLE}`]);
    await expect(dialog.querySelector('.rv-head h2')).toHaveTextContent(`${DESIGNER} 交的文件`);
    await userEvent.keyboard('{Escape}');
    await noViewer();

    // In the Router's reply: A1 is an Artifact; `A12 纸` and A99 name none and read as words.
    await expect([...page.thread.querySelectorAll('.reply .ref')].map((each) => each.textContent)).toEqual(['A1']);
    await userEvent.click(within(page.thread).getByRole('button', { name: '查看 A1' }));
    dialog = await viewer();
    await expect(head(dialog)).toHaveTextContent('A1-1');
    await expect(told(dialog)).toHaveTextContent('这是旧版，最新的是 A7-1');
    await expect(within(dialog).queryByRole('navigation')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await noViewer();
  },
};

export const QuestionPanel: Story = {
  name: '答题面板：从问题链接打开，文件和完整消息入口在题签上方',
  parameters: { url: paths.coordinator(ARTIFACTS_ID) + '?question=1' },
  play: async ({ canvasElement }) => {
    const panel = await within(canvasElement).findByRole('region', { name: '回答问题' }, LONG);
    const tabs = within(panel).getByRole('navigation', { name: '选择题目' });
    const files = within(panel).getByRole('group', { name: '这组问题的参考文件' });
    const more = within(panel).getByRole('button', { name: '查看完整消息' });
    for (const control of [files, more]) {
      await expect(control.getBoundingClientRect().bottom).toBeLessThanOrEqual(tabs.getBoundingClientRect().top);
    }
  },
};

export const AnswerFiles: Story = {
  name: '答题面板：整组共享参考文件，在查看器里每份一个标签，给一份写意见，发完就关上，选的那一项还在',
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const bar = await within(page.thread).findByRole('group', { name: '等你回答' }, LONG);
    await userEvent.click(within(bar).getByRole('button'));
    const panel = await within(page.thread).findByRole('region', { name: '回答问题' }, LONG);
    const first = () => within(panel).findByRole('region', { name: 'Question Q1' }, LONG);
    // Return to the first question after advancing to the second.
    await userEvent.click(within(await first()).getByRole('button', { name: /A 版/ }));
    await userEvent.click(within(panel).getByRole('button', { name: /^Q1\b/ }));
    const files = within(panel).getByRole('group', { name: '这组问题的参考文件' });
    await expect(
      within(files)
        .getAllByRole('button')
        .map((each) => each.textContent?.slice(0, 4)),
    ).toEqual(['A7-1', 'A8-1', 'A9-1']);

    await userEvent.click(within(files).getByRole('button', { name: /A7/ }));
    const dialog = await viewer();
    await expect(row(dialog)).toEqual([`*A7-1${DESIGN_A}`, `A8-1${DESIGN_B}`, `A9-1${LONG_TITLE}`]);
    await expect(dialog.querySelector('.rv-head h2')).toHaveTextContent('2 个问题的参考文件');
    await userEvent.keyboard('{ArrowRight}');
    await expect(head(dialog)).toHaveTextContent(`A8-1${DESIGN_B}`);
    // Nothing waits to be reviewed: once this is sent there is nothing to stay for.
    await userEvent.click(within(dialog).getByRole('button', { name: '写意见' }));
    await userEvent.type(await within(dialog).findByRole('textbox', { name: '整体意见' }), '页头再矮一点');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send 1 份' }));
    await noViewer();

    await expect(within(await first()).getByRole('button', { name: /A 版/ })).toHaveAttribute('aria-pressed', 'true');
    // The shared files stay above the questions and the review.
    await userEvent.click(within(panel).getByRole('button', { name: /^Q2\b/ }));
    const second = await within(panel).findByRole('region', { name: 'Question Q2' }, LONG);
    await expect(within(second).queryByRole('group', { name: /参考文件/ })).toBeNull();
    await userEvent.click(within(panel).getByRole('button', { name: '核对' }));
    await expect(within(panel).getByRole('group', { name: '这组问题的参考文件' })).toBe(files);
  },
};

const VERSIONS = { url: paths.coordinator(VERSIONS_ID), world: versionsWorld() };
const picker = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: /^正在看/ });
const versionMenu = () => within(document.body).findByRole('menu', { name: /正在看|这个文件的各版/ }, LONG);
// Until the menu has faded out, the viewer under it is hidden from the roles.
const noMenu = () => waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull(), LONG);
/** Picks a version in the list, open already or not. */
async function choose(dialog: HTMLElement, id: string) {
  if (!within(document.body).queryByRole('menu')) await userEvent.click(picker(dialog));
  await userEvent.click(within(await versionMenu()).getByRole('menuitemradio', { name: new RegExp(id) }));
  await noMenu();
}
/** A text file's heading, once the viewer has faded in. */
const heading = async (dialog: HTMLElement, name: string) => {
  const found = await within(dialog).findByRole('heading', { name, level: 1 }, LONG);
  await waitFor(() => expect(found).toBeVisible(), LONG);
};
const opened = async (id: string) => {
  const dialog = await viewer();
  await waitFor(() => expect(dialog).toHaveTextContent(id), LONG);
  return dialog;
};

export const VersionAddress: Story = {
  name: '自己的地址打开指定旧版：盖住左侧栏右边的页面，也有「在新窗口打开」，点了这一页回到 Coordinator；标签页写着是哪一版，换版后跟着变',
  parameters: { ...VERSIONS, url: paths.coordinator(VERSIONS_ID) + '?artifact=A5-1' },
  play: async () => {
    const dialog = await opened('A5-1');
    await heading(dialog, '搜索接口的规划（待审阅）');
    const { left, top, width, height } = dialog.getBoundingClientRect();
    const side = document.querySelector('.sb')!.getBoundingClientRect().width;
    await expect([left, top, width, height]).toEqual([side, 0, innerWidth - side, innerHeight]);
    await expect(getComputedStyle(dialog).borderRadius).toBe('0px');
    await expect(document.title).toBe('A5-1 搜索接口的规划（待审阅）');
    await choose(dialog, 'A5-3');
    await waitFor(() => expect(storyRouter.current!.state.location.search).toBe('?artifact=A5-3'));
    await waitFor(() => expect(document.title).toBe('A5-3 搜索接口的规划（已认可）'));
    const open = spyOn(window, 'open').mockReturnValue({ opener: window } as unknown as Window);
    try {
      await userEvent.click(within(dialog).getByRole('link', { name: '在新窗口打开' }));
      await noViewer();
      await expect(open.mock.lastCall![0]).toBe(paths.coordinatorArtifact(VERSIONS_ID, 'A5-3'));
    } finally {
      open.mockRestore();
    }
    await expect(storyRouter.current!.state.location.search).toBe('');
  },
};

export const NewWindow: Story = {
  name: '「在新窗口打开」：窗口和现在的一样大，开的是正在看的那一版，这里的查看器不问就关上，写的还在；浏览器拦下时交给链接，查看器不关',
  parameters: VERSIONS,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const open = spyOn(window, 'open').mockReturnValue(null);
    // The tab the link would open by itself is not wanted here.
    let left = 0;
    const byItself = (event: MouseEvent) => {
      if (!event.defaultPrevented) left += 1;
      event.preventDefault();
    };
    document.addEventListener('click', byItself);
    try {
      await userEvent.click(page.row('A5'));
      const dialog = await opened('A5-3');
      await choose(dialog, 'A5-2');
      await userEvent.click(within(dialog).getByRole('button', { name: '写意见' }));
      await userEvent.type(await within(dialog).findByRole('textbox', { name: '整体意见' }), '先建索引');
      left = 0;
      await userEvent.click(within(dialog).getByRole('link', { name: '在新窗口打开' }));
      await expect(left).toBe(1);
      await expect(head(dialog)).toBeVisible();

      open.mockReturnValue({ opener: window } as unknown as Window);
      await userEvent.click(within(dialog).getByRole('link', { name: '在新窗口打开' }));
      await noViewer();
      await expect(left).toBe(1);
      await expect(open).toHaveBeenLastCalledWith(
        paths.coordinatorArtifact(VERSIONS_ID, 'A5-2'),
        expect.stringMatching(/^artifact-./),
        `popup,width=${outerWidth},height=${outerHeight}`,
      );
      await expect(within(document.body).queryByRole('alertdialog')).toBeNull();
      await expect(page.row('A5')).toHaveTextContent('A5-2 上 1 条意见没发');
    } finally {
      document.removeEventListener('click', byItself);
      open.mockRestore();
    }
  },
};

export const Versions: Story = {
  name: '多版：左栏只有一条，编号按钮换版本，标签和左右键只换文件，换回来还是刚才那一版',
  parameters: VERSIONS,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.listed()).toEqual(['A5', 'A8', 'A7', 'A6', 'A4', 'A2']);
    await expect(page.row('A5')).toHaveTextContent(`${API_WORKER} · 共 3 版`);
    // A1, A3 and A4 were the numbers of one file before versions.
    await expect(page.row('A4')).toHaveTextContent('home-design · 共 4 版');
    await expect(page.row('A8')).not.toHaveTextContent('版');

    await userEvent.click(page.row('A5'));
    let dialog = await opened('A5-3');
    await expect(within(dialog).queryByRole('navigation')).toBeNull();
    await expect(told(dialog)).not.toHaveTextContent('旧版');
    await userEvent.click(picker(dialog));
    const menu = await versionMenu();
    const items = within(menu).getAllByRole('menuitemradio');
    await expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    await expect(items[0]).toHaveTextContent(`A5-3最新搜索接口的规划（已认可）${API_WORKER} · `);
    await expect(items[2]).toHaveTextContent('A5-1搜索接口的规划（待审阅）search-plan · ');
    await choose(dialog, 'A5-1');
    const link = within(dialog).getByRole('link', { name: '在新窗口打开' });
    await expect(link).toHaveAttribute('href', paths.coordinator(VERSIONS_ID) + '?artifact=A5-1');
    await expect(link).toHaveAttribute('target', '_blank');
    await heading(dialog, '搜索接口的规划（待审阅）');
    await expect(told(dialog)).toHaveTextContent(new RegExp(`^这是旧版，最新的是 A5-3，${API_WORKER} .+ 交的看最新版`));

    await userEvent.keyboard('{Escape}');
    await noViewer();

    await userEvent.click(page.row('A6'));
    dialog = await opened('A6-2');
    const [PROTOTYPE, SHOT] = ['搜索结果页原型', 'A7-1搜索结果页手机截图'];
    await expect(row(dialog)).toEqual([`*A6-2${PROTOTYPE}（加空结果）`, SHOT]);
    // The list is the keyboard's while it is open: the sideways arrows change no file, Escape closes only it.
    await userEvent.click(picker(dialog));
    await versionMenu();
    await userEvent.keyboard('{ArrowRight}{ArrowLeft}{ArrowLeft}');
    await expect(head(dialog)).toHaveTextContent('A6-2');
    await userEvent.keyboard('{Escape}');
    await noMenu();
    dialog = await opened('A6-2');

    // The other file is as it was; back on this one, still the version left.
    await choose(dialog, 'A6-1');
    await expect(row(dialog)).toEqual([`*A6-1${PROTOTYPE}`, SHOT]);
    await expect(tabs(dialog)[0]!).toHaveAccessibleName(/，旧版$/);
    await userEvent.click(tabs(dialog)[1]!);
    await expect(head(dialog)).toHaveTextContent('A7-1');
    await expect(within(dialog).queryByRole('button', { name: /^正在看/ })).toBeNull();
    await userEvent.click(tabs(dialog)[0]!);
    await expect(picker(dialog)).toHaveTextContent('A6-1');

    await userEvent.click(within(dialog).getByRole('button', { name: '看最新版' }));
    await expect(picker(dialog)).toHaveTextContent('A6-2');
    // The button pressed is gone; the keys still step.
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{ArrowRight}');
    await expect(head(dialog)).toHaveTextContent('A7-1');
    await userEvent.keyboard('{Escape}');
    await noViewer();
  },
};

export const WrittenIds: Story = {
  name: '消息里的编号：A5-1 打开那一版，A5 打开最新版，旧版的标签写“有新版”，以前存的裸编号是第 1 版',
  parameters: VERSIONS,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    const thread = within(page.thread);
    await userEvent.click((await thread.findAllByRole('button', { name: '查看 A5-1' }, LONG))[0]!);
    await expect(picker(await viewer())).toHaveTextContent('A5-1');
    await userEvent.keyboard('{Escape}');
    await noViewer();
    // The user's own words, written when the latest was A5-1.
    const bare = thread.getByRole('button', { name: '查看 A5' });
    await expect(bare).toHaveTextContent(/^A5$/);
    await userEvent.click(bare);
    await expect(picker(await viewer())).toHaveTextContent('A5-3');
    await userEvent.keyboard('{Escape}');
    await noViewer();

    const tags = [...page.thread.querySelectorAll<HTMLElement>('.th-files .achip')];
    await expect(tags.map((tag) => [tag.querySelector('.id')!.textContent, !!tag.querySelector('.nv')])).toEqual([
      ['A1-1', true],
      ['A5-1', true],
      ['A5-2', true],
      ['A5-3', false],
    ]);
    await userEvent.click(tags[1]!);
    let dialog = await viewer();
    await expect(picker(dialog)).toHaveTextContent('A5-1');
    await expect(within(dialog).queryByRole('navigation')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await noViewer();
    // The tag kept as a bare A1.
    await userEvent.click(tags[0]!);
    dialog = await viewer();
    await expect(head(dialog)).toHaveTextContent('首页设计（初稿）');
    await userEvent.keyboard('{Escape}');
    await noViewer();

    // A decision's links are written in full.
    await userEvent.click(within(canvasElement).getByRole('button', { name: /首页照初稿的结构做/ }));
    dialog = await viewer();
    await expect(within(dialog).getByText('A1-1')).toBeVisible();
    await expect(within(dialog).getByText('A5-2')).toBeVisible();
  },
};

/** Nothing of the file is asked for, and nothing is there to take. */
async function clearedBody(dialog: HTMLElement) {
  // Of the file shown: those looked at before are there still, out of sight.
  const file = () => within(dialog.querySelector<HTMLElement>('.kept-file:not([hidden])')!);
  await waitFor(() => expect(file().getByText(/^内容已在.+清理$/)).toBeVisible(), LONG);
  await expect(dialog).toHaveTextContent('编号和记录还在');
  await expect(dialog).toHaveTextContent(/交的时候，原文件在\/Users\/me\/code/);
  await expect(dialog).not.toHaveTextContent(/\d+ 天/);
  await expect(within(dialog).queryByRole('link')).toBeNull();
  await expect(within(dialog).queryByRole('button', { name: /下载|再试/ })).toBeNull();
  await expect(dialog.querySelector('iframe, img')).toBeNull();
  await expect(server.fileReads).toEqual([]);
}

async function allGone(canvasElement: HTMLElement) {
  const page = await workPage(canvasElement);
  await expect(page.section).toHaveTextContent('内容都已清理，只留下编号和记录');
  await expect(page.row('A5')).toHaveTextContent('共 3 版');
  await expect(page.row('A5')).not.toHaveTextContent('已清理');
  // The page with the image beside it, and the diff, each by its own way of being read.
  await userEvent.click(page.row('A6'));
  let dialog = await opened('A6-2');
  await clearedBody(dialog);
  await userEvent.keyboard('{ArrowRight}');
  await expect(head(dialog)).toHaveTextContent('A7-1');
  await clearedBody(dialog);
  await userEvent.keyboard('{Escape}');
  await noViewer();
  await userEvent.click(page.row('A2'));
  dialog = await opened('A2-1');
  await clearedBody(dialog);
  await userEvent.keyboard('{Escape}');
  await noViewer();

  await userEvent.click(page.row('A5'));
  dialog = await opened('A5-3');
  await expect(await facts(dialog)).toMatch(/大小9.*KB内容已经清理，看不到了$/);
  await clearedBody(dialog);
  // An older one has no newer content to go to.
  await userEvent.click(picker(dialog));
  const menu = await versionMenu();
  await expect(menu).not.toHaveTextContent('已清理');
  await choose(dialog, 'A5-1');
  await expect(picker(dialog)).toHaveTextContent('A5-1');
  await expect(within(dialog).queryByRole('button', { name: '看最新版' })).toBeNull();
  await clearedBody(dialog);
}

export const ContentsCleared: Story = {
  name: '内容已清理：左栏写一次，查看器说明原因，不读文件，没有下载和新标签页',
  parameters: { ...VERSIONS, world: versionsWorld('cleared') },
  play: ({ canvasElement }) => allGone(canvasElement),
};

const unread = () => {
  throw new Error('a cleared file was read through the tunnel');
};

export const ContentsClearedHosted: Story = {
  name: '内容已清理，托管页面：同样的说明，不经隧道读取',
  parameters: { ...VERSIONS, world: versionsWorld('cleared') },
  beforeEach: () => {
    artifacts.access = {
      kind: 'tunnel',
      previews: { acquire: unread, acquireDocument: unread } as unknown as PreviewLoader,
      downloads: { start: unread, abortAll: () => {} },
      sandbox: undefined,
    };
    return () => {
      artifacts.access = { kind: 'url' };
    };
  },
  play: ({ canvasElement }) => allGone(canvasElement),
};

export const ClearedThenNew: Story = {
  name: '清理后又交新版：新版照常打开，旧版说明已清理、能去最新版，别的文件在左栏写明',
  parameters: { ...VERSIONS, world: versionsWorld('reopened') },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.section).not.toHaveTextContent('内容都已清理');
    await expect(page.listed()).toHaveLength(6);
    await expect(page.row('A5')).toHaveTextContent('共 4 版');
    await expect(page.row('A5')).not.toHaveTextContent('已清理');
    await expect(page.row('A4')).toHaveTextContent('共 4 版 · 内容已清理');
    await userEvent.click(page.row('A5'));
    const dialog = await opened('A5-4');
    await heading(dialog, '搜索接口的规划（加分页）');
    await userEvent.click(picker(dialog));
    const menu = await versionMenu();
    await expect(within(menu).getAllByText(/内容已清理/)).toHaveLength(3);
    server.fileReads.length = 0;
    await choose(dialog, 'A5-3');
    await waitFor(() => expect(told(dialog)).toHaveTextContent('最新的是 A5-4'));
    await clearedBody(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: '看最新版' }));
    await heading(dialog, '搜索接口的规划（加分页）');
  },
};

const PHONE = {
  globals: { viewport: { value: 'screen', isRotated: false } },
  viewport: {
    options: { screen: { name: '手机', styles: { width: '390px', height: '812px' }, type: 'mobile' as const } },
  },
};

export const Phone: Story = {
  name: '手机：编号、标题和「文件信息」在一行，换版本不挪位置；打开和下载在「文件信息」里；换过版本后返回先关查看器',
  globals: PHONE.globals,
  parameters: { ...VERSIONS, viewport: PHONE.viewport },
  play: async () => {
    const body = within(document.body);
    await userEvent.click(await body.findByRole('button', { name: '查看全局' }, LONG));
    await body.findByRole('button', { name: '关闭全局' }, LONG);
    await userEvent.click(document.querySelector<HTMLElement>('[data-artifact="A6"]')!);
    const dialog = await opened('A6-2');
    // What is pressed at the top is only the version, 电脑宽度 of a web page, 文件信息 and the way out.
    await expect(within(head(dialog)).getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'A6-2',
      '电脑宽度',
      '文件信息',
      '',
    ]);
    await expect(within(dialog).queryByRole('link', { name: /在新窗口打开|下载/ })).toBeNull();
    await userEvent.click(within(head(dialog)).getByRole('button', { name: '文件信息' }));
    const sheet = await body.findByRole('dialog', { name: /^文件信息/ }, LONG);
    await expect(within(sheet).getByRole('link', { name: '在新窗口打开' })).toHaveAttribute('target', '_blank');
    await expect(within(sheet).getByRole('link', { name: '下载' })).toBeVisible();
    await userEvent.click(within(sheet).getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(body.queryByRole('dialog', { name: /^文件信息/ })).toBeNull(), LONG);

    const { bottom } = head(dialog).getBoundingClientRect();
    await userEvent.click(picker(dialog));
    const menu = await versionMenu();
    const box = menu.getBoundingClientRect();
    await expect(box.left).toBeGreaterThanOrEqual(0);
    await expect(box.right).toBeLessThanOrEqual(innerWidth);
    await choose(dialog, 'A6-1');
    await waitFor(() => expect(told(dialog)).toHaveTextContent('这是旧版，最新的是 A6-2'));
    await userEvent.click(within(told(dialog)).getByRole('button', { name: '看最新版' }));
    await expect(picker(dialog)).toHaveTextContent('A6-2');

    // One version: its ID beside the title, in sight however long that is.
    await userEvent.click(tabs(dialog)[1]!);
    await expect(within(head(dialog)).getByText('A7-1')).toBeVisible();
    await expect(head(dialog).getBoundingClientRect().bottom).toBe(bottom);

    // Back closes the viewer alone, however many versions and files were looked at.
    await storyRouter.current!.navigate(-1);
    await noViewer();
    await body.findByRole('button', { name: '关闭全局' }, LONG);
  },
};

// Artifacts that brought files along (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-bundles.md
// 验收标准 2–4): one row each, the files in the viewer, a link to another file of the group opened there.

const BUNDLES = { url: paths.coordinator(BUNDLES_ID), world: bundlesWorld() };

/** Every image of the group in a Markdown file shown, loaded. */
async function loadedImages(dialog: HTMLElement, count: number) {
  await waitFor(() => {
    const images = [...dialog.querySelectorAll<HTMLImageElement>('img[data-bundle-file]')];
    expect(images).toHaveLength(count);
    for (const image of images) expect(image.complete && image.naturalWidth > 0).toBe(true);
  }, LONG);
}

const filesMenu = async (dialog: HTMLElement) => {
  await userEvent.click(within(dialog).getByRole('button', { name: /^另带 \d+ 个文件/ }));
  return within(document.body).findByRole('menu', { name: /另带|这一版带的文件/ }, LONG);
};

export const BundleRows: Story = {
  name: '带文件的 Artifact：左栏和回复下面都是一条，写着另带几个文件',
  parameters: BUNDLES,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.listed()).toEqual(['A3', 'A2', 'A1']);
    await expect(page.row('A1')).toHaveTextContent(`${CHECKER} · 另带 3 个文件`);
    await expect(page.row('A2')).toHaveTextContent('另带 3 个文件');
    const tags = within(page.thread).getByRole('group', { name: `${CHECKER} 这一回合交的文件` });
    await expect(tags).toHaveTextContent('A1-1界面检查页另带 3 个文件');
    await expect(tags).toHaveTextContent('A2-1验证报告另带 3 个文件');
  },
};

export const BundlePage: Story = {
  name: '带文件的页面：图片和样式写进页面里，在沙箱的框里加载，「文件信息」里只有下载',
  parameters: BUNDLES,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.row('A1'));
    const dialog = await opened('A1-1');
    const frame = await waitFor(() => {
      const found = dialog.querySelector<HTMLIFrameElement>('iframe[data-bundle-page]');
      expect(found).not.toBeNull();
      return found!;
    }, LONG);
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(frame.src).toMatch(/^blob:/);
    const html = await (await fetch(frame.src)).text();
    await expect(html.match(/<img src="data:image\/png;base64,/g)).toHaveLength(2);
    await expect(html).toContain('<style>h1 { color: rgb(200, 0, 0); }</style>');
    // Not brought along: as it was written.
    await expect(html).toContain('src="https://example.com/x.png"');
    const info = await openFacts(dialog);
    await expect(within(info).queryByRole('link', { name: '直接打开文件' })).toBeNull();
    await waitFor(() => expect(within(info).getByRole('link', { name: '下载' })).toBeVisible(), LONG);
  },
};

export const BundleMarkdown: Story = {
  name: '带截图的 Markdown 报告：三张图都显示，网上的和目录外的只显示说明',
  parameters: BUNDLES,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.row('A2'));
    const dialog = await opened('A2-1');
    await heading(dialog, '验证报告');
    await loadedImages(dialog, 3);
    const text = dialog.querySelector<HTMLElement>('[data-text-as="markdown"]')!;
    await expect(text).toHaveTextContent('网上的图');
    await expect(text).toHaveTextContent('没带上的图');
  },
};

export const BundleLinks: Story = {
  name: '带文件的 plan：点链接在查看器里打开同组的文档，它的图也在，能返回；文件清单里单独打开和下载',
  parameters: BUNDLES,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await userEvent.click(page.row('A3'));
    const dialog = await opened('A3-1');
    await heading(dialog, '搜索改版的 plan');
    const before = places(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: '第一期的 spec' }));
    await heading(dialog, '第一期 spec');
    await expect(head(dialog)).toHaveTextContent('A3-1spec-a.md');
    // Only what is under the head and the buttons changes.
    await expect(places(dialog)).toEqual(before);
    await loadedImages(dialog, 1);
    await userEvent.click(within(dialog).getByRole('button', { name: '返回 index.md' }));
    await heading(dialog, '搜索改版的 plan');
    await expect(dialog.querySelector('[data-viewer-back]:not([hidden] *)')).toBeNull();

    // A link back to the main file from the other one goes back too.
    await userEvent.click(within(dialog).getByRole('button', { name: '第一期的 spec' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: '总 plan' }, LONG));
    await heading(dialog, '搜索改版的 plan');

    const menu = await filesMenu(dialog);
    await expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^index\.md主文件/),
      expect.stringMatching(/^spec-a\.md/),
      expect.stringMatching(/^img\/flow\.png/),
    ]);
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /img\/flow\.png/ }));
    await waitFor(() => expect(within(dialog).getByRole('img', { name: 'flow.png' })).toBeVisible(), LONG);
    await expect(within(dialog).getByRole('button', { name: '返回 index.md' })).toBeVisible();
    const info = await openFacts(dialog);
    await expect(info).toHaveTextContent('正在看的img/flow.png');
    await expect(within(info).getByRole('link', { name: '下载' })).toHaveAttribute('download', 'flow.png');
  },
};

export const BundleCleared: Story = {
  name: '带文件的 Artifact 内容已清理：清单还在，打开哪个都说已清理',
  parameters: { ...BUNDLES, world: bundlesWorld(true) },
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.row('A2')).toHaveTextContent('另带 3 个文件');
    await userEvent.click(page.row('A2'));
    const dialog = await opened('A2-1');
    await clearedBody(dialog);
    const menu = await filesMenu(dialog);
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /screens\/list\.png/ }));
    await waitFor(() => expect(head(dialog)).toHaveTextContent('screens/list.png'), LONG);
    await clearedBody(dialog);
  },
};

export const BundlePhone: Story = {
  name: '手机：带截图的报告图都显示；另带的文件在「文件信息」里，点一个就打开，能返回',
  globals: PHONE.globals,
  parameters: { ...BUNDLES, viewport: PHONE.viewport },
  play: async () => {
    const body = within(document.body);
    await userEvent.click(await body.findByRole('button', { name: '查看全局' }, LONG));
    await body.findByRole('button', { name: '关闭全局' }, LONG);
    await userEvent.click(document.querySelector<HTMLElement>('[data-artifact="A2"]')!);
    const dialog = await opened('验证报告');
    await loadedImages(dialog, 3);
    await expect(within(dialog).queryByRole('button', { name: /^另带/ })).toBeNull();
    await userEvent.click(within(head(dialog)).getByRole('button', { name: '文件信息' }));
    const sheet = await body.findByRole('dialog', { name: /^文件信息/ }, LONG);
    await userEvent.click(within(sheet).getByRole('button', { name: 'screens/list.png' }));
    await waitFor(() => expect(within(dialog).getByRole('img', { name: 'list.png' })).toBeVisible(), LONG);
    await userEvent.click(await within(dialog).findByRole('button', { name: /^返回 / }, LONG));
    await loadedImages(dialog, 3);
  },
};

const UNREAD = { url: paths.coordinator(UNOPENED_ID), world: unopenedWorld() };
/** The files whose second line starts with 「没看过」. */
const notOpened = () =>
  [...document.querySelectorAll('[data-artifact]')]
    .filter((row) => row.querySelector('.t2')!.textContent.startsWith('没看过 · '))
    .map((row) => row.getAttribute('data-artifact'));
const without = (id: string) => UNOPENED.filter((each) => each !== id);
/** They are older than what is listed at first. */
const listAll = async () =>
  userEvent.click(await within(document.body).findByRole('button', { name: '显示其余 6 个' }, LONG));

export const Filters: Story = {
  name: '左栏：按类型和格式筛，两样可以一起选；一个都不剩时写明，点「显示全部」回到全部',
  parameters: { url: paths.coordinator(UNOPENED_ID), world: unopenedWorld() },
  play: async ({ canvasElement }) => {
    const { section, listed, headings } = await workPage(canvasElement);
    const types = within(section).getByRole('group', { name: '类型' });
    const type = (name: string) => within(types).getByRole('button', { name });
    const head = section.querySelector('.sec-h')!;
    const filters = section.querySelector('.sec-filter')!;
    await expect(within(types).getAllByRole('button').map((each) => each.textContent)).toEqual([
      '全部',
      '方案',
      '结果',
      '其他',
    ]);
    await expect(head).toHaveTextContent('Artifacts· 12');

    await userEvent.click(type('方案'));
    await expect(type('方案')).toHaveAttribute('aria-pressed', 'true');
    await expect(head).toHaveTextContent('Artifacts· 3 / 12');
    await expect(listed()).toEqual(['A2', 'A3', 'A6']);

    // How many of each format are plans; of what there is none, no choice.
    await userEvent.click(within(section).getByRole('button', { name: /^格式/ }));
    const menu = await within(document.body).findByRole('menu', { name: '格式' }, LONG);
    const formats = within(menu).getAllByRole('menuitemradio');
    await expect(formats.map((each) => each.textContent)).toEqual([
      '全部格式3',
      '逐项页方案页、结果页1',
      '文档Markdown2',
      '图片0',
      '文本0',
    ]);
    await expect(formats.map((each) => each.hasAttribute('data-disabled'))).toEqual([false, false, false, true, true]);
    await userEvent.click(formats[2]!);
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull(), LONG);
    await expect(listed()).toEqual(['A2', 'A6']);
    await expect(within(section).getByRole('button', { name: '格式：文档' })).toHaveTextContent('文档');

    // Of the other type there is none in this format.
    await userEvent.click(type('结果'));
    await expect(listed()).toEqual([]);
    await expect(section).toHaveTextContent('没有「类型：结果」又是「格式：文档」的文件。');
    await userEvent.click(within(section).getByRole('button', { name: '显示全部' }));
    await expect(listed()).toEqual(BY_TIME.slice(0, 6));
    await expect(type('全部')).toHaveFocus();
    await expect(head).toHaveTextContent('Artifacts· 12');

    // Grouped, it stays narrowed. The longest words of a format keep to the one line.
    await chooseFormat(section, /^逐项页/);
    await userEvent.click(within(section).getByRole('button', { name: /^按时间分组/ }));
    await expect(headings()).toHaveLength(5);
    await expect(filters.getBoundingClientRect().height).toBeLessThan(30);
    await expect(head.parentElement!.getBoundingClientRect().height).toBeLessThan(30);
  },
};

export const Unopened: Story = {
  name: '左栏：没打开过的标「没看过」，和别的一起按时间排；在这里或别的窗口打开，标记没了，哪一行都不动',
  parameters: UNREAD,
  play: async ({ canvasElement }) => {
    const page = await workPage(canvasElement);
    await expect(page.listed()).toEqual(BY_TIME.slice(0, 6));
    await expect(notOpened()).toEqual([]);
    await listAll();
    await expect(page.listed()).toEqual(BY_TIME);
    // One dealt with before says so as ever, and what is not for the user says nothing.
    await expect(page.row('A3').querySelector('.t2')).toHaveTextContent(/^LGTM A3-1 · 有新版 A3-2 · search-plan/);
    await expect(notOpened()).toEqual(UNOPENED);

    await userEvent.click(page.row('A4'));
    await opened('A4-1');
    await waitFor(() => expect(notOpened()).toEqual(without('A4')), LONG);
    await userEvent.keyboard('{Escape}');
    await noViewer();
    await expect(page.listed()).toEqual(BY_TIME);
    await expect(page.row('A4')).toHaveFocus();

    // Opened in another window.
    await server.api.markCoordinatorArtifactOpened(UNOPENED_ID, { n: 8, version: 1 });
    await waitFor(() => expect(notOpened()).toEqual(['A7', 'A6', 'A5']), LONG);
    await expect(page.listed()).toEqual(BY_TIME);
  },
};

export const UnopenedOldVersion: Story = {
  name: '打开旧版不算看过新的一版，换到新版才算；请你看而没有要判断的，顶上写怎么结束',
  parameters: { ...UNREAD, url: `${paths.coordinator(UNOPENED_ID)}?artifact=${AGAIN}-1` },
  play: async () => {
    let dialog = await opened(`${AGAIN}-1`);
    await userEvent.keyboard('{Escape}');
    await noViewer();
    await listAll();
    await expect(notOpened()).toEqual(UNOPENED);
    await userEvent.click(document.querySelector<HTMLElement>(`[data-artifact="${AGAIN}"]`)!);
    await opened(`${AGAIN}-2`);
    await waitFor(() => expect(notOpened()).toEqual(without(AGAIN)), LONG);
    await userEvent.keyboard('{Escape}');
    await noViewer();

    await userEvent.click(document.querySelector<HTMLElement>('[data-artifact="A9"]')!);
    dialog = await opened(ASKED);
    await expect(told(dialog)).toHaveTextContent(/^结果已经做完，等你看没有要你判断的，看完点已读就行/);
    await expect(told(dialog)).not.toHaveClass('on');
  },
};

export const FileCheck: Story = {
  name: 'Thread 写文件检查，点里面的编号打开，左栏那一条的「没看过」就没了',
  parameters: UNREAD,
  play: async ({ canvasElement }) => {
    const { thread } = await workPage(canvasElement);
    await listAll();
    await waitFor(
      () =>
        expect(thread).toHaveTextContent(
          `文件检查：${CHECKED.join('、')} 交给你超过 1 个工作小时还没打开过，已让 Coordinator 看一下`,
        ),
      LONG,
    );
    await userEvent.click(within(thread).getAllByRole('button', { name: /A5-1/ }).at(-1)!);
    await opened('A5-1');
    await waitFor(() => expect(notOpened()).toEqual(without('A5')), LONG);
  },
};

export const UnopenedLook: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 有五份没看过',
  parameters: UNREAD,
};
