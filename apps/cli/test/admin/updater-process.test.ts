// The updater as real processes: `vibench __update` as the Server runs it, a launchctl that really runs the job
// (support/supervise.ts), curl, SIGKILL. What each case leads to is in updater.test.ts; here it is that the parts find each
// other, that a download goes when it is cancelled or killed, and what the job is given.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminPaths } from '../../src/admin/home.ts';
import { readUpdate, type UpdateFile } from '../../src/admin/progress.ts';
import { waitFor } from '../../src/admin/services.ts';
import { fakeLaunchctlEnv } from './support/context.ts';
import { buildPackage, installFake, writeTestConfig } from './support/fake-package.ts';
import { releaseSite } from './support/release-site.ts';
import { run, tempDir } from '../support/run.ts';

const work = tempDir('vb-updp-');
afterAll(() => work.remove());
let count = 0;

/** What a Server has in its environment and an updater must not get. */
const SERVER_ENV = { VIBENCH_AGENT_KEY: 'secret-1', VIBENCH_DISPATCHER_SECRET: 'secret-2', VIBENCH_INSTALL_ROOT: '/x' };

async function host() {
  const root = join(work.path, String(++count));
  const home = join(root, 'h');
  mkdirSync(root);
  const packages = join(root, 'p');
  installFake(home, buildPackage(packages, { version: '1.3.1', migrations: 2, updater: true }));
  const site = releaseSite();
  const next = buildPackage(packages, { version: '1.4.0', migrations: 2 });
  site.offer(next);
  writeTestConfig(home, [1, 2], { 'update.manifest_url': `${site.url}release.json` });
  const env: Record<string, string> = {
    HOME: join(root, 'user'),
    PATH: process.env.PATH!,
    VIBENCH_HOME: home,
    FAKE_LAUNCHCTL_RUNS: `${process.execPath} ${join(import.meta.dirname, 'support/supervise.ts')}`,
    ...fakeLaunchctlEnv(root),
  };
  mkdirSync(env.HOME!);
  const paths = adminPaths(home);
  const update = async (args: string[], more: Record<string, string> = {}) => {
    const said = await run(['__update', ...args], { ...env, ...more });
    if (said.code !== 0 || said.stderr) throw new Error(`${said.code} ${said.stderr}`);
    return JSON.parse(said.stdout) as { ok: boolean; id?: string; code?: string };
  };
  const get: (args: string[]) => Promise<object> = update;
  const until = async (what: (told: UpdateFile | undefined) => boolean) => {
    if (!(await waitFor(async () => what(readUpdate(paths)), 15, 20)))
      throw new Error(`still ${JSON.stringify(readUpdate(paths))}`);
    return readUpdate(paths)!;
  };
  return {
    paths,
    site,
    update,
    get,
    until,
    left: () => [
      ...readdirSync(paths.versions).filter((name) => name.startsWith('.')),
      ...readdirSync(paths.run).filter((name) => /^(download|precheck)-/.test(name)),
    ],
    end: async () => {
      await run(['__update', 'cancel'], env);
      Bun.spawnSync([env.VIBENCH_LAUNCHCTL!, 'bootout', 'gui/1/com.vibench.updater'], { env });
      site.stop();
    },
  };
}

/** Half of the package comes, then nothing; `gone` once nobody waits for the rest. */
function stall(site: ReturnType<typeof releaseSite>) {
  const seen = { asked: false, gone: false };
  site.answer = (request, body) => {
    seen.asked = true;
    request.signal.addEventListener('abort', () => (seen.gone = true));
    const half = new ReadableStream<Uint8Array>({
      start: (stream) => stream.enqueue(body.slice(0, body.length >> 1)),
      cancel: () => void (seen.gone = true),
    });
    return new Response(half);
  };
  return seen;
}

const downloading = (seen: { asked: boolean }) => (told: UpdateFile | undefined) => seen.asked && told?.pid !== undefined;

test.concurrent('killed in the middle of a download: started again, it says so, and nothing of it is left', async () => {
  const { paths, site, update, until, left, end } = await host();
  try {
    const seen = stall(site);
    expect(await update(['start', 'download', '--expect', '1.4.0'], SERVER_ENV)).toEqual({ ok: true, id: expect.any(String) });
    const { pid } = await until(downloading(seen));
    process.kill(pid!, 'SIGKILL');
    const told = await until((now) => now?.state !== 'running');
    expect(told).toMatchObject({ state: 'failed', failure: { code: 'crashed', outcome: 'unchanged' } });
    expect(await waitFor(async () => readFileSync(told.log!, 'utf8').endsWith('DONE 1\n'), 5, 20)).toBe(true);
    expect(left()).toEqual([]);
    // The job knows its home and where launchctl is, and none of what the Server has.
    const env = readFileSync(join(paths.run, 'env'), 'utf8');
    expect(env).toContain(`VIBENCH_HOME=${paths.root}\n`);
    expect(env).not.toMatch(/secret-|VIBENCH_INSTALL_ROOT|VIBENCH_AGENT_KEY/);
  } finally {
    await end();
  }
}, 30_000);

test.concurrent('cancelled in the middle of a download: it ends, with the connection, and nothing of it is left', async () => {
  const { paths, site, update, until, left, end } = await host();
  try {
    const seen = stall(site);
    await update(['start', 'download', '--expect', '1.4.0']);
    const { pid } = await until(downloading(seen));
    expect(await update(['cancel'])).toEqual({ ok: true });
    expect(readUpdate(paths)).toMatchObject({ state: 'cancelled', failure: null });
    expect(() => process.kill(pid!, 0)).toThrow();
    expect(await waitFor(async () => seen.gone, 5, 20)).toBe(true);
    expect(left()).toEqual([]);
    expect(existsSync(paths.lock)).toBe(false);
    expect(await update(['cancel'])).toMatchObject({ ok: false, code: 'not_running' });
  } finally {
    await end();
  }
}, 30_000);

test.concurrent('a package nobody signed: refused by the real codesign before any of it runs', async () => {
  const { site, update, until, left, end } = await host();
  try {
    await update(['start', 'download', '--expect', '1.4.0']);
    const told = await until((now) => now?.state !== 'running');
    expect(told).toMatchObject({ state: 'failed', failure: { code: 'verify', message: '已经删掉。什么都没动，还是 1.3.1。' } });
    expect(site.downloads()).toBe(1);
    expect(left()).toEqual([]);
  } finally {
    await end();
  }
}, 30_000);

test.concurrent('get: the two small files of a release for the Server, while the lock is taken, and nothing is written', async () => {
  const { paths, site, get, end } = await host();
  try {
    const files = () => readdirSync(paths.root, { recursive: true }).sort();
    mkdirSync(paths.run, { recursive: true });
    writeFileSync(paths.lock, `${process.pid}\n`);
    const before = files();
    const release = await get(['get', 'release']);
    expect(release).toEqual({ ok: true, text: JSON.stringify(site.manifest), way: '直连' });
    expect(await get(['get', 'devices', '1.4.0', 'linux-x64'])).toEqual({ ok: true, text: null, way: '直连' });
    site.attached.push('vibench-devices-1.4.0-linux-x64.json');
    expect(await get(['get', 'devices', '1.4.0', 'linux-x64'])).toEqual({ ok: true, text: '{}', way: '直连' });
    site.offer(undefined);
    expect(await get(['get', 'release'])).toEqual({ ok: false, message: '直连：HTTP 503' });
    expect(files()).toEqual(before);
  } finally {
    await end();
  }
}, 30_000);

test('nothing but the listed words is an entry, and the home is always said', async () => {
  const home = join(work.path, 'none');
  mkdirSync(home);
  writeFileSync(join(home, 'mine'), '');
  const env = { HOME: home, VIBENCH_HOME: join(home, 'h') };
  const wrong = [
    [],
    ['start'],
    ['start', 'download'],
    ['start', 'download', '--expect', '../1.4.0'],
    ['start', 'download', '--expect', '1.4.0', '--from', '/tmp/x'],
    ['start', 'upgrade', '--expect', '1.4.0'],
    ['run', 'download'],
    ['cancel', 'x'],
    ['get'],
    ['get', 'release', 'https://example.org/release.json'],
    ['get', 'https://example.org/release.json'],
    ['get', 'devices'],
    ['get', 'devices', '1.4.0'],
    ['get', 'devices', '../1.4.0', 'linux-x64'],
    ['get', 'devices', '1.4.0', '../linux-x64'],
    ['get', 'devices', '1.4.0', 'linux-x64', 'x'],
  ];
  for (const args of wrong) {
    const said = await run(['__update', ...args], env);
    expect({ args, code: said.code, stdout: said.stdout, usage: said.stderr.includes('用法：') }).toEqual({
      args,
      code: 1,
      stdout: '',
      usage: true,
    });
  }
  expect(await run(['__update', 'probe'], env)).toEqual({ code: 0, stdout: '', stderr: '' });
  const nowhere = await run(['__update', 'cancel'], { HOME: home });
  expect(nowhere).toMatchObject({ code: 1, stdout: '' });
  expect((await run(['__update', 'cancel'], env)).stderr).toContain('不是安装版的目录');
  expect(readdirSync(home)).toEqual(['mine']);
}, 30_000);
