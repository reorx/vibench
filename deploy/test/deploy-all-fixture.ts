// The throwaway repository, home and stand-ins of deploy-all.test.ts and deploy-all-public.test.ts.
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { scratch, write } from './release-fixture.ts';
import { browsers, WORKSPACE } from './relay-workspace.ts';

const SCRIPT = join(import.meta.dirname, '../../deploy_all.sh');
export const HOST = 'vibench-hosted';
export const IDENTITY = 'Developer ID Application: Test Person (TEAM123456)';
/** The team of the installed bin/vibench in the tests that leave VIBENCH_CODESIGN_IDENTITY unset. */
export const TEAM = 'TEAM123456';
export const SHA_ONE = 'A7868956F7E132658532BC05BCC7BA5503FDEFEB';
export const SHA_TWO = '1111111111111111111111111111111111111111';
/** `security find-identity -v -p codesigning` lines: a Developer ID of TEAM, of another team, an Apple Development. */
export const KEYCHAIN = {
  developmentOfTeam: `  1) 0E8AA2717650E12C97A5F1537C528E28B6BEACDC "Apple Development: Test Person (${TEAM})"`,
  otherTeam: '  2) 8625CA38905917330A3D49FFA71F5C76FC3AB176 "Developer ID Application: Someone Else (OTHER98765)"',
  one: `  3) ${SHA_ONE} "${IDENTITY}"`,
  two: `  4) ${SHA_TWO} "${IDENTITY}"`,
};
/** A terminal's locale: bash 3.2 then reads a multi-byte character right after `$name` as part of the name. */
export const UTF8 = { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
/** What the fake `pnpm -s release build` prints as the archive, under <repo>/tmp/releases/vibench/. */
export const ARCHIVE = 'vibench-0.19.0-local.202611140900-darwin-arm64.tar.gz';

export type T = { after(fn: () => void): void };

/** Answers as pnpm and as ~/.vibench/bin/vibench by the name it is linked under (see the file). */
const FAKE = join(import.meta.dirname, 'fake-deploy-tool');
/** The real analysis deploy_all.sh runs to decide on the relay, linked into the throwaway repository. */
const RELAY_CHANGES = join(import.meta.dirname, '../hosted/relay-changes.ts');

const exec = promisify(execFile);
export async function world(t: T) {
  const root = scratch(t, 'vibench deploy-all ');
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  const cache = browsers(join(root, 'browsers'));
  const calls = join(root, 'calls.log');
  for (const dir of [repo, home, bin, state]) mkdirSync(dir);
  const git = async (...args: string[]) =>
    (await exec('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env, HOME: home,
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    })).stdout.trim();
  await git('init', '-q', '-b', 'master');
  for (const path of ['apps/server/src/main.ts', 'apps/web/src/main.ts', 'kb/notes/a.md']) write(repo, path, 'one\n');
  for (const [path, content] of Object.entries(WORKSPACE)) write(repo, path, content);
  // Links, not copies: a new executable costs a malware scan on its first run (0.2–1 s each on macOS).
  symlinkSync(SCRIPT, join(repo, 'deploy_all.sh'));
  symlinkSync(RELAY_CHANGES, join(repo, 'deploy/hosted/relay-changes.ts'));
  symlinkSync(join(import.meta.dirname, '../hosted/web-paths.ts'), join(repo, 'deploy/hosted/web-paths.ts'));
  mkdirSync(join(repo, 'deploy/release'));
  symlinkSync(join(import.meta.dirname, '../release/lock.ts'), join(repo, 'deploy/release/lock.ts'));
  symlinkSync(join(import.meta.dirname, '../release/browsers.ts'), join(repo, 'deploy/release/browsers.ts'));
  for (const name of ['pnpm', 'codesign', 'security', 'scp', 'ssh', 'rm-guard']) symlinkSync(FAKE, join(bin, name));
  writeFileSync(join(state, 'build.json'), JSON.stringify({ mode: 'hosted' }));
  symlinkSync(process.execPath, join(bin, 'node'));
  const vibench = join(home, '.vibench/bin/vibench');
  mkdirSync(dirname(vibench), { recursive: true });
  symlinkSync(FAKE, vibench);
  const commit = async (message: string) => {
    await git('add', '-A');
    await git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  const base = await commit('initial');

  /** The three online versions: relay and hosted as `status --host` reports them, live as `vibench status --json`. */
  const online = (versions: { relay: string; hosted: string; live: string | null }) => {
    writeFileSync(join(state, 'relay'), versions.relay);
    writeFileSync(join(state, 'hosted'), versions.hosted);
    writeFileSync(
      join(state, 'live.json'),
      JSON.stringify({ home: join(home, '.vibench'), version: '0.19.0-local.202611130900', build: versions.live }) +
        '\n',
    );
  };
  const run = async (args: string[], env: Record<string, string> = { VIBENCH_CODESIGN_IDENTITY: IDENTITY }, endGroup = false) => {
    rmSync(calls, { force: true });
    const script = join(repo, 'deploy_all.sh');
    // End only the fake session's process group as soon as the launcher returns.
    const child = spawn(endGroup ? '/bin/bash' : script, endGroup
      ? ['-c', '"$@" || exit; kill -TERM -- -$$', 'session', script, ...args] : args, {
      detached: endGroup,
      cwd: root,
      env: {
        HOME: home,
        // No real pnpm and no real vibench can be reached: only the fakes, git, jq and the system's tools.
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        TMPDIR: process.env.TMPDIR ?? '/tmp',
        FAKE_CALLS: calls,
        FAKE_STATE: state,
        PLAYWRIGHT_BROWSERS_PATH: cache,
        FAKE_HOSTED_CLI: join(import.meta.dirname, '../hosted/cli.ts'),
        ...UTF8,
        ...env,
      },
    });
    child.stdin.end();
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const logged = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
    for (const call of logged.filter(line => /^pnpm (?:-s )?hosted /.test(line))) {
      assert.deepEqual(call.match(/--profile(?:=| )\S+/g), ['--profile nightly']);
    }
    return { status, signal: child.signalCode, stdout, stderr, calls: logged };
  };
  /** The installed bin/vibench's team (`adhoc`, or null: not signed at all) and the keychain's identities. */
  const signing = (team: string | null, identities: string[]) => {
    if (team === null) rmSync(join(state, 'live-team'), { force: true });
    else writeFileSync(join(state, 'live-team'), team);
    writeFileSync(join(state, 'identities'), [...identities, `     ${identities.length} valid identities found`, ''].join('\n'));
  };
  return {
    root,
    repo,
    home,
    state,
    signing,
    vibench,
    base,
    git,
    commit,
    run,
    online,
    short: (sha: string) => sha.slice(0, 7),
    write: (path: string, content: string) => write(repo, path, content),
  };
}

export const QUERIES = [
  'vibench status --json',
  `pnpm -s relay:release status --host ${HOST}`,
  `pnpm -s hosted status --profile nightly --host ${HOST}`,
];

export function hostedDeploy(repo: string, build: string, checkOnly = false): string {
  const archive = join(repo, 'tmp/releases/hosted-nightly', build + '.tar');
  const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
  const args = `hosted deploy --profile nightly --host ${HOST} --yes --archive ${archive} --sha256 ${sha256}`;
  return checkOnly ? `pnpm -s ${args} --check-only` : `pnpm ${args}`;
}
