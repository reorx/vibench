import { existsSync } from 'node:fs';

/** How often a held Server looks whether it has been confirmed. */
const POLL_MS = 250;

/**
 * A Server started by an upgrade is held until `vibench upgrade` has confirmed the new version, which it says by
 * removing its marker (config.heldBy, run/upgrade.json): until then it may still go back, with everything that was
 * written since. So nobody but this Mac's own Dispatcher gets in, nothing is started and no file is purged
 * (kb/plans/2026-12-23-in-app-update/transaction.md T5, T6). Without a marker it is open from the start.
 */
export class HeldDoors {
  held: boolean;
  private readonly marker: string | undefined;
  private readonly pollMs: number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private opening: Promise<void> | undefined;

  constructor(marker: string | undefined, pollMs = POLL_MS) {
    this.marker = marker;
    this.pollMs = pollMs;
    this.held = marker !== undefined && existsSync(marker);
  }

  /** Calls `open` once, as soon as the marker is gone. */
  watch(open: () => Promise<void>): void {
    this.timer = setInterval(() => {
      if (existsSync(this.marker!)) return;
      clearInterval(this.timer);
      this.held = false;
      this.opening = open();
    }, this.pollMs);
  }

  /** Never opens any more; an opening on its way is to be waited for, so that what it opens can be closed. */
  close(): Promise<void> | undefined {
    clearInterval(this.timer);
    return this.opening;
  }
}
