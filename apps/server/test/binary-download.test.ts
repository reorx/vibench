import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from '@vibench/test-kit';
import { binaryResponse } from '../src/http/binary-download.ts';
import { removeAfter, startTestServer } from './support/harness.ts';

// The binaries a device downloads are sent from their files, not held in memory (rl-p5-dl). The checksum header
// and the body must still be of the same bytes: a client trusts the one to check the other.

function file(bytes: Buffer): string {
  const path = join(removeAfter(mkdtempSync(join(tmpdir(), 'vibench-binary-download-'))), 'vibench-dispatcher');
  writeFileSync(path, bytes, { mode: 0o755 });
  return path;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const bun = (globalThis as unknown as { Bun: { gc(full: boolean): void } }).Bun;

/**
 * What Bun raised while `run` and then two full collections happened. A file handle collected while still open is
 * closed by Bun with an uncaught ERR_INVALID_STATE, which exits a process that has no listener: the Server, at
 * its next collection after a HEAD to a download (rl-p5-s13b). Here a listener catches it instead.
 */
async function raisedAround(run: () => Promise<void>): Promise<string[]> {
  const raised: string[] = [];
  const listener = (error: Error) => raised.push(error.message);
  process.on('uncaughtException', listener);
  try {
    await run();
    for (let i = 0; i < 2; i++) {
      bun.gc(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    process.off('uncaughtException', listener);
  }
  return raised;
}

/** Made and left: no read, no cancel. Separate so nothing on the test's stack still points at them. */
async function abandon(path: string, read: 'nothing' | 'one chunk'): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const response = await binaryResponse(path, {});
    if (read === 'nothing') continue;
    const reader = response.body!.getReader();
    await reader.read();
    reader.releaseLock();
  }
}

describe('binaryResponse', () => {
  it.each([0, 1, 256 * 1024, 256 * 1024 + 1, 3 * 1024 * 1024 + 7])(
    '%i 字节：长度、SHA-256 和正文都是这个文件的',
    async (size) => {
      const bytes = randomBytes(size);
      const response = await binaryResponse(file(bytes), { 'X-Vibench-Version': '1.2.3' });
      expect(response.headers.get('Content-Length')).toBe(String(size));
      expect(response.headers.get('X-Vibench-Sha256')).toBe(sha256(bytes));
      expect(response.headers.get('X-Vibench-Version')).toBe('1.2.3');
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
    },
  );

  it('算过 SHA-256 之后、读正文之前文件被换掉（改名覆盖）：正文出错', async () => {
    const original = randomBytes(1024 * 1024);
    const path = file(original);
    const response = await binaryResponse(path, {});
    const replacement = `${path}.new`;
    writeFileSync(replacement, randomBytes(1024 * 1024));
    renameSync(replacement, path);
    // The file is opened when the body is first read, after the rename: the other file is found, not sent.
    await expect(response.arrayBuffer()).rejects.toThrow(/changed after its checksum/);
  });

  it('算过 SHA-256 之后文件被原地改写成同样长：正文出错', async () => {
    const path = file(randomBytes(1024 * 1024));
    const response = await binaryResponse(path, {});
    writeFileSync(path, randomBytes(1024 * 1024));
    // The same length, a later modification time than the hash saw (set, not waited for).
    utimesSync(path, new Date(), new Date(Date.now() + 60_000));
    await expect(response.arrayBuffer()).rejects.toThrow(/changed after its checksum/);
  });

  it('造好了不读也不取消（HEAD 时 Hono 就这样丢下 GET 的响应）：回收时不出错', async () => {
    const path = file(randomBytes(3 * 1024 * 1024));
    expect(await raisedAround(() => abandon(path, 'nothing'))).toEqual([]);
  });

  it('读了一块就丢下、不取消：回收时不出错', async () => {
    const path = file(randomBytes(3 * 1024 * 1024));
    expect(await raisedAround(() => abandon(path, 'one chunk'))).toEqual([]);
  });

  it('HEAD：没有正文，头和 GET 的一样', async () => {
    const bytes = randomBytes(1024 * 1024 + 3);
    const path = file(bytes);
    const head = await binaryResponse(path, { 'X-Vibench-Version': '1.2.3' }, 'HEAD');
    const get = await binaryResponse(path, { 'X-Vibench-Version': '1.2.3' }, 'GET');
    expect(head.body).toBeNull();
    expect([...head.headers]).toEqual([...get.headers]);
    expect(head.headers.get('Content-Length')).toBe(String(bytes.length));
    expect(head.headers.get('X-Vibench-Sha256')).toBe(sha256(bytes));
    await get.body!.cancel();
  });

  it('文件不存在：ENOENT 交给调用方', async () => {
    await expect(binaryResponse(join(tmpdir(), 'vibench-no-such-binary'), {})).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

// A HEAD to either download, on the Server's own listeners (each wrapped in endAfterDrain, as live runs them), left
// a file handle open that crashed the Server at its next collection (rl-p5-s13b).
describe('下载入口收到 HEAD', () => {
  it('主端口和子设备入口：只有头，和 GET 的一样；之后回收不出错', async () => {
    const dispatcher = randomBytes(3 * 1024 * 1024);
    const cli = randomBytes(2 * 1024 * 1024 + 1);
    const server = await startTestServer({
      deviceBind: '127.0.0.1',
      devicePort: 0,
      dispatcherBinary: file(dispatcher),
      cliBinary: file(cli),
    });
    const device = `http://127.0.0.1:${(server.runtime.deviceServer!.address() as { port: number }).port}`;
    const platform = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
    const urls = [server.url, device].flatMap((base) =>
      [`/dispatcher/download/${platform}`, `/cli/download/${platform}`].map((path) => new URL(path, base).href),
    );
    const heads: Response[] = [];
    const raised = await raisedAround(async () => {
      for (const url of urls) heads.push(await fetch(url, { method: 'HEAD' }));
    });
    expect(raised).toEqual([]);
    for (const [at, head] of heads.entries()) {
      const bytes = at % 2 === 0 ? dispatcher : cli;
      const get = await fetch(urls[at]!);
      expect(Buffer.from(await get.arrayBuffer()).equals(bytes)).toBe(true);
      expect(head.status).toBe(200);
      expect(await head.text()).toBe('');
      for (const name of ['content-length', 'x-vibench-sha256', 'x-vibench-version', 'x-vibench-cli-version', 'x-vibench-protocol', 'content-type', 'content-disposition'])
        expect([name, head.headers.get(name)]).toEqual([name, get.headers.get(name)]);
      expect(head.headers.get('content-length')).toBe(String(bytes.length));
      expect(head.headers.get('x-vibench-sha256')).toBe(sha256(bytes));
    }
  });
});
