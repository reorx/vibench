import { lstat, readdir, statfs } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { deviceStorage, type DeviceStorage } from '@vibench/sessions';
import type { ResultPayload } from '@vibench/protocol';
import { agentEnvironment } from '../agents/environment.ts';
import type { Config } from '../config.ts';
import { DEVICE_STORE_FILE } from '../session-store.ts';

type Report = ResultPayload<'storage.measure'>;
type Entry = Report['entries'][number];
type Paths = Pick<Config, 'vibenchHome' | 'home' | 'worktreeRoot' | 'attachmentRoot' | 'stateDir'>;
type Session = DeviceStorage['sessions'][number];
interface Options {
  deadline?: (ms: number) => AbortSignal;
  directory?: typeof du;
  codexHome?: string;
}

async function output(argv: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const child = Bun.spawn(argv, { env: agentEnvironment(), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const kill = () => child.kill('SIGKILL');
  signal.addEventListener('abort', kill, { once: true });
  const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited]).finally(() =>
    signal.removeEventListener('abort', kill),
  );
  if (code !== 0) throw new Error('measurement failed');
  return text;
}

export async function du(path: string, signal: AbortSignal, executable = '/usr/bin/du') {
  const text = await output([executable, '-sPk', path], signal);
  const blocks = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(blocks) || blocks < 0) throw new Error('invalid block count');
  return blocks * 1024;
}

async function readStore(path: string, signal: AbortSignal) {
  if (!(await lstat(path)).isFile()) throw new Error('not a file');
  return deviceStorage(async (sql) => {
    const text = await output(['/usr/bin/sqlite3', '-init', '/dev/null', '-readonly', '-json', path, sql], signal);
    const [row] = JSON.parse(text);
    return { ...row, sessions: typeof row.sessions === 'string' ? JSON.parse(row.sessions) : row.sessions };
  });
}

function failure(signal: AbortSignal, error: unknown) {
  if (signal.aborted) return 'timeout';
  const code = (error as NodeJS.ErrnoException)?.code;
  return code === 'EPERM' || code === 'EACCES' ? 'denied' : 'unavailable';
}

// Race filesystem calls as well: macOS can keep a request waiting on a privacy dialog.
function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise((accept, reject) => {
    signal.throwIfAborted();
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    work()
      .then(accept, reject)
      .finally(() => signal.removeEventListener('abort', cancel));
  });
}

async function pool<T>(items: T[], run: (item: T, index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await run(items[i]!, i);
      }
    }),
  );
}

type Links = Map<string, number>;
async function linksIn(path: string, signal: AbortSignal) {
  // du already deduplicates within one tree. Only multi-linked files can
  // overlap two independent (and independently timed) invocations.
  const paths = await output(['/usr/bin/find', '-P', path, '-type', 'f', '-links', '+1', '-print0'], signal);
  const links: Links = new Map();
  for (const file of paths.split('\0').filter(Boolean)) {
    signal.throwIfAborted();
    const stat = await lstat(file, { bigint: true });
    links.set(stat.dev + ':' + stat.ino, Number(stat.blocks) * 512);
  }
  return links;
}

function within(root: string, path: string) {
  const tail = relative(root, path);
  return tail !== '..' && !tail.startsWith('../') && !isAbsolute(tail);
}

export class StorageMeter {
  private pending?: Promise<Report>;
  private stopSignal = new AbortController();
  constructor(
    private config: Paths,
    private options: Options = {},
  ) {}
  stop() {
    this.stopSignal.abort();
  }
  measure() {
    return (this.pending ??= this.scan().finally(() => {
      this.pending = undefined;
    }));
  }

  private async scan(): Promise<Report> {
    const { vibenchHome: root, worktreeRoot, attachmentRoot, stateDir, home } = this.config;
    const deadline = this.options.deadline ?? ((ms: number) => AbortSignal.timeout(ms));
    const all = AbortSignal.any([deadline(90000), this.stopSignal.signal]);
    const limit = () => AbortSignal.any([all, deadline(60000)]);
    const report: Report = { root, diskTotalBytes: null, diskFreeBytes: null, entries: [], store: null };
    const paths = new Map<string, Entry>();
    const seen = new Set<string>();
    const trees = new Set<string>();
    const directory = this.options.directory ?? du;

    async function visit(path: string, depth: number, source?: Entry['source'], optional = false): Promise<void> {
      const signal = limit();
      const entry: Entry = { path, source, bytes: 0 };
      try {
        const stat = await bounded(signal, () => lstat(path, { bigint: true }));
        if (stat.isDirectory() && depth > 0) {
          const children = await bounded(signal, () => readdir(path));
          if (stat.blocks) paths.set(path, { ...entry, bytes: Number(stat.blocks) * 512 });
          await pool(children, (child) => visit(join(path, child), depth - 1, source));
        } else if (stat.isDirectory()) {
          trees.add(path);
          paths.set(path, entry);
        } else {
          const key = stat.dev + ':' + stat.ino;
          if (!seen.has(key)) entry.bytes = Number(stat.blocks) * 512;
          seen.add(key);
          paths.set(path, entry);
        }
      } catch (error) {
        if (optional && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        paths.set(path, { ...entry, error: failure(signal, error) });
      }
    }
    async function directories() {
      const signal = limit();
      const depths: Record<string, number> = { data: 1, dispatcher: 2, backups: 1, versions: 1, worktrees: 2 };
      try {
        const names = await bounded(signal, () => readdir(root));
        await pool(names, (name) => visit(join(root, name), Object.hasOwn(depths, name) ? depths[name]! : 0));
      } catch (error) {
        paths.set(root, { path: root, bytes: 0, error: failure(signal, error) });
      }
      const extra = [
        [worktreeRoot, 2, 'worktrees'],
        [attachmentRoot, 0, 'attachments'],
        [stateDir, 1, 'dispatcher'],
      ] as const;
      const roots = [root];
      for (const [path, depth, source] of [...extra].sort((a, b) => a[0].length - b[0].length)) {
        if (roots.some((parent) => within(parent, path) || within(path, parent))) continue;
        roots.push(path);
        await visit(path, depth, source, true);
      }
      report.entries = [...paths.values()].sort((a, b) => a.path.localeCompare(b.path));
      await pool(
        report.entries.filter((e) => trees.has(e.path)),
        async (entry) => {
          const signal = limit();
          try {
            const [bytes, links] = await bounded(signal, () =>
              Promise.all([directory(entry.path, signal), linksIn(entry.path, signal)]),
            );
            entry.bytes = bytes;
            for (const [key, size] of links) {
              if (seen.has(key)) entry.bytes = Math.max(0, entry.bytes - size);
              seen.add(key);
            }
          } catch (error) {
            entry.error = failure(signal, error);
          }
        },
      );
    }
    const codex = this.options.codexHome ?? process.env.CODEX_HOME ?? join(home, '.codex');
    async function sessions() {
      const signal = limit();
      try {
        const store = await bounded(signal, () => readStore(join(stateDir, DEVICE_STORE_FILE), signal));
        const rows = store.sessions.map(({ id, agent, eventBytes, itemBytes }) => ({
          id,
          agent,
          eventBytes,
          itemBytes,
          agentBytes: null as number | null,
        }));
        report.store = { ...store, sessions: rows };
        const counted = new Set<string>();
        let rolls: Promise<string[]> | undefined;
        const lookup = () => (rolls ??= rollouts(codex, limit()));
        await pool(store.sessions, async (session, i) => {
          const row = rows[i]!;
          const timer = limit();
          try {
            const files = await bounded(timer, () => records(session, home, lookup));
            let bytes = 0,
              found = false;
            for (const path of files) {
              const stat = await bounded(timer, () =>
                lstat(path).catch((error) => {
                  if (error.code !== 'ENOENT') throw error;
                  return null;
                }),
              );
              if (!stat || stat.isSymbolicLink()) continue;
              const key = stat.dev + ':' + stat.ino;
              if (!counted.has(key)) {
                counted.add(key);
                bytes += stat.isDirectory() ? await bounded(timer, () => directory(path, timer)) : stat.blocks * 512;
              }
              found = true;
            }
            row.agentBytes = found ? bytes : null;
          } catch {
            row.agentBytes = null;
          }
        });
      } catch (error) {
        report.storeError = failure(signal, error);
      }
    }
    const disk = bounded(limit(), () => statfs(root)).then(
      (stat) => {
        report.diskTotalBytes = stat.blocks * stat.bsize;
        report.diskFreeBytes = stat.bavail * stat.bsize;
      },
      () => {},
    );
    await Promise.all([directories(), sessions(), disk]);
    return report;
  }
}

async function rollouts(codex: string, signal: AbortSignal) {
  const paths = await output(
    ['/usr/bin/find', '-P', join(codex, 'sessions'), '-type', 'f', '-name', '*.jsonl', '-print0'],
    signal,
  );
  return paths.split('\0');
}

async function records(
  { agent, agentSessionId: id, transcriptPath: path }: Session,
  home: string,
  lookup: () => Promise<string[]>,
) {
  if (agent === 'claude' && path && isAbsolute(path) && path.endsWith('.jsonl'))
    return [resolve(path), resolve(path.slice(0, -6))];
  if ((agent === 'codex' || agent === 'pi') && path && isAbsolute(path)) return [resolve(path)];
  if (!id || !/^[-\w]+$/.test(id)) return [];
  if (agent === 'codex') return (await lookup()).filter((name) => name.endsWith('-' + id + '.jsonl'));
  if (agent !== 'agy') return [];
  const root = join(home, '.gemini/antigravity-cli');
  const db = join(root, 'conversations', id + '.db');
  return [db, db + '-wal', db + '-shm', join(root, 'brain', id)];
}
