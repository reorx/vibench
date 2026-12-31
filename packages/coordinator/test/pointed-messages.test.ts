import { expect, it } from '@vibench/test-kit';
import { userWords } from '../src/composer/batch.ts';
import { directWorld, NAME } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';

const note = { to: 'A1-1', quote: '一行  \n\n下一行', text: '  改这里。\n再看！' };

it('omits a subsequently cancelled target from the batch and the links in read', async () => {
  const { w, id, router } = await directWorld();
  const target = w.say(id, 'pending words');
  const to = 'E:' + target;
  const seq = w.coordinators.say(id, 'reply', { refs: [{ to }] });
  w.coordinators.cancelMessage(id, target);
  await w.settle();
  const read = w.call(id, 'read', { id: 'E:' + seq });
  expect(read.ok).toBe(true);
  for (const text of [router.unplayed()[0]!.text, read.ok && read.text]) {
    expect(text).not.toContain('pending words');
    expect(text).not.toContain(to);
  }
});

async function review() {
  const device = new FakeDeviceFiles();
  const t = await directWorld({ deviceFiles: device, files: new FakeFiles() });
  const { w, id } = t;
  const submit = async (text: string) => {
    device.write('/work/app/plan.md', text);
    const result = await w.coordinators.callToolAsync(
      { coordinatorId: id, sessionId: t.session() },
      'submit_artifact',
      { kind: 'other', path: 'plan.md', title: 'Plan' },
    );
    expect(result.ok).toBe(true);
  };
  await submit('# Plan');
  return { ...t, submit };
}

it('routes a reply to the Router with the Worker and the opening sentence, preserving ordinary messages', async () => {
  const { w, id, turnEnds, entry, router } = await directWorld();
  const target = turnEnds()[0]!;
  const text = '  原话，$&\n{{a}}！';
  const plain = entry(w.say(id, text));
  expect(plain.content).toEqual({ text });
  expect(userWords(w.db, plain)).toBe(text);
  const to = 'E:' + target.seq;
  const refs = [{ to }];
  const reply = entry(w.coordinators.say(id, text, { refs }));
  expect(reply).toMatchObject({ to: 'router', content: { text, refs }, links: [to] });
  await w.settle();
  const words = userWords(w.db, reply);
  expect(words).toContain(to);
  expect(words).toContain('notes');
  expect(words).toContain('Read it.');
  expect(words).toContain(text);
  expect(router.unplayed()[0]!.text).toContain(words);
  await expect(words + '\n').toMatchFileSnapshot('./messages/pointed-reply.txt');
});

it('replies to the user’s own words: said, waiting, sent to a Worker, an answer, files alone', async () => {
  const files = new FakeFiles();
  const { w, id, router, entry } = await directWorld({ deviceFiles: new FakeDeviceFiles(), files });
  const said = w.say(id, 'Search the titles first.\nThen the text.');
  await w.settle();
  const direct = w.coordinators.say(id, '@notes add --json');
  const questions = ['Search what?', 'Which tokenizer?'].map((question) => ({
    ...{ question, impact: 'Work', recommend: 'titles' },
    options: [{ name: 'titles' }, { name: 'titles and text' }],
  }));
  expect(w.call(id, 'ask_user', { questions }).ok).toBe(true);
  const group = w.coordinators.questions(id)[0]!.askedEntry;
  const answers = [{ n: 1, option: 'titles and text' }, { n: 2, text: 'Two letters.\nOne is too few.' }];
  const answer = w.coordinators.answerGroup(id, group, answers, 'user');
  const attachments = [files.keep(id, 'screen.png', 'bytes'), files.keep(id, 'notes.md', 'notes')];
  const alone = w.coordinators.say(id, '', { attachments });
  const waiting = w.say(id, 'Still waiting.');
  await w.settle();
  expect(router.unplayed()).toHaveLength(1);
  const words = [said, direct, answer, alone, waiting].map((seq) => {
    const reply = entry(w.coordinators.say(id, 'One more thing.', { refs: [{ to: 'E:' + seq }] }));
    expect(reply).toMatchObject({ to: 'router', links: ['E:' + seq] });
    return userWords(w.db, reply);
  });
  expect(words[2]).toContain('Q1');
  expect(words[2]).toContain('titles and text');
  expect(words[2]).toContain('Two letters.');
  expect(words[3]).toContain('> screen.png, notes.md');
  await expect(words.join('\n\n---\n\n') + '\n').toMatchFileSnapshot('./messages/pointed-own.txt');
});

it('sends three annotations as one message, keeping the approval open and the notes on that version', async () => {
  const { w, id, entry, router, submit } = await review();
  const questions = [
    { question: 'Approve A1-1?', impact: 'Work', options: [{ name: 'yes' }, { name: 'no' }], recommend: 'yes' },
  ];
  expect(w.call(id, 'ask_user', { questions }).ok).toBe(true);
  const before = w.coordinators.question(id, 1)!;
  const refs = [note, { ...note, quote: '第二段', text: '换行' }, { ...note, quote: '第三段', text: '删掉' }];
  const row = entry(w.coordinators.say(id, '', { refs }));
  expect(row).toMatchObject({ kind: 'user.message', links: ['A1-1'], content: { text: '', refs } });
  await w.settle();
  const words = userWords(w.db, row);
  expect(router.unplayed()[0]!.text).toContain(words);
  expect(w.coordinators.question(id, 1)).toEqual(before);
  await submit('# Revised');
  expect(w.coordinators.artifactAnnotations(id, 'A1-1')).toEqual(
    refs.map(({ quote, text }) => ({
      ...{ entry: row.seq, at: row.at, quote, text },
      ...{ item: null, file: null, spot: null, images: [] },
    })),
  );
  expect(w.coordinators.artifactAnnotations(id, 'A1-2')).toEqual([]);
  await expect(words + '\n').toMatchFileSnapshot('./messages/pointed-annotations.txt');
});

it('hands a Worker what a quoted message points at, with every quotation and the user’s own words', async () => {
  const { w, id, turnEnds, entry, lastInput } = await review();
  const to = 'E:' + turnEnds()[0]!.seq;
  const seq = w.coordinators.say(id, '先看这条，$&', { refs: [{ to }, note] });
  await w.settle();
  expect(w.call(id, 'message_worker', { name: NAME, message: '', quote: ['E:' + seq] }).ok).toBe(true);
  await w.settle();
  const { text } = lastInput();
  expect(text).toContain(`User (E:${seq}): ${userWords(w.db, entry(seq))}`);
  for (const part of [to, 'Read it.', note.to, '> 一行', '> 下一行', note.text]) expect(text).toContain(part);
});

it('rejects malformed, absent, oversized or directly addressed references before writing', async () => {
  const { w, id, thread, turnEnds } = await review();
  const reply = { to: 'E:' + turnEnds()[0]!.seq };
  const say = (refs: ({ to: string } | typeof note)[], text = 'ok') => w.coordinators.say(id, text, { refs });
  const count = thread().length;
  for (const refs of [
    [{ to: 'E:9999' }],
    [{ ...note, to: 'A1-2' }],
    [{ ...note, to: 'A1' }],
    [{ to: 'A1-1' }],
    [{ ...note, to: reply.to }],
    [{ ...note, quote: '字'.repeat(2001) }],
    [{ ...note, text: '字'.repeat(8193) }],
    [{ ...note, text: ' ' }],
    [{ ...note, quote: ' ' }],
    Array(51).fill(note),
  ])
    expect(() => say(refs)).toThrow();
  expect(() => say([reply], '')).toThrow();
  for (const refs of [[note], [reply]]) {
    expect(() => say(refs, '@notes go')).toThrow(/Coordinator/);
    expect(() => say(refs, '@unknown')).toThrow(/Coordinator/);
    expect(() => w.coordinators.say(id, 'go', { refs, to: NAME })).toThrow();
    expect(() => w.coordinators.say(id, 'go', { refs, to: NAME, via: 'session', takenOver: false })).toThrow();
  }
  expect(thread()).toHaveLength(count);
  const seq = say(Array(50).fill({ ...note, quote: '字'.repeat(2000), text: '字'.repeat(8192) }));
  w.coordinators.cancelMessage(id, seq);
  expect(w.coordinators.artifactAnnotations(id, note.to)).toEqual([]);
  expect(() => say([{ to: 'E:' + seq }])).toThrow();
});
