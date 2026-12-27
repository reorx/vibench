#!/bin/bash
# Feed the same ps snapshot with and without the walkthrough. Only its own processes may disappear.
set -eu
cd "$(dirname "$0")"
ps() {
  local root
  for root in "$@"; do
    printf ' 9480 Sat Dec 26 11:09:03 2026     %s/.vibench/bin/vibench\n' "$root"
    printf ' 9483 Sat Dec 26 11:09:03 2026     %s/.vibench/current/bin/vibench\n' "$root"
    printf '15809 Sat Dec 26 11:10:59 2026     %s/.vibench/Vibench.app/Contents/MacOS/Vibench\n' "$root"
  done
}
roots=(/Users/kk /private/tmp/vb-w30/home /other/private/tmp/vb-w3/home "/Users/a /private/tmp/vb-w3/home")
RANDOM=173
for i in {1..30}; do roots+=("/private/tmp/vb-w3-$RANDOM/home"); done
expected=$(ps "${roots[@]}" | sort -n)
snapshot=$(ps "${roots[@]}" /private/tmp/vb-w3/home /private/tmp/vb-w3/sub/home)
ps() { echo "$snapshot"; }
actual=$(source ./live-processes.sh)
diff -u <(echo "$expected") <(echo "$actual")
