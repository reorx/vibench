import { crdWorkers, crdWorkerSessions as registration, type Coordinators } from '@vibench/coordinator';
import { asReplicaItems as item, asReplicaSessions as session, commandText } from '@vibench/sessions';
import type { CoordinatorWorkReportCommits } from '@vibench/http';
import type { ResultPayload } from '@vibench/protocol';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { devices } from '../../db/schema.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import { notFound } from '../../errors.ts';
import { attributeCommits, type CommandRecord } from './commits.ts';

export function commandRecords(db: Db, id: string, device: string, since: string, until: string): CommandRecord[] {
  // Old steps are cleared, but for the ones that make commits by this very text (packages/sessions step-details.ts).
  const command = commandText(item);
  const rows = db
    .select({
      session: item.sessionId,
      worker: registration.name,
      command,
      output: sql<string>`coalesce(json_extract(${item.detail}, '$.result'), '')`,
      start: item.createdAt,
      end: item.updatedAt,
    })
    .from(item)
    .innerJoin(session, eq(session.id, item.sessionId))
    .leftJoin(registration, and(eq(registration.sessionId, item.sessionId), eq(registration.coordinatorId, id)))
    .where(
      and(
        eq(session.deviceId, device),
        eq(item.kind, 'tool_call'),
        gte(item.updatedAt, new Date(Date.parse(since) - 1000).toISOString()),
        lte(item.createdAt, new Date(Date.parse(until) + 1000).toISOString()),
        sql`${command} like '%git%'`,
      ),
    )
    .all();
  return rows.map((r) => ({
    ...r,
    command: String(r.command),
    output: String(r.output),
    start: Date.parse(r.start),
    end: Date.parse(r.end),
  }));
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
): Promise<CoordinatorWorkReportCommits> {
  const report = coordinators.workReport(id);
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
  return attributeCommits(report, commits, commandRecords(db, id, device, since, until));
}
