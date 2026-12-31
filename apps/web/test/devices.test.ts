import { describe, expect, it, vi } from 'vitest';
import {
  proxyPermissionChanges,
  expectedProxyChanges,
} from '../../../packages/http/test/fixtures/device-update-proxy.ts';
import { FakeServer } from '../src/storybook/fake-server.ts';
import { world } from '../src/storybook/fixtures.ts';
import type { DeviceAgentQuota, DeviceCheck, PairingStatus, QuotaWindow } from '../src/lib/api/types.ts';
import {
  AGENT_NAMES,
  UPGRADE_DEADLINE_MS,
  accountText,
  agentShortName,
  checkStatusText,
  checksTime,
  ownCheckTime,
  fixIsCommand,
  deviceTags,
  isMac,
  memoryNote,
  masterCheckTarget,
  pairedDevice,
  processesLine,
  unattributedLine,
  pairingRemaining,
  proxyText,
  quotaUpdated,
  quotaView,
  readinessText,
  removalBlock,
  reportsQuota,
  shortDeviceId,
  sshTargetProblem,
  sshTargetPrefill,
  thisMachine,
  upgradeAdvice,
  canBorrowProxy,
  upgradeMessage,
  upgradeRefreshAt,
} from '../src/lib/devices.ts';
import { at, device } from './support/items.ts';

it('故事中的设备与 Server 一样，重复授权不改变失败原因，取消后可以再借用', async () => {
  vi.useFakeTimers();
  try {
    const failed = device({
      os: 'linux',
      autoUpdate: true,
      online: false,
      claudeProxy: 'http://127.0.0.1:7890',
      updateProxyAllowed: true,
      upgrade: { state: 'incomplete', since: at(0), from: '1.7.1', downloadFailed: 'proxy' },
    });
    const { api } = new FakeServer(world({ devices: [failed] }));
    const changes = proxyPermissionChanges((allowed) => api.setUpdateProxyAllowed(failed.id, allowed));
    await vi.runAllTimersAsync();
    expect(await changes).toEqual(expectedProxyChanges);
  } finally {
    vi.useRealTimers();
  }
});

// What the devices page says about a device (PRD 设备管理页, 最近一次已知额度): the name told apart
// from devices of the same name, the readiness, the upgrade, the agents' accounts and their last known
// quota, the checks of the checklist, and whether the device can be removed.

describe('同名设备用一段短标识区分（A3）', () => {
  it('名字不重复时不加标识', () => {
    const tags = deviceTags([device({ id: 'dsp_a', name: 'Mac mini' }), device({ id: 'dsp_b', name: 'MacBook' })]);
    expect(tags.size).toBe(0);
  });

  it('同名的每一台都有标识，标识互不相同', () => {
    const tags = deviceTags([
      device({ id: 'dsp_01K8ZQ3J5V6W7X8Y9Z0A1B2C3D', name: 'Mac mini' }),
      device({ id: 'dsp_01K8ZQ3J5V6W7X8Y9Z0A1B7Q2K', name: 'Mac mini' }),
      device({ id: 'dsp_other', name: 'MacBook' }),
    ]);
    expect([...tags.entries()]).toEqual([
      ['dsp_01K8ZQ3J5V6W7X8Y9Z0A1B2C3D', '2C3D'],
      ['dsp_01K8ZQ3J5V6W7X8Y9Z0A1B7Q2K', '7Q2K'],
    ]);
  });

  it('后四位也相同时退回完整的 id', () => {
    const tags = deviceTags([
      device({ id: 'dsp_01K8ZQ3J5V6W7X8Y9Z0A1B2C3D', name: 'Mac mini' }),
      device({ id: 'dsp_01K8ZQ3J5V6W7X8Y9Z0A1B2C3D'.replace('01K8', '01K9'), name: 'Mac mini' }),
    ]);
    expect([...tags.values()]).toEqual(['01K8ZQ3J5V6W7X8Y9Z0A1B2C3D', '01K9ZQ3J5V6W7X8Y9Z0A1B2C3D']);
  });

  it('短标识：配对生成的 id 取最后四位，旧设备的 id 去掉前缀', () => {
    expect(shortDeviceId('dsp_01K8ZQ3J5V6W7X8Y9Z0A1B2C3D')).toBe('2C3D');
    expect(shortDeviceId('dsp_Atlas')).toBe('Atlas');
    expect(shortDeviceId('macmini')).toBe('macmini');
  });
});

describe('就绪状态', () => {
  it('待初始化、就绪、阻塞项的数量', () => {
    expect(readinessText({ state: 'pending', reasons: [] })).toBe('待初始化');
    expect(readinessText({ state: 'ready', reasons: [] })).toBe('就绪');
    expect(
      readinessText({
        state: 'blocked',
        reasons: [
          { id: 'git', message: 'Git 未通过' },
          { id: 'rsync', message: 'rsync 未通过' },
        ],
      }),
    ).toBe('2 项阻塞');
  });
});

describe('升级未完成时怎么办，看这台 Dispatcher 会不会自己升级', () => {
  it('会自动升级的（通过安装命令接入）：重跑安装命令', () => {
    expect(upgradeAdvice(device({ autoUpdate: true }))).toBe('reinstall');
  });

  it('不会自动升级的（最初那台 Mac 的旧 Dispatcher）：按原来的方式更新', () => {
    expect(upgradeAdvice(device({ autoUpdate: false }))).toBe('manual');
  });
});

describe('设备页和设备列表共用升级原因', () => {
  const linux = { os: 'linux', arch: 'x64', autoUpdate: true, claudeProxy: 'http://localhost:7890' };
  it.each([
    ['linux', 'x64', true],
    ['linux', 'arm64', true],
    ['darwin', 'x64', true],
    ['darwin', 'arm64', false],
    ['win32', 'x64', false],
  ] as const)('只在能借用的设备上显示开关 %s-%s', (os, arch, expected) => {
    expect(canBorrowProxy(device({ ...linux, os, arch }))).toBe(expected);
    expect(canBorrowProxy(device({ ...linux, os, arch, autoUpdate: false }))).toBe(false);
    expect(canBorrowProxy(device({ ...linux, os, arch, claudeProxy: 'none' }))).toBe(false);
  });

  it.each([
    ['upgrading', null, false, 'normal', '升级中'],
    ['incomplete', null, false, 'normal', '升级未完成'],
    ['incomplete', 'direct', false, 'ask', '连不上 GitHub，没下载到新程序'],
    ['incomplete', 'direct', true, 'timeout', '连不上 GitHub，没下载到新程序'],
    ['upgrading', 'direct', true, 'borrowing', '升级中'],
    ['incomplete', 'proxy', true, 'failed', '直连和借用代理都没下载到新程序'],
  ] as const)('%s %s 允许=%s', (state, downloadFailed, updateProxyAllowed, kind, title) => {
    const upgrade = { state, downloadFailed, from: '1.7.1', since: at(0) };
    const message = upgradeMessage(device({ ...linux, upgrade, updateProxyAllowed }));
    expect(message).toMatchObject({ kind, title });
    if (downloadFailed && state === 'incomplete') expect(message?.line).toBe('升级未完成 · 连不上 GitHub');
  });

  it('没有 Claude 代理时只给手动办法', () => {
    expect(
      upgradeMessage(
        device({
          ...linux,
          claudeProxy: null,
          upgrade: { state: 'incomplete', downloadFailed: 'direct', from: '1', since: at(0) },
        }),
      )?.kind,
    ).toBe('unconfigured');
  });
});

describe('升级中：10 分钟的边界由页面自己定时读取', () => {
  it('升级中时，在 since 之后 10 分钟再读一次', () => {
    const since = at(0);
    expect(upgradeRefreshAt({ state: 'upgrading', from: '0.1.0', downloadFailed: null, since })).toBe(
      Date.parse(since) + UPGRADE_DEADLINE_MS,
    );
  });

  it('升级未完成、没有升级：不用定时', () => {
    expect(upgradeRefreshAt({ state: 'incomplete', from: '0.1.0', downloadFailed: null, since: at(0) })).toBeNull();
    expect(upgradeRefreshAt(null)).toBeNull();
  });
});

describe('Claude 代理方式', () => {
  it('不走代理、具体地址、没有上报', () => {
    expect(proxyText('none')).toBe('不走代理');
    expect(proxyText('http://127.0.0.1:7897')).toBe('http://127.0.0.1:7897');
    expect(proxyText(null)).toBe('未上报');
  });
});

describe('账号（A5）', () => {
  it('有标签和订阅类型、只有标签、拿不到', () => {
    expect(accountText({ label: 'r***@example.com', plan: 'max' })).toBe('r***@example.com · max');
    expect(accountText({ label: 'r***@example.com' })).toBe('r***@example.com');
    expect(accountText(null)).toBe('账号未知');
  });
});

describe('剩余额度（A14，2026-12-16 topbar-quota）', () => {
  const NOW = Date.parse('2026-12-16T10:22:00.000Z');
  const HOUR = 3600_000;
  const from = (ms: number) => new Date(NOW + ms).toISOString();
  const window = (fields: Partial<QuotaWindow> = {}): QuotaWindow => ({
    window: 'seven_day',
    status: 'allowed',
    usedPercent: 41,
    resetsAt: from(100 * HOUR),
    observedAt: from(-20_000),
    expired: false,
    exhausted: false,
    ...fields,
  });
  const view = (windows: QuotaWindow[], { agent = 'claude', offline = false, now = NOW } = {}) =>
    quotaView({ agent, quota: { offline, windows } }, now);
  const row = (windows: QuotaWindow[], key: string, options = {}) =>
    view(windows, options).windows.find((each) => each.key === key)!;

  it('Gemini 按 5 小时、7 天顺序显示剩余', () => {
    expect(
      view([window({ window: 'gemini-weekly', usedPercent: 23 }), window({ window: 'gemini-5h', usedPercent: 4 })], {
        agent: 'agy',
      }).windows.map((w) => [w.label, w.left]),
    ).toEqual([
      ['5 小时', 96],
      ['7 天', 77],
    ]);
  });
  it('没有数据：不是 0，也不列窗口', () => {
    expect(view([])).toMatchObject({ kind: 'empty', old: false, observedAt: null, windows: [] });
  });

  it('写的是剩余', () => {
    expect(row([window({ usedPercent: 35.4 })], 'seven_day')).toEqual({
      key: 'seven_day',
      label: '7 天',
      model: null,
      state: 'known',
      left: 65,
      level: 'ok',
      resetsAt: from(100 * HOUR),
      observedAt: from(-20_000),
      old: false,
      faded: false,
      note: null,
      ageNote: null,
    });
  });

  it('复现 live 的过时数字：5 小时窗口过期，7 天窗口后来更新过，就是 Claude 没有报告', () => {
    const windows = [
      window({
        window: 'five_hour',
        usedPercent: 5,
        resetsAt: '2026-12-15T09:00:00.000Z',
        observedAt: '2026-12-15T04:55:43.858Z',
        expired: true,
      }),
      window(),
      window({ window: 'seven_day_overage_included', status: null, usedPercent: 33 }),
    ];
    expect(view(windows).windows.map(({ label, state, left, note }) => [label, state, left, note])).toEqual([
      ['5 小时', 'unreported', null, 'Claude 没有报告'],
      ['7 天', 'known', 59, null],
      ['7 天 · Fable', 'known', 67, null],
    ]);
  });

  it('过了重置时间，没有更新的读数：等下次回复，不留旧数字', () => {
    const expired = window({ resetsAt: from(-1), observedAt: from(-HOUR) });
    expect(row([expired], 'seven_day')).toMatchObject({
      state: 'expired',
      left: null,
      level: null,
      faded: false,
      note: '已经重置，Claude 下次回复后更新',
    });
  });

  it('到点那一刻起算过期，不等 Server 再说', () => {
    const windows = [window({ resetsAt: from(1000), usedPercent: 100, exhausted: true })];
    expect(row(windows, 'seven_day', { now: NOW + 999 })).toMatchObject({ state: 'known', left: 0, level: 'out' });
    expect(row(windows, 'seven_day', { now: NOW + 1000 })).toMatchObject({ state: 'expired', left: null });
  });

  it('从来没报告过的 5 小时、7 天也各有一行，别的窗口有才列', () => {
    expect(view([window({ window: 'codex:10080' })], { agent: 'codex' }).windows).toMatchObject([
      { key: 'codex:300', label: '5 小时', state: 'unreported', note: 'Codex 没有报告', observedAt: null },
      { key: 'codex:10080', label: '7 天', state: 'known' },
    ]);
    expect(view([window({ window: 'five_hour' })]).windows.map((each) => each.key)).toEqual(['five_hour', 'seven_day']);
  });

  it('报告了窗口没说用了多少：用量未知，不是 0', () => {
    expect(row([window({ usedPercent: null })], 'seven_day')).toMatchObject({
      state: 'unknown',
      left: null,
      note: '用量未知',
    });
  });

  it('快用完：剩 10% 以下，或 Claude 自己发出警告；离线时仍然提醒', () => {
    const level = (fields: Partial<QuotaWindow>, options = {}) => row([window(fields)], 'seven_day', options).level;
    expect(level({ usedPercent: 89 })).toBe('ok');
    expect(level({ usedPercent: 90 })).toBe('low');
    expect(level({ usedPercent: 60, status: 'allowed_warning' })).toBe('low');
    expect(level({ usedPercent: 92 }, { offline: true })).toBe('low');
  });

  it('用完只看 exhausted：没用完就不写 0%，用完了没说比例也是 0%', () => {
    const shown = (fields: Partial<QuotaWindow>) => row([window(fields)], 'seven_day');
    expect(shown({ usedPercent: 99.8 })).toMatchObject({ left: 1, level: 'low' });
    expect(shown({ usedPercent: 97, status: 'rejected', exhausted: true })).toMatchObject({ left: 0, level: 'out' });
    expect(shown({ usedPercent: null, status: 'rejected', exhausted: true })).toMatchObject({ left: 0, level: 'out' });
  });

  it('超过 1 小时算旧并变淡，刚好 1 小时不算；新数字来了恢复', () => {
    const at = (observedAt: string) => view([window({ observedAt })]);
    expect(at(from(-HOUR))).toMatchObject({ old: false });
    expect(at(from(-HOUR)).windows[1]).toMatchObject({ old: false, faded: false });
    expect(at(from(-HOUR - 1))).toMatchObject({ old: true });
    expect(at(from(-HOUR - 1)).windows[1]).toMatchObject({ old: true, faded: true, ageNote: null });
    expect(at(from(0))).toMatchObject({ old: false });
  });

  it('只有一行旧了：只有它变淡，写明是多久前的数字', () => {
    const windows = [
      window(),
      window({ window: 'seven_day_overage_included', observedAt: from(-6 * HOUR), usedPercent: 33 }),
    ];
    expect(view(windows).old).toBe(false);
    expect(row(windows, 'seven_day')).toMatchObject({ faded: false, ageNote: null });
    expect(row(windows, 'seven_day_overage_included')).toMatchObject({ faded: true, ageNote: '6 小时前的数字' });
  });

  it('快用完和用完了的旧数字不变淡，离线时都变淡、不另写多久前', () => {
    const old = { observedAt: from(-3 * HOUR) };
    expect(row([window({ ...old, usedPercent: 92 })], 'seven_day').faded).toBe(false);
    expect(row([window({ ...old, exhausted: true })], 'seven_day').faded).toBe(false);
    const fable = window({ ...old, window: 'seven_day_opus' });
    expect(row([window(), fable], 'seven_day_opus', { offline: true })).toMatchObject({ faded: true, ageNote: null });
    expect(row([window({ usedPercent: 92 })], 'seven_day', { offline: true }).faded).toBe(true);
  });

  it('窗口的名字，和只管某个模型的窗口', () => {
    const named = (agent: string, keys: string[]) =>
      view(
        keys.map((key) => window({ window: key })),
        { agent },
      )
        .windows.filter((each) => each.state === 'known')
        .map((each) => [each.label, each.model]);
    expect(
      named('claude', ['overage', 'seven_day_sonnet', 'seven_day_overage_included', 'seven_day_opus', 'seven_day']),
    ).toEqual([
      ['7 天', null],
      ['7 天 · Fable', 'fable'],
      ['7 天 · Opus', 'opus'],
      ['7 天 · Sonnet', 'sonnet'],
      ['overage', 'overage'],
    ]);
    expect(named('codex', ['codex_other:1440', 'codex:10080', 'codex:300'])).toEqual([
      ['5 小时', null],
      ['7 天', null],
      ['1 天 · codex_other', 'codex_other'],
    ]);
  });

  it('多久前更新：一小时内写分钟，当天写小时，再早写几点；离线时都写几点', () => {
    const local = (text: string) => new Date(text).toISOString();
    const now = Date.parse(local('2026-12-16T18:22:00'));
    const said = (text: string, offline = false) => quotaUpdated(local(text), now, offline);
    expect(said('2026-12-16T18:21:40')).toBe('刚刚更新');
    expect(said('2026-12-16T18:20:00')).toBe('2 分钟前更新');
    expect(said('2026-12-16T17:21:59')).toBe('1 小时前更新');
    expect(said('2026-12-16T16:10:00')).toBe('2 小时前更新');
    expect(said('2026-12-15T21:40:00')).toBe('昨天 21:40 更新');
    expect(said('2026-12-11T09:05:00')).toBe('12月11日 09:05 更新');
    expect(said('2026-12-16T18:04:00', true)).toBe('18:04 更新');
    expect(said('2026-12-15T21:40:00', true)).toBe('昨天 21:40 更新');
  });
});

describe('检查项', () => {
  const check = (fields: Partial<DeviceCheck>): DeviceCheck => ({
    id: 'git',
    title: 'Git',
    status: 'pass',
    checkedAt: at(0),
    stale: false,
    ...fields,
  });

  it('通过、缺失、失败、不适用', () => {
    expect(
      ['pass', 'missing', 'fail', 'na'].map((status) => checkStatusText(check({ status } as Partial<DeviceCheck>))),
    ).toEqual(['通过', '缺失', '失败', '不适用']);
  });

  it('处理办法：命令可复制；中文写的是说明，照文字显示', () => {
    expect(fixIsCommand('brew install rsync')).toBe(true);
    expect(fixIsCommand('git config --global user.name "Your Name"\ngit config --global user.email "you@example.com"')).toBe(true);
    expect(fixIsCommand('系统设置 → 通用 → 共享 → 远程登录；需要时开启允许远程用户完全磁盘访问')).toBe(false);
    expect(fixIsCommand('检查 Dispatcher 的 claude_proxy 配置及代理服务，然后重启 Dispatcher')).toBe(false);
  });

  it('检查时间：多数检查项共用的那一次写在清单上方，其余各自写', () => {
    const checks = [
      check({ id: 'git', checkedAt: at(10) }),
      check({ id: 'rsync', checkedAt: at(10) }),
      check({ id: 'claude_installed', checkedAt: at(200) }),
      check({ id: 'claude_guard', checkedAt: at(10), stale: true }),
      check({ id: 'mise', checkedAt: null }),
    ];
    expect(checksTime(checks)).toEqual({ checkedAt: at(10), stale: false });
    expect(checksTime([])).toEqual({ checkedAt: null, stale: false });
    expect(checksTime([check({ checkedAt: null })])).toEqual({ checkedAt: null, stale: false });
  });

  it('同一轮检查里相差不到一分钟的时间算同一次，不单独注明', () => {
    const common = { checkedAt: at(10), stale: false };
    expect(ownCheckTime(check({ checkedAt: at(40) }), common)).toBe(false);
    expect(ownCheckTime(check({ checkedAt: at(80) }), common)).toBe(true);
    expect(ownCheckTime(check({ checkedAt: at(10), stale: true }), common)).toBe(true);
    expect(ownCheckTime(check({ checkedAt: null }), common)).toBe(true);
    expect(ownCheckTime(check({ checkedAt: null }), { checkedAt: null, stale: false })).toBe(false);
  });

  it('主设备检查项：从 id 读出是哪台主设备、哪个仓库', () => {
    expect(masterCheckTarget('master:dsp_atlas:ssh')).toEqual({ masterId: 'dsp_atlas', repo: null });
    expect(masterCheckTarget('master:dsp_atlas:repo:/Users/me/Code/a:b')).toEqual({
      masterId: 'dsp_atlas',
      repo: '/Users/me/Code/a:b',
    });
    expect(masterCheckTarget('git')).toBeNull();
  });
});

describe('移除设备（A17）', () => {
  it('是某些项目的主设备：不能移除，说明原因', () => {
    expect(removalBlock(device({ masterOf: ['prj_a', 'prj_b'] }))).toBe(
      '这台设备是 2 个项目的主设备，项目的代码在它上面，不能移除。',
    );
  });

  it('不是主设备：可以移除', () => {
    expect(removalBlock(device({ masterOf: [] }))).toBeNull();
  });
});

describe('SSH 地址', () => {
  it('预填：已保存的地址优先，其次是 Server 给的建议值；建议值为 null 时留空，不再从名字和项目路径猜', () => {
    expect(sshTargetPrefill(device({ sshTarget: 'me@atlas.lan', sshTargetSuggestion: 'alice@Atlas.local' }))).toBe('me@atlas.lan');
    expect(sshTargetPrefill(device({ sshTarget: null, sshTargetSuggestion: 'alice@Atlas.local' }))).toBe('alice@Atlas.local');
    expect(sshTargetPrefill(device({ name: 'Atlas', sshTarget: null, sshTargetSuggestion: null }))).toBe('');
    expect(sshTargetPrefill(device({ name: 'Atlas', sshTarget: null }))).toBe('');
  });

  it('格式：user@host[:port]，不支持 IPv6 字面量', () => {
    expect(sshTargetProblem('me@atlas.local')).toBeNull();
    expect(sshTargetProblem('me@192.168.1.20:2222')).toBeNull();
    expect(sshTargetProblem('atlas.local')).toBe('SSH 地址应为 user@host[:port]');
    expect(sshTargetProblem('me@[::1]')).toBe('SSH 地址应为 user@host[:port]');
    expect(sshTargetProblem('me@atlas.local:70000')).toBe('SSH 端口应为 1–65535');
    expect(sshTargetProblem(' me@atlas.local')).toBe('SSH 地址应为 user@host[:port]');
  });
});

describe('按设备的系统说话', () => {
  it('Mac 照旧；别的系统不说「这台 Mac」，也不提 macOS', () => {
    expect([isMac({ os: 'darwin' }), isMac({ os: 'linux' })]).toEqual([true, false]);
    expect(thisMachine({ os: 'darwin' }, '的')).toBe('这台 Mac 的');
    expect(memoryNote({ os: 'darwin' })).toContain('macOS');
    for (const said of [thisMachine({ os: 'linux' }, '的'), memoryNote({ os: 'linux' })]) expect(said).not.toMatch(/mac/i);
  });
});

describe('添加设备', () => {
  it('配对码剩余时间：分和秒，过期后为 null', () => {
    const expiresAt = at(900);
    expect(pairingRemaining(expiresAt, Date.parse(at(0)))).toBe('15:00');
    expect(pairingRemaining(expiresAt, Date.parse(at(838)))).toBe('01:02');
    expect(pairingRemaining(expiresAt, Date.parse(at(900)))).toBeNull();
  });

  const status = (fields: Partial<PairingStatus> = {}): PairingStatus => ({
    id: 'pair_1',
    expiresAt: at(900),
    usedAt: null,
    deviceId: null,
    ...fields,
  });

  it('新设备是用这个配对码的那台：Server 的配对状态说了算，不看列表里新出现了谁', () => {
    const others = [device(), device({ id: 'dsp_other', name: 'Studio', online: true })];
    expect(pairedDevice([status()], others)).toEqual({ paired: null, connected: null });
  });

  it('配对码用过之后是已配对；那台设备在线才算已连接', () => {
    const used = status({ usedAt: at(100), deviceId: 'dsp_new' });
    expect(pairedDevice([used], [device()])).toEqual({ paired: 'dsp_new', connected: null });
    expect(pairedDevice([used], [device(), device({ id: 'dsp_new', online: false })])).toEqual({
      paired: 'dsp_new',
      connected: null,
    });
    expect(pairedDevice([used], [device(), device({ id: 'dsp_new', online: true })])).toEqual({
      paired: 'dsp_new',
      connected: 'dsp_new',
    });
  });

  it('重新生成过：用了之前那个码的 Mac 也是新设备', () => {
    const old = status({ id: 'pair_1', usedAt: at(100), deviceId: 'dsp_new' });
    const fresh = status({ id: 'pair_2' });
    expect(pairedDevice([old, fresh], [device({ id: 'dsp_new', online: true })])).toEqual({
      paired: 'dsp_new',
      connected: 'dsp_new',
    });
  });

  it('旧码已兑换但未上线时，识别新码对应的在线设备', () => {
    const old = status({ id: 'pair_1', usedAt: at(100), deviceId: 'dsp_old' });
    const fresh = status({ id: 'pair_2', usedAt: at(110), deviceId: 'dsp_new' });
    expect(
      pairedDevice([old, fresh], [device({ id: 'dsp_old', online: false }), device({ id: 'dsp_new', online: true })]),
    ).toEqual({ paired: 'dsp_new', connected: 'dsp_new' });
  });
});

describe('设备列表上的进程（进程监控二期）', () => {
  const GB = 1024 ** 3;
  it('有采样：N 个进程 · 合计内存；没有进程就不写', () => {
    expect(processesLine(device({ runningSessions: 2, processes: { count: 3, rssBytes: 1.5 * GB, unattributed: 0 } }))).toBe(
      '3 个进程 · 1.5 GB',
    );
    expect(processesLine(device({ runningSessions: 0, processes: { count: 0, rssBytes: 0, unattributed: 0 } }))).toBeNull();
  });

  it('还没有采样（刚连上、Server 刚重启）：沿用会话在运行的说法', () => {
    expect(processesLine(device({ runningSessions: 2, processes: null }))).toBe('2 个会话在运行');
    expect(processesLine(device({ runningSessions: 0, processes: null }))).toBeNull();
  });

  it('有未归属的进程：M 个未归属', () => {
    expect(unattributedLine(device({ processes: { count: 1, rssBytes: GB, unattributed: 2 } }))).toBe('2 个未归属');
    expect(unattributedLine(device({ processes: { count: 1, rssBytes: GB, unattributed: 0 } }))).toBeNull();
    expect(unattributedLine(device({ processes: null }))).toBeNull();
  });
});

it('Pi 有名字，没有额度：用的是各家供应商的帐号', () => {
  expect(AGENT_NAMES.pi).toBe('Pi');
  expect(agentShortName('pi')).toBe('Pi');
  expect(reportsQuota('pi')).toBe(false);
});
