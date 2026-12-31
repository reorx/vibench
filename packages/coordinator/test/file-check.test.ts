import { describe, expect, it } from '@vibench/test-kit';
import { claude } from '@vibench/sessions/testing';
import { eq } from 'drizzle-orm';
import { fileCheckOf } from '../src/clocks/file-check.ts';
import { DEFAULT_WORK_HOURS } from '../src/clocks/work-hours.ts';
import { routerBrief } from '../src/composer/brief.ts';
import { makeCtx } from '../src/context.ts';
import { crdNotices } from '../src/schema.ts';
import type { AcceptancePage, FileCheckContent } from '../src/types.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { item, pageOf, pictureNames, PLAN, planPageOf, png } from './support/pages.ts';
import { ScriptedRouter } from './support/scripted-router.ts';
import { seam, type WorldOptions } from './support/world.ts';

// The look at the files submitted for the user that they have not opened (kb/plans/2026-12-25-unreviewed-artifacts,
// acceptance criteria 7 to 10): the rule alone, then through the whole package. For any files: file-check.property.test.ts.

const MIN = 60_000;
const HOUR = 60 * MIN;
const FAR = 100_000 * MIN;
/** The working hours are 9 to 13 and 15 to 23 there. */
const T0 = '2026-12-01T10:00:00.000Z';
const at = (hours: number) => new Date(Date.parse(T0) + hours * HOUR).toISOString();

type Row = Parameters<typeof fileCheckOf>[0][number];
type Review = Parameters<typeof fileCheckOf>[1][number];

describe('what a look at the files finds', () => {
  const limits = { fileCheckMs: HOUR, workHours: DEFAULT_WORK_HOURS, timeZone: 'UTC' };
  const file = (n: number, version = 1, more: Partial<Row> = {}): Row => ({
    n,
    version,
    page: { items: [] },
    kind: null,
    forUser: null,
    openedAt: null,
    clearedAt: null,
    checkListedAt: null,
    createdAt: at(-20),
    ...more,
  });
  /** At 15:00, when two hours of break are over. */
  const found = (files: Row[], reviews: Review[] = []) =>
    fileCheckOf(files, reviews, at(5), limits).map(({ file: { n, version }, dealt }) => [n, version, dealt]);

  it('one submitted an hour of working time ago, not one submitted since', () => {
    expect(found([file(1, 1, { createdAt: at(2) }), file(2, 1, { createdAt: at(2.1) })])).toEqual([[1, 1, null]]);
  });

  it('not one that was opened, cleared or listed, nor one that was not submitted for the user', () => {
    expect(
      found([
        file(1, 1, { openedAt: at(-19) }),
        file(2, 1, { clearedAt: at(-1) }),
        file(3, 1, { checkListedAt: at(-1) }),
        file(4, 1, { page: null }),
        file(5, 1, { page: null, forUser: '按钮的文字' }),
      ]),
    ).toEqual([[5, 1, null]]);
  });

  it('only by its latest version: an earlier one says nothing of it', () => {
    expect(
      found([
        ...[file(1, 1), file(1, 2, { openedAt: at(-1) })],
        ...[file(2, 1, { openedAt: at(-1) }), file(2, 2)],
        ...[file(3, 1, { checkListedAt: at(-10) }), file(3, 2)],
        ...[file(4, 1), file(4, 2, { createdAt: at(4.9) })],
      ]),
    ).toEqual([
      [2, 2, null],
      [3, 2, null],
    ]);
  });

  it('not one that waits for the user, that they shelved or that the Router took back, whichever version that was', () => {
    for (const state of ['waiting', 'shelved', 'withdrawn'] as const)
      for (const version of [1, 2]) expect(found([file(1), file(1, 2)], [{ n: 1, state, version }]), state).toEqual([]);
  });

  it('a new version of one the user dealt with, and which they did; not the version they dealt with', () => {
    for (const state of ['lgtm', 'read', 'comments'] as const) {
      expect(found([file(1), file(1, 2)], [{ n: 1, state, version: 1 }])).toEqual([[1, 2, { state, version: 1 }]]);
      expect(found([file(1), file(1, 2)], [{ n: 1, state, version: 2 }])).toEqual([]);
    }
  });
});

const CWD = '/work/app/';

/** A Coordinator opened at T0 whose Router has answered and whose Worker has T1. The other clocks are far away. */
async function world(options: WorldOptions = {}) {
  const scripted = new ScriptedRouter();
  const device = new FakeDeviceFiles();
  const w = await seam(
    {
      ...{ clockEveryMs: 0, idleRemindMs: FAR, conversationIdleMs: FAR, quietMs: FAR, questionRemindMs: FAR },
      ...{ stallSilentMs: FAR, stallTurnMs: FAR, waitCheckMs: FAR, taskCheckMs: FAR, flagCheckMs: FAR },
      ...{ deviceFiles: device, files: new FakeFiles(), deviceHome: '/home' },
      ...options,
    },
    scripted,
  );
  const id = w.create();
  w.say(id, 'Start');
  await w.settle();
  /** The Router reads what it was sent, says that and does nothing. */
  const answer = async (reply = 'done') => {
    while (w.attempts(id).some((attempt) => attempt.endedAt === null)) {
      scripted.play({ end: { replied: reply } });
      await w.settle();
    }
  };
  await answer();
  const call = (tool: string, args: unknown) => {
    const result = w.call(id, tool, args);
    expect(result).toMatchObject({ ok: true });
    return result.ok ? result.text : '';
  };
  call('create_task', { title: 'Build', content: 'Build it.' });
  call('open_worker', { name: 'builder', message: 'Build it.', task: 'T1' });
  await w.settle();
  const sessionId = w.coordinators.worker(id, 'builder')!.sessions.at(-1)!.sessionId;
  await w.started(id, { sessionId });
  await w.settle();
  const inputs = [w.inputs(id, sessionId).at(-1)!.inputId];
  w.device.emitAll(sessionId, claude.turn({ inputs, reply: 'Built.' }));
  await w.settle();
  await answer();
  /** The Worker submits it, new or as the next version. Returns the version's ID. */
  const submit = async (path: string, more: { title?: string; for_user?: string } = {}) => {
    if (!device.disk.has(CWD + path)) device.write(CWD + path, `# ${path} ${Math.random()}`);
    const args = { ...(!path.endsWith('.json') && { kind: 'other' }), path, title: path, ...more };
    const result = await w.coordinators.callToolAsync({ coordinatorId: id, sessionId }, 'submit_artifact', args);
    expect(result).toMatchObject({ ok: true });
    return /^A\d+-\d+/.exec(result.ok ? result.text : '')![0];
  };
  let made = 0;
  /** An acceptance page or a plan page, under the name of its kind unless another is given. */
  const page = async (content: AcceptancePage, name = 'page') => {
    if (content.plan) device.write(content.plan, '# The plan');
    for (const picture of pictureNames(content)) device.disk.set(CWD + picture, png(picture));
    const path = `${name}.${content.plan ? 'plan' : 'acceptance'}.json`;
    device.write(CWD + path, JSON.stringify({ ...content, summary: `${content.summary}${++made}` }));
    return submit(path);
  };
  const file = async (path: string, for_user?: string) => {
    device.write(CWD + path, `# ${path} ${++made}`);
    return submit(path, for_user === undefined ? {} : { for_user });
  };
  const open = (key: string) => {
    const [n, version] = key.slice(1).split('-').map(Number);
    return w.coordinators.markArtifactOpened(id, n!, version!);
  };
  /** To that many hours after T0, with a round at every half hour; the Router answers what it gets unless told not to. */
  const until = async (hours: number, { busy = false } = {}) => {
    const end = Date.parse(at(hours));
    while (w.clock.at < end) {
      const next = (Math.floor(w.clock.at / (HOUR / 2)) + 1) * (HOUR / 2);
      await w.tick(Math.min(next, end) - w.clock.at);
      if (!busy) await answer();
    }
  };
  const records = () =>
    w
      .thread(id)
      .filter((entry) => entry.content.event === 'file_check')
      .map((entry) => ({ ...entry, content: entry.content as unknown as FileCheckContent }));
  return {
    ...{ w, id, device, answer, call, submit, page, file, open, until, records },
    /** Every record: when, in hours after T0, and the files in it. */
    told: () =>
      records().map((entry) => [
        (Date.parse(entry.at) - Date.parse(T0)) / HOUR,
        entry.content.files.map((f) => f.id).join(' '),
      ]),
  };
}

const plain = pageOf();

// One Router: that the harness does the same is both.test.ts.
describe('the check of the files', () => {
  it('7: a file for the user is told at the first look an hour of working time after it came, once, with what it is', async () => {
    const t = await world();
    await t.until(0.5);
    await t.page(pageOf(item('C2', 'needs_user'), item('C3', 'not_done'), item('C4', 'not_checked')));
    await t.page(planPageOf());
    await t.file('shots.md', '按钮的文字');
    await t.file('notes.md');
    await t.until(2, { busy: true });
    // At 11 they were half an hour old.
    expect(t.records()).toMatchObject([
      {
        at: at(2),
        kind: 'system.event',
        from: 'system',
        to: null,
        expects: 'act',
        links: ['A1-1', 'A2-1', 'A3-1'],
        content: {
          event: 'file_check',
          everyMs: HOUR,
          files: [
            {
              id: 'A1-1',
              page: { kind: 'acceptance', needs_user: 1, not_done: 1, not_checked: 1, done: 1 },
              task: { id: 'T1', status: 'doing' },
              submittedAt: at(0.5),
              dealt: null,
            },
            { id: 'A2-1', page: { kind: 'plan', planned: 1, needs_user: 0 } },
            { id: 'A3-1', page: null },
          ],
        },
      },
    ]);
    const { text } = t.w.attempts(t.id).at(-1)!;
    expect(text).toContain('- A1-1 · acceptance page · T1 (doing) · 1 item for the user to judge');
    expect(text).toContain('Call request_review for each one the user should see.');
    await t.until(48);
    expect(t.told()).toEqual([[2, 'A1-1 A2-1 A3-1']]);
  });

  it('9: neither the break nor the night is looked at or counted', async () => {
    const t = await world();
    await t.until(2.5);
    await t.page(plain, 'noon');
    await t.until(12.5);
    await t.page(plain, 'evening');
    await t.until(48);
    // Half an hour before the break and half an hour after it; half an hour before the night, and until 10.
    expect(t.told()).toEqual([
      [6, 'A1-1'],
      [24, 'A2-1'],
    ]);
  });

  it('8: not one opened, waiting, shelved or withdrawn; nothing to tell, no record, and the Router is left alone', async () => {
    const t = await world();
    for (const name of ['opened', 'asked', 'shelved', 'withdrawn'])
      await t.page(name === 'shelved' ? planPageOf() : plain, name);
    expect(t.open('A1-1')).toBe(true);
    t.call('request_review', { artifacts: ['A2-1', 'A3-1', 'A4-1'] });
    t.call('withdraw_review', { artifacts: ['A4-1'], reason: 'Settled in the chat.' });
    t.w.coordinators.say(t.id, '', { review: [{ artifact: 'A3-1', verdict: 'shelved' }] });
    await t.w.settle();
    await t.answer();
    // What they shelved goes along with the next thing for the Router: here nothing comes.
    const batches = t.w.batches(t.id).length;
    await t.until(12);
    expect(t.records()).toEqual([]);
    expect(t.w.batches(t.id)).toHaveLength(batches);
  });

  it.each(['lgtm', 'read'] as const)('8: a new version is told again, carrying the previous %s', async (verdict) => {
    const accepted = verdict === 'read' ? plain : planPageOf();
    const t = await world();
    await t.page(plain, 'told');
    await t.page(accepted, 'approved');
    t.open('A2-1');
    t.call('request_review', { artifacts: ['A2-1'] });
    t.w.coordinators.say(t.id, '', { review: [{ artifact: 'A2-1', verdict }] });
    await t.until(1);
    expect(t.told()).toEqual([[1, 'A1-1']]);
    await t.page(plain, 'told');
    await t.page(accepted, 'approved');
    await t.until(1.5);
    // Opening an old version is not opening the new one.
    t.open('A1-1');
    await t.until(12);
    expect(t.told()).toEqual([
      [1, 'A1-1'],
      [2, 'A1-2 A2-2'],
    ]);
    expect(t.records()[1]!.content.files.map(({ dealt }) => dealt)).toEqual([null, { id: 'A2-1', state: verdict }]);
  });

  it('a Coordinator reopened counts from there', async () => {
    const t = await world();
    await t.page(plain);
    t.w.coordinators.end(t.id);
    await t.until(24.5);
    t.w.coordinators.reopen(t.id);
    await t.w.settle();
    await t.until(25, { busy: true });
    expect(t.told()).toEqual([]);
    await t.until(25.5, { busy: true });
    expect(t.told()).toEqual([[25.5, 'A1-1']]);
  });

  it('9: another span in the file holds from the next reading of it on, that of the Flags changes nothing; never the Router’s to set', async () => {
    const t = await world({ flagCheckMs: undefined });
    t.w.host.agentCatalog = () => ({ claude: { sonnet: [] }, codex: false });
    const reload = async (settings: string) => {
      t.device.write('/home/.agents/coordinator.yaml', `coordinator: {models: [sonnet], ${settings}}`);
      return t.w.coordinators.reloadPreference(t.id);
    };
    await reload('checks: {flag_every: 24h}');
    await t.page(plain, 'one');
    await t.until(1);
    expect(t.told()).toEqual([[1, 'A1-1']]);
    await reload('checks: {file_every: 30m}');
    await t.page(plain, 'two');
    await t.until(1.5);
    expect(t.told().at(-1)).toEqual([1.5, 'A2-1']);
    expect(t.records().at(-1)!.content.everyMs).toBe(30 * MIN);
    await reload('work_hours: []');
    await t.page(plain, 'three');
    await t.until(48);
    expect(t.told()).toHaveLength(2);
    await expect(reload('checks: {file_every: 10m}')).rejects.toThrow('coordinator.checks.file_every');
    const caller = { coordinatorId: t.id, sessionId: t.w.current(t.id) };
    const set = await t.w.coordinators.callToolAsync(caller, 'set_preference', {
      router: { checks: { file_every: '2h' } },
    });
    expect(set).toMatchObject({ ok: false });
  });

  it('10: what the Router says to it is no notice, even with nothing left to do', async () => {
    const t = await world();
    await t.page(plain);
    t.call('set_task_status', { id: 'T1', status: 'done', approval_entry: 'E:1' });
    const notices = () => t.w.db.select().from(crdNotices).where(eq(crdNotices.coordinatorId, t.id)).all();
    const before = notices();
    await t.until(1, { busy: true });
    expect(t.told()).toEqual([[1, 'A1-1']]);
    await t.answer('A1-1 follows the plan the user approved, so it only stays marked.');
    expect(t.w.thread(t.id).at(-1)!.kind).toBe('router.turn_end');
    expect(notices()).toEqual(before);
  });
});

it('10: stirs nothing: the quiet goes on with its own count', async () => {
  const quiets = async (fileCheckMs: number) => {
    const t = await world({ quietMs: 2 * HOUR, fileCheckMs });
    // One file for every look while the quiet counts.
    for (let n = 1; n <= 9; n++) {
      await t.page(plain, `page-${n}`);
      await t.until(n);
    }
    return {
      length: t.records().length,
      counts: t.w.thread(t.id).flatMap(({ content }) => (content.event === 'quiet' ? [content.count] : [])),
    };
  };
  const alone = await quiets(FAR);
  const both = await quiets(HOUR);
  expect(alone.length).toBe(0);
  expect(alone.counts.length).toBeGreaterThan(0);
  expect(both.length).toBeGreaterThan(3);
  expect(both.counts).toEqual(alone.counts);
});

it('a new Router session is not told of an old one', async () => {
  const t = await world();
  await t.page(plain);
  await t.until(1);
  expect(t.told()).toHaveLength(1);
  expect(routerBrief(makeCtx(t.w.host), t.w.db, t.w.coordinator(t.id))).not.toContain('File check');
});

it('the plan of a plan page does not count as a file of its own', async () => {
  const t = await world();
  await t.page(planPageOf());
  expect(t.device.disk.has(PLAN)).toBe(true);
  await t.until(1);
  expect(t.told()).toEqual([[1, 'A1-1']]);
});
