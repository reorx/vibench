// The oldest macOS Vibench is installed on. The SQLite that comes with it, 3.43.2 on macOS 15, is the oldest one the
// Server's migrations and queries have to work with (#163). The same number is in deploy/release/install.sh (before it
// downloads), Vibench.app (deploy/release/steps.ts and app/Info.plist) and the install script of a new device
// (apps/server/src/http/dispatcher-install.ts): change them together.
const OLDEST = 15;

/** Why a Mac is refused, by what `sw_vers -productVersion` printed (null: it did not answer); undefined when it is not. */
export function macosRefusal(answer: string | null): string | undefined {
  const version = answer?.trim() ?? '';
  const needs = `Vibench 需要 macOS ${OLDEST} 或更新版本`;
  const major = version.split('.')[0]!;
  if (!/^\d+$/.test(major)) return `读不出这台 Mac 的系统版本（sw_vers -productVersion 输出「${version}」），${needs}`;
  return Number(major) < OLDEST ? `${needs}，这台是 macOS ${version}` : undefined;
}
