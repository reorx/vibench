import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { agentDirectory, agentPresets, piEntry, piPreset } from '@/storybook/fixtures.ts';
import { server } from '@/storybook/runtime.ts';
import { idle, worker } from '@/storybook/coordinator/build.ts';
import { freshCoordinator } from '@/storybook/coordinator/home-demo.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';
import { CoordinatorsPage } from './CoordinatorsPage.tsx';

function configuredWorld() {
  const world = coordinatorWorld();
  const record = world.coordinators!.find((row) => row.id === 'c-search')!;
  const claude = {
    text: 'sonnet',
    choice: { agent: 'claude', model: 'claude-sonnet-5-5', effort: null },
    problem: null,
  } as const;
  record.preference = {
    source: 'project',
    files: [
      { scope: 'project', path: '~/code/vibench/.agents/coordinator.yaml', state: 'ok', problems: [] },
      { scope: 'global', path: '~/.agents/coordinator.yaml', state: 'ok', problems: [] },
    ],
    appliedAt: record.createdAt,
    overrides: [
      { path: 'router.notify', by: 'start' },
      { path: 'guidelines', by: 'session' },
    ],
    router: {
      models: [claude],
      readProject: false,
      notify: true,
      workerMessages: true,
      contextLimit: null,
      workHours: ['10:00-12:30', '14:00-22:00'],
      checks: { taskAfterMs: 30 * 60_000, flagEveryMs: null, muteTaskMaxMs: null, muteFlagMaxMs: null },
    },
    worker: { models: [claude] },
    roles: [
      {
        name: 'reader',
        description: '检查改动',
        instructions: '记录证据',
        readOnly: true,
        fullContext: true,
        independentCheck: true,
        canWriteTasks: false,
        models: [
          { text: 'neon:high', choice: null, problem: 'unknown_model' },
          { text: 'opus/high', choice: null, problem: 'slash_effort' },
          { text: 'pi/opus', choice: null, problem: 'ambiguous_provider' },
          { text: 'sol:high', choice: { agent: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, problem: null },
          claude,
        ],
      },
    ],
    guidelines: '检查改动后记录证据。\n先看测试。\n再核对页面。',
  };
  return world;
}

const meta = {
  title: 'Coordinator/配置',
  id: 'coordinator-models',
  component: CoordinatorsPage,
  parameters: { url: paths.coordinator('c-search'), world: configuredWorld() },
  globals: { viewport: { value: 'wide', isRotated: false } },
} satisfies Meta<typeof CoordinatorsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Start: Story = {
  name: '新建菜单里为一个项目单独选模型，写出它现在用的；Esc 只关选择器',
  parameters: { url: paths.newCoordinator(), world: { ...coordinatorWorld(), agentPresets: agentPresets() } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '新建 Coordinator' }));
    const menu = within(await canvas.findByRole('menu', { name: '选项目' }));
    await userEvent.click(menu.getByText('高级'));
    const option = await menu.findByRole('option', { name: /为 notes-site 单独选择/ });
    await userEvent.selectOptions(menu.getByRole('combobox', { name: 'Coordinator 模型' }), option);
    await expect(document.querySelector('.menu.at-new')).not.toHaveTextContent(/Router|Provider/);
    await userEvent.click(await menu.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ }));
    const picker = within(await within(document.body).findByRole('dialog', { name: '选 Coordinator 的模型' }));
    await userEvent.click(await picker.findByRole('radio', { name: /claude-opus-5-5 · high/ }));
    await userEvent.keyboard('{Escape}');
    await expect(canvas.getByRole('menu', { name: '选项目' })).toBeVisible();
    await userEvent.click(menu.getByRole('menuitem', { name: /notes-site/ }));
    const thread = await canvas.findByRole('main', { name: 'Thread' });
    await userEvent.click(within(thread).getByRole('button', { name: /^新的 Coordinator/ }));
    const section = within(await within(thread).findByRole('region', { name: '配置' }));
    await expect(section.getByRole('region', { name: 'Coordinator' })).toHaveTextContent(/high开工时选的/);
    await expect(await section.findByText('Opus 5.5')).toBeVisible();
  },
};

export const InvalidProjectFile: Story = {
  name: '项目文件写错时使用全局文件，写出哪份和第几行',
  parameters: { url: paths.newCoordinator(), world: { ...coordinatorWorld(), coordinatorProjectErrorLine: 2 } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: '新建 Coordinator' }));
    const menu = within(await canvas.findByRole('menu', { name: '选项目' }));
    await userEvent.click(await menu.findByRole('menuitem', { name: /notes-site/ }));
    const thread = within(await canvas.findByRole('main', { name: 'Thread' }));
    await userEvent.click(thread.getByRole('button', { name: /^新的 Coordinator/ }));
    const section = within(await thread.findByRole('region', { name: '配置' }));
    await expect(section.getByText(/^项目配置文件写错了，没有用它。第 2 行/)).toBeVisible();
    await userEvent.click(section.getByRole('button', { name: '重新读取' }));
    await expect(await section.findByRole('alert')).toHaveTextContent(
      /^重新读取配置没成功：项目文件 .*\/\.agents\/coordinator\.yaml 格式错误（第 2 行）$/,
    );
    await expect(section.getByText(/^以下来自全局配置文件/)).toBeVisible();
  },
};

async function openMenu(canvasElement: HTMLElement) {
  const column = within(await within(canvasElement).findByRole('main', { name: 'Thread' }));
  await userEvent.click(column.getByRole('button', { expanded: false, name: /全文搜索|发布|Coordinator/ }));
  return within(await column.findByRole('dialog', { name: 'Coordinator 的菜单' }));
}

export const TitleMenu: Story = {
  name: '标题菜单：当前会话和生效配置，重新读取后写出取消的改动',
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    const session = menu.getByRole('region', { name: '当前会话' });
    // The device's names for the models are read when the menu opens.
    await expect(await within(session).findByText('Sonnet 5.5')).toBeVisible();
    await expect(session).toHaveTextContent('medium');
    await expect(session).toHaveTextContent('5% (1M)');
    await expect(menu.getByText('没写 effort，这是默认档')).toBeVisible();
    const section = within(menu.getByRole('region', { name: '配置' }));
    await expect(section.getByText(/^以下来自项目配置文件/)).toBeVisible();
    await expect(section.getByText('中途改了 1 项，只对当前 coordinator 生效，重新读取会取消')).toBeVisible();
    await expect(section.getByText('开工时选的')).toBeVisible();
    // The file's values where it has them, the server's defaults for the rest.
    await expect(section.getByText('10:00-12:30、14:00-22:00')).toBeVisible();
    await expect(section.getByText('Task 30 分钟没人做、Flag 3 小时没更新，就让 Coordinator 看一下')).toBeVisible();
    await expect(section.getByText('交给你看的文件超过 1 个工作小时没打开过，也让它看一下')).toBeVisible();
    await userEvent.click(section.getByRole('button', { name: '展开 1 个' }));
    const role = section.getByRole('list', { name: 'Roles' });
    await expect(role).toHaveTextContent(
      '跳过了 neon:high，这台设备上没有；opus/high，effort 要写在冒号后面，改成 opus:high；' +
        'pi/opus，Pi 里几家供应商都有，要写明哪一家，如 pi/anthropic/opus',
    );
    await expect(role).toHaveTextContent('Codex 的只读只靠说明约束，工具仍可写入');
    await expect(role).not.toHaveTextContent('记录证据');
    for (const note of section.getAllByRole('button', { name: /的说明$/ })) await userEvent.click(note);
    await userEvent.click(menu.getByRole('button', { name: '当前会话的说明' }));
    await expect(menu.getByText(/此 Coordinator 的第 \d 条会话/)).toBeVisible();
    await expect(document.querySelector('.menu.about')).not.toHaveTextContent('Router');
    await userEvent.click(section.getByRole('button', { name: '重新读取' }));
    await expect(await section.findByText('已重新读取，取消了中途改的：Guidelines')).toBeVisible();
    await expect(await section.findByText(/^以下来自全局配置文件/)).toBeVisible();
  },
};

/** c-search's session as `facts` say, opened and last active when the story runs. */
function sessionWorld(facts: object, life?: { state: string; endedAt: string }) {
  const world = configuredWorld();
  const { demo } = world.coordinators!.find((row) => row.id === 'c-search')!;
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const session = { ...demo.work.router.session!, startedAt: ago(7500), lastActivityAt: ago(125), ...facts };
  demo.work = { ...demo.work, router: { ...demo.work.router, session }, ...(life && { life }) };
  return world;
}

const OWN = '只在这个 Coordinator 的 Guidelines';
const RULES = ['测试怎么跑不用问我', '涉及界面文案的都留给我定'];

function ownWorld() {
  const world = configuredWorld();
  const record = world.coordinators!.find((row) => row.id === 'c-search')!;
  record.ownGuidelines = [...RULES];
  record.preference = { ...record.preference!, overrides: [] };
  return world;
}

const rules = (section: HTMLElement) =>
  [...section.querySelectorAll('li')].map((row) => row.querySelector('.og-text, textarea')!).map((held) =>
    held instanceof HTMLTextAreaElement ? held.value : held.textContent,
  );

export const OwnGuidelines: Story = {
  name: '标题菜单：这个 Coordinator 自己的 Guidelines，加、改、去掉一条，别处同时改过也不丢写的',
  parameters: { world: ownWorld() },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    const section = menu.getByRole('region', { name: OWN });
    const own = within(section);
    await expect(rules(section)).toEqual(RULES);
    const settings = menu.getByText(/^以下来自项目配置文件/);
    await expect(section.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Enter saves; the line is at the end, and the Thread says so.
    await userEvent.click(own.getByRole('button', { name: '加一条' }));
    await userEvent.type(own.getByRole('textbox', { name: '新的一条' }), '界面改动先给我看截图{Enter}');
    await waitFor(() => expect(own.queryByRole('textbox')).toBeNull());
    await expect(rules(section)).toEqual([...RULES, '界面改动先给我看截图']);
    const thread = canvasElement.querySelector('main')!;
    await waitFor(() => expect(thread).toHaveTextContent('Guidelines 加了 1 条：界面改动先给我看截图'));

    // What is being written is not lost by a click beside the menu, nor to a change from another device.
    await userEvent.click(own.getByRole('button', { name: `改第 1 条：${RULES[0]}` }));
    const editor = own.getByRole('textbox', { name: '第 1 条' });
    await userEvent.type(editor, '，除非要花钱');
    await userEvent.click(canvasElement.querySelector('.menu-back')!);
    await expect(own.getByText('先保存或取消正在写的这一条')).toBeVisible();
    await expect(editor).toHaveFocus();
    const record = server.world.coordinators!.find((row) => row.id === 'c-search')!;
    record.ownGuidelines = ['先说结论', ...RULES];
    await userEvent.click(own.getByRole('button', { name: '保存' }));
    await expect(await own.findByRole('alert')).toHaveTextContent('刚在别处改过，已经显示最新的。你写的还在，看过再保存');
    await waitFor(() => expect(rules(section)).toEqual(['先说结论', `${RULES[0]}，除非要花钱`, RULES[1]]));
    await userEvent.click(own.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(own.queryByRole('textbox')).toBeNull());
    await expect(record.ownGuidelines).toEqual(['先说结论', `${RULES[0]}，除非要花钱`, RULES[1]]);

    await userEvent.click(own.getByRole('button', { name: '去掉第 1 条' }));
    await waitFor(() => expect(rules(section)).toEqual([`${RULES[0]}，除非要花钱`, RULES[1]]));
    await waitFor(() => expect(thread).toHaveTextContent('Guidelines 去掉了 1 条：先说结论'));

    // A failure keeps the words too; Esc gives them up and leaves the menu open.
    server.world.answers = {
      setCoordinatorGuidelines: { fail: { status: 500, code: 'internal', message: '主机出错了' } },
    };
    await userEvent.click(own.getByRole('button', { name: '加一条' }));
    await userEvent.type(own.getByRole('textbox'), '晚上不要开新任务{Enter}');
    await expect(await own.findByRole('alert')).toHaveTextContent('改 Guidelines 没成功：主机出错了');
    await expect(own.getByRole('textbox')).toHaveValue('晚上不要开新任务');
    delete server.world.answers.setCoordinatorGuidelines;
    await userEvent.type(own.getByRole('textbox'), '{Escape}');
    await expect(own.queryByRole('textbox')).toBeNull();
    await expect(section).toBeVisible();

    // The file's settings read again: these stay.
    await userEvent.click(menu.getByRole('button', { name: '重新读取' }));
    await expect(await menu.findByText('已重新读取')).toBeVisible();
    await expect(rules(section)).toEqual([`${RULES[0]}，除非要花钱`, RULES[1]]);
  },
};

export const OwnGuidelinesPhone: Story = {
  name: '手机上加、改、去掉自己的 Guidelines；没有时只有标题和「加一条」',
  globals: { viewport: { value: 'phone', isRotated: false } },
  parameters: { world: configuredWorld() },
  play: async ({ canvasElement }) => {
    const section = (await openMenu(canvasElement)).getByRole('region', { name: OWN });
    const own = within(section);
    await expect(section).toHaveTextContent(new RegExp(`^${OWN}加一条$`));
    const write = async (words: string) => {
      const editor = own.getByRole('textbox');
      // Smaller than this and iOS zooms the page into it.
      await expect(getComputedStyle(editor).fontSize).toBe('16px');
      await userEvent.type(editor, words);
      await userEvent.click(own.getByRole('button', { name: '保存' }));
      await waitFor(() => expect(own.queryByRole('textbox')).toBeNull());
    };
    await userEvent.click(own.getByRole('button', { name: '加一条' }));
    await write('界面改动先给我看截图');
    await userEvent.click(own.getByRole('button', { name: '加一条' }));
    await write('晚上不要开新任务');
    await userEvent.click(own.getByRole('button', { name: /^改第 1 条/ }));
    await write('，再开工');
    await expect(rules(section)).toEqual(['界面改动先给我看截图，再开工', '晚上不要开新任务']);
    await userEvent.click(own.getByRole('button', { name: '去掉第 2 条' }));
    await waitFor(() => expect(rules(section)).toEqual(['界面改动先给我看截图，再开工']));
    for (const control of section.querySelectorAll('button'))
      await expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(innerWidth);
  },
};

export const SessionClock: Story = {
  name: '标题菜单：Last 每秒走；effort 和 Context 不知道时照实说',
  parameters: { world: sessionWorld({ observedEffort: null, contextUsage: null }) },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    const session = menu.getByRole('region', { name: '当前会话' });
    await expect(session).toHaveTextContent('effort 未知');
    await expect(session).toHaveTextContent('Context还没有');
    await expect(session).toHaveTextContent(/Total2 小时 \d+ 分/);
    const last = menu.getByText('Last').nextElementSibling!;
    const before = last.textContent;
    await expect(before).toMatch(/^\d+ 分 \d+ 秒前$/);
    await waitFor(() => expect(last.textContent).not.toBe(before), { timeout: 3000 });
  },
};

export const EndedMenu: Story = {
  name: '标题菜单：已经 End，写最后一条会话，只能 Reopen',
  parameters: { world: sessionWorld({}, { state: 'ended', endedAt: new Date(Date.now() - 240_000).toISOString() }) },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    await expect(menu.getByText('最后一条会话')).toBeVisible();
    await expect(menu.getByRole('button', { name: '复制 Coordinator ID' })).toBeEnabled();
    await expect(menu.queryByText('Last')).toBeNull();
    await expect(menu.getByText('Total').nextElementSibling).toHaveTextContent('2 小时');
    for (const name of ['改名', 'End', '换个模型', '换一条会话', '重新读取', '加一条'])
      await expect(menu.queryByRole('button', { name })).toBeNull();
    await expect(menu.getByRole('button', { name: 'Reopen' })).toBeEnabled();
  },
};

export const SwitchModel: Story = {
  name: '换个模型，重新读取后仍保留，再跟随配置文件',
  parameters: { world: { ...configuredWorld(), agentPresets: agentPresets() } },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    const session = menu.getByRole('region', { name: '当前会话' });
    await expect(session.scrollWidth).toBeLessThanOrEqual(session.clientWidth);
    await expect(menu.getByRole('button', { name: '换一条会话' })).toBeVisible();
    const pick = async () => {
      await userEvent.click(menu.getByRole('button', { name: '换个模型' }));
      return within(await within(document.body).findByRole('dialog', { name: '选 Coordinator 的模型' }));
    };
    const picker = await pick();
    await expect(picker.queryByRole('radio', { name: '跟随配置文件' })).toBeNull();
    await userEvent.click(await picker.findByRole('radio', { name: /claude-opus-5-5 · high/ }));
    await expect(await menu.findByText(/你中途换的/)).toBeVisible();
    await expect(session).toHaveTextContent('下一批话会送进新的一条');
    await expect(menu.getByText('中途改了 1 项，只对当前 coordinator 生效，重新读取会取消')).toBeVisible();
    await userEvent.click(menu.getByRole('button', { name: '重新读取' }));
    await menu.findByText(/已重新读取/);
    await expect(menu.getByText(/你中途换的/)).toBeVisible();
    await userEvent.click(await (await pick()).findByRole('radio', { name: '跟随配置文件' }));
    await waitFor(() => expect(menu.queryByText(/你中途换的/)).toBeNull());
  },
};

function beforeFirstSession() {
  const world = configuredWorld();
  const record = world.coordinators!.find((row) => row.id === 'c-search')!;
  const { id, projectId, deviceId, demo } = record;
  Object.assign(record, freshCoordinator(id, projectId, deviceId, demo.work.where, demo.now));
  return { ...world, agentPresets: agentPresets() };
}

async function choose(menu: Awaited<ReturnType<typeof openMenu>>, name: RegExp) {
  await userEvent.click(menu.getByRole('button', { name: '换个模型' }));
  const picker = within(await within(document.body).findByRole('dialog', { name: '选 Coordinator 的模型' }));
  await userEvent.click(await picker.findByRole('radio', { name }));
}

export const FirstModel: Story = {
  name: '第一句话前连续换模型，只有最后一次标着第一句话生效',
  parameters: { world: beforeFirstSession() },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    await expect(menu.queryByRole('button', { name: '换一条会话' })).toBeNull();
    await choose(menu, /claude-opus-5-5 · high/);
    await expect(await menu.findByText('第一句话开会话时用它。')).toBeVisible();
    await choose(menu, /gpt-6.1-sol · high/);
    const thread = within(canvasElement);
    await userEvent.click(thread.getByRole('button', { name: '关掉菜单' }));
    const column = thread.getByRole('main', { name: 'Thread' });
    await waitFor(() => expect(column).toHaveTextContent(/换成 gpt-6.1-sol · high · 第一句话开会话时用它/));
    await expect(column).toHaveTextContent('换成 claude-opus-5-5 · high');
    await expect(column).not.toHaveTextContent('换成 claude-opus-5-5 · high · 第一句话开会话时用它');
  },
};

/** Pi on the device, a preset of it, and a Worker that runs on it beside those of Claude. */
function piWorld() {
  const world = configuredWorld();
  const { work } = world.coordinators!.find((row) => row.id === 'c-search')!.demo;
  const onPi = { role: 'execute', agent: 'pi', provider: null, model: 'anthropic/claude-opus-5-6' } as const;
  work.workers = [worker('search-docs', idle('2026-12-03T07:00:00.000Z'), onPi), ...work.workers];
  const agents = [...agentDirectory().filter(({ agent }) => agent !== 'pi'), piEntry()];
  return { ...world, agents, agentPresets: [...agentPresets(), piPreset()] };
}

export const SwitchToPi: Story = {
  name: '换成 Pi 的模型：菜单里有 Pi 的标记，Worker 那一行和对话里的记录写「Pi · …」',
  parameters: { world: piWorld() },
  play: async ({ canvasElement }) => {
    const menu = await openMenu(canvasElement);
    await choose(menu, /^Pi · anthropic\/claude-opus-5-6 · high/);
    const name = await menu.findByText('Claude Opus 5.6');
    await expect(name.closest('.model-face')!.querySelector('[data-provider-logo="pi"]')).toBeVisible();
    const page = within(canvasElement);
    await userEvent.click(page.getByRole('button', { name: '关掉菜单' }));
    await waitFor(() =>
      expect(page.getByRole('main', { name: 'Thread' })).toHaveTextContent(
        '你把 Coordinator 的模型换成 Pi · anthropic/claude-opus-5-6 · high',
      ),
    );
    const row = page.getByText('search-docs', { selector: '.row.w *' }).closest('button');
    await expect(row).toHaveTextContent('· Pi · opus-5-6 · high');
  },
};

async function checkButtons(canvas: HTMLElement, width: number) {
  const menu = await openMenu(canvas);
  const dialog = within(canvas).getByRole('dialog', { name: 'Coordinator 的菜单' });
  await expect(window.innerWidth).toBe(width);
  await expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  const bounds = dialog.getBoundingClientRect();
  for (const name of ['换个模型', '换一条会话']) {
    const button = menu.getByRole('button', { name });
    await expect(button).toBeVisible();
    const rect = button.getBoundingClientRect();
    await expect(rect.left).toBeGreaterThanOrEqual(Math.max(0, bounds.left));
    await expect(rect.right).toBeLessThanOrEqual(Math.min(width, bounds.right));
  }
  return menu;
}

export const SwitchPhone: Story = {
  name: '390 宽时两个按钮都在菜单内',
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    await checkButtons(canvasElement, 390);
  },
};

export const SwitchOffline: Story = {
  name: '1024 宽时设备离线，保留设置并允许重试',
  globals: { viewport: { value: 'screen', isRotated: false } },
  parameters: {
    viewport: {
      options: { screen: { name: '窄桌面', styles: { width: '1024px', height: '800px' }, type: 'desktop' } },
    },
    world: {
      ...configuredWorld(),
      agentPresets: agentPresets(),
      answers: {
        switchCoordinatorRouterModel: { fail: { status: 503, code: 'dispatcher_offline', message: '设备离线' } },
      },
    },
  },
  play: async ({ canvasElement }) => {
    const menu = await checkButtons(canvasElement, 1024);
    await choose(menu, /claude-opus-5-5 · high/);
    const alert = await menu.findByRole('alert');
    await expect(alert).toHaveClass('red');
    await expect(alert).toHaveTextContent(/没成功/);
    await expect(menu.queryByText(/你中途换的/)).toBeNull();
    await waitFor(() => expect(menu.getByRole('button', { name: '换一条会话' })).toBeEnabled());
    delete server.world.answers!.switchCoordinatorRouterModel;
    await choose(menu, /claude-opus-5-5 · high/);
    await expect(await menu.findByText(/你中途换的/)).toBeVisible();
    await expect(menu.queryByRole('alert')).toBeNull();
    await expect(menu.queryByRole('button', { name: '换一条会话' })).toBeNull();
  },
};
