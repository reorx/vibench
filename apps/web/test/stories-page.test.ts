import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, it, vi } from 'vitest';
import { runStories } from './run-stories.ts';

// Which test files `pnpm test:stories` runs, and which of them share browser pages, asked of Vitest itself.
// Files of one Vitest project take turns on its pages, and a page keeps the real mouse where the last file left it:
// lying where a story opens a panel, it keeps that panel open (kb/notes/2026-12-22-quota-panel-flaky.md).

const ROOT = join(import.meta.dirname, '..');
const STORIES_FILE = 'test/stories.test.tsx';

const SHARDS = [1, 2, 3].map((n) => `test/stories-${n}.test.tsx`);

/** The files by the project that runs them; `stories` is the STORIES of the command. */
function filesByProject(stories: string, shards?: string, workers?: string): string[][] {
  const listed = execFileSync(
    join(ROOT, 'node_modules/.bin/vitest'),
    ['list', '--project', 'stories', '--filesOnly', '--json'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, STORIES: stories, VIBENCH_STORY_SHARDS: shards, VITEST_MAX_WORKERS: workers },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const specs = JSON.parse(listed) as { file: string; projectName: string }[];
  const byProject = Map.groupBy(specs, ({ projectName }) => projectName);
  return [...byProject.values()].map((group) => group.map(({ file }) => relative(ROOT, file)).sort());
}

// Asked while this file loads, where no test's time limit runs: each starts a Vitest.
const all = filesByProject('');
const picked = filesByProject('CoordinatorQuota', '3');
const sharded = filesByProject('', '3');
const quiet = filesByProject('', '3', '1');
const ordinary = globSync('test/**/*.test.tsx', { cwd: ROOT })
  .filter((file) => file !== STORIES_FILE && !SHARDS.includes(file))
  .sort();

it('故事不和别的浏览器测试共用页面，每个测试文件都正好跑一次', () => {
  expect(all.find((files) => files.includes(STORIES_FILE))).toEqual([STORIES_FILE]);
  expect(all.flat().sort()).toEqual([...ordinary, STORIES_FILE].sort());
  expect(quiet).toEqual(all);
});

it('三页各自只跑一个入口，其余浏览器文件照常在原实例各跑一次', () => {
  expect(sharded).toHaveLength(4);
  expect(sharded).toContainEqual(ordinary);
  for (const file of SHARDS) expect(sharded).toContainEqual([file]);
});

it('写了 STORIES：只跑故事，跳过其他浏览器测试', () => {
  expect(picked).toEqual([[STORIES_FILE]]);
});

vi.mock('./run-stories.ts', () => ({ runStories: vi.fn() }));

it('单页注册全部故事，三个独立入口各注册自己的组', async () => {
  await import('./stories.test.tsx');
  await import('./stories-1.test.tsx');
  await import('./stories-2.test.tsx');
  await import('./stories-3.test.tsx');
  expect(vi.mocked(runStories).mock.calls).toEqual([[], [1], [2], [3]]);
});
