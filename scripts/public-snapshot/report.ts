import { git, rawGit } from './tree.ts';
import { redaction } from './redaction.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { checks, scan } from './scan.ts';
import type { match } from './rules.ts';

function totals(label: string, numstat: string) {
  const rows = numstat.split('\n').filter(Boolean);
  let added = 0;
  let deleted = 0;
  for (const row of rows) {
    const [plus, minus] = row.split('\t');
    if (plus === '-') continue; // Binary files count towards files only.
    added += Number(plus);
    deleted += Number(minus);
  }
  return `- ${label}共 ${rows.length} 个文件，新增 ${added} 行，删除 ${deleted} 行`;
}

/** What somebody has to read before it is public: words, not code. */
export const prose = ['*.md', '*.txt', '*.html', '*.toml'];

interface Report {
  dir: string;
  source: string;
  previous: string;
  parent: string;
  tree: string;
  rules: ReturnType<typeof match>;
  /** Plans, notes and the like that were not approved. */
  withheld: string[];
  problems: string[];
  result: ReturnType<typeof scan>;
  message: string;
  exact: ReturnType<typeof checks>;
}

/** Writes the report and the two diffs. Returns what hides a private value in a line about it. */
export function report(facts: Report) {
  const { dir, source, previous, parent, tree, rules, withheld, problems, result, message, exact } = facts;
  const { hard, review, images, secrets } = result;
  const origin = git('branch', '-r', '--contains', source, '--list', 'origin/master').trim();
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', parent, tree];
  const numstat = git(...diff, '--numstat');
  const snapshots = ['apps/server', 'packages/sessions'].map((dir) => dir + '/drizzle/*/snapshot.json');
  const included = snapshots.map((path) => ':(glob)' + path);
  const excluded = snapshots.map((path) => ':(exclude,glob)' + path);
  // Of a file that is gone nobody has to read the old text.
  const words = rawGit([...diff, '--irreversible-delete', '--', ...prose]);
  const pictures =
    '新增或修改的图片 ' + images.length + ' 张，逐张打开看：\n' + images.map((path) => path + '\n').join('');
  writeFileSync(join(dir, 'prose.diff'), Buffer.concat([Buffer.from(pictures + '\n'), words]));
  writeFileSync(
    join(dir, 'code.diff'),
    rawGit([...diff, '--binary', '--', '.', ...prose.map((path) => ':(exclude)' + path)]),
  );
  const summary = [
    problems.length ? '有必须处理的问题，不能发' : '可以发（需人工确认）',
    tree,
    join(dir, 'report.md'),
  ].join(' ');
  const sections = [
    '# ' + summary,
    '模式匹配可能漏掉间接提及的私事和未登记的项目名，请通读 prose.diff，逐张打开里面列的图片。code.diff 只在下面有命中时看。',
    '## 来源',
    source + '（本地 origin/master ' + (origin ? '已包含' : '未包含或未知') + '）',
    '上次快照 ' + parent + ' 来自 ' + previous,
    git('log', '--oneline', previous + '..' + source),
    ...(source === redaction.source ? ['## 定点脱敏', ...redaction.files.map((f) => f.path + ' — ' + f.note)] : []),
    '## 排除',
    ...rules.map((r) => r.pattern + ' — ' + r.reason + '\n' + r.paths.join('\n')),
    '另有 ' + withheld.length + ' 个没批准的方案、笔记、审阅记录和参考资料，用 pnpm release review-plans 看',
    '## 变化（新增 / 修改 / 删除及增删行数）',
    [
      totals('原始统计（按路径）', numstat),
      totals('其中 Drizzle 结构快照', git(...diff, '--numstat', '--', ...included)),
      totals('其中说明文字（prose.diff）', git(...diff, '--numstat', '--', ...prose)),
      totals('扣除结构快照（按路径）', git(...diff, '--numstat', '--', ...excluded)),
      totals('扣除结构快照并识别搬迁', git(...diff, '-M', '--numstat', '--', ...excluded)),
      totals('另计全部文件，识别搬迁和副本', git(...diff, '-C', '--find-copies-harder', '--numstat')),
    ].join('\n'),
    git(...diff, '--name-status'),
    numstat,
    '## 必须为 0',
    '排除遗漏 0，父提交或历史异常 0，私有精确值 ' + hard.length + '，gitleaks ' + secrets.length,
    ...problems,
    '## 人工复核（通用模式及排除文件引用）',
    ...review,
    '## 图片',
    ...images,
    '## 提交说明',
    message,
  ];
  const hidden = (text: string) => exact.reduce((text, [, regex]) => text.replace(regex, '[已隐藏]'), text);
  writeFileSync(join(dir, 'report.md'), hidden(sections.join('\n\n') + '\n'));
  return hidden;
}
