import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { artifact, routerCall, workerSubmit } from '@/storybook/coordinator/build.ts';
import { nextSeq, replyAdvance, type WorkDemo } from '@/storybook/coordinator/work-demo.ts';
import { playCoordinator } from '@/storybook/fake-server/coordinators.ts';
import { phoneParts } from '@/storybook/phone-parts.ts';
import { annotationDrafts, server } from '@/storybook/runtime.ts';
import { openWaits, sidebarParts } from '@/storybook/sidebar-parts.ts';
import { PASSAGES, PLAN, REVIEW_ID, reviewWorld, SHOTS } from '@/storybook/scenes/coordinator-review.ts';
import { CoordinatorPage } from './CoordinatorPage.tsx';

// Files the user is asked to review (kb/docs/coordinator/ui/02-work.md「需要你审阅」「审阅一个文件」), through the app's
// routes and data layer: above the input, in the viewer, the left column, the Thread, on the desktop and the phone.

const wide = { viewport: { value: 'wide', isRotated: false } };
const phone = { viewport: { value: 'phone', isRotated: false } };

const meta = {
  title: 'Coordinator/审阅 Artifact',
  id: 'coordinator-review',
  component: CoordinatorPage,
  parameters: { url: paths.coordinator(REVIEW_ID), world: reviewWorld('one'), rails: ['components'] },
  globals: wide,
} satisfies Meta<typeof CoordinatorPage>;
export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const body = within(document.body);
const asks = () => body.findByRole('group', { name: '需要你审阅' }, LONG);
const noAsks = () => waitFor(() => expect(body.queryByRole('group', { name: '需要你审阅' })).toBeNull(), LONG);
const row = (n: number) => document.querySelector<HTMLElement>(`[data-artifact="A${n}"]`)!;
const left = (n: number, words: string) => waitFor(() => expect(row(n)).toHaveTextContent(words), LONG);
const sent = () => server.coordinatorWrites.filter((write) => write.call === 'send');
const viewer = () =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>('[role="dialog"]:has([data-viewer-head])');
    expect(found).not.toBeNull();
    return found!;
  }, LONG);
const noViewer = () => waitFor(() => expect(document.querySelector('[data-viewer-head]')).toBeNull(), LONG);
/** Opens the file from above the input. */
const review = async (title: string) => {
  await userEvent.click(await within(await asks()).findByRole('button', { name: new RegExp(title) }));
  return viewer();
};
const tab = (id: string) => within(body.getByRole('navigation', { name: '这次请你看的文件' })).getByRole('button', { name: new RegExp(id) });
/** The file shown is the one of this tab. */
const showing = (id: string) => waitFor(() => expect(tab(id)).toHaveAttribute('aria-current', 'true'), LONG);
/** LGTM as one presses it: not in the half second after it went on to the next file. */
const lgtm = async (id: string) => {
  await showing(id);
  await waitFor(async () => {
    await userEvent.click(body.getByRole('button', { name: 'LGTM' }));
    expect(tab(id)).toHaveAccessibleName(/LGTM/);
  }, LONG);
};
const press = async (name: string | RegExp) => userEvent.click(await body.findByRole('button', { name }, LONG));
const whole = () => body.findByRole<HTMLTextAreaElement>('textbox', { name: '整体意见' }, LONG);
const card = (files: string) => body.findByRole('region', { name: `请你审阅 ${files}` }, LONG);
const play = (step: (demo: WorkDemo) => WorkDemo) => playCoordinator(server, REVIEW_ID, step);

export const Work: Story = {
  tags: ['!test'],
  name: '自己走一遍 · 六个文件、三个问题都在等你',
  parameters: { world: reviewWorld('many') },
};

export const Result: Story = {
  tags: ['!test'],
  name: '结果 · 看完就合入',
  parameters: { world: reviewWorld('result') },
};

export const Finished: Story = {
  tags: ['!test'],
  name: '结果 · 已经合入，看完不用叫醒 Coordinator',
  parameters: { world: reviewWorld('finished') },
};

export const Mixed: Story = {
  tags: ['!test'],
  name: '结果和方案一起 · 结果点已读，方案点 LGTM 再 Send',
  parameters: { world: reviewWorld('mixed') },
};

export const Lgtm: Story = {
  name: '等你审阅的文件四处都看得到；只有一份时没有标签和 Review，点 LGTM 只是记下，点 Send 发出一条消息，查看器关上，四处都换成 LGTM；没送到时取消，又回到等你审阅',
  play: async () => {
    const line = await asks();
    expect(line).toHaveTextContent('A5-1窄屏搜索框的截图');
    await left(5, '等你审阅');
    within(await card(SHOTS)).getByRole('button', { name: '去审阅' });
    const dialog = await review('窄屏搜索框的截图');
    for (const words of ['A5-1', '窄屏搜索框的截图', 'search-web', 'T2', '按钮的文字，和没有结果时的样子'])
      expect(dialog).toHaveTextContent(words);
    await waitFor(() => expect(dialog.querySelectorAll('img').length).toBe(2), LONG);
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Review' })).toBeNull();
    const send = within(dialog).getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();
    const mark = within(dialog).getByRole('button', { name: 'LGTM' });
    await userEvent.click(mark);
    expect(mark).toHaveAttribute('aria-pressed', 'true');
    // Again takes it off.
    await userEvent.click(mark);
    expect(send).toBeDisabled();
    await userEvent.click(mark);
    expect(sent()).toEqual([]);
    await userEvent.click(send);
    await noViewer();
    expect(sent()).toEqual([
      expect.objectContaining({ text: '', review: [{ artifact: SHOTS, verdict: 'lgtm' }] }),
    ]);
    await noAsks();
    await left(5, 'LGTM');
    expect(await card(SHOTS)).toHaveTextContent('你点了 LGTM');

    await press('取消发送');
    await asks();
    await left(5, '等你审阅');
  },
};

export const Group: Story = {
  name: '三份一起审阅：LGTM 一份、写一份意见、搁置一份，Review 里看得到各是什么，按一次 Send 发出一条消息，查看器关上',
  parameters: { world: reviewWorld('group') },
  play: async () => {
    const dialog = await review('搜索二期：总 plan');
    expect(dialog.querySelector('.rv-head h2')).toHaveTextContent('T6搜索二期的规划');
    expect(dialog).toHaveTextContent('三份一起看。总 plan 定了，另外两份才好开工。');
    const start = body.getByRole('button', { name: 'Review' });
    expect(start).toBeDisabled();
    await lgtm('A10-1');
    await showing('A11-1');
    await press('写意见');
    await waitFor(async () => expect(await whole()).toHaveFocus());
    await userEvent.type(await whole(), '同义词先放十个');
    // ⌘↵ puts the comments away: with several files they go together.
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(body.queryByRole('complementary', { name: '意见' })).toBeNull();
    expect(sent()).toEqual([]);

    await press('Review');
    const list = within(await body.findByRole('dialog', { name: '要发给 Coordinator 的' }, LONG));
    expect(list.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'A10-1搜索二期：总 planLGTM',
      'A11-1一期：拼音和同义词1 条意见同义词先放十个',
      'A12-1二期：跨项目搜索',
      'Send 2 份',
    ]);
    list.getByText('还没处理，这次不发');
    // A row goes to its file.
    await userEvent.click(list.getByRole('button', { name: /A12-1/ }));
    await showing('A12-1');
    await press('搁置');
    await userEvent.type(await body.findByRole('textbox', { name: '附一句话' }), '月底再看{Meta>}{Enter}{/Meta}');
    expect(tab('A12-1')).toHaveAccessibleName(/搁置/);
    expect(sent()).toEqual([]);

    await press('Send 3 份');
    await noViewer();
    expect(sent()).toEqual([
      expect.objectContaining({
        text: '',
        refs: [
          { to: 'A11-1', text: '同义词先放十个' },
          { to: 'A12-1', text: '月底再看' },
        ],
        review: [
          { artifact: 'A10-1', verdict: 'lgtm' },
          { artifact: 'A12-1', verdict: 'shelved' },
        ],
      }),
    ]);
    await left(10, 'LGTM');
    await left(11, '提过意见');
    await left(12, '已搁置');
  },
};

export const NextAfterLgtm: Story = {
  name: '点了 LGTM 就到下一份：LGTM 还在原来的位置，标签里的标题也不动，正文以上都不动；连点两下只记一份；先发一部分，查看器不关，停在没处理的那一份，写明还有几份；都发完才关上',
  parameters: { world: reviewWorld('group') },
  play: async () => {
    const dialog = await review('搜索二期：总 plan');
    const places = () =>
      ['.rv-head', '.rv-tabs', '.rv-ask', '.rv-dec .lgtm', '.do .send', '.rv-body'].map((part) => {
        const { left, top, width } = dialog.querySelector(part)!.getBoundingClientRect();
        return [part, left, top, width];
      }).concat(
        [...dialog.querySelectorAll('.rv-tab :is(.num, .tt)')].map((each) => {
          const { left, top, width } = each.getBoundingClientRect();
          return [each.textContent!, left, top, width];
        }),
      );
    const before = places();
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'LGTM' }));
    await showing('A11-1');
    expect(tab('A10-1')).toHaveAccessibleName(/LGTM/);
    expect(tab('A11-1')).not.toHaveAccessibleName(/LGTM/);
    expect(places()).toEqual(before);

    await press('Send 1 份');
    await waitFor(() => expect(dialog.querySelector('.rv-tell')).toHaveTextContent('A10-1 已发给 Coordinator，还有 2 份没处理'), LONG);
    await showing('A11-1');
    expect(sent()).toHaveLength(1);
    await waitFor(() => expect(tab('A10-1')).toHaveAccessibleName(/LGTM 过/), LONG);
    // The last to be dealt with: it stays there.
    await lgtm('A11-1');
    await lgtm('A12-1');
    await showing('A12-1');
    await press('Send 2 份');
    await noViewer();
    expect(sent()).toHaveLength(2);
  },
};

export const Leave: Story = {
  name: '没发就关：×、Esc 都先问；接着看什么都不变；先不发，上方和左栏写着没发，再打开都还在；在提问里点 Send 就发出去，还有没处理的就到那一份，已发的不再问',
  parameters: { world: reviewWorld('group') },
  play: async () => {
    let dialog = await review('搜索二期：总 plan');
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    // Nothing done, nothing asked.
    await noViewer();

    dialog = await review('搜索二期：总 plan');
    await lgtm('A10-1');
    await showing('A11-1');
    await press('写意见');
    await userEvent.type(await whole(), '先放十个');
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    const asked = () => body.findByRole('alertdialog', { name: '2 份处理了，还没发' }, LONG);
    expect(within(await asked()).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual([
      'A10-1搜索二期：总 planLGTM',
      'A11-1一期：拼音和同义词1 条意见',
    ]);
    await userEvent.click(within(await asked()).getByRole('button', { name: '接着看' }));
    await waitFor(() => expect(body.queryByRole('alertdialog')).toBeNull(), LONG);
    await showing('A11-1');
    dialog.focus();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(within(await asked()).getByRole('button', { name: '先不发' }));
    await noViewer();
    expect(sent()).toEqual([]);
    expect(await asks()).toHaveTextContent('LGTM 没发');
    await left(10, 'LGTM 没发');
    await left(11, '1 条意见没发');

    dialog = await review('搜索二期：总 plan');
    const list = () => body.queryByRole('complementary', { name: '意见' });
    expect(tab('A10-1')).toHaveAccessibleName(/LGTM/);
    expect(tab('A11-1')).toHaveAccessibleName(/1 条意见/);
    // Each file by itself: the comments stand beside the one that has some, and only there.
    expect(list()).toBeNull();
    await userEvent.click(tab('A11-1'));
    await showing('A11-1');
    expect(list()).toHaveTextContent('A11-1');
    await userEvent.click(tab('A12-1'));
    await showing('A12-1');
    expect(list()).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await userEvent.click(within(await asked()).getByRole('button', { name: 'Send 2 份' }));
    await waitFor(() => expect(sent()).toHaveLength(1), LONG);
    await showing('A12-1');
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();
  },
};

/** From the line above the input, with nothing asked. */
const shelveRow = (id: string) => press(`搁置 ${id}`);

export const Shelve: Story = {
  name: '搁置：在对话框上方点一下就好，Thread 里只多一行灰字，取消后回到等你审阅，搁置放回没发；在查看器里先写明后果，附的话跟着 Send 原样发出',
  play: async () => {
    await shelveRow(SHOTS);
    await noAsks();
    await left(5, '已搁置');
    expect(sent()[0]).toMatchObject({ text: '', review: [{ artifact: SHOTS, verdict: 'shelved' }] });
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.rv-line');
      expect(found).not.toBeNull();
      return found!;
    }, LONG);
    expect(line).toHaveTextContent('窄屏搜索框的截图');
    await userEvent.click(within(line).getByRole('button', { name: '取消搁置' }));

    // Taken back it is not sent, and still pressed in the viewer.
    await left(5, '搁置没发');
    const dialog = await review('窄屏搜索框的截图');
    expect(within(dialog).getByRole('button', { name: '搁置' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(dialog).getByRole('button', { name: '搁置' }));
    await body.findByText(/不算同意。T2 先停着/);
    await userEvent.type(await body.findByRole('textbox', { name: '附一句话' }), '先等性能的数据出来');
    await userEvent.click(within(body.getByRole('dialog', { name: `先不看 ${SHOTS}` })).getByRole('button', { name: '好了' }));
    expect(sent()).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()[1]).toMatchObject({
      refs: [{ to: SHOTS, text: '先等性能的数据出来' }],
      review: [{ artifact: SHOTS, verdict: 'shelved' }],
    });
    await left(5, '已搁置');
  },
};

export const NewVersion: Story = {
  name: '请你看的文件又交了一版：上方仍是一行，打开的是新版，写明请你看的是哪一版；搁置过的文件交了新版仍是已搁置，写明两版各是哪个',
  play: async () => {
    play((demo) => {
      const { artifacts, entries } = demo.work;
      const entry = nextSeq(demo);
      const now = new Date().toISOString();
      const before = artifacts.at(-1)!;
      const next = artifact(5, before.title, { ...before, version: 2, entry, fileId: before.fileId, createdAt: now });
      const work = {
        ...demo.work,
        artifacts: [...artifacts, next],
        entries: [...entries, workerSubmit(entry, now, before.worker, ['A5-2'])],
      };
      return { ...demo, work };
    });
    await waitFor(async () => expect(await asks()).toHaveTextContent('A5-2'), LONG);
    const dialog = await review('窄屏搜索框的截图');
    await within(dialog).findByText(/请你看的是 A5-1，这是后来交的 A5-2/);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();
    await shelveRow('A5-2');
    await left(5, '已搁置');
  },
};

export const LeftColumn: Story = {
  name: '左栏：等审阅和已搁置的排在前面，标着 LGTM、提过意见、已搁置和新版；Thread 的卡片写着每次请你看的结果，撤回的写明原因',
  parameters: { world: reviewWorld('past') },
  play: async () => {
    await left(8, '已搁置');
    await left(8, '有新版 A8-2');
    await left(2, 'LGTM');
    await left(3, '提过意见');
    expect(document.querySelector('[data-artifact]')).toBe(row(8));
    expect(row(9)).not.toHaveTextContent('等你审阅');
    await noAsks();
    expect(await card('A9-1')).toHaveTextContent('不用看了：你说压测由我定，8 毫秒够用');
    expect(await card('A8-1')).toHaveTextContent('你搁置了');
    // Shelved, with a newer version: LGTM on what is there now, and it stands.
    await userEvent.click(row(8));
    const dialog = await viewer();
    await within(dialog).findByText(/你搁置的是 A8-1，这是后来交的 A8-2。T5 先停着/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'LGTM' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await noViewer();
    await left(8, 'LGTM');
    expect(sent()[0]).toMatchObject({ review: [{ artifact: 'A8-2', verdict: 'lgtm' }] });
  },
};

export const WithQuestions: Story = {
  name: '文件和问题同时等你：上方两块，文件在上；审阅一份发完就关上，问题仍在上方等着；答题面板里只有问题，不提还有文件在等',
  parameters: { world: reviewWorld('many') },
  play: async () => {
    const above = await asks();
    expect(within(above).getAllByRole('button', { name: /^搁置/ })).toHaveLength(3);
    const question = body.getByRole('button', { name: /问了 3 个问题/ });
    expect(above.compareDocumentPosition(question) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const dialog = await review('搜索接口的 plan');
    // What was asked for by itself is by itself.
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'LGTM' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()).toHaveLength(1);
    await press(/问了 3 个问题/);
    const panel = await body.findByRole('region', { name: '回答问题' }, LONG);
    await within(panel).findByRole('button', { name: '核对答案' });
    expect(panel).not.toHaveTextContent('等你审阅');
  },
};

export const OwnPage: Story = {
  name: '从通知进来的独立页：发完回到这个 Coordinator，还有问题等你也一样',
  parameters: { url: paths.coordinatorArtifact(REVIEW_ID, PLAN), world: reviewWorld('many') },
  play: async () => {
    const dialog = await viewer();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'LGTM' }, LONG));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()).toHaveLength(1);
    await body.findByRole('button', { name: /问了 3 个问题/ }, LONG);
  },
};

export const OneOfAll: Story = {
  name: '从左栏打开处理过的一份，当时只请你看了这一份：没有标签，左右键也不到别的文件去，发完就关上',
  parameters: { world: reviewWorld('many') },
  play: async () => {
    await press(/显示其余/);
    await left(2, 'LGTM');
    await userEvent.click(row(2));
    const dialog = await viewer();
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    dialog.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(dialog.querySelector('.rv-head')).toHaveTextContent('A2-1');
    await press('写意见');
    await userEvent.type(await whole(), '补一句为什么不用 Meilisearch');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await noViewer();
    expect(sent()).toHaveLength(1);
    await left(2, '提过意见');
    expect(await asks()).toHaveTextContent('A5-1');
  },
};

const tabsIn = (name: string) => within(body.getByRole('navigation', { name })).getAllByRole('button');
const words = (tabs: HTMLElement[]) => tabs.map(({ textContent }) => textContent);
/** What is said of a tab where it is only a mark: to the pointer, and to who does not see it. */
const names = (tabs: HTMLElement[]) => tabs.map((each) => each.getAttribute('aria-label'));
const TURN = '一起打开的文件';
const DEALT = [
  '方案，A10-1 搜索二期：总 plan，LGTM 过',
  '方案，A11-1 一期：拼音和同义词，提过意见',
  '方案，A12-1 二期：跨项目搜索，已搁置',
];

export const DealtTogether: Story = {
  name: '一次请你看的三份都处理完了：从自己的地址、卡片、左栏点开，还是这三个标签，各写着当时怎么处理的；给其中一份补一条意见，发完就关上',
  parameters: { url: paths.coordinatorArtifact(REVIEW_ID, 'A10-1'), world: reviewWorld('dealt') },
  play: async () => {
    let dialog = await viewer();
    const asked = () => names(tabsIn('这次请你看的文件'));
    await waitFor(() => expect(asked()).toEqual(DEALT), LONG);
    // On the tab that is a mark at its end, and no words.
    expect(words(tabsIn('这次请你看的文件'))).toEqual(['A10-1搜索二期：总 plan', 'A11-1一期：拼音和同义词', 'A12-1二期：跨项目搜索']);
    for (const each of tabsIn('这次请你看的文件')) expect(each.querySelector('.mark svg')).toBeVisible();
    expect(dialog.querySelector('.rv-head h2')).toHaveTextContent('T6搜索二期的规划');
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(within(await card('A10-1、A11-1、A12-1')).getByRole('button', { name: '查看 A11-1' }));
    await showing('A11-1');
    expect(asked()).toEqual(DEALT);
    await userEvent.click(within(await viewer()).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(row(12));
    await showing('A12-1');
    dialog = await viewer();
    expect(asked()).toEqual(DEALT);
    dialog.focus();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await showing('A10-1');
    // When they approved it is the way to that message of theirs.
    await userEvent.click(within(dialog).getByRole('button', { name: /^你.+ 批准了，在 Thread 里看$/ }));
    await noViewer();
    await waitFor(() => {
      const { top, bottom } = body.getByText(/^LGTM/, { selector: '.crd *' }).getBoundingClientRect();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(bottom).toBeLessThanOrEqual(window.innerHeight);
    }, LONG);
    await userEvent.click(row(12));
    dialog = await viewer();
    dialog.focus();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await showing('A10-1');
    await press('写意见');
    await userEvent.type(await whole(), '先不做跨项目的');
    expect(tab('A10-1')).toHaveAccessibleName(/1 条意见/);
    await press('Send 1 份');
    await noViewer();
    expect(sent()).toEqual([expect.objectContaining({ refs: [{ to: 'A10-1', text: '先不做跨项目的' }] })]);
  },
};

/** What a Worker submits later, in the turn of its last files; asked for by itself when `asks`. */
const submitted = (files: [n: number, version: number, name: string][], asks = false) =>
  play((demo) => {
    const { artifacts, entries } = demo.work;
    const now = new Date().toISOString();
    const { worker, turn, about, path } = artifacts.at(-1)!;
    const first = nextSeq(demo);
    const more = files.map(([n, version, name], at) =>
      artifact(n, name, {
        version,
        worker,
        turn,
        about,
        name: `${name}.md`,
        path: artifacts.find((each) => each.n === n)?.path ?? path.replace(/[^/]+$/, `${name}.md`),
        mime: 'text/markdown',
        entry: first + at,
        createdAt: now,
      }),
    );
    const ids = files.map(([n, version]) => `A${n}-${version}`);
    const calls = ids.map((id, at) => workerSubmit(first + at, now, worker, [id]));
    const call = routerCall(first + ids.length, now, null, 'request_review', { artifacts: ids }, ids);
    return {
      ...demo,
      work: { ...demo.work, artifacts: [...artifacts, ...more], entries: [...entries, ...calls, ...(asks ? [call] : [])] },
    };
  });

export const SameTurn: Story = {
  name: '没请你审阅过的文件：旁边是同一回合交的几份，标签后面没有字，请你审阅的那一份不在里面；开着的时候又交了文件，标签不变，关上再开才有；放不下时能左右滚动，打开的那一份看得见',
  parameters: { world: reviewWorld('dealt') },
  play: async () => {
    // Asked for by itself: no tabs.
    let dialog = await review('一期上线的步骤');
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(row(14));
    dialog = await viewer();
    const three = ['A13-1一期的改动', 'A14-1一期的验证记录', 'A15-1一期前后的耗时'];
    expect(words(tabsIn(TURN))).toEqual(three);
    expect(tabsIn(TURN)[1]).toHaveAttribute('aria-current', 'true');
    submitted([17, 18, 19, 20, 21].map((n) => [n, 1, `第 ${n - 16} 份补充材料`]));
    await left(21, '第 5 份补充材料');
    expect(words(tabsIn(TURN))).toEqual(three);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(row(21));
    await viewer();
    expect(tabsIn(TURN)).toHaveLength(8);
    const row8 = body.getByRole('navigation', { name: TURN });
    expect(row8.scrollWidth).toBeGreaterThan(row8.clientWidth);
    const inSight = (id: string) => {
      const box = tabsIn(TURN).find(({ textContent }) => textContent!.startsWith(id))!.getBoundingClientRect();
      const { left, right } = row8.getBoundingClientRect();
      expect(box.left).toBeGreaterThanOrEqual(left - 1);
      expect(box.right).toBeLessThanOrEqual(right + 1);
    };
    await waitFor(() => inSight('A21-1'), LONG);
    // The row gets wider and narrower: the one shown stays in sight.
    const { clientWidth } = row8;
    await press('最大化');
    await waitFor(() => expect(row8.clientWidth).toBeGreaterThan(clientWidth), LONG);
    await waitFor(() => inSight('A21-1'), LONG);
    await press('退出最大化');
    await waitFor(() => expect(row8.clientWidth).toBe(clientWidth), LONG);
    await waitFor(() => inSight('A21-1'), LONG);
    // Round to the first.
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => inSight('A13-1'), LONG);
  },
};

export const AskedAgain: Story = {
  name: '一次请你看的三份里，有一份改过又单独请你审阅：从那次的卡片点开还是当时的三份，从左栏点开就不带它；它自己没有标签',
  parameters: { world: reviewWorld('dealt') },
  play: async () => {
    submitted([[11, 2, '一期：拼音和同义词（改）']], true);
    await left(11, '等你审阅');
    await userEvent.click(within(await card('A10-1、A11-1、A12-1')).getByRole('button', { name: '查看 A10-1' }));
    let dialog = await viewer();
    await showing('A10-1');
    expect(names(tabsIn('这次请你看的文件'))).toEqual([DEALT[0], '方案，A11-1 一期：拼音和同义词，旧版', DEALT[2]]);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await press(/显示其余/);
    await userEvent.click(row(10));
    dialog = await viewer();
    expect(names(tabsIn('这次请你看的文件'))).toEqual([DEALT[0], DEALT[2]]);
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noViewer();

    await userEvent.click(row(11));
    dialog = await viewer();
    expect(dialog.querySelector('.rv-head')).toHaveTextContent('A11-2');
    expect(within(dialog).queryByRole('navigation')).toBeNull();
  },
};

export const Ended: Story = {
  name: 'Coordinator 已经 End：请你看过的几份还是一排标签，能换着看，不能再处理',
  parameters: { world: reviewWorld('dealt') },
  play: async () => {
    play((demo) => ({ ...demo, work: { ...demo.work, life: { state: 'ended', endedAt: new Date().toISOString() } } }));
    await waitFor(() => expect(body.queryByRole('textbox', { name: /对 Coordinator 说/ })).toBeNull(), LONG);
    await press(/显示其余/);
    await userEvent.click(row(10));
    const dialog = await viewer();
    expect(names(tabsIn('这次请你看的文件'))).toEqual(DEALT);
    await userEvent.click(tab('A12-1'));
    await showing('A12-1');
    expect(within(dialog).queryByRole('button', { name: /^(LGTM|搁置|写意见|Review|Send.*)$/ })).toBeNull();
  },
};

export const OwnWindow: Story = {
  name: '在新窗口里：没有「在新窗口打开」；只发了一份，窗口不关，到下一份；这一次请你看的都发完，才关掉窗口',
  parameters: { url: paths.coordinatorArtifact(REVIEW_ID, 'A10-1'), world: reviewWorld('group') },
  beforeEach: () => {
    const { name, close } = window;
    window.name = 'artifact-story';
    window.close = fn();
    return () => Object.assign(window, { name, close });
  },
  play: async () => {
    const dialog = await viewer();
    // It is that window already.
    expect(within(dialog).queryByRole('link', { name: '在新窗口打开' })).toBeNull();
    await press('写意见');
    await userEvent.type(await whole(), '先做一期');
    await press('Send 1 份');
    await waitFor(() => expect(dialog.querySelector('.rv-tell')).toHaveTextContent('A10-1 已发给 Coordinator，还有 2 份没处理'), LONG);
    await showing('A11-1');
    expect(window.close).not.toHaveBeenCalled();
    await lgtm('A11-1');
    await lgtm('A12-1');
    await press('Send 2 份');
    await waitFor(() => expect(window.close).toHaveBeenCalledOnce(), LONG);
    expect(sent()).toHaveLength(2);
  },
};

export const Withdrawn: Story = {
  name: 'Coordinator 撤回：上方和左栏的等你审阅都消失，卡片写明原因；正开着的查看器写明不用看了',
  play: async () => {
    const dialog = await review('窄屏搜索框的截图');
    play((demo) => {
      const args = { artifacts: [SHOTS], reason: '搜索框改成了弹出的面板，截图要重做' };
      const call = routerCall(nextSeq(demo), new Date().toISOString(), null, 'withdraw_review', args, [SHOTS]);
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, call] } };
    });
    await within(dialog).findByText(/Coordinator 撤回了，不用看了：搜索框改成了弹出的面板/, undefined, LONG);
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: 'LGTM' })).toBeNull());
    await userEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    await noAsks();
    expect(await card(SHOTS)).toHaveTextContent('不用看了：搜索框改成了弹出的面板');
    expect(row(5)).not.toHaveTextContent('等你审阅');
  },
};

export const WithdrawnMeanwhile: Story = {
  name: '点 Send 时其中一份刚被撤回：一份都没发，查看器不关，写明是哪一份，写的意见还在，再点一次就发剩下的',
  parameters: { world: reviewWorld('group') },
  play: async () => {
    const dialog = await review('搜索二期：总 plan');
    await lgtm('A10-1');
    await showing('A11-1');
    await press('写意见');
    await userEvent.type(await whole(), '先放十个');
    const send = within(dialog).getByRole('button', { name: 'Send 2 份' });
    const seen = server.coordinatorWrites.length;
    play((demo) => {
      const args = { artifacts: ['A10-1'], reason: '总 plan 要重写' };
      const call = routerCall(nextSeq(demo), new Date().toISOString(), null, 'withdraw_review', args, ['A10-1']);
      return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, call] } };
    });
    // Before the page has heard of it.
    send.click();
    await waitFor(
      () =>
        expect(dialog.querySelector('.rv-tell')).toHaveTextContent(
          '都没发出去：A10-1 刚被 Coordinator 撤回，不用看了。你处理的都还在，再点一次就发',
        ),
      LONG,
    );
    expect(await whole()).toHaveValue('先放十个');
    expect(tab('A10-1')).toHaveAccessibleName(/撤回了/);
    await press('Send 1 份');
    await showing('A12-1');
    const said = server.coordinatorWrites.slice(seen).filter(({ call }) => call === 'send');
    expect(said.at(-1)).toEqual(expect.objectContaining({ refs: [{ to: 'A11-1', text: '先放十个' }] }));
    expect(said.at(-1)).not.toHaveProperty('review');
    await left(11, '提过意见');
  },
};

export const Overview: Story = {
  name: 'Overview：列出等你审阅的和你搁置的文件，各属于哪个 Task；处理掉一个，最新的卡片跟着变',
  parameters: { world: reviewWorld('many') },
  play: async () => {
    await press('Overview');
    await press('开始进行 Overview');
    await body.findByText('/overview', undefined, LONG);
    play((demo) => replyAdvance(demo));
    const written = await body.findByRole('region', { name: 'Overview' }, LONG);
    for (const words of ['A3-2', '搜索接口的 plan', 'A5-1', '你搁置的', 'A8-2']) expect(written).toHaveTextContent(words);
    const lines = () => within(written).getAllByRole('listitem').filter((each) => each.querySelector('.stale'));
    expect(lines()).toHaveLength(0);
    await shelveRow(PLAN);
    await waitFor(() => expect(written).toHaveTextContent('你搁置了'), LONG);
  },
};

export const Phone: Story = {
  name: '手机：对话框上方是等得最久的一个，其余收在一行里；打开看，写整体意见，收起来再发，发完就关上，还有问题等你也一样',
  globals: phone,
  parameters: { world: reviewWorld('many') },
  play: async () => {
    const above = await asks();
    expect(above).toHaveTextContent('搜索接口的 plan');
    await press('还有 5 个文件要你审阅');
    const sheet = await body.findByRole('dialog', { name: '需要你审阅 6 个文件' }, LONG);
    await userEvent.click(within(sheet).getByRole('button', { name: /窄屏搜索框的截图/ }));
    const dialog = await viewer();
    expect(dialog).toHaveTextContent('按钮的文字，和没有结果时的样子');
    await userEvent.click(await within(dialog).findByRole('button', { name: '写意见' }));
    const field = await whole();
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.type(field, '「清空」换成图标');
    await userEvent.click(within(body.getByRole('dialog', { name: /^意见/ })).getByRole('button', { name: '好了' }));
    await waitFor(() => expect(body.queryByRole('dialog', { name: /^意见/ })).toBeNull(), LONG);
    expect(sent()).toEqual([]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(sent()[0]).toMatchObject({ refs: [{ to: SHOTS, text: '「清空」换成图标' }] }),
    );
    await noViewer();
    await body.findByRole('textbox', { name: /对 Coordinator 说/ }, LONG);
  },
};

export const PhoneHandled: Story = {
  name: '手机：从通知打开，直接是请你看的文件；点 LGTM、再点 Send 后回到 Coordinator，上方那一块不见了',
  globals: phone,
  parameters: { url: `${paths.coordinator(REVIEW_ID)}?request=5`, world: reviewWorld('one') },
  play: async () => {
    await userEvent.click(await body.findByRole('button', { name: 'LGTM' }, LONG));
    await userEvent.click(body.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sent()[0]).toMatchObject({ review: [{ artifact: SHOTS, verdict: 'lgtm' }] }));
    await noViewer();
    await body.findByRole('textbox', { name: /对 Coordinator 说/ }, LONG);
    await noAsks();
  },
};

export const PhoneGroup: Story = {
  name: '手机：顶上只有编号、标题和「文件信息」，底下左边处理这一份、右边 Review；几份各写意见，在 Review 里一次发走，到没处理的那一份，附一句话搁置它',
  globals: phone,
  parameters: { world: reviewWorld('group') },
  play: async () => {
    await press('审阅 A10-1');
    const dialog = await viewer();
    const top = dialog.querySelector<HTMLElement>('.rv-head')!;
    expect(within(top).queryByRole('button', { name: /Review|Send/ })).toBeNull();
    expect(within(top).queryByRole('link')).toBeNull();
    const middle = (part: string) => {
      const { top, height } = dialog.querySelector(part)!.getBoundingClientRect();
      return top + height / 2;
    };
    expect(Math.abs(middle('.rv-head h3') - middle('.rv-head .f2 .rv-q'))).toBeLessThan(2);
    const bar = within(dialog.querySelector<HTMLElement>('.rv-bar')!);
    expect(bar.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['搁置', '写意见', 'LGTM', 'Review']);
    expect(dialog.querySelector('.rv-bar .rv-dec')!.getBoundingClientRect().width).toBeGreaterThan(innerWidth / 2);

    const say = async (words: string) => {
      await press('写意见');
      const field = await whole();
      await waitFor(() => expect(field).toHaveFocus());
      await userEvent.type(field, words);
      await userEvent.click(within(body.getByRole('dialog', { name: /^意见/ })).getByRole('button', { name: '好了' }));
      await waitFor(() => expect(body.queryByRole('dialog', { name: /^意见/ })).toBeNull(), LONG);
    };
    await say('先做一期');
    await userEvent.click(tab('A11-1'));
    await say('同义词先放十个');
    await press('Review，2 份处理了没发');
    const sheet = within(await body.findByRole('dialog', { name: /^要发给 Coordinator 的/ }, LONG));
    await userEvent.click(sheet.getByRole('button', { name: 'Send 2 份' }));
    await waitFor(() =>
      expect(sent()[0]).toMatchObject({
        refs: [
          { to: 'A10-1', text: '先做一期' },
          { to: 'A11-1', text: '同义词先放十个' },
        ],
      }),
    );
    await showing('A12-1');
    await within(dialog).findByText('2 份已发给 Coordinator，还有 1 份没处理', undefined, LONG);
    // The first two are handled now: their tabs say so and the three still fit the phone.
    const tabs = tabsIn('这次请你看的文件');
    expect(tabs).toHaveLength(3);
    for (const each of tabs) expect(each.getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);

    await press('搁置');
    const later = within(await body.findByRole('dialog', { name: '先不看 A12-1' }, LONG));
    await userEvent.type(later.getByRole('textbox', { name: '附一句话' }), '月底再看');
    await userEvent.click(later.getByRole('button', { name: '搁置' }));
    await press('Review，1 份处理了没发');
    const rest = within(await body.findByRole('dialog', { name: /^要发给 Coordinator 的/ }, LONG));
    await userEvent.click(rest.getByRole('button', { name: 'Send 1 份' }));
    await waitFor(() =>
      expect(sent()[1]).toMatchObject({
        refs: [{ to: 'A12-1', text: '月底再看' }],
        review: [{ artifact: 'A12-1', verdict: 'shelved' }],
      }),
    );
  },
};

/** What waits in the sidebar: one request a row, however many files it asked for. */
export const Home: Story = {
  name: '侧栏的「待处理」：一次请你看的几个文件是一行；点了直接打开第一个',
  beforeEach: openWaits,
  parameters: { url: paths.deck(), world: reviewWorld('many') },
  play: async ({ canvasElement }) => {
    const request = await sidebarParts(canvasElement).wait('搜索二期：总 plan，另有 2 个文件');
    await userEvent.click(request);
    const dialog = await viewer();
    expect(dialog).toHaveTextContent('A10-1');
  },
};

export const PhoneHome: Story = {
  name: '手机的「待处理」：要你审阅的几个文件也是一行，点了直接打开第一个',
  beforeEach: openWaits,
  globals: phone,
  parameters: { url: paths.coordinators(), world: reviewWorld('group') },
  play: async () => {
    await userEvent.click(await phoneParts().wait('搜索二期：总 plan，另有 2 个文件'));
    const dialog = await viewer();
    expect(dialog).toHaveTextContent('A10-1');
  },
};
