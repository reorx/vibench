// Shared wire examples for the Server and FakeServer tests. Substitute IDs and timestamps from
// the test database in requests. Each call returns a fresh scenario, with no global mutable state.
import type {
  ActivityDataByKind,
  CoordinatorEntryResponse,
  CoordinatorEntryVNext,
  CoordinatorThreadPageVNext,
  DeckAttentionResponse,
  DeckChangedEvent,
  DeckCoordinatorsResponse,
  DeckCreateIssueInput,
  DeckErrorCode,
  DeckErrorResponse,
  DeckIssueEventsResponse,
  DeckIssueResponse,
  DeckIssuesResponse,
  DeckIssueWriteResponse,
  DeckPlannedInput,
  DeckProjectsResponse,
  DeckStartInput,
  DeckStartResponse,
  DeckStateInput,
  DeckStatsResponse,
  DeckUpdateIssueInput,
  StartIssueInput,
  UpdateIssueInput,
} from '../../src/index.ts';

/** A separate Coordinator with notify_router enabled. The same entry moves into the next batch. */
export function workerMessageExample(inBatch: number | null = null) {
  return {
    seq: 4,
    at: '2026-12-13T04:01:00.000Z',
    kind: 'worker.message',
    from: 'builder',
    to: 'router',
    expects: 'act',
    links: ['builder'],
    content: { text: '  finding {{x}}\n$&  ' },
    session: { who: 'builder', n: 1, id: 'as_builder' },
    turn: 1,
    rejected: false,
    inputSession: null,
    placement: { inBatch, byBatch: null, byAttempt: null, held: null, heldDetail: null },
  } satisfies CoordinatorEntryVNext;
}

export function deckExample(projectId = 'prj_a', id = 'iss_12', coordinatorId = 'crd_a') {
  const asOf = '2026-12-13T04:00:00.000Z';
  const project = {
    id: projectId,
    name: 'Demo',
    path: '/code/demo',
    deviceId: 'dev_a',
    deviceName: 'Mac',
    git: true,
    currentBranch: 'main',
    createdAt: asOf,
    deletedAt: null,
  };
  const label = { projectId, projectName: project.name };
  const ref = { id, number: 12, title: '整理记录' };
  const model = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null } as const;
  const create = { projectId, title: ref.title, description: '' } satisfies DeckCreateIssueInput;
  const saved = {
    id,
    projectId,
    number: 12,
    state: 'open',
    planned: false,
    updatedAt: asOf,
    endedAt: null,
  } satisfies DeckIssueWriteResponse;
  const edit = {
    expectedUpdatedAt: asOf,
    description: '  一行\n',
    attachments: [],
    dependsOn: [],
  } satisfies DeckUpdateIssueInput;
  const planned = { expectedUpdatedAt: asOf, planned: true } satisfies DeckPlannedInput;
  const close = { expectedUpdatedAt: asOf, state: 'done' } satisfies DeckStateInput;
  const update = { expectedRevision: asOf, description: edit.description } satisfies UpdateIssueInput;
  const afterSave = { expectedRevision: '2026-12-13T04:00:00.001Z' } satisfies StartIssueInput;
  const start = {
    projectId,
    issueIds: [id],
    text: '  🚀 #34\n' + '正文'.repeat(12000) + '  ',
    routerModel: model,
    provider: 'api',
    routerMode: 'in-project',
    features: { notify_router: false },
  } satisfies DeckStartInput;
  const change = { type: 'deck.changed', projectId, issueIds: [id], coordinatorId } satisfies DeckChangedEvent;
  const conflict = {
    status: 409,
    body: { error: { code: 'issue_edit_conflict', message: 'Issue 已更新，请重新读取。' } },
  } satisfies { status: number; body: DeckErrorResponse & { error: { code: DeckErrorCode } } };

  const firstSeq = 1;
  const router = { state: 'idle', since: asOf, reason: null } as const;
  const coordinator = {
    id: coordinatorId,
    title: ref.title,
    state: 'open',
    router,
    activeWorkerCount: 0,
    workingWorkerCount: 0,
    attentionCount: 0,
  } as const;
  const started = {
    firstSeq,
    coordinator: {
      rev: 1,
      overviewCard: { previous: null },
      recap: { last: null, earlier: [], previous: null },
      reviews: [],
      lastSeq: firstSeq,
      stableSeq: 0,
      readSeq: null,
      summary: {
        ...coordinator,
        projectId,
        deviceId: project.deviceId,
        readSeq: null,
        settledReply: null,
        createdAt: asOf,
        started: true,
        endedAt: null,
        lastUserAt: asOf,
        lastActivityAt: asOf,
        attention: [],
        autopilot: false,
        noticeMute: null,
        deputySeenSeq: null,
        deputyUnseen: null,
      },
      meta: {
        projectId,
        ownGuidelines: [],
        deviceId: project.deviceId,
        cwd: project.path,
        state: 'open',
        createdAt: asOf,
        endedAt: null,
        title: ref.title,
        titleSetBy: 'user',
        routerMode: start.routerMode,
        preference: null,
        features: { ...start.features, worker_messages: true, quota_alerts: true },
        autopilot: { level: 'off', by: 'schedule', until: '2026-12-01T13:00:00.000Z', part: 'work', next: 'off' },
        defaults: { router: { ...model, provider: start.provider }, default: { ...model, provider: 'subscription' } },
        checks: {
          workHours: ['09:00-13:00', '15:00-23:00'],
          taskAfterMs: 1_200_000,
          flagEveryMs: 10_800_000,
          fileEveryMs: 3_600_000,
          muteTaskMaxMs: 86_400_000,
          muteFlagMaxMs: 604_800_000,
          worktreeAfterMs: 604_800_000,
        },
      },
      status: { goal: null, summary: null, next: null, updatedAt: null },
      router: {
        ...router,
        session: null,
        needsUser: false,
        autoRetries: 0,
        switchRequested: false,
        interrupting: false,
        holdUntil: null,
        sessions: [],
        authSource: null,
        authMismatch: false,
        retrying: null,
        currentBlock: null,
        pending: { count: 1 },
      },
      tasks: [],
      decisions: [],
      flags: [],
      workers: [],
      workerStates: [],
      questions: [],
      artifacts: [],
      reminders: [],
    },
  } satisfies DeckStartResponse;

  const full = {
    rev: 1,
    blocks: [],
    entry: {
      seq: firstSeq,
      at: asOf,
      from: 'user',
      to: 'router',
      expects: 'reply',
      links: [],
      turn: null,
      rejected: false,
      session: null,
      inputSession: null,
      placement: { inBatch: null, byBatch: null, byAttempt: null, held: null, heldDetail: null },
      kind: 'user.message',
      content: { text: 'Work on #12.\n\n' + start.text },
      deckStart: { firstSeq, prefixEnd: 12, userTextStart: 14, issues: [ref] },
    },
  } satisfies CoordinatorEntryResponse;
  const page = {
    rev: 1,
    lastSeq: firstSeq,
    stableSeq: 0,
    hasAfter: false,
    hasBefore: false,
    blocks: [],
    entries: [{ ...full.entry, truncated: true, content: { text: 'Work on #12.\n\n  🚀 #34…' } }],
  } satisfies CoordinatorThreadPageVNext;

  // A later snapshot has a grouped Question (Q1 was cancelled) and a plan awaiting review.
  const global = { asOf, scope: null };
  const totals = {
    openIssueCount: 1,
    openCoordinatorCount: 1,
    waitingCount: 1,
    issueWaitingCount: 1,
    routerStopped: false,
  };
  const projects = {
    ...global,
    totals,
    rows: [
      {
        ...project,
        ...totals,
        lastActivityAt: asOf,
        watermark: {
          activityTotal: '1797134400007',
          issueUpdatedAt: asOf,
          coordinatorCreatedAt: asOf,
          entryAt: asOf,
          entryKey: coordinatorId + ':2',
          commentPosition: 3,
        },
      },
    ],
  } satisfies DeckProjectsResponse;
  const stats = {
    ...global,
    weekStart: '2026-12-06T16:00:00.000Z',
    nextChangeAt: '2026-12-13T16:00:00.000Z',
    totals: { ...totals, plannedCount: 1, doneThisWeekCount: 0 },
    rows: [{ ...label, ...totals }],
  } satisfies DeckStatsResponse;
  const linked = { ...coordinator, routerNeedsUser: false, attentionCount: 1 };
  const issue = { ...saved, ...label, title: ref.title, createdAt: asOf, planned: true };
  const issues = {
    ...global,
    group: 'open',
    counts: { open: 1, recent: 0, closed: 0 },
    nextCursor: null,
    nextChangeAt: null,
    rows: [{ ...issue, openCoordinators: [linked] }],
  } satisfies DeckIssuesResponse;
  const coordinators = {
    ...global,
    nextChangeAt: null,
    rows: [
      {
        ...label,
        ...linked,
        started: true,
        createdAt: asOf,
        lastUserAt: asOf,
        lastActivityAt: asOf,
        endedAt: null,
        issues: [ref],
        quotaAlerts: null,
        autopilot: false,
        noticeMute: { until: null, since: asOf },
        deputyUnseen: null,
        phase: { kind: 'waiting', since: asOf },
        unread: false,
        progress: null,
      },
    ],
  } satisfies DeckCoordinatorsResponse;
  const attention = {
    ...global,
    rows: [
      {
        ...label,
        coordinatorId,
        coordinatorTitle: ref.title,
        noticeMute: { until: null, since: asOf },
        router,
        kind: 'question',
        n: 2,
        firstN: 2,
        lastN: 3,
        count: 2,
        askedEntry: 2,
        question: '先做哪一项？',
        impact: '决定顺序',
        forWorker: null,
        since: asOf,
      },
    ],
  } satisfies DeckAttentionResponse;
  const events = {
    ...global,
    rows: [{ ...label, ...ref, reason: 'plan', since: asOf }],
  } satisfies DeckIssueEventsResponse;
  const activity = {
    issueId: id,
    sessionId: null,
    sessionItemId: null,
    attention: null,
    createdAt: asOf,
    updatedAt: asOf,
  };
  const source = { coordinatorId, title: ref.title };
  const changes = {
    coordinator_started: { ...source, reopened: false },
    coordinator_ended: source,
    state_changed: {
      from: 'open',
      to: 'dropped',
      by: { ...source, type: 'coordinator', worker: 'Reader', sessionId: 'ses_a' },
    },
  } satisfies Pick<ActivityDataByKind, 'coordinator_started' | 'coordinator_ended' | 'state_changed'>;
  const detail = {
    asOf,
    nextBefore: null,
    issue: {
      ...issue,
      description: '',
      creator: { type: 'user' },
      attachments: [],
      dependsOn: [],
      dependencies: [],
      coordinators: [linked],
      execution: {
        status: 'needs_attention',
        queue: null,
        shelf: null,
        mainHold: null,
        toMergeAt: null,
        session: { status: 'running', paused: false, usageLimit: null },
        attention: { reason: 'plan', since: asOf, note: null, reportId: null },
      },
    },
    activities: [
      {
        ...activity,
        id: 'act_1',
        position: 1,
        kind: 'created',
        data: { title: ref.title, description: '', extraRequirements: null },
      },
      { ...activity, id: 'act_2', position: 2, kind: 'coordinator_started', data: changes.coordinator_started },
      { ...activity, id: 'act_3', position: 3, kind: 'comment', data: { text: '  原样\n', author: { type: 'user' } } },
    ],
  } satisfies DeckIssueResponse;
  return {
    create,
    saved,
    edit,
    planned,
    close,
    update,
    afterSave,
    start,
    started,
    full,
    page,
    change,
    conflict,
    projects,
    stats,
    issues,
    coordinators,
    attention,
    events,
    detail,
    changes,
  };
}
