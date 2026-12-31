import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import type { CoordinatorArtifact, CoordinatorReview } from '../src/lib/api/types.ts';
import {
  allCleared,
  artifactFiles,
  artifactFormat,
  artifactGroups,
  artifactId,
  artifactKind,
  artifactType,
  filterChoices,
  filterFiles,
  listedKind,
  namedArtifact,
  newerThan,
  nothingWords,
  parseArtifactId,
  questionFiles,
  storedArtifact,
  storedId,
  versionsOf,
} from '../src/lib/coordinator-artifacts.ts';
import { reviewOf, reviewRank } from '../src/lib/coordinator-reviews.ts';
import { artifact, question } from '../src/storybook/coordinator/build.ts';

// The Artifacts section of the left column and the groups the viewer steps through
// (kb/plans/2026-12-16-artifact-versions-and-storage/artifact-versions.md): which submissions are one
// file, in which order, under which heading, how many are left out, and which version an ID means.

const NOW = new Date(2026, 11, 8, 15, 0);
const at = (daysAgo: number, minute = 0) => new Date(2026, 11, 8 - daysAgo, 14, minute).toISOString();
const ids = (list: readonly CoordinatorArtifact[]) => list.map(artifactId);
const COUNTS = { done: 0, not_done: 0, not_checked: 0, needs_user: 0, planned: 1, unsure: 0, left_out: 0 };
const PAGES = { plan: { kind: 'plan', ...COUNTS }, result: { kind: 'acceptance', ...COUNTS } } as const;
const review = (n: number, state: CoordinatorReview['state']): CoordinatorReview => ({
  n,
  state,
  version: 1,
  request: { entry: 100, at: at(0), note: null },
  entry: 100,
  at: at(0),
  comments: 0,
  reason: null,
  deputy: null,
  started: null,
});
const latest = (row: { versions: CoordinatorArtifact[] }) => artifactId(row.versions[0]!);

it('按最新版本的 Worker 分组，同一路径只出现一次', () => {
  const files = artifactFiles([
    artifact(1, '旧', { path: '/a', worker: 'old', entry: 1 }),
    artifact(1, '新', { path: '/a', worker: 'guide', version: 2, entry: 2 }),
    artifact(2, '其他', { path: '/b', worker: 'other', entry: 3 }),
  ]);
  const { groups } = artifactGroups(files, { by: 'worker', now: NOW, limit: 1 });
  expect(groups.map((group) => group.label).sort()).toEqual(['guide', 'other']);
});

describe('Artifact 是哪一类', () => {
  it('HTML 是网页，Markdown 是文档，diff 自成一类，日志和 JSON 是文本，PDF 和 zip 是其他', () => {
    expect(artifactKind('text/html; charset=utf-8')).toBe('page');
    expect(artifactKind('text/markdown')).toBe('doc');
    expect(artifactKind('image/png')).toBe('image');
    expect(artifactKind('image/svg+xml')).toBe('image');
    expect(artifactKind('text/x-diff')).toBe('diff');
    expect(artifactKind('text/plain')).toBe('text');
    expect(artifactKind('application/json')).toBe('text');
    expect(artifactKind('application/pdf')).toBe('other');
    expect(artifactKind('application/zip')).toBe('other');
  });

  it('有类型的按类型，没有的按格式', () => {
    expect(listedKind({ mime: 'application/json', kind: 'result' })).toBe('result');
    expect(listedKind({ mime: 'text/html', kind: 'plan' })).toBe('plan');
    expect(listedKind({ mime: 'text/html', kind: null })).toBe('page');
  });

  it('类型只看写没写方案或结果；格式里方案页、结果页是同一种，别的看 MIME', () => {
    expect([artifactType({ kind: 'plan' }), artifactType({ kind: 'result' }), artifactType({ kind: null })]).toEqual([
      'plan',
      'result',
      'none',
    ]);
    expect(artifactFormat({ mime: 'application/json', page: PAGES.plan })).toBe('items');
    expect(artifactFormat({ mime: 'application/json', page: PAGES.result })).toBe('items');
    expect(artifactFormat({ mime: 'application/json', page: null })).toBe('text');
    expect(artifactFormat({ mime: 'text/html', page: null })).toBe('page');
  });
});

describe('编号', () => {
  it('写出和读回一致；不是编号的读不出', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 9999 }), fc.integer({ min: 1, max: 999 }), (n, version) => {
        expect(parseArtifactId(artifactId({ n, version }))).toEqual({ n, version });
        expect(parseArtifactId(`A${n}`)).toEqual({ n, version: null });
      }),
    );
    for (const other of ['A0', 'A1-0', 'A1-', 'A01', 'A1-01', 'A1-2-3', 'Q2', 'A4 纸', 'a1', 'A1-x', ' A1'])
      expect(parseArtifactId(other), other).toBeNull();
  });

  // A60 was one file's number before versions; its next submission is A60-2.
  const list = [
    artifact(58, '旧稿', { path: '/d/plan.md', entry: 3 }),
    artifact(60, '新稿', { path: '/d/plan.md', entry: 5 }),
    artifact(60, '再新稿', { path: '/d/plan.md', version: 2, entry: 9 }),
  ];

  it('文字里的裸编号是那个编号的最新版，带版本的是那一版，没有的读不出', () => {
    expect(namedArtifact('A60', list)?.title).toBe('再新稿');
    expect(namedArtifact('A60-1', list)?.title).toBe('新稿');
    // The same file has newer ones under another number: A58 still opens what it was.
    expect(namedArtifact('A58', list)?.title).toBe('旧稿');
    expect(namedArtifact('A60-3', list)).toBeUndefined();
    expect(namedArtifact('A7', list)).toBeUndefined();
    expect(namedArtifact('T60', list)).toBeUndefined();
  });

  it('程序存的裸编号是第 1 版，写出来带版本，别的编号原样', () => {
    expect(storedArtifact('A60', list)?.title).toBe('新稿');
    expect(storedArtifact('A60-2', list)?.title).toBe('再新稿');
    expect(storedArtifact('A7', list)).toBeUndefined();
    expect(['A58', 'A60-2', 'T3', 'E:12', 'search-web'].map(storedId)).toEqual([
      'A58-1',
      'A60-2',
      'T3',
      'E:12',
      'search-web',
    ]);
  });
});

describe('一个文件的各版', () => {
  it('同一路径是一个文件：换 Worker、以前分开编号的都在一起；各版和各文件都按交的先后，不按编号', () => {
    const list = [
      artifact(1, '首页 A', { path: '/d/a.html', entry: 1 }),
      artifact(2, '首页 B', { path: '/d/b.html', entry: 2 }),
      artifact(3, '首页 A 改', { path: '/d/a.html', entry: 3 }),
      artifact(4, '说明', { path: '/d/c.md', entry: 4 }),
      artifact(3, '首页 A 再改', { path: '/d/a.html', version: 2, worker: 'search-api', entry: 7 }),
      artifact(2, '首页 B 改', { path: '/d/b.html', version: 2, entry: 6 }),
    ];
    expect(artifactFiles(list).map(({ versions }) => ids(versions))).toEqual([
      ['A3-2', 'A3-1', 'A1-1'],
      ['A2-2', 'A2-1'],
      ['A4-1'],
    ]);
    expect(ids(versionsOf(list[0]!, list))).toEqual(['A3-2', 'A3-1', 'A1-1']);
    expect(newerThan(list[0]!, list)).toBe(list[4]);
    expect(newerThan(list[4]!, list)).toBeNull();
    expect(newerThan(list[3]!, list)).toBeNull();
  });

  it('内容全部清掉才算都已清理', () => {
    const cleared = artifact(1, '旧', { clearedAt: at(0) });
    expect(allCleared([cleared])).toBe(true);
    expect(allCleared([cleared, artifact(1, '新', { version: 2 })])).toBe(false);
    expect(allCleared([])).toBe(false);
  });
});

describe('左栏的分组', () => {
  const list = [
    artifact(1, 'plan', { path: '/d/plan.md', name: 'plan.md', mime: 'text/markdown', createdAt: at(1) }),
    artifact(2, '首页 A', { path: '/d/a.html', createdAt: at(1, 5) }),
    artifact(3, '截图', { path: '/d/shot.png', name: 'shot.png', mime: 'image/png', createdAt: at(0) }),
    artifact(2, '首页 A 改', { path: '/d/a.html', version: 2, entry: 4, createdAt: at(0, 5) }),
    artifact(5, '包', { path: '/d/out.zip', name: 'out.zip', mime: 'application/zip', createdAt: at(0, 9) }),
  ];

  it('按时间：新的在上，跨了天就按天分段', () => {
    const { groups, rest } = artifactGroups(artifactFiles(list), { by: 'time', now: NOW, limit: null });
    expect(groups.map((group) => [group.label, group.rows.map(latest)])).toEqual([
      ['今天', ['A5-1', 'A2-2', 'A3-1']],
      ['昨天', ['A1-1']],
    ]);
    expect(rest).toBe(0);
  });

  it('按时间：都在同一天就不写段名', () => {
    const today = list.filter((each) => each.entry >= 3);
    const { groups } = artifactGroups(artifactFiles(today), { by: 'time', now: NOW, limit: null });
    expect(groups.map((group) => group.label)).toEqual([null]);
  });

  it('按时间：只显示最新的几条，其余的数文件，不数版', () => {
    const { groups, rest } = artifactGroups(artifactFiles(list), { by: 'time', now: NOW, limit: 1 });
    expect(groups.map((group) => [group.label, group.rows.map(latest)])).toEqual([[null, ['A5-1']]]);
    // A2 in its two versions, A3 and A1.
    expect(rest).toBe(3);
  });
});

describe('按类型和格式筛', () => {
  const json = { mime: 'application/json' };
  const files = artifactFiles([
    artifact(1, '旧的原型', { path: '/d/1.html', kind: null }),
    artifact(2, '方案页', { path: '/d/2.plan.json', ...json, kind: 'plan', page: PAGES.plan }),
    artifact(3, '原型', { path: '/d/3.html', kind: 'plan' }),
    artifact(4, '结果页', { path: '/d/4.json', ...json, kind: 'result', page: PAGES.result }),
    artifact(5, '报告', { path: '/d/5.md', mime: 'text/markdown', kind: 'result' }),
    // The file was a picture without a type; its latest version is a plan.
    artifact(6, '旧稿', { path: '/d/6', mime: 'image/png', kind: null, entry: 6 }),
    artifact(6, '新稿', { path: '/d/6', version: 2, kind: 'plan', entry: 7 }),
  ]);

  it('可以只选一样，两样都选了要都符合；看最新一版；次序不变', () => {
    const left = (...[type, format]: [Parameters<typeof filterFiles>[1]['type'], Parameters<typeof filterFiles>[1]['format']]) =>
      filterFiles(files, { type, format }).map(latest);
    expect(left(null, null)).toEqual(files.map(latest));
    expect(left('plan', null)).toEqual(['A6-2', 'A3-1', 'A2-1']);
    expect(left('none', null)).toEqual(['A1-1']);
    expect(left(null, 'items')).toEqual(['A4-1', 'A2-1']);
    expect(left('plan', 'page')).toEqual(['A6-2', 'A3-1']);
    expect(left('plan', 'doc')).toEqual([]);
  });

  it('只给有的类型和格式；格式后面是当前类型下的个数，可以是 0', () => {
    expect(filterChoices(files, 'plan')).toEqual({
      types: ['plan', 'result', 'none'],
      formats: [
        { format: 'items', count: 1 },
        { format: 'page', count: 2 },
        { format: 'doc', count: 0 },
      ],
    });
    expect(filterChoices(files, null).formats.map(({ count }) => count)).toEqual([2, 3, 1]);
    expect(filterChoices([], null)).toEqual({ types: [], formats: [] });
  });

  it('一个都不剩时写明选了什么', () => {
    expect(nothingWords({ type: 'plan', format: 'doc' })).toBe('没有「类型：方案」又是「格式：文档」的文件。');
    expect(nothingWords({ type: 'none', format: null })).toBe('没有「类型：其他」的文件。');
  });
});

describe('等你审阅的、已搁置的排在前面', () => {
  // A1 waits, A3 is shelved; both are the oldest of their day.
  const list = [
    artifact(1, 'plan', { path: '/d/1.md', mime: 'text/markdown', entry: 1, createdAt: at(1) }),
    artifact(2, '说明', { path: '/d/2.md', mime: 'text/markdown', entry: 2, createdAt: at(1, 5), worker: 'search-api' }),
    artifact(3, '首页', { path: '/d/3.html', entry: 3, createdAt: at(0), worker: 'search-api' }),
    artifact(4, '列表页', { path: '/d/4.html', entry: 4, createdAt: at(0, 5) }),
    artifact(5, '用法', { path: '/d/5.md', mime: 'text/markdown', entry: 5, createdAt: at(0, 9) }),
  ];
  const rank = ({ n }: CoordinatorArtifact) => (n === 1 ? 0 : n === 3 ? 1 : 2);
  const drawn = (by: 'time' | 'worker', limit: number | null, files = list) => {
    const { groups, rest } = artifactGroups(artifactFiles(files), { by, now: NOW, limit, rank });
    return { groups: groups.map((group) => [group.label, group.rows.map(latest)]), rest };
  };

  it('按时间：单独在最上面，不写日子；其余照旧按天', () => {
    expect(drawn('time', null).groups).toEqual([
      [null, ['A1-1', 'A3-1']],
      ['今天', ['A5-1', 'A4-1']],
      ['昨天', ['A2-1']],
    ]);
    expect(drawn('time', null, list.slice(2)).groups).toEqual([[null, ['A3-1', 'A5-1', 'A4-1']]]);
  });

  it('按时间：比显示的几条还多时也全部显示', () => {
    expect(drawn('time', 1)).toEqual({ groups: [[null, ['A1-1', 'A3-1']]], rest: 3 });
    expect(drawn('time', 3)).toEqual({ groups: [[null, ['A1-1', 'A3-1', 'A5-1']]], rest: 2 });
  });

  it('按 Worker：只在各组内排前，组的先后不变', () => {
    // search-api has the one ranked first, and still comes second.
    const { groups } = artifactGroups(artifactFiles(list), {
      by: 'worker',
      now: NOW,
      limit: null,
      rank: ({ n }) => (n === 2 ? 0 : n === 1 ? 1 : 2),
    });
    expect(groups.map((group) => [group.label, group.rows.map(latest)])).toEqual([
      [list[0]!.worker, ['A1-1', 'A5-1', 'A4-1']],
      ['search-api', ['A2-1', 'A3-1']],
    ]);
  });
});

describe('任意一组 Artifact', () => {
  const some = fc
    .array(
      fc.record({
        worker: fc.constantFrom('search-web', 'search-api'),
        path: fc.constantFrom('/d/a.html', '/d/b.md', '/d/c.png', '/d/d.diff', '/d/e.zip'),
        mime: fc.constantFrom(
          'text/html',
          'text/markdown',
          'image/png',
          'text/x-diff',
          'application/zip',
          'text/plain',
        ),
        daysAgo: fc.integer({ min: 0, max: 3 }),
        kind: fc.constantFrom(null, 'plan' as const, 'result' as const),
        page: fc.constantFrom(null, PAGES.plan, PAGES.result),
        unopened: fc.boolean(),
      }),
      { maxLength: 24 },
    )
    .map((drawn) =>
      // Numbered as submitted: a later one is never earlier in time.
      [...drawn]
        .sort((a, b) => b.daysAgo - a.daysAgo)
        .map((each, index) =>
          artifact(index + 1, `第 ${index + 1} 个`, {
            entry: index + 1,
            worker: each.worker,
            path: each.path,
            mime: each.mime,
            kind: each.kind,
            page: each.page,
            unopened: each.unopened,
            createdAt: at(each.daysAgo, index),
          }),
        ),
    );

  it('每一版恰好在一个文件里；一个文件里路径相同、从新到旧', () => {
    fc.assert(
      fc.property(some, (list) => {
        const files = artifactFiles(list);
        expect(
          files
            .flatMap(({ versions }) => versions)
            .map(({ entry }) => entry)
            .sort((a, b) => a - b),
        ).toEqual(list.map(({ entry }) => entry));
        for (const { versions } of files) {
          expect(new Set(versions.map(({ path }) => path)).size).toBe(1);
          expect(versions.map(({ entry }) => entry)).toEqual(versions.map(({ entry }) => entry).sort((a, b) => b - a));
        }
        const firsts = files.map(({ versions }) => versions[0]!.entry);
        expect(firsts).toEqual([...firsts].sort((a, b) => b - a));
      }),
    );
  });

  it('按时间：排在前面的两种总在最上面，先后不乱，一个不少', () => {
    const ranks = fc.array(fc.constantFrom(0 as const, 1 as const, 2 as const), { minLength: 24, maxLength: 24 });
    fc.assert(
      fc.property(some, ranks, fc.integer({ min: 0, max: 8 }), (list, drawn, limit) => {
        const rank = ({ n }: CoordinatorArtifact) => drawn[n - 1]!;
        const files = artifactFiles(list);
        const { groups } = artifactGroups(files, { by: 'time', now: NOW, limit, rank });
        const shown = groups.flatMap((group) => group.rows).map((row) => rank(row.versions[0]!));
        const first = files.map((row) => rank(row.versions[0]!)).filter((place) => place < 2);
        expect(shown.slice(0, first.length)).toEqual(first.sort());
        expect(shown.slice(first.length).every((place) => place === 2)).toBe(true);
      }),
      { seed: 20261225 },
    );
  });

  it('按时间：显示的加其余的等于文件数；按 Worker：每个文件恰好在一段里，没有其余的', () => {
    fc.assert(
      fc.property(some, fc.option(fc.integer({ min: 0, max: 8 }), { nil: null }), (list, limit) => {
        const rows = artifactFiles(list);
        const byTime = artifactGroups(rows, { by: 'time', now: NOW, limit });
        const shown = byTime.groups.flatMap((group) => group.rows);
        expect(shown.length + byTime.rest).toBe(rows.length);
        if (limit !== null) expect(shown.length).toBeLessThanOrEqual(limit);
        const byWorker = artifactGroups(rows, { by: 'worker', now: NOW, limit });
        expect(byWorker.rest).toBe(0);
        expect(
          byWorker.groups
            .flatMap((group) => group.rows)
            .map(latest)
            .sort(),
        ).toEqual(rows.map(latest).sort());
      }),
    );
  });

  const types = [null, 'plan', 'result', 'none'] as const;
  const formats = [null, 'items', 'page', 'doc', 'image', 'diff', 'text', 'other'] as const;

  it('打开过一份，怎么筛、怎么分组，列出的行和次序都不变', () => {
    const states = fc.array(fc.constantFrom(null, 'waiting', 'shelved', 'lgtm', 'comments', 'withdrawn'), {
      minLength: 24,
      maxLength: 24,
    });
    const how = fc.record({
      by: fc.constantFrom('time', 'worker'),
      type: fc.constantFrom(...types),
      format: fc.constantFrom(...formats),
      limit: fc.option(fc.integer({ min: 0, max: 8 }), { nil: null }),
    });
    fc.assert(
      fc.property(some, states, how, fc.nat(), (list, states, { by, limit, ...filter }, at) => {
        const reviews = states.flatMap((state, index) => (state ? [review(index + 1, state)] : []));
        const drawn = (list: readonly CoordinatorArtifact[]) => {
          const { groups, rest } = artifactGroups(filterFiles(artifactFiles(list), filter), {
            by,
            now: NOW,
            limit,
            rank: (latest) => reviewRank(reviewOf(latest, reviews)),
          });
          return { groups: groups.map((group) => [group.label, group.rows.map(latest)]), rest };
        };
        const opened = list.map((each, index) => (index === at % list.length ? { ...each, unopened: !each.unopened } : each));
        expect(drawn(opened)).toEqual(drawn(list));
      }),
      { seed: 20261229 },
    );
  });

  it('各类型筛出来的合起来就是全部，互不重复，格式也一样；菜单上的个数就是筛出来的个数', () => {
    fc.assert(
      fc.property(some, fc.constantFrom(...types), (list, type) => {
        const files = artifactFiles(list);
        const entries = (files: ReturnType<typeof artifactFiles>) => files.map(({ versions }) => versions[0]!.entry).sort();
        const { types, formats } = filterChoices(files, type);
        expect(entries(types.flatMap((type) => filterFiles(files, { type, format: null })))).toEqual(entries(files));
        expect(entries(formats.flatMap(({ format }) => filterFiles(files, { type: null, format })))).toEqual(entries(files));
        for (const { format, count } of formats) expect(filterFiles(files, { type, format })).toHaveLength(count);
        expect(formats.reduce((sum, { count }) => sum + count, 0)).toBe(filterFiles(files, { type, format: null }).length);
      }),
      { seed: 20261229 },
    );
  });
});

describe('问题卡整组的参考文件', () => {
  const list = ['image/png', 'text/html', 'image/jpeg', 'text/markdown', 'text/plain'].map((mime, i) =>
    artifact(i + 1, '文件' + i, { mime, path: '/d/' + i }),
  );

  it('题中点名的图和页面、文档优先，组内去重，纯图片至少展示一张', () => {
    expect(
      questionFiles(
        [
          question(1, '看 A3', { materials: ['A1-1', 'A2-1', 'A3-1'] }),
          question(2, '下一题', { materials: ['A1-1', 'A4-1'] }),
        ],
        list,
      ),
    ).toEqual({ main: ['A2-1', 'A3-1', 'A4-1'], rest: ['A1-1'], label: '另有 1 张图' });
    expect(questionFiles([question(1, '用图', { materials: ['A3', 'A1', 'A5'] })], list)).toEqual({
      main: ['A3-1'],
      rest: ['A1-1', 'A5-1'],
      label: '另有 2 个文件',
    });
  });

  it('plan 页和 plan 一样是要看的；验收页只是附带的材料', () => {
    const page = { done: 0, not_done: 0, not_checked: 0, needs_user: 1, planned: 1, unsure: 0, left_out: 0 };
    const json = { mime: 'application/json' };
    const pages = [
      artifact(1, '页面图', { path: '/d/1.html', mime: 'text/html', entry: 1 }),
      artifact(2, '规划', { ...json, path: '/d/2.plan.json', entry: 2, page: { kind: 'plan', ...page } }),
      artifact(3, '做完的', { ...json, path: '/d/3.acceptance.json', entry: 3, page: { kind: 'acceptance', ...page } }),
    ];
    expect(questionFiles([question(1, '可以吗？', { materials: ['A1-1', 'A2-1', 'A3-1'] })], pages)).toEqual({
      main: ['A1-1', 'A2-1'],
      rest: ['A3-1'],
      label: '另有 1 个文件',
    });
  });

  it('同一文件只留一版：题里写了哪版留哪版，两版都写了都留，都没写留最新的', () => {
    const html = { mime: 'text/html', path: '/d/a.html' };
    const versions = [
      artifact(1, '初稿', { ...html, entry: 1 }),
      artifact(5, '二稿', { ...html, entry: 2 }),
      artifact(5, '三稿', { ...html, version: 2, entry: 3 }),
    ];
    const main = (...asked: [words: string, materials: string[]][]) =>
      questionFiles(
        asked.map(([words, materials], i) => question(i + 1, words, { materials })),
        versions,
      ).main;
    expect(main(['行吗？', ['A5-2']], ['用 A5-1 吗？', ['A5-1']])).toEqual(['A5-1']);
    expect(main(['A5-1 还是 A5-2？', ['A5-1', 'A5-2']])).toEqual(['A5-1', 'A5-2']);
    expect(main(['A5-1 还是 A5？', ['A5-1', 'A5-2']])).toEqual(['A5-1', 'A5-2']);
    expect(main(['行吗？', ['A1', 'A5', 'A5-2']])).toEqual(['A5-2']);
    // A part of a longer word names nothing.
    expect(main(['看 A5-1x 和 xA1-1', ['A5-1', 'A5-2']])).toEqual(['A5-2']);
  });

  it('两组文件恰好覆盖已知材料且各自保持第一次出现的顺序', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 8 })), (drawn) => {
        const materials = drawn.map((n) => `A${n}-1`);
        const { main, rest } = questionFiles([question(1, '看 A1-1', { materials })], list);
        const known = [...new Set(materials.filter((id) => parseArtifactId(id)!.n <= list.length))];
        expect(main.length > 0).toBe(known.length > 0);
        expect([...main, ...rest].sort()).toEqual([...known].sort());
        for (const group of [main, rest]) expect(group).toEqual(known.filter((id) => group.includes(id)));
      }),
      { seed: 20261215 },
    );
  });
});
