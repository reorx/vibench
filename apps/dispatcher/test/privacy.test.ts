// macOS privacy (TCC): telling a hang behind a permission prompt from any other timeout (ri-tcc-explore).
// No real TCC here: "protected" locations are directories of the test, and the probe's command line is
// swapped for one that hangs or reports EPERM; the real probe command runs only on ordinary files.
import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandError } from '../src/errors.ts';
import {
  agentEntries,
  assertReachable,
  defaultPrivacy,
  privacyFailure,
  probeAccess,
  protectedLocations,
  protectedTargets,
  withDeadline,
  type PrivacyOptions,
} from '../src/privacy.ts';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'vibench-privacy-')));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let dirs = 0;
function scene() {
  const root = join(tmp, String(++dirs));
  const cloud = join(root, 'cloud');
  const outside = join(root, 'outside');
  mkdirSync(cloud, { recursive: true });
  mkdirSync(outside, { recursive: true });
  return { root, cloud, outside, locations: [{ path: cloud, label: 'iCloud Drive' }] };
}
const hang = () => ['/bin/sleep', '5'];
const refuse = () => ['/bin/sh', '-c', 'echo "head: x: Operation not permitted" >&2; exit 1'];

describe('protectedTargets', () => {
  it('follows a chain of links outside the protected locations to where it lands inside one', () => {
    const { cloud, outside, locations } = scene();
    writeFileSync(join(cloud, 'settings.json'), '{}');
    symlinkSync(join(cloud, 'settings.json'), join(outside, 'middle.json'));
    symlinkSync('middle.json', join(outside, 'settings.json'));
    expect(protectedTargets([join(outside, 'settings.json')], locations)).toEqual([
      { entry: join(outside, 'settings.json'), target: join(cloud, 'settings.json'), location: locations[0]! },
    ]);
  });

  it('follows a linked directory on the way, as ~/.codex -> iCloud', () => {
    const { cloud, outside, locations } = scene();
    mkdirSync(join(cloud, 'codex'));
    symlinkSync(join(cloud, 'codex'), join(outside, '.codex'));
    expect(protectedTargets([join(outside, '.codex', 'config.toml')], locations)).toEqual([
      {
        entry: join(outside, '.codex', 'config.toml'),
        target: join(cloud, 'codex', 'config.toml'),
        location: locations[0]!,
      },
    ]);
  });

  it('stops at the edge of a protected location: nothing in it is looked at', () => {
    const { cloud, outside, locations } = scene();
    // Were it looked at, this link would lead outside again.
    symlinkSync(join(outside, 'elsewhere'), join(cloud, 'link'));
    expect(protectedTargets([join(cloud, 'link')], locations)).toEqual([
      { entry: join(cloud, 'link'), target: join(cloud, 'link'), location: locations[0]! },
    ]);
  });

  it('leaves out entries that stay outside, exist or not', () => {
    const { outside, locations } = scene();
    writeFileSync(join(outside, 'plain.json'), '{}');
    symlinkSync(join(outside, 'nowhere'), join(outside, 'dangling'));
    expect(
      protectedTargets([join(outside, 'plain.json'), join(outside, 'missing'), join(outside, 'dangling')], locations),
    ).toEqual([]);
  });

  it('knows the default locations of a home', () => {
    expect(protectedLocations('/Users/me').map((location) => location.path)).toEqual([
      '/Users/me/Library/Mobile Documents',
      '/Users/me/Library/CloudStorage',
      '/Users/me/Desktop',
      '/Users/me/Documents',
      '/Users/me/Downloads',
      '/Volumes',
    ]);
  });
});

describe('probeAccess', () => {
  it('opens a file and lists a directory in a child process', async () => {
    const { outside } = scene();
    writeFileSync(join(outside, 'file'), 'x');
    const options = defaultPrivacy(tmp, {});
    expect(await probeAccess(join(outside, 'file'), options)).toBe('ok');
    expect(await probeAccess(outside, options)).toBe('ok');
    expect(await probeAccess(join(outside, 'missing'), options)).toBe('missing');
  });

  it('a target that does not open in time is pending; the probe does not wait for it', async () => {
    const started = Date.now();
    expect(await probeAccess('/anything', { ...defaultPrivacy(tmp, {}), probeMs: 100, command: hang })).toBe('pending');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('EPERM is denied', async () => {
    expect(await probeAccess('/anything', { ...defaultPrivacy(tmp, {}), probeMs: 1000, command: refuse })).toBe(
      'denied',
    );
  });
});

describe('privacyFailure', () => {
  function options(base: ReturnType<typeof scene>, command: PrivacyOptions['command']): PrivacyOptions {
    return { home: base.root, env: {}, locations: base.locations, probeMs: 100, command };
  }

  it('pending wins over denied; detail has a line for each location, message names where', async () => {
    const base = scene();
    writeFileSync(join(base.cloud, 'a'), '');
    writeFileSync(join(base.cloud, 'b'), '');
    symlinkSync(join(base.cloud, 'a'), join(base.outside, 'a'));
    const command = (target: string) => (target.endsWith('/a') ? hang() : refuse());
    const failure = await privacyFailure([join(base.outside, 'a'), join(base.cloud, 'b')], options(base, command));
    expect(failure).toBeInstanceOf(CommandError);
    expect(failure).toMatchObject({
      code: 'privacy_pending',
      message: 'macOS is waiting for permission to access iCloud Drive',
      detail: [
        `iCloud Drive, waiting for permission: ${join(base.outside, 'a')} -> ${join(base.cloud, 'a')}`,
        `iCloud Drive, denied: ${join(base.cloud, 'b')}`,
      ].join('\n'),
    });
  });

  it('denied alone is privacy_denied', async () => {
    const base = scene();
    expect(await privacyFailure([join(base.cloud, 'x')], options(base, refuse))).toMatchObject({
      code: 'privacy_denied',
      message: 'macOS denied access to iCloud Drive',
    });
  });

  it('nothing protected: no answer, and no probe is run', async () => {
    const base = scene();
    let probes = 0;
    const failure = await privacyFailure(
      [join(base.outside, 'x')],
      options(base, () => (probes++, hang())),
    );
    expect(failure).toBeUndefined();
    expect(probes).toBe(0);
  });

  it('protected locations that open are no answer either', async () => {
    const base = scene();
    writeFileSync(join(base.cloud, 'ok'), 'x');
    expect(
      await privacyFailure([join(base.cloud, 'ok')], {
        ...options(base, refuse),
        command: defaultPrivacy(tmp, {}).command,
      }),
    ).toBeUndefined();
  });

  it('assertReachable fails a path that does not open and lets an outside one through without a probe', async () => {
    const base = scene();
    await expect(assertReachable([join(base.cloud, 'repo')], options(base, refuse))).rejects.toMatchObject({
      code: 'privacy_denied',
    });
    await assertReachable(
      [base.outside],
      options(base, () => {
        throw new Error('no probe outside');
      }),
    );
  });
});

describe('agentEntries', () => {
  it('Claude: its config dir and ~/.claude.json; CLAUDE_CONFIG_DIR moves both', () => {
    expect(agentEntries('claude', { home: '/Users/me', env: {} })).toEqual(
      expect.arrayContaining([
        '/Users/me/.claude/settings.json',
        '/Users/me/.claude/CLAUDE.md',
        '/Users/me/.claude/skills',
        '/Users/me/.claude.json',
      ]),
    );
    expect(agentEntries('claude', { home: '/Users/me', env: { CLAUDE_CONFIG_DIR: '/cfg' } })).toEqual(
      expect.arrayContaining(['/cfg/settings.json', '/cfg/.claude.json']),
    );
  });

  it('Codex: config.toml and AGENTS.md under CODEX_HOME, ~/.codex by default', () => {
    expect(agentEntries('codex', { home: '/Users/me', env: {} })).toEqual([
      '/Users/me/.codex/config.toml',
      '/Users/me/.codex/AGENTS.md',
    ]);
    expect(agentEntries('codex', { home: '/Users/me', env: { CODEX_HOME: '/c' } })).toEqual([
      '/c/config.toml',
      '/c/AGENTS.md',
    ]);
  });

  it('agy: its config under ~/.gemini and the shared skills', () => {
    expect(agentEntries('agy', { home: '/Users/me', env: {} })).toEqual([
      '/Users/me/.gemini/config',
      '/Users/me/.gemini/GEMINI.md',
      '/Users/me/.gemini/antigravity-cli/settings.json',
      '/Users/me/.agents/skills',
    ]);
  });

  it('pi: its directory without the sign-in, wherever that is, and the shared skills', () => {
    const inside = (dir: string) =>
      ['settings.json', 'models.json', 'AGENTS.md', 'extensions', 'skills', 'prompts', 'themes', 'sessions'].map(
        (name) => `${dir}/${name}`,
      );
    const shared = '/Users/me/.agents/skills';
    expect(agentEntries('pi', { home: '/Users/me', env: {} })).toEqual([...inside('/Users/me/.pi/agent'), shared]);
    expect(agentEntries('pi', { home: '/Users/me', env: { PI_CODING_AGENT_DIR: '/p' } })).toEqual([
      ...inside('/p'),
      shared,
    ]);
  });
});

describe('withDeadline', () => {
  const deadline = { ms: 300, probeLeadMs: 200 };

  it('preserves the driver timeout before the deadline when privacy permits access', async () => {
    const base = scene();
    const reason = new CommandError('agent_timeout', 'agy 没有返回模型目录');
    const run = withDeadline(
      async () => {
        throw reason;
      },
      {
        ms: 106_000,
        probeLeadMs: 200,
        entries: () => [base.outside],
        privacy: { home: base.root, env: {}, locations: base.locations, probeMs: 100, command: hang },
        what: 'agy start',
      },
    );
    await expect(run).rejects.toBe(reason);
  });
  const never = (signal: AbortSignal) =>
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error('Query closed before response received'))),
    );

  it('a run in time is its result, and nothing is probed', async () => {
    const base = scene();
    let probes = 0;
    const options = {
      home: base.root,
      env: {},
      locations: base.locations,
      probeMs: 100,
      command: () => (probes++, hang()),
    };
    expect(
      await withDeadline(async () => 'done', {
        ...deadline,
        entries: () => [join(base.cloud, 'x')],
        privacy: options,
        what: 'test',
      }),
    ).toBe('done');
    expect(probes).toBe(0);
  });

  it('past the deadline: privacy_pending from the probe started before it', async () => {
    const base = scene();
    const options = { home: base.root, env: {}, locations: base.locations, probeMs: 100, command: hang };
    const started = Date.now();
    const error = await withDeadline(never, {
      ...deadline,
      entries: () => [join(base.cloud, 'x')],
      privacy: options,
      what: 'test',
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'privacy_pending' });
    expect(Date.now() - started).toBeLessThan(600);
  });

  it('past the deadline with nothing in the way: agent_timeout naming what timed out', async () => {
    const base = scene();
    const options = { home: base.root, env: {}, locations: base.locations, probeMs: 100, command: hang };
    const error = await withDeadline(never, {
      ...deadline,
      entries: () => [base.outside],
      privacy: options,
      what: 'claude start',
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CommandError);
    expect(error).toMatchObject({ code: 'agent_timeout', message: 'claude start did not finish within 0.3 s' });
  });

  it('an earlier failure, or an abort from outside, is passed on as it is', async () => {
    const base = scene();
    const options = { home: base.root, env: {}, locations: base.locations, probeMs: 100, command: hang };
    const early = await withDeadline(
      async () => {
        throw new CommandError('model_unavailable', 'no');
      },
      { ...deadline, entries: () => [], privacy: options, what: 'test' },
    ).catch((caught: unknown) => caught);
    expect(early).toMatchObject({ code: 'model_unavailable' });
    const outside = new AbortController();
    const run = withDeadline(
      (signal) =>
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(new CommandError('agent_timeout', 'cancelled'))),
        ),
      {
        ...deadline,
        abort: outside,
        entries: () => [join(base.cloud, 'x')],
        privacy: options,
        what: 'test',
      },
    ).catch((caught: unknown) => caught);
    outside.abort();
    expect(await run).toMatchObject({ code: 'agent_timeout', message: 'cancelled' });
  });
});

// Found by the compiled smoke check: /var is a link to /private/var, so an entry under a linked home
// resolves to a path the unresolved locations did not cover.
it('default locations are under the real path of home, as followed entries are', () => {
  const { root } = scene();
  mkdirSync(join(root, 'real', 'Documents'), { recursive: true });
  symlinkSync(join(root, 'real'), join(root, 'linked-home'));
  const options = defaultPrivacy(join(root, 'linked-home'), {});
  expect(protectedTargets([join(root, 'linked-home', 'Documents', 'demo')], options.locations)).toEqual([
    {
      entry: join(root, 'linked-home', 'Documents', 'demo'),
      target: join(root, 'real', 'Documents', 'demo'),
      location: { path: join(root, 'real', 'Documents'), label: 'Documents' },
    },
  ]);
});
