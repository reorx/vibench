// What service-run does when an upgrade or a rollback has its marker there, run/upgrade.json
// (kb/plans/2026-12-23-in-app-update/transaction.md T5, T7, T9): it holds the Server that a running change starts,
// waits while the installation is being changed, and has a change nobody is working on any more undone, by a process
// of its own (recovery.ts): this one is stopped on the way.
import type { AdminPaths } from './home.ts';
import type { Clock } from './launcher.ts';
import type { ServiceName } from './launchd.ts';
import { existsSync } from 'node:fs';
import { changeOf, lockHeld, readMarker, type Marker } from './state.ts';

/** What service-run asks for; recovery.ts has the real one, tests replace it. */
export interface Recovery {
  /** Has it done by another process, which stops this very service. */
  begin(): void | Promise<void>;
  /** Notes in the marker that nothing came of it, so that nobody tries again unasked. */
  giveUp(reason: string): Promise<void>;
  /** Why `service` must not be started on what a recovery that failed left. */
  problem(service: ServiceName): string | undefined;
}

/**
 * - `none`: no marker.
 * - `starting`: a running change has got to starting the services.
 * - `underway`: it is changing the installation, not a moment to start anything.
 * - `cut short`: the marker is there and nobody is working on it.
 * - `failed`: undoing it was given up; a person decides, and the services run until then.
 */
type Change = 'none' | 'starting' | 'underway' | 'cut short' | 'failed';

export interface Watch {
  service: ServiceName;
  paths: AdminPaths;
  recovery: Recovery;
  clock: Clock;
  say: (message: string) => void;
}

const WAIT_POLL_MS = 500;
const HELD_POLL_MS = 1000;
/** A recovery that does not have the lock this long after it was begun, or after it had it, is not coming. */
const GRACE_MS = 10_000;

/** How to start the service, once it may be: a Server that is `held` lets nobody but this Mac's Dispatcher in. */
export type Start = 'plain' | 'held' | 'after failure';

/** Follows one change for one run of service-run: a recovery is begun at most once in it. */
export class ChangeWatch {
  private begunWith: number | undefined;
  private wasCutShort = false;
  private freeSince = 0;

  constructor(private readonly step: Watch) {}

  /** Resolves when the service may start, or when `signal` aborts. */
  async settle(signal: AbortSignal): Promise<Start> {
    const { clock, say } = this.step;
    let waiting = false;
    while (!signal.aborted) {
      const change = this.look();
      if (change === 'none') return 'plain';
      if (change === 'starting') return 'held';
      if (change === 'failed') return 'after failure';
      if (!waiting) say(`有升级或回滚没有结束（${change === 'underway' ? '正在进行' : '已中断'}），等它结束再启动`);
      waiting = true;
      if (change === 'cut short') await this.recover();
      await clock.sleep(WAIT_POLL_MS, signal);
    }
    return 'plain';
  }

  /** While a held Server runs. Resolves to why it has to be started anew, or to undefined once nothing holds it. */
  async whileHeld(signal: AbortSignal): Promise<string | undefined> {
    while (!signal.aborted) {
      const change = this.look();
      if (change === 'none') return undefined;
      if (change === 'failed') return '升级中断后没有退回，重新启动 Server 才会对外开放';
      if (change === 'cut short') await this.recover();
      await this.step.clock.sleep(HELD_POLL_MS, signal);
    }
    return undefined;
  }

  private look(): Change {
    const change = this.read();
    if (change === 'cut short') this.wasCutShort = true;
    else this.freeSince = this.step.clock.now();
    // A recovery takes the lock a moment before it changes the phase.
    return change === 'starting' && this.wasCutShort ? 'underway' : change;
  }

  private read(): Change {
    const { paths, say } = this.step;
    let marker: Marker | undefined;
    try {
      marker = readMarker(paths);
    } catch {
      say(`${paths.upgrade} 读不懂，当作没有进行中的升级`);
      return 'none';
    }
    if (!marker) return 'none';
    if (marker.recovery?.failedAt) return 'failed';
    if (lockHeld(paths)) return marker.phase === 'starting' ? 'starting' : 'underway';
    // A change that ends removes its marker first, then gives the lock back.
    return existsSync(paths.upgrade) ? 'cut short' : 'none';
  }

  /** Only the Server's service-run does it: the Dispatcher's waits for what comes of it. */
  private async recover(): Promise<void> {
    const { service, paths, recovery, clock, say } = this.step;
    if (service !== 'server') return;
    const marker = readMarker(paths);
    if (!marker) return;
    const attempts = marker.recovery?.attempts ?? 0;
    if (this.begunWith === undefined) {
      say(`上次的${changeOf(marker)}没有做完，也没有人在做：开始恢复，日志在 ${paths.logs}/recover.log`);
      this.begunWith = attempts;
      this.freeSince = clock.now();
      return recovery.begin();
    }
    if (clock.now() - this.freeSince < GRACE_MS) return;
    // Its own count ends this; starting on what it left would have a later one throw away what is written until then.
    if (attempts > this.begunWith) throw new Error('恢复到一半又中断了，重新启动后再试');
    say('恢复程序没有运行起来，不再自动恢复');
    await recovery.giveUp(`恢复程序没有运行起来，见 ${paths.logs}/recover.log`);
  }
}
