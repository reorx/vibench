#!/bin/bash
# The packages of the walkthrough, in tmp/upgrade-walk/. In this order:
#   build.sh compile [commit [older]]   compiles <commit> (HEAD; what is not committed is not in it) as the good version,
#                               broken-version.py of it as the bad one, and <older>, a version that is out, as the one an
#                               update comes from: source/v1.6.1. Nothing is signed.
#   build.sh pack [version…]    signs them with this Mac's Developer ID, as deploy_all.sh does for live, and packs them as
#                               9.9.0 9.9.1 9.9.2 9.9.3 9.9.4, or those named; 9.9.2 is the bad one, 9.8.0 the older
#                               one. ASK THE USER FIRST.
#   build.sh clean              takes all of it away. Always when the walkthrough is over.
# They say they are of the stable channel: from the web the Server updates to nothing else, and downloads must carry our
# signature (prepare.ts requireOurs). The version tags that takes are written into what was compiled; git gets none. So
# they stay between this Mac and the test machine, for 127.0.0.1 alone.
set -eu
S=$(cd "$(dirname "$0")" && pwd -P)
cd "$S/../../.."
OUT=$PWD/tmp/upgrade-walk
VERSIONS='9.9.0 9.9.1 9.9.2 9.9.3 9.9.4'
which_of() { case $1 in 9.9.2) echo bad ;; 9.8.0) echo old ;; *) echo good ;; esac; }

compile() { # good|bad|old, commit
  pnpm -s release compile --ref "$2" --out "$OUT/unsigned/$1" < /dev/null
}
tag() { # good|bad|old, version
  /usr/bin/python3 - "$OUT/unsigned/$1/unsigned.json" "v$2" <<'EOF'
import json, sys
path, tag = sys.argv[1:]
with open(path) as file:
    unsigned = json.load(file)
unsigned['tags'] = sorted({*unsigned['tags'], tag})
with open(path, 'w') as file:
    json.dump(unsigned, file, indent=2)
EOF
}

case ${1:-} in
  compile)
    good=$(git rev-parse --verify "${2:-HEAD}^{commit}")
    bad=$(/usr/bin/python3 "$S/broken-version.py" "$good")
    old=${3:+$(git rev-parse --verify "$3^{commit}")}
    [ -e "$OUT/unsigned" ] && { echo "$OUT/unsigned 已经有了，先 build.sh clean" >&2; exit 1; }
    mkdir -p "$OUT/unsigned"
    compile good "$good"
    compile bad "$bad"
    [ -z "$old" ] || compile old "$old"
    ;;
  pack)
    shift
    for version in ${@:-$VERSIONS}; do
      [ -f "$OUT/unsigned/$(which_of "$version")/unsigned.json" ] || { echo "$version 还没有编译，先 build.sh compile" >&2; exit 1; }
    done
    # The team whose signature the download insists on.
    TEAM=$(sed -n 's/.*certificate leaf\[subject.OU\] = "\([A-Z0-9]*\)".*/\1/p' apps/cli/src/admin/prepare.ts)
    IDENTITY=$(security find-identity -v -p codesigning | sed -n "s/^ *[0-9]*) \([0-9A-F]*\) \"Developer ID Application: .*($TEAM)\"\$/\1/p")
    [ "$(echo "$IDENTITY" | wc -w)" -eq 1 ] || { echo "钥匙串里要正好有一个团队 $TEAM 的 Developer ID" >&2; exit 1; }
    mkdir -p "$OUT/packages"
    for version in ${@:-$VERSIONS}; do
      name=$(which_of "$version")
      tag "$name" "$version"
      VIBENCH_CODESIGN_IDENTITY=$IDENTITY pnpm -s release package "$OUT/unsigned/$name" --out "$OUT/packages" \
        --version "$version" --channel stable --compression gzip --without darwin-x64 < /dev/null
    done
    find "$OUT/packages" \( -name 'vibench-cli-*' -o -name 'vibench-dispatcher-*' \) -delete
    echo "走查完运行 $0 clean：这些包带着我们的签名，写着是稳定版" >&2
    ;;
  clean) for name in unsigned packages; do [ ! -e "$OUT/$name" ] || find "$OUT/$name" -delete; done ;;
  *) echo 'build.sh compile [commit [older]] | pack [version…] | clean' >&2; exit 64 ;;
esac
