#!/usr/bin/env bash
# 把 master 上的一个版本先装到本机，再公开给所有用户。先运行 pnpm release prepare，它会打印要运行的命令。
# 先检查、构建中转和托管 Web 的包，再按 中转 → live → 托管 Web 的顺序发布，live 升级成功后公开同一个包。
# 和线上版本比，没有相关改动的部分跳过。
# 加 --local-only 时不公开：live 装版本号带 -local 的包，只改了文档时不升级，免得中断正在进行的会话。
# 用法：./deploy_all.sh --confirm <树前 12 位> --ref <版本提交> [--dry-run | --detach --yes]
#       ./deploy_all.sh --local-only [--dry-run | [-y|--yes] [--detach]] [--with-devices] [--skip-relay] [--skip-live] [--ref <提交>] [测试选项…]
#   --ref         发布 master 上的这个提交，默认 HEAD（HEAD 上有还不想上线的工作时用）
#   --confirm     公开内容的树的前 12 位，pnpm release prepare 打印的，读过的就是它
#   --local-only  只升级本机和我们自己的中转、nightly 站，不公开。下面的 --with-devices、--skip-* 都要和它一起用
#   --with-devices  在本机也编出 Linux 和 Intel Mac 的设备程序，随 live 一起装上。要接这些平台的
#                 设备来测没公开的版本时用。公开的版本不用，GitHub 在公开后打
#   --dry-run     只查线上版本、打印要发布什么，不建 worktree、不构建、不发布
#   -y, --yes     不再询问确认
#   --detach      独立进程组后台运行，须同时传 --yes。会话里发布 live 必用，先征得用户同意
#   --skip-relay  不发布中转，即使它的包变了
#   --skip-live   不查也不发布 live（live 还不是安装版时，只发布中转和托管 Web）
# 构建前的测试默认全跑，在要发布的提交的临时 worktree 里跑，公开时还跑类型检查。以下选项可以组合：
#   --skip-hosted-e2e  跳过托管 Web 与隧道的端到端测试
#   --skip-web-build   跳过 Web 构建产物测试
#   --skip-relay-slow  跳过中转慢测试
# 同一时间只有一次发布：后一个立刻停下，说明谁在发（deploy/release/lock.ts）。
# live 是安装版（~/.vibench）：用 pnpm release build 打签名的包，再 vibench upgrade。签名身份取 VIBENCH_CODESIGN_IDENTITY，
# 没设时用钥匙串里和现在装的 live 同一团队的 Developer ID（正好一个时）。
# 细节见 kb/docs/deployment.md。升级 live 会结束 live 上所有正在进行的会话。
set -euo pipefail
cd "$(dirname "$0")"

HOST=vibench-hosted
# live 的管理命令：安装版的 bin/vibench 管理它自己所在的根目录，不看 VIBENCH_HOME。
VIBENCH="$HOME/.vibench/bin/vibench"
DRY=0
YES=0
DETACH=0
ARGS=("$@")
SKIP_RELAY=0
SKIP_LIVE=0
LOCAL_ONLY=0
WITH_DEVICES=0
CONFIRM=""
skip_checks=()
REF=HEAD
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    -y | --yes) YES=1 ;;
    --detach) DETACH=1 ;;
    --skip-relay) SKIP_RELAY=1 ;;
    --skip-live) SKIP_LIVE=1 ;;
    --local-only) LOCAL_ONLY=1 ;;
    --with-devices) WITH_DEVICES=1 ;;
    --confirm)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "--confirm 后面要跟 pnpm release prepare 打印的树的前 12 位" >&2; exit 2; }
      CONFIRM=$2
      shift
      ;;
    --skip-hosted-e2e | --skip-web-build | --skip-relay-slow) skip_checks+=("${1#--skip-}") ;;
    --ref)
      [ $# -ge 2 ] && [ -n "$2" ] || { echo "--ref 后面要跟一个提交（--help 看用法）" >&2; exit 2; }
      REF=$2
      shift
      ;;
    -h | --help) sed -n '2,/^set -/ { /^#/p; }' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：${1}（--help 看用法）" >&2; exit 2 ;;
  esac
  shift
done

if [ "$WITH_DEVICES" = 1 ] && [ "$LOCAL_ONLY" != 1 ]; then
  echo "--with-devices 只和 --local-only 一起用：公开的版本由 GitHub 打其他平台的设备程序" >&2
  exit 2
fi
PUBLIC=1
if [ "$LOCAL_ONLY" = 1 ]; then
  PUBLIC=0
  [ -z "$CONFIRM" ] || { echo "--confirm 是公开时用的，不能和 --local-only 一起用" >&2; exit 2; }
elif [ "$SKIP_RELAY" = 1 ] || [ "$SKIP_LIVE" = 1 ] || [ ${#skip_checks[@]} -gt 0 ]; then
  echo "--skip-* 只和 --local-only 一起用：公开之前中转、本机和检查一样都不能少" >&2
  exit 2
elif [ -z "$CONFIRM" ]; then
  {
    echo "这条命令升级本机后会公开给所有用户。先运行 pnpm release prepare，读完它列的内容，再带上它打印的 --confirm <树前 12 位>。"
    echo "只升级本机、不公开：加 --local-only。"
  } >&2
  exit 2
fi

# 与 apps/cli/src/admin/commands.ts 的 SESSION_MARKERS 一致，空值也算。
markers=(VIBENCH_URL VIBENCH_SESSION VIBENCH_SESSION_AUTH VIBENCH_DEVICE_HOME)
in_session() {
  local name
  for name in "${markers[@]}"; do
    [ -z "${!name+x}" ] || return 0
  done
  return 1
}
# 兼容旧安装版。只在这三处管理命令的子进程里去掉标记，构建仍用原来的环境。
live_cli() (
  unset "${markers[@]}"
  exec "$VIBENCH" "$@"
)
if [ "$DETACH" = 1 ]; then
  [ "$YES" = 1 ] || { echo "--detach 必须和 --yes 一起用，请先确认发布计划。" >&2; exit 2; }
elif [ "$DRY" != 1 ] && [ "$SKIP_LIVE" != 1 ] && in_session; then
  echo "升级 live 会结束本会话，前台发布会中断。请先征得用户同意，再加上 --detach --yes 运行（预览用 --dry-run）。" >&2
  exit 1
fi

# 子包目录从目标提交推导，见下方 web-paths.ts。
WEB_PATHS=(pnpm-lock.yaml deploy/hosted)
LIVE_PATHS=(. ':!kb' ':!*.md')

[ "$(git rev-parse --abbrev-ref HEAD)" = master ] || { echo "要在 master 上运行" >&2; exit 1; }
HEAD_SHA=$(git rev-parse HEAD)
# 要发布的提交（--ref，默认 HEAD）：比较线上版本、托管检查和三个构建都用它。
TARGET=$(git rev-parse --verify --quiet "${REF}^{commit}") || {
  echo "--ref ${REF}：解析不出提交（git rev-parse 找不到它）" >&2
  exit 1
}
# 版本提交可以在 release/X.Y.Z 上：唯一的父提交在 master 上，而且只改了版本提交的两个文件。
is_version_commit() {
  local parents other
  parents=$(git rev-list --parents -n 1 "$TARGET")
  # shellcheck disable=SC2086
  set -- $parents
  [ $# -eq 2 ] && git merge-base --is-ancestor "$2" HEAD || return 1
  other=$(git diff --name-only "$2" "$TARGET" | grep -vxE 'apps/cli/package\.json|CHANGELOG\.md') || true
  [ -z "$other" ]
}
git merge-base --is-ancestor "$TARGET" HEAD || is_version_commit || {
  echo "--ref ${REF}（${TARGET:0:9}）不在 master 上：只发布 master 历史里的提交，和直接接在它后面的版本提交。" >&2
  exit 1
}
# 要公开的版本号由来源标签决定，公开的内容必须是读过的那棵树。
VERSION=""
if [ "$PUBLIC" = 1 ]; then
  VERSION=$(git tag --points-at "$TARGET" --list 'source/v*' | sed 's,^source/v,,')
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    echo "${TARGET:0:9} 上没有唯一的 source/vX.Y.Z 标签（找到：${VERSION:-没有}）：先运行 pnpm release prepare，用它打印的版本提交。" >&2
    exit 1
  }
  tree=""
  for file in "tmp/release/$VERSION/state.json" "tmp/release/$VERSION/snapshot/prepared.json"; do
    [ -n "$tree" ] || [ ! -f "$file" ] || tree=$(jq -r --arg source "$TARGET" 'select(.source == $source) | .tree // empty' "$file")
  done
  [ "${#CONFIRM}" = 12 ] && [ "${tree:0:12}" = "$CONFIRM" ] || {
    echo "--confirm ${CONFIRM} 不是 ${VERSION} 准备好的内容（${tree:0:12}）：重新运行 pnpm release prepare。" >&2
    exit 1
  }
fi
# macOS 没有 setsid 命令。Node 的 detached 在 POSIX 上调用 setsid，三个标准流都与会话断开。
NODE=(node)
if command -v mise >/dev/null 2>&1; then NODE=(mise exec -- node); fi
[ "$DRY" = 1 ] || "${NODE[@]}" deploy/release/lock.ts check
public_checks=0
if [ "$PUBLIC" = 1 ]; then
  checks_file="tmp/release/$VERSION/checks.json"
  if [ "$(jq -r .build "$checks_file" 2>/dev/null)" != "$TARGET" ]; then
    "${NODE[@]}" deploy/release/browsers.ts "$TARGET"
    public_checks=1
  fi
fi
if [ "$DETACH" = 1 ] && [ "${deploy_child:-}" != "$$" ]; then
  mkdir -p tmp/deploy-all
  log=$(mktemp "$PWD/tmp/deploy-all/${TARGET:0:9}.log.XXXXXX")
  # 子 shell 单独执行整个脚本，等 EXIT 清理结束再记结果。把这次选定的提交固定下来。
  runner='(deploy_child=$$; source "$0"); code=$?; echo "DONE $code"; exit "$code"'
  exec "${NODE[@]}" -e '
    const [log, ...args] = process.argv.slice(1);
    const fd = require("node:fs").openSync(log, "a");
    const child = require("node:child_process").spawn("/bin/bash", args, {
      detached: true, stdio: ["ignore", fd, fd],
    });
    child.once("spawn", () => {
      console.log("后台发布已启动，日志：" + log);
      child.unref();
    });
  ' -- "$log" -c "$runner" "./${0##*/}" "${ARGS[@]}" --ref "$TARGET"
fi
git diff --quiet HEAD || echo "提醒：工作区有未提交的改动，它们不会被发布。"

LOCK=""
WT=""
stage="准备"
live_done=0
public_said=0
step() { stage="$*"; echo; echo "==> $*"; }
# 删掉临时 worktree，无论检查成败（也在中断时）。日志在 worktree 的 tmp/test-runs/，先复制出来。
remove_worktree() {
  [ -n "$WT" ] || return 0
  if [ -d "$WT/tmp/test-runs" ]; then
    mkdir -p tmp/test-runs
    cp -R "$WT/tmp/test-runs/." tmp/test-runs/
    echo "托管检查的日志复制到了 tmp/test-runs/：$(ls "$WT/tmp/test-runs" | tr '\n' ' ')"
  fi
  git worktree remove --force "$WT" || echo "删不掉临时 worktree ${WT}，请手动 git worktree remove --force ${WT}" >&2
  WT=""
}
# 公开没走到 pnpm release public 就停下时，最后一行说清本机和用户各在哪一版。走到了由它自己说。
say_not_public() {
  if [ "$live_done" = 1 ]; then
    local before
    before=$(jq -r '.previous // empty' "tmp/release/$VERSION/state.json" 2>/dev/null) || before=""
    echo "本机已是 ${VERSION}，用户还是${before:+ }${before:-上一版}。停在「${stage}」。接着做：重跑同一条命令，本机不会再升级一次"
  else
    echo "没有公开 ${VERSION}：停在「${stage}」，原因见上面"
  fi
}
finish() {
  local code=$?
  remove_worktree
  [ -z "$LOCK" ] || "${NODE[@]}" deploy/release/lock.ts release "$LOCK" || true
  [ "$PUBLIC" != 1 ] || [ "$code" = 0 ] || [ "$public_said" = 1 ] || say_not_public
}
trap finish EXIT
trap 'exit 130' INT TERM
if [ "$DRY" != 1 ]; then
  LOCK=$("${NODE[@]}" deploy/release/lock.ts acquire $$ "$TARGET" "./deploy_all.sh $([ "$PUBLIC" = 1 ] && echo "公开 ${VERSION}" || echo --local-only)")
  # pnpm release public 在这把锁里运行。
  export VIBENCH_RELEASE_LOCK=$LOCK
fi

# 单独取结果，避免进程替换吞掉依赖解析的失败状态。兼容 macOS Bash 3.2。
web_dirs=$("${NODE[@]}" deploy/hosted/web-paths.ts "$TARGET")
while IFS= read -r dir; do WEB_PATHS+=("$dir"); done <<<"$web_dirs"

echo "查询线上版本…"
live_sha=""
live_version=""
if [ "$SKIP_LIVE" != 1 ]; then
  [ -x "$VIBENCH" ] || {
    echo "找不到 ${VIBENCH}：这台 Mac 上的 live 还不是安装版。请先完成安装和 setup；这里加 --local-only --skip-live 只发布中转和托管 Web。" >&2
    exit 1
  }
  live_now=$(live_cli status --json) || live_now=""
  live_sha=$(jq -r '.build // empty' <<<"$live_now") || live_sha=""
  live_version=$(jq -r '.version // empty' <<<"$live_now") || live_version=""
  [ -n "$live_sha" ] || {
    echo "读不出 live 的构建号（${VIBENCH} status --json 里没有 build，原因见上面）。请检查安装版的状态和日志；这里加 --local-only --skip-live 只发布中转和托管 Web。" >&2
    exit 1
  }
fi
relay_sha=$(pnpm -s relay:release status --host "$HOST" | jq -r .current)
hosted_sha=$(pnpm -s hosted status --profile nightly --host "$HOST" | jq -r .current)

short() { git rev-parse --short "$1" 2>/dev/null || echo "${1:0:9}"; }

# paths_changed <线上的提交> <路径…>：这些路径在线上和要发布的提交之间有改动。
paths_changed() {
  local base=$1
  shift
  ! git diff --quiet "$base" "$TARGET" -- "$@"
}
# relay_changed <线上的提交>：中转的包会不会变，按构建实际打进包的东西判断，不看路径表：打包结果、用到的第三方包的
# 版本、原样进包的文件（deploy/hosted/relay-changes.ts）。只涨 API_VERSION、只改 packages/http 都不会让它变。
# 要发时把原因记在 why_relay；判断失败就按要发，原因在计划上面。
relay_changed() {
  local out
  out=$("${NODE[@]}" deploy/hosted/relay-changes.ts "$1" "$TARGET") || {
    why_relay="（判断失败，按要发，原因见上）"
    return 0
  }
  note_relay="（中转包没有变化，跳过）"
  [ "$(jq -r .changed <<<"$out")" = true ] || return 1
  why_relay="（$(jq -r '.reasons | join("；")' <<<"$out")）"
}

# consider <部分> <线上的提交> <判断函数> [参数…]：这一部分在线上和要发布的提交之间有改动（判断函数说了算；线上的
# 提交本地没有时也算有）就加进计划；不发布时把原因记在 note_<部分>。线上已经包含要发布的提交（比它新）时不发布：
# 那等于回退，回退用各自的 rollback。
plan=()
why_relay=""
why_live=""
why_hosted=""
consider() {
  local part=$1 base=$2 check=$3
  shift 3
  printf -v "note_$part" '%s' "（无相关改动，跳过）"
  [ "$base" != "$TARGET" ] || return 0
  if git cat-file -e "$base^{commit}" 2>/dev/null; then
    if git merge-base --is-ancestor "$TARGET" "$base"; then
      printf -v "note_$part" '%s' "（线上已包含 $(short "$TARGET")，跳过；要回退用 rollback）"
      return 0
    fi
    "$check" "$base" "$@" || return 0
  fi
  plan+=("$part")
}
if [ "$SKIP_RELAY" = 1 ]; then note_relay="（--skip-relay，跳过）"; else consider relay "$relay_sha" relay_changed; fi
# live 上有要发布的提交里没有的程序改动。版本提交只改版本号，不算。
live_has_more() {
  local base
  base=$(git merge-base "$live_sha" "$TARGET" 2>/dev/null) || return 1
  ! git diff --quiet "$base" "$live_sha" -- "${LIVE_PATHS[@]}" ':!apps/cli/package.json'
}
# 公开时 live 装的必须就是 X.Y.Z 这个包。已经装好了就不再升级一次；live 比它新时不往回装。
consider_public_live() {
  if [ "$live_version" = "$VERSION" ] && [ "$live_sha" = "$TARGET" ]; then
    note_live="（已经是 ${VERSION}，不再升级）"
    live_done=1
  elif [ "$live_version" = "$VERSION" ]; then
    echo "live 已经是 ${VERSION}，但提交是 ${live_sha:0:9}，不是 ${TARGET:0:9}：同一个版本号不能有两份内容。重新运行 pnpm release prepare，换一个版本号。" >&2
    exit 1
  elif live_has_more; then
    echo "live（${live_version}）里有 ${VERSION} 没有的改动：本机不往回装。重新运行 pnpm release prepare，从现在的 master 发。" >&2
    exit 1
  else
    plan+=(live)
  fi
}
if [ "$PUBLIC" = 1 ]; then
  consider_public_live
else
  [ "$SKIP_LIVE" = 1 ] || consider live "$live_sha" paths_changed "${LIVE_PATHS[@]}"
fi
consider hosted "$hosted_sha" paths_changed "${WEB_PATHS[@]}"

has() { [[ " ${plan[*]-} " == *" $1 "* ]]; }
# 只升级本机时，先看发布计划，只有要跑托管检查才需要浏览器。
if [ "$PUBLIC" != 1 ] && { has relay || has hosted; }; then
  "${NODE[@]}" deploy/release/browsers.ts "$TARGET" ${skip_checks[@]+"${skip_checks[@]}"}
fi
# mark <部分>：发布就写目标提交（和原因），否则写不发布的原因。
mark() {
  local note="note_$1" why="why_$1"
  if has "$1"; then echo "→ $(short "$TARGET")${!why}"; else echo "${!note}"; fi
}
live_line="（--skip-live，跳过）"
[ "$SKIP_LIVE" = 1 ] || live_line="$(short "$live_sha") $(mark live)"
echo
if [ "$TARGET" = "$HEAD_SHA" ]; then
  echo "master $(short "$HEAD_SHA")"
else
  echo "发布 $(short "$TARGET")（--ref，不是 master HEAD $(short "$HEAD_SHA")：HEAD 多出的 $(git rev-list --count "$TARGET..$HEAD_SHA") 个提交不发布）"
fi
echo "  中转      $(short "$relay_sha") $(mark relay)"
echo "  live      ${live_line}"
echo "  nightly.vibench.dev 托管 Web  $(short "$hosted_sha") $(mark hosted)"
[ "$PUBLIC" != 1 ] || echo "  公开      ${VERSION}：本机升级成功后，推公开快照 ${CONFIRM}，发 GitHub Release，切换 app 站，发官网和 Discord 公告"
echo

if [ ${#plan[@]} -eq 0 ] && [ "$PUBLIC" != 1 ]; then echo "都是最新的，没有要发布的。"; exit 0; fi

# live 的包要用和现在装的同一个团队的 Developer ID 签名：vibench upgrade 拒绝签名团队变了的包（没签名也算），隐私授权
# 按签名团队记。VIBENCH_CODESIGN_IDENTITY 设了就照用；没设时读现在装的 bin/vibench 的团队，在钥匙串里找这个团队的
# Developer ID Application 身份，正好一个就用它的 SHA-1（证书续期后同名的有两个，codesign 会拒绝有歧义的名字）。
# 找不到或不止一个就在这里拒绝，不等到构建、发布了中转之后才失败。
SIGN_ADVICE="设 VIBENCH_CODESIGN_IDENTITY（security find-identity -v -p codesigning 里的 SHA-1 或引号里的全名）再运行"
sign_line=""
# pick_identity：找到就 export VIBENCH_CODESIGN_IDENTITY、写 sign_line，否则退出。
pick_identity() {
  local team found n sha name
  team=$(codesign -dv "$VIBENCH" 2>&1 | sed -n 's/^TeamIdentifier=//p') || true
  if [ -z "$team" ] || [ "$team" = "not set" ]; then
    echo "要发布 live，但现在装的 ${VIBENCH} 没有 Developer ID 签名（codesign -dv 读不出团队），推不出该用哪个签名身份：${SIGN_ADVICE}。" >&2
    exit 1
  fi
  found=$(security find-identity -v -p codesigning |
    grep -E "^ *[0-9]+\) [0-9A-F]{40} \"Developer ID Application: .* \(${team}\)\"$") || true
  n=$(printf '%s' "$found" | grep -c .) || true
  if [ "$n" = 0 ]; then
    echo "要发布 live，但钥匙串里没有团队 ${team}（现在装的 live 的签名团队）的 Developer ID Application 身份（security find-identity -v -p codesigning）：没签名或换了团队的包会被 vibench upgrade 拒绝。把这个团队的证书导入钥匙串，或者${SIGN_ADVICE}。" >&2
    exit 1
  fi
  if [ "$n" != 1 ]; then
    printf '要发布 live，但钥匙串里团队 %s 的 Developer ID Application 身份不止一个，不知道用哪个：\n%s\n%s。\n' \
      "$team" "$found" "$SIGN_ADVICE" >&2
    exit 1
  fi
  sha=$(sed -E 's/^ *[0-9]+\) ([0-9A-F]{40}) .*/\1/' <<<"$found")
  name=$(sed -E 's/^[^"]*"(.*)"$/\1/' <<<"$found")
  export VIBENCH_CODESIGN_IDENTITY=$sha
  sign_line="${name}（钥匙串里团队 ${team} 唯一的 Developer ID，和现在装的 live 同一团队；证书 ${sha:0:8}…）"
}
# 其他平台（Linux、Intel Mac）的设备程序不在包里：公开的版本由 GitHub 在公开后打，附加到同一个 Release
# （.github/workflows/devices.yml）。--with-devices 才在本机编：有哪些平台看要发布的提交里命令行的 build:<系统>-<芯片>
# 脚本，早于它们的提交没有。Intel Mac 的（darwin-x64）打包前先试运行，没通过就不带（deploy/release/try-programs.ts）。
# 每个平台两个文件，放在安装包旁边，vibench upgrade --from 一起带到 live。
devices=none
device_platforms=()
if has live && [ "$WITH_DEVICES" = 1 ]; then
  devices=local
  names=$(git show "$TARGET:apps/cli/package.json" 2>/dev/null |
    jq -r '.scripts // {} | keys[] | select(test("^build:(darwin|linux)-")) | ltrimstr("build:")') || true
  while IFS= read -r name; do [ -z "$name" ] || device_platforms+=("$name"); done <<<"$names"
fi

if has live; then
  if [ -n "${VIBENCH_CODESIGN_IDENTITY:-}" ]; then
    sign_line="${VIBENCH_CODESIGN_IDENTITY}（VIBENCH_CODESIGN_IDENTITY）"
  else
    pick_identity
  fi
fi

# cli-binary 编译命令行再走一遍升级，日常的单测大多不跑它，所以发布 live 前总要跑，--skip-* 也不跳过。早于它的提交
# 没有这一组，那时日常的单测都跑它。
# 中转或托管 Web 要发布，构建前默认跑一次全部托管检查（含 Web 的 test:build 和中转的慢测试）。日常开发的
# `pnpm test:hosted --changed` 只认托管专属的代码，页面、导航这类改动弄坏托管检查要在这里拦下。
# 见 kb/docs/deployment.md。
# 总在要发布的提交的临时 worktree 里装依赖、跑检查，跑完删掉。主 checkout 现在是这个提交也不能直接用：检查排队和
# 运行时，别人可能在里面合入新提交。
check=""
check_command=()
cli_binary=""
! git grep -q "'cli-binary'" "$TARGET" -- scripts/test-run.ts || cli_binary=cli-binary
if [ "$PUBLIC" = 1 ]; then
  # 这个提交通过一次就够了：公开做到一半重来时不再等一遍。
  if [ "$public_checks" = 1 ]; then
    check_command=(pnpm test:hosted)
    check="pnpm test:hosted 和 pnpm typecheck（全部，约 10 分钟），在 $(short "$TARGET") 的临时 worktree 里跑（tmp/deploy-all/ 下，先装依赖，跑完删掉）"
  fi
elif has relay || has hosted || { has live && [ -n "$cli_binary" ]; }; then
  if { has relay || has hosted; } && [ ${#skip_checks[@]} -eq 0 ]; then
    check_command=(pnpm test:hosted)
    check="pnpm test:hosted（hosted-e2e、web-build、relay-slow${cli_binary:+、$cli_binary} 全部，约 8 分钟）"
  else
    selected=()
    if has relay || has hosted; then
      for suite in hosted-e2e web-build relay-slow; do
        [[ " ${skip_checks[*]} " == *" $suite "* ]] || selected+=("$suite")
      done
      check="跳过 ${skip_checks[*]}"
    fi
    ! has live || [ -z "$cli_binary" ] || selected+=("$cli_binary")
    if [ ${#selected[@]} -gt 0 ]; then
      check="运行 ${selected[*]}${check:+，$check}"
      # 要发布的提交早于这个脚本时，用主 checkout 里的。
      runner=scripts/deploy-checks.ts
      git cat-file -e "$TARGET:$runner" 2>/dev/null || runner="$PWD/$runner"
      check_command=(pnpm exec "${NODE[@]}" "$runner" "${selected[@]}")
    fi
  fi
  [ ${#check_command[@]} -eq 0 ] ||
    check="${check}，在 $(short "$TARGET") 的临时 worktree 里跑（tmp/deploy-all/ 下，先装依赖，跑完删掉）"
fi
[ -z "$sign_line" ] || echo "live 签名：${sign_line}"
if [ ${#device_platforms[@]} -gt 0 ]; then
  joined=$(printf '、%s' "${device_platforms[@]}")
  echo "live 带上的设备程序：${joined#、}（各有 Dispatcher 和命令行，供这些平台的设备下载）"
  [[ " ${device_platforms[*]} " != *" darwin-x64 "* ]] ||
    echo "其中 darwin-x64 打包前先试运行，没通过就不带它，live 照常升级"
elif has live; then
  if [ "$WITH_DEVICES" = 1 ]; then
    echo "这个提交还没有设备程序，--with-devices 不起作用"
  elif [ "$PUBLIC" = 1 ]; then
    echo "其他平台（Linux、Intel Mac）的设备程序由 GitHub 在公开后打，打好一个就附加一个"
  else
    echo "live 不带 Linux 和 Intel Mac 的设备程序，这些平台的设备装不了、也升不到这一版。要测它们就加 --with-devices"
  fi
fi
[ -z "$check" ] || echo "构建前检查：${check}"
[ -z "${sign_line}${check}" ] || echo

if [ "$DRY" = 1 ]; then echo "（--dry-run，到此为止）"; exit 0; fi
if [ "$YES" != 1 ]; then
  [[ " ${plan[*]} " == *" live "* ]] && echo "注意：升级 live 会结束 live 上所有正在进行的会话。"
  read -r -p "按上面的计划发布？[y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]] || { echo "已取消"; exit 1; }
fi

# 托管检查用的环境文件：不进仓库，临时 worktree 里要从主 checkout 复制过去。
ENV_FILES=(.pc_env apps/web/.env)
# 在要发布的提交的临时 worktree 里跑选中的检查。
check_in_worktree() {
  mkdir -p tmp/deploy-all
  WT=$(mktemp -d "$PWD/tmp/deploy-all/$(short "$TARGET").XXXXXX")
  git worktree add --detach "$WT" "$TARGET"
  local f
  for f in "${ENV_FILES[@]}"; do
    [ ! -f "$f" ] || cp -p "$f" "$WT/$f"
  done
  # 发布的检查在本机跑，不发到这个仓库配的测试机（LOCAL）；以前在同样的代码上通过过也重跑（FRESH）。
  (cd "$WT" && pnpm install --frozen-lockfile && VIBENCH_TEST_LOCAL=1 VIBENCH_TEST_FRESH=1 "${check_command[@]}" && { [ "$PUBLIC" != 1 ] || pnpm typecheck; })
  if [ "$PUBLIC" = 1 ]; then
    mkdir -p "$(dirname "$checks_file")"
    jq -n --arg build "$TARGET" '{$build, by: "deploy_all.sh：pnpm test:hosted 和 pnpm typecheck"}' >"$checks_file"
  fi
}

# 先检查、构建，再连着发布：live 和托管 Web 之间 API 版本不一致的时间尽量短。
# 托管检查含 Web 的 test:build（WebKit 检查，防止发出坏的 sw.js）。
# 构建都带 --ref：从那个提交 git archive，不读工作区，也不受检查期间别人在 checkout 里新提交的影响。
if [ ${#check_command[@]} -gt 0 ]; then
  step "托管检查：$check"
  check_in_worktree
  remove_worktree
fi
has relay && { step "构建中转"; pnpm relay:release build --ref "$TARGET"; }
if has hosted; then
  step "构建托管 Web"
  hosted_build=$(pnpm -s hosted build --profile nightly --ref "$TARGET")
  hosted_archive=$(jq -er '.archive | strings | select(length > 0)' <<<"$hosted_build")
  hosted_sha256=$(jq -er '.sha256 | strings | select(length > 0)' <<<"$hosted_build")
  hosted_deploy=(--profile nightly --host "$HOST" --yes --archive "$hosted_archive" --sha256 "$hosted_sha256")
  echo "包：${hosted_archive}"
fi
archive=""
# 上次停在升级之前的话，正式版的包已经打好了：同一个版本号不打第二份。
built_before() {
  archive="$PWD/tmp/releases/vibench/vibench-${VERSION}-darwin-arm64.tar.gz"
  [ "$PUBLIC" = 1 ] && [ -f "$archive" ] &&
    [ "$(jq -r '.channel + " " + .build' "${archive%.tar.gz}.release.json" 2>/dev/null)" = "stable $TARGET" ]
}
if has live && built_before; then
  echo "包：${archive}（上次打好的）"
  exec 9<"$archive"
elif has live; then
  # 进度在标准错误，标准输出只有一行结果。升级用这次打出的那个包：tmp/releases/vibench 里还有以前的包。
  step "构建 live 的安装包（pnpm release build，签名）"
  build_args=(--ref "$TARGET")
  [ "$PUBLIC" != 1 ] || build_args+=(--version "$VERSION" --channel stable)
  build_args+=(--devices "$devices")
  built=$(pnpm -s release build "${build_args[@]}")
  archive=$(jq -r '.archive // empty' <<<"$built")
  [ -n "$archive" ] || { echo "pnpm release build 没有给出包的路径" >&2; exit 1; }
  echo "包：${archive}"
  # 一直开着它到脚本结束：升级之前别处又打了本地包时，自动清理不删正开着的（deploy/release/tidy.ts）。
  exec 9<"$archive"
  # 少一个就停在这里：升级只带上包旁边有的，少了要到设备来下载时才发现。构建说了不带的平台除外。
  programs=0
  device_files=$(jq -r '.devices // [] | .[]' <<<"$built")
  while IFS= read -r file; do
    [ -n "$file" ] || continue
    [ -s "$file" ] || { echo "设备程序不在构建产物里：${file}" >&2; exit 1; }
    programs=$((programs + 1))
    echo "设备程序：${file}"
  done <<<"$device_files"
  left_out=$(jq -r '.leftOut // [] | join("、")' <<<"$built")
  [ -z "$left_out" ] || echo "没有带上的设备程序：${left_out}，试运行没有通过，原因见上面的构建输出"
  expected=$((2 * (${#device_platforms[@]} - $(jq -r '.leftOut // [] | length' <<<"$built"))))
  [ "$programs" = "$expected" ] || {
    echo "设备程序只编出 ${programs} 个，应当有 ${expected} 个" >&2
    exit 1
  }
fi
# 用这次构建的归档做上传检查。权限或内容有问题时，在任何线上版本切换前退出。
if has hosted; then
  step "检查托管 Web 归档"
  pnpm -s hosted deploy "${hosted_deploy[@]}" --check-only
fi
# 手机网页和安装演练都在动线上之前做完：升级 live 之后只剩推送、上传和切换。
if [ "$PUBLIC" = 1 ] && has live; then
  step "备好公开要用的附件和手机网页，在本机演练"
  pnpm -s release public "$VERSION" --confirm "$CONFIRM" --before-live --package "$archive"
fi
has relay && { step "发布中转"; pnpm relay:release deploy --host "$HOST" --yes; }
has live && { step "升级 live"; live_cli upgrade --from "$archive" --yes; live_done=1; }
has hosted && { step "发布托管 Web"; pnpm hosted deploy "${hosted_deploy[@]}"; }

step "线上版本"
echo "中转      $(pnpm -s relay:release status --host "$HOST" | jq -c '{current, versions}')"
if [ "$SKIP_LIVE" = 1 ]; then
  echo "live      （--skip-live，跳过）"
else
  live_status=$(live_cli status --json | jq -c '{version, build}')
  echo "live      $live_status"
fi
echo "托管 Web  $(pnpm -s hosted status --profile nightly --host "$HOST" | jq -c '{current, versions}')"
if [ "$PUBLIC" = 1 ]; then
  step "公开 ${VERSION}"
  public_said=1
  pnpm -s release public "$VERSION" --confirm "$CONFIRM"
fi
