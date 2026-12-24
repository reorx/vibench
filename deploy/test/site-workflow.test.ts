// What .github/workflows/site-deploy.yml must keep to, read as text: where it runs, what starts it, which jobs have the
// token of Cloudflare's, and that a version that is not right does not stay.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { needs } from '../release/website.ts';

const root = resolve(import.meta.dirname, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
/** Without the comments, which say what is not done. */
const plain = (file: string) => read(file).replace(/^ *# .*\n/gm, '');
const text = plain('.github/workflows/site-deploy.yml');
const [head, body] = text.split(/^jobs:\n/m);
const jobs = Object.fromEntries(
  body.split(/^ {2}(?=[a-z])/m).flatMap((job) => (job.trim() ? [[job.slice(0, job.indexOf(':')), job]] : [])),
);
const only = (condition: (job: string) => boolean) => Object.keys(jobs).filter((name) => condition(jobs[name]));
/** The steps of a job, by name, id or what they use. */
const steps = (job: string) => job.split(/^ {6}- /m).slice(1);

/** All that this file does itself. The last job is another workflow, with a token that is not Cloudflare's. */
const { discord, ...own } = jobs;

test('runs in the private repository only, for the Worker’s code or by hand, on Linux', () => {
  assert.deepEqual(Object.keys(jobs), ['plan', 'build', 'publish', 'announce', 'discord']);
  const events = [...head.split(/^on:\n/m)[1].matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]);
  assert.deepEqual(events.slice(0, 2), ['push', 'workflow_dispatch']);
  assert.match(head, /push:\n {4}branches: \[master\]\n {4}paths: \['landing-design\/publish\/worker\/\*\*'\]\n/);
  assert.doesNotMatch(text, /pull_request|schedule:|tags:/);
  for (const [name, job] of Object.entries(jobs)) {
    const condition = /^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m.exec(job);
    // With && between its parts, the first one that is false decides; an || is in brackets.
    const parts = (condition?.[1] ?? condition?.[2] ?? '').replace(/\([^()]*\)/g, '()');
    assert.match(parts.trim(), /(^|&& )github\.repository == 'reorx\/vibench-full'\s*(&&|$)/, name);
    assert.doesNotMatch(parts, /\|\|/, name);
    if (job === discord) continue;
    assert.match(job, /^ {4}runs-on: ubuntu-24\.04$/m, name);
    assert.match(job, /^ {4}timeout-minutes: \d+$/m, name);
  }
});

test('one run at a time, and none is stopped halfway', () => {
  assert.match(head, /^concurrency:\n {2}group: site-deploy\n {2}queue: max\n\n/m);
  assert.doesNotMatch(text, /cancel-in-progress/);
});

test('the token is only where Cloudflare is asked, next to no one else’s code', () => {
  assert.deepEqual(
    [...new Set([...text.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]))],
    ['CLOUDFLARE_API_TOKEN', 'DISCORD_RELEASE_BOT_TOKEN'],
  );
  assert.deepEqual(
    only((job) => job.includes('CLOUDFLARE_API_TOKEN')),
    ['plan', 'publish'],
  );
  assert.deepEqual(
    only((job) => job.includes('DISCORD_RELEASE_BOT_TOKEN')),
    ['discord'],
  );
  for (const name of ['plan', 'publish'])
    for (const step of steps(jobs[name]).filter((step) => step.includes('secrets.')))
      assert.match(step, /^ +(run: )?(\S.* )?node landing-design\/publish\/ci\/\w+\.ts/m, step);
  assert.doesNotMatch(jobs.plan, /pnpm|npm |mise/);
  assert.match(head, /^permissions:\n {2}contents: read\n\n/m);
  assert.doesNotMatch(text, /: write/);
  assert.equal(text.match(/uses: actions\/checkout/g)?.length, text.match(/persist-credentials: false/g)?.length);
});

test('actions are pinned to the commits release.yml has', () => {
  const uses = (source: string) => new Set([...source.matchAll(/uses: (.*)/g)].map((match) => match[1]));
  const known = uses(plain('.github/workflows/release.yml'));
  known.add('./.github/workflows/release-announce.yml'); // our own, of the same commit
  for (const action of uses(text)) assert.ok(known.has(action), action);
});

test('nothing that a person typed is part of a script', () => {
  for (const [, script] of text.matchAll(/^ +(?:- )?run: (\|\n(?: {10}.*\n)+|.*\n)/gm))
    assert.doesNotMatch(script, /\$\{\{/, script);
});

test('a version is read back after it is served, and the one before is served again when that fails', () => {
  const order = steps(jobs.publish).map((step) => /publish\.ts \w+|readback\.ts \w+/.exec(step)?.[0]);
  assert.deepEqual(
    order.filter((name) => name !== undefined),
    ['readback.ts pages', 'publish.ts upload', 'publish.ts serve', 'readback.ts version', 'publish.ts serve'],
  );
  const back = steps(jobs.publish).at(-1)!;
  assert.match(back, /if: always\(\) && steps\.upload\.outcome == 'success' && steps\.readback\.outcome != 'success'/);
  assert.match(back, /PREVIOUS: \$\{\{ steps\.upload\.outputs\.previous \}\}/);
  assert.doesNotMatch(text, /continue-on-error/);
  assert.match(jobs.publish, /needs\.build\.result == 'success' \|\| needs\.plan\.outputs\.mode == 'rollback'/);
});

test('a version is announced after the check of it, also when the website had it already', () => {
  assert.match(jobs.announce, /^ {4}outputs:\n {6}version: \$\{\{ steps\.check\.outputs\.version \}\}$/m);
  assert.match(jobs.announce, /inputs\.version != ''/);
  assert.match(discord, /^ {4}needs: announce$/m);
  // The jobs before are skipped then. Without !cancelled() that skips every job behind them.
  assert.match(discord, /!cancelled\(\) && [^]*needs\.announce\.result == 'success'/);
  const [, called] = /^ {4}uses: \.\/(\S+)$/m.exec(discord)!;
  assert.ok(existsSync(join(root, called)), called);
});

test('the tests of the website get the history they open: one of them runs the pages of an earlier release', () => {
  const code = steps(jobs.build).filter((step) => /^ {10}path: code$/m.test(step));
  assert.equal(code.length, 1);
  // Without it the test is skipped, and the run is green all the same.
  assert.match(code[0], /^ {10}fetch-depth: 0\b/m);
});

test('names what is there: the scripts, and what `pnpm release switch-app` starts', () => {
  for (const [script] of text.matchAll(/(deploy\/release|landing-design\/publish)\/[\w/-]+\.(ts|sh)/g))
    assert.ok(existsSync(join(root, script)), script);
  const website = read('deploy/release/website.ts');
  assert.match(website, /workflow = 'site-deploy\.yml'/);
  for (const [, input] of website.matchAll(/'(\w+)=/g)) assert.match(head, new RegExp(`^ {6}${input}:$`, 'm'), input);
});

test('`pnpm release switch-app` looks for every secret and variable a run needs', () => {
  // What the website needs. An announcement that cannot be sent does not hold it up.
  const source = Object.values(own).join('');
  const named = (kind: string) => [...new Set([...source.matchAll(RegExp(`\\b${kind}\\.(\\w+)`, 'g'))].map((m) => m[1]))];
  assert.deepEqual(needs, { secrets: named('secrets'), variables: named('vars') });
});

test('no migration is applied and no secret is set here or in the scripts', () => {
  const scripts = ['plan.ts', 'publish.ts', 'readback.ts', 'cloudflare.ts', 'state.ts', 'site.ts', 'build.sh'];
  for (const source of [text, ...scripts.map((name) => read('landing-design/publish/ci/' + name))])
    assert.doesNotMatch(source, /migrations['", ]+apply|secret['", ]+(put|bulk|delete)|triggers['", ]+deploy/);
});
