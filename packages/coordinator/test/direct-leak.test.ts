import { updateCoordinator } from '../src/store.ts';
import { fc, runs } from './support/property.ts';
import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { type DirectOptions, dies, directWorld, NAME } from './support/direct.ts';
import { z } from 'zod';
import type { ToolDef } from '../src/index.ts';
import { expectNoLeak, neighbour, routerSees } from './support/leak.ts';

// Private words said during takeover are absent from the Router and Worker tools
// (kb/plans/coordinator/coordinator-interactions.md「对 Router 隐藏」): neither what was said nor replied,
// nor the numbers of those entries, anywhere they are given anything. Every row of that table that this
// batch changes has a part of this story:
//
// - list entries, read E:n (Router and advisor): `routerSees` reads every list and every id; the hidden
//   numbers read as no such entry.
// - read_status's latest entries (the Status in the Router's brief too, a Worker's read_status): `routerSees`.
// - a mixed turn's links and inferred: the mixed turn, and a record of it with inferred.
// - a Worker session's system records: input_failed, lost, failed of words said in the session.
// - E:n written in links (record_decision), a Task's approving entry and an entry quoted to a Worker: refused
//   for the hidden numbers.
// - read A<n> of an Artifact submitted in a hidden turn: no turnEnd.
// - read <name>, list workers: the Worker read as talking with the user directly, nothing more.
// - search, list entries around an entry, and the three reads of another Coordinator (T33): `routerSees` asks
//   the Router and an advisor of this one and of a second one in the project; one of another project is
//   refused everything.
//
// Later steps add their stories here (G2 a hand back, G3 a reactivation) with the same check. G1b's: the
// Worker's session switched after the talk, the brief of the new one having the talk for the Worker.

const USER = 'qzx-said-in-session';
const REPLY = 'qzx-replied-in-session';
const MARKERS = [USER, REPLY];
const question = {
  question: 'Which glossary?',
  impact: 'It waits.',
  options: [{ name: 'A' }, { name: 'B' }],
  recommend: 'A',
};

/** A coordinator whose Worker notes (on T1) the user talks with, beside an advisor sage the Router opened. */
async function story(stallSilentMs?: number, { owl = true, ...options }: DirectOptions & { owl?: boolean } = {}) {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const t = await directWorld({
    task: true,
    deviceFiles: device,
    files,
    ...(stallSilentMs ? { stallSilentMs } : {}),
    ...options,
  });
  expect(t.w.call(t.id, 'open_worker', { name: 'sage', role: 'advisor', message: 'Stand by.' }).ok).toBe(true);
  await t.answer();
  const sage = t.w.coordinators.worker(t.id, 'sage')!.sessions[0]!.sessionId;
  await t.w.started(t.id, { sessionId: sage });
  t.w.device.emitAll(sage, claude.turn({ inputs: [t.w.inputs(t.id, sage)[0]!.inputId], reply: 'Standing by.' }));
  await t.w.settle();
  await t.answer();
  // Its advisor sees no more than its Router does: the property goes without, for its time.
  const other = await neighbour(t, owl ? 'owl' : undefined);
  /** The entries hidden from the Router: each one's seq, as the story makes them. */
  const hidden: number[] = [];
  const lastTurn = () => t.turnEnds().at(-1)!.seq;
  return { ...t, other, device, files, hidden, lastTurn };
}

describe('the words said in a Worker’s session', () => {
  it('keeps rejected private proposals out of all reads and replies', async () => {
    const t = await story();
    const seq = t.sayIn(USER);
    await t.w.settle();
    const reply = (to: string) => t.w.coordinators.say(t.id, 'reply', { refs: [{ to }] });
    expect(() => reply('E:' + seq)).toThrow(/不存在/);
    expect(() => reply('E:99999')).toThrow(/不存在/);
    expect(
      t.w.call(t.id, 'propose_questions', { questions: [{ ...question, question: USER }] }, t.session()),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('directly') });
    await t.reply(REPLY);
    expect(t.w.coordinators.questions(t.id)).toEqual([]);
    expectNoLeak(routerSees(t.w, t.id, t.router, ['sage']), { markers: MARKERS, seqs: [seq, t.lastTurn()] });
  });

  it('excludes private words from recap materials and start suggestions', async () => {
    const t = await story();
    const seq = t.sayIn(USER);
    await t.w.settle();
    t.w.say(t.id, '/recap');
    await t.w.settle();
    await t.w.started(t.id);
    for (const args of [{}, { since_message: 'missing' }, { since_entry: 'E:' + seq }]) {
      const result = t.w.call(t.id, 'get_recap_materials', args);
      expect(result.ok).toBe(!Object.keys(args).length);
      expect(JSON.stringify(result)).not.toContain(USER);
    }
  });
  it('attaches only pictures addressed to the Router, never private or @worker pictures', async () => {
    const t = await story();
    const picture = (name: string) => ({ ...t.files.keep(t.id, name, 'bytes'), width: 10, height: 20 });
    t.sayIn('private', { attachments: [picture('private.png')] });
    t.w.coordinators.say(t.id, '@' + NAME + ' look', { attachments: [picture('worker.png')] });
    t.w.coordinators.say(t.id, 'look', { attachments: [picture('router.png')] });
    await t.w.settle();
    const sent = t.router.unplayed().at(-1)!;
    expect(sent.text).not.toContain('private.png');
    expect(sent.text).toContain('worker.png');
    expect(sent).toMatchObject({ images: [{ path: expect.stringContaining('router.png') }] });
    expect(t.w.runner.of('send', t.session()).at(-1)!.payload).not.toHaveProperty('images');
  });

  it('keeps delivered paths, file names and private transfer failures out of Router and advisor reads', async () => {
    const t = await story();
    const markers = ['qzx-secret-file.md', 'qzx-missing.md'];
    const delivered = t.sayIn(USER, { attachments: [t.files.keep(t.id, markers[0]!, 'private')] });
    await t.w.settle();
    expect(t.lastInput().text).toContain('/att/' + t.id + '/cfl_1/' + markers[0]);
    t.device.fail('deliver', 'invalid_request');
    const failed = t.sayIn(USER, { attachments: [t.files.keep(t.id, markers[1]!, 'missing')] });
    const next = t.sayIn('Keep going.');
    await t.w.settle();
    expect(t.entry(failed).held).toBe('dropped');
    expect(t.sent(next)).toBeTruthy();
    const event = t.records('attachment_delivery_failed').at(-1)!;
    expect(event.content).toMatchObject({ worker: NAME, via: 'session' });
    expectNoLeak(routerSees(t.w, t.id, t.router, ['sage']), {
      markers: [USER, ...markers],
      seqs: [delivered, failed, next, event.seq],
    });
  });

  it.each(['escaped', 'truncated'])(
    'keeps %s private file paths out of stall records after hand-back',
    async (format) => {
      const silent = 180_000;
      const t = await story(silent);
      const name = 'qzx private screenshot December 11.png';
      const file = t.files.keep(t.id, name, 'private');
      const seq = t.sayIn(USER, { attachments: [file] });
      await t.w.settle();
      const path = '/att/' + t.id + '/' + file.fileId + '/' + name;
      const command =
        format === 'escaped' ? 'file ' + path.replaceAll(' ', '\\ ') : 'file ' + 'x'.repeat(155) + ' ' + path;
      t.w.device.emitAll(t.session(), [...claude.taken(t.sent(seq)), claude.toolCall('inspect', 'Bash', { command })]);
      await t.w.settle();
      t.w.coordinators.handBack(t.id, NAME, true);
      await t.w.tick(silent + 1);
      expect(t.records('worker_stalled')).toMatchObject([{ content: { activity: null } }]);
      expectNoLeak(routerSees(t.w, t.id, t.router, ['sage']), { markers: [file.fileId, 'qzx'], seqs: [seq] });
    },
  );

  it('reach neither the Router nor the advisor, by any read, record or brief', async () => {
    const t = await story();
    const { w, id } = t;
    expect(w.call(id, 'ask_user', { questions: [question], for_worker: NAME }).ok).toBe(true);

    // Two rounds; in the first the Worker submits an Artifact.
    const first = t.sayIn(`${USER} 1: keep it short`);
    w.device.emitAll(t.session(), claude.taken(t.sent(first)));
    await w.settle();
    t.device.write('/work/app/notes.md', '# Notes');
    const submitted = await w.coordinators.callToolAsync(
      { coordinatorId: id, sessionId: t.session() },
      'submit_artifact',
      {
        kind: 'other',
        path: 'notes.md',
        title: 'Notes',
      },
    );
    expect(submitted.ok).toBe(true);
    w.device.emitAll(t.session(), [
      claude.text(`${REPLY} 1, see A1`),
      claude.result({ inputs: [t.sent(first)], reply: `${REPLY} 1, see A1` }),
    ]);
    await w.settle();
    t.hidden.push(first, t.lastTurn());
    const second = t.sayIn(`${USER} 2`);
    await t.reply(`${REPLY} 2`);
    t.hidden.push(second, t.lastTurn());
    // The Router's next attempt goes to a new session, with a brief of the Thread.
    expect(w.coordinators.switchRouterSession(id, 'alice')).toEqual({ switched: 'next' });

    // A mixed turn: the Router's message and the user's words in it; then a record of it that infers them.
    t.release();
    expect(w.call(id, 'message_worker', { name: NAME, message: 'Translate the README.' }).ok).toBe(true);
    const call = t
      .thread()
      .filter((e) => e.kind === 'router.call')
      .at(-1)!;
    w.device.emitAll(t.session(), claude.taken(t.sent(call.seq)));
    await w.settle();
    const mixed = t.sayIn(`${USER} 3`);
    w.device.emitAll(t.session(), [
      ...claude.taken(t.sent(mixed)),
      claude.text('Translated.'),
      claude.result({ inputs: [t.sent(call.seq), t.sent(mixed)], reply: 'Translated.' }),
    ]);
    await w.settle();
    t.hidden.push(mixed);
    expect(t.turnEnds().at(-1)).toMatchObject({ expects: 'reply', links: [NAME, 'E:' + call.seq] });
    const turn = w.coordinators.worker(id, NAME)!.sessions.length && t.turnEnds().at(-1)!.turn!;
    await w.inject(t.session(), 'turn_ended', {
      at: 't',
      turn: turn + 1,
      inputs: [t.sent(call.seq), t.sent(mixed)],
      inferred: [t.sent(mixed), t.sent(call.seq)],
      unattributed: [],
      outcome: 'completed',
      error: null,
      reply: 'Inferred.',
      hasReply: true,
      contextUsage: null,
      backgroundTasks: 0,
      git: null,
      compact: false,
    });
    expect(t.turnEnds().at(-1)).toMatchObject({
      links: [NAME, 'E:' + call.seq],
      content: { inferred: ['E:' + call.seq] },
    });

    // Words said in the session that did not arrive; the session lost with only them unconfirmed; its
    // process gone with them handed.
    const failed = t.sayIn(`${USER} 4`);
    await w.inject(t.session(), 'input_failed', { at: 't', input: t.sent(failed), error: { code: 'gone' } });
    const lost = t.sayIn(`${USER} 5`);
    const lastEnd = { stopRequested: false, failed: [], queued: [], inHistory: [], wasWorking: true };
    const records = t.thread().length;
    await w.inject(t.session(), 'ended', { at: 't', reason: 'lost', lastEnd: { ...lastEnd, handed: [t.sent(lost)] } });
    expect(t.thread()).toHaveLength(records);
    const exited = t.sayIn(`${USER} 6`);
    await w.inject(t.session(), 'ended', {
      at: 't',
      reason: 'failed',
      error: { message: 'exit 1' },
      lastEnd: { ...lastEnd, handed: [t.sent(exited)] },
    });
    expect(t.records('ended').at(-1)).toMatchObject({ expects: 'act', links: [NAME] });
    t.hidden.push(failed, lost, exited);
    await t.answer();
    expect(w.attempts(id).filter((a) => a.via === 'replace')).toHaveLength(1);

    expectNoLeak(routerSees(w, id, t.router, ['sage']), { markers: MARKERS, seqs: t.hidden });
    const sage = { coordinatorId: id, sessionId: w.coordinators.worker(id, 'sage')!.sessions[0]!.sessionId };
    for (const seq of t.hidden) {
      expect(w.call(id, 'read', { id: 'E:' + seq })).toMatchObject({ ok: false });
      expect(w.coordinators.callTool(sage, 'read', { id: 'E:' + seq })).toMatchObject({ ok: false });
      expect(w.call(id, 'record_decision', { chose: 'A', why: 'Said so.', links: ['E:' + seq] })).toMatchObject({
        ok: false,
      });
      expect(w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:' + seq })).toMatchObject({
        ok: false,
      });
      const quote = (ref: string) => {
        const result = w.call(id, 'message_worker', { name: 'sage', message: '', quote: [ref] });
        return result.ok ? result : result.reason.replaceAll(ref, '<asked>');
      };
      expect(quote('E:' + seq)).toEqual(quote('E:99999'));
    }
    // The same calls with an entry that is there go through.
    expect(w.call(id, 'record_decision', { chose: 'A', why: 'Said so.', links: ['E:1'] }).ok).toBe(true);
    expect(w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' }).ok).toBe(true);
  });

  it('wakes the Router once per idle direct conversation and keeps the words private', async () => {
    const t = await story();
    const event = 'conversation_idle';
    const threshold = 30 * 60_000;
    for (const round of [1, 2]) {
      t.hidden.push(t.sayIn(USER + round));
      await t.w.settle();
      await t.w.tick(threshold + 1);
      expect(t.records(event)).toHaveLength(round - 1);
      await t.reply(REPLY + round);
      t.hidden.push(t.lastTurn());
      const attempts = t.attempts();
      await t.w.tick(threshold - 1);
      expect(t.records(event)).toHaveLength(round - 1);
      await t.w.tick(2);
      expect(t.records(event)).toHaveLength(round);
      expect(t.records(event).at(-1)).toMatchObject({
        expects: 'act',
        links: [NAME, 'T1'],
        content: { worker: NAME, tasks: ['T1'] },
      });
      expect(t.attempts()).toBe(attempts + 1);
      expect(t.w.batches(t.id).at(-1)!.text).toContain('30 minutes');
      await t.answer();
      await t.w.tick(threshold);
      expect(t.records(event)).toHaveLength(round);
    }
    expectNoLeak(routerSees(t.w, t.id, t.router, ['sage']), { markers: MARKERS, seqs: t.hidden });
    t.w.coordinators.handBack(t.id, NAME, true);
    await t.reply('Ready.');
    await t.w.tick(threshold + 1);
    t.w.say(t.id, '@notes Check again');
    await t.reply('Checked.');
    await t.w.tick(threshold + 1);
    expect(t.records(event)).toHaveLength(2);
  });

  it('shows an advisor the public group note even when a private conversation intervenes', async () => {
    const t = await story();
    expect(t.w.call(t.id, 'ask_user', { questions: [question] }).ok).toBe(true);
    const group = t.w.coordinators.question(t.id, 1)!.askedEntry;
    const seq = t.sayIn(USER);
    await t.reply(REPLY);
    t.w.coordinators.answerGroup(t.id, group, [], 'alice', 'Use the project glossary.');
    const seen = routerSees(t.w, t.id, t.router, ['sage']);
    const record = seen.find((r) => r.where === 'sage read {"id":"Q1"}');
    expect(record?.text).toContain('groupNote: Use the project glossary.');
    expectNoLeak(seen, { markers: MARKERS, seqs: [seq, t.lastTurn()] });
  });

  it('keeps a same-number Issue mention visible without exposing a private entry', async () => {
    const t = await story();
    const seq = t.sayIn(USER);
    await t.reply(REPLY);
    const text = 'See #' + seq;
    t.w.say(t.id, text);
    await t.answer();
    const seen = routerSees(t.w, t.id, t.router, ['sage']);
    expect(seen.some((r) => r.text.includes(text))).toBe(true);
    expectNoLeak(seen, { markers: MARKERS, seqs: [seq, t.lastTurn()] });
    expect(t.w.call(t.id, 'read', { id: '#1' }).ok).toBe(false);
    expect(t.w.call(t.id, 'list', { what: 'entries', before: '#2' }).ok).toBe(false);
    expect(t.w.call(t.id, 'record_decision', { chose: 'x', why: 'y', links: ['#1'] }).ok).toBe(false);
    expect(t.w.call(t.id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: '#1' }).ok).toBe(false);
  });

  it('refuses hidden and missing entries in Flag links and keeps valid links for the advisor', async () => {
    const t = await story();
    const { w, id } = t;
    const open = (links: string[]) =>
      w.call(id, 'open_flag', { title: 'Review', impact: 'Follow up', blocking: true, links: ['T1', ...links] });
    expect(w.call(id, 'ask_user', { questions: [question], for_worker: NAME }).ok).toBe(true);
    const publicReply = t.turnEnds().findLast((e) => e.from === NAME)!.seq;
    const ref = 'E:' + t.sayIn(USER);
    await t.reply(REPLY);
    expect(w.coordinators.questions(id)[0]?.links).toContain('E:' + publicReply);
    expect(w.coordinators.questionReferences(id).get(1)).toMatchObject({
      sources: ['E:' + publicReply],
      materials: [],
    });
    expect(w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: ref }).ok).toBe(false);
    expect(open(['E:1', ref]).ok).toBe(false);
    expect(open(['E:999999']).ok).toBe(false);
    const links = ['E:1', NAME];
    expect(open(links).ok).toBe(true);
    const sessionId = w.coordinators.worker(id, 'sage')!.sessions[0]!.sessionId;
    const read = w.coordinators.callTool({ coordinatorId: id, sessionId }, 'read', { id: 'F1' });
    expect(read.ok && read.text).toContain('E:1');
    expect(w.coordinators.flags(id)[0]?.links).toEqual(['T1', ...links]);
  });

  it('keeps private delivery failures on the host and exposes other delivery failures to the tools', async () => {
    const t = await story();
    const { w, id } = t;
    const direct = t.sayIn(USER);
    const addressed = w.coordinators.say(id, 'Status?', { to: NAME });
    const sessionId = w.coordinators.worker(id, 'sage')!.sessions[0]!.sessionId;
    const records: { seq: number; visible: boolean }[] = [];
    for (const event of ['input_failed', 'input_unknown']) {
      for (const seq of [direct, addressed]) {
        await w.inject(t.session(), event, {
          at: 't',
          input: t.sent(seq),
          error: { message: seq === direct ? REPLY : 'Public error' },
        });
        const record = t.records(event).at(-1)!;
        expect(record.content.error).toEqual({ message: seq === direct ? REPLY : 'Public error' });
        records.push({ seq: record.seq, visible: seq === addressed });
        if (seq === direct) t.hidden.push(record.seq);
      }
    }
    expectNoLeak(routerSees(w, id, t.router, ['sage']), { markers: MARKERS, seqs: [direct, ...t.hidden] });
    for (const { seq, visible } of records) {
      const args = { id: 'E:' + seq };
      expect([
        w.call(id, 'read', args).ok,
        w.coordinators.callTool({ coordinatorId: id, sessionId }, 'read', args).ok,
      ]).toEqual([visible, visible]);
    }
  });

  it('nor after the Worker’s session is switched, the new one’s brief having them for the Worker (G1b)', async () => {
    const t = await story();
    const { w, id } = t;
    for (const round of [1, 2]) {
      t.hidden.push(t.sayIn(`${USER} ${round}`));
      await t.reply(`${REPLY} ${round}`);
      t.hidden.push(t.lastTurn());
    }
    // The device loses the session: the user's next words go to a new one, after a brief of the talk.
    const old = dies(t).sessionId;
    t.hidden.push(t.sayIn(`${USER} 3`));
    expect(t.session()).not.toBe(old);
    await w.started(id, { sessionId: t.session() });
    const [brief] = w.inputs(id, t.session());
    // Its messages and its last reply (the brief has no older replies).
    for (const said of [`${USER} 1`, `${USER} 2`, `${REPLY} 2`, `${USER} 3`]) expect(brief!.text).toContain(said);
    await t.reply(`${REPLY} 3`);
    t.hidden.push(t.lastTurn());
    expect(t.turnEnds().at(-1)).toMatchObject({ expects: null });
    expect(t.records('session_switched')).toMatchObject([{ to: 'router', links: [NAME], content: { reason: 'dead' } }]);
    // The Router is woken after the switch: its batch has the switch, its read tools the Thread as it is now.
    w.say(id, 'How is it going?');
    await t.answer();
    expect(t.w.batches(id).at(-1)!.text).toContain('moved from session 1 to session 2');
    expectNoLeak(routerSees(w, id, t.router, ['sage']), { markers: MARKERS, seqs: t.hidden });
  });

  it('keeps the private turns hidden across archive and reactivation (G3)', async () => {
    const t = await story();
    expect(t.w.call(t.id, 'message_worker', { name: 'sage', task: 'T1', message: 'Help.' }).ok).toBe(true);
    t.hidden.push(t.sayIn(USER));
    await t.reply(REPLY);
    t.hidden.push(t.lastTurn());
    t.release();
    expect(t.w.call(t.id, 'archive_worker', { name: NAME }).ok).toBe(true);
    await t.w.settle();
    t.w.device.emit(t.session(), claude.ended('stopped'));
    await t.w.settle();
    t.speak('Back', { reactivate: true });
    t.hidden.push(t.sayIn(USER));
    await t.w.settle();
    await t.w.started(t.id, { sessionId: t.session() });
    expect(t.lastInput().inputId).toBe(t.sent(t.hidden.at(-1)!));
    await t.reply(REPLY);
    t.hidden.push(t.lastTurn());
    expect(t.turnEnds().at(-1)).toMatchObject({ expects: null, links: [NAME, 'E:' + t.hidden.at(-2)] });
    t.w.say(t.id, 'Update?');
    await t.answer();
    expectNoLeak(routerSees(t.w, t.id, t.router, ['sage']), { markers: MARKERS, seqs: t.hidden });
  });

  it('after hand back the Router gets the record and summary but none of the two private rounds (G2)', async () => {
    const t = await story();
    const { w, id } = t;
    for (const round of [1, 2]) {
      t.hidden.push(t.sayIn(`${USER} ${round}`));
      await t.reply(`${REPLY} ${round}`);
      t.hidden.push(t.lastTurn());
    }
    const attempts = t.attempts();
    expect(w.coordinators.switchRouterSession(id, 'alice')).toEqual({ switched: 'next' });
    const handback = w.coordinators.handBack(id, NAME, true);
    await w.settle();
    expect(t.attempts()).toBe(attempts);
    const summary = 'The agreed changes are ready to review.';
    await t.reply(summary);
    expect(t.attempts()).toBe(attempts + 1);
    expect(w.batches(id).at(-1)!.text).toContain('The user handed notes back to the Router.');
    expect(w.batches(id).at(-1)!.text).toContain(summary);
    expect(w.batches(id).at(-1)!.text).not.toContain(t.lastInput().text);
    expect(w.call(id, 'read', { id: 'E:' + handback }).ok).toBe(true);
    expect(w.call(id, 'read', { id: 'E:' + t.lastTurn() }).ok).toBe(true);
    expectNoLeak(routerSees(w, id, t.router, ['sage']), { markers: MARKERS, seqs: t.hidden });
  });
});

describe('the reads that find things (T33)', () => {
  /** A tool of the host's that a Worker writes its words with, as the Server's comment_issue. */
  const comment: ToolDef<{ issue: number; text: string }> = {
    name: 'comment_issue',
    description: 'Comment.',
    args: z.object({ issue: z.number(), text: z.string() }),
    scope: 'local',
    sideEffect: true,
    handler: () => ({ text: 'Commented.', links: ['#1'] }),
  };

  it('find what a Worker did while taken over, which its records tell anyway, and nothing said in that turn', async () => {
    const t = await story(undefined, { hostTools: [{ tool: comment as ToolDef, for: 'workers' }] });
    const { w, id } = t;
    w.client.prepare('UPDATE crd_workers SET can_write_tasks = 1 WHERE coordinator_id = ? AND name = ?').run(id, NAME);
    const seq = t.sayIn(`${USER} file what is left`);
    w.device.emitAll(t.session(), claude.taken(t.sent(seq)));
    await w.settle();
    t.device.write('/work/app/left.md', '# Left');
    const worker = { coordinatorId: id, sessionId: t.session() };
    const does = (tool: string, args: unknown) => w.coordinators.callToolAsync(worker, tool, args);
    expect((await does('create_task', { title: 'pzx-task', content: 'Translate the rest.' })).ok).toBe(true);
    expect((await does('submit_artifact', { kind: 'other', path: 'left.md', title: 'pzx-artifact' })).ok).toBe(true);
    expect((await does('comment_issue', { issue: 1, text: 'pzx-comment' })).ok).toBe(true);
    w.device.emitAll(t.session(), [
      claude.text(REPLY),
      claude.result({ inputs: [t.sent(seq)], reply: `${REPLY} filed` }),
    ]);
    await w.settle();
    t.hidden.push(seq, t.lastTurn());
    expect(t.turnEnds().at(-1)).toMatchObject({ expects: null });
    // The same calls, each with only its own words, are in the reads of all four readers.
    const seen = routerSees(w, id, t.router, ['sage']);
    expectNoLeak(seen, { markers: MARKERS, seqs: t.hidden });
    const callers = [
      [{ coordinatorId: id, sessionId: w.current(id) }, {}],
      [{ coordinatorId: id, sessionId: w.coordinators.worker(id, 'sage')!.sessions[0]!.sessionId }, {}],
      [{ coordinatorId: t.other, sessionId: w.current(t.other) }, { coordinator: id }],
      [
        { coordinatorId: t.other, sessionId: w.coordinators.worker(t.other, 'owl')!.sessions[0]!.sessionId },
        { coordinator: id },
      ],
    ] as const;
    for (const [caller, where] of callers) {
      const found = w.coordinators.callTool(caller, 'search', { query: 'pzx', ...where });
      if (!found.ok) throw new Error(found.reason);
      for (const words of ['pzx-task', 'pzx-artifact', 'pzx-comment']) expect(found.text).toContain(words);
      expect(found.text).toContain('Found 3 entries');
      const call = t.thread().find((e) => e.kind === 'worker.call' && e.content.tool === 'create_task')!;
      const read = w.coordinators.callTool(caller, 'read', { id: 'E:' + call.seq, ...where });
      expect(read).toMatchObject({ ok: true, text: expect.stringContaining('pzx-task') });
    }
  });

  it('answer for a hidden entry as for one that is not there, here and from another Coordinator', async () => {
    const t = await story();
    const { w, id } = t;
    t.hidden.push(t.sayIn(USER));
    await t.reply(REPLY);
    t.hidden.push(t.lastTurn());
    const cancelled = w.coordinators.say(id, USER);
    w.coordinators.cancelMessage(id, cancelled);
    const advisor = (of: string, name: string) => ({
      coordinatorId: of,
      sessionId: w.coordinators.worker(of, name)!.sessions[0]!.sessionId,
    });
    const router = (of: string) => ({ coordinatorId: of, sessionId: w.current(of) });
    const readers = [
      [router(id), {}],
      [advisor(id, 'sage'), {}],
      [router(t.other), { coordinator: id }],
      [advisor(t.other, 'owl'), { coordinator: id }],
    ] as const;
    for (const [caller, where] of readers)
      for (const seq of [...t.hidden, cancelled])
        for (const ask of [
          (ref: string) => ['read', { id: ref, ...where }] as const,
          (ref: string) => ['list', { what: 'entries', around: ref, ...where }] as const,
        ]) {
          const answer = (ref: string) => {
            const [tool, args] = ask(ref);
            const result = w.coordinators.callTool(caller, tool, args);
            return result.ok ? result : { ...result, reason: result.reason.replaceAll(ref, '<asked>') };
          };
          expect(answer('E:' + seq)).toEqual(answer('E:99999'));
          expect(answer('E:' + seq).ok).toBe(false);
          expect(answer('E:1').ok).toBe(true);
        }
  });

  it('refuse a Coordinator of another project as one that is not there', async () => {
    const t = await story();
    const { w, id } = t;
    const stranger = w.create({ hostTag: 'another project' });
    w.say(stranger, 'Our plan is out.');
    await w.settle();
    await t.answer();
    const caller = { coordinatorId: stranger, sessionId: w.current(stranger) };
    const ask = (tool: string, args: Record<string, unknown>) => {
      const result = w.coordinators.callTool(caller, tool, args);
      return result.ok ? result : { ...result, reason: result.reason.replaceAll(String(args.coordinator), '<asked>') };
    };
    for (const [tool, args] of [
      ['search', { query: 'e' }],
      ['list', { what: 'entries' }],
      ['list', { what: 'entries', around: 'E:1' }],
      ['read', { id: 'E:1' }],
      ['read', { id: 'T1' }],
    ] as const) {
      expect(ask(tool, { ...args, coordinator: id }).ok).toBe(false);
      expect(ask(tool, { ...args, coordinator: id })).toEqual(ask(tool, { ...args, coordinator: 'crd_none' }));
    }
    const all = ask('search', { query: 'README', project: true });
    expect(all).toMatchObject({ ok: true, text: expect.not.stringContaining(id) });
    expect(w.call(t.other, 'search', { query: 'README', project: true })).toMatchObject({
      ok: true,
      text: expect.stringContaining(id),
    });
    expect(w.call(id, 'search', { query: 'plan is out', project: true })).toMatchObject({
      ok: true,
      text: expect.not.stringContaining(stranger),
    });
  });

  it('do not show an advisor the reminders, wherever they are read', async () => {
    const t = await story();
    const { w, id } = t;
    expect(w.call(id, 'set_reminder', { after_minutes: 5, text: 'rzx-later' }).ok).toBe(true);
    expect(w.call(id, 'set_reminder', { after_minutes: 9, text: 'rzx-never' }).ok).toBe(true);
    expect(w.call(id, 'cancel_reminder', { id: 'R2' }).ok).toBe(true);
    await w.tick(6 * 60_000);
    await t.answer();
    expect(t.records('reminder_due')).toHaveLength(1);
    const seen = routerSees(w, id, t.router, ['sage']);
    const by = (who: string) => seen.filter(({ where }) => where.startsWith(who));
    for (const who of ['Router search', 'Router of ' + t.other])
      expect(by(who).some(({ text }) => text.includes('rzx-later'))).toBe(true);
    for (const who of ['sage', 'owl of']) {
      expect(by(who).length).toBeGreaterThan(20);
      expect(by(who).filter(({ text }) => /rzx|set_reminder|cancel_reminder/.test(text))).toEqual([]);
    }
  });
});

it('words cancelled, private during takeover or to the Router, reach no Router or advisor read', async () => {
  const t = await story();
  const { w, id } = t;
  t.device.hold('deliver');
  t.take();
  const held = t.speak(USER, { attachments: [t.files.keep(id, 'qzx-secret-file.md', 'private')] });
  const behind = t.speak(USER);
  w.coordinators.cancelMessage(id, held);
  w.coordinators.cancelMessage(id, behind);
  t.release();
  const toRouter = w.coordinators.say(id, USER, { attachments: [t.files.keep(id, 'qzx-secret-too.md', 'x')] });
  w.coordinators.cancelMessage(id, toRouter);
  t.device.release('deliver');
  w.say(id, 'Go on.');
  await w.settle();
  await t.answer();
  for (const seq of [held, behind, toRouter]) {
    expect(w.call(id, 'read', { id: 'E:' + seq }).ok).toBe(false);
    // Approved by words that were never given to anyone: refused like a number there is nothing at.
    const approval = (entry: string) =>
      w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: entry });
    const refused = approval('E:' + seq);
    expect(refused.ok).toBe(false);
    expect(refused).toEqual(approval('E:9999'));
  }
  expect(w.inputs(id, t.session()).some((input) => input.text.includes('qzx'))).toBe(false);
  expectNoLeak(routerSees(w, id, t.router, ['sage']), { markers: ['qzx'], seqs: [] });
});

// A story a test: ten in one came near its five seconds on a slow machine.
const transitions = [true, false].flatMap((first) => Array.from({ length: 10 }, (_, nth) => ({ first, nth })));
it.each(transitions)(
  'private speech never reaches Router reads across arbitrary transitions, taken over first: $first, $nth',
  async ({ first, nth }) => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('take', 'say', 'release', 'reply', 'peer', 'notify'), { minLength: 6, maxLength: 22 }),
        async (then) => {
          const actions = first ? ['take', ...then] : then;
          const t = await story(undefined, { owl: false });
          updateCoordinator(t.w.db, t.id, { features: { notify_router: true } });
          const sage = t.w.coordinators.worker(t.id, 'sage')!.sessions[0]!.sessionId;
          let mixed = false;
          let taken = false;
          const hidden: number[] = [];
          const pending: string[] = [];
          for (const action of actions) {
            if (action === 'notify') {
              expect(t.w.call(t.id, 'notify_router', { message: 'public' }, t.session()).ok).toBe(true);
              await t.w.settle();
              await t.answer();
            }
            if (action === 'peer') {
              const before = t.thread().length;
              const result = t.w.call(t.id, 'message_worker', { name: NAME, message: 'public' }, sage);
              expect(result.ok).toBe(!taken);
              if (taken) expect(t.thread()).toHaveLength(before);
              else {
                pending.push(t.thread().at(-1)!.inputId!);
                mixed = true;
              }
            }
            if (action === 'take' && !taken) {
              t.take();
              taken = true;
            }
            if (action === 'release' && taken) {
              t.release();
              taken = false;
            }
            if (action === 'say') {
              const seq = t.speak(taken ? USER : 'public');
              if (taken) hidden.push(seq);
              pending.push(t.sent(seq));
            }
            if (action === 'reply' && pending.length) {
              await t.reply(taken && !mixed ? REPLY : 'ok', { inputs: pending.splice(0) });
              if (taken && !mixed) hidden.push(t.turnEnds().at(-1)!.seq);
              mixed = false;
              await t.answer();
            }
          }
          expectNoLeak(routerSees(t.w, t.id, t.router, []), { markers: MARKERS, seqs: hidden });
        },
      ),
      // A path of one number starts at that story of the seed's.
      { numRuns: runs(1), path: String(nth) },
    );
  },
);
