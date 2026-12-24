import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { skippedBetween } from '@vibench/home';
import type { UpdateStatus } from '@vibench/http';
import { z } from 'zod';
import type { Config } from '../config.ts';
import { NotRead } from './public-files.ts';
import type { DevicePrograms, OtherDevice } from './update-waiting.ts';

const version = z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const release = z.object({
  schema: z.literal(1),
  channel: z.literal('stable'),
  version,
  build: z.string().regex(/^[a-f0-9]{40}$/),
  sha256: hash,
  contentId: hash,
  archive: z.string().regex(/^[0-9A-Za-z._+-]+\.tar\.gz$/),
  size: z.number().int().positive(),
  apiVersion: z.number().int().positive().optional(),
  tunnelVersion: z.number().int().positive().optional(),
  notes: z.string().optional(),
  recent: z.array(z.object({ version, notes: z.string() })).optional(),
  /** The other platforms whose programs were public together with it. */
  devices: z.array(z.string()).optional(),
  minUpgradeFrom: version.optional(),
  promotedFrom: z.string().optional(),
});

// Stable versions have exactly three decimal components without leading zeroes.
export function newer(candidate: string, current: string): boolean {
  const installed = current.split('.');
  for (const [index, part] of candidate.split('.').entries()) {
    const old = installed[index]!;
    if (part !== old) return part.length === old.length ? part > old : part.length > old.length;
  }
  return false;
}

/** What looking for a new version found. */
export type UpdateCheck = Pick<UpdateStatus, 'current' | 'latest' | 'waiting' | 'checkedAt' | 'error'>;

/** The public version by the last check that worked, whether or not it is newer than this one. */
export interface Offered {
  version: string;
  /** The oldest one that can be updated to it at once. */
  minUpgradeFrom?: string;
}

export interface UpdateChecks {
  start(): void;
  read(): UpdateCheck;
  offered(): Offered | undefined;
  /** Once a day by itself. */
  daily: boolean;
  /** Not a build of one's own: the public versions are its updates. */
  published: boolean;
  /** Now; asked at the same time, or while the daily one is under way, it is one request. */
  checkNow(): Promise<void>;
  /** After each check. */
  onChecked?: () => void;
  close(): void;
}

export interface UpdateCheckIO {
  now(): number;
  /** release.json as it is (public-files.ts). */
  release(): Promise<string>;
  schedule(fn: () => Promise<void>, ms: number): () => void;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The real ones of an UpdateCheckIO. */
export const CLOCK: Pick<UpdateCheckIO, 'now' | 'schedule'> = {
  now: Date.now,
  schedule(fn, ms) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

const NOTHING_TO_WAIT_FOR: DevicePrograms = { devices: () => [], there: async () => true, since: () => 0 };

export function startUpdates(
  { version: current, update }: Pick<Config, 'version' | 'update'>,
  io: UpdateCheckIO,
  /** Nothing is scheduled before start(): the Server is held (held.ts). */
  held = false,
  programs = NOTHING_TO_WAIT_FOR,
): UpdateChecks {
  let state: UpdateCheck = { current: current ?? null, latest: null, waiting: null, checkedAt: null, error: null };
  /** Until when it is waited for `state.waiting`. */
  let until = 0;
  let offered: Offered | undefined;
  let cancel: (() => void) | undefined;
  let closed = false;
  const published = update?.channel === 'stable' && version.safeParse(current).success;
  const daily = published && update.check;
  const look = async (installed: string) => {
    try {
      const m = release.parse(JSON.parse(await io.release()));
      const latest = newer(m.version, installed)
        ? {
            version: m.version,
            notes: m.notes ?? '',
            skipped: skippedBetween(m.recent, installed, m.version, newer),
            affectsPhone: m.apiVersion !== API_VERSION || m.tunnelVersion !== TUNNEL_VERSION,
          }
        : null;
      const waiting = latest && (await waitingFor(programs, m.version, m.devices));
      if (waiting) until = programs.since(m.version) + DAY_MS;
      offered = { version: m.version, minUpgradeFrom: m.minUpgradeFrom };
      const checkedAt = io.now();
      state = { current: installed, latest: waiting && checkedAt < until ? null : latest, waiting, checkedAt, error: null };
    } catch (error) {
      const reason =
        error instanceof NotRead && error.timedOut
          ? '检查超时'
          : error instanceof RangeError
            ? '清单超过 64 KB'
            : error instanceof SyntaxError || error instanceof z.ZodError
              ? '清单格式错误'
              : '无法下载更新清单';
      state = { ...state, error: reason };
    }
  };
  /** By itself: soon while it waits for programs, else a day after `start`. */
  const next = (start: number) => {
    cancel?.();
    const now = io.now();
    // `until` is behind when the check that was due then did not work.
    const soon = until > now ? Math.min(now + HOUR_MS, until) : now + HOUR_MS;
    const due = state.waiting && !state.latest ? soon : start + DAY_MS;
    cancel = io.schedule(byItself, Math.max(0, due - now));
  };
  let underway: Promise<void> | undefined;
  const checks: UpdateChecks = {
    daily,
    published,
    read: () => state,
    offered: () => offered,
    async checkNow() {
      if (!published) return;
      underway ??= look(current!).finally(() => (underway = undefined));
      await underway;
      if (closed) return;
      if (daily && state.waiting && !state.latest) next(0);
      checks.onChecked?.();
    },
    start() {
      if (daily) cancel = io.schedule(byItself, 60000);
    },
    close() {
      cancel?.();
      closed = true;
    },
  };
  const byItself = async () => {
    const start = io.now();
    await checks.checkNow();
    if (!closed) next(start);
  };
  if (!held) checks.start();
  return checks;
}

/** The devices whose programs the release of `version` does not have yet; null when every one is there. */
async function waitingFor(
  { devices, there }: DevicePrograms,
  version: string,
  published: string[] = [],
): Promise<UpdateStatus['waiting']> {
  const asked = devices().filter(({ platform }) => !published.includes(platform));
  const platforms = [...new Set(asked.map(({ platform }) => platform))];
  const got = await Promise.all(platforms.map((platform) => there(version, platform)));
  const missing = platforms.filter((_, at) => !got[at]);
  const affected = asked.filter(({ platform }: OtherDevice) => missing.includes(platform));
  return missing.length > 0 ? { version, platforms: missing, devices: affected.map(({ name }) => name) } : null;
}
