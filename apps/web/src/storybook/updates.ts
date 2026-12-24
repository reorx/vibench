import type { UpdateRun, UpdateStatus, VersionNotes } from '@vibench/http';

// GET /api/update at each step of an update from 1.3.1 to 1.4.0 (kb/plans/2026-12-23-in-app-update/pages.md), for the
// stories and the logic tests. The failures' words are the command line's own (packages/home update-failure.ts), which
// the stories cannot import; test/update-view.test.ts compares them.

export const NOTES = [
  '- 手机上的列表打开更快',
  '- 写意见时可以贴图片',
  '- 可以随时打断 Coordinator，新消息马上送到',
  '- 修好了 iPhone 锁屏回来后偶尔连不上',
].join('\n');

export const release = { version: '1.4.0', notes: NOTES, skipped: [] as VersionNotes[], affectsPhone: true };
export const newer = {
  version: '1.4.1',
  notes: '- 修好了 1.4.0 里手机上偶尔发不出图片',
  skipped: [] as VersionNotes[],
  affectsPhone: false,
};

/** Three versions at once, for a Mac that stayed on 1.3.1. */
export const afterThree = {
  ...release,
  skipped: [
    { version: '1.3.3', notes: '- 首页的列表可以按项目分组\n- 修好了 `vibench status` 在没有设备时报错' },
    { version: '1.3.2', notes: '- 附件可以一次选多个\n- 会话停下后，提示写明是谁停的' },
  ],
};
/** Eight: more than are shown at once. */
export const afterEight = {
  ...release,
  skipped: [
    ...[8, 7, 6, 5, 4].map((n) => ({ version: `1.3.${n}`, notes: `- 1.3.${n} 的一处小修正` })),
    ...afterThree.skipped,
  ],
};

/** 1.4.0 is public, and a device here is a Linux machine whose programs GitHub is still building. */
export const forLinux = { version: '1.4.0', platforms: ['linux-arm64'], devices: ['树莓派'] };

export const LOG = '/Users/kim/.vibench/logs/upgrade-7f3a.log';
export const RECOVER = 'vibench upgrade --recover';

const MB = 1_000_000;
export const got = (mb: number) => ({ received: mb * MB, size: 62 * MB });

export const unfinished = {
  code: 'unfinished',
  message: '上次的更新没有正常结束，要先处理它。',
  command: RECOVER,
} as const;

export const ownBuild = {
  code: 'own_build',
  message: '这是自己编译的版本，不能从网页更新。',
  command: null,
} as const;

type Words = Pick<NonNullable<UpdateRun['failure']>, 'code' | 'outcome' | 'message'> & { kind?: UpdateRun['kind'] };

/** How an update ends that does not go through. */
export const FAILURES = {
  download: {
    kind: 'download',
    code: 'download',
    outcome: 'unchanged',
    message: '网络断了，自动重试了 3 次。什么都没动，还是 1.3.1。',
  },
  verify: { kind: 'download', code: 'verify', outcome: 'unchanged', message: '已经删掉。什么都没动，还是 1.3.1。' },
  rehearse: { code: 'rehearse', outcome: 'unchanged', message: '已经删掉下载好的。什么都没动，还是 1.3.1。' },
  withdrawn: { code: 'withdrawn', outcome: 'unchanged', message: '下载好的已经删掉。什么都没动，还是 1.3.1。' },
  damaged: { code: 'damaged', outcome: 'unchanged', message: '文件坏了或被删了。什么都没动，请重新下载。' },
  crashed: {
    code: 'crashed',
    outcome: 'unchanged',
    message: '更新程序意外停止，还没有重启。数据没有变化。',
  },
  reverted: {
    code: 'start_server',
    outcome: 'reverted',
    message: '1.4.0 没能正常启动，已经自动换回。数据没有变化。',
  },
  stuck: {
    code: 'start_server',
    outcome: 'stuck',
    message: '换回 1.3.1 没有成功，现在先用 1.4.0 运行。要留下它还是再换回，请在这台 Mac 的终端里选。',
  },
} as const satisfies Record<string, Words>;

/** Every moment is counted from `now`. */
export function updatesAt(now: number) {
  const status = (changes: Partial<UpdateStatus> = {}): UpdateStatus => ({
    current: '1.3.1',
    latest: null,
    waiting: null,
    checkedAt: new Date(now).setHours(9, 12, 0, 0),
    error: null,
    daily: true,
    blocked: null,
    ready: null,
    impact: { working: 2, waiting: 3, resumes: true },
    run: null,
    ...changes,
  });
  const run = (changes: Partial<UpdateRun> = {}): UpdateRun => ({
    id: 'run-1',
    kind: 'upgrade',
    from: '1.3.1',
    to: '1.4.0',
    notes: NOTES,
    skipped: [],
    log: LOG,
    state: 'running',
    step: 'checking',
    download: null,
    startedAt: now - 20_000,
    finishedAt: null,
    restartLimitMs: 150_000,
    failure: null,
    ...changes,
  });
  const failed = (how: keyof typeof FAILURES): UpdateRun => {
    const { kind = 'upgrade', ...failure } = FAILURES[how] as Words;
    const step = kind === 'download' ? 'downloading' : failure.outcome === 'unchanged' ? 'checking' : 'reverting';
    return run({ kind, step, state: 'failed', finishedAt: now - 5000, failure });
  };
  return { status, run, failed, ready: { ...release, downloadedAt: now - 60_000 } };
}
