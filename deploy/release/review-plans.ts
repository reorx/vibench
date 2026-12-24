// pnpm release review-plans [--since DATE] [--approve PATH…] (kb/docs/public-snapshot.md): the plans, notes, reviews and
// references that nobody approved for the public repository, or that changed since. What is approved is written to
// reviewed.txt as the version at that moment; the next public snapshot takes it from there.
import { readFileSync, writeFileSync } from 'node:fs';
import { placesFile, reviewedFile, ruleFile } from '../../scripts/public-snapshot/filtered.ts';
import {
  isConfidential,
  match,
  parsePlaces,
  parseReviewed,
  parseRules,
  reviewedPlaces,
  select,
  within,
} from '../../scripts/public-snapshot/rules.ts';
import { entries } from '../../scripts/public-snapshot/scan.ts';
import { git, rawGit } from '../../scripts/public-snapshot/tree.ts';

export interface Plan {
  /** A folder in one of the four places, with a final slash, or a single file. */
  path: string;
  title: string;
  /** Files nobody approved, and files that are not the approved version any more. */
  added: string[];
  changed: string[];
  /** The day of the last commit on it. */
  date: string;
}

const show = (commit: string, path: string) => rawGit(['show', commit + ':' + path]).toString();
/** What belongs together: a plan with its mockups and pictures. */
const planOf = (path: string) => {
  const [kb, area, name, ...rest] = path.split('/');
  return [kb, area, name].join('/') + (rest.length ? '/' : '');
};

function titleOf(commit: string, files: string[]): string {
  const page = files.find((path) => /\/index\.md$/.test(path)) ?? files.find((path) => /\.(md|html)$/.test(path));
  if (!page) return '';
  const text = show(commit, page).replace(/^---\n.*?\n---\n/s, '');
  return (/^# (.+)$/m.exec(text) ?? /<title>([^<]+)</.exec(text))?.[1].trim() ?? '';
}

/** What of `commit` could be approved, by the day of its last change, the newest first. */
export function pendingPlans(commit: string, since = ''): Plan[] {
  const files = entries(commit);
  const paths = files.map((file) => file.path);
  const lists = {
    rules: parseRules(show(commit, ruleFile)),
    places: parsePlaces(show(commit, placesFile)),
    reviewed: parseReviewed(show(commit, reviewedFile)),
  };
  const { withheld, reviewed } = select(paths, lists);
  const now = new Map(files.map((file) => [file.path, file.sha]));
  const changed = reviewed.filter((file) => now.get(file.path) !== file.blob).map((file) => file.path);
  const groups = Map.groupBy([...withheld, ...changed], planOf);
  return [...groups]
    .map(([path, touched]) => ({
      path,
      title: titleOf(commit, paths.filter((each) => planOf(each) === path)),
      added: touched.filter((each) => withheld.includes(each)),
      changed: touched.filter((each) => changed.includes(each)),
      date: git('log', '-1', '--format=%cs', commit, '--', ...touched.map((each) => ':(literal)' + each)),
    }))
    .filter((plan) => plan.date >= since)
    .sort((a, b) => (a.date === b.date ? (a.path < b.path ? -1 : 1) : a.date < b.date ? 1 : -1));
}

/** The day of the last batch: when the list of approved files changed last. */
export const lastBatch = (commit: string) => git('log', '-1', '--format=%cs', commit, '--', reviewedFile);

/**
 * The text of reviewed.txt with `wanted`, files or folders, as they are in `commit`. What was approved in them and is
 * gone leaves the list.
 */
export function approve(text: string, commit: string, wanted: string[]): { text: string; files: string[] } {
  const files = entries(commit);
  const reviewed = parseReviewed(text);
  const rules = match(
    parseRules(show(commit, ruleFile)),
    files.map((file) => file.path),
  );
  const excluded = new Set(rules.flatMap((rule) => rule.paths));
  const added: string[] = [];
  for (const path of wanted) {
    const inside = (each: string) => each === path || each.startsWith(path.replace(/\/?$/, '/'));
    const found = files.filter((file) => inside(file.path));
    if (!found.length) throw Error(`提交 ${commit.slice(0, 9)} 里没有 ${path}，先提交再批准`);
    const outside = found.filter((file) => !within(reviewedPlaces, file.path) || isConfidential(file.path));
    if (outside.length || reviewedPlaces.includes(path.replace(/\/?$/, '/')))
      throw Error(`${path} 不能这样批准：只批准 ${reviewedPlaces.join('、')} 里的一份方案或一个文件`);
    const barred = found.filter((file) => excluded.has(file.path));
    if (barred.length)
      throw Error('排除规则写着不公开：' + barred.map((file) => file.path).join('、') + `。要公开先改 ${ruleFile}`);
    for (const each of [...reviewed.keys()]) if (inside(each)) reviewed.delete(each);
    for (const file of found) reviewed.set(file.path, file.sha);
    added.push(...found.map((file) => file.path));
  }
  const comments = text.split('\n').filter((line) => line.startsWith('#'));
  const rows = [...reviewed].map(([path, blob]) => blob + ' ' + path);
  const order = (row: string) => Buffer.from(row.slice(41));
  rows.sort((a, b) => Buffer.compare(order(a), order(b)));
  return { text: [...comments, ...rows].join('\n') + '\n', files: added };
}

export function reviewPlans(options: { since?: string; approve: string[]; log: (line: string) => void }): void {
  const { since, log } = options;
  if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw Error('--since 写成 2026-12-24 这样的日期');
  const commit = git('rev-parse', 'HEAD');
  if (options.approve.length) {
    const { text, files } = approve(readFileSync(reviewedFile, 'utf8'), commit, options.approve);
    writeFileSync(reviewedFile, text);
    log(`批准了 ${files.length} 个文件在 ${commit.slice(0, 9)} 里的版本，随下一次发布公开：`);
    for (const path of files) log('- ' + path);
    log(`把 ${reviewedFile} 提交到主分支。之后再改这些文件，公开的仍是现在这一版`);
    return;
  }
  const plans = pendingPlans(commit, since);
  log(`上次改批准名单是 ${lastBatch(commit)}。${since ? since + ' 以来' : '现在'}没批准过或批准后改过的有 ${plans.length} 份：`);
  for (const { path, title, added, changed, date } of plans) {
    const parts = [
      ...(added.length ? [`没批准过 ${added.length} 个文件`] : []),
      ...(changed.length ? [`批准后改过 ${changed.length} 个文件`] : []),
    ];
    log(`- ${path}${title ? '「' + title + '」' : ''}：${parts.join('，')}，最后改动 ${date}`);
  }
  if (plans.length)
    log(
      '批准：pnpm release review-plans --approve <路径…>。看批准后改了什么：git diff <reviewed.txt 里的对象号> HEAD:<路径>。' +
        `以后都不公开的写进 ${ruleFile}`,
    );
}
