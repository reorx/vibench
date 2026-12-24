// What becomes public: the three lists in scripts/public-snapshot/ and what the filter makes of them. Here, where
// `unit --changed` runs when a list changes, so that a wrong entry shows with the change and not at the next release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkOmissions } from '../public-snapshot/approved.ts';
import { brokenLinks } from '../public-snapshot/links.ts';
import { match, parsePlaces, parseReviewed, parseRules, type Rule, select, within } from '../public-snapshot/rules.ts';

const root = join(import.meta.dirname, '../..');
const list = (name: string) => join(root, 'scripts/public-snapshot', name);
const self = 'scripts/public-snapshot/exclude.txt';
const privateOnly = { skip: !existsSync(list('exclude.txt')) && '公开仓库里没有排除规则' };

/** The files of the working tree, new ones too. */
function repositoryFiles() {
  const listed = execFileSync('git', ['ls-files', '-zco', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
  return [...new Set(listed.split('\0'))].filter((path) => path && existsSync(join(root, path)));
}

test('仓库现在的文件都有去处，登记的每一条都用得上，少一条排除规则也不会多公开', privateOnly, () => {
  const paths = repositoryFiles();
  const text = readFileSync(list('exclude.txt'), 'utf8');
  const rules = parseRules(text);
  const places = parsePlaces(readFileSync(list('include.txt'), 'utf8'));
  const reviewed = parseReviewed(readFileSync(list('reviewed.txt'), 'utf8'));
  const found = select(paths, { rules, places, reviewed });
  assert.deepEqual(found.unregistered, [], '在 include.txt 登记，或者在 exclude.txt 写明原因');
  for (const place of places)
    assert.ok(
      paths.some((path) => within([place], path)),
      place + ' 已经没有文件，删掉这条登记',
    );
  assert.deepEqual(rules[0].pattern, self);
  for (const rule of rules.slice(1)) {
    const hidden = match([rule], paths)[0].paths;
    const without = select(paths, { rules: rules.filter((each) => each !== rule), places, reviewed });
    const shown = new Set([...without.published, ...without.reviewed.map((file) => file.path)]);
    assert.deepEqual(
      hidden.filter((path) => shown.has(path)),
      [],
      rule.pattern,
    );
  }
});

test('登记名单只收确切的路径和原因，kb/ 和 scripts/ 不能整个登记', () => {
  assert.deepEqual(parsePlaces('# why\napps/  代码\n\nREADME.md 介绍 一下\n'), ['apps/', 'README.md']);
  for (const bad of [
    'apps/',
    '/apps/ x',
    'a/../b x',
    './a x',
    'apps/* x',
    '!apps/ x',
    'kb/ x',
    'scripts/ x',
    'kb/plans/ x',
  ])
    assert.throws(() => parsePlaces(bad), /第 1 行/, bad);
  parsePlaces('kb/docs/ 文档\nscripts/test/ 测试');
});

test('批准名单认对象号和四个目录里的文件，重复的不收', () => {
  const blob = 'a'.repeat(40);
  assert.deepEqual([...parseReviewed(`# x\n${blob} kb/plans/a b.md\n`)], [['kb/plans/a b.md', blob]]);
  for (const bad of [
    'kb/plans/a.md',
    `${blob} README.md`,
    `${blob} kb/plans/a/`,
    `${blob} kb/plans/../confidential/a`,
    `${blob} kb/confidential/a.md`,
    `${blob} kb/plans/a.md\n${blob} kb/plans/a.md`,
  ])
    assert.throws(() => parseReviewed(bad), /第 [12] 行/, bad);
});

test('固定种子：每个文件恰好一个去处，没登记、没批准、排除和内部的都不公开', () => {
  let seed = 134;
  const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  const pick = <T>(from: T[]) => from[random(from.length)];
  // Names that begin alike, hidden files, and characters that mean something in a pattern.
  const folders = [
    'apps',
    'apps-old',
    'app',
    '.hidden',
    'kb',
    'kb/plans',
    'kb/plans-old',
    'kb/notes',
    'kb/docs',
    'kb/refs/x',
  ];
  folders.push('kb/confidential', 'kb/confidential-not', 'scripts', 'scripts/test', 'new[1]', 'new[1]/apps');
  const names = ['a.md', 'b.ts', '.c', 'd e.txt', 'f*.md', 'confidential'];
  const kinds = { published: 0, reviewed: 0, excluded: 0, withheld: 0, unregistered: 0 };
  for (let round = 0; round < 300; round++) {
    const paths = [
      ...new Set(Array.from({ length: 1 + random(25) }, () => (random(6) ? pick(folders) + '/' : '') + pick(names))),
    ];
    const places = ['apps/', 'kb/docs/', 'scripts/test/', 'new[1]/apps/', 'a.md', 'scripts/b.ts'].filter(() =>
      random(3),
    );
    const hidden = new Set(paths.filter((path) => !path.includes('*') && !random(5)));
    const rules: Rule[] = [...hidden].map((pattern, i) => ({ pattern, reason: 'x', line: i + 1 }));
    const area = (path: string) => /^kb\/(plans|notes|reviews|refs)\//.test(path);
    const reviewed = new Map(
      paths.filter((path) => area(path) && !hidden.has(path) && random(2)).map((path) => [path, 'b'.repeat(40)]),
    );
    const found = select(paths, { rules, places, reviewed });
    const approved = found.reviewed.map((file) => file.path);
    const all = [found.published, approved, found.excluded, found.withheld, found.unregistered];
    assert.deepEqual(all.flat().sort(), [...paths].sort(), '不重不漏');
    for (const path of paths) {
      const inPlace = places.some((place) => path === place || (place.endsWith('/') && path.indexOf(place) === 0));
      const barred = hidden.has(path) || path.split('/').slice(0, 2).join('/') === 'kb/confidential';
      const expected = barred
        ? found.excluded
        : area(path)
          ? reviewed.has(path)
            ? approved
            : found.withheld
          : inPlace
            ? found.published
            : found.unregistered;
      assert.ok(expected.includes(path), `第 ${round} 轮 ${path}`);
    }
    kinds.published += found.published.length;
    kinds.reviewed += approved.length;
    for (const kind of ['excluded', 'withheld', 'unregistered'] as const) kinds[kind] += found[kind].length;
  }
  for (const [kind, count] of Object.entries(kinds)) assert.ok(count > 50, `${kind} 只有 ${count} 个，这条没测到`);
});

test('批准名单里有排除规则不许公开的文件就停下', () => {
  const path = 'kb/plans/secret.md';
  const reviewed = new Map([[path, 'a'.repeat(40)]]);
  assert.throws(() => select([path], { rules: parseRules('# x\n' + path), places: [], reviewed }), /secret\.md/);
});

test('公开树再对一遍名单：登记的目录里多排除、没登记却公开、公开的不是批准的那一版，都拒绝', () => {
  const [blob, other] = ['a'.repeat(40), 'b'.repeat(40)];
  const good = {
    excluded: [self, 'video/a.md'],
    files: [
      { path: 'apps/a.ts', sha: other, mode: '100644' },
      { path: 'kb/plans/a.md', sha: blob, mode: '100644' },
    ],
    places: ['apps/', 'scripts/public-snapshot/'],
    reviewed: [{ path: 'kb/plans/a.md', blob }],
  };
  checkOmissions(good);
  const file = (path: string, sha = blob) => ({ ...good, files: [...good.files, { path, sha, mode: '100644' }] });
  assert.throws(() => checkOmissions({ ...good, excluded: [...good.excluded, 'apps/b.ts'] }), /多排除了：apps\/b\.ts$/);
  assert.throws(
    () => checkOmissions({ ...good, reviewed: [{ path: 'kb/plans/a.md', blob: other }] }),
    /kb\/plans\/a\.md$/,
  );
  for (const path of ['video/a.md', 'kb/plans/b.md', 'kb/confidential/a.md', self])
    assert.throws(() => checkOmissions(file(path)), { message: new RegExp(`却公开了：${path}$`) });
});

test('README 和更新记录里指向仓库文件的链接，公开仓库里没有的都列出来', () => {
  const paths = ['README.md', '.github/assets/deck.png', 'kb/docs/multi-device.md', 'docs/a b.md'];
  const text = [
    '[ok](kb/docs/multi-device.md#top) ![pic](.github/assets/deck.png "title") [dir](kb/docs/) [root](/README.md)',
    '[site](https://vibench.dev) [mail](mailto:a@example.org) [top](#top) [space](docs/a%20b.md)',
    '[own](https://github.com/reorx/vibench/blob/master/kb/docs/multi-device.md) [release](https://github.com/reorx/vibench/releases)',
    '<img src="missing.png"> [gone](kb/plans/x.md) [far](https://github.com/reorx/vibench/tree/master/kb/plans)',
    '`[code](not/a/link.md)` [later][1]',
    '```',
    '[block](not/a/link.md)',
    '```',
    '',
    '[1]: gone.md',
  ].join('\n');
  assert.deepEqual(brokenLinks('README.md', text, paths).sort(), [
    'gone.md',
    'https://github.com/reorx/vibench/tree/master/kb/plans',
    'kb/plans/x.md',
    'missing.png',
  ]);
});
