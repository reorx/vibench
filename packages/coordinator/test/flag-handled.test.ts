import { and, asc, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import { HANDLED_DEFAULT_NOTE } from '@vibench/prompts';
import { CoordinatorsError, type SayOptions } from '../src/index.ts';
import { crdNotices } from '../src/schema.ts';
import { directWorld, type DirectOptions, MIN, NAME } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';

// The user reports a Flag as handled (kb/plans/2026-12-24-flag-handled/index.md): a message for the Router that says
// which Flag, marked on the Flag until the Router closes it, asks the user again or passes it over twice.

const TITLE = '在 Safari 和 iPhone 上各试一次新查看器';

/** A Worker on T1 and F1, which holds T1 up; the Router has read everything. */
async function world(options: DirectOptions & { blocking?: boolean } = {}) {
  const { blocking = true, ...rest } = options;
  const t = await directWorld({ task: true, ...rest });
  const { w, id } = t;
  const call = (tool: string, args: unknown) => w.call(id, tool, args);
  expect(call('open_flag', { title: TITLE, impact: '发布等它。', blocking, links: ['T1'] })).toMatchObject({
    ok: true,
  });
  const flag = (n = 1) => w.coordinators.flags(id).find((f) => f.n === n)!;
  const update = (args: Record<string, unknown>) => call('update_flag', { id: 'F1', ...args });
  const report = (text = '', more: SayOptions = {}) => w.coordinators.say(id, text, { handled: 'F1', ...more });
  /** The Router takes a batch and stays on it. */
  const busy = async () => {
    w.say(id, 'Keep the Router busy.');
    await w.settle();
    expect(t.router.unplayed()).toHaveLength(1);
  };
  /** The Router reads the report and is on it. */
  const read = async (text = '') => {
    const seq = report(text);
    await w.settle();
    expect(t.entry(seq).inBatch).not.toBeNull();
    return seq;
  };
  const notices = () =>
    w.db
      .select()
      .from(crdNotices)
      .where(and(eq(crdNotices.coordinatorId, id), eq(crdNotices.event, 'flag')))
      .orderBy(asc(crdNotices.id))
      .all();
  /** The notices of F1 that would still be sent. */
  const live = () => notices().filter((n) => w.coordinators.notices.check(id, n.id, w.clock.now()) === 'live').length;
  const reminders = () => t.records('flag_reminder');
  const lastInput = () => t.router.unplayed()[0]!.text;
  return { ...t, call, flag, update, report, busy, read, notices, live, reminders, lastInput };
}

const refused = (what: () => unknown) => {
  try {
    what();
  } catch (error) {
    if (error instanceof CoordinatorsError) return error.refusal ?? error.code;
    throw error;
  }
  return null;
};

describe('shelving', () => {
  for (const shelved of [true, false]) {
    it(`keeps the Flag on dependencies and both kinds of assignment (shelved: ${shelved})`, async () => {
      const t = await world();
      expect(t.call('create_task', { title: 'Release', content: 'Ship', depends_on: ['T1'] }).ok).toBe(true);
      expect(
        t.call('open_flag', {
          title: 'Review',
          impact: 'Release waits',
          blocking: true,
          links: ['T2'],
          can_act_now: shelved,
        }).ok,
      ).toBe(true);
      if (shelved) t.w.coordinators.say(t.id, '', { shelve: { flag: 'F2', on: true } });
      await t.busy();
      const ready = t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
      expect(ready).toMatchObject({ ok: true, text: expect.stringContaining('T2 (held up by F2') });
      const args = { task: 'T2', message: 'Prepare release notes' };
      const warning = 'T2 is still held up by F2' + (shelved ? ' (shelved by the user)' : '');
      expect(t.call('open_worker', { name: 'maker', ...args })).toMatchObject({
        ok: true,
        text: expect.stringContaining(warning),
      });
      expect(t.call('message_worker', { name: NAME, ...args })).toMatchObject({
        ok: true,
        text: expect.stringContaining(warning),
      });
    });
  }

  it('leaves the Task waiting, with no wake, no change to the clock and no live notice', async () => {
    const t = await world();
    const { updatedAt, canActSince } = t.flag();
    const shelf = (on: boolean) => t.w.coordinators.say(t.id, '', { shelve: { flag: 'F1', on } });
    await t.w.tick(MIN);
    const seq = shelf(true);
    await t.w.settle();
    expect(t.entry(seq)).toMatchObject({ expects: 'info', content: { shelved: { flag: 'F1', on: true } } });
    expect(t.router.unplayed()).toHaveLength(0);
    expect(t.flag()).toMatchObject({ blocking: true, updatedAt, shelved: { entry: seq }, canActSince });
    expect(t.live()).toBe(0);
    expect(refused(() => shelf(true))).toBe('flag_not_waiting');
    t.w.coordinators.cancelMessage(t.id, seq);
    expect(t.flag()).toMatchObject({ blocking: true, shelved: null, canActSince });
    expect(refused(() => shelf(false))).toBe('flag_not_shelved');
    shelf(true);
    await t.busy();
    expect(t.lastInput()).toContain('T1 still waits for it');
    expect(t.call('list', { what: 'tasks' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('held up by F1 (shelved by the user)'),
    });
    expect(t.call('list', { what: 'flags' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('shelved by the user'),
    });
    shelf(false);
    expect(t.flag()).toMatchObject({ blocking: true, shelved: null, canActSince });
    expect(t.notices()).toHaveLength(1);
    await t.answer();
    await t.busy();
    expect(t.lastInput()).toContain('took F1');
  });

  it('delivers a note verbatim, comes back only on request and notifies once even without a blocker', async () => {
    const t = await world({ blocking: false });
    expect(t.update({ state: 'Now' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('can_act_now to true'),
    });
    expect(t.update({ can_act_now: true })).toMatchObject({ ok: true, text: 'F1' });
    expect(t.update({ state: 'Now' })).toMatchObject({
      ok: true,
      text: expect.stringContaining('can_act_now to false'),
    });
    const before = t.flag().canActSince;
    const note = '  明天再说。\n ';
    t.w.coordinators.say(t.id, note, { shelve: { flag: 'F1', on: true } });
    await t.w.settle();
    expect(t.lastInput()).toContain(note + '\n\n[System: the user shelved F1');
    expect(t.lastInput()).not.toContain('T1 still waits');
    await t.w.tick(MIN);
    expect(t.update({ state: 'Later' })).toMatchObject({ ok: true, text: 'F1' });
    expect(t.flag().shelved).toBeTruthy();
    expect(t.live()).toBe(0);
    for (let i = 0; i < 2; i++) expect(t.update({ can_act_now: true }).ok).toBe(true);
    expect(t.flag().canActSince).not.toBe(before);
    expect(t.flag()).toMatchObject({ blocking: false, shelved: null });
    expect(t.notices()).toHaveLength(2);
    expect(t.live()).toBe(1);
  });

  it('clears a shelf on a report, no action, and close, and rejects a late shelf atomically', async () => {
    const t = await world();
    const shelf = () => t.w.coordinators.say(t.id, '', { shelve: { flag: 'F1', on: true } });
    shelf();
    const seq = t.report();
    expect(t.flag().shelved).toBeNull();
    expect(refused(shelf)).toBe('flag_not_waiting');
    t.w.coordinators.cancelMessage(t.id, seq);
    shelf();
    t.update({ can_act_now: false });
    expect(t.flag()).toMatchObject({ blocking: true, canActSince: null, shelved: null });
    expect(refused(shelf)).toBe('flag_not_waiting');
    t.update({ blocking: true });
    shelf();
    t.update({ status: 'closed' });
    expect(t.flag()).toMatchObject({ status: 'closed', canActSince: null, shelved: null });
    const before = t.thread().length;
    expect(refused(shelf)).toBe('flag_not_waiting');
    expect(t.thread()).toHaveLength(before);
  });
});

describe('reporting', () => {
  it('is a message of the user that names the Flag, which stays open and waits for the user no more', async () => {
    const t = await world();
    const { updatedAt } = t.flag();
    expect(t.flag().reported).toBeNull();
    expect(t.live()).toBe(1);
    await t.w.tick(MIN);
    const seq = t.report('  都试过了。\n**没问题** <b>');
    const entry = t.entry(seq);
    expect(entry).toMatchObject({
      kind: 'user.message',
      from: 'user',
      to: 'router',
      expects: 'reply',
      links: ['F1'],
      content: { text: '  都试过了。\n**没问题** <b>', handled: { flag: 'F1', title: TITLE } },
    });
    expect(t.flag()).toMatchObject({
      status: 'open',
      blocking: true,
      updatedAt,
      reported: { entry: seq, at: entry.at, checking: false },
    });
    expect(t.live()).toBe(0);
    await t.w.settle();
    expect(t.lastInput()).toContain(
      `  都试过了。\n**没问题** <b>\n\n[System: the user reports F1 “${TITLE}” as handled]`,
    );
  });

  it('nothing written, or only blanks: the default note stands in, in the Thread and for the Router', async () => {
    for (const text of ['', ' \n\t ']) {
      const t = await world({ blocking: false });
      const seq = await t.read(text);
      expect(t.entry(seq).content.text).toBe(HANDLED_DEFAULT_NOTE);
      expect(t.lastInput()).toContain(`${HANDLED_DEFAULT_NOTE}\n\n[System: the user reports F1`);
      expect(t.flag().reported?.entry).toBe(seq);
    }
  });

  it('is for the Router whatever the note begins with, and no command', async () => {
    const t = await world();
    for (const text of [`@${NAME} 看一下`, '/recap', '/overview'])
      expect(t.entry(t.report(text))).toMatchObject({
        to: 'router',
        content: { text, handled: { flag: 'F1' } },
        expects: 'reply',
      });
    const contents = t.thread().map((e) => e.content);
    expect(contents.some((content) => content.recap || content.overview)).toBe(false);
  });

  it('in a line of a list the Flag comes before the note', async () => {
    const t = await world();
    t.report('第 3 步没做成。');
    const listed = t.call('list', { what: 'entries' });
    expect(listed).toMatchObject({
      ok: true,
      text: expect.stringContaining('[reports F1 as handled] 第 3 步没做成。'),
    });
  });

  it('is refused with anything else, and for a Flag that is not there; nothing is written', async () => {
    const files = new FakeFiles();
    const t = await world({ files, deviceFiles: new FakeDeviceFiles() });
    const before = t.thread().length;
    const more: SayOptions[] = [
      { to: NAME },
      { to: NAME, via: 'session', takenOver: false },
      { refs: [{ to: 'E:1' }] },
      { review: [{ artifact: 'A1-1', verdict: 'lgtm' }] },
      { attachments: [files.keep(t.id, 'a.md', 'bytes')] },
    ];
    for (const options of more) expect(refused(() => t.report('好了', options))).toBe('invalid_message');
    for (const handled of ['F2', 'F0', 'T1', '1', ''])
      expect(refused(() => t.report('好了', { handled }))).toBe('flag_not_found');
    expect(t.thread()).toHaveLength(before);
    expect(t.flag().reported).toBeNull();
  });

  it('a Flag closed meanwhile: the message goes all the same and marks nothing', async () => {
    const t = await world();
    expect(t.update({ status: 'closed' }).ok).toBe(true);
    const seq = await t.read('都好了');
    expect(t.lastInput()).toContain('都好了\n\n[System: the user reports F1');
    expect(t.flag()).toMatchObject({ status: 'closed', reported: null });
    await t.answer();
    expect(t.reminders()).toEqual([]);
    expect(t.entry(seq).links).toEqual(['F1']);
  });

  it('cancelled before the Router reads it: the Flag waits for the user again, with no new notice', async () => {
    const t = await world();
    await t.busy();
    const seq = t.report();
    expect(t.live()).toBe(0);
    t.w.coordinators.cancelMessage(t.id, seq);
    expect(t.flag().reported).toBeNull();
    expect(t.notices()).toHaveLength(1);
    expect(t.live()).toBe(1);
    // Of two, the one that counts is the last.
    const [first, second] = [t.report('一'), t.report('二')];
    t.w.coordinators.cancelMessage(t.id, first);
    expect(t.flag().reported?.entry).toBe(second);
  });
});

describe('what the Router does with it', () => {
  it('an update before it has read the report changes the Flag and leaves the mark', async () => {
    const t = await world();
    await t.busy();
    const seq = t.report();
    expect(t.update({ state: '新的步骤' }).ok).toBe(true);
    expect(t.flag()).toMatchObject({ state: '新的步骤', reported: { entry: seq, checking: false } });
    expect(t.update({ checking: true }).ok).toBe(true);
    expect(t.flag().reported?.checking).toBe(false);
    expect(t.notices()).toHaveLength(1);
  });

  it('an update after it asks the user again: told once more when it blocks', async () => {
    for (const blocking of [true, false]) {
      const t = await world({ blocking });
      const before = t.notices().length;
      await t.read('第 3 步没做成');
      expect(t.update({ state: '只剩第 3 步' }).ok).toBe(true);
      expect(t.flag().reported).toBeNull();
      expect(t.notices()).toHaveLength(before + (blocking ? 1 : 0));
      expect(t.live()).toBe(blocking ? 1 : 0);
      await t.answer();
      expect(t.reminders()).toEqual([]);
      expect(t.notices()).toHaveLength(before + (blocking ? 1 : 0));
      // It can be reported again.
      const again = await t.read();
      expect(t.flag().reported?.entry).toBe(again);
    }
  });

  it('closed: over, and nobody is told', async () => {
    const t = await world();
    await t.read();
    expect(t.update({ status: 'closed', checking: true }).ok).toBe(true);
    expect(t.flag()).toMatchObject({ status: 'closed', reported: null });
    await t.answer();
    expect([t.reminders().length, t.notices().length]).toEqual([0, 1]);
  });

  it('being verified: no reminder however many turns end, and the next update without it asks the user again', async () => {
    const t = await world();
    const seq = await t.read();
    expect(t.update({ checking: true }).ok).toBe(true);
    expect(t.flag().reported).toMatchObject({ entry: seq, checking: true });
    for (let i = 0; i < 3; i++) {
      await t.answer();
      await t.busy();
    }
    expect(t.update({ checking: true, state: 'notes 在查日志' }).ok).toBe(true);
    expect(t.flag()).toMatchObject({ state: 'notes 在查日志', reported: { entry: seq, checking: true } });
    expect([t.reminders().length, t.live()]).toEqual([0, 0]);
    expect(t.update({ checking: false }).ok).toBe(true);
    expect(t.flag().reported).toBeNull();
    expect(t.live()).toBe(1);
  });

  it('checking is refused for a Flag nobody reported; false there is no change', async () => {
    const t = await world();
    const { updatedAt } = t.flag();
    const refusal = t.update({ checking: true, state: 'x' });
    expect(refusal).toMatchObject({ ok: false });
    expect(JSON.stringify(refusal)).toContain('The user has not reported this Flag as handled.');
    expect(JSON.stringify(t.update({ checking: false }))).toContain('Supply a change to the flag.');
    expect(t.flag()).toMatchObject({ state: null, updatedAt });
    expect(t.update({ checking: false, state: 'y' }).ok).toBe(true);
  });
});

describe('a turn that read the report and did nothing with the Flag', () => {
  it('is reminded once; the next one that does nothing gives the Flag back to the user, told again', async () => {
    const t = await world();
    const seq = await t.read();
    await t.answer();
    expect(t.reminders()).toMatchObject([{ expects: 'act', to: null, links: ['F1'] }]);
    expect(t.flag().reported?.entry).toBe(seq);
    expect(t.lastInput()).toContain('The user reported F1 as handled and nothing was done with it.');
    expect(t.live()).toBe(0);
    await t.answer();
    expect(t.flag()).toMatchObject({ status: 'open', reported: null });
    expect([t.notices().length, t.live()]).toEqual([2, 1]);
    await t.busy();
    await t.answer();
    expect([t.reminders().length, t.notices().length]).toEqual([1, 2]);
  });

  it('reported again after the reminder: counted from the start', async () => {
    const t = await world();
    await t.read();
    await t.answer();
    // The reminder is with the Router; the page of another device still has the button.
    const again = t.report('真的好了');
    await t.answer();
    expect(t.entry(again).inBatch).not.toBeNull();
    expect(t.flag().reported?.entry).toBe(again);
    await t.answer();
    expect(t.reminders()).toHaveLength(2);
    expect(t.flag().reported?.entry).toBe(again);
    await t.answer();
    expect(t.flag().reported).toBeNull();
  });

  it('after the user stopped the Router on it: the next turn that ends is held to it', async () => {
    const t = await world();
    await t.read();
    const batch = t.w.batches(t.id).at(-1)!.n;
    expect(t.w.coordinators.interruptRouter(t.id, batch)).toEqual({ interrupting: true });
    t.router.play({ end: { failed: 'interrupted', sawTurnEnd: true } });
    await t.w.settle();
    expect(t.reminders()).toEqual([]);
    expect(t.flag().reported).not.toBeNull();
    t.w.say(t.id, '先说别的');
    await t.w.settle();
    await t.answer();
    expect(t.reminders()).toHaveLength(1);
  });

  it('one reminder names every such Flag', async () => {
    const t = await world();
    for (const title of ['乙', '丙'])
      expect(t.call('open_flag', { title, impact: '无', blocking: false }).ok).toBe(true);
    await t.busy();
    for (const handled of ['F1', 'F2', 'F3']) t.report('', { handled });
    await t.answer();
    expect(t.update({ checking: true }).ok).toBe(true);
    await t.answer();
    expect(t.reminders()).toMatchObject([{ links: ['F2', 'F3'] }]);
    expect(t.lastInput()).toContain('The user reported F2, F3 as handled and nothing was done with them.');
  });
});

describe('the checks while it is being verified', () => {
  const LONG = 100_000 * MIN;
  const quiet = { taskCheckMs: 20 * MIN, quietMs: 30 * MIN, backoffCapMs: LONG, idleRemindMs: LONG };
  const checks = (t: Awaited<ReturnType<typeof world>>) => ({
    task: t.records('task_check').length,
    quiet: t.records('quiet').length,
  });

  it('a Task it holds up counts from when that was said; one that waits for the user does not', async () => {
    const t = await world(quiet);
    await t.w.tick(60 * MIN);
    await t.w.tick(MIN);
    expect(checks(t)).toEqual({ task: 0, quiet: 0 });
    await t.read();
    expect(t.update({ checking: true }).ok).toBe(true);
    await t.answer();
    await t.w.tick(19 * MIN);
    expect(checks(t)).toEqual({ task: 0, quiet: 0 });
    await t.w.tick(2 * MIN);
    expect(checks(t).task).toBe(1);
    expect(t.records('task_check')[0]!.links).toContain('T1');
  });

  it('nothing moves: the quiet is told too', async () => {
    const t = await world({ ...quiet, taskCheckMs: LONG });
    await t.w.tick(60 * MIN);
    await t.w.tick(60 * MIN);
    expect(checks(t).quiet).toBe(0);
    await t.read();
    expect(t.update({ checking: true }).ok).toBe(true);
    await t.answer();
    await t.w.tick(MIN);
    await t.w.tick(31 * MIN);
    expect(checks(t).quiet).toBe(1);
  });
});

it('what the Router reads: the report as sent, the reminder, and where the Flag stands', async () => {
  const t = await world();
  await t.busy();
  const seq = t.report();
  const words = (tool: string, args: unknown) => {
    const result = t.call(tool, args);
    expect(result).toMatchObject({ ok: true });
    return result.ok ? result.text : '';
  };
  const read = () => words('read', { id: 'F1' });
  const listed = () => words('list', { what: 'flags' });
  // Not read yet: the Router is not told of it before its turn comes.
  expect(read()).not.toContain('E:' + seq);
  expect(listed()).not.toContain('reported');
  await t.answer();
  const parts = [words('read', { id: 'E:' + seq }), listed(), read()];
  expect(t.update({ checking: true }).ok).toBe(true);
  parts.push(listed());
  expect(t.update({ state: '还差第 3 步', blocking: false }).ok).toBe(true);
  parts.push(listed());
  await t.answer();
  await t.read('第 3 步也做了');
  await t.answer();
  parts.push(t.lastInput().split('\n').slice(1, -1).join('\n'));
  await expect(parts.join('\n\n----\n\n') + '\n').toMatchFileSnapshot('./messages/flag-handled.txt');
});
