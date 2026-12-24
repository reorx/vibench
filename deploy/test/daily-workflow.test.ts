// What .github/workflows/daily.yml must keep to: it only reads, and it tries what is public. Its first job runs here with
// a stand-in for GitHub, and so does the download; accept.sh is in release-ci.test.ts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { archiveName, releaseFileFor } from '../release/manifest.ts';
import { worldIn } from './public-release-fixture.ts';
import { scratch } from './release-fixture.ts';

const root = resolve(import.meta.dirname, '../..');
const workflow = (name: string) => readFileSync(join(root, '.github/workflows', name), 'utf8');
const text = workflow('daily.yml').replace(/^ *# .*\n/gm, '');
const [head, body] = text.split(/^jobs:\n/m);
const jobs = body.split(/^ {2}(?=[a-z])/m).filter((job) => job.trim());
const actions = (file: string) => new Set([...file.matchAll(/uses: (actions\/.*)/g)].map((match) => match[1]));

test('daily and by hand, in the public repository only, with nothing it could write with', () => {
  assert.match(head, /^on:\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'.*\n {2}workflow_dispatch:\n\n/m);
  assert.match(head, /^permissions:\n {2}contents: read\n\n/m);
  assert.doesNotMatch(text, /secrets\.|: write|environment:|pull_request|push:|gh release/);
  assert.equal(jobs.length, 2);
  for (const job of jobs) assert.match(job, /^ {4}if: github\.repository == 'reorx\/vibench'$/m);
  const pinned = actions(workflow('release.yml'));
  for (const action of actions(text)) assert.ok(pinned.has(action), action + ' is as in release.yml');
  assert.equal(text.match(/uses:/g)?.length, [...text.matchAll(/uses: actions\//g)].length);
});

test('the newest public version and the one before it', async (t) => {
  const cwd = scratch(t, 'daily-');
  mkdirSync(join(cwd, 'world'));
  const w = worldIn(cwd);
  const release = (tag_name: string, patch = {}) => ({ tag_name, draft: false, prerelease: false, assets: [], ...patch });
  const all = [release('v1.9.0'), release('v1.10.0'), release('v1.11.0', { prerelease: true }), release('v1.12.0', { draft: true }), release('v1.2.0')];
  w.set('releases', JSON.stringify(all));
  const script = join(root, 'deploy/release/ci/daily.ts');
  const { status, result, stderr } = await w.node(script, []);
  assert.equal(status, 0, stderr);
  assert.deepEqual(result, { version: '1.10.0', previous: '1.9.0' });
  assert.equal(readFileSync(w.at('outputs'), 'utf8'), 'version=1.10.0\nprevious=1.9.0\n');
  w.set('releases', JSON.stringify(all.slice(0, 1)));
  assert.equal((await w.node(script, [])).status, 1);
});

test('the download leaves the package as `vibench upgrade --from` and accept.sh look for it', (t) => {
  const cwd = scratch(t, 'daily-');
  const step = /- name: Download the version\n {8}run: \|\n((?: {10}.*\n)+)/.exec(text)![1].replace(/^ {10}/gm, '');
  writeFileSync(join(cwd, 'curl'), '#!/bin/bash\nfor url; do :; done\nwhile [ "$1" != -o ]; do shift; done\necho "$url" > "$2"\n', { mode: 0o755 });
  const env = { PATH: cwd + ':/usr/bin:/bin', RUNNER_TEMP: cwd, VERSION: '1.10.0' };
  execFileSync('/bin/bash', ['-euo', 'pipefail', '-c', step], { env });
  const archive = join(cwd, 'package', archiveName('1.10.0'));
  const from = 'https://github.com/reorx/vibench/releases/download/v1.10.0/';
  assert.equal(readFileSync(archive, 'utf8').trim(), from + archiveName('1.10.0'));
  assert.equal(readFileSync(releaseFileFor(archive), 'utf8').trim(), from + 'release.json');
  assert.ok(existsSync(archive));
  assert.match(text, /accept\.sh "\$RUNNER_TEMP\/package" "\$PREVIOUS" "\$RUNNER_TEMP\/accept"\n/);
});
