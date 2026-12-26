import type {
  CoordinatorAcceptancePage,
  CoordinatorAcceptancePageResponse,
  CoordinatorArtifact,
  CoordinatorEntryVNext,
  CoordinatorPageResult,
} from '../../lib/api/types.ts';
import { refPictures, refSpot } from '../../lib/coordinator-annotations.ts';
import { artifactId, newerThan, parseArtifactId } from '../../lib/coordinator-artifacts.ts';

// Acceptance pages as packages/coordinator/src/components/pages.ts reads them back. The fake Server holds each
// version's page beside the Coordinator (DemoCoordinator.pages); what the user said of the versions before, and
// which page is a Task's, are read from the Thread and the Artifacts each time. A rule changed there changes here
// (test/coordinator-fake-contract.test.ts puts both through the same entries).

type Pages = Readonly<Record<string, CoordinatorAcceptancePage>>;
type Said = CoordinatorAcceptancePageResponse['said'][number];

const versionOf = (key: string) => parseArtifactId(key)?.version ?? 0;

/** Says something of this file and reached somebody. */
function saidOf(entries: readonly CoordinatorEntryVNext[], n: number) {
  return entries
    .filter((entry) => !entry.rejected && entry.placement.held !== 'dropped' && entry.kind === 'user.message')
    .sort((a, b) => a.seq - b.seq)
    .flatMap((entry) => {
      if (entry.kind !== 'user.message') return [];
      const comments = (entry.content.refs ?? []).flatMap((ref) =>
        'text' in ref && parseArtifactId(ref.to)?.n === n ? [ref] : [],
      );
      const verdict = entry.content.review?.find(({ artifact }) => parseArtifactId(artifact)?.n === n);
      return comments.length || verdict ? [{ entry, seq: entry.seq, at: entry.at, comments, verdict }] : [];
    });
}

/** Mirror lastSaid. */
export function lastSaid(entries: readonly CoordinatorEntryVNext[], pages: Pages, key: string): Said[] {
  const { n, version } = parseArtifactId(key) as { n: number; version: number };
  let standing: Said[] = [];
  for (const { entry, seq, at, comments, verdict } of saidOf(entries, n)) {
    const said = comments.filter((ref) => versionOf(ref.to) < version);
    if (verdict?.verdict !== 'shelved') {
      const newest = Math.max(0, ...said.map((ref) => versionOf(ref.to)));
      const approved = verdict && !comments.length ? versionOf(verdict.artifact) : 0;
      const settled = approved < version ? approved : 0;
      standing = standing.filter(({ artifact }) => versionOf(artifact) >= newest && versionOf(artifact) > settled);
    }
    for (const ref of said) {
      const on = 'item' in ref ? ref.item : 'spot' in ref ? ref.spot.picture?.item : undefined;
      const item = pages[ref.to]?.items.find((each) => each.id === on);
      standing.push({
        entry: seq,
        at,
        artifact: ref.to,
        item: item ? { id: item.id, title: item.title } : null,
        missing: !!item && !pages[key]!.items.some((each) => each.id === item.id),
        quote: 'quote' in ref ? ref.quote : null,
        file: ('quote' in ref && ref.file) || null,
        spot: refSpot(entry, ref),
        text: ref.text,
        images: refPictures(entry, ref),
      });
    }
  }
  return standing;
}

/**
 * Mirror taskPages: the latest version of each Task's page, which is that of every Task a version was made for. A plan
 * page only while there is no acceptance page.
 */
export function taskPages(artifacts: readonly CoordinatorArtifact[]): Map<number, string> {
  const planned = ({ page }: CoordinatorArtifact) => Number(page?.kind === 'plan');
  const byEntry = [...artifacts].sort((a, b) => planned(b) - planned(a) || a.entry - b.entry);
  const tasksOf = (n: number) =>
    new Set(byEntry.flatMap((each) => (each.n === n && each.about?.task ? [Number(each.about.task.slice(1))] : [])));
  return new Map(
    byEntry
      .filter((each) => each.page)
      .flatMap((each) => [...tasksOf(each.n)].map((task) => [task, artifactId(each)] as const)),
  );
}

/**
 * Mirror followsOf and followedBy (packages/coordinator/src/components/artifacts.ts): which plan page an acceptance page
 * says it was made by, whether the user ever gave that version or a later one LGTM, and the other way round, the latest
 * version of each result.
 */
export function linked(
  artifacts: readonly CoordinatorArtifact[],
  entries: readonly CoordinatorEntryVNext[],
  pages: Pages,
): CoordinatorArtifact[] {
  const planOf = (each: CoordinatorArtifact) => pages[artifactId(each)]?.follows ?? null;
  const approved = (plan: string) =>
    saidOf(entries, parseArtifactId(plan)!.n).some(
      ({ verdict }) => verdict?.verdict === 'lgtm' && versionOf(verdict.artifact) >= versionOf(plan),
    );
  const results = artifacts.filter((each) => planOf(each) && !newerThan(each, artifacts));
  return artifacts.map((each) => {
    const plan = planOf(each);
    return {
      ...each,
      follows: plan ? { artifact: plan, approved: approved(plan) } : null,
      followedBy:
        each.page?.kind === 'plan'
          ? results.filter((result) => parseArtifactId(planOf(result)!)!.n === each.n).map(artifactId)
          : [],
    };
  });
}

/** What an Artifact has of its page: how many items of each result, and the titles of those for the user. */
export function pageFields({
  kind,
  items,
}: CoordinatorAcceptancePage): Pick<CoordinatorArtifact, 'page' | 'kind' | 'forUser'> {
  const of = (result: CoordinatorPageResult) => items.filter((item) => item.result === result);
  return {
    kind: kind === 'plan' ? 'plan' : 'result',
    page: {
      kind,
      done: of('done').length,
      not_done: of('not_done').length,
      not_checked: of('not_checked').length,
      needs_user: of('needs_user').length,
      planned: of('planned').length,
      unsure: of('unsure').length,
      left_out: of('left_out').length,
    },
    forUser:
      of('needs_user')
        .map(({ title }) => title)
        .join(' · ') || null,
  };
}

/** The page as a Worker's turn end carries it: its words, and what kind of thing each item shows. */
export function pageRecord({ summary, items }: CoordinatorAcceptancePage) {
  const kind = (shown: object | undefined) => shown && ('image' in shown ? ('image' as const) : ('text' as const));
  return {
    summary,
    items: items.map(({ before, now, after, ...item }) => ({
      ...item,
      ...(before && { before: kind(before) }),
      ...(now && { now: kind(now) }),
      ...(after && { after: kind(after) }),
    })),
  };
}
