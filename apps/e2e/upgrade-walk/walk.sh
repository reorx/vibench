#!/bin/bash
# walk.sh <scenario>: one scenario of the upgrade walkthrough on the temporary host /private/tmp/vb-w3: an update by the
# same interfaces the web uses. Only as `run.sh [--launchd] /bin/bash <this file> <scenario>`: host.sh and launchctl.py
# refuse to work outside of the sandbox. Every scenario starts the host's two services and the package site, and stops
# them again; the data stays for the next one. In this order, about a minute each:
#   install   9.9.0, one session that was told a word
#   web       check, 10 downloads at once, services untouched, nothing left running; both services stopped and started
#             (what a login does): still ready. 10 restarts at once in the middle of a turn → 9.9.1, the session goes on
#   bad       9.9.2, whose Dispatcher ends after it migrated the sessions: back to 9.9.1 by itself
#   killdl    the updater killed while it downloads 9.9.3: nothing has changed; then once more, 20 s without a network
#   killrun   restart into 9.9.3, the updater killed while it starts: back to 9.9.1 by itself
#   terminal  `vibench upgrade` at a terminal that is closed once the restart has begun → 9.9.3
#   session   `vibench upgrade --from` by a session's agent, which the update ends → 9.9.4
#   probe     the short one for --launchd: download, restart, killed while it starts, back; then through → next version
#   open      after `install`, for a browser outside of the sandbox: the host stays up at http://127.0.0.1:51980 (probe,
#             walk-password-1) until it is told to stop, a line at a time: echo 'offer 9.9.1' > /private/tmp/vb-w3/tell
#               offer <version|none>       what there is to download from now on
#               rate <bytes/s|0>           how fast; 0 is as fast as it goes
#               down <seconds>             no network to the packages for so long
#               kill                       kill -9 of the updater
#               relogin                    both services stopped and started, as at a login
#               vibench <arguments>        in the background, as at a terminal: vibench upgrade --yes
#               stop
set -u
S=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=/private/tmp/vb-w3
H=$R/home/.vibench
PLISTS=$R/home/Library/LaunchAgents
PACKAGES=$S/../../../tmp/upgrade-walk/packages
package() { echo "$PACKAGES/vibench-$1-darwin-arm64.tar.gz"; }
host() { "$S/host.sh" "$@"; }
/bin/launchctl version > /dev/null 2>&1 && { echo 'walk.sh: 不在沙箱里，什么都没有运行' >&2; exit 78; }

FAILED=0
check() { # what, command…
  local what=$1; shift
  if "$@" > /dev/null 2>&1; then echo "  ✓ $what"; else echo "  ✗ $what"; FAILED=1; fi
}
must() { "$@" || FAILED=1; }
until_true() { # seconds, command…
  local end=$((SECONDS + $1)); shift
  while ! "$@" > /dev/null 2>&1; do [ $SECONDS -ge $end ] && return 1; sleep 0.05; done
}
walk() { node "$S/walk.mjs" "$@"; }
site() { node "$S/site.mjs" "$@"; }
is_current() { [ "$(basename "$(readlink "$H/current")")" = "$1" ]; }
gone() { [ ! -e "$1" ]; }
in_phase() { grep -q "\"phase\": *\"$1\"" "$H/run/upgrade.json"; }
answers() { host /usr/bin/curl -fsS -m 2 http://127.0.0.1:51979/api/version | grep -q apiVersion && gone "$H/run/upgrade.json"; }
job() { host launchctl print "gui/0/com.vibench.$1" 2> /dev/null; } # server|dispatcher|updater
pid_of() { job "$1" | sed -n 's/^.pid = //p'; }
runs_of() { job "$1" | sed -n 's/^.runs = //p'; }
services() { echo "$(pid_of server) $(pid_of dispatcher)"; }
same_services() { [ "$(services)" = "$1" ]; }
no_updater() { [ -z "$(pid_of updater)" ] && ! /bin/ps -axo command= | grep -F "$R/" | grep -F __update | grep -qvF 'grep -F'; }
ready_whole() { [ -f "$H/versions/.ready/ready.json" ] && [ -x "$H/versions/.ready/package/bin/vibench" ]; }
tidy() { gone "$H/versions/.ready" && [ -z "$(ls -d "$H"/run/download-* "$H"/run/precheck-* "$H"/versions/.incoming* 2> /dev/null)" ]; }

start() {
  for name in server dispatcher; do host launchctl bootstrap gui/0 "$PLISTS/com.vibench.$name.plist" || true; done
  until_true 40 answers || { echo 'the host does not answer'; tail -5 "$H/logs/server.log"; FAILED=1; }
  must walk online 40
}
stop_jobs() {
  for name in updater dispatcher server; do host launchctl bootout "gui/0/com.vibench.$name" 2> /dev/null; done
  until_true 30 eval '! job server && ! job dispatcher && ! job updater'
}
stop() {
  rm -f "$R/tell"
  # What `open` was told to run, each a process group: first, so that it loads no job after they are gone.
  local group; for group in $TOLD; do kill -TERM -- "-$group" 2> /dev/null; done
  for group in $TOLD; do until_true 10 eval "! kill -0 -- -$group" || kill -KILL -- "-$group"; done
  stop_jobs
  [ -n "${SITE:-}" ] && kill "$SITE" && wait "$SITE" 2> /dev/null
  # Whatever still runs a program of this host, by its path: only looked at, never signalled.
  local left; left=$(/bin/ps -axo pid=,command= | grep -F "$R/" | grep -vF "grep -F" | grep -vF "$S" | grep -vF shell-snapshots)
  [ -z "$left" ] && echo '  ✓ nothing of the host still runs' || { echo '  ✗ still running:'; echo "$left"; FAILED=1; }
}
serve() { # version
  node "$S/site.mjs" >> "$R/site.log" 2>&1 &
  SITE=$!
  until_true 5 site offer "$1" || { echo '  ✗ the package site does not answer'; FAILED=1; }
}
watch() { node "$S/watch.mjs" 120 > "$R/$SCENARIO-watch.txt" 2>&1 & WATCH=$!; }
watched() { kill "$WATCH"; wait "$WATCH" 2> /dev/null; cat "$R/$SCENARIO-watch.txt"; }
kill_updater() { # launchd is asked, which knows which process it is
  RUNS=$(runs_of updater)
  must host launchctl kill SIGKILL gui/0/com.vibench.updater
  echo "  kill -9 of the updater, which had been started $RUNS time(s)"
}
started_again() { until_true 15 eval '[ "$(runs_of updater)" -gt "$RUNS" ]'; }
settled() { # version, what the page says, seconds
  must walk update until "$2" "$3"
  check "runs $1" is_current "$1"
  check 'no unfinished change' gone "$H/run/upgrade.json"
  must walk online 40
  check 'no updater runs' until_true 5 no_updater
}
download() { # version, how many times at once
  local before; before=$(services)
  must walk update check
  must walk update download "$1" "$2"
  must walk update until "ready $1 .*succeeded" 60
  check 'both services are the same processes' same_services "$before"
  check 'no updater runs' until_true 5 no_updater
  check '.ready is whole' ready_whole
}

SCENARIO=${1:-}
TOLD=''
# PIPE: with `| tee`, Ctrl-C ends the one that reads this too, and the first line said would end this shell.
interrupted() { trap '' INT TERM HUP PIPE; /bin/echo "== $SCENARIO: interrupted"; stop; exit 143; }
trap interrupted INT TERM HUP
case $SCENARIO in
  install)
    [ -e "$H" ] && { echo "$R is not empty"; exit 1; }
    mkdir -p "$R/bin" "$R/project" "$R/tmp" "$H/run" "$PLISTS"
    # Neither the node of this Mac nor the account's folder is the same everywhere.
    { echo "#!$(command -v node)"; tail -n +2 "$S/fake-claude.mjs"; } > "$R/bin/claude"; chmod +x "$R/bin/claude"
    ACCOUNT=$(/usr/bin/id -P | cut -d: -f9)
    [ -x "$ACCOUNT/.local/bin/uv" ] && ln -sf "$ACCOUNT/.local/bin/uv" "$R/bin/uv"
    host claude --version
    host sh "$S/../../../deploy/release/install.sh" --package "$(package 9.9.0)" --no-setup 2>&1 | tail -4
    printf 'version = 1\n[server]\nport = 51979\nweb_port = 51980\n[update]\nmanifest_url = "http://127.0.0.1:51981/release.json"\n' > "$H/config.toml"
    chmod 600 "$H/config.toml"
    echo '{"portless":"declined"}' > "$H/run/setup.json"
    serve none
    printf 'probe\nwalk-password-1\nwalk-password-1\n3\n' | host vibench setup --claude-proxy none 2>&1 | tail -30
    host git config --global user.name probe; host git config --global user.email probe@example.invalid
    (cd "$R/project" && host git init -q -b main . && echo '# probe' > README.md && host git add README.md && host git commit -qm init)
    until_true 40 answers
    must walk start '记住 蓝鲸'
    walk update
    ;;
  web)
    serve 9.9.1; start
    download 9.9.1 10
    echo '--- both services stopped and started, as at a login'
    stop_jobs; start
    must walk update until 'current 9.9.0 .*ready 9.9.1' 10
    check 'still runs 9.9.0' is_current 9.9.0
    echo '--- restart, in the middle of a turn'
    must walk post '慢 60'
    must walk until 'sleep 60' 10
    watch
    must walk update restart 9.9.1 10
    settled 9.9.1 'current 9.9.1 .*succeeded' 60
    check 'nothing waits any more' tidy
    watched
    must walk until '第 [0-9]+ 句。记得：蓝鲸' 30
    host vibench status 2>&1 | sed -n '1,14p'
    ;;
  bad)
    serve 9.9.2; start
    download 9.9.2 1
    must walk update restart 9.9.2
    settled 9.9.1 'current 9.9.1 .*failed.*start_dispatcher reverted' 150
    check 'the bad one is not kept' tidy
    must walk send '还记得吗'
    ;;
  killdl)
    serve 9.9.3; start
    BEFORE=$(services)
    site rate 4000000
    must walk update check
    must walk update download 9.9.3
    must walk update until 'downloading [1-9]' 20
    kill_updater
    must walk update until 'failed/downloading.*crashed unchanged' 15
    check 'launchd started it again' started_again
    check 'nothing of it is left' until_true 5 tidy
    check 'both services are the same processes' same_services "$BEFORE"
    echo '--- once more, with 20 s without a network'
    must walk update download 9.9.3
    must walk update until 'downloading [1-9]' 20
    site down '20&rate=0' # nothing can be told to it while it is down
    must walk update until 'ready 9.9.3 .*succeeded' 90
    check '.ready is whole' ready_whole
    check 'both services are the same processes' same_services "$BEFORE"
    grep package "$R/site.log" | tail -4
    ;;
  killrun)
    serve 9.9.3; start
    ready_whole || download 9.9.3 1
    must walk update until 'ready 9.9.3' 5
    # A new session: one that went on by itself less than five minutes ago does not do so again (resumed_recently). In a
    # worktree: the first Issue holds the project's own folder.
    must walk start '记住 蓝鲸' worktree
    must walk post '慢 60'
    must walk until 'sleep 60' 10
    watch
    must walk update restart 9.9.3
    must until_true 40 in_phase starting
    kill_updater
    settled 9.9.1 'current 9.9.1 .*failed.*crashed reverted' 90
    watched
    must walk until '第 [0-9]+ 句。记得：蓝鲸' 45
    ;;
  terminal)
    serve 9.9.3; start
    must host python3 "$S/hangup.py" "$H/run/update.json" '"restarting"' vibench upgrade --yes
    settled 9.9.3 'current 9.9.3 .*succeeded' 60
    must walk send '还记得吗'
    ;;
  session)
    serve none; start
    must walk start '记住 蓝鲸' worktree # as in killrun
    # Without the acknowledgement it is refused.
    must walk post '跑 vibench upgrade --yes 2>&1'
    must walk until '会话里不允许运行这条管理命令' 10
    # A session does not get the stand-in's name, and without it this HOME may not manage services (launchd.ts).
    must walk post "跑 VIBENCH_LAUNCHCTL=$S/launchctl.py vibench upgrade --yes --allow-stopping-all-sessions --from $(package 9.9.4) 2>&1"
    settled 9.9.4 'current 9.9.4 .*succeeded' 40
    [ $FAILED = 0 ] && must walk until '记得：蓝鲸' 30
    tail -5 "$(ls -t "$H"/logs/upgrade-*.log | head -1)"
    ;;
  probe) # current version, the next one
    serve "$3"; start
    is_current "$2" || { echo "it does not run $2"; FAILED=1; }
    download "$3" 1
    must walk update restart "$3"
    must until_true 40 in_phase starting
    kill_updater
    settled "$2" "current $2 .*failed.*crashed reverted" 90
    echo '--- once more, not killed'
    download "$3" 1
    must walk update restart "$3"
    settled "$3" "current $3 .*succeeded" 60
    must walk send '还记得吗'
    ;;
  open) # the version to offer first
    # There this shell would not be told by its parent that run.sh was killed.
    [ "${WALK_LAUNCHD:-no}" = no ] || { echo 'open: 不能和 --launchd 一起用' >&2; exit 64; }
    serve "${2:-none}"; start
    [ $FAILED = 0 ] || { stop; exit 1; }
    rm -f "$R/tell"; mkfifo "$R/tell"; exec 8<> "$R/tell"
    echo "open: http://127.0.0.1:51980 probe / walk-password-1, told by $R/tell"
    # When run.sh is killed nobody tells this shell: its parent is then process 1.
    while [ "$(/bin/ps -o ppid= -p $$ | tr -d ' ')" != 1 ]; do
      read -r -t 2 -u 8 verb rest || continue
      echo "$(date +%T) $verb $rest"
      case $verb in
        offer) [ "$rest" = none ] || [ -f "$(package "$rest")" ] && site offer "$rest" || echo "  no package of $rest" ;;
        rate | down) site "$verb" "$rest" ;;
        kill) kill_updater ;;
        relogin) stop_jobs; start ;;
        # shellcheck disable=SC2086
        vibench) set -m; "$S/host.sh" vibench $rest 2>&1 8>&- & TOLD="$TOLD $!"; set +m ;;
        stop) break ;;
        *) echo '  offer|rate|down|kill|relogin|vibench|stop' ;;
      esac
    done
    exec 8>&-
    FAILED=0 # What was tried is for the one at the browser to judge; here only whether all of it ends.
    ;;
  *) echo 'walk.sh install|web|bad|killdl|killrun|terminal|session|probe <current> <next>|open [version]' >&2; exit 64 ;;
esac
python3 "$S/dbs.py"
stop
[ $FAILED = 0 ] && echo "== $SCENARIO: as expected" || echo "== $SCENARIO: NOT as expected"
exit $FAILED
