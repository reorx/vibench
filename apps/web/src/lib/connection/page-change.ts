import { SHELL_USED } from '../shell-protocol.ts';
import type { ShellUpdates } from '../shell-update.ts';
import { reloadBarred, type Reloader, type ReloadOutcome, reloadOnce, type ReloadTarget } from './reload.ts';
import type { VersionDirection } from './versions.ts';

// A hosted page whose Mac has other versions changes into the page that goes with them
// (kb/plans/2026-12-24-continuous-release/phone-page.md): the service worker fetches it from the site and
// serves it, then this page reloads once. For the app (version-control.ts) and for pairing (pairing/flow.ts).

/** What of the hosted page's offline shell this uses (shell-update.ts). */
export type PageSource = Pick<ShellUpdates, 'supported' | 'use'>;

/**
 * What can be said at once: `switching`, and changePage goes on from there; or why it does not. In a browser
 * without service workers there is only the network's page, the newest: an older one reloads into it, and for
 * a Mac behind there is nothing to do here (undefined).
 */
export function startChange(
  target: ReloadTarget,
  direction: VersionDirection,
  shell: PageSource | undefined,
  reloader: Reloader,
): ReloadOutcome | undefined {
  if (!shell?.supported) return direction === 'web_older' ? reloadOnce(target, reloader) : undefined;
  return reloadBarred(target, reloader) === 'reloaded_before' ? 'reloaded_before' : 'switching';
}

/** Has the page with the target's versions served, then reloads into it: `stillWanted` is asked in between. */
export async function changePage(
  target: ReloadTarget,
  shell: PageSource,
  reloader: Reloader,
  stillWanted: () => boolean = () => true,
): Promise<ReloadOutcome | undefined> {
  const { apiVersion, tunnelVersion } = target;
  const answer = await shell.use({ apiVersion, tunnelVersion });
  if (!stillWanted()) return undefined;
  if (answer.type === SHELL_USED) return reloadOnce(target, reloader);
  return answer.reason === 'none' ? 'no_page' : 'switch_failed';
}
