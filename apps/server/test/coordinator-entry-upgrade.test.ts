import { configureAdvisor } from '../../../packages/coordinator/test/support/advisor.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from '@vibench/test-kit';
import { directWorld, NAME } from '../../../packages/coordinator/test/support/direct.ts';
import { expectNoLeak, neighbour, routerSees } from '../../../packages/coordinator/test/support/leak.ts';
import { attemptText } from '../../../packages/coordinator/src/composer/attempt.ts';
import { MIGRATIONS_DIR } from '../src/db/client.ts';

it('opens a migrated Thread with its decisions, materials, private turns and verbatim batch history', async () => {
  const t = await directWorld({ task: true });
  await neighbour(t);
  const { w, id } = t;
  configureAdvisor(w, id);
  const turn = t.turnEnds()[0]!;
  const call = (tool: string, args: object) => w.call(id, tool, args);
  expect(call('open_worker', { name: 'sage', role: 'advisor', message: 'Review.' }).ok).toBe(true);
  expect(
    call('ask_user', {
      for_worker: NAME,
      questions: [{ question: 'Which?', impact: 'Wait.', options: [{ name: 'A' }, { name: 'B' }], recommend: 'A' }],
    }).ok,
  ).toBe(true);
  const secret = t.sayIn('private words');
  await t.reply('private reply');
  const hidden = [secret, t.turnEnds().at(-1)!.seq];
  w.say(id, 'See #' + secret);
  await w.settle();
  expect(call('record_decision', { chose: 'A', why: '#1' }).ok).toBe(true);
  const decision = t.thread().at(-1)!;
  const db = w.client;
  // Recreate pre-upgrade storage, including a reply which has more in the batch than in the Thread.
  db.exec(`
    UPDATE crd_entries SET links = replace(links, '"E:', '"#');
    UPDATE crd_tasks SET approval_entry = ${turn.seq} WHERE n = 1;
    UPDATE crd_questions SET links = '["notes","#${turn.seq}"]';
    UPDATE crd_entries SET content = json_set(content, '$.artifacts', json('[{"id":"A1"}]')) WHERE seq = ${turn.seq};
    UPDATE crd_batches SET text = replace(replace(text, 'id="E:', 'id="#'), 'Read it.', 'Read it. Saved #1');
    UPDATE crd_decisions SET links = '["#1"]';
    UPDATE crd_entries SET content = json_set(content, '$.args.links', json('["#1"]')) WHERE seq = ${decision.seq};
  `);
  db.exec(readFileSync(join(MIGRATIONS_DIR, '20261212134500_coordinator_entry_refs', 'migration.sql'), 'utf8'));
  expect(w.coordinators.questions(id)[0]?.links).toEqual([NAME, 'E:' + turn.seq]);
  expect(w.coordinators.taskEvidence(id).get(1)).toEqual(['A1-1']);
  expect(w.coordinators.questionReferences(id).get(1)).toMatchObject({
    sources: ['E:' + turn.seq],
    materials: ['A1-1'],
  });
  const read = (id: string) => call('read', { id });
  expect(read('D1')).toMatchObject({ ok: true, text: expect.stringContaining('links: E:1') });
  expect(read('E:1')).toMatchObject({ ok: true, text: expect.stringContaining('Start') });
  expect(read('E:' + turn.seq)).toMatchObject({ ok: true, text: expect.stringContaining('Read it. Saved #1') });
  expect(call('list', { what: 'entries', before: 'E:2' })).toMatchObject({
    ok: true,
    text: expect.stringContaining('1 USER: Start'),
  });
  const seen = await routerSees(w, id, t.router, ['sage']);
  expectNoLeak(seen, { markers: ['private words', 'private reply'], seqs: hidden });
  const batch = w.batches(id).find((b) => b.n === decision.byBatch)!;
  const retry = attemptText(w.db, w.coordinator(id), batch, 'deliver', () => '');
  for (const text of [
    retry,
    seen.find((r) => r.where === 'the Router’s brief')!.text,
    seen.find((r) => r.where.startsWith('Router list') && r.text.includes('record_decision'))!.text,
  ]) {
    expect(text).toContain('"links":["E:1"]');
    expect(text).toContain('"why":"#1"');
  }
  expect(t.entry(decision.seq).content.args).toMatchObject({ links: ['#1'] });
  for (const seq of [...hidden, 1]) {
    const ref = 'E:' + seq;
    expect(read(ref).ok).toBe(seq === 1);
    expect(call('record_decision', { chose: 'A', why: 'B', links: [ref] }).ok).toBe(seq === 1);
    expect(call('open_flag', { title: 'f', impact: 'i', blocking: true, links: ['T1', ref] }).ok).toBe(seq === 1);
    expect(call('set_task_status', { id: 'T1', status: 'done', approval_entry: ref }).ok).toBe(seq === 1);
  }
});
