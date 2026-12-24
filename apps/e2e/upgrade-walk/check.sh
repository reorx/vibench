#!/bin/bash
# check.sh: every way out of the sandbox, tried from the inside (check.py). Makes the folder it tries to rename, and
# removes it. Arguments go to run.sh (--here <folder>).
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
mkdir "$HOME/.vibench-canary-dir" || exit 1
"$HERE/run.sh" "$@" /usr/bin/python3 "$HERE/check.py"
CODE=$?
rmdir "$HOME/.vibench-canary-dir" || { echo "占位目录被动过：$(ls -ld "$HOME"/.vibench-canary-dir*)"; exit 1; }
exit $CODE
