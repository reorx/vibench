---
title: 卸载与数据位置
summary: Vibench 在你的 Mac 哪些位置存数据、怎么保留数据卸载或彻底清理、哪些外部数据需要自行处理
order: 14
group: 查阅
---

<!-- 意图：完整公开 Vibench 在用户 Mac 上占用的默认、可选、历史和外部存储位置，并给出保留数据卸载与彻底卸载的操作、风险、核对与失败处理。语气平实、清单式可核对，不出现内部称呼，不放私有机器和真实凭据。 -->
<!-- 事实依据：A56-1（tmp/2026-12-21-uninstall-plan/2026-12-21-uninstall.md）及仓库源码核查：deploy/release/install.sh、packages/home/src/index.ts、apps/cli/src/admin/{cli,home,setup,config,launcher,launchd,services,use-app,portless,direct}.ts、apps/cli/src/login.ts、apps/server/src/http/dispatcher-install.ts、apps/dispatcher/src/{config,commands/access}.ts、apps/server/src/{domain/storage,relay/identity}.ts、packages/coordinator/src/preference/runtime.ts、apps/web/src/hosted/main.tsx。 -->

这页公开 Vibench 在你的 Mac 上产生数据的全部位置，并说明如何保留数据卸载、彻底卸载，以及卸载后怎么核对残留。

下文命令按默认安装目录 `~/.vibench` 写。装在其他目录时，请先把命令中的 `~/.vibench` 换成要卸载的安装目录，确认无误后再运行。

## 动手前先看三件事

<!-- 意图：警告顺序放在所有命令之前，防止旧版误跑参数、先跑普通卸载导致无法彻底清理，或未保存工作直接删库。 -->
<!-- 事实：--full 与 --full --dry-run 自 1.1.2 稳定版提供；旧版无 --full（A56-1 PRD「在终端里怎么用」）。 -->
<!-- 事实：普通卸载会删掉 bin/vibench 本身，三种卸载互斥（A56-1 PRD）。 -->
<!-- 事实：删除主机身份不会释放官方中转名额，同机可用原准入码重入；联系支持邮箱 vibench-support@intake.llc（D33、A56-1 PRD）。 -->
1. **旧版先查帮助或先升级**：彻底卸载（`~/.vibench/bin/vibench uninstall --full`）和只读预览（`~/.vibench/bin/vibench uninstall --full --dry-run`）从 Vibench 1.1.2 开始提供。如果你现在装的是 1.1.1 或更早版本，先在终端运行 `~/.vibench/bin/vibench uninstall --help` 核对是否支持 `--full`；不支持时先运行 `{upgrade}` 升级，再执行彻底卸载。
2. **三种卸载方式是互斥选择**：普通卸载（`~/.vibench/bin/vibench uninstall`）会移除 `vibench` 命令本身。打算彻底清理时，请直接运行彻底卸载，不要先运行普通卸载再试彻底卸载。
3. **先保存工作，再处理外部连接**：彻底卸载会删除本机数据库、本地备份、主机身份和安装目录里的工作副本（包括未提交的 worktree 改动），确认后不可撤销。动手前请先提交或移出你想保留的文件；如果配对过手机、接入过其他设备、开启过 Tailscale 直连或登录过命令行客户端，建议先解除配对、撤销跨设备授权、退出客户端登录，并按需关闭直连。

**关于官方中转名额与多设备**：

- 删除这台 Mac 的主机身份后，手机和其他设备都必须重新配对。**本地卸载不会释放官方中转名额。** 这台 Mac 可以用原准入码重新加入。如果仍在用旧版，请先升级并连上中转一次再卸载。换机或中转未认出原机时，请用申请邮箱联系 `vibench-support@intake.llc`，由维护者撤销旧主机资格后再发新码（请勿在邮件中附上准入码）。
- 如果只卸载一台独立子设备，彻底卸载只清理这台子设备本机的安装；主机上的设备记录、授权和副本仍需在主机侧另行处理。Linux 机器和 Intel 芯片的 Mac（试用）上不能运行 `vibench uninstall`；卸载时请手动停掉后台服务，再删除服务文件和安装目录。停止命令和文件位置见[把另一台设备接入 Vibench]({repo}/blob/master/kb/docs/multi-device.md)。

## 三种卸载怎么选

<!-- 事实：apps/cli/src/admin/cli.ts ADMIN_USAGE；A56-1 PRD 表格 -->
| 目的 | 命令 | 结果 |
|---|---|---|
| 以后还会重装 | `~/.vibench/bin/vibench uninstall` | 移除程序、后台服务和运行状态；`config.toml` 先备份，数据库、`dispatcher.toml`、主机身份、日志、备份和 worktree 保留（旧的 `--yes` 仍可用） |
| 先看清单不动手 | `~/.vibench/bin/vibench uninstall --full --dry-run` | 只读展示本次识别到的安装、将删除项、可选项、需自行处理项和无法确认项；不停服务、不写入 |
| 彻底卸载 | `~/.vibench/bin/vibench uninstall --full` | 先预览清单，再逐项选择共享设置，最后在终端输入 `uninstall` 确认；完成后逐项报告结果与剩余位置 |
| 沿用原来的清数据脚本 | `~/.vibench/bin/vibench uninstall --purge-data --yes` | 按原有范围移除后台服务并删除安装根目录；不会扩展到终端配置和系统授权 |

### 三种模式的逐类差别

<!-- 事实：A56-1「现状与官网公开清单」及「执行顺序和失败处理」 -->
| 范围 | 普通卸载（`uninstall`） | 旧清数据（`--purge-data --yes`） | 彻底卸载（`--full`） |
|---|---|---|---|
| 程序、后台服务与运行状态 | 移除 | 移除 | 核实归属后移除 |
| 配置文件（`config.toml`、`dispatcher.toml`） | `config.toml` 先备份到 `backups/uninstall-<时间>/config.toml` 再移除原文件；`dispatcher.toml` 保留 | 删除 | 删除 |
| 数据库、日志、备份、主机身份与工作目录 | 保留 | 删除 | 确认后删除 |
| 终端 `PATH`、受限 SSH 授权行、系统授权、全局偏好、命令行凭据 | 不动 | 不动 | 普通终端文件两行与精确匹配的受限 SSH 行确认后移除；软链接目标、系统授权、全局偏好和命令行凭据逐项询问，默认保留 |
| 安装目录内未知顶层文件或目录 | 保留 | 遇到未知顶层项先拒绝并提示移出 | 单列并保留，不盲目删除 |

## 彻底卸载

<!-- 意图：官网主路径只放预览与交互式彻底卸载代码块，方便复制。 -->
<!-- 事实：会话内不允许运行 uninstall（含预览），只允许 --help（apps/cli/src/admin/commands.ts allowedInSession）。 -->
<!-- 事实：--full 拒绝非 TTY 管道输入和 --full --yes；所有问题在第一次变更前问完；最后输入 uninstall 确认（A56-1 PRD 与 Tech Design）。 -->
卸载命令必须在 Agent 会话之外的 Mac 终端里运行（在 Vibench 的 Agent 会话里运行会被拒绝，包括预览）。

### 第 1 步：只读预览

```sh
~/.vibench/bin/vibench uninstall --full --dry-run
```

预览只做无副作用的只读检查：不会停掉后台服务、不会写入锁文件、也不会改动任何文件（即使在非交互终端里也可以运行）。它会按类别列出本次安装的实际目录、身份（主机或独立子设备），并用**将删除**、**将执行**、**可选，默认保留**、**不存在**、**请核对**、**需手动核对**逐项标明处理方式，以及本操作无法自动清理的外部项目。

### 第 2 步：交互式确认并执行

核对预览结果、保存好需要保留的文件后，在真实终端运行：

```sh
~/.vibench/bin/vibench uninstall --full
如果设置中途断开，在当前终端运行 `~/.vibench/bin/vibench setup` 就能继续。已经做完的步骤会自动跳过，之前跳过的中转一步仍会再问。如果你指定了其他安装目录，请把命令里的 `~/.vibench` 换成那个目录。

命令会在第一次改动系统之前把所有问题问完：

1. **展示本次影响**：列明安装目录、主机或子设备身份、会被中止的会话、本地备份，以及有内容的工作目录路径（并明确标出未检查其中改动是否已提交）。
2. **逐项询问可选项（`[y/N]`，默认全部保留）**：
   - 如果 `~/.zprofile` 或 `~/.bash_profile` 是指向 dotfiles 等仓库的软链接，会展示软链接原路径和真实目标，提醒会修改真实文件（可能在 dotfiles 仓库中）；只有你单独同意才会移除安装脚本写入的两行，拒绝则原样保留（普通文件里完整匹配的两行和精确匹配本安装的受限 SSH 授权行会归入「将执行」，在最终确认后移除）。
   - 逐项询问是否删除全局偏好 `~/.agents/coordinator.yaml`（包括自定义模型和规则）、清除所有主机的本地登录和待批准申请（`~/.config/vibench/credentials.json` 与 `.lock`），以及重置可确认身份的 `Vibench.app` 系统授权。
3. **输入 `uninstall` 最终确认**：直接回车、取消或输错都会提示「没有确认，什么都没有改」并原样退出。`--full` 只接受真实终端的交互确认，拒绝管道输入，也不接受 `--yes`，避免自动化脚本误改共享文件。

结束后，终端会逐项区分**已完成**、**已删除**、**已保留**、**不存在**与失败，提醒当前终端可能仍使用旧 `PATH`、需打开新终端核对，并打印本页网址 `https://vibench.dev/docs/uninstall`。

## 只移除程序、保留数据

如果你只是暂时停用、打算以后重装，运行普通卸载：

```sh
~/.vibench/bin/vibench uninstall
```

它会请你确认，然后停掉后台服务、结束进行中的会话，移除程序、后台服务、运行状态和 `config.toml`。原有 `config.toml`（含密钥）会先备份到 `backups/uninstall-<时间>/config.toml`——重装后先把它放回 `<安装目录>/config.toml`，再运行 `~/.vibench/bin/vibench setup`。`dispatcher.toml`、数据库、日志、备份、worktree 和这台 Mac 的主机身份都会保留，并按实际残留列出。终端 `PATH` 和系统授权不会被改动。

如果你已有自动化脚本依赖旧的清数据方式，`~/.vibench/bin/vibench uninstall --purge-data --yes` 会继续按原范围移除服务和安装根目录，不会擅自扩展到终端配置和系统授权；为防止误删无关文件，遇到安装根目录内未知顶层条目时会先拒绝并提示移出。

## Vibench 在你的 Mac 上存了哪些数据

<!-- 事实：默认安装目录 ~/.vibench，可由 VIBENCH_HOME 指定；编译安装版按二进制所在位置判断（packages/home/src/index.ts；apps/cli/src/admin/home.ts；A56-1）。 -->
Vibench 的绝大多数文件集中在安装根目录内——默认是 `~/.vibench`（可通过 `VIBENCH_HOME` 指定其他路径）。在终端运行 `~/.vibench/bin/vibench dir` 可以查看实际位置；已编译的安装版依据当前二进制所在目录确定目标，不会因为临时改环境变量而切换目标。

下面用 `<安装目录>` 指代这个目录，按**默认安装目录内**、**系统服务与终端授权**、**可选功能与历史版本**、**外部与各设备存储**四部分公开全部位置。

### 默认安装目录内（默认 `~/.vibench`）

<!-- 事实：deploy/release/install.sh、packages/home/src/index.ts、apps/server/src/domain/storage.ts、apps/server/src/relay/identity.ts、apps/dispatcher/src/config.ts、apps/dispatcher/src/agents/{priority,kill-guard}.ts、apps/cli/src/admin/devices.ts -->
| 位置 | 产生条件与内容 | 彻底卸载处理 |
|---|---|---|
| `bin/`、`versions/`、`current`、`previous`、`Vibench.app` | 两个命令二进制与 `.version` 版本文件、已安装各版、版本切换软链接，以及后台应用身份（只安装未完成设置时可能没有 `Vibench.app`）。用自己构建的安装包升级时，还可能有 `device-binaries/`，里面存放其他平台设备的程序 | 删除；目录内软链接只删链接本身 |
| `config.toml`、`dispatcher.toml`、`run/`、`logs/` | 主机与设备设置、密钥、设备配对令牌、升级与启动状态、锁文件、服务与 launchd 日志、升级日志 | 删除（普通卸载会先把 `config.toml` 复制到 `backups/uninstall-<时间>/config.toml`，并保留 `dispatcher.toml`） |
| `data/vibench.sqlite`、`dispatcher/<设备>@<地址>/sessions.sqlite` | 业务库（项目、账号、Issue、Coordinator、会话副本、附件与产物）与设备库（会话和事件），含 SQLite `-wal`/`-shm` 辅助文件和迁移副本 | 删除本机副本；其他机器上的库不受影响 |
| `dispatcher/<设备>@<地址>/` 下的 `shells/`、`guards/` | 会话用的小脚本。`shells/` 在用 Claude Code 运行会话时生成，让会话里的命令以较低的优先级运行，不拖慢你自己的操作；`guards/` 会在会话里的 `pkill`、`killall` 匹配到非本会话启动的进程时拦下命令，避免误停其他程序和会话 | 删除 |
| `relay/`、`backups/` | 中转注册信息、主机密钥、直连记录、控制 socket，以及升级快照、身份或配置备份 | 全部删除；外接盘、离机备份和中转侧记录保留 |
| `worktrees/`、`issues/`、`coordinators/`、`attachments/` | 项目工作副本、下载的 plan、隔离工作目录和投递的文件 | 确认后删除；原项目、分支、目录外 worktree 和仓库中的登记保留，建议事前在项目里核对处理，不自动全仓库 prune |
| `ssh/`、`ssh-gate/`、`agy/`、`agy-agents/`、`dispatcher/<设备>@<地址>/pi/` | 多设备专用 SSH 密钥、连接配置、授权策略与钩子，Antigravity 附加配置和会话目录，以及 Vibench 给 Pi 带的扩展 | 删除目录内文件；不动外部 Agent 自己的配置 |

目录内如果有 Vibench 不认识的顶层文件或目录，彻底卸载不会删掉它们，而是在结果中单列并保留；也不会沿着目录里的外部软链接递归删到目录外。

### 系统服务、终端配置与系统授权

<!-- 事实：apps/cli/src/admin/{launchd,services,use-app}.ts、deploy/release/install.sh、apps/server/src/http/dispatcher-install.ts -->
| 位置或项目 | 产生条件与内容 | 彻底卸载处理 |
|---|---|---|
| `~/Library/LaunchAgents/com.vibench.server.plist`、`com.vibench.dispatcher.plist`（及临时 `com.vibench.permission-probe.plist`） | 图形登录自启配置。主机通常有两个，独立子设备只有后者；切换应用身份时会临时创建探测任务。更新时另有一个后台任务 `com.vibench.updater`，配置在安装目录的 `run/` 里，不会登录自启 | 只停止并删除核实归属当前安装的任务与文件；探测正在运行时会阻塞，异常遗留需核对归属；系统可能保留禁用状态或历史显示 |
| `~/.zprofile`、已存在的 `~/.bash_profile` | 主机安装脚本追加两行：`# Vibench` 与 `export PATH="$HOME/.vibench/bin:$PATH"`（自定义目录时写绝对路径）。独立子设备安装脚本不写此项 | 普通文件只删完整匹配的相邻两行，保留文件和其余内容；不猜测单行、重复块或手工改写过的内容。软链接见上文，单独同意后才改目标且保留软链接本身 |
| 系统设置中的 Vibench 授权（当前标识 `dev.vibench.host`） | 完全磁盘访问、辅助功能、屏幕录制、控制其他 App 等权限 | 仅限确认的主机 App；单独同意后在删 App 前运行 `tccutil reset All dev.vibench.host`（会影响同标识副本）。旧版按路径记下的授权、终端或其他系统记录需到「系统设置」→「隐私与安全性」核对 |

### 可选功能与历史版本产生的位置

<!-- 事实：packages/coordinator/src/preference/runtime.ts、apps/cli/src/login.ts、apps/dispatcher/src/{config,commands/access}.ts、apps/cli/src/admin/{portless,direct}.ts -->
| 位置或项目 | 产生条件与内容 | 彻底卸载处理 |
|---|---|---|
| `~/.agents/coordinator.yaml` 与项目内 `.agents/coordinator.yaml` | 设置向导可创建全局文件，也可能早已存在或被手工编辑；项目可自行覆盖 | 仅对全局普通文件提供单独选择（默认保留；删除也会失去自定义模型和规则）；项目内文件与软链接默认留给用户 |
| `~/.config/vibench/credentials.json` 与相邻 `.lock`（可由 `VIBENCH_CONFIG_DIR` 改位置） | 命令行客户端登录产生的多主机令牌、待批准申请和互斥锁 | 单独选择清理（默认保留）。清理会删掉该文件内**所有主机**的本地登录，且不等于远端撤销；需要保留其他主机登录时，先逐台运行客户端退出命令（`logout`）。不删该目录下其他文件 |
| `~/.config/vibench/dispatcher.toml` | 旧版独立设备可能留存的旧位置配置 | 不自动删除，单列提醒自行核对 |
| `~/.ssh/authorized_keys` | 向其他设备授权访问项目时写入的带受限命令公钥行 | 优先在卸载前双方在线时撤销；彻底卸载只清理精确指向本安装目录的完整受限行，旧格式或有歧义的行单列手动核对；其他设备上的授权需在对应设备上撤销 |
| Portless 别名（`~/.portless`）与 Tailscale Serve 转发 | 可选的本地 HTTPS 入口与直连；转发残留可能让之后复用同一端口的服务对外可达 | 预览先提醒核对；直连已开启时先核对转发目标再运行 `~/.vibench/bin/vibench direct off`；Portless 用 `portless list` 对照名称与目标后手动移除专用别名。不停共享代理、不重置整套转发 |
| 外置 `state_dir`、`worktree_root`、`attachment_root`，以及项目、导出目录与手工下载包 | 可选自定义配置把目录放到 `<安装目录>` 之外，可能包含敏感数据或工作成果 | 从可用配置列出路径与核对办法，无法判定时明确提示；**绝不跟随配置递归删除安装目录之外的目录** |

### 外部与各设备上的存储（不会自动清理）

<!-- 事实：apps/web/src/hosted/main.tsx、A56-1 现状清单最后两行 -->
| 位置或项目 | 包含什么 | 如何处理 |
|---|---|---|
| 本机网页入口、`app.vibench.dev` 及其他使用过的站点、各设备的网页应用 | Cookie、本地和会话存储、IndexedDB 配对信息、离线缓存、通知订阅与通行密钥 | 先断开配对，再按站点、浏览器和设备分别清理。Chrome 网页应用需在 Chrome 里单独卸载；iPhone 上 Safari 与主屏幕 App 分开；通行密钥另在密码管理器核对，注意同一站点下是否还有其他主机的配对 |
| `~/.claude/`、`~/.codex/`、`~/.gemini/antigravity-cli/`、钥匙串、项目仓库、外部备份与系统日志 | 各家 Agent 自己的登录、配置与会话记录；原项目与分支；外部备份和系统历史 | Vibench 不会清理这些位置。未从安装代码发现 Vibench 自建通用钥匙串密码或系统级常驻守护程序；安装临时目录等在正常退出时会自行清理，不扫描系统临时目录；也不承诺清除系统历史、其他设备、外部备份或做磁盘安全擦除 |

## 卸载后如何核对

彻底卸载完成后，先**新开一个终端窗口**（原终端会话里可能仍留有旧的 `PATH`），再逐项确认：

1. **检查命令是否已移除**：

```sh
command -v vibench
```

正常应没有任何输出。如果仍输出了路径，核对它是否来自另一台目录里的其他安装。

2. **检查两个后台服务是否已移除**：

```sh
launchctl print gui/$(id -u)/com.vibench.server
launchctl print gui/$(id -u)/com.vibench.dispatcher
```

正常应提示找不到原服务。同时确认 `~/Library/LaunchAgents/` 下的对应 `.plist` 文件和原安装目录已清理（如果你保留了配置或目录里有未知条目，按结束清单逐项确认）。

3. **检查系统授权与保留项**：打开「系统设置」→「隐私与安全性」核对旧记录；如果 `~/.zprofile` 或 `~/.bash_profile` 是软链接，确认软链接本身仍在且仓库改动与你的选择一致；再按需清理浏览器站点数据、Chrome 网页应用和手机配对。

## 如果中途失败或被拒绝

- **执行前被拒绝**：如果识别不到完整的正式安装、目录归属不安全、后台服务归属冲突、存在正在运行的权限探测任务，或上一次升级/回滚曾被打断（先运行 `~/.vibench/bin/vibench upgrade --recover` 收拾），命令会在停止服务或删除任何文件前直接退出，原有服务和文件保持不变。
- **停止服务或根外清理失败**：停服超时或失败会立刻停下，保留程序与数据库，并写明已停的部分和恢复办法；你同意的根外操作（重置授权、修改终端配置、清理凭据等）若失败，会先保留可重试的 CLI，并写明哪些改动已经生效。
- **如何继续处理**：只要程序还未删且仍可识别，按提示排除原因后重新运行 `~/.vibench/bin/vibench uninstall --full`（已不存在的项会自动跳过）。如果程序已经删除，不要再尝试调用 `vibench`，直接对照结束输出里列出的余项和手动核对路径逐项处理。

想了解 Vibench 运行期间的数据去向与联网行为，见[隐私与数据](privacy.md)；以后需要重装时，见[安装](install.md)。
