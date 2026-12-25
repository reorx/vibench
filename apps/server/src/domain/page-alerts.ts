// Which open pages show a Coordinator's notices by themselves, and which notices they took
// (kb/plans/2026-12-25-notification-sound/page-alerts.md). A page says so on its push channel, then claims each notice
// before it shows it: what one shows, its browser gets no Web Push of. All in memory: after a restart the pages
// register again, and what was told before it can no longer be claimed.

/** What a page said of itself. */
interface AlertingPage {
  /** It can show a system notification; otherwise it only plays the sound. */
  notifies: boolean;
  /** The push subscription its browser holds, as the server knows it; null: none. */
  subscriptionId: string | null;
}

/** A notice told to the pages. */
interface Told {
  at: number;
  /** The subscriptions of the browsers that show it (null: a browser without one). */
  shown: Set<string | null>;
  /** The subscriptions whose Web Push of it was started. */
  pushed: Set<string>;
}

/** A page may take a notice for this long: a slow round trip over the relay, not what waited while a computer slept. */
const CLAIM_MS = 10_000;
const KEEP_MS = 10 * 60_000;

export class PageAlerts {
  private readonly now: () => Date;
  private readonly pages = new Map<string, AlertingPage>();
  /** By the notice's key, oldest first. */
  private readonly told = new Map<string, Told>();

  constructor(now: () => Date) {
    this.now = now;
  }

  /** The page behind this connection alerts for its browser; said again, the newer replaces the older. */
  declare(streamId: string, page: AlertingPage): void {
    this.pages.set(streamId, page);
  }

  /** The connection ended. */
  drop(streamId: string): void {
    this.pages.delete(streamId);
  }

  /** Whether an open page shows notices for the browser that holds this subscription. */
  covers(subscriptionId: string): boolean {
    return [...this.pages.values()].some((page) => page.notifies && page.subscriptionId === subscriptionId);
  }

  /** Whether any open page can show a notification. */
  anyNotifies(): boolean {
    return [...this.pages.values()].some((page) => page.notifies);
  }

  /** The notice goes out to the pages now. */
  tell(key: string): void {
    const at = this.now().getTime();
    for (const [old, { at: then }] of this.told) if (at - then > KEEP_MS) this.told.delete(old);
    this.told.set(key, { at, shown: new Set(), pushed: new Set() });
  }

  /** When it was told; undefined: not by this process, or long ago. */
  toldAt(key: string): number | undefined {
    return this.told.get(key)?.at;
  }

  /** A Web Push of it to this subscription starts: its browser's page may not show it any more. */
  pushStarts(key: string, subscriptionId: string): void {
    this.told.get(key)?.pushed.add(subscriptionId);
  }

  /** Whether the page behind the connection may show this notice, or play its sound. */
  claim(streamId: string, key: string): boolean {
    const page = this.pages.get(streamId);
    const told = this.told.get(key);
    if (!page || !told || this.now().getTime() - told.at > CLAIM_MS) return false;
    const { notifies, subscriptionId } = page;
    if (subscriptionId !== null && (told.pushed.has(subscriptionId) || told.shown.has(subscriptionId))) return false;
    if (notifies) told.shown.add(subscriptionId);
    return true;
  }

  /** Whether the browser of this subscription shows it; without one named, whether any does. */
  shown(key: string, subscriptionId?: string): boolean {
    const shown = this.told.get(key)?.shown;
    return shown !== undefined && (subscriptionId === undefined ? shown.size > 0 : shown.has(subscriptionId));
  }
}
