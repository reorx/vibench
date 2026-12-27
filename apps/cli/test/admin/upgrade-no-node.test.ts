// A version directory without node/ (the version that drops Node, kb/plans/2026-12-07-runtime-layering/
// server-on-bun.md「升级的过渡」): whatever touches the database runs that version's own `bin/vibench __db-tools`,
// a version with node/ keeps running its Node. The package's bin/vibench stands in, recording each call
// (support/fake-package.ts, `node: false`); the services are in this process, the database's tools are not.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { readDb, serverStarts, testRuntime } from './support/fake-package.ts';
import { healthy, type HostOptions } from './support/host.ts';
import { instantInstalled } from './support/instant.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-nn-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const B = '0.16.0-local.202611130002';

/**
 * An installed host that records both ways of running a database tool: `stand` is what the bin/vibench of a
 * package without node/ was asked, `nodes` is whose Node ran something. Versions are named relative to the
 * home, with the temporary folder of an upgrade as `versions/.incoming`; times and pids are blanked.
 */
async function watchedHost(options: HostOptions = {}) {
  const host = await instantInstalled(root(), { ...options, ownDbTools: true });
  const plain = (text: string) =>
    text
      .replaceAll(`${host.home}/`, '')
      .replace(/\.incoming-\d+/g, '.incoming')
      .replace(/precheck-\d+/g, 'precheck')
      .replace(/127\.0\.0\.1_\d+/g, '<server>')
      .replace(/\d{8}T\d{6}\.\d{3}Z/g, '<time>');
  const nodes: string[] = [];
  host.ctx.runtime = {
    ...testRuntime,
    node: (versionDir) => (nodes.push(plain(relative(host.home, versionDir))), testRuntime.node(versionDir)),
  };
  let read = 0;
  /** The stand-in's calls since the last time this was asked. */
  const stand = (): string[] => {
    const lines = existsSync(host.a.calls) ? readFileSync(host.a.calls, 'utf8').split('\n').filter(Boolean) : [];
    const fresh = lines.slice(read).map(plain);
    read = lines.length;
    return fresh;
  };
  return { ...host, nodes, stand };
}

const A = 'versions/0.16.0-local.202611130001';
const asks = (version: string, what: string) => `${version}/bin/vibench ${what}`;
const MIGRATIONS = 'migrations data/vibench.sqlite';
const PRECHECK = 'snapshot data/vibench.sqlite run/precheck';
const STORE = 'device-migrations dispatcher/dsp_host@<server>/sessions.sqlite';
const REHEARSAL = 'migrate-check run/precheck/vibench.sqlite --migrations versions/.incoming/package/server/drizzle';

describe('a version without node/', () => {
  test('from a version with Node: the rehearsal runs the new program, the rest the old Node; and back again', async () => {
    const host = await watchedHost();
    try {
      const b = host.build({ version: B, migrations: 3, node: false });
      await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
      const { paths } = host.ctx;
      expect(readlinkSync(paths.current)).toBe(`versions/${B}`);
      expect(existsSync(join(paths.current, 'node'))).toBe(false);
      expect(host.stand()).toEqual([asks('versions/.incoming/package', REHEARSAL)]);
      // The migration count, the rehearsal's copy, the upgrade's snapshot and the count of the device store: all A's own Node.
      expect(host.nodes).toEqual([A, A, A, A]);
      expect(await healthy(host.ctx)).toBe(true);
      // service-run starts the new version's Server from its bin/vibench (childCommand).
      expect(serverStarts(host.home).map((start) => start.via)).toEqual(['node', `${host.home}/current/bin/vibench __server`]);

      host.nodes.length = 0;
      await rollback(host.ctx, { yes: true });
      expect(readlinkSync(paths.current)).toBe(A);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      // The checks before the rollback, the copies of the database and the store it leaves, the sessions A does not
      // know, then the Projects whose coordinator.yaml is turned back, all by B's own program.
      expect(host.stand()).toEqual([
        asks(`versions/${B}`, MIGRATIONS),
        asks(`versions/${B}`, STORE),
        asks(`versions/${B}`, 'snapshot data/vibench.sqlite backups/before-rollback-<time>'),
        asks(`versions/${B}`, STORE),
        asks(`versions/${B}`, 'end-device-sessions dispatcher/dsp_host@<server>/sessions.sqlite pi'),
        asks(`versions/${B}`, 'project-paths backups/before-rollback-<time>/vibench.sqlite dsp_host'),
      ]);
      expect(host.nodes).toEqual([]);
      // Back on A, which carries node/: its Server is its Node again.
      expect(serverStarts(host.home).at(-1)?.via).toBe('node');
    } finally {
      await host.services.stopAll();
    }
  });

  test('between two versions without Node: each is asked about itself, no Node at all', async () => {
    const host = await watchedHost({ installed: { node: false } });
    try {
      const b = host.build({ version: B, migrations: 3, node: false });
      await upgrade(host.ctx, { from: b.archive, yes: true, force: false });
      expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
      expect(host.stand()).toEqual([
        asks(A, MIGRATIONS),
        asks(A, PRECHECK),
        asks('versions/.incoming/package', REHEARSAL),
        asks(A, `snapshot data/vibench.sqlite backups/<time>-${host.a.version}`),
        asks(A, STORE),
      ]);
      expect(host.nodes).toEqual([]);
      const via = `${host.home}/current/bin/vibench __server`;
      expect(serverStarts(host.home).map((start) => start.via)).toEqual([via, via]);
    } finally {
      await host.services.stopAll();
    }
  });

  test("a failed upgrade reads the migrations with the old version's program before putting the snapshot back", async () => {
    const host = await watchedHost({ installed: { node: false } });
    try {
      const b = host.build({ version: B, migrations: 3, start: 'migrate-then-exit', node: false });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow('已退回');
      expect(readlinkSync(host.ctx.paths.current)).toBe(A);
      expect(readDb(host.home)).toEqual({ migrations: 2, rows: ['a', 'b'] });
      expect(host.stand().at(-1)).toBe(asks(A, MIGRATIONS));
      expect(host.nodes).toEqual([]);
    } finally {
      await host.services.stopAll();
    }
  });

  test('a rehearsal the new program fails: refused with its reason before anything stops', async () => {
    const host = await watchedHost();
    try {
      const b = host.build({ version: B, migrations: 3, brokenMigration: true, node: false });
      await expect(upgrade(host.ctx, { from: b.archive, yes: true, force: false })).rejects.toThrow(
        /在库的拷贝上演练新版本的迁移失败（退出码 1）：.*_broken: no such table/,
      );
      const { paths } = host.ctx;
      expect(host.stand()).toEqual([asks('versions/.incoming/package', REHEARSAL)]);
      expect(readlinkSync(paths.current)).toBe(A);
      expect(readdirSync(paths.versions)).toEqual([host.a.version]);
      expect(readdirSync(paths.run).filter((name) => name.startsWith('precheck'))).toEqual([]);
      expect(existsSync(paths.upgrade)).toBe(false);
      expect(existsSync(paths.backups)).toBe(false);
      expect(host.services.starts).toEqual({ server: 1, dispatcher: 1 });
      expect(host.io.stderr).not.toContain('会停掉 Dispatcher');
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  });
});
