export type Rule = { pattern: string; reason: string; line: number };

export function parseRules(text: string) {
  const rules: Rule[] = [];
  let comments: string[] = [];
  for (const [i, raw] of text.split('\n').entries()) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (pattern.startsWith('#')) {
      comments.push(pattern.slice(1).trim());
      continue;
    }
    const reason = comments.join(' ').trim();
    if (!reason || /^[!/]/.test(pattern) || pattern.includes('..')) {
      throw new Error('排除规则第 ' + (i + 1) + ' 行缺少原因或路径无效');
    }
    rules.push({ pattern, reason, line: i + 1 });
    comments = [];
  }
  return rules;
}

// 只解释 * 和 **，点文件和 Git 路径中的 []、? 等按字面处理。
function glob(pattern: string) {
  const parts = pattern.split('/');
  if (parts.at(-1) === '') parts[parts.length - 1] = '**';
  const regex = parts
    .map((part, i) => {
      const last = i === parts.length - 1;
      if (part === '**') return last ? '.*' : '(?:[^/]+/)*';
      return (
        part
          .split('*')
          .map((s) => RegExp.escape(s))
          .join('[^/]*') + (last ? '' : '/')
      );
    })
    .join('');
  return new RegExp('^' + regex + '$', 's');
}

export function match(rules: Rule[], paths: string[]) {
  return rules.map((rule) => {
    const regex = glob(rule.pattern);
    const hits = paths.filter((path) => regex.test(path));
    if (!hits.length) throw new Error('排除规则第 ' + rule.line + ' 行没有匹配文件：' + rule.pattern);
    return { ...rule, paths: hits };
  });
}

/** One line of `file` for each entry; the line's number is for messages. */
function lines(text: string) {
  return text
    .split('\n')
    .map((raw, i) => ({ text: raw.trim(), line: i + 1 }))
    .filter(({ text }) => text && !text.startsWith('#'));
}

const outside = (path: string) => /^\/|^[!~]|(^|\/)\.\.?(\/|$)|\/\/|[*\\]/.test(path);

/** Folders with public and private things next to each other: what is in them is registered one by one. */
const mixed = ['kb/', 'scripts/'];

/**
 * include.txt: `<path> <reason>` for each place that is public. A path with a final slash is a folder with all that is
 * in it, any other one a file.
 */
export function parsePlaces(text: string): string[] {
  return lines(text).map(({ text, line }) => {
    const [, path, reason] = /^(\S+)\s+(\S.*)$/.exec(text) ?? [];
    if (!path || !reason || outside(path)) throw new Error('登记名单第 ' + line + ' 行缺少原因或路径无效');
    if (mixed.includes(path) || (path.startsWith('kb/') && !path.startsWith('kb/docs/')))
      throw new Error(
        '登记名单第 ' +
          line +
          ' 行不能登记 ' +
          path +
          '：scripts/ 登记到子目录，kb/ 只登记 kb/docs/，方案和笔记逐份批准',
      );
    return path;
  });
}

export const within = (places: string[], path: string) =>
  places.some((place) => (place.endsWith('/') ? path.startsWith(place) : path === place));

/** Where plans, notes, reviews and references are: a file here is public only as the version that was approved. */
export const reviewedPlaces = ['kb/plans/', 'kb/notes/', 'kb/reviews/', 'kb/refs/'];

/** reviewed.txt: `<blob> <path>` for each approved file, with the version of it that was approved. Path → blob. */
export function parseReviewed(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const { text: row, line } of lines(text)) {
    const [, blob, path] = /^([a-f0-9]{40}) (\S.*)$/.exec(row) ?? [];
    if (!blob || !path || outside(path) || path.endsWith('/') || !within(reviewedPlaces, path))
      throw new Error(
        '批准名单第 ' + line + ' 行要写成「<对象号> <文件>」，文件在 ' + reviewedPlaces.join('、') + ' 里',
      );
    if (found.has(path)) throw new Error('批准名单第 ' + line + ' 行重复：' + path);
    found.set(path, blob);
  }
  return found;
}

export const confidential = 'kb/confidential/';
export const isConfidential = (path: string) => path === 'kb/confidential' || path.startsWith(confidential);

export interface Selection {
  /** Public as they are in the source. */
  published: string[];
  /** Public as they were approved. */
  reviewed: { path: string; blob: string }[];
  /** Left out by a rule. */
  excluded: string[];
  /** Plans, notes and the like that were not approved. */
  withheld: string[];
  /** In neither list. Somebody has to say what they are before anything goes out. */
  unregistered: string[];
}

/** What becomes of each of the source's `paths`. Every path is in exactly one of the five. */
export function select(
  paths: string[],
  { rules, places, reviewed }: { rules: Rule[]; places: string[]; reviewed: Map<string, string> },
): Selection {
  const out = new Set(match(rules, paths).flatMap((rule) => rule.paths));
  const barred = [...reviewed.keys()].filter((path) => out.has(path) || isConfidential(path));
  if (barred.length) throw new Error('批准名单里有排除规则不许公开的文件：' + barred.join('、'));
  const found: Selection = { published: [], reviewed: [], excluded: [], withheld: [], unregistered: [] };
  for (const path of paths) {
    const blob = reviewed.get(path);
    if (out.has(path) || isConfidential(path)) found.excluded.push(path);
    else if (blob) found.reviewed.push({ path, blob });
    else if (within(reviewedPlaces, path)) found.withheld.push(path);
    else if (within(places, path)) found.published.push(path);
    else found.unregistered.push(path);
  }
  return found;
}
