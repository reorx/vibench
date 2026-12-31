import { asc, eq } from 'drizzle-orm';
import { describe, expect, it } from '@vibench/test-kit';
import type { Seen } from '@vibench/sessions';
import { claude } from '@vibench/sessions/testing';
import type { AcceptancePage } from '../src/index.ts';
import { pageLook, type SubmittedPage, unmatched } from '../src/files/page-checks.ts';
import { crdArtifacts } from '../src/schema.ts';
import { item, pageOf, submitPage } from './support/pages.ts';
import { CWD, reviewWorld, type ReviewWorld } from './support/reviews.ts';

// Point 11 of kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md, criteria 16 to 18: a
// picture nobody opened since it last changed and a text no tool put out. The Worker hears of both as it submits.
// Only unopened pictures are marked on the page and reported to the Router. That whatever is not sure gets no mark,
// for any page and any record, is in page-checks.property.test.ts; what the sessions package finds, in its own tests.

const T0 = '2026-12-01T10:00:00.000Z';
const T1 = '2026-12-01T10:01:00.000Z';
const T2 = '2026-12-01T10:02:00.000Z';
const TEXT = '不知道 claude 有没有更新成功，请稍后再检查一次';

const submitted = (page: AcceptancePage, changedAt: Record<string, string> = {}): SubmittedPage => ({
  page,
  path: '/w/shots/result.acceptance.json',
  changedAt,
});
const texts = (...all: string[]) =>
  pageLook(submitted(pageOf(...all.map((text, n) => item(`C${n + 2}`, 'done', { now: { text } }))))).texts;

describe('what is looked for', () => {
  it('the pictures by when each last changed, and nothing on the page’s own file', () => {
    const page = pageOf(item('C2', 'done', { before: { image: 'b.png' }, now: { image: 'n.png' } }));
    expect(pageLook(submitted(page, { 'c1-now.png': T2, 'b.png': T1, 'n.png': T2 }))).toEqual({
      changed: [T2, T1, T2],
      texts: [],
      except: ['result.acceptance.json'],
    });
    expect(pageLook(submitted(pageOf()))).toEqual({
      changed: [],
      texts: [],
      except: ['result.acceptance.json'],
    });
  });

  it('a text by its lines, without what a Worker puts around them', () => {
    expect(texts('  “检查更新失败，请稍后再试”\n\n- 连不上 GitHub …… 已停止\n$ vibench status --json\n———\n')).toEqual([
      ['检查更新失败，请稍后再试', '连不上 GitHub', '已停止', 'vibench status --json'],
    ]);
  });

  it('no text of fewer than 12 characters, a Latin letter counting as half', () => {
    expect(texts('一二三四五六七八九十一', 'abcdefghijklmnopqrstuvw', '一二三四五六 \n  七八九十一二')).toEqual([
      ['一二三四五六', '七八九十一二'],
    ]);
  });
});

describe('what is marked', () => {
  const page = pageOf(
    item('C2', 'done', { before: { image: 'b.png' }, now: { image: 'n.png' } }),
    item('C3', 'needs_user', { before: { text: TEXT }, now: { text: TEXT + '。' } }),
  );
  const whole = submitted(page, { 'c1-now.png': T1, 'b.png': T1, 'n.png': T1 });
  const opened = (...names: [string, string][]) =>
    names.map(([name, at]) => ({ path: name.startsWith('/') ? name : `/w/shots/${name}`, at }));
  const seen = (over: Partial<Seen>): Seen => ({ pictures: [], copied: [], missing: [], ...over });

  it('a picture opened before it last changed, or not at all; not one opened after', () => {
    const pictures = opened(['c1-now.png', T2], ['b.png', T0], ['b.png', T1]);
    expect(unmatched(whole, seen({ pictures }))).toEqual([{ item: 'C2', side: 'now', kind: 'image' }]);
    expect(unmatched(whole, seen({ pictures: opened(['b.png', T0]) }))).toEqual([
      { item: 'C1', side: 'now', kind: 'image' },
      { item: 'C2', side: 'before', kind: 'image' },
      { item: 'C2', side: 'now', kind: 'image' },
    ]);
  });

  it('none once another picture was looked at after it changed: it may have shown this one', () => {
    for (const other of [{ path: '/tmp/contact-sheet.png', at: T2 }, { at: T2 }])
      expect(unmatched(whole, seen({ pictures: [other] }))).toEqual([]);
    expect(unmatched(whole, seen({ pictures: [{ path: '/tmp/contact-sheet.png', at: T0 }] }))).toHaveLength(3);
  });

  it('none of one copied or cropped once a picture was looked at before that: it may be made from it', () => {
    const at = (path: string, time: string) =>
      unmatched(whole, seen({ pictures: opened([path, time]), copied: [0, 2] })).map(({ item, side }) => item + side);
    expect(at('/tmp/whole-screen.png', T0)).toEqual(['C2before']);
    // As codex did: looked at now.png, copied it to before.png, took now.png again.
    expect(at('b.png', T0)).toEqual(['C2before']);
    // One of several cropped at once, looked at after: it shows only itself.
    expect(at('n.png', T2)).toEqual(['C1now', 'C2before']);
  });

  it('a text that was not found, each side by itself', () => {
    const pictures = [{ at: T2 }];
    expect(unmatched(whole, seen({ pictures, missing: [1] }))).toEqual([{ item: 'C3', side: 'now', kind: 'text' }]);
    expect(unmatched(whole, seen({ pictures, missing: [0, 1] }))).toHaveLength(2);
  });

  it('nothing when it cannot be told, nor a picture whose time the device did not give', () => {
    expect(unmatched(whole, undefined)).toEqual([]);
    expect(unmatched(submitted(page), seen({}))).toEqual([]);
  });
});

// ---- the way through the Coordinator ----

const PAGE = pageOf(item('C5', 'needs_user', { now: { text: TEXT } }));
/** The pictures last changed when the world's clock began. */
async function world() {
  const t = await reviewWorld({ task: true });
  t.device.modified.set(CWD + 'c1-now.png', T0);
  return t;
}
async function submit(t: ReviewWorld, page = PAGE, sessionId = t.session()) {
  const result = await submitPage(t, page, { sessionId });
  expect(result).toMatchObject({ ok: true });
  return result.ok ? result.text : '';
}
let calls = 0;
const call = (name: string, input: Record<string, unknown>, result: string) => {
  const id = `toolu_${++calls}`;
  return [claude.toolCall(id, name, input), claude.toolResult(id, result)];
};
const does = async (t: ReviewWorld, events: ReturnType<typeof call>, sessionId = t.session()) => {
  t.w.device.emitAll(sessionId, events);
  await t.w.settle();
};
const opens = (t: ReviewWorld, name = 'c1-now.png', sessionId?: string) =>
  does(t, call('Read', { file_path: CWD + name }, '[image]'), sessionId);
const prints = (t: ReviewWorld, text = TEXT) => does(t, call('Bash', { command: 'pnpm shot' }, `状态：${text}\n`));
const marks = (t: ReviewWorld, key = 'A1-1') => t.w.coordinators.artifactPage(t.id, key)!.unmatched;
const PICTURE = { item: 'C1', side: 'now', kind: 'image' };
const WORDS = { item: 'C5', side: 'now', kind: 'text' };
const NUDGE = [
  'Not opened since it last changed: c1-now.png. Open it, and submit again if anything is off.',
  'The page tells the user which pictures are still unopened when your turn ends.',
  'Not found in what your session printed or read: the text of C5. Only you get this reminder. Your own explanations need no source. For quotes, check the original output and resubmit if it differs. Output from a command that mentions the page file name does not count.',
].join('\n');

describe('a page whose picture was not opened and whose text was made up', () => {
  it('the Worker hears it as it submits; once it has looked, nothing is said or marked', async () => {
    const t = await world();
    expect(await submit(t)).toContain(NUDGE);
    await opens(t);
    await prints(t);
    expect(await submit(t)).toBe(
      'A1-1. Refer to it by this ID in your reply.\nThe page has 1 done, 1 for the user to judge (C5).',
    );
    await t.reply('Done.');
    expect(marks(t)).toEqual([]);
    await t.answer();
    expect(t.w.batches(t.id).at(-1)!.text).not.toContain('The page tells the user that');
  });

  it('looked at after it was submitted, without submitting again: nothing is marked', async () => {
    const t = await world();
    await submit(t);
    await opens(t);
    await prints(t);
    await t.reply('Done.');
    expect(marks(t)).toEqual([]);
  });

  it('a missing quote alone is mentioned only to the submitting Worker, even when the page is read again', async () => {
    const t = await world();
    await opens(t);
    const submitted = await submit(t);
    expect(submitted).toContain('Not found in what your session printed or read: the text of C5');
    expect(submitted).not.toContain('The page tells the user');
    await t.reply('Done.');
    expect(marks(t)).toEqual([WORDS]);
    const read = t.w.call(t.id, 'read', { id: 'A1-1' });
    expect(read.ok).toBe(true);
    for (const text of [t.router.unplayed().at(-1)!.text, read.ok && read.text]) {
      expect(text).toContain('C5 for the user to judge (text)');
      expect(text).not.toContain('The page tells the user');
      expect(text).not.toContain('the text of C5');
    }
  });

  it('keeps both checks but tells the Router only about the picture, now and when it reads the page', async () => {
    const t = await world();
    await submit(t);
    expect(marks(t)).toEqual([]);
    await t.reply('Done.');
    expect(marks(t)).toEqual([PICTURE, WORDS]);
    const told = 'The page tells the user that its Workers did not open the picture of C1 after it last changed.';
    expect(t.router.unplayed().at(-1)!.text).toContain(`  ${told}\n`);
    const read = t.w.call(t.id, 'read', { id: 'A1-1' });
    expect(read.ok && read.text).toContain(told);
    // As it was at the end of the turn, whatever is opened later.
    await opens(t);
    await t.w.tick();
    expect(marks(t)).toEqual([PICTURE, WORDS]);
  });

  it('a turn that was interrupted settles it too', async () => {
    const t = await world();
    await submit(t);
    await t.reply('', { end: 'interrupted' });
    expect(marks(t)).toEqual([PICTURE, WORDS]);
  });

  it('settled also while the device cannot be reached for the files of the reply', async () => {
    const t = await world();
    await submit(t);
    t.device.fail('stat', 'unreachable');
    await t.reply('See /work/app/notes.md');
    expect(t.turnEnds().at(-1)!.filesCheckedAt).toBeNull();
    expect(marks(t)).toEqual([PICTURE, WORDS]);
    expect(t.router.unplayed().at(-1)!.text).toContain('did not open the picture of C1');
    // Tried again later: the files are looked up, the marks stay as they were settled.
    await opens(t);
    await t.w.tick(10 * 60_000);
    expect(t.turnEnds().at(-1)!.filesCheckedAt).not.toBeNull();
    expect(marks(t)).toEqual([PICTURE, WORDS]);
  });

  it('each version a turn submitted has its own', async () => {
    const t = await world();
    await submit(t);
    await opens(t);
    await submit(t, { ...PAGE, summary: '改过一次。还没有发布。' });
    await t.reply('Done.');
    expect([marks(t, 'A1-1'), marks(t, 'A1-2')]).toEqual([[WORDS], [WORDS]]);
    await does(t, []);
    t.w.say(t.id, 'Shorter.');
    await t.answer();
    t.w.call(t.id, 'message_worker', { name: 'notes', message: 'Shorter.' });
    await t.w.settle();
    // Another picture under the same name.
    t.device.modified.set(CWD + 'c1-now.png', T2);
    await submit(t, pageOf());
    await t.reply('Done again.');
    expect(marks(t, 'A1-3')).toEqual([PICTURE]);
    expect(marks(t, 'A1-2')).toEqual([WORDS]);
  });
});

describe('nothing is marked', () => {
  it('once another Agent did a part of the work', async () => {
    const t = await world();
    await does(t, call('Agent', { description: 'Take the pictures', prompt: 'p' }, 'Done, all look right.'));
    expect(await submit(t)).not.toContain('Not ');
    await t.reply('Done.');
    expect(marks(t)).toEqual([]);
  });

  it('for what one Worker opened when another submits the page again', async () => {
    const t = await world();
    await opens(t);
    await prints(t);
    await submit(t);
    await t.reply('Done.');
    const { w, id } = t;
    expect(w.call(id, 'open_worker', { name: 'checker', role: 'verify', task: 'T1', message: 'Check it.' })).toMatchObject({ ok: true });
    const sessionId = w.coordinators.worker(id, 'checker')!.sessions[0]!.sessionId;
    await w.started(id, { sessionId });
    const said = await submit(t, { ...PAGE, summary: '验过了。还没有发布。' }, sessionId);
    expect(said).toContain('A1-2');
    expect(said).not.toContain('Not ');
    await w.turn(id, { sessionId, reply: 'It holds.' });
    expect(marks(t, 'A1-2')).toEqual([]);
  });

  it('on a page from before the checks, nor on another file', async () => {
    const t = await world();
    await t.submit('notes.md');
    await submit(t);
    t.w.db.update(crdArtifacts).set({ pageChecks: null }).run();
    await t.reply('Done.');
    expect(marks(t, 'A2-1')).toEqual([]);
    const rows = t.w.db.select().from(crdArtifacts).where(eq(crdArtifacts.coordinatorId, t.id)).orderBy(asc(crdArtifacts.n)).all();
    expect(rows.map((row) => row.pageChecks)).toEqual([null, null]);
  });
});
