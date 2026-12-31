import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { CoordinatorArtifactAnnotationsResponse, CoordinatorAttachment, CoordinatorRef } from '../src/lib/api/types.ts';
import type { DraftPicture } from '../src/lib/comment-pictures.ts';
import {
  type AnnotationDraft,
  commentCount,
  commentPictures,
  commentRefs,
  createAnnotationDrafts,
  didWords,
  draftHold,
  type DraftMark,
  type Going,
  goingNow,
  looseFiles,
  pointedComments,
  sentGroups,
} from '../src/lib/coordinator-annotations.ts';
import { marksOn, numbered, spotLabel, spotOf } from '../src/lib/coordinator-marks.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import { userPoints, userSays } from '../src/storybook/coordinator/build.ts';

// The places marked on a file (kb/plans/2026-12-23-viewer-annotation/index.md 功能 2–5) among the comments on a version:
// kept, counted, sent with the picture of each, and put back when the message is cancelled.

const AT = '2026-12-23T06:00:00.000Z';
const C = 'c1';
const A = 'A8-1';

function browser() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}
function open(storage = browser()) {
  const dropped: string[] = [];
  const drafts = createAnnotationDrafts(() => storage, {
    drop: (ids) => void dropped.push(...ids),
    clear: () => undefined,
    sweep: () => undefined,
  });
  drafts.start('local');
  return { drafts, dropped };
}

const picture = (id: string): DraftPicture => ({ id, name: `${id}.png`, width: 800, height: 600 });
const place = {
  anchor: { path: [1, 0, 2], words: '保存', near: '到期提醒 保存' },
  words: '保存',
  selector: 'div.foot > button.save',
  rect: { x: -3, y: -3, w: 66, h: 38 },
  strokes: [{ tool: 'arrow' as const, points: [[80, 20], [60, 10]] as const }], // prettier-ignore
  pageWidth: 1004,
};
const onPage = (id: string, more: Partial<DraftMark> = {}): DraftMark => ({
  id,
  ...spotOf(place),
  shot: picture(`${id}-shot`),
  text: `话 ${id}`,
  ...more,
});
const onPicture = (id: string, more: Partial<DraftMark> = {}): DraftMark => ({
  id,
  spot: { picture: { item: 'C1', side: 'now' }, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 } },
  strokes: [],
  shot: picture(`${id}-shot`),
  text: `话 ${id}`,
  ...more,
});
const files = (went: readonly DraftPicture[]): CoordinatorAttachment[] =>
  went.map(({ id, name, width, height }) => ({
    ...{ fileId: `cfl_${id}`, name, mime: 'image/png', size: 10, width, height, delivered: false },
  }));
const message = (seq: number, refs: CoordinatorRef[], attachments: CoordinatorAttachment[]) =>
  ({ ...userPoints(userSays(seq, AT, ''), refs), attachments }) as ThreadEntry;
async function sendAs(drafts: ReturnType<typeof open>['drafts'], seq: number, artifacts = [A]) {
  let went: Going[] = [];
  await drafts.send(C, artifacts, (going) => {
    went = going;
    return Promise.resolve({ seq });
  });
  return { went, entry: message(seq, commentRefs(went), files(commentPictures(went))) };
}
/** What the host lists of the version, of a message as it was sent. */
function listed({ entry }: { entry: ThreadEntry }): CoordinatorArtifactAnnotationsResponse['annotations'] {
  const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
  return refs.flatMap((ref) => {
    if (!('text' in ref)) return [];
    const file = (n: number | null) => (n === null ? null : (entry.attachments![n] ?? null));
    const spot = 'spot' in ref ? { ...ref.spot, shot: file(ref.spot.shot) } : null;
    const images = (ref.images ?? []).map((n) => file(n)!);
    return [{ entry: entry.seq, at: AT, quote: null, item: null, file: null, spot, text: ref.text, images }];
  });
}

describe('标出的一处是一条意见', () => {
  it('关掉再打开还在；改话、改位置、删除，用不着的图跟着删掉', () => {
    const storage = browser();
    const { drafts, dropped } = open(storage);
    drafts.addMark(C, A, onPage('a', { pictures: [picture('p')], partial: true }));
    drafts.addMark(C, A, onPicture('b'));
    expect(commentCount(drafts.get(C, A))).toBe(2);
    expect(didWords(drafts.get(C, A))).toBe('2 条意见');
    expect(open(storage).drafts.get(C, A).marks).toEqual([
      onPage('a', { pictures: [picture('p')], partial: true }),
      onPicture('b'),
    ]);
    drafts.edit(C, A, 'a', '改过');
    expect(drafts.get(C, A).marks[0]).toEqual(onPage('a', { text: '改过', pictures: [picture('p')], partial: true }));
    drafts.changeMark(C, A, onPage('a', { shot: picture('new') }));
    expect(dropped).toEqual(['a-shot', 'p']);
    drafts.remove(C, A, 'b');
    expect(dropped).toEqual(['a-shot', 'p', 'b-shot']);
    expect(drafts.get(C, A).marks).toEqual([onPage('a', { shot: picture('new') })]);
  });

  it('原型里和外面的标注一起存，重新打开还能找回每一层', () => {
    const storage = browser();
    const { drafts } = open(storage);
    const anchor = { ...place.anchor, frames: [{ path: [1, 0], words: '', near: '工具条' }] };
    const both = [onPage('a'), onPage('b', { anchor })];
    for (const mark of both) drafts.addMark(C, A, mark);
    expect(open(storage).drafts.get(C, A).marks).toEqual(both);
  });

  it('以前存下的没有标注，照常读；存坏的不要', () => {
    const storage = browser();
    const kept = (marks: unknown) =>
      storage.setItem('vibench.annotations.v1:local', JSON.stringify({ [C]: { [A]: { words: '整体', marks } } }));
    kept(undefined);
    expect(open(storage).drafts.get(C, A)).toMatchObject({ words: '整体', marks: [] });
    const good = onPage('a');
    kept([good, { ...good, spot: 1 }, { ...good, text: 1 }, { ...good, shot: 'x' }, { ...good, anchor: {} }, null]);
    expect(open(storage).drafts.get(C, A).marks).toEqual([good]);
  });

  it('发出去：写明哪一处、第几张是它的截图、另加的是哪几张；截不成也能发', async () => {
    const { drafts } = open();
    drafts.write(C, A, '整体还行');
    drafts.addMark(C, A, onPage('a', { pictures: [picture('p')] }));
    drafts.addMark(C, A, onPicture('b', { shot: null }));
    const { entry } = await sendAs(drafts, 9);
    expect(entry.kind === 'user.message' && entry.content.refs).toEqual([
      { to: A, text: '整体还行' },
      {
        to: A,
        spot: {
          element: { words: '保存', selector: 'div.foot > button.save' },
          rect: { x: -3, y: -3, w: 66, h: 38 },
          pageWidth: 1004,
          shot: 0,
        },
        text: '话 a',
        images: [1],
      },
      {
        to: A,
        spot: { picture: { item: 'C1', side: 'now' }, rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, shot: null },
        text: '话 b',
      },
    ]);
    expect(entry.attachments!.map(({ name }) => name)).toEqual(['a-shot.png', 'p.png']);
    expect(looseFiles(entry)).toEqual([]);
    expect(pointedComments(entry)).toMatchObject([{ artifact: A, count: 3, parts: 2, whole: ['整体还行'] }]);
    expect(pointedComments(entry)[0]!.pictures.map(({ name }) => name)).toEqual(['a-shot.png', 'p.png']);
    expect(commentCount(drafts.get(C, A))).toBe(0);
  });

  it('截图也占一张图：放不下的留到下一次，一条不拆开', () => {
    const marks = Array.from({ length: 12 }, (_, n) => onPage(`m${n}`, { pictures: [picture(`p${n}`)] }));
    const { drafts } = open();
    for (const mark of marks) drafts.addMark(C, A, mark);
    const [going] = goingNow([{ artifact: A, ...drafts.get(C, A) }]);
    expect(going!.marks).toHaveLength(10);
    expect(commentPictures([going!])).toHaveLength(20);
  });

  it('以 @名字 开头的话不能存着发出去，写明原因', () => {
    const { drafts } = open();
    drafts.addMark(C, A, onPage('a', { text: '@builder 改这里' }));
    expect(draftHold(drafts.get(C, A))).toContain('意见只发给 Coordinator');
  });

  it('取消那条消息：标注连同截图放回原处，页面上还找得到，再发一次一样；放回一次', async () => {
    const { drafts } = open();
    drafts.addMark(C, A, onPage('a', { pictures: [picture('p')] }));
    drafts.addMark(C, A, onPicture('b'));
    const first = await sendAs(drafts, 9);
    drafts.addMark(C, A, onPicture('later'));
    drafts.takeBack(C, first.entry);
    drafts.takeBack(C, first.entry);
    const { marks } = drafts.get(C, A);
    expect(marks.map(({ text }) => text)).toEqual(['话 a', '话 b', '话 later']);
    expect(marks[0]).toMatchObject({ anchor: place.anchor, strokes: place.strokes, shot: { from: { file: 'cfl_a-shot' } } });
    expect(drafts.takenBack(C, first.entry)).toEqual({ lgtm: 0, shelved: 0, comments: 2 });
    drafts.remove(C, A, 'later');
    const again = await sendAs(drafts, 11);
    const refs = ({ entry }: typeof first) => entry.kind === 'user.message' && entry.content.refs;
    expect(refs(again)).toEqual(refs(first));
  });
});

describe('标注在哪里、第几号', () => {
  it('编号先发出去的，再没发的；发出去不换号；这台设备发的才知道在网页的哪里', async () => {
    const { drafts } = open();
    drafts.addMark(C, A, onPage('a'));
    drafts.addMark(C, A, onPicture('b'));
    const all = (sent: ReturnType<typeof listed> = []) => numbered(drafts.get(C, A), sentGroups(sent));
    expect(all().map(({ n, id, sent }) => [n, id, sent])).toEqual([[1, 'a', false], [2, 'b', false]]); // prettier-ignore
    const sent = listed(await sendAs(drafts, 9));
    drafts.addMark(C, A, onPage('c'));
    expect(all(sent).map(({ n, text, sent }) => [n, text, sent])).toEqual([
      [1, '话 a', true],
      [2, '话 b', true],
      [3, '话 c', false],
    ]);
    const page = marksOn(all(sent), {});
    expect(page.map(({ n }) => n)).toEqual([1, 3]);
    expect(page[0]).toMatchObject({ anchor: place.anchor, strokes: place.strokes });
    expect(marksOn(all(sent), { picture: { item: 'C1', side: 'now' } }).map(({ n }) => n)).toEqual([2]);
    expect(marksOn(all(sent), { picture: { item: 'C1', side: 'before' } })).toEqual([]);
    expect(marksOn(all(sent), { file: 'other.html' })).toEqual([]);
    // Another device has the words and the picture, not where on the page.
    const elsewhere = open().drafts;
    expect(numbered(elsewhere.get(C, A), sentGroups(sent)).map(({ anchor }) => anchor)).toEqual([undefined, undefined]);
  });

  it('说得出标的是哪里', () => {
    expect(spotLabel(onPage('a').spot)).toBe('「保存」');
    expect(spotLabel({ ...onPage('a').spot, rect: { x: -20, y: 4, w: 90, h: 30 } })).toBe('「保存」附近');
    expect(spotLabel({ ...onPage('a').spot, element: { words: '', selector: 'div' } })).toBe('页面上的一块');
    const long = { ...onPage('a').spot, element: { words: '到期前三天提醒借书的人还书', selector: 'p' } };
    expect(spotLabel(long)).toBe('「到期前三天提醒借书的人还书」');
    expect(spotLabel({ ...long, element: { words: '到期前三天提醒借书的人还书，写明书名', selector: 'p' } })).toBe(
      '「到期前三天提醒借书的人还书，…」',
    );
    const rect = { x: 0, y: 0, w: 1, h: 1 };
    const on = (side: 'before' | 'now' | 'after') => ({ picture: { item: 'C1', side }, rect });
    const image = { image: 'a.png', width: 10, height: 10 };
    const item = { id: 'C1', title: '到期提醒', result: 'done' as const };
    // Named as the page names its pictures; one with a single picture has no other to tell it from.
    const [done, plan] = [{ ...item, before: image, now: image }, { ...item, before: image, after: image }]; // prettier-ignore
    expect([on('before'), on('now')].map((spot) => spotLabel(spot, done))).toEqual([
      '以前的图里的一块',
      '现在的图里的一块',
    ]);
    expect([on('before'), on('after')].map((spot) => spotLabel(spot, plan))).toEqual([
      '现在的图里的一块',
      '做完以后的图里的一块',
    ]);
    expect(spotLabel(on('now'), { ...item, now: image })).toBe('图里的一块');
    // An item the page no longer has.
    expect(spotLabel(on('now'))).toBe('图里的一块');
    expect(spotLabel({ file: 'pics/a.png', rect })).toBe('图 pics/a.png 里的一块');
    expect(spotLabel({ rect })).toBe('图里的一块');
  });
});

it('任意的标注和图：每张图正好一条意见用一次，话原样，发完取消再发一样（property，固定 seed）', async () => {
  const mark = fc.record({
    page: fc.boolean(),
    shot: fc.boolean(),
    pictures: fc.integer({ min: 0, max: 3 }),
    text: fc.string({ unit: 'binary', maxLength: 20 }),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(mark, { minLength: 1, maxLength: 15 }), fc.boolean(), async (these, whole) => {
      const { drafts } = open();
      if (whole) drafts.write(C, A, '整体');
      for (const [n, { page, shot, pictures, text }] of these.entries())
        drafts.addMark(
          C,
          A,
          (page ? onPage : onPicture)(`m${n}`, {
            text: `第 ${n} 条${text}`,
            shot: shot ? picture(`s${n}`) : null,
            ...(pictures > 0 && { pictures: Array.from({ length: pictures }, (_, k) => picture(`p${n}-${k}`)) }),
          }),
        );
      const before: AnnotationDraft = drafts.get(C, A);
      const { went, entry } = await sendAs(drafts, 9);
      const refs = commentRefs(went);
      const used = refs.flatMap((ref) =>
        'text' in ref ? [...('spot' in ref && ref.spot.shot !== null ? [ref.spot.shot] : []), ...(ref.images ?? [])] : [],
      );
      expect(used).toEqual(commentPictures(went).map((_, n) => n));
      const marks = refs.filter((ref) => 'spot' in ref);
      expect(marks.map(({ text }) => text)).toEqual(before.marks.slice(0, marks.length).map(({ text }) => text));
      // What did not fit is still there.
      expect(drafts.get(C, A).marks).toEqual(before.marks.slice(marks.length));
      drafts.takeBack(C, entry);
      expect(commentCount(drafts.get(C, A))).toBe(commentCount(before));
      const again = await sendAs(drafts, 11);
      expect(commentRefs(again.went)).toEqual(refs);
    }),
  );
});
