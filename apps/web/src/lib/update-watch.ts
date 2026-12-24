import type { UpdateRun, UpdateStatus } from './api/types.ts';
import type { ReloadOutcome } from './connection/reload.ts';
import type { VersionState } from './connection/versions.ts';
import type { UnsavedEdits } from './unsaved-edits.ts';
import type { WatchView } from './update-view.ts';

// A page through a restart of Vibench (kb/plans/2026-12-23-in-app-update/pages.md W2–W7). While the Server is away nobody
// can be asked, so the page goes by what it saw last: a restart was coming, and now the connection is gone. It asks for
// the versions every two seconds, and once somebody answers it learns how the update ended, or, when the new version has
// another API, no more than that another version runs. The Mac's own page then reloads itself, once, if it saw the update
// begin; the hosted page is changed by VersionControl. How an update ended is said only by the run the Server tells
// (update-view.ts): that the new version answers does not mean that the update succeeded.

/** A restart as this browser remembers it, also for a page opened in the middle of it. */
interface Memo {
  /** null: only the 503 of a Server that is being tried was seen, never the run. */
  id: string | null;
  kind: 'upgrade' | 'rollback';
  from: string | null;
  to: string | null;
  limitMs: number;
  /** When the restart was first seen, or the connection went; null while the checks before it go on. */
  since: number | null;
  reverting: boolean;
  /** When the run was last seen: with `limitMs` it says when this is of no use any more. */
  seenAt: number;
  /** How it ended was read: only a tab that slept through it still wants to know that there was one. */
  over?: true;
}

type Stale = Extract<WatchView, { is: 'stale' }>;

/** The parts of the page this looks at and acts on; app/runtime.ts has the real ones. */
export interface WatchPage {
  /** The Mac's own page, which reloads itself; the hosted one is changed by `change`. */
  local: () => boolean;
  /** This page's build (lib/web-build.ts). */
  build: string;
  gate: {
    readonly state: VersionState;
    watch: (listener: () => void) => () => void;
    check: () => Promise<VersionState>;
  };
  stream: {
    readonly downSince: number | undefined;
    watch: (listener: () => void) => () => void;
    reconnect: () => void;
  };
  /** The browser says the page is back after a while away; `cameBack` gives the connection's notice its grace anew. */
  presence: { readonly state: { quietFrom: number }; cameBack: () => void };
  /** The hosted page's change of version, and what it has come to (VersionControl). */
  change: { readonly view: { outcome: ReloadOutcome | undefined }; watch: (listener: () => void) => () => void };
  unsaved: Pick<UnsavedEdits, 'current' | 'release'>;
  /** Reads GET /api/update anew, for the whole page. Throws; `lostLogin` says of what it threw that nobody is logged in. */
  read: () => Promise<UpdateStatus>;
  lostLogin: (error: unknown) => boolean;
  /** Writes the drafts down; false when one could not be. */
  flushDrafts: () => boolean;
  reload: () => void;
  /** This tab's storage: which updates it reloaded for. */
  marks: () => Pick<Storage, 'getItem' | 'setItem'> | undefined;
  /** This browser's. */
  kept: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  clock: { now: () => number; every: (run: () => void, ms: number) => () => void };
}

export const RESTART_KEY = 'vibench.update.restart.v1';
const MARK = 'vibench:update-reload:';

const TICK_MS = 1000;
/** The push channel tries again only after five seconds: a restart is often over by then. */
const TICKS_A_CHECK = 2;
/** The Server did not say how long it may take: longer than any but a very large database needs. */
const USUAL_LIMIT_MS = 180_000;
const KEPT_BEYOND_MS = 10 * 60_000;
/** Back from the background the connection needs a moment before it may be called lost. */
const BACK_MS = 10_000;

export class UpdateWatch {
  /** What the page says of it; stable while it does not change. */
  view: WatchView = undefined;
  private readonly page: WatchPage;
  private readonly listeners = new Set<() => void>();
  private host = 'local';
  private memo: Memo | undefined;
  /** This page saw the update under way, and so may reload itself after it. */
  private saw = false;
  private stale: Stale | undefined;
  private reloading = false;
  private stopTicking: (() => void) | undefined;
  private ticks = 0;
  private asking = false;
  private unwatch: (() => void)[] = [];

  constructor(page: WatchPage) {
    this.page = page;
  }

  /** `host`: whose page this is, `local` for the Mac's own. */
  start(host = 'local'): void {
    this.stop();
    this.host = host;
    const { gate, stream, change } = this.page;
    this.unwatch = [
      gate.watch(() => this.versions(gate.state)),
      stream.watch(() => this.connection()),
      change.watch(() => this.tell()),
    ];
    this.versions(gate.state);
  }

  stop(): void {
    for (const stop of this.unwatch) stop();
    this.unwatch = [];
    this.drop();
    this.stale = undefined;
    this.saw = false;
    this.reloading = false;
    this.tell();
  }

  /** For useSyncExternalStore. */
  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The Server is being restarted or tried: what does not answer now is no fault to tell of. */
  get quiet(): boolean {
    return this.view !== undefined && this.view.is !== 'stale';
  }

  /** What the Server says now, each time the page has read it. */
  status(status: UpdateStatus): void {
    const { run } = status;
    if (this.reloading) return;
    if (run?.state === 'running' && run.kind !== 'download') return this.running(run);
    const followed = this.memo;
    if (run && run.state !== 'running' && run.kind !== 'download') this.ended(run, followed);
    else if (followed) this.over();
  }

  /** 刷新, by the user: the drafts first. Not when they cannot be kept, unless that has been said already. */
  reload = (): void => {
    const { flushDrafts, reload, unsaved } = this.page;
    const told = this.stale?.why === 'drafts';
    if (!flushDrafts() && !told) {
      if (this.stale) this.stale = { ...this.stale, why: 'drafts' };
      return this.tell();
    }
    unsaved.release();
    this.reloading = true;
    reload();
  };

  /** The host is not this page's any more. */
  forget(): void {
    this.write(undefined);
    this.stop();
  }

  private running(run: UpdateRun): void {
    const { clock } = this.page;
    const before = this.memo?.id === run.id ? this.memo : undefined;
    const restarting = run.step === 'restarting' || run.step === 'confirming' || run.step === 'reverting';
    this.saw = true;
    this.stale = undefined;
    this.memo = {
      id: run.id,
      kind: run.kind === 'rollback' ? 'rollback' : 'upgrade',
      from: run.from,
      to: run.to,
      limitMs: run.restartLimitMs || USUAL_LIMIT_MS,
      // Back while the checks go on: it was the network, not the restart.
      since: restarting ? (before?.since ?? clock.now()) : null,
      reverting: run.step === 'reverting',
      seenAt: clock.now(),
    };
    this.write(this.memo);
    this.follow();
  }

  /** The last change of version that is over. `followed`: the one this page was following, or knew of. */
  private ended(run: UpdateRun, followed: Memo | undefined): void {
    const { state } = this.page.gate;
    this.settled(run.id);
    if (
      this.page.local() &&
      run.state !== 'cancelled' &&
      state.status === 'equal' &&
      state.host.build !== this.page.build
    )
      return this.another({
        id: run.id,
        kind: run.kind === 'rollback' ? 'rollback' : 'upgrade',
        to: run.state === 'failed' && run.failure?.outcome === 'reverted' ? run.from : run.to,
        same: true,
        won: run.state === 'succeeded',
      });
    if (followed) this.over();
    else if (this.stale) {
      this.stale = undefined;
      this.tell();
    }
  }

  private versions(state: VersionState): void {
    if (this.reloading) return;
    if (state.status === 'offline') {
      this.away(state.updating === true);
      return;
    }
    if (state.status !== 'mismatch') {
      if (state.status === 'equal' && this.memo && this.memo.since !== null) void this.ask();
      return this.tell();
    }
    const memo = this.memo ?? this.read();
    if (!memo) return this.tell();
    if (!this.page.local()) {
      // The page is changed into the one that goes with the Mac: until then this is still the update.
      this.memo ??= { ...memo, since: memo.since ?? this.page.clock.now() };
      return this.tell();
    }
    const { apiVersion, tunnelVersion } = state.host;
    this.another({
      id: memo.id ?? `${apiVersion}.${tunnelVersion}`,
      kind: memo.kind,
      to: memo.to ?? '新版本',
      same: false,
      won: false,
    });
  }

  /** The push channel went while the checks were on: asks at once whether that was the restart. */
  private connection(): void {
    const { stream, gate } = this.page;
    if (this.memo && this.memo.since === null && stream.downSince !== undefined && !this.reloading) void gate.check();
  }

  /** Nobody answers, or only to say that a new version is being tried. */
  private away(updating: boolean): void {
    const { clock } = this.page;
    if (!this.memo) {
      const kept = this.read();
      if (kept && !kept.over) this.memo = kept;
      else if (updating)
        this.memo = {
          id: null,
          kind: 'upgrade',
          from: null,
          to: null,
          limitMs: USUAL_LIMIT_MS,
          since: null,
          reverting: false,
          seenAt: clock.now(),
        };
      if (updating) this.saw = true;
    }
    const { memo } = this;
    if (!memo) return this.tell();
    if (memo.since === null) {
      this.memo = { ...memo, since: clock.now() };
      if (memo.id !== null) this.write(this.memo);
    }
    this.follow();
  }

  /** Another version than this page's runs. */
  private another({ id, kind, to, same, won }: Omit<Stale, 'is' | 'why'> & { id: string }): void {
    if (this.stale) return;
    const { unsaved, flushDrafts, reload } = this.page;
    const wait = (why: Stale['why']) => {
      this.stale = { is: 'stale', kind, to, same, won, why };
      // With another API nothing goes over the connection until the page is reloaded.
      if (same) this.back();
      this.drop();
      this.tell();
    };
    const mark = MARK + id;
    // Reloaded for it already and still the old page: not again, by itself.
    if (!this.saw || this.marked(mark) || unsaved.current !== undefined) return wait('away');
    if (!flushDrafts()) return wait('drafts');
    if (!this.mark(mark)) return wait('away');
    this.reloading = true;
    this.settled(id);
    this.stopTicking?.();
    // Read as over before the connection was seen to go: until the page is gone, this is still the restart.
    if (this.memo) this.memo.since ??= this.page.clock.now();
    this.tell();
    reload();
  }

  /** It is over, and this page is of the version that runs. */
  private over(): void {
    this.back();
    this.drop();
    this.stale = undefined;
    this.saw = false;
    this.tell();
  }

  /** The Server is there again and the page stays: the push channel does not wait for its next try, nor is it said to be gone. */
  private back(): void {
    const { stream, presence } = this.page;
    if (this.memo?.since === null || stream.downSince === undefined) return;
    presence.cameBack();
    stream.reconnect();
  }

  private settled(id: string): void {
    const kept = this.read();
    if (kept?.id === id && !kept.over) this.write({ ...kept, over: true });
  }

  private drop(): void {
    this.memo = undefined;
    this.stopTicking?.();
    this.stopTicking = undefined;
  }

  /** From the restart on, asks again and again, and counts the seconds. */
  private follow(): void {
    if (this.memo?.since === null) {
      this.stopTicking?.();
      this.stopTicking = undefined;
    } else if (!this.stopTicking) {
      this.ticks = 0;
      this.stopTicking = this.page.clock.every(() => this.tick(), TICK_MS);
    }
    this.tell();
  }

  private tick(): void {
    this.ticks += 1;
    this.tell();
    if (this.ticks % TICKS_A_CHECK === 0) void this.ask();
  }

  private async ask(): Promise<void> {
    if (this.asking || this.reloading) return;
    this.asking = true;
    const { gate, read, lostLogin } = this.page;
    const asked = this.memo;
    try {
      const { status } = await gate.check();
      // What it says of the versions was heard already (`versions`).
      if (status !== 'equal' || !this.memo) return;
      this.status(await read());
    } catch (error) {
      // Nobody may read it here (the login page): that the versions are equal is all there is to know.
      if (this.memo === asked && (asked?.id === null || lostLogin(error))) this.over();
    } finally {
      this.asking = false;
    }
  }

  private look(): WatchView {
    const { memo, stale } = this;
    const { clock, presence, gate, local, change } = this.page;
    if (memo && memo.since !== null) {
      if (!local() && gate.state.status === 'mismatch') {
        const changing = change.view.outcome;
        if (changing === 'unsaved')
          return { is: 'stale', kind: memo.kind, to: memo.to ?? '新版本', same: false, won: false, why: 'away' };
        // What else can come of it the version notice says.
        if (changing !== undefined && changing !== 'switching' && changing !== 'reloading') return undefined;
      }
      const now = clock.now();
      const { kind, from, to, since, limitMs, reverting } = memo;
      const lost = now - since > limitMs && now - presence.state.quietFrom > BACK_MS && !this.reloading;
      return {
        is: lost ? 'lost' : reverting ? 'reverting' : 'restarting',
        kind,
        from,
        to,
        seconds: Math.floor((now - since) / 1000),
      };
    }
    return stale;
  }

  private tell(): void {
    const next = this.look();
    if (JSON.stringify(next) === JSON.stringify(this.view)) return;
    this.view = next;
    for (const listener of this.listeners) listener();
  }

  private marked(key: string): boolean {
    try {
      return this.page.marks()?.getItem(key) != null;
    } catch {
      return false;
    }
  }

  private mark(key: string): boolean {
    try {
      const marks = this.page.marks();
      marks?.setItem(key, '1');
      return marks !== undefined;
    } catch {
      return false;
    }
  }

  private key(): string {
    return `${RESTART_KEY}:${this.host}`;
  }

  private write(memo: Memo | undefined): void {
    try {
      if (memo) this.page.kept()?.setItem(this.key(), JSON.stringify(memo));
      else this.page.kept()?.removeItem(this.key());
    } catch {
      // Without storage only this page knows.
    }
  }

  private read(): Memo | undefined {
    try {
      const memo = JSON.parse(this.page.kept()?.getItem(this.key()) ?? 'null') as Memo | null;
      if (!memo || typeof memo.seenAt !== 'number' || typeof memo.limitMs !== 'number') return undefined;
      const { now } = this.page.clock;
      return now() - memo.seenAt < memo.limitMs + KEPT_BEYOND_MS ? memo : undefined;
    } catch {
      return undefined;
    }
  }
}
