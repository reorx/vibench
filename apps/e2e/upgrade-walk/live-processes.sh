#!/bin/bash
# Compare this snapshot on each Mac before, during and after walk-all.sh. Keep run.sh's launchctl checks as well.
# With the C locale lstart takes five fields. Match the beginning of comm, even for paths containing spaces.
set -eo pipefail
LC_ALL=C ps -A -o pid,lstart,comm |
  awk 'index($7, "/private/tmp/vb-w3/") != 1' |
  grep -E '/\.vibench/(bin/|current/|Vibench.app/)' | sort -n
