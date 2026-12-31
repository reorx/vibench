import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  checkedWords,
  columns,
  cueOf,
  hang,
  markLines,
  PAGE_RESULTS,
  type PageItem,
  pageAsk,
  passageWords,
  pageNotes,
  type PageSections,
  pageSections,
  pairLayout,
  sidesOf,
  slides,
  type Shown,
} from '../src/lib/acceptance-page.ts';
import type {
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifact,
  CoordinatorPageKind,
  CoordinatorPageResult,
  CoordinatorReview,
} from '../src/lib/api/types.ts';

type Said = CoordinatorAcceptancePageResponse['said'][number];

const item = (id: string, result: CoordinatorPageResult, more: Partial<PageItem> = {}): PageItem => ({
  id,
  title: `title of ${id}`,
  result,
  ...more,
});
const said = (item: string | null, text: string, missing = false): Said => ({
  entry: 5,
  at: '2026-12-22T03:00:00.000Z',
  artifact: 'A6-1',
  item: item === null ? null : { id: item, title: `title of ${item}` },
  missing,
  quote: null,
  file: null,
  spot: null,
  text,
  images: [],
});
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id);
/** The page from top to bottom: the line over each group, then its items. */
const told = ({ groups }: PageSections) =>
  groups.flatMap(({ title, items, none }) => [...(title ? [title] : []), ...ids(items), ...(none ? [none] : [])]);

describe('what stands where on an acceptance page', () => {
  const items = [
    item('C1', 'done'),
    item('C2', 'done'),
    item('C3', 'needs_user'),
    item('C4', 'not_checked'),
    item('C5', 'not_done'),
    item('C6', 'done'),
  ];

  it('says what is missing before the main result, then what the user judges, then the rest', () => {
    const page = pageSections('acceptance', items, []);
    expect(page.returned).toEqual([]);
    expect(told(page)).toEqual(['C5', 'C4', 'C1', 'C3', '也做到了 2 项', 'C2', 'C6']);
  });

  it('puts what the user commented on before everything, in the order of the page, with their words', () => {
    const page = pageSections('acceptance', items, [said('C6', 'no'), said('C3', 'one'), said('C3', 'two')]);
    expect(page.returned.map(({ item, said }) => [item.id, said.map(({ text }) => text)])).toEqual([
      ['C3', ['one', 'two']],
      ['C6', ['no']],
    ]);
    expect(told(page)).toEqual(['C5', 'C4', 'C1', '也做到了 1 项', 'C2']);
  });

  it('shows the picture of a place that was marked before the others that go with it', () => {
    const picture = (name: string) => ({
      ...{ fileId: `cfl_${name}`, name, mime: 'image/png', size: 1, width: 8, height: 6, delivered: true },
    });
    const spot = (shot: string | null) => ({
      ...{ picture: { item: 'C3', side: 'now' as const }, rect: { x: 0, y: 0, w: 1, h: 1 } },
      shot: shot === null ? null : picture(shot),
    });
    const marked: Said[] = [
      { ...said('C3', 'shorter'), spot: spot('shot'), images: [picture('mine')] },
      { ...said('C3', 'no shot'), spot: spot(null) },
    ];
    const [its] = pageSections('acceptance', items, marked).returned;
    expect(its!.said.map(({ images }) => images.map(({ name }) => name))).toEqual([['shot', 'mine'], []]);
  });

  it('keeps the words on the whole page, and those on an item that is gone', () => {
    const page = pageSections('acceptance', items, [said(null, 'phones first'), said('C9', 'drop it', true)]);
    expect(page.whole).toEqual([said(null, 'phones first')]);
    expect(page.gone).toEqual([{ id: 'C9', title: 'title of C9', text: 'drop it', images: [] }]);
    expect(page.returned).toEqual([]);
  });

  it('says which passage the words are on: of the complete plan, or of another file by its path', () => {
    const on = (file: string | null, quote: string | null = '10 minutes') => ({ ...said(null, 'longer'), quote, file });
    expect(passageWords(on('plan/new.md'), 'plan/new.md')).toBe('说的是 spec 里的这一段：');
    expect(passageWords(on('plan/one.md'), 'plan/new.md')).toBe('说的是 plan/one.md 里这一段：');
    expect(passageWords(on('notes.md'), undefined)).toBe('说的是 notes.md 里这一段：');
    expect(passageWords(on(null), 'plan/new.md')).toBe('说的是这一段：');
    expect(passageWords(on(null, null), 'plan/new.md')).toBeNull();
  });

  it('says so when the page lists nothing as not done or not checked', () => {
    const none = (...items: PageItem[]) => pageSections('acceptance', items, []).nothingMissing;
    expect(none(item('C1', 'done'), item('C2', 'needs_user'))).toBe('没有列出没做到或没验到的');
    expect(none(...items)).toBeNull();
    expect(none(item('C1', 'done'), item('C2', 'not_checked'))).toBeNull();
    // Told among what the user commented on, it is still listed.
    const listed = [item('C1', 'done'), item('C2', 'not_done')];
    expect(pageSections('acceptance', listed, [said('C2', 'why')]).nothingMissing).toBeNull();
  });
});

describe('what stands where on a plan page', () => {
  const ASKS = '先替你选好的，要改就写意见。点 LGTM 是同意这一整页';
  const REST = '另外还会做的';
  const NONE = 'Worker 说没有';
  const items = [
    item('C1', 'planned'),
    item('C2', 'left_out'),
    item('C3', 'needs_user'),
    item('C4', 'unsure'),
    item('C5', 'planned'),
    item('C6', 'needs_user'),
  ];

  it('tells the main one, what was decided for the user, the rest, then what is unsure and what is left out', () => {
    expect(told(pageSections('plan', items, []))).toEqual(['C1', ASKS, 'C3', 'C6', REST, 'C5', 'C4', 'C2']);
  });

  it('has the line over the main one when that is for the user', () => {
    const page = pageSections('plan', [item('C1', 'needs_user'), item('C2', 'needs_user'), item('C3', 'unsure')], []);
    expect(told(page)).toEqual([ASKS, 'C1', 'C2', 'C3']);
  });

  it('has no line over what is not there', () => {
    const page = pageSections('plan', [item('C1', 'planned'), item('C2', 'unsure')], []);
    expect(told(page)).toEqual(['C1', 'C2']);
  });

  it('says so in its place when nothing is unsure, before what is left out', () => {
    const page = (said: Said[], ...items: PageItem[]) => told(pageSections('plan', items, said));
    expect(page([], item('C1', 'planned'))).toEqual(['C1', NONE]);
    expect(page([], item('C1', 'planned'), item('C2', 'left_out'))).toEqual(['C1', NONE, 'C2']);
    // Told among what the user commented on, it is still listed.
    expect(page([said('C2', 'why')], item('C1', 'planned'), item('C2', 'unsure'))).toEqual(['C1']);
    // That line is an acceptance page's.
    expect(pageSections('plan', items, []).nothingMissing).toBeNull();
  });

  it('puts what the user commented on before everything', () => {
    const page = pageSections('plan', items, [said('C1', 'smaller'), said('C6', 'no')]);
    expect(ids(page.returned.map(({ item }) => item))).toEqual(['C1', 'C6']);
    expect(told(page)).toEqual([ASKS, 'C3', REST, 'C5', 'C4', 'C2']);
  });
});

describe('what stands where on any page', () => {
  it('shows every item once and every word the user said once, whatever the page', () => {
    const results: Record<CoordinatorPageKind, CoordinatorPageResult[]> = {
      acceptance: ['done', 'not_done', 'not_checked', 'needs_user'],
      plan: ['planned', 'needs_user', 'unsure', 'left_out'],
    };
    expect(Object.keys(PAGE_RESULTS).sort()).toEqual([...new Set(Object.values(results).flat())].sort());
    const page = fc.constantFrom<CoordinatorPageKind>('acceptance', 'plan').chain((kind) =>
      fc.record({
        kind: fc.constant(kind),
        items: fc
          .array(fc.constantFrom(...results[kind]), { minLength: 1, maxLength: 12 })
          .map((all) => all.map((result, at) => item(`C${at + 1}`, result))),
      }),
    );
    const words = fc.array(fc.tuple(fc.option(fc.integer({ min: 1, max: 14 })), fc.string()), { maxLength: 6 });
    fc.assert(
      fc.property(page, words, ({ kind, items }, words) => {
        const comments = words.map(([n, text]) => said(n === null ? null : `C${n}`, text, (n ?? 0) > items.length));
        const { returned, groups, whole, gone } = pageSections(kind, items, comments);
        const shown = [...returned.map(({ item }) => item), ...groups.flatMap(({ items }) => items)];
        expect(ids(shown).sort()).toEqual(ids(items).sort());
        const texts = [...returned.flatMap(({ said }) => said), ...whole, ...gone].map(({ text }) => text);
        expect(texts.sort()).toEqual(comments.map(({ text }) => text).sort());
      }),
    );
  });
});

describe('what an item has behind its line', () => {
  it('names it by what there is to see', () => {
    const picture = { image: 'a.png' };
    expect(cueOf(item('C1', 'done', { before: picture, now: picture }))).toBe('看对比');
    expect(cueOf(item('C1', 'done', { now: picture }))).toBe('看图');
    expect(cueOf(item('C1', 'done', { now: { text: 'words' } }))).toBe('看原文');
    expect(cueOf(item('C1', 'done', { note: 'why' }))).toBe('看说明');
    expect(cueOf(item('C1', 'done'))).toBeNull();
  });

  it('says of the words on a plan page that they are an example: nothing shows them yet', () => {
    const picture = { image: 'a.png' };
    expect(cueOf(item('C1', 'planned', { after: { text: 'words' } }))).toBe('看例子');
    expect(cueOf(item('C1', 'planned', { after: picture }))).toBe('看图');
    expect(cueOf(item('C1', 'planned', { before: picture, after: picture }))).toBe('看对比');
  });

  it('names its sides by the time the page is of', () => {
    const picture = { image: 'a.png' };
    const names = (more: Partial<PageItem>) => sidesOf(item('C1', 'done', more)).map(({ side, name }) => [side, name]);
    expect(names({ before: picture, now: picture })).toEqual([
      ['before', '以前'],
      ['now', '现在'],
    ]);
    expect(names({ before: picture, after: picture })).toEqual([
      ['before', '现在'],
      ['after', '做完以后'],
    ]);
    expect(names({ after: picture })).toEqual([['after', '做完以后']]);
    expect(names({})).toEqual([]);
  });
});

describe('what no Worker looked at of an item', () => {
  const both = { image: 'a.png' };
  const mark = (id: string, side: 'before' | 'now' | 'after', kind: 'image' | 'text') => ({ item: id, side, kind });

  it('says it of what stands there, by its side only where there are two', () => {
    const alone = item('C1', 'done', { now: both });
    const pair = item('C1', 'done', { before: both, now: both });
    expect(markLines(alone, [mark('C1', 'now', 'image')])).toEqual(['Worker 没有打开看过这张图']);
    expect(markLines(pair, [mark('C1', 'before', 'image')])).toEqual(['Worker 没有打开看过「以前」这张图']);
    expect(markLines(pair, [mark('C1', 'before', 'image'), mark('C1', 'now', 'image')])).toEqual([
      'Worker 没有打开看过这两张图',
    ]);
    expect(markLines(item('C1', 'done', { now: { text: 'words' } }), [mark('C1', 'now', 'text')])).toEqual([]);
  });

  it('shows just the picture warning when the text on the other side is missing too', () => {
    const mixed = item('C1', 'done', { before: both, now: { text: 'words' } });
    expect(markLines(mixed, [mark('C1', 'now', 'text'), mark('C1', 'before', 'image')])).toEqual([
      'Worker 没有打开看过「以前」这张图',
    ]);
    expect(markLines(mixed, [mark('C10', 'now', 'image')])).toEqual([]);
    expect(markLines(mixed, [])).toEqual([]);
  });

  it('adding any text checks leaves the picture notices unchanged', () => {
    const pair = item('C1', 'done', { before: both, now: both });
    const sides = fc.constantFrom('before' as const, 'now' as const);
    fc.assert(
      fc.property(fc.uniqueArray(sides), fc.array(sides), (images, texts) => {
        const pictures = images.map((side) => mark('C1', side, 'image'));
        const words = texts.map((side) => mark('C1', side, 'text'));
        expect(markLines(pair, [...words, ...pictures])).toEqual(markLines(pair, pictures));
      }),
    );
  });

  it('names the sides of a plan page as that page does', () => {
    const pair = item('C1', 'planned', { before: both, after: both });
    expect(markLines(pair, [mark('C1', 'before', 'image')])).toEqual(['Worker 没有打开看过「现在」这张图']);
    expect(markLines(pair, [mark('C1', 'after', 'image')])).toEqual(['Worker 没有打开看过「做完以后」这张图']);
  });
});

const picture = (width: number, height: number): Shown => ({ kind: 'image', width, height });
const text = (words: string): Shown => ({ kind: 'text', text: words });

describe('how a pair stands', () => {
  it('is side by side on the desktop, unless one of them is too wide for half of the page', () => {
    expect(pairLayout(picture(800, 600), picture(800, 600), false)).toBe('side');
    expect(pairLayout(text('3.2 秒'), text('0.4 秒'), false)).toBe('side');
    // Like a toolbar.
    expect(pairLayout(picture(800, 600), picture(1200, 100), false)).toBe('column');
    expect(pairLayout(text('短'), text('这一行有二十三个汉字所以放不进半页那么宽的地方里'), false)).toBe('column');
  });

  it('is one under the other on a phone while both fit a screen, and one at a time else', () => {
    expect(pairLayout(picture(700, 200), picture(700, 200), true)).toBe('column');
    expect(pairLayout(picture(700, 500), picture(700, 500), true)).toBe('switch');
    expect(pairLayout(text('3.2 秒'), text('0.4 秒'), true)).toBe('column');
    expect(pairLayout(text('一行\n'.repeat(12)), text('一行'), true)).toBe('column');
    expect(pairLayout(text('一行\n'.repeat(12)), text('一行\n'.repeat(12)), true)).toBe('switch');
  });

  it('counts a small picture as it is and a wide shallow one as it scrolls', () => {
    // Not enlarged to the width of the phone.
    expect(pairLayout(picture(100, 150), picture(100, 150), true)).toBe('column');
    expect(slides(picture(2400, 200))).toBe(true);
    expect(slides(picture(1000, 150))).toBe(false);
    expect(slides(picture(2400, 900))).toBe(false);
    expect(slides(text('x'.repeat(400)))).toBe(false);
    expect(pairLayout(picture(2400, 400), picture(2400, 400), true)).toBe('column');
  });
});

describe('the lines of a text', () => {
  it('counts a Chinese character as two columns', () => {
    expect(columns('ab 中文，')).toBe(9);
  });

  it('goes on further in than the line began', () => {
    expect(hang('no spaces')).toBe(4);
    expect(hang('  vibench setup')).toBe(6);
  });
});

const TITLES = ['蓝色选了深一档的', '圆角选了 6 像素'];
const artifact = (needs_user: number, version = 1, not_done = 0, kind: CoordinatorPageKind = 'acceptance') =>
  ({
    n: 9,
    version,
    path: '/p',
    entry: version,
    kind: kind === 'plan' ? 'plan' : 'result',
    page: { kind, done: 2, not_done, not_checked: 1, needs_user, planned: 0, unsure: 1, left_out: 1 },
    forUser: TITLES.slice(0, needs_user).join(' · ') || null,
  }) as CoordinatorArtifact;
const review = (state: CoordinatorReview['state'], version = 1) => ({ n: 9, version, state }) as CoordinatorReview;

describe('the strip over a page', () => {
  const ONE = { label: '要你看 1 项', words: '蓝色选了深一档的' };
  const TWO = { label: '要你看 2 项', words: '蓝色选了深一档的 · 圆角选了 6 像素' };

  it('says how many items are for the user and which, lit until they dealt with this version', () => {
    const one = artifact(1);
    expect(pageAsk(one, null, [one])).toEqual({ ...ONE, on: true });
    expect(pageAsk(one, review('waiting'), [one])).toEqual({ ...ONE, on: true });
    for (const state of ['lgtm', 'comments', 'shelved', 'withdrawn'] as const)
      expect(pageAsk(one, review(state), [one])).toEqual({ ...ONE, on: false });
  });

  it('says how many where their titles are not known', () => {
    const one = { ...artifact(1), forUser: null };
    expect(pageAsk(one, null, [one])).toEqual({ label: '要你看 1 项', words: '', on: true });
  });

  it('is lit again on the version that came after, and not on the one before', () => {
    const [old, latest] = [artifact(1), artifact(2, 2)];
    expect(pageAsk(latest, review('comments', 1), [old, latest])).toEqual({ ...TWO, on: true });
    expect(pageAsk(old, null, [old, latest])).toEqual({ ...ONE, on: false });
  });

  it('says that nothing is', () => {
    const none = artifact(0);
    expect(pageAsk(none, null, [none])).toEqual({ label: null, words: '没有要你判断的', on: false });
  });

  it('says how to end a request to look at a page with nothing to judge, and of a version that came after one with', () => {
    const [first, second, third] = [artifact(1), artifact(0, 2), artifact(0, 3)];
    const words = (state: CoordinatorReview['state'], version: number, list = [first, second, third], shown = third) =>
      pageAsk(shown, review(state, version), list).words;
    const AGAIN = '这一版没有要你判断的了，看完点已读就行';
    const NEVER = '没有要你判断的，看完点已读就行';
    // Asked for as this version, or as one before: what the versions before had for them says which.
    for (const version of [1, 2, 3]) expect(words('waiting', version)).toBe(AGAIN);
    for (const version of [2, 3]) expect(words('waiting', version, [second, third])).toBe(NEVER);
    expect(words('waiting', 2, [second], second)).toBe(NEVER);
    // An older version cannot be given it, and one that was has no need of the words.
    expect(words('waiting', 3, [second, third], second)).toBe('');
    expect(words('lgtm', 3)).toBe('');
    expect(words('read', 3)).toBe('');
    for (const [state, version] of [
      ['lgtm', 1],
      ['comments', 3],
      ['shelved', 3],
      ['withdrawn', 3],
    ] as const)
      expect(words(state, version), state).toBe('没有要你判断的');
  });

  it('says of a plan what LGTM agrees to; that nothing was done yet stands beside it (kindLine)', () => {
    const [none, one] = [artifact(0, 1, 0, 'plan'), artifact(1, 1, 0, 'plan')];
    expect(pageAsk(none, null, [none]).words).toBe('没有要你判断的');
    expect(pageAsk(none, review('waiting'), [none]).words).toBe('没有要你判断的。点 LGTM 是同意照这一页做');
    expect(pageAsk(none, review('lgtm'), [none]).words).toBe('');
    const next = artifact(0, 2, 0, 'plan');
    expect(pageAsk(next, review('waiting', 2), [one, next]).words).toBe(
      '这一版没有要你判断的了。点 LGTM 是同意照这一页做',
    );
    expect(pageAsk(one, review('waiting'), [one])).toEqual({ ...ONE, on: true });
    expect(pageAsk(one, review('lgtm'), [one])).toEqual({ ...ONE, on: false });
  });
});

describe('a page in a list', () => {
  it('says what is for the user and what is not done, and nothing else', () => {
    expect(pageNotes(artifact(1).page!)).toEqual(['要你看 1 项']);
    expect(pageNotes(artifact(2, 1, 1).page!)).toEqual(['要你看 2 项', '没做到 1 项']);
    expect(pageNotes(artifact(0).page!)).toEqual([]);
    expect(pageNotes(artifact(1, 1, 0, 'plan').page!)).toEqual(['要你看 1 项']);
  });
});

it('says who checked it', () => {
  expect(checkedWords('independent')).toBe('独立验证过');
  expect(checkedWords('self')).toBe('实现的人自己验的');
});
