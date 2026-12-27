import { expect, it } from 'vitest';
import { itemsOf } from '@/storybook/coordinator/build.ts';
import { workerStep } from '@/lib/coordinator-work.ts';
import { commandText, stepWords, stepTime, stepGroups, stepSummary } from '@/lib/worker-steps.ts';

const make = itemsOf('as_example');
const at = '2026-12-15T00:00:00Z';

it('keeps the actual command, including nested quotes, and tolerates a cut-off summary', () => {
  expect(commandText('/bin/zsh -lc "rg \'two words\' src"')).toBe("rg 'two words' src");
  expect(commandText("/bin/bash -lc 'git diff")).toBe('git diff');
  expect(commandText('echo "a  b"')).toBe('echo "a  b"');
  let seed = 417;
  for (let i = 0; i < 100; i++) {
    const source = Array.from({ length: i }, () => {
      seed = (seed * 48271) % 2147483647;
      return 'a\' "$\\\n中'[seed % 8];
    }).join('');
    expect(commandText("/bin/zsh -lc '" + source.replaceAll("'", "'\\''") + "'")).toBe(source);
  }
});

it('keeps long launch prefixes in details but starts rows and activity with the actual command', () => {
  const dir = '/projects/a-very-long-project-name/tmp/2026-12-15-worker-step-build/worktree';
  const original = `cd ${dir} && CI=1 LANG=en_US.UTF-8 mise exec -- pnpm test\n  mise exec -- git diff`;
  const wrapped = `/bin/zsh -lc '${original}'`;
  expect(commandText(wrapped)).toBe(original);
  for (const [name, summary] of [
    ['Bash', original],
    ['commandExecution', wrapped],
  ] as const) {
    const call = make.step(at, name, summary);
    expect(stepWords(call).object).toBe('pnpm test ; git diff');
    expect(workerStep({ text: name + ' ' + summary, since: at }, new Date(at)).detail).toBe('pnpm test ; git diff');
    expect(stepSummary([call])[0]?.objects).toEqual(['pnpm test', 'git diff']);
  }
  expect(stepWords(make.step(at, 'Bash', 'cd "my project"; MODE="a b" git status')).object).toBe('git status');
  expect(stepWords(make.step(at, 'Bash', 'cd /tmp')).object).toBe('cd /tmp');
  expect(stepWords(make.step(at, 'Bash', 'CI=1')).object).toBe('CI=1');
  let seed = 911;
  for (let i = 0; i < 40; i++) {
    seed = (seed * 48271) % 2147483647;
    const prefix = ('cd ' + dir + ' && ').repeat(1 + (seed % 2));
    const run = 'pnpm test --filter "suite ' + seed + '"';
    expect(stepWords(make.step(at, 'Bash', prefix + 'CI=1 mise exec -- ' + run)).object).toBe(run);
  }
});

it.each([
  ['D=$(pwd -P); ls "$D"', 'D=$(pwd -P); ls "$D"', 'ls'],
  ['T=$(date +%s) && pnpm test', 'T=$(date +%s) && pnpm test', 'pnpm test'],
  ['X=abc && pnpm test', 'pnpm test', 'pnpm test'],
  ['M="two words"; git commit -m "$M"', 'git commit -m "$M"', 'git commit'],
  ['D=`pwd -P`; ls "$D"', 'D=`pwd -P`; ls "$D"', 'ls'],
  ['M=pre"two words"; git status', 'M=pre"two words"; git status', 'git status'],
] as const)('never cuts through an assignment in %s', (input, shown, program) => {
  for (const name of ['Bash', 'commandExecution']) {
    const summary = name === 'Bash' ? input : `/bin/zsh -lc '${input}'`;
    const call = make.step(at, name, summary);
    expect(stepWords(call).object).toBe(shown);
    expect(workerStep({ text: name + ' ' + summary, since: at }, new Date(at)).detail).toBe(shown);
    expect(stepSummary([call])[0]?.objects).toEqual([program]);
  }
});

it('only drops complete literal assignments before another command', () => {
  let seed = 1283;
  const show = (summary: string) => stepWords({ name: 'Bash', summary }).object;
  for (let i = 0; i < 60; i++) {
    seed = (seed * 48271) % 2147483647;
    const value = `some ${seed} words`;
    const separator = [' ', '&&', ' && ', '; ', '\n'][seed % 5]!;
    expect(show(`CI=1 M="${value}"${separator}git status`)).toBe('git status');
    const complex = `M="$(echo ${value})" git status`;
    expect(show(complex)).toBe(complex);
  }
  for (const input of ['X=abc &&', 'X=abc || exit', 'D=two\\ words ls', 'M="quoted words']) {
    expect(show(input)).toBe(input);
  }
});

it('joins continued lines without introducing a command separator', () => {
  const summary = 'pnpm test &&\n  git diff |\n  head \\\n    -5\npwd';
  expect(stepWords({ name: 'Bash', summary }).object).toBe('pnpm test && git diff | head -5 ; pwd');
});

it('gives Codex and Claude the same compact names and preserves missing data', () => {
  const edit = make.step(at, 'fileChange', 'main.ts +20 −1');
  const run = make.step(at, 'commandExecution', "/bin/zsh -lc 'cd web && pnpm test | tail'");
  expect(stepWords(edit)).toMatchObject({ tool: 'Edit', object: 'main.ts', added: '20', removed: '1' });
  expect(stepWords(make.step(at, 'fileChange', 'fileChange')).object).toBe('文件名未记录');
  expect(stepWords(make.step(at, 'imageView', 'imageView')).object).toBe('文件名未记录');
  expect(stepWords(make.step(at, 'imageView', '/tmp/screen.png'))).toEqual({
    tool: 'Image',
    kind: 'read',
    object: 'screen.png',
  });
  expect(stepWords(make.step(at, 'mcp__coordinator__read', 'T12'))).toMatchObject({ tool: 'read', object: 'T12' });
  // The tool's name has an internal word in it: the page says what it does.
  for (const [name, summary] of [['mcp__coordinator__notify_router', 'done'], ['mcpToolCall', 'notify_router']] as const) {
    expect(stepWords(make.step(at, name, summary)).tool).toBe('通知 Coordinator');
    expect(workerStep({ text: name + ' ' + summary, since: at }, new Date(at)).tool).toBe('通知 Coordinator');
  }
  expect(stepSummary([make.step(at, 'Bash', 'rg target'), run, edit, make.step(at, 'Read', 'src/a.ts'), edit])).toEqual(
    [
      { tool: 'Edit', kind: 'edit', objects: ['main.ts'] },
      { tool: 'Bash', kind: 'run', objects: ['pnpm test', 'rg'] },
      { tool: 'Read', kind: 'read', objects: ['a.ts'] },
    ],
  );
});

it('only shows elapsed time over a second and stops at completion', () => {
  const run = make.step(at, 'Bash', 'pnpm test', 'running');
  expect(stepTime(run, Date.parse(at) + 1000)).toBe('');
  expect(stepTime(run, Date.parse(at) + 60000)).toBe('1 分 0 秒');
  expect(stepTime({ ...run, state: 'done', updatedAt: '2026-12-15T00:00:02Z' }, Date.parse(at) + 60000)).toBe('2 秒');
});

it('groups calls by preceding speech, folds only after four, never duplicates live calls', () => {
  const steps = Array.from({ length: 5 }, (_, i) => [
    make.text(at, String(i)),
    make.step(at, 'Read', String(i)),
  ]).flat();
  expect(stepGroups(steps.slice(0, 8), false, false).groups).toHaveLength(4);
  const folded = stepGroups(steps, false, false);
  expect(folded.groups.map((group) => group.said?.text)).toEqual(['2', '3', '4']);
  expect(folded.hidden).toEqual({ count: 2, calls: 2 });
  const live = stepGroups([...steps, make.step(at, 'Read', 'a', 'running'), make.step(at, 'Bash', 'b')], true, true);
  expect(live.current.map((step) => step.summary)).toEqual(['a', 'b']);
  expect(live.groups.flatMap((group) => group.calls)).toHaveLength(5);
});

it("shows Pi's tools as the same tools of the other agents", () => {
  const words = (name: string, summary: string) => stepWords({ name, summary });
  expect(words('read', 'apps/web/src/app.tsx')).toMatchObject({ kind: 'read', tool: 'Read', object: 'app.tsx' });
  expect(words('grep', '"pi" in src')).toMatchObject({ kind: 'read', tool: 'Grep', object: '"pi" in src' });
  expect(words('find', '*.ts in src')).toMatchObject({ kind: 'read', tool: 'Find', object: '*.ts in src' });
  expect(words('ls', 'src/lib')).toMatchObject({ kind: 'read', tool: 'LS', object: 'src/lib' });
  expect(words('write', 'src/new.ts')).toEqual({ kind: 'edit', tool: 'Write', object: 'new.ts' });
  expect(words('edit', 'app.tsx')).toEqual({ kind: 'edit', tool: 'Edit', object: 'app.tsx' });
  expect(words('edit', 'app.tsx +12 −3')).toEqual({
    kind: 'edit',
    tool: 'Edit',
    object: 'app.tsx',
    added: '12',
    removed: '3',
  });
  expect(words('bash', 'cd /tmp && CI=1 pnpm test')).toMatchObject({ kind: 'run', tool: 'Bash', object: 'pnpm test' });
  const calls = [make.step(at, 'bash', 'pnpm test'), make.step(at, 'edit', 'a.ts +1 −0'), make.step(at, 'read', 'b.ts')];
  expect(stepSummary(calls).map(({ tool, objects }) => [tool, ...objects])).toEqual([
    ['Edit', 'a.ts'],
    ['Bash', 'pnpm test'],
    ['Read', 'b.ts'],
  ]);
  const doing = (text: string) => workerStep({ text, since: at }, new Date(at));
  expect(doing('bash cd /tmp && pnpm test')).toMatchObject({ tool: 'Bash', detail: 'pnpm test' });
  expect(doing('read src/lib/a.ts')).toMatchObject({ tool: 'Read', detail: 'src/lib/a.ts' });
  expect(doing('edit a.ts +1 −0')).toMatchObject({ tool: 'Edit', detail: 'a.ts +1 −0' });
  // Only Pi's own: a tool of an MCP server with such a name is that server's.
  expect(words('mcp__notes__find', 'x')).toMatchObject({ kind: 'tool', tool: 'find' });
});
