import type { UpdateRun, UpdateStatus, VersionNotes } from '@vibench/http';
import type { ApiClient } from '@/lib/api/client.ts';
import { apiError, type Stage } from './stage.ts';

// The update of Vibench as kb/docs/server-api.md has it (「稳定版更新」): `world.update` is what GET says, and the actions
// change it as far as the Server's first answer. What comes of it later (the download's progress, the restart) a story
// says itself with `tellUpdate`.

/** Not an installed Vibench: nothing about updates is shown. */
const NOT_INSTALLED: UpdateStatus = {
  current: null,
  latest: null,
  waiting: null,
  checkedAt: null,
  error: null,
  daily: false,
  blocked: { code: 'not_installed', message: '这个 Vibench 不是安装版，不能更新。', command: null },
  ready: null,
  impact: { working: 0, waiting: 0, resumes: false },
  run: null,
};

const statusOf = (stage: Stage): UpdateStatus => stage.world.update ?? NOT_INSTALLED;

/** The update is at another step: the page is told, as by the Server. */
export function tellUpdate(stage: Stage, changes: Partial<UpdateStatus>): void {
  stage.world.update = { ...statusOf(stage), ...changes };
  stage.push({ type: 'update.changed' });
}

/** The Server stops for the restart: nobody answers, or only to say that a new version is being tried. */
export function stopServer(stage: Stage, how: 'offline' | 'updating' = 'offline'): void {
  stage.quietly((world) => {
    world.versionQuery = how;
    world.stream = 'connecting';
  });
  stage.upgrade(stage.world.versions);
}

/** It answers again, of these versions, and tells how the update stands. The page finds out when it next asks. */
export function startServer(stage: Stage, update: Partial<UpdateStatus>, versions?: unknown): void {
  stage.quietly((world) => {
    delete world.versionQuery;
    world.stream = 'open';
    world.versions = versions;
    world.update = { ...statusOf(stage), ...update };
  });
}

const refused = (code: string, message: string) => apiError({ status: 409, code, message });

export function updateCalls(
  stage: Stage,
): Pick<ApiClient, 'getUpdate' | 'checkUpdate' | 'downloadUpdate' | 'restartUpdate' | 'cancelUpdate'> {
  const change = (changes: Partial<UpdateStatus>): UpdateStatus => {
    tellUpdate(stage, changes);
    return statusOf(stage);
  };
  const begun = (
    kind: UpdateRun['kind'],
    step: UpdateRun['step'],
    { version: to, notes, skipped }: VersionNotes & { skipped: VersionNotes[] },
  ): UpdateRun => ({
    id: `run-${stage.now()}-${to}`,
    kind,
    from: statusOf(stage).current ?? '1.3.1',
    to,
    notes,
    skipped,
    log: '/Users/kim/.vibench/logs/upgrade-7f3a.log',
    state: 'running',
    step,
    download: null,
    startedAt: Date.now(),
    finishedAt: null,
    restartLimitMs: 150_000,
    failure: null,
  });
  const startable = () => {
    const { blocked } = statusOf(stage);
    if (blocked) throw refused('update_blocked', blocked.message);
  };
  return {
    getUpdate: () => stage.answer('getUpdate', () => statusOf(stage)),
    checkUpdate: () => stage.answer('checkUpdate', () => change({ checkedAt: Date.now() })),
    downloadUpdate: (version) =>
      stage.answer('downloadUpdate', () => {
        const { latest, ready, run } = statusOf(stage);
        if (run?.state === 'running' && run.kind === 'download' && run.to === version) return statusOf(stage);
        startable();
        if (ready?.version === version) return statusOf(stage);
        if (latest?.version !== version) throw refused('update_changed', `可以更新的已经不是 ${version} 了。`);
        return change({ run: begun('download', 'downloading', latest) });
      }),
    restartUpdate: (version) =>
      stage.answer('restartUpdate', () => {
        const { ready, run } = statusOf(stage);
        if (run?.state === 'running' && run.kind === 'upgrade' && run.to === version) return statusOf(stage);
        startable();
        if (ready?.version !== version)
          throw refused('update_not_ready', `${version} 没有下载好，或者已经不能用了。`);
        return change({ run: begun('upgrade', 'checking', ready) });
      }),
    cancelUpdate: () =>
      stage.answer('cancelUpdate', () => {
        const { run, blocked } = statusOf(stage);
        if (run?.state !== 'running') return statusOf(stage);
        if (run.step !== 'downloading' && run.step !== 'checking')
          throw refused('update_not_cancellable', '已经开始重启，不能取消了。');
        if (blocked) throw refused('update_not_cancellable', '这次更新不是在网页上开始的，不能在这里取消。');
        return change({ run: { ...run, state: 'cancelled', finishedAt: Date.now(), download: null } });
      }),
  };
}
