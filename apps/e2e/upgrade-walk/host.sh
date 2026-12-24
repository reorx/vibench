#!/bin/bash
# host.sh <command…>: runs the command on the walkthrough's host, /private/tmp/vb-w3 (its own HOME, the stand-in
# launchctl). Only inside the sandbox: a whole scenario is one script given to `run.sh`, so that all its
# processes are in the same one.
if /bin/launchctl version >/dev/null 2>&1; then
  echo 'host.sh: 不在沙箱里，什么都没有运行。用同目录的 run.sh 运行' >&2
  exit 78
fi
R=/private/tmp/vb-w3
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
mkdir -p "$R/home" "$R/tmp" "$R/bin"
# With run.sh --launchd the jobs are the real launchd's (broker.py), also when the broker is gone: then nothing answers.
LAUNCHCTL=$HERE/launchctl.py; [ "${WALK_LAUNCHD:-no}" = yes ] && LAUNCHCTL=$HERE/launchctl-client.py
[ "${1:-}" = launchctl ] && { shift; set -- "$LAUNCHCTL" "$@"; }
exec env -i HOME="$R/home" USER="$USER" LOGNAME="$USER" TMPDIR="$R/tmp" LANG=en_US.UTF-8 SHELL=/bin/zsh \
  PATH="$R/bin:$R/home/.vibench/bin:/usr/bin:/bin:/usr/sbin:/sbin" SSH_TTY=none \
  VIBENCH_ALLOW_SIGNER_CHANGE=1 VIBENCH_ALLOW_TEST_PACKAGE=1 VIBENCH_LAUNCHCTL="$LAUNCHCTL" "$@"
