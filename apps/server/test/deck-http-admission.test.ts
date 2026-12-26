import { expect, it } from '@vibench/test-kit';
import { issueView } from '../src/domain/issue-views/issue.ts';
import { counts, launched, outcomes, pauseSelection, requeue, waiting } from './support/admission.ts';
import { commandsOf, startedBy, startsOnDevice } from './support/engine.ts';
import { history } from './support/issue-state.ts';
import { waitFor } from './support/wait.ts';

async function set(w: Awaited<ReturnType<typeof waiting>>, state: 'open' | 'done' | 'dropped') {
  const { b, id } = w;
  return b.server.api.put('/api/deck/issues/' + id + '/state', {
    state,
    expectedUpdatedAt: issueView(b.db, id).updatedAt,
  });
}

/**
 * One whole Server for each stage a close can come in. That every kind of queued work claims its entry after the
 * preflight and lets go of it once committed, by the pump and by 立即开始, is held by the three
 * coordinator-admission*.test.ts: the same assertions on the same bench for all 4 × 2, closing through the tool.
 * What is this file's own is the HTTP answer and that a refused close pushes nothing.
 */
it('start now HTTP 预检时关闭只撤旧条目，重新排队不被消费', async () => {
  const [kind, entry] = ['start', 'now'] as const;
  const w = await waiting(kind, entry);
  const { b, id, admit, before } = w;
  const pause = pauseSelection(b);
  const result = admit().catch((error) => error);
  await pause.reached;
  try {
    expect((await set(w, 'done')).status).toBe(200);
    expect(outcomes(b, id)).toEqual([{ kind, outcome: 'dropped' }]);
    expect((await set(w, 'open')).status).toBe(200);
    requeue(w);
  } finally {
    pause.resume();
  }
  const queued = issueView(b.db, id);
  const answer = await startedBy(b.server, result);
  expect(issueView(b.db, id)).toEqual(queued);
  expect(counts(b)).toEqual(before);
  expect(answer).toMatchObject({ code: 'not_queued' });
});

it('execute pump HTTP 已占用时冲突，无写入或推送', async () => {
  const [kind, entry] = ['execute', 'pump'] as const;
  const w = await waiting(kind, entry);
  const { b, id, admit, before } = w;
  const release = b.dispatcher.hold('attachment.stat');
  const result = admit().catch((error) => error);
  await b.dispatcher.waitForCommand('attachment.stat', before.stats);
  try {
    const events: unknown[] = [];
    b.server.runtime.bus.subscribe((e) => {
      if (
        (e.type === 'deck.changed' && e.issueIds?.includes(id)) ||
        (e.type === 'issue.updated' && e.issue.id === id) ||
        (e.type === 'issue.activity.updated' && e.issueId === id)
      )
        events.push(e);
    });
    const snapshot = () => [issueView(b.db, id), history(b.server, id), counts(b)];
    const prior = snapshot();
    expect(await set(w, 'dropped')).toMatchObject({
      status: 409,
      body: { error: { code: 'issue_admission_in_progress' } },
    });
    expect(snapshot()).toEqual(prior);
    expect(events).toEqual([]);
  } finally {
    release();
    await startedBy(b.server, result);
  }
  launched(b, id, before, kind, entry);
});

it('merge pump HTTP 已提交仍在等设备时只关闭 Issue', async () => {
  const [kind, entry] = ['merge', 'pump'] as const;
  const w = await waiting(kind, entry);
  const { b, id, admit, before, service } = w;
  const result = admit();
  const { payload } = await b.dispatcher.waitForCommand('session.start', before.starts);
  try {
    await waitFor(
      () =>
        issueView(b.db, id).run.session?.busy === true &&
        commandsOf(b.server, payload.sessionId).every((c) => c.state === 'done'),
      'initial send',
    );
    expect(service['claiming'].has(id)).toBe(true);
    const active = issueView(b.db, id);
    expect(await set(w, 'done')).toMatchObject({ status: 200, body: { state: 'done' } });
    expect(issueView(b.db, id).run).toEqual(active.run);
  } finally {
    await startsOnDevice(b.server, b.dispatcher, before.starts);
    await result;
  }
  expect(issueView(b.db, id)).toMatchObject({ state: 'done', run: { status: 'running', queue: null } });
  launched(b, id, before, kind, entry);
});
