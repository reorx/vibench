// The public snapshot of a commit: prepared for somebody to read, and pushed once that tree is confirmed. For cli.ts and
// for the release (deploy/release/). Runs in the root of the private repository.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkOmissions } from './approved.ts';
import { askToRegister, type Filtered, filteredTree, placesFile } from './filtered.ts';
import { brokenLinks } from './links.ts';
import { report } from './report.ts';
import { checks, scan } from './scan.ts';
import { fetchPublic, git, push, rawGit, snapshot, snapshotSource, sourceOf } from './tree.ts';

const read = (path: string) => readFileSync(path, 'utf8');
export const today = () => new Date().toLocaleDateString('sv-SE');
const scratch = () => 'tmp/' + today() + '-public-snapshot';

export interface Prepared {
  source: string;
  /** The public commit it goes on, and the private one that is the snapshot of. */
  parent: string;
  previous: string;
  tree: string;
  /** The public repository has this tree already. */
  unchanged: boolean;
  /** Where the report, prose.diff, code.diff and message.txt are. */
  dir: string;
  /** Why it cannot go out. */
  problems: string[];
  /** To be opened one by one. */
  images: string[];
}

/** The first twelve characters of a tree: what its reader confirms. */
export const short = (tree: string) => tree.slice(0, 12);
export const commitOf = (rev: string) => git('rev-parse', '--verify', '--end-of-options', rev + '^{commit}');
const trailer = (source: string) => 'Snapshot-Of: ' + source;
export const messageFor = (body: string, source: string) =>
  'Vibench 快照 ' + today() + '\n\n' + body.trim() + '\n\n' + trailer(source) + '\n';

export function checkMessage(message: string, source: string): void {
  const lines = message.trim().split('\n');
  const n = lines.slice(1, -1).filter((l) => l.trim()).length;
  if (
    message.includes('待写') ||
    !/^Vibench 快照 \d{4}-\d{2}-\d{2}$/.test(lines[0]) ||
    n < 1 ||
    n > 8 ||
    lines.at(-1) !== trailer(source) ||
    message.split('Snapshot-Of:').length !== 2
  ) {
    throw new Error('请检查快照标题、正文（1–8 行，替换待写）及来源尾注');
  }
}

function inScratch<T>(action: (temp: string) => T): T {
  mkdirSync(scratch(), { recursive: true });
  const temp = mkdtempSync(resolve(scratch(), 'work-'));
  try {
    return action(temp);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const linksOf = (tree: string, paths: string[]) =>
  ['README.md', 'CHANGELOG.md']
    .filter((file) => paths.includes(file))
    .flatMap((file) =>
      brokenLinks(file, rawGit(['show', tree + ':' + file]).toString(), paths).map(
        (target) => file + ' 的链接在公开仓库里打不开：' + target,
      ),
    );

const problemOf = (check: () => void): string[] => {
  try {
    check();
    return [];
  } catch (error) {
    return [(error as Error).message];
  }
};

/** What stands in the way of a tree, and the report about it in `dir`. */
function inspect(
  temp: string,
  filtered: Filtered,
  facts: { source: string; parent: string; message: string; dir: string },
) {
  const { rules, excluded, tree, files, unregistered, withheld } = filtered;
  const { source, parent, message, dir } = facts;
  const exact = checks();
  const previous = sourceOf(parent);
  const changed = new Set(
    git('diff', '--no-renames', '--name-only', '-z', '--diff-filter=AMT', parent, tree).split('\0').filter(Boolean),
  );
  const result = scan(files, changed, excluded, temp, exact);
  for (const [name, regex] of exact) if (regex.test(message)) result.hard.push(name + ' message.txt');
  const problems = [
    ...(unregistered.length ? [askToRegister(unregistered)] : []),
    ...problemOf(() => checkOmissions(filtered)),
    ...linksOf(
      tree,
      files.map((file) => file.path),
    ),
    ...result.hard.map((hit) => '私有内容：' + hit),
    ...result.secrets.map((hit: string) => '像是密钥：' + hit),
  ];
  mkdirSync(dir, { recursive: true });
  const hidden = report({ dir, source, previous, parent, tree, rules, withheld, problems, result, message, exact });
  return { problems: problems.map(hidden), images: result.images };
}

/**
 * Prepares the snapshot of `source` for its reader. `body` is what the commit says about it; without one it is left to
 * be written in message.txt.
 */
export function prepareSnapshot({ source, body, dir }: { source: string; body?: string; dir?: string }): Prepared {
  return inScratch((temp) => {
    const filtered = filteredTree(source, temp);
    const { tree } = filtered;
    const parent = fetchPublic();
    const place = dir ?? join(scratch(), short(tree));
    const facts = { source, parent, previous: sourceOf(parent), tree, dir: place };
    if (tree === git('rev-parse', parent + '^{tree}')) return { ...facts, unchanged: true, problems: [], images: [] };
    if (!filtered.registered)
      throw new Error(
        '这个来源没有登记名单 ' +
          placesFile +
          '，只能重放已经公开的快照。从 master 取三份名单，提交到要发布的分支上再来',
      );
    mkdirSync(place, { recursive: true });
    const file = join(place, 'message.txt');
    if (body !== undefined || !existsSync(file) || !read(file).trimEnd().endsWith(trailer(source)))
      writeFileSync(file, messageFor(body ?? '待写', source));
    const { problems, images } = inspect(temp, filtered, { source, parent, message: read(file), dir: place });
    writeFileSync(join(place, 'prepared.json'), JSON.stringify({ source, parent, tree }));
    return { ...facts, unchanged: false, problems, images };
  });
}

/** The public commit that is the snapshot of `source`, looked for from `head` on. */
export function snapshotOf(source: string, head: string): string | undefined {
  const found = git('log', '--format=%H', '--fixed-strings', '--grep=' + trailer(source), head)
    .split('\n')
    .filter(Boolean);
  if (found.length > 1 || (found[0] && snapshotSource(found[0]) !== source))
    throw new Error('公开 master 上 ' + trailer(source) + ' 不是唯一有效的一个');
  return found[0];
}

/**
 * Pushes the snapshot that `prepareSnapshot` left in `dir`, whose reader confirmed the tree. Everything is made and
 * scanned again; a public master that moved since, or another tree, is refused. Returns the public commit.
 */
export function publishSnapshot({ source, confirm, dir }: { source: string; confirm: string; dir: string }): string {
  return inScratch((temp) => {
    const filtered = filteredTree(source, temp);
    const { tree } = filtered;
    const parent = fetchPublic();
    const state = join(dir, 'prepared.json');
    if (confirm !== short(tree) || !existsSync(state) || read(state) !== JSON.stringify({ source, parent, tree }))
      throw new Error('确认哈希、来源或公开 master 已变化，请先手工核对外部改动并重新准备');
    const message = read(join(dir, 'message.txt'));
    checkMessage(message, source);
    const { problems } = inspect(temp, filtered, { source, parent, message, dir });
    if (problems.length) throw new Error('公开快照不能发\n' + problems.join('\n'));
    const commit = snapshot(tree, parent, message);
    push(commit, parent);
    const file = join(dir, 'report.md');
    appendFileSync(file, '\n已推送 ' + commit + '，等待匿名回读。\n');
    const actual = fetchPublic(true);
    const ok = actual === commit && git('rev-parse', actual + '^{tree}') === tree;
    appendFileSync(file, '匿名回读 ' + actual + (ok ? ' 提交和树一致\n' : ' 核对失败\n'));
    if (!ok) throw new Error('已推送，匿名回读不一致，请人工检查');
    return commit;
  });
}
