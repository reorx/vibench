import { DEPUTY_PROMPT, DEPUTY_PROMPT_TAIL } from '@vibench/prompts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { paths } from '@/app/paths.ts';
import { COMMUNITY_URL } from '@/components/community.tsx';
import type { AutopilotSettings } from '@/lib/api/types.ts';
import { atNoon, noonClock } from '@/storybook/clock.ts';
import { dragSlider } from '@/storybook/drag-slider.ts';
import { preferencesWrittenElsewhere, promptWrittenElsewhere } from '@/storybook/fake-server/autopilot.ts';
import { server } from '@/storybook/runtime.ts';
import {
  atNoonOf,
  AUTOPILOT_ID,
  autopilotWorld,
  NIGHT,
  NOON,
  PREFERENCES,
} from '@/storybook/scenes/coordinator-autopilot.ts';
import { ACCURACY, FEEDBACK_ID } from '@/storybook/scenes/coordinator-feedback.ts';
import { AutopilotPage } from './AutopilotPage.tsx';

// autopilot 和工作时段 (kb/plans/2026-12-30-autopilot-levels/index.md「页面」). The rules of the day are in
// test/autopilot.test.ts, the card in a Coordinator in CoordinatorAutopilot.stories.tsx.

const meta = {
  title: '页面/autopilot 和工作时段',
  id: 'pages-autopilot',
  component: AutopilotPage,
  beforeEach: noonClock,
  globals: { viewport: { value: 'desktop', isRotated: false } },
} satisfies Meta<typeof AutopilotPage>;

export default meta;
type Story = StoryObj<typeof meta>;

const LONG = { timeout: 4000 };
const HOUR = 1 / 24;
const phone = { viewport: { value: 'phone', isRotated: false } };
const look = { tags: ['!test'] };
const body = () => within(document.body);
const by = { by: 'router' as const, coordinatorId: AUTOPILOT_ID, at: new Date(Date.now() - 14 * 3_600_000).toISOString() };
const holding = (settings: Partial<Omit<AutopilotSettings, 'coordinators'>>, manual = false) => ({
  parameters: {
    url: paths.autopilot(),
    world: atNoon(
      autopilotWorld(
        'plan',
        settings,
        atNoonOf(settings.day ?? NIGHT, manual ? { level: 'high', minutes: 780 } : undefined),
      ),
    ),
  },
});
const written = { day: NOON, preferences: PREFERENCES, preferencesBy: by };

const region = (name: string) => body().findByRole('region', { name }, LONG);
const rows = async () => within(await region('工作时段')).getAllByRole('listitem').map((row) => row.dataset.kind);
const days = () => server.autopilotWrites.flatMap((each) => ('day' in each ? [each.day] : []));
const texts = () => server.autopilotWrites.flatMap((each) => ('text' in each ? [each.text] : []));
const edit = async () => {
  await userEvent.click(within(await region('你的判断偏好')).getByRole('button', { name: /编辑|写一份/ }));
  return body().findByRole('dialog', { name: '你的判断偏好' }, LONG);
};
const area = (shown: HTMLElement) => within(shown).getByRole('textbox', { name: '判断偏好' });
const closed = () => waitFor(() => expect(body().queryByRole('dialog', { name: '你的判断偏好' })).toBeNull(), LONG);

export const Hours: Story = {
  ...holding({ day: NIGHT }),
  name: '工作时段：拖分界，给休息选一档，加一段休息再删掉',
  play: async () => {
    const shown = await region('工作时段');
    await dragSlider(within(shown).getByRole('slider', { name: '工作开始的时间' }), 10 * HOUR, shown.querySelector('.au-bar')!);
    await waitFor(() => expect(days().at(-1)).toEqual([{ from: '01:00', rest: 'high' }, { from: '10:00', rest: null }]), LONG);
    await dragSlider(within(shown).getByRole('slider', { name: /休息时自动开到哪一档/ }), 1 / 3);
    await waitFor(() => expect(days().at(-1)![0]).toEqual({ from: '01:00', rest: 'low' }), LONG);
    await expect(shown).toHaveTextContent('自动开到「少问我」');

    await userEvent.click(within(shown).getByRole('button', { name: '加一段休息' }));
    await waitFor(async () => expect(await rows()).toEqual(['work', 'rest', 'work', 'rest']), LONG);
    await userEvent.click(within(shown).getAllByRole('button', { name: /^删掉/ })[0]!);
    await waitFor(async () => expect(await rows()).toEqual(['work', 'rest']), LONG);
    await userEvent.selectOptions(within(shown).getByRole('combobox', { name: '工作从几点开始' }), '09:30');
    await waitFor(() => expect(days().at(-1)![1]).toEqual({ from: '09:30', rest: null }), LONG);
    // Each save went over what the one before left.
    await expect(within(shown).queryByRole('alert')).toBeNull();
  },
};

export const ByHand: Story = {
  ...holding(written, true),
  name: '你手动改过的：回到自动以后不在这里了',
  play: async () => {
    const shown = await region('你手动改过的');
    await expect(shown).toHaveTextContent('手动开到「推到底」');
    await userEvent.click(within(shown).getByRole('button', { name: '「Issue 全文搜索」回到自动' }));
    await waitFor(() => expect(body().queryByRole('region', { name: '你手动改过的' })).toBeNull(), LONG);
  },
};

export const ByHandNever: Story = {
  ...holding({ day: [{ from: '00:00', rest: 'off' }, { from: '09:00', rest: null }] }, true),
  name: '你手动改过的：每段休息都不自动开，写现在就关掉',
  play: async () => {
    const shown = await region('你手动改过的');
    await expect(shown).toHaveTextContent('手动开到「推到底」');
    await waitFor(() => expect(shown).toHaveTextContent(/其余 \d+ 个关着/), LONG);
    await expect(shown).not.toHaveTextContent('自动');
    await userEvent.click(within(shown).getByRole('button', { name: '「Issue 全文搜索」现在就关掉' }));
    await waitFor(() => expect(body().queryByRole('region', { name: '你手动改过的' })).toBeNull(), LONG);
  },
};

export const Write: Story = {
  ...holding({ day: NIGHT }),
  name: '还没有写：写一份，保存的一字不差',
  play: async () => {
    const shown = await edit();
    await expect(area(shown)).toHaveFocus();
    await expect(within(shown).getByRole('button', { name: '保存' })).toBeDisabled();
    await userEvent.click(area(shown));
    await userEvent.paste('# 留给我\n\n- 价格 \n');
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await closed();
    expect(texts()).toEqual(['# 留给我\n\n- 价格 \n']);
    await expect(await region('你的判断偏好')).toHaveTextContent('共 3 行 · 刚刚由你改过');
  },
};

export const Unsaved: Story = {
  ...holding(written),
  name: '写了一半就关：先问，继续写还在，不要了才关',
  play: async () => {
    const shown = await edit();
    await expect(area(shown)).toHaveValue(PREFERENCES);
    await userEvent.type(area(shown), '再加一条');
    await userEvent.keyboard('{Escape}');
    await expect(await within(shown).findByRole('alert')).toHaveTextContent('有改动还没保存');
    await userEvent.click(within(shown).getByRole('button', { name: '继续写' }));
    await expect((area(shown) as HTMLTextAreaElement).value).toContain('再加一条');
    await userEvent.click(within(shown).getByRole('button', { name: '关闭' }));
    await userEvent.click(await within(shown).findByRole('button', { name: '不要了' }));
    await closed();
    expect(texts()).toEqual([]);
  },
};

const ADDED = '## 手机端\n\n- 按钮放在底部，拇指够得到';

export const ChangedElsewhere: Story = {
  ...holding(written),
  name: '开着时 Coordinator 也改了：保存不会盖掉，写明加了哪一段；再点保存以窗口里的为准',
  play: async () => {
    const shown = await edit();
    await userEvent.type(area(shown), '再加一条');
    const mine = (area(shown) as HTMLTextAreaElement).value;
    preferencesWrittenElsewhere(server, `${PREFERENCES}\n${ADDED}\n`, { ...by, at: new Date().toISOString() });
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    const told = await within(shown).findByRole('alert', undefined, LONG);
    await expect(told).toHaveTextContent('「Issue 全文搜索」刚才加了一段');
    await expect(told).toHaveTextContent('按钮放在底部，拇指够得到');
    await expect(area(shown)).toHaveValue(mine);
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await closed();
    expect(texts()).toEqual([mine, mine]);
  },
};

const MINE = DEPUTY_PROMPT.replace('When in doubt about their intent, use yours.', 'When in doubt, use yours. $&');
const EARLIER = new Date(Date.now() - 3 * 86_400_000).toISOString();
const prompting = (deputyPrompt: { text?: string; changedAt?: string; outdated?: boolean }, settings = written) => {
  const { parameters } = holding(settings);
  return { parameters: { ...parameters, world: { ...parameters.world, deputyPrompt } } };
};
const mine = { text: MINE, changedAt: EARLIER };
const PROMPT = 'deputy 的系统提示词';
const saved = () => server.autopilotWrites.flatMap((each) => ('prompt' in each ? [each.prompt] : []));
const promptWindow = () => body().findByRole('dialog', { name: PROMPT }, LONG);
const editPrompt = async () => {
  const button = within(await region(PROMPT)).getByRole('button', { name: '查看和修改' });
  await waitFor(() => expect(button).toBeEnabled(), LONG);
  await userEvent.click(button);
  return promptWindow();
};
const promptField = (shown: HTMLElement) => within(shown).getByRole('textbox', { name: '系统提示词' }) as HTMLTextAreaElement;
const promptClosed = () => waitFor(() => expect(body().queryByRole('dialog', { name: PROMPT })).toBeNull(), LONG);

export const Prompt: Story = {
  ...prompting({}),
  name: '系统提示词：全文能看，改一句保存，再恢复内置的',
  play: async () => {
    const part = await region(PROMPT);
    await waitFor(() => expect(part).toHaveTextContent('正在用内置的，没有改过'), LONG);
    await expect(part).toHaveTextContent('内置的这份拿 Vibench 作者答过的 319 道旧题试过');
    await expect(part).not.toHaveTextContent('你改过以后没有这样试过');
    await expect(within(part).getByRole('link', { name: '到 Discord 社区说说' })).toHaveAttribute('href', COMMUNITY_URL);
    let shown = await editPrompt();
    await expect(promptField(shown)).toHaveValue(DEPUTY_PROMPT);
    await expect(within(shown).getByRole('button', { name: '保存' })).toBeDisabled();
    await expect(within(shown).queryByRole('button', { name: /内置的/ })).toBeNull();
    // What is fixed: one line, then all of both.
    await expect(shown).toHaveTextContent('Answer with answer_questions');
    await expect(shown).not.toHaveTextContent('They also wrote down how they judge');
    await userEvent.click(within(shown).getByRole('button', { name: '展开' }));
    await expect(shown).toHaveTextContent('They also wrote down how they judge');
    expect(within(shown).getByText(/They also wrote down how they judge/).textContent).toContain(DEPUTY_PROMPT_TAIL);
    await userEvent.clear(promptField(shown));
    await userEvent.paste('  Ask me. $& {{x}}\n');
    await expect(shown).toHaveTextContent('没写 {{preferences}}，你的判断偏好会接在最后');
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await promptClosed();
    await waitFor(() => expect(part).toHaveTextContent(/你今天 \d\d:\d\d 改过/), LONG);
    await expect(part).toHaveTextContent('你改过以后没有这样试过。内置的这份');

    shown = await editPrompt();
    await userEvent.click(within(shown).getByRole('button', { name: '恢复内置的' }));
    await expect(promptField(shown)).toHaveValue(DEPUTY_PROMPT);
    // Not before it is saved.
    expect(saved()).toHaveLength(1);
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await promptClosed();
    await waitFor(() => expect(part).toHaveTextContent('正在用内置的，没有改过'), LONG);
    expect(saved()).toEqual(['  Ask me. $& {{x}}\n', DEPUTY_PROMPT]);
  },
};

export const PromptOutdated: Story = {
  ...prompting({ ...mine, outdated: true }),
  name: '改过以后内置的更新了：点开看内置的那份，回到自己的还在，再存一次就不提了',
  play: async () => {
    const part = await region(PROMPT);
    await userEvent.click(await within(part).findByRole('button', { name: '内置的后来更新过' }, LONG));
    const shown = await promptWindow();
    const builtin = within(shown).getByRole('textbox', { name: '内置的系统提示词' });
    await expect(builtin).toHaveValue(DEPUTY_PROMPT);
    await expect(builtin).toHaveAttribute('readonly');
    await userEvent.click(within(shown).getByRole('button', { name: '回到我的' }));
    await userEvent.type(promptField(shown), 'x');
    await userEvent.click(within(shown).getByRole('button', { name: '看内置的' }));
    await userEvent.click(within(shown).getByRole('button', { name: '回到我的' }));
    await expect(promptField(shown)).toHaveValue(`${MINE}x`);
    await userEvent.type(promptField(shown), '{Backspace}');
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await promptClosed();
    expect(saved()).toEqual([MINE]);
    await waitFor(() => expect(within(part).queryByRole('button', { name: '内置的后来更新过' })).toBeNull(), LONG);
  },
};

export const PromptUnsaved: Story = {
  ...prompting(mine),
  name: '系统提示词没保存就关：先问；别处改过：不会盖掉',
  play: async () => {
    const shown = await editPrompt();
    await userEvent.type(promptField(shown), 'mine');
    await userEvent.keyboard('{Escape}');
    await expect(await within(shown).findByRole('alert')).toHaveTextContent('有改动还没保存');
    await userEvent.click(within(shown).getByRole('button', { name: '继续写' }));
    promptWrittenElsewhere(server, `${MINE}\nTheirs.`);
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    const told = await within(shown).findByRole('alert', undefined, LONG);
    await waitFor(() => expect(told).toHaveTextContent('你在别处刚才加了一段'), LONG);
    await expect(told).toHaveTextContent('Theirs.');
    await expect(promptField(shown)).toHaveValue(`${MINE}mine`);
    await userEvent.click(within(shown).getByRole('button', { name: '保存' }));
    await promptClosed();
    expect(saved()).toEqual([`${MINE}mine`, `${MINE}mine`]);
  },
};

const counting = (always: boolean, counted: number) => {
  const { parameters } = holding({ ...written, always });
  const levels = counted === 0 ? ACCURACY.levels.map((each) => ({ ...each, taken: 0, questions: [] })) : ACCURACY.levels;
  return { parameters: { ...parameters, world: { ...parameters.world, deputyAccuracy: { ...ACCURACY, counted, levels } } } };
};

export const Always: Story = {
  ...holding(written),
  name: '每道题都让 deputy 试答：默认关，打开后写攒了几题，关掉又没攒到就不显示',
  play: async () => {
    const part = within(await region('每道题都让 deputy 试答'));
    const on = part.getByRole('switch');
    expect(on).toHaveAttribute('aria-checked', 'false');
    expect(part.queryByRole('group', { name: 'deputy 准不准' })).toBeNull();
    await userEvent.click(on);
    expect(on).toHaveAttribute('aria-checked', 'true');
    expect(await part.findByText('已攒 0 题', {}, LONG)).toBeVisible();
    expect(server.autopilotWrites).toEqual([{ always: true }]);
    await userEvent.click(on);
    await waitFor(() => expect(part.queryByRole('group', { name: 'deputy 准不准' })).toBeNull());
  },
};

export const Accuracy: Story = {
  ...counting(true, 100),
  name: 'deputy 准不准：每一档替你定几题，点不同的题数列出是哪几题',
  play: async () => {
    const part = within(await region('每道题都让 deputy 试答'));
    const row = await part.findByRole('row', { name: '少问我 41 题 2 题' }, LONG);
    await userEvent.click(within(row).getByRole('button', { name: '2 题' }));
    const links = within(part.getByRole('group', { name: '「少问我」时和你选的不同' })).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      [5, 6].map((n) => `${paths.coordinator(FEEDBACK_ID)}?question=${n}`),
    );
  },
};

export const TrialsLook: Story = { ...look, ...counting(true, 100), name: '样子：deputy 准不准' };
export const PhoneTrials: Story = { ...TrialsLook, globals: phone, name: '样子：手机上的 deputy 准不准' };

export const Page: Story = { ...look, ...holding(written, true), name: '样子：都有' };
export const Empty: Story = { ...look, ...holding({}), name: '样子：刚更新，还没有写偏好' };
export const Window: Story = {
  ...look,
  ...holding(written),
  name: '样子：编辑窗口',
  play: async () => void (await edit()),
};
export const PromptLook: Story = { ...look, ...prompting({}), name: '样子：系统提示词的窗口', play: async () => void (await editPrompt()) };
export const PromptChangedLook: Story = {
  ...look,
  ...prompting({ ...mine, outdated: true }),
  name: '样子：改过的系统提示词',
  play: async () => void (await editPrompt()),
};
export const PhonePromptLook: Story = { ...PromptChangedLook, globals: phone, name: '样子：手机上改过的系统提示词' };
export const PhonePage: Story = { ...Page, globals: phone, name: '样子：手机' };
export const PhoneWindow: Story = { ...Window, globals: phone, name: '样子：手机上的编辑窗口' };
