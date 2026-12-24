// The files an update is told by (kb/plans/2026-12-23-in-app-update/index.md U4, U12): run/update.json, the update under
// way or the last one, and versions/.ready, a downloaded and checked version waiting for the restart. The command line
// writes them, the Server reads them, and after an update or the way back each of them is another version: fields are
// only ever added, one this version does not know is passed on, and what cannot be read counts as not there.
import type { UpdateRun, VersionNotes } from '@vibench/http';
import { join } from 'node:path';

export interface UpdatePaths {
  /** `run/update.json` */
  progress: string;
  /** `versions/.ready`: `package/`, `devices/`, `ready.json`. */
  ready: string;
  readyInfo: string;
  /** `run/update-seen.json`: when the Server first saw the public version it waits with. */
  seen: string;
}

export function updatePaths(root: string): UpdatePaths {
  const ready = join(root, 'versions', '.ready');
  const inRun = (name: string) => join(root, 'run', name);
  return { progress: inRun('update.json'), ready, readyInfo: join(ready, 'ready.json'), seen: inRun('update-seen.json') };
}

/** ready.json. */
export interface ReadyPackage {
  schema: 1;
  version: string;
  /** The version it was checked against: to any other one it means nothing. */
  from: string;
  contentId: string;
  notes: string;
  /** Of the versions between `from` and this one. */
  skipped?: VersionNotes[];
  affectsPhone: boolean;
  /** Unix milliseconds. */
  downloadedAt: number;
  checkedAt: number;
}

/** run/update.json as the web is told of it; `skipped` is not in the files of versions up to 1.3.1. */
export type StoredRun = Omit<UpdateRun, 'skipped'> & { schema: 1; skipped?: VersionNotes[] };

type Fields = Record<string, unknown>;

const text = (value: unknown): value is string => typeof value === 'string';
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const orNull = (value: unknown, is: (value: unknown) => boolean) => value === null || is(value);
const object = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const oneOf = (...names: string[]) => (value: unknown) => names.includes(value as string);
const listOrNone = (value: unknown) =>
  value === undefined || (Array.isArray(value) && value.every((v) => object(v) && text(v.version) && text(v.notes)));

const RUN: Record<keyof UpdateRun, (value: unknown) => boolean> = {
  id: text,
  kind: oneOf('download', 'upgrade', 'rollback'),
  from: text,
  to: text,
  notes: (value) => orNull(value, text),
  skipped: listOrNone,
  log: (value) => orNull(value, text),
  state: oneOf('running', 'succeeded', 'failed', 'cancelled'),
  step: oneOf('downloading', 'checking', 'restarting', 'confirming', 'reverting'),
  download: (value) => orNull(value, (v) => object(v) && time(v.received) && time(v.size)),
  startedAt: time,
  finishedAt: (value) => orNull(value, time),
  restartLimitMs: time,
  failure: (value) =>
    orNull(
      value,
      (v) => object(v) && text(v.code) && text(v.message) && oneOf('unchanged', 'reverted', 'down', 'stuck')(v.outcome),
    ),
};

const READY: Record<keyof ReadyPackage, (value: unknown) => boolean> = {
  schema: (value) => value === 1,
  version: text,
  from: text,
  contentId: text,
  notes: text,
  skipped: listOrNone,
  affectsPhone: (value) => typeof value === 'boolean',
  downloadedAt: time,
  checkedAt: time,
};

function parse(content: string, checks: Record<string, (value: unknown) => boolean>): Fields | undefined {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (!object(value) || value.schema !== 1) return undefined;
  return Object.entries(checks).every(([key, holds]) => holds(value[key])) ? value : undefined;
}

/** run/update.json with everything in it: what the command line keeps there for itself is not for the web. */
export function parseUpdateFile(content: string): StoredRun | undefined {
  return parse(content, RUN) as StoredRun | undefined;
}

/** Whether the web began it: what a terminal or a session began is not cancelled there. */
export function begunOnWeb(file: StoredRun): boolean {
  return (file as { request?: { by?: unknown } }).request?.by === 'web';
}

/** Only what GET /api/update gives. */
export function updateRunOf(file: StoredRun): UpdateRun {
  const fields = Object.fromEntries(Object.keys(RUN).map((key) => [key, file[key as keyof UpdateRun]]));
  return { ...(fields as unknown as UpdateRun), skipped: file.skipped ?? [] };
}

export function parseReadyPackage(content: string): ReadyPackage | undefined {
  return parse(content, READY) as unknown as ReadyPackage | undefined;
}

/** Of release.json's `recent`, the versions an update from `from` to `to` skips, the newest first. */
export function skippedBetween(
  recent: VersionNotes[] = [],
  from: string,
  to: string,
  newer: (a: string, b: string) => boolean,
): VersionNotes[] {
  return recent
    .filter(({ version }) => newer(version, from) && newer(to, version))
    .sort((a, b) => (newer(a.version, b.version) ? -1 : 1));
}

// What an update waits for, and for whom, as a terminal says it. The web has the same (apps/web/src/lib/update-view.ts).

/** 「Linux 设备和 Intel Mac 的程序」 */
export function programsFor(platforms: readonly string[]): string {
  const linux = platforms.some((platform) => platform.startsWith('linux-'));
  if (!platforms.includes('darwin-x64')) return 'Linux 设备的程序';
  return `${linux ? 'Linux 设备和 ' : ''}Intel Mac 的程序`;
}

export function devicesNamed(names: readonly string[]): string {
  const quoted = names.map((name) => `「${name}」`);
  return names.length > 2 ? `${quoted.slice(0, 2).join('')}等 ${names.length} 台设备` : quoted.join('和');
}
