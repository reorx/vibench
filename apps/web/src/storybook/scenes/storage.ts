import type {
  StorageCategory,
  StorageDevice,
  StorageItem,
  StorageOwner,
  StorageResponse,
  StorageResult,
  StorageTotals,
} from '@/lib/api/types.ts';

// What the server answers about storage (GET /api/storage) for the storage page's stories and its tests:
// Atlas with mixed device store files, and node, a sub-device with two migration backups and no sessions.
// Sizes are based on 2026-12-16. The days before today are made up.

const MB = 1024 * 1024;
const HOUR = 3600_000;
const STORAGE_ROOT = '/Users/me/.vibench';
const at = (path: string) => `${STORAGE_ROOT}/${path}`;

const ORDER: StorageCategory[] = ['backup', 'worktree', 'session', 'program', 'file', 'other'];
const none: StorageTotals = { backup: 0, worktree: 0, session: 0, program: 0, file: 0, other: 0 };

/** The server's date of a time, as its `today` and each day of the history are written. */
function storageDate(time: Date, days = 0): string {
  const date = new Date(time.getFullYear(), time.getMonth(), time.getDate() + days, 12);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** A result from its items: the totals are their sums, as the server makes them. */
export function storageResult(items: StorageItem[], fields: Partial<StorageResult> = {}): StorageResult {
  const categories = { ...none };
  for (const item of items) categories[item.category] += item.bytes;
  return {
    at: new Date().toISOString(),
    root: STORAGE_ROOT,
    complete: !items.some((item) => item.error),
    totalBytes: ORDER.reduce((sum, key) => sum + categories[key], 0),
    categories,
    items,
    server: null,
    store: null,
    agents: [],
    largest: [],
    ...fields,
  };
}

const project = { projectId: 'p-vibench', projectName: 'vibench' };
const issueOwner = (number: number, title: string, ended = false): StorageOwner => ({
  kind: 'issue',
  id: `i${number}`,
  number,
  title,
  ended,
  ...project,
});

const parts = (folder: string, list: Array<[string, number]>) =>
  list.map(([name, bytes]) => ({ path: at(`${folder}/${name}`), bytes }));
const sum = (list: Array<{ bytes: number }>) => list.reduce((total, { bytes }) => total + bytes, 0);

const upgrades = parts('backups', [
  ['20261216T145734.056Z-0.33.7-local.202612160853', 449896448],
  ['20261216T085423.668Z-0.33.7-local.202612160601', 386629632],
  ['20261216T060128.346Z-0.33.7-local.202612160027', 369401856],
  ['20261216T004451.106Z-0.33.7-local.202612151354', 342151168],
  ['20261215T135515.754Z-0.33.7-local.202612151037', 325410816],
]);
const manual = parts('backups', [
  ['pre-4ccae92d-20261216T145637Z', 1439305728],
  ['pre-941ba831-20261216T144201Z', 1431822336],
  ['pre-941ba831-20261216T1431Z', 1427521536],
  ['pre-p3b-20261114T144556Z', 426397696],
  ['before-rollback-20261210T174250.234Z', 178253824],
  ['before-rollback-20261210T171028.554Z', 178200576],
  ['identity-20261114T134835258Z-139f6fa30235', 28672],
  // A backup moved to another disk leaves a link behind, which takes nothing.
  ['20261110T120946179Z-6d008cd0d177', 0],
]);
const stores = parts('dispatcher/dsp_atlas', [
  ['sessions.sqlite.bak-20261216T145738Z-before-20261216081305_observed_effort', 982065152],
  ['sessions.sqlite.b13-before-rollback-20261211T014201Z', 7684096],
  ['sessions.sqlite.corrupt-20261210T144556Z', 1048576],
]);
const versions = [
  { path: at('versions/0.33.7-local.202612161457'), bytes: 159330304, current: true },
  { path: at('versions/0.33.7-local.202612160853'), bytes: 158007296 },
  { path: at('versions/0.33.7-local.202612160601'), bytes: 157990912 },
];
const worktree = (number: number, title: string, bytes: number, ended = false): StorageItem => ({
  category: 'worktree',
  kind: 'worktree',
  count: 1,
  bytes,
  path: at(`worktrees/vibench/${number}`),
  parts: [{ path: at(`worktrees/vibench/${number}`), bytes, owner: issueOwner(number, title, ended) }],
});
/** One a Coordinator's Worker made: named after the worktree, not after the Coordinator. */
const coordinatorWorktree = (name: string, worker: string | null, bytes: number): StorageItem => ({
  category: 'worktree',
  kind: 'worktree',
  count: 1,
  bytes,
  path: at(`worktrees/vibench/${name}`),
  parts: [
    {
      path: at(`worktrees/vibench/${name}`),
      bytes,
      owner: {
        kind: 'coordinator',
        id: 'c-search',
        number: null,
        title: 'Coordinator 机制优化',
        projectId: 'p-vibench',
        projectName: 'vibench',
        ended: false,
        worktree: { name, worker },
      },
    },
  ],
});
const small = (name: string, bytes: number): StorageItem => ({
  category: 'other',
  kind: 'other',
  count: 1,
  bytes,
  path: at(name),
});
const database = at('data/vibench.sqlite');

export function atlasItems(): StorageItem[] {
  return [
    {
      category: 'backup',
      kind: 'upgradeBackup',
      count: upgrades.length,
      bytes: sum(upgrades),
      keepCount: 5,
      parts: upgrades,
    },
    { category: 'backup', kind: 'manualBackup', count: manual.length, bytes: sum(manual), parts: manual },
    { category: 'backup', kind: 'deviceBackup', count: stores.length, bytes: sum(stores), parts: stores },
    worktree(47, '系统性改善执行 issue 的返回速度', 1012027392, true),
    worktree(115, '用户为 issue 上传文件', 1205362688),
    worktree(120, 'reporter 提供回复选项', 45531136),
    coordinatorWorktree('fts5-tokenizer', 'coder', 338690048),
    { category: 'session', kind: 'deviceStore', count: 304, bytes: 1010130944, keepDays: 7, detailKeepDays: 7 },
    { category: 'session', kind: 'replica', count: 291, bytes: 191115264, detailKeepDays: 7 },
    { category: 'session', kind: 'legacy', count: 640, bytes: 107659264 },
    {
      category: 'program',
      kind: 'version',
      count: versions.length,
      bytes: sum(versions),
      keepCount: 3,
      parts: versions,
    },
    { category: 'program', kind: 'bin', count: 4, bytes: 140115968, path: at('bin') },
    { category: 'file', kind: 'artifact', count: 200, bytes: 68263367, keepDays: 60 },
    { category: 'file', kind: 'issueFile', count: 553, bytes: 65736704 },
    { category: 'file', kind: 'deviceAttachment', count: 1, bytes: 23863296, path: at('attachments') },
    { category: 'file', kind: 'coordinatorAttachment', count: 27, bytes: 8598073 },
    { category: 'other', kind: 'serverOther', count: 1, bytes: 22073344, path: database },
    { category: 'other', kind: 'freePages', count: 1, bytes: 2097152, path: database },
    { category: 'other', kind: 'logs', count: 1, bytes: 20652032, path: at('logs') },
    small('relay', 94208),
    small('coordinators', 81920),
    small('run', 45056),
    small('ssh', 16384),
    small('config.toml', 4096),
    small('dispatcher.toml', 4096),
    small('issues', 8192),
  ];
}

const owned = (
  kind: StorageOwner['kind'],
  id: string,
  title: string,
  projectName: string,
  session: number,
  file: number,
  ended = false,
) => ({
  kind,
  id,
  number: kind === 'issue' ? Number(id.slice(1)) : null,
  title,
  projectId: `p-${projectName}`,
  projectName,
  ended,
  sessionBytes: Math.round(session * MB),
  fileBytes: Math.round(file * MB),
  totalBytes: Math.round(session * MB) + Math.round(file * MB),
});
/** The first is a Coordinator of the pretend server's own world (scenes/coordinators.ts), so that it opens. */
const largest = [
  owned('coordinator', 'c-search', 'Coordinator 机制优化', 'vibench', 431.8, 8.3),
  owned('coordinator', 'c-2', 'Coordinator 使用问题响应-the-glory-first', 'vibench', 313.6, 47.5),
  owned('coordinator', 'c-3', '减少刷新与状态边界：收尾二期', 'recipe-box', 62.9, 15, true),
  owned('coordinator', 'c-4', '开工入口界面优化', 'vibench', 69.1, 1),
  owned('coordinator', 'c-5', '日志方案调研', 'notes-sync', 68, 0.2),
  owned('coordinator', 'c-6', '支持 Mermaid.js 图表', 'mdnotate', 32, 0.3, true),
  owned('issue', 'i123', 'coordinator 手机版设计', 'vibench', 19.4, 1, true),
  owned('issue', 'i1', 'ios: 重新整理详情页最下方的按钮区域', 'condenser', 2.1, 9.8, true),
  owned('coordinator', 'c-7', 'recipe-box 使用体验问题处理-1', 'recipe-box', 10.6, 0.1, true),
  owned('issue', 'i105', 'compact 功能以及 compact 提醒', 'vibench', 10.3, 0.2, true),
];

const PAST: StorageTotals[] = (
  [
    [1570, 2158, 110, 570, 86, 36],
    [1580, 2158, 140, 572, 87, 37],
    [1600, 2158, 165, 575, 88, 38],
    [1600, 2158, 165, 580, 88, 38],
    [1620, 2158, 166, 580, 88, 39],
    [1905, 2158, 667, 585, 150, 41],
  ] as const
).map((row) => Object.fromEntries(ORDER.map((key, i) => [key, row[i]! * MB])) as StorageTotals);

/** The six days before today, and today as the result has it. */
function pastWeek(now: Date, today: StorageTotals | null): StorageDevice['history'] {
  return [...PAST, today].map((categories, i) => ({
    date: storageDate(now, i - 6),
    at: new Date(now.getTime() + (i - 6) * 24 * HOUR).toISOString(),
    categories,
  }));
}

export function atlas(now = new Date(), fields: Partial<StorageDevice> = {}): StorageDevice {
  const result = storageResult(atlasItems(), {
    at: new Date(now.getTime() - 20 * 60_000).toISOString(),
    server: {
      bytes: 465543168,
      sessionBytes: 298774528,
      fileBytes: 142598144,
      freeBytes: 2097152,
      walBytes: 815792,
      shmBytes: 32768,
    },
    store: { bytes: 1010130944, freeBytes: 0, eventBytes: 777 * MB, itemBytes: 170 * MB },
    agents: [
      { agent: 'codex', count: 81, missing: 5, bytes: 198915203 },
      { agent: 'claude', count: 221, missing: 0, bytes: 862712084 },
      { agent: 'agy', count: 2, missing: 0, bytes: 8749056 },
    ],
    largest,
  });
  return {
    deviceId: 'dev_atlas',
    name: 'Atlas',
    local: true,
    online: true,
    measuring: false,
    error: null,
    diskTotalBytes: 494384795648,
    diskFreeBytes: 44497317888,
    result,
    history: pastWeek(now, result.categories),
    ...fields,
  };
}

export function node(now = new Date(), fields: Partial<StorageDevice> = {}): StorageDevice {
  const result = storageResult(
    [
      { category: 'session', kind: 'deviceStore', count: 0, bytes: 217088, keepDays: 7, detailKeepDays: 7 },
      { category: 'program', kind: 'bin', count: 2, bytes: 126226432, path: at('bin') },
      {
        category: 'backup',
        kind: 'deviceBackup',
        count: 2,
        bytes: 720896,
        parts: parts('dispatcher/dsp_node', [
          ['sessions.sqlite.bak-20261216T145738Z-before-20261216081305_observed_effort', 393216],
          ['sessions.sqlite.bak-20261211T014201Z-before-20261209162841_issue_sessions_columns', 327680],
        ]),
      },
      { category: 'other', kind: 'logs', count: 1, bytes: 266240, path: at('logs') },
      small('dispatcher.toml', 4096),
      small('ssh', 8192),
    ],
    {
      at: new Date(now.getTime() - 25 * 60_000).toISOString(),
      store: { bytes: 217088, freeBytes: 0, eventBytes: 0, itemBytes: 0 },
    },
  );
  return {
    deviceId: 'dev_node',
    name: 'node',
    local: false,
    online: true,
    measuring: false,
    error: null,
    diskTotalBytes: 494384795648,
    diskFreeBytes: 326302793728,
    result,
    history: pastWeek(now, null).map((day) => ({ ...day, categories: result.categories })),
    ...fields,
  };
}

/** Both devices, the sub-device first: the page opens on the one that runs the server. */
export function storage(now = new Date(), devices = [node(now), atlas(now)]): StorageResponse {
  return { today: storageDate(now), devices };
}

/** Atlas when the worktrees took too long: nothing of them is in the total, nor today in the chart. */
export function worktreesLost(now = new Date()): StorageDevice {
  const whole = atlas(now);
  const items = atlasItems().filter((item) => item.kind !== 'worktree');
  const result = storageResult(
    [...items, { category: 'worktree', kind: 'worktree', count: 1, bytes: 0, path: at('worktrees'), error: 'timeout' }],
    { at: whole.result!.at },
  );
  return {
    ...whole,
    result: { ...whole.result!, ...pick(result) },
    history: pastWeek(now, null),
  };
}

const pick = ({ items, categories, complete, totalBytes }: StorageResult) => ({
  items,
  categories,
  complete,
  totalBytes,
});
