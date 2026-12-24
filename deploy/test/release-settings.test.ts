// The settings of the public repository (deploy/release/ci/settings.ts) against a GitHub in memory, which answers like
// the real API as documented, and the certificate's way into it (signing-secret.ts) with a made-up certificate.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { settingsFor, settle, type Api } from '../release/ci/settings.ts';
import { scratch } from './release-fixture.ts';

const OWNER = 7;

/** A public repository nobody set up, with its Releases locked. `writes` are the calls that changed something. */
function fakeGitHub() {
  const environments: Record<string, any> = {};
  const policies: Record<string, { id: number; name: string; type: string }[]> = {};
  const rulesets: any[] = [];
  const state = {
    environments,
    policies,
    rulesets,
    immutable: true,
  };
  let id = 100;
  const writes: string[] = [];
  const api: Api = (method, path, body: any) => {
    if (method !== 'GET') writes.push(method + ' ' + path);
    const [, name, policy] = /^environments\/(\w+)(\/deployment-branch-policies(?:\/\d+)?)?$/.exec(path) ?? [];
    if (name && !policy) {
      if (method === 'GET') return environments[name];
      const reviewers = body.reviewers.map((entry: any) => ({ type: entry.type, reviewer: { id: entry.id } }));
      environments[name] = {
        name,
        protection_rules: [
          ...(reviewers.length
            ? [{ type: 'required_reviewers', prevent_self_review: body.prevent_self_review, reviewers }]
            : []),
          { type: 'branch_policy' },
        ],
        deployment_branch_policy: body.deployment_branch_policy,
      };
      policies[name] ??= [];
      return environments[name];
    }
    if (name) {
      if (method === 'GET') return { branch_policies: policies[name] };
      if (method === 'POST') return void policies[name].push({ id: id++, ...body });
      const gone = Number(path.split('/').at(-1));
      return void (policies[name] = policies[name].filter((entry) => entry.id !== gone));
    }
    if (path.startsWith('rulesets')) {
      const own = rulesets.find((entry) => path === 'rulesets/' + entry.id);
      if (method === 'POST') return void rulesets.push({ id: id++, ...body });
      if (method === 'PUT') return void Object.assign(own, body);
      return own ?? rulesets.map((entry) => ({ id: entry.id, name: entry.name }));
    }
    if (path === 'immutable-releases') {
      if (method !== 'GET') state.immutable = method === 'PUT';
      return state.immutable ? { enabled: true, enforced_by_owner: false } : undefined;
    }
    throw Error('unexpected ' + method + ' ' + path);
  };
  const lines: string[] = [];
  const run = (apply: boolean) => {
    writes.length = lines.length = 0;
    return settle(settingsFor(OWNER), api, apply, (line) => lines.push(line));
  };
  return { ...state, state, writes, lines, run };
}

test('settings: looking changes nothing, applying twice changes nothing the second time', () => {
  const f = fakeGitHub();
  assert.equal(f.run(false), false);
  assert.deepEqual(f.writes, []);
  assert.equal(f.lines.filter((line) => line.startsWith('不对')).length, 4, f.lines.join('\n'));

  assert.equal(f.run(true), true, f.lines.join('\n'));
  const once = JSON.stringify(f.state);
  assert.deepEqual(
    Object.fromEntries(Object.entries(f.policies).map(([name, all]) => [name, all.map((p) => [p.type, p.name])])),
    { signing: [['tag', 'v*']], production: [['tag', 'v*']] },
  );
  assert.equal(f.environments.production.protection_rules[0].reviewers[0].reviewer.id, OWNER);
  assert.ok(!f.environments.signing.protection_rules.some((rule: any) => rule.type === 'required_reviewers'));

  assert.equal(f.state.immutable, false, 'GitHub attaches the device programs after the Release is public');

  assert.equal(f.run(true), true);
  assert.deepEqual(f.writes, []);
  assert.equal(JSON.stringify(f.state), once);
});

test('settings: finds and repairs what somebody loosened', () => {
  const loosened: [string, (f: ReturnType<typeof fakeGitHub>) => void][] = [
    ['分支 master 也能用', (f) => f.policies.signing.push({ id: 1, name: 'master', type: 'branch' })],
    ['标签 * 也能用', (f) => f.policies.production.push({ id: 1, name: '*', type: 'tag' })],
    ['标签 v* 不能用', (f) => f.policies.signing.pop()],
    ['没有限制哪些标签能用', (f) => (f.environments.signing.deployment_branch_policy = null)],
    ['批准人是 （没有）', (f) => f.environments.production.protection_rules.shift()],
    ['禁止了自己批准', (f) => (f.environments.production.protection_rules[0].prevent_self_review = true)],
    ['是否生效不对', (f) => (f.rulesets[0].enforcement = 'disabled')],
    ['限制的操作不对', (f) => f.rulesets[0].rules.pop()],
    ['能绕过的人不对', (f) => f.rulesets[0].bypass_actors.push({ actor_id: 5, actor_type: 'RepositoryRole' })],
    ['不能再附加其他平台的程序', (f) => (f.state.immutable = true)],
  ];
  for (const [text, loosen] of loosened) {
    const f = fakeGitHub();
    f.run(true);
    // What was sent is ours: change a copy of it.
    Object.assign(f.rulesets, structuredClone(f.rulesets));
    loosen(f);
    assert.equal(f.run(false), false, text);
    assert.ok(
      f.lines.some((line) => line.startsWith('不对') && line.includes(text)),
      text + '\n' + f.lines.join('\n'),
    );
    assert.equal(f.run(true), true, text + '\n' + f.lines.join('\n'));
  }
});

test(
  'signing-secret: the certificate and its password reach gh and nothing else',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const cwd = scratch(t, 'signing-secret-');
    const at = (name: string) => join(cwd, name);
    const password = 'only-for-gh-4711';
    const openssl = (...args: string[]) => execFileSync('/usr/bin/openssl', args, { cwd, stdio: 'pipe' });
    const p12 = (name: string, subject: string) => {
      openssl(
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '30',
        '-subj',
        subject,
        '-keyout',
        'k',
        '-out',
        'c',
      );
      openssl('pkcs12', '-export', '-inkey', 'k', '-in', 'c', '-out', name, '-passout', 'pass:' + password);
    };
    p12('good.p12', '/CN=Developer ID Application: Test (TESTTEAM01)');
    p12('other.p12', '/CN=Apple Development: Test');
    mkdirSync(at('bin'));
    const tool = (name: string, body: string) => {
      writeFileSync(at('bin/' + name), `#!/bin/sh\necho "${name} $*" >> ${at('calls')}\n${body}\n`);
      chmodSync(at('bin/' + name), 0o755);
    };
    tool('envops', `test "$*" = "read-value secrets.env -K CERT_P12_PASSWORD --unsafe" && echo '${password}'`);
    tool(
      'gh',
      `case "$*" in
 *deployment-branch-policies) cat ${at('policies')};;
 'api --method GET repos/owner/trial/environments/signing')
   echo '{"protection_rules":[],"deployment_branch_policy":{"custom_branch_policies":true}}';;
 'secret set '*' --env signing --repo owner/trial') cat > ${at('')}/got-$3;;
 *) exit 9;;
esac`,
    );
    writeFileSync(at('policies'), '{"branch_policies":[{"id":1,"name":"*","type":"branch"}]}');
    const run = (file: string, ...flags: string[]) => {
      const script = resolve(import.meta.dirname, '../release/ci/signing-secret.ts');
      const env = { ...process.env, PATH: at('bin') + ':' + process.env.PATH, VIBENCH_RELEASE_REPO: 'owner/trial' };
      const done = spawnSync(process.execPath, [script, '--p12', file, '--env', 'secrets.env', ...flags], {
        cwd,
        env,
        encoding: 'utf8',
      });
      const seen = done.stdout + done.stderr + readFileSync(at('calls'), 'utf8');
      assert.ok(!seen.includes(password), 'the password was shown');
      assert.ok(!/PRIVATE KEY/.test(seen), 'the key was shown');
      return done;
    };
    assert.match(
      run('good.p12', '--apply').stderr,
      /signing 还没设好.*分支 \* 也能用/,
      'an environment anybody can use',
    );
    writeFileSync(at('policies'), '{"branch_policies":[{"id":1,"name":"v*","type":"tag"}]}');
    assert.match(run('other.p12', '--apply').stderr, /不是 Developer ID Application/);
    assert.match(run('good.p12').stdout, /Developer ID Application: Test[\s\S]*没有写入/);
    assert.ok(!existsSync(at('got-CERT_P12')));

    const done = run('good.p12', '--apply');
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(Buffer.from(readFileSync(at('got-CERT_P12'), 'utf8'), 'base64'), readFileSync(at('good.p12')));
    assert.equal(readFileSync(at('got-CERT_P12_PASSWORD'), 'utf8'), password);
  },
);
