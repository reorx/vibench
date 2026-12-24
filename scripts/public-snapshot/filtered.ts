import { existsSync, readFileSync } from 'node:fs';
import { confidential, isConfidential, match, parsePlaces, parseReviewed, parseRules, select } from './rules.ts';
import { entries } from './scan.ts';
import { buildTree, missingBlobs, rawGit } from './tree.ts';

export const ruleFile = 'scripts/public-snapshot/exclude.txt';
export const placesFile = 'scripts/public-snapshot/include.txt';
export const reviewedFile = 'scripts/public-snapshot/reviewed.txt';

/**
 * The public tree of a source commit, by the three lists in that commit: what may be public, the plans and notes that
 * were approved, and the exceptions. Both the publisher and release verification must replay the source revision's
 * lists.
 */
export function filteredTree(source: string, temp: string) {
  const sources = entries(source);
  const paths = sources.map((f) => f.path);
  const list = (file: string) => {
    const content = paths.includes(file) ? rawGit(['show', source + ':' + file]).toString() : '';
    if ((existsSync(file) ? readFileSync(file, 'utf8') : '') !== content)
      console.warn('工作区的 ' + file + ' 和这次用的不一样，以提交为准');
    return content;
  };
  const parsed = parseRules(list(ruleFile));
  if (paths.some(isConfidential) && !parsed.some((rule) => rule.pattern === confidential))
    throw new Error('缺少整目录排除规则 ' + confidential + '，禁止发布');
  const rules = match(parsed, paths);
  if (paths.includes(ruleFile) && rules[0]?.pattern !== ruleFile) throw new Error('首条规则必须排除规则文件自身');
  // A commit from before the lists: only what is public already can be replayed from it (publish.ts).
  const registered = paths.includes(placesFile);
  const places = registered ? parsePlaces(list(placesFile)) : [];
  const selection = registered
    ? select(paths, { rules: parsed, places, reviewed: parseReviewed(list(reviewedFile)) })
    : undefined;
  const { reviewed = [], unregistered = [], withheld = [] } = selection ?? {};
  const excluded = selection?.excluded ?? [...new Set(rules.flatMap((r) => r.paths))];
  const lost = missingBlobs(reviewed.map((file) => file.blob));
  if (lost.length)
    throw new Error(
      '批准的版本在仓库里找不到了，重新批准这几份：' +
        reviewed
          .filter((file) => lost.includes(file.blob))
          .map((file) => file.path)
          .join('、'),
    );
  const modes = new Map(sources.map((file) => [file.path, file.mode]));
  const left = [...excluded, ...withheld, ...unregistered];
  const tree = buildTree(
    source,
    left,
    process.cwd(),
    temp,
    reviewed.map((file) => ({ ...file, mode: modes.get(file.path)! })),
  );
  const files = entries(tree);
  if (files.some(({ path }) => isConfidential(path))) throw new Error('公开树包含 ' + confidential + '，禁止发布');
  const remaining = new Set(files.map((f) => f.path));
  if (left.some((path) => remaining.has(path))) throw new Error('排除不完整，禁止发布');
  return { tree, rules, excluded, files, registered, places, reviewed, withheld, unregistered };
}

export type Filtered = ReturnType<typeof filteredTree>;

export const askToRegister = (paths: string[]) =>
  '有 ' +
  paths.length +
  ' 个文件不在登记名单里，不知道能不能公开：\n' +
  paths.map((path) => '- ' + path).join('\n') +
  '\n能公开的在 ' +
  placesFile +
  ' 登记，不能公开的在 ' +
  ruleFile +
  ' 写明原因，提交后重来';
