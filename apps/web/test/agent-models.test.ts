import { describe, expect, it } from 'vitest';
import {
  agentCard,
  offlineWords,
  type PageDevice,
  refreshOutcome,
  sameModels,
  stillBelow,
} from '../src/lib/agent-models.ts';
import type { AgentEntry, AgentId, AgentModel, ProtocolError } from '../src/lib/api/types.ts';

const now = new Date('2026-12-22T14:00:00+08:00');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

const model = (id: string, displayName: string, change: Partial<AgentModel> = {}): AgentModel => ({
  id,
  displayName,
  isDefault: false,
  efforts: ['low', 'high'],
  defaultEffort: 'high',
  ...change,
});
const opus = model('claude-opus-5-5', 'Opus 5.5', { isDefault: true });
const opusNew = model('claude-opus-5-6', 'Opus 5.6');
const haiku = model('claude-haiku-4-5', 'Haiku 4.5', { efforts: [], defaultEffort: undefined });

const entry = (
  change: Partial<NonNullable<AgentEntry['inspection']>> | null = {},
  rest: Partial<AgentEntry> & { agent?: AgentId } = {},
): AgentEntry => {
  const agent = rest.agent ?? 'claude';
  return {
    agent,
    provider: agent === 'claude' ? 'subscription' : null,
    canRunCoordinator: true,
    capabilities: { planMode: true, questions: true, side: true },
    checkedAt: change && ago(3),
    stale: false,
    inspection: change && {
      agent,
      installed: true,
      authenticated: true,
      version: '2.1.354',
      account: { label: 'me@example.com', plan: 'Max' },
      models: [opus, haiku],
      ...change,
    },
    ...rest,
  };
};
const api = (models: AgentModel[], rest: Partial<AgentEntry> = {}) =>
  entry({ models, account: null }, { provider: 'api', ...rest });
const fails = (code: string, message = 'exit 1'): { error: ProtocolError } => ({ error: { code, message } });

const devbox: PageDevice = { name: 'Devbox', online: true, lastDisconnectedAt: null };
const card = (entries: AgentEntry[] | undefined, more: Partial<Parameters<typeof agentCard>[0]> = {}) =>
  agentCard({ agent: entries?.[0]?.agent ?? 'claude', entries, device: devbox, keyPreview: null, now, ...more });

describe('the card of an agent', () => {
  it('has the facts and the catalog of one that is logged in', () => {
    const view = card([entry()]);
    expect(view).toMatchObject({
      name: 'Claude Code',
      chip: { tone: 'ok', words: '已登录' },
      when: '上次检查：3 分钟前',
      old: false,
      facts: [
        { label: '账号', value: 'me@example.com · Max' },
        { label: 'Coordinator', value: '能运行' },
      ],
      notice: null,
      empty: null,
      blocked: null,
    });
    expect(view.catalogs).toMatchObject([{ title: '模型目录', about: '2 个模型' }]);
    expect(view.catalogs[0]!.rows).toEqual([
      {
        key: 'main/claude-opus-5-5',
        name: 'Opus 5.5',
        id: 'claude-opus-5-5',
        isDefault: true,
        efforts: 'low · high',
        defaultEffort: 'high',
      },
      {
        key: 'main/claude-haiku-4-5',
        name: 'Haiku 4.5',
        id: 'claude-haiku-4-5',
        isDefault: false,
        efforts: null,
        defaultEffort: '—',
      },
    ]);
  });

  it('says what to run when it is logged out or missing, and lists no models it cannot run', () => {
    const out = card([
      entry(
        { authenticated: false, account: null, error: { code: 'agent_not_authenticated', message: '' } },
        { agent: 'codex' },
      ),
    ]);
    expect(out).toMatchObject({
      chip: { words: '没登录' },
      notice: null,
      empty: '没有登录，读不到模型目录。在 Devbox 的终端运行 `codex login`，然后点「刷新模型目录」。',
      catalogs: [],
    });
    expect(out.facts[0]).toEqual({ label: '账号', value: '没有登录', quiet: true });
    expect(
      card([
        entry(
          { installed: false, authenticated: false, models: [], error: { code: 'agent_not_found', message: '' } },
          { agent: 'agy' },
        ),
      ]),
    ).toMatchObject({
      chip: { words: '没安装' },
      facts: [],
      notice: null,
      empty: 'Devbox 上没有找到 Antigravity 的命令行 `agy`。装好并登录以后，点「刷新模型目录」。没有安装，也就不能在这里更新。',
      catalogs: [],
    });
  });

  it('keeps the old result under a check that failed, and has none without it', () => {
    const timeout = fails('agent_timeout', 'agent check did not finish within 25 s');
    const old = card([entry({}, { agent: 'codex', stale: true, checkedAt: ago(120), ...timeout })]);
    expect(old).toMatchObject({
      chip: { words: '已登录' },
      when: '上次检查：2 小时前',
      old: true,
      notice: { tone: 'red', text: '刚才没有检查成功：Devbox 上的 Codex 25 秒内没有答复。下面是 2 小时前的结果。' },
    });
    expect(old.catalogs).toHaveLength(1);
    const never = {
      chip: { tone: 'red', words: '检查失败' },
      when: '还没检查成功过',
      old: false,
      facts: [],
      catalogs: [],
      empty: null,
    };
    expect(card([entry(null, { agent: 'agy', stale: true, ...fails('agent_failed', 'exit 1.') })])).toMatchObject({
      ...never,
      notice: { tone: 'red', text: '没有检查成功：exit 1。' },
    });
    expect(card(undefined, { unread: '没有连上 Vibench 的 Server' })).toMatchObject({
      ...never,
      notice: { tone: 'red', text: '没有检查成功：没有连上 Vibench 的 Server。' },
    });
    // The refresh that failed says it itself.
    expect(card([entry({}, { stale: true, ...timeout })], { failed: true }).notice).toBeNull();
  });

  it('is paused with the device protection, and cannot be refreshed', () => {
    const halted = { stale: true, ...fails('claude_halted') };
    expect(card([entry({}, halted)])).toMatchObject({
      chip: { words: '已暂停' },
      old: true,
      blocked: 'Claude 保护暂停期间不能刷新',
      notice: {
        tone: 'amber',
        text: 'Claude 保护暂停中：Devbox 上有 `~/.halt.claude`。暂停期间不检查、不刷新，也不能更新；下面是暂停前的结果。',
      },
    });
    expect(card([entry(null, halted)]).notice!.text).toBe(
      'Claude 保护暂停中：Devbox 上有 `~/.halt.claude`。暂停期间不检查、不刷新，也不能更新。',
    );
  });

  it('is the last result of a device that is offline, before and after the directory says so', () => {
    const mini: PageDevice = { name: 'Mac mini', online: false, lastDisconnectedAt: ago(2 * 24 * 60) };
    for (const rest of [{}, { stale: true, ...fails('dispatcher_offline') }]) {
      expect(card([entry({}, rest)], { device: mini })).toMatchObject({
        chip: { words: '已登录' },
        old: true,
        notice: null,
        blocked: 'Mac mini 离线，连上以后才能刷新',
      });
    }
    expect(card([entry(null, fails('dispatcher_offline'))], { device: mini })).toMatchObject({
      chip: { tone: 'gray', words: '还没检查过' },
      when: '还没检查成功过',
      old: false,
    });
    expect(offlineWords(mini, true, now)).toBe('Mac mini 2 天前离线，下面是它最后一次检查的结果。连上以后才能刷新、检查新版本。');
  });

  it('tells a catalog that was not kept from an empty one', () => {
    expect(card([entry({ models: [] }, { stale: true, ...fails('dispatcher_offline') })])).toMatchObject({
      chip: { words: '已登录' },
      empty: '这里没有存下模型目录：Vibench 重启以后还没有检查成功过。',
    });
    expect(card([entry({ models: [] }, { agent: 'codex' })]).empty).toBe('Codex 没有报出任何模型。');
  });

  it('says it is being checked, with what is below meanwhile', () => {
    expect(card([entry()], { checking: true })).toMatchObject({ when: '正在检查 · 下面是 3 分钟前的结果', old: false });
    expect(card([entry({}, { checkedAt: ago(0) })], { checking: true }).when).toBe('正在检查 · 下面是刚才的结果');
    expect(card(undefined, { checking: true })).toMatchObject({ chip: { words: '正在检查' }, when: '正在检查' });
  });

  it('has the API catalog only with a key, in one line while it is the subscription one', () => {
    const keyPreview = 'sk-ant-…7Qa2';
    expect(card([entry(), api([opus, haiku])]).catalogs.map(({ title }) => title)).toEqual(['模型目录']);
    expect(card([entry(), api([haiku, opus])], { keyPreview }).catalogs).toMatchObject([
      { title: 'Claude 订阅', about: 'me@example.com · Max · 2 个模型', same: false },
      { title: 'Claude API', about: 'Key sk-ant-…7Qa2 · 和订阅的模型目录相同', same: true },
    ]);
    expect(card([entry(), api([opusNew])], { keyPreview }).catalogs[1]).toMatchObject({
      about: 'Key sk-ant-…7Qa2 · 1 个模型',
      same: false,
    });
    const broken = entry(null, { provider: 'api', ...fails('claude_api_failed', '401 invalid key') });
    expect(card([entry(), broken], { keyPreview }).catalogs[1]).toMatchObject({
      about: 'Key sk-ant-…7Qa2',
      rows: [],
      fault: '没有检查成功：401 invalid key。',
    });
  });
});

describe('what a refresh found', () => {
  const found = (before: AgentEntry[] | undefined, after: AgentEntry[], keyPreview: string | null = null) =>
    refreshOutcome({ agent: after[0]!.agent, before, after, device: 'Devbox', keyPreview });

  it('names the new models once, and marks them in each catalog', () => {
    expect(
      found([entry(), api([opus])], [entry({ models: [opusNew, opus, haiku] }), api([opus, opusNew])], 'k'),
    ).toEqual({
      kind: 'changed',
      title: '刚刚刷新 · 模型目录有变化',
      text: '新增 Opus 5.6。之后按别名开的会话会用新模型。',
      note: '正在跑的会话不变。别名的指向变了的 Coordinator，Thread 里各记了一行。',
      added: ['main/claude-opus-5-6', 'api/claude-opus-5-6'],
    });
  });

  it('names what left the catalog and whose efforts changed', () => {
    expect(found([entry()], [entry({ models: [{ ...opus, efforts: ['low', 'high', 'max'] }] })])).toEqual({
      kind: 'changed',
      title: '刚刚刷新 · 模型目录有变化',
      text: '不在目录里了：Haiku 4.5。Opus 5.5 的 effort 变了。',
      added: [],
    });
  });

  it('says so when nothing changed, or there was nothing to compare with', () => {
    expect(found([entry()], [entry({ models: [haiku, opus] })])).toMatchObject({
      kind: 'same',
      title: '刚刚刷新 · 模型目录没有变化',
    });
    const first = { kind: 'read', title: '刚刚刷新 · 读到了模型目录', added: [] };
    expect(found(undefined, [entry()])).toEqual(first);
    // Logged out before: every model would be 新增.
    expect(found([entry({ authenticated: false })], [entry()])).toEqual(first);
    expect(found([entry()], [entry({ authenticated: false, models: [] })])).toMatchObject({ kind: 'logged_out' });
    expect(found([entry()], [entry({ installed: false, authenticated: false, models: [] })])).toMatchObject({
      kind: 'missing',
    });
  });

  it('gives the reason of a failure, and leaves the pause to the card', () => {
    const after = [entry({}, { stale: true, ...fails('agent_failed', 'exit 1。') })];
    expect(found([entry()], after)).toEqual({ kind: 'failed', reason: 'exit 1' });
    expect(stillBelow(after, now)).toBe('下面还是 3 分钟前的结果。');
    expect(stillBelow([entry(null)], now)).toBeNull();
    expect(found([entry()], [entry({}, fails('claude_halted'))])).toBeNull();
  });
});

it('compares catalogs whatever their order, down to the default', () => {
  expect(sameModels([opus, haiku], [haiku, opus])).toBe(true);
  expect(sameModels([opus], [opus, haiku])).toBe(false);
  expect(sameModels([opus], [{ ...opus, isDefault: false }])).toBe(false);
  expect(sameModels([opus], [{ ...opus, defaultEffort: 'low' }])).toBe(false);
});

describe('the card of Pi', () => {
  const claudeOpus = model('anthropic/claude-opus-5-6', 'Claude Opus 5.6', { isDefault: true });
  const routed = model('openrouter/anthropic/claude-opus-5.6', 'Anthropic: Claude Opus 5.6');
  const mini = model('openai/gpt-6-mini', 'GPT-6 mini', { efforts: [], defaultEffort: undefined });
  const pi = (change: Partial<NonNullable<AgentEntry['inspection']>> = {}) =>
    entry(
      { version: '0.80.10', account: { label: 'anthropic, openai' }, models: [claudeOpus, mini], ...change },
      { agent: 'pi' },
    );

  it('has a catalog for each provider, which can be folded once there is more than one', () => {
    const view = card([pi({ models: [mini, claudeOpus, routed, model('openai/gpt-6.1-sol', 'GPT-6.1 Sol')] })]);
    expect(view).toMatchObject({ name: 'Pi', chip: { words: '已登录' }, empty: null });
    expect(view.facts[0]).toEqual({ label: '账号', value: 'anthropic, openai' });
    expect(view.catalogs.map(({ key, title, about, foldable }) => [key, title, about, foldable])).toEqual([
      ['main/openai', 'openai', '2 个模型', true],
      ['main/anthropic', 'anthropic', '1 个模型', true],
      ['main/openrouter', 'openrouter', '1 个模型', true],
    ]);
    expect(view.catalogs[1]!.rows).toMatchObject([
      { key: 'main/anthropic/claude-opus-5-6', name: 'Claude Opus 5.6', id: 'anthropic/claude-opus-5-6' },
    ]);
    const one = card([pi({ models: [claudeOpus] })]).catalogs;
    expect(one.map(({ title, foldable }) => [title, foldable])).toEqual([['anthropic', false]]);
  });

  it('says what to do without Pi, and without a provider logged in', () => {
    const none = { authenticated: false, account: null, models: [] };
    expect(
      card([pi({ ...none, installed: false, error: { code: 'agent_not_found', message: 'pi not found' } })]),
    ).toMatchObject({
      chip: { words: '没安装' },
      notice: null,
      empty: '这台设备没有装 Pi。装好以后在终端运行 `pi`，输入 `/login` 登录一家供应商，再点刷新。',
      catalogs: [],
    });
    expect(
      card([pi({ ...none, error: { code: 'agent_not_authenticated', message: 'no provider' } })]),
    ).toMatchObject({
      chip: { words: '没登录' },
      notice: null,
      empty: 'Pi 还没有登录任何供应商。在设备的终端运行 `pi`，输入 `/login` 登录，再点刷新。',
      catalogs: [],
    });
  });

  const outcome = (before: AgentModel[], after: AgentModel[]) =>
    refreshOutcome({
      agent: 'pi',
      before: [pi({ models: before })],
      after: [pi({ models: after })],
      device: 'Devbox',
      keyPreview: null,
    });

  it('names what a refresh found by its ID, since two providers have models of one name', () => {
    expect(outcome([claudeOpus, mini], [claudeOpus, routed])).toMatchObject({
      text: '新增 openrouter/anthropic/claude-opus-5.6。之后按别名开的会话会用新模型。不在目录里了：openai/gpt-6-mini。',
      added: ['main/openrouter/anthropic/claude-opus-5.6'],
    });
  });

  it('names eight of many and counts them all, as a provider brings hundreds', () => {
    const many = Array.from({ length: 300 }, (_, index) => model(`openrouter/m-${index}`, `M ${index}`));
    const found = outcome([claudeOpus], [claudeOpus, ...many]) as { text: string; added: string[] };
    expect(found.text).toBe(
      `新增 ${many
        .slice(0, 8)
        .map(({ id }) => id)
        .join('、')} 等 300 个。之后按别名开的会话会用新模型。`,
    );
    expect(found.added).toHaveLength(300);
  });
});
