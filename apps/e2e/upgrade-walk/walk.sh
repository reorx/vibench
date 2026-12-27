#!/bin/bash
# walk.sh <scenario>: one scenario of the upgrade walkthrough on the temporary host /private/tmp/vb-w3: an update by the
# same interfaces the web uses. Only as `run.sh [--launchd] /bin/bash <this file> <scenario>`: host.sh and launchctl.py
# refuse to work outside of the sandbox. Every scenario starts the host's two services and the package site, and stops
# them again; the data stays for the next one. In this order, about a minute each:
#   install   9.9.0, or the version named; one session that was told a word
#   web       check, 10 downloads at once, services untouched, nothing left running; both services stopped and started
#             (what a login does): still ready. 10 restarts at once in the middle of a turn → 9.9.1, the session goes on
#   bad       9.9.2, whose Dispatcher ends after it migrated the sessions: back to 9.9.1 by itself
#   killdl    the updater killed while it downloads 9.9.3: nothing has changed; then once more, 20 s without a network
#   killrun   restart into 9.9.3, the updater killed while it starts: back to 9.9.1 by itself
#   terminal  `vibench upgrade` at a terminal that is closed once the restart has begun → 9.9.3
#   session   `vibench upgrade --from` by a session's agent, which the update ends → 9.9.4
# From a version before the colon, in this order on a host of their own, after `install 9.8.0`:
#   old       both coordinator.yaml written as that version has them, opus/high; a Coordinator `main` with a Worker
#   oldbad    9.9.2: back to 9.8.0 by itself, nobody has written to the files
#   colon     9.9.1: the files say opus:high, the same models come out of them, `main` goes on
#   back      `vibench rollback`: 9.8.0, the files byte for byte as they were; then 9.9.1 again
#   pi        the same rollback while a Worker of Pi is in the middle of a turn; then 9.9.1 again
#   cut       the same rollback, killed once 9.8.0 is in place and starts: 9.9.1 again by itself, with the Worker of Pi
#   pihung    as `pi`, but the Dispatcher does not stop and is killed: its sessions still say that they run
#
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

config() { python3 "$S/config.py" "$@"; }
begins_at() { # version: what follows makes no sense on another
  is_current "$1" || { echo "  ✗ it does not run $1"; exit 1; }
}
in_store() { python3 "$S/dbs.py" sessions | grep -q "$1"; } # "pi running"
# A Dispatcher older than its store says so in its log and opens no session at all.
store_opens() { ! grep -q store_ahead "$H/logs/dispatcher.log"; }
# What comes out of the configuration, whichever way it is written, and of what `main` keeps; Pi's entries apart, which
# a version before Pi passes over.
models() { walk models main | grep -v ' # pi/' | sed 's/ # .*//'; }
same_models() { models > "$R/$SCENARIO-models.txt"; cmp "$R/models.txt" "$R/$SCENARIO-models.txt"; }
ASKED=0
goes_on() { # After a rollback the device sends again what was said since the update: an answer is told by its mark.
  ASKED=$((ASKED + 1))
  must walk coordinator tell main "还记得吗 $SCENARIO-$ASKED"
  must walk until "$SCENARIO-${ASKED}：.*记得：蓝鲸" 30
}
opens() { # name: a new Coordinator, by the project's own configuration
  must walk coordinator open "$1" project-own '记住 白鲸' > "$R/opened.txt"
  cat "$R/opened.txt"
  check 'a new Coordinator runs on the first model of its project' grep -q 'runs on claude claude-opus-5-6 max' "$R/opened.txt"
}
worker() { # Coordinator, name, its model as open_worker takes it, what it is told
  must walk coordinator tell "$1" "工具 open_worker {\"name\":\"$2\",$3,\"message\":\"$4\"}"
  must walk until '工具说：Accepted' 15
  must walk coordinator worker "$1" "$2"
}
to_colon() { # from 9.8.0
  download 9.9.1 1
  must walk update restart 9.9.1
  settled 9.9.1 'current 9.9.1 .*succeeded' 60
}
pi_knows() { # Coordinator: its Worker of Pi was told a word, and waits
  walk models | grep ' # pi/'
  check 'pi/opus:high is Opus 5.6 of Pi' eval "walk models | grep -qx 'project-own worker: pi anthropic/claude-opus-5-6 high # pi/opus:high'"
  opens "$1"
  worker "$1" seal '"model":"pi/opus:high"' '记住 海豹'
  must walk until '记住了 海豹' 15
}
pi_works() { # Coordinator: its Worker of Pi is in the middle of a turn that outlasts the rollback
  pi_knows "$1"
  must walk coordinator tell "$1" '工具 message_worker {"name":"seal","message":"慢 200"}'
  must walk until '工具说' 15
  must walk coordinator worker "$1" seal
  must walk until 'sleep 200' 15
  check "the device's store says that Pi runs" in_store 'pi running'
}
roll_back() {
  host vibench rollback --yes > "$R/$SCENARIO-rollback.txt" 2>&1 || { echo '  ✗ vibench rollback failed'; FAILED=1; }
  cat "$R/$SCENARIO-rollback.txt"
  settled 9.8.0 'current 9.8.0 ' 20
  for file in home/.agents project-own/.agents; do
    check "it says that it wrote to $file/coordinator.yaml" grep -q "$R/$file/coordinator.yaml（" "$R/$SCENARIO-rollback.txt"
  done
  check 'both files are as they were, byte for byte' config is slash
  check 'the same models come out' same_models
  check 'its Dispatcher can open the store' store_opens
  goes_on
}
killed() { grep -c SIGKILL "$H/logs/dispatcher.log"; }
no_pi() { # The Worker went with the database; its process must have gone too, and what Pi keeps of it is Pi's.
  walk coordinator list
  check 'no session of Pi runs' eval '! in_store "pi running"'
  check 'no process of Pi is left' until_true 10 eval '! /bin/ps -axo command= | grep -F "$R/bin/pi " | grep -qvF "grep -F"'
  check "Pi's own file of the session is still there" grep -rq '海豹' "$R/home/.pi/agent/sessions"
}

SCENARIO=${1:-}
TOLD=''
# PIPE: with `| tee`, Ctrl-C ends the one that reads this too, and the first line said would end this shell.
interrupted() { trap '' INT TERM HUP PIPE; /bin/echo "== $SCENARIO: interrupted"; stop; exit 143; }
trap interrupted INT TERM HUP
case $SCENARIO in
  install)
    [ -e "$H" ] && { echo "$R is not empty"; exit 1; }
    mkdir -p "$R/bin" "$R/project" "$R/project-own" "$R/tmp" "$H/run" "$PLISTS"
    # Neither the node of this Mac nor the account's folder is the same everywhere.
    for name in claude pi; do
      { echo "#!$(command -v node)"; tail -n +2 "$S/fake-$name.mjs"; } > "$R/bin/$name"; chmod +x "$R/bin/$name"
    done
    ACCOUNT=$(/usr/bin/id -P | cut -d: -f9)
    [ -x "$ACCOUNT/.local/bin/uv" ] && ln -sf "$ACCOUNT/.local/bin/uv" "$R/bin/uv"
    host claude --version
    host sh "$S/../../../deploy/release/install.sh" --package "$(package "${2:-9.9.0}")" --no-setup 2>&1 | tail -4
    printf 'version = 1\n[server]\nport = 51979\nweb_port = 51980\n[update]\nmanifest_url = "http://127.0.0.1:51981/release.json"\n' > "$H/config.toml"
    chmod 600 "$H/config.toml"
    echo '{"portless":"declined"}' > "$H/run/setup.json"
    serve none
    printf 'probe\nwalk-password-1\nwalk-password-1\n3\n' | host vibench setup --claude-proxy none 2>&1 | tail -30
    host git config --global user.name probe; host git config --global user.email probe@example.invalid
    for folder in project project-own; do
      (cd "$R/$folder" && host git init -q -b main . && echo '# probe' > README.md && host git add README.md && host git commit -qm init)
    done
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
  old)
    begins_at 9.8.0
    serve none; start
    config write
    must walk coordinator open main project '记住 蓝鲸'
    # As both versions take a model: before the colon it had to be written out.
    worker main helper '"agent":"claude","model":"claude-sonnet-5","effort":"high"' '记住 海豚'
    must walk until '记住了 海豚' 15
    opens before
    walk models main
    models > "$R/models.txt"
    check 'every entry is read' eval "[ \$(grep -c claude '$R/models.txt') = 16 ]"
    ;;
  oldbad)
    begins_at 9.8.0
    serve 9.9.2; start
    download 9.9.2 1
    must walk update restart 9.9.2
    settled 9.8.0 'current 9.8.0 .*failed.*start_dispatcher reverted' 150
    check 'nobody has written to the files' config is untouched
    check 'they are as they were' config is slash
    check 'the same models come out' same_models
    goes_on
    ;;
  colon)
    begins_at 9.8.0
    serve 9.9.1; start
    to_colon
    # At once: it waits until both files are done.
    opens colon
    check 'both files have the colon, and nothing else is changed' config is colon
    walk models main
    check 'the same models come out' same_models
    goes_on
    must walk coordinator worker main helper
    ;;
  back)
    begins_at 9.9.1
    serve 9.9.1; start
    roll_back
    opens back
    echo '--- once more to the colon'
    to_colon
    check 'both files have the colon' until_true 10 config is colon
    check 'the same models come out' same_models
    goes_on
    ;;
  pi)
    begins_at 9.9.1
    serve 9.9.1; start
    config add-pi
    pi_works pod
    roll_back
    no_pi
    walk models | grep ' # pi/'
    opens passed
    echo '--- once more to the colon'
    to_colon
    check 'both files have the colon' until_true 10 config is colon
    check 'the same models come out' same_models
    goes_on
    ;;
  cut) # after `pi`, which leaves the entry in the file
    begins_at 9.9.1
    serve 9.9.1; start
    pi_knows pod1
    # Not through host(): this is then the process of vibench itself.
    "$S/host.sh" vibench rollback --yes > "$R/cut-rollback.txt" 2>&1 & ROLLBACK=$!
    until_true 5 eval '/bin/ps -o command= -p "$ROLLBACK" | grep -q "vibench rollback"' ||
      { echo "  ✗ $ROLLBACK is not the rollback"; stop; exit 1; }
    must until_true 40 in_phase starting
    # Once the Server's job is there, somebody sees that it was cut short. It is done a second or two after that.
    must until_true 10 eval '[ -n "$(pid_of server)" ]'
    check 'runs 9.8.0 for now' is_current 9.8.0
    kill -KILL "$ROLLBACK"; wait "$ROLLBACK" 2> /dev/null
    cat "$R/cut-rollback.txt"
    settled 9.9.1 'current 9.9.1 .*rollback .*failed.*crashed reverted' 90
    check 'both files still have the colon' config is colon
    check 'the same models come out' same_models
    check 'its Dispatcher can open the store' store_opens
    check 'the sessions of Pi are in the store again' in_store '^pi '
    walk coordinator list
    must walk coordinator tell pod1 '工具 message_worker {"name":"seal","message":"还记得吗"}'
    must walk until '工具说' 15
    must walk coordinator worker pod1 seal
    must walk until '第 [0-9]+ 句。记得：海豹' 30
    goes_on
    ;;
  pihung) # after `pi`, which leaves the entry in the file
    begins_at 9.9.1
    serve 9.9.1; start
    pi_works pod2
    HUNG=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$H/run/boot/dispatcher.json")
    /bin/ps -o command= -p "$HUNG" | grep -F "$H/" | grep dispatcher || { echo "  ✗ $HUNG is not its Dispatcher"; stop; exit 1; }
    KILLED=$(killed)
    kill -STOP "$HUNG"
    roll_back
    check 'it had to be killed' [ "$(killed)" -gt "$KILLED" ]
    no_pi
    opens passed2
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
  *) echo 'walk.sh install [version]|web|bad|killdl|killrun|terminal|session|old|oldbad|colon|back|pi|cut|pihung|probe <current> <next>|open [version]' >&2; exit 64 ;;
esac
python3 "$S/dbs.py"
stop
[ $FAILED = 0 ] && echo "== $SCENARIO: as expected" || echo "== $SCENARIO: NOT as expected"
exit $FAILED
