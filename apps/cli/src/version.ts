import { readFileSync, statSync } from 'node:fs';
// By name: the bundler puts nothing else of it into the binary.
import { version } from '../package.json' with { type: 'json' };

/**
 * A semantic version (semver.org 2.0.0): 0.16.1, 0.16.0-local.202611131200, 1.0.0-nightly.20261201.2.
 * scripts/install.ts has a copy (it loads on Node from a checkout without src/); test/version.test.ts checks
 * that the two agree.
 */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

export function isVersion(text: string): boolean {
  return SEMVER.test(text);
}

/** Where the version of the binary at `executable` is kept: `<executable>.version`, one line (spec T3). */
export function sidecarPath(executable: string): string {
  return `${executable}.version`;
}

/**
 * The version of the binary at `executable`: the line in `<executable>.version` when that file holds one version,
 * otherwise `fallback`, the version compiled in from package.json. A release labels the same bytes with another
 * version (a promotion changes no byte of the binary); development, tests and installs from before 0.16.0 have
 * no such file.
 */
export function resolveVersion(executable: string, fallback: string): string {
  const path = sidecarPath(executable);
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return fallback;
  const line = readFileSync(path, 'utf8').trim();
  return isVersion(line) ? line : fallback;
}

/**
 * The version of this command line. The server says which one it hands out in X-Vibench-Cli-Version, and the
 * binary follows it, up or down (src/update.ts).
 */
export const VERSION: string = resolveVersion(process.execPath, version);

/** Running as the binary `pnpm build` makes rather than from source: only the binary replaces itself. */
export const COMPILED = import.meta.dirname.startsWith('/$bunfs/');
