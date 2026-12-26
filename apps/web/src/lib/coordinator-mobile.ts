import type { CoordinatorDetail, CoordinatorFlag, CoordinatorSummary } from './api/types.ts';
import { type HomeAttention, type InboxTarget, inboxItem } from './coordinator-home.ts';
import { flagWaits } from './coordinator-flags.ts';
import { groupWaiting, openGroups } from './coordinator-question.ts';
import { reviewAttention } from './coordinator-reviews.ts';
import { bunchOf, type ReportKind, waitWords } from './report-kinds.ts';
import { askWords } from './review-words.ts';
import { inlineTokens } from './coordinator-thread.ts';
import { coordinatorRow, type WorkerView } from './coordinator-view.ts';
import { shortSpan } from './coordinator-work.ts';

export type MobileTarget = InboxTarget | { kind: 'reply'; n: number };

export interface MobileItem {
  key: string;
  coordinator: string;
  /** The Coordinator's title, or what an untitled one is called. */
  name: string;
  project: string;
  /** `name` · its project. */
  owner: string;
  noticeMute: CoordinatorSummary['noticeMute'];
  kind: MobileTarget['kind'];
  target: MobileTarget;
  /** What the files to review all are, for the icon. */
  report: ReportKind | null;
  title: string;
  sub: string;
  ago: string;
  since: string;
}

/** Only for summaries beyond the cap. The overview has all files, all flags and all members of each group. */
export function fullAttention(detail: CoordinatorDetail): HomeAttention[] {
  if (detail.summary.state !== 'open') return [];
  const items: HomeAttention[] = detail.summary.attention.filter((item) => item.kind === 'router');
  for (const group of openGroups(detail.questions)) {
    const { askedEntry, since } = group;
    items.push({ kind: 'question', askedEntry, since, ...groupWaiting(group) });
  }
  items.push(...reviewAttention(detail.reviews, detail.artifacts));
  for (const flag of detail.flags) {
    if (flagWaits(flag)) {
      items.push({
        kind: 'flag',
        n: flag.n,
        title: flag.title,
        impact: flag.impact,
        since: flag.blockingSince ?? flag.statusSince,
      });
    }
  }
  return items;
}

const byWait = (a: MobileItem, b: MobileItem) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key);
const priority = { router: 0, question: 1, review: 1, flag: 2, reply: 3 };

export function mobileInbox(rows: readonly CoordinatorSummary[], names: ReadonlyMap<string, string>, now: Date) {
  const waves: MobileItem[][] = [];
  const replies: MobileItem[] = [];
  const missing: string[] = [];
  let total = 0;
  for (const summary of rows) {
    if (summary.state !== 'open') continue;
    const row = coordinatorRow(summary, names);
    const coordinator = row.id;
    const name = row.title ?? '新的 Coordinator';
    const { project, noticeMute } = row;
    const whose = { coordinator, name, project, owner: name + ' · ' + project, noticeMute };
    const actions = new Map<string, MobileItem>();
    for (const item of summary.attention) {
      const identity =
        item.kind === 'router'
          ? item.since
          : item.kind === 'question'
            ? item.askedEntry
            : item.kind === 'review'
              ? item.entry
              : item.n;
      const key = JSON.stringify([coordinator, item.kind, identity]);
      const look = inboxItem(row, item, now);
      const words =
        item.kind === 'question'
          ? {
              title: (item.forWorker ?? 'Coordinator') + ' 问了 ' + item.count + ' 个问题',
              sub: item.question,
            }
          : item.kind === 'flag'
            ? { title: 'F' + item.n + ' · ' + item.title }
            : item.kind === 'review'
              ? { title: waitWords(bunchOf(item.artifacts)), sub: fileLine(item.artifacts) }
              : {};
      actions.set(key, { ...look, ...words, ...whose, key, since: item.since });
    }
    total += Math.max(summary.attentionCount, actions.size);
    if (summary.attentionCount > actions.size) missing.push(coordinator);
    [...actions.values()]
      .sort((a, b) => priority[a.kind] - priority[b.kind] || byWait(a, b))
      .forEach((item, i) => (waves[i] ??= []).push(item));
    const reply = summary.settledReply;
    if (reply && reply.seq > (summary.readSeq ?? 0)) {
      total++;
      replies.push({
        key: JSON.stringify([coordinator, 'reply', reply.seq]),
        ...whose,
        kind: 'reply',
        target: { kind: 'reply', n: reply.seq },
        report: null,
        since: reply.at,
        ago: shortSpan(reply.at, now),
        title: 'Coordinator 已回复',
        sub: reply.preview,
      });
    }
  }
  return { items: [...waves.flatMap((wave) => wave.sort(byWait)), ...replies.sort(byWait)], missing, total };
}

/** 「A3-1 搜索接口的 plan · 要你看：…」, of the first; what the others are is said once it is opened. */
function fileLine([first]: Extract<HomeAttention, { kind: 'review' }>['artifacts']): string {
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

/** A route entry owns a round. It carries identities only, never titles, previews or drafts. */
export interface MobileRound {
  current: string;
  remaining: string[];
  skipped: string[];
}

export function startRound(items: MobileItem[], key: string): MobileRound | null {
  const keys = items.map((item) => item.key);
  const at = keys.indexOf(key);
  return at < 0 ? null : { current: key, remaining: [...keys.slice(at + 1), ...keys.slice(0, at)], skipped: [] };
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

export function advanceRound(round: MobileRound, items: MobileItem[]): MobileRound | null {
  const open = new Set(items.map((item) => item.key));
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
