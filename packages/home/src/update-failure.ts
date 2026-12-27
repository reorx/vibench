// What the user is told of an update that did not go through, one text for the web and the terminal (pages.md「没成功」).
// The command line writes it into run/update.json; the Server says one of them itself, when nobody is left to write it.
import type { UpdateFailure, UpdateOutcome, UpdateRun } from '@vibench/http';

export interface Failure {
  code: UpdateFailure;
  outcome: UpdateOutcome;
  missing?: number;
}

/**
 * What the user is told. The first sentence stands on its own under a title that names the version (a phone shows only
 * it), and only a run that left everything as it was says that the data did not change.
 */
export function failureMessage(run: Pick<UpdateRun, 'kind' | 'from' | 'to'>, failure: Failure): string {
  const { from, to, kind } = run;
  const { code, outcome } = failure;
  if (outcome === 'stuck') return `换回 ${from} 没有成功，现在先用 ${to} 运行。要留下它还是再换回，请在这台 Mac 的终端里选。`;
  if (outcome === 'down')
    return `${to} 没能正常启动，换回的 ${from} 也没有起来。数据和日志都留着，请在这台 Mac 的终端运行 ~/.vibench/bin/vibench status。`;
  if (outcome === 'reverted') return `${to} 没能正常启动，已经自动换回。数据没有变化。`;
  const untouched = `什么都没动，还是 ${from}。`;
  switch (code) {
    case 'download':
      return `网络断了，自动重试了 3 次。${untouched}`;
    case 'verify':
      return `已经删掉。${untouched}`;
    case 'disk':
      return kind === 'download'
        ? `还差 ${gigabytes(failure.missing ?? 0)}。${untouched}`
        : `还差 ${gigabytes(failure.missing ?? 0)}。什么都没动，下载好的留着，腾出空间再点。`;
    case 'rehearse':
      return `已经删掉下载好的。${untouched}`;
    case 'damaged':
      return '文件坏了或被删了。什么都没动，请重新下载。';
    case 'withdrawn':
      return `下载好的已经删掉。${untouched}`;
    case 'changed':
      return `可以更新的已经不是 ${to} 了。什么都没动，请看过新的说明再下载。`;
    case 'crashed':
    case 'interrupted':
      return kind === 'download' ? `更新程序意外停止。${untouched}` : '更新程序意外停止，还没有重启。数据没有变化。';
    default:
      return '重启之前出错了。数据没有变化。';
  }
}

/** 「2.1 GB」, rounded up: with that much more room it is enough. */
function gigabytes(bytes: number): string {
  return bytes >= 1e8 ? `${(Math.ceil(bytes / 1e8) / 10).toFixed(1)} GB` : `${Math.max(1, Math.ceil(bytes / 1e6))} MB`;
}

/** Longer than launchd takes to start the updater again, or the one that was asked for to take the lock. */
export const UPDATER_GONE_MS = 15_000;

/**
 * `run` as it is told when it says that it is under way and nobody has had the management lock for UPDATER_GONE_MS: the
 * updater is gone, and launchd did not start it again.
 */
export function goneRun<T extends Omit<UpdateRun, 'skipped'>>(run: T, at: number): T {
  const failure = { code: 'crashed', outcome: run.step === 'reverting' ? 'reverted' : 'unchanged' } as const;
  return {
    ...run,
    state: 'failed',
    finishedAt: at,
    download: null,
    failure: { ...failure, message: failureMessage(run, failure) },
  };
}
