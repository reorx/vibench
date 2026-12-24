import type { UnsavedEdits } from '../unsaved-edits.ts';
import type { VersionPair } from './versions.ts';

// The one reload a hosted page makes by itself when its Mac has other versions: the drafts written down
// and the mark set before reloading. The mark says for which host and versions this tab reloaded, and
// from which builds: a page that comes back as the same build stops instead of reloading over and over
// (api-version spec「Web 对接与草稿」). It goes once the versions are equal, so a Mac that goes back to a
// version this tab was at before is followed there too.

/** What a reload aims at: this host behind this relay, at the versions it said. */
export interface ReloadTarget extends VersionPair {
  relayOrigin: string;
  hostId: string;
}

/**
 * switching: the page that goes with the Mac is being fetched (page-change.ts). reloading: on its way.
 * reloaded_before: this tab reloaded for this target already and the versions still differ.
 * drafts_unsaved / mark_unsaved: writing to this tab's storage failed, so it does not reload by itself:
 * the user reloads, knowing what is lost. unsaved: the same for an edit on this page that no draft keeps
 * (lib/unsaved-edits.ts), which cannot be saved either while the versions differ. no_page: the site has
 * no page with the Mac's versions. switch_failed: it could not be had (no network, no room).
 */
export type ReloadOutcome =
  | 'switching'
  | 'reloading'
  | 'reloaded_before'
  | 'drafts_unsaved'
  | 'mark_unsaved'
  | 'unsaved'
  | 'no_page'
  | 'switch_failed';

export interface Reloader {
  /** This tab's storage (sessionStorage): the mark of the reloads made. */
  marks: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;
  /** This page's build (lib/web-build.ts). */
  build: string;
  /** Writes the drafts down (reload-drafts.ts's `flush`); false when one could not be. */
  flushDrafts: () => boolean;
  /** The edits that are lost with the page; the pairing page has none. */
  unsaved?: Pick<UnsavedEdits, 'current' | 'release'>;
  reload: () => void;
}

export const RELOAD_MARK = 'vibench:page-change';

/** `from`: the builds this tab reloaded for `target` as. */
interface Mark {
  target: string;
  from: string[];
}

/** The builds this tab reloaded for `target` as; none when its last reloads were for another. */
export function reloadedFrom(target: ReloadTarget, marks: Pick<Storage, 'getItem'>): string[] {
  const mark = parsed(marks.getItem(RELOAD_MARK));
  return mark?.target === nameOf(target) ? mark.from : [];
}

/** This page was opened by this tab's reload for that host. */
export function reloadedForHost(hostId: string, marks: Reloader['marks']): boolean {
  try {
    const target = JSON.parse(parsed(marks?.getItem(RELOAD_MARK) ?? null)?.target ?? '[]') as unknown[];
    return target[1] === hostId;
  } catch {
    return false;
  }
}

/** Why this tab may not reload for `target` by itself: it did already as this build, or it cannot tell; undefined when it may. */
export function reloadBarred(
  target: ReloadTarget,
  { marks, build }: Pick<Reloader, 'marks' | 'build'>,
): 'reloaded_before' | 'mark_unsaved' | undefined {
  if (!marks) return 'mark_unsaved';
  try {
    return reloadedFrom(target, marks).includes(build) ? 'reloaded_before' : undefined;
  } catch {
    return 'mark_unsaved';
  }
}

/** Reloads for `target` unless this tab did already; the drafts first, then the mark, then the reload. */
export function reloadOnce(target: ReloadTarget, reloader: Reloader): ReloadOutcome {
  const { marks, build, flushDrafts, unsaved, reload } = reloader;
  const barred = reloadBarred(target, reloader);
  if (barred || !marks) return barred ?? 'mark_unsaved';
  if (unsaved?.current !== undefined) return 'unsaved';
  if (!flushDrafts()) return 'drafts_unsaved';
  const mark: Mark = { target: nameOf(target), from: [...reloadedFrom(target, marks), build] };
  try {
    marks.setItem(RELOAD_MARK, JSON.stringify(mark));
  } catch {
    return 'mark_unsaved';
  }
  reload();
  return 'reloading';
}

/** The versions are equal, or the user wants it tried again: the next reload starts anew. */
export function forgetReloads(marks: Reloader['marks']): void {
  try {
    marks?.removeItem(RELOAD_MARK);
  } catch {
    // A storage that cannot be reached holds no mark either.
  }
}

function nameOf({ relayOrigin, hostId, apiVersion, tunnelVersion }: ReloadTarget): string {
  return JSON.stringify([relayOrigin, hostId, apiVersion, tunnelVersion]);
}

function parsed(text: string | null): Mark | undefined {
  if (text === null) return undefined;
  try {
    const mark = JSON.parse(text) as Mark | null;
    const ok = typeof mark?.target === 'string' && Array.isArray(mark.from);
    return ok ? mark : undefined;
  } catch {
    return undefined;
  }
}
