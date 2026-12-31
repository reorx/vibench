import { describe, expect, it } from 'vitest';
import { createAnswerStore } from '../src/lib/coordinator-answer-draft.ts';
import { answersFor, comment, panelQuestions, pick, skip, submission, write } from '../src/lib/coordinator-answers.ts';
import type { DraftStorage } from '../src/lib/question-draft.ts';
import { decided, judging, question } from '../src/storybook/coordinator/build.ts';

// The panel's drafts in the tab's storage, one per Coordinator and group, and the submission each may
// be waiting on (grouped-questions.md「草稿」): a reload keeps them, logging out or forgetting the
// host drops them, and a late receipt only touches its own group's.

function storage() {
  const held = new Map<string, string>();
  const area: DraftStorage & Pick<Storage, 'length' | 'key'> = {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
    get length() {
      return held.size;
    },
    key: (index) => [...held.keys()][index] ?? null,
  };
  return { held, area };
}

const first = [1, 2, 3].map((n) => question(n, `第 ${n} 题？`, { askedEntry: 10 }));
const second = [question(4, '第 4 题？', { askedEntry: 20 })];

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const words = (error: unknown) => (error as Error).message;

describe('面板草稿', () => {
  it('取消选择只在本次页面保留，成功后回核对，最后一题清补充但保留改答', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('c', 10, () => ({ ...pick(skip(pick({}, 1, '是'), 3), 2, '否'), current: null, note: '补充' }));
    store.setCancel('c', 10, { numbers: [2], reason: '过期', single: false });
    expect(store.cancel('c', 20)).toBeUndefined();
    expect(createAnswerStore(() => area).cancel('c', 10)).toBeUndefined();
    await store.submit('c', 10, async () => {}, words, [2], false);
    expect(store.cancel('c', 10)).toBeUndefined();
    expect(store.draft('c', 10, first)).toEqual({ ...skip(pick({}, 1, '是'), 3), current: null, note: '补充' });
    store.setCancel('c', 10, { numbers: [3], reason: '', single: true });
    await store.submit('c', 10, async () => {}, words, [3], true);
    expect(store.draft('c', 10, first)).toEqual(pick({}, 1, '是'));
  });
  it('标注和还没记下的字刷新后还在；坏掉的标注丢掉，答案留着', () => {
    const { area, held } = storage();
    const store = createAnswerStore(() => area);
    const said = {
      needless: true,
      differs: null,
      why: ' 原样 ',
      writing: { why: undefined, preference: { text: '写到一半', use: 'all' as const } },
    };
    store.change('c', 10, () => comment(pick({}, 1, '是'), 1, said));
    const kept = createAnswerStore(() => area).draft('c', 10, first)[1]!;
    expect(kept.feedback).toEqual({ ...said, writing: { preference: said.writing.preference } });
    const [key, text] = [...held][0]!;
    const broken = JSON.parse(text);
    broken[1].feedback = { needless: 1, differs: 'x', why: 3, writing: { why: { text: 'a', use: 'b' } } };
    area.setItem(key, JSON.stringify(broken));
    expect(createAnswerStore(() => area).draft('c', 10, first)[1]).toMatchObject({ option: '是', feedback: {} });
  });
  it('旧版只有题号，新增整组补充与当前位置在刷新后保留', () => {
    const { area } = storage();
    area.setItem('vibench:coordinator-answers:c:10', JSON.stringify(pick({}, 1, '是')));
    const store = createAnswerStore(() => area);
    expect(store.draft('c', 10, first)).toEqual(pick({}, 1, '是'));
    store.change('c', 10, (draft) => ({ ...draft, note: '  整组\n  ', current: 3 }));
    store.change('c', 10, (draft) => write(draft, 3, '三'));
    const restored = createAnswerStore(() => area);
    expect(restored.draft('c', 10, first)).toMatchObject({ note: '  整组\n  ', current: 3, 3: { text: '三' } });
    expect(restored.draft('c', 20, second)).toEqual({});
  });

  it('写进去、刷新后读出来；两组、两个 Coordinator 互不影响', () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => write(pick(draft, 1, '是'), 1, '  原样\n'));
    store.change('crd_a', 20, (draft) => skip(draft, 4));
    store.change('crd_b', 10, (draft) => pick(draft, 2, '否'));
    const reloaded = createAnswerStore(() => area);
    expect(reloaded.draft('crd_a', 10, first)).toEqual({ 1: { option: '是', text: '  原样\n', skipped: false } });
    expect(reloaded.draft('crd_a', 20, second)).toEqual({ 4: { text: '', skipped: true } });
    expect(reloaded.draft('crd_b', 10, first)).toEqual({ 2: { option: '否', text: '', skipped: false } });
  });

  it('和这一组现在的题对一遍：只丢对不上的那一项，其余原样', () => {
    const { held, area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => write(pick(skip(draft, 3), 1, '是'), 2, '长长的一段'));
    const key = [...held.keys()][0]!;
    const kept = JSON.parse(held.get(key)!) as Record<string, unknown>;
    // An option the Question has not, a Question the group has not.
    const wrong = { 1: { option: '没有的', text: '', skipped: false }, 9: { text: 'x', skipped: false } };
    held.set(key, JSON.stringify({ ...kept, ...wrong }));
    expect(store.draft('crd_a', 10, first)).toEqual({
      2: { text: '长长的一段', skipped: false },
      3: { text: '', skipped: true },
    });
    // Something that is no item at all.
    held.set(key, JSON.stringify({ ...kept, 1: { option: '是' } }));
    expect(Object.keys(store.draft('crd_a', 10, first))).toEqual(['2', '3']);
    held.set(key, JSON.stringify(kept));
    // A Question cancelled meanwhile keeps the others as they were.
    const cancelled = first.map((each) => (each.n === 2 ? { ...each, status: 'cancelled' as const } : each));
    const draft = store.draft('crd_a', 10, cancelled);
    expect(draft[3]).toEqual({ text: '', skipped: true });
    expect(draft[1]).toEqual({ option: '是', text: '', skipped: false });
    expect(submission(cancelled, draft)).toEqual([{ n: 1, option: '是' }]);
  });

  it('写到一半被 deputy 定了：写的还在，刷新后再开面板也在，提交就带上它', () => {
    const { area } = storage();
    const asked = first.map((each) => (each.n === 1 ? { ...each, ...judging() } : each));
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => write(draft, 1, '  先别重试\n看看原因'));
    expect(panelQuestions(asked, store.draft('crd_a', 10, asked), { had: [] })).toHaveLength(3);
    const taken = asked.map((each) => (each.n === 1 ? { ...each, ...decided('是', '能改回来', 90, 12) } : each));
    const draft = createAnswerStore(() => area).draft('crd_a', 10, taken);
    expect(panelQuestions(taken, draft, { had: [] }).map(({ n }) => n)).toEqual([1, 2, 3]);
    expect(answersFor(taken, draft, { had: [] })).toEqual({ answers: [{ n: 1, text: '  先别重试\n看看原因' }] });
  });

  it('存储拿不到、读写抛错：不抛出去，这个标签里照样能填', () => {
    const refusing = () => {
      throw new Error('denied');
    };
    for (const source of [
      () => undefined,
      refusing,
      () => ({ getItem: refusing, setItem: refusing, removeItem: refusing, length: 0, key: () => null }),
    ]) {
      const store = createAnswerStore(source);
      store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
      expect(store.draft('crd_a', 10, first)).toEqual({ 1: { option: '是', text: '', skipped: false } });
      store.clear('crd_a', 10);
      expect(store.draft('crd_a', 10, first)).toEqual({});
      store.clearAll();
    }
    const unreadable = storage();
    unreadable.held.set('vibench:coordinator-answers:crd_a:10', 'not json');
    expect(createAnswerStore(() => unreadable.area).draft('crd_a', 10, first)).toEqual({});
  });

  it('清掉全部只动自己的键', () => {
    const { held, area } = storage();
    held.set('vibench:question-draft:s:r', 'other');
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
    store.change('crd_b', 20, (draft) => skip(draft, 4));
    store.clearAll();
    expect([...held.keys()]).toEqual(['vibench:question-draft:s:r']);
    expect(store.draft('crd_a', 10, first)).toEqual({});
  });
});

describe('提交中', () => {
  it('按组记：发送中不能再发一次，别的组照常；成了清掉自己那组的草稿', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
    store.change('crd_a', 20, (draft) => pick(draft, 4, '否'));
    const one = deferred();
    let sent = 0;
    const done = store.submit('crd_a', 10, () => ((sent += 1), one.promise), words);
    expect(store.sending('crd_a', 10)).toBe(true);
    expect(store.sending('crd_a', 20)).toBe(false);
    expect(await store.submit('crd_a', 10, () => ((sent += 1), one.promise), words)).toBe(false);
    expect(sent).toBe(1);
    one.resolve();
    expect(await done).toBe(true);
    expect(store.sending('crd_a', 10)).toBe(false);
    expect(store.draft('crd_a', 10, first)).toEqual({});
    expect(store.draft('crd_a', 20, second)).toEqual({ 4: { option: '否', text: '', skipped: false } });
  });

  it('只改一道的那次：成了只清掉那道的草稿，同组别的题和整组补充还在', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => ({ ...pick(write(draft, 2, '还没想好'), 1, '否'), note: '一起上线', current: null }));
    expect(await store.submit('crd_a', 10, () => Promise.reject(new Error('x')), words, [1])).toBe(false);
    expect(store.draft('crd_a', 10, first)[1]).toMatchObject({ option: '否' });
    expect(await store.submit('crd_a', 10, () => Promise.resolve(), words, [1])).toBe(true);
    expect(store.draft('crd_a', 10, first)).toEqual({ 2: { text: '还没想好', skipped: false }, note: '一起上线' });
    // Nothing else was written: nothing is kept.
    store.change('crd_a', 20, (draft) => pick(draft, 4, '否'));
    await store.submit('crd_a', 20, () => Promise.resolve(), words, [4]);
    expect(store.draft('crd_a', 20, second)).toEqual({});
  });

  it('没成：草稿留着，原因记在这一组上，能再发', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
    expect(await store.submit('crd_a', 10, () => Promise.reject(new Error('服务器出错')), words)).toBe(false);
    expect(store.failure('crd_a', 10)).toBe('服务器出错');
    expect(store.failure('crd_a', 20)).toBeNull();
    expect(store.failures('crd_a')).toEqual([{ group: 10, text: '服务器出错' }]);
    expect(store.failures('crd_b')).toEqual([]);
    expect(store.sending('crd_a', 10)).toBe(false);
    expect(store.draft('crd_a', 10, first)).toEqual({ 1: { option: '是', text: '', skipped: false } });
    expect(await store.submit('crd_a', 10, () => Promise.resolve(), words)).toBe(true);
    expect(store.failure('crd_a', 10)).toBeNull();
    // A new command on the page takes the earlier reasons away.
    await store.submit('crd_a', 20, () => Promise.reject(new Error('x')), words);
    store.dismiss('crd_a');
    expect(store.failures('crd_a')).toEqual([]);
  });

  it('登出或换主机之后回来的回执什么都不动', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
    const old = deferred();
    const failing = deferred();
    const oldDone = store.submit('crd_a', 10, () => old.promise, words);
    const failed = store.submit('crd_a', 20, () => failing.promise, words);
    store.clearAll();
    expect(store.sending('crd_a', 10)).toBe(false);
    // The next host's, under the same keys.
    store.change('crd_a', 10, (draft) => pick(draft, 2, '否'));
    old.resolve();
    failing.reject(new Error('late'));
    await Promise.all([oldDone, failed]);
    expect(store.draft('crd_a', 10, first)).toEqual({ 2: { option: '否', text: '', skipped: false } });
    expect(store.failure('crd_a', 20)).toBeNull();
  });

  it('订阅者在草稿和发送状态变了时被叫到', async () => {
    const { area } = storage();
    const store = createAnswerStore(() => area);
    let told = 0;
    const stop = store.subscribe(() => (told += 1));
    const before = store.version();
    store.change('crd_a', 10, (draft) => pick(draft, 1, '是'));
    expect(told).toBe(1);
    expect(store.version()).not.toBe(before);
    // Clearing what is not there says nothing: an effect may do it on every read.
    store.clear('crd_a', 99);
    expect(told).toBe(1);
    await store.submit('crd_a', 10, () => Promise.resolve(), words);
    expect(told).toBeGreaterThan(1);
    stop();
  });
});
