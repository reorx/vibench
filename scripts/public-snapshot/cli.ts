import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { commitOf, prepareSnapshot, publishSnapshot } from './publish.ts';
import { git } from './tree.ts';

const USAGE = 'prepare [--rev master] 或 publish --rev <提交> --message <message.txt> [--confirm <树前12位>]';

function main(): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      rev: { type: 'string' },
      message: { type: 'string' },
      confirm: { type: 'string' },
    },
  });
  const publish = positionals[0] === 'publish';
  if (
    positionals.length !== 1 ||
    (publish
      ? !values.rev || !values.message
      : positionals[0] !== 'prepare' || values.confirm !== undefined || values.message !== undefined)
  )
    throw new Error(USAGE);
  if (publish && !values.confirm) {
    console.log('将重新准备并只向公开 master 追加一个快照。未提供 --confirm，不推送。');
    return 0;
  }
  if (git('rev-parse', '--show-prefix')) throw new Error('请在仓库根目录运行');
  const source = commitOf(values.rev ?? 'master');
  if (publish) {
    const commit = publishSnapshot({ source, confirm: values.confirm!, dir: dirname(values.message!) });
    console.log('已发布并核对', commit);
    return 0;
  }
  const { tree, unchanged, problems, dir } = prepareSnapshot({ source });
  if (unchanged) {
    console.log(tree, '没有变化，不需要发');
    return 0;
  }
  console.log(problems.length ? '有必须处理的问题，不能发' : '可以发（需人工确认）', tree, join(dir, 'report.md'));
  for (const problem of problems) console.log(problem);
  console.log('要读的说明文字和图片：' + join(dir, 'prose.diff'));
  return problems.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof SyntaxError ? '请检查清单正则和扫描输出格式' : (error as Error).message);
  process.exitCode = 2;
}
