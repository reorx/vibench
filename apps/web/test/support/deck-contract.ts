import { deckExample } from '../../../../packages/http/test/fixtures/deck.ts';
import type { ApiClient } from '../../src/lib/api/client.ts';
import type { SaveDeckLayoutInput } from '../../src/lib/api/types.ts';

// Project names stand in for generated IDs. Both entry points, even with the same clock.
export const expectedProjectOrder = ['BA', 'BA', 'BA', 'AB', 'AB', 'BA', 'AB', 'BA'];

export async function projectOrderContract(api: ApiClient, a: string, b: string) {
  const orders: string[] = [];
  const read = async () => {
    const { projects } = await api.getDeckLayout();
    orders.push(projects.map((id) => (id === a ? 'A' : id === b ? 'B' : '?')).join(''));
  };
  await api.saveDeckLayout({ projects: [a, b] });
  const first = (await api.createCoordinator(a)).summary.id;
  const other = (await api.startDeck({ projectId: b, text: 'test', issueIds: [] })).coordinator.summary.id;
  await read();
  const second = (await api.createCoordinator(a)).summary.id;
  await read();
  await api.endCoordinator(first);
  await read();
  await api.saveDeckLayout({ projects: [a, b], pinned: [other] });
  await read();
  const pinnedSibling = (await api.createCoordinator(b)).summary.id;
  await api.endCoordinator(pinnedSibling);
  await read();
  await api.endCoordinator(second);
  await read();
  await api.reopenCoordinator(first);
  await read();
  await api.endCoordinator(other);
  await api.createCoordinator(b);
  await read();
  return orders;
}

// Both the real HTTP client and FakeServer must match this normalized result.
export const expectedDeckContract = {
  names: ['12-30', '12-30-1', '修登录', '修登录'],
  startSettings: [true, false, false],
  activity: { empty: '0', first: true },
  renamed: { preview: '新题', full: '新题', metadata: true, content: true },
  conflict: { status: 409, code: 'issue_edit_conflict' },
  thin: true,
  initialTitle: '🚀'.repeat(77) + ' 题',
  originalTitle: true,
  planned: true,
  notify: false,
  original: true,
  metadata: true,
  linked: true,
  userTime: true,
  row: { phase: 'idle', atUserTime: true, unread: false, progress: null },
  layout: { empty: [], pinned: true, projects: true, half: true, duplicate: 400, nothing: 400 },
  closed: 'done',
  description: deckExample().edit.description,
  recent: true,
  comment: [{ text: '  原样\n', author: { type: 'user' } }],
  history: ['created', 'edited', 'coordinator_started', 'state_changed'],
  open: 0,
  done: 1,
  waiting: true,
  filtering: true,
  edits: {
    legacy: {
      replaced: true,
      sameHistory: true,
      activities: [
        {
          kind: 'edited',
          data: { changes: [{ field: 'attachments', before: ['a.txt', 'b.txt'], after: ['a.txt', 'b.txt'] }] },
        },
      ],
    },
    unchanged: true,
    sameSelection: true,
    sameHistory: true,
    advanced: true,
    replaced: true,
    activities: [
      {
        kind: 'edited',
        data: { changes: [{ field: 'attachments', before: ['a.txt', 'b.txt'], after: ['a.txt', 'b.txt'] }] },
      },
    ],
  },
};

async function layoutContract(api: ApiClient, projectId: string, coordinatorId: string) {
  const before = await api.getDeckLayout();
  const pinned = await api.saveDeckLayout({ pinned: [coordinatorId] });
  const projects = pinned.projects.toReversed();
  const both = await api.saveDeckLayout({ projects });
  const refused = (input: object) =>
    api.saveDeckLayout(input as SaveDeckLayoutInput).then(
      () => null,
      ({ status }) => status,
    );
  return {
    empty: before.pinned,
    pinned: pinned.pinned.join() === coordinatorId,
    projects: before.projects.includes(projectId) && both.projects.join() === projects.join(),
    half: both.pinned.join() === coordinatorId && pinned.projects.join() === before.projects.join(),
    duplicate: await refused({ pinned: ['a', 'a'] }),
    nothing: await refused({}),
  };
}

async function filteringContract(api: ApiClient, projectId: string) {
  const create = (title: string) => api.createDeckIssue({ projectId, title, description: '' });
  const first = await create('Test%');
  await create('TEST_');
  const query = { projectId, group: 'open' as const, q: ' test ', limit: 1 };
  const { nextCursor, counts, rows } = await api.listDeckIssues(query);
  if (!nextCursor || counts.open !== 2) return false;
  const next = await api.listDeckIssues({ ...query, cursor: nextCursor });
  if (next.nextCursor || next.rows.length !== 1 || next.rows[0]!.id === rows[0]!.id) return false;
  for (const q of ['%', '_', '#' + first.number, String(first.number)]) {
    const result = await api.listDeckIssues({ ...query, q });
    if (result.counts.open !== 1 || result.rows[0]?.title !== (q === '_' ? 'TEST_' : 'Test%')) return false;
  }
  return api.listDeckIssues({ ...query, cursor: nextCursor, q: '%' }).then(
    () => false,
    ({ status, code }) => status === 400 && code === 'invalid_request',
  );
}

// IDs, times, revision counters, cursor encodings and the moment the Router consumes the message vary.
export async function deckContract(api: ApiClient, projectId: string) {
  const sample = deckExample(projectId);
  // The normalized line has a separator at code point 80. The Thread keeps the original title.
  const title = '🚀'.repeat(77) + '\r\n\u0085\u2028\u2029题\u2028尾';
  const total = async () => (await api.getDeckProjects()).rows.find((p) => p.id === projectId)!.watermark.activityTotal;
  const empty = await total();
  const saved = await api.createDeckIssue({ ...sample.create, title });
  const activity = { empty, first: (await total()) === (BigInt(Date.parse(saved.updatedAt)) + 1n).toString() };
  const id = saved.id;
  const edited = await api.updateDeckIssue(id, { ...sample.edit, expectedUpdatedAt: saved.updatedAt });
  const conflict = await api.setDeckPlanned(id, { ...sample.planned, expectedUpdatedAt: saved.updatedAt }).then(
    () => null,
    ({ status, code }) => ({ status, code }),
  );
  const planned = await api.setDeckPlanned(id, { ...sample.planned, expectedUpdatedAt: edited.updatedAt });
  const scope = { projectId };
  const started = await api.startDeck({ ...sample.start, issueIds: [id], provider: 'subscription' });
  const cid = started.coordinator.summary.id;
  const first = (await api.getCoordinatorEntry(cid, started.firstSeq)).entry;
  const preview = (await api.getCoordinatorThread(cid, { after: 0, limit: 1 })).entries[0]!;
  const linked = await api.listDeckIssues({ ...scope, group: 'open' });
  const closed = await api.setDeckState(id, { ...sample.close, expectedUpdatedAt: planned.updatedAt });
  await api.addIssueComment(id, { text: '  原样\n' });
  const detail = await api.getDeckIssue(id, { limit: 1 });
  const history = await api.getDeckIssue(id, { before: detail.nextBefore! });
  const recent = await api.listDeckIssues({ ...scope, group: 'recent' });
  const project = (await api.getDeckProjects()).rows.find((p) => p.id === projectId)!;
  const coordinator = (await api.listDeckCoordinators(scope)).rows.find((c) => c.id === cid)!;
  const stats = await api.getDeckStats(scope);
  const waiting =
    project.waitingCount === (await api.getDeckAttention(scope)).rows.length &&
    project.issueWaitingCount === (await api.getDeckIssueEvents(scope)).rows.length;
  const edits = await deckEditContract(api, projectId, id);
  const current = (await api.getCoordinatorEntry(cid, started.firstSeq)).entry;
  const page = (await api.getCoordinatorThread(cid, { after: 0, limit: 1 })).entries[0]!;
  const metadata = { ...first.deckStart, issues: [{ ...first.deckStart!.issues[0]!, title: '新题' }] };
  const names = [];
  for (const title of [' 12-30 ', '12-30', '修登录', '修登录']) {
    const result = await api.startDeck({ projectId, text: 'go', issueIds: [id], title });
    names.push(result.coordinator.summary.title);
    await api.endCoordinator(result.coordinator.summary.id);
  }
  return {
    names,
    startSettings: [
      (await api.getStartSettings()).dateName,
      (await api.saveStartSettings({ dateName: false })).dateName,
      (await api.getStartSettings()).dateName,
    ],
    activity,
    renamed: {
      preview: page.deckStart?.issues[0]?.title,
      full: current.deckStart?.issues[0]?.title,
      metadata: [page, current].every((e) => JSON.stringify(e.deckStart) === JSON.stringify(metadata)),
      content:
        current.kind === 'user.message' && first.kind === 'user.message' && current.content.text === first.content.text,
    },
    conflict,
    thin: !('run' in saved),
    initialTitle: started.coordinator.summary.title,
    originalTitle: first.deckStart?.issues[0]?.title === title,
    planned: planned.planned,
    notify: started.coordinator.meta.features.notify_router,
    original:
      first.kind === 'user.message' && first.content.text.slice(first.deckStart!.userTextStart) === sample.start.text,
    metadata:
      first.deckStart?.issues[0]?.id === id && JSON.stringify(first.deckStart) === JSON.stringify(preview.deckStart),
    userTime: [
      started.coordinator.summary,
      coordinator,
      (await api.listCoordinators()).coordinators.find((c) => c.id === cid)!,
    ].every((row) => row.lastUserAt === first.at),
    row: {
      phase: coordinator.phase?.kind,
      atUserTime: coordinator.phase?.since === coordinator.lastUserAt,
      unread: coordinator.unread,
      progress: coordinator.progress,
    },
    layout: await layoutContract(api, projectId, cid),
    linked: linked.rows[0]?.openCoordinators[0]?.id === cid && coordinator.issues[0]?.id === id,
    closed: closed.state,
    description: detail.issue.description,
    recent: recent.rows.some((r) => r.id === id),
    comment: detail.activities.map((a) => a.data),
    history: history.activities.map((a) => a.kind),
    open: project.openIssueCount,
    done: stats.totals.doneThisWeekCount,
    waiting,
    filtering: await filteringContract(api, projectId),
    edits,
  };
}

// Run after the aggregate reads above. Compare generated versions only within one server.
async function deckEditContract(api: ApiClient, projectId: string, dependency: string) {
  const upload = async (name: string, bytes: string) =>
    (await api.uploadAttachment(new Blob([bytes]), { name, width: null, height: null })).id;
  const other = await api.createDeckIssue({ projectId, title: '另一项依赖', description: '' });
  const { id, updatedAt } = await api.createDeckIssue({
    projectId,
    title: '替换附件',
    description: '  原文\n',
    attachments: [await upload('a.txt', 'keep'), await upload('b.txt', 'old')],
  });
  await api.updateDeckIssue(id, { expectedUpdatedAt: updatedAt, dependsOn: [dependency, other.id] });
  const before = await api.getIssue(id);
  const history = async () => (await api.getDeckIssue(id)).activities;
  const original = await history();
  const [a, b] = before.attachments;
  const repeated = await api.updateDeckIssue(id, {
    expectedUpdatedAt: before.updatedAt,
    title: before.title,
    description: before.description,
    dependsOn: before.dependsOn.toReversed(),
    attachments: [a!.id, b!.id],
  });
  const same = await api.getIssue(id);
  const repeatedHistory = await history();
  const replaced = await api.updateDeckIssue(id, {
    expectedUpdatedAt: same.updatedAt,
    attachments: [a!.id, await upload('b.txt', 'new')],
  });
  const after = await api.getIssue(id);
  const deckHistory = await history();
  await api.updateDeckIssue(dependency, {
    expectedUpdatedAt: (await api.getDeckIssue(dependency)).issue.updatedAt,
    title: '新题',
  });
  const legacy = await api.updateIssue(id, {
    expectedRevision: after.revision,
    attachments: [a!.id, await upload('b.txt', 'legacy')],
  });
  const legacyHistory = await history();
  await api.updateIssue(id, {
    expectedRevision: legacy.revision,
    attachments: legacy.attachments.map((f) => f.id),
  });
  return {
    legacy: {
      replaced:
        legacy.revision !== after.revision &&
        legacy.attachments.length === 2 &&
        legacy.attachments[0]?.id === a!.id &&
        legacy.attachments[1]?.id !== after.attachments[1]?.id &&
        legacy.attachments[1]?.fileId !== after.attachments[1]?.fileId,
      activities: legacyHistory.slice(deckHistory.length).map(({ kind, data }) => ({ kind, data })),
      sameHistory: JSON.stringify(await history()) === JSON.stringify(legacyHistory),
    },
    unchanged:
      repeated.updatedAt === before.updatedAt &&
      same.updatedAt === before.updatedAt &&
      same.revision === before.revision,
    sameSelection:
      JSON.stringify(same.dependsOn) === JSON.stringify(before.dependsOn) &&
      same.attachments.map((f) => f.id).join() === before.attachments.map((f) => f.id).join(),
    sameHistory: JSON.stringify(repeatedHistory) === JSON.stringify(original),
    advanced:
      replaced.updatedAt > same.updatedAt && after.updatedAt === replaced.updatedAt && after.revision !== same.revision,
    replaced:
      after.attachments.length === 2 && after.attachments[0]?.id === a!.id && after.attachments[1]?.id !== b!.id,
    activities: deckHistory.slice(repeatedHistory.length).map(({ kind, data }) => ({ kind, data })),
  };
}
