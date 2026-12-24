import type { VersionPair } from './connection/versions.ts';
import { DRAFTS_UNSAVED } from './connection/version-notice.ts';
import { SHELL_NOT_THERE, type ShellAnswer, type ShellServes } from './shell-protocol.ts';

// The hosted page and its offline shell's new versions (kb/plans/2026-11-05-hosted-offline-shell.md PRD
// 功能 2). The service worker says which build it serves (lib/shell-protocol.ts's SHELL_READY) when it
// takes over, and again when the page asks; one other than this page's build, every file of it kept, is
// 新版本已就绪. The browser finds a new sw.js by itself when the page is opened, and when it comes back to
// the foreground (`check`); which page the new worker keeps is the paired Mac's to say (sw/shell.ts). A
// page whose Mac has other versions asks for the one that goes with them (`use`, for
// connection/page-change.ts). The worker behind an interface: the browser's in hosted/shell-worker.ts,
// a stand-in in the tests and the stories.

export interface ShellWorker {
  /** Registers /sw.js for the whole site. */
  register(): Promise<void>;
  /** Every build a worker says it serves. */
  listen(heard: (serves: ShellServes) => void): void;
  /** Asks the worker controlling this page which build it serves (answered through `listen`). */
  ask(): void;
  /** A worker controls this page: what the page loads comes from the shell, not the network. */
  controlled(): boolean;
  /** Asks the static site for a newer sw.js; what it brings is told through `listen`. */
  update(): Promise<void>;
  /** Asks the worker to serve the page with these versions, once there is a worker; ends in any case. */
  use(versions: VersionPair): Promise<ShellAnswer>;
}

export interface ShellView {
  /** The build the worker serves now, when it is not this page's: kept whole, a reload opens it. */
  ready: ShellServes | undefined;
  /** The page of the Mac's versions was asked for: the page reloads into it by itself, nothing to offer. */
  changing: boolean;
  /** Closed by the user: not shown again on this page. */
  dismissed: boolean;
  /** What the last 刷新 came to. */
  outcome: 'reloading' | 'drafts_unsaved' | undefined;
}

export interface ShellReloader {
  /** Writes the drafts down for after the reload (reload-drafts.ts's `flush`); false when one could not be. */
  flushDrafts: () => boolean;
  reload: () => void;
}

export class ShellUpdates {
  view: ShellView = { ready: undefined, changing: false, dismissed: false, outcome: undefined };
  private readonly worker: ShellWorker | undefined;
  private readonly build: string;
  private reloader: ShellReloader = { flushDrafts: () => true, reload: () => window.location.reload() };
  private readonly listeners = new Set<() => void>();

  /** `build`: this page's own (src/lib/web-build.ts). No worker: a browser without service workers. */
  constructor(worker: ShellWorker | undefined, build: string) {
    this.worker = worker;
    this.build = build;
  }

  /** Hears the workers, and asks the one controlling this page now: first of all, so that no message is missed. */
  listen(): void {
    this.worker?.listen((serves) => this.heard(serves));
    if (this.worker?.controlled()) this.worker.ask();
  }

  register(): Promise<void> {
    return this.worker?.register() ?? Promise.resolve();
  }

  /** The app's drafts: 刷新 hands them over (app/runtime.ts). Nothing to hand over before the app. */
  useReloader(reloader: ShellReloader): void {
    this.reloader = reloader;
  }

  /** The browser has service workers: which page is served can be changed. */
  get supported(): boolean {
    return this.worker !== undefined;
  }

  /** The page with these versions, kept whole and served from now on, or why not. */
  async use(versions: VersionPair): Promise<ShellAnswer> {
    if (!this.worker) return { type: SHELL_NOT_THERE, reason: 'none' };
    this.update({ changing: true });
    const answer = await this.worker.use(versions);
    if (answer.type === SHELL_NOT_THERE) this.update({ changing: false });
    return answer;
  }

  /** Back in the foreground: the browser looks for a new sw.js; whatever it finds is told through `listen`. */
  check(): void {
    void this.worker?.update().catch(() => undefined);
  }

  refresh = (): void => {
    if (!this.reloader.flushDrafts()) {
      this.update({ outcome: 'drafts_unsaved' });
      return;
    }
    this.update({ outcome: 'reloading' });
    this.reloader.reload();
  };

  forceRefresh = (): void => {
    this.reloader.flushDrafts();
    this.update({ outcome: 'reloading' });
    this.reloader.reload();
  };

  dismiss = (): void => {
    this.update({ dismissed: true });
  };

  /** For useSyncExternalStore. */
  watch = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private heard(serves: ShellServes): void {
    this.update({ ready: serves.build === this.build ? undefined : serves });
  }

  private update(changes: Partial<ShellView>): void {
    this.view = { ...this.view, ...changes };
    for (const listener of this.listeners) listener();
  }
}

/** The notice at the top while a new version is ready. */
export interface ShellNotice {
  title: string;
  body: string;
  action?: { kind: 'refresh' | 'force_refresh'; label: string };
}

/** What the page says about a new version of itself, or nothing (none ready, or closed). */
export function shellNotice({ ready, changing, dismissed, outcome }: ShellView): ShellNotice | undefined {
  if (!ready || changing || dismissed) return undefined;
  if (outcome === 'reloading') return { title: '正在刷新到新版本', body: '没发出的内容已存在这个标签页里。' };
  if (outcome === 'drafts_unsaved') {
    return { title: '新版本已就绪', body: DRAFTS_UNSAVED, action: { kind: 'force_refresh', label: '仍然刷新' } };
  }
  return {
    title: '新版本已就绪',
    body: '刷新后就是新版本，没发出的内容会留着。不刷新的话，下次打开时也是新版本。',
    action: { kind: 'refresh', label: '刷新' },
  };
}
