import { composeStory } from '@storybook/react-vite';
import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { userEvent, waitFor, within } from 'storybook/test';
import meta, { Presets, PresetsLastFurtherDown } from '@/pages/IssueFormPage.stories.tsx';
import { agentDirectory, agentPresets, piEntry, piPreset, world } from '@/storybook/fixtures.ts';
import { server, sync } from '@/storybook/runtime.ts';

// The model picker's 移除 and 撤销 on the new issue form (kb/docs/web/agent-config.md「一份配置从哪来」),
// with the Presets story's ten presets and the list open. A request's answer only offers 撤销 and
// moves focus while nothing else was done since, and its busy state lasts until it answers; the only
// preset, chosen, removed can be saved back at once; Esc folds the list as 收起 does. The row's cards
// are fixed once it shows: a click on it only chooses, and what took the last place keeps it. On a
// phone the cards stand two by two and 更多 is the bar under them (issue 80); a desktop keeps one line.

const body = () => within(document.body);

/**
 * The 模型配置 picker with its list open, on a phone: its four cards two by two, 跟随最新的 Opus, GPT-6.1 Sol
 * high (chosen here, the story ends on 跟随), Opus 5.5 high and GPT-6.1 Sol xhigh.
 */
async function opened() {
  await page.viewport(390, 844);
  await composeStory(Presets, meta).run();
  const row = await body().findByRole('radiogroup', { name: '模型配置' });
  const picker = within(row.closest<HTMLElement>('[data-agent-picker]')!);
  const first = within(row).getByRole('radio', { name: SOL_HIGH });
  await userEvent.click(first);
  await waitFor(() => expect(first).toBeChecked());
  await userEvent.click(moreBar(picker));
  await picker.findByRole('region', { name: /^全部 preset/ });
  return picker;
}

/** A phone's 更多: the bar under the cards, 全部 preset N and how many are left out. */
const moreBar = (picker: ReturnType<typeof within>) => picker.getByRole('button', { name: /^全部 preset \d+ / });

/** How many columns the row's cards stand in. */
const columns = (row: HTMLElement) => getComputedStyle(row).gridTemplateColumns.split(' ').length;

/** The row's cards left to right, by their names (Codex · gpt-6.1-sol · high). */
const cardNames = (row: HTMLElement) =>
  within(row)
    .getAllByRole('radio')
    .map((card) => card.getAttribute('aria-label'));

/**
 * The new issue form opened on the last new issue's choice, Sonnet 5.5 medium, fifth in the order; in
 * a window 640px wide, the narrowest that is no phone, where the row has room for four cards and so
 * not for it (a desktop's 614px has room for five).
 */
async function openedFurtherDown() {
  await page.viewport(640, 900);
  await composeStory(PresetsLastFurtherDown, meta).run();
  const row = await body().findByRole('radiogroup', { name: '模型配置' });
  await waitFor(() => expect(within(row).getByRole('radio', { name: SONNET_MEDIUM })).toBeChecked());
  return row;
}
const SONNET_MEDIUM = 'Claude 订阅 · claude-sonnet-5-5 · medium';
const OPUS_HIGH = 'Claude 订阅 · claude-opus-5-5 · high';
const SOL_HIGH = 'Codex · gpt-6.1-sol · high';

test('打开时上次的选择顶替了最后一张：点外层别的卡片只是选中，外层的卡片和位置都不变（live 2026-11-16）', async () => {
  const row = await openedFurtherDown();
  // A desktop keeps one line, 更多 at its end and 全部 on the title line (issue 80 changed only the phone).
  expect(getComputedStyle(row).display).toBe('flex');
  const picker = within(row.closest<HTMLElement>('[data-agent-picker]')!);
  expect(picker.getByRole('button', { name: '更多，还有 7 个 preset 没露出来' })).toBeVisible();
  expect(picker.getByRole('button', { name: '全部 10' })).toBeVisible();
  const opened = cardNames(row);
  expect(opened).toEqual(['跟随最新的 Opus', SOL_HIGH, OPUS_HIGH, SONNET_MEDIUM]);
  // As wide as cardWidth counts them, the names stay on one line: every card 42px high.
  for (const card of within(row).getAllByRole('radio')) expect(card.getBoundingClientRect().height).toBe(42);
  for (const name of [OPUS_HIGH, SOL_HIGH, '跟随最新的 Opus']) {
    await userEvent.click(within(row).getByRole('radio', { name }));
    expect(within(row).getByRole('radio', { name })).toBeChecked();
    expect(cardNames(row)).toEqual(opened);
  }
});

test('从清单选了不在外层的：占进最后一格；之后点外层别的卡片它还在，打开收起清单也不变', async () => {
  const picker = await opened();
  const row = picker.getByRole('radiogroup', { name: '模型配置' });
  await userEvent.click(document.querySelector<HTMLElement>('[data-pick="pre_sonnet_low"]')!);
  await waitFor(() => expect(picker.queryByRole('region', { name: /^全部 preset/ })).toBeNull());
  const picked = cardNames(row);
  expect(picked.at(-1)).toBe('Claude 订阅 · claude-sonnet-5-5 · low');
  await userEvent.click(within(row).getAllByRole('radio')[0]!);
  expect(within(row).getAllByRole('radio')[0]).toBeChecked();
  expect(cardNames(row)).toEqual(picked);
  await userEvent.click(moreBar(picker));
  await picker.findByRole('region', { name: /^全部 preset/ });
  expect(cardNames(row)).toEqual(picked);
});

test('上次的选择没写 effort、认成了 Sonnet 5.5 medium：存草稿时发的就是 medium，Server 能记上用过（brief 决定 12）', async () => {
  await openedFurtherDown();
  await userEvent.type(body().getByLabelText('标题'), '记上用过');
  await userEvent.click(body().getByRole('button', { name: '存为草稿' }));
  await waitFor(() => expect(server.receivedIssueWrites).toHaveLength(1));
  expect(server.receivedIssueWrites[0]!.input).toMatchObject({
    agent: 'claude',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
  });
});

const removeButton = (picker: ReturnType<typeof within>, text: string) =>
  picker.getByRole('button', { name: `移除 preset ${text}` });
const removeButtons = (picker: ReturnType<typeof within>) => picker.getAllByRole('button', { name: /^移除 preset / });

test('移除还没回答时点了别的卡片：移除一直不能点；回答到了不再给撤销、不抢焦点', async () => {
  const picker = await opened();
  server.world.answers.deleteAgentPreset = { holdResponse: true };
  await userEvent.click(removeButton(picker, 'Claude 订阅 · Opus 5.5 · high'));
  await waitFor(() => expect(server.responseHeld('deleteAgentPreset')).toBe(true));
  const card = picker.getByRole('radio', { name: 'Codex · gpt-6.1-sol · xhigh' });
  await userEvent.click(card);
  expect(card).toBeChecked();
  for (const button of removeButtons(picker)) expect(button).toBeDisabled();
  server.releaseResponse('deleteAgentPreset');
  await waitFor(() =>
    expect(picker.queryByRole('button', { name: '移除 preset Claude 订阅 · Opus 5.5 · high' })).toBeNull(),
  );
  await waitFor(() => expect(removeButtons(picker)[0]).toBeEnabled());
  expect(picker.queryByRole('button', { name: '撤销' })).toBeNull();
  expect(card).toHaveFocus();
});

test('一次只移除一个：前一个没回答时不能再移除；之后再移除，撤销的是最后移除的那个', async () => {
  const picker = await opened();
  server.world.answers.deleteAgentPreset = { holdResponse: true };
  await userEvent.click(removeButton(picker, 'Claude 订阅 · Opus 5.5 · high'));
  await waitFor(() => expect(server.responseHeld('deleteAgentPreset')).toBe(true));
  await userEvent.click(picker.getByRole('radio', { name: 'Codex · gpt-6.1-sol · xhigh' }));
  expect(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max')).toBeDisabled();
  server.releaseResponse('deleteAgentPreset');
  await waitFor(() => expect(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max')).toBeEnabled());
  delete server.world.answers.deleteAgentPreset;
  await userEvent.click(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max'));
  await picker.findByRole('button', { name: '撤销' });
  expect(picker.getByText('Claude 订阅 · Opus 5.5 · max', { selector: 'b' })).toBeVisible();
  expect(server.presetWrites.filter((write) => write.call === 'delete')).toEqual([
    { call: 'delete', id: 'pre_opus_high' },
    { call: 'delete', id: 'pre_opus_max' },
  ]);
});

test('撤销还没回答时点了别的卡片：移除一直不能点；撤销回来以后不再抢焦点', async () => {
  const picker = await opened();
  await userEvent.click(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max'));
  const undo = await picker.findByRole('button', { name: '撤销' });
  server.world.answers.restoreAgentPreset = { holdResponse: true };
  await userEvent.click(undo);
  await waitFor(() => expect(server.responseHeld('restoreAgentPreset')).toBe(true));
  const card = picker.getByRole('radio', { name: 'Claude 订阅 · claude-opus-5-5 · high' });
  await userEvent.click(card);
  for (const button of removeButtons(picker)) expect(button).toBeDisabled();
  server.releaseResponse('restoreAgentPreset');
  await waitFor(() => expect(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max')).toBeEnabled());
  expect(picker.queryByRole('button', { name: '撤销' })).toBeNull();
  expect(card).toHaveFocus();
});

test('移除唯一的、也是选中的 preset：值不变，成了自定义，能直接存回', async () => {
  const picker = await opened();
  server.world.agentPresets = server.world.agentPresets!.filter((preset) => preset.id === 'pre_sol_high');
  await sync.refreshAgentPresets();
  await picker.findByRole('region', { name: '全部 preset 1' });
  await userEvent.click(removeButton(picker, 'GPT-6.1 Sol · high'));
  await waitFor(() => expect(picker.getByRole('radio', { name: 'Codex · gpt-6.1-sol · high，自定义' })).toBeChecked());
  await userEvent.click(picker.getByRole('button', { name: '存为 preset' }));
  await waitFor(() => expect(picker.getByRole('radio', { name: 'Codex · gpt-6.1-sol · high' })).toBeChecked());
  expect(server.presetWrites.at(-1)).toEqual({
    call: 'save',
    input: { agent: 'codex', provider: null, model: 'gpt-6.1-sol', modelName: 'GPT-6.1 Sol', effort: 'high' },
  });
});

test('移除后按 Esc 收起清单：和点「收起」一样，撤销那一行也收掉，焦点回到「更多」那一整条', async () => {
  const picker = await opened();
  // A phone's cards two by two, 更多 the bar under them, no 全部 on the title line (issue 80).
  const row = picker.getByRole('radiogroup', { name: '模型配置' });
  expect(within(row).getAllByRole('radio')).toHaveLength(4);
  expect(columns(row)).toBe(2);
  expect(picker.queryByRole('button', { name: /^更多/ })).toBeNull();
  expect(picker.queryByRole('button', { name: '全部 10' })).toBeNull();
  expect(moreBar(picker)).toHaveAccessibleName('全部 preset 10 收起');
  await userEvent.click(removeButton(picker, 'Claude 订阅 · Opus 5.5 · max'));
  await picker.findByRole('button', { name: '撤销' });
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(picker.queryByRole('region', { name: /^全部 preset/ })).toBeNull());
  expect(picker.queryByRole('button', { name: '撤销' })).toBeNull();
  expect(moreBar(picker)).toHaveFocus();
});

test('Issue 不能用 Pi 跑：装了 Pi、最近用的还是 Pi 的组合时，默认、卡片、清单和「细选」里都没有它', async () => {
  await page.viewport(390, 844);
  const agents = [...agentDirectory().filter(({ agent }) => agent !== 'pi'), piEntry()];
  const withPi = { world: world({ agents, agentPresets: [...agentPresets(), piPreset()] }) };
  // The story's own checks hold as they are: what it starts from, the row, ten presets in the list.
  await composeStory({ ...Presets, parameters: withPi }, meta).run();
  const row = await body().findByRole('radiogroup', { name: '模型配置' });
  const picker = within(row.closest<HTMLElement>('[data-agent-picker]')!);
  expect(cardNames(row)!.join()).not.toMatch(/Pi/);
  await userEvent.click(moreBar(picker));
  const list = await picker.findByRole('region', { name: '全部 preset 10' });
  expect(within(list).queryByRole('group', { name: 'Pi' })).toBeNull();
  await userEvent.click(within(list).getByRole('button', { name: '细选' }));
  const agent = await body().findByRole('combobox', { name: 'Agent' });
  expect([...agent.querySelectorAll('option')].map(({ value }) => value)).toEqual(['claude', 'codex', 'agy']);
});
