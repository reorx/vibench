// Runs a root test command on the test machine: scripts/test-run.ts decides that it goes there. The files as they are
// now go over as git trees, remote-test-host.sh queues and runs the group, and its logs come back to tmp/test-runs/.
import { spawn, execFile, execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, openSync, closeSync, statSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const options = ['-T', '-oBatchMode=yes', '-oConnectTimeout=5', '-oServerAliveInterval=3', '-oServerAliveCountMax=2'];
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const script = readFileSync(join(import.meta.dirname, 'remote-test-host.sh'), 'utf8');

/** The test machine sleeps from 01:30 to 06:00. From 01:10 on it takes no group, which might not end before that. */
const CLOSES = '0110';
const OPENS = '0600';
/** remote-test-host.sh ends with this when it takes no group because of the time. */
const CLOSED = 76;
/**
 * The longest wait for OPENS. Claude Code ends a background command after 30 minutes unless the call says otherwise,
 * so half of that is left for the queue and the tests; one started earlier would be ended before it had a result.
 */
const LONGEST_WAIT_MINUTES = 15;
/** How often it is asked again after OPENS before it counts as out of reach: it may need a moment to wake up. */
const WAKE_UP_TRIES = 10;

const time = (hhmm: string) => `${hhmm.slice(0, 2)}:${hhmm.slice(2)}`;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2));
const isClosed = (hhmm: string) => hhmm >= CLOSES && hhmm < OPENS;

function clock(): string {
  const test = process.env.VRT_TEST_CLOCK;
  const now = new Date();
  return test
    ? readFileSync(test, 'utf8')
    : String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
}

/** The test machine this repository names, for all its worktrees; empty when there is none. */
export function remoteHost(root: string, env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.VIBENCH_REMOTE_TEST_HOST ||
    spawnSync('git', ['config', '--local', '--get', 'vibench.remoteTestHost'], {
      cwd: root,
      encoding: 'utf8',
    }).stdout.trim()
  );
}

class Closed extends Error {}

/** The connection to the test machine. SIGINT and SIGTERM end what runs there by closing its input. */
function connect(host: string) {
  if (!host) throw Error("请先配置测试机，运行 git config --local vibench.remoteTestHost '<账号>@<主机>'");
  if (!/^(?:[\w][\w.-]*@)?[\w][\w.-]*$/.test(host)) throw Error('测试机地址无效，请使用 <账号>@<主机>');
  const ssh = [...options, host];
  const command = (args: string[]) =>
    ['bash', '-c', script, 'remote-test', CLOSES, OPENS, ...args].map(quote).join(' ');
  const controller = new AbortController();
  const { signal } = controller;
  let active: ReturnType<typeof spawn> | undefined;
  const interrupt = () => {
    controller.abort();
    active?.stdin?.end();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  return {
    ssh,
    signal,
    close() {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    },
    async run(...args: string[]) {
      signal.throwIfAborted();
      const child = spawn('ssh', [...ssh, command(args)], { stdio: ['pipe', 'inherit', 'inherit'] });
      active = child;
      const code = await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      active = undefined;
      signal.throwIfAborted();
      if (code === CLOSED) throw new Closed(`测试机 ${time(CLOSES)}–${time(OPENS)} 不接单`);
      if (code !== 0) throw Error('远端连接或准备失败，退出码 ' + code);
    },
    /** The time there, or why it did not say. */
    clock: () =>
      new Promise<{ now: string } | { error: string }>((resolve) => {
        execFile('ssh', [...ssh, command(['clock'])], { encoding: 'utf8', signal }, (error, stdout, stderr) => {
          const now = stdout.trim();
          if (!error && /^\d{4}$/.test(now)) resolve({ now });
          else resolve({ error: stderr.trim() || `没有回答现在几点：${now || '无输出'}` });
        });
      }),
  };
}
type Connection = ReturnType<typeof connect>;

/**
 * Returns once the test machine takes groups. Asleep it cannot be reached, so then the time here decides whether it is
 * asleep or away. Throws Closed when it opens too late to wait for.
 */
async function untilOpen(link: Connection, pollMs: number): Promise<void> {
  let waiting = false;
  for (let late = 0; ; ) {
    const answer = await link.clock();
    link.signal.throwIfAborted();
    const now = 'now' in answer ? answer.now : clock();
    if (!isClosed(now)) {
      if ('now' in answer) {
        if (waiting) console.log(`测试机开始接单了，按 ${time(clock())} 的工作区跑`);
        return;
      }
      if (!waiting || ++late > WAKE_UP_TRIES) throw Error(`连不上测试机：${answer.error}`);
    } else if (!waiting) {
      if (minutes(OPENS) - minutes(now) > LONGEST_WAIT_MINUTES)
        throw new Closed(`测试机 ${time(CLOSES)}–${time(OPENS)} 不接单，现在是 ${time(now)}`);
      waiting = true;
      console.log(`测试机 ${time(OPENS)} 开始接单，已经排上，到时自动开始；这条命令放后台，先做别的`);
    }
    await sleep(pollMs, undefined, { signal: link.signal });
  }
}

/** The files as they are now as git trees, by way of an index of its own in `dir`. */
export function snapshot(root: string, dir: string) {
  const index = join(dir, 'index');
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: index },
    }).trim();
  const head = git('rev-parse', 'HEAD');
  const source = resolve(
    root,
    execFileSync('git', ['rev-parse', '--git-path', 'index'], { cwd: root, encoding: 'utf8' }).trim(),
  );
  if (existsSync(source)) {
    copyFileSync(source, index);
    // By the index's age git knows which files to look into although their size and time are as it noted them: with a
    // new one an edit of the same length, in the second in which git last looked, would be left out.
    const written = Math.floor(statSync(source).mtimeMs / 1000);
    utimesSync(index, written, written);
  } else git('read-tree', head);
  const staged = git('write-tree');
  git('add', '-A');
  const tree = git('write-tree');
  rmSync(index);
  return { head, staged, tree, git };
}

// Enumerate trees, never commit ancestry. Even the first transfer must not
// include earlier revisions of files that are no longer in the checkout.
function upload(root: string, dir: string, ssh: string[], head: string, trees: string[], base: string) {
  const objects = execFileSync('git', ['rev-list', '--objects', '--no-object-names', ...trees], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 << 20,
  });
  const known = new Set(
    execFileSync(
      'ssh',
      [...ssh, 'cd vibench-remote/repo.git && git cat-file --batch-all-objects --batch-check="%(objectname)"'],
      { encoding: 'utf8', maxBuffer: 32 << 20 },
    ).split('\n'),
  );
  const missing = [head, base, ...objects.split('\n')].filter((oid) => oid && !known.has(oid));
  if (!missing.length) return;
  const file = join(dir, 'snapshot.pack');
  const fd = openSync(file, 'w+', 0o600);
  try {
    execFileSync('git', ['pack-objects', '--stdout', '--no-reuse-delta', '--window=0'], {
      cwd: root,
      input: missing.join('\n') + '\n',
      stdio: ['pipe', fd, 'inherit'],
    });
  } finally {
    closeSync(fd);
  }
  const input = openSync(file, 'r');
  try {
    execFileSync('ssh', [...ssh, 'cd vibench-remote/repo.git && git index-pack --stdin'], {
      stdio: [input, 'ignore', 'inherit'],
    });
  } finally {
    closeSync(input);
    rmSync(file);
  }
}

function download(ssh: string[], id: string, dir: string) {
  const archive = join(dir, 'results.tar');
  const fd = openSync(archive, 'w', 0o600);
  try {
    execFileSync('ssh', [...ssh, 'cd vibench-remote/logs/' + id + ' && tar -cf - .'], {
      stdio: ['ignore', fd, 'inherit'],
    });
  } finally {
    closeSync(fd);
  }
  execFileSync('tar', ['-xf', archive, '-C', dir]);
  rmSync(archive);
}

export type RemoteGroup = {
  root: string;
  group: string;
  /** What `--changed` compares with; null runs the whole group. */
  base: string | null;
  /** Also what passed there before on the same code. */
  fresh: boolean;
  /** The command as it was typed, to run again. */
  command: string;
  pollMs?: number;
};

async function send(link: Connection, { root, group, base: named, fresh, pollMs = 60_000 }: RemoteGroup): Promise<number> {
  await untilOpen(link, pollMs);
  await link.run('prepare');
  const id = randomUUID();
  const dir = join(root, 'tmp/test-runs/remote-' + id);
  mkdirSync(dir, { recursive: true });
  const start = Date.now();
  const { git, head, tree, staged } = snapshot(root, dir);
  const headTree = git('rev-parse', head + '^{tree}');
  const baseTree = named ? git('rev-parse', '--verify', '--end-of-options', named + '^{tree}') : headTree;
  const base = baseTree === headTree ? head : git('commit-tree', baseTree, '-m', 'remote comparison');
  upload(root, dir, link.ssh, head, [headTree, tree, staged, baseTree], base);
  await link.run('run', id, group, named === null ? '' : base, head, staged, tree, fresh ? '1' : '');
  download(link.ssh, id, dir);
  const result = Number(readFileSync(join(dir, 'exit'), 'utf8'));
  console.log('本机日志和截图', dir);
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' });
  for (const log of files.filter((file) => /(^|\/)tmp\/test-runs\/[^/]+\.log$/.test(file)).sort()) console.log(`  ${log}`);
  try {
    const after = snapshot(root, dir);
    if (after.tree !== tree || after.head !== head || after.staged !== staged)
      console.warn('代码已变化，这次验证的是 ' + Math.ceil((Date.now() - start) / 60000) + ' 分钟前的代码。');
  } catch {
    console.warn('测试已结束，未能核对当前工作区是否仍与快照一致。');
  }
  return result;
}

/** Connects, and gives the exit code: 130 after an interruption, 75 when it failed, once `explain` has said so. */
async function connected(
  host: string,
  use: (link: Connection) => Promise<number>,
  explain: (error: Error) => void,
): Promise<number> {
  let link: Connection | undefined;
  try {
    link = connect(host);
    return await use(link);
  } catch (error) {
    if (link?.signal.aborted) return 130;
    explain(error as Error);
    return 75;
  } finally {
    link?.close();
  }
}

/** Runs a group on the test machine and gives its exit code; 75 is no result, 130 an interruption. */
export async function runRemote(host: string, group: RemoteGroup): Promise<number> {
  process.env.GIT_NO_REPLACE_OBJECTS = '1';
  const { base, root, command } = group;
  if (
    base !== null &&
    spawnSync('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', base + '^{tree}'], { cwd: root }).status
  ) {
    console.error(`没有测试结果。--changed 的基准 ${base} 不是本地的提交`);
    return 75;
  }
  return connected(
    host,
    (link) => send(link, group),
    (error) => {
      console.error(error.message);
      console.error(
        error instanceof Closed
          ? `没有测试结果。测试机 ${time(OPENS)} 开始接单，${time(OPENS)} 后重跑这条命令：${command}`
          : '没有测试结果。等测试机恢复后重跑；急用先问用户，同意后加 --local',
      );
    },
  );
}

/** `pnpm test status`: what runs and waits there. `pnpm test clean`: deletes everything of ours there. */
export function remoteAdmin(host: string, mode: 'status' | 'clean'): Promise<number> {
  return connected(
    host,
    async (link) => {
      await link.run(mode);
      return 0;
    },
    (error) => console.error(error.message),
  );
}
