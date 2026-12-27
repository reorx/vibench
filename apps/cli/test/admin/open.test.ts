// `vibench open`: this Mac's own entrance by its port, for when the port is forgotten or the Portless name does not
// answer. Against the fake Server of an installed host; the browser is a recorded `/usr/bin/open`.
import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { runAdmin } from '../../src/admin/cli.ts';
import { writeMarker } from '../../src/admin/state.ts';
import { fixedSystem } from './support/context.ts';
import { failureOf, installedHost, type HostOptions } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-open-');
/** Stopped at the end, not in the tests: one that fails would leave its services running. */
const hosts: Array<Awaited<ReturnType<typeof installedHost>>> = [];
afterAll(async () => {
  await Promise.all(hosts.map((made) => made.services.stopAll()));
  work.remove();
});
let count = 0;

/** An installed host whose `/usr/bin/open` answers `code` for any address, and `vibench open` on it. */
async function host(options: HostOptions = {}, code = 0) {
  const system = fixedSystem();
  const opened: string[] = [];
  system.run = (command) => {
    if (command[0] === '/usr/bin/open') opened.push(command.slice(1).join(' '));
    return { code, stdout: '' };
  };
  const made = await installedHost(join(work.path, String(++count)), { system, ...options });
  hosts.push(made);
  const sources = { env: made.ctx.env, osHome: made.osHome, execPath: process.execPath, compiled: false };
  const open = () =>
    runAdmin(['open'], { ...sources, env: { ...sources.env, VIBENCH_HOME: made.home } }, () => made.ctx);
  return { ...made, opened, open, address: `http://127.0.0.1:${made.ports[1]}` };
}

describe.concurrent('vibench open', () => {
  test('opens the port itself, not the Portless name, and says the address', async () => {
    const h = await host({ config: { 'portless.name': 'my-mac', 'server.secure_cookie': 'true' } });
    expect(await h.open()).toBe(0);
    expect(h.opened).toEqual([h.address]);
    expect(h.io.stdout).toContain(`已经在浏览器里打开：${h.address}\n`);
    // Safari keeps no Secure cookie from an http address, so it cannot sign in there.
    expect(h.io.stdout).toContain('Safari 在这个地址上登录不了');
    expect(h.io.stdout).toContain('https://my-mac.localhost');
  }, 30_000);

  test('without a Secure cookie Safari works too: nothing about it', async () => {
    const h = await host({ config: { 'server.secure_cookie': 'false' } });
    expect(await h.open()).toBe(0);
    expect(h.io.stdout).toBe(`已经在浏览器里打开：${h.address}\n`);
  }, 30_000);

  test('over SSH, or when the browser does not open, the address alone', async () => {
    const ssh = await host({ env: { SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' } });
    expect(await ssh.open()).toBe(0);
    expect(ssh.opened).toEqual([]);
    expect(ssh.io.stdout).toContain(`在这台 Mac 的浏览器里打开：${ssh.address}\n`);

    const failed = await host({}, 1);
    expect(await failed.open()).toBe(0);
    expect(failed.io.stdout).toContain(`在这台 Mac 的浏览器里打开：${failed.address}\n`);
  }, 30_000);

  test('goes on with a warning while an upgrade is cut short', async () => {
    const h = await host();
    writeMarker(h.ctx.paths, {
      kind: 'upgrade',
      from: '0.16.0-local.202611130001',
      to: '0.16.0-local.202611130002',
      previous: null,
      phase: 'switching',
      snapshot: null,
      snapshotMigrations: null,
      createdVersion: true,
      startedAt: '2026-11-13T12:00:00.000Z',
    });
    expect(await h.open()).toBe(0);
    expect(h.opened).toEqual([h.address]);
    expect(h.io.stderr).toContain('注意：上次的升级');
  }, 30_000);

  test('a Server that does not answer: no dead page, the address and where to look', async () => {
    const h = await host({ running: false });
    const { openCommand } = await import('../../src/admin/open.ts');
    expect((await failureOf(openCommand(h.ctx))).message).toContain(
      `Vibench 的网页没有响应（${h.address}），没有打开浏览器。运行 ~/.vibench/bin/vibench status 看后台服务，运行 ~/.vibench/bin/vibench logs server 看报错`,
    );
    expect(h.opened).toEqual([]);
    expect(await h.open()).toBe(1);
  }, 30_000);
});
