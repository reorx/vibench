#!/bin/bash
# walk-all.sh: the seven scenarios of walk.sh one after another in the sandbox, from an empty host, in about four minutes.
# Prints a line for each; the whole output is in tmp/upgrade-walk/walk-<scenario>.txt. Stops at the first that is not as
# expected or that changed live.
S=$(cd "$(dirname "$0")" && pwd -P)
OUT=$S/../../../tmp/upgrade-walk
[ -e /private/tmp/vb-w3 ] && { echo '/private/tmp/vb-w3 is there already'; exit 1; }
for scenario in install web bad killdl killrun terminal session; do
  from=$SECONDS
  "$S/run.sh" /bin/bash "$S/walk.sh" $scenario > "$OUT/walk-$scenario.txt" 2>&1
  code=$?
  echo "$(date +%T) $scenario: $code after $((SECONDS - from)) s | $(grep -c '✗\|NOT FOUND' "$OUT/walk-$scenario.txt") wrong | $(tail -1 "$OUT/walk-$scenario.txt")"
  [ $code = 0 ] || exit $code
done
echo 'all as expected'
