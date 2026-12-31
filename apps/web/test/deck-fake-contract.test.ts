import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { effectivePreference } from '../../../packages/coordinator/src/preference/effective.ts';
import { BUILTIN_PREFERENCE_YAML } from '@vibench/prompts';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import matrix from '../../server/test/fixtures/deck-issue-matrix.json';
import { queueUp } from '../src/storybook/fake-server/queue.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { issue, project, PROJECT_ID, world } from '../src/storybook/fixtures.ts';
import { ALIAS_FILE, modelsWorld } from '../src/storybook/scenes/models.ts';
import { ServerSync } from '../src/lib/sync.ts';
import { queryKeys } from '../src/lib/query-keys.ts';
import type { Issue } from '../src/lib/api/types.ts';
import {
  deckContract,
  expectedDeckContract,
  expectedProjectOrder,
  projectOrderContract,
} from './support/deck-contract.ts';

const otherAgents = { codex: { 'gpt-6.1-sol': ['medium'] }, agy: { 'gemini-4-neon': ['low', 'high'] } };
const sample = deckExample(PROJECT_ID);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(sample.saved.updatedAt));
});
afterEach(() => {
  vi.useRealTimers();
});

async function answer<T>(request: Promise<T>) {
  const result = request.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await vi.runAllTimersAsync();
  const done = await result;
  if ('error' in done) throw done.error;
  return done.value;
}

it('两种创建入口保留显式覆盖，重新读取时返回丢弃项并追加事件', async () => {
  const { api } = new FakeServer(world());
  const options = {
    routerMode: 'isolated',
    routerModel: sample.start.routerModel,
    features: { notify_router: false, worker_messages: false },
  } as const;
  const created = await answer(api.createCoordinator(PROJECT_ID, undefined, options));
  const started = await answer(api.startDeck({ projectId: PROJECT_ID, issueIds: [], text: 'hello', ...options }));
  for (const { summary, meta } of [created, started.coordinator]) {
    const p = meta.preference!;
    const real = effectivePreference(
      p.files.map((f) => ({
        ...f,
        data: f.scope === 'global' ? { roles: [], router: { read_project: true } } : null,
      })),
      {
        builtin: BUILTIN_PREFERENCE_YAML,
        appliedAt: p.appliedAt,
        catalog: { ...otherAgents, claude: { 'claude-sonnet-5-5': [] } },
      },
      { models: ['claude/' + options.routerModel!.model], read_project: false, notify: false, worker_messages: false },
    );
    expect(p).toStrictEqual(real);
    expect(meta.preference?.overrides.filter((o) => o.by === 'start')).toHaveLength(4);
    expect(meta.features.notify_router).toBe(false);
    expect(meta.defaults.router).toMatchObject(options.routerModel!);
    const response = await answer(api.reloadCoordinatorPreference(summary.id));
    const entries = (await answer(api.getCoordinatorThread(summary.id))).entries;
    expect(entries.at(-1)?.content).toEqual({
      event: 'preference_changed',
      preference: response.meta.preference,
      dropped: [],
    });
    expect(response.dropped).toEqual([]);
    expect(response.meta.preference?.overrides).toEqual(meta.preference?.overrides);
  }
});

it('开工前的预览和不带选择的开工一致，模型没有时仍给出配置，设备离线时报错', async () => {
  const fake = new FakeServer(world());
  const read = () => answer(fake.api.getDeckPreference(PROJECT_ID));
  const shown = await read();
  const { coordinator } = await answer(fake.api.startDeck({ projectId: PROJECT_ID, issueIds: [], text: 'hello' }));
  expect({ ...coordinator.meta.preference, appliedAt: '' }).toStrictEqual({ ...shown, appliedAt: '' });
  const claude = fake.world.agents.find((entry) => entry.agent === 'claude')!;
  const real = (catalog: Parameters<typeof effectivePreference>[1]['catalog']) =>
    effectivePreference(
      shown.files.map((f) => ({
        ...f,
        data: f.scope === 'global' ? { roles: [], router: { read_project: true } } : null,
      })),
      { builtin: BUILTIN_PREFERENCE_YAML, appliedAt: shown.appliedAt, catalog },
    );
  expect(shown).toStrictEqual(real({ ...otherAgents, claude: { 'claude-sonnet-5-5': [] } }));
  claude.inspection!.models = [];
  expect({ ...(await read()), appliedAt: shown.appliedAt }).toStrictEqual(real({ ...otherAgents, claude: {} }));
  claude.inspection = null;
  expect({ ...(await read()), appliedAt: shown.appliedAt }).toStrictEqual(real(otherAgents));
  fake.world.devices[0]!.online = false;
  await expect(read()).rejects.toMatchObject({ status: 503, code: 'dispatcher_offline' });
});

it('项目文件写错时启动用全局文件，重新读取只报告项目文件且保留快照', async () => {
  const { api } = new FakeServer({ ...world(), coordinatorProjectErrorLine: 2 });
  const { summary, meta } = await answer(api.createCoordinator(PROJECT_ID));
  const file = meta.preference!.files[0]!;
  expect(meta.preference).toMatchObject({
    source: 'global',
    files: [{ scope: 'project', state: 'invalid', problems: [expect.stringContaining('第 2 行')] }, { state: 'ok' }],
  });
  const before = await answer(api.getCoordinatorThread(summary.id));
  await expect(answer(api.reloadCoordinatorPreference(summary.id))).rejects.toMatchObject({
    status: 422,
    code: 'coordinator_preference_invalid',
    message: '项目文件 ' + file.path + ' 格式错误（第 2 行）',
  });
  expect((await answer(api.getCoordinator(summary.id))).parts.meta).toEqual(meta);
  expect((await answer(api.getCoordinatorThread(summary.id))).entries).toEqual(before.entries);
});

it('启动时选的模型消失后重新读取，回到文件模型并列出取消的覆盖项', async () => {
  const fake = new FakeServer(world());
  const created = await answer(
    fake.api.createCoordinator(PROJECT_ID, undefined, {
      routerModel: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
    }),
  );
  const inspection = fake.world.agents.find((entry) => entry.agent === 'claude')!.inspection!;
  inspection.models = inspection.models.filter((m) => m.id !== 'claude-opus-5-5');
  const result = await answer(fake.api.reloadCoordinatorPreference(created.summary.id));
  expect(result.dropped).toEqual(['router.models']);
  expect(result.meta.defaults.router.model).toBe('claude-sonnet-5-5');
  expect(result.meta.preference?.overrides).toEqual([]);
});

it('侧栏项目首次出现、拖动、全部结束再打开的顺序和真实接口一致', async () => {
  const server = new FakeServer(world({ projects: [project(), project({ id: 'other' })] }));
  expect(await answer(projectOrderContract(server.api, PROJECT_ID, 'other'))).toEqual(expectedProjectOrder);
});

it('同一条 Deck 操作序列，薄响应、冲突、开工原文和截断、评论分页、两向关系、聚合', async () => {
  const server = new FakeServer(world());
  const push = vi.spyOn(server, 'push');
  expect(await answer(deckContract(server.api, PROJECT_ID))).toEqual(expectedDeckContract);
  expect(push.mock.calls.map(([e]) => e.type)).toEqual(
    expect.arrayContaining(['deck.changed', 'issue.updated', 'issue.activity.updated', 'coordinator.updated']),
  );
});

it('旧空建、续发、两种改名和重新读取各发一条 Deck 通知，拒绝和已读不发，结束与重开带关联', async () => {
  const server = new FakeServer(world());
  const { api } = server;
  const push = vi.spyOn(server, 'push');
  const changes = () => {
    const events = push.mock.calls.map(([e]) => e).filter((e) => e.type === 'deck.changed');
    push.mockClear();
    return events;
  };
  const {
    summary: { id },
  } = await answer(api.createCoordinator(PROJECT_ID));
  const changed = { type: 'deck.changed', projectId: PROJECT_ID, coordinatorId: id };
  expect.soft(changes()).toStrictEqual([changed]);
  const { entry } = await answer(api.sendCoordinatorMessage(id, '第一句'));
  expect.soft(changes()).toStrictEqual([changed]);
  await answer(api.sendCoordinatorMessage(id, '再说一句'));
  expect.soft(changes()).toStrictEqual([changed]);
  await answer(api.renameCoordinator(id, '名称'));
  expect.soft(changes()).toStrictEqual([changed]);
  await answer(api.updateCoordinator(id, { title: '新名称' }));
  expect.soft(changes()).toStrictEqual([changed]);
  await answer(api.reloadCoordinatorPreference(id));
  expect.soft(changes()).toStrictEqual([changed]);
  await answer(api.markCoordinatorRead(id, { seq: entry.seq }));
  await expect(answer(api.renameCoordinator(id, ' '))).rejects.toMatchObject({ status: 400 });
  await expect(answer(api.sendCoordinatorMessage(id, ' '))).rejects.toMatchObject({ status: 400 });
  expect(changes()).toEqual([]);
  await answer(api.endCoordinator(id));
  expect(changes()).toStrictEqual([{ ...changed, issueIds: [] }]);
  await answer(api.reopenCoordinator(id));
  expect(changes()).toStrictEqual([{ ...changed, issueIds: [] }]);
});

it('单标签按 Unicode 码点截取，连续换行只占一个空格，标签快照不变', async () => {
  let seed = 109;
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 16) % n;
  };
  const breaks = ['\n', '\r', '\r\n', '\u0085', '\u2028', '\u2029'];
  for (let i = 0; i < 24; i++) {
    const words = Array.from({ length: 20 + pick(20) }, () => ['🚀', '题目', 'e\u0301', '测试🧭'][pick(4)]!);
    const title = '  ' + words.join(breaks[pick(breaks.length)]! + breaks[pick(breaks.length)]!) + '\t';
    const item = issue({ title });
    const { api } = new FakeServer(world({ issues: [item] }));
    const { coordinator, firstSeq } = await answer(
      api.startDeck({ projectId: PROJECT_ID, issueIds: [item.id], text: '' }),
    );
    expect(coordinator.summary.title).toBe(Array.from(words.join(' ')).slice(0, 80).join('').trimEnd());
    const { entry } = await answer(api.getCoordinatorEntry(coordinator.summary.id, firstSeq));
    expect(entry.deckStart?.issues[0]?.title).toBe(title);
  }
});

it('归一化后空标题仍留给 Router 命名', async () => {
  const item = issue({ title: '\u0085' });
  const { api } = new FakeServer(world({ issues: [item] }));
  const { coordinator } = await answer(api.startDeck({ projectId: PROJECT_ID, issueIds: [item.id], text: '' }));
  expect(coordinator.summary.title).toBeNull();
});

it.each(['accepted', 'cancelled'])('历史缺失的已关 Issue 仅结束执行，%s 留在原页，重开后归属不变', async (kind) => {
  const item = issue({ state: 'dropped', endedAt: sample.saved.updatedAt, run: { status: 'running', session: null } });
  const { api } = new FakeServer(world({ issues: [item] }));
  if (kind === 'accepted') await answer(api.acceptIssue(item.id));
  else await answer(api.cancelIssue(item.id, { comment: '只停执行' }));
  const [end] = await answer(api.listActivities(item.id));
  expect(end).toMatchObject({ kind, sessionId: null });
  await answer(api.reopenIssue(item.id));
  await answer(api.acceptIssue(item.id));
  const { activities } = await answer(api.getDeckIssue(item.id));
  expect(activities.map((a) => a.kind)).toEqual(
    kind === 'accepted' ? ['reopened', 'accepted'] : ['comment', 'reopened', 'accepted'],
  );
  if (kind === 'cancelled') expect(activities[0]?.data).toMatchObject({ action: { kind, activityId: end!.id } });
});

it('Deck 重复提交不推送，同名替换推送一次，旧表单按附件 ID 记动态并保存执行设置', async () => {
  const server = new FakeServer(world());
  const { api } = server;
  const upload = async (bytes: string) =>
    (await answer(api.uploadAttachment(new Blob([bytes]), { name: 'b.txt', width: null, height: null }))).id;
  const { id } = await answer(api.createDeckIssue({ ...sample.create, attachments: [await upload('old')] }));
  const before = await answer(api.getIssue(id));
  const push = vi.spyOn(server, 'push');
  await answer(
    api.updateDeckIssue(id, { expectedUpdatedAt: before.updatedAt, attachments: [before.attachments[0]!.id] }),
  );
  expect(push).not.toHaveBeenCalled();
  await answer(api.updateDeckIssue(id, { expectedUpdatedAt: before.updatedAt, attachments: [await upload('new')] }));
  expect(push.mock.calls.map(([e]) => e.type).sort()).toEqual([
    'deck.changed',
    'issue.activity.updated',
    'issue.updated',
  ]);
  const changed = await answer(api.getIssue(id));
  push.mockClear();
  const legacy = await answer(
    api.updateIssue(id, { expectedRevision: changed.revision, attachments: [await upload('legacy')] }),
  );
  expect(legacy.attachments[0]!.id).not.toBe(changed.attachments[0]!.id);
  expect(legacy.revision).not.toBe(changed.revision);
  expect(push.mock.calls.map(([e]) => e.type).sort()).toEqual(['issue.activity.updated', 'issue.updated']);
  push.mockClear();
  const resaved = await answer(
    api.updateIssue(id, { expectedRevision: legacy.revision, attachments: [legacy.attachments[0]!.id] }),
  );
  expect(push.mock.calls.map(([e]) => e.type)).toEqual(['issue.updated']);
  const configured = await answer(
    api.updateIssue(id, { expectedRevision: resaved.revision, autoReview: !legacy.run.autoReview }),
  );
  expect(configured.run.autoReview).toBe(!legacy.run.autoReview);
});

it('拒绝无效目标、重复标签和坏附件，开工默认打开通知，结束和重开只写历史', async () => {
  const { api } = new FakeServer(world());
  await expect(answer(api.getDeckStats({ projectId: 'gone' }))).rejects.toMatchObject({ status: 404 });
  const { id } = await answer(api.createDeckIssue(sample.create));
  const start = { projectId: PROJECT_ID, issueIds: [id], text: '' };
  for (const issueIds of [[id, id], ['gone'], []])
    await expect(answer(api.startDeck({ ...start, issueIds }))).rejects.toMatchObject({ status: 400 });
  await expect(answer(api.startDeck({ ...start, attachments: ['missing'] }))).rejects.toMatchObject({
    code: 'attachments_invalid',
  });
  expect((await answer(api.listDeckCoordinators())).rows).toEqual([]);
  const { coordinator } = await answer(api.startDeck(start));
  expect(coordinator.meta.features.notify_router).toBe(false);
  await answer(api.endCoordinator(coordinator.summary.id));
  expect((await answer(api.listDeckIssues({ group: 'open' }))).rows[0]?.openCoordinators).toEqual([]);
  await answer(api.reopenCoordinator(coordinator.summary.id));
  const detail = await answer(api.getDeckIssue(id));
  expect(detail.issue.state).toBe('open');
  expect(detail.activities.map((a) => a.kind)).toEqual([
    'created',
    'coordinator_started',
    'coordinator_ended',
    'coordinator_started',
  ]);
  expect(detail.activities.at(-1)?.data).toMatchObject({ reopened: true });
});

it('按组分页，最近关闭在 24h 边界移除，历史仍在，环形依赖被拒绝', async () => {
  const { api } = new FakeServer(world());
  const a = await answer(api.createDeckIssue(sample.create));
  const b = await answer(api.createDeckIssue(sample.create));
  const page = await answer(api.listDeckIssues({ group: 'open', limit: 1 }));
  expect(page.rows.map((r) => r.id)).toEqual([b.id]);
  const next = await answer(api.listDeckIssues({ group: 'open', cursor: page.nextCursor! }));
  expect(next.rows.map((r) => r.id)).toEqual([a.id]);
  await answer(api.updateDeckIssue(a.id, { dependsOn: [b.id], expectedUpdatedAt: a.updatedAt }));
  await expect(
    answer(api.updateDeckIssue(b.id, { dependsOn: [a.id], expectedUpdatedAt: b.updatedAt })),
  ).rejects.toMatchObject({ code: 'dependency_cycle' });
  const closed = await answer(api.setDeckState(b.id, { state: 'dropped', expectedUpdatedAt: b.updatedAt }));
  vi.setSystemTime(Date.parse(closed.endedAt!) + 86400000);
  expect((await answer(api.listDeckIssues({ group: 'recent' }))).counts).toEqual({ open: 1, recent: 0, closed: 1 });
});

it('旧页编辑和接续启动都检查版本，拒绝关后的移列，不泄漏 expectedRevision', async () => {
  const draft = issue({ run: { status: 'draft', session: null }, revision: sample.saved.updatedAt });
  const server = new FakeServer(world({ issues: [draft] }));
  const saved = await answer(server.api.updateIssue(draft.id, sample.update));
  expect(saved.run).not.toHaveProperty('expectedRevision');
  expect(server.receivedIssueWrites[0]?.input).toEqual(sample.update);
  for (const send of [
    () => server.api.updateIssue(draft.id, sample.update),
    () => server.api.startIssue(draft.id, { expectedRevision: sample.update.expectedRevision }),
  ])
    await expect(answer<unknown>(send())).rejects.toMatchObject({ status: 409, code: 'issue_edit_conflict' });
  expect(server.received).toHaveLength(0);
  await answer(server.api.setDeckState(draft.id, { state: 'done', expectedUpdatedAt: saved.updatedAt }));
  const before = structuredClone(server.issue(draft.id));
  await expect(
    answer(server.api.moveIssue(draft.id, server.firstCategory(PROJECT_ID, 'todo').id)),
  ).rejects.toMatchObject({ status: 409, code: 'issue_not_movable' });
  expect(server.issue(draft.id)).toEqual(before);
  expect(before.board.categoryId).toBe(server.firstCategory(PROJECT_ID, 'done').id);
});

it('U2 关闭撤队并拒绝迟到移列，U3 关闭保留执行，重复提交状态不推进版本', async () => {
  const draft = issue({ run: { status: 'draft', session: null } });
  const active = issue({ id: 'active', run: { status: 'running' } });
  const server = new FakeServer(world({ issues: [draft, active] }));
  const queued = queueUp(server, server.issue(draft.id), 'start', 'device', []);
  for (const i of [queued, active]) {
    const closed = await answer(server.api.setDeckState(i.id, { state: 'done', expectedUpdatedAt: i.updatedAt }));
    const unchanged = await answer(
      server.api.setDeckState(i.id, { state: 'done', expectedUpdatedAt: closed.updatedAt }),
    );
    expect(unchanged).toEqual(closed);
    const detail = await answer(server.api.getDeckIssue(i.id));
    expect(detail.activities.find((a) => a.kind === 'state_changed')?.createdAt).toBe(closed.endedAt);
    expect(detail.issue.execution).toMatchObject({ status: i.id === active.id ? 'running' : 'draft', queue: null });
    expect(server.issue(i.id).run.endedAt).toBeNull();
  }
  const before = structuredClone(server.issue(draft.id));
  await expect(
    answer(server.api.moveIssue(draft.id, server.firstCategory(PROJECT_ID, 'todo').id)),
  ).rejects.toMatchObject({ code: 'issue_not_movable' });
  expect(server.issue(draft.id)).toEqual(before);
  expect(before.board.categoryId).toBe(server.firstCategory(PROJECT_ID, 'done').id);
});

it('固定种子，多组同时间的 Issue 按顺序翻到最后一页，外部关闭后独立启动不替用户重开', async () => {
  let seed = 109;
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  }
  const issues = Array.from({ length: 83 }, (_, n) =>
    issue({
      id: 'id' + n,
      planned: next() % 3 === 0,
      createdAt: new Date(Date.now() - (next() % 4)).toISOString(),
      run: { status: 'draft', session: null },
    }),
  );
  const server = new FakeServer(world({ issues }));
  const { api } = server;
  const expected = issues
    .toSorted(
      (a, b) =>
        Number(b.planned) - Number(a.planned) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    )
    .map((i) => i.id);
  const actual: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await answer(api.listDeckIssues({ group: 'open', limit: 1 + (next() % 13), cursor }));
    actual.push(...page.rows.map((r) => r.id));
    expect(page.counts.open).toBe(issues.length);
    expect(actual.length).toBeLessThanOrEqual(expected.length);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(actual).toEqual(expected);
  const first = issues[0]!;
  await answer(api.setDeckState(first.id, { expectedUpdatedAt: first.updatedAt, state: 'done' }));
  const closed = server.issue(first.id);
  const endedAt = closed.endedAt;
  const edited = await answer(api.updateIssue(first.id, { title: '改名', expectedRevision: closed.revision }));
  const started = await answer(api.startIssue(first.id, { expectedRevision: edited.revision }));
  expect(started.issue).toMatchObject({ state: 'done', endedAt, run: { status: 'running', endedAt: null } });
});

it('B1 的 33 行共用矩阵，依赖按 Issue 结论和执行状态显示', async () => {
  const deps = matrix.map((row, i) =>
    issue({
      id: 'dep' + i,
      state: row.state as Issue['state'],
      endedAt: row.state === 'open' ? null : sample.saved.updatedAt,
      run: { status: row.status ?? 'draft', session: null },
    }),
  );
  const main = issue({ dependsOn: deps.map((dep) => dep.id) });
  const { api } = new FakeServer(world({ issues: [main, ...deps] }));
  const first = (await answer(api.getWorkbench())).cards[0]!;
  expect(first.glance.dependencies.map((d) => d.status)).toEqual(matrix.map((row) => row.shown));
});

it.each(['state', 'endedAt'])('S2 仅 %s 变化，重读 Workbench 中另一张卡的依赖', async (field) => {
  const dep = issue({
    id: 'dep',
    state: 'done',
    endedAt: sample.saved.updatedAt,
    run: { status: 'done', session: null },
  });
  const server = new FakeServer(world({ issues: [issue({ dependsOn: ['dep'] }), dep] }));
  const client = new QueryClient();
  const sync = new ServerSync(client, server.api);
  const read = vi.fn(async () => sync.freshWorkbench(await server.api.getWorkbench()));
  const observer = new QueryObserver(client, { queryKey: queryKeys.workbench, queryFn: read });
  const off = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(100);
  const next = server.issue('dep');
  if (field === 'state') next.state = 'dropped';
  else next.endedAt = server.now();
  next.revision = server.now(next.revision);
  sync.applyPush({ type: 'issue.updated', issue: structuredClone(next) });
  await vi.advanceTimersByTimeAsync(1200);
  expect(read).toHaveBeenCalledTimes(2);
  expect(observer.getCurrentResult().data?.cards[0]?.glance.dependencies[0]?.status).toBe(
    field === 'state' ? 'cancelled' : 'done',
  );
  off();
  client.clear();
});

it('设备预览只列全局文件，支持情况与 Agent 列表一致', async () => {
  const fake = new FakeServer(world());
  const device = fake.world.projects.find((p) => p.id === PROJECT_ID)!.deviceId;
  const response = await answer(fake.api.getDeviceCoordinatorPreference(device));
  expect(response.preference.files.map((f) => f.scope)).toEqual(['global']);
  expect(response.agents.map((a) => a.agent)).toEqual(['claude', 'codex', 'agy']);
  expect(response.models?.coordinator.model).toBe('claude-sonnet-5-5');
  expect(response.models?.worker).toEqual(response.models?.coordinator);
});

it('刷新出新的模型后，开着的 Coordinator 的别名跟过去并记一行；结束的等重新打开时再跟', async () => {
  const fake = new FakeServer(modelsWorld({ coordinators: [], coordinatorFile: ALIAS_FILE }));
  const { api } = fake;
  const start = () => answer(api.createCoordinator('p-vibench', undefined, {}));
  const last = async (id: string) => (await answer(api.getCoordinatorThread(id))).entries.at(-1);
  const open = await start();
  const ended = await start();
  await answer(api.endCoordinator(ended.summary.id));
  const before = await last(ended.summary.id);

  // Another agent's check says nothing of Claude's models.
  await answer(api.listAgents('dev_local', undefined, true, 'codex'));
  expect((await last(open.summary.id))?.content).not.toMatchObject({ event: 'models_changed' });
  const entries = await answer(api.listAgents('dev_local', undefined, true, 'claude'));
  expect(entries[0]!.inspection!.models.map(({ id }) => id)).toContain('claude-opus-5-6');

  const change = {
    event: 'models_changed',
    moved: [{ alias: 'sonnet', from: 'claude-sonnet-5-5', to: 'claude-sonnet-5-6' }],
    skipped: [{ text: 'opus:xhigh', problem: 'unsupported_effort', model: 'claude-opus-5-6', usedBy: ['reviewer'] }],
  };
  const meta = (await answer(api.getCoordinator(open.summary.id))).parts.meta!;
  expect(await last(open.summary.id)).toMatchObject({
    expects: 'info',
    content: { ...change, preference: meta.preference },
  });
  expect(meta.defaults).toMatchObject({
    default: { model: 'claude-sonnet-5-6' },
    reviewer: { model: 'claude-sonnet-5-6', effort: 'high' },
  });

  expect(await last(ended.summary.id)).toEqual(before);
  const reopened = await answer(api.reopenCoordinator(ended.summary.id));
  expect((await last(ended.summary.id))?.content).toMatchObject(change);
  expect(reopened.meta.defaults.default).toMatchObject({ model: 'claude-sonnet-5-6' });
  // Again, with nothing new.
  const count = (await answer(api.getCoordinatorThread(open.summary.id))).entries.length;
  await answer(api.listAgents('dev_local', undefined, true, 'claude'));
  expect((await answer(api.getCoordinatorThread(open.summary.id))).entries).toHaveLength(count);
});

it('更新 Agent：立即答复正在更新，结束时版本和模型一起换，别名跟随；失败留下输出；不能更新时拒绝', async () => {
  const failure = { output: 'EACCES', error: { code: 'agent_update_failed', message: 'codex update failed (exit 1)' } };
  const fake = new FakeServer(
    modelsWorld({ coordinators: [], coordinatorFile: ALIAS_FILE, agentUpdateMs: 60_000, failedUpdates: { dev_local: { codex: failure } } }),
  );
  const { api } = fake;
  const open = await answer(api.createCoordinator('p-vibench', undefined, {}));
  const read = async (agent: string) =>
    (await answer(api.listAgentVersions('dev_local'))).find((version) => version.agent === agent)!;
  expect(await read('claude')).toMatchObject({
    current: '2.1.320',
    latest: '2.1.354',
    sessions: 4,
    update: { state: 'idle' },
  });
  // Not installed: no version and no error.
  expect(await read('agy')).toMatchObject({ current: null, latest: null, update: { state: 'idle' } });
  expect((await read('agy')).error).toBeUndefined();

  // Without waiting for the update itself.
  const soon = async <T>(request: Promise<T>) => {
    const settled = Promise.allSettled([request]);
    await vi.advanceTimersByTimeAsync(5_000);
    const [result] = await settled;
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  };
  const started = await soon(api.updateAgent('dev_local', 'claude'));
  expect(started).toMatchObject({ current: '2.1.320', update: { state: 'running' } });
  await expect(soon(api.updateAgent('dev_local', 'claude'))).rejects.toMatchObject({
    status: 409,
    code: 'agent_update_running',
  });
  await soon(api.updateAgent('dev_local', 'codex'));
  await vi.runAllTimersAsync();
  expect(await read('claude')).toMatchObject({ current: '2.1.354', latest: '2.1.354', update: { state: 'idle' } });
  const [claude] = await answer(api.listAgents('dev_local', undefined, false, 'claude'));
  expect(claude!.inspection!.models.map(({ id }) => id)).toContain('claude-opus-5-6');
  expect((await answer(api.getCoordinator(open.summary.id))).parts.meta!.defaults.default).toMatchObject({
    model: 'claude-sonnet-5-6',
  });
  expect(await read('codex')).toMatchObject({ current: '0.171.0', update: { state: 'failed', ...failure } });

  await expect(answer(api.updateAgent('dev_orbit', 'claude'))).rejects.toMatchObject({
    status: 503,
    code: 'dispatcher_offline',
  });
  const [offline] = await answer(api.listAgentVersions('dev_orbit'));
  expect(offline).toMatchObject({ current: '2.1.301', error: { code: 'dispatcher_offline' } });
});

it('更新应用自带的 Codex：Server 照样答复正在更新，设备拒绝后是失败，版本不变', async () => {
  const { api } = new FakeServer(modelsWorld());
  const read = async () =>
    (await answer(api.listAgentVersions('dev_local'))).find((version) => version.agent === 'codex')!;
  const error = { code: 'agent_update_unsupported', message: expect.stringContaining('ChatGPT.app') };
  expect(await read()).toMatchObject({ current: '0.171.0', latest: null, error, update: { state: 'idle' } });
  expect((await answer(api.updateAgent('dev_local', 'codex'))).update.state).toBe('running');
  await vi.runAllTimersAsync();
  expect(await read()).toMatchObject({ current: '0.171.0', error, update: { state: 'failed', output: '', error } });
});
