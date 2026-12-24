import { describe, expect, it } from '@vibench/test-kit';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { startTestServer } from './support/harness.ts';
import { NotRead } from '../src/domain/public-files.ts';
import { startUpdates } from '../src/domain/update-check.ts';
import { firstSeen, otherDevices, type OtherDevice } from '../src/domain/update-waiting.ts';

const manifest = {
  schema: 1,
  channel: 'stable',
  version: '1.10.0',
  notes: '更新',
  build: 'a'.repeat(40),
  contentId: 'b'.repeat(64),
  sha256: 'c'.repeat(64),
  archive: 'app.tar.gz',
  size: 123,
  apiVersion: API_VERSION + 1,
  tunnelVersion: TUNNEL_VERSION,
};
const url = 'https://example.org/release.json';

function fixture(channel = 'stable', check = true) {
  let job: (() => Promise<void>) | undefined;
  let delay = 0;
  let response = async () => JSON.stringify(manifest);
  let requests = 0;
  const updates = startUpdates(
    { version: '1.9.0', update: { channel, check, url } },
    {
      now: () => 123,
      schedule(fn, ms) {
        job = fn;
        delay = ms;
        return () => {
          job = undefined;
        };
      },
      release() {
        requests++;
        return response();
      },
    },
  );
  return {
    updates,
    requests: () => requests,
    delay: () => delay,
    run: () => job?.(),
    answer(fn: typeof response) {
      response = fn;
    },
  };
}

it('只在稳定版且允许时检查', async () => {
  for (const f of [fixture('local'), fixture('nightly'), fixture('dev'), fixture('stable', false)]) {
    await f.run();
    expect(f.requests()).toBe(0);
  }
});
it('一分钟后检查，每天更新，失败保留上次成功结果，说明是哪一种', async () => {
  const f = fixture();
  expect(f.delay()).toBe(60000);
  await f.run();
  expect(f.requests()).toBe(1);
  expect(f.delay()).toBe(86400000);
  const latest = { version: manifest.version, notes: manifest.notes, skipped: [], affectsPhone: true };
  expect(f.updates.read()).toEqual({ current: '1.9.0', latest, waiting: null, checkedAt: 123, error: null });
  const failing: Array<[string, () => Promise<string>]> = [
    ['清单格式错误', async () => 'bad'],
    ['清单格式错误', async () => JSON.stringify({ ...manifest, channel: 'local' })],
    ['清单超过 64 KB', () => Promise.reject(new RangeError())],
    ['无法下载更新清单', () => Promise.reject(new NotRead('没有连上'))],
    ['检查超时', () => Promise.reject(new NotRead('60 秒内没有读完', true))],
  ];
  for (const [error, fail] of failing) {
    f.answer(fail);
    await f.run();
    expect(f.updates.read()).toMatchObject({ latest, checkedAt: 123, error });
  }
  f.answer(async () => JSON.stringify({ ...manifest, version: '1.9.0' }));
  await f.run();
  expect(f.updates.read()).toMatchObject({ latest: null, error: null });
  f.updates.close();
  expect(f.run()).toBeUndefined();
});
it('需要登录，开发环境不查', async () => {
  const server = await startTestServer();
  expect((await server.anonymous().get('/api/update')).status).toBe(401);
  expect((await server.api.get('/api/update')).body).toMatchObject({ latest: null, checkedAt: null, error: null });
});

describe('跳过的版本的说明', () => {
  /** 1.9.<n> down to 1.9.1, as release.json lists the versions before 1.10.0. */
  const before = (n: number, notes = '- 一项') =>
    Array.from({ length: n }, (_, i) => ({ version: `1.9.${n - i}`, notes: `${notes} ${n - i}` }));
  const skippedWith = async (more: object) => {
    const f = fixture();
    f.answer(async () => JSON.stringify({ ...manifest, ...more }));
    await f.run();
    const { latest, error } = f.updates.read();
    expect([latest?.version, latest?.notes, error]).toEqual(['1.10.0', '更新', null]);
    return latest!.skipped.map(({ version }) => version);
  };

  it.each([0, 1, 3, 40])('跳过 %i 版：比装着的新的都在，新的在前', async (n) => {
    const older = [{ version: '1.9.0', notes: '- 装着的' }, { version: '1.8.0', notes: '- 更早' }];
    const versions = before(n).map(({ version }) => version);
    expect(await skippedWith({ recent: [...before(n), ...older] })).toEqual(versions);
  });

  it('装着的版本不在里面，照样按版本号分；旧清单没有这一项，只有最新一版的', async () => {
    expect(await skippedWith({ recent: [...before(2), { version: '1.8.9', notes: '-' }] })).toEqual(['1.9.2', '1.9.1']);
    expect(await skippedWith({})).toEqual([]);
  });

  it('清单接近 64 KB：都读得到', async () => {
    const recent = before(30, '字'.repeat(700));
    const size = Buffer.byteLength(JSON.stringify({ ...manifest, recent }));
    expect(size).toBeGreaterThan(60_000);
    expect(size).toBeLessThan(65_536);
    expect(await skippedWith({ recent })).toHaveLength(30);
  });
});

describe('有其他平台的设备时，等它们的程序齐了再提示', () => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const pi: OtherDevice = { name: '树莓派', platform: 'linux-arm64' };
  const imac: OtherDevice = { name: '旧 iMac', platform: 'darwin-x64' };

  /** The hours pass only here; every check that is due on the way happens. */
  function waiting(devices: OtherDevice[], { check = true, more = {} }: { check?: boolean; more?: object } = {}) {
    let clock = 1_000_000_000;
    let timer: { fn: () => Promise<void>; at: number } | undefined;
    let version = '1.10.0';
    const there = new Set<string>();
    const asked: string[] = [];
    const checked: number[] = [];
    const seen = new Map<string, number>();
    const start = () =>
      startUpdates(
        { version: '1.9.0', update: { channel: 'stable', check, url } },
        {
          now: () => clock,
          schedule(fn, ms) {
            const mine = { fn, at: clock + ms };
            timer = mine;
            return () => {
              if (timer === mine) timer = undefined;
            };
          },
          release: async () => (checked.push(clock), JSON.stringify({ ...manifest, version, ...more })),
        },
        false,
        {
          devices: () => devices,
          async there(of, platform) {
            asked.push(`${of} ${platform}`);
            return there.has(`${of} ${platform}`);
          },
          since: (of) => seen.get(of) ?? (seen.set(of, clock), clock),
        },
      );
    let updates = start();
    return {
      asked,
      checked,
      there,
      get updates() {
        return updates;
      },
      publish: (next: string) => (version = next),
      remove: () => (devices = []),
      restart: () => (updates.close(), (updates = start())),
      async pass(ms: number) {
        const end = clock + ms;
        while (timer && timer.at <= end) {
          const { fn, at } = timer;
          timer = undefined;
          clock = at;
          await fn();
          if (checked.length > 200) throw new Error('一直在查，停不下来');
        }
        clock = end;
      },
      /** The version that is offered, and for whom Vibench waits. */
      told: () => {
        const { latest, waiting: held } = updates.read();
        return [latest?.version ?? null, held && [held.version, held.platforms.join(' '), held.devices.join(' ')].join('｜')];
      },
    };
  }

  it('没有这样的设备：不查也不等', async () => {
    const f = waiting([]);
    await f.pass(60_000);
    expect(f.told()).toEqual(['1.10.0', null]);
    expect(f.asked).toEqual([]);
  });

  it('有一台：每小时查一次，齐了就提示，之后回到每天一次', async () => {
    const f = waiting([pi]);
    let told = 0;
    f.updates.onChecked = () => void told++;
    await f.pass(60_000);
    expect(f.told()).toEqual([null, '1.10.0｜linux-arm64｜树莓派']);
    await f.pass(2 * HOUR);
    expect([f.checked.length, f.told()[0]]).toEqual([3, null]);
    f.there.add('1.10.0 linux-arm64');
    await f.pass(HOUR);
    expect([f.told(), f.checked.length, told]).toEqual([['1.10.0', null], 4, 4]);
    await f.pass(DAY - 1);
    expect(f.checked).toHaveLength(4);
    await f.pass(1);
    expect(f.checked).toHaveLength(5);
  });

  it('两种平台：只写还缺的，都齐了才提示；同一平台几台只问一次', async () => {
    const f = waiting([pi, { name: '另一台', platform: 'linux-arm64' }, imac]);
    await f.pass(60_000);
    expect(f.asked.sort()).toEqual(['1.10.0 darwin-x64', '1.10.0 linux-arm64']);
    expect(f.told()).toEqual([null, '1.10.0｜linux-arm64 darwin-x64｜树莓派 另一台 旧 iMac']);
    f.there.add('1.10.0 linux-arm64');
    await f.pass(HOUR);
    expect(f.told()).toEqual([null, '1.10.0｜darwin-x64｜旧 iMac']);
    f.there.add('1.10.0 darwin-x64');
    await f.pass(HOUR);
    expect(f.told()).toEqual(['1.10.0', null]);
  });

  it('满 24 小时照常提示，写着哪台还没有，之后每天查一次', async () => {
    const f = waiting([pi]);
    await f.pass(60_000 + DAY - 1);
    expect(f.told()).toEqual([null, '1.10.0｜linux-arm64｜树莓派']);
    await f.pass(1);
    expect(f.told()).toEqual(['1.10.0', '1.10.0｜linux-arm64｜树莓派']);
    const { length } = f.checked;
    await f.pass(DAY - 1);
    expect(f.checked).toHaveLength(length);
    f.there.add('1.10.0 linux-arm64');
    await f.pass(1);
    expect(f.told()).toEqual(['1.10.0', null]);
  });

  it('中间 Server 重启过：24 小时接着算；又出一版就从那一版重新算', async () => {
    const f = waiting([pi]);
    await f.pass(20 * HOUR);
    f.restart();
    await f.pass(3 * HOUR);
    expect(f.told()[0]).toBeNull();
    await f.pass(HOUR + 60_000);
    expect(f.told()[0]).toBe('1.10.0');
    f.publish('1.10.1');
    await f.updates.checkNow();
    expect(f.told()).toEqual([null, '1.10.1｜linux-arm64｜树莓派']);
    await f.pass(HOUR);
    expect(f.told()[0]).toBeNull();
  });

  it('点「检查更新」才看到的，之后也每小时查；关掉每天的检查就不自己查', async () => {
    const f = waiting([]);
    await f.pass(60_000);
    const late = waiting([pi]);
    await late.updates.checkNow();
    late.there.add('1.10.0 linux-arm64');
    await late.pass(HOUR);
    expect(late.told()).toEqual(['1.10.0', null]);
    const off = waiting([pi], { check: false });
    await off.updates.checkNow();
    expect(off.told()[0]).toBeNull();
    await off.pass(3 * DAY);
    expect(off.checked).toHaveLength(1);
    await off.updates.checkNow();
    expect(off.told()[0]).toBe('1.10.0');
  });

  it('设备移除了就不等；公开时就带着的平台不查', async () => {
    const f = waiting([pi]);
    await f.pass(60_000);
    f.remove();
    await f.pass(HOUR);
    expect(f.told()).toEqual(['1.10.0', null]);
    const whole = waiting([pi, imac], { more: { devices: ['linux-x64', 'linux-arm64'] } });
    await whole.pass(60_000);
    expect(whole.asked).toEqual(['1.10.0 darwin-x64']);
    expect(whole.told()).toEqual([null, '1.10.0｜darwin-x64｜旧 iMac']);
  });

  it('查不到时留着上次的结果，继续每小时查', async () => {
    const f = waiting([pi]);
    await f.pass(60_000);
    const held = f.updates.read();
    f.publish('坏的');
    await f.pass(HOUR);
    expect(f.updates.read()).toEqual({ ...held, error: '清单格式错误' });
    f.publish('1.10.0');
    f.there.add('1.10.0 linux-arm64');
    await f.pass(HOUR);
    expect(f.told()).toEqual(['1.10.0', null]);
  });

  it('满 24 小时的时候正好查不到：还是每小时查一次，查到了就提示', async () => {
    const f = waiting([pi]);
    await f.pass(60_000);
    f.publish('不是版本号');
    await f.pass(DAY + 2 * HOUR);
    expect([f.told()[0], f.updates.read().error, f.checked.length]).toEqual([null, '清单格式错误', 27]);
    f.publish('1.10.0');
    await f.pass(HOUR);
    expect(f.told()[0]).toBe('1.10.0');
  });
});

it('仍在用的其他平台设备：在线的，和 7 天内连过的', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const ago = (days: number) => new Date(now - days * 24 * 3_600_000).toISOString();
  const device = (name: string, more: object) => ({
    ...{ name, os: 'linux', arch: 'x64', online: false, lastConnectedAt: ago(30), lastDisconnectedAt: ago(8) },
    ...more,
  });
  const names = otherDevices(
    [
      device('一直在线', { online: true }),
      device('昨天关的', { lastDisconnectedAt: ago(1) }),
      device('Server 没记下断开', { lastConnectedAt: ago(2), lastDisconnectedAt: ago(9) }),
      device('很久没开', {}),
      device('从没连上过', { lastConnectedAt: null, lastDisconnectedAt: null }),
      device('本机', { os: 'darwin', arch: 'arm64', online: true }),
      device('没有程序的平台', { os: 'freebsd', online: true }),
      device('Intel Mac', { os: 'darwin', online: true }),
    ],
    now,
  );
  expect(names).toEqual([
    { name: '一直在线', platform: 'linux-x64' },
    { name: '昨天关的', platform: 'linux-x64' },
    { name: 'Server 没记下断开', platform: 'linux-x64' },
    { name: 'Intel Mac', platform: 'darwin-x64' },
  ]);
});

it('第一次看到一版的时间记在安装目录里：换一版重新记，读不懂的当作没有', () => {
  const root = mkdtempSync(join(tmpdir(), 'vb-seen-'));
  try {
    mkdirSync(join(root, 'run'));
    let now = 100;
    const since = firstSeen(root, () => now);
    expect(since('1.4.0')).toBe(100);
    now = 200;
    expect(since('1.4.0')).toBe(100);
    expect(firstSeen(root, () => now)('1.4.0')).toBe(100);
    expect(since('1.4.1')).toBe(200);
    now = 300;
    for (const broken of ['', '{}', '{"version":"1.4.1","since":"x"}', '{"version":"1.4.1","since":900}']) {
      writeFileSync(join(root, 'run', 'update-seen.json'), broken);
      expect(since('1.4.1')).toBe(300);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
