---
created: 2026-09-29
updated: 2026-12-29
tags:
  - deploy
  - live
  - portless
  - launchd
---

# 在自己的 Mac mini 上运行 Vibench（正式环境 live）

live 是安装版，根目录是 `~/.vibench`，代码在 `versions/<版本>/`，`current` 指向当前版本。数据不在 git 工作区里。两个 LaunchAgent `com.vibench.server`、`com.vibench.dispatcher` 负责运行，主设备通过配对令牌连接 Server。

本机 Server 监听 4630，浏览器入口 4638，Portless 地址是 `https://vibench-live.localhost`。手机通过托管 Web 和中转连接；dev 使用独立的 `~/.vibench.dev` 和 4620/4621。

## 部署

日常发布用下面的脚本；只升级主机也可以构建签名包后运行 `~/.vibench/bin/vibench upgrade --from <包>`。升级、回滚、setup、卸载、停止或重启 live Dispatcher 都会结束会话，agent 操作前必须征得用户同意。预检、快照、自动回退和签名规则见「安装版」。

### 一次发布全部

根目录的 `./deploy_all.sh` 有两种用法：

- **升级本机并公开**（默认）：live 装正式版 X.Y.Z 的包，升级成功后把同一个包公开给所有用户。先运行 `pnpm release prepare`，步骤见「发布稳定版」。没带它打印的 `--confirm` 就停下，什么都不做。
- **只升级本机**（`--local-only`）：把 master 上的一个提交（默认 HEAD）发布到中转、live 和 `nightly.vibench.dev`。版本号带 `-local`，稳定版的 app 站和用户那边不变。改动还不能给用户、要先在真实环境里试的时候用。

```sh
./deploy_all.sh --confirm <树前 12 位> --ref <版本提交> [--dry-run | --detach --yes]
./deploy_all.sh --local-only [--dry-run | [-y|--yes] [--detach]] [--with-devices] [--skip-relay] [--skip-live] [--ref <提交>] [测试选项…]
```

| 参数 | 作用 |
|---|---|
| `--ref <提交>` | 发布 master 上的这个提交，默认 HEAD。HEAD 上已有还不想上线的工作时用，见下面「发布 master HEAD 以外的提交」 |
| `--dry-run` | 只查线上版本、打印计划，不建 worktree、不构建、不发布 |
| `-y`, `--yes` | 不再询问确认 |
| `--detach` | 在独立进程组里后台运行，必须同时传 `--yes` 或 `-y`。启动后打印日志路径 |
| `--confirm <树前 12 位>` | 公开内容的树，`pnpm release prepare` 打印的。和准备好的不是同一棵就拒绝。公开时一定要带 |
| `--local-only` | 只升级本机，不公开。下面几项都要和它一起用：公开时一定跑全部托管检查和类型检查，不能跳过 |
| `--with-devices` | 在本机也编出 Linux 和 Intel Mac 的设备程序，见下面「live 默认不带其他平台的设备程序」 |
| `--skip-relay` | 不发布中转，即使它的包变了 |
| `--skip-live` | 不查也不发布 live |
| `--skip-hosted-e2e` | 跳过托管 Web 与隧道的端到端测试（`apps/e2e` 的 `test:hosted`） |
| `--skip-web-build` | 跳过 Web 构建产物测试（`apps/web` 的 `test:build`） |
| `--skip-relay-slow` | 跳过中转的慢读与资源占用测试（`apps/relay` 的 `test:slow`） |

**在 Vibench 会话里只升级本机**，在 master 上按这三步操作。

1. 本节下面有「下一次发布 live 要多做的事」时先读。运行 `./deploy_all.sh --local-only --dry-run`，核对要发的提交和各部分的计划。向用户说明升级 live 会结束所有正在进行的会话，先征得用户同意。
2. 运行 `./deploy_all.sh --detach --yes --local-only --ref <已确认的提交>`，保留预演时选的跳过选项。记录它打印的 `tmp/deploy-all/` 下的日志路径。升级 live 会结束发起发布的会话，独立进程组会继续完成后续发布。会话里没传 `--detach` 会在查询前拒绝，`--dry-run` 和 `--skip-live` 除外。
3. 启动命令退出 0 只表示已启动。检查日志最后一行，`DONE 0` 表示成功，其他数字是失败退出码。没有 `DONE` 时先检查是否仍在运行，避免重复发布。发布后核对线上版本。

**同一时间只有一次发布**：脚本运行时占着 `tmp/deploy-all/lock/`，后来的立刻停下，说明谁在发、哪个提交、从什么时候开始。进程已经不在的锁自动接管，不用手动删。`--dry-run` 不占锁。`pnpm release` 的 `prepare`、`public`、`stable`、`withdraw` 用同一把（`deploy/release/lock.ts`）。

脚本只在查询 live、执行升级和复查 live 的三个 `vibench` 子进程里移除四个会话标记（见「入口与配置」），兼容尚未支持会话内管理命令的旧安装版。构建仍继承原环境，签名身份、代理和 PATH 里的 rm-guard 都保留。无需另写清理环境的脚本。

三个测试选项可以组合。例如 `./deploy_all.sh --local-only --dry-run --skip-hosted-e2e --skip-relay-slow` 会在计划里只保留 Web 构建产物测试。计划包含中转或托管 Web 时才运行这三组测试。发布 live 总要跑编译出的命令行的测试（`cli-binary`，约 30 秒），没有跳过的选项。发布目标、实际构建、live 安装包的冒烟检查和上线探活仍按发布计划执行。

- 先查三处线上的版本，和要发布的提交（默认 master HEAD，`--ref` 指定别的）比：中转、托管 Web 查 VPS 上的当前版本；live 查 `~/.vibench/bin/vibench status --json` 的 `build`（构建这个版本的提交），不再找 live worktree。托管 Web 的包所依赖的目录没有改动就跳过；中转按它的包会不会变判断（见下面「中转要不要发」）；live 只差 `kb/` 和 `.md` 时也跳过，不白白结束会话。线上已经包含要发布的提交（比它新）的部分也跳过，计划里写「线上已包含 <提交>」：发它等于回退，回退用各自的 `rollback`。
- **live 的签名身份**：`vibench upgrade` 拒绝签名团队变了的包，没签名也算（见「升级与回滚」的签名核对），所以 live 的包要用和现在装的 `~/.vibench/bin/vibench` 同一个团队的 Developer ID 签名。设了 `VIBENCH_CODESIGN_IDENTITY` 就照用（计划下面写「live 签名：<值>（VIBENCH_CODESIGN_IDENTITY）」）；没设（或设成空）时脚本自己找：`codesign -dv ~/.vibench/bin/vibench` 读团队，在 `security find-identity -v -p codesigning` 里找这个团队的 `Developer ID Application: …`，正好一个就传它的 SHA-1 给 `pnpm release build`（证书续期后会有两个同名的，codesign 拒绝有歧义的名字），计划下面写证书名和团队。现在装的没有团队（ad-hoc 或没签名）、钥匙串里没有这个团队的、或者不止一个，都在打印计划后拒绝，什么都不构建，`--dry-run` 也一样；这时设 `VIBENCH_CODESIGN_IDENTITY`（SHA-1 或引号里的全名）再运行。Atlas 上钥匙串里只有一个 Developer ID（团队示例 EXAMPLE123），日常发布不用设。
- 打印计划，确认后（`--yes` 不问）依次：中转或托管 Web 要发布时默认先跑一次完整的 `pnpm test:hosted`（托管 e2e、Web 的 `test:build`、中转的 `test:slow` 和 `cli-binary`，约 8 分钟；只发 live 时只跑 `cli-binary`；日常开发的 `--changed` 只认托管专属的代码，页面、导航这类改动弄坏托管检查要在这里拦下；计划里会打印这一步；在要发布的提交的临时 worktree 里跑，见下一条）、构建中转和托管 Web 的包、`pnpm release build` 打 live 的签名包（见「构建发布包」；三个构建都带 `--ref <要发布的提交>`，从那个提交 `git archive`，不读工作区，检查期间别人在 checkout 里新提交了也不影响），然后连着发布中转 → live（`~/.vibench/bin/vibench upgrade --from <这次打的包> --yes`）→ 托管 Web，让 live 与托管 Web 的 API 版本不一致的时间尽量短。中间一步失败就停下，已发布的部分不回退；live 升级失败时 `vibench upgrade` 自己退回原来的版本（见「升级与回滚」）。最后打印三处的版本，live 是 `vibench status --json` 的 `{version, build}`。
- **托管检查总在要发布的提交的临时 worktree 里跑**，要发布的就是 master HEAD 时也一样：检查要排队、要跑几分钟，这期间别人会在主 checkout 里合入新提交，在那里跑就会测到别的提交（2026-12-16 发 `c9746482` 时实际测的是 `c1535d24`）。脚本在 `tmp/deploy-all/<提交>.XXXXXX` 建 worktree，复制 `.pc_env`、`apps/web/.env`，执行 `pnpm install --frozen-lockfile` 后运行选中的测试。结束、失败或中断时把 `tmp/test-runs/` 日志复制回主 checkout 并删除 worktree。三组都跳过时省去这个 worktree 和依赖安装。
- 升级用的是这次构建打印出的那个 `.tar.gz`，不是 `tmp/releases/vibench/` 整个目录：目录里留着以前的包，`--from <目录>` 遇到多个 `release.json` 会拒绝。脚本从打完包到结束一直开着这个文件，这期间别处再打本地包，自动清理也不会删它（见「构建发布包」的「清理旧的本地包」）。
- **live 默认不带其他平台的设备程序**（Linux、Intel Mac，见「设备程序」），计划里有一行说明。公开的版本由 GitHub 在公开后打；没公开的版本没有，这些平台的设备装不了，协议版本变了还会断线，直到主机装上有它们的版本。要拿它们测没公开的版本，就用 `./deploy_all.sh --local-only --with-devices`：在本机编出来，和包一起装进 live。这时先核对它们都在包旁边，少了就停下，什么都不发布。只有 Intel 的例外：试运行没通过时构建不带它，这里打印「没有带上的设备程序」，live 照常升级。
- `--dry-run` 只查版本、打印计划，查询是只读的（VPS 上经 SSH，live 是本机的 `vibench status`）；不建临时 worktree，不装依赖、不构建。
- **中转要不要发**：看它的包会不会变，依据是构建实际打进包的东西，不是路径表（`deploy/hosted/relay-changes.ts`，P47）。
  - **打包结果**：把线上的提交和要发布的提交各 `git archive` 一份（和构建一样），用 esbuild 打包 `apps/relay/src` 下的全部模块和它们 import 的工作区文件，第三方包留作 external，比较两边的输出。没用到的导出被 tree-shaking 去掉，所以只涨 `API_VERSION`、只改 `packages/http` 的类型、只改注释都不算。真实的中转不 import `TUNNEL_VERSION`（它原样转发密文帧），只改它也不发。
  - **第三方包的版本**：从两边的锁文件里，取中转的模块实际 import 的包（现在是 drizzle-orm、ws、zod）及其 `dependencies` 的版本比较。peer 不顺着走：它由使用方提供，使用方 import 它时已经算进来了。所以锁文件里别的包、或者只经 drizzle 的 peer 连过来的 `@types/node` 变了都不算。整份锁文件也复制进包（`dependency-lock.yaml`），只供查看，不算。
  - **原样进包的**：`apps/relay/drizzle` 和构建脚本 `deploy/hosted/cli.ts`（写死 Node 版本、`relay-admin`、esbuild 的参数）有改动就发。`relayBuild` 新复制别的路径时，`deploy-all.test.ts` 的检查会失败，提醒在 `relay-changes.ts` 里补上。
  - 计划里中转一行写原因，例如「→ abc1234（代码：packages/connection/src/relay.ts；依赖：zod@4.6.5 → zod@4.7.0）」；不发时写「中转包没有变化，跳过」。分析失败（例如那个提交打包不了）就按要发，写「判断失败，按要发」，原因打在计划上面。
  - 分析在本机临时目录里做，每次约 1–2 秒，`--dry-run` 也做；不装依赖、不建 worktree，也不碰工作区。
  - `--skip-relay` 留着：中转的包变了但这次不想发时用，计划里写「--skip-relay，跳过」。
- **中转程序只在本机发**：发布机的钥匙不存到 GitHub，GitHub Actions 不发中转。三种入口：
  - 日常随 `./deploy_all.sh`：包变了才构建，在 live 之前发（计划里的「中转」一行）。
  - 只发中转：先 `pnpm relay:release build --ref <提交>`，再 `pnpm relay:release deploy --host vibench-hosted --yes`。
  - 回滚：`pnpm relay:release rollback <40 位 SHA> --host vibench-hosted --yes`。能退到哪些版本，先看「官方中转的硬上限」和「中转成员与准入码」里的回退规则。
  - 公开时一定先发中转再升级 live。走「自动发布」时它不随着发，先用上面第二种把中转发到最新。
- `--skip-live` 不查也不发布 live；它不绕过 Web 与 Server 的 API 版本闸门，发布后两端必须一致。
- **发布 master HEAD 以外的提交**：HEAD 上已有还不想上线的工作时，用 `./deploy_all.sh --local-only --ref <提交>`（先 `--dry-run` 看计划）。要公开就用 `pnpm release prepare --ref <提交>`，它把版本提交放在 `release/X.Y.Z` 上。
  - 提交解析不出来，或者不在 master 上（不是 HEAD 的祖先），就拒绝，什么都不查。例外是 `prepare` 放在 `release/X.Y.Z` 上的版本提交：唯一的父提交在 master 上，而且只改了 `apps/cli/package.json` 和 `CHANGELOG.md`。`--ref` 指向 HEAD 时和不带一样。
  - **构建用的是当前 checkout 的构建脚本**，只有源码取自 `--ref`。两边对安装包内部的约定变过时（例如 2026-12-07 去掉 Node 之后构建之前的提交），冒烟失败、打不出包：在检出那个提交的副本里构建，再 `vibench upgrade --from`（`私有归档·2026-12-07-rl-p4-drill.md`）。
  - 计划第一行写「发布 <提交>（--ref，不是 master HEAD <HEAD>：HEAD 多出的 N 个提交不发布）」。和线上比、中转要不要发（见上面「中转要不要发」）都按这个提交。
  - 三个构建带 `--ref`，发布照常连着做。最后打印的版本里，这次发布了的部分都应该是这个提交；再核对 `http://127.0.0.1:4630/api/version` 和 `https://nightly.vibench.dev/build.json` 的 API 版本一致，手机上的 Web 才不会停用。
  - 2026-11-15 发 6a5dbed2 时这些是手动做的（`私有归档·2026-11-15-ri-release2.md`），现在都在脚本里（`私有归档·2026-11-15-ri-deploy-ref.md`）。
- 测试：`deploy/test/deploy-all.test.ts` 和 `deploy-all-public.test.ts`（`pnpm test:deploy`）在临时仓库和临时 `HOME` 里运行真的脚本，`pnpm` 和 `~/.vibench/bin/vibench` 是假的（`deploy/test/fake-deploy-tool`），碰不到 VPS 和真实的 `~/.vibench`。

#### 下一次发布 live 要多做的事

做完的删掉，整节做完就删整节。

- **首次装含一小时回收的版本前**，先按[装机前的只读名单](../plans/2026-12-29-worktree-recycle/index.md#装机前的只读名单)生成名单给用户看。名单按装机后一小时预计到期的范围生成。启动时已经到期的记录会留约一小时再自动清理。装机后按 `kb/next-up.md` 核对。

升级由后台更新程序做、升级前复制设备库，这两样 2026-12-25 升到 1.4.0 时第一次在 live 上走，都正常。

- **在测试机的长期安装上还有四步没走。** 1.4.0 公开之前不走（2026-12-24 定的），以后补做时照这里。 开发时的走查（2026-12-24）在沙箱里做，后台服务和 Agent 都是替身，这四样看不到。测试机上要先装着带这套流程的版本，再往上升一版；走之前先问用户，并确认没有远程测试在跑。
  1. 真实的 claude 正在执行一条命令时升级，看到 `run/upgrade.json` 的 `phase` 是 `starting` 时，对自己启动的 `vibench upgrade` 那个进程 `kill -9`。应当在一两分钟内自动回到旧版本，会话能接着做，那条没做完的命令没有重复的记录。
  2. 接着在 5 分钟内再中断一次同一条会话。应当停在「会话已中断」，要人发消息才继续，不会反复自动继续。
  3. 退回之后，claude 自己的对话记录会比换回来的会话数据多出最后几句。发一条消息问它刚才做到哪里，应当答得上来，页面上不报错。
  4. 同样在 `starting` 时直接重启这台 Mac，登录后什么命令都不运行。应当自动回到旧版本，`vibench status` 正常。

### 出错时与回滚

先运行 `~/.vibench/bin/vibench status`，会话外可用 `~/.vibench/bin/vibench logs server`（或 `dispatcher`）查日志。升级失败会自动退回原版本，连同会话数据。升级中断（断电、被杀）后，重新登录会自动退回；不想重新登录就运行 `vibench upgrade --recover`。`status` 写着「没能退回」时，自动恢复已经试过、失败了，要在终端里运行 `vibench upgrade --recover` 自己选。具体行为见「升级与回滚」，自动恢复的日志在 `~/.vibench/logs/recover.log`。

后台更新程序（T126）出了问题：

- 停在哪一步都先看 `vibench status`。它写「正在换回」就等它做完，不要另外运行命令。写「意外停止」而且两个服务没起来：`vibench upgrade --recover`。
- 日志里写「后台更新程序没有启动」：它没注册上，已经自动改用旧做法，发布照样有效，把原因记下来。
- 要绕开它重发：`VIBENCH_UPGRADE_FOREGROUND=1 ./deploy_all.sh …`，整个升级在脚本的进程里做。问题查清之前每次都带上它。
- 它自己停不下来：`launchctl bootout gui/$(id -u)/com.vibench.updater`，再运行 `vibench upgrade --recover`。

`vibench rollback` 回到 `previous`。若新版本已迁移数据库或会话数据，需要换回升级前的，之后写入的数据会丢失；命令会说明并保留换下来的。不要手工删除当前库。

要换回库时，先看回滚用的那份快照（`vibench status` 的「最近的升级快照」）。里面的 `vibench.sqlite` 是链接，说明它已经搬到备份盘（见下文「备份归档到备份盘」）：接上备份盘，用 `dev-space restore <快照目录>/vibench.sqlite` 搬回来，再运行 `vibench rollback`。盘没接上就运行，命令会说找不到快照、不能回去，服务不停，什么都不改。

**live 已经升好、nightly 站没发成**：手机上的网页和 live 的接口版本不同，会停用，要尽快补上。原因处理好以后，构建已经在站上的（重新 `deploy` 会说 `immutable build already exists`）用 `pnpm hosted rollback <提交的 40 位 SHA> --profile nightly --host vibench-hosted --yes` 切过去。

### 备份归档到备份盘

下面是外部归档任务的示例。维护者在本机用 `kb/confidential/local-operations.md` 核对归档规则和备份盘挂载点，公开快照不含这份清单。迁移根目录后应同时核对归档来源和保护规则。

| 规则 | 做什么 |
|---|---|
| `live-migration-backups` | `~/.vibench/data/vibench.sqlite.bak-*`，也就是 Server 迁移前的副本和移除验证前的副本：满一天就全部挪到备份盘 |
| `live-upgrade-snapshots` | 每份升级快照里的 `vibench.sqlite`：第二天早上挪到备份盘（写完不到约 2.4 小时的先不动，躲开正在进行的升级），备份盘上留最近 3 份 |
| `live-store-migration-backups` | `~/.vibench/dispatcher/*/sessions.sqlite.bak-*`，也就是 Dispatcher 迁移设备库前的副本：满一天挪到备份盘，留最近 3 份 |
| `live-replaced-data` | 回滚和升级失败换下来的库（`backups/before-rollback-*`、`data/failed-*`、设备库旁边的 `sessions.sqlite.failed-*`），和漏放在 `backups/pre-*` 里的手工副本：满一天挪到备份盘，不自动删，里面可能有别处没有的数据 |
| `live-db-offsite` | 每天从运行中的库（`~/.vibench/data/vibench.sqlite`）用 `VACUUM INTO` 做一份快照，核对完整性后 gzip 到 `/Volumes/Backup/Archive/demo/sqlite-backups/live-db-offsite/`，保留 7 份每日、8 份每周 |
| `protect` | 保护库本身、`-wal`、`-shm`、身份备份、旧环境备份、安装版的版本目录、`current`、`previous`，以及各份备份里的 `*.toml` 和 `device-store/` |

「挪到备份盘」的做法：先复制到 `/Volumes/Backup/Archive/demo/` 下按相对 `$HOME` 的路径（`~/.vibench/backups/x` 复制到 `/Volumes/Backup/Archive/demo/.vibench/backups/x`），逐个核对 SHA-256，再删掉本机的，原处留一个指向它的**绝对路径符号链接**。被进程打开着的文件和符号链接本身都不动。备份盘没挂载时，这几条规则直接跳过。要把某一份拿回本机，用 `dev-space restore <原路径>`。2026-11-13 第一次运行后，`backups/` 里有 33 项、`data/` 里有 21 项是符号链接。

备份盘上因此有两棵树：搬迁之前归档的在 `Archive/demo/Code/vibench-live/.live/…`，搬迁时没动，它们的符号链接是绝对路径，随 `backups/`、`data/` 一起 rename 以后照样指向那里；之后归档的在 `Archive/demo/.vibench/…`。`dev-space restore` 对两边的链接都有效：2026-11-14 窗口之后用 `dev-space restore -n` 对旧树里 `backups/`、`data/` 的链接各试了一条，都找到了备份盘上的源。

**升级快照也搬走**（用户 2026-12-25 定，[方案](../plans/2026-12-25-backup-location/index.md)）：系统盘上不攒备份，代价是第二天以后要换回库时得先接上备份盘。升级照旧先写系统盘，因为直接写备份盘会让停服务的时间从约 16 秒变成约 55 秒，盘没接上还不能升级。系统盘上留几份由 `service.keep_snapshots` 定，开发主机应设为 1，默认 5。修改外部规则须另经用户批准。

- **只搬库文件，不搬整个快照文件夹**：库里存的 Claude API 密钥用 `config.toml` 里的 `agent_key` 加密，两样不能一起放到备份盘上。`device-store/` 是 APFS 克隆，留在原处几乎不占空间，扫描工具仍按全量显示。
- **手工备份直接写到备份盘**，目录名是 `<UTC>-<用途>/`，不写进 `~/.vibench`。盘没接上就停下来问用户。谁做的谁在用完后删掉，暂时留着的写进 `kb/next-up.md`。目录和命令在本机清单的「手工备份」。

备份盘上的旧归档树保持原位；它是明文 exFAT，包含敏感业务数据。主机的 relay 身份文件没有自动离机副本，数据库恢复不能代替身份恢复。搬动根目录或恢复归档时不要跟随所有符号链接复制，以免把整盘归档拷回来。

## 命令

在主机会话外运行 `vibench worktree scan [--json]`，立即检查各设备登记的 Coordinator worktree。默认只读。`vibench worktree scan --apply [--json]` 重新检查全部并删除符合自动回收条件的目录和分支，先保存 `tmp/`，其他被忽略的文件会丢失。两种命令遇到无法检查的记录都会列出原因，退出码非零。只走本机运行中的 Server 的 owner socket。

本机管理统一用 `~/.vibench/bin/vibench`；下文的 `vibench` 都指这份已安装的程序。以下命令默认在会话外使用，会话内的例外见「入口与配置」。

| 命令 | 用途 |
|---|---|
| `status [--json]`、`logs [server|dispatcher]` | 版本、健康状态和日志 |
| `open` | 在默认浏览器里打开 `http://127.0.0.1:<server.web_port>` 并显示地址，不经过 Portless。忘了端口或 Portless 打不开时用；Server 没有响应就报错，不开浏览器 |
| `upgrade --from <包>`、`rollback` | 升级或回滚；需先确认停机会话 |
| `service start|stop|restart|enable|disable [server|dispatcher]`、`service use-app [--undo]` | 管理后台服务及切换本机 Dispatcher 授权主体，详见「后台服务」 |
| `config list`、`config set <键> <值>` | 查看遮住密钥的配置或修改配置 |
| `user <用户名>`、`relay …`、`pair-link` | 账号、中转和托管设备配对 |
| `import-issues <目录>`、`stop-session <会话 ID>`、`remove-verification <Issue ID> …` | 本机业务运维，见 [Server 命令行](server-cli.md) |
| `import-dev --from <dev 数据库>`、`sync-dev <项目> --from <dev 数据库>` | 从指定源库复制数据，写 live 前先问用户 |

## 目录与进程

`~/.vibench` 保存 `bin/`、`versions/`、`device-binaries/`、`current`、`previous`、`config.toml`、`dispatcher.toml`、`data/`、`relay/`、`backups/`、`run/`、`logs/` 和设备的状态、worktree、附件。路径统一由 `@vibench/home` 拼出。

### 设备库

第 5 期起 Coordinator 的会话（`as_` 开头）、第 6 期起新开的 Issue 会话（`ses_` 开头）都在设备上运行。会话、条目和原生事件存于设备库 **`<根目录>/dispatcher/<Dispatcher id>@<Server 的主机_端口>/sessions.sqlite`**（带 `-wal`、`-shm`），权限 0600。live 主设备的库在 `~/.vibench/dispatcher/dsp_<主机名>@127.0.0.1_4630/`，子设备用各自的根目录。Server 的库里只有副本。

- **升级**：`vibench upgrade` 依次停止 Dispatcher、停止 Server、创建快照（连同本机设备库的副本）、切换版本、启动 Server 和 Dispatcher。Server 迁移保留升级前的 Issue 会话和时间线，使之只读。第 5 期迁过的 Coordinator 会话继续使用设备库。子设备发现协议版本不同后下载 Server 附带的二进制。
- **设备库迁移**：Dispatcher 打开库时迁移。已有迁移且还要继续迁移时，先将 WAL 并回主文件，在同一目录克隆一份可只读打开的 `sessions.sqlite.bak-<UTC>-before-<迁移名>`（权限 0600）。并回遇忙或无法克隆时用 `VACUUM INTO`。备份失败不迁移。全库检查前或备份后建索引前，主文件不超过物理内存一半就顺序读一遍，同次启动只读一次。每次成功开库后，按文件名里的 UTC 时间只留最近一份迁移备份。开库、迁移、触发器检查失败时都不删。删除失败记日志，下次启动再试。只清理本机当前 `state_dir` 里符合自动命名的文件，手动改名的副本、`.corrupt-*`、`backups/` 和 Server 的备份都保留。升级前的 Issue 原生事件在 Server 旧快照里。
- **只回滚了 Server 的库**（Dispatcher 保持新版本，设备上比快照走得更远）：连上时的对账把设备上的行整条重推、Server 漏掉的事件重推一遍，Coordinator 从快照的状态接着处理。已知的限制：快照里已经结束、没排着命令的会话，设备上在快照之后又跑了一轮再次结束，两边的 hello、welcome 都不列它，副本停在快照里那次结束的样子；下次它再有改动（再给它发消息）时才补上那一轮的 item 和事件。
- **设备库不可用时**：可用的 `state_dir` 中开库或写库失败时，Dispatcher 继续运行；`state_dir` 本身无法使用时，Dispatcher 启动失败。开库或写库失败时，hello 报 `sessionsStore.state = 'unavailable'` 和原因，`sessions.*` 回 `store_unavailable`，Server 把它当作没送到，超过 30 秒页面上显示等设备；原因只在 Dispatcher 和 Server 的日志里。坏库（`quick_check` 不过）被改名成 `sessions.sqlite.corrupt-<UTC>`（连同 `-wal`、`-shm`）并新建，这台设备上的会话在 Server 看来是「设备上的记录丢了」。程序被回滚到不认识库里迁移的版本时（`store_ahead`）库不动、同样不可用。
- **备份和归档**：`vibench upgrade` 把本机设备库的副本放在快照旁边的 `device-store/`，只供退回和回滚用，只留最近一次升级的那份，不算备份：它和原库在同一块盘上。要整台机器的备份或归档 `~/.vibench` 时，设备库里有 MCP 凭据和原生事件，按密钥同等对待；原生事件在会话结束后保留 7 天。开发主机上 Dispatcher 迁移前的副本和换下来的设备库例外，照「备份归档到备份盘」搬过去。Claude 图片只留类型和字节数，Codex 每回合只留最后一份累计 diff，调整前的原图无法从改写后的库恢复。
- **收回磁盘空间**：首次启动后分批处理旧事件，完成时日志有 `finished reducing stored images and cumulative diffs`。下次启动时，若空闲页超过四分之一且可用磁盘空间至少为库文件的两倍，恢复会话前会执行 `VACUUM`。空间不足或整理失败会记日志，照常启动。可以等下次发布重启，别为此中断会话。
- **单独重启 Server 不要停超过 10 分钟**：Coordinator 的会话在 Server 不在时照常工作，它们调 Server 上的工具要经过设备上的 MCP 中继（协议 v28 起，`kb/docs/dispatcher-internals.md`「MCP 中继」）：Server 不在时调用被扣着，回来后约 0.5 秒内转过去，Agent 看到的只是一次慢的调用。一次停机连续满 10 分钟后，调用立刻得到连接被拒的错误（和没有中继时 Agent 看到的原文相同），直到 Server 回来；工具不会消失，回来后直接能用。v28 以前的设备没有中继：停超过约 20 秒就可能永久失去工具，只能换会话。Dispatcher 自己的连接在 Server 起来后按 1、2、4 … 最多 30 秒的退避重连，比中继晚；这段时间只影响设备页和推送，不影响工具调用。
- **发布时 Dispatcher 要一起重启**：Server 不再管旧的 `as_` 进程，空闲释放也在设备上，只重启 Server 不会清掉旧进程。`deploy_all.sh` 和 `vibench upgrade` 都是两边一起重启，没有问题；dev 用 `process-compose` 只重启 server 时，旧的 `as_` 进程会留着。
- 「出了问题看哪里」：排查一条设备会话的原生事件读设备库，见 `kb/docs/server-cli.md`「检查一条会话」；设备库在子设备上就登录那台机器用 `sqlite3 -readonly` 查（node 的 `vibench` 不随自动升级更新，不带 `--device-db`）。

#### 设备库迁移后的整批回滚

主设备不用手工处理：`vibench rollback` 和升级失败后的自动退回，把程序、Server 的库、本机的设备库一起换回同一个版本（见「升级与回滚」）。换回去之后，快照之后新开的 Issue 和 Coordinator 会话不在了，原有的会话能继续。

两版的设备库迁移相同时设备库不换，里面留着新版开的会话，旧版连上 Server 后会把它们停掉搁置。退到不认识 Pi 的版本（没有 `coordinator_config_colon` 迁移的）之前，`vibench` 先把设备库里还标着在运行的 Pi 会话记成已结束（`db-tools end-device-sessions`）：设备端崩溃或被强制结束时会留下这样的行，旧版一启动就去恢复它们，会因此打不开这台机器的任何会话。

要手工换的是下面两种，用的是 Dispatcher 迁移前自己留的 `sessions.sqlite.bak-<UTC>-before-<迁移名>`。它只能退回最近一批设备库迁移之前：先确认文件名里的迁移名和时间与目标版本对应，跨多次迁移要另找手工留存的备份，找不到就先停下。开发主机上它满一天会搬到备份盘，原处是链接，先接上盘。

- **子设备**：它们跟着主设备换程序，设备库不会自动换回。主设备退回旧版本之后，迁移过设备库的子设备会报 `store_ahead`，上面的会话暂不可用。逐台等它连上来、换回旧版的程序，再换设备库。
- **主设备上 `vibench rollback` 说没有会话数据的副本**：现在的版本是由没有这个功能的旧 `vibench` 升上来的，或者副本被删了。先换设备库，再运行 `vibench rollback`。

换一台设备的设备库：

1. 停止这台设备的 Dispatcher。
2. 在它实际的 `state_dir` 里，把 `sessions.sqlite` 和现存的 `sessions.sqlite-wal`、`sessions.sqlite-shm` 分别改名留存，再将备份复制为 `sessions.sqlite`，保留 0600 权限。
3. 启动 Dispatcher（主设备由 `vibench rollback` 启动），确认日志里没有新的 `store_ahead`。
4. 给这台设备上升级前的一条会话发消息，确认能继续。

#### 第 6 期发布说明

- 升级前的 Issue 会话可继续查看，原有时间线和材料仍在。要接着做，可以在同一个 Issue 新建会话；已有 plan 可直接执行，发回批注需要可继续的来源会话。出错或等额度的升级前会话重试时会另开会话，沿用之前的首条消息及附件。
- 升级后开的会话在 Agent 所在设备运行。Server 重启时，正在运行的会话继续工作，连上后补齐时间线。会话暂停连接后，直接发送消息即可继续。订阅登录的会话在策略允许时可由设备自行恢复；使用 Claude API 凭证的会话等待 Server 在线。
- 排查原生事件时使用会话所在设备的设备库。设备库在会话结束后保留原生事件 7 天。升级前的原生事件可从升级前的备份中查看。

## 无人值守与隔离

后台服务、自动登录、睡眠和隐私授权的检查见「安装版」的「后台服务」「无人值守」。值守进程用白名单构造子进程环境，不继承终端的会话配置；dev 与 live 的数据库、根目录和端口分开。同一 macOS 用户仍能读取另一套的文件，这不是权限沙箱（KI-71）。

## 接 herdr（默认关闭）

live 通过 `dispatcher.toml` 的 `herdr = true` 接默认 herdr session。配置和重启须先征得用户同意，使用 `vibench service restart dispatcher` 应用。不要在验证里停止用户默认 session；命名 session 的隔离验证见 [验证走查](verification-steps.md)「herdr Agent 列表与提醒」。设备页「待重启」指 herdr server 旧于磁盘二进制，重启 Dispatcher 不会替换它。

## 主机加入中转

主机控制连接跟着 Server 运行：邀请准入、状态和开关，设备经它连到主机的加密隧道，以及配对（`relay pair-link`，规则见 [server-api「登录」](server-api.md#登录)）。

管理员提供邀请码后，把它经 stdin 交给 `vibench relay join --invite-stdin`，不要放进 argv 或 shell history；URL 缺省为 `wss://relay.vibench.dev/ws`。本地隔离演练允许 loopback 的 `ws://…/ws`，其他地址必须 WSS，均不能含用户信息、query 或 fragment。命令输出不含邀请码和 credential。

`relay off` 先保存开关，再断开控制连接；`relay on` 恢复连接，开关跨 Server 重启与部署保留。中转故障、注册文件损坏、凭据被拒或资格被撤销不阻塞本机 HTTP。普通断线按 1/2/4/8/16/30 秒、±20% 抖动重连，稳定一分钟后重置；被撤销、被替换、凭据无效或外层协议不兼容会停止自动重连。修复非撤销故障后可显式 `on` 重试；登记失效时先用 `vibench relay leave --yes` 清除本机登记。同机重装取代了旧登记时可用原码再加入，维护者撤销的登记须联系维护者。`leave` 不删除后续独立保存的 Noise 密钥。

`relay status` 的字段是 relayUrl、hostId、membership（unjoined/joined/revoked）、enabled、connection（stopped/connecting/connected/error）、devices、lastError、observedAt、stale。devices 是当前的设备通道数（匿名和已登录合计）。只有运行中 Server 的 socket 回答才是 fresh；停机读文件返回 stale=true、stopped、devices=0。revoked 时命令还在 stderr 明确显示“中转资格已被撤销”。`vibench status` 的 relay 字段最长等 1.5 秒，管理端不可用时标 stale 和 management_unavailable，不拖住其他状态查询。

Server 是在线时唯一的写入者，命令经状态目录的 Unix socket 串行执行；生成配对链接和改密码也走这个 socket，因为只有运行中的 Server 能同时写库和关掉被撤销的连接。停机命令必须获得同一 SQLite OS 排他锁；锁被占且 socket 不通时拒绝，不直接改文件。进程异常退出后 OS 释放锁，残留 socket 由下次持锁者清理。注册文件损坏时停止连接，不自动生成新身份或覆盖原文件；排查/恢复备份，或明确 leave。

准入码兑换不自动重试。出现 `join_unknown` 时，中转可能已登记，但回包丢失、管理连接中断或本机写盘失败。在同一台 Mac 上再提交一次原码即可。彻底卸载重装或 `relay leave` 后也可以这样做。中转会撤销旧登记、断开旧连接，发给这台 Mac 新的主机编号和凭据。如果卸载时删除了主机身份，手机须重新配对。两份安装共用一枚码时，后加入的会取代前一份。

主机在加入和控制连接的 WS 升级请求里带 `X-Vibench-Machine`，值是按中转主机名和 Mac 硬件标识算出的指纹。中转只保存再做一次域分隔 SHA-256 的结果。读不到硬件标识时，首次加入和凭据重连照常。存量主机要在双方升级后先成功重连一次，才能在清除本机登记后复用原码。若仍报 `invite_used`，不能当作加入成功，请维护者核对名单。

状态目录由 `VIBENCH_RELAY_STATE_DIR` 注入，live 固定为数据目录下的 `relay/`（`~/.vibench/relay`），由安装配置生成。dev 缺省在数据库所在目录的 relay 子目录（`apps/server/data/relay/`，已被 `apps/server/.gitignore` 忽略）；内存测试库默认不创建状态目录，显式传入时才启用。部署不清理此目录。

### Tailscale 直连

已加入中转的主机可以让托管 Web 经自己的 tailnet 直连。先在 Mac 上登录 Tailscale，并在 Tailscale 管理后台的 DNS 页打开「HTTPS Certificates」。在运行 Vibench Server 的 Mac 上执行：

- `vibench direct on` 开启直连并打印地址。它只在 HTTPS 443 上添加 `/vibench/<主机 ID 前 8 位>` 的 Serve 转发。若路径已由别人使用或该端口有 Funnel，命令会说明原因并停下。
- `vibench direct status` 显示地址、回环监听、直连设备数和 Serve 转发。Server 停机时从文件读配置。转发丢失时可重新运行 `vibench direct on`。
- `vibench direct off` 关闭入口，断开现有直连并撤掉转发。Server 停机时也能运行。若撤转发失败，按命令输出核对 Serve 配置并手动清理。

直连入口只监听 `127.0.0.1:<server.direct_port>`，默认端口 4632。改端口时用 `vibench config set server.direct_port <端口>`，然后运行 `vibench service restart server` 和 `vibench direct on`。最后一步会把原转发换到新端口。

如果这台 Mac 把 `ts.net` 解析成代理软件的 fake-IP（常见为 `198.18.x.x`），浏览器直连可能失败。可以在 Clash 的 `fake-ip-filter` 里加 `+.ts.net`，把 `ts.net` 的查询交给 `100.100.100.100`，或在 hosts 里给主机的完整 `ts.net` 名称写入它的 Tailscale IP。

`vibench relay off` 后，已用直连的设备可以继续连接。还没做过连接选择的设备需要从中转拿直连地址，等中转恢复后才会自动尝试。中转撤销主机资格时，直连仍然可用。要停掉直连，运行 `vibench direct off`。`vibench relay leave --yes` 成功后会清理旧地址和转发。

回滚到不支持直连的版本前，先运行 `vibench direct off`。设备可在托管 Web 的「连接」页点「改用中转」。Serve 的路径转发说明见 [Tailscale CLI 文档](https://tailscale.com/docs/reference/tailscale-cli/serve)。

### 主机的身份文件：注册凭据与 Noise 密钥

状态目录里有两类身份文件，都是敏感文件。现有的自动备份只备份业务 SQLite，不包含它们。

| 文件 | 内容 | 权限 |
|---|---|---|
| `registration.json` | 加入中转得到的主机 id 和 credential，是 bearer 凭据 | 0600 |
| `noise-key.json` | 主机的 Noise 静态密钥 `{schema:1,privateKey,publicKey}`，与 `registration.json` 分开存放 | 0600，目录 0700 |
| `noise-identity-established` | 标记：这台主机的 Noise 身份已经建立过 | 与密钥同目录 |

**Noise 密钥的生成与校验**（live 是 `~/.vibench/relay/noise-key.json`）：

- 只在 Server 在线启动、既没有密钥也没有标记时才生成。
- 以下情况，中转连接报 `configuration_error`，并且不改写任何文件；本机入口照常工作：
  - 有标记但密钥文件不见了；
  - 密钥文件的权限不是 0600；
  - 内容损坏；
  - 文件里的公钥和私钥对不上。
- `relay on`、`off`、`leave` 和升级都不碰它。

**本机备份的位置约定**：live 加入中转之后，把三个身份文件复制到 `~/.vibench/backups/identity-<UTC 时间>-<部署提交前 12 位>/`（目录 0700、文件 0600，`cp -p`，不打印内容，复制后逐个 `cmp`）。现在的一份是 `identity-20261103T050436Z-5fe87fc7ba68`（2026-11-03，加入中转后；其中的 `registration.json` 11-03 之后改过，已经落后）；搬迁时的身份备份见历史 session。这只防文件被误删或损坏，不防这台 Mac 丢失；离机的加密备份见下。身份变了（重新加入、换密钥）要再做一份。

**备份**：

- 把 `noise-key.json`、`noise-identity-established` 和 `registration.json` 跟数据库快照一起备份。加密后放到这台 Mac 之外，解密密钥分开保存。
- 恢复时三者一起放回，并保持权限：目录 0700，文件 0600。
- 只恢复数据库，不等于恢复了身份。

**换密钥的后果**：换掉密钥（或丢失后删掉标记让它重建），所有设备的身份校验都会失败，需要重新配对；之前生成、还没用的配对链接也随之失效。

**不要做的事**：

- 不要把这些文件上传到 VPS，也不要打进 Web 或中转的发布包。
- 不要让部署覆盖或打包状态目录。
- `owner.sqlite`、`control.sock` 是运行态，不备份，也不恢复。

## HTTPS 与登录 cookie

live 不开公网入口：手机经托管 Web（`app.vibench.dev`）和中转连到它，见「主机加入中转」和「托管 Web 与中转的发布」。

本机的入口是 `https://vibench-live.localhost`（Portless，443 由 root 的 LaunchDaemon `local.portless.proxy-443` 常驻、开机自启，不带端口）。证书由 Portless 签发并受信任；`.localhost` 解析不了时（Safari）运行一次 `portless hosts sync`。升级 Portless 用 `pnpm add -g --global-bin-dir /opt/homebrew/bin portless@latest`。Portless 的上游只能是明文 HTTP，指向 Server 的浏览器入口（`server.web_port`，默认 4638，Portless 走 127.0.0.1）；静态路由 `vibench-live → 4638` 由 Server 值守进程启动时登记（先查同名路由，不覆盖别人的端口，失败不影响 Server），不要 `--force`、不要停全机共享的代理。经过它的请求都是本机入口，用密码登录；通行密钥只在经中转的设备通道里使用，见 [server-api「登录」](server-api.md#登录)。浏览器入口核对 Host，网页加入中转时还要求 Origin 与该 Host 对应的来源完全一致。本机进程可以直连 Server（4630），属于受信边界。

agent 要在 live 页面上做验证时，用托管页面上它专用的、账号页可删除的通行密钥，见 [agent 在 live 页面上做验证](live-browser.md)。本机入口没有给 agent 的登录。

后路：Portless 的代理没起来、被停了或者坏了时，运行 `vibench open`，或用 Chrome 打开 `http://127.0.0.1:4638`，照样能登录。Safari 不行：它不在本机的 http 地址上保存带 `Secure` 的 cookie，所以排查文档里一律写「后路用 Chrome」。旧入口 `https://localhost:10443`（Caddy）已取消。

Server 在 live 里由 `server.secure_cookie = true` 生成 cookie 配置，本机的两个回环地址和 Portless 地址登录时，cookie 带 `HttpOnly; Secure; SameSite=Lax`。局域网 IP 上的 HTTP 请求登录或续期时保留 `HttpOnly` 和 `SameSite=Lax`，去掉 `Secure`，否则浏览器无法保存登录。

## 浏览器入口做了什么

Server 在配置了 `VIBENCH_WEB_DIST`（Web 编译产物的绝对路径，启动时目录里必须有 `index.html`）和 `VIBENCH_WEB_PORT` 时，默认另开一个只绑 127.0.0.1 的 HTTP 服务（`apps/server/src/http/web-entry.ts`，静态文件用 sirv）。两项要么都设要么都不设，只设一个时启动报错；dev 不设，不开这个端口。

- 在运行 Vibench 的 Mac 上打开 `http://localhost:4638` 或 `http://127.0.0.1:4638`，改过 `server.web_port` 就换成实际端口。配置了 `portless.name` 时也可用安装时显示的 `https://名称.localhost`。更换地址可能需要重新登录。加入中转、生成配对链接时留在同一地址，手机用托管网页登记通行密钥。
- 页面、资源和 API 共用 Host 检查。其他地址到达入口时会收到 403，页面给出本机地址，API 返回 `web_host_forbidden`。局域网入口单独放行配置的 IP 和实际网页端口。回环入口不放行这个 IP。不能自行添加域名。代理须保留已配置的 Host，转发头不能代替 Host。
- `/api/*` 交给同一个 Hono app，推送通道（`/api/stream`）逐条立即写出，15 秒一次的 ping 照常到达页面。
- 其余路径提供 Web 的文件。找不到的页面地址（例如直接打开或刷新一个 Issue 页）回落到 `index.html`；`/assets/` 下找不到的文件是 404，不回落、不带缓存头。
- `/dispatcher/*`、`/agent/*`、`/cli/*` 和 `/healthz` 在这个端口上是 404。Dispatcher 和命令行连 4630，不走这里。设备隧道只拿到 app 的 `fetch`，碰不到静态文件。
- `/assets/` 下带内容哈希的文件缓存一年（`immutable`）；`index.html`、`/sw.js` 和其他页面 `no-cache` 并带 ETag，发布新版本后刷新一次就是新页面。不压缩。
- 响应头：`X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: DENY`（Server 自己已经设了的，例如 HTML、SVG 文件的 `SAMEORIGIN`，不被覆盖）。
- 访问日志是 Server 日志里的一行（方法、路径、状态码、用时），局域网入口另记 TCP 对端 IP。经中转或直连隧道的请求记成 `tunnel` 行，只写路由。都不含 query、Cookie 和 Authorization。怎么读、怎么统计见 [server-cli](server-cli.md)「看 Server 的日志」。
- sirv 启动时读一次文件列表；发布包升级会重启 Server，加载新 Web 产物。

### 局域网入口

默认关闭。只在信任的网络上用。**这是明文 HTTP**，同网的人可能看到密码、登录 cookie、页面内容和准入码，也可能篡改网页。拿到密码或 cookie 就有本机入口的权限，可以在这台 Mac 上运行 Agent。Host 检查挡不住主动设置 Host 的客户端。建议在 Mac 本机填写加入中转的准入码。怀疑泄露时关闭入口并改密码，让已有登录失效。

在主机上执行下面的命令，把示例地址换成这台 Mac 的局域网 IP。

```sh
vibench config set server.web_bind 192.168.1.20
vibench service restart server
vibench status
```

- 只接受具体的 IPv4 地址，限 10/8、172.16/12、192.168/16、169.254/16 和 Tailscale 的 100.64/10。通配地址、回环、公网和 IPv6 都不行。非 Tailscale 地址需要确认，`--yes` 跳过确认。关闭用 `vibench config unset server.web_bind`，再重启 Server。
- 另一台设备打开状态里「局域网入口」的地址，例如 `http://192.168.1.20:4638`，用这台 Mac 上的账号和密码登录。macOS 防火墙可能询问是否允许传入连接，或直接拦截。网页端口与回环入口相同，改 `server.web_port` 后两处一起变。
- 换网络或 DHCP 重新分配地址后，旧地址可能连不上。建议在路由器上给这台 Mac 固定地址。要换 IP 就重新设置并重启 Server。启动时绑不上，状态里会给出原因，例如 `EADDRNOTAVAIL` 表示本机没有该地址。Server 每 10 秒重试，本机网页仍能用。
- 手机在外面时，可用加密 VPN 或代理连回家，仍打开同一个内网 IP 和端口。VPN 或代理出口到 Mac 的最后一段可能仍是明文。不要把端口映射到公网。经端口映射、DDNS 或内网穿透用公网 IP 或域名访问时，Host 不匹配会返回 403。
- 浏览器按地址判断安全上下文，经 VPN 访问这个 HTTP 地址也一样。没有 Service Worker、PWA 安装、Web Push 或系统通知，登录只用密码。要接收手机推送请用托管网页。

## Web Push 通知

VAPID 公私钥首次使用时生成，和设备订阅一起保存在 Server 数据库里，备份、恢复时一起搬。不要单独换密钥；浏览器的订阅绑定公钥。退出登录不停止通知，移除通知设备才会停止。私钥与数据库同级敏感，同一个 macOS 用户读得到它。

可在 live 配置中设置：

- `server.push_subject`：`mailto:` 联系地址或 `https:` URL。未设置时使用 `VIBENCH_WEB_ORIGIN`，再缺省用 `mailto:vibench@example.com`。正式环境建议显式填写自己的联系地址。Apple 不接受 localhost subject，dev 的 Safari 验证时也需要有效 subject。
- `server.push_proxy`：可选 HTTP(S) 代理，例如 `http://127.0.0.1:7897`；配置后所有推送都通过它。默认直连，Chrome 的 FCM 在大陆通常需要代理。它与 Claude 的代理配置独立：推送和 Claude 的流量各走各的，不能靠只设置 `HTTPS_PROXY` 替代。只有检查和下载 Vibench 的更新会借用这两个，见「升级与回滚」的下载顺序。

两项用 `vibench config set` 修改，重启 Server 后生效。没有公网 origin 仍可以在本机开启通知，点开地址由接收它的 service worker 使用自己的 origin；不要把公网 origin 强行拼到推送 payload 里。

网络错误、429、5xx 在 30 秒后后台重试一次；接口的首次等待最多 10 秒。404/410 自动移除设备，其他失败在设备列表显示短说明。日志只包含推送服务主机和错误类别，不记 endpoint token。重启不补发已经标记过的等待；标记后、发送前退出可能丢一条，这是产品接受的取舍。

浏览器入口的静态路由里，`/sw.js` 返回 `Cache-Control: no-cache`，`/manifest.webmanifest` 返回 `application/manifest+json` 和 `no-cache`。service worker 和主屏幕图标的发布随 Web 产物一起进行；浏览器和 iPhone 的实际推送仍需专门验证。

## 出了问题看哪里

先看 `vibench status`，再看 `vibench logs server` 或 `vibench logs dispatcher`。日志在 `~/.vibench/logs/`，`launchd-*.log` 是值守进程的早期输出。

| 现象 | 先查 |
|---|---|
| 页面打不开 | `status`、`portless list`；用 Chrome 试 `http://127.0.0.1:4638`。全机 Portless 代理不要停 |
| 忘了用户名或密码 | `vibench user` 查看用户名，`vibench user <用户名>` 重设密码；都忘了就写一个想用的用户名，确认后改名。连续输错会锁定 |
| 主设备离线 | Dispatcher 日志、代理连通性、Agent 路径与隐私授权 |
| 升级失败或中断 | `vibench status` 里「更新」那一行和它写的日志，Server 日志；按「升级与回滚」处理 |
| 数据消失 | 先核对 `status` 的根目录；不要运行 setup 新建库，先检查备份和身份文件 |

## 多设备安装与升级入口

live 的子设备走单独的设备入口，浏览器入口不开放 `/dispatcher/*`。配置 `devices.bind`、`devices.port`、`devices.public_url` 和 node 的现状见 [多设备接入](multi-device.md)「安装版的子设备入口」「现有的机器」。dev 默认没有子设备，接入须先问用户。

## Agent 命令行

`vibench` 在会话里提供读命令和 Reporter 的 `report`，也提供安装版管理命令（会话内限制见「入口与配置」）。主设备的二进制随签名发布包安装，下载给子设备的产物也来自同一个包；会话内自我更新只替换本设备所属的那份，升降都跟随主机。

dev 的产物是 `apps/cli/dist/vibench`，改代码后需编译；需要手动安装时用 `pnpm --filter @vibench/cli install-local` 装到 `~/.vibench.dev/bin/vibench`。正式根目录拒绝这个开发命令。详细规则见 `apps/cli/AGENTS.md` 和 [CLI 实现](cli-internals.md)。

## 安装版

一个发布包加一个根目录（默认 `~/.vibench`）：不克隆仓库、不在本机编译，不需要 mise、pnpm、process-compose、Portless，也不需要事先装 Node 或 Bun。设计见 [P3a spec](../plans/2026-11-13-release-install/release-package.md)。作者的 live 也使用这一安装形态；还没有公开的下载地址和通道（P5）。

### 构建发布包

在开发机上（Apple Silicon，mise 装好 Node 24 和 Bun 1.4，有 pnpm）：

```bash
VIBENCH_CODESIGN_IDENTITY='<Developer ID Application 身份>' pnpm release build --ref HEAD
pnpm release verify tmp/releases/vibench/vibench-<版本>-darwin-arm64.tar.gz
```

- **`build [--ref 提交] [--version X.Y.Z] [--channel local|nightly|stable] [--compression gzip|xz] [--devices none|local] [--out 目录] [--test-break server-start]`**：从提交 `git archive` 出源码（工作区里没提交的改动不进包），在临时目录里 `pnpm install --frozen-lockfile --ignore-scripts`、编 Web（构建号就是提交 SHA）、编两个 Bun 二进制（Server 编在 `bin/vibench` 里）、编 App、放进迁移、签名、写 `build.json`、打包，最后解开打好的包冒烟，通过了才放进输出目录。包里没有 Node（0.33.0 起，[server-on-bun](../plans/2026-12-07-runtime-layering/server-on-bun.md)）。`--devices local` 时还编出别的平台的设备用的六个程序，并试运行 Intel Mac 的两个（见「设备程序」）；稳定版默认 `none`，其他默认 `local`。作者机器上带设备程序约 50 秒，其中试运行约 25 秒，用 xz 时另加 1 到 2.5 分钟。代码在 `deploy/release/`，测试 `deploy/test/release.test.ts`、`deploy/test/release-stages.test.ts`。
- **产物**在 `tmp/releases/vibench/`：`vibench-<版本>-darwin-arm64.tar.gz`（xz 约 32 MB，gzip 约 93 MB，解开约 213 MB：`bin/vibench` 105 MB（字节码）、`bin/vibench-dispatcher` 92 MB、迁移 11 MB、Web 5 MB；1.2.10、Bun 1.4.5 实测）、旁边的 `vibench-<版本>-darwin-arm64.release.json`，带设备程序时还有那六个文件。同名文件已经在时拒绝，换个 `--version` 或先删掉。
- **`device <平台> --version X.Y.Z --out 目录 [--ref 提交]`**：只打一个平台的两个设备程序，默认从标签 `vX.Y.Z` 编。在这个平台自己的机器上编译、试运行，没通过就什么都不留下。`devices.yml` 用的就是它。
- **清理旧的本地包**（`deploy/release/tidy.ts`，#183）：不带 `--out` 的本地包或稳定版包构建成功后，`tmp/releases/vibench/` 里只留最近打的 2 份，更早的连同 `release.json` 和设备程序一起删，删了哪些、多大写在构建日志里。
  - **认两种包**：默认版本号的本地包（`X.Y.Z-local.<12 位时间>`，通道 `local`），和稳定版包（`X.Y.Z`，通道 `stable`），合起来留 2 份。`nightly` 的包，自己用 `--version` 起了别的版本号的包，没有主包的零散文件都不删，也不算在 2 份里。新旧看打包时间，不看版本号大小。
  - **超出 2 份也留着的**：live 正在用的版本（`pnpm release public` 公开的就是这个文件）；刚回滚时退下来的那个版本（`vibench upgrade --from` 靠它再升上去）；有进程开着的，或者有进程的命令行里写着它的文件名的。留下的原因也写在日志里。
  - **升级和回滚不靠旧包**：`vibench upgrade --from` 只读指定的那一份，装的时候复制进 `~/.vibench/versions/` 和 `device-binaries/`；`vibench rollback` 用的是那里的副本。nightly 站的包在 `tmp/releases/hosted-nightly/`，回滚用服务器上的，都不在清理范围。
  - 构建失败、构建的是 `nightly`、带了 `--out` 时不清理。清理出错只打印 `warning: could not remove all older local packages`，构建照样成功。
- **压缩**：`local` 默认用 gzip，快，约 5 秒，它不经下载。`nightly` 和 `stable` 默认用 xz。包里两个程序各带一份几乎一样的 Bun，xz 能看到重复，gzip 看不到。
  - 两种包的名字都以 `.tar.gz` 结尾，因为已经装好的 `vibench upgrade` 只认这个名字。手工解包用 `tar -xf`，macOS 的 tar 自己认格式。
  - xz 用苹果自带的 `/usr/bin/python3` 压，它随 Xcode 命令行工具安装。没有它就报错，不退回 gzip。压缩要约 1.4 GB 内存，解包要约 140 MB。
  - 查找范围要装得下包里最大的文件，由命令按文件大小定，现在是 128 MiB。需要超过 512 MiB 时拒绝打包，写出是哪个文件。
- **版本号**：不给 `--version` 时是 `<x.y.z>-local.<UTC yyyymmddHHMM>`，`x.y.z` 是被构建的提交（`--ref`）里 `apps/cli/package.json` 的 `version`，不是工作区里的（例如 `0.18.0-local.202611140130`）；它不是 `x.y.z` 就拒绝构建。所以本地包总比前一个 CLI 版本的包新，在 1.0.0 之前按 semver 小于任何 `1.0.0-nightly.*`。`--channel nightly` 必须给 `--version`，而且必须签名。`--channel stable` 另外要求版本是 `X.Y.Z`、这个提交上有标签 `v<版本>`，不能带 `--test-break`。
- **包里不能有 `node/`**：0.32.3 起的 `vibench` 见到版本目录里有 `node/` 就用它跑 db-tools（带 Node 的旧包），`deploy/test/release.test.ts` 守着。
- **冒烟**：用包里的 `bin/vibench __server-cli smoke`（临时库上跑完全部迁移，起 Server、带包里的 Web，请求 `/healthz`、两个下载、首页、`web/assets/` 里的一个静态文件、`/api/version` 和 owner socket 的 `server_status`），再运行两个二进制的 `--version`。环境只有 `PATH=/usr/bin:/bin:/usr/sbin:/sbin`、`HOME`、`TMPDIR`，和 launchd 里一样没有 mise。

**三段分开跑**：`build` 内部就是下面三段。分开跑时每段可以在不同的机器上，签名证书只需要出现在中间一段。同一个提交分三段和一步构建，`contentId` 相同。

| 段 | 命令 | 需要什么 |
|---|---|---|
| 编译 | `pnpm release compile --out <目录> [--ref 提交] [--test-break server-start]` | git、Node、pnpm、Bun、Xcode 命令行工具（`clang`、`sips`、`iconutil`）。这一段运行第三方依赖的代码，不需要证书。检出里不用先装依赖 |
| 签名打包 | `node deploy/release/cli.ts package <编译出的目录> --out <目录> --version X.Y.Z [--channel local\|nightly\|stable] [--compression gzip\|xz] [--without <平台>]` | 只要 Node、`/usr/bin/codesign`、`/usr/bin/tar`、`VIBENCH_CODESIGN_IDENTITY`，用 xz 时还要 `/usr/bin/python3`。不要 `node_modules`、git、pnpm，不运行包里的程序 |
| 验证 | `node deploy/release/cli.ts verify <tar>` | Node、`/usr/bin/codesign`。验包加冒烟，见下面的 `verify`。设备程序要在包旁边 |

- **编译的产物**是一个目录：`package/` 里是未签名的文件，`devices/<平台>/` 里是设备程序，`unsigned.json` 记提交、提交时间、提交上的 `v*` 标签、接口版本、每个文件的 SHA-256 和哪些是程序。目录要是空的或不存在，中途失败不留下它。
- **签名打包先核对再签**：文件和 `unsigned.json` 对不上就拒绝。执行位按 `unsigned.json` 恢复，因为 GitHub Actions 的 artifact 不保留它。签的是副本，编译的目录不变，可以重跑。App 和 Mac 程序的 entitlements 取自运行这一段的检出。
- **`package --without darwin-x64`** 不带这个平台的设备程序，用在试运行没通过的时候。`package` 自己不试运行：分三段打包时先运行 `node deploy/release/ci/intel.ts <编译出的目录>`，它退出 1 就加上这个选项。
- `build`、`compile`、`package`、`verify` 和下面的 `step` 都把进度写到标准错误，结果是标准输出的一行 JSON。设了 `GITHUB_OUTPUT` 时，JSON 里的文字、数字和是否同时写成这一步的输出。

包的内容（tar 里没有版本文件；版本在 tar 外，安装时才写 `.version`）：

```
build.json
devices.json                                  只在带设备程序的包里：每个平台两个文件的 SHA-256 和大小
bin/vibench                                   命令行和 Server（隐藏入口 __server、__db-tools、__server-cli），Bun 编译
bin/vibench-dispatcher                        Dispatcher，Bun 编译；两个都 Developer ID 签名
server/drizzle/<迁移>/…                       apps/server/drizzle 原样（启动器设 VIBENCH_RESOURCE_DIR=<包>/server）
web/…                                         Web 的构建产物（sirv 读不了二进制里的文件，所以留在磁盘上）
```

两份清单（spec T1）：

| 文件 | 在哪 | 字段 |
|---|---|---|
| `build.json` | tar 里，不随提升改变 | `schema: 1`、`build`（提交 SHA）、`builtAt`、`contentId`、`platform: "darwin-arm64"`、`apiVersion`、`tunnelVersion`、`protocolVersion`（构建时从那个提交的源码读）、`migrations`（`server/drizzle` 里的迁移条数）、`signing`（`{identity, teamId}` 或 `null`）、`files`（除它自己以外每个文件的 SHA-256，按路径的字节序）、只有坏包才有的 `testOnly: true`。0.33.0 之前的包另有 `node: {version, sha256}`，读的一方忽略 |
| `release.json` | tar 外 | `schema: 1`、`version`、`channel`、`build`、`contentId`、`archive`（tar 的文件名）、`sha256`、`size`（tar 的）、`createdAt`。公开的稳定版另有 `notes`、`recent`、`devices` 等，见下 |

公开稳定版的 `release.json` 由 `verify` 一步补上（`deploy/release/candidate.ts`）：

- `notes`：这一版的说明，取自 `CHANGELOG.md`。
- `recent`：`[{ version, notes }]`，这一版之前最近的 30 版，新的在前，给一次更新好几版的人看。整个文件不超过 48 KB，超出就从最早的开始去掉（主机最多读 64 KB）。所以**改 `CHANGELOG.md` 里旧版本的说明，会随下一版给到用户**。
- `devices`：公开时就带着设备程序的平台，只有「自动发布」的包有。主机对这些平台不用等 GitHub 附加（见「设备程序」）。

`contentId` 只取决于文件内容：等于在解开的包里运行 `(find . -type f ! -path ./build.json | cut -c3- | LC_ALL=C sort | xargs shasum -a 256) | shasum -a 256`。包是可复现的（ustar、固定顺序、时间取提交时间、不带属主名和扩展属性、压缩后的文件头里没有时间）：同样的文件用同一种压缩，换 `--version`/`--channel` 只改 `release.json`。系统换了 zlib 或 liblzma 的版本后，压出的字节可能不同。提升用的是已经打好的包，不重新压，一个字节不变。

#### 设备程序

主机只有 Apple Silicon 版。Intel Mac 和 Linux 设备要的 Dispatcher 和命令行另外编译，不进主安装包（设计见[设备程序方案](../plans/2026-12-22-device-pack.md)和[公开后由 GitHub 打](../plans/2026-12-24-continuous-release/device-programs.md)）。

| 哪一种包 | 设备程序从哪来 |
|---|---|
| 公开的稳定版 | 刚公开时没有。GitHub 随后打好，附加到同一个 Release |
| 本地包 | 本机编，放在包旁边。`pnpm release build` 默认带，`deploy_all.sh` 要加 `--local-only --with-devices` |
| 「自动发布」的包 | `release.yml` 自己带齐，公开时就有 |

**公开后在 GitHub 上打**（`.github/workflows/devices.yml`）：

- Release 一公开就开始，也可以手动触发。每个平台用自己的机器从公开标签编译，当场试运行，打好一个就附加一个。某个平台没通过或分不到机器，不影响其他平台，也不影响已经公开的版本。
- 每个平台附加三个文件：两个程序，和写着它们的 SHA-256 和大小的 `vibench-devices-<版本>-<平台>.json`。JSON 最后传，有它就表示这个平台齐了。`SHA256SUMS` 只列公开时就有的文件。
- Intel Mac 的两个先在另一台机器上签名。那个任务能用证书，所以不装依赖，也不运行编出来的程序。
- 重跑：`gh workflow run devices.yml --repo reorx/vibench --ref v1.3.5 -f version=1.3.5`。要在版本的标签上跑，别的分支拿不到证书。已经齐了的平台跳过，传到一半的补齐。
- 撤回的版本、不是 X.Y.Z 的版本和锁定的 Release 不附加（锁见「仓库设置和证书」）。
- 有没有缺的，`pnpm release prepare` 会列出最近三版缺哪个平台、哪次运行没通过。1.3.1 及更早的版本没有这一步，不列。

2026-12-24 用 1.3.1 的公开标签在公开仓库试打过，三个平台都通过，没有签名也没有附加：

| 平台 | 等机器 | 编译、试运行、存好 |
|---|---|---|
| Linux x64 | 2 秒 | 39 秒 |
| Linux arm64 | 4 秒 | 39 秒 |
| Intel Mac | 5 分 4 秒 | 2 分 33 秒，之后还要换一台机器签名 |

附加在另一个仓库用小的假文件走过：本机用 `gh` 公开草稿后自动开始，每个平台附加约 25 秒；同时触发的几次排队，不重复传；传到一半的补齐。**还没走过的**：用正式证书签名，附加真实大小的文件（每个平台约 230 MB）。

**程序本身**：

- **文件**：`vibench-dispatcher-<版本>-<平台>`、`vibench-cli-<版本>-<平台>`，平台是 `darwin-x64`、`linux-x64`、`linux-arm64`，共六个、约 690 MB。不压缩，设备靠主机给的 SHA-256 核对。
- **平台名单**在 `deploy/release/devices.ts`，和 `@vibench/protocol` 的 `DEVICE_PLATFORMS` 由测试核对一致。提交里 `apps/cli`、`apps/dispatcher` 的 `package.json` 都有 `build:<平台>` 才编那个平台，所以打更早的提交照常，只是没有设备程序。
- **Intel Mac 的两个要签名**，身份、标识和选项同包里的两个（见下面「签名」）；没设身份时重新做 ad-hoc 签名，因为交叉编译出来的签名是失效的。校验值记的是签名之后的。Linux 的不签。
- **先试运行再放行**（`deploy/release/try-programs.ts`）：运行两个程序的 `--version`，再用临时根目录把 Dispatcher 启动到建好设备库、正常结束。Mac 的先用打包时的同一段代码做 ad-hoc 签名。
  - GitHub 上每个平台都试。本机编的只试 Intel Mac 的，经 Rosetta，约 20 秒，大部分是 Rosetta 第一次翻译；Linux 的在本机没有试过。
  - 本机编的没通过时：`devices.json` 和包旁边都没有 `darwin-x64`，日志打印 `!!! WITHOUT the programs for an Intel Mac` 和原因，结果的 `leftOut` 里有它。对用户的影响见[多设备说明](multi-device.md#intel-mac-设备试用)。
  - 本机没有 Rosetta 时照常带上，日志写明没有试过，结果的 `intel` 是 `not run`。
- **内容里没有版本号**，改版本号重新打包时设备程序只换文件名，内容不变。`devices.json` 是包里的普通文件，算进 `contentId`：同一个提交重复编译，编译出来的文件相同，ad-hoc 签名时 `contentId` 也相同。用 Developer ID 签名时每次的时间戳不同，所以 `contentId` 不同，和包里的两个程序一样。
- **设备怎么拿到**：设备只问主机，主机给出版本、协议版本和 SHA-256。

| 主机装的是 | 文件在哪 | 主机怎么答 |
|---|---|---|
| 稳定版 | GitHub Release 的附件 | 跳转过去。哈希取自包里的 `devices.json`，包里没有就取自 Release 上这个平台的 JSON |
| 本地构建的包 | `<根目录>/device-binaries/<版本>/<平台>/`，由 `vibench upgrade --from` 放进去 | 自己发 |
| 稳定版，GitHub 还没打好这个平台 | — | 404 `device_program_pending` |
| 稳定版，主机直连和换代理都连不上 GitHub | — | 503 `device_program_unreachable` |
| 没带设备程序的本地包 | — | 404 `device_binary_missing` |

后三种情况下，新设备的安装命令说明原因并退出，什么都不装；已有的设备保留旧程序，10 分钟后再试。

**有这类设备的主机晚一点提示**：新版本公开后，它们的程序还没附加时，网页不提示更新，每小时查一次，齐了再提示，满 24 小时照常提示并写明哪台可能连不上。`vibench upgrade` 说同样的话，可以选不等。规则见[接口说明](server-api.md)「稳定版更新」。所以**某个平台的程序一直没打出来，接着这种设备的用户会晚一天才看到更新**，发完要看 `devices` 有没有都通过。

- **本地包第一次要多做一步**：升级由旧的 `vibench` 执行，1.2.11 及更早的不会带设备程序；`install.sh --package` 装的也没有。下一次用带设备程序的本地包升级时自动带上。等不及就把同一个包再装一次：`vibench upgrade --from <包> --yes --force`。这会再结束一次会话，而且之后 `vibench rollback` 的目标变成这个版本自己，回不到更早的版本。
- **占用**：带设备程序的本地包在 `tmp/releases/vibench/` 占约 780 MB（主包约 90 MB，六个设备程序约 690 MB），自动只留最近 2 份，约 1.6 GB（见「构建发布包」的「清理旧的本地包」）。`device-binaries/` 按版本随 `versions/` 清理，默认留 3 份，约 2 GB；和包在同一个 APFS 卷上时是克隆，原文件还在就不另占空间。

**签名**（隐私授权要靠它跨版本保留，见[隐私授权 plan](../plans/2026-11-16-privacy-consent-prompts.md)「现状」）：设了 `VIBENCH_CODESIGN_IDENTITY` 时，两个二进制在写 `build.json` 之前用 `codesign --sign <身份> --force --timestamp --options runtime --entitlements deploy/release/entitlements.plist --identifier <标识>` 签名，标识固定为 `dev.vibench.cli`、`dev.vibench.dispatcher`，再 `codesign --verify --strict`。Intel Mac 的两个设备程序用同样的命令和标识签，一起验。身份写名字或证书的 SHA-1 都行（`security find-identity -v -p codesigning` 列出本机的），`build.json` 记 codesign 报的证书名和团队。

- **为什么要签**：launchd 启动的 claude、codex 读 iCloud 云盘、外接盘时要隐私授权（TCC），授权记在任务主程序 `bin/vibench` 名下。Developer ID 签名的程序按「标识 + 团队」认（`codesign -d -r-` 的 designated requirement），换版本后授权还在；Bun 默认的 ad-hoc 签名只按字节的哈希认，每个新版本都要重新点一次，无人值守的机器上没人点。P3a 在 Orbit 上实测：同团队签名的包升级（0.17.1→0.17.2、0.17.2→0.18.0-local）后，文稿、桌面、iCloud 云盘的授权都还在；Atlas 的 iCloud 配置已在同团队升级后验证授权保留，外接盘尚未验证。所以 `vibench upgrade` 拒绝签名团队不同或没签名的包（见「安装版」的预检）。
- **没设身份**：打印警告，两个二进制保持 Bun 的 ad-hoc 签名，`build.json` 记 `signing: null`。本地试用可以，装成后台服务后每次升级都可能卡在授权上；装的是签名包的主机用它升级会被拒绝（见「升级与回滚」的签名核对）。
- **Hardened Runtime 必须带 `com.apple.security.cs.allow-jit`**（`entitlements.plist` 里只有这一项）：不带时 JavaScriptCore 的 JIT 被关掉，CPU 密集的代码慢约 8 倍，Dispatcher 一启动就失败（`bun:ffi` 要 JIT，`SharedArrayBuffer is not defined`），`verify` 的 `--version` 能拦住。签名方式满足公证（notarize）的要求（Developer ID、Hardened Runtime、安全时间戳、这个 entitlement 允许），本期不公证：`spctl -a -t exec` 报 `Unnotarized Developer ID`，只对带隔离标记的文件有影响，`install.sh` 会清掉隔离标记。

**`--test-break server-start`**：用 `apps/cli` 的 `build:test-break` 编 `bin/vibench`（编译时 `--define` 进去：`__server` 一启动就以 1 退出；正式包用的 `build` 里这段代码被裁掉，环境变量也打不开它），`build.json` 加 `testOnly: true`，其余照常（签名、冒烟都过：冒烟走 `__server-cli smoke`，不经 `__server`；`verify` 报 `testOnly: true`）。给验证测「起不来的包自动退回」用，不发布。

**`verify <tar> [--release <release.json>]`**：解到临时目录，核对 tar 的 SHA-256 和大小、`build.json` 与 `release.json` 的 `build`/`contentId`、每个文件（不多不少）、两个二进制的签名（`codesign --verify --strict`，签名者、团队、标识、Hardened Runtime 与 `build.json` 一致，`signing: null` 时必须是 ad-hoc），再像安装那样写 `.version`，跑冒烟和两个 `--version`（必须报 `release.json` 的版本）。包旁边的设备程序要和 `devices.json` 一致，不多不少，而且是那个平台的可执行文件，Intel Mac 的两个还要和包里的两个同样签名。能运行 Intel 程序的 Mac 上再运行这两个的 `--version`，**结果只写进输出的 `intel`**（`passed`、`failed` 或 `not run`，带原因），不影响 `verify` 通过：这时包里已经列了它们，要去掉只能重新打包。Linux 的不运行。输出一行 JSON，含签名者和 `testOnly`。`VIBENCH_CODESIGN`、`VIBENCH_ARCH` 换 codesign 和 `/usr/bin/arch` 的路径，只给测试用。

包根目录的 `LICENSE` 是 Vibench 的许可，`SOURCE.md` 说明源码在哪：从带 `v*` 标签的公开快照提交构建时写那个提交在公开仓库的地址，其他提交在公开仓库里查不到，只写公开仓库的标签页和「源码是标签 v<版本>」（`deploy/release/notices.ts`）。`THIRD_PARTY_NOTICES.md` 汇总两个 Bun 编译依赖图、本地 Web 的 Vite 清单、样式和字体许可、工作区声明。两个发布包程序都内嵌同一份内容，单独下载后运行 `vibench licenses` 或 `vibench-dispatcher licenses` 即可查看。

### `install.sh`

`deploy/release/install.sh`，POSIX sh，只用系统自带的 `curl`、`shasum`、`tar`、`plutil`、`xattr`，不需要 sudo。测试 `deploy/test/install.test.ts`（临时 `HOME`，用 macOS 的 `/bin/sh` 在 `en_US.UTF-8` 下运行，和用户的终端一样）。

```bash
sh deploy/release/install.sh --package <包的 .tar.gz 或网址> [--release <release.json 或网址>]
curl -fsSL https://vibench.dev/install.sh | sh
curl -fsSL https://vibench.dev/install.sh | sh -s -- --version X.Y.Z --no-setup
```

1. 仅支持 Apple Silicon 和 macOS 15 及以上（见「系统要求」），在下载和建目录之前检查，不符就以 1 退出。在 Linux 和 Intel 的 Mac 上说明这台机器只能作为设备接入，并给出[多设备说明](multi-device.md)的地址。Rosetta 终端里 `uname -m` 也是 `x86_64`，按 `sysctl.proc_translated` 认出来，照 Apple Silicon 安装。默认读取 `https://app.vibench.dev/release.json`，用版本和包名从 GitHub Releases 下载。`--version` 读取指定稳定版标签下的清单。只接受 HTTPS 和本机回环地址。
2. `--release` 默认是包旁边的 `<名字>.release.json`（网址也一样推）。先取 `release.json`，核对格式、版本号、再算包的 SHA-256 比对，不对就什么都不建。
3. 根目录是 `VIBENCH_HOME`（绝对路径或 `~/…`）或 `~/.vibench`，新建时 0700。先解到临时目录，清除隔离标记，核对构建。运行或安装包里的程序前，用系统 `codesign` 核对 CLI、Dispatcher 和 `app/Vibench.app` 的开发者团队和各自标识（`dev.vibench.cli`、`dev.vibench.dispatcher`、`dev.vibench.host`）。仅本地包可用 `VIBENCH_ALLOW_SIGNER_CHANGE=1` 放行签名变更，不能缺 App。
4. **有数据时只装同一个包**：`data/vibench.sqlite` 在、`current` 也在，而新包的版本号或 `contentId` 不同，就拒绝并指向 `vibench upgrade --from <包>`（它先做快照、检查健康、失败自动退回）。`current` 不在（卸载时保留了数据）时，用新包自己的 `bin/vibench __db-tools migrations` 读库里的迁移条数，比包的 `build.json.migrations` 多就拒绝（包比库旧）。没有数据时（还没 `setup`）换版本随便。
5. 放到 `versions/<版本>`（已有同一个 `contentId` 的就不动它的文件），写 `release.json` 和 `bin/*.version`；把两个二进制复制到 `bin/`（真实文件，不是链接；每个文件先写临时名再 `mv`，先二进制后 `.version`）；`current` 指向 `versions/<版本>`（相对链接，`mv -h` 原子替换）。
6. 往 `~/.zprofile`（以及已有的 `~/.bash_profile`）末尾加 `# Vibench` 和 `export PATH="$HOME/.vibench/bin:$PATH"`（非默认根目录写绝对路径），已有这一行就不加。打印改了哪个文件后自动进入 `vibench setup`，由它安装 `~/.vibench/Vibench.app` 并经 App 启动 Dispatcher。直接安装沿用终端输入，`curl | sh` 用 `ps` 取得控制终端的实际设备名再打开。macOS 上 Bun 从 `/dev/tty` 别名异步读取时可能收不到用户输入。没有终端或指定 `--no-setup` 时只打印下一步。

重复运行且加 `--no-setup` 时，安装脚本不碰 `config.toml`、`data/` 和别的数据，不重启服务（服务在跑时，新的 `bin/` 在服务重启后才生效；换版本用 `vibench upgrade`）。

**写法**：变量后面紧跟中文标点等非 ASCII 字符时写成 `${name}`。macOS 的 `/bin/sh` 是 bash 3.2，在 UTF-8 locale 下会把这个字符读成变量名的一部分，`set -u` 报 unbound variable，脚本以 1 退出（P3a 验证发现 1：文件都装好了，最后一句提示让整个安装算失败）。没有 locale（`env -i`）时看不出来，所以测试设了 `LANG`、`LC_ALL`。

### 系统要求

最低 macOS 15。Server 和 Dispatcher 用系统自带的 SQLite，macOS 15 带的是 3.43.2，迁移和查询都要能在它上面执行（#163）。只比较 `sw_vers -productVersion` 的主版本号。读不出版本（命令失败、没有输出或开头不是数字）时也拒绝，提示里写出它的原样输出。检查的地方：

| 在哪里 | 低于 macOS 15 时 |
|---|---|
| `install.sh` | 下载之前拒绝，已有的安装不动 |
| `vibench setup` | 第一个问题之前拒绝，什么都不写 |
| `vibench upgrade [--from <包>]` | 查清单、下载和停服务之前拒绝。`--check`、`--recover` 和 `rollback` 不检查 |
| 新包的 `bin/vibench __db-tools migrate-check` | 拒绝。1.2.5 及更早的 `vibench upgrade` 自己不看系统版本，但停服务之前会用新包跑这一步，于是停在预检，原来的安装不变 |
| 子设备的 `/dispatcher/install.sh`（含 `--cli-only`） | 下载和建目录之前拒绝 |
| `Vibench.app` | 只是声明：`LSMinimumSystemVersion` 和编译目标都是 15.0 |

两种情况不拒绝：1.2.5 及更早的安装还没有库时（装了，没运行过 `setup`），预检不跑迁移演练，升级会装上新版，再运行 `setup` 才被拒绝；已经接入的子设备自动更新 Dispatcher 和命令行时不看系统版本，免得停在旧协议上连不上。改最低版本时，`apps/cli/src/macos.ts` 开头列了要一起改的文件。

### `vibench setup`

```bash
vibench setup [--claude-proxy none|<地址>] [--adopt-device <设备 id>] [--yes]
```

`install.sh` 之后在新终端运行。交互式，可以重复运行：做过的步骤跳过。只做必须在终端里做的事，系统授权、Agent、默认配置、手机和第一个 Project 在网页的设置向导里（`/welcome`）。没有终端时（管道）每个回答取标准输入的下一行，密码不回显。代码 `apps/cli/src/admin/setup.ts`。

- **准备**（用户看不到的第 0 步）：根目录（0700）、`config.toml`（缺的键补默认值，`secrets.agent_key` 只生成一次）；Portless（见下）；检查 `server.port`、`server.web_port` 没被占用（占用时说改哪个键）；注册并启动 Server 的 LaunchAgent，等它健康。配置改了而 Server 在跑时重启 Server。
- **Portless**（准备里，P20）：PATH 里有 `portless`、还没问过、`portless.name` 没设时，先用 `portless list`（`NO_COLOR=1`，3 秒）查 `vibench.localhost`。没有登记、或者已经指向本机的 `server.web_port`：问「找到了 Portless：登记 https://vibench.localhost 作为本机的浏览器入口吗？」，同意就设 `portless.name = vibench` 和 `server.secure_cookie = true`（`--yes` 直接登记）。指向别的端口（这台 Mac 上别的程序在用）：说明不覆盖它，问要不要换个名字（照 `portless.name` 的规则校验，新名字也被占就跳过；`--yes` 时不问，直接跳过）。查不了（`portless list` 失败或输出认不出）：说明原因，跳过。答案记在 `run/setup.json`（`registered` 或 `declined`），以后不再问，可以 `vibench config set portless.name <名字>`。Portless 遇到同名的 alias 会悄悄覆盖，所以只能由我们自己先查；它的路由跟着用户的 `HOME`（`~/.portless`）。
1. **账号**：不能跳过，没有账号登不进网页。先读库里现在的用户名（`set-user --show`）：已有账号就显示它和重设密码的命令，不再问，也不改名（一台主机一个账号）。没有才问，问之前说明这组用户名和密码只属于这台 Mac。用户名空着会再问，问三次还是空就停下。密码输两次，经标准输入交给当前版本的 `set-user`（`bin/vibench __server-cli set-user`），不进 argv。两次密码和中转邀请码都先关闭终端回显，再提示「输入不显示」。
2. **中转**：已加入就跳过。否则三选一：粘贴邀请码加入 Vibench 的中转；自建（中转地址 `wss://…` 和托管网页地址，后者写进 `server.web_origin` 并重启 Server，再输邀请码）；先跳过（以后 `vibench relay join`）。邀请码经标准输入交给 `relay join --invite-stdin`（`bin/vibench __server-cli relay`）。
3. **本机的 Dispatcher**：`dispatcher.toml` 已有 `token` 和 `server_url` 通常就跳过配对。若地址是本机的 `server.port`，而 Server 的设备列表里已没有文件中的 `dispatcher_id`，则用 `pair --replace` 重新配成新设备，保留代理等其他配置。不替换指向其他主机的凭据。只有 `claude_proxy` 不算配对，升级时也不等 Dispatcher 上线。需要配对时向 owner socket 要一次性配对码（`pair_code`），运行 `bin/vibench-dispatcher pair --server http://127.0.0.1:<server.port>`（带 `NO_PROXY=*`），不用共享密钥。`dispatcher.toml` 没有 `claude_proxy` 时问，回车写 `none`（Dispatcher 没有这个键时也是直连，写下来是为了 `config list` 看得到选择）。启动前提示「可能会弹出几个授权框，先别急着点」，再注册、启动 Dispatcher 的 LaunchAgent，等它在 Server 的 `server_status` 里在线。`--adopt-device <id>`（P3b 切换 live 用）：配对码带 `adoptDeviceId`，`pair --replace` 只换 `server_url`、`token`、`dispatcher_id`、`dispatcher_name`，其余键保留，设备 id 不变。
4. **后台服务**：两个 LaunchAgent 都已注册，登录后自动启动；plist 的 PATH 取运行 setup 的终端（去掉 `node_modules` 之类），再补上 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`，目录当时不在也补：先装 Vibench 后装 Agent 时不用重启服务。

最后打开浏览器进设置向导并打印地址（登记了 Portless 就用它的名字，否则 `http://127.0.0.1:<server.web_port>/welcome`）；经 SSH 运行时只打印。

### 升级与回滚

```bash
vibench upgrade [--yes] [--force]
vibench upgrade --check [--json]
vibench upgrade --from <包的 .tar.gz，或放着它和 release.json 的目录> [--yes] [--force]
vibench upgrade --recover
vibench rollback [--yes]
```

**会话里只升级本机**（安装版 CLI 0.33.7 起）仅在用户明确同意结束会话时使用 `vibench upgrade [--from <包>] --yes --allow-stopping-all-sessions`。两项确认缺一不可，不接受 `--force`、`--recover` 或其他附加参数。放行参数仅用于这一次升级，不写进普通帮助和拒绝提示，避免把它当成常规选项。它不能代替用户同意。

CLI 把整个升级交给后台更新程序，先打印安装目录下的 `logs/upgrade-*.log` 路径。包不存在或读不出时当场拒绝。调用方仍在时会等到升级退出，返回原退出码。会话结束后凭日志末行 `DONE <退出码>` 核对结果。此入口只处理主机，不构建包，也不发布中转和托管 Web。日常发布用「一次发布全部」，脚本本身负责脱离会话，无需此参数。

**更新由后台更新程序做**（T126 起，[方案](../plans/2026-12-23-in-app-update/updater.md)）。它是 launchd 的一次性任务 `com.vibench.updater`，plist 在 `run/updater.plist`，不是登录项，做完就退出，停掉两个服务时它照常运行。

- **终端**：下载、检查在终端进程里做，确认之后交给它，终端只跟着打印它的日志。这时关掉终端或按 Ctrl-C，更新照常做完，用 `vibench status` 看结果。答「否」时，从清单下载的留在 `versions/.ready/`，下次不用再下；`--from` 的包不留。
- **会话里**：整个过程都由它做，会话被结束也不影响。
- **网页**：下载和重启是它的两次运行，中间没有进程留着，可以隔几天，中间重启 Mac 也行。
- **进度和结果**在 `run/update.json`，日志是 `logs/upgrade-<编号>.log`，留最近 10 份，末行 `DONE <退出码>`。`vibench status` 有一行写正在做什么或上次的结果。
- **它自己被杀**：launchd 约 1 秒后重新启动它。它只收拾现场，不接着更新：服务已经停过就退回原版本，没停过就什么都不改。
- **不经过它**：`VIBENCH_UPGRADE_FOREGROUND=1 vibench upgrade …` 在终端进程里做完整个升级，和以前一样。它注册不上时会自动改用这个做法，并打印原因。

由正在运行的（旧）`vibench` 编排，新包只提供文件（spec T8）。代码 `apps/cli/src/admin/upgrade.ts`、`prepare.ts`、`obtain.ts`、`package.ts`、`download.ts`、`updater.ts`。默认查稳定版，版本不同就下载（包括撤回到较小版本），相同则退出。检查和下载按同一个顺序试：终端的代理变量（只有终端发起的）、直连、`server.push_proxy`、系统设置里的 HTTPS 代理、`dispatcher.claude_proxy`（最后才用，更新包约 32 MB 会走它的流量）。同一个地址只试一次，代理设置每次现读。自动代理脚本（PAC）和 SOCKS 不支持。30 秒没收到数据算断，断了接着下，最多再试 3 次。`--check` 只读清单，`--json` 输出 `current`、`latest`、`available`、`affectsPhone`、`waiting`（缺哪些平台的程序、影响哪几台设备，不缺是 null）。确认之前打印更新说明，跳过了几版就按版本分段都打印。有 Linux 或 Intel Mac 设备而它们的程序还没附加时先说明，再问要不要现在就更新，`--yes` 不问；Server 没在运行时不知道有哪些设备，不说也不问。清单可带 `apiVersion`、`tunnelVersion`、`notes`、`recent`、`devices`、`minUpgradeFrom`、`promotedFrom`。不满足最低升级版本时先手工装过渡版。下载包必须有已验签的 App，校验后与本地包共用升级事务。确认时按设备页本机进程统计工作和等待会话，旧 Server 没有计数时沿用原提示。回滚改变接口版本时提示手机暂不可用。

本机演练可以把 `update.manifest_url` 设为回环 HTTP 清单地址。此时在同一端口提供 `/reorx/vibench/releases/download/v<版本>/<包名>`，设备程序的 JSON 也在这个目录下。HTTPS 清单的下载地址始终指向 GitHub。

- **预检**（服务照常运行，什么都不改）：低于 macOS 15 在下载之前就拒绝（见「系统要求」）。核对 tar 的 SHA-256 和大小、`build.json` 的每个文件和平台，解到 `versions/.incoming-<pid>`。拒绝：同一个版本（`--force` 除外）；已有同名但内容不同的版本；`testOnly` 的坏包；比库旧的包（`build.json.migrations` 少于库里已应用的迁移条数，`--force` 也不行，回旧版本用 `rollback`）；磁盘空间不够（两份 Server 的库、程序，两个版本的设备库迁移不同时再加一份设备库；设备库所在的卷不能克隆时再加一份。按卷分别算，报错写明还差多少）。签名核对（见下）通过之后，新包的 `bin/vibench --version` 必须报 `release.json` 的版本。包旁边有同版本的设备程序时，复制到 `versions/.incoming-<pid>-devices`，按包里的 `devices.json` 核对大小和 SHA-256，不一致或一个平台只有一个文件就拒绝；一个都没有就照常升级。最后用当前版本的 `db-tools` 给在线的库做一份快照（`run/precheck-<pid>`），用新包的迁移在这份拷贝上演练，不论成败都删掉。
- **`db-tools` 由哪个程序跑**：一律是那个版本目录自己的（演练用新包的，快照、读迁移条数、回滚前的检查用当前版本的）。带 `node/` 的版本跑 `node/bin/node server/cli/db-tools.mjs`；不带的（0.33.0 起）跑它的 `bin/vibench __db-tools`，参数和输出相同。Server 和 `user`、`relay`、运维命令同样跟着当前版本走：0.33.0 起是 `current/bin/vibench __server`、`__server-cli <脚本>`。
- **从带 Node 的版本升到 0.33.0 及以后，必须先升到过渡版 0.32.3**（发布说明要写明）：更早的 `vibench` 只会用新包的 Node 跑演练，在演练这一步原样报 `ENOENT: no such file or directory, posix_spawn '…/versions/.incoming-<pid>/node/bin/node'` 并停下：服务没停，库和 `bin/` 都没动，先 `vibench upgrade --from <0.32.3 的包>` 再升。旧版的报错文字改不了，所以只能写进说明。回滚到带 Node 的版本照常（那个版本目录还带着自己的 Node）。
- **签名核对**（P19，`apps/cli/src/admin/signature.ts`）：隐私授权（TCC）记在 `bin/vibench` 名下，按「标识 + 团队」认（[隐私授权 plan](../plans/2026-11-16-privacy-consent-prompts.md)「现状」），团队一变，文稿、桌面、iCloud 云盘的授权全部失效，无人值守的主机会卡在授权框上。所以预检在运行新包的任何程序之前，对现在的 `<根目录>/bin/vibench` 和新包的 `bin/vibench`、`bin/vibench-dispatcher` 各跑 `codesign --verify --strict` 和 `codesign -dv --verbose=2`，比真实的签名，不信 `build.json.signing` 的声明。拒绝时什么都没动（`.incoming` 删掉，服务、库、`bin/` 照旧，没有快照）。

  | 现在的 `bin/vibench` | 新包的两个程序 | 结果 |
  |---|---|---|
  | 团队 T | 团队 T，标识是 `dev.vibench.cli`、`dev.vibench.dispatcher` | 通过，不提示 |
  | 团队 T | 别的团队、ad-hoc，或标识不对 | 拒绝；设了放行变量才继续，打印醒目的警告 |
  | ad-hoc（未签名的包，或签名之前的安装） | 团队 T | 通过，提示「第一次换成签名的版本：隐私授权会再问一次，之后同团队的升级不再问」 |
  | ad-hoc | ad-hoc | 通过，提示「新旧都没签名：每次升级后隐私授权都要重新点」 |
  | 读不出（文件不在，或 `codesign -dv` 报错） | — | 拒绝，附 codesign 的原话；放行变量可以放行 |
  | 任何 | `--verify --strict` 不过，或和自己的 `build.json.signing` 不一致（`null` 就必须是 ad-hoc） | 拒绝；放行变量也不放行（包被改过或损坏） |

  放行变量 `VIBENCH_ALLOW_SIGNER_CHANGE=1`（不写进 `--help`）只放行「签名者变了」，`--force` 不放行这一项：开发者在签名的安装上试未签名的本地包时用它，升级后要在这台 Mac 前把弹出的授权都点一遍。现在装的就是 ad-hoc 时装未签名包不需要它。`rollback`、`upgrade --recover` 不核对（回到的是这台 Mac 跑过的版本，恢复不能被挡住），`rollback` 在上一个版本的 `bin/vibench` 团队和现在的不同时提示一行；`install.sh` 的独立验签规则见上文；子设备的 Dispatcher 自动升级和命令行自我替换不核对（下载的是主机装的那份）。
- **测试用的坏包**：`--test-break server-start` 构建的包带 `testOnly`，平时被拒绝。验证要测「起不来的包自动退回」时运行 `VIBENCH_ALLOW_TEST_PACKAGE=1 vibench upgrade --from <坏包> --yes`：打印醒目的警告，照常升级，新 Server 起不来，自动退回。
- **确认**：会结束进行中的会话，交互确认或 `--yes`；没有终端又没有 `--yes` 就停下，什么都不改。
- **先认主**：launchd 里的 `com.vibench.server`、`com.vibench.dispatcher` 每个账号只有一份，另一个根目录或 `HOME` 里的安装看到的是同一对名字。升级、回滚、恢复开始之前先核对它们是不是本安装的，不是就什么都不做，见「后台服务」。
- **事务**：`run/upgrade.json` 记阶段，`run/vibench.lock` 保证同时只有一个管理命令在改。
  1. `stopping`：先 Dispatcher 后 Server，各等退出最多 20 秒。
  2. `snapshotting`：`backups/<UTC>-<旧版本>/` 里放 `vibench.sqlite`、`config.toml`、`dispatcher.toml`、`backup.json`，再把本机设备库的几个文件克隆到它的 `device-store/`（APFS 上瞬间完成，开始时不占空间）。不能克隆的卷：两个版本的设备库迁移相同就不留，否则普通复制。
  3. `switching`：`.incoming` 改名为 `versions/<新>`，设备程序改名为 `device-binaries/<新>`，`previous` 指旧、`current` 指新，复制 `bin/*` 和 `.version`。
  4. `starting`：起 Server，等 `/healthz` 和浏览器入口的 `/api/auth/me` 返回 401；再起 Dispatcher，等它在线，并且会话数据可用（升级前就不可用的不要求）。各自最多等 `service.health_seconds`，有迁移的库每 GB 再加 60 秒，不用自己调。这一阶段值守进程给 Server 加 `VIBENCH_MIGRATION_BACKUP=off`，所以一次升级只留一份整库。
- **确认正常之前不开门**：`starting` 阶段的 Server 只让本机的 Dispatcher 和这个升级命令连上。手机、子设备、中转、局域网入口都要等确认之后，网页接口答 503 `updating`。升级失败退回时，它们都没有见过新版本，也就不会跟着换程序。`run/upgrade.json` 一删就开门。
- **effort 改用冒号写的那一版**（第一个能用 Pi 的版本）：开门并且主设备连上以后，新的 Server 把全局和主设备上每个 Project 的 `.agents/coordinator.yaml` 从 `opus/high` 换成 `opus:high`，注释和别的内容不动，只换一次。更新没有确认成功，文件就没有动过。没换成的写在 `logs/server.log`，下次启动再试。做法见 [Server 内部](server-internals.md)「启动与安装版」。
- **成功**：`run/state.json` 记一条；`versions/` 留 `service.keep_versions`（3）个，永远留 `current`、`previous`，清掉的版本连它的 `device-binaries/<版本>` 一起清；升级快照留 `service.keep_snapshots`（5）份，只删自己建的（名字是 `<UTC>-<版本>` 且有 `backup.json`），不删回滚要用的那份、符号链接、`identity-*`、`pre-*`、`before-rollback-*`；`device-store/` 只留最近一次升级的。`data/failed-*` 和设备库旁边的 `sessions.sqlite.failed-*` 不自动删，`vibench status` 列出它们占多少。
- **失败**（任何阶段）：停掉起来的；设备库的迁移条数和副本的不同（新版本已经迁移）或者读不出，就把现在的改名为 `sessions.sqlite.failed-<UTC>`、换回副本；Server 的库同样判断，换下来的挪到 `data/failed-<UTC>/`；最后切回 `current`、`previous`、`bin/`，删掉这次建的 `versions/<新>` 和 `device-binaries/<新>`；起旧版本并检查健康；打印原因和日志的位置。旧版本也起不来时停在原地，不循环。
- **中断**（进程被杀、断电）：
  - 重新登录、或者 Server 的后台任务被重新启动时，它发现 `run/upgrade.json` 在、没有命令在做，就交给后台更新程序退回 A，之后才启动服务，日志还是那次更新的。A 太旧、没有更新程序时，另起一个进程运行 `upgrade --recover`，日志在 `logs/recover.log`。新版本已经起来、还没确认时升级命令被杀，几秒后同样自动退回。
  - **两个服务都停着的时候更新程序被杀**，launchd 重新启动它，由它退回。在终端进程里做的升级（`VIBENCH_UPGRADE_FOREGROUND=1`）这时被杀，没有活着的程序能接手，要重新登录或运行 `vibench upgrade --recover`。
  - 其实已经做完、只差清标记的，只清标记，留在 B。
  - 在恢复之前，会改东西的管理命令都拒绝，说「上次的升级（A → B）在「阶段」阶段中断了」；`status`、`logs`、`config get|list` 照常，先打一行警告。退回之后 `status` 写「上次的升级（A → B）中断了，已在 … 退回 A」。
- **恢复失败**（例如快照读不出、磁盘满）：换到一半被杀可以再试，最多 3 次；换不回来就不再自动试。两个服务用现在的版本照常启动，但库的表结构比程序新、或者库不见了时不启动，`status` 写明。之后要在终端里运行 `vibench upgrade --recover`，它先写明会丢掉哪个时间之后的数据，再让人选退回 A 还是留在 B（B 正在正常运行时才给这一项）。没有终端就拒绝，什么都不改。
- **回滚**：回到 `previous`。停服务，先给当前库做一份 `backups/before-rollback-<UTC>/`。
  - 当前库的迁移条数不超过 `previous` 的 `build.json.migrations`：库不动，不丢数据。超过（新版本改过表结构）：恢复 `run/state.json` 里记的、升级到当前版本之前的快照。
  - 设备库同样判断（`build.json.deviceMigrations`；`previous` 没有这个字段时，看最后一条迁移是不是升级到当前版本之后跑的）。要换就换回升级前的副本，现在的留作 `sessions.sqlite.failed-<UTC>`；没有副本就拒绝，怎么办见「设备库迁移后的整批回滚」。
  - 要换回的，确认之前写明从哪个时间起的数据会丢、换下来的留在哪里。
  - `previous` 不在或它的目录已被清理就报错。回滚之后 `previous` 指刚离开的版本，可以再 `vibench upgrade --from <包>`。两个版本的设备程序都留着，Linux 设备跟着换回去。回滚中途失败或被中断，按上面同样的规则回到回滚之前。
  - `previous` 不认 `opus:high` 这种写法时（1.6.1 及更早），把全局和主设备上每个 Project 的 `.agents/coordinator.yaml` 换回 `opus/high`，打印换了哪几个。换不了的列出来，要自己改，回滚照样算成功：没有权限写、格式有错误，或者写了 `opus: high`（冒号后面有空格，旧版会因为它整份文件都读不了）。更新失败后先用着新版、之后才选退回的，也会换。
  - **更新没成功、自动退回时，配置文件没有动过**：新版等更新确认成功、`run/upgrade.json` 清掉以后才对外开放，开放以后才换文件。
  - **两种少见的情况不会换回，要自己改**。接着做完的是旧版的程序，它不认识新写法：
    - 更新失败，自动退回也失败了（例如磁盘满），新版照常启动，这时文件已换成冒号。之后运行 `vibench upgrade --recover` 选了退回，退回途中又断电或被杀。中途没断的会换回。
    - `vibench rollback` 刚换回旧程序、还没换文件就被杀，又抢在自动恢复之前手工运行 `vibench upgrade --recover`。
    - 没换回时，旧版把 `opus:high` 当成不认识的模型跳过。列表里全是这种写法就开不了新的 Coordinator，开着的不受影响。

### 后台服务

- 两个 LaunchAgent：`com.vibench.server`、`com.vibench.dispatcher`（plist 在 `~/Library/LaunchAgents/`），都运行 `~/.vibench/bin/vibench service-run <服务>`；`RunAtLoad`、`KeepAlive`、`LimitLoadToSessionType = Aqua`（图形登录后才有登录钥匙串）。日志 `logs/server.log`、`logs/dispatcher.log`（值守进程写，每行带时间，10 MB 轮转、留 3 份旧的），`logs/launchd-*.log` 只有值守进程自己的早期输出。
- `vibench service start|stop|restart|status|enable|disable [server|dispatcher] [--yes]`：不写服务就是两个，起时先 Server 后 Dispatcher，停时反过来。`stop` 是 `launchctl bootout`，等进程真的退出（`bootout` 本身不等）；下次登录仍会自动启动。`disable` 另外 `launchctl disable` 并删掉 plist，`enable` 用当前终端的 PATH 重写 plist（装了新工具之后用它）再启动；`start` 和升级保留 plist 里已有的 PATH。会停 Dispatcher 的要确认或 `--yes`。`vibench logs [server|dispatcher] [-f] [-n 行数]` 看日志。
- **只动自己的后台任务**：名字相同、但 `launchctl print` 里的 plist、程序或 `HOME` 属于另一份安装时，`start`、`stop`、`restart`、`disable`、升级、回滚、恢复都拒绝，不停它，也不改 plist；`vibench status` 写「launchd 里的 … 属于另一份安装（…），没有动它」和换过来的命令。`HOME` 不是这个账号的主目录时（临时主机、测试）一律不碰真的 `launchctl`，直接报错。
- `vibench service use-app [--undo]`：仅在会话外的交互终端使用，不支持 `--yes`。用于将旧安装本机 Dispatcher 的授权主体切换到 `Vibench.app`（`dev.vibench.host`），或用 `--undo` 切回旧版 `bin/vibench service-run dispatcher`（两边授权均保留）。补齐授权期间不中断现有服务和会话，通过临时 LaunchAgent `com.vibench.permission-probe` 在新身份下查询与按需发起请求，并独立核对 Claude/Codex 受保护配置可读性；确认后只重启本机 Dispatcher（保留原 PATH，Server 不切换），若在 `service.health_seconds` 内未上线或授权主体不符则自动写回原 plist 恢复。
- **停**：launchd 只给值守进程发 SIGTERM，它转给 Server 或 Dispatcher；claude 在各自登记的独立进程组里，由 Dispatcher 结束（KI-33 的对应，实测）。ExitTimeOut（Server 30 秒、Dispatcher 15 秒）前 3 秒子进程还没退，值守进程自己 SIGKILL 它：launchd 到时只 SIGKILL 值守进程、给同组的残留发 SIGTERM，不理 SIGTERM 的子进程会成孤儿。
- 没有配对凭据时，`start`、`enable`、`restart` 指明 `dispatcher` 会在确认和停服务前退出（退出码 1），提示运行 `vibench setup`。不写服务时只启动 Server，退出码 0，`restart` 仍先停两个服务。指定 `server`、停止和禁用不受影响。
- **退避**：（连续短命时 5、10、20…封顶 300 秒），记录在 `run/restart/<服务>`；主动停止、重启、注销不算自动重启。每次启动的结果在 `run/boot/<服务>.json`。Dispatcher 启动前等 Server 的 `/healthz`（最多 `service.health_seconds`）和配了的 Claude 代理端口（最多 `service.proxy_wait_seconds`），超时都照常启动。
- **环境是白名单**：Server 只有 `HOME USER LOGNAME PATH TMPDIR LANG LC_*` 和 `config.toml` 翻出的变量；Dispatcher 再加 `SHELL SSH_AUTH_SOCK`、`agent_env.*`、非默认根目录时的 `VIBENCH_HOME`。终端里的 `VIBENCH_*`、`CLAUDE*`、`NODE_*` 进不去。
  - Dispatcher 自己启动后还会给子进程补上终端里的路径和语言设置，见[会话里的终端变量](dispatcher-internals.md#会话里的终端变量)。已运行的会话恢复为新进程时也会用到。
- **隐私权限（实测）**：`vibench status` 显示本机 Dispatcher 上报的授权主体和建议检查的项目，`status --json` 的 `permissionHolder` 给出 name、path、bundleId，没查到时为 null。旧安装可能记在 `~/.vibench/bin/vibench` 名下。Agent 配置（`~/.claude`、`~/.codex`）或项目里有指向 iCloud 云盘、外接盘的路径时，Agent 会一直卡住等授权；要先给 `vibench` 授权（系统设置 → 隐私与安全性）。同团队签名的包升级后授权还在（P3a 在 Orbit 上实测；2026-11-15 Atlas 的第一次日常发布也实测：升级后 Dispatcher 起来时 `bin/vibench` 申请 iCloud 云盘，按已有授权直接放行，没有弹窗；同日第二次发布 6a5dbed2 之后连授权请求都没有，Agent 检查照常通过），换团队的包 `vibench upgrade` 会拒绝。

### 无人值守

`vibench status` 列出没满足的条件和修复办法（`apps/cli/src/admin/unattended.ts`）：

| 条件 | 修复 |
|---|---|
| 本机已配对 | 未配对或已从本机 Server 移除时运行 `vibench setup`，替代 Dispatcher 的注册、启动和 PATH 提示 |
| 服务没有反复退出 | 连续两次以上启动间隔短于 60 秒，仍在等重启或最近启动未满 60 秒时，两个 status 命令都提示查 `vibench logs <服务>`。JSON 的 `services.<服务>.failing` 和 `services.dispatcher.paired` 分别表示反复退出和已配对，`loaded`、`state`、`pid` 仍是 launchd 的观测 |
| 两个 LaunchAgent 已注册、内容是这个版本写的、没被 `launchctl disable`、在运行 | 没注册或被禁用：`vibench setup`，或 `vibench service enable [服务]`。没在运行：`vibench service start [服务]`。内容和这个版本写的不一样：`vibench service restart [服务]`（重写并重启，Dispatcher 会结束进行中的会话） |
| Dispatcher 的 plist 里的 PATH 有 `git` 和 `claude`（`dispatcher.toml` 写了 `claude_path` 就不查 claude） | 装好后在终端 `vibench service enable dispatcher`，再 `vibench service restart dispatcher` |
| 自动登录的是当前用户 | 系统设置 → 用户与群组；开着文件保险箱时不能自动登录 |
| 不睡眠：`pmset -g custom` 的 `sleep` 是 0（笔记本看接电源那一节） | `sudo pmset -a sleep 0` |
| 上次启动成功（`run/boot/<服务>.json`） | 看 `logs/<服务>.log` |

**plist 由要启动的那个版本写**：启动服务时运行它的 `bin/vibench __service-plist <服务>`，所以 plist 的写法变了，升级当时就生效，不用再重启一次。那个版本没有这个入口（回滚到 T125 之前的版本）时，用现在的 `vibench` 的写法。升级由 T125 之前的 `vibench` 执行时，plist 还是它写的：`status` 提示 plist 不一样就运行一次 `vibench service restart`，和升级隔 5 分钟以上（每条会话 5 分钟内只自动恢复一次，`resumed_recently`，连着重启的话刚恢复的会话会停住，要逐条发消息才继续）。`service enable` 只重写文件，不重启正在运行的服务。

LaunchAgent 只在图形登录后加载，所以开机自启要靠自动登录。停电来电后是否自动开机（`pmset` 的 `autorestart`）不查：Atlas 有意不开。`status` 还显示版本、构建号、通道、上一个版本、两个服务（`launchctl print`、自动重启次数）、中转、设备、局域网入口和子设备入口（owner socket 的 `server_status`）、最近的升级快照、`backups/` 和 `data/failed-*` 的大小、被中断的升级。`--json` 给脚本读，顶层有 `build`。

### 入口与配置

稳定版启动一分钟后检查更新，此后每 24 小时一次；等其他平台的设备程序时每小时一次。运行 `vibench config set update.check false` 可关闭，Server 下次启动生效。关掉后仍能在网页上手动检查。自建站可用 `update.manifest_url` 指定清单，默认是 `https://app.vibench.dev/release.json`。

- **Artifact 保留期限**用 `vibench config set server.artifact_retention_days <天数>` 设置，再用 `vibench service restart server` 生效。默认从 Coordinator 结束起保留 60 天，设为 0 关闭清理。缩短期限后，重启时就会清掉已到期的全部版本内容，无法撤销。安装版把这个键传给 Server 的 `VIBENCH_ARTIFACT_RETENTION_DAYS`。
- **旧步骤的输入和输出**用 `vibench config set server.step_detail_retention_days <天数>` 设置，再用 `vibench service restart server` 生效。默认会话停下 7 天后，每一步只留摘要，设为 0 关闭清理。无法撤销，只能从那之前的主库备份里找。升级到带这条规则的版本后，满一天才开始第一次清理，来得及改天数、关掉或回滚。之后再缩短期限，重启就按新的清。安装版把这个键传给 Server 的 `VIBENCH_STEP_DETAIL_RETENTION_DAYS`，设备连上时拿到同一个值。清理的规则见 `dispatcher-internals.md`「到期清理」。

- **浏览器入口**：`http://127.0.0.1:<server.web_port>`（默认 4638），是排障的后路。要从其他设备访问见[局域网入口](#局域网入口)。`server.secure_cookie = true`（setup 登记 Portless 时设的）时请用 Chrome 从回环 HTTP 地址登录（见「HTTPS 与登录 cookie」）。登记了 Portless 时（`portless.name`；`setup` 默认 `vibench`，作者的 live 由 `import-live-env` 写 `vibench-live`），Server 启动前先 `portless list` 查这个名字：没有登记就 `portless alias <名> <web_port>`；已经指向本机的 web 端口就不再登记；指向别的端口就**不登记**，在 `logs/server.log` 写「<名>.localhost 已经指向 localhost:<端口>，没有覆盖；换名字用 vibench config set portless.name <名字>」；查不了（输出认不出、失败、超时）也不登记，日志写原因。查和登记共 3 秒时限，Server 照常启动。地址 `https://<名>.localhost`；没装 Portless 不影响任何功能，`http://127.0.0.1:<web_port>` 也不受影响。已经写了 `portless.name` 的主机不迁移（例如 Orbit 的 `vibench-live`），要改就 `vibench config set portless.name vibench`。
- **`config.toml`**（0600）：`vibench config get <键> | set <键> <值> | unset <键> | list [--reveal] | import-live-env <文件>`。键和默认值见 spec「数据变动」4，逐键规格在 `apps/cli/src/admin/config.ts` 的 `KEYS`。写入前检查、原子替换；`list` 遮住密钥；不认识的键原样保留，只警告。改完按提示重启读它的服务（`server.*`、`devices.*`、`portless.*` → `vibench service restart server`；`agent_env.*` → Dispatcher）。改 `server.web_origin` 会让所有托管设备的通行密钥和推送订阅失效，要确认。`server.idle_timeout_minutes` 是会话等你多久后 Server 释放它的进程（分钟，0 不释放；没设时 Server 默认 60，见 `server-api.md`「空闲释放」），改完重启 Server。`config set portless.name <名字>` 时名字已经指向别的端口，照样设，但提示一句启动器不会覆盖它（旧路由可能是没清掉的，`portless alias --remove <名字>`）。`import-live-env` 翻完 `live.env` 的白名单，再写 live 形态的两个固定值 `portless.name = vibench-live`、`server.secure_cookie = true`（标「（live 的固定值）」，原来有不同的值时再标「（替换了原有的值）」）。
- **Claude 的代理**：`vibench config set dispatcher.claude_proxy none|http(s)://主机:端口`，写进 `dispatcher.toml` 的 `claude_proxy`。不能清掉：要直连（不走代理）就设成 `none`，效果和没有这个键一样，但写明了是有意不用代理（`config list` 和设备页看得出，`setup` 也不再问）。没设置时 `config list` 显示 `dispatcher.claude_proxy = （没有设置，不走代理）`。
- **Codex、Antigravity 和 Pi 的路径**：`vibench config set dispatcher.codex_path <路径>`、`dispatcher.agy_path <路径>`、`dispatcher.pi_path <路径>`，写进 `dispatcher.toml`，重启 Dispatcher 后生效，`unset` 回到自动查找。必须是绝对路径或以 `~/` 开头，不检查文件在不在：设错了，模型页面上显示没安装。没设时在 PATH 里找，codex 找不到再用 ChatGPT 应用自带的那份。只装了 Dispatcher 的子设备没有这个命令，改它自己的 `dispatcher.toml`。
- **Pi 的代理**：`vibench config set dispatcher.pi_proxy http(s)://主机:端口`，重启 Dispatcher 后生效。没设或设成 `none` 就是直连，不跟随 Claude 的代理。走不走代理只看这一项，终端里的 `HTTPS_PROXY` 对 Vibench 开的 Pi 不起作用。
- **子设备入口**：`devices.bind`、`devices.port`、`devices.public_url`，见 `kb/docs/multi-device.md`「安装版的子设备入口」。
- **账号**：`vibench user` 显示用户名，只读，升级中断时也能用。`vibench user <用户名>` 建账号或重设密码；名字和现有账号不同时，问密码之前先确认改名（`--yes` 跳过确认，没有终端又没有 `--yes` 就拒绝）。改名只改用户名，项目、Issue 和通行密钥不变。重设和改名都结束全部登录，并撤销命令行客户端。
- **其他命令**：`vibench pair-link`、`vibench relay join [--url <中转>] | status | on | off | leave --yes | pair-link`、`vibench dir`。作者的运维命令 `import-issues`、`stop-session`、`remove-verification`、`import-dev`、`sync-dev` 只操作本机主机的库（`import-dev`、`sync-dev` 的 `--from` 必填），`vibench help --all` 才列出。
- **卸载前先选模式**。三种命令都会结束会话并删除命令本身。在会话外用这份安装的 `bin/vibench` 操作，先用 `vibench dir` 核对位置。安装证据不足或同名任务归属冲突时拒绝。主机先停 Dispatcher 再停 Server，独立子设备只停本机 Dispatcher。详见[卸载与数据位置](https://vibench.dev/docs/uninstall)。
  - 想重装时用 `vibench uninstall [--yes]`。移除自启任务、`bin/`、`Vibench.app`、`versions/`、`device-binaries/`、`current`、`previous`、`config.toml`、`run/`，保留数据、身份、工作目录、日志、设备配置和终端设置。含密钥的配置副本在 `backups/uninstall-<UTC>/`，重装后放回再运行 `setup`。
  - 旧脚本用 `vibench uninstall --purge-data --yes` 移除自启任务并删除整个安装目录。有未知顶层条目时先移出。不会修改终端和其他共享设置。
  - 用 `vibench uninstall --full --dry-run` 只读预览。保存未提交工作，把要保留的文件和备份移出，先撤销授权、退出客户端并解除配对。直连已开启时核对转发目标再执行 `vibench direct off`。用 `vibench uninstall --full` 清除安装、数据、身份、标准 PATH 片段和属于本安装的受限 SSH 行，保留未知顶层条目。修改终端软链接目标、清除全局偏好、所有主机的本地登录、重置同标识 App 的系统授权分别询问，默认保留。最后在终端输入 `uninstall`，不接受 `--yes`。
  - 删除主机身份后需重新配对，中转名额不会释放。同一台 Mac 可用原准入码重新加入，换机请联系维护者。外置存储、浏览器和其他设备的数据、历史授权、Portless 别名和 Tailscale Serve 转发需自行核对。
- **会话内限制**：`VIBENCH_URL`、`VIBENCH_SESSION`、`VIBENCH_SESSION_AUTH`、`VIBENCH_DEVICE_HOME` 任一存在（含空值）即视为会话。安装版 CLI 0.33.7 起只放行管理命令的帮助、`status [--json]` 和「升级与回滚」中的显式升级。旧版只允许帮助。其他管理命令退出 1，不读文件、不发请求，包括 `logs`、`pair-link`、`relay pair-link` 和 `config list --reveal`。只读查询也可能生成配对链接或暴露密钥。会话检查只能防误操作。

### 安装版 Claude API

`vibench setup` 让本机 Dispatcher 配对到 `http://127.0.0.1:<server.port>`。新装和沿用该地址的旧安装都默认启用 `server.claude_api_local`。正常升级保留 `dispatcher.toml` 中的配对令牌、设备 ID、Claude 代理及会话目录。启动器选择现有的 `<VIBENCH_HOME>/relay/control.sock`，Dispatcher 用原配对令牌在该 Unix socket 上建立 WebSocket。socket 权限为 0600，父目录为 0700。Claude API 资格只属于当次成功认证的连接。主端口 TCP 连接和透明转发均无此资格；owner socket 无法使用时，Dispatcher 沿原地址回连，仍可运行订阅与 Codex。

- 用 `vibench config get server.claude_api_local` 核对开关。要恢复启用，执行 `vibench config set server.claude_api_local true`，再执行 `vibench service restart`。重启 Dispatcher 会结束正在运行的会话，之后按既有规则恢复。自定义安装如果把本机 Dispatcher 指向转发地址，可将 `dispatcher.toml` 的 `server_url` 改回上述回环地址，保留原令牌和设备 ID，然后重启 Dispatcher。
- 用 `vibench status` 确认本机设备上线。保存并测试 API Key 后，刷新设备详情的 Claude API 探测，或查询 `GET /api/devices/:deviceId/agents?refresh=1`。检查 `provider: "api"` 的条目有已通过认证的 `inspection`，以验证设备通道也能接收 Key。
- 回退时执行 `vibench config set server.claude_api_local false` 和 `vibench service restart`。本机 Dispatcher 继续支持 Claude 订阅与 Codex，Claude API 返回 `claude_api_transport_unprotected`。

## 发布稳定版

**一条命令：先升级这台 Mac，再把同一个包公开给所有用户。** 中间只问用户一次。方案见[发布即公开](../plans/2026-12-24-continuous-release/index.md)。

从 1.4.0 起这样发。**合入 master 就等于可以公开**：谁发布都会带上 master 的全部改动，没做完的、要等用户看过的先不合入。

1. **准备**：先不带 `--notes` 运行 `pnpm release prepare`，它列出上一版以来改到程序的提交。照着写 1–6 行更新说明，每行以「- 」开头，写给用户看。再运行 `pnpm release prepare --notes <文件>`，直到它说「准备好了」。
2. **读内容**：读它列出的 `prose.diff` 和每一张图片，找不该公开的内容，怎么看见[公开快照](public-snapshot.md)「读什么」。有问题就改好提交，重新准备。
3. **问用户一次**：写版本号、更新说明、`prepare` 打印的 Discord 公告、会打断几条会话。同意就包括升级这台 Mac、推送公开快照和私有仓库的 `source/vX.Y.Z` 标签、公开 Release、切换手机网页、发官网和 Discord 公告，中间不再问。
4. **发布**：运行它打印的那条命令，记下日志路径。

   ```sh
   ./deploy_all.sh --detach --yes --ref <版本提交> --confirm <树前 12 位>
   ```

5. **看结果**：日志最后一行是 `DONE <退出码>`，上面一行写结果，见「停在一半时」。`prepare` 说版本提交放在 `release/X.Y.Z` 上时，按它打印的命令合回 master。

发完以后，`prepare` 提示过「满 7 天」的，另外单独问用户要不要公开一批方案和笔记，见[公开快照](public-snapshot.md)「公开一批方案和笔记」。

### 准备

```sh
pnpm release prepare [--ref <提交>] [--notes <文件>] [--minor]
```

先检查这台 Mac 上托管检查要用的浏览器。缺了就停下，按提示补装。通过后只读线上，检查约 20 秒，问题一次列全。有一处没解决就不留下版本提交和标签，改好重跑同一条命令。代码在 `deploy/release/prepare.ts`。

**性能对比**在版本提交就位后再跑一次。约 2.5 GiB 的 live 库实测用时约 27 秒，其中放大和复测约 8 秒，机器忙时可能要几分钟。只读 live，在去掉凭据的临时副本上量，结束就删。没有 live 库、CI、`VIBENCH_RELEASE_REPO` 试运行或工作区的 Server 和依赖代码与版本提交不同时会说明跳过。跳过、量测失败、超过 5 分钟或变慢都不拦发布。

- 看「增加 30% 或更多」里的查询次数、返回行数和第一次读的 MB。一起看 big、mid、small 的记录和 Worker 数变化，样本可能换了。数据差不多却要多读很多时，把项目和增幅告诉用户。CPU 和拨快时钟的例行检查首次读盘量在同一份代码上也能差三成，单列为「仅供参考」。[怎样进一步量](server-cli.md#量-server-的读取)。
- 读数在本机 `tmp/release/<版本>/perf-<版本提交>.json`。只与 GitHub 上最新的正式公开版对应的 `source/vX.Y.Z` 提交比。没有它的读数时只存本次结果，不拿准备过但没公开的版本代替。
- 「三倍数据」比较同一版代码在当前数据和放大后的表现。把 Worker 最多的 Coordinator 的条目、Task、会话和问题扩到三倍，列出查询数、行数或中位用时达到两倍的项目，CPU 不参与判断。没有上一版读数也照量。放大后的读数不作下一次的基准。

- **版本号**：`apps/cli/package.json` 里的号没人装过就用它，否则取 GitHub 上公开过的、这台 Mac 打过包的和它三者里最大的，最后一位加一。`--minor` 加中间一位。打过包的号不再用，所以可能跳号。
- **版本提交**只改 `apps/cli/package.json` 和 `CHANGELOG.md`。`--ref`（默认 HEAD）就是 master 的 HEAD 时直接放在 master 上，是更早的提交时放在分支 `release/X.Y.Z` 上。只看提交里的内容，工作区没提交的改动不算。
- **标签 `source/vX.Y.Z`** 打在版本提交上，留住私有来源，也占住版本号。`deploy_all.sh` 认它，打稳定版包也认它。没有引用的提交会被 git 回收，之后的快照和急修就找不到来源。
- **怎么写更新说明**：它会原样出现在网页上。首页的卡片只取前三条，每条最多两行，所以把用户最在意的改动写在最前面，一条说一件事。支持 `**加粗**` 和行内代码，别的标记不支持。
  - 不再以「请先在 Mac 上运行 `vibench upgrade`」开头：从带「在网页上更新」的版本起，网页上直接能点。从更早的版本升上来的用户，看到的还是旧卡片和终端命令。
  - **怎么升级单独写成一条，放在最后**：只写一条，带上 `~/.vibench/bin/vibench upgrade`，开头不加粗，例如「在网页首页点「下载更新」，或者在 Mac 上运行 `~/.vibench/bin/vibench upgrade`。」每一版公开后，更新说明都会原样自动发成 Discord 公告，带 `~/.vibench/bin/vibench upgrade` 的那条会整条挪到末尾，前面加上「升级：」。和别的改动写在一条里，那个改动会跟着挪走，两个标签叠在一起。1.4.0 的说明就是这样，补发公告时只能另外拆开。
- **程序没有改动就不发**：上一版以来只改了文档、官网、脚本这类文件时直接拒绝。

| 会拦下的 | 说明 |
|---|---|
| 更新说明 | 没写、超过 6 行、有一行不是「- 」开头、还有「待写」 |
| Discord 公告 | 按更新说明拼不出来：怎么升级没有单独成条，或者有公告里不能出现的词。拼得出来就打印全文，给用户看的就是它 |
| 中转兼容样例 | `packages/connection/src/relay.ts` 从登记的版本以来变过，要照它的提示更新 `packages/connection/fixtures/stable-relay.ts`。没变过不用管 |
| GitHub 登录、签名身份 | 登录的账号要能写公开仓库。签名身份的找法和 `deploy_all.sh` 一样 |
| 磁盘 | 至少剩 3 GB |
| 线上中转 | 读不出线上版本就拦。落后了不拦，`deploy_all.sh` 会先发中转 |
| 沙箱站的响应头 | 和这个提交的网页不一致时，先在 deploy 仓库改站点配置并应用 |
| 公开快照 | 没登记的文件、扫描命中、README 和更新记录里打不开的链接，见[公开快照](public-snapshot.md) |

另外几样只告诉你，不拦：和上一版比接口、协议、数据库变没变，退回上一版要不要换回升级前的数据，正在工作的会话有几条，上一次公开做没做完，每日检查的结果，距上次公开一批方案和笔记多久。

### 公开

`deploy_all.sh` 做完托管检查、类型检查和三个包，在升级 live 之前调用一次 `pnpm release public`，升级成功后再调用一次。平时不用单独运行它，只在接着做时用。

```sh
pnpm release public X.Y.Z --confirm <树前 12 位>
```

它把 live 正在跑的这一版公开，可以反复跑：做完的步骤记在 `tmp/release/X.Y.Z/state.json`，断在一步中间的会先看 GitHub 和 app 站上有什么。代码在 `deploy/release/public.ts`，每一步的细节见「稳定版的步骤」。

| 什么时候 | 步骤 |
|---|---|
| 升级 live 之前，不改线上 | 核对安装包、托管检查、构建手机网页、在本机演练安装和切站 |
| 升级 live 之后 | 核对 live 就是这个包而且正常 → 推公开快照 → 建草稿、上传、核对摘要 → 再核对一次 live → 公开 Release → 切 app 站 → 从官网地址真实安装一次 → 推 `source/vX.Y.Z` → 发官网，由它发 Discord 公告 → 清理大文件 |

- **live 被退回或不正常就停下，不公开。** 刚升级完给它一分钟。快照推出去就收不回，所以放在 live 升级成功之后。
- **官网每一版都发**，内容没有改动也发，约 3 分钟：Discord 公告由这次运行发出。官网和 README 不写版本号，版本列表看 GitHub 的发布页。
- **Discord 公告每一版都自动发**，文字在准备时已经给用户看过，见「Discord 公告」。没发成不算公开失败，后面的步骤照做，最后一行会写明。
- **官网没发成**：`landing-design/` 有改动就停下，等接着做；没有改动就只当公告没发成。
- **上一次没公开的草稿**由新版本取代：删掉自己建的草稿和它的附件。
- **清理**后 `tmp/release/X.Y.Z/` 只留清单、校验和和 `build.json`，不留安装包。
- **同一时间只有一次发布**：`prepare`、`deploy_all.sh`、`release public` 和 `withdraw` 用同一把锁 `tmp/deploy-all/lock/`，后来的立刻停下，说明谁在发、从什么时候开始。进程已经不在的锁会自动接管，不用手动删。

### 停在一半时

最后一行说明本机和用户各在哪一版。

| 日志里写 | 现在的样子 | 怎么办 |
|---|---|---|
| `X.Y.Z 已公开，本机、GitHub、手机网页一致` | 全部做完 | — |
| `X.Y.Z 已公开，本机、GitHub、手机网页一致。Discord 公告没有确认发出：…` | 用户不受影响，只差公告。退出码是 0 | 照「Discord 公告」补发。重跑原来的命令不会补 |
| `没有公开 X.Y.Z：停在「…」` | 用户那边没变。live 没升成时已经自动退回 | 看上面的原因。问题在环境里就重跑同一条命令，已经打好的包和通过的检查不重做。要改代码就提交后重新 `prepare` |
| `本机已是 X.Y.Z，用户还是 <上一版>。停在「…」` | 本机升好了，还没切手机网页 | 查清后运行它打印的命令。重跑原来的 `deploy_all.sh` 也可以，本机不会再升级一次 |
| `X.Y.Z 已公开，手机网页已经切换，还没有从外面装成功过` | 用户已经能更新到这一版 | 马上查安装为什么不通，修好后重跑。修不好就「撤回」 |
| `X.Y.Z 已公开，…，还有一步没做完` | 用户不受影响 | 重跑它打印的命令 |

- **建 GitHub 草稿时断线（如 `EOF`）**。脚本会先查这一版的草稿和公开版本。查到就核对后接着做。列表可能有延迟，等半分钟仍查不到才再建，连第一次最多建 3 次。读不到列表就停下。停下后等网络恢复，核对 `gh release list`，再运行脚本打印的命令。反复断线时检查代理。2026-12-25 公开 1.4.0 时，去掉命令环境里的 `HTTPS_PROXY`、`HTTP_PROXY` 和小写的两个后恢复。
- **托管检查缺少可执行的 Playwright 浏览器**。`pnpm release prepare` 和 `deploy_all.sh`（含 `--dry-run`）按目标提交锁定的版本，检查完整 Chromium、无头 shell 和 WebKit。只升级本机时按计划检查，跳过的测试不要求装浏览器。同一提交通过全部检查后接着发布时也不用补装。缺了就从仓库根目录运行提示里的命令，例如 `PLAYWRIGHT_SKIP_BROWSER_GC=1 pnpm --dir apps/e2e exec playwright install chromium webkit`，再重跑原命令。
- 没做完也可以不管它，直接准备下一版：上一版按 app 站正在提供的那一版算。
- live 比要公开的版本新、或者同一个版本号的提交不同时，`deploy_all.sh` 拒绝，重新 `prepare`。
- 公开后发现有问题：改好再发下一版。等不及就「撤回」。

### 第一次真实发布

2026-12-25 公开 1.4.0，从发布命令到官网发完约 26 分钟：

| 时间 | 做了什么 | 用时 |
|---|---|---|
| 00:54:50 | 开始：托管检查和类型检查 | 约 10 分钟 |
| 01:05 | 打包、签名、在本机演练 | 1 分 40 秒 |
| 01:06:50 | 升级 live。服务停了约 17 秒，在工作的会话都自己接着做，丢了 6 个后台任务 | 44 秒 |
| 01:07:45 | 推公开快照 | 22 秒 |
| 01:08–01:10 | 建草稿断线，停过两次 | 约 2 分钟 |
| 01:10:20 | 上传安装包（32 MB）和另外三个文件 | 约 5 分钟 |
| 01:15:47 | 公开 GitHub Release | 9 秒 |
| 01:16:57 | app 站切好 | 72 秒 |
| 01:17:10 | 从官网地址真实安装，推来源标签 | 14 秒 |
| 01:20:33 | 官网发完 | 200 秒 |

**其他平台的程序**：公开后约 10 分钟，同一个发布页多出 9 个文件，每个平台 3 个。Linux 两个各打约 40 秒，附加约 1 分钟，公开后 2 分钟就齐了。Intel Mac 等机器 5 分钟，打 2 分 25 秒，签名 1 分 17 秒（第一次用正式证书，一次通过），附加 39 秒。各文件的校验值和 JSON 里的一致。

`release.yml` 被标签触发后只跑了 `plan`。手动跑的每日检查两台都通过，macOS 26 那台等机器约 6 分钟。

**第二次，1.5.0**，2026-12-25 20:17:57 开始，20:45:10 做完，约 27 分钟。和 1.4.0 不同的几处：

- 之前停过两次，都在升级之前，没有动 live：18:58 缺测试用的 Chromium，19:10 一条 WebKit 用例在负载 21 时超时（记在[偶发失败表](../flaky-tests.md)）。每次重跑都从托管检查重来。
- 服务停了约 21 秒（20:31:11 到 20:31:32），带 6 个迁移。在工作的 4 条会话自己接着做。丢了 18 个后台任务，会话恢复后知道它们断了，自己重新开。空闲、没有后台任务的会话停在「已结束」，收到下一条消息时恢复，这是正常的。
- 建草稿一次成功，上传 291 秒，20:38:07 公开，20:39:03 app 站切好。把来源标签推到私有仓库用了 123 秒，比上次慢得多，没有出错。
- Discord 公告按「怎么补」的第 3 种手动发，20:45 发出。

**第三次，1.6.0**，2026-12-26 00:44:11 开始，01:15:05 做完，约 31 分钟，一次成功，中间没有停过。和 1.5.0 不同的几处：

- 机器忙（负载 9–16），托管检查用了 11 分 50 秒，比上次多约 2 分钟。
- 服务停了约 21 秒（01:00:08 到 01:00:29），带 4 个迁移。在工作的 11 条会话恢复了 9 条，一条升级前几秒刚停下，一条的 worktree 在升级前就没了，恢复时报 `path_not_found`，和升级无关。丢了 22 个后台任务。
- 上传 348 秒，01:08:12 公开，01:09:11 app 站切好，推来源标签 84 秒，官网 254 秒。Linux 和 Intel Mac 的程序在公开后 5 分钟全部附上。
- Discord 公告仍按第 3 种手动发，01:15 发出。
- **准备时自己的分支要先合入本地 master**：`prepare --ref` 指的提交不在 master 上时照样打包，但结尾写「这是急修」，`deploy_all.sh` 不发它。合入以后重跑一次 `prepare` 就好，公开内容的树不变，版本提交会换一个。
- **合回 `release/X.Y.Z` 时 `apps/cli/package.json` 可能冲突**：发布期间有人改 CLI、升了版本号。留 master 上较大的那个。

**第四次，1.6.1**，2026-12-26 10:11:53 开始，10:35:41 做完，约 24 分钟，一次成功。

- 机器闲，托管检查用了 8 分 23 秒。编译出的命令行检查（`binary.test.ts`）第一次在真实发布里跑，37 秒通过。
- 服务停了约 10 秒（10:23:41 到 10:23:51），10:24:04 设备连上、升级做完，带 4 个迁移。其中改旧数据的那份核对过：已有的 1674 个 Artifact 版本都记成打开过。在工作的 5 条会话都接着做了，丢了 6 个后台任务。
- 上传 271 秒，10:30:09 公开，app 站随后切好，官网 250 秒。Linux 和 Intel Mac 的程序都附上了。
- Discord 公告仍按第 3 种手动发，10:38 发出。
- **`prepare` 要在主目录里跑**：`deploy_all.sh` 从它所在检出的 `tmp/release/X.Y.Z/` 读打包结果，在别的 worktree 里打的包它看不到，报「--confirm … 不是 X.Y.Z 准备好的内容（）」。master 还停在 `--ref` 上时版本提交直接接到 master，没有要合回的。

### 在测试仓库上试跑

`VIBENCH_RELEASE_REPO=<owner/name>` 把 GitHub 换成另一个仓库，`prepare` 和 `release public` 走到公开 Release 为止，不核对 live，不切 app 站，不发官网和 Discord 公告，不推私有仓库。仓库可以是私有的，它的 master 要先有公开仓库的历史。在单独的克隆里跑，免得占用真实的版本号和标签。

2026-12-24 走过一遍，用的是已经公开的 1.3.1 的安装包，只改了包里记的版本号、提交号和接口版本，没有另外签名：

| 步骤 | 用时 |
|---|---|
| `prepare` | 16 秒 |
| 核对安装包 | 27 秒 |
| 构建手机网页、本机演练 | 10 秒、3 秒 |
| 推公开快照 | 25 秒 |
| 建草稿 | 9 秒 |
| 上传 58.9 MB 的安装包 | 10 分 27 秒 |
| 核对摘要、公开 | 1 秒、7 秒 |

**上传是最慢的一步。** 这台 Mac 传到 GitHub 只有每秒 100–150 KB，两个同时传也不会更快。主安装包 32 MB 要 4–6 分钟，这期间本机已经是新版，用户还是上一版。六个设备程序约 690 MB，从这里传要一个半到两个小时，所以改由 GitHub 在公开后打和传，见「设备程序」。

中断也走过：

- 1.4.0 当时还带着六个设备程序，手动停掉两次。重跑后接着传，传完的三个文件没有重传。它没传完就改发 1.4.1，旧草稿自动删掉了。
- 1.4.1 只有主安装包，GitHub 两次报 `HTTP 408`，重跑后做完，没有多出第二个 Release。自动重试是那之后加的，最后一次没有再断，所以只有测试走过它。

### 每日检查

公开仓库的 `.github/workflows/daily.yml` 每天在干净的 macOS 15 和 26 上装一次最新公开版：上一版 → 升级 → 退回 → 再升级 → 彻底卸载 → 全新安装，用的是「自动发布」里 `accept` 的同一个脚本。它只读，不碰 Release，也不拦发布。

- `prepare` 会写最近一次的结果。没通过时写哪一步和运行链接，超过 3 天没跑也会说。
- 随时可以手动跑一次：`gh workflow run daily.yml --repo reorx/vibench`。
- 公开仓库 60 天没有提交时，GitHub 会停掉定时任务，到仓库的 Actions 页面重新启用。
- 它还没在 GitHub 上跑过，要等带这个文件的快照第一次公开。

### 自动发布

备用的办法：这台 Mac 坏了或不在手边时，从 GitHub 构建并发布。

在公开快照上推标签 `v1.3.0`，公开仓库的 `.github/workflows/release.yml` 就会检查、编译、签名、试装，建好草稿后停下，等用户批准才公开 Release。切 app 站仍在开发主机上做。第一个经它发的版本是 1.3.1（2026-12-24），当时逐项核对的结果见下面「1.3.1：第一次真实发布」。

1. `pnpm release prepare --notes <文件>` 做版本提交、打好标签 `source/v1.3.0` 并备好公开快照（见「准备」）。最后不运行它打印的 `deploy_all.sh`，读完内容、用户确认后只推送快照：

   ```sh
   mise exec -- node scripts/public-snapshot/cli.ts publish --rev source/v1.3.0 --message tmp/release/1.3.0/snapshot/message.txt --confirm <树前 12 位>
   ```

   线上中转落后时先发中转，见「中转程序只在本机发」。在没有 live 或签名证书的机器上 `prepare` 会拦下，手工做同样的事：提交里只改 `apps/cli/package.json` 和 `CHANGELOG.md`，打上 `source/v1.3.0`，再按[公开快照](public-snapshot.md)准备和推送。
2. `pnpm release tag 1.3.0 --dry-run` 核对，再去掉 `--dry-run` 推标签。标签打在公开 master 最新的快照上。版本号、更新说明、workflow 文件有一样不对就拒绝。
3. `pnpm release watch 1.3.0` 等这次运行，放在后台跑（2026-12-22 完整试跑用了 78 分钟）。它停在 `publish` 时，把它打印的运行页面链接发给用户。用户看完页面下方的摘要，点 Review deployments 批准。**批准只能由用户做，agent 不替用户批准。**
4. 公开后把 `source/v1.3.0` 推到私有仓库（官网从它构建），再照摘要里的「下一步」，在开发主机运行 `pnpm release switch-app 1.3.0`（见「切 app 站」）。它切完 app 站接着发官网，做公布前核对，通过后发 Discord 公告。

| 任务 | 机器 | 做什么 |
|---|---|---|
| `plan` | Linux | 决定这次是发布、预演还是没事可做（在本机公开的版本，标签和 Release 已经在了）。核对标签、版本号、更新说明、标签在公开 master 的快照上 |
| `checks` | Linux、macOS 26 | 类型检查、单测、托管检查、Web 构建、中转慢测、发布工具测试，全部要通过。stories 不在内，仍在测试机上跑 |
| `old-sqlite` | macOS 15（Intel） | 用 macOS 15 自带的 SQLite 3.43.2 跑 Server、会话包、Coordinator 包和 Dispatcher 的单测。只记录结果，不拦发布，见下 |
| `compile` | macOS 26 | 编译出没签名的文件。这里没有证书，也不用缓存 |
| `intel` | macOS 15（Intel） | 页面上叫 `device programs (Intel Mac)`。打包前试运行 Intel Mac 的设备程序，见「设备程序」。没通过或 10 分钟没做完，任务照样通过，后面打包时不带它们。预演的包也在这里打。1.3.1 实测 1 分 6 秒（发布）、约 7 分钟（预演） |
| `sign` | macOS 26（Intel） | 签名和打包，用 xz 压缩。整个任务 1.3.1 实测 6 分 31 秒，时限 20 分钟。只有它读得到证书，不装依赖，不运行包里的程序，只用 GitHub 官方的 action |
| `candidate` | macOS 26 | 步骤 `verify`、`web`、`rehearse`，上传 app 站网页包 |
| `accept` | macOS 15 和 26 | 和用户的 Mac 一样只用安装脚本和包：上一个稳定版 → 升级 → 回滚 → 再升级 → 彻底卸载 → 全新安装 |
| `draft` | Linux | 步骤 `draft`、`upload`、`digests`，核对 app 站、沙箱 CSP 和官网安装地址，写出给用户看的摘要 |
| `publish` | Linux | 等用户批准，然后公开 Release，发布报告留在摘要和产物 `release-report-<版本>` 里 |

- **`pnpm release watch <版本 | 运行 ID>`**：等到要批准、全部通过或没通过为止，自己不批准。中断了就再运行同一条命令。
  - GitHub 分不到 macOS 机器时，约 15 分钟后取消那个任务，整次运行算失败。没有别的任务失败时，这条命令自动重跑，一次最多重跑 10 遍，做完的任务不会重来。
  - 检查、构建、签名、试装失败，超时，或者被人取消，都不重跑，列出是哪个任务后以 1 退出。有任务失败就马上停，不等其他任务跑完。
  - Intel Mac 的设备程序没通过时不停下，也不重跑，停下等批准时把原因和任务链接打印出来。分不到 Intel 机器不算没通过，和 macOS 机器一样重跑。
  - 重跑会带上没通过的 `macOS 15 SQLite`，运行页面只留最后一次的结果，所以这条命令停下时会列出它前几次的失败。
- **没通过时**：先看列出的任务的日志。确定是偶发失败才点 Re-run failed jobs，再运行 `watch`。要改代码就改好、推新的快照，再运行 `pnpm release tag 1.3.0 --replace`，它删掉旧草稿、移动标签，旧的那次运行自动取消。Release 公开之后标签不能再动，只能发下一个版本号。
- **摘要里有安装包的大小**和比上一个稳定版多或少多少，例如「安装包 31.8 MB，比 1.3.0 少 59.2 MB」。只显示，不拦发布。没有上一版，或者候选目录是加这一行之前做的，就只写这一版的大小。
- **摘要里有一行说这一版带不带 Intel Mac 的设备程序**，由批准的人决定要不要就这样发：
  - **不带**：写明原因和后果。主机装了这一版就不能再接入新的 Intel Mac，已经接入的在协议版本变了之后会离线，直到主机升到带 Intel 程序的版本。想带上就拒绝，修好后用 `--replace` 重打标签。
  - **带**：另外写正式签名的那一份经 Rosetta 运行的结果，通过、没通过或没有运行。它没有在 Intel 芯片上运行过，在 Intel 芯片上试的是签名前的同一份内容。写着没通过时先看 `candidate` 的日志。
- **摘要写着「本版建议在真实的 Mac 上试装」时**，这一版改到了安装脚本、setup、系统授权或 App 身份，GitHub 的机器试不到授权弹框和长期使用的环境。先按[表一](../plans/2026-12-17-distribution/publish.md)在真实的 Mac 上验过草稿里的包，再请用户批准。要看哪些路径在 `deploy/release/ci/plan.ts`。
- **摘要里 `macOS 15 SQLite` 没有全过时**，批准前看它的日志，前几次运行的失败也要看。有 `SQLiteError` 就是用了旧 SQLite 不支持的写法，先修再发。超时和别的偶发失败不用管：那台机器慢，2026-12-22 摸底时这几个包的失败都和 SQLite 无关。
- **预演**：`gh workflow run release.yml --repo reorx/vibench --ref master`。走到 `accept` 为止，包和正式的一样用 xz 压缩，但不签名，不读证书，不建 Release。Intel Mac 的设备程序没通过时同样不带。在标签上手动触发也只是预演。用 `pnpm release watch <运行 ID>` 等它。
- **私有仓库里有同一份文件**，每个任务都写明只在 `reorx/vibench` 运行，在别处全部跳过。
- workflow 调用的脚本在 `deploy/release/ci/`。哪些任务能拿证书、能写仓库、能跑别人的代码，由 `deploy/test/release-workflow.test.ts` 守着。

#### 1.3.1：第一次真实发布

2026-12-24，运行 [51501387475](https://github.com/reorx/vibench/actions/runs/51501387475)。

| 核对项 | 结果 |
|---|---|
| `tag --dry-run` 通过后推标签 | 运行开始，私有仓库没有任务运行 |
| `draft` 里的官网安装地址检查 | `preflight.ts` 输出 `{"installer":"https://vibench.dev/install.sh"}` |
| 批准摘要里的「下一步」 | `switch-app` 照做通过；`tag --replace` 命令在，这次没用到 |
| `macOS 15 SQLite` 两组 | 全部通过，没有 `SQLiteError`，#172 的 3 条访问测试通过 |
| Intel Mac 设备程序 | 带上了，正式签名的那一份经 Rosetta 能运行 |
| 附件 | 10 个，`SHA256SUMS` 列出的摘要一致 |
| 安装包 | 32.0 MB，比 1.2.6 少 29.8 MB |
| 用时 | `compile` 2 分 5 秒，`intel` 1 分 6 秒，`sign` 6 分 31 秒，`draft` 2 分 10 秒，`hosted e2e` 10 分 54 秒 |

- **从推标签到停下等批准用了 82 分钟**，多出来的主要是 GitHub 分不到 macOS 机器：`compile` 两次、`hosted e2e` 三次被取消，`watch` 自动重跑。
- **批准前在另一台 Mac 上试装了草稿包**：1.2.6 升级、回滚、再升级都正常，数据行数和配置没变。公开切站后又从正式渠道用 `vibench upgrade` 升了一次。
- **从 1.2.6 升级后 `vibench status` 多一条「server 的 plist 和这个版本写的不一样」**：升级由旧版命令行执行，没有按新版重写。按提示运行 `vibench service restart server` 后消失。
- **App 没有换**：两版 `Info.plist` 只差 `LSMinimumSystemVersion`，App 版本号没变，升级按设计保留旧 App。`candidate.json` 里 `keepsApp` 是 `false`，因为它比的是整个 `Info.plist`。
- **Discord 两条都是手动发的**：切站、官网和公布前核对做完后，先 `announce --version 1.3.1 --target public --dry-run` 核对和确认过的一字不差，再去掉 `--dry-run` 加 `--crosspost` 发 `#announcements`；`#general` 用 `scripts/discord/cli.ts notify --file <文件>` 预览后加 `--send`。两条读回和定稿一字不差。`announce` 读所在检出的 `CHANGELOG.md`，当时在 `release/1.3.1` 的临时检出里跑。
- **Linux 设备经跳转安装走通**，见[设备程序方案](../plans/2026-12-22-device-pack.md)「实施步骤」第 3 步。
- 没核对：升级后系统授权是否保留（测试机没有授权过）、会话工作中升级、真的 Intel Mac。

#### 仓库设置和证书

两个脚本都在开发主机上用本人的 `gh` 运行，不加 `--apply` 只核对，重复执行结果一样。改设置和写证书前先经用户同意。

```sh
node deploy/release/ci/settings.ts [--apply]
node deploy/release/ci/signing-secret.ts --p12 <证书.p12> --env <存口令的 env 文件> [--apply]
```

| 设置 | 内容 |
|---|---|
| 环境 `signing` | 只有 `v*` 标签的运行能用。放 `CERT_P12` 和 `CERT_P12_PASSWORD` |
| 环境 `production` | 只有 `v*` 标签的运行能用，必须仓库所有者批准 |
| 标签规则 `v*` | 只有仓库所有者能建、移动、删除 |
| 公开后不锁定 Release | 「Immutable releases」要关着。开着时公开后不能再加附件，GitHub 打好的设备程序就附加不上去 |

- **不锁定的代价**：能写这个仓库的人可以换掉已经公开的文件。主安装包仍有保护：`vibench upgrade` 和安装脚本用的校验值取自 app 站，不取自 GitHub，换了就装不上。设备程序没有这一层，它的校验值和文件在同一个 Release 上；Intel Mac 的另有签名，Linux 的没有。以前锁定的版本仍然锁定，目前只有 1.3.1。
- 换了 Developer ID 证书就用新的 `.p12` 再运行一次 `signing-secret.ts`。里面要正好一张证书和一把私钥。口令经 envops 读，不打印，不写进文件。
- `VIBENCH_RELEASE_REPO=<owner/name>` 让两个脚本改另一个仓库，用来试跑。

### 稳定版的步骤

每一步是一条单独的命令，不需要终端，可以重跑：做过的不会再上传、再公开或再切站，顺序不到的会拒绝。代码在 `deploy/release/stable-steps.ts`。`pnpm release public`、「自动发布」的 workflow 和「急修」都调用它们，平时不用单独运行。

```sh
pnpm release build --ref v1.3.0 --version 1.3.0 --channel stable    # 或分三段，见「构建发布包」
pnpm release step verify 1.3.0 --package tmp/releases/vibench/vibench-1.3.0-darwin-arm64.tar.gz
pnpm release step <步骤> 1.3.0 [--dir <候选目录>]
```

| 步骤 | 做什么 | 写进候选目录 |
|---|---|---|
| `verify --package <tar> [--hotfix]` | 核对包已签名、是这个版本的稳定版包、和公开标签（`release public` 时是 `source/vX.Y.Z`）是同一个提交，版本比上一个稳定版高。和上一个稳定版比接口、隧道、协议、迁移，`--hotfix` 时有任何不同就拒绝。写清单和更新说明，验包加冒烟 | 全部附件、同名 `.release.json`、`candidate.json` |
| `checks` | 这个提交的完整托管检查，在临时 worktree 里跑。`deploy_all.sh` 对同一提交跑过的就用那份日志 | `checks.json` |
| `web` | 构建 app 站网页包，核对它绑定了这份 `release.json` 和 `install.sh`。输出里的 `sha256` 供切站核对。已经有了就不再构建 | `web.tar`、`web.json` |
| `rehearse` | 在本机空目录里演练切站，再用候选脚本装进临时 `HOME` | — |
| `accept [--accepted <文件>]` | 核对表一的结果，见「急修」。`release public` 没有这一步：live 升级成功就算试过，退回由「每日检查」来试 | `accepted.json` |
| `draft`、`upload`、`digests` | 建 GitHub 草稿，传缺的附件，核对全部附件的摘要 | — |
| `public --yes`、`public --dry-run` | 核对附件摘要、app 站仍是上一个稳定版、线上沙箱 CSP、公开标签，然后公开 Release。`--dry-run` 只核对 | — |
| `deploy --yes`、`deploy --dry-run` | 核对 Release 已公开，再切 app 站。线上的 `build.json` 已经是这份网页包就不再切。只给 `release public` 和「急修」用，Actions 发布的版本用下面的 `switch-app`。`--dry-run` 只核对 | — |
| `external` | 核对 app 站的清单和安装脚本，从官网安装地址真实下载安装。只跟随一次跳转，最终地址必须是 `https://app.vibench.dev/install.sh`，内容和候选的一致才执行，装进临时 `HOME`（`--no-setup`）后核对 `contentId` | — |

- **附件**是主安装包、`release.json`、`install.sh`、`SHA256SUMS` 四个。`release.yml` 打的另带六个设备程序，共十个，不带 Intel Mac 的程序时是八个。`SHA256SUMS` 列出除它自己以外的全部。公开前少一个、多一个或摘要不对都会拒绝。公开后只会多出 GitHub 附加的设备程序和它们的 JSON（见「设备程序」），这些不算多余，别的仍然拒绝。
- 步骤之间只靠候选目录（默认 `tmp/release/<版本>/`），里面不写本机路径，可以整个搬到另一台机器接着做。文件被改过就拒绝。同一个目录里换另一个包也拒绝，要换目录或先删掉旧的。
- 标签要是轻量标签，直接指向提交。
- **连不上 GitHub 或 app 站**时只报「连不上」，不再往下比较。只读的请求先自动重试 3 次。上传断了自动重试 4 次，共等不到 4 分钟，每次从断的那个文件重新传。建草稿断线先查再试，见「停在一半时」。推送和公开不自动重试，网络恢复后重跑同一条命令，它会先看做到了哪里。
- `draft`、`upload`、`public` 做完后，会等到 GitHub 上读得到这次的改动才算完成，最多半分钟：它的列表可能晚几秒。
- 出错退出 1，原因在标准错误。`verify` 的输出另有 `compatibility`（给人看的一行）和 `rollbackNeedsSnapshot`：Server 的库或设备的会话库有一个迁移数变了，退回就要换回升级前的数据。上一版没记录会话库的迁移数时（1.3.1 及更早）按要换算。
- `VIBENCH_RELEASE_REPO=<owner/name>` 把 GitHub 换成另一个仓库，只用来试跑到公开为止，见「在测试仓库上试跑」。设了它 `deploy` 会拒绝，`tag`、`stable` 和 `withdraw` 也不能用，`switch-app` 只能加 `--dry-run`。

### 切 app 站

`app.vibench.dev/release.json` 换掉之后，`vibench upgrade` 和安装脚本才看得到新版本，所以这一步才是稳定版真正上线。能登录发布机的密钥只在开发主机上，GitHub 公开 Release 之后在开发主机运行：

```sh
pnpm release switch-app 1.3.0 --dry-run    # 做完切站前的全部核对，不上传
pnpm release switch-app 1.3.0
```

它是公开动作，运行前先告诉用户。代码在 `deploy/release/switch.ts`，和 `release public` 共用的切站、安装核对在 `deploy/release/app-site.ts`。顺序：

1. **核对 Release**：已公开，不是预发布，附件和 `SHA256SUMS` 列的一致，不多不少，摘要相同。下载 `release.json`、`install.sh` 和 `SHA256SUMS`，核对 GitHub 记的摘要。`release.json` 写的就是附件里的包，标签指向构建它的提交。锁定的 Release 用 `gh release verify-asset` 验发布证明，没锁定的打印一行说明。
2. **看 app 站**：已经是这一版就跳到第 5 步。比这一版新就拒绝。
3. **取网页包**：见下面「网页包从哪来」。核对产物和网页包的 SHA-256，包里的 `release.json`、`install.sh` 和 Release 的附件逐字节相同，线上沙箱 CSP 和它一致。
4. **切站**：`pnpm hosted deploy`，发布事务不变。上次探活失败、发布机已留着这个 build 时改用 `pnpm hosted rollback` 切过去，不再上传。切完线上的 `build.json` 不是这份网页包，就切回原来的版本并报错。
5. **真实安装**：app 站的 `release.json` 和附件一致，官网安装地址单跳到 app 站的 `install.sh`，在临时 `HOME` 里下载安装，核对 `contentId`。
6. **发官网**：触发私有仓库的 `site-deploy.yml`，发布这个版本的私有来源提交，等它结束，打印结论和运行链接。发完做「公布前核对」，通过后发「Discord 公告」。来源提交从公开提交的 `Snapshot-Of` 读。官网没发成不影响 app 站，命令退出 1，查清后重跑。官网的发布见 `landing-design/publish/README.md`「自动发布」。

- **失败了重跑同一条命令**。没切成会接着切，切过了只补第 5、6 步。官网已经是这一版时不再发，只做公布前核对和发公告，发过的公告不会再发。下载的文件留在 `tmp/switch-app/<版本>/`，摘要对得上就不再下载。
- 在本机打包的版本（`release public` 和急修）不能用它，包里的提交和公开标签不同，会拒绝。急修的官网另外触发，见「公布前核对」。
- **官网发不了时会提前说**：`--dry-run` 的最后和真实运行切站之前，都查私有仓库里标签 `source/v<版本>` 推了没有、`site-deploy.yml` 在不在且没停用、密钥 `CLOUDFLARE_API_TOKEN` 和变量 `SITE_BINDINGS`、`CLOUDFLARE_ACCOUNT_ID` 配了没有，缺的逐项列出补法。只读名字，查不出令牌有没有过期、权限够不够。`--dry-run` 的结果里是 `websiteReady`。
- **缺了也照样切 app 站**，到发官网那一步停下。这时 GitHub Release 已经公开，用户升级不该等官网的配置，官网也可以按 `landing-design/publish/README.md`「手工发布」另外发。想一起上线就先补齐再切。

**第一次真实切站（1.3.1，2026-12-24）**：`--dry-run` 约 30 秒，`websiteReady` 是 `true`，能找到 `app-site-1.3.1`，发布证明验得过。真实运行约 6 分钟：切 app 站、从官网安装地址真实安装、发官网（[51518533720](https://github.com/reorx/vibench-full/actions/runs/51518533720)，3 分 14 秒，`plan`、`build`、`publish`、公布前核对都通过；版本 `5f456ef7` 全量上线，来源提交 `87c56e75c`，回退点 `1edfa1dd`）。再跑一次输出 `"switched":false`，它触发的官网运行 51519460714 只做公布前核对，没有重复发布。

**网页包从哪来。** 发布 workflow 照下面交付，改了任何一项要同时改 `switch.ts`：

| 项 | 约定 |
|---|---|
| workflow 文件 | `.github/workflows/release.yml` |
| 触发 | 推送标签 `v<版本>`。手动触发的预演即使传了同名产物也不会被取用 |
| 产物名 | `app-site-<版本>`，例如 `app-site-1.3.0` |
| 产物内容 | 根目录下 `web.tar` 和 `web.json` 两个文件，就是 `pnpm release step web` 写进候选目录的那两份，不改动 |
| 对应的 Release | 同一次运行建的草稿。换一次运行，包和网页就对不上 |
| 保留时间 | 90 天，公开仓库允许的最长 |

命令按产物名列出产物，只留下提交和标签都对的，从新到旧取第一份由推送触发、来自上面那个 workflow 的。下载后核对 GitHub 记的摘要，再用 `web.json` 里的 `sha256` 核对 `web.tar`，它和 `step web` 写进步骤输出的是同一个值。

### 公布前核对

公布一个稳定版（例如发 Discord 公告）之前，看用户能看到的地方是不是都换成了这一版，共五项：GitHub 上最新的 Release、`app.vibench.dev/release.json` 的版本和构建号、官网安装地址拿到的脚本、准入码能不能申请、分享图和首页四项分享信息。README 和官网首页不写版本号，不用查。脚本是 `deploy/release/ci/announce-check.ts`，只读公开内容，每项不对会再看两次，结果列成一张表。

- `release public` 和 `switch-app` 触发的官网发布会在最后自动做，表在运行页面的摘要里，任务名就叫「公布前核对」。它通过后才发 Discord 公告。以后别的要在核对通过后做的任务也放在 `site-deploy.yml` 里它的后面，条件照 `discord` 那个任务写，用 `needs.announce.outputs.version` 取版本号。
- 单独运行：`node deploy/release/ci/announce-check.ts 1.3.0`。本机要走代理时前面加 `NODE_USE_ENV_PROXY=1`。
- **运行取自标签 `source/v<版本>`**，不取私有仓库的 master：那边的 master 不是每一版都推送，旧的核对脚本会按旧规矩判不通过。
- 急修的版本要手动触发，先把 `source/v<版本>` 推到私有仓库，**这会发官网和 Discord 公告**：`gh workflow run site-deploy.yml --repo reorx/vibench-full --ref source/v<版本> -f action=all -f commit=<私有来源提交> -f version=<版本>`。

### Discord 公告

**每个正式版公开后，在 `#announcements` 和 `#general` 各发一份相同的公告。** 只有 `#announcements` 会推送给关注它的服务器。两个频道都不提及任何人，不需要另跑 `notify`。`deploy_all.sh --local-only` 不公开，也不发公告。

`release public` 和 `switch-app` 发官网时带上版本号。公布前核对通过后，`site-deploy.yml` 接着调用 `release-announce.yml`，任务名「Discord 公告」。它再核对一次，从公开仓库的标签 `v<版本>` 取 `CHANGELOG.md`，由 Vibench Release Bot 发到两个频道。

第一次自动发到两个频道是 1.8.0（2026-12-31，[52903855585](https://github.com/reorx/vibench-full/actions/runs/52903855585)）：回读两条消息，正文与发布提交的更新记录一字不差，没有提及任何人，只有 `#announcements` 的那条推送给关注者。

**文字在准备时给用户确认**：公告就是这一版的更新说明，`pnpm release prepare` 打印全文，和版本号一起给用户看。同意公开就包括原样发出，不再问第二次。要改字就在公开之前改更新说明，重新准备。单独看一版的全文：`mise exec -- node scripts/discord/cli.ts announce --version 1.3.0 --target public --dry-run`。

**没发成不影响公开**：已经公开的版本和官网不回退，`release public` 照样做完，最后一行写「Discord 公告没有确认发出」、原因和运行链接。`switch-app` 会退出 1。

**专用 Bot 还没启用时**，也就是私有仓库没有密钥 `DISCORD_RELEASE_BOT_TOKEN`，每一版都会这样，用下面第 3 种办法补。

**补发前先看运行页面上的报错**，再选下面一种办法。脚本按频道查版本，只补缺少的消息或推送。只有一个频道发过且正文与这次不同，先核对更新记录。不要批量重跑旧版，原来只发过公告频道的版本会补到 `#general`。

1. 在那次运行的页面点 **Re-run failed jobs**。它用的还是那次运行的代码，改过代码就用第 2 种。
2. 单独触发，先只核对，变绿后把 `check` 改成 `false` 真的发。改过公告脚本时，`--ref` 换成推送了新代码的分支：

   ```sh
   gh workflow run release-announce.yml --repo reorx/vibench-full --ref source/v<版本> -f version=<版本> -f check=true
   ```

3. 专用 Bot 启用前或 GitHub 用不了时，在开发主机上用原来的 Vibench Bot 发。把版本号换成刚公开的版本，确认输出列出两个频道、正文与批准的一致后，去掉 `--check` 再运行一次。

   ```sh
   mise exec -- node scripts/discord/cli.ts announce --version 1.7.1 --target public --crosspost --check
   ```

   它读所在检出的 `CHANGELOG.md`，那里没有这一版时用 `--changelog <文件>` 指定从公开标签取来的那份。

私有仓库的 Actions 里因此存着两个凭据：发官网的 `CLOUDFLARE_API_TOKEN`，和 Vibench Release Bot 的 `DISCORD_RELEASE_BOT_TOKEN`。后者只能看频道、读历史、在 `#announcements` 发言，另外和普通成员一样能在公开的讨论频道发言。Bot 怎么建、怎么换 Token 见 `scripts/discord/SETUP.md`「发公告的专用 Bot」，命令的选项见 `scripts/discord/README.md`「发版本公告」。

### 急修

一般不用急修：改好直接发下一版。master 上有还不能给用户的改动、上一个稳定版又有必须马上修的问题时才用它，只带修复发同一系列的下一个版本号，例如 1.3.0 → 1.3.1。接口、隧道、协议或迁移数有一项不同就不能当急修发，在本机发和走 GitHub Actions 都会拒绝。

1. 修复先合入主分支。再从上一个稳定版的私有来源开临时分支，挑入它们：`git switch -c stable/1.3 source/v1.3.0`，然后回到 master。
2. `pnpm release prepare --ref stable/1.3 --notes <文件>` 把版本提交放在 `release/1.3.1` 上并备好公开快照。读完内容、用户确认后推送快照：

   ```sh
   mise exec -- node scripts/public-snapshot/cli.ts publish --rev source/v1.3.1 --message tmp/release/1.3.1/snapshot/message.txt --confirm <树前 12 位>
   ```

3. `pnpm release stable 1.3.1 --ref release/1.3.1 --dry-run` 预演，再去掉 `--dry-run`。它在这台 Mac 上另构建签名包、跑完整托管检查，依次做完「稳定版的步骤」。用 gzip 压缩，约 93 MB，不为大小重新打包。
4. 发完把 `source/v1.3.1` 推到私有仓库，照「公布前核对」里的命令发官网和 Discord 公告，然后删掉本地和远端的 `stable/1.3`、`release/1.3.1`。版本提交不合回主分支，更新说明在主分支的 `CHANGELOG.md` 里另外补上。

**预演和构建之前核对**：

- **来源**：必须从上一个稳定版的私有来源开始。上一版由 Actions 发布时，包里记的是公开提交，命令按它的 `Snapshot-Of` 找私有来源。
- **公开快照**：公开 master 上要有唯一对应这个来源的快照，文件树和本地过滤的结果一致。包里的 `build` 沿用私有来源的提交号，GitHub 草稿、Release 和标签指向公开快照，不要把两者改成一样，也不要直接推私有历史。
- **签名身份**：`VIBENCH_CODESIGN_IDENTITY` 要设好，在钥匙串里正好对上一个有效的身份。
- **构建脚本**：只有源码取自 `--ref`，打包用的是当前检出的脚本。命令列出两边不同的脚本，这些差异会进包，要看过。不想带上，就在检出来源提交的 worktree 里先打好包，命令会直接用它：`pnpm release build --ref <提交> --version 1.3.1 --out <主检出>/tmp/release/1.3.1/source`。

**中途会停下两次**：

- **`accept`**：急修没有先在 live 上跑过，要在长期使用的 Mac 上手工验一遍。命令在候选目录留一份 `accept-form.json`，照[表一](../plans/2026-12-17-distribution/publish.md)做完，写上谁在哪台机器上做的、每一行是否通过、看到了什么，再运行 `pnpm release stable 1.3.1 --ref release/1.3.1 --accepted <这份文件>`。
  - 有一行没通过或没写依据就不往下走，`--yes` 跳不过它。文件绑定包的 SHA-256，换了包要重做。
  - **每次豁免都要用户先同意**。同意后那一行写 `"passed": false` 和 `"waived": { "reason": "<理由>", "question": "Q289" }`，`question` 是用户同意这次豁免的问题编号，`evidence` 照样要写。
- **公开之前**：用户明确同意后在终端里确认，或加 `--yes`。

断了重跑同一条命令。断点绑定私有提交、公开提交、过滤树和包的 SHA-256，有一项变了就停下，先查清，不改断点。1.2.5 及更早的候选目录没有 `candidate.json`，不能用现在的命令续做。

来源提交里有 `.github/workflows/release.yml` 时也能走「自动发布」：第 3 步换成 `pnpm release tag 1.3.1`。它推标签之前先判断是不是急修，两条都符合才算：

- 和上一个已公开的稳定版同一系列（前两段版本号相同）。
- 来源提交在 master 以外的分支上，这条分支离开 master 的位置不晚于上一版的来源。之后把 master 或别的分支合进来，仍然算急修。

是急修时，把这一版的公开快照和上一版的公开标签比，有一项变了就拒绝推标签，并写明是哪一项。常规版可以改这些，同一系列的也可以：直接在 master 上发的，或者从较新的 master 开 `release/` 分支、再加更新说明等提交的，都不算急修。workflow 自己不判断，变化照旧写在批准摘要的第二行。

`pnpm release stable` 不带 `--ref` 是以前发常规版的办法：把 live 正在跑的 `-local` 包改成正式版号。现在由 `pnpm release public` 代替，不要再用。

### 撤回

用户确认撤回后在开发主机运行 `pnpm release withdraw 1.1.0 --yes`。哪种方式发布的都用它，`switch-app` 没有撤回选项。这台 Mac 上的 live 不动，要退另外运行 `vibench rollback`。只撤最新稳定版，先回滚 app 站和清单，再标 GitHub 预发布。GitHub 上已经先标成预发布的，它只回滚 app 站。中途失败可以重跑。官网随后用 `gh workflow run site-deploy.yml --repo reorx/vibench-full --ref master -f action=rollback` 退回上一版。若策略变过，先请 deploy 会话配合恢复目标版本策略。已升级的人可用 `vibench rollback`。首次发布没有可退版本，出现问题暂停邀请并发修复版。

不在开发主机旁边时可以先撤 GitHub 上的一半：`gh workflow run release.yml --repo reorx/vibench --ref v1.1.0 -f action=withdraw`，用户在运行页面批准后，它把这一版标成预发布。只对标签里已经有这个 workflow 的版本有效。app 站这时还是这一版，回来后照样运行上面的命令。

## 托管 Web 与中转的发布

app 站只随公开的版本切换，见「切 app 站」。托管 Web 的五个命令都必须指定一次 `--profile app` 或 `--profile nightly`。每个档案独立保存构建包、assets、pages、current 和回滚版本。下文的旧版本回退和站点布局以 app 为例，nightly 的页面、沙箱、探活地址和目录按表替换。

| 档案 | 页面 | 页面沙箱 | 根目录 |
|---|---|---|---|
| app（稳定版） | `https://app.vibench.dev` | `https://artifact.vibench.dev` | `/srv/vibench-web` |
| nightly（作者） | `https://nightly.vibench.dev` | `https://artifact-nightly.vibench.dev` | `/srv/vibench-web-nightly` |

**首次切换须经用户确认**

1. 核对 SSH 别名和 DNS 目标，记录 app 的当前版本。新增 nightly 与其沙箱的 DNS。由外部 deploy 会话配置独立目录和站点，把两个域名加到回环 hosts，分别从对应构建的 `build.json` 取 `csp` 和 `sandboxCsp`。指定 `VIBENCH_DEPLOY_DIR` 跑 `pnpm test:publish`，不能跳过 role 检查。
2. 先用原启动参数发布支持 `--origin` 的中转。再应用新 unit，参数为 `--origin https://app.vibench.dev --origin https://nightly.vibench.dev`。不传时只放行 app。两次重启各会断线重连一次。回滚旧程序前先撤掉参数。
3. 在本机用 `--local-target` 演练，再发布 nightly。确认两个来源能同时经同一中转连接，第三个来源被拒。日常发布前后比较 app 的版本。
4. 用户拿着手机时，执行 `vibench config set server.web_origin https://nightly.vibench.dev`，只重启 Server。用 `vibench pair-link` 重新配对，注册通行密钥，添加到主屏幕并开启通知。验证消息推送和 HTML 产物后再删旧图标。旧订阅和通行密钥可在设备页移除。

托管 Web（`app.vibench.dev`，香港 `vibench-hosted`；2026-11-05 已完成 DNS 切换和公网核验）和中转（`relay.vibench.dev`，香港 `vibench-hosted`）各有一条发布命令，代码在 `deploy/hosted/`，与 `vibench` 互不调用。服务器的持久配置（用户、目录、systemd unit、Caddy 站点、备份）归外部 deploy 仓库的 Ansible，那边的服务文档是 `kb/docs/vibench.md`：role 怎么改、改的时候踩过什么坑，写在那里。

| 部件 | 机器 | 公开入口 |
|---|---|---|
| 中转 | vibench-hosted | `https://relay.vibench.dev/healthz`、`wss://relay.vibench.dev/ws` |
| 托管 Web | vibench-hosted | `https://app.vibench.dev/`、`/probe` |
| 页面沙箱（托管 Web 打开 HTML 产物的地方，和托管 Web 同一个发布包） | vibench-hosted | `https://artifact.vibench.dev/frame.html`（2026-11-10 上线，deploy 仓库 `3dac19a`，记录 `私有归档·2026-11-10-dsap-deploy-c.md`） |

发布前先在本机 SSH 配置中将固定别名 `vibench-hosted` 映射到获准的发布机，核对主机指纹和 Ansible inventory 对应关系。未确认映射不要发布。发布工具只接受这一目标，不能传任意主机。

维护者在本机查 `kb/confidential/local-operations.md` 的发布机映射，核对步骤见 `kb/confidential/operations-guide.md`。公开快照不含这两份文档。

当前跑的是哪个版本，以 `pnpm hosted status --profile nightly --host vibench-hosted`、`pnpm relay:release status --host vibench-hosted` 为准：输出当前版本和它的 API、隧道版本（中转是 schema 和 Node 的版本），以及机器上保留的全部版本。每次发布的经过写进 私有会话归档，不写进本节。

**改服务器配置**：
- **在 deploy 仓库里改、在那里应用**：派一个工作目录就在 deploy 仓库里的会话，直接改 role、直接 `ansible-playbook`；派之前只确认那边没有并行的任务。不在本仓库写补丁再预演（用户 2026-11-10）。改服务器配置仍要先经用户确认。按计划发布托管 Web 或中转无需单独确认。
- **`pnpm test:publish` 读本机 deploy 仓库里真实的 role**，改了 role，应用之前在本仓库跑一次：
  - 读 `vibench-web`、`vibench-relay`、`backup` 三个 role 的 Vibench 文件。读的是工作区现状，未提交的改动也算，所以那边改完、应用之前，就能在这边跑一次。
  - 拿这些文件渲染 vhost、跑真实的 Ansible 任务和 Caddy，都在临时目录里进行，不写 deploy 仓库。漂移的反例（例如沙箱站点的 `Referrer-Policy`）也是在内存里改渲染结果。
  - 输出的第一行写明读的是哪个提交，以及三个 role 有没有未提交的改动。
- **deploy 仓库在哪**：默认示例目录为 `~/Code/deploy`。其他位置用 `VIBENCH_DEPLOY_DIR=<目录> pnpm test:publish` 指定。
  - 目录不在：读 role 的那些测试跳过，第一行说明怎么指定；发布事务本身的测试照跑。
  - 目录在、但没有 `ansible/roles/vibench-web`：整个测试直接失败，防止指错目录。
- **构建要的 CSP 一变**（`apps/web/build/web-build.ts`）：先在 deploy 仓库改 role 的 `vibench_web_csp`、`vibench_web_sandbox_csp` 并应用，再发布。`pnpm test:publish` 会核对 role 和构建的值逐字相同。

### 命令

```sh
pnpm hosted build --profile nightly [--ref <提交>]                       # 默认 HEAD
pnpm hosted deploy --profile nightly --host vibench-hosted --yes [--archive <tar>]
pnpm hosted status --profile nightly --host vibench-hosted
pnpm hosted rollback <40 位 SHA> --profile nightly --host vibench-hosted --yes
pnpm hosted prune --profile nightly --host vibench-hosted [--keep-days 90] [--yes]   # 不带 --yes 只列出

pnpm relay:release build [--ref <提交>]
pnpm relay:release deploy --host vibench-hosted --yes [--archive <tar>]
pnpm relay:release status --host vibench-hosted
pnpm relay:release rollback <40 位 SHA> --host vibench-hosted --yes

pnpm test:publish                                      # 发布事务、真实 Caddy、失败注入
```

- **`build`**：
  - 先对 `--ref` 指定的提交做 `git archive`，解到临时目录，`pnpm install --frozen-lockfile` 之后构建。工作区里未提交的改动不会进包，所以别人正在改代码时也能构建。
  - 托管 Web 调用 `build:hosted`，传入 `VIBENCH_BUILD_ID=<提交>`、`VIBENCH_WEB_ORIGIN=<档案的页面源>`、`VIBENCH_RELAY_URL=wss://relay.vibench.dev/ws`、`VIBENCH_SANDBOX_ORIGIN=<档案的沙箱源>`。包里多一个 `sandbox/`（页面沙箱的壳 `frame.html`、`frame.js`，`frame.js` 里写死了对应页面的源），`build.json` 多 `sandboxOrigin`、`sandboxCsp` 两个键，`csp` 的 `frame-src` 多了沙箱的源。`build.json` 没有 `sandboxOrigin`（页面沙箱之前的提交）就拒绝构建。
  - 中转打成纯 JS bundle，带上固定的 Node 24.18.0 Linux x64（校验过下载的 SHA-256），用本机 Node 跑一次 smoke。
  - 产物在 `tmp/releases/{hosted-app,hosted-nightly,relay}/<提交>.tar`，`latest.json` 记最后一次构建和 tar 的 SHA-256。
- **`deploy`**：
  - 不带 `--archive` 时发 `latest.json` 指的那个包，先核对 SHA-256。部署审批过的包时要显式写 `--archive`，并先用 `shasum -a 256` 核对。
  - 同一个 build 不能重复部署；要切回已有的版本用 `rollback`，它只接受目标机上已保留的 40 位 SHA。
  - 两条发布命令现在都只接受 vibench-hosted：`hosted` 写静态站，`relay` 写中转；旧的 legacy-web 目标会被拒绝，弄错的话在连接之前就拒绝。
- **`rollback`**：
  - 对目标机上保留的那个版本重新做一遍发布事务的校验（中转还有 smoke 和快照），再切换 `current`、探活。中转只接受 v2 包，首次迁移跨版本的失败处理见下文。
  - 只动这一个部件：中转只重启自己的服务，托管 Web 不重启任何东西。
  - 不撤销机器上的持久配置：中转的沙箱、两边的 vhost、6 小时备份都归 deploy 仓库，发布前快照的程序是本机的 `remote.py`，都不在发布包里。回到旧版本会带回它之后修掉的问题，选目标前先看两个版本之间的提交。
  - 托管 Web 的 service worker 是离线外壳，已装好的主屏幕 App 打开时用本机存的页面。发布了坏的 `sw.js` 也能用 `rollback` 救回来：浏览器检查 `sw.js` 更新时不经 worker，下一次打开就会装回旧版本。所以发布前 `apps/web` 的 `pnpm test:build`（含 WebKit 的浏览器检查）必须通过。
- **`prune`**：删掉没有用处的旧发布、旧网页和 assets，规则见「旧版本留多久」。每次发布成功后按 90 天自动清一次，平时不用手动跑。不带 `--yes` 只列出会删什么、有多大。
- **演练**：
  - `--local-target <tmp/releases/ 下的目录>` 在本机跑同一套事务，不 SSH，不重启服务。
  - 托管 Web 再加 `--probe-url http://127.0.0.1:<端口>`，就用生产的探活去查一个本机 Caddy。这个 Caddy 照 deploy 仓库 role 里的 vhost 渲染，根目录指向本地目标，做法同 `deploy/test/hosted.test.ts` 的 `caddy()`。带页面沙箱的包还要 `--sandbox-probe-url http://127.0.0.1:<另一个端口>`（同一个 Caddy 里的沙箱站点），不给就拒绝探活，不会去查线上的沙箱站点。
  - `--fixture <目录>` 构建带 `testOnly` 标记的假包，任何生产上传之前就会被拒绝。

### 发布事务

两条命令都通过 SSH 上传到 `/tmp` 下的随机文件（严格校验主机密钥，不转发 agent），再把 `remote.py` 经 stdin 交给远端的 Python 3 执行。托管 Web 的事务以 `vibench-web` 用户运行（`runuser`），中转的以 root 运行。

1. 拿 flock，同一时间只有一个发布。
2. 解到 releases 下的随机 staging。拒绝链接、特殊文件、重复路径和越界路径。`build.json` 的 `files` 必须覆盖除它自己以外的每个文件，哈希都要对得上。
   - 托管 Web 还要求：清单里有 `csp`，没有 sourcemap 和隐藏文件，assets 都带哈希。页面沙箱要么全没有（之前的版本），要么齐全：`sandbox/` 下恰好是 `frame.html`、`frame.js`，`sandboxOrigin` 与档案的沙箱源一致，`sandboxCsp` 能当响应头。
   - 中转要求 `schemaVersion` 为 2，清单和包内都有 `drizzle/0001-initial.sql` 与 `drizzle/0002-members.sql`。
3. 中转：以 `vibench-relay` 用户运行包里的 Linux Node smoke；现库存在时做一致快照，存进 root 自己的 `/opt/backups/vibench-relay/pre-release/<时间>-<要切换到的版本号>.sqlite`（目录 0700，文件 0600）。
   - 读库以中转用户的身份进行，只接受它自己的普通文件，`user_version` 只允许 1、2。root 只把读出的字节写进自己的目录，不跟随链接。`/var/lib/vibench-relay` 归中转用户，里面的任何路径都可能是它放的链接，root 去读就可能被引到别处。做法见 `remote.py` 的 `snapshot_relay`。
4. staging 改名为不可覆盖的 release。托管 Web 把哈希 assets 复制到共享的 `/srv/vibench-web/assets/`，同名不同内容就拒绝。再把这个构建里不在 assets 的网页文件放进 `/srv/vibench-web/pages/<build>/`。
5. 原子替换 `current`（相对 symlink）。托管 Web 接着把 `pages/<接口版本>-<隧道版本>.json` 指向这个构建：手机按它的 Mac 是哪一对版本从这里取网页（`kb/docs/web/hosted.md`「网页跟着 Mac 的版本走」）。`rollback` 也写，那一对随之指回切到的构建。
   - 站点上还没有 `pages/` 时（第一次用这个版本的 `remote.py`），从还在的发布里补出最近 90 天用过的每一对。校验不过的发布跳过，写在输出的 `skipped` 里。
6. 探活。失败就切回原来的 `current`，那一对的 JSON 也改回原样；首次部署失败则恢复成「无 current」，release 目录保留，修好后用 `rollback` 切过去。
   - 中转只 restart `vibench-relay`，再查回环和公网的 `/healthz`。从 v1 升 v2 时例外，探活失败先停服务并重新读库，只有事务已回滚、库仍为 v1 才切回旧程序。已是 v2 就保留并重启 v2，命令仍报失败。无法确认库版本时保持停机，先排查。
   - 托管 Web：在目标机请求 `https://app.vibench.dev/`（role 用 `/etc/hosts` 将此域名指向 127.0.0.1，核对本机，TLS 仍校验原域名），逐项核对：
     - 下面这些必须是 404，不能回落到 `index.html`：`/__download`、`/__download/`、`/__download/probe`、`/api/auth/methods`、`/dispatcher/x`、`/agent/x`、`/cli/download`、`/assets/not-present.js`；带页面沙箱的版本另加 `/sandbox`、`/sandbox/`、`/sandbox/frame.html`、`/sandbox/frame.js`（壳只能由沙箱站点提供）。`/pages/0-0.json` 和一个不存在的 `/pages/<build>/index.html` 也必须是 404：手机只在 404 时才告诉用户去更新 Mac，拿到别的会当成站点出错。
     - 当前版本的每个非 `sandbox/` 的文件（assets 在内），`/`、`/probe` 和一个深链接，以及这次写下的 `pages/` 和它们用到的 assets：状态码和字节都要对。更早留下的，写下的那次已经查过，不再逐个问。
     - 每个响应的 `Content-Security-Policy` 都要等于 `build.json` 的 `csp`，并带 `nosniff`。
     - assets 和 `/pages/<build>/` 下的文件是一年 immutable，其余（包括 404 和 `/pages/*.json`）是 `no-cache`。
     - `.webmanifest`、`sw.js`、HTML、`build.json` 的 Content-Type 都要对。
   - 页面沙箱（只对带它的版本）：在目标机请求 `https://artifact.vibench.dev/`（同样经 `/etc/hosts` 指向 127.0.0.1）：
     - `frame.html`、`frame.js` 是 200，字节等于 `current/sandbox/` 里的，Content-Type 是 `text/html`、`text/javascript`。
     - `/`、`/index.html`、`/build.json`、`/sw.js`、`/probe`、`/sandbox/frame.html`、`/assets/not-present.js` 是 404：这个站点只有壳。
     - 每个响应的 `Content-Security-Policy` 都要等于 `build.json` 的 `sandboxCsp`，带 `nosniff`，`no-cache`，`Referrer-Policy` 恰好一个 `no-referrer`：缺了、换成更宽的（如 `unsafe-url`）、旁边多一个，都算不符（浏览器按最后一个认得的值走）。
     - 没有页面沙箱的旧版本不查这个站点，所以 role 还没加沙箱站点时也能回滚到旧版本。

探活不依赖公网 DNS 的当前位置；切 DNS 前也可以完成新机器的发布和逐文件校验。公网可达性另外用 `curl --resolve` 验证。

**核对 DNS 不要用本机的 `dig @…`**：代理软件开着 fake-ip 时，指定 `@1.1.1.1` 也会被截走，拿到 `198.18.x.x`。改用下面任一种：
- DoH：`curl -sS 'https://dns.google/resolve?name=<域名>&type=A'`
- 在服务器上查：`ssh vibench-hosted dig +short <域名>`

**回滚到页面沙箱之前的版本**（`c61205a0` 及更早）：
- **要先退 role**：2026-11-10 起，线上 `vibench_web_csp` 的 `frame-src` 有沙箱的源，而页面沙箱之前的版本，`csp` 里没有。只 `pnpm hosted rollback --profile app` 的话，探活会因 CSP 不符切回当前版本，什么都不变。
- **步骤**：
  1. 由 deploy 仓库里的会话退掉 `3dac19a` 对 `ansible/roles/vibench-web/` 的改动（`git revert 3dac19a`，或只退这个目录；不要 reset），再 `ansible-playbook -i inventory.yml playbook.yml --limit vibench-hosted --tags vibench-web`。Caddy 会 reload 一次，中转主机 上经 Caddy 的 WebSocket（中转上的主机和手机的隧道）断开一次，自己重连。
  2. 紧接着 `pnpm hosted rollback <版本> --profile app --host vibench-hosted --yes`。两步之间，在线的版本照常，只是打开 HTML 产物时显示「页面沙箱打不开」：响应头的 CSP 不再放行那个框。
- **之后的收尾**：
  - DNS 记录 `artifact.vibench.dev` 只在 role 退了之后删，也可以不删。
  - 退 role 不删 `current/sandbox`。它在 release 目录里，没有站点指向它，就不会被提供。
- **再发布带页面沙箱的版本**：同样先应用 role。
- **测试**：`pnpm test:publish` 照这个顺序各有一项。在退了 role 的 vhost 下，旧版本照常发布和回滚，带沙箱的版本被切回。只 rollback 会被切回，先退 role 才回得去。

**旧版本留多久**（`remote.py` 的 `prune`，每次发布成功后自动跑）：

- **发布**：当前的、上一个（`/srv/vibench-web/.previous`）、最近 5 个，以及 90 天内的全部。
- **网页**：每一对版本的最后一个构建，从站点离开那一对版本算起留 90 天，JSON 文件的修改时间就是离开的时间。Mac 落后得更久，手机提示去更新 Mac。
- **assets**：上面留下的发布和网页用到的全部。
- 清理失败不影响已经成功的发布，原因在输出的 `tidied.error`，下次发布再清，或手动跑 `prune`。
- 不要对发布根目录 `rsync --delete`。

#### 停掉有漏洞的旧网页

旧网页会留 90 天，发现其中一版有安全漏洞时，修好的新版到不了还停在那一对版本的手机。没有办法单独给旧的一对补修复：发布旧代码的构建会把整个站点切过去。只能停掉它，让用户去更新 Mac（下面以 app 站、`191-1` 为例，nightly 换成 `/srv/vibench-web-nightly`；会改线上，先经用户同意）：

1. 看有漏洞的是哪几对、各指向哪个构建：`pnpm hosted status --profile app --host vibench-hosted` 的 `pages`。
2. 逐对删掉：`ssh vibench-hosted 'runuser -u vibench-web -- rm /srv/vibench-web/pages/191-1.json'`。要让那个构建的文件也取不到，再删 `/srv/vibench-web/pages/<构建>`。
3. **再发布一个新构建**。手机只在 `sw.js` 变了时才重新选网页，删掉之后不发新构建，已经装着旧网页的手机照常用它。
4. 核对：`curl -sS -o /dev/null -w '%{http_code}\n' https://app.vibench.dev/pages/191-1.json` 是 404。

之后那些手机下次打开时改用最新的网页，并提示「这台 Mac 上的 Vibench 太久没更新」，Mac 更新后就能用。手删的那一对不会自己回来：只有再发布那一对版本的构建，或回滚到它，才会重新写下。同一对版本里更早的漏洞构建不用管，每一对只有最后一个能被取到。

### 服务器上的布局

由 deploy 仓库的 `vibench-web`、`vibench-relay` role 安装，完整的配置和改法见那边的 `kb/docs/vibench.md`。这里只列发布和排查时要知道的。中转和静态站现在同机但使用独立系统用户，中转不能写静态目录；中转主机 root 控制两者，不再有机器级隔离。新加坡已停站，保留 release、current、assets 和发布用户。回退须先经 Ansible 重新启用站点、同步香港之后发布的构建与新增 assets，再切 DNS；证书由 Caddy 重新申请。完整步骤见 deploy 仓库 `kb/docs/vibench.md`「2026-11-05 香港迁移与回退」。

**vibench-hosted 托管 Web**（legacy-web 保留迁移时的回退副本）：`vibench-web` 系统用户（nologin，没有 SSH key）拥有 `/srv/vibench-web/{releases,assets,pages,current}`，Caddy 只读。`/etc/caddy/sites/vibench-web.caddy` 的规则：

- 每个响应都带 CSP，值是 role 变量 `vibench_web_csp`，必须与 `build.json` 的 `csp` 逐字相同。构建要的 CSP 一变，先改这个变量并应用 role，再发布；否则发布探活会因为 CSP 对不上而回切。
- `/api`、`/dispatcher`、`/agent`、`/cli`、`/__download`（都包括子路径）返回 404。
- `/assets/*` 从共享目录取，只有文件存在时才带 immutable，缺失的 asset 是 404。
- `/pages/*` 也从共享目录取，不随 `current` 切换：`<build>/` 下的文件存在时带 immutable，`*.json` 是 `no-cache`，没有的是 404。规则的原文是 `deploy/hosted/pages.caddy`，app 和 nightly 两个站点都要有，放在最后那个返回 `index.html` 的 `handle` 之前。2026-12-24 起两站都有。**发过带 `pages/` 的网页以后不能退掉它**：没有它，`/pages/` 下的路径都会返回 `index.html`，之后每次发布和 `rollback` 都会在探活时切回，手机也取不到和 Mac 配套的网页。新建站点时，它要先于第一次发布应用。
- 其他路径返回当前版本的 `index.html`，包括 `/probe`。
- 页面沙箱（2026-11-10 起，deploy 仓库 `3dac19a`）：`/sandbox`（包括子路径）也是 404；同一个 vhost 文件里另有 `artifact.vibench.dev` 站点，只回答 `/frame.html`、`/frame.js`，根目录 `/srv/vibench-web/current/sandbox`（随 `current` 切换），每个响应带 role 变量 `vibench_web_sandbox_csp`（必须等于 `build.json` 的 `sandboxCsp`）、`nosniff`、`Referrer-Policy: no-referrer`、`no-cache`，不带 `X-Frame-Options`（由 CSP 的 `frame-ancestors https://app.vibench.dev` 限定谁能框它）；访问日志 `/var/log/caddy/vibench-artifact.log`。`/etc/hosts` 那一行加上 `artifact.vibench.dev`。

**vibench-hosted**：

- `vibench-relay` 系统用户。程序在 `/opt/vibench-relay`（root 所有，服务只读），数据在 `/var/lib/vibench-relay`（0700），管理 socket 在 `/run/vibench-relay/admin.sock`。
- 服务只监听 `127.0.0.1:3470`，内存上限 512 MiB、128 个 task，跑在 systemd 沙箱里：不出站，只许写上面两个目录，系统调用有白名单。被拒绝的系统调用返回 EPERM、不杀进程，所以沙箱出问题时的样子往往是某个操作失败（journal 里有失败的行）或 `NRestarts` 在涨，而不是起不来。
- 沙箱让中转起不来或行为异常时，只退 unit 文件，大约 1 分钟：
  1. 由 deploy 仓库里的会话退掉 `8af25fb` 对 `ansible/roles/vibench-relay/templates/vibench-relay.service.j2` 的改动。同一个提交里 vhost 的 `handle_errors` 和备份脚本的改动不用跟着退。
  2. `ansible-playbook -i inventory.yml playbook.yml --limit vibench-hosted --tags vibench-relay`。
  3. `ssh vibench-hosted 'systemctl restart vibench-relay'`。
- `/etc/caddy/sites/vibench-relay.caddy` 只把 `/ws`、`/healthz` 反代过去，其余 404，覆盖 `X-Real-IP`。上游出错时（中转重启、崩溃）只回状态码，Caddy 的进程日志不记这次请求：那份日志进 Vector，不能带客户端 IP 和 URI。
- 证书由 Caddy 用 LE 自动签。
- 管理：`ssh vibench-hosted 'runuser -u vibench-relay -- /opt/vibench-relay/current/bin/relay-admin <命令>'`，子命令见 `apps/relay/AGENTS.md`「管理」。

### 日志与监控

| 日志 | 在哪里看 | 保留 |
|---|---|---|
| 中转应用日志（一行一条 JSON，不含 IP；拒绝和失败每分钟最多汇总一行 `{"code":"failures","counts":{…}}`） | `ssh vibench-hosted 'journalctl --namespace=vibench-relay -u vibench-relay'` | 专用 journal namespace，7 天 / 100 MB；不改整机 journald，不进 Vector |
| `relay.vibench.dev` 访问日志（IP、状态、时长；URI 和头已删） | `ssh vibench-hosted 'tail /var/log/vibench-relay/access.log'` | 每天滚动，滚出的文件留 7 天；不在 Vector 收集的 `/var/log/caddy/*.log` 里 |
| `app.vibench.dev` 访问日志 | `ssh vibench-hosted 'tail /var/log/caddy/vibench-web.log'` | 5 MiB + 1 份，和 中转主机 上其他站点一样进集中日志 |
| 发布事务的输出 | 命令的标准输出（JSON） | — |

读 `relay-admin stats` 时：`throttles` 是配对超出每配对 4 MiB/s、中转暂停读取的次数，配对不断；`failures.rate_limited` 才是被拒绝或被关闭的次数（准入、控制帧洪泛、WS ping 洪泛）。细节见 `apps/relay/AGENTS.md`「安全与持久化」。

中转日志只留在香港本机 7 天，是用户的决定。两个域名都没有站外监控（UptimeFlare），也是用户的决定，是 deploy 仓库「新域名要加站外监控」的有意例外。

### 中转成员与准入码

上线分三步。前两步完成前，日常发布用 `--skip-relay`，也别用 v2 离线 CLI 打开正式库，打开就会迁移。

1. 先由外部 deploy 仓库维护者升级 `ansible/roles/backup/templates/backup-vibench-relay.sh.j2` 的 Python 读取器，与 `deploy/hosted/remote.py` 的 `SNAPSHOT_READER` 逐字一致。版本判断改为 `if source.execute('PRAGMA user_version').fetchone()[0] not in (1, 2):`，保留普通文件、所有者和降权检查。指定该仓库为 `VIBENCH_DEPLOY_DIR`，跑 `mise exec -- node --test --test-name-pattern='six-hourly|relay production hooks' deploy/test/hosted.test.ts`。确认六小时任务已更新，演练 v1、v2 的备份、解压及恢复，核对已用邀请、主机撤销、成员版本、停用和待回传事件。
2. 单独发布不带 `--access-sync` 的兼容中转。它保留老主机、手工邀请和原 join 协议。核对迁移、原主机重连及升级后第一份离机快照，保留这一版作停发回退。原有答卷、手工邀请和主机只按已人工确认的关系核对，先处理冲突，不能按备注推定归属。
3. 最后才启用官方同步和自动发信。外部 `vibench-relay` role 默认 `IPAddressDeny=any` 且只放行 localhost，须先提供受限的 DNS 解析和到 `vibench.dev` 的 HTTPS 出站，保留入站及管理限制。通过 envops 注入与 Worker 相同的专用 `ACCESS_SYNC_SECRET`（至少 32 随机字节生成），核对时钟、调查站迁移、发件域、投递配置和新版说明。给官方服务加 `--access-sync`，按[调查站说明](../../landing-design/publish/README.md)核对受控测试邮件和兑换后开放申请。自建默认不联网。缺密钥或长度不足会打印 `access_sync_disabled` 并继续服务。

中转每轮先逐条回传最多 20 个状态事件，收到 204 才标记完成，再领取最多 5 个请求。正常间隔 10 秒，失败间隔 30 秒，连续失败只在首次记录 `access_sync_failed`。同步只用编号、摘要、期限、版本、状态和租约，禁止把邮箱、答卷或码写进中转备注。登记回执丢失后等租约重领，仍有效才确认。过期按原期限判定，调查站清理过期码，再申请时按当前版本登记。

核实原邮箱后在调查站按邮箱查成员编号，用 `relay-admin member show <id>` 查状态、主机和版本。变更命令为 `relay-admin member suspend|replace|resume <id> --revision <刚查到的版本>`，三选一。版本冲突要重新核对，禁止自动改用最新版本。停用或换机会断开原主机的中转连接，不会关掉用户的直连。换机或恢复后等调查站收到 open，再让本人重新申请并重新配对。已用码、旧凭据都不能找回。手工码仍按原流程查邀请或主机。

成员码和手工码都支持同机重入。七天有效期只管首次使用。已用的码须未撤销、对应的主机仍有效、指纹相同。成员码还要求成员在用、当前授权仍是这枚码。成员停用、换机、主机被撤销或没有指纹记录时不能重入。主机凭据认证成功后，新的有效指纹会更新原绑定。指纹由客户端自报，同时拿到原码和硬件标识的人也能取代旧登记。不要把指纹写进备注或日志。

用 `relay-admin host list` 查 `machineBound`（是否已绑定指纹）和 `replacedBy`（取代这条登记的主机编号，未被取代时为 null）。发布后用真实加入确认代理转发了请求头，新登记应显示 `machineBound: true`。重入后沿旧行的 `replacedBy` 找新行，邀请和指纹绑定都转到新行。成员仍为 `redeemed`，版本不变，不产生新事件或待回传记录。

故障先在调查站关闭投递，再撤掉服务的 `--access-sync` 并重启中转，保留 v2 数据和待回传事件。已登记的有效码仍可用。需要换程序时只回退到保留的兼容 v2 包；官方中转设了硬上限之后，只回退到同样带上限的包，见「官方中转的硬上限」。不得直接装 v1 或用旧快照覆盖新登记、停用和撤销。

### 官方中转的硬上限（300 台）

官方中转按**未撤销的 hosts** 数量设硬上限，包括正式准入码和手工邀请加入的主机；离线、重启、本机清除登记都不释放，只有 `host revoke`、成员停用或换机才腾出一席。自建中转没有这一行，不受影响。上限、核对流程和恢复规则的代码在 `apps/relay`（`capacity.ts`、`store.ts` 的 `redeem`、`relay.ts` 的加入队列、`sync.ts`）。

同机重入在一个立即事务内撤销一台、登记一台，已用数不变。满额也能重入，不进加入队列，不向调查站核对。上限表读不出时仍暂停加入并回 `relay_checking`。启动时在原库添加 `host_machines`，保留 `user_version = 2`，现有备份和发布检查不变。可保留现库回退到带硬上限的 1.2.3 中转，旧程序忽略该表和请求头，回退期间不支持同机重入。

**上线条件**（都满足才能给官方服务加参数，缺一不开）：

1. 外部 deploy 仓库给 `vibench-relay` unit 的启动参数加 `--host-limit 300`，仅首次启动写入数据库，之后以库里的值为准，去掉参数也不会放开。数据库没有这一行就是自建模式，**没有上限**，所以官方 unit 必须带它。
2. 调查站已部署 `POST /access/admit`、`POST /access/capacity`（样例 `apps/relay/test/fixtures/admission-sync.json`，调查站侧测试读同一份）。没有这两个接口时，有关联的码一律回「暂时无法核对名额」，不消耗码。
3. 已按本节跑过隔离环境的 299 台并发、重启和备份恢复检查（见 `apps/relay/test/capacity.test.ts`）。

**数据库**：上限和改动记录在 `capacity`、`capacity_changes` 两张表，迁移在启动事务里原地完成，**`user_version` 仍是 2**，快照读取器、发布冒烟和 6 小时备份都不用改。触发器让上限只能升不能降、行不能删。回退到没有这段代码的旧中转程序会丢掉上限，**不允许**；只回退到同样带上限的包。

**查看和扩容**（私有 Unix socket，没有公网入口）：

```sh
relay-admin capacity show                          # {"enforced":true,"limit":300,"used":299,"free":1}
relay-admin capacity raise --from 300 --to 400     # 核对现值是 300，只增到 400
```

`raise` 写的是目标值：重复执行同一条命令（现值已是 400）返回 `changed:false`，不会再加；现值既不是 `--from` 也不是 `--to` 时报 `capacity_conflict`，重新 `show` 再确认。没有减额、踢人和批量撤销命令。离线时用 `relay-admin --offline --db <库> capacity …`，在线进程占锁时会被拒绝。中转每次同步（约 10 秒）把上限和已用数告诉调查站，调查站据此决定是否暂停新申请。问卷 v8 切换前后，按 `landing-design/publish/README.md`「切换与回退」核对 D1 历史排位、保留和在途通知，有未兑现承诺先暂停切换。先发兼容中转，再发客户端，最后以同版 action=all 切整站。

**首次兑换的流程**：中转先在本地处理已用码，筛掉无效、已撤销、已过期的码（不联网），有关联的码再一次一个、最多等 8 秒向调查站核对资格和空位（仅 admit 放行，full 或旧 queued 均拒绝），没有关联的手工码不问调查站，满了回「请联系维护者」。核对期间不开数据库事务，真正建主机时在 `redeem` 的立即事务里再查一次上限，所以无论哪个入口都绕不过。核对失败、超时、答复不合格一律回「暂时无法核对名额」，码不消耗；已有主机重连不经调查站。

**恢复**：上限在备份里，随快照恢复。恢复旧快照后先 `capacity show`：如果快照比最近一次确认旧，现值会偏低，**偏低只是暂停新增**，核对后用 `raise` 重新确认到目标值。库里没有这一行时（例如恢复的是加入本功能前的快照）要带 `--host-limit` 重新启动，否则按自建处理、不设上限，所以官方 unit 的参数不能去掉。存量主机多于上限时只暂停新增，不删除也不驱逐。

### 中转的备份与身份恢复

每 6 小时由 deploy 仓库的 backup role 做一致快照，gzip 后上传到现有的私有 OSS（对象前缀由备份任务配置，下文用 `$RELAY_BACKUP_PREFIX` 表示），默认保留 30 天。读库的程序和发布前快照是同一段：以中转用户的身份读库，root 只写自己的 `/opt/backups/vibench-relay/`。发布前的本地快照不算离机备份。`/var/lib/vibench-relay/backups/` 里还有几份更早的发布前快照，那个目录中转用户能改，恢复时不要信它们。

2026-12-14 在 vibench-hosted 的隔离端口演练过从 OSS 取回、核对、起服务和 `host list`；放回线上、重启的那一半没有（KI-96）。取回的做法：root 下 加载备份任务的私有环境配置（凭据不打印），用备份脚本的方式拼出 rclone 的 `oss` 远端，`rclone lsf oss:$OSS_BUCKET/$RELAY_BACKUP_PREFIX | sort | tail -1` 取最新文件（文件名是 UTC 时间，排序即时间序），`rclone copyto` 下载，`gzip -t`、`gunzip` 后以只读方式核对 `integrity_check` 和 `user_version`。演练用 `systemd-run` 的临时 unit、`nobody` 账号和 `relay-admin --offline` / `--socket`，端口选空闲高位端口；数据目录放在 `/tmp` 下时不要加 `PrivateTmp`（服务会以 226/NAMESPACE 起不来，线上的目录在 `/var/lib/vibench-relay`，不受影响）。`invite list` 只列未用、未撤销、未过期的邀请，恢复后是 0 条是对的，已用邀请看 `host list` 的 `inviteId`。放回线上前建议同时清掉 `/var/lib/vibench-relay/` 里旧的 `relay.sqlite-wal`、`relay.sqlite-shm`（推测：旧 WAL 会挨着恢复的库，没在线上做过）。

恢复前在隔离路径核对完整性、`user_version`、邀请是否已用、主机是否已撤销。恢复旧快照可能让之后撤销的主机重新有效，核对不清时保持服务关闭，撤销受影响的主机，再重新发邀请码。

快照读取器接受数据库 `user_version` 为 1 或 2，发布和回滚只接受 v2 包。灾难恢复先停服务，保存失败的库和 WAL/SHM。对账时同时核对调查站版本和中转成员、邀请、主机、撤销与未回传事件。核清后恢复一致快照，重设中转用户所有权和 0600，先用停发版本验证。核不清的资格保持停用，避免丢失撤销记录后旧凭据复活。

Mac 上的主机身份（`registration.json`、`noise-key.json` 和标记）不在任何 VPS 备份里，规则见「主机加入中转」的「主机的身份文件」。

## 相关文件

- `deploy/test/dispatcher-isolation.bun.ts`：用编译出的 Dispatcher 验证事件隔离；先在 Dispatcher 包里 build，再从仓库根运行 `mise exec -- bun deploy/test/dispatcher-isolation.bun.ts`。
- `deploy/release/`（`pnpm release`）：安装版的发布包（`cli.ts`；`build.ts` 依次走 `compile.ts`、`package.ts`、`verify.ts` 三段，`unsigned.ts` 是前两段之间的清单；`steps.ts`、`manifest.ts`、`sign.ts`、`entitlements.plist`）、稳定版的准备（`prepare.ts`）、公开（`public.ts`、`live.ts`）、锁（`lock.ts`）、步骤（`stable-steps.ts`、`candidate.ts`、`published.ts`）、切 app 站（`switch.ts`、`app-site.ts`）、发官网（`website.ts`）、急修和撤回（`stable.ts`、`hotfix.ts`）、批准方案和笔记（`review-plans.ts`）、`install.sh`；测试 `deploy/test/release.test.ts`（引入同目录其余各份）、`deploy/test/install.test.ts`（假步骤在 `release-fixture.ts`，假 codesign 是 `fake-codesign`），都在 `pnpm test:deploy` 里。见「安装版」。
- `deploy_all.sh`：一次发布全部（见「一次发布全部」）；判断中转要不要发的分析是 `deploy/hosted/relay-changes.ts`，`pnpm release prepare` 也用它；测试 `deploy/test/deploy-all.test.ts`（只升级本机）和 `deploy-all-public.test.ts`（公开），假的 `pnpm` 和 `vibench` 是 `deploy/test/fake-deploy-tool`，分析是真的，在 `pnpm test:deploy` 里。
- `apps/cli/AGENTS.md`：Agent 命令行的编译、版本号和自我升级。
- `deploy/hosted/cli.ts`（`pnpm hosted`、`pnpm relay:release`）、`deploy/hosted/remote.py`（远端的发布事务）：托管 Web 与中转的构建和发布；`deploy/test/hosted.test.ts`（`pnpm test:publish`）是发布事务、真实 Caddy 和失败注入的测试，role 读本机 deploy 仓库（`VIBENCH_DEPLOY_DIR`，见「托管 Web 与中转的发布」）。
- `deploy/hosted/proposal/`（已删除）：以前 VPS 变更的审批说明和给 deploy 仓库的补丁，都已执行。2026-11-10 改成 deploy 仓库里的会话直接改之后删掉，内容在 git 历史里：`git log -- deploy/hosted/proposal/`。
- deploy 仓库的 `kb/docs/vibench.md`：香港主站与新加坡回退副本的完整配置、role 的改法和坑。
- 2026-10-27 之前的发布流程（staging、发布状态机、迁移）：[隔离计划](../plans/2026-10-11-live-branch-isolation.md)、实现总结（私有归档 2026-10-12-live-branch-isolation.md），只作历史参考。
