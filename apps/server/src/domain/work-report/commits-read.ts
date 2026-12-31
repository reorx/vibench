import { setImmediate } from 'node:timers/promises';
import { crdWorkers, crdWorkerSessions as registration, type Coordinators } from '@vibench/coordinator';
import {
  asReplicaItems as item,
  asReplicaSessions as session,
  commandText,
  legacyCommandText,
  makesCommit,
  mentionsGit,
} from '@vibench/sessions';
import type { CoordinatorWorkReport, CoordinatorWorkReportCommits } from '@vibench/http';
import type { ResultPayload } from '@vibench/protocol';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { devices } from '../../db/schema.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import { notFound } from '../../errors.ts';
import { attributeCommits, COMMAND_MARGIN_MS, type CommandRecord } from './commits.ts';

// First commit at or after the start (including owner's allowance for clock skew).
function overlaps(times: number[], start: string, end: string) {
  const from = Date.parse(start) - COMMAND_MARGIN_MS;
  let lo = 0,
    hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! < from) lo = mid + 1;
    else hi = mid;
  }
  return lo < times.length && times[lo]! <= Date.parse(end) + COMMAND_MARGIN_MS;
}

function commandByKey(db: Db, id: string, device: string) {
  const query = db
    .select({
      session: item.sessionId,
      worker: registration.name,
      matches: mentionsGit(item),
      command: commandText(item),
      legacy: legacyCommandText(item),
      output: sql<string>`coalesce(json_extract(${item.detail}, '$.result'), '')`,
      start: item.createdAt,
      end: item.updatedAt,
    })
    .from(item)
    .innerJoin(session, eq(session.id, item.sessionId))
    .leftJoin(registration, and(eq(registration.sessionId, item.sessionId), eq(registration.coordinatorId, id)))
    .where(
      and(
        eq(item.sessionId, sql.placeholder('sessionId')),
        eq(item.id, sql.placeholder('id')),
        eq(session.deviceId, device),
      ),
    )
    .prepare();
  return (key: { sessionId: string; id: number }): CommandRecord | undefined => {
    // Recheck the session and detail: either may have gone away while yielding.
    const row = query.get(key);
    if (!row?.matches) return;
    return {
      session: row.session,
      worker: row.worker,
      retained: makesCommit(row.legacy ?? ''),
      command: String(row.command),
      output: String(row.output),
      start: Date.parse(row.start),
      end: Date.parse(row.end),
    };
  };
}

export async function commandRecords(
  db: Db,
  id: string,
  device: string,
  since: string,
  until: string,
  commits: readonly { authoredAt: string }[],
  now = () => performance.now(),
): Promise<CommandRecord[]> {
  if (!commits.length) return [];
  let slice = now();
  const times = [...new Set(commits.map((c) => Date.parse(c.authoredAt)))].sort((a, b) => a - b);
  // Use only the partial index here. Joining sessions makes SQLite visit every tool call on the device.
  const keys = db
    .select({ sessionId: item.sessionId, id: item.id, start: item.createdAt, end: item.updatedAt })
    .from(item)
    .where(
      and(
        mentionsGit(item),
        gte(item.updatedAt, new Date(Date.parse(since) - COMMAND_MARGIN_MS).toISOString()),
        lte(item.createdAt, new Date(Date.parse(until) + COMMAND_MARGIN_MS).toISOString()),
      ),
    )
    .all();
  const read = commandByKey(db, id, device);
  const records: CommandRecord[] = [];
  for (const key of keys) {
    if (overlaps(times, key.start, key.end)) {
      const record = read(key);
      if (record) records.push(record);
    }
    if (now() - slice >= 20) {
      await setImmediate();
      slice = now();
    }
  }
  return records;
}

function reason(code: string) {
  if (code === 'invalid_command' || code === 'unknown_command' || code === 'unsupported_command')
    return '这台 Mac 上的 Vibench 需要升级';
  if (code === 'dispatcher_offline' || code === 'dispatcher_disconnected') return '设备离线，连接后可以再读一次';
  if (code === 'command_timeout') return '读取提交超时，请再试一次';
  return 'Git 读取提交失败，请检查仓库后再试';
}

export async function readCommits(
  db: Db,
  gateway: DispatcherGateway,
  coordinators: Coordinators,
  id: string,
  existingReport?: CoordinatorWorkReport,
): Promise<CoordinatorWorkReportCommits> {
  const report = existingReport ?? coordinators.workReport(id);
  const coordinator = coordinators.get(id);
  if (!report || !coordinator) throw notFound('Coordinator');
  const since = report.createdAt,
    until = report.endedAt ?? report.asOf;
  // Worker sessions inherit their Coordinator's device. Keep its project path even after worktree deletion.
  const device = coordinator.deviceId;
  if (db.select({ since: devices.upgradeSince }).from(devices).where(eq(devices.id, device)).get()?.since)
    return { state: 'unavailable', reason: reason('invalid_command') };
  const workers = db
    .selectDistinct({ cwd: crdWorkers.cwd })
    .from(crdWorkers)
    .where(eq(crdWorkers.coordinatorId, id))
    .all();
  const paths = new Set([coordinator.cwd, ...workers.map((w) => w.cwd)]);
  const commits: ResultPayload<'repo.commits'>['commits'] = [];
  for (const path of paths) {
    const result = await gateway.sendCommand(device, 'repo.commits', { path, since, until, max: 5000 });
    if (!result.ok) {
      if (result.error.code === 'path_not_found') continue;
      return { state: 'unavailable', reason: reason(result.error.code) };
    }
    if (result.payload.more) return { state: 'unavailable', reason: '提交超过读取上限，无法统计全部提交' };
    commits.push(...result.payload.commits);
  }
  if (!commits.length) return { state: 'none' };
  return attributeCommits(report, commits, await commandRecords(db, id, device, since, until, commits));
}
