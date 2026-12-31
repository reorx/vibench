import { composeStory } from '@storybook/react-vite';
import { userEvent, waitFor, within } from 'storybook/test';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import deckMeta, { Options } from '@/features/deck/DeckPage.stories.tsx';
import type { AgentEntry, DeviceAgent } from '@/lib/api/types.ts';
import { endHeldChecks } from '@/storybook/fake-server/agent-directory.ts';
import { parts } from '@/storybook/scenes/devices.ts';
import type { World } from '@/storybook/fake-server/world.ts';
import { agentDirectory, agentPresets, ago } from '@/storybook/fixtures.ts';
import { queryClient, server } from '@/storybook/runtime.ts';

// The models a picker offers come at once, those of the device's last check, while the device is asked again
// (kb/plans/2026-12-29-coordinator-startup/index.md). Here the device does not answer until the test says so.

const DEVICE = 'dev_local';
const NEW = 'claude-opus-5-6';
const OPUS = 'claude-opus-5-5 · high';

/** The last check, three minutes ago, and what the one going on finds: a newer Opus. */
function checking(): World {
  const older = agentDirectory().map((entry): AgentEntry => ({ ...entry, checkedAt: ago(180), stale: true }));
  const found = agentDirectory().map((entry): AgentEntry => {
    const [first, ...rest] = entry.inspection?.models ?? [];
    if (entry.agent !== 'claude' || !entry.inspection || !first) return entry;
    return {
      ...entry,
      inspection: { ...entry.inspection, models: [{ ...first, id: NEW, displayName: 'Opus 5.6', isDefault: false }, first, ...rest] },
    };
  });
  const agents = older.map(
    ({ agent, checkedAt }): DeviceAgent => ({
      agent,
      installed: true,
      version: '1.0.0',
      authenticated: true,
      account: null,
      checkedAt,
      stale: true,
      quota: { offline: false, windows: [] },
    }),
  );
  const base = Options.parameters!.world as World;
  return {
    ...base,
    directories: { [DEVICE]: older },
    foundOnRefresh: { [DEVICE]: found },
    deviceDetails: { [DEVICE]: parts({ agents }) },
    agentChecks: 'held',
    agentPresets: [
      ...base.agentPresets!,
      { ...agentPresets()[0]!, id: 'pre_new', provider: 'subscription', model: NEW, modelName: 'Opus 5.6', effort: 'high' },
    ],
  };
}

const body = () => within(document.body);

/** 选项 open with the picker of the Coordinator's model open in it. */
async function opened() {
  await page.viewport(1280, 900);
  const story = { ...Options, parameters: { ...Options.parameters, world: checking() }, play: undefined };
  await composeStory(story, deckMeta).run();
  const box = within(await body().findByRole('region', { name: '开工与记事' }));
  await userEvent.click(await box.findByRole('button', { name: /^选项/ }));
  await userEvent.click(await box.findByRole('button', { name: /^Coordinator 的模型： ?Sonnet 5.5/ }));
  const picker = within(await body().findByRole('dialog', { name: '选 Coordinator 的模型' }));
  return { box, picker };
}

afterEach(() => void vi.useRealTimers());

const refreshes = () => server.agentReads.filter(({ refresh }) => refresh).length;

test('设备一直没查完：照上次的列出模型，选一个就能开工', async () => {
  const { box, picker } = await opened();
  await userEvent.click(await picker.findByRole('radio', { name: new RegExp(OPUS) }));
  expect(picker.queryByText(/正在读取设备的 Agent 和模型|正在核对|已过期/)).toBeNull();
  expect(picker.queryByRole('button', { name: /刷新/ })).toBeNull();
  expect(refreshes()).toBe(0);
  await userEvent.keyboard('{Escape}');
  await userEvent.type(box.getByRole('textbox', { name: '写一句话开工，或者记成 Issue' }), '整理索引');
  await userEvent.click(box.getByRole('button', { name: /^开工/ }));
  await waitFor(() =>
    expect(server.deckStarts).toMatchObject([{ text: '整理索引', routerModel: { model: 'claude-opus-5-5', effort: 'high' } }]),
  );
});

test('后台查到新模型：开着的「细选」自己多出来，已选的不变，只重读一次', async () => {
  const { picker } = await opened();
  await userEvent.click(await picker.findByRole('radio', { name: new RegExp(OPUS) }));
  await userEvent.click(picker.getAllByRole('button', { name: '细选' })[0]!);
  const sheet = within(await body().findByRole('dialog', { name: '细选：Coordinator 的模型' }));
  const models = sheet.getByRole<HTMLSelectElement>('combobox', { name: 'Model' });
  const ids = () => [...models.options].map(({ value }) => value);
  expect(ids()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const before = server.agentReads.length;
  endHeldChecks(server, DEVICE);
  await waitFor(() => expect(ids()).toEqual([NEW, 'claude-opus-5-5', 'claude-sonnet-5-5']));
  expect(models.value).toBe('claude-opus-5-5');
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(server.agentReads.slice(before)).toEqual([{ refresh: false }]);
});

test('选的模型上次还没有：写正在核对；点「刷新模型目录」等设备现场查完，查到就能用', async () => {
  const { picker } = await opened();
  await userEvent.click(await picker.findByRole('radio', { name: new RegExp(`${NEW} · high`) }));
  await picker.findByText('正在核对这个模型…');
  expect(picker.queryByText('设备没有')).toBeNull();
  await userEvent.click(picker.getByRole('button', { name: '刷新模型目录' }));
  expect(await picker.findByRole('button', { name: '正在刷新…' })).toBeDisabled();
  await waitFor(() => expect(refreshes()).toBe(1));
  endHeldChecks(server, DEVICE);
  await waitFor(() => expect(picker.queryByText('正在核对这个模型…')).toBeNull());
  expect(picker.queryByRole('button', { name: /刷新/ })).toBeNull();
  expect(picker.getByRole('radio', { name: new RegExp(`${NEW} · high`) })).toBeChecked();
});

test('设备一直没有推送结果：开着的选择器只再读两次，不去催设备', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await opened();
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  const before = server.agentReads.length;
  await vi.advanceTimersByTimeAsync(11_000);
  expect(server.agentReads.slice(before)).toEqual([{ refresh: false }]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(server.agentReads.slice(before)).toEqual([{ refresh: false }, { refresh: false }]);
});
