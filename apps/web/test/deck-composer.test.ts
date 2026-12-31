import { expect, it, vi } from 'vitest';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { ApiError, OutcomeUnknownError } from '../src/lib/api/client.ts';
import { DeckDrafts } from '../src/lib/deck-draft.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { PROJECT_ID, world } from '../src/storybook/fixtures.ts';
import {
  apiProblem,
  chooseProject,
  composerKey,
  composerProject,
  composerRequest,
  composerUploads,
  handOver,
  inProgress,
  openIn,
  restoreComposer,
  shownName,
  toggleDateName,
  startDraft,
  submitComposer,
  tagIssue,
  type StartDraft,
} from '../src/lib/deck-composer.ts';

const a = deckExample('p', 'i');
const b = deckExample('q', 'j');
const issue = a.issues.rows[0]!;
const projects = [...a.projects.rows, ...b.projects.rows];
const target = { projects, scope: null, settings: { dateName: false } };
const upload = { id: 'upl_1', name: '图.png', mime: 'image/png', size: 45, width: 2, height: 3 };
const tile = { ...upload, key: 'tmp', status: 'done' as const, upload, uploadedAt: 10 };
const words = { ...startDraft('p'), text: '  一句 #12 🐈 \n\n 下一句\n ' };
const sonnet = a.start.routerModel!;

it('按浏览器日期补零、跨天，自己改的、已清空的保留，记事不用名称', () => {
  const now = new Date(2026, 0, 5, 23, 59).getTime();
  const on = { dateName: true };
  const off = { dateName: false };
  expect(shownName(words, on, now)).toBe('01-05');
  expect(shownName(words, on, now + 60_000)).toBe('01-06');
  expect(shownName(words, off, now)).toBe('');
  const held = toggleDateName(words, false, now);
  expect(shownName(held, off, now)).toBe('01-05');
  expect(shownName(toggleDateName({ ...words, name: '' }, true, now), on, now)).toBe('01-05');
  const custom = { ...words, name: '修登录' };
  expect(shownName(toggleDateName(custom, true, now), on, now)).toBe('修登录');
  for (const name of ['', '01-05']) {
    expect(openIn({ ...words, name }, 'p').name).toBe(name);
    expect(openIn({ ...startDraft('p'), name }, 'p').name).toBeUndefined();
  }
  expect(openIn({ ...startDraft('p'), name: '修登录' }, 'p').name).toBe('修登录');
  const settings = { ...target, settings: on, now };
  expect(composerRequest(tagIssue(words, issue), 'start', settings)).toMatchObject({ input: { title: '01-05' } });
  expect(composerRequest(custom, 'start', settings)).toMatchObject({ input: { title: '修登录' } });
  expect(composerRequest(custom, 'note', settings)).toEqual(composerRequest(words, 'note', target));
  for (const name of ['', '  ']) {
    const result = composerRequest({ ...words, name }, 'start', settings);
    expect(result.kind).toBe('start');
    expect(result).not.toHaveProperty('input.title');
  }
  for (const name of ['🚀'.repeat(81), 'a\u2028b'])
    expect(composerRequest({ ...words, name }, 'start', settings)).toMatchObject({ kind: 'error', reason: /名字/ });
});

it('全部页的第一个标签定目标，按 ID 去重保序，不跨项目，不丢标签记事', () => {
  const first = tagIssue(startDraft(null), issue);
  expect(first.projectId).toBe('p');
  const pair = tagIssue(tagIssue(first, { ...issue, id: 'k', number: 2 }), issue);
  expect(composerRequest(pair, 'start', target)).toEqual({
    kind: 'start',
    input: { projectId: 'p', text: '', issueIds: ['i', 'k'] },
  });
  expect(composerRequest({ ...pair, text: '记录' }, 'note', target)).toMatchObject({ kind: 'error', reason: /标签/ });
  for (const next of [tagIssue(pair, b.issues.rows[0]!), chooseProject(pair, 'q')]) {
    expect(next.tags).toEqual(pair.tags);
    expect(next.projectId).toBe('p');
    expect(next.error).toMatch(/移除/);
  }
  expect(chooseProject({ ...pair, tags: [] }, 'q').projectId).toBe('q');
  expect(composerRequest(pair, 'start', { projects, scope: 'q' }).kind).toBe('error');
  expect(composerRequest({ ...pair, projectId: 'q' }, 'start', target).kind).toBe('error');
});

it('显示所有正在做的名字，仍能只带标签开工', () => {
  const ref = issue.openCoordinators[0]!;
  const draft = tagIssue(startDraft('p'), issue);
  const current = a.detail.issue;
  const coordinators = [
    { ...ref, title: '甲' },
    { ...ref, id: 'c2', title: '乙' },
  ];
  expect(inProgress({ ...current, coordinators })).toContain('#12 正在「甲」「乙」里做');
  expect(inProgress({ ...current, coordinators: [{ ...ref, title: null }] })).toBe(
    '#12 正在「新的 Coordinator」里做。照样能再开一个。',
  );
  expect(inProgress({ ...current, state: 'dropped', coordinators })).toBeUndefined();
  expect(inProgress({ ...current, coordinators: [{ ...ref, state: 'ended' }] })).toBeUndefined();
  expect(inProgress({ ...current, coordinators: [] })).toBeUndefined();
  expect(composerRequest(draft, 'start', target).kind).toBe('start');
});

it('另一窗口关闭仍有关联的标签，只撤下它的在做提示，重开后恢复，标签仍可开工', async () => {
  vi.useFakeTimers();
  const answer = async <T>(request: Promise<T>) => {
    await vi.runAllTimersAsync();
    return request;
  };
  try {
    const { api } = new FakeServer(world());
    const create = (title: string) => answer(api.createDeckIssue({ projectId: PROJECT_ID, title, description: '' }));
    const first = await create('甲');
    const second = await create('乙');
    const ids = [first.id, second.id];
    await answer(api.startDeck({ projectId: PROJECT_ID, issueIds: ids, text: '做两件事' }));
    const { rows } = await answer(api.listDeckIssues({ projectId: PROJECT_ID, group: 'open' }));
    const draft = ids.reduce(
      (draft, id) => tagIssue(draft, rows.find((row) => row.id === id)!),
      startDraft(PROJECT_ID),
    );
    const hints = async () => {
      const { rows } = await answer(api.listDeckCoordinators({ projectId: PROJECT_ID }));
      expect(rows[0]?.issues.map((i) => i.id)).toEqual(ids);
      const details = await answer(Promise.all(draft.tags.map((tag) => api.getDeckIssue(tag.id))));
      return details.map(({ issue }) => inProgress(issue));
    };
    const original = await hints();
    expect(original).toEqual([
      expect.stringContaining('#' + first.number + ' 正在'),
      expect.stringContaining('#' + second.number + ' 正在'),
    ]);
    const closed = await answer(api.setDeckState(first.id, { state: 'done', expectedUpdatedAt: first.updatedAt }));
    expect(await hints()).toEqual([undefined, original[1]]);
    const projects = (await answer(api.getDeckProjects())).rows;
    expect(composerRequest(draft, 'start', { projects, scope: PROJECT_ID })).toMatchObject({
      kind: 'start',
      input: { issueIds: ids },
    });
    await answer(api.setDeckState(first.id, { state: 'open', expectedUpdatedAt: closed.updatedAt }));
    expect(await hints()).toEqual(original);
  } finally {
    vi.useRealTimers();
  }
});

it('无目标、目录未到和目标已消失均不发，空白不算正文，记事只检查首行', () => {
  for (const action of ['note', 'start'] as const) {
    expect(composerRequest({ ...words, projectId: null }, action, target).kind).toBe('error');
    expect(composerRequest(words, action, { ...target, projects: undefined }).kind).toBe('error');
    expect(composerRequest(words, action, { ...target, projects: [] }).kind).toBe('error');
    expect(composerRequest({ ...words, text: ' \n' }, action, target).kind).toBe('error');
  }
  expect(composerRequest({ ...words, text: '\t\n内容' }, 'note', target)).toMatchObject({ reason: /第一行/ });
  expect(composerRequest({ ...words, text: '标题' }, 'note', target)).toEqual({
    kind: 'note',
    input: { projectId: 'p', title: '标题', description: '' },
  });
});

it('项目页按同范围的确认结果开工和记事，目录失败、旧空目录和缺行不阻断，设备跟着确认结果', async () => {
  const confirmedProject = { ...a.projects.rows[0]!, deviceId: 'current-device' };
  for (const rows of [undefined, [], b.projects.rows, projects]) {
    const page = { scope: 'p', projects: rows, confirmedProject, settings: target.settings };
    const deck = setup();
    await submitComposer(deck.slot, 'start', page, deck);
    expect(deck.start).toHaveBeenCalledWith({ projectId: 'p', text: words.text, issueIds: [] });
    deck.slot.set(words);
    await submitComposer(deck.slot, 'note', page, deck);
    expect(deck.create).toHaveBeenCalledWith({ projectId: 'p', title: '  一句 #12 🐈 ', description: '\n 下一句\n ' });
    expect(composerProject('p', page)).toBe(confirmedProject);
  }
});

it('确认只对当前项目生效，不能替全部页选目标、放行跨项目标签或发送另一范围的草稿', async () => {
  const confirmedProject = a.projects.rows[0]!;
  for (const page of [
    { scope: 'p', projects, confirmedProject: b.projects.rows[0] },
    { scope: 'p', projects: undefined },
    { scope: 'q', projects, confirmedProject },
    { scope: null, projects: undefined, confirmedProject },
    { scope: null, projects: b.projects.rows, confirmedProject },
  ]) {
    const deck = setup();
    await submitComposer(deck.slot, 'note', page, deck);
    await submitComposer(deck.slot, 'start', page, deck);
    expect(deck.create).not.toHaveBeenCalled();
    expect(deck.start).not.toHaveBeenCalled();
    expect(deck.slot.get()?.text).toBe(words.text);
    expect(composerProject('p', page)).toBeUndefined();
  }
  const foreign = tagIssue(words, b.issues.rows[0]!);
  expect(
    composerRequest({ ...foreign, projectId: 'p' }, 'start', { scope: 'p', projects: undefined, confirmedProject }),
  ).toMatchObject({ kind: 'error', reason: /移除/ });
  expect(composerProject(null, { ...target, confirmedProject })).toBeUndefined();
});

it('开工只交原文，记事只拆第一处换行，保留首尾空白、手写编号和任意 Unicode', () => {
  let seed = 20261213;
  const characters = ['\n', '#12', ' ', '📎', '\t', '中', '\u0301', '$&', '\u200b'];
  for (let n = 0; n < 96; n++) {
    const suffix = Array.from({ length: n }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return characters[seed % characters.length];
    }).join('');
    const text = '  标题  \n' + suffix;
    expect(composerRequest({ ...words, text }, 'start', target)).toEqual({
      kind: 'start',
      input: { projectId: 'p', text, issueIds: [] },
    });
    expect(composerRequest({ ...words, text }, 'note', target)).toEqual({
      kind: 'note',
      input: { projectId: 'p', title: '  标题  ', description: suffix },
    });
  }
});

it('仅附件可开工，记事也绑定上传，过期、失败、未传完都不能绕过', () => {
  const attached = { ...words, attachments: [tile] };
  const now = { ...target, now: 11 };
  expect(composerRequest({ ...attached, text: '' }, 'start', now)).toEqual({
    kind: 'start',
    input: { projectId: 'p', text: '', issueIds: [], attachments: ['upl_1'] },
  });
  expect(composerRequest(attached, 'note', now)).toMatchObject({ input: { attachments: ['upl_1'] } });
  for (const action of ['note', 'start'] as const) {
    expect(composerRequest(attached, action, { ...target, now: 86400012 })).toMatchObject({ reason: /重新/ });
    for (const status of ['uploading', 'failed'] as const)
      expect(composerRequest({ ...words, attachments: [{ ...tile, status }] }, action, now).kind).toBe('error');
  }
});

it('只传明确选的键，选同默认也要传，恢复跟随后才删，API 不污染 Worker', () => {
  const api = { ...words, provider: 'api' as const, routerMode: 'in-project' as const, notify: false };
  const router = { ...sonnet, effort: 'high' };
  expect(composerRequest({ ...api, routerModel: router }, 'start', target)).toEqual({
    kind: 'start',
    input: {
      text: words.text,
      projectId: 'p',
      issueIds: [],
      routerModel: router,
      provider: 'api',
      routerMode: 'in-project',
      features: { notify_router: false },
    },
  });
  expect(
    composerRequest(
      restoreComposer(handOver({ ...words, routerMode: 'isolated', notify: true, messages: false }))!,
      'start',
      target,
    ),
  ).toStrictEqual({
    kind: 'start',
    input: {
      projectId: 'p',
      issueIds: [],
      text: words.text,
      routerMode: 'isolated',
      features: { notify_router: true, worker_messages: false },
    },
  });
  expect(composerRequest(api, 'start', { ...target, apiBlock: '检查中' })).toMatchObject({ reason: '检查中' });
  expect(composerRequest(api, 'note', { ...target, apiBlock: '检查中' })).toEqual({
    kind: 'note',
    input: { projectId: 'p', title: '  一句 #12 🐈 ', description: '\n 下一句\n ' },
  });
});

it('随目标重新检查 API 目录和凭据，不把无订阅当 API 不可用', () => {
  const credentials = { configured: true, unreadable: false, keyPreview: null, balanceLowAt: null, updatedAt: null };
  const entry = {
    agent: 'claude' as const,
    provider: 'api' as const,
    checkedAt: null,
    stale: false,
    canRunCoordinator: false,
    capabilities: { planMode: true, questions: true, side: false },
    inspection: { agent: 'claude' as const, installed: true, authenticated: true, models: [] },
  };
  expect(apiProblem(undefined, undefined)).toMatch(/检查/);
  expect(apiProblem({ ...credentials, configured: false }, [entry])).toMatch(/到 Signal Box 的 Agents 页配置/);
  expect(apiProblem({ ...credentials, unreadable: true }, [entry])).toMatch(/读取.*到 Signal Box 的 Agents 页替换/);
  expect(apiProblem(credentials, undefined)).toMatch(/检查/);
  expect(apiProblem(credentials, [{ ...entry, error: { code: 'dispatcher_offline', message: '离线' } }])).toContain(
    '离线',
  );
  expect(apiProblem(credentials, [{ ...entry, provider: 'subscription', inspection: null }, entry])).toBeUndefined();
});

it('回车开工，⌘ 回车记事，换行、组字、重复按键不会提交', () => {
  const enter = { key: 'Enter', keyCode: 13, isComposing: false, shiftKey: false, metaKey: false, repeat: false };
  expect(composerKey(enter)).toBe('start');
  expect(composerKey({ ...enter, metaKey: true })).toBe('note');
  for (const extra of [{ key: 'a' }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { repeat: true }])
    expect(composerKey({ ...enter, ...extra })).toBeUndefined();
});

it('刷新交接保留范围、标签、显式模型和上传时间，未上传的文件需重选，在途转未知', () => {
  const draft: StartDraft = {
    ...tagIssue(words, issue),
    expanded: true,
    routerModel: sonnet,
    notify: false,
    attachments: [
      { ...tile, url: 'blob:here' },
      { ...tile, status: 'uploading', key: 'lost', name: 'lost.txt' },
    ],
  };
  const kept = JSON.parse(JSON.stringify(handOver(draft)));
  expect(JSON.stringify(kept)).not.toContain('blob:');
  const restored = restoreComposer(kept)!;
  expect(restored).toMatchObject({
    text: words.text,
    tags: draft.tags,
    projectId: 'p',
    expanded: true,
    routerModel: sonnet,
    notify: false,
  });
  expect(restored.attachments[0]).toMatchObject({ upload, uploadedAt: 10 });
  expect(restored.attachments[1]).toMatchObject({ status: 'failed', error: /重新/ });
  expect(restoreComposer(handOver({ ...draft, pending: 'start' }))).toMatchObject({ unknown: 'start' });
  expect(restoreComposer({ text: 3 })).toBeUndefined();
});

it('Coordinator 选了 Pi 的模型，刷新交接后还在', () => {
  const pi = { agent: 'pi', model: 'anthropic/claude-opus-5-6', effort: 'high' } as const;
  const kept = JSON.parse(JSON.stringify(handOver({ ...words, routerModel: pi })));
  const restored = restoreComposer(kept)!;
  expect(restored).toMatchObject({ text: words.text, routerModel: pi });
  expect(composerRequest(restored, 'start', target)).toMatchObject({ kind: 'start', input: { routerModel: pi } });
});

it('Provider 现在不给选：交接来的草稿选过 Claude API 的，改回订阅', () => {
  const restored = restoreComposer(handOver({ ...words, provider: 'api', routerModel: sonnet }))!;
  expect(restored).toMatchObject({ provider: 'subscription', routerModel: sonnet, text: words.text });
  expect(composerRequest(restored, 'start', { ...target, apiBlock: '没有 Key' })).toMatchObject({
    kind: 'start',
    input: expect.not.objectContaining({ provider: expect.anything() }),
  });
});

it('旧草稿保留文字、附件和明确的 Router 选择，忽略 Worker 和 role', () => {
  const old = {
    ...handOver({ ...words, attachments: [tile] }),
    rolesOpen: true,
    models: { default: sonnet, roles: { plan: sonnet } },
    routerMode: 'isolated',
    notify: true,
  };
  const restored = restoreComposer(old)!;
  expect(restored.text).toBe(words.text);
  expect(restored.attachments[0]?.upload).toEqual(upload);
  expect(composerRequest(restored, 'start', { ...target, now: 11 })).toStrictEqual({
    kind: 'start',
    input: { projectId: 'p', text: words.text, issueIds: [], attachments: ['upl_1'] },
  });
  expect(
    restoreComposer({ ...old, models: { ...old.models, router: sonnet }, routerMode: 'in-project', notify: false }),
  ).toMatchObject({ routerModel: sonnet, routerMode: 'in-project', notify: false });
});

function setup() {
  const drafts = new DeckDrafts();
  const slot = drafts.slot<StartDraft>('composer', null);
  slot.set(words);
  const start = vi.fn(async () => a.started);
  const create = vi.fn(async () => a.saved);
  return { drafts, slot, start, create };
}

it('离页的上传只写回原范围最新的草稿，提交释放预览，移除后晚到不建新稿', async () => {
  const deck = setup();
  const { drafts, slot } = deck;
  const old = composerUploads(slot, null);
  const project = drafts.slot<StartDraft>('composer', 'p');
  const release = vi.spyOn(URL, 'revokeObjectURL');
  try {
    old.set(() => [{ ...tile, status: 'uploading', url: 'blob:preview' }]);
    const current = drafts.slot<StartDraft>('composer', null);
    current.set({ ...current.get()!, text: '新文字' });
    const complete = () => old.set((files) => files.map((file) => ({ ...file, status: 'done' })));
    complete();
    expect(current.get()).toMatchObject({ text: '新文字', attachments: [{ status: 'done' }] });
    expect(project.get()).toBeUndefined();
    expect(release).not.toHaveBeenCalled();
    await submitComposer(current, 'note', { ...target, now: 11 }, deck);
    expect(release).toHaveBeenCalledWith('blob:preview');
    complete();
    expect(current.get()).toBeUndefined();
    old.set(() => [{ ...tile, url: 'blob:logout' }]);
    drafts.clear();
    expect(release).toHaveBeenCalledWith('blob:logout');
    complete();
    expect(drafts.slot('composer', null).get()).toBeUndefined();
  } finally {
    release.mockRestore();
  }
});

it('一次写一次答复，在途不再发，成功清提交版，旧回包不抢新输入或新身份', async () => {
  const deck = setup();
  const { slot, start } = deck;
  const held = Promise.withResolvers<typeof a.started>();
  start.mockReturnValueOnce(held.promise);
  const pending = submitComposer(slot, 'start', target, deck);
  await submitComposer(slot, 'note', target, deck);
  expect(deck.create).not.toHaveBeenCalled();
  expect(start).toHaveBeenCalledTimes(1);
  const fresh = { ...words, text: '新稿' };
  slot.set(fresh);
  held.resolve(a.started);
  expect(await pending).toBeUndefined();
  expect(slot.get()).toBe(fresh);
  expect(await submitComposer(slot, 'note', target, deck)).toEqual({ kind: 'note', id: 'i' });
  expect(slot.get()).toBeUndefined();
  slot.set(words);
  const late = submitComposer(slot, 'start', target, deck);
  deck.drafts.clear();
  expect(await late).toBeUndefined();
  slot.set(words);
  expect(slot.get()).toBeUndefined();
});

it('离线和预检拒绝显示原因保稿，失联不重投，确认核对前不能重发', async () => {
  const deck = setup();
  const { slot, start } = deck;
  slot.set(tagIssue(words, issue));
  for (const error of [new ApiError(0, 'offline', '未发送'), new ApiError(409, 'claude_halted', 'Claude 暂停')]) {
    start.mockRejectedValueOnce(error);
    await submitComposer(slot, 'start', target, deck);
    expect(slot.get()?.error).toContain(error.message);
    expect(slot.get()?.text).toBe(words.text);
    expect(slot.get()?.tags).toHaveLength(1);
  }
  start.mockRejectedValueOnce(new OutcomeUnknownError());
  await submitComposer(slot, 'start', target, deck);
  expect(slot.get()?.unknown).toBe('start');
  await submitComposer(slot, 'start', target, deck);
  expect(start).toHaveBeenCalledTimes(3);
  slot.set({ ...slot.get()!, unknown: undefined });
  expect(await submitComposer(slot, 'start', target, deck)).toEqual({
    kind: 'start',
    id: a.started.coordinator.summary.id,
  });
  expect(slot.get()).toBeUndefined();
});

it('从 Coordinator 打开输入框：没写内容或没选项目的稿子选当前的项目，写了内容的留着当时选的', () => {
  const empty = startDraft('p');
  for (const draft of [empty, startDraft(null), { ...empty, text: ' \n' }, { ...words, projectId: null }])
    expect(openIn(draft, 'q')).toEqual({ ...draft, projectId: 'q', error: undefined });
  for (const draft of [
    words,
    { ...empty, attachments: [tile] },
    tagIssue(startDraft(null), issue),
    { ...empty, pending: 'start' as const },
    { ...empty, unknown: 'start' as const },
    startDraft('q'),
  ])
    expect(openIn(draft, 'q')).toBe(draft);
});

it('从 Coordinator 打开输入框：没动过就没有稿子，加附件和提交都从当前的项目开始', async () => {
  const slot = new DeckDrafts().slot<StartDraft>('composer', null);
  const items = composerUploads(slot, 'q');
  expect(items.get()).toEqual([]);
  expect(slot.get()).toBeUndefined();
  items.set(() => [tile]);
  expect(slot.get()).toMatchObject({ projectId: 'q', attachments: [tile] });
  slot.set(undefined);
  const deck = { start: vi.fn(), create: vi.fn() };
  await submitComposer(slot, 'start', { ...target, initialProjectId: 'q' }, deck);
  expect(slot.get()).toMatchObject({ projectId: 'q', error: '请写一句话、带上 Issue 或加附件再开工。' });
  expect(deck.start).not.toHaveBeenCalled();
});
