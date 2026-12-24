// `vibench upgrade --from` and the device programs next to the package (kb/plans/2026-12-22-device-pack.md, D4): only
// a locally built package has them there. They are checked with the services still running, go to
// device-binaries/<version>/ and leave with their version.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as release from '../../../../deploy/release/devices.ts';
import { parseDevices } from '../../src/admin/devices.ts';
import { listFiles } from '../../src/admin/package.ts';
import { rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import type { FakePackage } from './support/fake-package.ts';
import { healthy, installedHost } from './support/host.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-dev-');
afterAll(() => work.remove());
let count = 0;
const root = () => join(work.path, String(++count));

const B = '0.16.0-local.202611130002';
const C = '0.16.0-local.202611130003';
const PROGRAMS = [
  'darwin-x64/vibench',
  'darwin-x64/vibench-dispatcher',
  'linux-arm64/vibench',
  'linux-arm64/vibench-dispatcher',
  'linux-x64/vibench',
  'linux-x64/vibench-dispatcher',
];
type Host = Awaited<ReturnType<typeof installedHost>>;

const placed = (host: Host) =>
  existsSync(host.ctx.paths.deviceBinaries) ? listFiles(host.ctx.paths.deviceBinaries) : [];
const of = (version: string, paths = PROGRAMS) => paths.map((path) => `${version}/${path}`);
const install = (host: Host, pkg: FakePackage, force = false) =>
  upgrade(host.ctx, { from: pkg.archive, yes: true, force });

describe.concurrent('upgrade --from with device programs next to the package', () => {
  test('puts them under the new version, for the Server it starts; a rollback leaves both versions theirs', async () => {
    const host = await installedHost(root());
    try {
      const b = host.build({ version: B, devices: true });
      await install(host, b);
      expect(placed(host)).toEqual(of(B));
      for (const path of PROGRAMS) {
        const file = join(host.ctx.paths.deviceBinaries, B, path);
        expect(readFileSync(file)).toEqual(readFileSync(b.devices[path]!));
        expect(statSync(file).mode & 0o777).toBe(0o755);
      }
      expect(host.io.stdout).toContain('设备程序：darwin-x64、linux-arm64、linux-x64');

      await install(host, host.build({ version: C, devices: true }));
      expect(placed(host)).toEqual([...of(B), ...of(C)]);
      await rollback(host.ctx, { yes: true });
      expect(placed(host)).toEqual([...of(B), ...of(C)]);
      expect(await healthy(host.ctx)).toBe(true);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('one that is not what devices.json says: refused with nothing stopped or changed', async () => {
    const host = await installedHost(root());
    try {
      const b = host.build({ version: B, devices: true });
      const before = listFiles(host.ctx.paths.versions);
      for (const [path, file] of Object.entries(b.devices)) {
        const bytes = readFileSync(file);
        const changed = Buffer.from(bytes);
        changed[0]! ^= 1;
        writeFileSync(file, changed);
        await expect(install(host, b)).rejects.toThrow(new RegExp(`${file.split('/').at(-1)}.*SHA-256`));
        writeFileSync(file, bytes);
        // Half of a platform is a copy that went wrong.
        renameSync(file, file + '.away');
        await expect(install(host, b)).rejects.toThrow(new RegExp(`${path.split('/')[0]}.*${file.split('/').at(-1)}`));
        renameSync(file + '.away', file);
      }
      expect(listFiles(host.ctx.paths.versions)).toEqual(before);
      expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
      expect(existsSync(host.ctx.paths.deviceBinaries)).toBe(false);
      expect(host.services.starts).toEqual({ server: 1, dispatcher: 1 });
      expect(existsSync(host.ctx.paths.upgrade)).toBe(false);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('none next to it, or none of one platform: upgrades with what is there', async () => {
    const host = await installedHost(root(), { running: false });
    rmSync(host.ctx.paths.dispatcherToml);
    try {
      const b = host.build({ version: B, devices: true });
      for (const file of Object.values(b.devices)) rmSync(file);
      await install(host, b);
      expect(existsSync(host.ctx.paths.deviceBinaries)).toBe(false);
      expect(host.io.stdout).not.toContain('设备程序');

      const c = host.build({ version: C, devices: true });
      for (const [path, file] of Object.entries(c.devices)) if (path.startsWith('linux-arm64/')) rmSync(file);
      await install(host, c);
      expect(placed(host)).toEqual(of(C, PROGRAMS.filter((path) => !path.startsWith('linux-arm64/'))));
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('the version installed already, with --force: brings the ones it did not have, and keeps the ones it has', async () => {
    const host = await installedHost(root(), { running: false, installed: { devices: true } });
    rmSync(host.ctx.paths.dispatcherToml);
    try {
      // As install.sh, or a `vibench upgrade` from before there were any, leaves it.
      expect(placed(host)).toEqual([]);
      await install(host, host.a, true);
      expect(placed(host)).toEqual(of(host.a.version));
      for (const file of Object.values(host.a.devices)) rmSync(file);
      await install(host, host.a, true);
      expect(placed(host)).toEqual(of(host.a.version));
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('an upgrade that is taken back takes them back too', async () => {
    const host = await installedHost(root(), { config: { 'service.health_seconds': '2' } });
    try {
      const b = host.build({ version: B, devices: true, start: 'exit' });
      await expect(install(host, b)).rejects.toThrow('已退回');
      expect(placed(host)).toEqual([]);
      expect(readdirSync(host.ctx.paths.versions)).toEqual([host.a.version]);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);

  test('they go when their version is cleaned up', async () => {
    const host = await installedHost(root(), { running: false, config: { 'service.keep_versions': '2' } });
    rmSync(host.ctx.paths.dispatcherToml);
    try {
      await install(host, host.build({ version: B, devices: true }));
      await install(host, host.build({ version: C, devices: true }));
      expect(placed(host)).toEqual([...of(B), ...of(C)]);
      const d = '0.16.0-local.202611130004';
      await install(host, host.build({ version: d }));
      expect(readdirSync(host.ctx.paths.versions).sort()).toEqual([C, d]);
      expect(placed(host)).toEqual(of(C));
      expect(host.io.stdout).toContain(`versions/${B}、device-binaries/${B}`);
    } finally {
      await host.services.stopAll();
    }
  }, 30_000);
});

test('devices.json reads as in the release scripts, but for a platform only a later version knows', () => {
  const read = (parse: (text: string) => { platforms: object }, text: string) => {
    try {
      return Object.keys(parse(text).platforms);
    } catch {
      return 'refused';
    }
  };
  const each = { sha256: 'a'.repeat(64), size: 1 };
  const both = { dispatcher: each, cli: each };
  const texts = [
    { schema: 1, platforms: { 'linux-x64': both } },
    { schema: 1, platforms: { 'linux-x64': both, 'linux-arm64': both } },
    { schema: 2, platforms: { 'linux-x64': both } },
    { schema: 1, platforms: {} },
    { schema: 1, platforms: [] },
    { schema: 1, platforms: null },
    { schema: 1 },
    null,
    [],
    { schema: 1, platforms: { '../x': both } },
    { schema: 1, platforms: { '': both } },
    { schema: 1, platforms: { 'linux-x64': null } },
    { schema: 1, platforms: { 'linux-x64': { cli: each } } },
    { schema: 1, platforms: { 'linux-x64': { ...both, server: each } } },
    ...[0, -1, 1.5, '1', null, undefined].map((size) => ({
      schema: 1,
      platforms: { 'linux-x64': { ...both, cli: { ...each, size } } },
    })),
    ...['A'.repeat(64), 'a'.repeat(63), 1, null, undefined].map((sha256) => ({
      schema: 1,
      platforms: { 'linux-x64': { ...both, dispatcher: { ...each, sha256 } } },
    })),
  ].map((value) => JSON.stringify(value));
  const answers = [...texts, '{'].map((text) => read(parseDevices, text));
  expect(answers).toEqual([...texts, '{'].map((text) => read(release.parseDevices, text)));
  expect(answers.filter((answer) => answer !== 'refused')).toHaveLength(2);

  const later = JSON.stringify({ schema: 1, platforms: { 'linux-riscv64': both } });
  expect(read(parseDevices, later)).toEqual(['linux-riscv64']);
});
