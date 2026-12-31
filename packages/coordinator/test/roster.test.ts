import { describe, expect, it } from '@vibench/test-kit';
import { updateCoordinator } from '../src/store.ts';
import { configureAdvisor } from './support/advisor.ts';
import { directWorld, NAME } from './support/direct.ts';
import { deputyWorld } from './support/deputy.ts';
import { neighbour } from './support/leak.ts';
import { reviewWorld } from './support/reviews.ts';
import type { Seam } from './support/world.ts';
import { worktreeWorld } from './support/worktree-world.ts';

// The Coordinators of a project as one of them sees the others (kb/plans/2026-12-31-coordinator-messages/index.md,
// 「看得到彼此」): `list` with what coordinators, and `read` of a Coordinator's ID. What the user says in a Worker's
// session is kept out of both by direct-leak.test.ts too, whose readers ask for them.

const status = (title: string) => ({
  title,
  goal: `Goal of ${title}`,
  summary: `${title} so far`,
  next: `${title} next`,
});

/** One Coordinator with T1 in the hands of the Worker notes, a second one of its project, and one of another project. */
async function project() {
  const t = await directWorld({ task: true });
  const { w, id } = t;
  const other = await neighbour(t);
  expect(w.call(id, 'write_status', status('Docs')).ok).toBe(true);
  expect(w.call(other, 'write_status', status('Release')).ok).toBe(true);
  const stranger = w.create({ hostTag: 'elsewhere' });
  updateCoordinator(w.db, stranger, { title: 'Stranger', goal: 'Not for them' });
  return { ...t, other, stranger };
}

function asked(w: Seam, id: string, tool: string, args: object, sessionId?: string): string {
  const result = w.call(id, tool, args, sessionId);
  if (!result.ok) throw new Error(result.reason);
  return result.text;
}
const listed = (w: Seam, id: string, args: object = {}, sessionId?: string) =>
  asked(w, id, 'list', { what: 'coordinators', ...args }, sessionId);
const lineOf = (text: string, id: string) => text.split('\n').find((line) => line.startsWith(id));

describe('list coordinators', () => {
  it('gives each other open Coordinator of the project on a line, with its goal, its Tasks in progress and who does them', async () => {
    const t = await project();
    const third = await neighbour(t);
    const text = listed(t.w, t.other);
    const line = lineOf(text, t.id)!;
    for (const part of ['"Docs"', 'Goal of Docs', 'T1 Translate', NAME, 'last activity 2026-12-01T'])
      expect(line).toContain(part);
    expect(line).not.toContain('waiting for the user');
    expect(lineOf(text, third)).toContain('no goal yet');
    // Neither itself nor one of another project.
    expect(text).not.toContain(t.other);
    expect(text).not.toContain(t.stranger);
    expect(text).not.toContain('Stranger');
    expect(lineOf(listed(t.w, t.id), t.other)).toContain('no Task in progress');
  });

  it('leaves out Tasks nobody works on now, and shortens a long goal to one line', async () => {
    const { w, id, other } = await project();
    w.call(id, 'create_task', { title: 'Later work', content: 'x' });
    w.call(id, 'write_status', { goal: 'first\nsecond ' + '长'.repeat(400) });
    const line = lineOf(listed(w, other), id)!;
    expect(line).not.toContain('Later work');
    expect(line).toContain('first second 长');
    expect(Array.from(line).length).toBeLessThan(450);
  });

  it('has the ended ones only when asked, saying so', async () => {
    const { w, id, other } = await project();
    w.coordinators.end(id);
    expect(listed(w, other)).toBe('No other open Coordinator in this project.');
    const line = lineOf(listed(w, other, { archived: true }), id)!;
    expect(line).toContain('"Docs"');
    expect(line).toMatch(/ended 2026-12-01T/);
    expect(line).not.toMatch(/last activity|waiting for the user|doing/);
  });

  it('says when nobody else is there', async () => {
    const { w, stranger } = await project();
    w.say(stranger, 'Hello');
    await w.settle();
    expect(listed(w, stranger)).toBe('No other open Coordinator in this project.');
    expect(listed(w, stranger, { archived: true })).toBe('No other Coordinator in this project.');
  });

  it('says what waits for the user: a Question, a Flag they can act on, a Router that needs them', async () => {
    const { w, id, other } = await project();
    const question = { question: 'Which?', impact: 'waits', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };
    expect(w.call(id, 'ask_user', { questions: [question] }).ok).toBe(true);
    expect(lineOf(listed(w, other), id)).toContain('waiting for the user: 1 Question');
    expect(w.call(id, 'open_flag', { title: 'Log in', impact: 'waits', blocking: false, can_act_now: true }).ok).toBe(
      true,
    );
    expect(w.call(id, 'open_flag', { title: 'Later', impact: 'none', blocking: false, can_act_now: false }).ok).toBe(
      true,
    );
    expect(lineOf(listed(w, other), id)).toContain('waiting for the user: 1 Question, 1 Flag');
    expect(w.call(id, 'cancel_question', { id: 'Q1', reason: 'settled' }).ok).toBe(true);
    expect(lineOf(listed(w, other), id)).toContain('waiting for the user: 1 Flag');
    updateCoordinator(w.db, id, { routerState: 'stopped', routerReason: { code: 'turn_error', final: true, entry: 1 } });
    expect(lineOf(listed(w, other), id)).toContain('1 Flag, its Router has stopped');
  });

  it('counts the files the user is to review, and puts the latest at work first', async () => {
    const t = await reviewWorld();
    const { w, id } = t;
    const other = await neighbour(t);
    await t.submit('a.md');
    await t.submit('b.md');
    w.clock.advance(60_000);
    expect(w.call(id, 'request_review', { artifacts: ['A1-1', 'A2-1'] }).ok).toBe(true);
    const third = await neighbour(t);
    w.clock.advance(60_000);
    expect(w.call(id, 'write_status', status('Docs')).ok).toBe(true);
    const text = listed(w, other);
    expect(lineOf(text, id)).toContain('waiting for the user: 2 files to review');
    expect(text.indexOf(id)).toBeLessThan(text.indexOf(third));
  });

  it('is not for a deputy that judges by an earlier moment, nor is the record', async () => {
    const t = await deputyWorld();
    const other = t.w.create({ title: 'Other' });
    await t.ask(1);
    const sessionId = await t.up();
    for (const [tool, args] of [
      ['list', { what: 'coordinators' }],
      ['read', { id: other }],
    ] as const)
      expect(t.w.call(t.id, tool, args, sessionId), tool).toMatchObject({
        ok: false,
        reason: expect.stringContaining('Unavailable to this call'),
      });
  });

  it('takes no time from the clocks, nor from what the user says in a Worker’s session', async () => {
    const t = await project();
    const before = lineOf(listed(t.w, t.other), t.id);
    await t.w.tick(60 * 60_000);
    t.sayIn('qzx private');
    await t.w.settle();
    await t.reply('qzx answer');
    expect(t.w.coordinator(t.id).updatedAt > '2026-12-01T11').toBe(true);
    expect(lineOf(listed(t.w, t.other), t.id)).toBe(before);
  });
});

describe('read of a Coordinator', () => {
  it('gives its Status, unfinished Tasks, and the Workers at work with their worktrees', async () => {
    const { w, id, other } = await project();
    w.call(id, 'create_task', { title: 'Dropped work', content: 'x' });
    w.call(id, 'drop_task', { id: 'T2', reason: 'no' });
    const text = asked(w, other, 'read', { id });
    for (const part of [
      `From Coordinator ${id} "Docs"`,
      'status: open',
      'goal: Goal of Docs',
      'summary: Docs so far',
      'next: Docs next',
      'Unfinished Tasks:\nT1 doing',
      `Workers:\n${NAME} `,
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('Dropped work');
    // Naming it as the Coordinator to read from too is the same question.
    expect(asked(w, other, 'read', { id, coordinator: id })).toBe(text);
    // The call keeps no ID of the other Thread.
    expect(w.thread(other).at(-1)!.links).toEqual([]);
  });

  it('gives the worktree of a Worker on an unfinished Task, and leaves out an idle Worker without one', async () => {
    const { w, id, open, does, openWorker, row } = await worktreeWorld();
    const other = await open('Second');
    await openWorker('coder', { new_task_title: 'Export', new_task_content: 'x', new_worktree: 'export-page' });
    await openWorker('helper');
    const { sessionId } = w.coordinators.worker(id, 'helper')!.sessions[0]!;
    await w.started(id, { sessionId });
    await w.turn(id, { sessionId, reply: 'Done.' });
    await w.tick(10_000);
    expect(w.coordinators.worker(id, 'helper')!.state).toMatchObject({ state: 'idle' });
    const text = await does('read', { id }, { of: other });
    expect(text).toContain('Workers:\ncoder ');
    expect(text).toContain('Worktrees:\nexport-page · ' + row('export-page')!.path);
    expect(text).not.toContain('helper');
  });

  it('is refused for one of another project as for one that is not there', async () => {
    const { w, other, stranger } = await project();
    const refusal = (id: string) => {
      const result = w.call(other, 'read', { id });
      return result.ok ? null : result.reason.replace(id, '<id>');
    };
    expect(refusal(stranger)).toBe(refusal('crd_nowhere'));
    expect(refusal(stranger)).toContain('Unavailable to this call');
  });

  it('is not for a Worker without the whole Thread, which can still list them', async () => {
    const t = await project();
    const { w, id, other } = t;
    const line = lineOf(listed(w, id, {}, t.session()), other);
    expect(line).toContain('Goal of Release');
    const refused = w.call(id, 'read', { id: other }, t.session());
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining('ask the Router') });
    expect(JSON.stringify(refused)).not.toContain('Release so far');

    configureAdvisor(w, id);
    expect(w.call(id, 'open_worker', { name: 'sage', role: 'advisor', message: 'Stand by.' }).ok).toBe(true);
    const sage = w.coordinators.worker(id, 'sage')!.sessions[0]!.sessionId;
    expect(asked(w, id, 'read', { id: other }, sage)).toContain('summary: Release so far');
  });
});
