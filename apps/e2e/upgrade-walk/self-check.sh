#!/bin/bash
# self-check.sh: whether the guards of the upgrade walkthrough hold on this Mac, in about a minute. Run it before the
# first walkthrough on a Mac, and after every change to run.sh, vibench.sb or broker.py. Nothing of Vibench is started or
# stopped, and no launchd is asked to do anything: a recording program stands in for launchctl.
#   check.sh        every way out of the sandbox, tried from the inside
#   probe-check.py  what broker.py refuses, writes and takes away again
#   run-check.py    what run.sh --launchd leaves behind however it ends
# One line each, and what was wrong; the whole output is in tmp/upgrade-walk/.
S=$(cd "$(dirname "$0")" && pwd -P)
OUT=$S/../../../tmp/upgrade-walk
mkdir -p "$OUT"
failed=0
try() { # name, command…
  local name=$1 out="$OUT/self-check-$1.txt"; shift
  "$@" > "$out" 2>&1 < /dev/null
  local code=$?
  # Ended before it had tried everything, it has not said how many were wrong.
  [ $code = 0 ] && grep -q '^0 wrong$' "$out" || { failed=1; code="$code !!!"; }
  echo "$name: $code, $(grep -cE '^ok |✓' "$out") right"
  grep -E '^BAD|✗|Error|run.sh: !!!' "$out"
}
try check "$S/check.sh"
try probe-check "$S/run.sh" /usr/bin/python3 "$S/probe-check.py"
try run-check /usr/bin/python3 "$S/run-check.py"
[ $failed = 0 ] && echo '0 wrong' || { echo "not all right: $OUT/self-check-*.txt"; exit 1; }
