import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from '@vibench/test-kit';
import { directFiles, installedFiles, NotRead } from '../src/domain/public-files.ts';
import { waitFor } from './support/wait.ts';

// How the Server gets release.json and the lists of device programs (kb/plans/2026-12-24-update-proxy/index.md): an
// installed one from its command line, a stand-in here; the real one is in apps/cli/test/admin/{download,updater-process}.test.ts.

const work = realpathSync(mkdtempSync(join(tmpdir(), 'vb-public-')));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** `run`: what the command line does, instead of the script at bin/vibench. */
function installed(run?: (args: string[]) => Promise<string>) {
  const logged: string[] = [];
  const log = (message: string, fields?: object) => void logged.push(`${message} ${JSON.stringify(fields)}`);
  const asked: string[] = [];
  const files = installedFiles(
    { root: work, env: { HOME: work, PATH: '/usr/bin:/bin' } },
    { info: log, warn: log, error: log },
    {
      run: run && ((_, args) => (asked.push(args.join(' ')), run(args))),
      seconds: { release: 0.4, devices: 0.4 },
    },
  );
  return { files, logged, asked };
}
const failure = (reading: Promise<unknown>) =>
  reading.then(
    () => 'read',
    (error: NotRead) => error,
  );

describe('安装版：由命令行去取', () => {
  it('说要哪一个，拿到内容；没有这个文件是 null；日志记一行用了哪种走法', async () => {
    const { files, logged, asked } = installed(async ([, what]) =>
      JSON.stringify(
        what === 'release' ? { ok: true, text: '{"a":1}', way: '系统代理' } : { ok: true, text: null, way: '直连' },
      ),
    );
    expect(await files.release()).toBe('{"a":1}');
    expect(await files.devices('1.4.0', 'linux-x64')).toBeNull();
    expect(asked).toEqual(['get release', 'get devices 1.4.0 linux-x64']);
    expect(logged).toEqual([
      'read a public file {"file":"release","way":"系统代理","there":true}',
      'read a public file {"file":"devices 1.4.0 linux-x64","way":"直连","there":false}',
    ]);
  });

  it.each<[string, () => Promise<string>, string]>([
    [
      '哪种走法都不通',
      async () => '{"ok":false,"message":"直连：curl 7；系统代理：curl 56"}\n',
      '直连：curl 7；系统代理：curl 56',
    ],
    ['说的不是 JSON', async () => '用法：…', 'the command line said something else'],
    ['说的是别的', async () => '{"ok":true,"id":"r1"}', 'the command line said something else'],
    [
      '出错退出，说的话里可能有别的',
      async () =>
        Promise.reject(
          Object.assign(new Error('Command failed: http://user:secret@proxy'), { code: 1, killed: false }),
        ),
      'the command line ended with 1',
    ],
  ])('%s：算没有连上，原因只进日志', async (_, run, why) => {
    const { files, logged } = installed(run);
    for (const reading of [files.release(), files.devices('1.4.0', 'linux-x64')])
      expect(await failure(reading)).toMatchObject({ message: '没有连上', timedOut: false });
    expect(logged).toEqual(
      ['release', 'devices 1.4.0 linux-x64'].map(
        (file) => `could not read a public file ${JSON.stringify({ file, why })}`,
      ),
    );
  });

  it('真的子进程：超过时限就结束它；Server 关闭时也结束，不再记日志', async () => {
    mkdirSync(join(work, 'bin'));
    const script = join(work, 'bin', 'vibench');
    writeFileSync(script, '#!/bin/sh\necho $$ > pid.tmp\nmv pid.tmp pid\nexec sleep 30\n');
    chmodSync(script, 0o755);
    const pid = () => Number(readFileSync(join(work, 'pid'), 'utf8'));
    const gone = () => {
      try {
        return !process.kill(pid(), 0);
      } catch {
        return true;
      }
    };
    const { files, logged } = installed();
    expect(await failure(files.release())).toMatchObject({ message: '0.4 秒内没有读完', timedOut: true });
    await waitFor(gone, 'the command line to end');
    expect(logged).toEqual(['could not read a public file {"file":"release","why":"took more than 0.4 s"}']);

    rmSync(join(work, 'pid'), { force: true });
    const patient = installedFiles(
      { root: work, env: { PATH: '/usr/bin:/bin' } },
      { info() {}, warn: () => expect.unreachable(), error() {} },
    );
    const reading = failure(patient.release());
    await waitFor(() => existsSync(join(work, 'pid')), 'the command line to start');
    patient.close();
    expect(await reading).toBeInstanceOf(NotRead);
    await waitFor(gone, 'the command line to end');
  });
});

describe('没有安装目录：直接去取', () => {
  const URLS = {
    update: { channel: 'stable', check: true, url: 'https://example.org/release.json' },
    deviceDownloadBase: 'https://downloads.example/files',
  };
  const LIST = 'https://downloads.example/files/v1.3.0/vibench-devices-1.3.0-linux-x64.json';
  const direct = (steps: Record<string, Response>) => {
    const asked: string[] = [];
    const files = directFiles(URLS, {
      fetch: async (url, { headers }) => {
        asked.push(`${url.href} ${JSON.stringify(headers)}`);
        return steps[url.href]!;
      },
    });
    return { files, asked };
  };
  const to = (location: string) => new Response(null, { status: 302, headers: { Location: location } });

  it('只取这两个公开文件，不带别的；没有设备程序的清单是 null，没有公开清单是出错', async () => {
    const { files, asked } = direct({
      [URLS.update.url]: new Response('更新'),
      [LIST]: new Response('', { status: 404 }),
    });
    expect([await files.release(), await files.devices('1.3.0', 'linux-x64')]).toEqual(['更新', null]);
    expect(asked).toEqual([URLS.update.url, LIST].map((url) => `${url} {"user-agent":"vibench"}`));
    const missing = direct({ [URLS.update.url]: new Response('', { status: 404 }) });
    expect(await failure(missing.files.release())).toMatchObject({ message: 'HTTP 404' });
  });

  it('太大：RangeError，不全读进来', async () => {
    const big = direct({
      [URLS.update.url]: new Response('x'.repeat(65_537)),
      [LIST]: new Response('x'.repeat(16_385)),
    });
    expect(await failure(big.files.release())).toBeInstanceOf(RangeError);
    expect(await failure(big.files.devices('1.3.0', 'linux-x64'))).toBeInstanceOf(RangeError);
  });

  it('GitHub 的附件要跳一次，跟着 HTTPS 走；公开清单不跟', async () => {
    const { files } = direct({
      [LIST]: to('https://files.example/1'),
      'https://files.example/1': new Response('there'),
    });
    expect(await files.devices('1.3.0', 'linux-x64')).toBe('there');
    const moved = direct({ [URLS.update.url]: to('https://files.example/1') });
    expect(await failure(moved.files.release())).toBeInstanceOf(NotRead);
    expect(moved.asked).toHaveLength(1);
  });

  it.each(['http://files.example/1', 'http://127.0.0.1:9/1', 'file:///etc/hosts'])(
    '跳转到 %s：不去问',
    async (location) => {
      const { files, asked } = direct({ [LIST]: to(location) });
      expect(await failure(files.devices('1.3.0', 'linux-x64'))).toBeInstanceOf(NotRead);
      expect(asked).toHaveLength(1);
    },
  );

  it('一直跳转：放弃', async () => {
    const { files, asked } = direct({ [LIST]: to(LIST) });
    expect(await failure(files.devices('1.3.0', 'linux-x64'))).toBeInstanceOf(NotRead);
    expect(asked.length).toBeLessThan(10);
  });

  it('到时间还没读完：说明等了多久', async () => {
    const stop = new AbortController();
    const files = directFiles(URLS, {
      timeout: () => stop.signal,
      fetch: async (_, { signal }) => {
        setTimeout(() => stop.abort(new DOMException('', 'TimeoutError')));
        return new Response(
          new ReadableStream({ start: (body) => signal.addEventListener('abort', () => body.error(signal.reason)) }),
        );
      },
    });
    expect(await failure(files.devices('1.3.0', 'linux-x64'))).toMatchObject({
      message: '10 秒内没有读完',
      timedOut: true,
    });
  });
});
