// run/vibench.lock: who counts as holding it. After a power cut the pid in it may be another process by now, and a
// recovery that takes it for a running command never begins (kb/plans/2026-12-23-in-app-update/transaction.md T9c).
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adminPaths } from '../../src/admin/home.ts';
import { lockHeld, withLock } from '../../src/admin/state.ts';
import { tempDir } from '../support/run.ts';

const work = tempDir('vb-lock-');
afterAll(() => work.remove());
let count = 0;

/** A lock file with this text, written `ageSeconds` ago. */
function lockFile(text: string | undefined, ageSeconds = 0) {
  const paths = adminPaths(join(work.path, String(++count)));
  mkdirSync(paths.run, { recursive: true });
  if (text !== undefined) {
    writeFileSync(paths.lock, text);
    const at = Date.now() / 1000 - ageSeconds;
    utimesSync(paths.lock, at, at);
  }
  return paths;
}
const GONE = 2 ** 22 + 12345;
const DAY = 86_400;

describe('who holds the lock', () => {
  test.each<[string, string | undefined, number, boolean]>([
    ['no lock file', undefined, 0, false],
    ['a process that no longer runs', `${GONE}\n`, 0, false],
    ['a process that runs and was there before the file', `${process.pid}\n`, 0, true],
    ['a process that runs but was started after it', `${process.pid}\n`, DAY, false],
    ['an empty file, as a power cut leaves it', '', 0, false],
    ['something that is no pid', 'x\n', 0, false],
    // launchd: always there, started by root, which only ps can tell.
    ['a process of someone else, there before the file', '1\n', 0, true],
  ])('%s', async (_what, text, age, held) => {
    const paths = lockFile(text, age);
    expect(lockHeld(paths)).toBe(held);
    // Looking changes nothing.
    expect(existsSync(paths.lock) ? readFileSync(paths.lock, 'utf8') : undefined).toBe(text);
    // A command that wants it comes to the same answer.
    const taken = withLock(paths, async () => readFileSync(paths.lock, 'utf8'));
    if (held) await expect(taken).rejects.toThrow('正在运行');
    else expect(await taken).toBe(`${process.pid}\n`);
  });

  test('while a command runs it is held, and free after', async () => {
    const paths = lockFile(undefined);
    await withLock(paths, async () => expect(lockHeld(paths)).toBe(true));
    expect(lockHeld(paths)).toBe(false);
  });
});
