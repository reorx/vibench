// What launchd is told about a service comes from the version it is to start: `bin/vibench __service-plist <service>`
// (kb/plans/2026-12-23-in-app-update/transaction.md T10). The program that upgrades is the old one, and the one that
// goes back may be the new one. A version from before the entry gets the plist as the running program writes it.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LABELS, launchctl, plistContent, plistPath, SERVICES, writePlist } from '../../src/admin/launchd.ts';
import { launchdServices, servicePlist } from '../../src/admin/services.ts';
import { fakeLaunchctlEnv } from './support/context.ts';
import { run, tempDir } from '../support/run.ts';

const work = tempDir('vb-plist-');
afterAll(() => work.remove());
let count = 0;

function host() {
  const root = join(work.path, String(++count));
  const home = join(root, 'h');
  const osHome = join(root, 'user');
  for (const dir of [join(home, 'bin'), osHome]) mkdirSync(dir, { recursive: true });
  const path = "/opt/it's & <mine>/bin:/usr/bin:/bin";
  const ctl = launchctl({ env: { ...process.env, ...fakeLaunchctlEnv(root) }, uid: 501 });
  const services = launchdServices({
    home,
    osHome,
    launchctl: ctl,
    path,
    // Through the shell: running a new script directly costs a scan by the system.
    binary: (program) => ['/bin/sh', program],
  });
  const written = (service: (typeof SERVICES)[number]) => readFileSync(plistPath(osHome, LABELS[service]), 'utf8');
  return { root, home, osHome, path, services, written, ctl, program: join(home, 'bin', 'vibench') };
}

/** launchd has a job under the service's label that another program or another home registered. */
function registered(there: ReturnType<typeof host>, service: (typeof SERVICES)[number], program: string, osHome?: string) {
  const home = join(there.root, 'other');
  const file = plistPath(osHome ?? there.osHome, LABELS[service]);
  writePlist(file, plistContent({ service, home, osHome: osHome ?? there.osHome, path: '/bin', program: [program] }));
  there.ctl.bootstrap(file);
  return { file, content: readFileSync(file, 'utf8') };
}

test('the entry prints what this version writes, with the PATH and the homes it is given', async () => {
  const { home, osHome, path } = host();
  for (const service of SERVICES) {
    const said = await run(['__service-plist', service], { HOME: osHome, PATH: path, VIBENCH_HOME: home });
    expect(said).toMatchObject({ code: 0, stdout: servicePlist({ service, home, osHome, path }) });
  }
  const wrong = await run(['__service-plist', 'web'], { HOME: osHome, PATH: path, VIBENCH_HOME: home });
  expect(wrong).toMatchObject({ code: 2, stdout: '' });
});

test('a service is registered with the plist of the version it starts, asked with nothing but what it needs', async () => {
  const { home, osHome, path, services, written, program } = host();
  writeFileSync(
    program,
    `echo "<key>Label</key><string>com.vibench.$2</string> of the version there"; echo "$@"; env | grep -v '^_=\\|^PWD=\\|^SHLVL=' | sort\n`,
  );
  for (const service of SERVICES) {
    await services.start(service);
    expect(written(service).split('\n')).toEqual([
      `<key>Label</key><string>${LABELS[service]}</string> of the version there`,
      `__service-plist ${service}`,
      `HOME=${osHome}`,
      `PATH=${path}`,
      `VIBENCH_HOME=${home}`,
      '',
    ]);
  }
});

test.each([
  ['a version without the entry', 'echo "vibench：不认识的命令：__service-plist" >&2; exit 2'],
  ['one that fails half-way', 'echo "<key>Label</key><string>com.vibench.$2</string>"; exit 1'],
  ['an answer that is no plist of the service', 'echo "<key>Label</key><string>com.vibench.other</string>"'],
  ['no program there', undefined],
])('%s: the plist as this version writes it', async (_what, script) => {
  const { home, osHome, path, services, written, program } = host();
  if (script !== undefined) writeFileSync(program, script);
  await services.start('server');
  expect(written('server')).toBe(servicePlist({ service: 'server', home, osHome, path }));
});

// The label is one per account: a second home meets the first one's job under it. Stopping it stopped the installed
// host for a night (2026-12-24).
test.each(SERVICES.flatMap((service) => (['another HOME', 'another VIBENCH_HOME'] as const).map((what) => [service, what] as const)))(
  '%s of an installation with %s: not stopped, not replaced, not taken for ours',
  async (service, what) => {
    const there = host();
    const { services, ctl, osHome, home } = there;
    const { file, content } = registered(
      there,
      service,
      join(there.root, 'other', 'bin', 'vibench'),
      what === 'another HOME' ? join(there.root, 'other-user') : undefined,
    );
    expect(services.loaded(service)).toBe(false);
    for (const act of [
      () => services.stop(service),
      () => services.start(service),
      () => services.start(service, { keepPlist: true }),
      () => services.disable(service),
    ])
      await expect(act()).rejects.toThrow(`${LABELS[service]} 属于另一份安装（${file}）`);
    expect(ctl.print(LABELS[service])).toMatchObject({ path: file });
    expect(readFileSync(file, 'utf8')).toBe(content);
    if (what === 'another HOME') expect(existsSync(plistPath(osHome, LABELS[service]))).toBe(false);
    expect(existsSync(join(home, 'run'))).toBe(false);
  },
);

test.each([
  ['bin/vibench', 'server'],
  ['bin/vibench-dispatcher', 'dispatcher'], // `vibench-dispatcher service install`, which setup takes over
  ['Vibench.app/Contents/MacOS/Vibench', 'dispatcher'],
] as const)('a job of our own that runs %s is ours', async (program, service) => {
  const there = host();
  registered(there, service, join(there.home, program));
  expect(there.services.loaded(service)).toBe(true);
  await there.services.stop(service);
  expect(there.services.loaded(service)).toBe(false);
});
