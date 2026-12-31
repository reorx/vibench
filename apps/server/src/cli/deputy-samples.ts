import { closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { QuestionRow } from '@vibench/coordinator';
import { openDatabaseReadOnly } from '../db/client.ts';

export type Sample = Pick<
  QuestionRow,
  | 'coordinatorId'
  | 'n'
  | 'question'
  | 'impact'
  | 'options'
  | 'recommend'
  | 'status'
  | 'statusSince'
  | 'answer'
  | 'answeredBy'
  | 'feedback'
  | 'deputy'
  | 'askedEntry'
> & {
  key: string;
  project: string | null;
  title: string | null;
  askedAt: string | null;
  note: string | null;
  decisions: { n: number; chose: string; why: string; createdEntry: number }[];
  guidelines: string | null;
  ownGuidelines: string[] | null;
  sessionId: string | null;
  model: string | null;
  /** The version of its system prompt the deputy judged with, and whose that was; null: before versions were kept. */
  prompt: number | null;
  promptBy: 'builtin' | 'user' | null;
};

// Only an event at or before the ask can supply historical guidelines. Today's settings
// and the user's later answers may not be used to fill holes in old snapshots.
function* samples(db: DatabaseSync): Generator<Sample> {
  const columns = new Set(
    db
      .prepare('pragma table_info(crd_questions)')
      .all()
      .map((r) => r.name),
  );
  const questions = db.prepare(`
    select q.coordinator_id as coordinatorId, q.n, q.question, q.impact, q.options, q.recommend,
      q.status, q.status_since as statusSince, q.answered_by as answeredBy, q.answer,
      q.asked_entry as askedEntry, e.at as askedAt, e.input_session as inputSession,
      ${columns.has('feedback') ? 'q.feedback' : 'null'} as feedback,
      ${columns.has('deputy') ? 'q.deputy' : 'null'} as deputy, c.title, p.name as project
    from crd_questions q join crd_coordinators c on q.coordinator_id=c.id
    left join projects p on p.id=c.host_tag
    left join crd_entries e on e.coordinator_id=c.id and e.seq=q.asked_entry
    order by q.coordinator_id,q.n`);
  const decisions = db.prepare(`select n,chose,why,created_entry as createdEntry from crd_decisions
    where coordinator_id=? and created_entry < ? order by created_entry,n`);
  const events = db.prepare(`select seq, json_extract(content,'$.event') as event,
      json_extract(content,'$.preference.guidelines') as guidelines, json_extract(content,'$.lines') as lines
    from crd_entries where coordinator_id=? and kind='system.event'
    and json_extract(content,'$.event') in ('guidelines_changed','preference_changed') order by seq desc`);
  const notes = db.prepare(`select json_extract(a.value,'$.n') as n, json_extract(e.content,'$.note') as note
    from crd_entries e, json_each(e.content,'$.answers') a
    where e.coordinator_id=? and e.kind='user.answer' order by e.seq`);
  const model = db.prepare('select model from as_replica_sessions where id=?');
  // A copy of a database from before 1.8.0 has no versions.
  const versions = db.prepare("select 1 from sqlite_master where name='crd_deputy_prompts'").get()
    ? db.prepare(`select p.n as prompt, p.by as promptBy from crd_worker_sessions s
        join crd_deputy_prompts p on p.n=s.prompt where s.session_id=?`)
    : null;
  let current: string | undefined;
  let changes: ReturnType<typeof events.all> = [];
  const groupNotes = new Map<number, string | null>();
  for (const row of questions.iterate()) {
    const { inputSession, ...data } = row;
    const q = data as unknown as Sample;
    const { coordinatorId: id, n, askedEntry } = q;
    if (current !== id) {
      current = id;
      changes = events.all(id);
      groupNotes.clear();
      for (const r of notes.all(id)) groupNotes.set(r.n as number, r.note as string | null);
    }
    const previous = (event: string) => changes.find((e) => Number(e.seq) <= askedEntry && e.event === event);
    const deputy: Sample['deputy'] = JSON.parse(String(data.deputy));
    const sessionId = deputy?.sessionId ?? (deputy ? (inputSession as string | null) : null);
    yield {
      ...q,
      key: id + '#Q' + n,
      options: JSON.parse(String(data.options)),
      answer: JSON.parse(String(data.answer)),
      note: groupNotes.get(n) ?? null,
      feedback: JSON.parse(String(data.feedback)),
      deputy,
      decisions: decisions.all(id, askedEntry) as Sample['decisions'],
      guidelines: (previous('preference_changed')?.guidelines as string | undefined) ?? null,
      ownGuidelines: JSON.parse(String(previous('guidelines_changed')?.lines ?? null)),
      sessionId,
      model: sessionId ? ((model.get(sessionId)?.model as string | undefined) ?? null) : null,
      ...((sessionId && (versions?.get(sessionId) as Pick<Sample, 'prompt' | 'promptBy'> | undefined)) || {
        prompt: null,
        promptBy: null,
      }),
    };
  }
}

export function exportSamples(path: string, out: string) {
  const db = openDatabaseReadOnly(path);
  let fd: number | undefined;
  let count = 0;
  try {
    db.exec('BEGIN');
    mkdirSync(out, { recursive: true, mode: 0o700 });
    fd = openSync(join(out, 'samples.jsonl'), 'wx', 0o600);
    for (const q of samples(db)) {
      writeFileSync(fd, JSON.stringify(q) + '\n');
      count++;
    }
    return count;
  } finally {
    if (fd !== undefined) closeSync(fd);
    db.close();
  }
}

if (import.meta.main) {
  const {
    values: { db, out },
  } = parseArgs({ options: { db: { type: 'string' }, out: { type: 'string' } } });
  if (!db || !out) throw new Error('pnpm deputy:samples --db <path> --out <directory>');
  console.log('已导出 ' + exportSamples(db, out) + ' 题');
}
