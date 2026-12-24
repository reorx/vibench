// What .github/workflows/devices.yml runs besides `pnpm release device`:
//   node deploy/release/ci/devices.ts plan [v]X.Y.Z   which platforms that public version still lacks (output `platforms`)
//   node deploy/release/ci/devices.ts sign <DIR>      an Intel Mac's programs, with VIBENCH_CODESIGN_IDENTITY
//   node deploy/release/ci/devices.ts attach <DIR>    the programs of one platform to the Release
// Node built-ins and `gh` only.
import { attachDevice, checkOpen, missingPlatforms, publicOf } from '../attach-device.ts';
import { signDevice } from '../device-release.ts';
import { runScript, summarize } from '../outputs.ts';
import { isStable } from '../published.ts';
import { INTEL } from '../try-programs.ts';

/** Only a run on the version's tag gets the certificate: the environment `signing` lets in nothing else. */
function signable(version: string): boolean {
  return process.env.GITHUB_REF === 'refs/tags/v' + version;
}

function plan(name: string) {
  const version = name.replace(/^v/, '');
  const nothing = (why: string) => {
    summarize(`${name}：${why}，没有要打的\n`);
    return { version, platforms: '' };
  };
  if (!isStable(version)) return nothing('不是稳定版');
  const release = publicOf(version);
  if (release.prerelease) return nothing('已经撤回，或者是预发布');
  const missing = missingPlatforms(release);
  if (!missing.length) return nothing('每个平台的程序都有了');
  checkOpen(release);
  const platforms = missing.filter((platform) => platform !== INTEL || signable(version));
  if (platforms.length < missing.length)
    console.error(
      `::warning::Intel Mac 的程序要从标签运行才能签名，这次不打它：gh workflow run devices.yml --ref v${version} -f version=${version}`,
    );
  summarize(`${name} 还缺 ${missing.join('、')}，这次打 ${platforms.join('、') || '（没有）'}\n`);
  return { version, platforms: platforms.join(' ') };
}

function attach(dir: string) {
  const result = attachDevice(dir);
  summarize(`${result.version} 的 ${result.platform} 程序${result.attached ? '已附加' : '本来就有，没有改动'}\n`);
  return result;
}

function sign(dir: string) {
  const { VIBENCH_CODESIGN_IDENTITY: signIdentity, VIBENCH_CODESIGN: codesign } = process.env;
  return signDevice(dir, { signIdentity, codesign: codesign || undefined, log: console.error });
}

const commands = { plan, sign, attach };

if (import.meta.main)
  await runScript(() => {
    const [name, argument] = process.argv.slice(2);
    if (!Object.hasOwn(commands, name ?? '') || !argument) throw Error('用法：devices.ts plan X.Y.Z | sign DIR | attach DIR');
    return commands[name as keyof typeof commands](argument);
  });
