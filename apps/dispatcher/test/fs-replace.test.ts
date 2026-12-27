import { afterAll, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fsReplace } from '../src/commands/fs.ts';

const root = mkdtempSync(join(tmpdir(), 'vibench-fs-replace-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let scenes = 0;
function scene() {
  const dir = join(root, String(++scenes));
  mkdirSync(dir);
  return dir;
}

const sha256 = (content: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(content).digest('hex');
const before = '# 说明\r\nmodels: [opus/high]\n';
const content = '# 说明\r\nmodels: [opus:high]\n';

/** A file with `before` in it, in a directory of its own. */
function settings() {
  const dir = scene();
  const path = join(dir, 'settings.yaml');
  writeFileSync(path, before);
  return { dir, path };
}

/** With a directory nothing can be made in. Its mode is put back, or the test's files could not be deleted. */
function closed<T>(dir: string, run: () => T): T {
  chmodSync(dir, 0o500);
  try {
    return run();
  } finally {
    chmodSync(dir, 0o700);
  }
}

function failure(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('it did not fail');
}

describe('fs.replace', () => {
  it('writes the text as it is and leaves nothing else behind', () => {
    const { dir, path } = settings();
    expect(fsReplace({ path, sha256: sha256(before), content })).toEqual({});
    expect(readFileSync(path, 'utf8')).toBe(content);
    expect(readdirSync(dir)).toEqual(['settings.yaml']);
  });

  it('leaves a file that has changed since as it is: file_changed', () => {
    const { dir, path } = settings();
    writeFileSync(path, 'mine');
    const { mtimeMs, ino } = statSync(path);
    expect(failure(() => fsReplace({ path, sha256: sha256(before), content }))).toMatchObject({ code: 'file_changed' });
    expect(readFileSync(path, 'utf8')).toBe('mine');
    expect(statSync(path)).toMatchObject({ mtimeMs, ino });
    expect(readdirSync(dir)).toEqual(['settings.yaml']);
  });

  it('compares the bytes, a byte order mark too', () => {
    const { path } = settings();
    writeFileSync(path, `\uFEFF${before}`);
    expect(failure(() => fsReplace({ path, sha256: sha256(before), content }))).toMatchObject({ code: 'file_changed' });
    fsReplace({ path, sha256: sha256(`\uFEFF${before}`), content: `\uFEFF${content}` });
    expect([...readFileSync(path).subarray(0, 4)]).toEqual([0xef, 0xbb, 0xbf, 0x23]);
  });

  it('makes no file: nothing there, or a link that leads nowhere, is path_not_found', () => {
    const dir = scene();
    symlinkSync(join(dir, 'gone.yaml'), join(dir, 'link.yaml'));
    for (const name of ['new.yaml', 'link.yaml'])
      expect(failure(() => fsReplace({ path: join(dir, name), sha256: sha256(''), content }))).toMatchObject({
        code: 'path_not_found',
      });
    expect(readdirSync(dir)).toEqual(['link.yaml']);
  });

  it('refuses a directory: not_a_file', () => {
    expect(failure(() => fsReplace({ path: scene(), sha256: sha256(''), content }))).toMatchObject({
      code: 'not_a_file',
    });
  });

  it('replaces the file the links lead to, in its own directory, and keeps the links', () => {
    const { dir, path } = settings();
    const links = scene();
    symlinkSync(path, join(links, 'second.yaml'));
    symlinkSync('second.yaml', join(links, 'first.yaml'));
    // The new file is made beside the real one: another disk could not be renamed across.
    closed(links, () => fsReplace({ path: join(links, 'first.yaml'), sha256: sha256(before), content }));
    expect(readFileSync(path, 'utf8')).toBe(content);
    expect(lstatSync(path).isSymbolicLink()).toBe(false);
    expect(readlinkSync(join(links, 'first.yaml'))).toBe('second.yaml');
    expect(readlinkSync(join(links, 'second.yaml'))).toBe(path);
    expect([readdirSync(dir), readdirSync(links)]).toEqual([['settings.yaml'], ['first.yaml', 'second.yaml']]);
  });

  it('keeps the permissions, the ones a umask takes away too', () => {
    for (const mode of [0o600, 0o644, 0o666, 0o755]) {
      const { path } = settings();
      chmodSync(path, mode);
      fsReplace({ path, sha256: sha256(before), content });
      expect((statSync(path).mode & 0o7777).toString(8)).toBe(mode.toString(8));
      expect(readFileSync(path, 'utf8')).toBe(content);
    }
  });

  it('does not get around permissions: a file or directory that cannot be written stays, with what the system said', () => {
    const readOnly = settings();
    chmodSync(readOnly.path, 0o400);
    expect(failure(() => fsReplace({ path: readOnly.path, sha256: sha256(before), content }))).toMatchObject({
      message: expect.stringContaining('EACCES'),
    });
    const shut = settings();
    expect(
      closed(shut.dir, () => failure(() => fsReplace({ path: shut.path, sha256: sha256(before), content }))),
    ).toMatchObject({ message: expect.stringContaining('EACCES') });
    for (const { dir, path } of [readOnly, shut]) {
      expect(readFileSync(path, 'utf8')).toBe(before);
      expect(readdirSync(dir)).toEqual(['settings.yaml']);
    }
  });

  it('leaves the old file whole when the write fails half way, and no half of the new one', async () => {
    const { dir, path } = settings();
    // A process whose files stop at one block of 512 bytes: the write really gets that far and no further.
    const child = Bun.spawn(
      [
        '/bin/sh',
        '-c',
        `trap '' XFSZ; ulimit -f 1; exec "$0" "$@"`,
        process.execPath,
        join(import.meta.dir, 'support/fs-replace-command.ts'),
        JSON.stringify({ path, sha256: sha256(before), content: content.repeat(200) }),
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ stdout, stderr }).toEqual({ stdout: expect.stringContaining('EFBIG'), stderr: '' });
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['settings.yaml']);
  });
});
