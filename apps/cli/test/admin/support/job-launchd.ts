// launchd as the updater's job sees it, in the test: bootstrap runs the job of the plist at once, a job that was killed is
// run again (KeepAlive.SuccessfulExit=false) and one that ended is not, bootout kills it. What real launchd does was
// measured (kb/plans/2026-12-23-in-app-update/research.md「实测」). `begin` is the job: updater.ts run() in this process, or a
// process of its own.
import { readFileSync } from 'node:fs';
import type { Launchctl } from '../../../src/admin/launchd.ts';

export interface Job {
  args: string[];
  env: Record<string, string>;
  log: string;
}

export interface Running {
  exited: Promise<'killed' | 'ended'>;
  kill(): void;
}

const unescape = (text: string) =>
  text
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');

export function parseJob(plist: string): Job & { label: string } {
  const text = readFileSync(plist, 'utf8');
  if (!/<key>KeepAlive<\/key><dict><key>SuccessfulExit<\/key><false\/><\/dict>/.test(text)) throw new Error('KeepAlive');
  return readJob(text);
}

/** Of any plist that launchd.ts writes. */
export function readJob(text: string): Job & { label: string } {
  const strings = (part: string) => [...part.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => unescape(match[1]!));
  const after = (key: string) => text.split(`<key>${key}</key>`)[1]!;
  const env = after('EnvironmentVariables').split('</dict>')[0]!;
  return {
    label: strings(after('Label'))[0]!,
    args: strings(after('ProgramArguments').split('</array>')[0]!),
    env: Object.fromEntries(
      [...env.matchAll(/<key>([^<]*)<\/key><string>([^<]*)<\/string>/g)].map((m) => [m[1]!, unescape(m[2]!)]),
    ),
    log: strings(after('StandardOutPath'))[0]!,
  };
}

/** The fake packages' programs run through a shell (fake-package.ts testRuntime). */
const programOf = ({ args }: Job) => args[args[0] === '/bin/sh' ? 1 : 0];

export function jobLaunchd(begin: (job: Job) => Running) {
  let loaded: { label: string; path: string; job: Job; running?: Running } | undefined;
  let life: Promise<void> = Promise.resolve();
  const jobs: Job[] = [];
  const live = async (mine: NonNullable<typeof loaded>) => {
    while (loaded === mine) {
      jobs.push(mine.job);
      mine.running = begin(mine.job);
      const how = await mine.running.exited;
      mine.running = undefined;
      if (how === 'ended') return;
    }
  };
  const ctl: Launchctl = {
    bootstrap: (path) => {
      if (loaded) throw new Error('launchctl bootstrap 失败（5）：Input/output error');
      const { label, ...job } = parseJob(path);
      loaded = { label, path, job };
      life = live(loaded);
    },
    bootout: (label) => {
      if (loaded?.label !== label) return false;
      const { running } = loaded;
      loaded = undefined;
      running?.kill();
      return true;
    },
    stop: async (label) => {
      const wasLoaded = ctl.bootout(label);
      await life;
      return { wasLoaded, gone: true };
    },
    print: (label) =>
      loaded?.label === label
        ? { state: loaded.running ? 'running' : 'not running', path: loaded.path, program: programOf(loaded.job) }
        : undefined,
    kickstart: () => {},
    enable: () => {},
    disable: () => {},
    printDisabled: () => null,
  };
  return {
    ctl,
    /** Every time the job was started. */
    jobs,
    /** Until the job has ended and launchd does not start it again. */
    settled: () => life,
    running: () => loaded?.running !== undefined,
  };
}
