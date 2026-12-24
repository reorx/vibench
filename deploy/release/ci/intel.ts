// node deploy/release/ci/intel.ts <compiled DIR>, in the release workflow on GitHub's Mac with an Intel processor,
// before anything is packed: tries the two programs for such a Mac (../try-programs.ts). When they do not run it ends with
// status 1 and the output `reason`, and the package is made without them.
// Node built-ins only.
import { spawnSync } from 'node:child_process';
import { checkCompiled } from '../devices.ts';
import { report, runScript, summarize } from '../outputs.ts';
import { INTEL, inOneLine, plainEnv, tryPrograms } from '../try-programs.ts';
import { readUnsigned, unsignedDevices } from '../unsigned.ts';

/**
 * Whether the Dispatcher's permission probe answers, which asks macOS through bun:ffi. Only written down: what macOS
 * lets a program ask on a machine nobody is logged in to is not known, and it says nothing about the program.
 */
function probe([command, ...args]: string[]): void {
  const result = spawnSync(command, [...args, 'permission-probe'], {
    input: '{"op":"check"}\n',
    encoding: 'utf8',
    env: plainEnv(),
    timeout: 60_000,
  });
  try {
    JSON.parse(result.stdout);
  } catch {
    const why = inOneLine(`${result.error?.message ?? `exit ${result.status}`} ${result.stderr ?? ''}`);
    console.log(`::warning::Intel Mac 的 Dispatcher 权限探测没有结果，不影响这一版带不带它：${why}`);
  }
}

async function intel(compiled: string): Promise<object> {
  const devices = unsignedDevices(compiled);
  checkCompiled(readUnsigned(compiled).devices, devices);
  const tried = await tryPrograms(devices, INTEL, {
    codesign: process.env.VIBENCH_CODESIGN || undefined,
    arch: process.env.VIBENCH_ARCH || undefined,
    then: probe,
  });
  if (tried.result !== 'passed') {
    report({ reason: inOneLine(tried.reason) });
    throw new Error(tried.reason);
  }
  summarize('Intel Mac 的设备程序在这台 Intel 芯片的机器上通过了检查，这一版带上它。\n');
  return { result: tried.result };
}

if (import.meta.main) await runScript(() => intel(process.argv[2]!));
