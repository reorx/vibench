import { and, desc, eq, gt } from 'drizzle-orm';
import { overviewCorrection, overviewRead, overviewWords, reviewLine } from '@vibench/prompts';
import type { Tx } from '../host.ts';
import { since } from '../kept.ts';
import type { OverviewCard, OverviewReview, OverviewText } from '../types.ts';
import { crdEntries as e } from '../schema.ts';
import { visibleToRouter } from '../entries.ts';
import { entryId, isEntryId } from '../entry-id.ts';
import { allArtifacts, artifactId, parseArtifactId } from './artifacts.ts';
import { artifactAbout } from './artifact-about.ts';
import { wroteCard } from './cards.ts';
import { latestVersion, reviewRows } from './reviews.ts';
import { allTasks, taskWorkers } from './tasks.ts';
import { localTime, recapObjects } from './recap.ts';
import { parse, check, merge, parseWaiting } from './overview-text.ts';

type Latest = { seq: number; at: string; card: OverviewCard } | undefined;
export function latestOverview(tx: Tx, id: string, batch?: number): Latest {
  if (batch !== undefined) return readLatest(tx, id, 0, batch);
  return since<Latest>(tx, id, 'overview', undefined, (had, after) => readLatest(tx, id, after) ?? had);
}
function readLatest(tx: Tx, id: string, after: number, batch?: number): Latest {
  const row = tx
    .select({ seq: e.seq, at: e.at, content: e.content })
    .from(e)
    .where(
      and(
        wroteCard(id, 'overview'),
        batch === undefined ? undefined : eq(e.byBatch, batch),
        after ? gt(e.seq, after) : undefined,
      ),
    )
    .orderBy(desc(e.seq))
    .limit(1)
    .get();
  return row && { seq: row.seq, at: row.at, card: row.content.overview as OverviewCard };
}
export function overviewCard(tx: Tx, id: string) {
  const row = latestOverview(tx, id);
  return { previous: row ? { seq: row.seq, at: row.at } : null };
}
export function readOverview(tx: Tx, id: string) {
  const row = latestOverview(tx, id);
  if (!row) return;
  const { card } = row;
  const current = new Map(allTasks(tx, id).map((t) => [t.n, t]));
  const statuses = new Map(card.tasks.map((t) => [t.n, t.status]));
  const describe = (n: number) => `T${n} ${current.get(n)?.title} (${statuses.get(n)} → ${current.get(n)?.status})`;
  const items = [
    ...card.waiting.map((r) => [...r.tasks.map((n) => 'T' + n), r.text].join(' ')),
    ...(card.reviews ?? []).map((r) =>
      reviewLine({ id: r.artifact, title: r.title, state: r.state, task: r.task === null ? null : 'T' + r.task }),
    ),
    ...card.lines.flatMap((l) => [
      [l.name, l.now?.text].filter(Boolean).join(' · '),
      ...l.rows.map((r) => [...r.tasks.map(describe), r.text].filter(Boolean).join(' · ')),
    ]),
    ...card.unplaced.map(describe),
  ];
  return {
    ids: [entryId(row.seq)],
    text: overviewRead([localTime(row.at), card.highlight?.text, card.raw].filter(Boolean).join(' · '), items),
  };
}
/** The files waiting for the user and those they shelved, as they stand while the card is written. */
function reviewsNow(tx: Tx, id: string): OverviewReview[] {
  const about = artifactAbout(tx, id);
  return reviewRows(tx, id).flatMap(({ n, state, version }) => {
    if (state !== 'waiting' && state !== 'shelved') return [];
    const latest = latestVersion(tx, id, n);
    const task = about(latest)?.task ?? null;
    return [{ artifact: artifactId(n, latest.version), state, version, title: latest.title, task }];
  });
}
function citations(tx: Tx, id: string) {
  const objects = recapObjects(tx, id);
  const known = new Set([...objects.keys(), ...allArtifacts(tx, id).map((r) => artifactId(r.n, r.version))]);
  const links = new Set<string>();
  const cited: Record<string, string> = {};
  function mark<T extends OverviewText>(part: T): T {
    const refs = new Set(part.refs);
    const text = part.text
      .replace(/(?<![a-zA-Z0-9_])(?:E:|[TQDF]|A)[1-9]\d*(?:-\d+)?(?![a-zA-Z0-9_])/g, (key) => {
        if (isEntryId(key)) {
          const entry = tx
            .select({ seq: e.seq })
            .from(e)
            .where(and(eq(e.coordinatorId, id), eq(e.seq, Number(key.slice(2))), visibleToRouter()))
            .get();
          if (!entry) return key;
        } else if (!known.has(key) || (key.startsWith('A') && !parseArtifactId(key))) return key;
        refs.add(key);
        return isEntryId(key) ? '' : key;
      })
      .replace(/（\s*）|\(\s*\)|\[\s*\]/g, '')
      .trim();
    for (const ref of refs) {
      links.add(ref);
      if (/^[QF]/.test(ref)) cited[ref] = objects.get(ref)!.text.split(' · ')[0]!;
    }
    return { ...part, text, refs: [...refs] };
  }
  return { mark, cited, links };
}
export function writeOverview(
  tx: Tx,
  id: string,
  batch: number,
  args: { lines: string; highlight?: string; waiting?: string },
) {
  const previous = latestOverview(tx, id, batch)?.card;
  if (previous && !previous.returned) return { text: overviewWords.saved };
  const tasks = allTasks(tx, id);
  const parsed = check(parse(args.lines, tasks), tasks);
  const base = args.highlight === undefined ? previous : undefined;
  const lines = base && !base.raw ? merge(base.lines, parsed.lines) : parsed.lines;
  const placed = new Set(lines.flatMap((l) => l.rows.flatMap((r) => r.tasks)));
  const missing = tasks.filter((t) => !placed.has(t.n));
  const raw = tasks.length > 0 && !placed.size;
  const returned = !previous && (missing.length > 0 || parsed.duplicates.length > 0);
  const { mark, cited, links } = citations(tx, id);
  const highlight = args.highlight ? { text: args.highlight, refs: [] } : base?.highlight;
  const waiting = args.waiting === undefined ? (base?.waiting ?? []) : parseWaiting(args.waiting, tasks);
  const overview: OverviewCard = {
    highlight: highlight ? mark(highlight) : null,
    waiting: waiting.map(mark),
    lines: raw ? [] : lines.map((l) => ({ name: l.name, now: l.now ? mark(l.now) : null, rows: l.rows.map(mark) })),
    unplaced: missing.map((t) => t.n),
    reviews: reviewsNow(tx, id),
    ...(raw ? { raw: [base?.raw, args.lines].filter(Boolean).join('\n') } : {}),
    ...(returned ? { returned: true } : {}),
    tasks: tasks.map(({ n, status }) => ({ n, status, workers: taskWorkers(tx, id, n) })),
    cited,
  };
  const text = returned
    ? overviewCorrection(
        missing.map((t) => `T${t.n} ${t.title} (${t.status})`),
        parsed.duplicates,
        parsed.unknown,
        raw,
      )
    : overviewWords.saved;
  return { text, links: [...links], overview };
}
