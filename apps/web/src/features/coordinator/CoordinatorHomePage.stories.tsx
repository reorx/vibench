import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { DemoPanel } from '@/storybook/coordinator/DemoPanel.tsx';
import { sessionView } from '@/storybook/coordinator/project.ts';
import { workerThought } from '@/lib/coordinator-work.ts';
import {
  type AppDemo,
  appAdvance,
  appCreate,
  appEnd,
  appHome,
  appNext,
  appNow,
  appOpen,
  appRename,
  appReopen,
  appRetry,
  appRows,
  appSend,
  appStart,
  current,
  PROJECTS,
} from '@/storybook/coordinator/home-demo.ts';
import { CoordinatorHomePage } from './CoordinatorHomePage.tsx';
import { CoordinatorWorkPage } from './CoordinatorWorkPage.tsx';
import { useStoryOutbox } from '@/storybook/coordinator/outbox.ts';
import { deputyCoordinator, overnight } from '@/storybook/scenes/coordinator-deputy.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import { useDraftStore } from './use-draft-store.ts';

// Coordinator 首页和工作页之间来回（桌面，kb/docs/coordinator/ui/01-home.md、02-work.md）：几条 Coordinator，
// 选项目新建一条空的，说第一句，看 Task 和 Worker，End、回首页、Reopen 再说；另一条 Router 停下了，从
// 「等你处理」进去重试。fixture（src/storybook/coordinator/home-demo.ts）扮演 Server：持有每一条、投影出首页的
// 行、按左下角「演示」放出下一步。两个页面组件只接数据和动作。没有接 Server 和路由。

/** What each 「新建」 asked for besides the project, for the stories to check. */
const createdWith: { projectId: string; routerMode?: string }[] = [];

/** `holdSends`: a send's receipt waits until 「放行」 is pressed; the words reach the server then. */
function App({ start, holdSends = false }: { start: () => AppDemo; holdSends?: boolean }) {
  const [app, setApp] = useState(start);
  const [open, setOpen] = useState<string | null>(null);
  const [held, setHeld] = useState<(() => void)[]>([]);
  const latest = useRef(app);
  latest.current = app;
  // What the user is writing, per Coordinator, and what is on its way: kept here so it outlives the work page.
  const drafts = useDraftStore();
  // Bound to the Coordinator it was sent from when it is written, not looked up when it lands.
  const outbox = useStoryOutbox(async (id, { text, sendId }) => {
    const write = () => {
      latest.current = appSend(latest.current, id, text, sendId);
      setApp(latest.current);
      return latest.current.coordinators.find((each) => each.id === id)!.demo.work.entries.at(-1)!;
    };
    if (!holdSends) return write();
    return new Promise<ThreadEntry>((resolve) => setHeld((all) => [...all, () => resolve(write())]));
  });
  const coordinator = current(app);
  const go = (change: (app: AppDemo) => AppDemo) => {
    setOpen(null);
    setApp(change);
  };
  const ended = coordinator?.demo.work.life.state === 'ended';
  return (
    <div style={{ height: '100vh', position: 'relative' }}>
      {coordinator ? (
        <CoordinatorWorkPage
          key={coordinator.id}
          work={{
            ...coordinator.demo.work,
            router: { ...coordinator.demo.work.router, session: sessionView(coordinator.demo.work) },
            renderThought: (id) => workerThought(coordinator.demo.sessions[id] ?? []),
          }}
          now={coordinator.demo.now}
          openWorker={open}
          session={open ? { items: coordinator.demo.sessions[`as_${open}`] ?? [] } : null}
          freshTasks={new Set(coordinator.demo.fresh)}
          focus={app.view.kind === 'work' ? app.view.focus : null}
          onOpenWorker={setOpen}
          drafts={drafts}
          draftKey={coordinator.id}
          onDraft={(text) => drafts.edit(coordinator.id, text)}
          onCompose={() => drafts.compose(coordinator.id)}
          outbox={outbox}
          onSend={() => {
            const content = drafts.take(coordinator.id);
            if (content) outbox.send(coordinator.id, content);
          }}
          onHome={() => go(appHome)}
          onRename={(text) => setApp((now) => appRename(now, text))}
          onEnd={() => setApp(appEnd)}
          onReopen={() => setApp(appReopen)}
          onRetry={() => setApp(appRetry)}
        />
      ) : (
        <CoordinatorHomePage
          coordinators={appRows(app)}
          projects={app.projects}
          now={appNow(app)}
          onOpen={(id, target) => go((now) => appOpen(now, id, target ?? null))}
          onCreate={(projectId, options) => {
            createdWith.push({ projectId, ...(options.routerMode && { routerMode: options.routerMode }) });
            go((now) => appCreate(now, projectId));
          }}
        />
      )}
      <DemoPanel
        label="演示"
        next={appNext(app)}
        idle={
          !coordinator
            ? '在首页：新建一条，或点一行进去'
            : ended
              ? '已经 end：底下或 title ⌄ 里点 Reopen'
              : '说一句，Coordinator 会收下'
        }
        onNext={() => setApp(appAdvance)}
      />
      {held.length > 0 ? (
        <aside aria-label="发送回执" style={{ position: 'absolute', left: 280, bottom: 12, zIndex: 60 }}>
          <button
            type="button"
            onClick={() => {
              const [first, ...rest] = held;
              setHeld(rest);
              first!();
            }}
          >
            放行最早的发送回执（共 {held.length} 个）
          </button>
        </aside>
      ) : null}
    </div>
  );
}

const meta = {
  title: 'Coordinator/首页',
  id: 'coordinator-home',
  component: App,
  args: { start: appStart },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Flow: Story = {
  name: '选项目新建，做完一件小事，End 之后从首页回来 Reopen',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const inbox = await canvas.findByRole('main', { name: '等你处理' });
    const list = canvas.getByRole('complementary', { name: '所有 Coordinator' });
    await expect(within(list).getByText('Issue 全文搜索')).toBeVisible();
    await expect(within(inbox).getByText('2', { selector: '.n' })).toBeVisible();

    // Pick a project; the one on an offline device says why and cannot be picked.
    await userEvent.click(within(list).getByRole('button', { name: '新建 Coordinator' }));
    const projects = await canvas.findByRole('menu', { name: '选项目' });
    const offline = within(projects).getByRole('menuitem', { name: /mobile-app/ });
    await expect(offline).toBeDisabled();
    await expect(offline).toHaveTextContent('Orbit 离线');
    await userEvent.click(within(projects).getByRole('menuitem', { name: /notes-site/ }));

    // An empty work page: no name yet, where it runs, an input with an example.
    const thread = await canvas.findByRole('main', { name: 'Thread' });
    const left = canvas.getByRole('complementary', { name: 'Coordinator 的 component' });
    const workers = canvas.getByRole('complementary', { name: 'Workers' });
    const demo = canvas.getByRole('complementary', { name: '演示' });
    const next = () => userEvent.click(within(demo).getByRole('button', { name: /^下一步/ }));
    const title = () => within(thread).getByRole('button', { expanded: false, name: /Coordinator|页脚/ });
    await expect(within(thread).getByText('对 Coordinator 说要做的事')).toBeVisible();
    await expect(within(thread).getByText('notes-site · Atlas · ~/code/notes-site')).toBeVisible();
    await expect(title()).toHaveTextContent('新的 Coordinator');

    // The first words, as typed.
    const words = '给站点的页脚加上最后更新时间，从 git 的最后一次提交取';
    await userEvent.type(
      within(thread).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      `${words}{Enter}`,
    );
    await expect(await within(thread).findByRole('region', { name: '排着' })).toHaveTextContent(words);

    // The Router names it and adds a Task; then opens a Worker for it.
    await next();
    await waitFor(() => expect(title()).toHaveTextContent('页脚显示最后更新时间'));
    await expect(await within(left).findByText('页脚显示最后一次提交的日期')).toBeVisible();
    await next();
    const busy = await within(workers).findByRole('region', { name: '工作中' });
    await userEvent.click(within(busy).getByRole('button', { name: /footer-date/ }));
    await expect(await within(workers).findByText('做 T1：页脚显示最后一次提交的日期')).toBeVisible();

    // The Worker finishes while its session is open; back to the list; the Router reports.
    await next();
    await expect(await within(workers).findByText(/日期取/)).toBeVisible();
    await userEvent.click(within(workers).getByRole('button', { name: 'Workers' }));
    await expect(await within(workers).findByRole('region', { name: '空闲' })).toHaveTextContent('footer-date');
    await next();
    await waitFor(() => expect(thread.textContent).toContain('要提交的话说一声'));

    // Rename: the user's name wins.
    await userEvent.click(title());
    await userEvent.click(await canvas.findByRole('button', { name: '改名' }));
    const name = await canvas.findByRole('textbox', { name: '名字' });
    await userEvent.clear(name);
    await userEvent.type(name, '页脚的最后更新时间{Enter}');
    await waitFor(() => expect(title()).toHaveTextContent('页脚的最后更新时间'));

    // End: nothing at work, so the confirmation only says what End means.
    await userEvent.click(title());
    await userEvent.click(await canvas.findByRole('button', { name: 'End' }));
    const confirm = await canvas.findByRole('dialog', { name: 'End 这个 Coordinator' });
    await expect(confirm).not.toHaveTextContent('在工作');
    await userEvent.click(within(confirm).getByRole('button', { name: 'End' }));
    await expect(await within(thread).findByText('已经 end，只能看')).toBeVisible();
    await expect(within(thread).getByText(/^已 end · \d\d:\d\d$/)).toBeVisible();

    // Home: it moved into 「已 end」 with the day it ended.
    await userEvent.click(within(left).getByRole('button', { name: 'Home' }));
    const home = await canvas.findByRole('complementary', { name: '所有 Coordinator' });
    await expect(within(home).getByRole('group', { name: '进行中' })).not.toHaveTextContent('页脚的最后更新时间');
    await userEvent.click(within(home).getByRole('button', { name: /已 end · 2/ }));
    const ended = within(home).getByRole('group', { name: '已 end' });
    await expect(ended).toHaveTextContent(/页脚的最后更新时间notes-site · 今天 \d\d:\d\d end/);

    // Back in, Reopen, and say more.
    await userEvent.click(within(ended).getByRole('button', { name: /页脚的最后更新时间/ }));
    const again = await canvas.findByRole('main', { name: 'Thread' });
    await userEvent.click(within(again).getByRole('button', { name: 'Reopen' }));
    await userEvent.type(
      within(again).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      '字号再小一点{Enter}',
    );
    await next();
    await waitFor(() => expect(again.textContent).toContain('收到「字号再小一点」'));
  },
};

export const Halted: Story = {
  name: 'Router 停下了：从「等你处理」进去重试',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const inbox = await canvas.findByRole('main', { name: '等你处理' });
    const group = within(inbox).getByRole('region', { name: 'Dispatcher 进程登记重构' });
    await expect(group).toHaveTextContent('这一批没有得到回复：overloaded_error（529）。程序不再自动重试。');
    await expect(group).toHaveTextContent('F2node 连不上');
    const list = canvas.getByRole('complementary', { name: '所有 Coordinator' });
    await expect(within(list).getByRole('button', { name: /Dispatcher 进程登记重构/ })).toHaveTextContent(
      'Coordinator 停下了',
    );

    // In: the bar says why and offers a retry; the block says where it stopped.
    await userEvent.click(within(group).getByRole('button', { name: /Coordinator 停下了/ }));
    const thread = await canvas.findByRole('main', { name: 'Thread' });
    const bar = within(thread).getByRole('status', { name: 'Coordinator 的状态' });
    await expect(bar).toHaveTextContent('Coordinator 停下了，要你处理这一批没有得到回复：overloaded_error（529）');
    await expect(
      within(thread).getByText('最后停下了。这一批没有得到回复：overloaded_error（529）。程序不再自动重试。'),
    ).toBeVisible();

    // Words said meanwhile wait for the Router to come back.
    await userEvent.type(
      within(thread).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      'node 我晚点看{Enter}',
    );
    await expect(await within(thread).findByRole('region', { name: '排着' })).toHaveTextContent(
      '排着，Coordinator 恢复后一起送给它',
    );

    // Retry: the bar goes, the same block is processed and answered, then the queued words.
    await userEvent.click(within(bar).getByRole('button', { name: '重试' }));
    await expect(within(thread).queryByRole('status', { name: 'Coordinator 的状态' })).toBeNull();
    await expect(await within(thread).findByText('处理中', { selector: '.th-live span' })).toBeVisible();
    const demo = canvas.getByRole('complementary', { name: '演示' });
    await userEvent.click(within(demo).getByRole('button', { name: /^下一步/ }));
    await waitFor(() => expect(thread.textContent).toContain('F2 还挡着'));

    // Home: only the blocking Flag waits now; it opens over the page, marked on the left.
    await userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    const after = await canvas.findByRole('main', { name: '等你处理' });
    await expect(after).not.toHaveTextContent('Coordinator 停下了');
    await userEvent.click(within(after).getByRole('button', { name: /node 连不上/ }));
    await expect(await within(document.body).findByRole('dialog', { name: 'Flag F2' })).toHaveTextContent('node 连不上');
    await userEvent.keyboard('{Escape}');
    const left = await canvas.findByRole('complementary', { name: 'Coordinator 的 component' });
    await expect(left.querySelector('[data-flag="F2"]')).toHaveClass('fresh');
    // A Task held up by the Flag and nothing else to say: no separator left dangling.
    await expect(left.querySelector('[data-task="T2"] .t2')).toHaveTextContent(/^被 F2 挡住$/);
  },
};

/** UI-01: what the user wrote and did not send belongs to its Coordinator, through End, home and Reopen. */
export const DraftKept: Story = {
  name: '没发出的话跟着这条 Coordinator：End、回首页、Reopen 都还在',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = () =>
      within(canvas.getByRole('main', { name: 'Thread' })).getByRole('textbox', {
        name: '对 Coordinator 说，或用 @名字 对某个 Worker 说',
      });
    const title = () =>
      within(canvas.getByRole('main', { name: 'Thread' })).getByRole('button', { name: /Issue 全文搜索/ });
    const home = () => userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    const list = () => canvas.getByRole('complementary', { name: '所有 Coordinator' });
    await userEvent.click(
      within(await canvas.findByRole('complementary', { name: '所有 Coordinator' })).getByRole('button', {
        name: /Issue 全文搜索/,
      }),
    );
    await userEvent.type(
      await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      '保留这句，明天继续',
    );

    // Cancelling End leaves it as it was.
    await userEvent.click(title());
    await userEvent.click(await canvas.findByRole('button', { name: 'End' }));
    await userEvent.click(
      within(await canvas.findByRole('dialog', { name: 'End 这个 Coordinator' })).getByRole('button', { name: '取消' }),
    );
    await expect(input()).toHaveValue('保留这句，明天继续');

    // Ended: nothing to write in, no renaming.
    await userEvent.click(title());
    await userEvent.click(await canvas.findByRole('button', { name: 'End' }));
    await userEvent.click(
      within(await canvas.findByRole('dialog', { name: 'End 这个 Coordinator' })).getByRole('button', { name: 'End' }),
    );
    const thread = canvas.getByRole('main', { name: 'Thread' });
    await expect(await within(thread).findByText('已经 end，只能看')).toBeVisible();
    await expect(within(thread).queryByRole('textbox')).toBeNull();
    await userEvent.click(title());
    await expect(
      within(await canvas.findByRole('dialog', { name: 'Coordinator 的菜单' })).queryByRole('button', { name: '改名' }),
    ).toBeNull();
    await userEvent.keyboard('{Escape}');

    // Another Coordinator does not see it.
    await home();
    await userEvent.click(within(list()).getByRole('button', { name: /Dispatcher 进程登记重构/ }));
    await expect(await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' })).toHaveValue(
      '',
    );

    // Back through the home page into the ended one: Reopen brings the words back.
    await home();
    await userEvent.click(within(list()).getByRole('button', { name: /已 end/ }));
    await userEvent.click(
      within(within(list()).getByRole('group', { name: '已 end' })).getByRole('button', { name: /Issue 全文搜索/ }),
    );
    await userEvent.click(
      within(await canvas.findByRole('main', { name: 'Thread' })).getByRole('button', { name: 'Reopen' }),
    );
    await expect(input()).toHaveValue('保留这句，明天继续');

    // One more line, sent: one whole message, and the input is empty after it went.
    await userEvent.type(input(), '{Shift>}{Enter}{/Shift}再补一句{Enter}');
    const queued = await within(canvas.getByRole('main', { name: 'Thread' })).findByRole('region', { name: '排着' });
    const bubbles = queued.querySelectorAll('.ub');
    await expect(bubbles).toHaveLength(1);
    await expect(bubbles[0]!.textContent).toBe('保留这句，明天继续\n再补一句');
    await expect(input()).toHaveValue('');
  },
};

/** The project menu by keyboard: the first project that can be picked takes the focus, Escape gives it back. */
export const PickByKeyboard: Story = {
  name: '选项目：第一个能选的拿到焦点，Escape 关上并还给「新建」',
  args: { start: () => ({ ...appStart(), projects: [PROJECTS[2]!, PROJECTS[1]!, PROJECTS[0]!] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const create = await canvas.findByRole('button', { name: '新建 Coordinator' });
    await userEvent.click(create);
    const menu = await canvas.findByRole('menu', { name: '选项目' });
    await waitFor(() => expect(within(menu).getByRole('menuitem', { name: /notes-site/ })).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('menu', { name: '选项目' })).toBeNull();
    await expect(create).toHaveFocus();
  },
};

/** No project can be picked: Escape still closes the menu. */
export const PickNoneAvailable: Story = {
  name: '选项目：都不能选时 Escape 照样关上',
  args: { start: () => ({ ...appStart(), projects: [PROJECTS[2]!] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const create = await canvas.findByRole('button', { name: '新建 Coordinator' });
    await userEvent.click(create);
    const menu = await canvas.findByRole('menu', { name: '选项目' });
    await waitFor(() => expect(menu).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await expect(canvas.queryByRole('menu', { name: '选项目' })).toBeNull();
    await expect(create).toHaveFocus();
  },
};

/** A send's receipt held while the user leaves A, writes in B, comes back to A and sends more: what went is still at the end, the next waits for it, and each goes once. */
export const HeldReceipt: Story = {
  name: '发送回执晚到：离开再回来，发出的还在末尾，接着发的排在它后面，新稿不被清，各发一次',
  args: { holdSends: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const thread = () => canvas.getByRole('main', { name: 'Thread' });
    const input = () => within(thread()).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
    const list = () => canvas.getByRole('complementary', { name: '所有 Coordinator' });
    const home = () => userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    const receipts = () => canvas.getByRole('complementary', { name: '发送回执' });
    await userEvent.click(
      within(await canvas.findByRole('complementary', { name: '所有 Coordinator' })).getByRole('button', {
        name: /Issue 全文搜索/,
      }),
    );
    await userEvent.type(
      await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      '原稿{Enter}',
    );
    await expect(await canvas.findByRole('complementary', { name: '发送回执' })).toHaveTextContent('共 1 个');

    // Into B and write there, back to A.
    await home();
    await userEvent.click(within(list()).getByRole('button', { name: /Dispatcher 进程登记重构/ }));
    await userEvent.type(
      await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' }),
      'B 的稿',
    );
    await home();
    await userEvent.click(within(list()).getByRole('button', { name: /Issue 全文搜索/ }));
    await expect(await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' })).toHaveValue(
      '',
    );

    const bubbles = (name: string) =>
      [...(within(thread()).queryByRole('region', { name })?.querySelectorAll('.ub') ?? [])].map(
        (bubble) => bubble.textContent,
      );
    await expect(bubbles('还没送到的消息')).toEqual(['原稿']);

    // The next one while the first send has no answer yet: it stands after it and waits.
    await userEvent.type(input(), '第二句{Enter}');
    await expect(bubbles('还没送到的消息')).toEqual(['原稿', '第二句']);
    await expect(await within(thread()).findByText('等上一条发出')).toBeVisible();
    await expect(receipts()).toHaveTextContent('共 1 个');
    await userEvent.type(input(), '新稿');

    // The first success arrives: the words are there once, the next one goes, what is being written stays.
    await userEvent.click(within(receipts()).getByRole('button'));
    await waitFor(() => expect(bubbles('排着')).toEqual(['原稿']));
    await expect(bubbles('还没送到的消息')).toEqual(['第二句']);
    await expect(receipts()).toHaveTextContent('共 1 个');
    await userEvent.click(within(receipts()).getByRole('button'));
    await waitFor(() => expect(bubbles('排着')).toEqual(['原稿', '第二句']));
    await expect(bubbles('还没送到的消息')).toEqual([]);
    await expect(input()).toHaveValue('新稿');
    await expect(canvas.queryByRole('complementary', { name: '发送回执' })).toBeNull();

    // B kept its own.
    await home();
    await userEvent.click(within(list()).getByRole('button', { name: /Dispatcher 进程登记重构/ }));
    await expect(await canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' })).toHaveValue(
      'B 的稿',
    );
  },
};

/** A's receipt let go while the user is home, then while they are in B: only A gets the words, each once. */
export const HeldReceiptElsewhere: Story = {
  name: '发送回执在首页或别的 Coordinator 里放行：只送到发起的那条，只送一次',
  args: { holdSends: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const thread = () => canvas.getByRole('main', { name: 'Thread' });
    const input = () => within(thread()).getByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
    const home = () => userEvent.click(canvas.getByRole('button', { name: 'Home' }));
    const open = async (name: RegExp) => {
      await userEvent.click(
        within(await canvas.findByRole('complementary', { name: '所有 Coordinator' })).getByRole('button', { name }),
      );
      return canvas.findByRole('textbox', { name: '对 Coordinator 说，或用 @名字 对某个 Worker 说' });
    };
    const release = async () => {
      await userEvent.click(within(canvas.getByRole('complementary', { name: '发送回执' })).getByRole('button'));
      await waitFor(() => expect(canvas.queryByRole('complementary', { name: '发送回执' })).toBeNull());
    };
    const queuedOf = () =>
      [...(within(thread()).queryByRole('region', { name: '排着' })?.querySelectorAll('.ub') ?? [])].map(
        (bubble) => bubble.textContent,
      );

    // Sent in A, let go on the home page.
    await userEvent.type(await open(/Issue 全文搜索/), '原稿一{Enter}');
    await home();
    await release();

    // Sent in A, let go in B while B has its own draft.
    await open(/Issue 全文搜索/);
    await userEvent.type(input(), '原稿二{Enter}');
    await home();
    await userEvent.type(await open(/Dispatcher 进程登记重构/), 'B 的稿');
    const before = thread().textContent;
    await release();
    await expect(within(thread()).queryByText(/原稿/)).toBeNull();
    await expect(thread().textContent).toBe(before);
    await expect(input()).toHaveValue('B 的稿');

    // A has both, each once, and its draft is clear.
    await home();
    await expect(await open(/Issue 全文搜索/)).toHaveValue('');
    await expect(queuedOf()).toEqual(['原稿一', '原稿二']);
  },
};

/** The same Coordinators, left for a person to walk. */
export const Walk: Story = {
  tags: ['!test'],
  name: '从首页开始，自己走一遍',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: '新建 Coordinator' })).toBeVisible();
    await expect(canvas.getByRole('main', { name: '等你处理' })).toBeVisible();
  },
};

export const Advanced: Story = {
  name: '新建时展开「高级」：选可以读项目，收起来也看得出不是默认',
  play: async ({ canvasElement }) => {
    createdWith.length = 0;
    const canvas = within(canvasElement);
    const list = await canvas.findByRole('complementary', { name: '所有 Coordinator' });
    await userEvent.click(within(list).getByRole('button', { name: '新建 Coordinator' }));
    const menu = await canvas.findByRole('menu', { name: '选项目' });
    await userEvent.click(within(menu).getByText('高级'));
    const modes = within(menu).getByRole('radiogroup', { name: 'Coordinator 能不能读项目' });
    await expect(within(modes).getByRole('radio', { name: /按配置文件/ })).toBeChecked();
    await expect(modes).toHaveTextContent('它只负责安排，要看项目里的东西都交给 Worker。');
    await userEvent.click(within(modes).getByRole('radio', { name: /可以读项目/ }));
    await userEvent.click(within(menu).getByText('高级'));
    await expect(within(menu).getByText('高级 · 可以读项目')).toBeVisible();
    await userEvent.click(within(menu).getByRole('menuitem', { name: /notes-site/ }));
    await waitFor(() => expect(createdWith).toEqual([{ projectId: 'p-notes', routerMode: 'in-project' }]));
  },
};

export const Autopilot: Story = {
  name: '列表：开着 autopilot 的有标记，deputy 定了没看过的写几题，关着的和现在一样',
  args: {
    start: () => {
      const app = appStart();
      return { ...app, coordinators: [deputyCoordinator(overnight), ...app.coordinators] };
    },
  },
  play: async ({ canvasElement }) => {
    const list = await within(canvasElement).findByRole('complementary', { name: '所有 Coordinator' });
    const line = (name: RegExp) => within(list).getByRole('button', { name }).querySelector('.t2')!;
    await expect(line(/对话导出/)).toHaveTextContent('vibench · 1 个在工作deputy 定了 4 题autopilot');
    await expect(line(/Issue 全文搜索/)).not.toHaveTextContent(/deputy|autopilot/);
  },
};
