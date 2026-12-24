import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';

// The install script of a new device, a Mac or a Linux machine: the dispatcher and the agents' command line for its
// platform, then pairing. A device paired before the command line existed runs it with --cli-only for the command line
// alone. Everything goes under the Vibench home: $VIBENCH_HOME when the user sets it, ~/.vibench otherwise. The
// script runs in the user's terminal, so the server cannot know it; pair and service install get it in
// their environment (kb/plans/2026-11-13-release-install/vibench-home.md). Next to each binary goes `<binary>.version`
// with the version its download's response header names: the binaries read their version from it, so a
// promoted release relabels the same bytes (kb/plans/2026-11-13-release-install/release-package.md, T3).
//
// This server sends the programs of its own platform and redirects to GitHub for the others (device-programs.ts).
// Version and checksum are its own word: the first answer that has them. Whatever the file's own host says comes later
// and does not count. What a Linux machine must have is checked before anything is written
// (kb/plans/2026-12-22-device-pack.md, L6, L7).
//
// The script is a String.raw template, so it has no ${...}: `printenv`, `cut` and `case` stand in for
// ${VIBENCH_HOME:-...} and ${vh#~/}.
const SCRIPT = String.raw`#!/bin/sh
set -eu
# <headers file> <header name, lower case, with the colon>: its value the first time it comes, which is this host's.
header() {
  awk -v h="$2" 'tolower($1) == h && !found {gsub("\r", "", $2); print $2; found=1}' "$1"
}
# <headers file> <header name> <binary>: writes <binary>.version, after the binary is in place; a header that is
# missing or not a version removes a stale one, and the binary says its own.
label_binary() {
  v=$(header "$1" "$2")
  case "$v" in
    ''|*[!0-9A-Za-z.+-]*) rm -f "$3.version" ;;
    *) printf '%s\n' "$v" > "$3.version.tmp" && mv -f "$3.version.tmp" "$3.version" ;;
  esac
}
sha256_of() {
  case "$platform" in
    darwin-*) shasum -a 256 "$1" | awk '{print $1}' ;;
    *) sha256sum < "$1" | awk '{print $1}' ;;
  esac
}
# <program> <path on the host> <headers file> <file>: downloads and checks one program; non-zero when it cannot. Given
# up when nothing arrives for 30 seconds, however slow the link is.
fetch() {
  # A host on this machine (a test, a tunnel) may redirect to this machine; any other only to HTTPS.
  case "$server" in
    http://127.0.0.1:*|http://localhost:*) onward='=http,https' ;;
    *) onward='=https' ;;
  esac
  if ! curl -fsSL --proto-redir "$onward" --max-redirs 5 --connect-timeout 15 --speed-limit 1 --speed-time 30 -D "$3" -o "$4" "$server$2"; then
    echo "$1 download failed" >&2
    location=$(header "$3" location: 2>/dev/null) || location=
    if [ -n "$location" ]; then
      echo "It is published at $location" >&2
      echo 'This device must be able to reach GitHub. Behind a proxy, set HTTPS_PROXY and run the command again.' >&2
    fi
    return 1
  fi
  expected=$(header "$3" x-vibench-sha256:) || return 1
  actual=$(sha256_of "$4") || return 1
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    echo "$1 download checksum mismatch; what is installed stays as it is" >&2; return 1
  fi
}
fetch_cli() {
  fetch 'vibench command line' "/cli/download/$platform" "$work/cli-headers" "$work/vibench"
}
# The agents' command line, next to the dispatcher.
place_cli() {
  chmod 755 "$work/vibench" && mv -f "$work/vibench" "$vh/bin/vibench"
  label_binary "$work/cli-headers" x-vibench-cli-version: "$vh/bin/vibench"
}
check_macos() {
  macos=$(sw_vers -productVersion) || macos=
  major=$(printf '%s' "$macos" | cut -d. -f1)
  case "$major" in
    ''|*[!0-9]*) echo "Vibench requires macOS 15 or later; could not read the version of this Mac (sw_vers -productVersion: \"$macos\")" >&2; exit 1 ;;
  esac
  if [ "$major" -lt 15 ]; then
    echo "Vibench requires macOS 15 or later; this Mac runs macOS $macos" >&2; exit 1
  fi
}
# <--cli-only or the code>
check_linux() {
  if [ "$(id -u)" -eq 0 ]; then
    cat >&2 <<'END'
Vibench does not run as root: its agents work without asking for permission, and Claude Code refuses to do so as root.
Create an ordinary user as root:
  useradd --create-home --shell /bin/bash vibench
  loginctl enable-linger vibench
  install -d -m 700 -o vibench -g vibench /home/vibench/.ssh
  install -m 600 -o vibench -g vibench ~/.ssh/authorized_keys /home/vibench/.ssh/authorized_keys
Then log in as that user over ssh (not with su) and run this command again. Install and log in to the agents
(Claude Code, Codex) as the same user.
END
    exit 1
  fi
  if ! uname -r | awk -F'[.-]' '{exit !($1 > 5 || ($1 == 5 && $2 >= 1))}'; then
    echo "Vibench requires Linux 5.1 or later; this machine runs $(uname -r)" >&2; exit 1
  fi
  if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1; then
    echo 'Vibench requires a Linux with glibc (Ubuntu, Debian, Fedora and the like); Alpine and others with musl are not supported' >&2; exit 1
  fi
  missing=
  for tool in git rsync curl getent sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
  done
  for tool in /bin/kill /usr/bin/curl /usr/bin/ssh /usr/bin/ssh-keygen /usr/bin/find /usr/bin/du; do
    [ -x "$tool" ] || missing="$missing $tool"
  done
  if [ -n "$missing" ]; then
    echo "Vibench needs these tools, which are missing here:$missing" >&2
    echo 'On Ubuntu and Debian: sudo apt install git openssh-client rsync curl procps' >&2
    exit 1
  fi
  [ "$1" != --cli-only ] || return 0
  # su and sudo leave it out, though the user's systemd may well be running.
  if [ -z "$(printenv XDG_RUNTIME_DIR || true)" ]; then
    XDG_RUNTIME_DIR="/run/user/$(id -u)"; export XDG_RUNTIME_DIR
  fi
  if ! systemctl --version 2>/dev/null | awk 'NR == 1 {ok = $2 + 0 >= 240} END {exit !ok}'; then
    echo 'Vibench runs in the background as a systemd user service and requires systemd 240 or later; this machine has none' >&2; exit 1
  fi
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    echo "systemd does not run services for the user $(id -un). Log in as this user directly over ssh, not with su or sudo, and run this command again." >&2; exit 1
  fi
}
# <path on the host>: before anything is written, whether this host has the program for this platform.
check_available() {
  status=$(curl -sS -I -o /dev/null -w '%{http_code}' --connect-timeout 15 --max-time 60 "$server$1") || {
    echo "Cannot reach the Vibench host at $server" >&2; exit 1
  }
  case "$status" in 2??|3??) return 0 ;; esac
  reason=$(curl -sS --connect-timeout 15 --max-time 60 "$server$1" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p') || reason=
  echo "The Vibench host cannot provide the programs for $platform (HTTP $status). $reason" >&2
  echo 'Nothing was installed.' >&2; exit 1
}
install_dispatcher() {
  if [ "$#" -ne 1 ]; then echo 'Usage: install.sh <pairing-code> | install.sh --cli-only' >&2; exit 1; fi
  server=__PUBLIC_URL__
  case "$(uname -s) $(uname -m)" in
    'Darwin arm64') platform=darwin-arm64; check_macos ;;
    'Darwin x86_64')
      # Apple silicon says so too, in a terminal under Rosetta. An Intel Mac has no such setting.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then platform=darwin-arm64; else platform=darwin-x64; fi
      check_macos ;;
    'Linux x86_64') platform=linux-x64; check_linux "$1" ;;
    'Linux aarch64'|'Linux arm64') platform=linux-arm64; check_linux "$1" ;;
    *) echo "Vibench runs on Macs and on 64-bit Linux (x86_64, arm64); this machine is $(uname -s) $(uname -m)" >&2; exit 1 ;;
  esac
  # The Vibench home: VIBENCH_HOME when set (an absolute path, or ~/... under HOME), ~/.vibench otherwise.
  vh=$(printenv VIBENCH_HOME || true)
  case "$vh" in
    '') vh="$HOME/.vibench" ;;
    '~/'*) vh="$HOME/$(printf '%s' "$vh" | cut -c3-)" ;;
    /*) ;;
    *) echo "VIBENCH_HOME must be an absolute path or start with ~/: $vh" >&2; exit 1 ;;
  esac
  if [ "$platform" != darwin-arm64 ]; then
    [ "$1" = --cli-only ] || check_available "/dispatcher/download/$platform"
    check_available "/cli/download/$platform"
    echo "Downloading Vibench for $platform..."
  fi
  umask 077
  mkdir -p "$vh/bin"
  work=$(mktemp -d "$vh/bin/.install.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  if [ "$1" = --cli-only ]; then
    fetch_cli || exit 1
    place_cli
    echo "vibench command line installed at $vh/bin/vibench."
    return
  fi
  fetch Dispatcher "/dispatcher/download/$platform" "$work/headers" "$work/dispatcher" || exit 1
  # A host always has the two programs of its own platform side by side: a Mac goes on without the command line. For
  # another platform a missing one is a failed download.
  cli=ready
  fetch_cli || cli=
  if [ -z "$cli" ] && [ "$platform" != darwin-arm64 ]; then echo 'Nothing was installed.' >&2; exit 1; fi
  chmod 700 "$work/dispatcher"
  mv -f "$work/dispatcher" "$vh/bin/vibench-dispatcher"
  label_binary "$work/headers" x-vibench-version: "$vh/bin/vibench-dispatcher"
  if [ -n "$cli" ]; then
    place_cli
  else
    echo "The vibench command line was not installed; the dispatcher is. Install it later with: curl -fsSL '$server/dispatcher/install.sh' | sh -s -- --cli-only" >&2
  fi
  VIBENCH_HOME="$vh" "$vh/bin/vibench-dispatcher" pair --server "$server" --code "$1"
  VIBENCH_HOME="$vh" "$vh/bin/vibench-dispatcher" service install
  echo "Vibench Dispatcher installed. Check the device page and $vh/logs/dispatcher.stderr.log."
}
install_dispatcher "$@"
`;

export function installDispatcher(config: Config): Response {
  if (!config.publicUrl) throw new AppError(503, 'public_url_missing', '请先配置 VIBENCH_PUBLIC_URL');
  const quoted = "'" + config.publicUrl.replace(/\/$/, '').replaceAll("'", "'\\''") + "'";
  return new Response(
    SCRIPT.replace('__PUBLIC_URL__', () => quoted),
    {
      headers: { 'Content-Type': 'text/x-shellscript; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );
}
