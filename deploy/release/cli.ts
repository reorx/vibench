// pnpm release <command> (kb/docs/deployment.md「构建发布包」「发布稳定版」). USAGE below lists the commands.
//   build signs with VIBENCH_CODESIGN_IDENTITY when it is set, and so does package.
//   package needs neither pnpm nor any dependency: node deploy/release/cli.ts package …
// Progress goes to standard error. The commands that make or check a package and the steps print one JSON line of
// result to standard output, which in GitHub Actions is also what the job's step outputs are from.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { DevicesFrom } from './compile.ts';
import type { Channel } from './manifest.ts';
import { report } from './outputs.ts';
import type { Compression } from './package.ts';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const parse = (args: string[]) =>
  parseArgs({
    args,
    allowPositionals: true,
    options: {
      ref: { type: 'string' },
      version: { type: 'string' },
      channel: { type: 'string' },
      compression: { type: 'string' },
      out: { type: 'string' },
      without: { type: 'string' },
      'test-break': { type: 'string' },
      devices: { type: 'string' },
      release: { type: 'string' },
      'dry-run': { type: 'boolean' },
      yes: { type: 'boolean' },
      dir: { type: 'string' },
      package: { type: 'string' },
      hotfix: { type: 'boolean' },
      accepted: { type: 'string' },
      notes: { type: 'string' },
      minor: { type: 'boolean' },
      replace: { type: 'boolean' },
      since: { type: 'string' },
      confirm: { type: 'string' },
      'before-live': { type: 'boolean' },
      approve: { type: 'boolean' },
    },
  });
type Values = ReturnType<typeof parse>['values'];

interface Command {
  /** After `pnpm release <command>`. An option it does not name is refused. */
  usage: string;
  /** How many, or any number for `accepts` to look at. */
  positionals: number | 'any';
  /** Beyond the options' names: whether the command can run with these. */
  accepts?(values: Values, positionals: string[]): boolean;
  run(values: Values, positionals: string[]): unknown;
}

const commands: Record<string, Command> = {
  build: {
    usage:
      '[--ref COMMIT] [--version X.Y.Z] [--channel local|nightly|stable] [--compression gzip|xz] [--devices none|local] [--out DIR] [--test-break server-start]',
    positionals: 0,
    async run(values) {
      const { buildRelease } = await import('./build.ts');
      const { realSteps } = await import('./steps.ts');
      return buildRelease(
        {
          repo,
          ref: values.ref ?? 'HEAD',
          version: values.version,
          channel: values.channel as Channel | undefined,
          compression: values.compression as Compression | undefined,
          out: values.out ? fromUser(values.out) : join(repo, 'tmp/releases/vibench'),
          // What is in a folder the user chose is theirs.
          tidy: values.out ? undefined : { keep: 2, home: join(homedir(), '.vibench') },
          testBreak: values['test-break'] as 'server-start' | undefined,
          devices: values.devices as DevicesFrom | undefined,
          ...signing(),
          ...intel(),
          log: progress(),
        },
        realSteps(),
      );
    },
  },
  compile: {
    usage: '--out DIR [--ref COMMIT] [--test-break server-start]',
    positionals: 0,
    accepts: (values) => !!values.out,
    async run(values) {
      const { compileRelease } = await import('./compile.ts');
      const { realSteps } = await import('./steps.ts');
      const testBreak = values['test-break'] as 'server-start' | undefined;
      const options = { repo, ref: values.ref ?? 'HEAD', out: fromUser(values.out!), testBreak, log: progress() };
      return compileRelease(options, realSteps());
    },
  },
  package: {
    usage:
      '<compiled DIR> --out DIR --version X.Y.Z [--channel local|nightly|stable] [--compression gzip|xz] [--without PLATFORM]',
    positionals: 1,
    accepts: (values) => !!values.out && !!values.version,
    async run(values, [unsigned]) {
      const { packageRelease } = await import('./package.ts');
      return packageRelease({
        unsigned: fromUser(unsigned),
        out: fromUser(values.out!),
        version: values.version!,
        channel: (values.channel ?? 'local') as Channel,
        compression: values.compression as Compression | undefined,
        without: values.without === undefined ? [] : [values.without],
        ...signing(),
        log: progress(),
      });
    },
  },
  device: {
    usage: 'PLATFORM --version X.Y.Z --out DIR [--ref COMMIT]',
    positionals: 1,
    accepts: (values) => !!values.out && !!values.version,
    async run(values, [platform]) {
      const { buildDevice } = await import('./device-release.ts');
      const { realSteps } = await import('./steps.ts');
      const { ref, version } = values;
      const out = fromUser(values.out!);
      const { codesign } = signing();
      return buildDevice({ repo, ref, version: version!, platform, out, codesign, ...intel(), log: progress() }, realSteps());
    },
  },
  verify: {
    usage: '<tar> [--release <release.json>]',
    positionals: 1,
    async run(values, [archive]) {
      const { verifyRelease } = await import('./verify.ts');
      const release = values.release ? fromUser(values.release) : undefined;
      return verifyRelease(fromUser(archive), { release, codesign: signing().codesign, ...intel() });
    },
  },
  prepare: {
    usage: '[--ref COMMIT] [--notes FILE] [--minor]',
    positionals: 0,
    accepts: (values) => values.ref !== '',
    async run(values) {
      const { prepare } = await import('./prepare.ts');
      const notes = values.notes && readFileSync(fromUser(values.notes), 'utf8');
      await prepare({ ref: values.ref, notes, minor: !!values.minor, log: console.log });
    },
  },
  'review-plans': {
    usage: '[--since YYYY-MM-DD] | --approve PATH…',
    positionals: 'any',
    accepts: (values, paths) => !!values.approve === paths.length > 0 && !(values.approve && values.since !== undefined),
    async run(values, approve) {
      const { reviewPlans } = await import('./review-plans.ts');
      reviewPlans({ since: values.since, approve, log: console.log });
    },
  },
  tag: {
    usage: 'X.Y.Z [--replace] [--dry-run]',
    positionals: 1,
    async run(values, [version]) {
      const { tagRelease } = await import('./tag.ts');
      return tagRelease({ repo, version, replace: !!values.replace, dry: !!values['dry-run'] });
    },
  },
  watch: {
    usage: 'X.Y.Z | RUN',
    positionals: 1,
    async run(_values, [target]) {
      const { watch } = await import('./watch.ts');
      return watch(target);
    },
  },
  step: {
    usage: 'STEP X.Y.Z [--dir DIR]',
    positionals: 2,
    accepts: (values, [step]) => stepAccepts(step, values),
    async run(values, [step, version]) {
      const { runStep, verifyTagged } = await import('./stable-steps.ts');
      const dir = values.dir ? fromUser(values.dir) : join(process.cwd(), 'tmp/release', version);
      if (step === 'verify')
        return verifyTagged({ version, dir, archive: fromUser(values.package!), hotfix: !!values.hotfix });
      const accepted = values.accepted && fromUser(values.accepted);
      return runStep(step as Parameters<typeof runStep>[0], dir, version, { accepted, dry: !!values['dry-run'] });
    },
  },
  public: {
    usage: 'X.Y.Z --confirm TREE [--before-live] [--package TAR]',
    positionals: 1,
    accepts: (values) => !!values.confirm,
    async run(values, [version]) {
      const { releasePublic } = await import('./public.ts');
      const archive = values.package && fromUser(values.package);
      await releasePublic({ version, confirm: values.confirm!, beforeLive: !!values['before-live'], archive });
    },
  },
  stable: {
    usage: 'X.Y.Z [--ref BRANCH] [--dry-run] [--yes] [--accepted FILE]',
    positionals: 1,
    accepts: (values) => values.ref !== '',
    async run(values, [version]) {
      const { stable } = await import('./stable.ts');
      const accepted = values.accepted && fromUser(values.accepted);
      const options = { ref: values.ref, dry: !!values['dry-run'], yes: !!values.yes, accepted };
      if (options.dry) await stable('stable', version, options);
      else await locked('stable', version, () => stable('stable', version, options));
    },
  },
  'switch-app': {
    usage: 'X.Y.Z [--dry-run]',
    positionals: 1,
    async run(values, [version]) {
      const { switchApp } = await import('./switch.ts');
      return switchApp({ version, dir: join(process.cwd(), 'tmp/switch-app', version), dry: !!values['dry-run'] });
    },
  },
  withdraw: {
    usage: 'X.Y.Z --yes',
    positionals: 1,
    accepts: (values) => !!values.yes,
    async run(_values, [version]) {
      const { stable } = await import('./stable.ts');
      await locked('withdraw', version, () => stable('withdraw', version, { dry: false, yes: true }));
    },
  },
};

/** Runs `action` while nobody else releases on this Mac. */
async function locked(command: string, version: string, action: () => Promise<void>): Promise<void> {
  const { releaseLock } = await import('./lock.ts');
  const { run } = await import('./shell.ts');
  await releaseLock().hold(`pnpm release ${command} ${version}`, run('git', 'rev-parse', 'HEAD'), action);
}

/** The steps of a stable release (stable-steps.ts) in their order, and what each takes besides --dir. */
const stepUsage: Record<string, string> = {
  verify: '--package TAR [--hotfix]',
  checks: '',
  web: '',
  rehearse: '',
  accept: '[--accepted FILE]',
  draft: '',
  upload: '',
  digests: '',
  public: '--yes | --dry-run',
  deploy: '--yes | --dry-run',
  external: '',
};

const stepLines = Object.entries(stepUsage).map(([step, usage]) => `  step ${step} X.Y.Z ${usage}`.trimEnd());

const optionsIn = (usage: string) => [...usage.matchAll(/--([a-z-]+)/g)].map((match) => match[1]);

function stepAccepts(step: string, values: Values): boolean {
  if (!Object.hasOwn(stepUsage, step)) return false;
  const known = ['dir', ...optionsIn(stepUsage[step])];
  if (Object.keys(values).some((key) => !known.includes(key))) return false;
  if (step === 'verify') return !!values.package;
  // What cannot be taken back is asked for by name, and never both.
  return step !== 'public' && step !== 'deploy' ? true : !!values.yes !== !!values['dry-run'];
}

const USAGE = Object.entries(commands)
  .map(([name, { usage }]) => `pnpm release ${name} ${usage}`)
  .flatMap((line) => (line.includes(' STEP ') ? [line, ...stepLines] : [line]))
  .map((line, index) => (index ? '       ' : 'usage: ') + line)
  .join('\n');

/** A path the user typed, from where they typed it (pnpm runs root scripts in the root). */
const fromUser = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);

const signing = () => ({
  signIdentity: process.env.VIBENCH_CODESIGN_IDENTITY || undefined,
  codesign: process.env.VIBENCH_CODESIGN || undefined,
});

/** What runs the programs for an Intel Mac; tests give a stand-in. */
const intel = () => ({ arch: process.env.VIBENCH_ARCH || undefined });

function progress() {
  const started = Date.now();
  return (line: string) => console.error(`[release ${Math.round((Date.now() - started) / 1000)}s] ${line}`);
}

async function main(): Promise<void> {
  const { values, positionals } = parse(process.argv.slice(2).filter((arg) => arg !== '--'));
  const [name, ...rest] = positionals;
  if (!name || !Object.hasOwn(commands, name)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const command = commands[name];
  const known = name === 'step' ? Object.keys(values) : optionsIn(command.usage);
  if (
    (command.positionals !== 'any' && rest.length !== command.positionals) ||
    Object.keys(values).some((key) => !known.includes(key)) ||
    command.accepts?.(values, rest) === false
  )
    throw Error(USAGE);
  const result = await command.run(values, rest);
  if (result) report(result);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
