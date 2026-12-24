#!/bin/sh
# bin/vibench-dispatcher of a fake package (test/admin/support/fake-package.ts): --version from its version
# file; `pair` writes <VIBENCH_HOME>/dispatcher.toml like the real one (an existing one for another Server is
# refused unless --replace) and logs the call to run/fake-pair.log; with --config it stands in for the running
# Dispatcher, marking itself online for the fake Server (run/fake-dispatcher.online, which says how its sessions are)
# until SIGTERM. Its store is JSON as the fake database is, {"migrations": n, "rows": [...]}, migrated to $known;
# one with more is unavailable, as the real Dispatcher has it.
case "$1" in
  --version)
    cat "$0.version" 2>/dev/null || echo 0.0.1 ;;
  pair)
    shift
    home=${VIBENCH_HOME:-$HOME/.vibench}
    replace=no
    server=
    code=
    while [ $# -gt 0 ]; do
      case $1 in
        --server) server=$2; shift ;;
        --code) code=$2; shift ;;
        --replace) replace=yes ;;
      esac
      shift
    done
    mkdir -p "$home/run"
    printf 'pair %s %s replace=%s no_proxy=%s\n' "$server" "$code" "$replace" "${NO_PROXY:-}" >> "$home/run/fake-pair.log"
    toml=$home/dispatcher.toml
    if [ -e "$toml" ] && [ $replace = no ]; then
      if grep -qxF "server_url = \"$server\"" "$toml"; then exit 0; fi
      echo "已有其他 Server 的配置或不完整的配置；请先检查 dispatcher.toml，未覆盖原文件" >&2
      exit 1
    fi
    if [ -e "$toml" ]; then grep -Ev '^(server_url|token|dispatcher_id|dispatcher_name) = ' "$toml" > "$toml.tmp"; else : > "$toml.tmp"; fi
    printf 'server_url = "%s"\ntoken = "tok_%s"\ndispatcher_id = "dsp_host"\ndispatcher_name = "host"\n' "$server" "$code" >> "$toml.tmp"
    mv "$toml.tmp" "$toml"
    chmod 600 "$toml"
    echo "设备配对成功" ;;
  --config)
    marker=$(dirname "$2")/run/fake-dispatcher.online
    trap 'rm -f "$marker"; kill $sleeper 2>/dev/null; exit 0' TERM INT
    home=$(dirname "$2")
    url=$(sed -n 's|^server_url = "http://\([^"/]*\).*|\1|p' "$2" | tr ':' '_')
    id=$(sed -n 's/^dispatcher_id = "\(.*\)"$/\1/p' "$2")
    store=$home/dispatcher/$id@$url/sessions.sqlite
    mkdir -p "$(dirname "$store")"
    [ -e "$store" ] || printf '{"migrations":0,"rows":[]}' > "$store"
    had=$(sed 's/.*"migrations":\([0-9]*\).*/\1/' "$store")
    state=ready
    if [ "$had" -gt "$known" ]; then state="unavailable store_ahead: the store has migrations this dispatcher does not know"
    elif [ "$store_does" = broken ]; then state="unavailable migration_failed: fake"
    elif [ "$had" -lt "$known" ]; then
      sed "s/\"migrations\":[0-9]*/\"migrations\":$known/" "$store" > "$store.tmp" && mv "$store.tmp" "$store"
    fi
    if [ "$store_does" = migrate-then-exit ]; then echo "fake dispatcher: migrated its store, then failed" >&2; exit 1; fi
    printf '%s' "$state" > "$marker.tmp" && mv "$marker.tmp" "$marker"
    echo "fake dispatcher online"
    sleep 600 &
    sleeper=$!
    wait $sleeper ;;
  *)
    echo "fake vibench-dispatcher: $*" >&2
    exit 64 ;;
esac
