import { describe, expect, it } from 'vitest';
import type { UpdateStatus } from '../src/lib/api/types.ts';
import type { ReloadOutcome } from '../src/lib/connection/reload.ts';
import type { VersionState } from '../src/lib/connection/versions.ts';
import type { Unsaved } from '../src/lib/update-view.ts';
import { RESTART_KEY, UpdateWatch, type WatchPage } from '../src/lib/update-watch.ts';
import { failedRun, NOW, run, status } from './support/update-status.ts';

// One page through a restart of its Mac (kb/plans/2026-12-23-in-app-update/pages.md W2–W7), second by second on a clock
// of the test's own.

const LOGGED_OUT = new Error('unauthorized');

/** What the Mac answers when it is asked for its versions, and for the update. */
interface Mac {
  gate: VersionState;
  update: UpdateStatus | Error;
}

const version = { apiVersion: 197, tunnelVersion: 1 };
const runs = (build: string): VersionState =>
  ({ status: 'equal', host: { ...version, build } }) as unknown as VersionState;
const differs = {
  status: 'mismatch',
  direction: 'host_newer',
  host: { apiVersion: 198, tunnelVersion: 1 },
} as unknown as VersionState;
const away: VersionState = { status: 'offline' };
const trying: VersionState = { status: 'offline', updating: true };

const checks = status({ run: run() });
const restarting = status({ run: run({ step: 'restarting' }) });
const reverting = status({ run: run({ step: 'reverting' }) });
const won = status({ current: '1.4.0', run: run({ state: 'succeeded', finishedAt: NOW }) });
const reverted = status({ run: failedRun({ code: 'start_server', outcome: 'reverted' }) });

/** A tab: what a reload keeps is handed on to the next one. */
class Tab {
  now = NOW;
  reloads = 0;
  reads = 0;
  reconnects = 0;
  unsaved: Unsaved | undefined;
  draftsKept = true;
  presence = { state: { quietFrom: 0 }, cameBack: () => void (this.presence.state = { quietFrom: this.now }) };
  readonly mac: Mac;
  readonly kept: Map<string, string>;
  readonly marks: Map<string, string>;
  readonly watch: UpdateWatch;
  private outcome: ReloadOutcome | undefined;
  private state: VersionState;
  private downSince: number | undefined;
  private readonly told = { gate: new Set<() => void>(), stream: new Set<() => void>(), change: new Set<() => void>() };
  private readonly timers = new Set<{ run: () => void; ms: number; at: number }>();

  constructor(mac: Mac, { local = true, build = 'old', kept = new Map(), marks = new Map(), now = NOW } = {}) {
    this.mac = mac;
    this.kept = kept;
    this.marks = marks;
    this.now = now;
    this.state = runs(build);
    const tab = this;
    const on = (listeners: Set<() => void>) => (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    };
    const store = (map: Map<string, string>) => ({
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    });
    const page: WatchPage = {
      local: () => local,
      build,
      gate: {
        get state() {
          return tab.state;
        },
        watch: on(this.told.gate),
        check: async () => {
          tab.versions(tab.mac.gate);
          return tab.state;
        },
      },
      stream: {
        get downSince() {
          return tab.downSince;
        },
        watch: on(this.told.stream),
        reconnect: () => void (this.reconnects += 1),
      },
      presence: this.presence,
      change: {
        get view() {
          return { outcome: tab.outcome };
        },
        watch: on(this.told.change),
      },
      unsaved: {
        get current() {
          return tab.unsaved;
        },
        release: () => {},
      },
      read: async () => {
        this.reads += 1;
        if (tab.mac.update instanceof Error) throw tab.mac.update;
        return tab.mac.update;
      },
      lostLogin: (error) => error === LOGGED_OUT,
      flushDrafts: () => tab.draftsKept,
      reload: () => void (this.reloads += 1),
      marks: () => store(marks),
      kept: () => store(kept),
      clock: {
        now: () => tab.now,
        every: (run, ms) => {
          const timer = { run, ms, at: tab.now + ms };
          this.timers.add(timer);
          return () => void this.timers.delete(timer);
        },
      },
    };
    this.watch = new UpdateWatch(page);
    this.watch.start();
  }

  versions(state: VersionState): void {
    this.state = state;
    for (const listener of this.told.gate) listener();
  }

  /** The push channel. */
  stream(up: boolean): void {
    this.downSince = up ? undefined : this.now;
    for (const listener of this.told.stream) listener();
  }

  changing(outcome: ReloadOutcome | undefined): void {
    this.outcome = outcome;
    for (const listener of this.told.change) listener();
  }

  async seconds(count: number): Promise<void> {
    for (let passed = 0; passed < count; passed += 1) {
      this.now += 1000;
      for (const timer of [...this.timers]) {
        if (timer.at > this.now) continue;
        timer.at += timer.ms;
        timer.run();
      }
      await settle();
    }
  }

  get ticking(): boolean {
    return this.timers.size > 0;
  }

  /** The page after the reload: another build, the same browser and tab. */
  next(build = 'new'): Tab {
    return new Tab(this.mac, { build, kept: this.kept, marks: this.marks, now: this.now });
  }

  /** The Server goes. */
  async gone(): Promise<void> {
    this.mac.gate = away;
    this.stream(false);
    await settle();
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
}

const tabOf = (options?: ConstructorParameters<typeof Tab>[1]) =>
  new Tab({ gate: runs(options?.build ?? 'old'), update: checks }, options);

/** A tab that saw the checks, and then the Server go. */
async function restarted(options?: ConstructorParameters<typeof Tab>[1]): Promise<Tab> {
  const tab = tabOf(options);
  tab.watch.status(checks);
  await tab.gone();
  return tab;
}

describe('更新时', () => {
  it('检查时什么都不说，一断开就是「正在更新」，每秒数一次', async () => {
    const tab = tabOf();
    tab.watch.status(checks);
    expect([tab.watch.view, tab.watch.quiet, tab.ticking]).toEqual([undefined, false, false]);
    await tab.gone();
    expect(tab.watch.view).toEqual({ is: 'restarting', kind: 'upgrade', from: '1.3.1', to: '1.4.0', seconds: 0 });
    expect(tab.watch.quiet).toBe(true);
    await tab.seconds(12);
    expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 12 });
  });

  it('检查时网断了一下又好了，不是重启', async () => {
    const tab = await restarted();
    tab.mac.gate = runs('old');
    await tab.seconds(2);
    expect([tab.watch.view, tab.ticking]).toEqual([undefined, false]);
    // And the restart after it is counted from its own beginning.
    await tab.seconds(8);
    await tab.gone();
    expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 0 });
  });

  it('没有更新时断线，不是更新', async () => {
    const tab = tabOf();
    await tab.gone();
    tab.versions(away);
    expect([tab.watch.view, tab.ticking]).toEqual([undefined, false]);
  });

  it('成功：换了网页，本机页面自己刷新一次，新的网页不再刷新', async () => {
    const tab = await restarted();
    await tab.seconds(9);
    Object.assign(tab.mac, { gate: runs('new'), update: won });
    await tab.seconds(2);
    expect([tab.reloads, tab.watch.view]).toEqual([1, expect.objectContaining({ is: 'restarting' })]);
    await tab.seconds(5);
    expect(tab.reloads).toBe(1);

    const next = tab.next();
    next.watch.status(won);
    await next.seconds(5);
    expect([next.reloads, next.watch.view, next.ticking]).toEqual([0, undefined, false]);
  });

  it('刷新后还是旧网页，不再自己刷新', async () => {
    const tab = await restarted();
    Object.assign(tab.mac, { gate: runs('new'), update: won });
    await tab.seconds(2);
    // It sees the last of the update as well: having seen it is not enough to reload again.
    const same = tab.next('old');
    same.versions(runs('new'));
    same.watch.status(status({ current: '1.4.0', run: run({ step: 'confirming' }) }));
    same.watch.status(won);
    await same.seconds(5);
    expect([same.reloads, same.watch.view]).toEqual([0, expect.objectContaining({ is: 'stale', won: true })]);
  });

  it('接口变了：不知道成没成功，也刷新', async () => {
    const tab = await restarted();
    tab.mac.gate = differs;
    await tab.seconds(2);
    expect([tab.reloads, tab.reads]).toEqual([1, 0]);
  });

  it('新版本在试，只有 503：接着等；换回的那几秒写「正在换回」，然后是结果', async () => {
    const tab = await restarted();
    tab.mac.gate = trying;
    await tab.seconds(20);
    expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 20 });
    Object.assign(tab.mac, { gate: runs('old'), update: reverting });
    await tab.seconds(2);
    expect(tab.watch.view).toMatchObject({ is: 'reverting', from: '1.3.1' });
    tab.mac.update = reverted;
    await tab.seconds(2);
    expect([tab.watch.view, tab.reloads, tab.ticking, tab.reconnects]).toEqual([undefined, 0, false, 1]);
  });

  it('过了时限还没连上才说「没有连上」，连上后自己恢复', async () => {
    const tab = await restarted();
    await tab.seconds(150);
    expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 150 });
    await tab.seconds(1);
    expect(tab.watch.view).toMatchObject({ is: 'lost', from: '1.3.1', to: '1.4.0' });
    Object.assign(tab.mac, { gate: runs('old'), update: reverted });
    await tab.seconds(2);
    expect(tab.watch.view).toBeUndefined();
  });

  it('时限以主机说的为准，没说就用 3 分钟', async () => {
    for (const [restartLimitMs, limit] of [
      [600_000, 600],
      [0, 180],
    ] as const) {
      const tab = tabOf();
      tab.watch.status(status({ run: run({ restartLimitMs }) }));
      await tab.gone();
      await tab.seconds(limit);
      expect(tab.watch.view).toMatchObject({ is: 'restarting' });
      await tab.seconds(1);
      expect(tab.watch.view).toMatchObject({ is: 'lost' });
    }
  });

  it('合盖很久再打开：先等 10 秒，不马上说没连上', async () => {
    const tab = await restarted();
    tab.now += 3_600_000;
    tab.presence.cameBack();
    await tab.seconds(9);
    expect(tab.watch.view).toMatchObject({ is: 'restarting' });
    await tab.seconds(2);
    expect(tab.watch.view).toMatchObject({ is: 'lost' });
  });
});

describe('不自己刷新', () => {
  const after = async (change: (tab: Tab) => void, gate: VersionState = runs('new')) => {
    const tab = await restarted();
    change(tab);
    Object.assign(tab.mac, { gate, update: won });
    await tab.seconds(2);
    return tab;
  };

  it('有没保存的、没发出的存不下', async () => {
    const edited = await after((tab) => void (tab.unsaved = 'prompt'));
    // It stays, so the push channel is not left to its own five seconds, nor said to be gone meanwhile.
    expect([edited.reconnects, edited.presence.state.quietFrom]).toEqual([1, edited.now]);
    expect([edited.reloads, edited.watch.view]).toEqual([
      0,
      { is: 'stale', kind: 'upgrade', to: '1.4.0', same: true, won: true, why: 'away' },
    ]);
    const full = await after((tab) => void (tab.draftsKept = false), differs);
    expect([full.reloads, full.watch.view]).toEqual([
      0,
      { is: 'stale', kind: 'upgrade', to: '1.4.0', same: false, won: false, why: 'drafts' },
    ]);
    // Told already that they are lost: 刷新 does.
    full.watch.reload();
    expect(full.reloads).toBe(1);
  });

  it('点「刷新」时才发现存不下：先说，再点一次才刷新', async () => {
    const tab = await after((held) => void (held.unsaved = 'edit'));
    tab.draftsKept = false;
    tab.watch.reload();
    expect([tab.reloads, tab.watch.view]).toEqual([0, expect.objectContaining({ why: 'drafts' })]);
    tab.watch.reload();
    expect(tab.reloads).toBe(1);
  });

  it('睡过了整个更新的标签页只提示', async () => {
    const kept = new Map<string, string>();
    const awake = await restarted({ kept });
    const asleep = new Tab(awake.mac, { kept });
    Object.assign(awake.mac, { gate: runs('new'), update: won });
    await awake.seconds(2);
    expect(awake.reloads).toBe(1);
    asleep.versions(runs('new'));
    asleep.watch.status(won);
    expect([asleep.reloads, asleep.watch.view]).toEqual([0, expect.objectContaining({ is: 'stale', won: true })]);
    // The same where the API differs, and the page cannot read how it ended.
    const other = new Tab({ gate: differs, update: won }, { kept });
    other.versions(differs);
    expect([other.reloads, other.watch.view]).toEqual([
      0,
      expect.objectContaining({ is: 'stale', to: '1.4.0', won: false }),
    ]);
  });

  it('不知道有过更新时，版本不同是版本提示的事', () => {
    const tab = tabOf();
    tab.versions(differs);
    expect(tab.watch.view).toBeUndefined();
  });
});

describe('重启到一半才打开的网页', () => {
  it('同一个浏览器记得要更新到哪一版，从开始时数起', async () => {
    const tab = await restarted();
    await tab.seconds(20);
    const late = tab.next('old');
    late.versions(away);
    expect(late.watch.view).toMatchObject({ is: 'restarting', to: '1.4.0', seconds: 20 });
  });

  it('什么都不记得：503 说明正在更新，不写版本号；登录页读不到结果，连上就收起', async () => {
    const tab = tabOf();
    tab.mac.gate = trying;
    tab.versions(trying);
    expect(tab.watch.view).toEqual({ is: 'restarting', kind: 'upgrade', from: null, to: null, seconds: 0 });
    Object.assign(tab.mac, { gate: runs('old'), update: LOGGED_OUT });
    await tab.seconds(2);
    expect([tab.watch.view, tab.ticking]).toEqual([undefined, false]);
  });

  it('已经结束的更新，之后断线不再说「正在更新」', async () => {
    const tab = await restarted();
    Object.assign(tab.mac, { gate: runs('old'), update: reverted });
    await tab.seconds(2);
    tab.stream(true);
    await tab.gone();
    tab.versions(away);
    expect(tab.watch.view).toBeUndefined();
    const later = tab.next('old');
    later.versions(away);
    expect(later.watch.view).toBeUndefined();
  });

  it('留下的记录过期后不用', () => {
    const kept = new Map([[`${RESTART_KEY}:local`, 'not json']]);
    const broken = new Tab({ gate: away, update: checks }, { kept });
    broken.versions(away);
    expect(broken.watch.view).toBeUndefined();
    const old = tabOf();
    old.watch.status(checks);
    const next = new Tab(old.mac, { kept: old.kept, now: NOW + 24 * 3_600_000 });
    next.versions(away);
    expect(next.watch.view).toBeUndefined();
  });
});

describe('手机上的托管网页', () => {
  it('换网页由版本控制做：这期间还是「正在更新」，换不了的由它说', async () => {
    const tab = await restarted({ local: false });
    tab.mac.gate = differs;
    await tab.seconds(2);
    expect(tab.watch.view).toMatchObject({ is: 'restarting' });
    tab.changing('switching');
    expect(tab.watch.view).toMatchObject({ is: 'restarting' });
    tab.changing('unsaved');
    expect(tab.watch.view).toMatchObject({ is: 'stale', to: '1.4.0', same: false });
    tab.changing('no_page');
    expect([tab.watch.view, tab.watch.quiet, tab.reloads]).toEqual([undefined, false, 0]);
  });

  it('接口没变就没有要换的网页', async () => {
    const tab = await restarted({ local: false });
    Object.assign(tab.mac, { gate: runs('new'), update: won });
    await tab.seconds(2);
    expect([tab.watch.view, tab.reloads, tab.reconnects]).toEqual([undefined, 0, 1]);
  });
});

it('不看下载，也不为它做什么', async () => {
  const tab = tabOf();
  tab.watch.status(status({ run: run({ kind: 'download', step: 'downloading' }) }));
  await tab.gone();
  tab.versions(away);
  expect([tab.watch.view, tab.kept.size]).toEqual([undefined, 0]);
});

it('推送先说重启开始，断线在后', async () => {
  const tab = tabOf();
  tab.watch.status(restarting);
  expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 0 });
  await tab.gone();
  await tab.seconds(3);
  expect(tab.watch.view).toMatchObject({ is: 'restarting', seconds: 3 });
});
