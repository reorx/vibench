import type { PushNotice } from '@vibench/http';
import { PUSH_PAYLOAD_LIMIT } from '../src/push.ts';
import { API_VERSION } from '../src/version.ts';

// What a host sends in a Web Push, and texts a receiver must not take for one. The Server's tests
// check that what it actually sends has these shapes (apps/server/test/push-hosted.test.ts); the
// service worker's tests can feed them straight in.

export const PUSH_FIXTURE_HOST_ID = 'rh_' + 'Hq7'.repeat(14) + 'x';

const attention: Extract<PushNotice['notice'], { kind: 'attention' }> = {
  kind: 'attention',
  projectName: 'vibench',
  issue: {
    id: 'iss_01K8ZB7J4S5QX9Q2V3W4E5R6T7',
    number: 12,
    title: '登录接口',
    errorText: null,
    attention: { reason: 'question', since: '2026-11-02T08:00:00.000Z', note: null, reportId: null },
    session: { errorMessage: null, errorDetail: null, usageLimit: null, verification: null, deviceName: null, agent: null },
  },
  glance: { question: { count: 1, first: '用哪种数据库？' } },
};

const herdr: Extract<PushNotice['notice'], { kind: 'herdr' }> = {
  kind: 'herdr',
  device: { id: 'dsp_macmini', name: 'Mac mini' },
  showDevice: true,
  agent: { paneId: 'w1:p1', kind: 'claude', name: 'backend', workspace: 'Vibench', tab: 'Server' },
};

type CoordinatorNotice = Extract<PushNotice['notice'], { kind: 'coordinator' }>;
const coordinator = { id: 'crd_01KCDA8M6N2P4Q6R8S0T2V4W6X', title: '结账页改版' };

/**
 * A Coordinator's notices (11b): a Question group waiting the second time, a reply, a Flag, a stopped Router,
 * files to review and the reminder of what waits, a file the longest (API 178).
 */
export const coordinatorNotices = {
  question: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:3`,
    coordinator,
    event: 'question',
    ref: 'Q2',
    occurrence: 2,
    text: '支付先接 Stripe 还是 Adyen？',
    question: {
      across: null,
      forWorker: 'checkout',
      count: 2,
      files: 0,
      filesKind: null,
      askedEntry: 41,
      waitedMinutes: 35,
    },
  },
  reply: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:4`,
    coordinator,
    event: 'reply',
    ref: 'E:57',
    occurrence: 1,
    text: '三个 Task 都做完了，合并请求在 checkout 分支上。',
    reply: { why: 'settled', worker: null },
  },
  flag: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:5`,
    coordinator,
    event: 'flag',
    ref: 'F1',
    occurrence: 60,
    text: '卡号不能经过我们的服务器',
  },
  routerStopped: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:6`,
    coordinator: { ...coordinator, title: null },
    event: 'router_stopped',
    ref: 'E:62',
    occurrence: 1,
    text: 'API Error: 500',
    router: { code: 'turn_error', waiting: false },
  },
  review: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:7`,
    coordinator,
    event: 'review',
    ref: 'E:70',
    occurrence: 1,
    text: '窄屏结账页的截图',
    review: { kind: null, count: 2, artifact: 'A3-1', forUser: '按钮的文字，和没有优惠券时的样子' },
  },
  reminder: {
    kind: 'coordinator',
    noticeId: `${coordinator.id}:8`,
    coordinator,
    event: 'question_reminder',
    ref: 'E:70',
    occurrence: 1,
    text: '窄屏结账页的截图',
    question: {
      across: null,
      forWorker: 'checkout',
      count: 3,
      files: 2,
      filesKind: null,
      askedEntry: 70,
      waitedMinutes: 60,
    },
  },
} satisfies Record<string, CoordinatorNotice>;

export const digest = {
  ...coordinatorNotices.reminder,
  question: {
    ...coordinatorNotices.reminder.question,
    count: 2,
    files: 7,
    waitedMinutes: 2365,
    across: {
      coordinators: 4,
      top: [
        { title: '文档站', things: 4 },
        { title: '结账页改版', things: 2 },
      ],
    },
  },
} satisfies CoordinatorNotice;

/** Bytes of a hosted envelope, the longest shell (its host ID is fixed length). */
const hostedBytes = (notice: CoordinatorNotice) =>
  new TextEncoder().encode(JSON.stringify({ apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice })).length;

/** A reply whose hosted envelope is as long as a push may be (PUSH_PAYLOAD_LIMIT), in three-byte characters and a tail of one-byte ones. */
function atLimit(): CoordinatorNotice {
  const notice: CoordinatorNotice = { ...coordinatorNotices.reply, coordinator: { ...coordinator, title: '长'.repeat(80) }, text: '' };
  const room = PUSH_PAYLOAD_LIMIT - hostedBytes(notice);
  notice.text = '回'.repeat(Math.floor(room / 3)) + 'x'.repeat(room % 3);
  return notice;
}
export const coordinatorAtLimit = atLimit();

/** Current-version envelopes, as the host serializes them: the local entrance's carry hostId null. */
export const pushEnvelopes = {
  localEnabled: { apiVersion: API_VERSION, hostId: null, notice: { kind: 'enabled' } },
  hostedEnabled: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: { kind: 'enabled' } },
  localTest: { apiVersion: API_VERSION, hostId: null, notice: { kind: 'test' } },
  hostedTest: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: { kind: 'test' } },
  localAttention: { apiVersion: API_VERSION, hostId: null, notice: attention },
  hostedAttention: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: attention },
  localHerdr: { apiVersion: API_VERSION, hostId: null, notice: herdr },
  hostedHerdr: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: herdr },
  localCoordinatorQuestion: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.question },
  hostedCoordinatorQuestion: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.question },
  localCoordinatorReply: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.reply },
  hostedCoordinatorReply: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.reply },
  localCoordinatorFlag: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.flag },
  hostedCoordinatorFlag: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.flag },
  localCoordinatorRouter: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.routerStopped },
  hostedCoordinatorRouter: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.routerStopped },
  localCoordinatorReview: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.review },
  hostedCoordinatorReview: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.review },
  localCoordinatorReminder: { apiVersion: API_VERSION, hostId: null, notice: coordinatorNotices.reminder },
  hostedCoordinatorReminder: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorNotices.reminder },
  hostedCoordinatorAtLimit: { apiVersion: API_VERSION, hostId: PUSH_FIXTURE_HOST_ID, notice: coordinatorAtLimit },
} satisfies Record<string, PushNotice>;

/**
 * Envelopes of another API version: the shell is still read (its hostId still says which host it came
 * from), the notice is handed over untouched and must not be interpreted.
 */
export const pushOtherVersions = [
  {
    apiVersion: API_VERSION + 1,
    hostId: PUSH_FIXTURE_HOST_ID,
    notice: { kind: 'attention', issue: 42, url: 'https://evil.test/' },
  },
  { apiVersion: API_VERSION - 1, hostId: null, notice: { kind: 'enabled' } },
  { apiVersion: Number.MAX_SAFE_INTEGER, hostId: null, notice: 'anything' },
];

/** The Apple wire format, independent of the encoder under test. */
export const applePush = {
  web_push: 8030,
  mutable: true,
  notification: {
    title: 'Vibench',
    body: 'Vibench 有新的待处理事项。',
    navigate: `https://app.vibench.dev/notification?host=${PUSH_FIXTURE_HOST_ID}&version=${API_VERSION}&issue=${attention.issue.id}`,
    data: pushEnvelopes.hostedAttention,
  },
};

const valid = JSON.stringify(pushEnvelopes.hostedEnabled);
/** Texts that are not an envelope at all: a receiver shows only the generic notification. */
export const pushMalformed: Array<{ name: string; text: string }> = [
  { name: 'the bare notice of API 3 and before', text: JSON.stringify({ kind: 'enabled' }) },
  { name: 'old attention notice with a path', text: JSON.stringify({ kind: 'attention', path: '/issues/x' }) },
  { name: 'not JSON', text: 'vibench' },
  { name: 'empty', text: '' },
  { name: 'JSON null', text: 'null' },
  { name: 'array', text: JSON.stringify([API_VERSION, null, { kind: 'enabled' }]) },
  { name: 'string', text: JSON.stringify(valid) },
  { name: 'missing hostId', text: JSON.stringify({ apiVersion: API_VERSION, notice: { kind: 'enabled' } }) },
  { name: 'missing notice', text: JSON.stringify({ apiVersion: API_VERSION, hostId: null }) },
  { name: 'missing apiVersion', text: JSON.stringify({ hostId: null, notice: { kind: 'enabled' } }) },
  { name: 'an extra field', text: JSON.stringify({ ...pushEnvelopes.localEnabled, path: '/' }) },
  ...[0, -1, 1.5, '4', Number.MAX_SAFE_INTEGER + 1, null, true].map((apiVersion) => ({
    name: `apiVersion ${JSON.stringify(apiVersion)}`,
    text: JSON.stringify({ apiVersion, hostId: null, notice: { kind: 'enabled' } }),
  })),
  ...[
    '',
    'local',
    'rh_short',
    PUSH_FIXTURE_HOST_ID + 'x',
    'rc_' + 'a'.repeat(43),
    'rh_' + 'a'.repeat(42) + '/',
    42,
  ].map((hostId) => ({
    name: `hostId ${JSON.stringify(hostId)}`,
    text: JSON.stringify({ apiVersion: API_VERSION, hostId, notice: { kind: 'enabled' } }),
  })),
  { name: 'notice null', text: JSON.stringify({ apiVersion: API_VERSION, hostId: null, notice: null }) },
  {
    name: 'longer than 8 KiB',
    text: JSON.stringify({ ...pushEnvelopes.localEnabled, notice: { kind: 'test', pad: 'a'.repeat(8192) } }),
  },
];
