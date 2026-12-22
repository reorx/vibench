import type { Config } from '../config.ts';
import { AppError } from '../errors.ts';

// The install script of a new device: the dispatcher, then the agents' command line, then pairing.
// A device paired before the command line existed runs it with --cli-only for the command line alone.
// Everything goes under the Vibench home: $VIBENCH_HOME when the user sets it, ~/.vibench otherwise. The
// script runs in the user's terminal, so the server cannot know it; pair and service install get it in
// their environment (kb/plans/2026-11-13-release-install/vibench-home.md). Next to each binary goes `<binary>.version`
// with the version its download's response header names: the binaries read their version from it, so a
// promoted release relabels the same bytes (kb/plans/2026-11-13-release-install/release-package.md, T3). The script is a
// String.raw template, so it has no ${...}: `printenv` and `case` stand in for ${VIBENCH_HOME:-...} and ${vh#~/}.
const SCRIPT = String.raw`#!/bin/sh
set -eu
# <headers file> <header name, lower case, with the colon> <binary>: writes <binary>.version, after the binary is
# in place; a header that is missing or not a version removes a stale one, and the binary says its own.
label_binary() {
  v=$(awk -v h="$2" 'tolower($1) == h {gsub("\r", "", $2); value=$2} END {print value}' "$1")
  case "$v" in
    ''|*[!0-9A-Za-z.+-]*) rm -f "$3.version" ;;
    *) printf '%s\n' "$v" > "$3.version.tmp" && mv -f "$3.version.tmp" "$3.version" ;;
  esac
}
# The agents' command line, next to the dispatcher. Non-zero, the installed one left as it is, when it cannot.
install_cli() {
  if ! curl -fsSL --connect-timeout 15 --max-time 120 -D "$work/cli-headers" -o "$work/vibench" "$server/cli/download/$platform"; then
    echo 'vibench command line download failed' >&2; return 1
  fi
  expected=$(awk 'tolower($1) == "x-vibench-sha256:" {gsub("\r", "", $2); hash=$2} END {print hash}' "$work/cli-headers") || return 1
  actual=$(shasum -a 256 "$work/vibench" | awk '{print $1}') || return 1
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    echo 'vibench command line download checksum mismatch; existing command line unchanged' >&2; return 1
  fi
  chmod 755 "$work/vibench" && mv -f "$work/vibench" "$vh/bin/vibench"
  label_binary "$work/cli-headers" x-vibench-cli-version: "$vh/bin/vibench"
}
install_dispatcher() {
  if [ "$#" -ne 1 ]; then echo 'Usage: install.sh <pairing-code> | install.sh --cli-only' >&2; exit 1; fi
  if [ "$(uname -s)" != Darwin ]; then
    echo 'Dispatcher requires macOS' >&2; exit 1
  fi
  case "$(uname -m)" in
    arm64) platform=darwin-arm64 ;;
    x86_64) platform=darwin-x64 ;;
    *) echo "Dispatcher requires macOS arm64 or x86_64" >&2; exit 1 ;;
  esac
  server=__PUBLIC_URL__
  # The Vibench home: VIBENCH_HOME when set (an absolute path, or ~/... under HOME), ~/.vibench otherwise.
  vh=$(printenv VIBENCH_HOME || true)
  case "$vh" in
    '') vh="$HOME/.vibench" ;;
    '~/'*) vh="$HOME/$(printf '%s' "$vh" | cut -c3-)" ;;
    /*) ;;
    *) echo "VIBENCH_HOME must be an absolute path or start with ~/: $vh" >&2; exit 1 ;;
  esac
  umask 077
  mkdir -p "$vh/bin"
  work=$(mktemp -d "$vh/bin/.install.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' HUP INT TERM
  if [ "$1" = --cli-only ]; then
    install_cli || exit 1
    echo "vibench command line installed at $vh/bin/vibench."
    return
  fi
  curl -fsSL --connect-timeout 15 --max-time 120 -D "$work/headers" -o "$work/dispatcher" "$server/dispatcher/download/$platform"
  expected=$(awk 'tolower($1) == "x-vibench-sha256:" {gsub("\r", "", $2); hash=$2} END {print hash}' "$work/headers")
  actual=$(shasum -a 256 "$work/dispatcher" | awk '{print $1}')
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    echo 'Dispatcher download checksum mismatch; existing installation unchanged' >&2; exit 1
  fi
  chmod 700 "$work/dispatcher"
  mv -f "$work/dispatcher" "$vh/bin/vibench-dispatcher"
  label_binary "$work/headers" x-vibench-version: "$vh/bin/vibench-dispatcher"
  install_cli || echo "The vibench command line was not installed; the dispatcher is. Install it later with: curl -fsSL '$server/dispatcher/install.sh' | sh -s -- --cli-only" >&2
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
