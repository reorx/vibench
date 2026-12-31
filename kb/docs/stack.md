---
created: 2026-10-03
updated: 2026-12-28
tags:
  - e2e
  - verification
---

# 验证环境（`pnpm stack`）

`pnpm stack` 起真实的 Server（Bun）、编译出的 Dispatcher 和 Web（Vite），在浏览器里对着真实的 Agent 走查。这里只是命令参考：走查各步见 `kb/docs/verification-steps.md`，前提同 `pnpm e2e`（`apps/e2e/AGENTS.md`「前提」）。

在 `apps/e2e` 里运行，`pnpm stack help` 列出全部子命令和选项。

在可信网络上走查局域网入口时，用 `VIBENCH_WEB_BIND=192.168.1.20 pnpm stack up`，把 IP 换成这台 Mac 的地址。额外构建一次本机网页并交给 Server 提供，使用随机网页端口，开启安全 cookie 配置。用输出的「局域网入口」（JSON 字段 `lanUrl`）验证明文 HTTP。原来的 Web 地址仍走 Vite，`tunnel pause` 只影响后者。修改网页后需要重新启动 stack 才会更新局域网入口的页面。

## 子命令

| 子命令 | 做什么 |
|---|---|
| `up [--logs <目录>] [--user <名字>] [--model <模型>] [--codex] [--agy] [--pi] [--pi-agent-dir <目录>] [--hosted] [--herdr-session <名字>] [--linux <x64\|arm64>] [--intel-mac] [--background-timeout <分钟>] [--idle-timeout <分钟>] [--coordinator-limits <JSON>]` | 编译 Dispatcher 和命令行，起三个进程，前台运行，约 10 秒就绪后打印地址、用户名（默认 `e2e`）、密码。日志在 `<--logs 给的目录，默认 apps/e2e/tmp>/<时间>/`。`--model` 只是 Claude 进程的回退值，会话的模型以页面或 API 的选择为准。`--background-timeout` 是 Server 的 `VIBENCH_BACKGROUND_TIMEOUT_MINUTES`（主回合结束后等后台任务的时限，正整数，默认 20），走查超时用 `1`。`--idle-timeout` 是 `VIBENCH_IDLE_TIMEOUT_MINUTES`（会话等你多久后释放进程，非负整数，0 不释放，默认 60），走查空闲释放用 `1`。`--coordinator-limits` 覆盖本次 Server 的 Coordinator 阈值，见下文。`--linux` 见「接入一台 Linux 设备」，`--intel-mac` 见「接入一台 Intel Mac 设备」，两个可以一起用。 |
| `status [--json]` | 地址、账号、claude 版本、命令行路径（`--json` 的 `cli`）、Vibench 根目录（`vibenchHome`）、各进程、日志和临时目录。还在启动时等到就绪；没有环境时退出码 1。 |
| `down` | 停掉全部进程，归档日志、数据库和 Agent 的会话记录，检查没有残留进程，删掉临时目录（连同临时仓库）。 |
| `new-repo <名字>` / `new-dir <名字>` | 在临时目录建一个 git 仓库（`main`，一个提交）/ 一个普通目录，打印路径。Agent 只在这样的目录里运行。仓库的 `.git/info/exclude` 忽略顶层的 `tmp/`（worktree 共用）：本机全局的忽略规则进不了 Dispatcher 的独立 HOME，Agent 放在 `tmp/` 的草稿文件会让合并一直不干净。 |
| `agents` | 刷新两种 Agent 的安装、认证和模型目录。 |
| `start-agent <issue-id> <claude\|codex\|agy> <model> <effort>` | 经正式 HTTP 给从未启动的草稿设配置再启动；已有会话的拒绝。 |
| `agent kill <会话 ID>` | 模拟一条 Agent 会话的进程崩溃，向本次 stack 登记的进程组发 SIGKILL。用实际会话 ID（Coordinator 的 Worker 可从 `worker` 或 `show` 的 `currentSession.id` 取）。要求组长的 pid、组号和启动时间与登记相符，并且父进程是本次的 Dispatcher。找不到唯一登记或核对不通过时退出码 1。 |
| `dispatcher stop` / `kill` | SIGTERM（等它结束 Agent 再退出）/ SIGKILL。打印用时、退出码和 Server 是否已看到设备离线。 |
| `dispatcher start` / `restart` `[--logged-out]` | 启动并等设备在线。`--logged-out` 让 claude 用空的配置目录，相当于没登录。 |
| `tunnel pause [秒]` / `resume` | Web 到 Server 的中继不通但不断，模拟手机的连接悄悄掉线。Server 和 Dispatcher 照常。 |
| `server pause [秒]` / `resume` | SIGSTOP / SIGCONT 整个 Server。Dispatcher 每 20 秒 ping、60 秒收不到数据就重连。 |
| `server kill` / `start` | SIGKILL Server：Dispatcher 和 Agent 照常，原生事件留在 Dispatcher 的设备库，重连后补推副本和通知。`start` 用同一端口、数据库和账号再起，等 Dispatcher 重连（退避最长约 30 秒）；输出接着写 `server-2.log`。 `start --installed <版本>` 当作装着这个版本的安装版启动（`VIBENCH_VERSION`），会做只有安装版做的事，例如把旧写法的 `coordinator.yaml` 换成冒号；先核对库里每台设备报的 HOME 都是这次运行的 `agent-home`，不是就拒绝。之后不带它再 `start`，又是平常的 Server。 |
| `check-transcripts --agent <claude\|codex> [--issue <标题>] [--expect <文件>]` | 见「check-transcripts」。 |
| `passkey-link`、`relay …` | 只在 `up --hosted` 下有，见「托管模式」。 |

带秒数的 `pause` 到时自动恢复。

## 环境的样子

- 一个 checkout 同时只有一个环境。状态文件默认 `apps/e2e/tmp/stack.json`，`VIBENCH_STACK_STATE` 可换路径（走查时放在归档目录里，所有命令用同一个）。其余子命令读它，经 127.0.0.1 的控制端口让环境去做。
- 端口都由系统分配，不占 dev 的固定端口。Dispatcher 直连 Server；Web 经中继（`src/proxy.ts`）连 Server，`tunnel pause` 停的是它。
- 设备 id `dsp_stack`，名字 Mac mini。Dispatcher 的 Vibench 根目录（`VIBENCH_HOME`）是临时目录的 `vibench-home/`：命令行、附件（`attachments/`）、worktree（`worktrees/`）、ssh 目录都在下面，`state_dir` 是其中的 `dispatcher/dsp_stack/`，会话、原生事件和待同步数据存在 `sessions.sqlite`。`up` 和每次启动 Dispatcher 前都断言它在临时目录下、不是正式的 `~/.vibench`，`up`、`down` 都不写 `~/.vibench`。
- Claude 代理：外层 shell 的 `VIBENCH_CLAUDE_PROXY`，没有就用 dev 的 `~/.vibench.dev/dispatcher.toml` 里的 `claude_proxy`（只读），都没有就不走代理（`none`）。dev 配置了代理就默认走它；设备页显示实际用的值。
- 日志目录：各进程的日志、`stack.log`（每次操作的时间和结果，对时间用）、`state.json`、`cleanup.json`（`down` 的检查结果）、`check-transcripts-*.txt`。
- 中途退出时由守护进程清理，同 `pnpm e2e`（`apps/e2e/AGENTS.md`「日志与清理」）。

## 接入一台 Intel Mac 设备

`pnpm stack up --intel-mac` 另外编译 Intel Mac 的 Dispatcher 和命令行，重新做 ad-hoc 签名（交叉编译出来的签名是失效的），放在 `<临时目录>/device-binaries/darwin-x64/`，其余同下一节 Linux 的。

**没有 Intel Mac 时，在这台 Apple Silicon 的 Mac 上经 Rosetta 走**：走得到安装脚本、配对、会话和自动升级，走不到后台服务和真的 Intel 芯片。

1. 先确认有 Rosetta：`/usr/bin/arch -x86_64 /usr/bin/true` 退出 0。
2. 建一个临时根目录，用 `VIBENCH_HOME` 指给它。
3. 把安装脚本存成文件，**删掉执行 `service install` 的那一行**：后台服务的名字和 live 的一样，装了会换掉 live 的。
4. 用 `/usr/bin/arch -x86_64 /bin/sh <脚本> <配对码>` 运行。脚本会认出 Rosetta，改装 Apple Silicon 的程序；要让它装 Intel 的，在 `PATH` 最前面放一个只会退出 1 的 `sysctl`。
5. 在前台用循环启动 `<根目录>/bin/vibench-dispatcher`，非零退出就再起，代替 launchd。自动升级靠它重新启动。
6. 测完用 SIGTERM 停掉自己起的这个进程，再 `pnpm stack down`，删掉临时根目录。

- Rosetta 第一次运行一个新文件要翻译约 20 秒，换了文件就再来一次，内容相同的副本也一样。
- 命令行的自我更新在 Rosetta 下总是失败，报「下载的 CLI 运行不了」：它只给新文件 10 秒回答 `--version`（`apps/cli/src/update.ts`），翻译就要约 20 秒。真的 Intel 芯片不翻译。要走这条路，就临时编一个放宽时限的版本。

## 接入一台 Linux 设备

`pnpm stack up --linux x64`（或 `arm64`）另外编译这种芯片的 Dispatcher 和命令行，放在 `<临时目录>/device-binaries/linux-x64/`，Server 用 `VIBENCH_DEVICE_BINARIES_DIR` 分发它们，并把公开地址设成 `http://127.0.0.1:<Server 端口>`，这样设备页的「添加设备」能生成安装命令。换掉目录里的文件，下一次下载拿到的就是新的。

Linux 机器经 SSH 反向转发接进来，两边用同一个端口，不用改网络配置：

```sh
ssh -N -C -o ControlPath=none -R 127.0.0.1:<Server 端口>:127.0.0.1:<Server 端口> <用户>@<机器>
```

- 要单独一条连接（`ControlPath=none`）：复用已有的主连接时，转发留在主连接上，命令自己会退出。
- 两个程序共约 235 MB，经慢的转发会超过配对码的 15 分钟。先用 `rsync` 把程序送到那台机器，在转发前面放一个只替换下载内容的小代理；头仍来自 Server，安装脚本照样核对 SHA-256。直接送也慢（2026-12-23 约 230 KB/s，要十几分钟）：程序的大部分是 Bun 的运行时，先在那台机器上下载同版本的 `bun-linux-x64.zip`，把里面的 `bun` 复制成两个程序的名字，再用 `rsync -z --no-whole-file` 只传差异，约 1 分钟。
- 那台机器上安装时设临时的 `VIBENCH_HOME`。一个用户只有一个 `vibench-dispatcher` 服务，换一个根目录再装之前，先 `systemctl --user disable --now vibench-dispatcher` 并删掉单元文件。

**临时用户**：不用 root，也不用机器上已有的用户，用 root 登录建一个专用的，没有 sudo，不进 docker 组：

```sh
useradd --create-home --shell /bin/bash --comment "Vibench Linux device test (temporary)" vibench-test
install -d -m 700 -o vibench-test -g vibench-test /home/vibench-test/.ssh
install -m 600 -o vibench-test -g vibench-test /root/.ssh/authorized_keys /home/vibench-test/.ssh/authorized_keys
```

- 之后用 `ssh -l vibench-test <机器>` 直接登录，不要从 root 用 `su` 切过去。不用先开 linger，安装脚本会开。
- 开始前记下原有的服务和容器（`systemctl list-units --type=service --state=running`、`docker ps`），内存小的机器看一眼剩余内存。

测完用 root 清掉，先核对 `getent passwd vibench-test` 的说明和家目录是自己建的那一个：

```sh
loginctl disable-linger vibench-test
systemctl stop "user@$(id -u vibench-test).service"    # 结束这个用户的服务和里面的进程
userdel --remove vibench-test                          # 连同家目录；还有进程时会拒绝，按它报的 PID 核对后再结束
```

- **不按 UID 找进程或文件来删**：容器里的进程和文件常常也是 UID 1000，会和新建的用户撞上。
- 删完核对：`getent passwd vibench-test`、`/home/vibench-test`、`/var/lib/systemd/linger/vibench-test` 都没有了，没有残留进程，原有的服务和容器都还在运行。

## Coordinator 试验台

stack 首次启动在隔离目录 `agent-home/.agents/coordinator.yaml` 写入八个内置 role 和独立的 deputy 配置，所有模型列表改为 `[sonnet]`。核对产品默认模型时，在替身项目配置里省略 `deputy`，让它用内置的 `opus:high`。用 `pnpm stack up --no-coordinator-config` 验证首次使用。Claude 自己的 HOME 可能不同，要求 Worker 写配置时使用 `initial_instructions` 返回的绝对路径。

在 `apps/e2e` 运行 `pnpm coordinator-bench`。它从运行中的 stack 读取地址和登录信息。用了 `VIBENCH_STACK_STATE` 时，`stack` 和试验台命令都用同一个值。

走查时可用 `pnpm stack up --coordinator-limits '{"quietMs":90000}'` 覆盖本次 Server 的阈值。时间以毫秒计，省略的键用默认值。stack 在创建运行目录前检查 JSON 语法，原样传给 Server 的 `VIBENCH_COORDINATOR_LIMITS`，`stack server kill` 后用 `stack server start` 仍沿用同一份配置。选项名和值由 Server 校验，见 [Coordinator 的 HTTP 接口](server-api.md#coordinator-的-http-接口api-98)。

| 命令 | 输出或效果 |
|---|---|
| `project <目录>` | 登记 `pnpm stack new-repo` 打印的仓库路径，打印项目 ID。 |
| `defaults` | 打印 stack 账号保存的默认配置。 |
| `defaults [--execute <Agent>/<Model>[:<Effort>]] [--review <Agent>/<Model>[:<Effort>]] [--verification <Agent>/<Model>[:<Effort>]]` | 先检查全部选项的格式和长度，再通过 `PUT /api/follow-up-agent-settings` 逐项保存，打印更新后的账号配置。 |
| `new <项目 ID> [--in-project] [--model <Agent>/<Model>[:<Effort>]]` | 新建 Coordinator，打印其 ID。默认设置是 `isolated`，加 `--in-project` 则第一条 Router 会话在项目目录运行。 | 例如 `--model codex/sol/medium`。
| `config <文件> [--project <目录>]` | 将文件复制到 stack 隔离的主目录或指定测试项目的 `.agents/coordinator.yaml`，覆盖已有内容。 |
| `say <ID> ['<一句话>'] [--file <路径>]... [--to <名字>] [--in-session] [--reactivate]` | 原样发送并打印含 `seq`、`to` 的 Thread entry。每个 `--file` 上传一个文件，按选项顺序随话发送；只发附件时可省略文字。Server 解析开头的 `@名字`，显式给的 `--to` 优先。`--in-session` 在 Worker 会话里发话，`--reactivate` 允许重新启用归档的 Worker。两者均须给 `--to`。文字以连字符开头时，把选项放在 `--` 前、文字放在 `--` 后。 |
| `interrupt <ID> <名字>` | 请求打断 Worker 当前的回合，打印 `interrupt_requested` entry。回合怎么结束用 `worker` 核对。 |
| `hand-back <ID> <名字>` | 把正在直接谈的 Worker 交回，打印 `handed_back` entry。Worker 随后为 Router 写总结。 |
| `export <ID>` | 按 `seq` 打印全文 entry 的 JSON 数组。分页预览过长时会再读该条全文。 |
| `watch <ID>` | 持续按 `seq` 打印新 entry、batch 的每次尝试和 Router 的状态变化。同一块重试时，即使没有新 entry，也会打印新尝试和输入范围。Ctrl-C 退出。 |
| `answer <ID> --q <题号> [--option <选项名>] [--text <原文>] [--q …]` | 首个题号用于定位组。一次提交各题的选项、文字或两者，没给内容的开放题算跳过。只给一个 `--q <题号>` 可跳过全组。输出该组全部题、一条 Thread entry 和修订号。 |
| `cancel-questions <ID> --q <题号> [--q <题号> …] [--reason <原文>]` | 仅取消列出的开放题，必须在同一组。输出整组题目、取消记录和修订号。 |
| `show <ID>` | 打印全貌及最近十个块，每块带全部尝试。全貌的 `reminders` 是待触发的提醒，`workerStates[].stalled` 是 Worker 当前的停滞观测。Router 有设置 `meta.routerMode` 和当前会话的 `router.session.mode`，以及 `needsUser`、`reason.final`、`autoRetries`、`switchRequested`。Worker 的登记和观测包括 `switchRequested`、历史会话的 `endedReason`、`failStreak`、`failing` 和 `nextInputSwitch`。`workerStates` 还含 `directTalk`、`interruptible`、`waitingFor`。查块时读到的 `router_stopped`、`session_switched`、`reminder_due`、`worker_stalled`、`worker_idle`、`quiet`、`questions_cancelled`、`handed_back`、`worker_reactivated`、`interrupt_requested`、`router_interrupted` 和 Router 内置工具调用按 `seq` 放入 `recentThreadEntries`。完整 Thread 用 `export`。 |
| `worker <ID> <名字>` | 打印 Worker 登记与观测，按打开时的会话登记序号和实际 ID 一直翻到末尾。 |
| `retry <ID>` | 重试 Router，打印新的状态或 Server 拒绝的原因。 |
| `switch-router <ID>` | 要求换 Router 会话，打印回执。`switched` 为 `none` 时首条会话尚未开，`next` 时等待下一批输入，`now` 时已开新会话接着处理停下的这一批。 |
| `switch-worker <ID> <名字>` | 给已开启 `full_context` 的活跃 Worker 登记换会话请求。空闲时收到下一条输入才换。打印修订号或 Server 拒绝的原因。 |
| `reload <ID>` | 重新读取文件，打印新配置与丢弃的临时改动。 |
| `end <ID>` / `reopen <ID>` | 结束时停止活跃会话并保留历史，重开后恢复处理。两个命令都打印回执。 |

`say`、`interrupt`、`hand-back` 被 Server 拒绝时，错误码和原因写到 stderr，命令以非零状态退出。

验证 Router 看图时，用 Web 上传，或用试验台的 `Api.uploadAttachment` 在第四个参数传入图片的实际宽高，再把返回的 ID 随消息发送。`say --file` 省略了宽高，只能验证 [附件的投递](server-api.md#附件的投递) 中只给路径的情形。

用 `show` 核对 `meta.preference` 和实际模型。改文件后已有 Coordinator 要执行 `reload`，已经运行的会话保留原选择。

用 `pnpm coordinator-bench say` 请 Router 开 Worker。`open_worker` 接受名字和一段话，需要工作边界时用 `new_task_title` 和 `new_task_content` 一并建 Task，或附上已有的。试验台的 `worker` 从 Coordinator 的 HTTP 响应读取登记与会话列表。

`watch` 每秒取一次数据，可能错过很短的状态。要核对 batch 尝试的起止时间和结果，用 `show`。`watch` 的「待送」表示 entry 的 `expects` 有值。

要看会话的事件、item 或原生记录，在 `apps/server` 运行 `pnpm session:inspect <as_会话 ID> [events|items|transcript] --db <路径>/server.sqlite`。运行时用 `stack status` 显示的临时目录，`down` 后用归档日志目录。省略子命令会显示概况。Claude 的原生文件仍在原路径时可以查看，Codex 的 `transcript` 打印记录路径。

## Coordinator 冒烟检查

发布 Coordinator 改动前或升级 Claude Code、Agent SDK 后，在仓库根目录运行 `pnpm --filter @vibench/e2e coordinator-smoke`。默认使用 Claude Sonnet，需有已登录的 Claude Code 和 HTTP(S) 代理，并安装 Playwright 的 Chromium（`pnpm --filter @vibench/e2e exec playwright install chromium`）。代理沿用 stack 的配置来源。命令以独立状态文件起一套 stack，用同一个 isolated Coordinator 和 `notes` Worker 走完 [八步](verification-steps.md#coordinator-的真实-sonnet-冒烟检查)。其中提醒使用真实的三分钟，全程上限 30 分钟。

`--agent claude|codex|agy|pi` 选择主会话和 Worker。Codex 用 `gpt-6.2-sol:medium`，Antigravity 用 `gemini-4-neon:medium`，Pi 用 `anthropic/claude-sonnet-5-6:medium`（按量付费），需要对应的 Agent 已安装、登录且已开放主会话。脚本只给本次隔离环境写入指定型号。

验证 Antigravity 的 Hydrogen 时用 `coordinator-smoke --agent agy --model gemini-hydrogen:high`。主会话和 Worker 都固定到 `gemini-4-hydrogen` 的 high 档。省略 `--model` 仍用 Neon medium。Pi 换型号用 `--agent pi --model <提供方>/<型号>:<effort>`，例如 `openai-codex/gpt-6.2-sol:medium`，要写全。

2026-12-11 首次通过时，从启动到清理用时 347.8 秒，其中提醒一步用时 188.7 秒。

每次运行的报告在根目录 `tmp/<日期>-coordinator-smoke/<运行 ID>/`，用 `--output <目录>` 可指定父目录。先看 `report.json` 的首个失败和步骤结果，再按记录序号、会话 ID 或块尝试读对应的 `01.json` 至 `08.json`。`replies.md` 保留 Router 和 Worker 原话，`screenshots/` 有三处桌面控件的截图和可访问名称，`cleanup.json` 记清理结果和 stack 日志路径。全部断言及清理通过时退出码为 0。模型偏离、产品行为异常、环境阻塞及缺证据均以非零退出并保留已执行步骤的证据。

手动换会话前，脚本会从本次 stack 的 SQLite 只读确认 Router 底层会话已安静下来。Thread 中的 `idle` 可能先于会话的 `settled`，这段间隔内发起的下一批仍可能送到旧会话。

## Agent 的命令行

- `up` 把本次的 CLI 编译到临时目录的 `vibench-home/bin/vibench`，Server 的下载入口发的也是它。Dispatcher 上报这个根目录，会话说明和 Reporter 的 `{{cli}}` 都指向它。不碰真实的 `~/.vibench/bin/vibench`，不用 `install-local`。
- claude 经包装器恢复本机 HOME，用本机的配置和登录（`--logged-out` 除外）。所以会话的 shell 里 `~/.vibench/bin/vibench` 是真实的那一份：Agent 不照说明、自己写这个路径时会把它升到被测版本。`check-transcripts --agent claude` 的最后一项查这件事（见下）。
- Reporter 用产品默认（Sonnet 和默认提示词）。只有自动 e2e 的 harness 换成 Haiku 和短提示词。

## check-transcripts

逐字核对 Agent 实际收到的输入，依据是它自己的原生会话记录：Claude 读配置目录的 `projects/`，Codex 读 stack 隔离的 `CODEX_HOME/sessions/`（要 `up --codex`）。

- `--agent` 必填，只核对这种 Agent 的会话，另一种列为跳过；范围里一条都没有算不通过。混合 Agent 时两种各跑一次。
- 默认全部 Issue。`--issue <标题>` 缩小范围；`--expect <文件>` 要和它一起用，只对 `start` 的首条，文件可以是原文或 JSON 字符串。
- 结果存到日志目录，有不通过的项退出码 1。
- 核对：首条消息按会话的 `source` 对（`start` 与预览、`execute` 按执行版本重建、`merge`/`verification`/`review` 与存下的提示词、`manual` 与用户原文）；`execute` 用账号的执行提示词（`GET /api/prompts`）和 Issue 重建，这份提示词在那一版执行之后又保存过时没法重建（Server 只存渲染好的首条消息，不存模板），改为与时间线上 `origin: execute` 的首条消息核对，报告里写明用的是哪种；执行之后恢复成默认的认不出来，会按默认重建而报不通过；时间线上已送达的消息逐字、按次数出现，未送达的不得出现，`pending`/`unknown` 不算通过；自动恢复是 `Continue.`；`/clear` 之后 claude 换的会话（时间线显示 `context_cleared`）的记录也读，它以 `/clear` 开头，不和首条比；提问的回答、plan 的批注和执行消息。细则以 `src/transcript-check.ts` 和 `test/transcript-check*.test.ts` 为准。
- 首条消息的几种特例：合并会话的首条要标着 `origin: merge`；验证、Code Review 会话的首条带 `origin` 时核对来源与提示词，不带时（用户手动新建）按用户原文核对，所以认不出自动会话漏标 `origin`；不认识的 `source` 不通过；带附件的 Issue 的首个会话对照时间线上的第一条消息（预览里是占位符原文），并检查附件的占位符都换成了路径；Side Agent 找总结的会话（`source: summary`）出现在会话列表里就不通过。
- claude 的提问：写了整体想法（驳回理由）的回答和 detached 提问的回答，与 `composeReply` 拼出的逐字比对；没写整体想法时 claude 收到的是 Claude Code 自己的话，只查答案原文都在、没答的题不在。Codex 的提问回答与 plan 批注同样由 `@vibench/prompts` 按同样输入拼出；Codex 记录的形状和认不出时怎么失败见 [e2e 实现说明](e2e-internals.md)「Codex 原生记录的形状」。
- 最后一项「正式的命令行（KI-94）」（只在 `--agent claude` 且调用方给了运行目录时；`pnpm stack` 给它的临时目录，自动 e2e 的 Claude 场景给本次运行的目录）：本次运行的全部 claude 记录，包括 Issue 的会话、Reporter、Side Agent 和子 Agent（`<会话>/subagents/`），不受 `--issue` 限制，工具调用里的命令（Bash，以及别的带 `command` 的工具）出现正式的命令行就不通过：`productionHome()` 下的 `bin/vibench`，以及 `~/.vibench/bin/vibench`、`$HOME/…`、`${HOME}/…` 的写法；`~/.vibench.dev/…` 和 `vibench-dispatcher` 不算。查不到：Codex 的命令、先 `cd` 进目录再写 `./vibench` 这类拆开的写法、dev 和 live 会话（它们不在 stack 里）。
- 不核对：模型和 effort、RPC 顺序、产物、页面显示。Reporter 的会话（`source: report`）除上面一项外列为跳过。
- 记录里本来就丢的信息会报不通过：Claude Code 把 slash command 记成三个标签，会 trim、在第一个空白处切开命令名和参数、替换像密钥的参数。

## 托管模式（`up --hosted`）

在普通环境之外再起四样，本机入口照常，`status` 多打印它们的地址和主机 ID、公钥：

- **中转**：`apps/relay`，前面是故障代理（`src/tunnel/proxy.ts`），只注入故障、不记录帧。
- **主机**：Server 带 `VIBENCH_WEB_ORIGIN`、`VIBENCH_HOST_NAME=Mac mini`，经真实的 `relay join` 加入。
- **托管 Web**：这个 checkout 的 `build:hosted`，照 app.vibench.dev 的 Caddy 规则在 `http://localhost:<端口>` 提供，带 CSP。用 localhost 不用 127.0.0.1：IP 不能做通行密钥的 RP。
- **页面沙箱**：另一个 localhost 端口，只回答 `frame.html`、`frame.js`。

用法：

- `passkey-link` 打印配对链接 `http://localhost:<端口>/#offer=…`（15 分钟内、只能用一次，新的作废旧的）。在没配对过的浏览器里打开，「添加通行密钥并连接」。真人用 Chrome 的 Touch ID；脚本用 CDP 虚拟验证器（`src/hosted/harness.ts` 的 `authenticator`）。
- `status` 打印的 `…/__stack/pair` 只写入配对、不登录，给手里有钥匙、清过网站数据的浏览器用。
- 推送走真实的发送端：有界面的 Chrome 会真的经 FCM 收到；无头 Chromium 开启通知会失败。
- 托管 Web 默认从工作区的 `apps/web` 构建。要量已签收的版本：`git archive <提交> apps/web tsconfig.base.json` 解到一个目录，软链 `apps/web/node_modules` 进去，以 `VIBENCH_E2E_WEB_DIR=<目录>/apps/web` 启动。
- `relay kill` / `start`：SIGKILL 中转 / 同端口同数据库再起，等主机重连（最长约 30 秒）。

`relay fault <模式> [--direction up|down] [--nth <N>] [--delay <毫秒>] [--api <版本>]` 只作用于设备的连接，`relay clear` 结束。`--nth` 从 1 数，不算握手记录。

| 模式 | 做什么 | 托管页面应当 |
|---|---|---|
| `tamper` / `replay` / `reorder` | 第 N 条记录（`--direction` 默认 down）翻一个字节 / 发两遍 / 和下一条换位，一次性 | 通道关闭；有请求在等时立刻开新隧道 |
| `wrong-key` | 握手回复换成伪造的公钥 | 整页「无法验证 Mac mini 的身份」，不自动重试 |
| `drop-response` | 丢掉发给设备的第 N 条（默认 2）并断开，一次性 | 写操作「结果未确认」，重连后读到结果，只执行一次 |
| `device-drop` / `host-drop` | 立即断开设备一段 / 主机一段，一次性 | 重连并补拉推送 |
| `half-open` | 两个方向都不转发，也不断开 | 60 秒没有 pong 后自己重连 |
| `slow-consumer` | 发给设备的记录每 `--delay` 毫秒（默认 200）放一条 | 下载变慢，队列有界 |
| `quota` | 新的设备连接收到 `rate_limited`（`retryAfterMs` 取 `--delay`，默认 2000） | 「中转服务暂时繁忙」，到时重试 |
| `plain-version` | 中转明文提示里的 API 版本加一 | 什么都不变 |
| `encrypted-version` | 用 `--api <版本>` 重启 Server；`relay clear` 换回 | 主机新：刷新一次后「网页已刷新，仍比主机旧」；主机旧：「主机上的 Vibench 版本较旧」 |

- 中转对同一主机、同一地址的设备连接限速（突发 5 条、每分钟 10 条）。连着几次断开类故障后会真的收到 `rate_limited`，不是故障代理造成的。
- `encrypted-version` 期间 stack 自己发给 Server 的请求（`server start`、`passkey-link`）会 409，先 `relay clear`。

## 双 Agent 选择与原生记录

`pnpm stack up --agy` 用用户自己的登录，ACP 的 `--gemini-dir` 指向本次 stack 的临时目录。用 `pnpm stack start-agent <issue-id> agy gemini-4-neon low` 启动草稿。默认不启用 agy。`check-transcripts` 只支持 Claude 与 Codex。

`pnpm stack up --pi` 用用户自己的 Pi：登录、设置、扩展和 skill 都是用户的，**按量付费**。默认不启用 Pi，页面上是「未安装」。

- 会话记录写到这次运行的 `pi-sessions/`，不进用户的 Pi 历史，`down` 归档到日志目录。费用在记录里每条回复的 `usage.cost` 下。
- 包装脚本拒绝 `pi update`，用户的 Pi 和它的模型目录不会被更新。
- 换一份配置：`up --pi-agent-dir <目录>`，用户的配置和 HOME 都不用。目录里的 `models.json` 可以指向替身模型，空目录相当于装了没登录。
- 看密钥不对时是什么样：把一个假的密钥写进 `<root>/pi-key`（`<root>` 见 `stack status`），之后启动的 Pi 进程用它代替登录，删掉文件就恢复。已经在运行的进程不受影响。
- Issue 不能用 Pi，`start-agent` 不接受它。Coordinator 用 `coordinator-bench new <项目 ID> --model pi/<提供方>/<型号>[:<effort>]`。

- `up --codex` 给 Codex 建隔离的 `CODEX_HOME`，认证用指向本机 `auth.json` 的符号链接，不复制凭据。`down` 只把 `sessions/` 归档到日志的 `codex-sessions/`。
- 换一个 Codex（别的安装或故障注入的包装器）：在 `up` 那条命令前设 `VIBENCH_CODEX_PATH=<绝对路径>`。之后的 `dispatcher start`/`restart` 和 `agents` 预检都沿用；在别的终端给其他子命令设不起作用。
- 实际模型看会话的 `model`/`observedModel` 和原生记录，不看 `--model`。
- Dispatcher 发给 Codex 的 JSON-RPC 和先后（`turn/steer`、`turn/interrupt`、`thread/resume`），Dispatcher 日志里没有方法名，读 app-server 自己的日志库 `<临时目录>/codex-home/logs_2.sqlite`。只读打开；它随临时目录在 `down` 时删掉，要先读完或复制。库的结构是 Codex 内部的，升级后先 `.schema logs` 确认这些列还在。

```bash
sqlite3 -readonly "<临时目录>/codex-home/logs_2.sqlite" "
select strftime('%H:%M:%S', ts, 'unixepoch') || '.' || substr(printf('%09d', ts_nanos), 1, 3), process_uuid, feedback_log_body
from logs
where target in ('codex_app_server::message_processor', 'codex_app_server::outgoing_message')
  and (feedback_log_body like 'app-server request:%' or feedback_log_body like 'app-server event: turn/%')
order by ts, ts_nanos, id"
```

每行是一个时刻（UTC）、一个 app-server 进程和一条请求或 `turn/*` 事件，和 Dispatcher 日志里命令（`DEBUG command`）的时刻对照。

## herdr

`up --herdr-session <名字>` 给 Dispatcher 打开 herdr 桥，只接这个命名 session（1–64 个字母、数字、`_`、`-`，首位是字母或数字），重启和 `--logged-out` 都沿用。不传时关闭，也不继承外层的 `VIBENCH_HERDR*`。stack 不起停 herdr：自己在清掉 `HERDR_*` 的 PTY 里起同名 TUI，每条 herdr 命令都带 `--session`。步骤见 [herdr 走查](verification-steps.md#herdr-agent-列表与提醒)。

命名 session 在用户自己的 herdr 配置目录（`$XDG_CONFIG_HOME`，没有就是 `~/.config`）下，Dispatcher 却用临时 HOME，所以 stack 把 `agent-home/.config/herdr/sessions/<名字>` 链接到用户的同名目录，herdr 在 stack 之前或之后起都找得到，不用手工链接（KI-105）。接管终端时 Dispatcher 运行的 herdr 是 `agent-home/herdr` 包装器，它恢复本机 HOME：经链接的 socket 路径超出 Unix socket 地址的长度上限，herdr 命令行连不上。`down` 删临时目录只删链接，session 目录要自己清理。herdr 页仍显示没在运行时，先用 `herdr session list` 看名字是否一致、是不是 running。

## 守着这些命令的测试

见 `kb/docs/e2e-scenarios.md`「`pnpm stack` 本身」。
