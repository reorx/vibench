import { expect, onTestFinished } from '@vibench/test-kit';
import { asc } from 'drizzle-orm';
import { cancelled, hiddenFromRouter, saidInSession } from '../../src/entries.ts';
import { isDeputy } from '../../src/components/deputy.ts';
import { crdEntries, crdWorkers, type EntryRow } from '../../src/schema.ts';
import type { TestDb } from './db.ts';

// Check every test world's Thread for entries the Router cannot see. Require independent evidence
// of private speech, cancelled words, an idle record kept on the Thread for the user, the quota alerts switched
// with none in force, guidelines the Router changed itself, or what is said with the deputy (deputies: coordinator/name)
// and what it made of a group of which it took none.
function unexplainedHidden(rows: EntryRow[], deputies: ReadonlySet<string>, side: ReadonlySet<string>): EntryRow[] {
  const taken = new Set<string>();
  const said = new Set<string>();
  const previous = new Map<string, EntryRow>();
  const onlySaid = (e: EntryRow) => {
    const refs = e.links.filter((l) => l.startsWith('E:'));
    if (e.kind !== 'worker.turn_end' || !e.sessionId) return false;
    const prior = previous.get(e.sessionId);
    previous.set(e.sessionId, e);
    return (
      (e.content.outcome === 'completed' || e.content.outcome === 'interrupted') &&
      (refs.length ? refs.every((l) => said.has(e.coordinatorId + '/' + e.from + '/' + l)) : prior?.expects === null)
    );
  };
  const privateDelivery = (e: EntryRow) =>
    e.kind === 'system.event' &&
    (e.content.event === 'input_failed' || e.content.event === 'input_unknown') &&
    e.content.automatic === false &&
    !e.links.some((link) => link.startsWith('E:'));
  const privateFile = (e: EntryRow) =>
    e.kind === 'system.event' &&
    e.content.event === 'attachment_delivery_failed' &&
    e.links.length === 1 &&
    rows.some(
      (source) =>
        source.coordinatorId === e.coordinatorId &&
        source.seq === e.content.entry &&
        source.expects === null &&
        saidInSession(source) &&
        e.links[0] === 'E:' + source.seq,
    );
  return rows.filter((e) => {
    const key = e.coordinatorId + '/';
    if (e.kind === 'system.event') {
      if (e.content.event === 'taken_over') taken.add(key + e.content.worker);
      if (e.content.event === 'handed_back') taken.delete(key + e.content.worker);
    }
    if (saidInSession(e)) said.add(key + e.to + '/E:' + e.seq);
    const turn = onlySaid(e);
    if (!hiddenFromRouter(e)) return false;
    if (cancelled(e)) return e.kind !== 'user.message' || e.inBatch !== null || e.inputId !== null;
    if (e.kind === 'user.message' && side.has(key + e.to)) return !e.content.btw || e.inBatch !== null;
    if (e.kind === 'worker.turn_end' && side.has(key + e.from))
      return e.content.outcome === 'completed' || e.to !== null || e.inBatch !== null;
    if (
      e.kind === 'system.event' &&
      side.has(key + e.content.worker) &&
      ['btw_failed', 'worker_archived', 'interrupt_requested'].includes(String(e.content.event))
    )
      return e.to !== null || e.inBatch !== null;
    if (e.kind === 'user.message' && deputies.has(key + e.to)) return !saidInSession(e) || e.inBatch !== null;
    if (e.kind === 'worker.turn_end' && deputies.has(key + e.from)) return e.to !== null || e.inBatch !== null;
    if (e.kind === 'system.event' && e.content.event === 'question_decided')
      return e.inBatch !== null || !Array.isArray(e.content.decided) || e.content.decided.length > 0;
    if (e.kind === 'user.message') return !taken.has(key + e.to) || !saidInSession(e);
    if (e.kind === 'worker.turn_end') return !taken.has(key + e.from) || !turn;
    if (e.kind === 'system.event' && e.content.event === 'worker_idle')
      return e.expects !== null || e.inBatch !== null || !Array.isArray(e.content.tasks) || !e.content.tasks.length;
    if (e.kind === 'system.event' && e.content.event === 'quota_alerts_switched')
      return e.inBatch !== null || !Array.isArray(e.content.inForce) || e.content.inForce.length > 0;
    if (e.kind === 'system.event' && e.content.event === 'guidelines_changed')
      return e.inBatch !== null || e.content.by !== 'router';
    return !privateDelivery(e) && !privateFile(e);
  });
}

/** When the test ends (before the database goes), every entry of the world is checked. atEnd: another end than the test's. */
export function checkHiddenAtEnd(testDb: () => TestDb, atEnd: (run: () => void) => void = onTestFinished): void {
  atEnd(() => {
    const db = testDb();
    // A test that closed the database itself (a restart that failed) has no Thread left to read.
    if (!db.client.isOpen) return;
    const rows = db.db.select().from(crdEntries).orderBy(asc(crdEntries.coordinatorId), asc(crdEntries.seq)).all();
    const deputies = new Set(
      db.db
        .select()
        .from(crdWorkers)
        .all()
        .filter(isDeputy)
        .map((worker) => worker.coordinatorId + '/' + worker.name),
    );
    const side = new Set(
      db.db
        .select()
        .from(crdWorkers)
        .all()
        .filter((w) => w.role === 'btw' && w.roleDescription === null)
        .map((w) => w.coordinatorId + '/' + w.name),
    );
    expect(unexplainedHidden(rows, deputies, side).map((e) => `${e.coordinatorId} E:${e.seq} ${e.kind}`)).toEqual([]);
  });
}
