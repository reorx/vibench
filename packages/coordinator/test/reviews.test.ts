import { describe, expect, it } from '@vibench/test-kit';
import { userWords } from '../src/composer/batch.ts';
import { NAME } from './support/direct.ts';
import { reviewWorld } from './support/reviews.ts';

// Files the user is asked to review (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md):
// the request, what the user does with each file, cancelling it, withdrawing, new versions. What waits for
// the user elsewhere (clocks, notices, Workers) is in reviews-waiting.test.ts; the reminder in
// reviews-reminder.test.ts.

const refusal = (code: string) => expect.objectContaining({ refusal: code });

describe('reading results', () => {
  it.each(['none', 'todo', 'doing', 'submitted', 'done', 'dropped'])(
    'only wakes for the last file of open work (%s)',
    async (status) => {
      const t = await reviewWorld({ task: status !== 'none' });
      const a = await t.submit('a.md', { kind: 'result' });
      const b = await t.submit('b.md', { kind: 'result' });
      const other = await t.submit('plan.md', { kind: 'plan' });
      t.asked([other]);
      t.asked([a, b]);
      if (status !== 'none') t.w.client.prepare('UPDATE crd_tasks SET status = ?').run(status);
      const before = t.attempts();
      const first = t.markRead(a);
      await t.w.settle();
      expect(t.entry(first).expects).toBe('info');
      expect(t.attempts()).toBe(before);
      t.w.coordinators.cancelMessage(t.id, first);
      expect(t.waiting()).toEqual([[other], [a, b]]);
      t.markRead(a);
      const last = t.markRead(b);
      const wake = ['todo', 'doing', 'submitted'].includes(status);
      expect(t.entry(last).expects).toBe(wake ? 'reply' : 'info');
      await t.w.settle();
      expect(t.attempts()).toBe(before + Number(wake));
      expect(t.waiting()).toEqual([[other]]);
      if (!wake) t.say({}, 'Next');
      await t.w.settle();
      expect(t.router.unplayed()[0]!.text).toContain('[System: the user read A1-1 and had no comments]');
    },
  );

  it('delivers a result and a plan together in the one batch started by Send', async () => {
    const t = await reviewWorld({ task: true });
    const result = await t.submit('timings.md', { kind: 'result' });
    const plan = await t.submit('plan.md', { kind: 'plan' });
    t.asked([result, plan]);
    const before = t.attempts();
    t.markRead(result);
    await t.w.settle();
    expect(t.attempts()).toBe(before);
    expect(t.waiting()).toEqual([[plan]]);
    t.lgtm(plan);
    await t.w.settle();
    expect(t.attempts()).toBe(before + 1);
    const message = t.router.unplayed()[0]!.text;
    expect(message).toContain(`[System: the user read ${result} and had no comments]`);
    expect(message).toContain(`[System: LGTM on ${plan}]`);
    expect(t.waiting()).toEqual([]);
  });

  it('uses the named kind and refuses stale, unrequested and mixed reads', async () => {
    const t = await reviewWorld();
    const a = await t.submit('a.md', { kind: 'result' });
    const b = await t.submit('b.md', { kind: 'plan' });
    const c = await t.submit('c.md');
    const closed = refusal('review_not_open');
    const invalid = expect.objectContaining({ code: 'invalid_message' });
    expect(() => t.markRead(a)).toThrow(closed);
    t.asked([a, b, c]);
    const one = { artifact: a, verdict: 'read' } as const;
    for (const act of [
      () => t.markRead(b),
      () => t.markRead(c),
      () => t.lgtm(a),
      () => t.shelve(a),
      () => t.say({ review: [one] }, 'yes'),
      () => t.say({ review: [one], refs: [{ to: b, text: 'x' }] }),
      () => t.say({ review: [one], attachments: [t.files.keep(t.id, 'x.md', 'bytes')] }),
      () => t.say({ review: [one, { artifact: b, verdict: 'lgtm' }] }),
    ])
      expect(act).toThrow(invalid);
    const latest = await t.submit('a.md', { kind: 'plan' });
    expect(() => t.markRead(a)).toThrow(closed);
    expect(() => t.markRead(latest)).toThrow(invalid);
    t.lgtm(latest);
    const result = await t.submit('b.md', { kind: 'result' });
    t.markRead(result);
    expect(() => t.markRead(result)).toThrow(closed);
    t.asked([result]);
    expect(t.state(2)?.state).toBe('waiting');
    t.withdraw([result]);
    expect(() => t.markRead(result)).toThrow(closed);
  });

  it('accepts the version as evidence of the Task', async () => {
    const t = await reviewWorld({ task: true });
    const a = await t.submit('a.md', { kind: 'result' });
    t.asked([a]);
    const seq = t.markRead(a);
    await t.answer();
    expect(t.w.call(t.id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:' + seq }).ok).toBe(true);
    expect(t.w.coordinators.tasksWithNotes(t.id)[0]!.evidence).toEqual([a]);
  });
});

describe('the request', () => {
  it('puts each file before the user with the note and one notice, and says the reply waits for them', async () => {
    const { w, id, submit, asked, state, waiting, notices, entry } = await reviewWorld();
    const plan = await submit('plan.md', { title: 'Plan', for_user: '顺序对不对' });
    const page = await submit('page.html', { title: 'Page' });
    const seq = asked([page, plan], '同意后开始写接口。');
    expect(entry(seq).links).toEqual([page, plan]);
    expect(waiting()).toEqual([['A2-1', 'A1-1']]);
    expect(w.coordinators.reviewRequests(id)).toEqual([
      {
        entry: seq,
        at: entry(seq).at,
        note: '同意后开始写接口。',
        artifacts: [
          { n: 2, id: 'A2-1', title: 'Page', forUser: null, worker: NAME, kind: null },
          { n: 1, id: 'A1-1', title: 'Plan', forUser: '顺序对不对', worker: NAME, kind: null },
        ],
      },
    ]);
    expect(state(1)).toEqual({
      deputy: null,
      started: null,
      n: 1,
      state: 'waiting',
      version: 1,
      request: { entry: seq, at: entry(seq).at, note: '同意后开始写接口。' },
      entry: seq,
      at: entry(seq).at,
      comments: 0,
      reason: null,
    });
    expect(notices()).toMatchObject([
      {
        event: 'review',
        ref: 'E:' + seq,
        occurrence: 1,
        payload: {
          kind: null,
          entry: seq,
          note: '同意后开始写接口。',
          artifacts: [
            { id: 'A2-1', title: 'Page', forUser: null },
            { id: 'A1-1', title: 'Plan', forUser: '顺序对不对' },
          ],
        },
      },
    ]);
  });

  it('refuses what cannot be opened and records nothing', async () => {
    const { w, id, submit, request, thread, waiting, notices } = await reviewWorld();
    await submit('a.md');
    for (const artifacts of [[], ['A1'], ['A1-2'], ['A2-1'], ['A1-1', 'A1-1'], Array(11).fill('A1-1')])
      expect(request(artifacts)).toMatchObject({ ok: false });
    expect(request(['A1-1'], '字'.repeat(301))).toMatchObject({ ok: false });
    w.client.prepare("update crd_artifacts set cleared_at = 'then'").run();
    expect(request(['A1-1'])).toMatchObject({ ok: false, reason: expect.stringContaining('A1-1') });
    expect(waiting()).toEqual([]);
    expect(notices()).toEqual([]);
    expect(thread().filter((e) => e.content.tool === 'request_review' && !e.rejected)).toEqual([]);
    expect(w.coordinators.reviews(id)).toEqual([]);
  });

  it('takes an older version, naming the one the user will see, and says when they shelved the file', async () => {
    const { submit, request, shelve, state } = await reviewWorld();
    await submit('a.md');
    await submit('a.md');
    const first = request(['A1-1']);
    expect(first).toMatchObject({ ok: true, text: expect.stringMatching(/A1-2/) });
    expect(state(1)).toMatchObject({ state: 'waiting', version: 1 });
    shelve('A1-2');
    const again = request(['A1-2']);
    expect(again).toMatchObject({ ok: true, text: expect.stringMatching(/shelved/) });
    expect(first).not.toMatchObject({ text: expect.stringMatching(/shelved/) });
    expect(state(1)).toMatchObject({ state: 'waiting', version: 2 });
  });

  it('asked again while it waits: only the new request has it', async () => {
    const { submit, asked, waiting, state } = await reviewWorld();
    await submit('a.md');
    await submit('b.md');
    asked(['A1-1', 'A2-1']);
    const again = asked(['A1-1']);
    expect(waiting()).toEqual([['A2-1'], ['A1-1']]);
    expect(state(1)!.request!.entry).toBe(again);
  });
});

describe('what the user does with a file', () => {
  it('LGTM, comments and shelving are one message each, for the Router, and end the waiting of that file alone', async () => {
    const { submit, asked, lgtm, comment, shelve, waiting, state, entry } = await reviewWorld();
    for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) await submit(name);
    const request = asked(['A1-1', 'A2-1', 'A3-1', 'A4-1']);
    const ok = lgtm('A1-1');
    expect(entry(ok)).toMatchObject({
      kind: 'user.message',
      to: 'router',
      expects: 'reply',
      links: ['A1-1'],
      content: { text: '', review: [{ artifact: 'A1-1', verdict: 'lgtm' }] },
    });
    expect(waiting()).toEqual([['A2-1', 'A3-1', 'A4-1']]);
    const words = comment('A2-1');
    const away = shelve('A3-1');
    const later = shelve('A4-1', 'T5 做完再提醒我');
    // Nothing said with it: the Router is not woken for it.
    expect(entry(away)).toMatchObject({ expects: 'info', links: ['A3-1'] });
    expect(entry(later)).toMatchObject({ expects: 'reply', links: ['A4-1'] });
    expect(waiting()).toEqual([]);
    const of = (n: number) => ({ ...state(n), at: undefined });
    const base = {
      deputy: null,
      started: null,
      version: 1,
      request: expect.objectContaining({ entry: request }),
      at: undefined,
      reason: null,
    };
    expect([1, 2, 3, 4].map(of)).toEqual([
      { ...base, n: 1, state: 'lgtm', entry: ok, comments: 0 },
      { ...base, n: 2, state: 'comments', entry: words, comments: 1 },
      { ...base, n: 3, state: 'shelved', entry: away, comments: 0 },
      { ...base, n: 4, state: 'shelved', entry: later, comments: 1 },
    ]);
  });

  it('gives the Router the verdicts and every word as written', async () => {
    const { w, submit, asked, say, entry, router } = await reviewWorld();
    for (const name of ['plan.md', 'page.html', 'shot.png']) await submit(name);
    asked(['A1-1', 'A2-1', 'A3-1']);
    const seq = say(
      {
        review: [
          { artifact: 'A1-1', verdict: 'lgtm' },
          { artifact: 'A3-1', verdict: 'shelved' },
        ],
        refs: [
          { to: 'A1-1', quote: '第一步  \n\n第二步', text: '  两步换一下。\n再看！' },
          { to: 'A1-1', text: '  把这两处改了就行  ' },
          { to: 'A2-1', text: '整体太挤，$&\n{{a}}' },
        ],
      },
      '',
    );
    await w.settle();
    const words = userWords(w.db, entry(seq));
    expect(router.unplayed()[0]!.text).toContain(words);
    for (const text of ['  两步换一下。\n再看！', '  把这两处改了就行  ', '整体太挤，$&\n{{a}}'])
      expect(words).toContain(text);
    await expect(words + '\n').toMatchFileSnapshot('./messages/review-verdicts.txt');
  });

  it('counts the comments on each file and keeps whole-file ones with the annotations of their version', async () => {
    const { w, id, submit, asked, say, state, entry } = await reviewWorld();
    await submit('a.md');
    await submit('b.md');
    asked(['A1-1']);
    const refs = [
      { to: 'A1-1', quote: 'q', text: 'one' },
      { to: 'A1-1', text: 'two' },
      { to: 'A2-1', text: 'three' },
    ];
    const seq = say({ refs });
    expect(state(1)).toMatchObject({ state: 'comments', comments: 2, version: 1 });
    // Nobody asked for this one: the user wrote on it all the same.
    expect(state(2)).toMatchObject({ state: 'comments', comments: 1, request: null, entry: seq });
    const { at } = entry(seq);
    expect(w.coordinators.artifactAnnotations(id, 'A1-1')).toEqual([
      { entry: seq, at, quote: 'q', item: null, file: null, spot: null, text: 'one', images: [] },
      { entry: seq, at, quote: null, item: null, file: null, spot: null, text: 'two', images: [] },
    ]);
  });

  it('a verdict and comments on one file in one message are that verdict', async () => {
    const { submit, asked, lgtm, state } = await reviewWorld();
    await submit('a.md');
    asked(['A1-1']);
    lgtm('A1-1', [{ to: 'A1-1', text: '改了就行' }]);
    expect(state(1)).toMatchObject({ state: 'lgtm', comments: 1 });
  });

  it('they change their mind: LGTM after shelving and after comments, comments after LGTM, never shelving again', async () => {
    const { submit, asked, lgtm, comment, shelve, state } = await reviewWorld();
    await submit('a.md');
    asked(['A1-1']);
    shelve('A1-1');
    lgtm('A1-1');
    expect(state(1)!.state).toBe('lgtm');
    comment('A1-1');
    expect(state(1)!.state).toBe('comments');
    await submit('a.md');
    expect(state(1)).toMatchObject({ state: 'comments', version: 1 });
    lgtm('A1-2');
    expect(state(1)).toMatchObject({ state: 'lgtm', version: 2 });
    expect(() => shelve('A1-2')).toThrow(refusal('review_not_open'));
  });

  it('a new version while it waits leaves the request, and the version read is the one named', async () => {
    const { submit, asked, lgtm, waiting, state } = await reviewWorld();
    await submit('a.md', { for_user: 'wording' });
    asked(['A1-1']);
    await submit('a.md');
    expect(waiting()).toEqual([['A1-2']]);
    expect(state(1)).toMatchObject({ state: 'waiting', version: 1 });
    lgtm('A1-1');
    expect(state(1)).toMatchObject({ state: 'lgtm', version: 1 });
  });

  it('shelved stays shelved when a new version comes', async () => {
    const { submit, asked, shelve, waiting, state } = await reviewWorld();
    await submit('a.md');
    asked(['A1-1']);
    shelve('A1-1');
    await submit('a.md');
    expect(state(1)).toMatchObject({ state: 'shelved', version: 1 });
    expect(waiting()).toEqual([]);
  });

  it('refuses a verdict nobody asked for, malformed ones and words for a Worker, writing nothing', async () => {
    const { w, id, submit, asked, withdraw, say, thread, state } = await reviewWorld();
    for (const name of ['a.md', 'b.md', 'c.md']) await submit(name);
    asked(['A1-1', 'A2-1']);
    expect(withdraw(['A2-1'])).toMatchObject({ ok: true });
    say({ refs: [{ to: 'A3-1', text: 'hm' }] });
    const count = thread().length;
    for (const artifact of ['A2-1', 'A3-1'])
      for (const verdict of ['lgtm', 'shelved'] as const)
        expect(() => say({ review: [{ artifact, verdict }] })).toThrow(refusal('review_not_open'));
    const one = { artifact: 'A1-1', verdict: 'lgtm' as const };
    for (const options of [
      { review: [{ ...one, artifact: 'A1' }] },
      { review: [{ ...one, artifact: 'A1-2' }] },
      { review: [{ ...one, artifact: 'E:1' }] },
      { review: [one, { ...one, verdict: 'shelved' as const }] },
      { review: [one], to: NAME },
      { review: [one], to: NAME, via: 'session' as const, takenOver: false },
      { review: [] },
      { refs: [{ to: 'A1-1', text: ' ' }] },
      { refs: [{ to: 'A1-1', text: '字'.repeat(8193) }] },
      { refs: [{ to: 'A1-9', text: 'x' }] },
      { refs: [{ to: 'E:1', text: 'x' }] },
      { refs: [{ to: 'A1-1' }], review: [one] },
    ])
      expect(() => say(options)).toThrow();
    expect(() => say({ review: [one] }, `@${NAME} go`)).toThrow(/Coordinator/);
    // An opening @name would read as words for that Worker. The words are for the Router.
    expect(() => say({ refs: [{ to: 'A1-1', text: `@${NAME} 改一下` }] })).toThrow(/Coordinator/);
    expect(thread()).toHaveLength(count);
    expect(state(1)!.state).toBe('waiting');
    expect(w.coordinators.reviews(id)).toHaveLength(3);
  });
});

describe('taking it back', () => {
  it('a cancelled verdict leaves the file as it was: waiting, shelved, or never written on', async () => {
    const { w, id, submit, asked, lgtm, shelve, comment, state } = await reviewWorld();
    await submit('a.md');
    await submit('b.md');
    asked(['A1-1']);
    const before = state(1);
    const cancel = (seq: number) => w.coordinators.cancelMessage(id, seq);
    cancel(lgtm('A1-1'));
    expect(state(1)).toEqual(before);
    const away = shelve('A1-1');
    const shelved = state(1);
    cancel(lgtm('A1-1'));
    expect(state(1)).toEqual(shelved);
    // Shelving alone waits for the next batch, so it can be taken back until then.
    cancel(away);
    expect(state(1)).toEqual(before);
    cancel(comment('A2-1'));
    expect(state(2)).toBeUndefined();
  });

  it('asked again before it was cancelled: still one request, the new one', async () => {
    const { w, id, submit, asked, lgtm, waiting, state } = await reviewWorld();
    await submit('a.md');
    asked(['A1-1']);
    const seq = lgtm('A1-1');
    const again = asked(['A1-1']);
    w.coordinators.cancelMessage(id, seq);
    expect(waiting()).toEqual([['A1-1']]);
    expect(state(1)).toMatchObject({ entry: again, request: { entry: again } });
  });

  it('words whose attachments cannot be delivered never reached the Router: the file waits again', async () => {
    const { w, id, submit, asked, say, state, device, files } = await reviewWorld();
    await submit('a.md');
    asked(['A1-1']);
    device.fail('deliver', 'invalid_request');
    say({ review: [{ artifact: 'A1-1', verdict: 'lgtm' }], attachments: [files.keep(id, 'x.md', 'bytes')] });
    expect(state(1)!.state).toBe('lgtm');
    await w.settle();
    expect(state(1)!.state).toBe('waiting');
  });

  it('the Router withdraws only the files it names, with the reason; the user can still comment', async () => {
    const { submit, asked, withdraw, lgtm, comment, waiting, state } = await reviewWorld();
    for (const name of ['a.md', 'b.md']) await submit(name);
    asked(['A1-1', 'A2-1']);
    expect(withdraw(['A1-1'], ' ')).toMatchObject({ ok: false });
    expect(withdraw(['A1-1'], '你在会话里说了可以')).toMatchObject({ ok: true });
    expect(waiting()).toEqual([['A2-1']]);
    expect(state(1)).toMatchObject({ state: 'withdrawn', reason: '你在会话里说了可以', comments: 0 });
    // One of them is not waiting: neither is withdrawn.
    expect(withdraw(['A2-1', 'A1-1'])).toMatchObject({ ok: false, reason: expect.stringContaining('A1-1') });
    expect(waiting()).toEqual([['A2-1']]);
    comment('A1-1');
    // The request is gone: these are words on a file nobody asked to have reviewed.
    expect(state(1)).toMatchObject({ state: 'comments', request: null });
    expect(() => lgtm('A1-1')).toThrow(refusal('review_not_open'));
  });
});

describe('what goes with it', () => {
  it('says what still waits for the user and what was submitted after the version they saw', async () => {
    const { w, id, submit, asked, lgtm, router, answer } = await reviewWorld();
    const question = {
      question: 'Which?',
      impact: 'It waits.',
      options: [{ name: 'a' }, { name: 'b' }],
      recommend: 'a',
    };
    for (const name of ['a.md', 'b.md', 'c.md']) await submit(name);
    asked(['A1-1', 'A2-1']);
    expect(w.call(id, 'ask_user', { questions: [question, question] }).ok).toBe(true);
    await submit('a.md');
    lgtm('A1-1');
    await w.settle();
    const first = router.unplayed()[0]!.text;
    expect(first).toContain('Still waiting for the user: A2-1, Q1, Q2.');
    expect(first).toContain('A1-2 was submitted after the version they saw.');
    await answer();
    w.coordinators.answerGroup(id, w.coordinators.questions(id)[0]!.askedEntry, [{ n: 1, option: 'a' }], 'alice');
    await w.settle();
    expect(router.unplayed()[0]!.text).toContain('Still waiting for the user: A2-1.');
    await answer();
    lgtm('A2-1');
    await w.settle();
    const last = router.unplayed()[0]!.text;
    expect(last).not.toContain('Still waiting');
    expect(last).not.toContain('submitted after');
  });

  it('a Task the user approved with LGTM has the versions they saw as its evidence', async () => {
    const { w, id, submit, asked, say, answer } = await reviewWorld({ task: true });
    for (const name of ['a.md', 'b.md', 'c.md']) await submit(name);
    asked(['A1-1', 'A2-1', 'A3-1']);
    const seq = say({
      review: [
        { artifact: 'A1-1', verdict: 'lgtm' },
        { artifact: 'A2-1', verdict: 'shelved' },
      ],
      refs: [{ to: 'A3-1', text: 'No.' }],
    });
    await submit('a.md');
    await answer();
    const done = w.call(id, 'set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:' + seq });
    expect(done).toMatchObject({ ok: true });
    expect(w.coordinators.tasksWithNotes(id)[0]).toMatchObject({ approval: { kind: 'user' }, evidence: ['A1-1'] });
  });

  describe('the evidence of a Task the user approved', () => {
    /** T1 with the files a.md, b.md and c.md (A1 to A3), all before the user. */
    const task = async () => {
      const t = await reviewWorld({ task: true });
      const { w, id } = t;
      for (const name of ['a.md', 'b.md', 'c.md']) await t.submit(name);
      t.asked(['A1-1', 'A2-1', 'A3-1']);
      const done = (seq: number, task = 'T1') =>
        expect(w.call(id, 'set_task_status', { id: task, status: 'done', approval_entry: 'E:' + seq }).ok).toBe(true);
      const evidence = (n = 1) => w.coordinators.tasksWithNotes(id).find((row) => row.n === n)!.evidence;
      /** The Worker's next files are for a second Task. */
      const second = () => {
        expect(w.call(id, 'create_task', { title: 'Second', content: 'More.' }).ok).toBe(true);
        expect(w.call(id, 'message_worker', { name: NAME, message: 'Next.', task: 'T2' }).ok).toBe(true);
      };
      return { ...t, done, evidence, second };
    };

    it.each([0, 1, 2])('LGTM one by one: every file, whichever message the Router named (%d)', async (named) => {
      const { lgtm, answer, done, evidence } = await task();
      const said = ['A1-1', 'A2-1', 'A3-1'].map((artifact) => lgtm(artifact));
      await answer();
      done(said[named]!);
      expect(evidence()).toEqual(['A1-1', 'A2-1', 'A3-1']);
    });

    it('LGTM on several at once, then on one more', async () => {
      const { say, lgtm, answer, done, evidence } = await task();
      say({ review: ['A3-1', 'A1-1'].map((artifact) => ({ artifact, verdict: 'lgtm' as const })) });
      const last = lgtm('A2-1');
      await answer();
      done(last);
      expect(evidence()).toEqual(['A3-1', 'A1-1', 'A2-1']);
    });

    it('not one they commented on or shelved in between, until it gets LGTM too: the version they saw then', async () => {
      const { submit, lgtm, comment, shelve, answer, done, evidence } = await task();
      lgtm('A1-1');
      comment('A2-1');
      shelve('A3-1');
      await submit('b.md');
      const seq = lgtm('A2-2');
      await answer();
      done(seq);
      expect(evidence()).toEqual(['A1-1', 'A2-2']);
    });

    it('the last word on a file counts: comments after LGTM, a second LGTM, one taken back', async () => {
      const { w, id, submit, asked, lgtm, comment, answer, done, evidence } = await task();
      lgtm('A1-1');
      lgtm('A2-1');
      comment('A1-1');
      await submit('b.md');
      asked(['A2-2']);
      lgtm('A2-2');
      const seq = w.say(id, 'Go on.');
      await answer();
      w.say(id, 'Busy.');
      await w.settle();
      w.coordinators.cancelMessage(id, lgtm('A3-1'));
      done(seq);
      expect(evidence()).toEqual(['A2-2']);
    });

    it('a new version nobody has judged takes nothing away: the one they saw stays', async () => {
      const { submit, asked, lgtm, answer, done, evidence } = await task();
      lgtm('A1-1');
      await submit('a.md');
      asked(['A1-2']);
      const seq = lgtm('A2-1');
      await answer();
      done(seq);
      expect(evidence()).toEqual(['A1-1', 'A2-1']);
    });

    it("another Task's files only when the message the Router named is on them", async () => {
      const { submit, asked, say, lgtm, answer, done, evidence, second } = await task();
      lgtm('A1-1');
      second();
      await submit('d.md');
      await submit('a.md');
      asked(['A4-1', 'A1-2']);
      lgtm('A1-2');
      const seq = say({
        review: [
          { artifact: 'A2-1', verdict: 'lgtm' },
          { artifact: 'A4-1', verdict: 'lgtm' },
        ],
      });
      await answer();
      done(seq);
      done(seq, 'T2');
      // A1-2 was made for T2; T1 keeps the version made for it.
      expect(evidence(1)).toEqual(['A1-1', 'A2-1', 'A4-1']);
      expect(evidence(2)).toEqual(['A1-2', 'A2-1', 'A4-1']);
    });

    it('approved in words after LGTM on the files, and what they say once it is done changes nothing', async () => {
      const { w, id, lgtm, comment, answer, done, evidence } = await task();
      lgtm('A1-1');
      lgtm('A2-1');
      const seq = w.say(id, 'The third is fine too.');
      await answer();
      done(seq);
      lgtm('A3-1');
      comment('A1-1');
      await answer();
      expect(evidence()).toEqual(['A1-1', 'A2-1']);
    });

    it("approved by a Worker's reply: what that turn submitted, not what the user gave LGTM", async () => {
      const { submit, lgtm, answer, reply, turnEnds, done, evidence } = await task();
      lgtm('A1-1');
      await reply('First.');
      await answer();
      await submit('d.md');
      await reply('Checked.', { inputs: [] });
      await answer();
      done(turnEnds().at(-1)!.seq);
      expect(evidence()).toEqual(['A4-1']);
    });
  });

  it('the same bytes and title submitted again in the turn with what to check: written on that version', async () => {
    const { w, id, submit } = await reviewWorld();
    expect(await submit('a.md', {}, 'same')).toBe('A1-1');
    expect(await submit('a.md', { for_user: '看按钮的文字' }, 'same')).toBe('A1-1');
    // Called again without it (a retry): what was written stays.
    expect(await submit('a.md', {}, 'same')).toBe('A1-1');
    expect(w.coordinators.artifacts(id)).toMatchObject([{ version: 1, forUser: '看按钮的文字' }]);
    const caller = { coordinatorId: id, sessionId: w.coordinators.worker(id, NAME)!.sessions.at(-1)!.sessionId };
    for (const for_user of [' ', 'a\nb', '字'.repeat(201)])
      expect(
        await w.coordinators.callToolAsync(caller, 'submit_artifact', {
          kind: 'other',
          path: 'a.md',
          title: 'a.md',
          for_user,
        }),
      ).toMatchObject({ ok: false });
  });

  it('names the Task each file belongs to: the one in hand when submitted, else the last, else what began the turn', async () => {
    const t = await reviewWorld({ task: true });
    const { w, id, submit, reply, answer } = t;
    const about = () => w.coordinators.artifacts(id).map((a) => a.about);
    await submit('a.md');
    for (const title of ['Second', 'Third']) w.call(id, 'create_task', { title, content: title });
    expect(w.call(id, 'message_worker', { name: NAME, message: 'Next.', task: 'T2' }).ok).toBe(true);
    await submit('b.md');
    const seq = w.say(id, 'fine');
    await answer();
    for (const task of ['T1', 'T2'])
      expect(w.call(id, 'set_task_status', { id: task, status: 'done', approval_entry: 'E:' + seq }).ok).toBe(true);
    w.clock.advance(1000);
    await submit('c.md');
    // Assigned after the submissions: it changes none of them.
    expect(w.call(id, 'message_worker', { name: NAME, message: 'And this.', task: 'T3' }).ok).toBe(true);
    expect(about()).toEqual([
      { task: 'T1', text: 'Translate' },
      { task: 'T2', text: 'Second' },
      { task: 'T2', text: 'Second' },
    ]);
    // A Worker never given a Task.
    expect(w.call(id, 'open_worker', { name: 'helper', message: '\n  Count the pages.  \nThen stop.' }).ok).toBe(true);
    await w.settle();
    const helper = w.coordinators.worker(id, 'helper')!.sessions[0]!.sessionId;
    await w.started(id, { sessionId: helper });
    await submit('d.md', {}, 'd', helper);
    await w.turn(id, { sessionId: helper, reply: 'Counted.' });
    w.say(id, '@helper 再数一遍');
    await w.settle();
    await submit('e.md', {}, 'e', helper);
    expect(about().slice(3)).toEqual([
      { task: null, text: 'Count the pages.' },
      { task: null, text: '@helper 再数一遍' },
    ]);
    await reply('ok');
  });
});
