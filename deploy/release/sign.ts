// Developer ID signatures on the package's two Bun binaries, and on the same two for an Intel Mac (brief-p3a P8,
// kb/plans/2026-11-16-privacy-consent-prompts.md): macOS keeps a privacy grant (TCC) for a launchd job's program
// by its designated requirement, which for a Developer ID signature is the identifier and the team, so the grant
// survives an upgrade. Bun's own ad-hoc signature is a hash of the bytes: every new version would ask again, and
// an unattended Mac has no one to click.
// Signed with the Hardened Runtime, a secure timestamp and entitlements.plist, which is what notarization
// (later) asks for. Node built-ins only.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { macPrograms, type DevicePlatform, type DeviceProgram } from './devices.ts';
import type { Signing } from './manifest.ts';

/** The binaries a package signs: path in the package → the code signing identifier. Fixed, so that TCC grants last. */
export const SIGNED_BINARIES: Record<string, string> = {
  'bin/vibench': 'dev.vibench.cli',
  'bin/vibench-dispatcher': 'dev.vibench.dispatcher',
  'app/Vibench.app': 'dev.vibench.host',
};
export const ENTITLEMENTS = join(import.meta.dirname, 'entitlements.plist');
export const DEFAULT_CODESIGN = '/usr/bin/codesign';

export type { Signing };

export interface SignatureInfo {
  identifier: string;
  /** The first Authority line, or 'adhoc'. */
  authority: string;
  teamId: string | null;
  runtime: boolean;
}

function codesign(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000 });
  if (result.status !== 0)
    throw new Error(`codesign ${args.join(' ')} failed: ${(result.stderr || String(result.error ?? '')).trim()}`);
  return result;
}

/** What `codesign -dv` says about the signature of `file`. */
export function readSignature(file: string, command = DEFAULT_CODESIGN): SignatureInfo {
  const text = codesign(command, ['-dv', '--verbose=2', file]).stderr;
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim();
  const team = field('TeamIdentifier');
  return {
    identifier: field('Identifier') ?? '',
    authority: /^Signature=adhoc$/m.test(text) ? 'adhoc' : (field('Authority') ?? ''),
    teamId: team && team !== 'not set' ? team : null,
    runtime: /^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b/m.test(text),
  };
}

/**
 * Signs `file` in place, with the Hardened Runtime, the entitlements and a secure timestamp, checks the signature and
 * reads it back. Without an identity it is an ad-hoc one, which has no timestamp.
 */
function signFile(
  command: string,
  file: string,
  { identity, identifier, entitlements }: { identity?: string; identifier: string; entitlements: string },
): SignatureInfo {
  codesign(command, [
    '--sign',
    identity ?? '-',
    '--force',
    ...(identity ? ['--timestamp'] : []),
    '--options',
    'runtime',
    '--entitlements',
    entitlements,
    '--identifier',
    identifier,
    file,
  ]);
  codesign(command, ['--verify', '--strict', file]);
  return readSignature(file, command);
}

/**
 * Signs the App and both Bun binaries in the package at `root` in place, then checks the signatures.
 * Without an identity they keep Bun's ad-hoc signature: it says so and returns null.
 */
export function signBinaries(
  root: string,
  identity: string | undefined,
  options: { appEntitlements?: string; codesign?: string; log?: (line: string) => void } = {},
): Signing | null {
  const command = options.codesign ?? DEFAULT_CODESIGN;
  const log = options.log ?? (() => {});
  if (!identity) {
    log(
      'warning: VIBENCH_CODESIGN_IDENTITY is not set, so the two binaries keep the ad-hoc signature Bun gave them ' +
        '(build.json signing: null). Installed with this package, a privacy grant macOS gives bin/vibench under ' +
        'launchd most likely does not survive the next version (kb/plans/2026-11-16-privacy-consent-prompts.md).',
    );
    // Only the Bun binaries arrive with a complete ad-hoc signature.
  }
  let signing: Signing | null = null;
  for (const [path, identifier] of Object.entries(SIGNED_BINARIES)) {
    const file = join(root, path);
    const app = path === 'app/Vibench.app';
    if (app && !existsSync(join(root, 'app'))) continue;
    if (!identity && !app) continue;
    const entitlements = app
      ? (options.appEntitlements ?? join(import.meta.dirname, 'app/entitlements.plist'))
      : ENTITLEMENTS;
    const info = signFile(command, file, { identity, identifier, entitlements });
    if (!identity) {
      if (info.authority !== 'adhoc') throw new Error('Expected an ad-hoc App signature');
      continue;
    }
    if (info.identifier !== identifier || !info.runtime || !info.teamId || info.authority === 'adhoc')
      throw new Error(`${path} is not signed as asked: ${JSON.stringify(info)}`);
    if (signing && (signing.identity !== info.authority || signing.teamId !== info.teamId))
      throw new Error(`the programs came out signed by different identities`);
    signing = { identity: info.authority, teamId: info.teamId };
    log(`signed ${path} as ${identifier}: ${info.authority}`);
  }
  return signing;
}

/** The Mac programs among the device programs have the identifiers of the package's own: the same two programs. */
const identifierOf = ({ path }: DeviceProgram) => SIGNED_BINARIES[`bin/${basename(path)}`]!;

/** Throws unless a Mac device program is signed like the package, whose signature is `signing`. */
function checkDevice(each: DeviceProgram, info: SignatureInfo, signing: Signing | null): void {
  const { identity, teamId } = signing ?? { identity: 'adhoc', teamId: null };
  const identifier = identifierOf(each);
  if (info.authority === identity && info.teamId === teamId && info.identifier === identifier && info.runtime) return;
  throw new Error(
    `${each.path} is signed by ${info.authority} (${info.identifier})${info.runtime ? '' : ' without the Hardened Runtime'}, ` +
      `not by ${identity} (${identifier}) like the package`,
  );
}

/**
 * Signs the Mac programs among the device programs in `dir` in place, as signBinaries signed the package, which made
 * `signing`. Without an identity they are signed ad-hoc: compiled for another processor, what Bun leaves is no valid
 * signature, and macOS starts no program without one.
 */
export function signDevices(
  dir: string,
  platforms: readonly DevicePlatform[],
  identity: string | undefined,
  signing: Signing | null,
  options: { codesign?: string; log?: (line: string) => void } = {},
): void {
  for (const each of macPrograms(platforms)) {
    const identifier = identifierOf(each);
    const info = signFile(options.codesign ?? DEFAULT_CODESIGN, join(dir, each.path), {
      identity,
      identifier,
      entitlements: ENTITLEMENTS,
    });
    checkDevice(each, info, signing);
    options.log?.(`signed ${each.path} as ${identifier}: ${info.authority}`);
  }
}

/**
 * Signs `programs` in place that go out without a package to be signed like; `fileOf` says where each is. Throws unless
 * all of them come out with the Developer ID of one team.
 */
export function signAlone(
  programs: DeviceProgram[],
  fileOf: (each: DeviceProgram) => string,
  identity: string,
  options: { codesign?: string; log?: (line: string) => void } = {},
): void {
  let signing: Signing | undefined;
  for (const each of programs) {
    const identifier = identifierOf(each);
    const command = options.codesign ?? DEFAULT_CODESIGN;
    const info = signFile(command, fileOf(each), { identity, identifier, entitlements: ENTITLEMENTS });
    if (info.authority === 'adhoc' || !info.teamId)
      throw new Error(`${each.path} came out without a Developer ID: ${JSON.stringify(info)}`);
    signing ??= { identity: info.authority, teamId: info.teamId };
    checkDevice(each, info, signing);
    options.log?.(`signed ${each.path} as ${identifier}: ${info.authority}`);
  }
}

/**
 * Throws unless the Mac programs next to a package have a valid signature that is the package's. `fileOf` says where
 * each is. Returns the authority of each.
 */
export function checkDeviceSignatures(
  platforms: readonly DevicePlatform[],
  fileOf: (each: DeviceProgram) => string,
  signing: Signing | null,
  command = DEFAULT_CODESIGN,
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const each of macPrograms(platforms)) {
    codesign(command, ['--verify', '--strict', fileOf(each)]);
    const info = readSignature(fileOf(each), command);
    checkDevice(each, info, signing);
    found[each.path] = info.authority;
  }
  return found;
}

/**
 * Throws unless all packaged programs have a valid signature (`codesign --verify --strict`) that is the one build.json
 * says: the same identity, team, identifier and the Hardened Runtime, or ad-hoc when `signing` is null.
 * Returns the authority of each.
 */
export function checkSignatures(
  root: string,
  signing: Signing | null,
  command = DEFAULT_CODESIGN,
): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [path, identifier] of Object.entries(SIGNED_BINARIES)) {
    const file = join(root, path);
    const app = path === 'app/Vibench.app';
    if (app && !existsSync(join(root, 'app'))) continue;
    codesign(command, ['--verify', '--strict', file]);
    const info = readSignature(file, command);
    const ok = signing
      ? info.authority === signing.identity &&
        info.teamId === signing.teamId &&
        info.identifier === identifier &&
        info.runtime
      : info.authority === 'adhoc';
    if (!ok)
      throw new Error(
        `${path} is signed by ${info.authority} (${info.identifier}), build.json says ${signing ? `${signing.identity} (${identifier})` : 'adhoc'}`,
      );
    found[basename(path)] = info.authority;
  }
  return found;
}
