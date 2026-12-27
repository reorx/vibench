// macOS privacy (TCC) for files in protected locations: while a permission prompt waits for someone to
// click it, open() there does not return (it does not fail), so a claude or codex reading its config from
// iCloud Drive hangs until a deadline ends it. Only the dispatcher can see the OS, so it tells such a hang
// from any other timeout and reports privacy_pending / privacy_denied (kb/docs/dispatcher-protocol.md
// "隐私授权的错误码"). These are facts about the OS, not a judgement about the Agent's output.
//
// The main thread never touches a protected location: links are followed with lstat/readlink only up to
// the edge of one, and what lies inside is opened by a child process that is killed if it does not answer.
import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { AgentId } from '@vibench/protocol';
import { CommandError } from './errors.ts';

export interface ProtectedLocation {
  path: string;
  /** What macOS calls it, for messages: iCloud Drive, Documents… */
  label: string;
}

export interface PrivacyOptions {
  /** HOME: where the Agents' configs and the default protected locations are. */
  home: string;
  /** The environment the Agents get: CLAUDE_CONFIG_DIR and CODEX_HOME move their configs. */
  env: Record<string, string | undefined>;
  locations: ProtectedLocation[];
  /** How long a probe waits for a location to open. */
  probeMs: number;
  /** The probe's command line for one target. */
  command: (target: string) => string[];
}

/** How long an Agent gets to answer an inspection or to get ready for input, and when the probe starts. */
export interface AgentDeadlines {
  inspectMs: number;
  versionMs: number;
  updateMs: number;
  openMs: number;
  /** Agents that need longer to get ready than openMs. */
  agentOpenMs?: Partial<Record<AgentId, number>>;
  /** The probe starts this long before a deadline, so that its answer is there when the deadline is. */
  probeLeadMs: number;
}

// 25 s each: the server waits 30 s for a result, and ending claude takes about 2 s more (ri-tcc-explore).
// The probe (3 s at most) runs before the deadline instead of after it, so it adds nothing to that.
// agy has taken 47 s to make a session. Nobody waits 30 s for an open any more: the sessions package gives it 120 s.
export const DEFAULT_DEADLINES: AgentDeadlines = {
  inspectMs: 25_000,
  versionMs: 20_000,
  // The server waits 10 minutes: an update may download a few hundred MB.
  updateMs: 570_000,
  openMs: 25_000,
  agentOpenMs: { agy: 60_000 },
  probeLeadMs: 5000,
};

/**
 * The locations of the "Files and Folders" privacy list, plus cloud storage File Providers; none on a system
 * other than macOS, where no open() waits for a prompt. Under the real
 * path of home: entries are compared after their links are followed (only home itself is resolved, never
 * anything inside a protected location).
 */
export function protectedLocations(home: string, platform: NodeJS.Platform = process.platform): ProtectedLocation[] {
  if (platform !== 'darwin') return [];
  home = realHome(home);
  return [
    { path: join(home, 'Library', 'Mobile Documents'), label: 'iCloud Drive' },
    { path: join(home, 'Library', 'CloudStorage'), label: 'cloud storage' },
    { path: join(home, 'Desktop'), label: 'Desktop' },
    { path: join(home, 'Documents'), label: 'Documents' },
    { path: join(home, 'Downloads'), label: 'Downloads' },
    { path: '/Volumes', label: 'volumes' },
  ];
}

function realHome(home: string): string {
  try {
    return realpathSync(home);
  } catch {
    return home;
  }
}

// A directory is listed, a file has one byte read: what the Agent does to them. C locale for the message.
const PROBE_SCRIPT = 'if [ -d "$1" ]; then exec /bin/ls -- "$1"; else exec /usr/bin/head -c 1 -- "$1"; fi';

export function defaultPrivacy(home: string, env: Record<string, string | undefined> = process.env): PrivacyOptions {
  return {
    home,
    env,
    locations: protectedLocations(home),
    probeMs: 3000,
    command: (target) => ['/bin/sh', '-c', PROBE_SCRIPT, 'vibench-probe', target],
  };
}

/** What an Agent reads as it starts, before any work: settings, instructions, skills and the like. */
export function agentEntries(agent: AgentId, options: Pick<PrivacyOptions, 'home' | 'env'>): string[] {
  if (agent === 'codex') {
    const dir = options.env.CODEX_HOME ?? join(options.home, '.codex');
    return [join(dir, 'config.toml'), join(dir, 'AGENTS.md')];
  }
  if (agent === 'agy') {
    const dir = join(options.home, '.gemini');
    const names = ['config', 'GEMINI.md', join('antigravity-cli', 'settings.json')];
    return [...names.map((name) => join(dir, name)), join(options.home, '.agents', 'skills')];
  }
  if (agent === 'pi') {
    const dir = options.env.PI_CODING_AGENT_DIR ?? join(options.home, '.pi', 'agent');
    // Not auth.json, which it reads as well: a look reads a byte of a file, and that one is not ours to open.
    const names = ['settings.json', 'models.json', 'AGENTS.md', 'extensions', 'skills', 'prompts', 'themes', 'sessions'];
    return [...names.map((name) => join(dir, name)), join(options.home, '.agents', 'skills')];
  }
  const configured = options.env.CLAUDE_CONFIG_DIR;
  const dir = configured ?? join(options.home, '.claude');
  const names = ['settings.json', 'CLAUDE.md', 'agents', 'commands', 'hooks', 'skills', 'plugins', 'projects'];
  return [
    ...names.map((name) => join(dir, name)),
    configured ? join(dir, '.claude.json') : join(options.home, '.claude.json'),
  ];
}

export interface Reach {
  entry: string;
  /** Where the entry lands, up to the edge of the protected location: nothing beyond is resolved. */
  target: string;
  location: ProtectedLocation;
}

function locationOf(path: string, locations: ProtectedLocation[]): ProtectedLocation | undefined {
  return locations.find((location) => path === location.path || path.startsWith(location.path + sep));
}

/** Outside protected locations only. Not there, not a directory on the way, not ours to read: the entry stays outside. */
function look(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** Where the entry lands in a protected location, or undefined when it stays outside (or is not there). */
function reach(entry: string, locations: ProtectedLocation[]): Reach | undefined {
  let rest = resolve(entry).split(sep).filter(Boolean);
  let path: string = sep;
  for (let hops = 0; ; ) {
    const location = locationOf(path, locations);
    if (location) return { entry, target: join(path, ...rest), location };
    const [name, ...tail] = rest;
    if (name === undefined) return undefined;
    const next = join(path, name);
    if (!locationOf(next, locations)) {
      const stat = look(next);
      if (!stat) return undefined;
      if (stat.isSymbolicLink()) {
        if (++hops > 40) return undefined;
        rest = [...resolve(path, readlinkSync(next)).split(sep).filter(Boolean), ...tail];
        path = sep;
        continue;
      }
    }
    path = next;
    rest = tail;
  }
}

/** The entries that land in a protected location, one per target. */
export function protectedTargets(entries: string[], locations: ProtectedLocation[]): Reach[] {
  const found = new Map<string, Reach>();
  for (const entry of entries) {
    const reached = reach(entry, locations);
    if (reached && !found.has(reached.target)) found.set(reached.target, reached);
  }
  return [...found.values()];
}

export type Access = 'ok' | 'pending' | 'denied' | 'missing' | 'failed';

type ProbeOptions = Pick<PrivacyOptions, 'probeMs' | 'command'>;

function startProbe(target: string, options: ProbeOptions) {
  const child = Bun.spawn(options.command(target), {
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const answered = Promise.all([new Response(child.stderr).text(), child.exited]).then(([stderr, code]): Access => {
    if (code === 0) return 'ok';
    if (stderr.includes('Operation not permitted')) return 'denied';
    if (stderr.includes('No such file or directory')) return 'missing';
    return 'failed';
  });
  return { answered, kill: () => child.kill('SIGKILL') };
}

async function answerWithin(answered: Promise<Access>, ms: number): Promise<Access> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'pending'>((settle) => (timer = setTimeout(settle, ms, 'pending')));
  const access = await Promise.race([answered, late]);
  clearTimeout(timer);
  return access;
}

/** Opens the target in a child process. One that has not answered in time is killed, not waited for. */
export async function probeAccess(target: string, options: ProbeOptions): Promise<Access> {
  const { answered, kill } = startProbe(target, options);
  const access = await answerWithin(answered, options.probeMs);
  if (access === 'pending') kill();
  return access;
}

/** A probe that waits for a prompt is given up when nobody has asked about it for this long. */
const FORGOTTEN_MS = 20_000;

/**
 * For a user who looks at folders and answers the prompt meanwhile. The probe that waits is left waiting, and asking
 * again joins it: one prompt to answer, not a new one every few seconds.
 */
export class PatientProbe {
  private readonly waiting = new Map<string, { answered: Promise<Access>; kill: () => void; forget?: Timer }>();
  constructor(private readonly options: ProbeOptions) {}

  async ask(target: string): Promise<Access> {
    let probe = this.waiting.get(target);
    if (!probe) {
      probe = startProbe(target, this.options);
      this.waiting.set(target, probe);
    }
    clearTimeout(probe.forget);
    const access = await answerWithin(probe.answered, this.options.probeMs);
    clearTimeout(probe.forget);
    if (access !== 'pending') this.waiting.delete(target);
    else probe.forget = setTimeout(() => this.drop(target), FORGOTTEN_MS);
    return access;
  }

  private drop(target: string): void {
    this.waiting.get(target)?.kill();
    this.waiting.delete(target);
  }

  stop(): void {
    for (const [target, { forget }] of this.waiting) {
      clearTimeout(forget);
      this.drop(target);
    }
  }
}

const STATES = { pending: 'waiting for permission', denied: 'denied' } as const;

/**
 * privacy_pending when one of the entries lands in a protected location that does not open in time,
 * privacy_denied when macOS refuses one, undefined otherwise (nothing protected: no probe at all).
 */
export async function privacyFailure(
  entries: string[],
  options: PrivacyOptions,
  probe = (target: string) => probeAccess(target, options),
): Promise<CommandError | undefined> {
  const reached = protectedTargets(entries, options.locations);
  const probed = await Promise.all(reached.map(async (item) => ({ ...item, access: await probe(item.target) })));
  const blocked = probed.flatMap((item) =>
    item.access === 'pending' || item.access === 'denied' ? [{ ...item, access: item.access }] : [],
  );
  if (!blocked.length) return undefined;
  const pending = blocked.some((item) => item.access === 'pending');
  const labels = [
    ...new Set(
      blocked.filter((item) => item.access === (pending ? 'pending' : 'denied')).map((item) => item.location.label),
    ),
  ].join(', ');
  const detail = blocked
    .map(
      (item) =>
        `${item.location.label}, ${STATES[item.access]}: ${item.entry === item.target ? item.target : `${item.entry} -> ${item.target}`}`,
    )
    .join('\n');
  return pending
    ? new CommandError('privacy_pending', `macOS is waiting for permission to access ${labels}`, detail)
    : new CommandError('privacy_denied', `macOS denied access to ${labels}`, detail);
}

/**
 * Before the dispatcher itself touches paths (stat, git): fails when one lands in a protected location that
 * does not open, so that a waiting prompt is reported in seconds and never blocks the main thread.
 */
export async function assertReachable(
  paths: string[],
  options: PrivacyOptions,
  probe?: (target: string) => Promise<Access>,
): Promise<void> {
  const failure = await privacyFailure(paths, options, probe);
  if (failure) throw failure;
}

export interface DeadlineOptions {
  ms: number;
  probeLeadMs: number;
  /** What the Agent reads; looked at only when the run is about to miss the deadline. */
  entries: () => string[];
  privacy: PrivacyOptions;
  /** For the agent_timeout message, e.g. "claude inspection". */
  what: string;
  /** Aborted at the deadline; whoever else aborts it (shutdown) gets the run's own error. */
  abort?: AbortController;
}

/**
 * Runs `run` under a deadline: at the deadline its signal is aborted, and a run that fails then (or reports
 * agent_timeout of its own) fails privacy_pending / privacy_denied when one of the entries does not open,
 * agent_timeout otherwise.
 */
export async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, options: DeadlineOptions): Promise<T> {
  const controller = options.abort ?? new AbortController();
  let expired = false;
  let verdict: Promise<CommandError | undefined> | undefined;
  const look = () => (verdict ??= privacyFailure(options.entries(), options.privacy).catch(() => undefined));
  const probe = setTimeout(look, Math.max(0, options.ms - options.probeLeadMs));
  const deadline = setTimeout(() => {
    expired = true;
    controller.abort();
  }, options.ms);
  try {
    return await run(controller.signal);
  } catch (error) {
    const timedOut =
      expired || (!controller.signal.aborted && error instanceof CommandError && error.code === 'agent_timeout');
    if (!timedOut) throw error;
    // A driver's own deadline can fire earlier. Snapshot the cause before the privacy probe finishes.
    const cause = expired
      ? new CommandError(
          'agent_timeout',
          `${options.what} did not finish within ${options.ms / 1000} s`,
          error instanceof CommandError ? error.detail : undefined,
        )
      : error;
    throw (await look()) ?? cause;
  } finally {
    clearTimeout(probe);
    clearTimeout(deadline);
  }
}

