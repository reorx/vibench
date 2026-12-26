// Acceptance pages (kb/plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md): what the user
// opens to judge finished work, one file named *.acceptance.json. Plan pages (kb/plans/2026-12-22-plan-page/index.md):
// the same page of what is not made yet, *.plan.json, which takes the plan along; where the two differ is in
// PAGE_KINDS. How to write one, for the Workers that may; its format, in submit_artifact's description; what is wrong
// with one refused; what the Router reads of one, as it cannot open files. The checks are the Coordinator package's
// (files/acceptance-page.ts) and read the limits here.

/** Every result an item can have; which of them, by the kind of page (PAGE_KINDS). */
export const PAGE_RESULTS = [
  'done',
  'not_done',
  'not_checked',
  'needs_user',
  'planned',
  'unsure',
  'left_out',
] as const;
export type PageResult = (typeof PAGE_RESULTS)[number];
export type PageKind = 'acceptance' | 'plan';

/** Lengths count a Chinese character as one and a Latin letter as half. */
export const PAGE_LIMITS = {
  bytes: 64 * 1024,
  title: 28,
  summary: 100,
  itemTitle: 40,
  note: 80,
  textLines: 15,
  textCharacters: 800,
  items: 12,
};
const L = PAGE_LIMITS;

interface PageRules {
  /** How the name of its file ends. */
  suffix: string;
  name: string;
  /** In the order they are counted. The first is the plain one: what the user has, or will have. */
  results: readonly PageResult[];
  /** What the first item, the main result, can be. */
  first: readonly PageResult[];
  /** Where an item has the new state, beside its before. */
  shows: 'now' | 'after';
  /** The results that need a note, with what it is to say. */
  notes: Partial<Record<PageResult, string>>;
  /** At most so many items of a result, with which to keep. */
  most: Partial<Record<PageResult, { count: number; keep: string }>>;
}

/** All that differs between the two kinds of page. */
export const PAGE_KINDS: Record<PageKind, PageRules> = {
  acceptance: {
    suffix: '.acceptance.json',
    name: 'Acceptance page',
    results: ['done', 'not_done', 'not_checked', 'needs_user'],
    first: ['done', 'needs_user'],
    shows: 'now',
    notes: { needs_user: 'Say why you chose it.' },
    most: {
      done: { count: 5, keep: 'Keep the results the user would accept or reject.' },
      needs_user: { count: 3, keep: 'Keep the ones only the user can judge.' },
    },
  },
  plan: {
    suffix: '.plan.json',
    name: 'Plan page',
    results: ['planned', 'needs_user', 'unsure', 'left_out'],
    first: ['planned', 'needs_user'],
    shows: 'after',
    notes: {
      needs_user: 'Say why you chose it, and what the other way would give or cost the user.',
      unsure: 'Say how much is at stake, and what happens if it turns out otherwise.',
    },
    most: {
      planned: { count: 5, keep: 'Merge items before you drop something the user asked for.' },
      needs_user: { count: 3, keep: 'Merge items, then keep the ones that matter most to the user.' },
      unsure: { count: 3, keep: 'Keep the ones with the most at stake.' },
      left_out: { count: 3, keep: 'Keep what the user asked for or would take for granted.' },
    },
  },
};

/** Only a plan page names a plan. */
export const pageKind = (page: { plan?: unknown }): PageKind => (page.plan === undefined ? 'acceptance' : 'plan');

/** What an item shows as new, whichever kind of page it is on. */
const shownOf = <T>({ now, after }: { now?: T; after?: T }) => now ?? after;
/** “a, b or c”. */
const either = (words: readonly string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`;
const most = (kind: PageKind, result: PageResult) => PAGE_KINDS[kind].most[result]!.count;

export const pageFormatText = `A file named *.acceptance.json is an acceptance page, which the user reads item by item, with its pictures from the same directory:
{"format": 1, "summary": "What is different for the user, in a sentence or two.", "items": [
  {"id": "C1", "title": "The main result", "result": "done", "before": {"image": "before.png"}, "now": {"image": "now.png"}},
  {"id": "C2", "title": "What you chose, for them to judge", "result": "needs_user", "note": "Why you chose it.", "now": {"text": "The exact words the product shows"}},
  {"id": "C3", "title": "Something nobody could check", "result": "not_checked"}]}
If this work implements a plan page, add its versioned ID at the top level as "follows": "A5-1".
result is done, not_done, not_checked or needs_user. note, before and now are optional, but a needs_user item needs a note, and the first item needs a now and is done or needs_user. before and now are each one picture (png, jpg, webp or gif, shown once) or one text. Limits, a Latin letter counting as half a character: title ${L.title}, summary ${L.summary}, item title ${L.itemTitle}, note ${L.note}, a text ${L.textLines} lines and ${L.textCharacters} characters; ${most('acceptance', 'done')} done, ${most('acceptance', 'needs_user')} needs_user and ${L.items} items in all. Leave for_user out: the needs_user items say it. To revise a page, edit the file and submit the same path. It stays the page of the whole result, not of this change: keep its items and their ids, and keep a needs_user item until the user has judged it.

A file named *.plan.json is a plan page, which the user reads to approve a plan. The plan, a Markdown file wherever it is, goes along with the page, and so do the local files it references:
{"format": 1, "plan": "/path/to/the/plan.md", "summary": "What is wrong today, and what will be different.", "items": [
  {"id": "C1", "title": "The main result", "result": "planned", "before": {"image": "before.png"}, "after": {"image": "after.png"}},
  {"id": "C2", "title": "What you decided for them", "result": "needs_user", "note": "Why, and what the other way would give or cost them."},
  {"id": "C3", "title": "Something nobody has checked", "result": "unsure", "note": "What happens if it turns out otherwise."},
  {"id": "C4", "title": "Something they may expect and will not get", "result": "left_out"}]}
The rules of an acceptance page hold, but for these: result is planned, needs_user, unsure or left_out. before is how it is today, and after, in place of now, how it will be. An unsure item needs a note too. The first item is planned or needs_user. At most ${most('plan', 'planned')} planned and ${most('plan', 'needs_user')} of each other result.`;

/** What holds for both kinds of page; a Worker told of both reads it with the first. */
const READER = 'has not followed the work and will look nothing up.';
const PICTURES =
  '- Crop pictures until the change is the first thing they see, or say in the title where to look. Show realistic content and the last screen of the operation. Open every picture before you submit.';

const PAGE_GUIDE = [
  `When the user can see what a Task changed, submit an acceptance page (see submit_artifact) with your last reply. It shows the result, not the checking, in their language, to someone who gives it thirty seconds, ${READER}`,
  '- The title says what is different for them, without Task numbers. The summary adds what the title leaves out, in a sentence or two, and says whether they have it yet: not until it is released, even when it is merged.',
  '- The first item is what the title says, with something to look at: a picture, a before and now, or the exact text the product shows, copied from a run. After it, at most four more results they would accept or reject. Fewer is better.',
  '- Mark as needs_user only what you would otherwise have to ask: looks, wording or a choice that they left open, even when the Task leaves it to you or a plan has settled it since, unless they said in their own words that you decide, anything that differs from what they approved, or what the Task says they want to see. One matter per item, showing the very thing. The title is what you chose (“The hint reads …”, not “Hint wording”), as the page lists these titles at the top, and the note says why. Most pages have none.',
  '- List everything promised but not done and everything you could not check, such as new text you could not copy from a run. The page labels these and puts them first, so the title names the thing itself, in full. If the user approved a plan page for this work, everything its planned and needs_user items say is promised: account for each of them and name the plan page in follows. Where the plan contradicts that page, stop and ask.',
  '- Leave tests, commands, paths, commits and how you checked for your reply.',
  PICTURES,
  '- Before you change something the user already sees, keep how it was: a picture of the same place in the same state, its text, or the screenshot they sent. If you did not, take it from the commit before your change. An earlier step of the new flow is not a before.',
  'Submit no acceptance page when nothing is visible to the user (refactoring, configuration, documentation, internal changes), when the result is a file to read (findings, a design), or before the work is finished. One sentence in your reply on what is different for them is enough then.',
].join('\n');

/** After PAGE_GUIDE, for a Worker that checks another’s work. */
const PAGE_CHECK =
  'If the implementer submitted an acceptance page, check the work against the Task first, then the page against the product. If the page holds, say so in your reply. If only the page is wrong, correct its file and submit it again. If the work is wrong, report that and leave the page. If there is no page and the result is visible to the user, write it.';

const PLAN_ITEMS = [
  '- The title says what they will have. The summary says what is wrong today, in the words they used when they asked, and what will be different. If they did not ask for it, say first what it is about and whether that works as a whole.',
  '- The first item is the main result, before and after: a picture of the screen, the words they will read, or one real case told as a short timeline, with their own settings, not the defaults. When the plan is several small changes, it is all of them, as a short numbered list. After it, at most four more things they will have. Fewer is better.',
  '- Mark as needs_user what you decided for them and they may want otherwise, above all what goes back on an earlier decision, cannot be undone, costs money, interrupts running work or changes something they use. Leave out what they have already decided. One matter per item: the title is what you chose, and the note says why and what the other way would give or cost them, so that they can judge it from the page alone. Three is the limit, not the aim.',
  '- unsure is what the plan relies on and nobody has checked: say how much is at stake, and what happens if it turns out otherwise. When another item will not always hold, its note says so in plain words, such as “now and then”.',
  '- left_out is what they asked for or would take for granted, and will not get. Most of what a plan rules out is neither. When it will be released goes in your reply.',
  '- Leave files, functions, tables, steps, tests and how you investigated to the plan, and any number that would not change their answer. Use no word that only the plan uses.',
  '- Check it both ways. Everything they asked for is an item or left_out: when room runs out, merge items before you drop one. Everything in the plan that they may want to change is on the page: leave one off only when others that matter more fill the limit, and name it in your reply.',
  '- If you can start a subagent, give it only the page’s JSON and pictures, not the plan. Ask what the page is about, how well the thing works today, what they have to decide and what it had to read twice. Rewrite what it got wrong.',
];

const PLAN_WHEN =
  'Submit one page for one approval, however many documents the plan has. If they cannot judge it without seeing how it will look and nobody has drawn it, submit no page yet and say in your reply that a design comes first. If something has no good default, ask it with propose_questions before you write the page. While such a Question is open, show what you recommend as a planned item whose note says that they choose in the Question. If the user was asked to look at an earlier version, the note of an item that changed says what is different from that one. Once a version is approved, submit another only when the plan changes in something they may want otherwise, whether or not the page mentioned it.';

const planGuide = (afterPageGuide: boolean) =>
  [
    'Whenever you would submit a plan, even a draft, submit a plan page instead (see submit_artifact). The plan stays as detailed as those who implement it need and goes along with the page, so do not submit it as well. The page also takes the place of a list that a skill for writing plans has the user confirm first. ' +
      (afterPageGuide
        ? 'Write it like an acceptance page, for the same reader, but of what will be:'
        : `Write it in the user’s language, without Task numbers, for someone who gives it a minute, ${READER}`),
    ...PLAN_ITEMS,
    ...(afterPageGuide ? [] : [PICTURES]),
    PLAN_WHEN,
  ].join('\n');

/** Whoever may write a plan submits it as its page: not who only reads, nor who checks another’s work. */
export const submitsPlanPages = (worker: { readOnly?: boolean; independentCheck?: boolean }) =>
  !worker.readOnly && !worker.independentCheck;

/** How to write the pages a Worker may submit, a paragraph for each kind. Whoever plans finishes nothing the user sees (K8). */
export function pageGuides(worker: { readOnly?: boolean; independentCheck?: boolean; canWriteTasks: boolean }) {
  const finishes = !worker.readOnly && !worker.canWriteTasks;
  return [
    ...(finishes ? [PAGE_GUIDE + (worker.independentCheck ? '\n' + PAGE_CHECK : '')] : []),
    ...(submitsPlanPages(worker) ? [planGuide(finishes)] : []),
  ];
}

/** For the Router. */
export const PAGE_REPORT =
  'Before you mention an acceptance page, read it in the Worker’s record as someone who has not followed the work. If it says more than the user needs, or uses words they would have to look up, have its Worker revise it once instead of reporting. Do not repeat what the page shows. Request a review of the page when it has something for the user to judge, or when the user never approved a plan or design for the work, so that the page is their first sight of the result. Do so after any independent check you planned, and mark the Task done as usual without waiting for their answer. Otherwise only give its ID in your reply. When something is visible to the user and no page came, ask the Worker for one if the user should see it.';

/** For the Router, after PAGE_REPORT. */
export const PLAN_REPORT =
  'A plan page is how a Worker submits its plan. Read it the same way before you mention it. Request a review of every plan page that needs the user’s approval, also when it has nothing for them to judge. Give each Worker who implements an approved one its ID and the path of the complete plan, both in the Worker’s record: they work from the plan and account for every item of the page.';

/** Where something is wrong: an item by its id, or by its position while it has none; a field of it or of the page. */
export interface PagePlace {
  item?: string | number;
  field?: string;
}

/** Why a picture could not be taken along, as the snapshot says it. */
export type PagePictureReason = 'path_not_found' | 'not_a_file' | 'changed' | 'timeout' | 'unreadable' | 'too_large';

export const invalidFollows = 'follows must name a version of a plan page in this Coordinator (for example A5-1).';

export type PageProblem = { at: PagePlace } & (
  | { kind: 'too_large' | 'not_an_object' | 'format' | 'missing' | 'blank' }
  | { kind: 'not_json'; error: string }
  | { kind: 'unknown_fields'; fields: string[] }
  | { kind: 'too_long'; length: number; most: number }
  | { kind: 'text_too_long'; lines: number; characters: number }
  | { kind: 'item_count'; count: number | null }
  | { kind: 'too_many'; result: PageResult; ids: string[]; most: number }
  | { kind: 'id' | 'result' | 'side' | 'same_sides' | 'shown_missing' }
  | { kind: 'note_missing'; result: PageResult }
  | { kind: 'repeated_id'; count: number }
  | { kind: 'first_shown' | 'first_result' | 'nothing_flagged' | 'invalid_follows' }
  | { kind: 'plan_type'; name: string }
  | { kind: 'plan_unread'; name: string; reason: PagePictureReason | 'home_unknown' }
  | { kind: 'picture_type' | 'picture_elsewhere' | 'not_a_picture'; name: string }
  | { kind: 'picture_unread'; name: string; reason: PagePictureReason }
  | { kind: 'repeated_picture'; name: string; other: PagePlace }
);

const place = ({ item, field }: PagePlace) =>
  [typeof item === 'number' ? `Item ${item}` : item, field].filter(Boolean).join(' ') || 'The file';

const pictureReasons: Record<PagePictureReason, string> = {
  path_not_found: 'is not in the page’s directory',
  not_a_file: 'is not a regular file',
  changed: 'kept changing while it was read. Submit again once it is written',
  timeout: 'could not be read back from the device in time. Try once more at most',
  unreadable: 'could not be read. Check that it is readable',
  too_large: 'does not fit: the page and its pictures are over the size limit together. Make them smaller',
};

const planReasons: Record<PagePictureReason | 'home_unknown', string> = {
  ...pictureReasons,
  path_not_found: 'is not there. Give its absolute path, or one relative to your working directory',
  too_large: 'does not fit: the page, its pictures and the plan are over the size limit together. Make them smaller',
  home_unknown: 'cannot be found from ~/. Give its absolute path',
};

/** What the first item is to show, and when there is nothing to. */
const firstShows: Record<PageKind, string> = {
  acceptance:
    'needs something to look at. If nothing is visible to the user, submit no page and say it in one sentence in your reply.',
  plan: 'needs something to look at: a picture, the words they will read, or one real case told as a short timeline.',
};

function problemText(problem: PageProblem, kind: PageKind): string {
  const { results, first, shows, notes, most } = PAGE_KINDS[kind];
  switch (problem.kind) {
    case 'too_large':
      return `is larger than ${L.bytes / 1024} KB. Keep pictures in files of their own.`;
    case 'not_json':
      return `is not valid JSON: ${problem.error}`;
    case 'not_an_object':
      return 'must be a JSON object.';
    case 'format':
      return 'must be 1.';
    case 'missing':
      return 'is missing.';
    case 'blank':
      return 'must be some text.';
    case 'unknown_fields':
      return `has unknown fields: ${problem.fields.join(', ')}.${
        !problem.at.item && problem.fields.includes('title') ? ' The title is the one given to submit_artifact.' : ''
      }`;
    case 'too_long':
      return `has ${problem.length} characters, at most ${problem.most}, a Latin letter counting as half. Say it shorter.`;
    case 'text_too_long':
      return `has ${problem.lines} lines and ${problem.characters} characters, at most ${L.textLines} lines and ${L.textCharacters} characters. Show the part that matters.`;
    case 'item_count':
      return `must be a list of 1 to ${L.items}${problem.count === null ? '' : `, not ${problem.count}`}.`;
    case 'too_many':
      return `has ${problem.ids.length} ${problem.result} (${problem.ids.join(', ')}), at most ${problem.most}. ${most[problem.result]!.keep}`;
    case 'id':
      return 'must be C and a number, such as C1.';
    case 'result':
      return `must be one of ${results.join(', ')}.`;
    case 'side':
      return 'must be either {"image": "file.png"} or {"text": "..."}. Leave it out when there is nothing to show.';
    case 'same_sides':
      return `has the same before and ${shows}.`;
    case 'shown_missing':
      return 'is missing, while there is a before.';
    case 'note_missing':
      return `is missing. ${notes[problem.result]}`;
    case 'repeated_id':
      return `is used by ${problem.count} items.`;
    case 'first_shown':
      return `is missing. The first item is the main result and ${firstShows[kind]}`;
    case 'first_result':
      return `must be ${either(first)}: the first item is the main result.`;
    case 'invalid_follows':
      return invalidFollows;
    case 'nothing_flagged':
      return 'is set, but no item is needs_user. Mark the item the user is to judge and leave for_user out.';
    case 'plan_type':
      return `names ${problem.name}, which is not a Markdown file.`;
    case 'plan_unread':
      return `names ${problem.name}, which ${planReasons[problem.reason]}.`;
    case 'picture_type':
      return `names ${problem.name}, which is not a png, jpg, webp or gif.`;
    case 'picture_elsewhere':
      return `names ${problem.name}, which is not in the page’s directory. Copy it there and give only its name.`;
    case 'not_a_picture':
      return `names ${problem.name}, which cannot be read as a picture.`;
    case 'picture_unread':
      return `names ${problem.name}, which ${pictureReasons[problem.reason]}.`;
    case 'repeated_picture':
      return `shows ${problem.name}, the same picture as ${place(problem.other)}. Show a picture once, in the item it belongs to.`;
  }
}

/** Everything that has to change, one line each. */
export const pageRefused = (problems: readonly PageProblem[], kind: PageKind) =>
  ['The page was not submitted. Change these and submit again:']
    .concat(problems.map((problem) => `- ${place(problem.at)} ${problemText(problem, kind)}`))
    .join('\n');

const kindOf = { image: 'picture', text: 'text' };
const words: Record<PageResult, string> = {
  done: 'done',
  not_done: 'not done',
  not_checked: 'not checked',
  needs_user: 'for the user to judge',
  planned: 'planned',
  unsure: 'unsure',
  left_out: 'left out',
};

/** Something a page shows that the records of the Workers that submitted it do not bear out. */
export interface PageMark {
  item: string;
  side: 'before' | 'now' | 'after';
  /** image: nobody opened the picture after it last changed; text: no tool put the text out. */
  kind: 'image' | 'text';
}

const listed = (names: string[]) =>
  names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
interface ItemSides {
  id: string;
  before?: unknown;
  now?: unknown;
  after?: unknown;
}
/** “the text of C5”; which one, where the item shows two. */
const shownIn = (marks: readonly PageMark[], items: readonly ItemSides[]) =>
  listed(
    marks.map(({ item, side, kind }) => {
      const both = items.some((each) => each.id === item && each.before && shownOf(each));
      return `the ${both ? `${side} ` : ''}${kindOf[kind]} of ${item}`;
    }),
  );

/** What the Worker can still look at before its turn ends. name: the picture's file. */
function pageUnseen(items: readonly ItemSides[], marks: readonly (PageMark & { name?: string })[]): string[] {
  const pictures = marks.flatMap(({ kind, name }) => (kind === 'image' && name !== undefined ? [name] : []));
  const texts = marks.filter(({ kind }) => kind === 'text');
  const [it, them] = pictures.length === 1 ? ['it', 'it'] : ['they', 'them'];
  return [
    ...(pictures.length
      ? [`Not opened since ${it} last changed: ${pictures.join(', ')}. Open ${them}, and submit again if anything is off.`]
      : []),
    ...(texts.length
      ? [
          `Not found in what your session printed or read: ${shownIn(texts, items)}. Print ${texts.length === 1 ? 'it' : 'them'} from a run, and submit again if anything differs.`,
        ]
      : []),
    ...(pictures.length || texts.length ? ['The page tells the user what is still so when your turn ends.'] : []),
  ];
}

/** Said once, and nothing is held back: an item may well no longer apply. All are of the version before. */
function stillToJudge(items: readonly { item: string; version: string }[]): string[] {
  if (!items.length) return [];
  const [was, them, applies, keep, id] =
    items.length === 1
      ? ['was', 'it', 'it no longer applies', 'it for them', 'id']
      : ['were', 'them', 'they no longer apply', 'them for the user', 'ids'];
  return [
    `${listed(items.map(({ item }) => item))} ${was} for the user to judge in ${items[0]!.version}, and nothing they wrote on that page mentions ${them}. Unless ${applies}, keep ${keep} to judge under the same ${id} and submit again.`,
  ];
}

/**
 * What submit_artifact adds for a page: its items by result, what the user commented on that is gone from it, what was
 * for them to judge in the version before and no longer is, though they have not, and what it shows that the sessions
 * do not bear out.
 */
export function pageSubmitted(
  page: { plan?: string; items: readonly (ItemSides & { result: PageResult })[] },
  gone: readonly { item: string; version: string }[],
  id: string,
  marks: readonly (PageMark & { name?: string })[] = [],
  unjudged: readonly { item: string; version: string }[] = [],
): string {
  const { items } = page;
  const counts = PAGE_KINDS[pageKind(page)].results.flatMap((result, plain) => {
    const ids = items.filter((item) => item.result === result).map((item) => item.id);
    if (!ids.length) return [];
    return [`${ids.length} ${words[result]}${plain === 0 ? '' : ` (${ids.join(', ')})`}`];
  });
  return [
    `The page has ${counts.join(', ')}.`,
    ...gone.map(({ item, version }) => `The user commented on ${item} in ${version}. ${id} has no ${item}.`),
    ...(gone.length ? ['If the item is still there under another id, give it back the old one and submit again.'] : []),
    ...stillToJudge(unjudged),
    ...pageUnseen(items, marks),
  ].join('\n');
}

/** A page as a Worker's turn records it: what it shows only as a picture or a text. */
export interface PageRecord {
  follows?: { artifact: string; approved: boolean };
  /** Only of a plan page: where the complete plan is on the device. */
  plan?: string;
  summary: string;
  items: {
    id: string;
    title: string;
    result: PageResult;
    note?: string;
    before?: 'image' | 'text';
    now?: 'image' | 'text';
    after?: 'image' | 'text';
  }[];
}

const line = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** What the page tells the user of its marks, for the Router. */
function pageMarked(items: PageRecord['items'], marks: readonly PageMark[]): string[] {
  const pictures = marks.filter(({ kind }) => kind === 'image');
  const texts = marks.filter(({ kind }) => kind === 'text');
  const told = [
    ...(pictures.length
      ? [`did not open ${shownIn(pictures, items)} after ${pictures.length === 1 ? 'it' : 'they'} last changed`]
      : []),
    ...(texts.length ? [`printed or read nothing with ${shownIn(texts, items)}`] : []),
  ];
  return told.length ? [`The page tells the user that its Workers ${told.join(' and ')}.`] : [];
}

export const followsText = ({ artifact, approved }: NonNullable<PageRecord['follows']>) =>
  'follows ' + artifact + (approved ? ', approved by the user' : ', not approved by the user');

/** The page as the Router reads it, under the Artifact's line. */
export function pageLines(page: PageRecord, marks: readonly PageMark[] = []): string[] {
  const { plan, summary, items } = page;
  const { name, shows } = PAGE_KINDS[pageKind(page)];
  const flagged = items.filter((item) => item.result === 'needs_user').map((item) => item.id);
  return [
    `${name}, ${flagged.length ? `for the user to judge: ${flagged.join(', ')}` : 'nothing for the user to judge'}. ${line(summary)}`,
    ...(page.follows ? [followsText(page.follows)] : []),
    ...items.map(({ id, title, result, note, before, ...sides }) => {
      const kind = shownOf(sides);
      const shown = kind && (before ? `${kindOf[before]} before, ${kindOf[kind]} ${shows}` : kindOf[kind]);
      return `- ${id} ${words[result]}${shown ? ` (${shown})` : ''}: ${line(title)}${note ? ` · ${line(note)}` : ''}`;
    }),
    ...(plan === undefined ? [] : [`The complete plan: ${plan}`]),
    ...pageMarked(items, marks),
  ];
}

export interface TitledItem {
  id: string;
  title: string;
}
const titled = (items: readonly TitledItem[]) => items.map(({ id, title }) => `${id} “${line(title)}”`).join(', ');

/** The user wrote on a page and left these out, which are for them to judge: silence is not agreement. */
export const notMentioned = (version: string, items: readonly TitledItem[]) =>
  items.length ? `[System: Not mentioned on ${version}: ${titled(items)}, flagged for the user to judge.]` : '';

/** The user gave LGTM to a page that says these are not done. */
export const listedNotDone = (version: string, items: readonly TitledItem[]) =>
  items.length ? `[System: Listed as not done on ${version}: ${titled(items)}.]` : '';
