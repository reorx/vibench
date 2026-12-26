import { expect, it } from '@vibench/test-kit';
import { userWords } from '../src/composer/batch.ts';
import { directWorld } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';

// Pictures in what the user says of a file (kb/plans/2026-12-23-viewer-annotation/index.md): a comment names those of
// the message's attachments that are its own, and an agent finds each under the words it belongs to.

const page = {
  format: 1,
  summary: 'What is different.',
  items: [{ id: 'C1', title: 'The button', result: 'done', now: { text: 'Save' } }],
};

async function review() {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const t = await directWorld({ deviceFiles: device, files });
  const { w, id } = t;
  const submit = async (path: string, text: string) => {
    device.write('/work/app/' + path, text);
    const scope = { coordinatorId: id, sessionId: t.session() };
    const result = await w.coordinators.callToolAsync(scope, 'submit_artifact', {
      ...(!path.endsWith('.json') && { kind: 'other' }),
      path,
      title: path,
    });
    expect(result.ok).toBe(true);
  };
  await submit('plan.md', '# Plan');
  await submit('done.acceptance.json', JSON.stringify(page));
  const shot = (name: string) => ({ ...files.keep(id, name, 'bytes of ' + name), width: 580, height: 310 });
  return { ...t, shot, files, submit };
}

it('puts each picture under the comment it belongs to, numbered as they come, after those of the words', async () => {
  const { w, id, entry, router, shot, files } = await review();
  const attachments = [shot('whole.png'), shot('passage.png'), shot('item.png'), shot('body.png')];
  attachments.push({ ...files.keep(id, 'huge.png', 'huge'), width: 9000, height: 10 }, shot('loose.png'));
  const refs = [
    { to: 'A1-1', text: '  照这张图。\n', images: [0] },
    { to: 'A1-1', quote: 'Plan', text: '', images: [1, 4] },
    { to: 'A2-1', item: 'C1', text: '像这样 ![[body.png]]', images: [2] },
    { to: 'A1-1', quote: 'Plan', text: '不带图' },
  ];
  const seq = w.coordinators.say(id, '先看 ![[body.png]]', { refs, attachments });
  await w.settle();
  const sent = router.unplayed()[0]!;
  const words = userWords(w.db, entry(seq));
  // Only what is sent as an image has a number; a brief and a Worker get the paths.
  await expect(sent.text.slice(sent.text.indexOf('先看')).split('\n</entry')[0] + '\n').toMatchFileSnapshot(
    './messages/pointed-images.txt',
  );
  expect(words.match(/\/att\/\S+\.png/g)).toEqual(sent.text.match(/\/att\/\S+\.png/g));
  expect(sent.images?.map(({ path }) => path.split('/').at(-1))).toEqual([
    'body.png',
    'loose.png',
    'whole.png',
    'passage.png',
    'item.png',
  ]);
  const read = w.call(id, 'read', { id: 'E:' + seq });
  expect(read.ok && read.text).toContain('passage.png');
});

it('tells which pictures were sent with each comment, on the version after it too', async () => {
  const { w, id, shot, submit } = await review();
  const attachments = [shot('b.png'), shot('a.png')];
  const refs = [
    { to: 'A2-1', item: 'C1', text: '', images: [1, 0] },
    { to: 'A2-1', text: '没有图' },
  ];
  w.coordinators.say(id, '', { refs, attachments });
  const names = (key: string) =>
    w.coordinators.artifactAnnotations(id, key)!.map(({ images }) => images.map(({ name }) => name));
  expect(names('A2-1')).toEqual([['a.png', 'b.png'], []]);
  await submit('done.acceptance.json', JSON.stringify({ ...page, summary: 'What is different now.' }));
  const { said } = w.coordinators.artifactPage(id, 'A2-2')!;
  expect(said.map(({ images }) => images.map(({ name }) => name))).toEqual([['a.png', 'b.png'], []]);
});

it('names what was done in a list, and not the files that went along', async () => {
  const { w, id, shot } = await review();
  const seq = w.coordinators.say(id, '', {
    refs: [{ to: 'A1-1', text: '', images: [0] }],
    attachments: [shot('a.png')],
  });
  await w.settle();
  const list = w.call(id, 'list', { what: 'entries' });
  expect(list.ok && list.text).toContain(`${seq} USER: [comments on A1-1]`);
});

it('refuses a picture that is not there, is no picture or is used twice, and a comment with neither words nor picture', async () => {
  const { w, id, thread, shot, files } = await review();
  const count = thread().length;
  const attachments = [shot('a.png'), files.keep(id, 'notes.md', 'notes')];
  const to = 'A1-1';
  for (const refs of [
    [{ to, text: 'x', images: [2] }],
    [{ to, text: 'x', images: [-1] }],
    [{ to, text: 'x', images: [0.5] }],
    [{ to, text: 'x', images: [1] }],
    [{ to, text: 'x', images: [0, 0] }],
    [
      { to, text: 'x', images: [0] },
      { to, quote: 'Plan', text: 'y', images: [0] },
    ],
    [{ to, text: '', images: [] }],
    [{ to, quote: 'Plan', text: ' ' }],
  ])
    expect(() => w.coordinators.say(id, 'ok', { refs, attachments })).toThrow();
  expect(thread()).toHaveLength(count);
});
