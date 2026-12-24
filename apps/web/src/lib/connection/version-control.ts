import type { ShellUpdates } from '../shell-update.ts';
import { changePage, startChange } from './page-change.ts';
import { forgetReloads, type ReloadOutcome, type Reloader, reloadOnce, type ReloadTarget } from './reload.ts';
import type { VersionGate } from './version-gate.ts';
import { samePair, type VersionState } from './versions.ts';

/**
 * Where the page is used from. local: served by the Mac itself (same origin as the server); it
 * only ever asks the user to reload. hosted: the published web at the relay, talking to `hostId`
 * through the tunnel (phase 3); `trusted` when the versions come over the authenticated tunnel,
 * the only ones that may make the page reload by itself.
 */
export type ConnectionMode =
  | { kind: 'local' }
  | { kind: 'hosted'; relayOrigin: string; hostId: string; trusted: boolean };

/** What the version notice is drawn from. */
export interface VersionView {
  state: VersionState;
  mode: ConnectionMode;
  /** What the last reload, by itself or by the user's button, came to; undefined before any. */
  outcome: ReloadOutcome | undefined;
}

/** What of the hosted page's offline shell the version gate uses (shell-update.ts). */
export type ShellControl = Pick<ShellUpdates, 'view' | 'watch' | 'supported' | 'use'>;

/** After these the page is asked for again, by itself now and then and when the user says so. */
const NOT_CHANGED: readonly (ReloadOutcome | undefined)[] = ['no_page', 'switch_failed'];

/**
 * What the page does about the versions the gate found. A hosted page, whichever side is newer, changes
 * into the page that goes with its Mac (page-change.ts) and reloads once by itself for that host and
 * version (reload.ts); when the site has none, or it cannot be had, the page stays and says so
 * (version-notice.ts). In a browser without service workers there is only the network's page, the
 * newest: an older one reloads into it. A page the user reloads writes its drafts down first, and does
 * not reload when they could not be, unless the user says to anyway.
 */
export class VersionControl {
  view: VersionView;
  private readonly gate: Pick<VersionGate, 'state' | 'watch' | 'check' | 'saved'>;
  private readonly reloader: Reloader;
  private readonly listeners = new Set<() => void>();
  private shell: ShellControl | undefined;
  private stopWatchingShell: (() => void) | undefined;
  /** The Mac's page is wanted: being fetched, or not to be had so far. */
  private wanted: ReloadTarget | undefined;

  constructor(
    gate: Pick<VersionGate, 'state' | 'watch' | 'check' | 'saved'>,
    options: { mode: ConnectionMode; reloader: Reloader; shell?: ShellControl },
  ) {
    this.gate = gate;
    this.reloader = options.reloader;
    this.view = { state: gate.state, mode: options.mode, outcome: undefined };
    this.useShell(options.shell);
    gate.watch(() => this.changed());
  }

  /** 刷新: the drafts written down, then the reload; not when they could not be written. */
  refresh = (): void => {
    if (!this.reloader.flushDrafts()) {
      this.update({ outcome: 'drafts_unsaved' });
      return;
    }
    // Said to be lost with the page: the browser need not ask as well.
    if (this.view.outcome === 'unsaved') this.reloader.unsaved?.release();
    this.update({ outcome: 'reloading' });
    this.reloader.reload();
  };

  /** 仍然刷新: the user knows that what could not be written down is lost; whatever can be still is. */
  forceRefresh = (): void => {
    this.reloader.flushDrafts();
    this.update({ outcome: 'reloading' });
    this.reloader.reload();
  };

  /** While the versions differ, the banner asks again now and then: the Mac updated, or the network back. */
  watchUpgrade(visible: () => boolean): () => void {
    const timer = setInterval(() => {
      if (!visible()) return;
      void this.gate.check().then(() => {
        if (this.wanted && NOT_CHANGED.includes(this.view.outcome)) void this.change(this.wanted);
      });
    }, 30000);
    return () => clearInterval(timer);
  }

  /** 重新检查, 再试一次: the versions, and the Mac's page when it could not be had or did not help. */
  recheck = (): void => {
    void this.gate.check().then(() => {
      const { outcome } = this.view;
      if (outcome !== 'reloaded_before' && !NOT_CHANGED.includes(outcome)) return;
      forgetReloads(this.reloader.marks);
      this.update({ outcome: this.toHostPage() });
    });
  };

  /** For useSyncExternalStore. */
  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The page in another mode (the hosted page once it has its tunnel; each story), with its offline shell if it has one. */
  reset(mode: ConnectionMode, shell?: ShellControl): void {
    this.view = { state: this.gate.state, mode, outcome: undefined };
    this.useShell(shell);
    this.notify();
  }

  private changed(): void {
    const { state } = this.gate;
    const { mode, state: before } = this.view;
    // The same difference told again (the headers first, then the full versions): what was done about it stands.
    if (sameDifference(before, state)) {
      this.update({ state });
      return;
    }
    this.wanted = undefined;
    if (state.status === 'equal') forgetReloads(this.reloader.marks);
    this.view = { ...this.view, state };
    this.update({ outcome: this.toHostPage() });
  }

  /** The Mac's versions, over its authenticated tunnel, are not this page's: changes into the page that has them. */
  private toHostPage(): ReloadOutcome | undefined {
    const { mode, state } = this.view;
    if (mode.kind !== 'hosted' || !mode.trusted || state.status !== 'mismatch') return undefined;
    const { apiVersion, tunnelVersion } = state.host;
    const target = { relayOrigin: mode.relayOrigin, hostId: mode.hostId, apiVersion, tunnelVersion };
    const outcome = startChange(target, state.direction, this.shell, this.reloader);
    if (outcome === 'switching') {
      this.wanted = target;
      void this.change(target);
    }
    return outcome;
  }

  /**
   * The Mac's versions are written down first (version-record.ts): a worker installed meanwhile goes by
   * them, and would serve the page before again.
   */
  private async change(target: ReloadTarget): Promise<void> {
    const saved = await this.gate.saved;
    const stillWanted = () => this.wanted === target;
    if (!stillWanted() || !this.shell) return;
    const outcome =
      saved === 'failed' || saved === 'stale'
        ? 'switch_failed'
        : await changePage(target, this.shell, this.reloader, stillWanted);
    if (outcome && stillWanted()) this.settle(outcome);
  }

  private settle(outcome: ReloadOutcome): void {
    if (!NOT_CHANGED.includes(outcome)) this.wanted = undefined;
    this.update({ outcome });
  }

  private useShell(shell: ShellControl | undefined): void {
    this.stopWatchingShell?.();
    this.wanted = undefined;
    this.shell = shell;
    this.stopWatchingShell = shell?.watch(() => this.shellChanged());
  }

  /** The Mac's page is served after all, its answer lost or late: by another worker, or for another tab. */
  private shellChanged(): void {
    const versions = this.shell?.view.ready?.versions;
    if (this.wanted && versions && samePair(versions, this.wanted)) this.settle(reloadOnce(this.wanted, this.reloader));
  }

  private update(changes: Partial<VersionView>): void {
    this.view = { ...this.view, ...changes };
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function sameDifference(a: VersionState, b: VersionState): boolean {
  if (a.status !== 'mismatch' || b.status !== 'mismatch') return false;
  return a.direction === b.direction && samePair(a.host, b.host);
}
