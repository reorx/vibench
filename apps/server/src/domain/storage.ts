import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { statSync } from 'node:fs';
import { json } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { basename, relative, resolve } from 'node:path';
import { and, asc, eq, gte, isNull, lt } from 'drizzle-orm';
import type {
  StorageError,
  StorageItem,
  StorageKind,
  StorageOwner,
  StorageResponse,
  StorageResult,
  StorageTotals,
  StorageMeasureResponse,
} from '@vibench/http';
import type { ResultPayload } from '@vibench/protocol';
import { DEVICE_RETENTION_MS } from '@vibench/sessions';
import type { Config } from '../config.ts';
import type { Db } from '../db/client.ts';
import { devices, storageLatest, storageSamples, storageTableKinds } from '../db/schema.ts';
import { AppError } from '../errors.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import type { MonitorDirectory } from './monitor.ts';

type Report = ResultPayload<'storage.measure'>;
type Reading = typeof storageLatest.$inferSelect.reading;
const DAY = 86400000;

type Source = Pick<Db, '$client'>;
type Settings = Pick<
  Config,
  'dbPath' | 'version' | 'keepSnapshots' | 'keepVersions' | 'stepDetailRetentionDays' | 'artifactRetentionDays'
>;

function database(db: Source, config: Settings, items: StorageItem[]) {
  const sql = db.$client;
  const pages = sql
    .prepare(
      'SELECT page_size * page_count used, page_size * freelist_count free FROM pragma_page_size, pragma_page_count, pragma_freelist_count',
    )
    .get()!;
  const file = (suffix: string) => statSync(config.dbPath + suffix, { throwIfNoEntry: false })?.size ?? 0;
  const main = config.dbPath === ':memory:' ? Number(pages.used) : file('');
  const walBytes = file('-wal'),
    shmBytes = file('-shm');
  const bytes = main + walBytes + shmBytes;
  const totals = { replica: 0, legacy: 0, issueFile: 0, artifact: 0, serverOther: 0 };
  for (const row of sql
    .prepare(`SELECT coalesce(s.tbl_name,d.name) name, d.pgsize bytes FROM dbstat d
    LEFT JOIN sqlite_schema s ON s.name=d.name WHERE d.aggregate=1`)
    .all()) {
    totals[storageTableKinds.get(String(row.name)) ?? 'serverOther'] += Number(row.bytes);
  }
  // Newly allocated pages can still live entirely in WAL. Attribute logical pages only
  // once, leaving the physical remainder (schema, free pages and journals) in other.
  const used = Object.values(totals).reduce((n, b) => n + b, 0);
  const scale = Math.min(1, bytes / Math.max(1, used + Number(pages.free)));
  for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] = Math.floor(totals[key] * scale);
  const freeBytes = Math.floor(Number(pages.free) * scale);
  const sessionBytes = totals.replica + totals.legacy;
  const fileBytes = totals.issueFile + totals.artifact;
  // The same content is kept once: its bytes are an attachment's only when no Artifact has them.
  const groups = sql
    .prepare(`WITH held AS (SELECT sha256, size,
      id IN (SELECT file_id FROM crd_artifacts UNION ALL SELECT file_id FROM crd_artifact_files) artifact FROM coordinator_files),
    content AS (SELECT max(size) size, max(artifact) artifact FROM held GROUP BY sha256)
    SELECT artifact, count(*) n, (SELECT sum(size) FROM content c WHERE c.artifact = held.artifact) bytes FROM held GROUP BY 1`)
    .all();
  const attachment = groups.find((g) => !g.artifact),
    artifact = groups.find((g) => g.artifact);
  const attachmentBytes = Math.min(totals.artifact, Number(attachment?.bytes ?? 0));
  items.push(
    {
      category: 'session',
      kind: 'replica',
      bytes: totals.replica,
      count: Number(sql.prepare('SELECT count(*) n FROM as_replica_sessions').get()!.n),
      detailKeepDays: config.stepDetailRetentionDays,
    },
    {
      category: 'session',
      kind: 'legacy',
      bytes: totals.legacy,
      count: Number(
        sql.prepare('SELECT count(*) n FROM sessions WHERE id NOT IN (SELECT id FROM as_replica_sessions)').get()!.n,
      ),
    },
    {
      category: 'file',
      kind: 'issueFile',
      bytes: totals.issueFile,
      count: Number(sql.prepare('SELECT count(*) n FROM files WHERE bytes IS NOT NULL').get()!.n),
    },
    {
      category: 'file',
      kind: 'artifact',
      bytes: totals.artifact - attachmentBytes,
      count: Number(artifact?.n ?? 0),
      keepDays: config.artifactRetentionDays,
    },
    { category: 'file', kind: 'coordinatorAttachment', bytes: attachmentBytes, count: Number(attachment?.n ?? 0) },
    {
      category: 'other',
      kind: 'serverOther',
      bytes: bytes - fileBytes - sessionBytes - freeBytes,
      count: 1,
      path: config.dbPath,
    },
    { category: 'other', kind: 'freePages', bytes: freeBytes, count: 1, path: config.dbPath },
  );
  return { bytes, sessionBytes, fileBytes, freeBytes, walBytes, shmBytes };
}

function classify(root: string, entry: Report['entries'][number]): [StorageItem['category'], StorageKind] {
  const [first, second] = relative(root, entry.path).split('/');
  const name = basename(entry.path);
  switch (entry.source ?? first) {
    case 'worktrees':
      return ['worktree', 'worktree'];
    case 'attachments':
      return ['file', 'deviceAttachment'];
    case 'versions':
      return ['program', 'version'];
    case 'bin':
      return ['program', 'bin'];
    case 'logs':
      return ['other', 'logs'];
    case 'backups':
      return ['backup', /^\d{8}T\d{6}(?:\.\d{3})?Z-\d+\.\d+\.\d+/.test(name) ? 'upgradeBackup' : 'manualBackup'];
    case 'data':
      if (second?.startsWith('failed-') || /\.sqlite\..+/.test(name)) return ['backup', 'serverBackup'];
      break;
    case 'dispatcher':
      if (/^sessions\.sqlite(?:-wal|-shm)?$/.test(name)) return ['session', 'deviceStore'];
      if (name.startsWith('sessions.sqlite.')) return ['backup', 'deviceBackup'];
  }
  return ['other', 'other'];
}

function directoryItems(db: Source, config: Settings, id: string, local: boolean, report: Report) {
  const result = new Map<string, StorageItem>();
  const seen = new Set<string>();
  if (local) for (const suffix of ['', '-wal', '-shm']) seen.add(resolve(config.dbPath) + suffix);
  for (const entry of report.entries) {
    const path = resolve(entry.path);
    if (seen.has(path)) continue;
    seen.add(path);
    const [category, kind] = classify(report.root, entry);
    const key = kind === 'other' || kind === 'worktree' || kind === 'deviceAttachment' ? path : kind;
    const item: StorageItem = result.get(key) ?? { kind, category, count: 0, bytes: 0 };
    result.set(key, item);
    if (key === path || kind === 'logs' || kind === 'bin') item.path = path;
    item.bytes += entry.bytes;
    item.error ??= entry.error;
    item.count++;
    if (kind === 'deviceStore') {
      item.keepDays = DEVICE_RETENTION_MS / DAY;
      item.detailKeepDays = config.stepDetailRetentionDays;
      item.count = report.store?.sessions.length ?? 0;
    }
    if (local && kind === 'upgradeBackup') item.keepCount = config.keepSnapshots;
    if (local && kind === 'version') item.keepCount = config.keepVersions;
    if (category === 'backup' || kind === 'version' || kind === 'worktree') {
      const owner = kind === 'worktree' ? worktreeOwner(db, id, path) : undefined;
      (item.parts ??= []).push({
        path,
        bytes: entry.bytes,
        error: entry.error,
        current: kind === 'version' && local ? config.version === basename(path) : undefined,
        owner: owner ? ownerOf(owner) : undefined,
      });
    }
  }
  if (report.storeError) {
    const item: StorageItem = result.get('deviceStore') ?? {
      category: 'session',
      kind: 'deviceStore',
      count: 0,
      bytes: 0,
    };
    item.error = report.storeError;
    result.set('deviceStore', item);
  }
  const store = result.get('deviceStore');
  if (store && report.store?.freeBytes) {
    const bytes = Math.min(report.store.freeBytes, store.bytes);
    store.bytes -= bytes;
    result.set('deviceFree', { category: 'other', kind: 'freePages', bytes, count: 1 });
  }
  return [...result.values()];
}

/** What a deleted Project keeps takes room all the same: its name says why it is on no other page. */
const PROJECT_NAME = "p.name || iif(p.deletedAt IS NULL, '', '（已删除）')";

/** The Issue whose worktree it is, or the Coordinator that has it on record. */
function worktreeOwner(db: Source, deviceId: string, path: string) {
  return (
    db.$client
      .prepare(`SELECT 'issue' kind,i.id,i.title,i.number,${PROJECT_NAME} projectName,p.id projectId,
        i.endedAt FROM issue_worktrees w JOIN issues i ON i.id=w.issueId JOIN projects p ON p.id=i.projectId
        WHERE w.deviceId=? AND w.path=?`)
      .get(deviceId, path) ??
    db.$client
      .prepare(`SELECT 'coordinator' kind,c.id,c.title,${PROJECT_NAME} projectName,p.id projectId,c.ended_at endedAt,
        w.name worktree,w.created_by createdBy FROM crd_worktrees w JOIN crd_coordinators c ON c.id=w.coordinator_id
        JOIN projects p ON p.id=c.host_tag WHERE w.device_id=? AND w.path=? AND w.recycled_at IS NULL`)
      .get(deviceId, path)
  );
}

function ownerOf(row: Record<string, unknown>): StorageOwner {
  return {
    id: String(row.id),
    kind: row.kind === 'issue' ? 'issue' : 'coordinator',
    number: row.number == null ? null : Number(row.number),
    title: String(row.title ?? ''),
    projectId: String(row.projectId),
    projectName: String(row.projectName),
    ended: row.endedAt != null,
    ...(row.worktree != null && {
      worktree: { name: String(row.worktree), worker: row.createdBy === 'router' ? null : String(row.createdBy) },
    }),
  };
}

// Attribute payloads only. Shared indexes and unoccupied pages have no single owner.
function largest(db: Source, local: boolean, report: Report) {
  const sql = db.$client;
  const sizes = new Map<string, number>();
  const files = new Map<string, number>();
  const owners = new Map<string, string>();
  for (const row of sql
    .prepare(`SELECT id,issueId owner FROM sessions UNION ALL
    SELECT session_id,coordinator_id FROM crd_worker_sessions UNION ALL SELECT session_id,coordinator_id FROM crd_router_sessions`)
    .all())
    owners.set(String(row.id), String(row.owner));
  function add(session: string, n: number) {
    const key = owners.get(session);
    if (key) sizes.set(key, (sizes.get(key) ?? 0) + n);
  }
  for (const row of report.store?.sessions ?? []) add(row.id, row.itemBytes + row.eventBytes);
  if (local) {
    for (const row of sql
      .prepare(`SELECT session_id id,sum(octet_length(data)+coalesce(octet_length(detail),0)) n FROM as_replica_items GROUP BY session_id
      UNION ALL SELECT sessionId,sum(octet_length(data)+coalesce(octet_length(detail),0)) FROM session_items GROUP BY sessionId`)
      .all())
      add(String(row.id), Number(row.n));
    for (const row of sql
      .prepare(`SELECT coordinatorId id,sum(size) n FROM (SELECT DISTINCT coordinatorId,sha256,size FROM coordinator_files) GROUP BY coordinatorId
      UNION ALL SELECT issueId,sum(length(bytes)) FROM files WHERE bytes IS NOT NULL GROUP BY issueId`)
      .all())
      files.set(String(row.id), Number(row.n));
  }
  return sql
    .prepare(`SELECT 'issue' kind,i.id,i.title,i.number,${PROJECT_NAME} projectName,p.id projectId,i.endedAt FROM issues i JOIN projects p ON p.id=i.projectId
    UNION ALL SELECT 'coordinator',c.id,c.title,null,${PROJECT_NAME},p.id,c.ended_at FROM crd_coordinators c JOIN projects p ON p.id=c.host_tag`)
    .all()
    .map((row) => {
      const sessionBytes = sizes.get(String(row.id)) ?? 0,
        fileBytes = files.get(String(row.id)) ?? 0;
      return { ...ownerOf(row), sessionBytes, fileBytes, totalBytes: sessionBytes + fileBytes };
    })
    .filter((row) => row.totalBytes > 0)
    .sort((a, b) => b.totalBytes - a.totalBytes)
    .slice(0, 10);
}

export function storageResult(
  db: Source,
  config: Settings,
  id: string,
  local: boolean,
  report: Report,
  at: string,
  previous?: StorageResult | null,
): StorageResult {
  const items = directoryItems(db, config, id, local, report);
  let server: StorageResult['server'] = null;
  if (local) {
    try {
      server = database(db, config, items);
    } catch {
      items.push({
        kind: 'serverOther',
        category: 'other',
        bytes: 0,
        count: 1,
        path: config.dbPath,
        error: 'unavailable',
      });
    }
  }
  const categories: StorageTotals = { backup: 0, worktree: 0, session: 0, program: 0, file: 0, other: 0 };
  for (const item of items) {
    categories[item.category] += item.bytes;
    if (item.error)
      item.previousBytes = previous?.items.find((x) => x.kind === item.kind && x.path === item.path)?.bytes;
  }
  const { store } = report;
  const agents: StorageResult['agents'] = [];
  let itemBytes = 0,
    eventBytes = 0;
  for (const session of store?.sessions ?? []) {
    itemBytes += session.itemBytes;
    eventBytes += session.eventBytes;
    let agent = agents.find((x) => x.agent === session.agent);
    if (!agent) {
      agent = { agent: session.agent, count: 0, missing: 0, bytes: 0 };
      agents.push(agent);
    }
    agent.count++;
    if (session.agentBytes === null) agent.missing++;
    else agent.bytes += session.agentBytes;
  }
  return {
    at,
    server,
    root: report.root,
    items,
    categories,
    agents,
    largest: largest(db, local, report),
    totalBytes: Object.values(categories).reduce((n, b) => n + b, 0),
    complete: !items.some((x) => x.error),
    store: store ? { bytes: store.bytes, freeBytes: store.freeBytes, eventBytes, itemBytes } : null,
  };
}

export type Scan = { config: Settings; id: string; report: Report; at: string; previous?: StorageResult | null };

// Both dbstat and the payload ranking can read most of the database. Keep them
// together on a separate read-only connection, passing only storage settings.
export async function scanFile(
  config: Settings,
  id: string,
  report: Report,
  at: string,
  previous?: StorageResult | null,
) {
  const { dbPath, version, keepVersions, keepSnapshots, stepDetailRetentionDays, artifactRetentionDays } = config;
  const scan: Scan = {
    config: { dbPath, version, keepVersions, keepSnapshots, stepDetailRetentionDays, artifactRetentionDays },
    id,
    report,
    at,
    previous,
  };
  const entry = import.meta.dirname.startsWith('/$bunfs/')
    ? '__db-tools'
    : resolve(import.meta.dirname, '../cli/db-tools.ts');
  const child = spawn(process.execPath, [entry, 'storage', dbPath], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: process.env.PATH },
    timeout: 120000,
  });
  const [[code], result] = await Promise.all([
    once(child, 'close'),
    json(child.stdout),
    pipeline([JSON.stringify(scan)], child.stdin),
  ]);
  if (code !== 0) throw new Error('storage scan failed');
  return result as StorageResult;
}

function day(now: Date, offset = 0) {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export class StorageDirectory {
  private timer?: ReturnType<typeof setInterval>;
  private running = new Map<string, Promise<void>>();
  private errors = new Map<string, StorageError>();
  private partial = new Map<string, Reading>();
  private closed = false;
  private readonly db: Db;
  private readonly config: Config;
  private readonly gateway: DispatcherGateway;
  private readonly monitor: MonitorDirectory;
  private readonly now: () => Date;
  constructor(db: Db, config: Config, gateway: DispatcherGateway, monitor: MonitorDirectory, now: () => Date) {
    this.db = db;
    this.config = config;
    this.gateway = gateway;
    this.monitor = monitor;
    this.now = now;
  }

  start() {
    const tick = () => {
      try {
        this.daily();
      } catch (error) {
        console.error('storage sampling failed', error);
      }
    };
    tick();
    this.timer = setInterval(tick, DAY);
    this.timer.unref();
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
  }
  remove(id: string) {
    this.errors.delete(id);
    this.partial.delete(id);
    this.db.delete(storageSamples).where(eq(storageSamples.deviceId, id)).run();
    this.db.delete(storageLatest).where(eq(storageLatest.deviceId, id)).run();
  }
  private devices() {
    return this.db.select({ id: devices.id, name: devices.name }).from(devices).where(isNull(devices.removedAt)).all();
  }
  private daily() {
    this.db
      .delete(storageSamples)
      .where(lt(storageSamples.date, day(this.now(), -89)))
      .run();
    for (const { id } of this.devices()) if (this.gateway.isOnline(id)) this.measure(id);
  }
  onReady(id: string) {
    const sample = this.db
      .select()
      .from(storageSamples)
      .where(and(eq(storageSamples.deviceId, id), eq(storageSamples.date, day(this.now()))))
      .get();
    if (!sample?.categories && this.gateway.isOnline(id)) this.measure(id);
  }
  private last(id: string) {
    return this.db.select().from(storageLatest).where(eq(storageLatest.deviceId, id)).get()?.reading;
  }
  pending(id: string) {
    return this.running.get(id);
  }
  measure(id: string): StorageMeasureResponse {
    if (!this.gateway.isOnline(id)) throw new AppError(503, 'dispatcher_offline', '设备离线，连上后才能重新计算');
    if (!this.running.has(id)) {
      this.errors.delete(id);
      this.running.set(
        id,
        this.collect(id).finally(() => this.running.delete(id)),
      );
    }
    return { measuring: true };
  }
  private async collect(id: string) {
    const local = this.gateway.localDeviceId() === id;
    try {
      const outcome = await this.gateway.sendCommand(id, 'storage.measure', {}, 120000);
      if (this.closed || !this.devices().some((row) => row.id === id)) return;
      if (!outcome.ok) {
        this.errors.set(id, outcome.error.code === 'command_timeout' ? 'timeout' : 'unavailable');
        return;
      }
      const now = this.now(),
        at = now.toISOString();
      const { diskTotalBytes, diskFreeBytes } = outcome.payload;
      const previous = this.last(id)?.result;
      const result =
        local && this.config.dbPath !== ':memory:'
          ? await scanFile(this.config, id, outcome.payload, at, previous)
          : storageResult(this.db, this.config, id, local, outcome.payload, at, previous);
      if (this.closed || !this.devices().some((row) => row.id === id)) return;
      const reading = { result, local, diskTotalBytes, diskFreeBytes };
      const sample = { deviceId: id, date: day(now), at, categories: result.complete ? result.categories : null };
      this.db.transaction((tx) => {
        tx.delete(storageSamples)
          .where(lt(storageSamples.date, day(now, -89)))
          .run();
        const insert = tx.insert(storageSamples).values(sample);
        if (!result.complete) {
          insert.onConflictDoNothing().run();
          return;
        }
        insert.onConflictDoUpdate({ target: [storageSamples.deviceId, storageSamples.date], set: sample }).run();
        tx.insert(storageLatest)
          .values({ deviceId: id, reading })
          .onConflictDoUpdate({ target: storageLatest.deviceId, set: { reading } })
          .run();
      });
      if (result.complete) this.partial.delete(id);
      else this.partial.set(id, reading);
    } catch {
      if (!this.closed && this.devices().some((row) => row.id === id)) this.errors.set(id, 'unavailable');
    }
  }
  view(): StorageResponse {
    const now = this.now();
    return {
      today: day(now),
      devices: this.devices().map(({ id: deviceId, name }) => {
        const reading = this.partial.get(deviceId) ?? this.last(deviceId);
        const online = this.gateway.isOnline(deviceId);
        const machine = reading?.diskTotalBytes != null ? null : this.monitor.view(deviceId)?.machine;
        const history = this.db
          .select({ date: storageSamples.date, at: storageSamples.at, categories: storageSamples.categories })
          .from(storageSamples)
          .where(and(eq(storageSamples.deviceId, deviceId), gte(storageSamples.date, day(now, -6))))
          .orderBy(asc(storageSamples.date))
          .all();
        return {
          deviceId,
          name,
          online,
          measuring: this.running.has(deviceId),
          error: this.errors.get(deviceId) ?? null,
          local: online ? this.gateway.localDeviceId() === deviceId : (reading?.local ?? false),
          diskTotalBytes: reading?.diskTotalBytes ?? machine?.diskTotalBytes ?? null,
          diskFreeBytes: reading?.diskFreeBytes ?? machine?.diskFreeBytes ?? null,
          result: reading?.result ?? null,
          history,
        };
      }),
    };
  }
}
