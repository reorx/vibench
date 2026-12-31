import { configureAdvisor } from './support/advisor.ts';
import { expect, it } from '@vibench/test-kit';
import { entryText } from '../src/composer/batch.ts';
import { currentSession } from '../src/workers/sessions.ts';
import { fc, runs } from './support/property.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam } from './support/world.ts';

const q = {
  question: 'Which colour?',
  impact: '  Paint waits.\n',
  options: [{ name: 'Blue', description: 'Cool' }, { name: 'Red' }],
  recommend: 'Blue',
};

async function start() {
  const router = new ScriptedRouter();
  const w = await seam({ clockEveryMs: 0, questionRemindMs: 10000, deviceHome: '/Users/me' }, router);
  const id = w.create();
  configureAdvisor(w, id);
  w.say(id, 'go');
  await w.settle();
  const call = (tool: string, args: unknown) => w.call(id, tool, args, router.sent.at(-1)!.sessionId);
  const open = async (name: string, role?: string) => {
    expect(call('open_worker', { name, message: 'go', ...(role && { role }) }).ok).toBe(true);
    await w.settle();
    const sessionId = currentSession(w.db, id, name)!.sessionId;
    await w.started(id, { sessionId });
    return sessionId;
  };
  const sessionId = await open('maker');
  const worker = (tool: string, args: unknown) => w.call(id, tool, args, sessionId);
  const propose = (questions: unknown[]) => worker('propose_questions', { questions });
  const rows = () => w.coordinators.questions(id);
  const release = (...ids: string[]) => call('ask_user', { release: ids });
  const finish = async () => {
    router.play();
    await w.settle();
  };
  const reply = () => w.turn(id, { sessionId, reply: 'Paint waits.' });
  return { w, id, router, call, open, worker, propose, release, rows, finish, reply };
}

it('delivers proposals with the reply, then one notice and one answer for the released subset', async () => {
  const { w, id, router, call, worker, propose, release, rows, finish, reply } = await start();
  await finish();
  expect(propose([q, q, q])).toMatchObject({ ok: true, text: expect.stringContaining('Q1, Q2, Q3') });
  await w.settle();
  expect(router.unplayed()).toHaveLength(0);
  const notices = () => w.client.prepare("select * from crd_notices where event = 'question'").all();
  expect(notices()).toHaveLength(0);
  const entry = rows()[0]!.askedEntry;
  expect(rows()[0]).toMatchObject({ proposedEntry: entry, status: 'proposed', links: ['maker'] });
  expect(() => w.coordinators.answerGroup(id, entry, [], 'alice')).toThrow();
  await reply();
  const turn = w.thread(id).find((e) => e.kind === 'worker.turn_end')!;
  expect(turn.content.proposed).toEqual(['Q1', 'Q2', 'Q3']);
  expect(turn.links).toContain('Q3');
  expect(router.unplayed()[0]!.text).toMatch(/Q1.*Which colour.*Blue.*Red.*Blue/);
  expect(call('list', { what: 'questions' })).toMatchObject({ text: expect.stringMatching(/Q1.*proposed.*maker/) });
  expect(call('read_status', {})).toMatchObject({ text: expect.stringContaining('Proposed Questions') });
  expect(call('cancel_question', { id: 'Q2', reason: 'See D1' }).ok).toBe(true);
  expect(worker('read', { id: 'Q2' })).toMatchObject({ text: expect.stringContaining('See D1') });
  expect(release('Q1', 'Q3')).toMatchObject({ ok: true, text: 'Q1, Q3' });
  expect(rows()[0]).toMatchObject({ proposedEntry: entry, status: 'open', links: ['maker', 'E:' + turn.seq] });
  expect(notices()).toHaveLength(1);
  await finish();
  expect(router.unplayed()).toHaveLength(0);
  w.coordinators.answerGroup(
    id,
    rows()[0]!.askedEntry,
    [
      { n: 1, option: 'Red' },
      { n: 3, text: 'Later' },
    ],
    'alice',
  );
  await w.settle();
  expect(w.thread(id).filter((e) => e.kind === 'user.answer')).toHaveLength(1);
  expect(router.unplayed()).toHaveLength(1);
  expect(worker('read', { id: 'Q3' })).toMatchObject({ text: expect.stringContaining('Later') });
});

it('reminds once per batch for just the outstanding IDs across calls and lists them on archive', async () => {
  const { w, id, router, call, propose, release, finish, reply } = await start();
  expect(propose([q, q]).ok).toBe(true);
  expect(propose([q]).ok).toBe(true);
  await reply();
  await finish();
  expect(release('Q2').ok).toBe(true);
  await finish();
  const reminders = () => w.thread(id).filter((e) => e.content.event === 'proposal_reminder');
  expect(reminders()).toMatchObject([{ expects: 'act', links: ['Q1', 'Q3'] }]);
  const text = entryText(reminders()[0]!);
  expect(router.unplayed()[0]!.text).toContain(text);
  await expect(text + '\n').toMatchFileSnapshot('./messages/proposal-reminder.txt');
  expect(call('archive_worker', { name: 'maker' })).toMatchObject({ text: expect.stringMatching(/Q1.*Q2.*Q3/) });
  await finish();
  expect(reminders()).toHaveLength(1);
});

it('refuses invalid groups atomically and restricts release to distinct proposals of one Worker', async () => {
  const { w, id, call, open, propose, release, rows } = await start();
  for (const invalid of [
    [],
    Array(7).fill(q),
    [q, { ...q, recommend: 'Grey' }],
    [{ ...q, options: [{ name: 'Blue' }] }],
  ]) {
    expect(propose(invalid).ok).toBe(false);
    expect(call('ask_user', { questions: invalid }).ok).toBe(false);
  }
  expect(rows()).toEqual([]);
  expect(propose(Array(6).fill(q)).ok).toBe(true);
  const other = await open('guide', 'advisor');
  expect(w.call(id, 'propose_questions', { questions: [q] }, other).ok).toBe(true);
  for (const args of [
    {},
    { release: [] },
    { release: ['Q1'], questions: [q] },
    { release: ['Q1'], for_worker: 'maker' },
  ])
    expect(call('ask_user', args).ok).toBe(false);
  expect(release('Q1', 'Q1').ok).toBe(false);
  expect(release('Q1', 'Q7').ok).toBe(false);
  expect(release('Q1', 'Q8').ok).toBe(false);
  expect(rows().every((r) => r.status === 'proposed')).toBe(true);
  expect(release('Q1').ok).toBe(true);
  expect(release('Q2', 'Q1').ok).toBe(false);
  expect(rows()[1]!.status).toBe('proposed');
  expect(call('ask_user', { questions: Array(6).fill(q) }).ok).toBe(true);
});

it('says when Questions name a device path the user cannot open, and still records them as written', async () => {
  const { call, propose, rows } = await start();
  const plain = [
    call('ask_user', { questions: [q, q] }),
    call('ask_user', { questions: [{ ...q, impact: 'See https://a.dev/work/app/x.png and /api/login.' }] }),
    propose([q]),
  ];
  expect(plain).toEqual([
    { ok: true, text: 'Q1, Q2' },
    { ok: true, text: 'Q3' },
    { ok: true, text: 'Q4. The Router will receive these when your turn ends. Say what waits for the answers.' },
  ]);
  const withPath = [
    q,
    { ...q, question: '截图(/work/app/tmp/a.png)可以吗?' },
    { ...q, impact: 'Shots are in /Users/me/shots/' },
    { ...q, options: [{ name: 'Blue', description: 'As in ~/blue.png' }, { name: 'Red' }] },
    { ...q, options: [{ name: 'Blue' }, { name: '/work/app/red.png' }] },
  ];
  const asked = call('ask_user', { questions: withPath, for_worker: 'maker' });
  const proposed = propose(withPath);
  expect(asked).toMatchObject({
    ok: true,
    text: expect.stringMatching(/^Q5, Q6, Q7, Q8, Q9\. .*Q6, Q7, Q8, Q9\b.*Worker submit/),
  });
  expect(proposed).toMatchObject({
    ok: true,
    text: expect.stringMatching(/^Q10, .*Q14\. The Router will receive.*Q11, Q12, Q13, Q14\b.*in this turn/),
  });
  await expect([asked, proposed].map((r) => 'text' in r && r.text).join('\n') + '\n').toMatchFileSnapshot(
    './messages/question-device-paths.txt',
  );
  expect(rows().slice(4)).toMatchObject([
    ...withPath.map((x) => ({ ...x, status: 'open' })),
    ...withPath.map((x) => ({ ...x, status: 'proposed' })),
  ]);
  // A Worker elsewhere: its own directory counts, for its proposals and for what is asked for it.
  const away = { ...q, impact: 'See /srv/tree/a.png' };
  expect(propose([away])).toMatchObject({ text: expect.not.stringMatching(/Artifact/) });
  expect(call('open_worker', { name: 'away', message: 'go', cwd: '/srv/tree' }).ok).toBe(true);
  expect(call('ask_user', { questions: [away], for_worker: 'away' })).toMatchObject({
    text: expect.stringMatching(/Artifact/),
  });
});

it('starts waiting at release and ignores newer proposals for reminder timing', async () => {
  const { w, id, propose, release, rows } = await start();
  expect(propose([q]).ok).toBe(true);
  await w.settle();
  await w.tick(20000);
  expect(release('Q1').ok).toBe(true);
  await w.settle();
  await w.tick(5000);
  const reminders = () => w.client.prepare("select payload from crd_notices where event = 'question_reminder'").all();
  expect(reminders()).toEqual([]);
  expect(propose([q]).ok).toBe(true);
  await w.settle();
  await w.tick(5000);
  expect(w.coordinators.workReport(id)?.questions.map((q) => q.askedAt)).toEqual([rows()[0]!.statusSince]);
  expect(reminders()).toMatchObject([{ payload: expect.stringContaining('"waitedMs":10000') }]);
});

it('cancels open and proposed Questions when the user speaks during takeover', async () => {
  const { w, id, propose, release, rows } = await start();
  expect(propose([q, q]).ok).toBe(true);
  expect(release('Q1').ok).toBe(true);
  w.coordinators.takeOver(id, 'maker');
  expect(propose([q])).toMatchObject({ ok: false, reason: expect.stringContaining('directly') });
  w.coordinators.say(id, 'hello', { to: 'maker', via: 'session', takenOver: true });
  expect(rows().map((r) => r.cancelledBy)).toEqual(['system', 'system']);
});

it('preserves every field of arbitrary questions and leaves the complement proposed', async () => {
  const { propose, rows, release } = await start();
  const item = fc.record({
    question: fc.string().map((s) => ' ' + s + '? '),
    impact: fc.string().map((s) => '\n' + s + '! '),
    options: fc
      .uniqueArray(fc.string(), { minLength: 2, maxLength: 5 })
      .map((xs) => xs.map((s) => ({ name: 'x' + s, description: s }))),
    choice: fc.nat(),
    selected: fc.boolean(),
  });
  fc.assert(
    fc.property(fc.array(item, { minLength: 1, maxLength: 6 }), (items) => {
      const inputs = items.map(({ question, impact, options, choice }) => ({
        question,
        impact,
        options,
        recommend: options[choice % options.length]!.name,
      }));
      expect(propose(inputs).ok).toBe(true);
      const before = rows().slice(-items.length);
      const ids = before.flatMap((r, i) => (items[i]!.selected ? ['Q' + r.n] : []));
      if (ids.length) expect(release(...ids).ok).toBe(true);
      rows()
        .slice(-items.length)
        .forEach((r, i) => {
          expect(r).toMatchObject({ ...inputs[i], status: items[i]!.selected ? 'open' : 'proposed' });
          if (!items[i]!.selected) expect(r).toEqual(before[i]);
        });
    }),
    { numRuns: runs(40) },
  );
});
