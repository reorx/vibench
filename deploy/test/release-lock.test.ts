// deploy/release/lock.ts: with real processes, because it is about who is still there.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Busy, LOCK_TOKEN, releaseLock } from '../release/lock.ts';
import { scratch } from './release-fixture.ts';

const script = resolve(import.meta.dirname, '../release/lock.ts');
const SHA = 'a'.repeat(40);

test('the second one stops and is told who has it; released, it is free again', (t) => {
  const folder = scratch(t, 'lock-');
  const { acquire, release, owner } = releaseLock(folder);
  const token = acquire('./deploy_all.sh 公开 1.4.0', SHA);
  assert.throws(() => acquire('pnpm release public 1.4.0', SHA), (error: Error) => {
    assert.ok(error instanceof Busy);
    assert.match(error.message, /deploy_all\.sh 公开 1\.4\.0（提交 aaaaaaaaa，进程 \d+，2/);
    return true;
  });
  release('another token');
  assert.equal(owner()?.token, token);
  release(token);
  assert.deepEqual(readdirSync(folder), [], 'nothing stays');
  release(acquire('again', SHA));
});

test('taken over when the process is gone, or another one has its number', async (t) => {
  const folder = scratch(t, 'lock-');
  const { acquire, release, owner } = releaseLock(folder);
  const other = spawn('/bin/cat', { stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => other.kill('SIGKILL'));
  await once(other, 'spawn');
  acquire('one', SHA, other.pid);
  assert.throws(() => acquire('two', SHA), Busy);
  other.kill('SIGKILL');
  await once(other, 'exit');
  const second = acquire('two', SHA);
  assert.equal(owner()?.what, 'two');
  release(second);

  acquire('three', SHA);
  const file = join(folder, 'lock/owner.json');
  const mine = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...mine, started: 'Mon Jan  1 00:00:00 2024' }));
  acquire('four', SHA);
  assert.equal(owner()?.what, 'four');
});

test('of many that find a dead owner at the same time, one gets it', async (t) => {
  const folder = scratch(t, 'lock-');
  const at = join(folder, 'tmp/deploy-all/lock');
  mkdirSync(at, { recursive: true });
  const gone = { what: 'gone', commit: SHA, pid: 999_999, started: 'x', since: 'x', token: 'gone' };
  writeFileSync(join(at, 'owner.json'), JSON.stringify(gone));
  // They hold it for this test's process, which is there to the end.
  const args = [script, 'acquire', String(process.pid), SHA];
  const all = await Promise.all(
    Array.from({ length: 8 }, async (_, i) => {
      const child = spawn(process.execPath, [...args, 'number ' + i], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] });
      const [text, said] = [child.stdout, child.stderr].map((stream) => stream.setEncoding('utf8').toArray());
      const [status] = await once(child, 'exit');
      return { status, token: (await text).join('').trim(), said: (await said).join('') };
    }),
  );
  const won = all.filter(({ status }) => status === 0);
  assert.equal(won.length, 1, JSON.stringify(all));
  for (const { status, said } of all) if (status) assert.match(said, /已经有一次发布在进行：number \d/);
  assert.equal(JSON.parse(readFileSync(join(at, 'owner.json'), 'utf8')).token, won[0].token);
  assert.equal(spawnSync(process.execPath, [script, 'release', won[0].token], { cwd: folder }).status, 0);
  assert.equal(releaseLock(join(folder, 'tmp/deploy-all')).owner(), undefined);
});

test('a program the owner starts runs under its lock; one with an old token does not', async (t) => {
  const { acquire, release, hold } = releaseLock(scratch(t, 'lock-'));
  t.after(() => delete process.env[LOCK_TOKEN]);
  const token = acquire('the script', SHA);
  process.env[LOCK_TOKEN] = token;
  assert.equal(await hold('inside', SHA, async () => 1), 1);
  assert.throws(() => acquire('still taken', SHA), Busy);
  release(token);
  const next = acquire('somebody else', SHA);
  await assert.rejects(hold('inside', SHA, async () => 1), Busy);
  release(next);
  await assert.rejects(hold('fails', SHA, async () => Promise.reject(Error('failed'))), /failed/);
  release(acquire('free after a failure', SHA));
});
