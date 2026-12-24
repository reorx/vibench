// What .github/workflows/release.yml must keep to, read as text: which jobs may have the certificate, write to the
// repository or run other people's code, and the names `pnpm release switch-app` looks for.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');
const path = '.github/workflows/release.yml';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
/** Without the comments, which say what is not done. */
const text = read(path).replace(/^ *# .*\n/gm, '');
const [head, body] = text.split(/^jobs:\n/m);
const jobs = Object.fromEntries(
  body.split(/^ {2}(?=[a-z])/m).flatMap((job) => (job.trim() ? [[job.slice(0, job.indexOf(':')), job]] : [])),
);
const only = (condition: (job: string) => boolean) => Object.keys(jobs).filter((name) => condition(jobs[name]));

test('runs for version tags and by hand, in the public repository only', () => {
  assert.deepEqual(Object.keys(jobs), [
    'plan',
    'checks',
    'old-sqlite',
    'compile',
    'intel',
    'sign',
    'candidate',
    'accept',
    'draft',
    'publish',
    'withdraw',
  ]);
  const events = [...head.split(/^on:\n/m)[1].matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]);
  assert.deepEqual(events.slice(0, 2), ['push', 'workflow_dispatch']);
  assert.match(head, /push:\n {4}tags: \['v\*\.\*\.\*'\]\n/);
  assert.doesNotMatch(text, /pull_request|branches:/);
  for (const [name, job] of Object.entries(jobs)) {
    const condition = /^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m.exec(job);
    // With && between its parts, the first one that is false decides.
    assert.match(
      (condition?.[1] ?? condition?.[2] ?? '').trim(),
      /(^|&& )github\.repository == 'reorx\/vibench'( &&|$)/,
      name,
    );
  }
});

test('actions are pinned, and the one that is not from GitHub has neither the certificate nor a token that writes', () => {
  const uses = [...text.matchAll(/uses: (.*)/g)].map((match) => match[1]);
  for (const action of uses)
    assert.match(action, /^(actions\/[a-z-]+|jdx\/mise-action)@[a-f0-9]{40} # v\d+\.\d+\.\d+$/);
  assert.equal(new Set(uses).size, new Set(uses.map((action) => action.split('@')[0])).size, 'one version of each');
  // Whatever installs or runs other people's code.
  const foreign = only((job) => /jdx\/|\b(pnpm|npm|mise|bun)\b/.test(job.replaceAll('.pnpm', '')));
  assert.deepEqual(foreign, ['checks', 'old-sqlite', 'compile', 'candidate']);
  assert.deepEqual(
    only((job) => job.includes('secrets.')),
    ['sign'],
  );
  assert.deepEqual(
    only((job) => /^ {4}environment: signing$/m.test(job)),
    ['sign'],
  );
  assert.match(head, /^permissions:\n {2}contents: read\n\n/m);
  assert.deepEqual(
    only((job) => job.includes(': write')),
    ['draft', 'publish', 'withdraw'],
  );
  assert.deepEqual(
    only((job) => /^ {4}environment: production\b/m.test(job)),
    ['publish', 'withdraw'],
  );
  for (const name of ['compile', 'candidate']) assert.match(jobs[name], /cache: false/, name);
});

test('the signature is only skipped where nothing is published', () => {
  assert.deepEqual(
    only((job) => job.includes('VIBENCH_ALLOW_SIGNER_CHANGE')),
    ['accept'],
  );
  assert.match(
    jobs.accept,
    /VIBENCH_ALLOW_SIGNER_CHANGE: \$\{\{ needs\.plan\.outputs\.mode == 'rehearsal' && '1' \|\| '' \}\}/,
  );
  for (const name of ['sign', 'draft', 'publish'])
    assert.match(jobs[name], /^ {4}if: .*needs\.plan\.outputs\.mode == 'release'$/m, name);
  assert.match(jobs.draft, /needs: \[plan, checks, intel, candidate, accept\]/);
  assert.match(jobs.publish, /needs: \[plan, intel, candidate, draft\]/);
});

test('a rehearsal tries the package as a release has it: compressed with xz', () => {
  // The signed one is, for its channel (deploy/test/release.test.ts).
  const packs = (channel: string) =>
    new RegExp(
      `cli\\.ts package .*\\\\\\n +--version "\\$VERSION" --channel ${channel} \\$\\{WITHOUT:\\+--without "\\$WITHOUT"\\}\\n`,
    );
  assert.match(jobs.sign, packs('stable'));
  assert.match(jobs.intel, packs('local --compression xz'));
  assert.match(jobs.intel, /name: Pack without a signature\n +if: needs\.plan\.outputs\.mode == 'rehearsal'\n/);
  assert.deepEqual(
    only((job) => job.includes('cli.ts package')),
    ['intel', 'sign'],
  );
  // Three minutes of it on that machine, where signing and the files' way there and back take a few more.
  assert.match(jobs.sign, /^ {4}timeout-minutes: 20$/m);
});

test('the programs for an Intel Mac are tried on one before anything is packed, also in a rehearsal', () => {
  const { compile, intel, sign, candidate, accept } = jobs;
  assert.match(intel, /^ {4}runs-on: macos-15-intel$/m);
  assert.match(intel, /^ {4}needs: \[plan, compile\]$/m);
  assert.match(intel, /^ {4}if: github\.repository == 'reorx\/vibench' && needs\.plan\.outputs\.mode != 'none'$/m);
  assert.match(compile, /name: unsigned\n +path: \$\{\{ runner\.temp \}\}\/unsigned\n/);
  assert.match(intel, /name: unsigned\n +path: \$\{\{ runner\.temp \}\}\/unsigned\n/);
  // Everything after it waits until it is over, passed or not; without a machine it did not run, and nothing goes on.
  assert.match(sign, /^ {4}needs: \[plan, intel\]$/m);
  for (const job of [candidate, accept]) {
    assert.match(job, /^ {4}needs: \[plan, intel, sign\]$/m);
    assert.match(
      job,
      /&& needs\.intel\.result == 'success' &&\n +\(needs\.sign\.result == 'success' \|\| needs\.plan\.outputs\.mode == 'rehearsal'\)\n/,
    );
  }
  // What the script waits for in the Dispatcher's log.
  const [, line] = /const OPENED = '(.*)';/.exec(read('deploy/release/try-programs.ts'))!;
  assert.ok(read('apps/dispatcher/src/session-store.ts').includes(`info('${line}'`));
});

test('programs for an Intel Mac that do not run hold nothing up: the version goes out without them, and says so', () => {
  const { intel, sign } = jobs;
  const failed = "steps.try.outcome != 'success'";
  // The step may fail or run out of time, and the job goes on.
  assert.match(
    intel,
    /- id: try\n +continue-on-error: true\n +timeout-minutes: 10\n +run: node deploy\/release\/ci\/intel\.ts "\$RUNNER_TEMP\/unsigned"\n/,
  );
  assert.doesNotMatch(intel, /^ {4}continue-on-error/m);
  assert.ok(intel.includes(`      without: \${{ ${failed} && 'darwin-x64' || '' }}\n`));
  assert.ok(intel.includes(`      reason: \${{ ${failed} && (steps.try.outputs.reason || `));
  assert.ok(intel.includes(`          WITHOUT: \${{ ${failed} && 'darwin-x64' || '' }}\n`), 'a rehearsal too');
  assert.match(sign, /^ {6}WITHOUT: \$\{\{ needs\.intel\.outputs\.without \}\}$/m);
  for (const name of ['draft', 'publish'])
    assert.match(jobs[name], /^ {10}INTEL_REASON: \$\{\{ needs\.intel\.outputs\.reason \}\}$/m, name);
  // `pnpm release watch` finds the job by its name and the warning by its beginning.
  const watch = read('deploy/release/watch.ts');
  const constant = (name: string) => new RegExp(`const ${name} = '(.*)';`).exec(watch)![1];
  assert.ok(intel.includes(`\n    name: ${constant('INTEL_JOB')}\n`));
  assert.ok(intel.includes(`if: ${failed}\n`));
  assert.ok(intel.includes(`echo "::warning::${constant('INTEL_NOTE')} `));
});

test('the tests on macOS 15 are written down and hold nothing up', () => {
  const job = jobs['old-sqlite'];
  assert.deepEqual(
    only((other) => /^ {4}needs: .*old-sqlite/m.test(other)),
    [],
  );
  assert.match(job, /^ {4}continue-on-error: true$/m);
  assert.deepEqual(
    only((other) => /^ {4}continue-on-error/m.test(other)),
    ['old-sqlite'],
  );
  // Every package with a database of its own or that reads one. Those of `checks` run on a newer SQLite.
  const packages = [...job.matchAll(/packages: (.*?) }/g)].flatMap((match) => match[1].split(' '));
  assert.deepEqual(packages.sort(), ['apps/dispatcher', 'apps/server', 'packages/coordinator', 'packages/sessions']);
  // The report tells them from the others by this name.
  assert.match(job, /^ {4}name: macOS 15 SQLite \(/m);
  assert.ok(read('deploy/release/ci/report.ts').includes("'macOS 15 SQLite'"));
});

test('names what is there: our scripts, and the artifact `pnpm release switch-app` downloads', () => {
  for (const [script] of text.matchAll(/deploy\/release\/[\w/-]+\.(ts|sh)/g))
    assert.ok(existsSync(join(root, script)), script);
  const contract = read('deploy/release/switch.ts');
  assert.ok(contract.includes(`workflow = '${path}'`));
  assert.ok(contract.includes("'app-site-' + version"));
  assert.match(
    jobs.candidate,
    /name: app-site-\$\{\{ needs\.plan\.outputs\.version \}\}\n +path: \|\n +tmp\/release\/\S+ needs\.plan\.outputs\.version \}\}\/web\.tar\n +tmp\/release\/\S+ needs\.plan\.outputs\.version \}\}\/web\.json\n[\s\S]*?retention-days: 90/,
  );
});
