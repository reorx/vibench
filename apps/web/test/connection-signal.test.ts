import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  type ConnectionSignal,
  connectionSignal,
  dismissSignal,
  initialSignalMemory,
  type SignalInput,
  type SignalMemory,
  type SignalResult,
} from '../src/lib/connection-signal.ts';
import type { ConnectionState, ConnectionStatus } from '../src/lib/tunnel/connection.ts';

// What the page says of its connection (kb/plans/2026-12-04-hosted-direct-connect/connection-notices.md):
// nothing for what is over within two seconds, one notice at most for the tunnel and the push channel
// together, the unknown writes apart. Time is passed in: nothing here waits.

const T0 = 1_000_000;

const tunnel = (changes: Partial<ConnectionState> = {}): ConnectionState => ({
  status: 'connected',
  path: 'relay',
  hostName: 'Atlas',
  since: T0,
  retryAt: undefined,
  host: undefined,
  unknown: 0,
  stopped: false,
  connectedOnce: true,
  reconnects: 0,
  ...changes,
});

/** The tunnel away since `at`. */
const down = (status: ConnectionStatus, at = T0, changes: Partial<ConnectionState> = {}) =>
  tunnel({ status, since: at, downSince: at, ...changes });

const input = (changes: Partial<SignalInput> = {}): SignalInput => ({
  tunnel: tunnel(),
  push: { downSince: undefined },
  versions: 'equal',
  updating: false,
  offlineSince: undefined,
  quietFrom: 0,
  now: T0,
  ...changes,
});

/** One page: each call is a look at the sources, with what it remembers from the last. */
function page(base: Partial<SignalInput> = {}) {
  let memory: SignalMemory = initialSignalMemory;
  let held = input(base);
  return {
    at(ms: number, changes: Partial<SignalInput> = {}): ConnectionSignal {
      held = { ...held, ...changes, now: T0 + ms };
      return this.look().signal;
    },
    look(): SignalResult {
      const result = connectionSignal(held, memory);
      memory = result.memory;
      return result;
    },
    dismiss(): ConnectionSignal {
      memory = dismissSignal(memory);
      return this.look().signal;
    },
  };
}

describe('宽限', () => {
  it('隧道断开 2 秒内什么都不说，满 2 秒说正在重新连接', () => {
    const p = page();
    expect(p.at(0, { tunnel: down('reconnecting') })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(1999)).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(2000)).toMatchObject({
      level: 'caution',
      toast: { title: '正在重新连接…', body: '', heavy: false, tone: 'caution' },
    });
  });

  it('宽限内恢复：什么都没发生过，也不说已重新连接', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    expect(p.at(1500, { tunnel: tunnel() })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(5000).toast).toBeUndefined();
  });

  it('下一次该醒的时刻就是宽限到期', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    expect(p.look().wakeAt).toBe(T0 + 2000);
  });

  it('宽限里换了原因，仍从这次断开的开头算', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    // A try failed: `since` starts over with the status, the outage does not.
    const offline = down('host_offline', T0 + 1500, { downSince: T0 });
    expect(p.at(1500, { tunnel: offline }).level).toBe('none');
    expect(p.at(2000).toast).toMatchObject({ title: 'Atlas 现在不在线', heavy: true });
  });
});

describe('各档', () => {
  const shown = (state: ConnectionState) => page({ tunnel: state }).at(2000);

  it('Mac 不在线、连不上中转、中转繁忙是重档：原因、倒计时、现在重试', () => {
    for (const [status, title] of [
      ['host_offline', 'Atlas 现在不在线'],
      ['relay_unreachable', '连不上中转服务'],
      ['busy', '中转服务暂时繁忙'],
    ] as const)
      expect(shown(down(status, T0, { retryAt: T0 + 8000 }))).toMatchObject({
        level: 'caution',
        toast: { title, heavy: true, retry: '6 秒后自动重试', action: { kind: 'retry' } },
      });
  });

  it('直连连不上是重档：过两秒才说，有 ×，现在重试和改用中转', () => {
    const p = page({ tunnel: down('direct_unreachable', T0, { retryAt: T0 + 8000, path: 'direct' }) });
    expect(p.at(1999)).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(2000)).toMatchObject({
      level: 'caution',
      toast: {
        title: '直连连不上 Atlas',
        heavy: true,
        retry: '6 秒后自动重试',
        action: { kind: 'retry' },
        relay: '改用中转',
      },
      menu: { tone: 'caution', label: '直连连不上' },
    });
    expect(p.dismiss()).toMatchObject({ level: 'caution', toast: undefined });
  });

  it('倒计时每跳一秒要醒一次', () => {
    const p = page({ tunnel: down('host_offline', T0, { retryAt: T0 + 8300 }) });
    p.at(2000);
    expect(p.look().wakeAt).toBe(T0 + 2300);
    expect(p.at(2300).toast?.retry).toBe('6 秒后自动重试');
  });

  it('不在线满 2 分钟多一个断开这台主机', () => {
    const p = page({ tunnel: down('host_offline') });
    expect(p.at(2000).toast?.disconnect).toBeUndefined();
    expect(p.look().wakeAt).toBe(T0 + 120_000);
    expect(p.at(120_000).toast?.disconnect).toBe('断开这台主机');
  });

  it('中转不认这个网页：红色，要刷新', () => {
    expect(shown(down('relay_unreachable', T0, { stopped: true }))).toMatchObject({
      level: 'danger',
      toast: { tone: 'danger', action: { kind: 'reload' } },
    });
  });

  it('整页说明的状态和版本不一致不出浮层，之后也不说已重新连接', () => {
    for (const state of [
      down('identity_failed'),
      down('version_blocked'),
      down('storage_failed'),
      down('connecting', T0, { connectedOnce: false }),
      down('host_offline', T0, { connectedOnce: false }),
    ])
      expect(shown(state), state.status).toMatchObject({ level: 'none', toast: undefined });
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    p.at(2000);
    expect(p.at(3000, { tunnel: down('identity_failed') }).toast).toBeUndefined();
    expect(p.at(4000, { tunnel: tunnel() }).toast).toBeUndefined();
  });
});

describe('收起', () => {
  const offline = () => page({ tunnel: down('host_offline') });

  it('收起后只剩颜色；同一个状态不再浮出来', () => {
    const p = offline();
    p.at(2000);
    expect(p.dismiss()).toMatchObject({ level: 'caution', toast: undefined });
    expect(p.at(30_000).toast).toBeUndefined();
  });

  it('状态变了再浮出来，满 2 分钟也算', () => {
    const p = offline();
    p.at(2000);
    p.dismiss();
    expect(p.at(3000, { tunnel: down('relay_unreachable', T0 + 3000, { downSince: T0 }) }).toast?.title).toBe(
      '连不上中转服务',
    );
    p.dismiss();
    expect(p.at(4000, { tunnel: down('host_offline') }).toast).toBeDefined();
    p.dismiss();
    expect(p.at(120_000).toast?.disconnect).toBe('断开这台主机');
  });

  it('切到别处再回来不算状态变化：收起的不因此浮出来', () => {
    const p = offline();
    p.at(2000);
    p.dismiss();
    expect(p.at(60_000, { quietFrom: T0 + 60_000 })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(62_000)).toMatchObject({ level: 'caution', toast: undefined });
  });

  it('轻档没有收起', () => {
    const p = page({ tunnel: down('reconnecting') });
    p.at(2000);
    expect(p.dismiss().toast).toBeDefined();
  });
});

describe('回到前台', () => {
  it('离开时就断着：回来后重新给 2 秒，还没好才说', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    p.at(2000);
    expect(p.at(40_000, { quietFrom: T0 + 40_000 })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.look().wakeAt).toBe(T0 + 42_000);
    expect(p.at(41_999).toast).toBeUndefined();
    expect(p.at(42_000).toast?.title).toBe('正在重新连接…');
  });

  it('回来的 2 秒里好了：不说已重新连接', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    p.at(2000);
    p.at(40_000, { quietFrom: T0 + 40_000 });
    expect(p.at(41_000, { tunnel: tunnel({ connectedAt: T0 + 41_000 }) }).toast).toBeUndefined();
  });
});

describe('浏览器说没网了', () => {
  it('隧道还没发觉：照样说正在重新连接', () => {
    const p = page();
    expect(p.at(0, { offlineSince: T0, push: { downSince: T0 } }).level).toBe('none');
    expect(p.at(2000).toast?.title).toBe('正在重新连接…');
  });

  it('本机入口没有隧道，只说推送通道', () => {
    const p = page({ tunnel: undefined });
    p.at(0, { offlineSince: T0, push: { downSince: T0 } });
    expect(p.at(2000).toast?.title).toBe('推送通道断开了，页面可能不是最新的');
  });
});

describe('推送通道', () => {
  it('只有推送通道断了：满 2 秒说页面可能不是最新的，轻档', () => {
    for (const source of [tunnel(), undefined]) {
      const p = page({ tunnel: source });
      expect(p.at(0, { push: { downSince: T0 } }).level).toBe('none');
      expect(p.at(2000)).toMatchObject({
        level: 'caution',
        toast: { title: '推送通道断开了，页面可能不是最新的', heavy: false },
      });
    }
  });

  it('隧道也断着：只说隧道那一条', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting'), push: { downSince: T0 } });
    expect(p.at(10_000).toast?.title).toBe('正在重新连接…');
  });

  it('版本不一致时不提示', () => {
    for (const versions of ['mismatch', 'unreadable'] as const) {
      const p = page({ tunnel: undefined, versions });
      p.at(0, { push: { downSince: T0 } });
      expect(p.at(10_000).toast).toBeUndefined();
    }
  });

  it('正在更新时不提示，顶栏和菜单也没有颜色，没更新好的写照常说', () => {
    for (const tunnelOf of [undefined, down('host_offline', T0, { unknown: 1 })]) {
      const p = page({ tunnel: tunnelOf, push: { downSince: T0 } });
      expect(p.at(10_000).level).not.toBe('none');
      const during = p.at(20_000, { updating: true });
      expect([during.level, during.toast, during.unknown !== undefined]).toEqual(['none', undefined, !!tunnelOf]);
      // Over, and the connection is not back yet: said at once, unless the page is given its grace anew.
      expect(p.at(30_000, { updating: false, quietFrom: T0 + 30_000 }).toast).toBeUndefined();
      expect(p.at(32_000).toast).toBeDefined();
    }
  });

  it('隧道好了推送还没好：2 秒交接里照旧说正在重新连接，不说推送通道', () => {
    const p = page();
    p.at(0, { tunnel: down('host_offline'), push: { downSince: T0 } });
    p.at(2000);
    const back = tunnel({ connectedAt: T0 + 10_000 });
    expect(p.at(10_000, { tunnel: back }).toast).toMatchObject({ title: '正在重新连接…', heavy: false });
    expect(p.look().wakeAt).toBe(T0 + 12_000);
    expect(p.at(11_000, { push: { downSince: undefined } }).toast?.title).toBe('已重新连接');
  });

  it('交接过了推送还没好：换成推送通道那条', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting'), push: { downSince: T0 } });
    p.at(2000);
    p.at(10_000, { tunnel: tunnel({ connectedAt: T0 + 10_000 }) });
    expect(p.at(12_000).toast?.title).toBe('推送通道断开了，页面可能不是最新的');
  });

  it('换隧道（试探成功、切换）：隧道一直是 connected，推送通道断开不到两秒又好了，什么都不显示', () => {
    const p = page({ tunnel: tunnel({ connectedAt: T0 - 60_000, path: 'relay' }) });
    expect(p.at(0)).toMatchObject({ level: 'none', toast: undefined });
    const direct = tunnel({ connectedAt: T0 + 10, path: 'direct' });
    expect(p.at(10, { tunnel: direct, push: { downSince: T0 + 10 } })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(1500)).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(1600, { push: { downSince: undefined } })).toMatchObject({ level: 'none', toast: undefined });
    expect(p.at(5000)).toMatchObject({ level: 'none', toast: undefined, menu: { label: '直连 · 已连接' } });
  });

  it('宽限里隧道就好了：推送从隧道接上时起算，不闪那一下', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting'), push: { downSince: T0 } });
    expect(p.at(1900, { tunnel: tunnel({ connectedAt: T0 + 1900 }) }).toast).toBeUndefined();
    expect(p.at(2100).toast).toBeUndefined();
    expect(p.at(2200, { push: { downSince: undefined } }).toast).toBeUndefined();
  });
});

describe('已重新连接', () => {
  it('提示过之后恢复：说 2 秒就撤，顶栏当即复原', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    p.at(2000);
    expect(p.at(5000, { tunnel: tunnel() })).toMatchObject({
      level: 'none',
      toast: { title: '已重新连接', restored: true },
    });
    expect(p.look().wakeAt).toBe(T0 + 7000);
    expect(p.at(6999).toast?.restored).toBe(true);
    expect(p.at(7000).toast).toBeUndefined();
  });

  it('说着已重新连接又断了：当即撤掉，重新给宽限', () => {
    const p = page();
    p.at(0, { tunnel: down('reconnecting') });
    p.at(2000);
    p.at(3000, { tunnel: tunnel() });
    expect(p.at(3500, { tunnel: down('reconnecting', T0 + 3500) }).toast).toBeUndefined();
    expect(p.at(5500).toast?.title).toBe('正在重新连接…');
  });
});

describe('结果未确认', () => {
  it('单独一条，立刻出现，和连接浮层、版本不一致都无关；不改顶栏颜色', () => {
    expect(page({ tunnel: tunnel({ unknown: 1 }) }).at(0)).toMatchObject({
      level: 'none',
      toast: undefined,
      unknown: { title: '结果未确认', action: { kind: 'acknowledge' } },
    });
    const p = page({ tunnel: down('host_offline', T0, { unknown: 2 }), versions: 'mismatch' });
    expect(p.at(0).unknown?.body).toContain('2 个操作');
    p.at(2000);
    p.dismiss();
    expect(p.at(3000).unknown).toBeDefined();
  });
});

describe('菜单里那一行', () => {
  it('托管页面：经中转、已连接和延迟；还没测到不写', () => {
    expect(page({ tunnel: tunnel({ rttMs: 82 }) }).at(0).menu).toEqual({
      tone: 'ok',
      label: '经中转 · 已连接',
      detail: '82 ms',
    });
    expect(page().at(0).menu).toEqual({ tone: 'ok', label: '经中转 · 已连接' });
  });

  it('有问题时写当前状态；宽限里仍写已连接', () => {
    const p = page();
    expect(p.at(0, { tunnel: down('host_offline') }).menu.label).toBe('经中转 · 已连接');
    expect(p.at(2000).menu).toEqual({ tone: 'caution', label: 'Mac 现在不在线' });
    expect(p.dismiss().menu.label).toBe('Mac 现在不在线');
  });

  it('本机入口', () => {
    const p = page({ tunnel: undefined });
    expect(p.at(0).menu).toEqual({ tone: 'ok', label: '本机入口' });
    p.at(0, { push: { downSince: T0 } });
    expect(p.at(2000).menu).toEqual({ tone: 'caution', label: '推送通道断开' });
  });
});

// ---- properties --------------------------------------------------------------------------------

type Sources = Omit<SignalInput, 'now'>;
interface Step {
  /** Time since the previous step, in tenths of a second. */
  after: number;
  kind: 'down' | 'up' | 'push_down' | 'push_up' | 'unknown' | 'ack' | 'offline' | 'online' | 'away' | 'versions' | 'update';
  status: ConnectionStatus;
  retryIn: number | undefined;
  stopped: boolean;
}

const steps = fc.array(
  fc.record<Step>({
    // Mostly around the grace, now and then far past the two minutes.
    after: fc.oneof(
      { arbitrary: fc.integer({ min: 0, max: 40 }), weight: 6 },
      { arbitrary: fc.constantFrom(19, 20, 21), weight: 2 },
      { arbitrary: fc.integer({ min: 1000, max: 1500 }), weight: 1 },
    ),
    kind: fc.constantFrom(
      'down',
      'up',
      'push_down',
      'push_up',
      'unknown',
      'ack',
      'offline',
      'online',
      'away',
      'versions',
      'update',
    ),
    status: fc.constantFrom(
      'reconnecting',
      'host_offline',
      'relay_unreachable',
      'busy',
      'identity_failed',
      'auth_required',
    ),
    retryIn: fc.option(fc.integer({ min: 1, max: 300 }), { nil: undefined }),
    stopped: fc.boolean(),
  }),
  { minLength: 1, maxLength: 14 },
);

/** The sources after one step, as the connection and the stream would keep them. */
function apply(sources: Sources, step: Step, now: number, hosted: boolean): Sources {
  const next: Sources = { ...sources, push: { ...sources.push } };
  const state = sources.tunnel;
  if (step.kind === 'down' && state) {
    const status = step.status;
    const good = status === 'auth_required';
    next.tunnel = {
      ...state,
      status,
      since: state.status === status ? state.since : now,
      downSince: good ? undefined : (state.downSince ?? now),
      retryAt: step.retryIn === undefined ? undefined : now + step.retryIn * 100,
      stopped: status === 'relay_unreachable' && step.stopped,
    };
  } else if (step.kind === 'up' && state)
    next.tunnel = {
      ...state,
      status: 'connected',
      since: now,
      downSince: undefined,
      retryAt: undefined,
      stopped: false,
      connectedAt: now,
    };
  else if (step.kind === 'unknown' && state) next.tunnel = { ...state, unknown: state.unknown + 1 };
  else if (step.kind === 'ack' && state) next.tunnel = { ...state, unknown: 0 };
  else if (step.kind === 'push_down') next.push.downSince ??= now;
  else if (step.kind === 'push_up') next.push.downSince = undefined;
  else if (step.kind === 'offline') next.offlineSince ??= now;
  else if (step.kind === 'online') next.offlineSince = undefined;
  else if (step.kind === 'away') next.quietFrom = now;
  else if (step.kind === 'versions') next.versions = sources.versions === 'equal' ? 'mismatch' : 'equal';
  else if (step.kind === 'update') next.updating = !sources.updating;
  return hosted ? next : { ...next, tunnel: undefined };
}

function timeline(list: Step[], hosted: boolean): { at: number; sources: Sources }[] {
  let sources: Sources = {
    tunnel: hosted ? tunnel() : undefined,
    push: { downSince: undefined },
    versions: 'equal',
    updating: false,
    offlineSince: undefined,
    quietFrom: 0,
  };
  let now = T0;
  return [
    { at: now, sources },
    ...list.map((step) => {
      now += step.after * 100;
      sources = apply(sources, step, now, hosted);
      return { at: now, sources };
    }),
  ];
}

const END_MS = 5000;

/** Looks every tenth of a second, or only when an input changes and when the last answer asked to be woken. */
function drive(list: { at: number; sources: Sources }[], dense: boolean): Map<number, ConnectionSignal> {
  const end = list.at(-1)!.at + END_MS;
  const seen = new Map<number, ConnectionSignal>();
  let memory = initialSignalMemory;
  let wakeAt: number | undefined;
  let last: ConnectionSignal | undefined;
  let index = 0;
  let sources = list[0]!.sources;
  for (let now = T0; now <= end; now += 100) {
    let changed = false;
    // Several steps may share a moment: each is looked at, as each notifies.
    while (index < list.length && list[index]!.at === now) {
      sources = list[index++]!.sources;
      const result = connectionSignal({ ...sources, now }, memory);
      ({ memory, wakeAt } = result);
      last = result.signal;
      changed = true;
    }
    if (!changed && (dense || (wakeAt !== undefined && wakeAt <= now))) {
      const result = connectionSignal({ ...sources, now }, memory);
      ({ memory, wakeAt } = result);
      last = result.signal;
    }
    seen.set(now, last!);
  }
  return seen;
}

describe('property', () => {
  const run = (check: (list: Step[], hosted: boolean) => void) => fc.assert(fc.property(steps, fc.boolean(), check));

  it('只在输入变化和 wakeAt 时看，和每 0.1 秒看一次说的一样', () => {
    run((list, hosted) => {
      const moments = timeline(list, hosted);
      expect(drive(moments, false)).toEqual(drive(moments, true));
    });
  });

  it('之前没在提示时，问题开始后 2 秒内什么都不说', () => {
    run((list, hosted) => {
      const moments = timeline(list, hosted);
      const seen = drive(moments, true);
      // Quiet and well at one moment: nothing may show within two seconds of it.
      for (const { at, sources } of moments) {
        const well =
          !sources.tunnel?.downSince && sources.push.downSince === undefined && sources.offlineSince === undefined;
        if (!well || seen.get(at)!.level !== 'none') continue;
        const next = moments.find((moment) => moment.at > at)?.at ?? at + END_MS;
        for (let now = at; now < Math.min(next, at + 2000); now += 100) expect(seen.get(now)!.level).toBe('none');
        const after = moments.filter((moment) => moment.at > at && moment.at < at + 2000);
        for (const moment of after)
          expect(seen.get(moment.at)!.level, `${moment.at - at} ms after being well`).toBe('none');
      }
    });
  });

  it('结果未确认出现当且仅当有未确认的写；版本不一致不出推送那条；本机入口不提中转', () => {
    run((list, hosted) => {
      const moments = timeline(list, hosted);
      const seen = drive(moments, true);
      for (const { at, sources } of moments) {
        // The last step of a moment is the one seen.
        if (moments.findLast((moment) => moment.at === at)!.sources !== sources) continue;
        const signal = seen.get(at)!;
        expect(signal.unknown !== undefined).toBe((sources.tunnel?.unknown ?? 0) > 0);
        if (sources.versions !== 'equal') expect(signal.toast?.key).not.toBe('push');
        if (sources.updating) expect([signal.level, signal.toast]).toEqual(['none', undefined]);
        if (!hosted) expect(JSON.stringify(signal)).not.toContain('中转');
      }
    });
  });

  it('已重新连接只跟在一条提示后面', () => {
    run((list, hosted) => {
      let problem = false;
      for (const signal of drive(timeline(list, hosted), true).values()) {
        if (signal.toast?.restored) expect(problem).toBe(true);
        else problem = signal.level !== 'none';
      }
    });
  });
});
