import { describe, expect, it } from '@vibench/test-kit';
import { submitArtifactText } from '@vibench/prompts';
import type { AcceptancePage } from '../src/index.ts';
import { NAME } from './support/direct.ts';
import { item, pageOf, planPageOf, png, submitPage } from './support/pages.ts';
import { CWD, reviewWorld, type ReviewWorld } from './support/reviews.ts';

// Acceptance pages (kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md), criteria 6
// to 13 as far as the Coordinator goes: submitting one, what the Router reads of it, what the user writes on an
// item, the next version, whose page it is and who checked it. The format is in acceptance-page.property.test.ts.

const WORDING = item('C5', 'needs_user', { title: '我自己加的两句提示，请看措辞', now: { text: '不知道有没有成功' } });
const ORDER = item('C7', 'needs_user', { title: '两个按钮的先后' });
const UNCHECKED = item('C6', 'not_checked', { title: '没有对真实的 Agent 做过更新' });
const PAIR = item('C2', 'done', {
  title: '版本旁写明有没有新版本',
  before: { image: 'b.png' },
  now: { image: 'n.png' },
});

async function submitted(t: ReviewWorld, page: AcceptancePage, options: Parameters<typeof submitPage>[2] = {}) {
  const result = await submitPage(t, page, options);
  expect(result).toMatchObject({ ok: true });
  const text = result.ok ? result.text : '';
  return { text, key: /^A\d+-\d+/.exec(text)![0] };
}

const without = (page: AcceptancePage, id: string): AcceptancePage => ({
  ...page,
  items: page.items.filter((each) => each.id !== id),
});
const read = (t: ReviewWorld, key: string) => t.w.coordinators.artifactPage(t.id, key)!;
const onItem = (to: string, item: string, text: string) => ({ to, item, text });

/** A second Worker on the Task whose check is independent. */
async function checker(t: ReviewWorld, task = 'T1') {
  const { w, id } = t;
  expect(w.call(id, 'open_worker', { name: 'checker', role: 'verify', task, message: 'Check it.' })).toMatchObject({
    ok: true,
  });
  const sessionId = w.coordinators.worker(id, 'checker')!.sessions[0]!.sessionId;
  await w.started(id, { sessionId });
  return {
    sessionId,
    reply: async (reply: string) => {
      await w.turn(id, { sessionId, reply });
      return t.turnEnds().at(-1)!.seq;
    },
  };
}

describe('submitting a page', () => {
  it('takes the sample in the tool’s description', async () => {
    const t = await reviewWorld();
    const sample = /^\{"format"[^]*?\]\}$/m.exec(submitArtifactText)![0];
    await submitted(t, JSON.parse(sample) as AcceptancePage);
  });

  it('takes it with its pictures as one Artifact and says how many items there are of each result', async () => {
    const t = await reviewWorld({ task: true });
    const { key, text } = await submitted(t, pageOf(PAIR, WORDING, UNCHECKED));
    expect(key).toBe('A1-1');
    expect(text).toContain('The page has 2 done, 1 not checked (C6), 1 for the user to judge (C5).');
    const artifacts = t.w.coordinators.artifacts(t.id);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({ forUser: WORDING.title, title: '能看到新版本' });
    expect(artifacts[0]!.files.map((file) => file.path).sort()).toEqual(['b.png', 'c1-now.png', 'n.png']);
    expect(read(t, key).page).toEqual(pageOf(PAIR, WORDING, UNCHECKED));
  });

  it('refuses it with everything that is wrong, a line each, and takes it once that is changed', async () => {
    const t = await reviewWorld();
    const long = '长'.repeat(41);
    const broken = { ...pageOf(item('C2', 'done', { title: long }), item('C3', 'needs_user')), format: 2 };
    delete broken.items[2]!.note;
    const refused = await submitPage(t, broken, { pictures: [] });
    expect(refused).toMatchObject({ ok: false });
    const reason = refused.ok ? '' : refused.reason;
    expect(reason.split('\n')).toEqual([
      'The page was not submitted. Change these and submit again:',
      '- format must be 1.',
      '- C2 title has 41 characters, at most 40, a Latin letter counting as half. Say it shorter.',
      '- C3 note is missing. Say why you chose it.',
      '- C1 now names c1-now.png, which is not in the page’s directory.',
    ]);
    expect(t.w.coordinators.artifacts(t.id)).toEqual([]);
    expect((await submitted(t, pageOf(item('C2', 'done')))).key).toBe('A1-1');
  });

  it('refuses a file that is no picture, and for_user when no item is flagged', async () => {
    const t = await reviewWorld();
    const page = pageOf(UNCHECKED);
    t.device.write(CWD + 'c1-now.png', 'not a picture');
    expect(await submitPage(t, page, { pictures: [] })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('- C1 now names c1-now.png, which cannot be read as a picture.'),
    });
    expect(await submitPage(t, page, { for_user: '看措辞' })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('- for_user is set, but no item is needs_user.'),
    });
    // Beside a flagged item it adds nothing: the page says it.
    await submitted(t, pageOf(WORDING), { for_user: '别的话' });
    expect(t.w.coordinators.artifacts(t.id)[0]!.forUser).toBe(WORDING.title);
  });

  it('the same bytes again in the turn are the same version; other JSON files are only files', async () => {
    const t = await reviewWorld();
    const first = await submitted(t, pageOf(WORDING));
    expect(await submitted(t, pageOf(WORDING))).toEqual(first);
    expect((await submitted(t, pageOf(UNCHECKED))).key).toBe('A1-2');
    const plain = await t.submit('data.json', {}, JSON.stringify(pageOf(WORDING)));
    expect(t.w.coordinators.artifacts(t.id).at(-1)).toMatchObject({ page: null, forUser: null });
    expect(t.w.coordinators.artifactPage(t.id, plain)).toBeUndefined();
  });

  it('a new picture under the same name is a new version of the page', async () => {
    const t = await reviewWorld();
    await submitted(t, pageOf(UNCHECKED));
    t.device.disk.set(CWD + 'c1-now.png', png('taken again'));
    expect(await submitPage(t, pageOf(UNCHECKED), { pictures: [] })).toMatchObject({
      ok: true,
      text: expect.stringContaining('A1-2'),
    });
  });

  it('the Router reads the page with the turn, and again by its ID', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(PAIR, WORDING, UNCHECKED));
    await t.reply('Done.', { inputs: [] });
    const lines = [
      'Acceptance page, for the user to judge: C5. 现在能看出有没有新版本。还没有发布。',
      '- C1 done (picture): Title of C1',
      '- C2 done (picture before, picture now): 版本旁写明有没有新版本',
      '- C5 for the user to judge (text): 我自己加的两句提示，请看措辞 · Why C5',
      '- C6 not checked: 没有对真实的 Agent 做过更新',
    ];
    const batch = t.router.unplayed()[0]!.text;
    for (const line of lines) expect(batch).toContain(line);
    // The words it shows stay in the file, and so does what the page already says is for the user.
    expect(batch).not.toContain('不知道有没有成功');
    expect(batch.split(WORDING.title)).toHaveLength(2);
    const again = t.w.call(t.id, 'read', { id: key });
    for (const line of lines) expect(again.ok && again.text).toContain(line);
  });

  it('keeps its words after the files were cleared', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(WORDING));
    t.w.client.prepare("update crd_artifacts set cleared_at = 'then'").run();
    expect(read(t, key).page).toEqual(pageOf(WORDING));
  });
});

describe('what the user writes on a page', () => {
  it('reaches the Router with the item, their words, and the flagged items they did not mention', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(PAIR, WORDING, ORDER));
    t.asked([key]);
    t.say({ refs: [onItem(key, 'C5', '短一点，$& {{x}}')] });
    await t.w.settle();
    const text = t.router.unplayed()[0]!.text;
    expect(text).toContain(`[System: comment on C5 of ${key}, “${WORDING.title}”]`);
    expect(text).toContain('短一点，$& {{x}}');
    expect(text).toContain(`[System: Not mentioned on ${key}: C7 “${ORDER.title}”, flagged for the user to judge.]`);
    expect(t.state(1)).toMatchObject({ state: 'comments', comments: 1 });
    expect(t.w.coordinators.artifactAnnotations(t.id, key)).toMatchObject([
      { quote: null, item: 'C5', text: '短一点，$& {{x}}' },
    ]);
    // What they add is counted together with what they said before.
    await t.answer();
    t.say({ refs: [onItem(key, 'C7', '反过来')] });
    await t.w.settle();
    expect(t.router.unplayed()[0]!.text).not.toContain('Not mentioned');
  });

  it('Read names what the page lists as not done, and mentions no item', async () => {
    const t = await reviewWorld({ task: true });
    const left = item('C8', 'not_done', { title: '手机上的样子' });
    const { key } = await submitted(t, pageOf(WORDING, left, UNCHECKED));
    t.asked([key]);
    t.markRead(key);
    await t.w.settle();
    const text = t.router.unplayed()[0]!.text;
    expect(text).toContain(`[System: Listed as not done on ${key}: C8 “手机上的样子”.]`);
    expect(text).not.toContain('Not mentioned');
    expect(t.waiting()).toEqual([]);
    // Words after Read leave nothing open either.
    await t.answer();
    t.say({ refs: [onItem(key, 'C1', '顺便换个颜色')] });
    await t.w.settle();
    expect(t.router.unplayed()[0]!.text).not.toContain('Not mentioned');
  });

  it('shelving says neither', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, planPageOf(item('C5', 'needs_user'), item('C8', 'left_out', { note: '以后' })));
    t.asked([key]);
    t.shelve(key, '过两天再看');
    await t.w.settle();
    const text = t.router.unplayed()[0]!.text;
    expect(text).toContain('过两天再看');
    expect(text).not.toMatch(/Not mentioned|Listed as not done/);
  });

  it('is refused on an item the version does not have, or on a file that is no page', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(WORDING));
    const next = await submitted(t, without(pageOf(WORDING, ORDER), 'C5'));
    const file = await t.submit('a.md');
    const count = t.thread().length;
    for (const ref of [onItem(key, 'C7', 'x'), onItem(next.key, 'C5', 'x'), onItem(file, 'C1', 'x')])
      expect(() => t.say({ refs: [ref] })).toThrow();
    expect(t.thread()).toHaveLength(count);
  });

  it('cancelled before the Router reads it, it was never said', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(WORDING));
    t.asked([key]);
    t.w.coordinators.cancelMessage(t.id, t.say({ refs: [onItem(key, 'C5', '短一点')] }));
    expect(t.waiting()).toEqual([[key]]);
    const next = await submitted(t, pageOf(WORDING, ORDER));
    expect(read(t, next.key).said).toEqual([]);
  });
});

describe('the version after', () => {
  const PAGE = pageOf(PAIR, WORDING);

  it('says what they said last time, by item, and on the whole page', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, PAGE);
    const seq = t.say({ refs: [onItem(key, 'C5', '短一点'), { to: key, text: '整体可以' }] });
    expect(read(t, key).said).toEqual([]);
    const next = await submitted(t, pageOf(PAIR, { ...WORDING, title: '一句提示' }));
    expect(next.text).not.toContain('commented');
    const { at } = t.entry(seq);
    expect(read(t, next.key).said).toEqual([
      {
        entry: seq,
        at,
        artifact: key,
        item: { id: 'C5', title: WORDING.title },
        missing: false,
        quote: null,
        file: null,
        text: '短一点',
        images: [],
        spot: null,
      },
      {
        entry: seq,
        at,
        artifact: key,
        item: null,
        missing: false,
        quote: null,
        file: null,
        spot: null,
        text: '整体可以',
        images: [],
      },
    ]);
  });

  it('without the item: the Worker is told, and the words stay with the title they were on', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, PAGE);
    t.say({ refs: [onItem(key, 'C5', '短一点'), onItem(key, 'C5', '也别用“不知道”')] });
    const next = await submitted(t, without(PAGE, 'C5'));
    expect(next.text.match(/The user commented on C5 in A1-1\. A1-2 has no C5\./g)).toHaveLength(1);
    expect(next.text).toContain('give it back the old one');
    expect(read(t, next.key).said).toMatchObject([
      { item: { id: 'C5', title: WORDING.title }, missing: true, text: '短一点' },
      { item: { id: 'C5' }, missing: true, text: '也别用“不知道”' },
    ]);
    const back = await submitted(t, pageOf(PAIR, WORDING, UNCHECKED));
    expect(back.text).not.toContain('commented');
    expect(read(t, back.key).said).toMatchObject([{ missing: false }, { missing: false }]);
  });

  it('without an item they have still to judge: the Worker is told in these words, once, and it is taken', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(PAIR, WORDING, ORDER));
    t.say({ refs: [onItem(key, 'C2', '图再大些')] });
    const one = await submitted(t, pageOf(PAIR, { ...WORDING, result: 'done' }, ORDER));
    expect(one.key).toBe('A1-2');
    expect(one.text).toContain(
      '\nC5 was for the user to judge in A1-1, and nothing they wrote on that page mentions it. Unless it no longer applies, keep it for them to judge under the same id and submit again.',
    );
    // It says so of the version before only: the Worker has read it.
    expect((await submitted(t, pageOf(PAIR, UNCHECKED, ORDER))).text).not.toContain('to judge in');
  });

  it('without several of them: all in one sentence', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, pageOf(PAIR, WORDING, ORDER));
    t.say({ refs: [onItem(key, 'C2', '图再大些')] });
    const both = await submitted(t, pageOf(PAIR));
    expect(both.text).toContain(
      '\nC5 and C7 were for the user to judge in A1-1, and nothing they wrote on that page mentions them. Unless they no longer apply, keep them for the user to judge under the same ids and submit again.',
    );
    const back = await submitted(t, pageOf(PAIR, WORDING, ORDER));
    expect(back.text).not.toContain('to judge in');
  });

  it('Read settles earlier comments until the user writes again', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, PAGE);
    t.say({ refs: [onItem(key, 'C5', '短一点')] });
    const second = await submitted(t, pageOf(PAIR, WORDING, UNCHECKED));
    t.asked([second.key]);
    t.markRead(second.key);
    const third = await submitted(t, PAGE);
    expect(read(t, third.key).said).toEqual([]);
    expect(third.text).not.toContain('to judge in');
    // The version they gave it to still shows what they had said before.
    expect(read(t, second.key).said).toMatchObject([{ text: '短一点' }]);
    t.asked([third.key]);
    t.say({ refs: [onItem(third.key, 'C2', '图再大些')] });
    const fourth = await submitted(t, pageOf(PAIR));
    expect(read(t, fourth.key).said).toMatchObject([{ text: '图再大些', item: { id: 'C2' } }]);
  });

  it('shelving settles nothing, with words or without: all they said is still there', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t, planPageOf(ORDER, item('C5', 'needs_user')));
    t.say({ refs: [onItem(key, 'C5', '短一点')] });
    const second = await submitted(t, planPageOf(item('C5', 'needs_user')));
    t.asked([second.key]);
    t.shelve(second.key, '过两天再看');
    const third = await submitted(t, planPageOf(ORDER, item('C5', 'needs_user')));
    expect(read(t, third.key).said).toMatchObject([{ text: '短一点' }, { text: '过两天再看', item: null }]);
    t.asked([third.key]);
    t.shelve(third.key);
    const fourth = await submitted(t, planPageOf(ORDER));
    expect(read(t, fourth.key).said).toMatchObject([{ text: '短一点' }, { text: '过两天再看' }]);
  });
});

it('the words around a page, as the Worker and the Router get them', async () => {
  const t = await reviewWorld({ task: true });
  const words: string[] = [];
  const refused = await submitPage(t, { summary: 'x', items: [{ id: 'C1', title: '看不见的', result: 'not_done' }] });
  words.push(refused.ok ? '' : refused.reason);
  const left = item('C8', 'not_done', { title: '手机上的样子' });
  const { key, text } = await submitted(t, pageOf(PAIR, WORDING, ORDER, left, UNCHECKED));
  words.push(text);
  /** The batch the Router has now, from here to the end of the entry. */
  const batch = (from: string) => {
    const { text } = t.router.unplayed()[0]!;
    expect(text).toContain(from);
    return text.slice(text.indexOf(from)).split('\n</entry-')[0]!;
  };
  /** Answers it, and what the program adds then. */
  const answerAll = async () => {
    while (t.router.unplayed().length) await t.answer();
  };
  await t.reply('做完了。', { inputs: [] });
  words.push(batch('Artifacts:').split('\nContext usage')[0]!);
  t.asked([key]);
  await answerAll();
  t.say({ refs: [onItem(key, 'C5', '短一点。')] }, '其他的可以。');
  await t.w.settle();
  words.push(batch('其他的可以。'));
  await answerAll();
  words.push((await submitted(t, pageOf(PAIR, { ...ORDER, result: 'done' }, left))).text);
  await t.reply('改好了。', { inputs: [] });
  await answerAll();
  t.asked(['A1-2']);
  t.markRead('A1-2');
  await t.w.settle();
  words.push(batch('[System: the user read'));
  await expect(words.join('\n\n---\n\n') + '\n').toMatchFileSnapshot('./messages/acceptance-page.txt');
});

describe('whose page it is, and who checked it', () => {
  it('a Task has the latest version of the page made for it, whoever submitted that', async () => {
    const t = await reviewWorld({ task: true });
    const page = () => t.w.coordinators.tasksWithNotes(t.id).map((task) => task.page);
    expect(page()).toEqual([null]);
    await t.submit('notes.md');
    expect(page()).toEqual([null]);
    await submitted(t, pageOf(WORDING));
    const check = await checker(t);
    const { key } = await submitted(t, pageOf(PAIR), { sessionId: check.sessionId });
    expect(key).toBe('A2-2');
    expect(page()).toEqual(['A2-2']);
  });

  it('revised for a new Task, once the first is done: both have its latest version, and that Task’s check counts', async () => {
    const t = await reviewWorld({ task: true });
    const { w, id } = t;
    await submitted(t, pageOf(PAIR));
    await t.reply('Done.', { inputs: [] });
    await t.answer();
    const done = { id: 'T1', status: 'done', approval_entry: 'E:' + t.turnEnds().at(-1)!.seq };
    expect(w.call(id, 'set_task_status', done)).toMatchObject({ ok: true });
    t.say({ refs: [onItem('A1-1', 'C2', '再短一点。')] });
    const shorter = { name: 'shorter', role: 'execute', message: 'See the comment.' };
    expect(
      w.call(id, 'open_worker', { ...shorter, new_task_title: 'Shorter', new_task_content: 'Make it shorter.' }),
    ).toMatchObject({ ok: true });
    const sessionId = w.coordinators.worker(id, 'shorter')!.sessions[0]!.sessionId;
    await w.started(id, { sessionId });
    const pages = () => w.coordinators.tasksWithNotes(id).map((task) => task.page);
    expect(pages()).toEqual(['A1-1', null]);
    const { key } = await submitted(t, pageOf(PAIR, WORDING), { sessionId });
    expect(key).toBe('A1-2');
    expect(pages()).toEqual(['A1-2', 'A1-2']);
    await w.turn(id, { sessionId, reply: 'Shorter now.' });
    const check = await checker(t, 'T2');
    const turn = await check.reply('The page holds.');
    await t.answer();
    t.asked([key]);
    expect(read(t, key).checked).toEqual({ by: 'independent', worker: 'checker', entry: turn });
    expect(read(t, 'A1-1').checked).toMatchObject({ by: 'self', worker: NAME });
  });

  const SELF = { by: 'self', worker: NAME };
  const INDEPENDENT = { by: 'independent', worker: 'checker' };

  it('the Worker’s own check: its turn, once that has ended', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(WORDING));
    expect(read(t, key).checked).toEqual({ ...SELF, entry: null });
    await t.reply('Done.', { inputs: [] });
    expect(read(t, key).checked).toEqual({ ...SELF, entry: t.turnEnds().at(-1)!.seq });
  });

  it('a page the independent Worker corrected is its own', async () => {
    const t = await reviewWorld({ task: true });
    await submitted(t, pageOf(WORDING));
    await t.reply('Done.', { inputs: [] });
    const check = await checker(t);
    const { key } = await submitted(t, pageOf(PAIR, WORDING), { sessionId: check.sessionId });
    const turn = await check.reply('One picture was wrong. Corrected.');
    expect(read(t, key).checked).toEqual({ ...INDEPENDENT, entry: turn });
    expect(read(t, 'A1-1').checked).toMatchObject(SELF);
  });

  it('checked independently before the user was asked, also once their Read made it done', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(WORDING));
    await t.reply('Done.', { inputs: [] });
    const check = await checker(t);
    const turn = await check.reply('The page holds.');
    expect(read(t, key).checked).toMatchObject(SELF);
    await t.answer();
    t.asked([key]);
    expect(read(t, key).checked).toEqual({ ...INDEPENDENT, entry: turn });
    const seq = t.markRead(key);
    await t.answer();
    const done = { id: 'T1', status: 'done', approval_entry: 'E:' + seq };
    expect(t.w.call(t.id, 'set_task_status', done)).toMatchObject({ ok: true });
    expect(read(t, key).checked).toEqual({ ...INDEPENDENT, entry: turn });
  });

  it('approved by the independent Worker’s turn, without the user', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(PAIR));
    await t.reply('Done.', { inputs: [] });
    const check = await checker(t);
    const turn = await check.reply('The page holds.');
    await t.answer();
    const done = { id: 'T1', status: 'done', approval_entry: 'E:' + turn };
    expect(t.w.call(t.id, 'set_task_status', done)).toMatchObject({ ok: true });
    expect(read(t, key).checked).toEqual({ ...INDEPENDENT, entry: turn });
  });

  it('also when the Worker only wrapped up after the check that approved it', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(PAIR));
    await t.reply('Done.', { inputs: [] });
    const check = await checker(t);
    const turn = await check.reply('The page holds.');
    await t.answer();
    expect(t.w.call(t.id, 'message_worker', { name: NAME, message: 'Commit it.' }).ok).toBe(true);
    await t.reply('Committed.');
    await t.answer();
    const done = { id: 'T1', status: 'done', approval_entry: 'E:' + turn };
    expect(t.w.call(t.id, 'set_task_status', done)).toMatchObject({ ok: true });
    expect(read(t, key).checked).toEqual({ ...INDEPENDENT, entry: turn });
  });

  it('not when the work went on after the check, nor for the version submitted then', async () => {
    const t = await reviewWorld({ task: true });
    const { key } = await submitted(t, pageOf(WORDING));
    await t.reply('Done.', { inputs: [] });
    const check = await checker(t);
    await check.reply('The first button is wrong.');
    await t.answer();
    expect(t.w.call(t.id, 'message_worker', { name: NAME, message: 'Fix it.' }).ok).toBe(true);
    await t.reply('Fixed, page unchanged.');
    await t.answer();
    t.asked([key]);
    expect(read(t, key).checked).toMatchObject(SELF);
    const next = await submitted(t, pageOf(PAIR, WORDING));
    expect(read(t, next.key).checked).toMatchObject(SELF);
  });
});
