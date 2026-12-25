import { describe, expect, it } from '@vibench/test-kit';
import { userWords } from '../src/composer/batch.ts';
import { updateCoordinator } from '../src/store.ts';
import type { RouterMode } from '../src/types.ts';
import { directWorld, NAME } from './support/direct.ts';
import { FakeDeviceFiles, FakeFiles } from './support/files.ts';
import { seam } from './support/world.ts';

// Who gets the text of a file the user attached, and who only its path (kb/plans/2026-12-25-long-paste/index.md
// 「Coordinator 读到什么」): an isolated Router has no tool to open it with, everyone else has.

const LOG = 'line 1\n  line 2: qzx-in-the-file\nline 3\n';
const SAID = 'you cannot open files';

async function world(routerMode: RouterMode) {
  const files = new FakeFiles();
  const w = await seam({ deviceFiles: new FakeDeviceFiles(), files });
  const id = w.create({ routerMode });
  const attach = (name: string, text = LOG) => files.keep(id, name, text);
  const lastInput = () => w.inputs(id).at(-1)!.text;
  const say = async (text: string, attachments: ReturnType<typeof attach>[]) => {
    const seq = w.coordinators.say(id, text, { attachments });
    await w.settle();
    return seq;
  };
  const read = (seq: number) => {
    const answer = w.call(id, 'read', { id: `E:${seq}` });
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    return answer.text;
  };
  return { w, id, files, attach, lastInput, say, read };
}

describe('a Router that cannot open files', () => {
  it('gets the text of the attached files after the whole message, in the batch and when it reads the entry', async () => {
    const t = await world('isolated');
    const seq = await t.say('看 ![[paste.txt]] 第三行', [t.attach('paste.txt'), t.attach('more.md', '# 另一份')]);
    await t.w.started(t.id);
    const message = [
      `看 [File: /att/${t.id}/cfl_1/paste.txt] 第三行`,
      `Attachments not referenced above:\n[File: /att/${t.id}/cfl_2/more.md]`,
      `[System: text of paste.txt, included because you cannot open files]\n${LOG}[System: end of paste.txt]`,
      '[System: text of more.md, included because you cannot open files]\n# 另一份\n[System: end of more.md]',
    ].join('\n\n');
    expect(t.lastInput()).toContain(message);
    expect(t.read(seq)).toContain(message);
    // A retry sends what was sent.
    await t.w.turn(t.id, { end: 'error' });
    t.w.coordinators.switchRouterSession(t.id, 'user');
    await t.w.settle();
    await t.w.started(t.id);
    expect(t.lastInput()).toContain(message);
  });

  it('reads it as recorded', async () => {
    const t = await world('isolated');
    const whole = await t.say('第 2 行是什么？![[paste-20261225-173308.txt]]', [t.attach('paste-20261225-173308.txt')]);
    const lines = Array.from({ length: 1000 }, (_, n) => `${n + 1} `.padEnd(39, '.'));
    const ends = await t.say('这份呢？![[big.log]]', [t.attach('big.log', lines.join('\n'))]);
    const texts = `${t.read(whole)}\n\n---\n\n${t.read(ends)}\n`;
    await expect(texts).toMatchFileSnapshot('./messages/attached-texts.txt');
  });

  it('gets it after what the user said of files too', async () => {
    const t = await world('isolated');
    const first = await t.say('先说一句', []);
    const attachments = [t.attach('paste.txt')];
    const seq = t.w.coordinators.say(t.id, '接着', { refs: [{ to: `E:${first}` }], attachments });
    await t.w.settle();
    const said = t.read(seq);
    expect(said.indexOf('excerpt below')).toBeGreaterThan(0);
    expect(said.indexOf(SAID)).toBeGreaterThan(said.indexOf('excerpt below'));
  });

  it('gets only the path of what is no text, whatever its name says', async () => {
    const t = await world('isolated');
    const bytes = (name: string, given: number[]) => {
      const file = t.attach(name, '');
      t.files.stored.get(file.fileId)!.bytes = new Uint8Array(given);
      return { ...file, size: given.length };
    };
    await t.say('', [
      bytes('gbk.txt', [0xc8, 0xd5, 0xd6, 0xbe]),
      bytes('nul.log', [0x61, 0x00, 0x62]),
      { ...t.attach('page.html', '<p>page</p>'), mime: 'text/html' },
      t.attach('fine.txt', 'fine'),
    ]);
    await t.w.started(t.id);
    const input = t.lastInput();
    for (const name of ['gbk.txt', 'nul.log', 'page.html']) {
      expect(input).toContain(`/${name}]`);
      expect(input).not.toContain(`text of ${name}`);
    }
    expect(input).toContain('text of fine.txt');
  });

  it('gets the two ends of a file over 16 KB', async () => {
    const t = await world('isolated');
    const lines = Array.from({ length: 1000 }, (_, n) => `${n + 1} `.padEnd(39, '.'));
    await t.say('![[big.log]]', [t.attach('big.log', lines.join('\n'))]);
    await t.w.started(t.id);
    const input = t.lastInput();
    expect(input).toContain(lines[0]!);
    expect(input).toContain(lines.at(-1)!);
    expect(input).not.toContain(lines[500]!);
    expect(input).toMatch(/\[… \d+ chars omitted, a Worker can read the whole file at its path …\]/);
  });
});

it('a Router in the project gets the path only: it can open the file', async () => {
  const t = await world('in-project');
  const seq = await t.say('看 ![[paste.txt]]', [t.attach('paste.txt')]);
  await t.w.started(t.id);
  expect(t.lastInput()).toContain('/paste.txt]');
  expect(t.lastInput()).not.toContain('qzx-in-the-file');
  expect(t.read(seq)).not.toContain('qzx-in-the-file');
});

it('goes by the session that gets the message, not by the setting for the next one', async () => {
  const t = await world('isolated');
  await t.say('start', []);
  await t.w.started(t.id);
  await t.w.turn(t.id);
  await t.w.tick(4_000);
  updateCoordinator(t.w.db, t.id, { routerMode: 'in-project' });
  await t.say('one', [t.attach('one.txt')]);
  expect(t.lastInput()).toContain('text of one.txt');
  await t.w.turn(t.id);
  await t.w.tick(4_000);
  // The switch the user asks for takes the new setting: that session can open files.
  t.w.coordinators.switchRouterSession(t.id, 'user');
  await t.say('two', [t.attach('two.txt')]);
  await t.w.started(t.id);
  expect(t.w.routerSessions(t.id).map((s) => s.mode)).toEqual(['isolated', 'in-project']);
  expect(t.lastInput()).toContain('/two.txt]');
  expect(t.lastInput()).not.toContain('text of two.txt');
});

it('Workers, quotes and briefs keep the path only', async () => {
  const files = new FakeFiles();
  const t = await directWorld({ deviceFiles: new FakeDeviceFiles(), files });
  const attachments = () => [files.keep(t.id, 'paste.txt', LOG)];
  t.w.coordinators.say(t.id, `@${NAME} 看 ![[paste.txt]]`, { attachments: attachments() });
  const seq = t.w.coordinators.say(t.id, '看 ![[paste.txt]]', { attachments: attachments() });
  await t.w.settle();
  expect(t.router.unplayed()[0]!.text).toContain('qzx-in-the-file');
  expect(t.lastInput().text).toContain('/paste.txt]');
  expect(t.lastInput().text).not.toContain('qzx-in-the-file');
  expect(t.w.call(t.id, 'message_worker', { name: NAME, message: 'See', quote: [`E:${seq}`] }).ok).toBe(true);
  await t.w.settle();
  expect(t.w.inputs(t.id, t.session()).map(({ text }) => text).join('\n')).not.toContain('qzx-in-the-file');
  expect(userWords(t.w.db, t.entry(seq))).not.toContain('qzx-in-the-file');
  await t.answer();
  // A new session: its brief has the path, the entry it can read has the text.
  t.w.coordinators.switchRouterSession(t.id, 'user');
  t.w.say(t.id, 'go on');
  await t.w.settle();
  const brief = t.router.unplayed()[0]!.text;
  expect(brief).toContain('/paste.txt]');
  expect(brief).not.toContain('qzx-in-the-file');
  const read = t.w.call(t.id, 'read', { id: `E:${seq}` });
  expect(read.ok && read.text).toContain('qzx-in-the-file');
});
