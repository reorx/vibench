// Developer ID signatures on the package's two Bun binaries (brief-p3a P8,
// kb/plans/2026-11-16-privacy-consent-prompts.md): macOS keeps a privacy grant (TCC) for a launchd job's program
// by its designated requirement, which for a Developer ID signature is the identifier and the team, so the grant
// survives an upgrade. Bun's own ad-hoc signature is a hash of the bytes: every new version would ask again, and
// an unattended Mac has no one to click.
// Signed with the Hardened Runtime, a secure timestamp and entitlements.plist, which is what notarization
// (later) asks for. Node built-ins only.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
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
    // On arm64, Bun binaries arrive with a complete ad-hoc signature; on x86_64, `bun build --compile`
    // invalidates Bun's original signature without re-signing, so re-sign them ad-hoc here.
    if (!identity && !app && process.arch === 'arm64') continue;
    codesign(command, [
      '--sign',
      identity ?? '-',
      '--force',
      ...(identity ? ['--timestamp'] : []),
      '--options',
      'runtime',
      '--entitlements',
      app ? (options.appEntitlements ?? join(import.meta.dirname, 'app/entitlements.plist')) : ENTITLEMENTS,
      '--identifier',
      identifier,
      file,
    ]);
    codesign(command, ['--verify', '--strict', file]);
    const info = readSignature(file, command);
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
