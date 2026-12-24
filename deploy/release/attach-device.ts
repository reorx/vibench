// The programs of one platform → a Release that is public already (device-release.ts), and what a Release still lacks.
// The checksums go last: a host counts on the platform once they are there. What the Release was published with, by its
// SHA256SUMS, is never touched. Runs in GitHub Actions with `gh` alone. Node built-ins only.
import { join } from 'node:path';
import { readDevice } from './device-release.ts';
import { attachedFiles, DEVICE_PLATFORMS, type DevicePlatform } from './devices.ts';
import { sha256File } from './manifest.ts';
import { checkTag, releaseOf, repository, SUMS, type Release } from './published.ts';
import { look, makeAgain, settled } from './shell.ts';

const versionOf = ({ tag_name }: Release) => tag_name.slice(1);

/** GitHub's digest of a file of the Release. Without one: it is not there, or an upload was cut off. */
const digestOf = (release: Release, name: string): string | undefined =>
  release.assets.find((asset) => asset.name === name && asset.state !== 'starter')?.digest;

/** The names in SHA256SUMS: the files the Release had when it became public. */
function publishedWith(release: Release): Set<string> {
  if (!digestOf(release, SUMS)) return new Set();
  const args = ['--pattern', SUMS, '--output', '-', '--repo', repository];
  const sums = look('gh', 'release', 'download', release.tag_name, ...args);
  return new Set(sums.split('\n').map((line) => line.slice(66)));
}

/** The platforms the Release has no programs for: nothing, or a part that an upload left. */
export function missingPlatforms(release: Release): DevicePlatform[] {
  let own: Set<string> | undefined;
  return DEVICE_PLATFORMS.filter((platform) => {
    const { programs, checksums } = attachedFiles(versionOf(release), platform);
    if (digestOf(release, checksums)) return false;
    if (!programs.every((name) => digestOf(release, name))) return true;
    const names = (own ??= publishedWith(release));
    return !programs.every((name) => names.has(name));
  });
}

/** The public Release of the version. */
export function publicOf(version: string): Release {
  const release = releaseOf('v' + version);
  if (!release || release.draft) throw Error(`v${version} 没有公开的 Release`);
  return release;
}

export function checkOpen(release: Release): void {
  if (release.immutable)
    throw Error(
      `${release.tag_name} 已经锁定，GitHub 不让再附加文件。仓库的「公开后锁定 Release」要关着：deploy/release/ci/settings.ts`,
    );
}

/** Attaches what is in `dir`. A platform that is complete stays as it is; of a part, what is right stays. */
export function attachDevice(dir: string): { version: string; platform: DevicePlatform; attached: boolean } {
  const { version, platform, build, unsigned } = readDevice(dir);
  if (unsigned) throw Error(`${platform} 的程序还没有签名，不能附加`);
  const { programs, checksums } = attachedFiles(version, platform);
  const release = publicOf(version);
  if (release.prerelease) throw Error(`v${version} 撤回了，不附加`);
  checkTag(release.tag_name, build);
  if (!missingPlatforms(release).includes(platform)) return { version, platform, attached: false };
  checkOpen(release);

  const isRight = (now: Release, name: string) => digestOf(now, name) === 'sha256:' + sha256File(join(dir, name));
  const put = (names: string[]) => {
    // With --clobber a file of that name, whole or cut off, makes way.
    for (const name of names.filter((each) => !isRight(release, each)))
      makeAgain('gh', 'release', 'upload', release.tag_name, join(dir, name), '--clobber', '--repo', repository);
    settled(() => {
      const wrong = names.filter((each) => !isRight(publicOf(version), each));
      if (wrong.length) throw Error(`GitHub 记的摘要和传上去的不符：${wrong.join('、')}`);
    });
  };
  put(programs);
  put([checksums]);
  return { version, platform, attached: true };
}
