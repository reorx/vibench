// A second look at a public tree, apart from the filter that made it: whether all that is in it was registered or
// approved, and whether a rule hides something from a place that is public otherwise.
import { type Filtered, ruleFile } from './filtered.ts';
import { isConfidential, reviewedPlaces, within } from './rules.ts';

/** Private files in a place that is public otherwise. A change here needs the maintainer's agreement. */
export const approved = [ruleFile];

export function checkOmissions(tree: Pick<Filtered, 'excluded' | 'files' | 'places' | 'reviewed'>): void {
  const { excluded, files, places } = tree;
  const reviewed = new Map(tree.reviewed.map(({ path, blob }) => [path, blob]));
  const allowed = ({ path, sha }: { path: string; sha: string }) =>
    !isConfidential(path) &&
    !approved.includes(path) &&
    (within(reviewedPlaces, path) ? reviewed.get(path) === sha : within(places, path));
  const extra = excluded.filter((path) => within(places, path) && !approved.includes(path));
  const wrong = files.filter((file) => !allowed(file)).map((file) => file.path);
  if (!extra.length && !wrong.length) return;
  const parts = [
    ...(extra.length ? ['登记公开的目录里多排除了：' + extra.join('、')] : []),
    ...(wrong.length ? ['没有登记或没有批准却公开了：' + wrong.join('、')] : []),
  ];
  throw Error('公开范围与登记名单不符。' + parts.join('。'));
}
