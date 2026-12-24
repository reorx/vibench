import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  type AnnotationDraft,
  commentCount,
  commentPictures,
  commentRefs,
  commentsLeft,
  createAnnotationDrafts,
  didWords,
  type DraftAnnotation,
  draftHold,
  type DraftItem,
  type Going,
  goingNow,
  looseFiles,
  pointedComments,
  sentGroups,
} from '../src/lib/coordinator-annotations.ts';
import type { CoordinatorAttachment, CoordinatorRef } from '../src/lib/api/types.ts';
import type { DraftPicture } from '../src/lib/comment-pictures.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import { userPoints, userSays } from '../src/storybook/coordinator/build.ts';

// The pictures of the comments (kb/plans/2026-12-23-viewer-annotation/index.md, 一期). The drafts have their ids alone:
// the bytes are in lib/comment-pictures.ts.

const AT = '2026-12-23T06:00:00.000Z';
const C = 'c1';
const A = 'A3-2';

function browser() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

/** The drafts of one tab, and what they told the store of the pictures. */
function open(storage = browser()) {
  const told = { dropped: [] as string[], cleared: 0, held: [] as string[] };
  const drafts = createAnnotationDrafts(() => storage, {
    drop: (ids) => void told.dropped.push(...ids),
    clear: () => {
      told.cleared += 1;
    },
    sweep: (held) => {
      told.held = [...held].toSorted();
    },
  });
  drafts.start('local');
  return { drafts, told };
}

const picture = (id: string): DraftPicture => ({ id, name: `${id}.png`, width: 800, height: 600 });
const pictures = (id: string, count: number) => Array.from({ length: count }, (_, n) => picture(`${id}-${n}`));
const note = (id: string, start: number, its: readonly DraftPicture[] = [], text = `话 ${id}`): DraftAnnotation => ({
  id,
  quote: `引文 ${id}`,
  start,
  end: start + 4,
  text,
  ...(its.length > 0 && { pictures: its }),
});
const item = (id: string, its: readonly DraftPicture[] = [], text = `话 ${id}`): DraftItem => ({
  id,
  item: 'C1',
  text,
  ...(its.length > 0 && { pictures: its }),
});
const ids = (these: readonly { id: string }[] = []) => these.map(({ id }) => id);

/** The host's files a message went with. */
const files = (went: readonly DraftPicture[]): CoordinatorAttachment[] =>
  went.map(({ id, name, width, height }) => ({
    fileId: `cfl_${id}`,
    name,
    mime: 'image/png',
    size: 10,
    width,
    height,
    delivered: false,
  }));

function message(seq: number, refs: CoordinatorRef[], attachments: CoordinatorAttachment[]): ThreadEntry {
  return { ...userPoints(userSays(seq, AT, ''), refs), attachments } as ThreadEntry;
}

/** Sends what the versions have as message `seq`: the message as the Thread shows it. */
async function sendAs(drafts: ReturnType<typeof open>['drafts'], seq: number, artifacts = [A]): Promise<ThreadEntry> {
  let went: Going[] = [];
  await drafts.send(C, artifacts, (going) => {
    went = going;
    return Promise.resolve({ seq });
  });
  return message(seq, commentRefs(went), files(commentPictures(went)));
}

describe('没发的意见带着图片', () => {
  it('关掉再打开都在：整体意见的、批注的、对一项的；改的时候可以只改话', () => {
    const storage = browser();
    const { drafts } = open(storage);
    drafts.add(C, A, note('a', 4, [picture('p1')]));
    drafts.addItem(C, A, item('i', [picture('p2')]));
    drafts.writePictures(C, A, (held) => [...held, picture('p3')]);
    drafts.edit(C, A, 'a', '改过');
    drafts.edit(C, A, 'i', '', [picture('p4')]);
    const again = open(storage);
    const { annotations, items, wordPictures } = again.drafts.get(C, A);
    expect(annotations).toEqual([note('a', 4, [picture('p1')], '改过')]);
    expect(items).toEqual([item('i', [picture('p4')], '')]);
    expect(wordPictures).toEqual([picture('p3')]);
    // Those nobody has any more are thrown away as the page starts.
    expect(again.told.held).toEqual(['p1', 'p3', 'p4']);
  });

  it('只放图不写字也算一条意见，能发', async () => {
    const { drafts } = open();
    drafts.writePictures(C, A, () => [picture('p')]);
    expect([commentCount(drafts.get(C, A)), didWords(drafts.get(C, A))]).toEqual([1, '1 条意见']);
    drafts.add(C, A, note('a', 0, [picture('q')], ''));
    const sent = await sendAs(drafts, 9);
    expect(sent.kind === 'user.message' && sent.content.refs).toEqual([
      { to: A, text: '', images: [0] },
      { to: A, quote: '引文 a', text: '', images: [1] },
    ]);
    expect(commentCount(drafts.get(C, A))).toBe(0);
  });

  it('去掉、换掉、删掉、发出去、清掉的，浏览器里也不留；没动的不删', async () => {
    const { drafts, told } = open();
    const gone = () => told.dropped.splice(0).toSorted();
    drafts.add(C, A, note('a', 0, [picture('p1'), picture('p2')]));
    drafts.add(C, 'A5-1', note('b', 0, [picture('p3')]));
    drafts.writePictures(C, A, () => [picture('p4')]);
    drafts.edit(C, A, 'a', '改过');
    expect(gone()).toEqual([]);
    drafts.edit(C, A, 'a', '改过', [picture('p2')]);
    expect(gone()).toEqual(['p1']);
    drafts.writePictures(C, A, () => [picture('p5')]);
    expect(gone()).toEqual(['p4']);
    await drafts.send(C, [A], () => Promise.reject(new Error('断了')));
    expect(gone()).toEqual([]);
    await sendAs(drafts, 9);
    expect(gone()).toEqual(['p2', 'p5']);
    drafts.remove(C, 'A5-1', 'b');
    expect(gone()).toEqual(['p3']);
    drafts.clear();
    expect(told.cleared).toBe(1);
  });

  it('以前存下的没有图片，照常读；存坏的图片不要，意见留着', () => {
    const storage = browser();
    const old = { quote: '一', start: 0, end: 1, text: '甲' };
    storage.setItem(
      'vibench.annotations.v1:local',
      JSON.stringify({
        [C]: {
          [A]: {
            annotations: [
              { id: 'a', ...old },
              { id: 'b', ...old, pictures: [{ id: 7 }, picture('p')] },
              { id: 'c', ...old, pictures: 'x' },
            ],
            items: [{ id: 'i', item: 'C1', text: '乙', pictures: [null] }],
            words: '整体',
          },
        },
      }),
    );
    const { annotations, items, wordPictures, words } = open(storage).drafts.get(C, A);
    expect(annotations).toEqual([
      { id: 'a', ...old },
      { id: 'b', ...old, pictures: [picture('p')] },
      { id: 'c', ...old },
    ]);
    expect(items).toEqual([{ id: 'i', item: 'C1', text: '乙' }]);
    expect([words, wordPictures]).toEqual(['整体', []]);
  });

  it('存下的话太长、开头是 @名字：发之前说明是为什么', () => {
    const draft = open().drafts.get(C, A);
    const long = '字'.repeat(8193);
    expect(draftHold({ ...draft, annotations: [note('a', 0, [], long)] })).toBe(
      '写了 8,193 个字，一条批注最多 8,192 个字',
    );
    expect(draftHold({ ...draft, items: [item('i', [], '@cli 看一下')] })).toContain('意见只发给 Coordinator');
    expect(draftHold({ ...draft, annotations: [{ ...note('a', 0), quote: '字'.repeat(2001) }] })).toContain(
      '选中了 2,001 个字',
    );
    expect(draftHold({ ...draft, verdict: 'shelved', annotations: [note('a', 0, [], long)] })).toBeUndefined();
    expect(draftHold({ ...draft, annotations: [note('a', 0)], items: [item('i')] })).toBeUndefined();
  });
});

describe('一条消息最多 20 张图', () => {
  const draft = (artifact: string, more: Partial<AnnotationDraft>) => ({
    ...open().drafts.get(C, artifact),
    artifact,
    ...more,
  });
  const took = (going: readonly Going[]) =>
    going.map((each) => [each.artifact, commentCount(each), commentPictures([each]).length]);

  it('一份放不下的，按先后放到满为止，后面的留着；几份加起来放不下的，整份留到下一次', () => {
    const notes = [0, 1, 2].map((n) => note(`n${n}`, n, pictures(`n${n}`, 8)));
    const going = goingNow([draft(A, { annotations: [...notes, note('n3', 3)] })]);
    expect(took(going)).toEqual([[A, 2, 16]]);
    expect(commentsLeft(draft(A, { annotations: [...notes, note('n3', 3)] }), going[0]!)).toBe(2);
    expect(
      took(
        goingNow([
          draft(A, { annotations: notes.slice(0, 2) }),
          draft('A5-1', { items: [item('i', pictures('i', 5))] }),
        ]),
      ),
    ).toEqual([[A, 2, 16]]);
  });

  it('两次取消攒下的整体意见图片超过 20 张：先发 20 张，剩下的还在', async () => {
    const { drafts } = open();
    drafts.write(C, A, '一句');
    drafts.writePictures(C, A, () => pictures('w', 23));
    expect(commentsLeft(drafts.get(C, A), goingNow([{ artifact: A, ...drafts.get(C, A) }])[0]!)).toBe(1);
    await sendAs(drafts, 9);
    expect(drafts.get(C, A)).toMatchObject({ words: '', wordPictures: pictures('w', 23).slice(20) });
  });

  it('任意几份意见一次次发：每次都不超过 50 条、20 张，每条意见和每张图都恰好发一次，序号指着它自己的图', async () => {
    const some = fc.array(fc.nat({ max: 7 }), { maxLength: 12 });
    const version = fc.record({ words: fc.nat({ max: 20 }), items: some, notes: some });
    await fc.assert(
      fc.asyncProperty(fc.array(version, { minLength: 1, maxLength: 3 }), async (versions) => {
        const { drafts } = open();
        const names = versions.map((_, n) => `A${n + 1}-1`);
        const written = new Map<string, string[]>();
        versions.forEach(({ words, items, notes }, n) => {
          const [artifact, key] = [names[n]!, `v${n}`];
          if (words > 0) {
            drafts.writePictures(C, artifact, () => pictures(`${key}w`, words));
            written.set(`${artifact} `, ids(pictures(`${key}w`, words)));
          }
          items.forEach((count, at) => {
            const said = item(`${key}i${at}`, pictures(`${key}i${at}`, count));
            drafts.addItem(C, artifact, said);
            written.set(`${artifact} ${said.text}`, ids(said.pictures));
          });
          notes.forEach((count, at) => {
            const said = note(`${key}n${at}`, at, pictures(`${key}n${at}`, count));
            drafts.add(C, artifact, said);
            written.set(`${artifact} ${said.text}`, ids(said.pictures));
          });
        });
        const went = new Map<string, string[]>();
        for (let seq = 1; names.some((each) => commentCount(drafts.get(C, each)) > 0); seq += 1) {
          expect(seq).toBeLessThan(100);
          const entry = await sendAs(drafts, seq, names);
          const refs = entry.kind === 'user.message' ? (entry.content.refs ?? []) : [];
          expect(refs.length).toBeLessThanOrEqual(50);
          expect(entry.attachments!.length).toBeLessThanOrEqual(20);
          expect(refs.flatMap((ref) => ('images' in ref && ref.images) || [])).toEqual(
            entry.attachments!.map((_, n) => n),
          );
          for (const ref of refs) {
            const key = `${ref.to} ${'text' in ref ? ref.text : ''}`;
            expect(went.has(key)).toBe(false);
            const its = ('images' in ref && ref.images) || [];
            went.set(
              key,
              its.map((n) => entry.attachments![n]!.fileId.slice('cfl_'.length)),
            );
          }
        }
        expect(went).toEqual(written);
      }),
    );
  });
});

describe('取消发送，图片也回来', () => {
  it('回到原来的那条意见，从主机上那条消息的文件里取；两个标签页只放回一次，还能再发', async () => {
    const storage = browser();
    const { drafts } = open(storage);
    drafts.add(C, A, note('a', 4, [picture('p1')]));
    drafts.addItem(C, A, item('i', [picture('p2'), picture('p3')], ''));
    drafts.writePictures(C, A, () => [picture('p4')]);
    const gone = await sendAs(drafts, 9);
    drafts.takeBack(C, gone);
    const other = open(storage).drafts;
    other.takeBack(C, gone);
    const { annotations, items, wordPictures, words } = other.get(C, A);
    const from = (these: readonly DraftPicture[] = []) => these.map(({ name, width, from }) => [name, width, from]);
    const host = (id: string) => [`${id}.png`, 800, { file: `cfl_${id}`, mime: 'image/png' }];
    expect(from(annotations[0]!.pictures)).toEqual([host('p1')]);
    expect(from(items[0]!.pictures)).toEqual([host('p2'), host('p3')]);
    expect([words, from(wordPictures)]).toEqual(['', [host('p4')]]);
    const all = [annotations, items].flatMap((held) => held.flatMap((each) => ids(each.pictures)));
    expect(new Set([...all, ...ids(wordPictures)]).size).toBe(4);
    expect(other.takenBack(C, gone).comments).toBe(3);
    other.writePictures(C, A, () => []);
    expect(other.takenBack(C, gone).comments).toBe(2);
    const again = await sendAs(other, 10);
    expect(again.attachments!.map(({ name }) => name)).toEqual(['p2.png', 'p3.png', 'p1.png']);
    expect(other.takenBack(C, gone).comments).toBe(0);
  });

  it('等的时候又放了新的：先前的在前，新的在后', async () => {
    const { drafts } = open();
    drafts.writePictures(C, A, () => [picture('p1')]);
    const gone = await sendAs(drafts, 9);
    drafts.writePictures(C, A, () => [picture('p2')]);
    drafts.takeBack(C, gone);
    expect(drafts.get(C, A).wordPictures.map(({ name }) => name)).toEqual(['p1.png', 'p2.png']);
  });
});

describe('发出去的意见带着图片', () => {
  const [one, two, three] = files(pictures('p', 3)) as [
    CoordinatorAttachment,
    CoordinatorAttachment,
    CoordinatorAttachment,
  ];

  it('读一版的意见：每条是它自己的图', () => {
    const [group] = sentGroups([
      { entry: 9, at: AT, quote: null, item: null, file: null, spot: null, text: '', images: [one] },
      { entry: 9, at: AT, quote: null, item: 'C1', file: null, spot: null, text: '乙', images: [] },
      { entry: 9, at: AT, quote: '一', item: null, file: null, spot: null, text: '丙', images: [two, three] },
    ]);
    expect([...group!.whole, ...group!.items, ...group!.annotations].map(({ images }) => images ?? [])).toEqual([
      [one],
      [],
      [two, three],
    ]);
  });

  it('Thread 的一条消息：图片归它说的那一版，剩下的才是附件', () => {
    const refs: CoordinatorRef[] = [
      { to: A, text: '整体', images: [1] },
      { to: 'A5-1', quote: '一', text: '', images: [2] },
    ];
    const entry = message(9, refs, [one, two, three]);
    expect(pointedComments(entry).map(({ artifact, count, pictures }) => [artifact, count, pictures])).toEqual([
      [A, 1, [two]],
      ['A5-1', 1, [three]],
    ]);
    expect(looseFiles(entry)).toEqual([one]);
    expect(looseFiles(message(9, [], [one]))).toEqual([one]);
    expect(looseFiles(userSays(9, AT, '一句') as ThreadEntry)).toEqual([]);
  });
});
