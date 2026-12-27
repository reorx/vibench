import { describe, expect, it } from '@vibench/test-kit';
import { submitArtifactText } from '@vibench/prompts';
import { claude } from '@vibench/sessions/testing';
import type { AcceptancePage, SayOptions } from '../src/index.ts';
import { userWords } from '../src/composer/batch.ts';
import { item, pageOf, PLAN, planPageOf, png, submitPage } from './support/pages.ts';
import { CWD, reviewWorld, type ReviewWorld } from './support/reviews.ts';

// Plan pages (kb/plans/2026-12-22-plan-page/index.md), criteria 6 to 10 as far as the Coordinator goes: the plan that
// goes along, what the Router reads of it, where it differs from an acceptance page once it is there, and words of the
// user on a file that went along, with any Artifact. The format is in acceptance-page.property.test.ts.

const CHOSEN = item('C2', 'needs_user', { title: '夜里也照常检查', note: '没人看着时最容易忘事。' });
const UNSURE = item('C3', 'unsure', { title: '会多叫多少次，只有估算', note: '一天最多约 19 次。' });
const LEFT_OUT = item('C4', 'left_out', { title: '不查等你回答很久的问题' });
const PAGE = planPageOf(CHOSEN, UNSURE, LEFT_OUT);

async function submitted(t: ReviewWorld, page: AcceptancePage = PAGE, options: Parameters<typeof submitPage>[2] = {}) {
  const result = await submitPage(t, page, options);
  expect(result).toMatchObject({ ok: true });
  const text = result.ok ? result.text : '';
  return { text, key: /^A\d+-\d+/.exec(text)![0] };
}
async function refused(t: ReviewWorld, page: unknown, options: Parameters<typeof submitPage>[2] = {}) {
  const result = await submitPage(t, page, options);
  expect(result).toMatchObject({ ok: false });
  expect(t.w.coordinators.artifacts(t.id)).toEqual([]);
  return result.ok ? [] : result.reason.split('\n').slice(1);
}
const files = (t: ReviewWorld) =>
  t.w.coordinators
    .artifacts(t.id)
    .at(-1)!
    .files.map((file) => file.path);
const at = (plan: string): AcceptancePage => ({ ...PAGE, plan });

describe('the plan of a page', () => {
  it('goes along with the sample in the tool’s description', async () => {
    const t = await reviewWorld();
    const sample = [...submitArtifactText.matchAll(/^\{"format"[^]*?\]\}$/gm)][1]![0];
    await submitted(t, JSON.parse(sample) as AcceptancePage);
    expect(files(t)).toEqual(['after.png', 'before.png', 'plan/plan.md']);
  });

  it('of one file: the version has it beside the pictures, whole', async () => {
    const t = await reviewWorld();
    const { text } = await submitted(t, PAGE, { plan: '# 计划\n\n全文。' });
    expect(text).toContain('A1-1. Refer to it by this ID in your reply.\nIncluded the spec.\nThe page has 1 planned, ');
    expect(files(t)).toEqual(['c1-after.png', 'plan/new.md']);
    const plan = t.w.coordinators.artifacts(t.id)[0]!.files.find((file) => file.path === 'plan/new.md')!;
    expect(new TextDecoder().decode(t.files.read(t.id, plan.fileId))).toBe('# 计划\n\n全文。');
  });

  it('of several: with what it and those documents reference, where they are to each other; what is not taken is told', async () => {
    const t = await reviewWorld();
    const at = (path: string) => CWD + 'kb/plans/check/' + path;
    t.device.write(at('phase-1.md'), '![](shots/now.png) [back](index.md) [the note](../../notes/n.md)');
    t.device.write(at('mockups/a.html'), '<p>a</p>');
    t.device.disk.set(at('shots/now.png'), png('now'));
    const { text } = await submitted(
      t,
      { ...PAGE, plan: at('index.md') },
      { plan: '[one](phase-1.md) [see](mockups/a.html) [other](../old.md) [gone](gone.md)' },
    );
    expect(files(t)).toEqual([
      'c1-after.png',
      'plan/index.md',
      'plan/mockups/a.html',
      'plan/phase-1.md',
      'plan/shots/now.png',
    ]);
    expect(text).toContain(
      [
        'Included the spec and 3 referenced files.',
        'Skipped:',
        '- "../old.md" (outside the spec’s directory)',
        '- "gone.md" (not found)',
        '- "../../notes/n.md" (outside the spec’s directory)',
        'The page has',
      ].join('\n'),
    );
  });

  it('is found as submit_artifact finds a path, and kept as an absolute one', async () => {
    const t = await reviewWorld({ deviceHome: '/home/me' });
    t.device.write('/home/me/p.md', '# Home');
    t.device.write(CWD + 'docs/p.md', '# Relative');
    for (const [n, [plan, whole]] of [
      ['docs/../docs/p.md', CWD + 'docs/p.md'],
      ['~/p.md', '/home/me/p.md'],
    ].entries()) {
      const { key } = await submitted(t, at(plan!), { plan: null, path: `p${n}.plan.json` });
      expect(t.w.coordinators.artifactPage(t.id, key)!.page.plan).toBe(whole!);
      expect(files(t)).toContain('plan/p.md');
    }
  });

  it('that cannot be read is named in the refusal, together with whatever else is wrong', async () => {
    const t = await reviewWorld();
    t.device.disk.delete(PLAN);
    t.device.dirs.add(CWD + 'dir.md');
    const missing = `- plan names ${PLAN}, which is not there. Give its absolute path, or one relative to your working directory.`;
    expect(await refused(t, PAGE, { plan: null })).toEqual([missing]);
    const { note: _, ...bare } = UNSURE;
    t.device.disk.delete(CWD + 'c1-after.png');
    expect(await refused(t, planPageOf(bare), { plan: null, pictures: [] })).toEqual([
      '- C3 note is missing. Say how much is at stake, and what happens if it turns out otherwise.',
      '- C1 after names c1-after.png, which is not in the page’s directory.',
      missing,
    ]);
    expect(await refused(t, at(CWD + 'dir.md'), { plan: null })).toEqual([
      `- plan names ${CWD}dir.md, which is not a regular file.`,
    ]);
    expect(await refused(t, at('~/p.md'), { plan: null })).toEqual([
      '- plan names ~/p.md, which cannot be found from ~/. Give its absolute path.',
    ]);
    // Once it is there, the same page is taken.
    expect((await submitted(t)).key).toBe('A1-1');
  });

  it('too large together with the page and its pictures is refused; a file it references is only left out', async () => {
    const bytes = (page: AcceptancePage) => new TextEncoder().encode(JSON.stringify(page)).length;
    const plan = '# Plan ![](a.png)![](b.png)';
    const most = bytes(PAGE) + png('c1-after.png').length + plan.length + 10;
    const t = await reviewWorld({ artifactBundleMaxBytes: most });
    const beside = (name: string, size: number) => t.device.disk.set(CWD + 'kb/plans/' + name, new Uint8Array(size));
    beside('a.png', 10);
    beside('b.png', 1);
    expect(await refused(t, PAGE, { plan: plan + 'x'.repeat(11) })).toEqual([
      `- plan names ${PLAN}, which does not fit: the page, its pictures and the spec are over the size limit together. Make them smaller.`,
    ]);
    const { text } = await submitted(t, PAGE, { plan });
    expect(files(t)).toEqual(['c1-after.png', 'plan/a.png', 'plan/new.md']);
    expect(text).toContain('Included the spec and 1 referenced file.\nSkipped:\n- "b.png" (size limit)');
    expect(t.w.coordinators.artifacts(t.id)[0]!.bundleSize).toBe(most);
  });

  it('counts with the page and its pictures towards how many files there may be', async () => {
    const t = await reviewWorld({ artifactBundleMaxFiles: 4 });
    for (const name of ['a.png', 'b.png']) t.device.disk.set(CWD + 'kb/plans/' + name, png(name));
    const { text } = await submitted(t, PAGE, { plan: '![](a.png)![](b.png)' });
    expect(files(t)).toEqual(['c1-after.png', 'plan/a.png', 'plan/new.md']);
    expect(text).toContain('- "b.png" (file count limit)');
    const none = await reviewWorld({ artifactBundleMaxFiles: 2 });
    expect(await refused(none, PAGE)).toEqual([expect.stringContaining('over the size limit together')]);
  });

  it('changed alone makes the next version; nothing changed, the same one', async () => {
    const t = await reviewWorld();
    expect((await submitted(t)).key).toBe('A1-1');
    expect((await submitted(t)).key).toBe('A1-1');
    expect((await submitted(t, PAGE, { plan: '# Another way' })).key).toBe('A1-2');
  });

  it('named in the reply of the turn, it counts as submitted', async () => {
    const t = await reviewWorld({ task: true });
    t.device.modified.set(PLAN, '2027-01-01T00:00:00.000Z');
    await submitted(t);
    await t.reply(`写好了，全文在 ${PLAN}。`, { inputs: [] });
    expect(t.router.unplayed()[0]!.text).toContain('Plan page');
    expect(t.router.unplayed()[0]!.text).not.toContain('Documents without an Artifact');
  });
});

describe('once a plan page is there', () => {
  it('the Router reads it with the turn and by its ID, and where the complete plan is', async () => {
    const t = await reviewWorld({ task: true });
    const pair = item('C5', 'planned', { title: '一条提醒', before: { text: '没有' }, after: { text: 'T3 停住了' } });
    const { key } = await submitted(t, planPageOf(pair, CHOSEN, UNSURE, LEFT_OUT));
    await t.reply('写好了。', { inputs: [] });
    const lines = [
      'Plan page, for the user to judge: C2. 现在看不出有没有新版本。以后版本旁边直接写着。',
      '- C1 planned (picture): Title of C1',
      '- C5 planned (text before, text after): 一条提醒',
      '- C2 for the user to judge: 夜里也照常检查 · 没人看着时最容易忘事。',
      '- C3 unsure: 会多叫多少次，只有估算 · 一天最多约 19 次。',
      '- C4 left out: 不查等你回答很久的问题',
      `The spec: ${PLAN}`,
    ];
    const batch = t.router.unplayed()[0]!.text;
    expect(batch).toContain(lines.map((line) => '  ' + line).join('\n'));
    const again = t.w.call(t.id, 'read', { id: key });
    expect(again.ok && again.text).toContain(lines.join('\n'));
  });

  it('only its pictures are looked for in the sessions: what it says is not made yet', async () => {
    const t = await reviewWorld({ task: true });
    const words = item('C6', 'planned', {
      before: { text: '现在这里什么也没有写，谁也不知道' },
      after: { text: '以后这里写着还要等多久才会好' },
    });
    const { key, text } = await submitted(t, planPageOf(words));
    expect(text).toContain('Not opened since it last changed: c1-after.png.');
    expect(text).not.toContain('Not found in what your session printed');
    // The same words on an acceptance page are looked for.
    const made = pageOf(item('C6', 'done', { now: words.after! }));
    expect((await submitted(t, made)).text).toContain('Not found in what your session printed or read: the text of C6');
    await t.reply('写好了。', { inputs: [] });
    expect(t.w.coordinators.artifactPage(t.id, key)!.unmatched).toEqual([{ item: 'C1', side: 'after', kind: 'image' }]);
    expect(t.router.unplayed()[0]!.text).toContain('did not open the picture of C1 after it last changed');
  });

  it('a picture that was opened gets no mark', async () => {
    const t = await reviewWorld({ task: true });
    t.device.modified.set(CWD + 'c1-after.png', '2026-12-01T10:00:00.000Z');
    t.w.device.emitAll(t.session(), [
      claude.toolCall('toolu_1', 'Read', { file_path: CWD + 'c1-after.png' }),
      claude.toolResult('toolu_1', '[image]'),
    ]);
    await t.w.settle();
    const { key, text } = await submitted(t);
    expect(text).not.toContain('Not opened');
    await t.reply('写好了。', { inputs: [] });
    expect(t.w.coordinators.artifactPage(t.id, key)!.unmatched).toEqual([]);
  });

  it('nobody has checked it, and it is its Task’s page only until there is an acceptance page', async () => {
    const t = await reviewWorld({ task: true });
    const page = () => t.w.coordinators.tasksWithNotes(t.id).map((task) => task.page);
    const plan = await submitted(t);
    expect(t.w.coordinators.artifactPage(t.id, plan.key)!.checked).toBeNull();
    expect(page()).toEqual(['A1-1']);
    const made = await submitted(t, pageOf());
    expect(t.w.coordinators.artifactPage(t.id, made.key)!.checked).toMatchObject({ by: 'self' });
    expect(page()).toEqual(['A2-1']);
    // A plan revised afterwards does not take its place.
    expect((await submitted(t, planPageOf(CHOSEN))).key).toBe('A1-2');
    expect(page()).toEqual(['A2-1']);
  });

  it('the user writes on an item, and the next version has their words and is held to the ones they left', async () => {
    const t = await reviewWorld();
    const other = item('C8', 'needs_user', { title: '停满 20 分钟才提醒' });
    const { key } = await submitted(t, planPageOf(CHOSEN, other, LEFT_OUT));
    t.asked([key]);
    t.say({ refs: [{ to: key, item: 'C2', text: '夜里不要。$&' }] });
    await t.w.settle();
    const { text } = t.router.unplayed()[0]!;
    expect(text).toContain(`[System: comment on C2 of ${key}, “${CHOSEN.title}”]\n夜里不要。$&`);
    expect(text).toContain(`[System: Not mentioned on ${key}: C8 “${other.title}”, flagged for the user to judge.]`);
    const next = await submitted(t, planPageOf({ ...CHOSEN, title: '夜里不检查' }, LEFT_OUT));
    expect(next.text).toContain('C8 was for the user to judge in A1-1');
    expect(t.w.coordinators.artifactPage(t.id, next.key)!.said).toMatchObject([
      { item: { id: 'C2', title: CHOSEN.title }, missing: false, text: '夜里不要。$&' },
    ]);
  });

  it('LGTM says nothing of what it leaves out', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t);
    t.asked([key]);
    t.lgtm(key);
    await t.w.settle();
    const { text } = t.router.unplayed()[0]!;
    expect(text).toContain(`[System: LGTM on ${key}]`);
    expect(text).not.toMatch(/Listed as not done|Not mentioned/);
  });

  it('asks for the item the user is to judge when for_user stands alone', async () => {
    const t = await reviewWorld();
    expect(await refused(t, planPageOf(UNSURE), { for_user: '看方向' })).toEqual([
      '- for_user is set, but no item is needs_user. Mark the item the user is to judge and leave for_user out.',
    ]);
  });
});

describe('an annotation on a file that went along', () => {
  const on = (to: string, file: string, text = '这里改短。', quote = '第一步\n第二步') => ({ to, file, quote, text });

  it('reaches the Router with the file and the passage, and is read back with it', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t);
    t.asked([key]);
    const refs: SayOptions['refs'] = [
      { to: key, item: 'C2', text: '夜里不要。' },
      on(key, 'plan/new.md'),
      { to: key, text: '整体可以' },
    ];
    const row = t.entry(t.say({ refs }));
    expect(row).toMatchObject({ content: { refs }, links: [key] });
    await t.w.settle();
    const words = userWords(t.w.db, row);
    expect(words).toContain(
      `[System: annotation on ${key}, plan/new.md, selected text below]\n> 第一步\n> 第二步\n这里改短。`,
    );
    expect(t.router.unplayed()[0]!.text).toContain(words);
    expect(t.w.coordinators.artifactAnnotations(t.id, key)).toMatchObject([
      { item: 'C2', quote: null, file: null },
      { item: null, quote: '第一步\n第二步', file: 'plan/new.md', text: '这里改短。' },
      { item: null, quote: null, file: null, text: '整体可以' },
    ]);
    expect(t.state(1)).toMatchObject({ state: 'comments', comments: 3 });
  });

  it('is said on the next version with the passage and the file, as they were then', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t);
    t.say({ refs: [on(key, 'plan/new.md'), { to: key, item: 'C2', text: '夜里不要。' }] });
    const next = await submitted(t, PAGE, { plan: '# Another way' });
    expect(t.w.coordinators.artifactPage(t.id, next.key)!.said).toMatchObject([
      { artifact: key, item: null, quote: '第一步\n第二步', file: 'plan/new.md', text: '这里改短。' },
      { artifact: key, item: { id: 'C2' }, quote: null, file: null, text: '夜里不要。' },
    ]);
  });

  it('works for any Artifact with files, and says nothing of a file for the main one', async () => {
    const t = await reviewWorld();
    t.device.write(CWD + 'phase-1.markdown', '# One');
    const key = await t.submit('index.md', {}, '[one](phase-1.markdown)');
    const { file: _, ...main } = on(key, '');
    const row = t.entry(t.say({ refs: [on(key, 'phase-1.markdown'), main] }));
    expect(userWords(t.w.db, row)).toContain(`annotation on ${key}, phase-1.markdown, `);
    expect(userWords(t.w.db, row)).toContain(`annotation on ${key}, selected text below`);
    expect(t.w.coordinators.artifactAnnotations(t.id, key)!.map(({ file }) => file)).toEqual([
      'phase-1.markdown',
      null,
    ]);
  });

  it('is refused on a file the version does not have, the main one by name, or one that is no Markdown', async () => {
    const t = await reviewWorld();
    t.device.write(CWD + 'kb/plans/later.md', '# Later');
    t.device.write(CWD + 'kb/plans/a.html', '<p>a</p>');
    const { key } = await submitted(t, PAGE, { plan: '[a](a.html)' });
    const next = await submitted(t, PAGE, { plan: '[a](a.html) [later](later.md)' });
    const count = t.thread().length;
    const say = (ref: ReturnType<typeof on>) => () => t.say({ refs: [ref] });
    expect(say(on(key, 'plan/later.md'))).toThrow(`${key} 没有附带 plan/later.md`);
    for (const file of ['later.md', 'plan/../plan/new.md', PLAN, '', 'result.plan.json'])
      expect(say(on(key, file))).toThrow('没有附带');
    for (const file of ['plan/a.html', 'c1-after.png']) expect(say(on(key, file))).toThrow('不是 Markdown');
    expect(say(on(key, 'plan/new.md', ' '))).toThrow();
    expect(t.thread()).toHaveLength(count);
    // The version that has it takes it.
    say(on(next.key, 'plan/later.md'))();
    expect(t.thread()).toHaveLength(count + 1);
  });

  it('cancelled before the Router reads it, it was never written', async () => {
    const t = await reviewWorld();
    const { key } = await submitted(t);
    t.asked([key]);
    t.w.coordinators.cancelMessage(t.id, t.say({ refs: [on(key, 'plan/new.md')] }));
    expect(t.w.coordinators.artifactAnnotations(t.id, key)).toEqual([]);
    expect(t.waiting()).toEqual([[key]]);
  });
});
