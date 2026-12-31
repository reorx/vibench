import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { dateName } from '@/lib/coordinator-name.ts';
import { COMMUNITY_URL } from '@/components/community.tsx';
import { ideaTemplate, ideaUrl } from '@/lib/feature-request.ts';
import { guideOf } from '@/storybook/fake-server/setup-guide.ts';
import { tellUpdate } from '@/storybook/fake-server/update.ts';
import { agentDirectory, agentPresets, piEntry, piPreset, project, world } from '@/storybook/fixtures.ts';
import { storyRouter } from '@/storybook/route.ts';
import { server } from '@/storybook/runtime.ts';
import { deckWorld, VIBENCH_ID } from '@/storybook/scenes/deck.ts';
import { shortcut } from '@/storybook/shortcut.ts';
import { updatesAt } from '@/storybook/updates.ts';
import { DeckPage } from './DeckPage.tsx';

const meta = {
  title: '页面/首页和项目的页面',
  id: 'page-deck',
  component: DeckPage,
  parameters: { url: paths.deck(), world: deckWorld },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof DeckPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const updates = updatesAt(Date.now());
const updateWorld = { ...deckWorld, setupGuide: guideOf({}), update: updates.status({ latest: updates.ready }) };
export const Update: Story = {
  name: '有新版：卡片在设置向导之上，以后再说之后只有更新的版本再出来',
  parameters: { world: updateWorld },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = await canvas.findByRole('region', { name: '更新' });
    await within(card).findByText('Vibench 1.4.0 可以更新');
    const setupCard = await canvas.findByRole('region', { name: '设置向导' });
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(setupCard.getBoundingClientRect().top);
    await userEvent.click(within(card).getByRole('button', { name: '以后再说' }));
    await waitFor(() => expect(canvas.queryByRole('region', { name: '更新' })).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: '导航与账号' }));
    await userEvent.click(await within(document.body).findByText('可以更新到 1.4.0'));
    const panel = await within(document.body).findByRole('dialog', { name: 'Vibench 1.4.0 可以更新' });
    await userEvent.click(within(panel).getByRole('button', { name: '关闭' }));
    tellUpdate(server, { latest: { ...updates.ready, version: '1.5.0' } });
    await canvas.findByText('Vibench 1.5.0 可以更新');
    tellUpdate(server, { latest: updates.ready });
    await waitFor(() => expect(canvas.queryByRole('region', { name: '更新' })).toBeNull());
  },
};

export const Home: Story = {
  name: '首页：每个项目的 Issue 在一起，右边是统计，点一个项目去它的页面',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '首页' });
    await expect(await canvas.findByRole('button', { name: /^打开 #236 / })).toBeVisible();
    await expect(canvas.getByRole('button', { name: /^打开 #88 / })).toHaveTextContent('notes-site');
    // What is closed is at the bottom, folded.
    for (const name of ['最近关掉的 · 1', '全部已关掉的 · 1'])
      await expect(canvas.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
    const pages = within(canvas.getByRole('navigation', { name: '页面' }));
    await expect(pages.getByRole('link', { name: '首页' })).toHaveAttribute('aria-current', 'page');

    await userEvent.click(await within(canvas.getByRole('complementary', { name: '统计' })).findByTitle('打开 vibench'));
    await canvas.findByRole('heading', { name: 'vibench' });
    await expect(storyRouter.current!.state.location.pathname).toBe(paths.deck(VIBENCH_ID));
    await expect(pages.getByRole('link', { name: '项目' })).toHaveAttribute('aria-current', 'page');
    await expect(canvas.queryByRole('button', { name: /^打开 #88 / })).toBeNull();
    await expect(canvas.getByRole('link', { name: '回到项目列表' })).toHaveAttribute('href', paths.projects());
  },
};

const INPUT = '写一句话开工，或者记成 Issue';

export const Name: Story = {
  name: '开工名称：清空后手写，回车回到正文，关掉自动填留着这一次的日期',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const field = await canvas.findByRole('textbox', { name: INPUT });
    const name = canvas.getByRole('textbox', { name: '名称' });
    await waitFor(() => expect(name).toHaveValue(dateName()));
    await expect(field).toHaveFocus();
    await userEvent.click(canvas.getByRole('button', { name: '要不要自动填日期' }));
    const toggle = await canvas.findByRole('menuitemcheckbox');
    await userEvent.click(toggle);
    await waitFor(() => expect(server.world.startSettings?.dateName).toBe(false));
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(name).toHaveValue(dateName());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.click(canvas.getByRole('button', { name: '清空名称' }));
    await expect(name).toHaveFocus();
    await expect(name).toHaveAttribute('placeholder', '不填就由 Coordinator 起');
    await userEvent.keyboard('修登录{Enter}');
    await expect(field).toHaveFocus();
    await expect(name).toHaveValue('修登录');
    await expect(server.deckStarts).toHaveLength(0);
    await userEvent.type(field, '新 Issue');
    await userEvent.click(await canvas.findByRole('button', { name: '放进输入框 #241' }));
    await userEvent.click(canvas.getByRole('button', { name: '清空名称' }));
    await expect(name).toHaveAttribute('placeholder', '不填就用 #241 的标题');
    await userEvent.click(canvas.getByRole('button', { name: '拿掉 #241' }));
    await userEvent.click(canvas.getByRole('button', { name: '记成 Issue' }));
    await waitFor(() => expect(field).toHaveValue(''));
    await expect(name).toHaveValue('');
  },
};

const settingsDown = { fail: { status: 503, code: 'unavailable', message: '连接断了' } };
export const NameFailure: Story = {
  name: '开工名称：读不到时先填日期，保存失败开关回到原处，仍能开工',
  parameters: { world: { ...deckWorld, answers: { getStartSettings: settingsDown, saveStartSettings: settingsDown } } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const name = await canvas.findByRole('textbox', { name: '名称' });
    await waitFor(() => expect(name).toHaveValue(dateName()));
    await userEvent.click(canvas.getByRole('button', { name: '要不要自动填日期' }));
    const toggle = await canvas.findByRole('menuitemcheckbox');
    await userEvent.click(toggle);
    await canvas.findByText('自动填日期的设置没有保存，请重新选择。');
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(await canvas.findByRole('button', { name: '放进输入框 #241' }));
    await userEvent.click(canvas.getByRole('button', { name: '开工' }));
    await waitFor(() => expect(server.deckStarts).toMatchObject([{ title: dateName() }]));
  },
};

export const Start: Story = {
  name: '首页：+ 把 Issue 放进输入框，再点拿出来；开工就进到新的 Coordinator',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = within(await canvas.findByRole('region', { name: '开工与记事' }));
    await userEvent.click(await canvas.findByRole('button', { name: '放进输入框 #241' }));
    await waitFor(() => expect(box.getByRole('textbox', { name: INPUT })).toHaveFocus());
    await userEvent.click(canvas.getByRole('button', { name: '从输入框拿出来 #241' }));
    await waitFor(() => expect(box.queryByRole('button', { name: '拿掉 #241' })).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: '放进输入框 #241' }));
    await userEvent.type(box.getByRole('textbox', { name: INPUT }), '先做多选{Enter}');
    await waitFor(() =>
      expect(server.deckStarts).toMatchObject([
        { projectId: VIBENCH_ID, title: dateName(), text: '先做多选', issueIds: ['i241'] },
      ]),
    );
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toMatch(/^\/coordinators\/[^/]+$/));
  },
};

export const Project: Story = {
  name: '项目的页面：带两个 Issue 开工',
  parameters: { url: paths.deck(VIBENCH_ID) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole('textbox', { name: '名称' })).toHaveValue(dateName()));
    await expect(canvas.getByRole('textbox', { name: INPUT })).toHaveFocus();
    for (const number of [236, 241]) {
      const put = await canvas.findByRole('button', { name: '放进输入框 #' + number });
      put.focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(canvas.getByRole('textbox', { name: INPUT })).toHaveFocus());
    }
    const box = within(canvas.getByRole('region', { name: '开工与记事' }));
    await userEvent.click(box.getByRole('button', { name: '选项' }));
    await expect(box.getByRole('button', { name: '拿掉 #236' })).toBeVisible();
    await expect(box.getByRole('button', { name: '拿掉 #241' })).toBeVisible();
  },
};

const sonnet = {
  text: 'sonnet',
  choice: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
  problem: null,
} as const;
const opus = {
  text: 'opus:high',
  choice: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  problem: null,
} as const;
const role = { instructions: '', readOnly: false, canWriteTasks: false, independentCheck: false, fullContext: false };
/** The settings of an account that wrote its own config file, and its presets. */
const configured = {
  ...deckWorld,
  agentPresets: [
    ...agentPresets().map((preset) => ({
      ...preset,
      provider: preset.agent === 'claude' ? ('subscription' as const) : null,
    })),
    { ...agentPresets()[0]!, id: 'pre_api', provider: 'api' as const },
  ],
  coordinatorFile: {
    router: { models: [sonnet], readProject: false, notify: true, workerMessages: true, contextLimit: null },
    worker: { models: [sonnet] },
    roles: [
      { ...role, name: 'plan', description: '讨论并写技术方案', models: [opus] },
      {
        ...role,
        name: 'develop',
        description: '写代码，改完自己跑相关的测试',
        models: [
          { text: 'neon:high', choice: null, problem: 'unknown_model' as const },
          {
            text: 'sol:high',
            choice: { agent: 'codex' as const, model: 'gpt-6.1-sol', effort: 'high' },
            problem: null,
          },
          opus,
        ],
      },
      { ...role, name: 'chore', description: '杂活，如发布、清理磁盘', models: [] },
    ],
    guidelines:
      '只有 Worker 没有给出证据时才另派一个去验证，平时由写代码的自己验证。\n要停掉正在运行的服务、改正式环境的数据之前先问我。',
  },
};
/** The composer with 选项 open. */
async function openOptions(canvasElement: HTMLElement) {
  const box = within(await within(canvasElement).findByRole('region', { name: '开工与记事' }));
  await userEvent.click(await box.findByRole('button', { name: /^选项/ }));
  return box;
}

export const Options: Story = {
  name: '开工选项：写明来自哪份配置文件，改一项变蓝并提示，恢复后提示消失',
  parameters: { url: paths.deck(VIBENCH_ID), world: configured },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await expect(await box.findByText('以下来自全局配置文件')).toBeVisible();
    await expect(box.getByText('~/.agents/coordinator.yaml')).toBeVisible();
    await expect(box.queryByText(/这次改了/)).toBeNull();
    await userEvent.click(box.getByRole('button', { name: '配置文件的说明' }));
    await expect(box.getByText('这个项目没有自己的配置文件，所以用全局的。')).toBeVisible();
    await userEvent.click(box.getByRole('button', { name: '展开 3 个' }));
    await expect(box.getByText(/备选 Opus 5.5 high。跳过了 neon:high，这台设备上没有/)).toBeVisible();

    const read = within(box.getByRole('radiogroup', { name: '读项目' }));
    await expect(read.getByRole('radio', { name: '不读' })).toBeChecked();
    await userEvent.click(read.getByRole('radio', { name: '可以读' }));
    await userEvent.click(box.getByRole('radio', { name: '不接收' }));
    await expect(box.getByText('这次改了 2 项').parentElement).toHaveTextContent('读项目、Worker 中途通知');
    await expect(box.getByRole('button', { name: /^选项/ })).toHaveTextContent('改了 2 项');
    await expect(box.getByText(/原来是「不读」/)).toBeVisible();
    // Choosing what the file says again is taking the change back.
    await userEvent.click(read.getByRole('radio', { name: '不读' }));
    await expect(box.getByText('这次改了 1 项')).toBeVisible();
  },
};

export const OptionsModel: Story = {
  name: '开工选项：选模型的弹层里打开「细选」，取消和选定后弹层都还在',
  parameters: { url: paths.deck(VIBENCH_ID), world: configured },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    const pick = await box.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ });
    await userEvent.click(pick);
    const body = within(document.body);
    const popover = within(await body.findByRole('dialog', { name: '选 Coordinator 的模型' }));
    await expect(popover.getByRole('radio', { name: '跟随配置文件' })).toBeChecked();
    // The popover fades in from nothing.
    await waitFor(() => expect(popover.getByText(/^当前：Sonnet 5.5/)).toBeVisible());
    // Only enabled Agents' presets are offered, excluding the duplicate authenticated by API key.
    await userEvent.click(await popover.findByRole('button', { name: /^全部/ }));
    const enabled = agentDirectory().filter((entry) => entry.canRunCoordinator);
    const presets = agentPresets().filter((preset) => enabled.some((entry) => entry.agent === preset.agent));
    await expect(popover.getAllByRole('button', { name: /^移除 preset/ })).toHaveLength(presets.length);
    await expect(!!popover.queryByRole('radio', { name: /gpt-6\.1-sol · high/ })).toBe(
      enabled.some((entry) => entry.agent === 'codex'),
    );
    await userEvent.click(await popover.findByRole('radio', { name: /claude-opus-5-5 · high/ }));
    await expect(await box.findByText(/原来是 Sonnet 5.5 · 默认 effort/)).toBeVisible();
    const card = popover.getByRole('radio', { name: /claude-opus-5-5 · high/ });
    await expect(card).toBeChecked();

    for (const leave of ['取消', '只用于这一行']) {
      await userEvent.click(popover.getAllByRole('button', { name: '细选' })[0]!);
      const sheet = await body.findByRole('dialog', { name: '细选：Coordinator 的模型' });
      await expect(within(sheet).queryByRole('combobox', { name: 'Provider' })).toBeNull();
      if (leave !== '取消')
        await userEvent.selectOptions(within(sheet).getByRole('combobox', { name: 'Effort' }), 'low');
      // With the list open the popover reaches down behind the dialog: none of it may lie over it. A
      // layer under a modal one takes no pointer, and elementFromPoint looks through such a layer
      // wherever it is drawn, so it takes the pointer again while this looks.
      const under = document.querySelector<HTMLElement>('.model-pop')!;
      const pointer = under.style.pointerEvents;
      under.style.pointerEvents = 'auto';
      await waitFor(() => {
        const { left, right, top, bottom } = sheet.getBoundingClientRect();
        expect(under.getBoundingClientRect().bottom).toBeGreaterThan(top + 100);
        for (const x of [0.1, 0.5, 0.9])
          for (const y of [0.1, 0.3, 0.5, 0.7, 0.9])
            expect(sheet).toContainElement(
              document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y) as HTMLElement,
            );
      });
      under.style.pointerEvents = pointer;
      await userEvent.click(within(sheet).getByRole('button', { name: leave }));
      await waitFor(() => expect(body.queryByRole('dialog', { name: '细选：Coordinator 的模型' })).toBeNull());
      await expect(popover.getAllByRole('button', { name: '细选' })[0]).toBeVisible();
    }
    await expect(await box.findByRole('button', { name: /^Coordinator 的模型： ?Opus 5.5 ?low/ })).toBeVisible();
    await expect(document.body.querySelector('.model-pop')).not.toHaveTextContent(/Provider|订阅|Router/);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body.queryByRole('dialog', { name: '选 Coordinator 的模型' })).toBeNull());
    await userEvent.click(box.getByRole('button', { name: '全部恢复' }));
    await expect(box.queryByText(/这次改了/)).toBeNull();
  },
};

const withPi = {
  ...configured,
  agents: [...agentDirectory().filter(({ agent }) => agent !== 'pi'), piEntry()],
  agentPresets: [...configured.agentPresets, piPreset()],
};

export const OptionsPi: Story = {
  name: '开工选项：装了 Pi 的设备能选 Pi 的模型，「细选」里按供应商分组，和 Claude Code 的 Opus 分得清',
  parameters: { url: paths.deck(VIBENCH_ID), world: withPi },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await userEvent.click(await box.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ }));
    const body = within(document.body);
    const popover = within(await body.findByRole('dialog', { name: '选 Coordinator 的模型' }));
    await userEvent.click(await popover.findByRole('button', { name: /^全部/ }));
    const group = within(popover.getByRole('group', { name: 'Pi' }));
    // The popover fades in from nothing.
    await waitFor(() => expect(group.getByText('anthropic/claude-opus-5-6')).toBeVisible());
    await expect(group.getByRole('button', { name: '移除 preset Pi · Claude Opus 5.6 · high' })).toBeVisible();

    await userEvent.click(popover.getAllByRole('button', { name: '细选' })[0]!);
    const sheet = within(await body.findByRole('dialog', { name: '细选：Coordinator 的模型' }));
    await userEvent.selectOptions(sheet.getByRole('combobox', { name: 'Agent' }), 'pi');
    const models = sheet.getByRole('combobox', { name: 'Model' });
    await expect(within(models).getAllByRole('group').map((each) => (each as HTMLOptGroupElement).label)).toEqual([
      'anthropic',
      'openai',
    ]);
    await userEvent.selectOptions(models, 'openai/gpt-6.1-sol');
    await userEvent.selectOptions(sheet.getByRole('combobox', { name: 'Effort' }), 'high');
    await userEvent.click(sheet.getByRole('button', { name: '只用于这一行' }));
    const pick = await box.findByRole('button', { name: /^Coordinator 的模型： ?GPT-6.1 Sol ?high/ });
    await expect(pick.querySelector('[data-provider-logo="pi"]')).toBeVisible();
  },
};

export const OptionsBroken: Story = {
  name: '开工选项：项目的配置文件写错了，全局文件里的模型这台设备上没有',
  parameters: {
    url: paths.deck(VIBENCH_ID),
    world: {
      ...configured,
      coordinatorProjectErrorLine: 2,
      coordinatorFile: {
        ...configured.coordinatorFile,
        router: {
          models: [{ text: 'opus-9:high', choice: null, problem: 'unknown_model' }],
          readProject: true,
          notify: true,
          workerMessages: true,
          contextLimit: null,
        },
        roles: [],
        guidelines: '',
      },
    },
  },
  play: async ({ canvasElement }) => {
    const box = await openOptions(canvasElement);
    await expect(await box.findByText(/^项目配置文件写错了，这次没有用它。第 2 行/)).toBeVisible();
    await expect(box.getByRole('button', { name: /opus-9:high · 这台设备上没有/ })).toBeVisible();
    await expect(box.getByText('选一个能用的才能开工')).toBeVisible();
    await expect(box.getByText('没有设分工')).toBeVisible();
  },
};

const directoryDown = { fail: { status: 503, code: 'unavailable', message: '项目列表暂时不可用' } };

export const DirectoryDown: Story = {
  name: '读不到项目列表：首页说明并能重试，项目自己的页面照常能记事',
  parameters: {
    world: { ...deckWorld, answers: { getDeckProjects: directoryDown } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(/读不到项目列表/);
    await expect(canvas.getByRole('button', { name: '开工' })).toBeDisabled();
    await storyRouter.current!.navigate(paths.deck(VIBENCH_ID));
    await canvas.findByRole('heading', { name: 'vibench' });
    await expect(canvas.queryByText(/读不到项目列表/)).toBeNull();
    await canvas.findByRole('button', { name: /^打开 #236 / });
    const box = within(await canvas.findByRole('region', { name: '开工与记事' }));
    await waitFor(() => expect(box.getByRole('button', { name: '开工' })).toBeEnabled());
    const title = '整理搜索结果';
    await userEvent.type(box.getByRole('textbox', { name: INPUT }), title);
    await userEvent.click(box.getByRole('button', { name: '记成 Issue' }));
    await waitFor(() => expect(server.world.issues.find((i) => i.title === title)?.projectId).toBe(VIBENCH_ID));
    await waitFor(() => expect(box.getByRole('textbox', { name: INPUT })).toHaveValue(''));
  },
};

export const StaleDirectory: Story = {
  name: '项目列表上次为空，直达新项目仍能开工',
  parameters: { world: world({ projects: [] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '先添加一个项目' });
    // Another window added the project. Only the scoped reads can see it so far.
    server.world.projects.push(project({ id: VIBENCH_ID, name: 'vibench' }));
    server.world.answers.getDeckProjects = directoryDown;
    await storyRouter.current!.navigate(paths.deck(VIBENCH_ID));
    await canvas.findByRole('heading', { name: 'vibench' });
    await expect(canvas.queryByText('先添加一个项目')).toBeNull();
    await userEvent.type(canvas.getByRole('textbox', { name: INPUT }), '整理索引{Enter}');
    await waitFor(() => expect(server.deckStarts).toMatchObject([{ projectId: VIBENCH_ID, text: '整理索引' }]));
    await waitFor(() => expect(storyRouter.current?.state.location.pathname).toMatch(/^\/coordinators\/[^/]+$/));
  },
};

export const MissingScope: Story = {
  name: '项目统计返回 404，只提示回到首页',
  parameters: {
    url: paths.deck(VIBENCH_ID),
    world: {
      ...deckWorld,
      answers: { getDeckStats: { fail: { status: 404, code: 'not_found', message: '找不到项目' } } },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '找不到这个项目' });
    await expect(canvas.getByRole('link', { name: '回到首页' })).toHaveAttribute('href', paths.deck());
    await expect(canvas.queryByRole('region', { name: '开工与记事' })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^打开 #236 / })).toBeNull();
  },
};

export const Drawer: Story = {
  name: '在项目里打开 #236',
  parameters: { url: paths.deck(VIBENCH_ID) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #236 / }));
    const drawer = within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await expect(await drawer.findByRole('button', { name: '开工' })).toBeVisible();
    await expect(drawer.queryByText(/Signal Box/)).toBeNull();
  },
};

export const DrawerDependencies: Story = {
  name: '编辑正文时按编号添加依赖，取消正文后仍可撤销依赖',
  parameters: { url: paths.deck(VIBENCH_ID) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #241 / }));
    const drawer = within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await userEvent.click(await drawer.findByRole('button', { name: '编辑描述' }));
    await userEvent.keyboard('草稿');
    await userEvent.click(drawer.getByRole('button', { name: '添加依赖' }));
    await userEvent.type(await drawer.findByRole('combobox'), '#233');
    await drawer.findByRole('option', { name: /#233/ });
    await userEvent.keyboard('{Enter}');
    await drawer.findByRole('button', { name: '撤销' });
    await userEvent.click(drawer.getByRole('button', { name: '取消' }));
    const added = drawer.getByRole('button', { name: /^#233 / });
    expect(added).toBeVisible();
    await userEvent.click(drawer.getByRole('button', { name: '撤销' }));
    await waitFor(() => expect(added).not.toBeInTheDocument());
  },
};

export const DrawerExecution: Story = {
  name: '执行过的 Issue：只说在 Signal Box 里看，依赖和新建的 Issue 在抽屉里打开',
  parameters: { url: paths.deck(VIBENCH_ID) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const drawer = async () => within(await canvas.findByRole('dialog', { name: 'Issue 详情' }));
    await userEvent.click(await canvas.findByRole('button', { name: /^打开 #220 / }));
    await expect(await (await drawer()).findByText('会话和排队在 Signal Box 里看')).toBeVisible();
    await expect((await drawer()).getByText('#220 的会话「规划」').closest('a')).toBeNull();
    await userEvent.click((await drawer()).getByRole('button', { name: '关掉 Issue' }));
    await expect((await drawer()).getByRole('group', { name: '关掉 Issue' })).toBeVisible();
    await expect(canvasElement.querySelectorAll('a[href^="/v1"]')).toHaveLength(0);
    await userEvent.click((await drawer()).getByRole('button', { name: '#241 Issue 列表按标签筛选' }));
    await (await drawer()).findByRole('button', { name: '编辑标题' });
    await expect((await drawer()).getByRole('button', { name: '编辑标题' })).toHaveTextContent('Issue 列表按标签筛选');
    await userEvent.click((await drawer()).getByRole('button', { name: /^#236 Issue 全文搜索/ }));
    await waitFor(async () =>
      expect((await drawer()).getByRole('button', { name: '编辑标题' })).toHaveTextContent('Issue 全文搜索'),
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.getByRole('button', { name: /^打开 #236 / })).toHaveFocus());
  },
};

export const Filter: Story = {
  name: '搜索 Issue：按标题和编号找，清空后恢复折叠，各页各自保留，记新 Issue 就清空',
  parameters: { url: paths.deck(VIBENCH_ID) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = () => canvas.findByRole('textbox', { name: '搜索 Issue' });
    const row = (number: number) => canvas.queryByRole('button', { name: new RegExp('^打开 #' + number + ' ') });
    const fold = (name: string | RegExp) => canvas.findByRole('button', { name });
    await userEvent.click(await fold('正在进行'));
    expect(row(236)).toBeNull();

    await userEvent.type(await box(), ' 搜索');
    await waitFor(() => expect(row(238)).toBeNull());
    expect(row(236)).toBeVisible();
    await expect(await fold('已关掉的 · 1')).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(row(233)).toBeVisible());
    expect(canvas.queryByRole('button', { name: /^全部已关掉的/ })).toBeNull();

    await userEvent.clear(await box());
    await userEvent.type(await box(), '#241');
    await waitFor(() => expect(row(236)).toBeNull());
    expect(row(241)).toBeVisible();
    await userEvent.type(await box(), '9');
    await canvas.findByText('没有匹配「#2419」的 Issue');

    await userEvent.keyboard('{Escape}');
    await expect(await box()).toHaveValue('');
    await waitFor(() => expect(row(238)).toBeVisible());
    await expect(await fold('正在进行')).toHaveAttribute('aria-expanded', 'false');
    await expect(await fold(/^全部已关掉的/)).toHaveAttribute('aria-expanded', 'false');

    await userEvent.type(await box(), '重连');
    await waitFor(() => expect(row(241)).toBeNull());
    await userEvent.click(await canvas.findByRole('link', { name: '首页' }));
    await waitFor(async () => expect(await box()).toHaveValue(''));
    await waitFor(() => expect(row(88)).toBeVisible());
    await storyRouter.current!.navigate(-1);
    await waitFor(async () => expect(await box()).toHaveValue('重连'));
    await waitFor(() => expect(row(238)).toBeVisible());
    expect(row(241)).toBeNull();

    await userEvent.type(canvas.getByRole('textbox', { name: INPUT }), '整理索引');
    await userEvent.click(canvas.getByRole('button', { name: /^记成 Issue/ }));
    await canvas.findByRole('button', { name: /^打开 #\d+ 整理索引/ });
    await expect(await box()).toHaveValue('');
  },
};

export const Menu: Story = {
  name: '键盘打开总菜单',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = await canvas.findByRole('button', { name: '导航与账号' });
    trigger.focus();
    await userEvent.keyboard('{ArrowDown}');
    await canvas.findByRole('menuitem', { name: /Signal Box 旧版 · 1 件等你/ });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await expect(await canvas.findByRole('menuitem', { name: '退出登录' })).toBeVisible();
    const items = canvas.getAllByRole('menuitem');
    const community = canvas.getByRole('menuitem', { name: /^Discord 社区/ });
    await expect(community).toHaveAttribute('href', COMMUNITY_URL);
    await expect(community).toHaveAttribute('target', '_blank');
    const entry = canvas.getByRole('menuitem', { name: '反馈与建议' });
    await expect(items.indexOf(community)).toBe(items.indexOf(entry) - 1);

    await userEvent.click(entry);
    const page = within(document.body);
    await userEvent.click(await page.findByRole('button', { name: /^提功能建议/ }));
    const idea = within(await page.findByRole('dialog', { name: '提功能建议' }));
    await expect(idea.getByRole('link', { name: '去 GitHub 填写' })).toHaveAttribute('href', ideaUrl);
    await expect(idea.getByLabelText('复制范围').textContent).toBe(ideaTemplate);
    await userEvent.click(idea.getByRole('button', { name: '‹ 返回' }));
    await userEvent.click(await page.findByRole('button', { name: /^反馈问题或提问/ }));
    const problem = within(await page.findByRole('dialog', { name: '反馈问题' }));
    await expect(problem.getByRole('button', { name: 'GitHub 公开反馈' })).toHaveAttribute('aria-pressed', 'true');
    await expect(problem.getByRole('button', { name: '邮件私下排查' })).toBeVisible();
  },
};

export const CmdBar: Story = {
  name: '⌘K：换 tab 时一个都不动，排序、分组和类型记着，退格回到「全部」，Esc 回到写了一半的字，Enter 去答题；⌘P 去项目，⌘O 到输入框',
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    const input = await canvas.findByRole('textbox', { name: INPUT });
    await userEvent.type(input, '写到一半');
    const bar = (name: string) => page.findByRole('dialog', { name });
    const rows = () => page.getAllByRole('option').map((row) => row.querySelector('.nm')!.textContent);

    await expect(await shortcut('k')).toBe(true);
    const waits = within(await bar('等你处理'));
    await expect(waits.getByRole('combobox')).toHaveFocus();
    const tabs = () => waits.getAllByRole('tab');
    await expect(tabs().map((tab) => tab.textContent)).toEqual(['全部3', 'Questions1', 'Flags1', 'Artifacts0']);
    const places = () => tabs().map((tab) => [tab.getBoundingClientRect().x, tab.getBoundingClientRect().width]);
    const before = places();
    const chosen = () => tabs().findIndex((tab) => tab.ariaSelected === 'true');
    for (const at of [1, 2, 3, 0]) {
      await userEvent.keyboard('{Tab}');
      await expect(chosen()).toBe(at);
      await expect(places()).toEqual(before);
    }
    const newest = rows();
    await expect(await shortcut('.')).toBe(true);
    await expect(rows()).toEqual([...newest].reverse());
    await expect(await shortcut('g')).toBe(true);
    await expect(waits.getByRole('group', { name: 'Issue 全文搜索' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(input).toHaveFocus();
    await expect(input).toHaveValue('写到一半');

    await shortcut('k');
    const again = within(await bar('等你处理'));
    await expect(again.getByRole('button', { name: '从旧到新' })).toBeVisible();
    await expect(again.getByRole('button', { name: '按 Coordinator 分组' })).toHaveAttribute('aria-pressed', 'true');

    // Left on Flags, it opens on them, and says so where the words go; Backspace is the way back to all.
    await userEvent.keyboard('{Tab}{Tab}{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await shortcut('k');
    const flags = within(await bar('等你处理'));
    await expect(flags.getByRole('tab', { selected: true })).toHaveTextContent('Flags');
    await expect(flags.getByRole('combobox', { name: '在 Flags 里找等你处理的事' })).toHaveFocus();
    await userEvent.keyboard('{Backspace}');
    await expect(flags.getByRole('tab', { selected: true })).toHaveTextContent('全部');
    await expect(flags.getByRole('combobox', { name: '找等你处理的事' })).toHaveFocus();

    // Another key of the bar takes its place.
    await shortcut('p');
    await bar('项目');
    await userEvent.keyboard('notes{Enter}');
    await waitFor(() => expect(storyRouter.current!.state.location.pathname).toBe(paths.deck('p-notes')));
    await expect(page.queryByRole('dialog')).toBeNull();
    await expect(await shortcut('o')).toBe(true);
    await waitFor(() => expect(canvas.getByRole('textbox', { name: INPUT })).toHaveFocus());
    // Not here: the browser's own find.
    await expect(await shortcut('f')).toBe(false);

    await shortcut('k');
    await bar('等你处理');
    await userEvent.keyboard('分词{Enter}');
    await expect(await canvas.findByRole('region', { name: '回答问题' }, { timeout: 4000 })).toBeVisible();
  },
};

export const Empty: Story = {
  name: '空的项目',
  parameters: { url: paths.deck('recipe-box') },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/^没有没做完的 Issue/)).toBeVisible();
    await expect(canvas.getByRole('textbox', { name: '搜索 Issue' })).toBeVisible();
    await expect(canvas.getByRole('region', { name: '开工与记事' })).toBeVisible();
  },
};

export const None: Story = {
  name: '还没有项目',
  parameters: { world: world({ projects: [] }) },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('heading', { name: '先添加一个项目' });
    await expect(canvas.getByRole('button', { name: '添加项目' })).toBeVisible();
    await expect(canvas.queryByRole('region', { name: '开工与记事' })).toBeNull();
  },
};

export const Dark: Story = {
  tags: ['!test'],
  name: '深色',
  globals: { theme: 'dark' },
  play: async ({ canvasElement }) => {
    await within(canvasElement).findByRole('button', { name: /^打开 #236 / });
  },
};
