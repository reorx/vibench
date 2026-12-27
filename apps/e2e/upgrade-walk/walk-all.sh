#!/bin/bash
# walk-all.sh [colon]: the seven scenarios of walk.sh one after another in the sandbox, from an empty host, in about four
# minutes. With `colon` the eight that begin with a version from before the colon, 9.8.0.
# Prints a line for each; the whole output is in tmp/upgrade-walk/walk-<scenario>.txt. Stops at the first that is not as
# expected or that changed live.
# When checking both Macs, take a live-processes.sh snapshot on each before starting. Compare on the same Mac
# during the walk and after cleanup (live-processes.sh | diff -u <snapshot> -). Stop on any change.
S=$(cd "$(dirname "$0")" && pwd -P)
OUT=$S/../../../tmp/upgrade-walk
[ -e /private/tmp/vb-w3 ] && { echo '/private/tmp/vb-w3 is there already'; exit 1; }
case ${1:-} in
  '') VERSION=9.9.0 SCENARIOS='install web bad killdl killrun terminal session' ;;
  colon) VERSION=9.8.0 SCENARIOS='install old oldbad colon back pi cut pihung' ;;
  *) echo 'walk-all.sh [colon]' >&2; exit 64 ;;
esac
for scenario in $SCENARIOS; do
  from=$SECONDS
  "$S/run.sh" /bin/bash "$S/walk.sh" $scenario "$VERSION" > "$OUT/walk-$scenario.txt" 2>&1
  code=$?
  echo "$(date +%T) $scenario: $code after $((SECONDS - from)) s | $(grep -c '✗\|NOT FOUND' "$OUT/walk-$scenario.txt") wrong | $(tail -1 "$OUT/walk-$scenario.txt")"
  [ $code = 0 ] || exit $code
done
echo 'all as expected'
