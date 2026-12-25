import type {
  CoordinatorAcceptancePage,
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifact,
  CoordinatorPageKind,
  CoordinatorPageMark,
  CoordinatorPageResult,
  CoordinatorReview,
} from './api/types.ts';
import { newerThan } from './coordinator-artifacts.ts';

// A page the user reads item by item (kb/docs/coordinator/ui/02-work.md「验收页」「plan 页」): what a Task changed for
// them, or what a plan would. What stands where, how two pictures stand beside each other, and how the page reads in a
// list. Drawn by features/coordinator/AcceptancePage.tsx.

export type PageItem = CoordinatorAcceptancePage['items'][number];
type PageShown = NonNullable<PageItem['now']>;
type Said = CoordinatorAcceptancePageResponse['said'][number];

/**
 * Where an item stands: `missing`, what an acceptance page has to say before its results; `asks`, what the user judges;
 * `rest`; `unsure` and `left`, how a plan page ends.
 */
type Place = 'missing' | 'asks' | 'rest' | 'unsure' | 'left';

/**
 * The results an item can have, in the order a page tells them within their place. `name`: on its tag; null has the
 * page's own mark, a tick or a ring. `opened`: all of it is in sight, not a line that opens.
 */
export const PAGE_RESULTS: Record<CoordinatorPageResult, { name: string | null; place: Place; opened: boolean }> = {
  not_done: { name: '没做到', place: 'missing', opened: true },
  not_checked: { name: '没验到', place: 'missing', opened: false },
  needs_user: { name: '要你看', place: 'asks', opened: true },
  done: { name: null, place: 'rest', opened: false },
  planned: { name: null, place: 'rest', opened: false },
  // What is at stake has to be seen without a click.
  unsure: { name: '没把握', place: 'unsure', opened: true },
  left_out: { name: '这次不做', place: 'left', opened: false },
};

const RESULTS = Object.keys(PAGE_RESULTS) as CoordinatorPageResult[];

/** What differs between the kinds of page (kb/plans/2026-12-22-plan-page/index.md). */
const PAGES: Record<
  CoordinatorPageKind,
  {
    /** Before the words of the strip, while the user has not agreed to it. */
    strip: string;
    /** From top to bottom. `main`: the first item, whatever its result, but for one the user judges. */
    order: (Place | 'main')[];
    /** The line over a place. */
    titles: Partial<Record<Place, (count: number) => string>>;
    /** Said when the Worker listed none of a place, which is not to say that there is none. `top`: under the summary. */
    none: { place: Place; words: string; top: boolean };
  }
> = {
  acceptance: {
    strip: '',
    order: ['missing', 'main', 'asks', 'rest'],
    titles: { rest: (count) => `也做到了 ${count} 项` },
    none: { place: 'missing', words: '没有列出没做到或没验到的', top: true },
  },
  plan: {
    strip: '还没开始做',
    order: ['main', 'asks', 'rest', 'unsure', 'left'],
    titles: {
      asks: () => '先替你选好的，要改就写意见。点 LGTM 是同意这一整页',
      rest: () => '另外还会做的',
    },
    none: { place: 'unsure', words: 'Worker 说没有', top: false },
  },
};

/** An item in one line, by the number the Coordinator and the messages call it by. */
export const itemName = ({ id, title }: Pick<PageItem, 'id' | 'title'>) => `${id} ${title}`;

/** The items that stand together. */
export interface PageGroup {
  at: Place | 'main';
  title: string | null;
  items: PageItem[];
  /** In the place of its items, beside the tag they would have. */
  none: string | null;
}

export interface PageSections {
  /** What the user said of the whole page the last time, and of items it no longer has. */
  whole: Said[];
  gone: ({ id: string; title: string } & Pick<Said, 'text' | 'images'>)[];
  /** The items the user commented on, or marked a picture of, with what they said. */
  returned: { item: PageItem; said: Pick<Said, 'text' | 'images'>[] }[];
  /** Under the summary: that the Worker listed nothing as not done or not checked. */
  nothingMissing: string | null;
  groups: PageGroup[];
}

/** The pictures of what was said: of a place that was marked the one taken of it first. */
const withShot = <T extends Said>({ spot, images, ...said }: T) => ({
  ...said,
  spot,
  images: [...(spot?.shot ? [spot.shot] : []), ...images],
});

export function pageSections(
  kind: CoordinatorPageKind,
  items: readonly PageItem[],
  comments: readonly Said[],
): PageSections {
  const said = comments.map(withShot);
  const { order, titles, none } = PAGES[kind];
  const words = Map.groupBy(
    said.filter((each) => each.item && !each.missing),
    (each) => each.item!.id,
  );
  const placeOf = (item: PageItem) => {
    const { place } = PAGE_RESULTS[item.result];
    return item === items[0] && place !== 'asks' ? 'main' : place;
  };
  const left = items.filter(({ id }) => !words.has(id));
  const listsNone = items.every(({ result }) => PAGE_RESULTS[result].place !== none.place);
  const groups = order.map((at): PageGroup => {
    const its = RESULTS.flatMap((result) => left.filter((item) => item.result === result && placeOf(item) === at));
    return {
      at,
      title: (at !== 'main' && its.length > 0 && titles[at]?.(its.length)) || null,
      items: its,
      none: listsNone && !none.top && at === none.place ? none.words : null,
    };
  });
  return {
    whole: said.filter(({ item }) => !item),
    gone: said.flatMap(({ item, missing, text, images }) =>
      item && missing ? [{ id: item.id, title: item.title, text, images }] : [],
    ),
    returned: items.flatMap((item) => {
      const its = words.get(item.id);
      return its ? [{ item, said: its.map(({ text, images }) => ({ text, images })) }] : [];
    }),
    nothingMissing: listsNone && none.top ? none.words : null,
    groups: groups.filter(({ items, none }) => items.length > 0 || none !== null),
  };
}

/** The line between the words and the passage they are on, which stands under it; null: they are on none. */
export function passageWords({ quote, file }: Said, plan: string | undefined): string | null {
  if (quote === null) return null;
  if (file === null) return '说的是这一段：';
  return file === plan ? '说的是完整的 plan 里这一段：' : `说的是 ${file} 里这一段：`;
}

export type Side = CoordinatorPageMark['side'];

/** What an item shows, older first, as its page names it: what stands now is the old one on a plan page. */
export function sidesOf({ before, now, after }: PageItem): { side: Side; name: string; shown: PageShown }[] {
  return [
    ...(before ? [{ side: 'before' as const, name: after ? '现在' : '以前', shown: before }] : []),
    ...(now ? [{ side: 'now' as const, name: '现在', shown: now }] : []),
    ...(after ? [{ side: 'after' as const, name: '做完以后', shown: after }] : []),
  ];
}

/** What opens under an item's line; null when it has nothing but its line. */
export function cueOf({ note, before, now, after }: PageItem): string | null {
  const shown = after ?? now;
  if (before) return '看对比';
  if (shown) return 'image' in shown ? '看图' : after ? '看例子' : '看原文';
  return note ? '看说明' : null;
}

/**
 * What no Worker looked at of an item, a line for its pictures and one for its texts. It says what is known and no
 * more: the result stands, and the picture may well be right.
 */
export function markLines(item: PageItem, marks: readonly CoordinatorPageMark[]): string[] {
  const its = marks.filter((mark) => mark.item === item.id);
  const names = sidesOf(item);
  const line = (kind: CoordinatorPageMark['kind'], what: string, words: (which: string) => string) => {
    const sides = its.filter((mark) => mark.kind === kind).map(({ side }) => side);
    if (!sides.length) return [];
    if (sides.length === 2) return [words(`这两${what}`)];
    const { name } = names.find(({ side }) => side === sides[0]) ?? names[0]!;
    return [words(names.length > 1 ? `「${name}」这${what}` : `这${what}`)];
  };
  return [
    ...line('image', '张图', (which) => `Worker 没有打开看过${which}`),
    ...line('text', '段文字', (which) => `Worker 运行过的命令和读过的文件里，都没有找到${which}`),
  ];
}

// ---- what an item shows ----

/** A picture by its own size, or the exact text the product shows. */
export type Shown = { kind: 'image'; width: number; height: number } | { kind: 'text'; text: string };

/** Columns of text that fit in half of the page. */
const HALF_COLUMNS = 45;
/** How wide a picture, and a line of text, can be on a phone, and how tall a picture there (acceptance-page.css). */
const PHONE = 350;
const PHONE_COLUMNS = 44;
const TALLEST = 460;
const SLIDING = 90;
/** A pair no taller than this together is seen at once on a phone. */
const BOTH = 320;

const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;

/** How many columns a line takes in a fixed-width face, where a Chinese character has two, as the limits count them. */
export const columns = (line: string) => [...line].reduce((sum, letter) => sum + (WIDE.test(letter) ? 2 : 1), 0);

/** How far in a line of a text goes on when it is too long, so that its start still shows. */
export const hang = (line: string) => line.length - line.trimStart().length + 4;

const lines = (text: string) => text.replace(/\n$/, '').split('\n');

/** Wide and shallow, like a toolbar: half a page, or a phone, is too narrow for it. */
const strip = (shown: Shown) => shown.kind === 'image' && shown.width > 5 * shown.height;

/** On a phone a picture fits the width, unless its words would get too small to read: then it scrolls sideways. */
export const slides = (shown: Shown) => shown.kind === 'image' && strip(shown) && shown.width / 2 > PHONE / 0.6;

function phoneHeight(shown: Shown): number {
  if (shown.kind === 'text')
    return (
      18 + 18 * lines(shown.text).reduce((sum, line) => sum + Math.max(1, Math.ceil(columns(line) / PHONE_COLUMNS)), 0)
    );
  if (slides(shown)) return SLIDING;
  return Math.min(TALLEST, (shown.height * Math.min(PHONE, shown.width)) / shown.width);
}

const tooWide = (shown: Shown) =>
  shown.kind === 'text' ? lines(shown.text).some((line) => columns(line) > HALF_COLUMNS) : strip(shown);

/** Before and now: beside each other, one under the other, or one at a time with a switch. */
export type PairLayout = 'side' | 'column' | 'switch';

export function pairLayout(before: Shown, now: Shown, phone: boolean): PairLayout {
  if (phone) return phoneHeight(before) + phoneHeight(now) > BOTH ? 'switch' : 'column';
  return tooWide(before) || tooWide(now) ? 'column' : 'side';
}

// ---- around it ----

/**
 * The strip over a page: how many of its items are for the user (`label`), and their titles. Lit while they wait for
 * the user: not on an older version, nor once they dealt with it, though the words stay. A request made for the version before still
 * waits when this one has nothing for them, so it says how to end it. A plan page says first that nothing was done yet,
 * until the user agreed to it: what became of the work since is not known here.
 */
export function pageAsk(
  artifact: CoordinatorArtifact,
  review: CoordinatorReview | null,
  list: readonly CoordinatorArtifact[],
): { label: string | null; words: string; on: boolean } {
  const count = artifact.page?.needs_user ?? 0;
  const dealt = review !== null && review.state !== 'waiting' && review.version >= artifact.version;
  const first = dealt && review.state === 'lgtm' ? '' : PAGES[artifact.page?.kind ?? 'acceptance'].strip;
  if (count === 0) {
    const waits = review?.state === 'waiting' && review.version < artifact.version;
    const words = waits ? '这一版没有要你判断的了，看过点 LGTM 就行' : '没有要你判断的';
    return { label: null, words: joined(first, words), on: false };
  }
  return {
    label: joined(first, `要你看 ${count} 项`),
    words: artifact.forUser ?? '',
    on: !dealt && newerThan(artifact, list) === null,
  };
}

const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/** What a list says of a page beside its title. */
export function pageNotes(page: NonNullable<CoordinatorArtifact['page']>): string[] {
  return (['needs_user', 'not_done'] as const).flatMap((result) =>
    page[result] > 0 ? [`${PAGE_RESULTS[result].name} ${page[result]} 项`] : [],
  );
}

export const checkedWords = (by: NonNullable<CoordinatorAcceptancePageResponse['checked']>['by']) =>
  by === 'independent' ? '独立验证过' : '实现的人自己验的';
