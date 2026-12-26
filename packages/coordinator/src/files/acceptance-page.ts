import {
  isBlank,
  PAGE_KINDS,
  PAGE_LIMITS,
  PAGE_RESULTS,
  type PageKind,
  type PagePictureReason,
  type PagePlace,
  type PageProblem,
  type PageRecord,
  type PageResult,
} from '@vibench/prompts';
import { parseArtifactId } from '../components/artifacts.ts';
import type { AcceptancePage, PageItem, PageShown } from '../types.ts';
import { baseName } from './paths.ts';

// The acceptance page (kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md) and its second
// kind, the plan page (kb/plans/2026-12-22-plan-page/index.md): the format of a file named *.acceptance.json or
// *.plan.json, checked when it is submitted. What differs between the two is in PAGE_KINDS. Everything wrong is found
// at once, each with the item it is on; the words are @vibench/prompts'. Only what can be counted is checked here
// (K4): whether a page says the right things is for whoever writes it, checks the work and reports it.

const ID = /^C[1-9]\d*$/;
const PICTURE_NAME = /\.(?:png|jpe?g|webp|gif)$/i;
/** What takes the room of a Chinese character: East Asian wide and full-width, and emoji. */
const WIDE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uA960-\uA97F\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;

const KINDS = Object.keys(PAGE_KINDS) as PageKind[];
/** By the name of its file; undefined: no page. */
export const pageKindOf = (name: string) =>
  KINDS.find((kind) => name.toLowerCase().endsWith(PAGE_KINDS[kind].suffix));

export const isMarkdown = (name: string) => /\.(?:md|markdown)$/i.test(name);

/** Where the plan of a plan page is among the version's files, with the files it references around it. */
export const PLAN_DIRECTORY = 'plan/';
export const planMember = (plan: string) => PLAN_DIRECTORY + baseName(plan);

/** How long the words are to a reader: a Chinese character counts as one, anything narrower as half. */
export function textWidth(text: string): number {
  let halves = 0;
  for (const character of text) halves += WIDE.test(character) ? 2 : 1;
  return halves / 2;
}

/** A picture the page shows, and where: by its file name, next to the page. */
export interface PagePicture {
  at: PagePlace;
  name: string;
}

export interface CheckedPage {
  /** As written; null: there is something wrong with it. */
  page: AcceptancePage | null;
  /** Every picture it names rightly, also when something else is wrong: whether they are there is told together. */
  pictures: PagePicture[];
  /** The plan it names rightly, as written; only of a plan page. */
  plan?: string;
  problems: PageProblem[];
}

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const unknownFields = (value: Fields, known: readonly string[], at: PagePlace): PageProblem[] => {
  const fields = Object.keys(value).filter((key) => !known.includes(key));
  return fields.length ? [{ at, kind: 'unknown_fields', fields }] : [];
};

/** The page in these bytes, submitted under this title; forUser: given with it, which only a flagged item may say. */
export function checkPage(bytes: Uint8Array, kind: PageKind, title: string, forUser?: string): CheckedPage {
  const failed = (problem: PageProblem): CheckedPage => ({ page: null, pictures: [], problems: [problem] });
  if (bytes.length > PAGE_LIMITS.bytes) return failed({ at: {}, kind: 'too_large' });
  const parsed = parse(bytes);
  if ('error' in parsed) return failed({ at: {}, kind: 'not_json', error: parsed.error });
  const { value } = parsed;
  if (!isFields(value)) return failed({ at: {}, kind: 'not_an_object' });
  const { items } = value;
  const list = Array.isArray(items) ? (items as unknown[]) : [];
  const flagged = list.some((item) => isFields(item) && item.result === 'needs_user');
  const wrongPlan = kind === 'plan' ? planProblems(value.plan) : [];
  const problems: PageProblem[] = [
    ...wordsProblems(title, PAGE_LIMITS.title, { field: 'title' }),
    ...(value.format === 1 ? [] : [{ at: { field: 'format' }, kind: 'format' } as const]),
    ...unknownFields(value, ['format', 'summary', 'items', kind === 'plan' ? 'plan' : 'follows'], {}),
    ...(kind === 'acceptance' ? followsProblems(value.follows) : []),
    ...wrongPlan,
    ...wordsProblems(value.summary, PAGE_LIMITS.summary, { field: 'summary' }),
    ...itemsProblems(items, kind),
    ...(forUser !== undefined && !flagged ? [{ at: { field: 'for_user' }, kind: 'nothing_flagged' } as const] : []),
  ];
  return {
    page: problems.length ? null : (value as unknown as AcceptancePage),
    pictures: list.flatMap((item, n) => (isFields(item) ? picturesOf(item, placeOf(item, n), kind) : [])),
    ...(kind === 'plan' && !wrongPlan.length && { plan: value.plan as string }),
    problems,
  };
}

function followsProblems(follows: unknown): PageProblem[] {
  if (follows === undefined || (typeof follows === 'string' && parseArtifactId(follows)?.version)) return [];
  return [{ at: {}, kind: 'invalid_follows' }];
}

function planProblems(plan: unknown): PageProblem[] {
  const at = { field: 'plan' };
  if (plan === undefined) return [{ at, kind: 'missing' }];
  if (typeof plan !== 'string' || isBlank(plan)) return [{ at, kind: 'blank' }];
  return isMarkdown(plan) ? [] : [{ at, kind: 'plan_type', name: plan }];
}

function parse(bytes: Uint8Array): { value: unknown } | { error: string } {
  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function wordsProblems(text: unknown, most: number, at: PagePlace): PageProblem[] {
  if (text === undefined) return [{ at, kind: 'missing' }];
  if (typeof text !== 'string' || isBlank(text)) return [{ at, kind: 'blank' }];
  const length = textWidth(text);
  return length > most ? [{ at, kind: 'too_long', length, most }] : [];
}

/** An item by its id; by its position while it has none to go by. */
const placeOf = (item: unknown, n: number): PagePlace['item'] =>
  isFields(item) && typeof item.id === 'string' && ID.test(item.id) ? item.id : n + 1;

function itemsProblems(items: unknown, kind: PageKind): PageProblem[] {
  const at = { field: 'items' };
  if (items === undefined) return [{ at, kind: 'missing' }];
  if (!Array.isArray(items)) return [{ at, kind: 'item_count', count: null }];
  if (!items.length || items.length > PAGE_LIMITS.items) return [{ at, kind: 'item_count', count: items.length }];
  const problems = [
    ...firstProblems(items[0], kind),
    ...items.flatMap((item: unknown, n) => itemProblems(item, n, kind)),
  ];
  const ids = items.flatMap((item) => (isFields(item) && typeof item.id === 'string' ? [item.id] : []));
  for (const [id, same] of Map.groupBy(ids, (each) => each))
    if (same.length > 1) problems.push({ at: { item: id, field: 'id' }, kind: 'repeated_id', count: same.length });
  const { results, most } = PAGE_KINDS[kind];
  for (const result of results) {
    const same = items.flatMap((item, n) => (isFields(item) && item.result === result ? [placeOf(item, n)] : []));
    const limit = most[result]?.count;
    if (limit !== undefined && same.length > limit)
      problems.push({
        at,
        kind: 'too_many',
        result,
        ids: same.map((id) => (typeof id === 'number' ? `item ${id}` : id!)),
        most: limit,
      });
  }
  return problems;
}

/** The first item is the main result: there to be looked at, and there at all. */
function firstProblems(first: unknown, kind: PageKind): PageProblem[] {
  if (!isFields(first)) return [];
  const item = placeOf(first, 0);
  const rules = PAGE_KINDS[kind];
  const result = first.result as PageResult;
  return [
    ...(first[rules.shows] === undefined
      ? [{ at: { item, field: rules.shows }, kind: 'first_shown' } as const]
      : []),
    // A result that is none is told as that.
    ...(rules.results.includes(result) && !rules.first.includes(result)
      ? [{ at: { item, field: 'result' }, kind: 'first_result' } as const]
      : []),
  ];
}

function itemProblems(value: unknown, n: number, kind: PageKind): PageProblem[] {
  const item = placeOf(value, n);
  if (!isFields(value)) return [{ at: { item }, kind: 'not_an_object' }];
  const { results, shows, notes } = PAGE_KINDS[kind];
  const { note, before } = value;
  const result = value.result as PageResult;
  const shown = value[shows];
  const problems: PageProblem[] = typeof item === 'number' ? [{ at: { item, field: 'id' }, kind: 'id' }] : [];
  problems.push(
    ...unknownFields(value, ['id', 'title', 'result', 'note', 'before', shows], { item }),
    ...wordsProblems(value.title, PAGE_LIMITS.itemTitle, { item, field: 'title' }),
  );
  if (!results.includes(result)) problems.push({ at: { item, field: 'result' }, kind: 'result' });
  if (note !== undefined) problems.push(...wordsProblems(note, PAGE_LIMITS.note, { item, field: 'note' }));
  else if (results.includes(result) && notes[result])
    problems.push({ at: { item, field: 'note' }, kind: 'note_missing', result });
  problems.push(...sideProblems(before, { item, field: 'before' }), ...sideProblems(shown, { item, field: shows }));
  if (before !== undefined && shown === undefined)
    problems.push({ at: { item, field: shows }, kind: 'shown_missing' });
  if (isFields(before) && isFields(shown) && alike(before, shown)) problems.push({ at: { item }, kind: 'same_sides' });
  return problems;
}

const alike = (a: Fields, b: Fields) =>
  (a.image !== undefined && a.image === b.image) || (a.text !== undefined && a.text === b.text);

/** before, now or after: one picture or one text. */
function sideProblems(shown: unknown, at: PagePlace): PageProblem[] {
  if (shown === undefined) return [];
  const keys = isFields(shown) ? Object.keys(shown) : [];
  if (keys.length !== 1 || (keys[0] !== 'image' && keys[0] !== 'text')) return [{ at, kind: 'side' }];
  const { image, text } = shown as { image?: unknown; text?: unknown };
  if (keys[0] === 'text') {
    if (typeof text !== 'string' || isBlank(text)) return [{ at, kind: 'blank' }];
    const lines = text.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/).length;
    const characters = Array.from(text).length;
    const long = lines > PAGE_LIMITS.textLines || characters > PAGE_LIMITS.textCharacters;
    return long ? [{ at, kind: 'text_too_long', lines, characters }] : [];
  }
  if (typeof image !== 'string' || isBlank(image)) return [{ at, kind: 'side' }];
  if (!PICTURE_NAME.test(image)) return [{ at, kind: 'picture_type', name: image }];
  return /[/\\\0]/.test(image) ? [{ at, kind: 'picture_elsewhere', name: image }] : [];
}

function picturesOf(item: Fields, id: PagePlace['item'], kind: PageKind): PagePicture[] {
  return ['before', PAGE_KINDS[kind].shows].flatMap((field) => {
    const at = { item: id, field };
    const shown = item[field] as { image?: string } | undefined;
    return shown === undefined || sideProblems(shown, at).length || shown.image === undefined
      ? []
      : [{ at, name: shown.image }];
  });
}

const starts = (bytes: Uint8Array, head: readonly number[], from = 0) =>
  head.every((byte, i) => bytes[from + i] === byte);
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
/** By how the bytes begin: a page with a picture that does not open is a page without it. */
const isPicture = (bytes: Uint8Array) =>
  starts(bytes, [0x89, ...ascii('PNG\r\n'), 0x1a, 0x0a]) ||
  starts(bytes, [0xff, 0xd8, 0xff]) ||
  starts(bytes, ascii('GIF8')) ||
  (starts(bytes, ascii('RIFF')) && starts(bytes, ascii('WEBP'), 8));

/** The pictures against the files read with the page: each there, a picture, and shown once. */
export function checkPictures(
  pictures: readonly PagePicture[],
  files: readonly { path: string; bytes: Uint8Array; sha256: string }[],
  skipped: readonly { path: string; reason: string }[],
): PageProblem[] {
  const seen = new Map<string, PagePlace>();
  return pictures.flatMap(({ at, name }): PageProblem[] => {
    const file = files.find(({ path }) => path === name);
    if (!file)
      return [{ at, kind: 'picture_unread', name, reason: unread(skipped.find(({ path }) => path === name)?.reason) }];
    const other = seen.get(file.sha256);
    // Before and now by one name are already told as the same.
    if (other)
      return other.item === at.item && sameName(pictures, at) ? [] : [{ at, kind: 'repeated_picture', name, other }];
    seen.set(file.sha256, at);
    return isPicture(file.bytes) ? [] : [{ at, kind: 'not_a_picture', name }];
  });
}

const sameName = (pictures: readonly PagePicture[], { item }: PagePlace) => {
  const names = pictures.filter(({ at }) => at.item === item).map(({ name }) => name);
  return names.length === 2 && names[0] === names[1];
};

function unread(reason: string | undefined): PagePictureReason {
  switch (reason) {
    case 'path_not_found':
    case 'not_a_file':
    case 'changed':
    case 'timeout':
      return reason;
    case 'too_large':
    case 'too_many':
      return 'too_large';
    default:
      return 'unreadable';
  }
}

export function pageCounts({ items }: AcceptancePage): Record<PageResult, number> {
  const counts = Object.fromEntries(PAGE_RESULTS.map((result) => [result, 0])) as Record<PageResult, number>;
  for (const { result } of items) counts[result]++;
  return counts;
}

export const itemsOf = ({ items }: AcceptancePage, result: PageResult): PageItem[] =>
  items.filter((item) => item.result === result);

/** What the user is to check, in one line: the titles of the items flagged for them (K5); null: nothing. */
export function pageForUser(page: AcceptancePage): string | null {
  const titles = itemsOf(page, 'needs_user').map(({ title }) => title.replace(/\s+/gu, ' ').trim());
  return titles.length ? titles.join(' · ') : null;
}

const kindOf = (shown: PageShown) => ('image' in shown ? 'image' : 'text');

/** The page as the turn that submitted it records it: all its words, but only the kind of what it shows. */
export function pageRecord(
  { plan, summary, items }: AcceptancePage,
  follows: PageRecord['follows'] | null,
): PageRecord {
  return {
    ...(plan !== undefined && { plan }),
    ...(follows && { follows }),
    summary,
    items: items.map(({ id, title, result, note, before, now, after }) => ({
      id,
      title,
      result,
      ...(note !== undefined && { note }),
      ...(before && { before: kindOf(before) }),
      ...(now && { now: kindOf(now) }),
      ...(after && { after: kindOf(after) }),
    })),
  };
}
