#!/bin/bash
# run.sh [--here <folder>] [--launchd] <command…>: runs the command in the sandbox of vibench.sb, on a clean environment
# with a temporary HOME. It refuses to start when launchctl can still be executed in there. Before and after it notes
# the processes of live's two services as launchd names them, and ends with 90 when one of them changed.
# --here, for the test machine: the environment stays as it is, and <folder> is the one that may be written instead of
# this worktree.
# --launchd: the walkthrough's jobs are run by the real launchd, under the labels dev.vibench.p3a-probe.* alone and in
# this same sandbox; broker.py says how, and refuses anywhere but on the test machine. Only after the user agreed to it.
# Whoever changes this file, vibench.sb or broker.py runs self-check.sh and has another agent read it.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
WORKTREE=$(cd "$HERE/../../.." && pwd -P)
ACCOUNT=$(/usr/bin/id -P | cut -d: -f9)
HERE_ENV=no
[ "${1:-}" = --here ] && { WORKTREE=$(cd "$2" && pwd -P) || exit 64; HERE_ENV=yes; shift 2; }
LAUNCHD=no
[ "${1:-}" = --launchd ] && { LAUNCHD=yes; shift; }
# Never a folder that has live's in it.
case "$ACCOUNT/.vibench/" in "$WORKTREE"/*) echo "run.sh: 不能放行 $WORKTREE" >&2; exit 64 ;; esac
[ $# -gt 0 ] || { echo "run.sh <command…>" >&2; exit 64; }

live() {
  for name in server dispatcher; do
    /bin/launchctl print "gui/$(id -u)/com.vibench.$name" 2>/dev/null |
      awk -v name="$name" -F' = ' '/^\t(path|pid|runs) = /{gsub(/\t/, "", $1); printf "%s.%s=%s ", name, $1, $2}'
  done
}

PROFILE=$(mktemp /private/tmp/vb-sbx-profile.XXXXXX)
HOME_THERE=$(mktemp -d /private/tmp/vb-sbx-home.XXXXXX)
trap 'rm -rf "${HOME_THERE:?}"; rm -f "${PROFILE:?}"' EXIT
cp "$HERE/vibench.sb" "$PROFILE"
# Every port somebody listens on now: live's, dev's, process-compose, which would run a command for anyone.
# netstat names those of root too. The ports by which the outside world is reached are closed on this Mac only.
PORTS=$(/usr/sbin/netstat -an -p tcp | awk '$6 == "LISTEN" {n = split($4, a, "."); print a[n]}' | sort -un)
export WALK_PORTS=$(echo $PORTS)
[ -n "$PORTS" ] || { echo "run.sh: 查不出在监听的端口，什么都没有运行" >&2; exit 91; }
for port in $PORTS; do
  case $port in 53 | 80 | 443) where=localhost ;; *) where='*' ;; esac
  echo "(deny network-outbound (remote ip \"$where:$port\"))" >> "$PROFILE"
done
# Nor is a folder above this one moved away, to put another in its place.
dir=$HERE
while [ "$dir" != / ]; do dir=$(dirname "$dir"); echo "(deny file-write* (literal \"$dir\"))" >> "$PROFILE"; done
chmod 400 "$PROFILE"

inside() {
  /usr/bin/sandbox-exec -D ACCOUNT="$ACCOUNT" -D WORKTREE="$WORKTREE" -D SANDBOX="$HERE" -f "$PROFILE" "$@"
}
# `version` changes nothing: it only tells whether the program can be started.
if inside /bin/launchctl version >/dev/null 2>&1 || ! inside /usr/bin/true; then
  echo "run.sh: 沙箱没有生效，什么都没有运行" >&2
  exit 91
fi

BEFORE=$(live)
echo "run.sh: live 之前 $BEFORE" >&2
BROKER='' COMMAND=''
# Not the shell's own echo: with `| tee`, Ctrl-C ends the one that reads this as well. The shell would end at its first
# line, or, told to ignore that, find the line that nobody took in the next $(…), and live would seem to have changed.
say() { /bin/echo "run.sh: $*" >&2; }
finish() { # exit code
  local code=$1 after
  trap '' INT TERM HUP
  if [ -n "$BROKER" ]; then
    # The profile stays until the broker has booted its jobs out: launchd starts them with it.
    exec 9>&-
    wait "$BROKER" || code=92
    tail -1 "$HERE/broker.log" >&2
  fi
  after=$(live)
  if [ "$BEFORE" != "$after" ]; then
    say "!!! live 的服务变了 !!! 之后 $after"
    exit 90
  fi
  say "live 没有变；退出码 $code"
  exit "$code"
}
# Only with --launchd: first the command and what it started, 20 s at most, then the jobs.
interrupted() {
  trap '' INT TERM HUP
  say '收到结束信号，先停沙箱里的命令，再清掉探针任务'
  if [ -n "$COMMAND" ]; then
    kill -TERM -- "-$COMMAND" 2> /dev/null
    for _ in $(seq 100); do kill -0 -- "-$COMMAND" 2> /dev/null || break; sleep 0.2; done
    kill -KILL -- "-$COMMAND" 2> /dev/null
  fi
  finish 143
}
if [ $LAUNCHD = yes ]; then
  trap interrupted INT TERM HUP
  # It ends, and takes its jobs along, when this end of the pipe is closed: also when this script is killed.
  HOLD=$(mktemp -u /private/tmp/vb-sbx-hold.XXXXXX); mkfifo "$HOLD"
  "$HERE/broker.py" "$PROFILE" "$ACCOUNT" "$WORKTREE" < "$HOLD" > "$HERE/broker.log" 2>&1 &
  BROKER=$!
  exec 9> "$HOLD"; rm -f "${HOLD:?}"
  for _ in $(seq 50); do grep -q '^ready' "$HERE/broker.log" && break; sleep 0.1; done
  grep -q '^ready' "$HERE/broker.log" || { cat "$HERE/broker.log" >&2; finish 91; }
fi
pinned() { sed -n "s/^$1 = \"\(.*\)\"\$/\1/p" "$HERE/../../../mise.toml"; }
NODE=$ACCOUNT/.local/share/mise/installs/node/$(pinned node)/bin
BUN=$ACCOUNT/.local/share/mise/installs/bun/$(pinned bun)/bin
command_inside() {
  if [ $HERE_ENV = yes ]; then
    inside "$@" < /dev/null 9>&-
  else
    inside /usr/bin/env -i HOME="$HOME_THERE" USER="$USER" LOGNAME="$USER" TMPDIR="$TMPDIR" LANG=en_US.UTF-8 \
    SHELL=/bin/zsh TERM=dumb PATH="$BUN:$NODE:/usr/bin:/bin:/usr/sbin:/sbin" \
    WALK_PORTS="$WALK_PORTS" WALK_LAUNCHD=$LAUNCHD "$@" < /dev/null 9>&-
  fi
}
if [ $LAUNCHD = yes ]; then
  # In a process group of its own, and waited for: a signal is dealt with at once and reaches all of it. It outlives a
  # killed run.sh: that must not keep the pipe open, which tells the broker.
  set -m
  command_inside "$@" 9>&- &
  COMMAND=$!
  set +m
  wait "$COMMAND"
else
  command_inside "$@"
fi
finish $?
