import { storedActivityTable, storedVerificationActivities } from '../domain/issue-sessions/activities.ts';
import '../domain/issue-subscriptions.ts';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { readProxyPendingInputs } from '@vibench/sessions';
import { compactTime, openDatabaseReadOnly } from '../db/client.ts';
import { storedRun, verificationClearing, otherRunReferencing, setRunStatus } from '../domain/issue-sessions/runs.ts';
import { requireReferencePolicy } from '../domain/removal-references.ts';
import { storedFactsOf } from '../domain/issue-sessions/facts.ts';

const usage = '用法：pnpm verification:remove <issueId> --number <n> [--apply] [--db <路径>]';
type Row = Record<string, SQLOutputValue> & { _rowid: number };
type Removal = { table: string; row: Row };
type Clearing = Removal & { columns: string[] };
type RemovalPlan = { removals: Removal[]; clearings: Clearing[] };

function options(args: string[], env: NodeJS.ProcessEnv) {
  const [issueId, ...flags] = args;
  if (!issueId || issueId.startsWith('-')) throw new Error(usage);
  const seen = new Set<string>();
  let number = 0,
    apply = false,
    path = env.VIBENCH_DB_PATH ?? 'data/dev.sqlite';
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i]!;
    if (!['--number', '--db', '--apply'].includes(flag) || seen.has(flag))
      throw new Error(`参数错误：${flag}\n${usage}`);
    seen.add(flag);
    if (flag === '--apply') {
      apply = true;
      continue;
    }
    const value = flags[++i];
    if (!value || value.startsWith('-')) throw new Error(usage);
    if (flag === '--db') path = value;
    else {
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error(`参数 --number 必须是正整数\n${usage}`);
      number = Number(value);
    }
  }
  if (!number) throw new Error(usage);
  return { issueId, number, apply, path: resolve(path) };
}

function quote(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}
function placeholders(values: Set<SQLOutputValue | undefined>): string {
  return [...values].map(() => '?').join(', ');
}
function rows(db: DatabaseSync, table: string, where = '1', values: SQLInputValue[] = [], columns = '*'): Row[] {
  return db
    .prepare(`SELECT rowid AS _rowid, ${columns} FROM ${quote(table)} WHERE ${where} ORDER BY rowid`)
    .all(...values) as Row[];
}
/** A session that runs on the device: its row in the proxy's replica (as_replica_sessions), none for one from before the switch. */
function replicaOf(db: DatabaseSync, sessionId: SQLOutputValue | undefined): Row | undefined {
  return rows(db, 'as_replica_sessions', 'id = ?', [sessionId as SQLInputValue])[0];
}

/** Idle on the device: nothing at work, nothing it waits to do by itself. */
function replicaIdle(replica: Row): boolean {
  return (
    !replica.turn_active &&
    !Number(replica.background_tasks) &&
    !replica.interrupt_pending &&
    replica.recovering === null &&
    replica.usage === null &&
    replica.compacting === null &&
    replica.offline === null
  );
}

/**
 * Every selected session has stopped: this command never stops one (决定 32). One running, idle too, or starting, or
 * with an outstanding command or input: the whole delete refuses.
 */
function requireStopped(db: DatabaseSync, session: Row, submittedVerification: boolean): void {
  const stopFirst = `会话 ${session.id} 尚未结束：先停掉它（~/.vibench/bin/vibench stop-session ${session.id}，开发库用 pnpm session:stop）再删除`;
  const replica = replicaOf(db, session.id);
  // On the device: ended, and not about to come back by itself (a lost one may, Claude paused, a usage limit).
  if (replica) {
    if (replica.status !== 'ended') throw new Error(stopFirst);
    if (!replicaIdle(replica)) throw new Error(`会话 ${session.id} 仍有进程活动或待恢复标记`);
    // A command its device has not taken yet: a message bringing it back, an answer (rl-p6-rev9 B2). The replica
    // reads ended until the device has it; a stop or a release only ends what is already ended.
    const open = rows(db, 'as_commands', "session_id = ? AND state IN ('pending', 'sent') AND kind NOT IN ('stop', 'release')", [session.id as SQLInputValue]);
    if (open.length) throw new Error(`会话 ${session.id} 有设备还没收到的命令（${open.map((row) => row.kind).join('、')}），拒绝删除`);
    // A send can be acknowledged before its input appears in the replica. Read on the same SQLite connection.
    const inputs = readProxyPendingInputs(drizzle({ client: db }), String(session.id));
    if (inputs.some((input) => input.state === 'waiting'))
      throw new Error(`会话 ${session.id} 有等待送达的输入，拒绝删除。请等输入送达、会话结束后重试。`);
    return;
  }
  // Only the selected submission's session may use this exception, never its summary side session.
  // idle is deliberately not an automatic resume request (claimAutoResume leaves it untouched). Paused
  // with stopped: the Server released its idle process (sessions/idle-watch.ts).
  const facts = storedFactsOf(session);
  const pausedAfterExit =
    submittedVerification &&
    facts.status === 'interrupted' &&
    facts.autoResume === 'idle' &&
    !!facts.endedAt &&
    (facts.endReason === 'shutdown' || facts.endReason === 'lost' || facts.endReason === 'stopped') &&
    facts.usageLimit === null;
  if (facts.status !== 'ended' && facts.status !== 'failed' && !pausedAfterExit) throw new Error(stopFirst);
  // The persisted lifecycle state is the Server's observation of the process; there is no PID in the database.
  if (
    session.turnActive ||
    session.backgroundTasks ||
    session.interruptPending ||
    (session.autoResume && !pausedAfterExit)
  )
    throw new Error(`会话 ${session.id} 仍有进程活动或待恢复标记`);
}

/** Every selected row is listed before deletion, including children that SQLite would cascade. */
function plan(db: DatabaseSync, issueId: string, number: number): RemovalPlan {
  const issue = storedRun(db, issueId);
  if (!issue) throw new Error('Issue 不存在');
  if (issue._rowid === null) throw new Error('Issue 无执行记录，不能删除验证');
  if (issue.issueEndedAt || issue.endedAt || issue.status === 'done' || issue.status === 'cancelled') throw new Error('Issue 已结束');
  const verifications = rows(db, 'submissions', "issueId = ? AND kind = 'verification'", [issueId]);
  const submission = verifications.find((row) => row.number === number);
  if (!submission || verifications.some((row) => Number(row.number) > number)) throw new Error('只能删除 Issue 最新的一次验证');
  const session = rows(db, 'sessions', 'id = ?', [submission.sessionId!])[0];
  if (!session || session.issueId !== issueId || session.source !== 'verification' || session.role !== 'coding')
    throw new Error('这次验证必须来自这个 Issue 的独立验证会话');
  const latest = db
    .prepare(
      "SELECT id FROM sessions WHERE issueId = ? AND role = 'coding' ORDER BY createdAt DESC, rowid DESC LIMIT 1",
    )
    .get(issueId);
  if (latest?.id !== session.id) throw new Error('验证会话必须是 Issue 最新的做事会话');
  const selectedSessions = [session];
  if (session.summarySideSessionId) {
    const side = rows(db, 'sessions', 'id = ?', [session.summarySideSessionId])[0];
    if (!side || side.issueId !== issueId || side.role !== 'side' || !['summary', 'report'].includes(String(side.source)) || (side.source === 'report' && side.subjectSessionId !== session.id))
      throw new Error('找总结 side 会话不一致');
    selectedSessions.push(side);
  }
  for (const reporter of rows(db, 'sessions', "subjectSessionId = ? AND source = 'report'", [session.id!])) {
    // A Reporter of another issue naming this session is a conflict, not part of this delete (rl-p6-rev9 B3).
    if (reporter.issueId !== issueId || reporter.role !== 'side')
      throw new Error(`Reporter ${reporter.id} 指向本次验证会话，却不属于这个 Issue，拒绝删除`);
    if (!selectedSessions.some(selected => selected.id === reporter.id)) selectedSessions.push(reporter);
  }
  for (const selected of selectedSessions) {
    // A session on the device has its facts and items in the replica (as_replica_sessions), its business row's state
    // columns are the defaults; one from before the switch (B9) has them in its row and session_items.
    requireStopped(db, selected, selected.id === session.id);
    if (
      rows(db, 'sessions', 'previousSessionId = ?', [selected.id!]).some(
        (row) => !selectedSessions.some((s) => s.id === row.id),
      )
    )
      throw new Error(`有其他会话的 previousSessionId 引用 ${selected.id}`);
  }
  const sessionIds = new Set(selectedSessions.map((row) => row.id));
  const removals: Removal[] = [];
  const add = (table: string, selected: Row[]) => {
    removals.push(...selected.map((row) => ({ table, row })));
  };
  const reports = rows(db, 'session_reports', `sessionId IN (${placeholders(sessionIds)}) OR reporterSessionId IN (${placeholders(sessionIds)})`, [...sessionIds, ...sessionIds] as SQLInputValue[]);
  const reportIds = new Set(reports.map(row => row.id));
  add('session_report_files', rows(db, 'session_report_files', `reportId IN (${placeholders(reportIds)})`, [...reportIds] as SQLInputValue[], 'reportId, position, role, path, name, size'));
  add('session_reports', reports);
  add('submissions', [submission]);
  const linked = rows(db, 'submission_files', 'submissionId = ?', [submission.id!], 'submissionId, fileId, role, position');
  add('submission_files', linked);
  const versionIds = new Set<SQLOutputValue | undefined>();
  for (const selected of selectedSessions)
    if (selected.verificationPlanVersionId) versionIds.add(selected.verificationPlanVersionId);
  // Re-uploaded plans are no longer linked from a submission/session, but still point back to this session.
  const versions = rows(
    db,
    'issue_item_versions',
    `id IN (${placeholders(versionIds)}) OR sessionId IN (${placeholders(sessionIds)})`,
    [...versionIds, ...sessionIds] as SQLInputValue[],
  );
  for (const version of versions) {
    const item = rows(db, 'issue_items', 'id = ?', [version.issueItemId!])[0];
    if (!item || item.issueId !== issueId || item.type !== 'artifact' || !sessionIds.has(version.sessionId))
      throw new Error(`版本 ${version.id} 引用不属于本次验证的产物，拒绝删除`);
    versionIds.add(version.id);
  }
  add('issue_item_versions', versions);
  // After the versions and the submission's links, the issue's files nothing else points at: the
  // rule of deleteUnreferencedFiles (domain/files.ts), listed so that the preview shows every row it
  // deletes.
  add(
    'files',
    rows(
      db,
      'files',
      `issueId = ? AND NOT EXISTS (SELECT 1 FROM issue_item_versions v WHERE v.fileId = files.id AND v.id NOT IN (${placeholders(versionIds)}))
        AND NOT EXISTS (SELECT 1 FROM issue_attachments a WHERE a.fileId = files.id)
        AND NOT EXISTS (SELECT 1 FROM submission_files sf WHERE sf.fileId = files.id AND sf.submissionId != ?)`,
      [issueId, ...versionIds, submission.id!] as SQLInputValue[],
      'id, name, mime, size',
    ),
  );
  const itemIds = new Set(versions.map((row) => row.issueItemId));
  add(
    'issue_items',
    rows(db, 'issue_items', `id IN (${placeholders(itemIds)})`, [...itemIds] as SQLInputValue[]).filter((row) =>
      rows(db, 'issue_item_versions', 'issueItemId = ?', [row.id!]).every((version) => versionIds.has(version.id)),
    ),
  );
  const items = rows(
    db,
    'session_items',
    `sessionId IN (${placeholders(sessionIds)})`,
    [...sessionIds] as SQLInputValue[],
    'id, sessionId, kind',
  );
  // An activity names an item by its session too: numbers repeat between sessions. One without a
  // session can only mean a row of session_items, whose numbers do not repeat.
  const itemRowIds = new Set(items.map((row) => row.id));
  const removedItemIds = new Set(removals.filter(({ table }) => table === 'issue_items').map(({ row }) => row.id));
  add('session_items', items);
  add(
    'removed_plan_requests',
    rows(
      db,
      'removed_plan_requests',
      `sessionId IN (${placeholders(sessionIds)})`,
      [...sessionIds] as SQLInputValue[],
      'sessionId, requestId',
    ),
  );

  const activities = storedVerificationActivities(db, issueId, number, {
    sessionIds, itemRowIds, versionIds, removedItemIds,
  });
  const activityIds = new Set(activities.map(row => row.id));
  const spans = rows(db, 'issue_attention_spans', `activityId IN (${placeholders(activityIds)})`, [...activityIds] as SQLInputValue[]);
  for (const row of [...activities, ...spans]) {
    if (row.issueId !== issueId)
      throw new Error(`其他 Issue 的活动 ${row.id ?? row.activityId} 引用本次验证，拒绝删除`);
  }
  add('issue_attention_spans', spans);
  add(storedActivityTable, activities);
  // A session on the device is forgotten as deleting a session does (I31, proxy.forget): its rows in the proxy go,
  // and one sessions.forget for its device is left (erase), which goes when the device is there.
  const deviceIds = new Set(selectedSessions.filter((selected) => replicaOf(db, selected.id)).map((selected) => selected.id));
  if (deviceIds.size) {
    const where = `session_id IN (${placeholders(deviceIds)})`;
    const values = [...deviceIds] as SQLInputValue[];
    for (const table of ['as_replica_items', 'as_replica_outbox', 'as_commands', 'as_replica_sync'])
      add(table, rows(db, table, where, values));
    add('as_replica_sessions', rows(db, 'as_replica_sessions', `id IN (${placeholders(deviceIds)})`, values));
  }
  add('sessions', selectedSessions);
  const clearings: Clearing[] = rows(db, 'agent_quota', `sessionId IN (${placeholders(sessionIds)})`, [
    ...sessionIds,
  ] as SQLInputValue[]).map((row) => ({ table: 'agent_quota', row, columns: ['sessionId'] }));
  const clearing = verificationClearing(issue);
  if (clearing) clearings.push(clearing);
  checkLogicalReferences(db, removals, sessionIds, issueId);
  checkReferences(db, removals, clearings);
  return { removals, clearings };
}

/** The pointers without a foreign key are logical references, so SQLite cannot protect them for us. */
function checkLogicalReferences(
  db: DatabaseSync,
  removals: Removal[],
  sessionIds: Set<SQLOutputValue | undefined>,
  issueId: string,
): void {
  // The old session module's reads still send the version an item was linked with.
  const versionIds = new Set(removals.filter((r) => r.table === 'issue_item_versions').map((r) => r.row.id));
  const pointing = rows(db, 'session_items', `issueItemVersionId IN (${placeholders(versionIds)})`, [...versionIds] as SQLInputValue[], 'sessionId')
    .find((row) => !sessionIds.has(row.sessionId));
  if (pointing) throw new Error(`其他会话 ${pointing.sessionId} 的条目引用本次验证的版本，拒绝删除`);
  const activityIds = new Set(removals.filter((r) => r.table === storedActivityTable).map((r) => r.row.id));
  const references = otherRunReferencing(db, issueId, 'attentionActivityId', activityIds);
  if (references) throw new Error(`其他 Issue ${references.id} 的关注引用本次验证，拒绝删除`);
  const reportIds = new Set(removals.filter((r) => r.table === 'session_reports').map((r) => r.row.id));
  const reported = otherRunReferencing(db, issueId, 'attentionReportId', reportIds);
  if (reported) throw new Error(`其他 Issue ${reported.id} 的关注引用本次验证的回报，拒绝删除`);
}

/** Refuse external references, even CASCADE references, instead of deleting data outside the preview. */
function checkReferences(db: DatabaseSync, removals: Removal[], clearings: Clearing[]): void {
  const selected = new Set(removals.map(({ table, row }) => `${table}:${row._rowid}`));
  const cleared = new Set(
    clearings.flatMap(({ table, row, columns }) => columns.map((column) => `${table}:${row._rowid}:${column}`)),
  );
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const { name } of tables) {
    const table = String(name);
    const keys = db.prepare('SELECT * FROM pragma_foreign_key_list(?)').all(table);
    for (const key of keys) {
      requireReferencePolicy(table, String(key.from), String(key.table), String(key.to));
      for (const target of removals.filter((row) => row.table === key.table)) {
        const value = target.row[String(key.to)];
        if (value === null || value === undefined) continue;
        const references = db
          .prepare(`SELECT rowid AS _rowid FROM ${quote(table)} WHERE ${quote(String(key.from))} = ?`)
          .all(value);
        for (const reference of references) {
          if (!selected.has(`${table}:${reference._rowid}`) && !cleared.has(`${table}:${reference._rowid}:${key.from}`))
            throw new Error(`${table} 行 ${reference._rowid} 的 ${key.from} 仍引用待删除的 ${target.table}，拒绝删除`);
        }
      }
    }
  }
}

function show({ removals, clearings }: RemovalPlan, issueId: string): void {
  for (const { table, row } of removals) {
    const id = row.id ?? row.activityId ?? (row.submissionId ? `${row.submissionId}/${row.fileId}` : `${row.sessionId}:${row.seq}`);
    const brief = ['name', 'kind', 'sessionId', 'number', 'role', 'version', 'status']
      .filter((key) => row[key] !== undefined && row[key] !== null)
      .map((key) => `${key}=${row[key]}`)
      .join(' ');
    console.log(`删除\t${table}\t${id}\t${brief}`);
  }
  for (const { table, row, columns } of clearings) {
    const id = row.id ?? `${row.deviceId}/${row.agent}/${row.account}/${row.window}`;
    console.log(`置空\t${table}\t${id}\t${columns.map((column) => `${column}: ${row[column]} → NULL`).join('; ')}`);
  }
  console.log(
    `共删除 ${removals.length} 行，置空 ${clearings.length} 行的引用/状态；Issue ${issueId} 将恢复 running 和对应类别，清空关注。`,
  );
}

function erase(db: DatabaseSync, { removals, clearings }: RemovalPlan, issueId: string): void {
  // Circular session/plan references are checked at the end; foreign keys remain enabled throughout.
  db.exec('PRAGMA defer_foreign_keys = ON');
  for (const { table, row, columns } of clearings)
    db.prepare(
      `UPDATE ${quote(table)} SET ${columns.map((column) => `${quote(column)} = NULL`).join(', ')} WHERE rowid = ?`,
    ).run(row._rowid);
  for (const { table, row } of removals) db.prepare(`DELETE FROM ${quote(table)} WHERE rowid = ?`).run(row._rowid);
  // The device forgets them when it is there (the proxy's forget; from before the sessions ran on devices: none).
  const at = new Date().toISOString();
  for (const { row } of removals.filter(({ table, row }) => table === 'as_replica_sync' && row.origin !== 'legacy')) {
    const commandId = randomUUID();
    db.prepare(
      "INSERT INTO as_commands (session_id, device_id, kind, key, payload, state, created_at) VALUES (?, ?, 'forget', ?, ?, 'pending', ?)",
    ).run(row.session_id as SQLInputValue, row.device_id as SQLInputValue, commandId, JSON.stringify({ sessionId: row.session_id, commandId }), at);
  }
  const orm = drizzle({ client: db });
  setRunStatus(orm, issueId, { status: 'running', errorText: null }, new Date().toISOString(), 'defer');
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('foreign_key_check 失败，删除已回滚');
}

/**
 * Top-level operation owns the connection, snapshot, transaction and rollback. Never migrates the target database.
 * Never stops a session (决定 32): the checks run again in the write transaction that deletes, on the database the
 * snapshot holds, so nothing can start, end or be sent to the sessions between them and the delete.
 */
function main(args: string[], env: NodeJS.ProcessEnv): void {
  const opts = options(args, env);
  if (!statSync(opts.path).isFile()) throw new Error('数据库路径不是文件');
  const db = (opts.apply ? new DatabaseSync(opts.path) : openDatabaseReadOnly(opts.path));
  let copy: DatabaseSync | undefined;
  let transaction = false;
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
    db.exec('BEGIN');
    transaction = true;
    show(plan(db, opts.issueId, opts.number), opts.issueId);
    const version = db.prepare('PRAGMA data_version').get()!.data_version;
    db.exec('COMMIT');
    transaction = false;
    if (!opts.apply) {
      console.log('仅预览；确认后加 --apply 才会删除。');
      return;
    }
    const backup = `${opts.path}.bak-${compactTime(new Date())}-before-verification-remove`;
    db.prepare('VACUUM INTO ?').run(backup);
    copy = openDatabaseReadOnly(backup);
    if (copy.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok')
      throw new Error(`快照 integrity_check 失败：${backup}`);
    copy.close();
    copy = undefined;
    console.log(`快照：${backup}`);
    db.exec('BEGIN IMMEDIATE');
    transaction = true;
    // A write of anyone else since the preview is in neither the preview nor the snapshot: a fresh preview first.
    if (db.prepare('PRAGMA data_version').get()!.data_version !== version)
      throw new Error('数据库在预览后发生变化，请重新运行');
    erase(db, plan(db, opts.issueId, opts.number), opts.issueId);
    db.exec('COMMIT');
    transaction = false;
    console.log('已删除；foreign_key_check 干净。请刷新页面后再发起验证。');
  } finally {
    if (transaction) db.exec('ROLLBACK');
    copy?.close();
    db.close();
  }
}

/** The command line: prints with console.log and console.error, resolves to the exit code. Tests run it in-process. */
export async function verificationRemove(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    main(args, env);
    return 0;
  } catch (error) {
    console.error('verification:remove: ' + (error instanceof Error ? error.message : String(error)));
    return 1;
  }
}

if (import.meta.main) process.exitCode = await verificationRemove(process.argv.slice(2));
