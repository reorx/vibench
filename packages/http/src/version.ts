/** Permanent discovery envelope; parse before decoding any business response. */
export interface VersionInfo {
  apiVersion: number;
  tunnelVersion: number;
  dispatcherProtocolVersion: number;
  build: string;
}

/** GET /api/update (kb/plans/2026-12-23-in-app-update/index.md): the installed version, a newer one, and a change under way. */
export interface UpdateStatus {
  current: string | null;
  /** Newer than `current`; null also while it waits (`waiting`). `notes` are its own, `skipped` those of the versions between. */
  latest: { version: string; notes: string; skipped: VersionNotes[]; affectsPhone: boolean } | null;
  /**
   * A newer version that is public before the programs of other platforms, which `devices` (their names) are on: updated
   * to it, they may not get back in until those are there. With `latest` null Vibench waits for them and looks every
   * hour, when it looks by itself (`daily`); after a day it offers the version anyway, and this says who is affected.
   */
  waiting: { version: string; platforms: string[]; devices: string[] } | null;
  /** Last successful check, Unix milliseconds. */
  checkedAt: number | null;
  error: string | null;
  /** Checked once a day by itself. False: turned off, or not a public version. */
  daily: boolean;
  /**
   * Why an update cannot be started from the web now; null when it can. `command` is what the user can run in a terminal
   * instead, null when nothing there helps. A run the web can cancel or replace does not block.
   */
  blocked: { code: UpdateBlock; message: string; command: string | null } | null;
  /** Downloaded and checked, waits for the user to restart. */
  ready: {
    version: string;
    notes: string;
    skipped: VersionNotes[];
    affectsPhone: boolean;
    downloadedAt: number;
  } | null;
  /** What a restart would interrupt now: this Mac's sessions. `resumes`: those working go on by themselves after it. */
  impact: { working: number; waiting: number; resumes: boolean };
  /** The one under way, or the last one that ended. */
  run: UpdateRun | null;
}

/** What a version changed, a line each, as the changelog has it. */
export interface VersionNotes {
  version: string;
  notes: string;
}

/** `unfinished`: a change before this was left half-done, and a person has to choose (`vibench upgrade --recover`). */
export type UpdateBlock =
  | 'not_installed'
  | 'own_build'
  | 'busy'
  | 'needs_earlier_version'
  | 'macos_too_old'
  | 'unfinished';

export interface UpdateRun {
  id: string;
  /** `download` only downloads and checks: the services are not touched. */
  kind: 'download' | 'upgrade' | 'rollback';
  from: string;
  to: string;
  /** Of `to`. After the update latest and ready are null: it is only here. null for an own package and a rollback. */
  notes: string | null;
  /** The versions between `from` and `to`, the newest first; empty when none is known. */
  skipped: VersionNotes[];
  /** The whole path on this Mac. */
  log: string | null;
  state: 'running' | 'succeeded' | 'failed' | 'cancelled';
  /** The last one it got to, once it is over. */
  step: 'downloading' | 'checking' | 'restarting' | 'confirming' | 'reverting';
  /** While it downloads. */
  download: { received: number; size: number } | null;
  /** Unix milliseconds. */
  startedAt: number;
  finishedAt: number | null;
  /**
   * From the start of `restarting`: the longest until this Server answers again, going back to the old version included.
   * Before it is over the web does not say that it is lost.
   */
  restartLimitMs: number;
  /**
   * `message` is for the user, the terminal prints the same; its first sentence stands on its own. Whether the download
   * can still be used is in `ready`.
   */
  failure: { code: UpdateFailure | (string & {}); message: string; outcome: UpdateOutcome } | null;
}

/** The ones this version writes; run may be from a version that has others. */
export type UpdateFailure =
  | 'download'
  | 'verify'
  | 'disk'
  | 'rehearse'
  | 'changed'
  | 'damaged'
  | 'withdrawn'
  | 'stop'
  | 'start_server'
  | 'start_dispatcher'
  | 'device_store'
  | 'crashed'
  | 'interrupted';

/**
 * unchanged: the services were not stopped. reverted: back on the old version. down: neither version starts. stuck: could
 * not go back, the new version runs, and a person has to choose.
 */
export type UpdateOutcome = 'unchanged' | 'reverted' | 'down' | 'stuck';

/** POST /api/update/download and /restart: the version the user saw. Nothing else about the package can be asked for. */
export interface UpdateVersionInput {
  version: string;
}
