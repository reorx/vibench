#!/bin/sh
# Installs a Vibench package (kb/plans/2026-11-13-release-install/release-package.md「install.sh」, kb/docs/deployment.md
# 「安装版」): checks it against its release.json, unpacks it into ~/.vibench/versions/<version> (or
# $VIBENCH_HOME), labels and copies the two binaries to bin/, points current at it, and puts bin/ on the PATH in
# ~/.zprofile (and an existing ~/.bash_profile). No sudo, no Node, Bun or pnpm. Running it again installs the
# same package again; config.toml and the data are never touched. A host that already has data only takes the
# package it runs: another version goes through `vibench upgrade --from`, which snapshots and can roll back.
#
#   curl -fsSL https://vibench.dev/install.sh | sh
#   curl -fsSL https://vibench.dev/install.sh | sh -s -- --version X.Y.Z
#
# Tests: deploy/test/install.test.ts.
#
# A variable right before a non-ASCII character is written ${name}: macOS's /bin/sh is bash 3.2, which in a
# UTF-8 locale reads that character as part of the name, unbound under set -u, and the script ends with 1.
set -eu

usage() {
  cat >&2 <<'EOF'
用法：sh install.sh [--version X.Y.Z]   默认安装最新稳定版
      sh install.sh --package <包的 .tar.gz 文件或网址> [--release <release.json 文件或网址>]
  --no-setup 安装后不进入设置
  --release 默认是包旁边的 <名字>.release.json
EOF
}
die() {
  printf 'vibench 安装：%s\n' "$*" >&2
  exit 1
}

stable_version() {
  case $1 in ''|*[!0123456789.]*) return 1 ;; esac
  printf '%s\n' "$1" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
}

# With curl | sh, wait until the complete function has arrived.
main() {
setup=yes
requested=
package=
release=
while [ $# -gt 0 ]; do
  case $1 in
    --package | --release | --version)
      [ $# -ge 2 ] && [ -n "$2" ] || { usage; exit 2; }
      case $1 in
        --package) package=$2 ;;
        --release) release=$2 ;;
        --version) stable_version "$2" || die "稳定版版本号应为 X.Y.Z"; requested=$2 ;;
      esac
      shift 2
      ;;
    --no-setup) setup=no; shift ;;
    -h | --help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done
if { [ -z "$package" ] && [ -n "$release" ]; } || { [ -n "$package" ] && [ -n "$requested" ]; }; then
  usage
  exit 2
fi
machine="$(uname -s) $(uname -m)"
# Apple silicon says x86_64 too, in a terminal under Rosetta. An Intel Mac has no such setting.
if [ "$machine" = 'Darwin x86_64' ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
  machine='Darwin arm64'
fi
devices=https://github.com/reorx/vibench/blob/master/kb/docs/multi-device.md
case $machine in
  'Darwin arm64') ;;
  # The same words as apps/cli/src/host-refusal.ts.
  Linux\ * | 'Darwin x86_64') die "这台机器只能作为设备接入，不能安装主机：主机要装在 Apple Silicon 的 Mac 上。
接入这台机器：在主机的网页打开「设备」→「添加设备」，把给出的命令拿到这里运行。
支持哪些机器、要先装什么：$devices" ;;
  *) die "Vibench 只能装在 Apple Silicon 的 Mac 上，这台是 ${machine}，目前也不能作为设备接入。
哪些机器可以作为设备：$devices" ;;
esac

# The oldest macOS (T221) is also in packages/home/src/macos.ts, which lists every place.
macos=$(sw_vers -productVersion) || macos=
case ${macos%%.*} in
  '' | *[!0-9]*) die "读不出这台 Mac 的系统版本（sw_vers -productVersion 输出「${macos}」），Vibench 需要 macOS 15 或更新版本" ;;
esac
[ "${macos%%.*}" -ge 15 ] || die "Vibench 需要 macOS 15 或更新版本，这台是 macOS $macos"

case ${HOME:-} in
  /*) ;;
  *) die "HOME 不是绝对路径：${HOME:-（没有设）}" ;;
esac
case ${VIBENCH_HOME:-} in
  '') root=$HOME/.vibench ;;
  /*) root=$VIBENCH_HOME ;;
  '~/'*) root=$HOME/${VIBENCH_HOME#\~/} ;;
  *) die "VIBENCH_HOME 必须是绝对路径或以 ~/ 开头：$VIBENCH_HOME" ;;
esac
root=${root%/}
case $root in
  *[\"\$\`\\]*) die "根目录里不能有 \" \$ \` \\：$root" ;;
esac
if [ "$root" = "$HOME/.vibench" ]; then
  cli='~/.vibench/bin/vibench'
  path_line='export PATH="$HOME/.vibench/bin:$PATH"'
else
  cli="\"$root/bin/vibench\""
  path_line="export PATH=\"$root/bin:\$PATH\""
fi

work=
incoming=
cleanup() {
  if [ -n "$incoming" ]; then rm -rf "${incoming:?}"; fi
  if [ -n "$work" ]; then rm -rf "${work:?}"; fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM
work=$(mktemp -d "${TMPDIR:-/tmp}/vibench-install.XXXXXX")

# A local file as it is; a URL downloaded into the work folder as <name>.
fetch() {
  case $1 in
    https://*) protocols='=https' ;;
    http://*)
      printf '%s\n' "$1" | grep -Eq '^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?/' ||
        die "下载地址必须使用 HTTPS（本机回环除外）"
      protocols='=http,https'
      export NO_PROXY='*' no_proxy='*'
      ;;
    *://*) die "下载地址必须使用 HTTPS" ;;
    *)
      [ -f "$1" ] || die "没有这个文件：$1"
      printf '%s\n' "$1"
      return
      ;;
  esac
  url=$1
  dest=$work/$2
  if [ "$2" = release.json ]; then
    set -- -sS --max-time 15 --max-filesize 65536
  else
    set -- --progress-bar --max-time 900
  fi
  status=$(curl -q -fgL --proto "$protocols" --proto-redir '=https' --connect-timeout 10 \
    --retry 2 "$@" -w '%{http_code}' -o "$dest" "$url") || {
    if [ "$status" = 404 ] && [ -n "$requested" ] && [ "$dest" = "$work/release.json" ]; then
      die "稳定版 ${requested} 不存在，请核对版本号"
    fi
    die "下载失败：$url 。可设置 HTTPS_PROXY，或手工下载后用 --package 指定"
  }
  printf '%s\n' "$dest"
}
# A string or number field of a JSON file.
field() {
  plutil -extract "$2" raw -o - "$1" 2>/dev/null || die "$(basename "$1") 里没有 $2"
}

downloads=https://github.com/reorx/vibench/releases/download
if [ -n "$requested" ]; then
  release=$downloads/v$requested/release.json
elif [ -z "$package" ]; then
  release=https://app.vibench.dev/release.json
elif [ -z "$release" ]; then
  case $package in
    *.tar.gz) release=${package%.tar.gz}.release.json ;;
    *) die "包的名字不是 .tar.gz 结尾，用 --release 指定它的 release.json" ;;
  esac
fi
release_file=$(fetch "$release" release.json) || exit 1
schema=$(field "$release_file" schema) || exit 1
[ "$schema" = 1 ] || die "release.json 的格式版本是 ${schema}，这个安装脚本只认 1"
version=$(field "$release_file" version) || exit 1
case $version in *[!0-9A-Za-z.+-]*) die "release.json 里的版本号不对" ;; esac
printf '%s\n' "$version" |
  grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' ||
  die "release.json 里的版本号不对：$version"
expected=$(field "$release_file" sha256) || exit 1
[ "${#expected}" -eq 64 ] && printf '%s\n' "$expected" | grep -Eq '^[0-9a-f]{64}$' ||
  die "release.json 的 SHA-256 格式不对"
content=$(field "$release_file" contentId) || exit 1
build=$(field "$release_file" build) || exit 1

filename=package.tar.gz
if [ -z "$package" ]; then
  stable_version "$version" && [ "$(field "$release_file" channel)" = stable ] ||
    die "release.json 不是稳定版清单"
  [ -z "$requested" ] || [ "$version" = "$requested" ] || die "清单与指定版本 ${requested} 不符"
  filename=$(field "$release_file" archive) || exit 1
  [ "$filename" = "vibench-$version-darwin-arm64.tar.gz" ] || die "稳定版包名与版本或架构 darwin-arm64 不符"
  package=$downloads/v$version/$filename
fi
size=$(field "$release_file" size) || exit 1
case $size in ''|*[!0-9]*) die "release.json 的 size 不对" ;; esac
case $package in https://*|http://*) printf '正在下载 Vibench %s（%s MB）\n' "$version" "$(( (size + 999999) / 1000000 ))" ;; esac
tarball=$(fetch "$package" "$filename") || exit 1
digest=$(shasum -a 256 < "$tarball") || die "无法计算包的 SHA-256"
actual=${digest%% *}
[ "$actual" = "$expected" ] || die "包的 SHA-256 是 ${actual}，release.json 说是 ${expected}：包不完整或不是这个版本"
[ "$(stat -f %z "$tarball")" = "$size" ] || die "包的大小与 release.json 不符"

incoming=$work/unpacked
mkdir "$incoming"
tar -xzf "$tarball" -C "$incoming" || die "解不开包：$package"
# A package a browser downloaded carries the quarantine flag, and tar passes it on to every file.
xattr -dr com.apple.quarantine "$incoming" 2>/dev/null || true
[ "$(field "$incoming/build.json" contentId)" = "$content" ] || die "包里的 build.json 和 release.json 不是同一个构建"
[ "$(field "$incoming/build.json" build)" = "$build" ] || die "包里的 build.json 和 release.json 不是同一个提交"
[ "$(field "$incoming/build.json" platform)" = darwin-arm64 ] || die "这个包不是给 Apple Silicon 的 macOS 的"

verify_programs() {
  [ -d "$1/app/Vibench.app" ] || die "缺少 app/Vibench.app"
  for item in bin/vibench:cli bin/vibench-dispatcher:dispatcher app/Vibench.app:host; do
    path=${item%:*}
    id=dev.vibench.${item#*:}
    requirement="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"YU3FMV36N2\" and identifier \"$id\""
    if ! codesign --verify --strict "-R=$requirement" "$1/$path"; then
      case $package in http://*|https://*) die "$path 签名团队或标识不符（${id}）" ;; esac
      [ "${VIBENCH_ALLOW_SIGNER_CHANGE:-}" = 1 ] || die "$path 签名团队或标识不符（${id}）"
      printf '警告：允许本地包 %s 更换签名者\n' "$path" >&2
    fi
  done
}
verify_programs "$incoming"

# The data stays; only a package that fits it goes in.
database=$root/data/vibench.sqlite
if [ -e "$database" ]; then
  if [ -e "$root/current/build.json" ]; then
    running=$(plutil -extract version raw -o - "$root/current/release.json" 2>/dev/null || printf '另一个版本')
    if [ "$running" != "$version" ] || [ "$(plutil -extract contentId raw -o - "$root/current/build.json" 2>/dev/null || true)" != "$content" ]; then
      case $package in
        https://*|http://*) upgrade="$cli upgrade" ;;
        *) upgrade="$cli upgrade --from $package" ;;
      esac
      die "这台 Mac 已经装了 ${running}，并且有数据。换版本请用 ${upgrade}：它先做快照、检查新版本能不能起来，失败会自动退回"
    fi
  else
    # The package's own program reads it (apps/cli/src/entries.ts): it opens the database, the script cannot.
    "$incoming/bin/vibench" __db-tools migrations "$database" >"$work/applied.json" 2>"$work/applied.err" ||
      die "读不出库里已经有几条迁移：$(tail -n 1 "$work/applied.err")"
    applied=$(field "$work/applied.json" migrations) || exit 1
    has=$(field "$incoming/build.json" migrations) || exit 1
    [ "$applied" -le "$has" ] ||
      die "这个包比库旧：库已经有 $applied 条迁移，包只有 $has 条，装上会让旧的 Server 跑在新的表结构上。装一个更新的包"
  fi
fi

if [ ! -d "$root" ]; then
  mkdir -p "$root"
  chmod 700 "$root"
fi
mkdir -p "$root/versions"
stage=$(mktemp -d "$root/versions/.incoming-XXXXXX")
incoming=$stage
cp -R "$work/unpacked/." "$incoming/"
target=$root/versions/$version
if [ -d "$target" ] && [ "$(plutil -extract contentId raw -o - "$target/build.json" 2>/dev/null || true)" = "$content" ]; then
  verify_programs "$target"
  rm -rf "$incoming"
else
  if [ -e "$target" ]; then
    mv "$target" "$root/versions/.replaced-$$"
    mv "$incoming" "$target"
    rm -rf "$root/versions/.replaced-$$"
  else
    mv "$incoming" "$target"
  fi
fi
incoming=

# Each file through a temporary name and mv, so that a running service never sees half of one; each binary before
# its version file, so that an interruption leaves the label old, never new (apps/cli/AGENTS.md).
put() {
  cp "$1" "$2.tmp-$$"
  mv -f "$2.tmp-$$" "$2"
}
cp "$release_file" "$target/.release.json.tmp-$$"
mv -f "$target/.release.json.tmp-$$" "$target/release.json"
mkdir -p "$root/bin"
for name in vibench vibench-dispatcher; do
  printf '%s\n' "$version" >"$target/bin/$name.version.tmp-$$"
  mv -f "$target/bin/$name.version.tmp-$$" "$target/bin/$name.version"
  put "$target/bin/$name" "$root/bin/$name"
  chmod 755 "$root/bin/$name"
  put "$target/bin/$name.version" "$root/bin/$name.version"
done
ln -s "versions/$version" "$root/.current-$$"
mv -fh "$root/.current-$$" "$root/current"

printf '已安装 Vibench %s：%s\n' "$version" "$target"
add_path() {
  if [ -f "$1" ] && grep -qxF "$path_line" "$1"; then return 0; fi
  {
    if [ -s "$1" ]; then
      [ -z "$(tail -c 1 "$1")" ] || printf '\n'
      printf '\n'
    fi
    printf '# Vibench\n%s\n' "$path_line"
  } >>"$1"
  printf '已在 %s 末尾加上：%s\n' "$1" "$path_line"
}
add_path "$HOME/.zprofile"
if [ -f "$HOME/.bash_profile" ]; then add_path "$HOME/.bash_profile"; fi

if [ "$setup" = yes ]; then
  # Bun on macOS can miss input events on the /dev/tty alias. Keep the terminal
  # descriptor when possible. For curl | sh, open the controlling device itself.
  if [ -t 0 ] && [ "$(tty)" != /dev/tty ]; then
    cleanup
    exec "$root/bin/vibench" setup
  fi
  terminal=$(/bin/ps -p "$$" -o tty= | tr -d '[:space:]')
  case "$terminal" in
    tty*|console)
      cleanup
      exec "$root/bin/vibench" setup <"/dev/$terminal"
      ;;
  esac
fi
cat <<EOF

下一步：在终端运行
  $cli setup
EOF
}

main "$@"
