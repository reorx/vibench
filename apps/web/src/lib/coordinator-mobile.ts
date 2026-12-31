import type { CoordinatorDetail, CoordinatorFlag, CoordinatorSummary, DeckAttentionRow } from './api/types.ts';
import { type InboxTarget, routerWaitTitle } from './coordinator-home.ts';
import { flagWaits } from './coordinator-flags.ts';
import { routerNotice } from './coordinator-lifecycle.ts';
import { groupWaiting, openGroups, waitsForUser } from './coordinator-question.ts';
import { reviewAttention } from './coordinator-reviews.ts';
import { bunchOf, type ReportKind, waitWords } from './report-kinds.ts';
import { askWords } from './review-words.ts';
import { inlineTokens } from './coordinator-thread.ts';
import type { WorkerView } from './coordinator-view.ts';
import { attentionItem, attentionKey } from './deck-work.ts';

export type MobileTarget = InboxTarget | { kind: 'reply'; n: number };

export interface MobileItem {
  key: string;
  coordinator: string;
  /** The Coordinator's title, or what an untitled one is called. */
  name: string;
  project: string;
  /** `name` · its project. */
  owner: string;
  kind: MobileTarget['kind'];
  target: MobileTarget;
  /** What the files to review all are, for the icon. */
  report: ReportKind | null;
  title: string;
  sub: string;
  since: string;
}

type Owned = Pick<DeckAttentionRow, 'coordinatorId' | 'coordinatorTitle' | 'projectName'>;

function whose({ coordinatorId: coordinator, coordinatorTitle, projectName: project }: Owned) {
  const name = coordinatorTitle ?? '新的 Coordinator';
  return { coordinator, name, project, owner: name + ' · ' + project };
}

/** A thing that waits as the phone's work page says it. */
export function waitItem(row: DeckAttentionRow): MobileItem {
  const { target } = attentionItem(row);
  return { ...whose(row), key: attentionKey(row), kind: target.kind, target, since: row.since, ...waitSays(row) };
}

function waitSays(row: DeckAttentionRow): Pick<MobileItem, 'title' | 'sub' | 'report'> {
  if (row.kind === 'router')
    return { report: null, title: routerWaitTitle(row.router), sub: routerNotice(row.router)?.detail ?? '出错了' };
  if (row.kind === 'flag') return { report: null, title: `F${row.n} · ${row.title}`, sub: row.impact };
  if (row.kind === 'question')
    return { report: null, title: `${row.forWorker ?? 'Coordinator'} 问了 ${row.count} 个问题`, sub: row.question };
  const files = bunchOf(row.artifacts);
  return { report: files.kind, title: waitWords(files), sub: fileLine(row.artifacts) };
}

/**
 * What waits on one Coordinator, of its overview, as the list across all of them has it. The page open hears of an
 * answer before that list does.
 */
export function ownWaits(detail: CoordinatorDetail, projectName: string): DeckAttentionRow[] {
  const { summary } = detail;
  if (summary.state !== 'open') return [];
  const { id: coordinatorId, title: coordinatorTitle, projectId, noticeMute, router } = summary;
  const own = { coordinatorId, coordinatorTitle, projectId, projectName, noticeMute, router };
  const stopped = summary.attention.flatMap((item) => (item.kind === 'router' ? { ...own, ...item } : []));
  const asked = openGroups(detail.questions).map((group): DeckAttentionRow => {
    const { askedEntry, since, questions } = group;
    const open = questions.filter(waitsForUser).map(({ n }) => n);
    const range = { firstN: Math.min(...open), lastN: Math.max(...open) };
    return { ...own, kind: 'question', askedEntry, since, ...range, ...groupWaiting(group) };
  });
  const files = reviewAttention(detail.reviews, detail.artifacts).flatMap((item) =>
    item.kind === 'review' ? { ...own, ...item } : [],
  );
  const flags = detail.flags.filter(flagWaits).map(({ n, title, impact, canActSince }): DeckAttentionRow => {
    return { ...own, kind: 'flag', n, title, impact, since: canActSince! };
  });
  return [...stopped, ...asked, ...files, ...flags];
}

const priority = { router: 0, question: 1, review: 1, flag: 2, reply: 3 };

/** What the work page of one Coordinator has for the user: the gravest first, and last a reply not read yet. */
export function localItems(detail: CoordinatorDetail, projectName: string): MobileItem[] {
  const { id, title, state, settledReply: reply, readSeq } = detail.summary;
  const waits = ownWaits(detail, projectName)
    .map(waitItem)
    .sort((a, b) => priority[a.kind] - priority[b.kind] || a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
  if (state !== 'open' || !reply || reply.seq <= (readSeq ?? 0)) return waits;
  return [
    ...waits,
    {
      ...whose({ coordinatorId: id, coordinatorTitle: title, projectName }),
      key: `${id}:reply${reply.seq}`,
      kind: 'reply',
      target: { kind: 'reply', n: reply.seq },
      report: null,
      since: reply.at,
      title: 'Coordinator 已回复',
      sub: reply.preview,
    },
  ];
}

/** 「A3-1 搜索接口的 plan · 要你看：…」, of the first; what the others are is said once it is opened. */
function fileLine([first]: Extract<DeckAttentionRow, { kind: 'review' }>['artifacts']): string {
  const { id, title, forUser } = first!;
  return `${id} ${title}${forUser ? ` · ${askWords({ forUser })}` : ''}`;
}

/**
 * What the next item is, in a word at the end of the line pointing at it. A stopped Coordinator says what the
 * home page says, without the subject: 停下了 or 在等额度.
 */
export function nextKindWord(item: MobileItem): string {
  if (item.kind === 'router') return item.title.replace(/^Coordinator /, '');
  return { question: '问题', review: '审阅', flag: 'Flag', reply: '新回复' }[item.kind];
}

/** The line shows only the Coordinator's name; a screen reader reads out all of it. */
export function nextLabel(item: MobileItem): string {
  return '前往下一件：' + item.owner + ' · ' + item.title;
}

/** A route entry owns a round. It carries identities only (`attentionKey`), never titles, previews or drafts. */
export interface MobileRound {
  current: string;
  remaining: string[];
  skipped: string[];
}

/** `rows` as the list has them from top to bottom: from the one taken down, then from the top to it. */
export function startRound(rows: readonly DeckAttentionRow[], key: string): MobileRound | null {
  const keys = rows.map(attentionKey);
  const at = keys.indexOf(key);
  return at < 0 ? null : { current: key, remaining: [...keys.slice(at + 1), ...keys.slice(0, at)], skipped: [] };
}

/** The round a history entry holds. One of an earlier version names its things otherwise (`["id",…]`): none. */
export function heldRound(state: unknown): MobileRound | undefined {
  const round = (state as { round?: MobileRound | null } | null)?.round;
  return round && !round.current.startsWith('[') ? round : undefined;
}

/**
 * What stands above the input of a work page: `lead` in the open, `other` counted behind 其他待办. While
 * anything here waits for the user (`pending`, unread replies aside), one of it leads and the round offers
 * nothing of another Coordinator. `flag` and `reply` are what the address already shows. The files to review have a
 * card of their own, and beside it only a Question has another: the rest is counted then.
 */
export function workActions(
  local: readonly MobileItem[],
  { current, flag, reply }: { current?: string; flag: number; reply: number },
) {
  const shown = ({ target }: MobileItem) =>
    (target.kind === 'flag' && target.n === flag) || (target.kind === 'reply' && target.n === reply);
  const own = local.filter((item) => item.kind !== 'review');
  const files = own.length < local.length;
  const waits = own.filter((item) => item.kind !== 'reply');
  // `local` has the kinds in order: the Router, Questions, Flags. The user's own choice leads among its kind.
  const kind = waits[0]?.kind;
  const first =
    waits.find((item) => item.kind === kind && (kind === 'flag' ? shown(item) : item.key === current)) ??
    waits[0] ??
    (current === undefined ? own[0] : undefined);
  const lead = files && first && ['flag', 'reply'].includes(first.kind) && !shown(first) ? undefined : first;
  return {
    pending: files || waits.length > 0,
    lead,
    leadShown: !!lead && shown(lead),
    other: own.filter((item) => item !== lead && !shown(item)),
  };
}

/** On to the next that is still open. What came since is not in the round: it is found in the list again. */
export function advanceRound(round: MobileRound, rows: readonly DeckAttentionRow[]): MobileRound | null {
  const open = new Set(rows.map(attentionKey));
  const [current, ...remaining] = round.remaining.filter((key) => open.has(key));
  const skipped = open.has(round.current) ? [...round.skipped, round.current] : round.skipped;
  return current ? { current, remaining, skipped } : null;
}

/** Never read past a pending reply on the strength of a later message alone. */
export function readThrough(summary: CoordinatorSummary, visible: number[], foreground: boolean, covered: boolean) {
  if (!foreground || covered || !visible.length) return null;
  const held = summary.readSeq ?? 0;
  const reply = summary.settledReply?.seq;
  const cap = reply && reply > held && !visible.includes(reply) ? reply - 1 : Infinity;
  const seq = Math.min(cap, Math.max(...visible));
  return seq > held ? seq : null;
}

/**
 * Worker names a line mentions: standing alone as in the Thread, plus a name that is a whole code span,
 * plus any of these inside bold. Code and bold are not links in the Thread, but a Router may write names so.
 */
function namesIn(line: string, names: readonly string[]): string[] {
  return inlineTokens(line, names).flatMap((token) =>
    token.kind === 'worker'
      ? [token.text]
      : token.kind === 'code' && names.includes(token.text)
        ? [token.text]
        : token.kind === 'bold'
          ? namesIn(token.text, names)
          : [],
  );
}

/** The Worker a Flag's card goes to: the one its words name, or the only one there is; else null. */
export function flagWorker(
  flag: Pick<CoordinatorFlag, 'title' | 'impact' | 'state'>,
  workers: readonly Pick<WorkerView, 'name'>[],
): string | null {
  const names = workers.map((worker) => worker.name);
  const lines = [flag.title, flag.impact, flag.state ?? ''].flatMap((text) => text.split('\n'));
  const named = new Set(lines.flatMap((line) => namesIn(line, names)));
  if (named.size === 1) return [...named][0]!;
  return named.size === 0 && names.length === 1 ? names[0]! : null;
}
