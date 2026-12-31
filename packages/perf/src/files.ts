import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { PerfRecord, Source } from './types.ts';
import type { Recording } from './sampler.ts';

export interface FileOptions {
  dir: string;
  owner: 'server' | 'device';
  maxBytes: number;
  now?: () => number;
  onError: (error: unknown) => void;
}

export const DAY = 86400000;
export function dateOf(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function recordFile(name: string) {
  const match = /^(server|device|page)-(minutes|slow)-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name);
  if (!match) return;
  const day = Date.parse(match[3]!);
  if (!Number.isFinite(day) || dateOf(day) !== match[3]) return;
  return { source: match[1] as Source, group: match[2], day };
}

interface Daily {
  /** Size on discovery, then zero after we've appended a complete line. */
  paths: Map<string, number>;
  bytes: number;
}
function daily(): Daily {
  return { paths: new Map(), bytes: 0 };
}

/** A crash may have left the final JSON object unfinished. Keep the next record readable. */
async function separator(path: string, size: number) {
  if (!size) return '';
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const last = Buffer.alloc(1);
    await file.read(last, 0, 1, size - 1);
    return last[0] === 10 ? '' : '\n';
  } finally {
    await file.close();
  }
}

/** One serialized writer for server + page, a separate one for device. */
export class PerfFiles {
  private readonly options: FileOptions;
  private pending = Promise.resolve();
  private failed = false;
  private readonly days = new Map<number, Daily>();
  private readonly profiles = new Map<string, { at: number; size: number }>();
  private today = -1;
  private bytes = 0;

  constructor(options: FileOptions) {
    this.options = options;
  }

  readonly write = (row: PerfRecord) => {
    if (this.failed || !this.owns(row.source)) return;
    const now = (this.options.now ?? Date.now)();
    this.pending = this.pending
      .then(async () => {
        if (!this.failed) await this.append(row, now);
      })
      .catch((error) => {
        this.failed = true;
        this.options.onError(error);
      });
  };

  flush() {
    return this.pending;
  }

  writeProfile(profile: Recording['profile']): Promise<string> {
    return this.capture('record', profile);
  }

  writeMemory(objects: Record<string, number>) {
    const counts = Object.entries(objects).filter(([name, n]) => /^[\w.$<> ]+$/.test(name) && Number.isSafeInteger(n));
    return this.capture('memory', Object.fromEntries(counts));
  }

  /** Serialize with appends and retention. A full budget refuses this recording, not future minutes. */
  private capture(kind: 'record' | 'memory', value: Recording['profile'] | Record<string, number>): Promise<string> {
    const now = Math.floor((this.options.now ?? Date.now)());
    const result = this.pending.then(async () => {
      if (this.failed) throw Error('record_write_failed');
      const day = Math.floor(now / DAY) * DAY;
      if (this.today !== day) await this.scan(day);
      await this.expireProfiles(now);
      const prefix = (this.options.owner === 'device' ? 'device-' : '') + kind + '-';
      const suffix = kind === 'record' ? '.cpuprofile' : '.json';
      let at = now;
      while (this.profiles.has(join(this.options.dir, prefix + at + suffix))) at++;
      const name = prefix + at + suffix;
      const path = join(this.options.dir, name);
      const data = JSON.stringify(value);
      const size = Buffer.byteLength(data);
      if (size > this.options.maxBytes || !(await this.makeRoom(day, size))) return null;
      const file = await open(path, 'wx', 0o600);
      try {
        await file.writeFile(data);
      } finally {
        await file.close();
      }
      this.profiles.set(path, { at, size });
      this.bytes += size;
      return name;
    });
    this.pending = result.then(
      () => {},
      (error) => {
        if (!this.failed) this.options.onError(error);
        this.failed = true;
      },
    );
    return result.then(
      (name) => {
        if (!name) throw Error('capacity');
        return name;
      },
      () => {
        throw Error('record_write_failed');
      },
    );
  }

  private async removeProfile(path: string) {
    await unlink(path);
    this.bytes -= this.profiles.get(path)!.size;
    this.profiles.delete(path);
  }

  private async expireProfiles(now: number) {
    for (const [path, { at }] of this.profiles) if (at <= now - 7 * DAY) await this.removeProfile(path);
  }

  private owns(source: Source) {
    return source === this.options.owner || (source === 'page' && this.options.owner === 'server');
  }

  private async append(row: PerfRecord, now: number) {
    const today = Math.floor(now / DAY) * DAY;
    if (this.today !== today) await this.scan(today);
    if (this.profiles.size) await this.expireProfiles(now);
    const day = Math.floor(row.at / DAY) * DAY;
    // A clock correction can move today behind the start of an in-flight operation.
    if (day < today - 29 * DAY) return;
    const group = row.kind === 'minute' || row.kind === 'sql' ? 'minutes' : 'slow';
    const entry = this.days.get(day) ?? daily();
    if ('ms' in row && entry.bytes >= 10_000_000 && row.ms < 1000 && row.kind !== 'stallHit') {
      if (row.kind !== 'stall' || row.source !== 'server' || row.ms < 400) return;
      const { at, v, ms } = row;
      row = { source: 'server', kind: 'stallHit', at, v, ms };
    }
    const path = join(this.options.dir, `${row.source}-${group}-${dateOf(day)}.jsonl`);
    const line = (await separator(path, entry.paths.get(path) ?? 0)) + JSON.stringify(row) + '\n';
    const size = Buffer.byteLength(line);
    if (size > this.options.maxBytes) return;
    if (!(await this.makeRoom(day, size))) return;

    const flags =
      constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(path, flags, 0o600);
    try {
      await file.appendFile(line);
    } finally {
      await file.close();
    }
    entry.paths.set(path, 0);
    entry.bytes += size;
    this.bytes += size;
    this.days.set(day, entry);
  }

  private async scan(today: number) {
    const { dir } = this.options;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error('invalid performance directory');
    await chmod(dir, 0o700);
    this.days.clear();
    this.profiles.clear();
    this.bytes = 0;
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const match = /^(device-)?(?:record-(\d{13})\.cpuprofile|memory-(\d{13})\.json)$/.exec(file.name);
      if (match && !!match[1] === (this.options.owner === 'device')) {
        const path = join(dir, file.name);
        const st = await lstat(path);
        if (!st.isFile() || st.nlink !== 1) throw Error('invalid recording');
        this.profiles.set(path, { at: Number(match[2] ?? match[3]), size: st.size });
        this.bytes += st.size;
        continue;
      }
      const info = recordFile(file.name);
      if (!info || !this.owns(info.source)) continue;
      const path = join(dir, file.name);
      if (info.day < today - 29 * DAY) {
        await unlink(path);
        continue;
      }
      const st = await lstat(path);
      if (!st.isFile() || st.nlink !== 1) throw new Error('invalid performance file');
      if ((st.mode & 0o777) !== 0o600) await chmod(path, 0o600);
      const entry = this.days.get(info.day) ?? daily();
      entry.paths.set(path, st.size);
      entry.bytes += st.size;
      this.bytes += st.size;
      this.days.set(info.day, entry);
    }
    this.today = today;
    await this.expireProfiles(today);
    await this.makeRoom(Infinity, 0);
  }

  /** Never delete a newer day to make room for a late hourly sample. */
  private async makeRoom(day: number, size: number) {
    while (this.bytes + size > this.options.maxBytes) {
      const oldest = Math.min(...this.days.keys());
      const profile = [...this.profiles].sort((a, b) => a[1].at - b[1].at)[0];
      if (profile && (profile[1].at < oldest || oldest >= day) && profile[1].at < day + DAY) {
        await this.removeProfile(profile[0]);
        continue;
      }
      if (oldest >= day) return false;
      const entry = this.days.get(oldest)!;
      for (const path of entry.paths.keys()) await unlink(path);
      this.bytes -= entry.bytes;
      this.days.delete(oldest);
    }
    return true;
  }
}
