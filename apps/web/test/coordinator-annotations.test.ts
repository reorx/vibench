import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  annotationHold,
  annotatedWords,
  type AnnotationDraft,
  backWords,
  byFile,
  commentCount,
  commentRefs,
  createAnnotationDrafts,
  didWords,
  type DraftAnnotation,
  type Going,
  goingNow,
  inTextOrder,
  itemHold,
  placeSent,
  pointedComments,
  quoteHold,
  sentGroups,
  sentLabel,
  unsentOf,
} from '../src/lib/coordinator-annotations.ts';
import type { CoordinatorArtifact } from '../src/lib/api/types.ts';
import type { ThreadEntry } from '../src/lib/coordinator-thread.ts';
import type { CoordinatorMessageReview, CoordinatorRef } from '../src/lib/api/types.ts';
import { userPoints, userSays } from '../src/storybook/coordinator/build.ts';

const AT = '2026-12-22T06:00:00.000Z';
const C = 'c1';

/** A browser's storage as every tab of it sees it; `full`: refuses to keep more. */
function browser() {
  const items = new Map<string, string>();
  const storage = {
    full: false,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (storage.full) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
  return storage;
}

const open = (storage: ReturnType<typeof browser> | undefined = browser(), scope = 'local') => {
  const drafts = createAnnotationDrafts(() => storage);
  drafts.start(scope);
  return drafts;
};

const note = (id: string, start: number, text = `话 ${id}`): DraftAnnotation => ({
  id,
  quote: `引文 ${id}`,
  start,
  end: start + 4,
  text,
});

const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The user's message at `seq`, cancelled before the Router took it. */
function cancelled(
  seq: number,
  text: string,
  refs: CoordinatorRef[],
  review: CoordinatorMessageReview[] = [],
): ThreadEntry {
  const said = userPoints(userSays(seq, AT, text), refs);
  return {
    ...said,
    content: { ...said.content, ...(review.length > 0 && { review }) },
    placement: { ...said.placement, held: 'dropped', heldDetail: { kind: 'cancelled', at: AT } },
  } as ThreadEntry;
}

/** What a message has of each version it decided on. */
const reviewOf = (going: readonly Going[]): CoordinatorMessageReview[] =>
  going.flatMap(({ artifact, verdict }) => (verdict ? [{ artifact, verdict }] : []));

describe('没发的批注存在这台设备上', () => {
  it('关掉再打开都在：批注、改过的话、整体意见', () => {
    const storage = browser();
    const first = open(storage);
    first.add(C, 'A3-2', note('a', 40));
    first.add(C, 'A3-2', note('b', 10));
    first.edit(C, 'A3-2', 'a', '改过的话');
    first.write(C, 'A3-2', '整体不错');
    const again = open(storage).get(C, 'A3-2');
    expect(again.annotations.map(({ id, text }) => [id, text])).toEqual([
      ['a', '改过的话'],
      ['b', '话 b'],
    ]);
    expect(again.words).toBe('整体不错');
  });

  it('各版不串，各 Coordinator 不串，各主机不串', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-1', note('old', 0));
    drafts.add(C, 'A3-2', note('new', 0));
    drafts.add('c2', 'A3-2', note('other', 0));
    drafts.remove(C, 'A3-2', 'new');
    expect(drafts.get(C, 'A3-1').annotations.map(({ id }) => id)).toEqual(['old']);
    expect(drafts.get(C, 'A3-2').annotations).toEqual([]);
    expect(drafts.get('c2', 'A3-2').annotations.map(({ id }) => id)).toEqual(['other']);
    expect(open(storage, 'host:h1').get(C, 'A3-1').annotations).toEqual([]);
  });

  it('任意次序的写、改、删，两个标签页轮着来，再打开读到的都和一份简单的对照一样', () => {
    const step = fc.record({
      tab: fc.constantFrom(0, 1),
      artifact: fc.constantFrom('A3-1', 'A3-2', 'A4-1'),
      id: fc.constantFrom('a', 'b', 'c'),
      what: fc.constantFrom('add', 'edit', 'remove', 'write'),
      text: fc.string({ minLength: 1 }),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        const storage = browser();
        const tabs = [open(storage), open(storage)];
        const model = new Map<string, { annotations: Map<string, string>; words: string }>();
        for (const { tab, artifact, id, what, text } of steps) {
          const held = model.get(artifact) ?? { annotations: new Map(), words: '' };
          model.set(artifact, held);
          if (what === 'add' && !held.annotations.has(id)) {
            tabs[tab]!.add(C, artifact, note(id, 0, text));
            held.annotations.set(id, text);
          } else if (what === 'edit') {
            tabs[tab]!.edit(C, artifact, id, text);
            if (held.annotations.has(id)) held.annotations.set(id, text);
          } else if (what === 'remove') {
            tabs[tab]!.remove(C, artifact, id);
            held.annotations.delete(id);
          } else if (what === 'write') {
            tabs[tab]!.write(C, artifact, text);
            held.words = text;
          }
        }
        const again = open(storage);
        for (const [artifact, held] of model) {
          const read = again.get(C, artifact);
          expect(read.annotations.map(({ id, text }) => [id, text])).toEqual([...held.annotations]);
          expect(read.words).toBe(held.words);
        }
      }),
    );
  });

  it('存的东西坏了当作没有，写还能写', () => {
    const storage = browser();
    open(storage).add(C, 'A3-2', note('a', 0));
    const [key] = ['vibench.annotations.v1:local'];
    storage.setItem(key!, '{"c1":{"A3-2":{"annotations":[{"id":1},null],"words":3}},"c2":7}');
    const drafts = open(storage);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ annotations: [], words: '' });
    drafts.add(C, 'A3-2', note('b', 0));
    expect(
      open(storage)
        .get(C, 'A3-2')
        .annotations.map(({ id }) => id),
    ).toEqual(['b']);
  });

  it('浏览器存不下：页面上还在，并且说得出来', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 0));
    expect(drafts.kept()).toBe(true);
    storage.full = true;
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', '一句');
    expect(drafts.kept()).toBe(false);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '一句' });
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['a', 'b']);
    storage.full = false;
    drafts.edit(C, 'A3-2', 'b', '改');
    expect(drafts.kept()).toBe(true);
    expect(open(storage).get(C, 'A3-2').annotations).toHaveLength(2);
  });

  it('退出登录、断开主机时清掉这台主机的', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 0));
    drafts.clear();
    expect(drafts.get(C, 'A3-2').annotations).toEqual([]);
    expect(open(storage).get(C, 'A3-2').annotations).toEqual([]);
  });
});

const nothing = () => {
  throw new Error('不该发');
};

describe('发送', () => {
  it('成功：发出去的批注和整体意见没了，等的时候新写的还在', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', ' 一句 ');
    const went: unknown[] = [];
    let answer = (_: { seq: number }) => {};
    const sent = drafts.send(C, ['A3-2'], (going) => {
      went.push(...going.map(({ artifact, words, annotations }) => [artifact, words, annotations.map(({ id }) => id)]));
      return new Promise<{ seq: number }>((resolve) => (answer = resolve));
    });
    expect(went).toEqual([['A3-2', ' 一句 ', ['b', 'a']]]);
    expect(drafts.get(C, 'A3-2').sending).toBe(true);
    drafts.add(C, 'A3-2', note('c', 0));
    // Pressed again: it does not go twice.
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    answer({ seq: 9 });
    expect(await sent).toBe(true);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '', sending: false, failure: null });
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['c']);
    expect(
      open(storage)
        .get(C, 'A3-2')
        .annotations.map(({ id }) => id),
    ).toEqual(['c']);
  });

  it('几个文件一起发：各带各的，没写的不去；失败时一个都不动', async () => {
    const drafts = open();
    drafts.write(C, 'A3-2', '整体不错');
    drafts.add(C, 'A5-1', note('a', 0));
    drafts.add(C, 'A8-1', note('b', 0));
    let went: Going[] = [];
    const deliver = (going: Going[]) => {
      went = going;
      return Promise.resolve({ seq: 9 });
    };
    expect(await drafts.send(C, ['A3-2', 'A4-1', 'A5-1'], () => Promise.reject(new Error('断了')))).toBe(false);
    expect(['A3-2', 'A5-1'].map((each) => drafts.get(C, each).failure)).toEqual(['Error: 断了', 'Error: 断了']);
    expect(await drafts.send(C, ['A3-2', 'A4-1', 'A5-1'], deliver)).toBe(true);
    expect(commentRefs(went)).toEqual([
      { to: 'A3-2', text: '整体不错' },
      { to: 'A5-1', quote: '引文 a', text: '话 a' },
    ]);
    expect(['A3-2', 'A5-1', 'A8-1'].map((each) => commentCount(drafts.get(C, each)))).toEqual([0, 0, 1]);
    expect(drafts.get(C, 'A5-1').placed).toEqual({ 9: [0] });
  });

  it('LGTM 什么都没写也能发，等回答时不会再发一次', async () => {
    const drafts = open();
    drafts.decide(C, 'A3-2', 'lgtm');
    let answer = (_: { seq: number }) => {};
    let went: Going[] = [];
    const sent = drafts.send(C, ['A3-2'], (going) => {
      went = going;
      return new Promise<{ seq: number }>((resolve) => (answer = resolve));
    });
    expect([reviewOf(went), commentRefs(went)]).toEqual([[{ artifact: 'A3-2', verdict: 'lgtm' }], []]);
    expect(drafts.get(C, 'A3-2').sending).toBe(true);
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    answer({ seq: 9 });
    expect(await sent).toBe(true);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ sending: false, placed: {}, verdict: null });
  });

  it('失败：批注和整体意见都不动，写出原因；再改一下原因就收起', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    drafts.write(C, 'A3-2', '一句');
    const sent = await drafts.send(C, ['A3-2'], () => Promise.reject(new Error('断了')), {
      failed: (error) => `没发出去：${(error as Error).message}`,
    });
    expect(sent).toBe(false);
    expect(drafts.get(C, 'A3-2')).toMatchObject({ words: '一句', sending: false, failure: '没发出去：断了' });
    expect(drafts.get(C, 'A3-2').annotations).toHaveLength(1);
    drafts.edit(C, 'A3-2', 'a', '改');
    expect(drafts.get(C, 'A3-2').failure).toBeNull();
  });

  it('只写了整体意见也能发；什么都没写、整体意见开头是 @名字或太长：不发', async () => {
    const drafts = open();
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    drafts.write(C, 'A3-2', ' \n');
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    drafts.write(C, 'A3-2', '@search-cli 看一下');
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    drafts.decide(C, 'A3-2', 'lgtm');
    expect(await drafts.send(C, ['A3-2'], nothing)).toBe(false);
    expect(annotationHold('@search-cli 看一下')).toBe('意见只发给 Coordinator。要直接对 search-cli 说，请另发一条消息');
    expect(annotationHold('给 @search-cli 的')).toBeUndefined();
    expect(annotationHold('')).toBeUndefined();
    expect(annotationHold('字'.repeat(8193))).toBe('写了 8,193 个字，整体意见最多 8,192 个字');
    drafts.write(C, 'A3-2', '一句');
    expect(await drafts.send(C, ['A3-2'], () => Promise.resolve({ seq: 9 }))).toBe(true);
  });

  it('等的时候清掉了（换了账号）：回来的结果不动新的草稿', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    let answer = (_: { seq: number }) => {};
    const sent = drafts.send(C, ['A3-2'], () => new Promise<{ seq: number }>((resolve) => (answer = resolve)));
    drafts.clear();
    drafts.add(C, 'A3-2', note('a', 5));
    answer({ seq: 9 });
    await sent;
    await settle();
    expect(drafts.get(C, 'A3-2').annotations).toHaveLength(1);
  });

  it('发出的是原话：整体意见在前，批注带引文，按正文里的先后', () => {
    const draft = {
      ...open().get(C, 'A3-2'),
      artifact: 'A3-2',
      words: ' 整体 ',
      annotations: [note('a', 40, ' 原样 \n'), note('b', 10)],
    };
    expect(commentRefs(goingNow([draft]))).toEqual([
      { to: 'A3-2', text: ' 整体 ' },
      { to: 'A3-2', quote: '引文 b', text: '话 b' },
      { to: 'A3-2', quote: '引文 a', text: ' 原样 \n' },
    ]);
  });
});

// Nothing goes with the press: LGTM and shelving are kept like the comments until they are sent together
// (kb/plans/2026-12-23-review-together/index.md).
describe('点了还没发的 LGTM 和搁置', () => {
  const kept = (drafts: ReturnType<typeof open>, artifact = 'A3-2') => {
    const { verdict, why } = drafts.get(C, artifact);
    return { verdict, why };
  };
  const NONE = { verdict: null, why: '' };

  it('点了再撤，关掉再打开都在；和意见存在一起', () => {
    const storage = browser();
    const first = open(storage);
    expect(kept(first)).toEqual(NONE);
    first.write(C, 'A3-2', '一句');
    first.decide(C, 'A3-2', 'lgtm');
    first.decide(C, 'A5-1', 'shelved', ' 先等数据 ');
    const again = open(storage);
    expect([kept(again), again.get(C, 'A3-2').words]).toEqual([{ verdict: 'lgtm', why: '' }, '一句']);
    expect(kept(again, 'A5-1')).toEqual({ verdict: 'shelved', why: ' 先等数据 ' });
    again.decide(C, 'A3-2', null);
    again.decide(C, 'A5-1', null);
    expect([kept(open(storage)), kept(open(storage), 'A5-1')]).toEqual([NONE, NONE]);
    expect(open(storage).get(C, 'A3-2').words).toBe('一句');
  });

  it('以前存下的没有这两样，照常读；存坏的当没点', () => {
    const storage = browser();
    const held = { annotations: [note('a', 3)], words: '一句' };
    storage.setItem(
      'vibench.annotations.v1:local',
      JSON.stringify({ c1: { 'A3-2': held, 'A4-1': { ...held, verdict: 'yes', why: 7 } } }),
    );
    for (const artifact of ['A3-2', 'A4-1'])
      expect(open(storage).get(C, artifact)).toMatchObject({ annotations: [note('a', 3)], words: '一句', ...NONE });
  });

  it('几份一起发：LGTM 带着意见；搁置只带附的话，写好的意见留着；发出去的清掉', async () => {
    const drafts = open();
    drafts.write(C, 'A3-2', '不错');
    drafts.decide(C, 'A3-2', 'lgtm');
    drafts.write(C, 'A5-1', '还没想好的意见');
    drafts.decide(C, 'A5-1', 'shelved', '先等数据');
    drafts.write(C, 'A8-1', '要改');
    let went: Going[] = [];
    await drafts.send(C, ['A3-2', 'A5-1', 'A8-1', 'A9-1'], (going) => {
      went = going;
      return Promise.resolve({ seq: 9 });
    });
    expect(reviewOf(went)).toEqual([
      { artifact: 'A3-2', verdict: 'lgtm' },
      { artifact: 'A5-1', verdict: 'shelved' },
    ]);
    expect(commentRefs(went)).toEqual([
      { to: 'A3-2', text: '不错' },
      { to: 'A5-1', text: '先等数据' },
      { to: 'A8-1', text: '要改' },
    ]);
    for (const artifact of ['A3-2', 'A5-1', 'A8-1']) expect(kept(drafts, artifact)).toEqual(NONE);
    expect(['A3-2', 'A5-1', 'A8-1'].map((each) => drafts.get(C, each).words)).toEqual(['', '还没想好的意见', '']);
  });

  it('附的话开头是 @名字：不发。搁置的那一份，写坏的意见不挡着', async () => {
    const drafts = open();
    drafts.decide(C, 'A5-1', 'shelved', '@search-cli 等等');
    expect(await drafts.send(C, ['A5-1'], nothing)).toBe(false);
    drafts.decide(C, 'A5-1', 'shelved', '等等');
    drafts.write(C, 'A5-1', '@search-cli 看一下');
    expect(await drafts.send(C, ['A5-1'], () => Promise.resolve({ seq: 9 }))).toBe(true);
    expect(drafts.get(C, 'A5-1').words).toBe('@search-cli 看一下');
  });

  it('发的途中又改了主意：改过的留着；没发出去的一个都不动', async () => {
    const drafts = open();
    drafts.decide(C, 'A3-2', 'lgtm');
    drafts.decide(C, 'A5-1', 'shelved', '甲');
    let answer = (_: { seq: number }) => {};
    const sent = drafts.send(
      C,
      ['A3-2', 'A5-1'],
      () => new Promise<{ seq: number }>((resolve) => (answer = resolve)),
    );
    drafts.decide(C, 'A3-2', 'shelved', '还是等等');
    drafts.decide(C, 'A5-1', 'shelved', '乙');
    answer({ seq: 9 });
    await sent;
    expect([kept(drafts), kept(drafts, 'A5-1')]).toEqual([
      { verdict: 'shelved', why: '还是等等' },
      { verdict: 'shelved', why: '乙' },
    ]);
    await drafts.send(C, ['A3-2', 'A5-1'], () => Promise.reject(new Error('断了')));
    expect([kept(drafts), drafts.get(C, 'A3-2').failure]).toEqual([
      { verdict: 'shelved', why: '还是等等' },
      'Error: 断了',
    ]);
    drafts.decide(C, 'A3-2', null);
    expect(drafts.get(C, 'A3-2').failure).toBeNull();
  });

  it('取消发出的消息：LGTM、搁置附的话和意见都回来，两个标签页只放回一次；又点过的留着新的', () => {
    const storage = browser();
    const [one, other] = [open(storage), open(storage)];
    const gone = cancelled(
      9,
      '',
      [
        { to: 'A3-2', text: '不错' },
        { to: 'A5-1', text: '先等数据' },
      ],
      [
        { artifact: 'A3-2', verdict: 'lgtm' },
        { artifact: 'A5-1', verdict: 'shelved' },
        { artifact: 'A8-1', verdict: 'lgtm' },
        { artifact: 'A9-1', verdict: 'lgtm' },
      ],
    );
    one.decide(C, 'A9-1', 'shelved', '改主意了');
    one.takeBack(C, gone);
    other.takeBack(C, gone);
    const now = open(storage);
    expect(['A3-2', 'A5-1', 'A8-1', 'A9-1'].map((each) => kept(now, each))).toEqual([
      { verdict: 'lgtm', why: '' },
      { verdict: 'shelved', why: '先等数据' },
      { verdict: 'lgtm', why: '' },
      { verdict: 'shelved', why: '改主意了' },
    ]);
    expect(['A3-2', 'A5-1'].map((each) => now.get(C, each).words)).toEqual(['不错', '']);
    expect(now.takenBack(C, gone)).toEqual({ lgtm: 2, shelved: 1, comments: 1 });
    expect(backWords([now.takenBack(C, gone)])).toBe('2 个 LGTM、搁置和 1 条意见');
    // Taken off again it stays off, whoever hears of it later.
    now.decide(C, 'A8-1', null);
    now.takeBack(C, gone);
    expect(kept(now, 'A8-1')).toEqual(NONE);
    expect(now.takenBack(C, gone).lgtm).toBe(1);
  });

  it('放回了什么，写成一句', () => {
    const back = (lgtm: number, shelved: number, comments: number) => backWords([{ lgtm, shelved, comments }]);
    expect([back(0, 0, 0), back(1, 0, 0), back(1, 0, 2), back(0, 1, 0), back(0, 0, 3)]).toEqual([
      null,
      'LGTM',
      'LGTM 和 2 条意见',
      '搁置',
      '3 条意见',
    ]);
  });

  it('一份做了什么：标签、Review 和离开时的提问里是同一句', () => {
    const { get, ...drafts } = open();
    const did = () => didWords(get(C, 'A3-2'));
    expect(did()).toBe('');
    drafts.write(C, 'A3-2', '一句');
    expect(did()).toBe('1 条意见');
    drafts.decide(C, 'A3-2', 'lgtm');
    expect(did()).toBe('LGTM，1 条意见');
    drafts.decide(C, 'A3-2', 'shelved');
    expect(did()).toBe('搁置');
    drafts.write(C, 'A3-2', '');
    drafts.decide(C, 'A3-2', 'lgtm');
    expect(did()).toBe('LGTM');
  });
});

describe('取消发送', () => {
  const texts = (drafts: ReturnType<typeof open>, artifact = 'A3-2') =>
    inTextOrder(drafts.get(C, artifact).annotations).map(({ text }) => text);

  /** Sends what the versions have as message `seq`; what it became once cancelled. */
  async function sendAs(drafts: ReturnType<typeof open>, seq: number, artifacts = ['A3-2']) {
    let went: CoordinatorRef[] = [];
    await drafts.send(C, artifacts, (going) => {
      went = commentRefs(going);
      return Promise.resolve({ seq });
    });
    return cancelled(seq, '', went);
  }

  it('放回没发：原来的引文、位置和话，整体意见也回来，刷新后还在', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40, ' 原样 \n'));
    drafts.add(C, 'A3-2', note('b', 10));
    drafts.write(C, 'A3-2', ' 其余没问题 ');
    const gone = await sendAs(drafts, 77);
    expect(texts(drafts)).toEqual([]);
    expect(drafts.takenBack(C, gone).comments).toBe(0);
    drafts.takeBack(C, gone);
    const back = open(storage).get(C, 'A3-2');
    expect(inTextOrder(back.annotations)).toEqual([
      { ...note('b', 10), id: expect.any(String) },
      { ...note('a', 40, ' 原样 \n'), id: expect.any(String) },
    ]);
    expect(back).toMatchObject({ words: ' 其余没问题 ', placed: {} });
    expect(drafts.takenBack(C, gone).comments).toBe(3);
    // They are drafts like any other: changed, deleted, sent again.
    const [first, second] = inTextOrder(back.annotations);
    drafts.edit(C, 'A3-2', first!.id, '改过');
    drafts.remove(C, 'A3-2', second!.id);
    expect(drafts.takenBack(C, gone).comments).toBe(2);
    const again = await sendAs(drafts, 78);
    expect(again).toMatchObject({
      content: {
        refs: [
          { to: 'A3-2', text: ' 其余没问题 ' },
          { to: 'A3-2', quote: '引文 b', text: '改过' },
        ],
      },
    });
    expect(drafts.get(C, 'A3-2')).toMatchObject({ annotations: [], words: '' });
    expect(drafts.takenBack(C, gone).comments).toBe(0);
  });

  it('取消之前又写了新的：新旧都在，两份整体意见也都在', async () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.write(C, 'A3-2', '先说的');
    const gone = await sendAs(drafts, 77);
    drafts.add(C, 'A3-2', note('c', 20));
    drafts.write(C, 'A3-2', '后说的');
    drafts.takeBack(C, gone);
    expect(texts(drafts)).toEqual(['话 c', '话 a']);
    expect(drafts.get(C, 'A3-2').words).toBe('先说的\n后说的');
  });

  it('两个标签页都知道取消了：只放回一次，只有整体意见的也是', async () => {
    const storage = browser();
    const [one, other] = [open(storage), open(storage)];
    one.add(C, 'A3-2', note('a', 40));
    one.write(C, 'A3-2', '一句');
    one.write(C, 'A5-1', '另一句');
    const gone = await sendAs(one, 77, ['A3-2', 'A5-1']);
    one.takeBack(C, gone);
    other.takeBack(C, gone);
    expect(other.get(C, 'A3-2')).toMatchObject({ words: '一句', annotations: [{ text: '话 a' }] });
    expect(other.get(C, 'A3-2').annotations).toHaveLength(1);
    expect(other.get(C, 'A5-1').words).toBe('另一句');
  });

  it('在别的设备上发的：没有记下位置，按发出的次序放回；一条消息里的几版各回各的', () => {
    const drafts = open();
    const gone = cancelled(9, '', [
      { to: 'A3-2', quote: '一', text: '甲' },
      { to: 'A4-1', text: '整体' },
      { to: 'A4-1', quote: '三', text: '丙' },
      { to: 'A3-2', quote: '二', text: '乙' },
    ]);
    drafts.takeBack(C, gone);
    expect(texts(drafts)).toEqual(['甲', '乙']);
    expect(texts(drafts, 'A4-1')).toEqual(['丙']);
    expect([drafts.get(C, 'A3-2').words, drafts.get(C, 'A4-1').words]).toEqual(['', '整体']);
    expect(drafts.takenBack(C, gone).comments).toBe(4);
    expect(drafts.takenBack(C, cancelled(9, '一句', [])).comments).toBe(0);
  });

  it('升级之前发的，话写在消息正文里：跟着第一版回来', () => {
    const drafts = open();
    drafts.takeBack(C, cancelled(9, '一句', [{ to: 'A3-2', quote: '一', text: '甲' }]));
    expect(drafts.get(C, 'A3-2').words).toBe('一句');
  });

  it('没有意见的消息取消了：草稿不动', () => {
    const drafts = open();
    drafts.add(C, 'A3-2', note('a', 0));
    const before = drafts.get(C, 'A3-2');
    drafts.takeBack(C, cancelled(9, '只是一句话', []));
    drafts.takeBack(C, cancelled(10, '一条回复', [{ to: 'E:4' }]));
    expect(drafts.get(C, 'A3-2')).toBe(before);
  });

  it('任意次序的写、删、发、取消：每条批注和每句整体意见都恰好在一处，位置不变', async () => {
    const step = fc.record({
      what: fc.constantFrom('add', 'add', 'say', 'remove', 'send', 'cancel'),
      at: fc.nat({ max: 200 }),
      reopen: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 30 }), async (steps) => {
        const storage = browser();
        let drafts = open(storage);
        const written = new Map<string, number>();
        const said: string[] = [];
        let sent: ThreadEntry[] = [];
        for (const [n, { what, at, reopen }] of steps.entries()) {
          if (reopen) drafts = open(storage);
          const held = drafts.get(C, 'A3-2');
          if (what === 'add') {
            drafts.add(C, 'A3-2', note(`n${n}`, at, `批注${n}。`));
            written.set(`批注${n}。`, at);
          } else if (what === 'say') {
            drafts.write(C, 'A3-2', `${held.words}说${n}。`);
            said.push(`说${n}。`);
          } else if (what === 'remove' && held.annotations.length > 0) {
            const { id, text } = held.annotations[at % held.annotations.length]!;
            drafts.remove(C, 'A3-2', id);
            written.delete(text);
          } else if (what === 'send' && commentCount(held) > 0) sent.push(await sendAs(drafts, 100 + n));
          else if (what === 'cancel' && sent.length > 0) {
            const gone = sent[at % sent.length]!;
            sent = sent.filter((entry) => entry !== gone);
            drafts.takeBack(C, gone);
          }
        }
        const { annotations, words } = open(storage).get(C, 'A3-2');
        const refs = sent.flatMap((entry) => (entry.kind === 'user.message' ? (entry.content.refs ?? []) : []));
        const passages = refs.flatMap((ref) => ('quote' in ref ? [ref.text] : []));
        const whole = refs.flatMap((ref) => ('text' in ref && !('quote' in ref) ? [ref.text] : []));
        expect([...annotations.map(({ text }) => text), ...passages].toSorted()).toEqual(
          [...written.keys()].toSorted(),
        );
        for (const { text, start } of annotations) expect(start).toBe(written.get(text));
        const all = [words, ...whole].join('');
        for (const each of said) expect(all.split(each)).toHaveLength(2);
      }),
      { seed: 20261222, numRuns: 200 },
    );
  });
});

describe('引文和话的上限', () => {
  it('2,000 个字可以，2,001 个不行，写明选了多少', () => {
    expect(quoteHold('字'.repeat(2000), 0)).toBeUndefined();
    expect(quoteHold('字'.repeat(2314), 0)).toBe(
      '选中了 2,314 个字，一条批注最多引 2,000 个字。选短一些再写，或者分成两条',
    );
  });

  it('没发的已经有 50 条：先发出去', () => {
    expect(quoteHold('字', 49)).toBeUndefined();
    expect(quoteHold('字', 50)).toBe('一次最多发 50 条意见，没发的已经有 50 条。先发出去再写');
  });

  it('取消之后超过 50 条：先发整体意见和正文里在前的，剩下的留着', async () => {
    const drafts = open();
    for (let n = 0; n < 53; n += 1) drafts.add(C, 'A3-2', note(`n${n}`, 1000 - n));
    drafts.write(C, 'A3-2', '一句');
    let went: Going[] = [];
    await drafts.send(C, ['A3-2'], (going) => {
      went = going;
      return Promise.resolve({ seq: 9 });
    });
    const ids = went[0]!.annotations.map(({ id }) => id);
    expect([went.length, went[0]!.words, ids.length, ids[0], ids.at(-1)]).toEqual([1, '一句', 49, 'n52', 'n4']);
    expect(drafts.get(C, 'A3-2').annotations.map(({ id }) => id)).toEqual(['n0', 'n1', 'n2', 'n3']);
    expect(drafts.get(C, 'A3-2').words).toBe('');
  });

  it('几个文件加起来超过 50 条：一份要么整份走，要么整份留到下一次；LGTM 跟着它自己的意见', () => {
    const many = (artifact: string, count: number, verdict: AnnotationDraft['verdict'] = null) => ({
      ...open().get(C, artifact),
      artifact,
      words: '整体',
      annotations: Array.from({ length: count }, (_, n) => note(`${artifact}-${n}`, n)),
      verdict,
    });
    const going = goingNow([many('A3-1', 30), many('A4-1', 30, 'lgtm'), many('A5-1', 3, 'lgtm')]);
    expect(going.map((each) => [each.artifact, commentCount(each), each.verdict])).toEqual([
      ['A3-1', 31, null],
      ['A5-1', 4, 'lgtm'],
    ]);
    // Alone it could never go whole.
    expect(goingNow([many('A4-1', 60, 'lgtm')]).map((each) => [commentCount(each), each.verdict])).toEqual([
      [50, 'lgtm'],
    ]);
  });
});

describe('已发的', () => {
  it('整体意见在组里单列，数在一起，正文里不标', () => {
    const [group] = sentGroups([
      { entry: 12, at: AT, quote: '一', item: null, file: null, spot: null, text: '甲', images: [] },
      { entry: 12, at: AT, quote: null, item: null, file: null, spot: null, text: '整体不错', images: [] },
      { entry: 12, at: AT, quote: '二', item: null, file: null, spot: null, text: '乙', images: [] },
    ]);
    expect(group!.whole.map(({ text }) => text)).toEqual(['整体不错']);
    expect(group!.annotations.map(({ id, text }) => [id, text])).toEqual([
      ['12-0', '甲'],
      ['12-1', '乙'],
    ]);
    expect(placeSent([group!], { 12: [0, 1] }, '一二').map(({ start }) => start)).toEqual([0, 1]);
  });

  const sent = [
    { entry: 12, at: '2026-12-22T03:15:00.000Z', quote: '一', item: null, file: null, spot: null, text: '甲', images: [] },
    { entry: 12, at: '2026-12-22T03:15:00.000Z', quote: '二', item: null, file: null, spot: null, text: '乙', images: [] },
    { entry: 30, at: '2026-12-22T05:00:00.000Z', quote: '一', item: null, file: null, spot: null, text: '丙', images: [] },
  ];

  it('每次发送一组，新的在前，组里次序不变', () => {
    expect(sentGroups(sent).map(({ entry, annotations }) => [entry, annotations.map(({ text }) => text)])).toEqual([
      [30, ['丙']],
      [12, ['甲', '乙']],
    ]);
  });

  it('刚发的写「刚才」，早些的写几点', () => {
    const at = new Date(2026, 11, 22, 11, 15).toISOString();
    expect(sentLabel(at, new Date(2026, 11, 22, 11, 15, 40))).toBe('刚才发给 Coordinator');
    expect(sentLabel(at, new Date(2026, 11, 22, 15, 0))).toBe('今天 11:15 发给 Coordinator');
    expect(sentLabel(at, new Date(2026, 11, 23, 15, 0))).toBe('昨天 11:15 发给 Coordinator');
  });

  it('在正文里找回来：重复出现的词，这台设备发的回到原处，别的取同一次里前一条之后的那处', () => {
    const text = '一二一二一';
    const placed = (starts: Record<number, number[]>) =>
      placeSent(sentGroups(sent), starts, text).map(({ id, start }) => [id, start]);
    expect(placed({})).toEqual([
      ['30-0', 0],
      ['12-0', 0],
      ['12-1', 1],
    ]);
    expect(placed({ 12: [2, 3] })).toEqual([
      ['30-0', 0],
      ['12-0', 2],
      ['12-1', 3],
    ]);
    // One sent from another device: the second goes on from the first, never back before it.
    const later = [
      { entry: 40, at: AT, quote: '二', item: null, file: null, spot: null, text: '甲', images: [] },
      { entry: 40, at: AT, quote: '一', item: null, file: null, spot: null, text: '乙', images: [] },
    ];
    expect(placeSent(sentGroups(later), {}, text).map(({ start }) => start)).toEqual([1, 2]);
  });

  it('发出去之后这台设备记得每条在哪', async () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.add(C, 'A3-2', note('a', 40));
    drafts.add(C, 'A3-2', note('b', 10));
    await drafts.send(C, ['A3-2'], () => Promise.resolve({ seq: 77 }));
    expect(open(storage).get(C, 'A3-2').placed).toEqual({ 77: [10, 40] });
  });

  it('正文里没有的不标', () => {
    expect(placeSent(sentGroups([{ entry: 1, at: AT, quote: '没有', item: null, file: null, spot: null, text: '话', images: [] }]), {}, '正文')).toEqual([]);
  });
});

describe('Thread 上和文件上写什么', () => {
  it('一条消息给哪一版提了几条意见，整体意见也算；回复和普通的话没有', () => {
    const says = (refs?: unknown) =>
      ({ ...userSays(3, AT, ''), content: { text: '', ...(refs ? { refs } : {}) } }) as unknown as ThreadEntry;
    expect(
      pointedComments(
        says([
          { to: 'A3-2', quote: '一', text: '甲' },
          { to: 'A3-2', text: '整体' },
          { to: 'A5-1', text: '也行' },
        ]),
      ),
    ).toEqual([
      { artifact: 'A3-2', count: 2, parts: 1, whole: ['整体'], pictures: [] },
      { artifact: 'A5-1', count: 1, parts: 0, whole: ['也行'], pictures: [] },
    ]);
    expect(annotatedWords({ artifact: 'A3-2', count: 2 }, '搜索接口的 plan')).toBe(
      '给 A3-2 搜索接口的 plan 提了 2 条意见',
    );
    expect(pointedComments(says([{ to: 'E:4' }]))).toEqual([]);
    expect(pointedComments(says())).toEqual([]);
  });

  it('没发的提醒：最新版上有就写几条，在旧版上写明是哪一版，内容清理了的不算', () => {
    const version = (n: number, clearedAt: string | null = null) =>
      ({ n: 3, version: n, path: '/p', entry: n, clearedAt }) as unknown as CoordinatorArtifact;
    const versions = [version(3), version(2), version(1)];
    const draft = (count: number, verdict: AnnotationDraft['verdict'] = null) => ({
      ...open().get(C, 'A3-1'),
      annotations: Array.from({ length: count }, (_, n) => note(`${n}`, n)),
      verdict,
    });
    const counts = (held: Record<string, number>) => (id: string) => draft(held[id] ?? 0);
    const said = (count: number, verdict: AnnotationDraft['verdict'], old?: boolean) =>
      unsentOf([version(1)], () => draft(count, verdict), old)?.words;
    expect([said(0, 'lgtm'), said(0, 'shelved'), said(1, 'lgtm'), said(2, 'shelved')]).toEqual([
      'LGTM 没发',
      '搁置没发',
      'LGTM 和 1 条意见没发',
      '搁置没发',
    ]);
    // An LGTM of a version the file has moved on from does not go any more: only what was written there does.
    expect([said(0, 'lgtm', true), said(1, 'lgtm', true)]).toEqual([undefined, '1 条意见没发']);
    expect(unsentOf(versions, (id) => draft(0, id === 'A3-3' ? null : 'lgtm'))).toBeNull();
    expect(unsentOf(versions, counts({}))).toBeNull();
    expect(unsentOf(versions, counts({ 'A3-3': 3, 'A3-1': 1 }))).toEqual({
      artifact: versions[0],
      words: '3 条意见没发',
    });
    expect(unsentOf(versions, counts({ 'A3-1': 1, 'A3-2': 2 }))).toEqual({
      artifact: versions[1],
      words: 'A3-2 上 2 条意见没发',
    });
    expect(unsentOf([version(1, AT)], counts({ 'A3-1': 1 }))).toBeNull();
  });
});

// A Markdown file that came along with an Artifact takes annotations like the main one does
// (kb/plans/2026-12-22-plan-page/index.md, P8).
describe('附带的 Markdown 上的批注', () => {
  const MAIN = 'A3-2';
  const PLAN = 'plan/index.md';
  const FILES = [undefined, PLAN, 'plan/api.md', 'b.md'];
  const on = (file: string | undefined, id: string, start: number): DraftAnnotation => ({
    ...note(id, start),
    ...(file && { file }),
  });
  const send = async (drafts: ReturnType<typeof open>, seq: number) => {
    let refs: CoordinatorRef[] = [];
    await drafts.send(C, [MAIN], (going) => {
      refs = commentRefs(going);
      return Promise.resolve({ seq });
    });
    return refs;
  };

  it('草稿记下写在哪个文件上；以前存下的没有写，是主文件的', () => {
    const storage = browser();
    open(storage).add(C, MAIN, on(PLAN, 'a', 40));
    open(storage).add(C, MAIN, on(undefined, 'b', 10));
    expect(open(storage).get(C, MAIN).annotations).toEqual([on(PLAN, 'a', 40), on(undefined, 'b', 10)]);
    const kept = JSON.stringify({ c1: { [MAIN]: { annotations: [note('old', 3), { ...note('bad', 3), file: 7 }] } } });
    storage.setItem('vibench.annotations.v1:local', kept);
    expect(open(storage).get(C, MAIN).annotations).toEqual([note('old', 3)]);
  });

  it('几个文件上的一起发：主文件在前，各文件里按正文的先后，写明是哪个文件', async () => {
    const drafts = open();
    drafts.add(C, MAIN, on(PLAN, 'late', 40));
    drafts.add(C, MAIN, on('b.md', 'other', 5));
    drafts.add(C, MAIN, on(PLAN, 'early', 10));
    drafts.add(C, MAIN, on(undefined, 'main', 90));
    expect(await send(drafts, 9)).toEqual([
      { to: MAIN, quote: '引文 main', text: '话 main' },
      { to: MAIN, file: 'b.md', quote: '引文 other', text: '话 other' },
      { to: MAIN, file: PLAN, quote: '引文 early', text: '话 early' },
      { to: MAIN, file: PLAN, quote: '引文 late', text: '话 late' },
    ]);
    expect(drafts.get(C, MAIN).annotations).toEqual([]);
  });

  it('列表按文件分组：主文件在前，组里按正文的先后', () => {
    const held = inTextOrder([on(PLAN, 'c', 40), on('b.md', 'b', 5), on(undefined, 'a', 90), on(PLAN, 'd', 10)]);
    expect(byFile(held).map(({ file, annotations }) => [file, annotations.map(({ id }) => id)])).toEqual([
      [undefined, ['a']],
      ['b.md', ['b']],
      [PLAN, ['d', 'c']],
    ]);
    expect(byFile([])).toEqual([]);
  });

  it('已发的只标在它那个文件里；同一句两个文件都有也不串', async () => {
    const [first, second] = [on('b.md', 'x', 4), on(PLAN, 'y', 8)].map((each) => ({ ...each, quote: '同一句' }));
    const drafts = open();
    for (const each of [first!, second!]) drafts.add(C, MAIN, each);
    const refs = await send(drafts, 9);
    const read = refs.map((ref) => ({ entry: 9, at: AT, quote: null, item: null, file: null, text: '', ...ref, spot: null, images: [] }));
    const groups = sentGroups(read);
    const { placed } = drafts.get(C, MAIN);
    const text = '同一句，同一句，同一句';
    const marked = (file?: string) => placeSent(groups, placed, text, file).map(({ id, start }) => [id, start]);
    expect(marked()).toEqual([]);
    expect(marked('b.md')).toEqual([['9-0', 4]]);
    expect(marked(PLAN)).toEqual([['9-1', 8]]);
  });

  it('任意几条发出又取消，每条都恰好回来一次，在原来的文件、原来的位置', async () => {
    const one = fc.record({ file: fc.constantFrom(...FILES), at: fc.nat({ max: 200 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(one, { maxLength: 8 }), async (said) => {
        const storage = browser();
        const drafts = open(storage);
        said.forEach(({ file, at }, n) => drafts.add(C, MAIN, on(file, `n${n}`, at)));
        const refs = await send(drafts, 9);
        drafts.takeBack(C, cancelled(9, '', refs));
        const back = open(storage).get(C, MAIN).annotations;
        const told = (all: readonly DraftAnnotation[]) =>
          all.map(({ text, file, start }) => [text, file ?? '', start].join('\n')).toSorted();
        expect(told(back)).toEqual(told(said.map(({ file, at }, n) => on(file, `n${n}`, at))));
      }),
    );
  });
});

// An item of an acceptance page takes comments like a passage does (verification-evidence.md, PRD points 6 and 7).
describe('对验收页上一项的意见', () => {
  const PAGE = 'A9-2';
  const on = (id: string, item = 'C5', text = `话 ${id}`) => ({ id, item, text });

  it('存在这台设备上，能改能删；以前存下的草稿没有这一样，照常读', () => {
    const storage = browser();
    const drafts = open(storage);
    drafts.addItem(C, PAGE, on('a'));
    drafts.addItem(C, PAGE, on('b', 'C1'));
    drafts.addItem(C, PAGE, on('c', 'C1'));
    drafts.edit(C, PAGE, 'a', '改过');
    drafts.remove(C, PAGE, 'c');
    expect(open(storage).get(C, PAGE).items).toEqual([on('a', 'C5', '改过'), on('b', 'C1')]);
    expect(commentCount(drafts.get(C, PAGE))).toBe(2);
    storage.setItem('vibench.annotations.v1:local', '{"c1":{"A9-2":{"annotations":[],"words":"一句"}}}');
    expect(open(storage).get(C, PAGE)).toMatchObject({ words: '一句', items: [] });
  });

  it('和整页的意见、别的文件的批注一起发，原话不动；发出去的没了，后写的还在', async () => {
    const drafts = open();
    drafts.addItem(C, PAGE, on('a', 'C5', ' 太长 \n'));
    drafts.addItem(C, PAGE, on('b', 'C1'));
    drafts.write(C, PAGE, '其余可以');
    drafts.add(C, 'A3-2', note('p', 0));
    let went: Going[] = [];
    const sent = drafts.send(C, [PAGE, 'A3-2'], (going) => {
      went = going;
      drafts.addItem(C, PAGE, on('late', 'C2'));
      return Promise.resolve({ seq: 9 });
    });
    expect(await sent).toBe(true);
    expect(commentRefs(went)).toEqual([
      { to: PAGE, text: '其余可以' },
      { to: PAGE, item: 'C5', text: ' 太长 \n' },
      { to: PAGE, item: 'C1', text: '话 b' },
      { to: 'A3-2', quote: '引文 p', text: '话 p' },
    ]);
    expect(drafts.get(C, PAGE)).toMatchObject({ words: '', items: [on('late', 'C2')] });
  });

  it('取消发送：每条回到它的那一项，刷新后还在，两个标签页只放回一次', () => {
    const storage = browser();
    const [one, other] = [open(storage), open(storage)];
    const gone = cancelled(9, '', [
      { to: PAGE, item: 'C5', text: '太长' },
      { to: PAGE, text: '其余可以' },
      { to: PAGE, item: 'C1', text: '图换一张' },
    ]);
    one.addItem(C, PAGE, on('new', 'C1'));
    one.takeBack(C, gone);
    other.takeBack(C, gone);
    const back = open(storage).get(C, PAGE);
    expect(back.items.map(({ item, text }) => [item, text])).toEqual([
      ['C5', '太长'],
      ['C1', '图换一张'],
      ['C1', '话 new'],
    ]);
    expect(back.words).toBe('其余可以');
    expect(one.takenBack(C, gone).comments).toBe(3);
    one.remove(C, PAGE, back.items[0]!.id);
    expect(one.takenBack(C, gone).comments).toBe(2);
  });

  it('任意几条意见发出又取消，每条都恰好回来一次，带着原来的那一项和原话', async () => {
    const one = fc.record({ item: fc.constantFrom('C1', 'C2', 'C30'), text: fc.string({ minLength: 1 }) });
    await fc.assert(
      fc.asyncProperty(fc.array(one, { maxLength: 8 }), fc.boolean(), async (said, again) => {
        const drafts = open();
        said.forEach((each, n) => drafts.addItem(C, PAGE, { id: `n${n}`, ...each }));
        let seq = 9;
        for (const _ of again ? [1, 2] : [1]) {
          let refs: CoordinatorRef[] = [];
          await drafts.send(C, [PAGE], (going) => {
            refs = commentRefs(going);
            return Promise.resolve({ seq: seq + 1 });
          });
          seq += 1;
          drafts.takeBack(C, cancelled(seq, '', refs));
        }
        expect(drafts.get(C, PAGE).items.map(({ item, text }) => ({ item, text }))).toEqual(said);
      }),
    );
  });

  it('一条消息说的：项上的和引文上的一样，不算对整份文件的；已发的按项列', () => {
    const entry = userPoints(userSays(9, AT, ''), [
      { to: PAGE, item: 'C5', text: '太长' },
      { to: PAGE, text: '其余可以' },
    ]);
    expect(pointedComments(entry)).toEqual([{ artifact: PAGE, count: 2, parts: 1, whole: ['其余可以'], pictures: [] }]);
    const said = { entry: 9, at: AT };
    expect(
      sentGroups([
        { ...said, quote: null, item: 'C5', file: null, spot: null, text: '太长', images: [] },
        { ...said, quote: null, item: null, file: null, spot: null, text: '其余可以', images: [] },
      ]),
    ).toEqual([
      {
        ...said,
        whole: [{ id: '9-whole-0', text: '其余可以' }],
        items: [{ id: '9-item-0', item: 'C5', text: '太长' }],
        marks: [],
        annotations: [],
      },
    ]);
  });

  it('开头是 @名字的和太长的存不下来，写明为什么', () => {
    expect(itemHold('@search-cli 看一下')).toBe('意见只发给 Coordinator。要直接对 search-cli 说，请另发一条消息');
    expect(itemHold('字'.repeat(8193))).toBe('写了 8,193 个字，一条意见最多 8,192 个字');
    expect(itemHold('太长了')).toBeUndefined();
  });
});
