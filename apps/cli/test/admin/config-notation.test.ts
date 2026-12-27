// `vibench rollback` to a version that reads opus/high alone turns the coordinator.yaml files back, as the update turned
// them (kb/plans/2026-12-25-pi-support/notation.md「回滚」). How an entry is turned is tested with rewriteModels
// (packages/coordinator); here which files, when, and that nothing about them makes the rollback fail.
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { rewriteModels } from '@vibench/coordinator/rewrite-models';
import { toColon } from '@vibench/prompts';
import { COLON_MIGRATION } from '../../src/admin/config-notation.ts';
import { readMarker, readState } from '../../src/admin/state.ts';
import { recover, rollback } from '../../src/admin/upgrade.ts';
import { upgrade } from '../../src/admin/upgrade-command.ts';
import { tempDir } from '../support/run.ts';
import { buildPackage, readDb, writeDb, type FakePackage } from './support/fake-package.ts';
import { installedOnce, instantHost } from './support/instant.ts';

const work = tempDir('vb-notation-');
afterAll(() => work.remove());
let count = 0;

const A = '1.5.0-local.202612250001';
const B = '1.6.0-local.202612250002';
const C = '1.6.0-local.202612250003';
const old = buildPackage(join(work.path, 'a'), { version: A, migrations: 2, deviceMigrations: 4 });
const colon = buildPackage(join(work.path, 'b'), { version: B, migrations: 3, deviceMigrations: 4, colon: true });
const later = buildPackage(join(work.path, 'c'), { version: C, migrations: 3, deviceMigrations: 4, colon: true });
const withOld = installedOnce(join(work.path, 'with-old'), old);
const withColon = installedOnce(join(work.path, 'with-colon'), colon);

const SLASHES = `# 我的配置
version: 1
router: { models: [opus/high, "codex/sol/medium"] } # 先用 opus/high
worker:
  models:
    - 'sonnet/high'
    - agy/gemini-4-neon
roles:
  - name: review
    models: [ neon/HIGH , opus ]\r
`;
const COLONS = rewriteModels(SLASHES, toColon)!.text;

type Host = Awaited<ReturnType<typeof instantHost>>;
const hosts: Host[] = [];
afterEach(() => {
  for (const { services } of hosts.splice(0)) services.stopAll();
});

/** A Project on this Mac and one whose folder is gone; the coordinator.yaml of the first and the global one. */
async function prepared(installed: string, contents: string, answers: string[] = []) {
  const root = join(work.path, String(++count));
  const project = join(root, 'project');
  const db = { migrations: installed === withOld ? 2 : 3, rows: ['a'], projects: [project, join(root, 'gone')] };
  const host = await instantHost(root, installed, { db, store: { migrations: 4, rows: [] } }, { answers });
  hosts.push(host);
  const [global, own] = [configOf(host.osHome), configOf(project)];
  const write = (text: string) => [global, own].forEach((path) => writeFileSync(path, text));
  write(contents);
  return { host, root, project, global, own, write };
}

/** `next` installed over `installed`, and the files turned, as the new Server does it. */
async function updated(installed = withOld, next: FakePackage = colon) {
  const made = await prepared(installed, SLASHES);
  await upgrade(made.host.ctx, { from: next.archive, yes: true, force: false });
  made.write(COLONS);
  return made;
}

function configOf(dir: string): string {
  mkdirSync(join(dir, '.agents'), { recursive: true });
  return join(dir, '.agents', 'coordinator.yaml');
}
const back = (host: Host) => rollback(host.ctx, { yes: true });
const crashAt = (host: Host, place: string | undefined) =>
  void (host.ctx.hooks = place === undefined ? undefined : { phase: (at) => (at === place ? 'crash' : undefined) });
const text = (path: string) => readFileSync(path, 'utf8');
const expectOn = (host: Host, version: string) => {
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${version}`);
  expect(readState(host.ctx.paths).history.at(-1)).toMatchObject({ kind: 'rollback', to: version });
  expect(existsSync(host.ctx.paths.upgrade)).toBe(false);
  expect([...host.services.running].sort()).toEqual(['dispatcher', 'server']);
};

test('the global file and that of a Project are byte for byte what they were before the update', async () => {
  expect(COLONS).not.toBe(SLASHES);
  const { host, global, own } = await updated();
  chmodSync(own, 0o640);
  await back(host);
  expectOn(host, A);
  expect(text(global)).toBe(SLASHES);
  expect(text(own)).toBe(SLASHES);
  expect(statSync(own).mode & 0o777).toBe(0o640);
  expect(readdirSync(join(own, '..'))).toEqual(['coordinator.yaml']);
  expect(host.io.stdout).toContain(`${global}（4 处）`);
  expect(host.io.stdout).toContain(`${own}（4 处）`);
  expect(host.io.stderr).not.toContain('没有换好');
});

test('a Project added after the update counts, though the database goes back to one without it', async () => {
  const { host, root, own } = await updated();
  const added = join(root, 'added');
  const path = configOf(added);
  writeFileSync(path, COLONS);
  const db = readDb(host.home);
  writeDb(host.home, { ...db, projects: [...db.projects!, added] });
  await back(host);
  expect(readDb(host.home).projects).not.toContain(added);
  expect([text(path), text(own)]).toEqual([SLASHES, SLASHES]);
});

test('a version that reads the colon gets them as they are', async () => {
  const { host, global, own } = await updated(withColon, later);
  await back(host);
  expectOn(host, B);
  expect([text(global), text(own)]).toEqual([COLONS, COLONS]);
  expect(host.io.stdout).not.toContain('coordinator.yaml');
});

test('what was added since: pi/… stays, `opus: high` with a space is named', async () => {
  const { host, global, own } = await updated();
  writeFileSync(global, 'worker: { models: [pi/anthropic/claude-opus-5:high, opus:max] }\n');
  writeFileSync(own, 'worker:\n  models:\n    - opus: high\n    - sonnet:low\n');
  await back(host);
  expectOn(host, A);
  expect(text(global)).toBe('worker: { models: [pi/anthropic/claude-opus-5:high, opus/max] }\n');
  expect(text(own)).toBe('worker:\n  models:\n    - opus: high\n    - sonnet/low\n');
  expect(host.io.stderr).toContain(`${own}：冒号后面带空格的要自己改：opus: high`);
  expect(host.io.stderr).not.toContain(global);
});

test('files that cannot be turned are named and left alone, and the rollback goes through', async () => {
  const { host, root, project, global, own } = await updated();
  const paths = ['read-only', 'closed', 'not-yaml', 'linked'].map((name) => configOf(join(root, name)));
  const [readOnly, closed, notYaml, linked] = paths as [string, string, string, string];
  for (const path of [readOnly, closed]) writeFileSync(path, COLONS);
  writeFileSync(notYaml, 'worker: { models: [opus:high\n');
  // A link to a file kept elsewhere stays a link.
  writeFileSync(join(root, 'kept.yaml'), COLONS);
  symlinkSync(join(root, 'kept.yaml'), linked);
  chmodSync(readOnly, 0o400);
  chmodSync(closed, 0o000);
  const projects = [project, ...paths.map((path) => join(path, '..', '..'))];
  writeDb(host.home, { ...readDb(host.home), projects });
  await back(host);
  expectOn(host, A);
  expect(host.io.stderr).toContain(`${readOnly}：没有权限写`);
  expect(host.io.stderr).toContain(`${closed}：没有权限读`);
  expect(host.io.stderr).toContain(`${notYaml}：格式有错误`);
  chmodSync(closed, 0o600);
  expect([readOnly, closed].map(text)).toEqual([COLONS, COLONS]);
  expect(text(notYaml)).toBe('worker: { models: [opus:high\n');
  expect(readlinkSync(linked)).toBe(join(root, 'kept.yaml'));
  expect([global, own, linked].map(text)).toEqual([SLASHES, SLASHES, SLASHES]);
});

test('a read that waits for a permission nobody gives does not hold up the rollback', async () => {
  const { host, own } = await updated();
  // Nothing writes to the pipe: reading it does not come back, as behind the prompt of macOS.
  rmSync(own);
  expect(Bun.spawnSync(['/usr/bin/mkfifo', own]).exitCode).toBe(0);
  host.ctx.waits = { ...host.ctx.waits, readConfig: 50 };
  await back(host);
  expectOn(host, A);
  expect(host.io.stderr).toContain(`${own}：读它要先在系统弹窗里授权，没有等到`);
});

test('without the list of Projects the global file is turned, and it says so', async () => {
  const { host, global, own } = await updated();
  const tools = host.ctx.runtime.dbTools!;
  host.ctx.runtime.dbTools = (...args) => ({
    ...tools(...args),
    projectPaths: () => {
      throw new Error('database is locked');
    },
  });
  await back(host);
  expectOn(host, A);
  expect([text(global), text(own)]).toEqual([SLASHES, COLONS]);
  expect(host.io.stderr).toContain('读不到项目的名单（database is locked）');
});

test.each(['recorded', 'told', 'files-turned'])('killed in %s, the recovery turns them back', async (place) => {
  const { host, global, own } = await updated();
  crashAt(host, place);
  await expect(back(host)).rejects.toThrow(`interrupted at ${place}`);
  // Only what is still marked is gone on with.
  expect(readMarker(host.ctx.paths)).toMatchObject({ kind: 'rollback', from: B, to: A });
  crashAt(host, undefined);
  await recover(host.ctx);
  expectOn(host, A);
  expect([text(global), text(own)]).toEqual([SLASHES, SLASHES]);
});

test('killed before it is recorded, the rollback is undone: the new version keeps its colons', async () => {
  const { host, global, own } = await updated();
  crashAt(host, 'starting');
  await expect(back(host)).rejects.toThrow('interrupted at starting');
  crashAt(host, undefined);
  await recover(host.ctx);
  expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
  expect([text(global), text(own)]).toEqual([COLONS, COLONS]);
  expect(host.io.stderr).not.toContain('coordinator.yaml');
});

describe('an update that could not be undone at first: the new version has run and turned them', () => {
  async function inUse() {
    const made = await prepared(withOld, SLASHES, ['1']);
    const { host } = made;
    crashAt(host, 'starting');
    await expect(upgrade(host.ctx, { from: colon.archive, yes: true, force: false })).rejects.toThrow('starting');
    await host.services.start('server');
    await host.services.start('dispatcher');
    crashAt(host, undefined);
    const snapshot = join(host.home, readMarker(host.ctx.paths)!.snapshot!, 'vibench.sqlite');
    renameSync(snapshot, `${snapshot}.away`);
    await expect(recover(host.ctx)).rejects.toThrow('没有成功');
    renameSync(`${snapshot}.away`, snapshot);
    // Noted as failed, it holds the Server no longer (T9).
    made.write(COLONS);
    return made;
  }
  const expectOld = ({ host, global, own }: Awaited<ReturnType<typeof prepared>>) => {
    expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${A}`);
    expect(readdirSync(host.ctx.paths.versions)).toEqual([A]);
    expect(existsSync(host.ctx.paths.upgrade)).toBe(false);
    expect([text(global), text(own)]).toEqual([SLASHES, SLASHES]);
  };

  test('undone now, they are turned back before the old version starts', async () => {
    const made = await inUse();
    const { start } = made.host.services;
    const seen: string[] = [];
    made.host.services.start = async (service) => {
      seen.push(text(made.global));
      return start(service);
    };
    await recover(made.host.ctx);
    expectOld(made);
    expect(seen).toEqual([SLASHES, SLASHES]);
  });

  test.each(['reverting', 'switched-back', 'noted'])('killed in %s, and recovered once more', async (place) => {
    const made = await inUse();
    crashAt(made.host, place);
    await expect(recover(made.host.ctx)).rejects.toThrow(`interrupted at ${place}`);
    crashAt(made.host, undefined);
    await recover(made.host.ctx);
    expectOld(made);
    expect(made.host.io.stderr).not.toContain('读不到项目的名单');
  });

  test('when it fails again the new version goes on, with its colons', async () => {
    const { host, global, own } = await inUse();
    const snapshot = join(host.home, readMarker(host.ctx.paths)!.snapshot!, 'vibench.sqlite');
    renameSync(snapshot, `${snapshot}.away`);
    await expect(recover(host.ctx)).rejects.toThrow('没有成功');
    expect(readlinkSync(host.ctx.paths.current)).toBe(`versions/${B}`);
    expect([text(global), text(own)]).toEqual([COLONS, COLONS]);
  });
});

test('a real package has the migration that says it reads the colon', () => {
  const migrations = readdirSync(join(import.meta.dirname, '../../../server/drizzle'));
  expect(migrations.filter((name) => COLON_MIGRATION.test(name))).toHaveLength(1);
});
