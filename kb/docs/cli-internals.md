---
created: 2026-11-15
updated: 2026-12-27
tags:
  - cli
  - implementation
---

# 命令行（`vibench`）实现说明

写给要改 `apps/cli` 某一块的人：每一块的实现规则、和旧版本的兼容、测试怎么写。任何改动都要守的硬规则在 `apps/cli/AGENTS.md`；改哪一块，再读这里对应的一节。本文不重复这几处：

- 接口、回报的语义校验、文件投递、下载：[Server API](server-api.md)「Agent 命令行」。
- 管理命令对用户的行为（setup 的步骤、升级的事务、签名规则表、后台服务、配置）：[部署说明](deployment.md)「安装版」。

文中的路径没写前缀的都相对 `apps/cli/`。

## 文件索引

| 文件 | 作用 |
|---|---|
| `src/main.ts` | 先分管理命令，再解析参数、读环境变量、请求、按需升级重跑、输出。仅此处处理普通命令错误，`CliError` 原样发 stderr，沿用退出码 |
| `src/args.ts` | 参数和 `--help`（`USAGE`）。与 `skill` 共用 `@vibench/prompts` 的 `READ_COMMANDS`、`READ_OTHER_ISSUE`，有 `help` 用全文。下载的 `--force` 只列入 CLI 帮助（`test/args.test.ts`）。写命令和限制在此说明，不发请求或读文件 |
| `src/client.ts`、`src/render.ts` | 三个环境变量、直连、超时、Server 错误说明。给 Agent 的纯文本由后者生成，`--json` 绕过它 |
| `src/create-issue.ts`、`src/attachments.ts` | 两种身份共用。图片本地全检、依次上传成功后才建 Issue |
| `src/report-form.ts`、`src/legacy.ts` | 前者检查 `report` 文件、类型、SHA-256 和 multipart，后者回退旧路由与旧字段 |
| `src/version.ts`、`src/update.ts` | 版本与自我升级 |
| `src/host-refusal.ts`、`src/flock.ts` | Linux 只能当设备，拒绝主机管理命令。后者管文件锁 |
| `src/admin/commands.ts` | 管理命令、隐藏入口、会话内拒绝。`main.ts` 在此目录只静态引入它 |
| `src/entries.ts` | `__server`、`__db-tools`、`__server-cli` 运行 `apps/server` 模块，`__service-plist` 打印本版 plist |
| `src/admin/cli.ts` | `runAdmin` 管参数、根目录、创建 `AdminContext`、锁、升级中断时拒绝改动。`ADMIN_USAGE`、`OPS_USAGE` |
| `src/admin/direct.ts` | 安装版 Tailscale 直连和离开中转后的转发清理 |
| `src/admin/` 其余 | 一事一文件。`context.ts`（`AdminContext`：路径、终端、包的运行方式、服务、Mac 的事实，测试换成假的）、`launcher.ts`（`service-run`）、`underway.ts`、`recovery.ts`（升级中断后等待和自动恢复）、`package.ts`（解包、核对）、`state.ts`（`run/state.json`、`run/upgrade.json`、`current`/`previous`、锁）、`node-admin.ts`（跑版本目录自己的 `db-tools` 和当前版本的 Server 脚本：它的 `bin/vibench`，带 `node/` 的旧版本是它的 Node）、`owner.ts`（owner socket）、`ops.ts`（user、relay、logs、service、运维命令）、`unattended.ts`（`status` 的无人值守检查）、`io.ts`（问答、确认）。 |
| `scripts/install.ts`、`install-local.ts` | 原子安装 `installLocal` 和手动安装入口。正式目录始终拒绝，由安装版的升级命令管理。 |
| `test/support/` | 假 Server（`/agent/v1` 和 `/cli/download`）、用 `@vibench/http` 类型写的示例数据、在独立进程里运行 CLI 的辅助函数。 |
| `test/admin/support/` | 假发布包（`fake-package.ts`）、`testContext()`（临时根目录、预先写好的回答、假 `launchctl`、固定的 Mac 事实，服务是真的 `service-run` 进程）、`installedHost()`（setup 之后的样子）、`instantInstalled()`（同样的主机，不起进程，新用例用它）。 |

## 工作报告

`work-report` 在选择项目之前分流。Worker 只用会话凭据读 `/api/coordinators/current/work-report/export`，禁止指定地址和 Coordinator。会话外沿用客户端登录，省略 ID 时按最近活动列出十个 Coordinator。摘要请求只带 `html=0`。导出默认不带参数，只有 `--with-internal-titles` 才带 `internal=1`。公开标题由 Server 核对，确认和收回在网页「准备公开」操作。

`export --out <已有目录>` 保存单文件网页，覆盖同名文件。除非传了 `--no-images`，`report-browser.ts` 使用 `VIBENCH_BROWSER` 指定的程序，未指定时依次找 Chrome、Edge、Chromium、Brave。分别用临时资料目录无头打开 `#card=wide` 和 `#card=tall`，每张限时 15 秒。网页用 `svgToPng` 生成图片，命令行从 `--dump-dom` 的 `#report-png` 取回两张再写入。缺浏览器或画图失败保留网页并说明，退出 0。JSON 的 `images` 分别为 `no_browser` 和 `skipped`，主动跳过也为 `skipped`，成功为 `made`。

## 会话外的命令行客户端

同一份二进制用于会话、安装版管理，以及主机或其他设备上的命令行客户端。入口先分出管理命令和离线的 `skill`。`inSession` 检查四个会话标记，任一标记存在就使用会话凭据，缺少其余标记时照原来的规则报错。只有会话外的客户端命令读取登录文件。

1. `login [--name 名字] [--server 地址] [--wait 秒] [--new]` 向选定的 Server 申请，先用两行说明这是为终端里的 Agent 或脚本申请权限、不用输入用户名和密码、网页密码用 `vibench user <用户名>` 重设，再打印验证码；续等同一个申请时也一样。Server 给出的批准链接包含 `/account/cli/authorize?code=…`。连回环地址时，本机浏览器可打开本机入口；手机可打开托管 Web。连非回环地址时只显示可用的托管链接和验证码。回环的 Web 地址只标为本机浏览器；账号页也可手工输入验证码。名字默认取主机名，等待默认 60 秒。最多同时有 5 条待批准的申请，每条自申请起 20 分钟后失效。`--wait 0` 发送一次轮询，已批准就登录，仍待批准就退出 4；下次可接着等。`--new` 领到新验证码后才原子替换此 Server 的待批准条目。申请失败且旧码仍有效时，CLI 会显示旧验证码，可在账号页批准后运行 `vibench login` 续等。已有有效令牌时直接显示身份，不显示那两行说明。轮询按 Server 给的间隔进行，拒绝或过期会提示原因，下次可重新申请。
2. `src/login.ts` 在 `~/.config/vibench/credentials.json`（`VIBENCH_CONFIG_DIR` 可换目录）按 Server 地址记录申请。批准后用令牌替换待批准条目，包括清除 device code。创建临时文件时设 0600，然后在同目录原子替换。登录和退出用相邻的 `.lock` 文件持有独占文件锁（macOS 是打开时的 `O_EXLOCK`，Linux 没有这个选项，用 `src/flock.ts` 的 `flock(2)`），进程终止时内核释放。另一终端的读取照常进行。
3. Server 地址依次取 `--server`、`VIBENCH_SERVER`、登录文件中唯一的地址、本机安装配置的 `server.port`。最后一项拼成 `http://127.0.0.1:<端口>`，缺少配置时取 4630。只装 Dispatcher 的子设备也按这个顺序选择，不读取 `dispatcher.toml` 的配对地址或凭据。首次在其他设备上登录可运行 `vibench login --server http://mini.example.ts.net:4631`，把示例主机名换成主机的 tailnet 地址、端口换成实际的 `devices.port`。多个地址共用文件，各自保存申请、令牌；指定地址退出只清理该条。托管 Web 用于批准，CLI 登录和读取走直连。
4. `whoami` 每次向 Server 查名字和权限。`logout` 先请求 Server 撤销当前令牌，再删除这条本机凭据。Server 已撤销时也清除该条；连接失败可重试。`/api` 请求带共享的 API 与隧道版本头，版本不合时提示使用与主机相同版本的命令行。客户端的请求直连，登录和读取都不跟随重定向。
5. `overview` 读取 Workbench，把每个项目轮到你、工作中和已搁置的 Issue 列出来，标签 `[轮到你 · <原因>]`、`[工作中]`、`[暂缓 · 已搁置 <原因>]`，和 Workbench 的 Tab 同一个分法（搁置之后 Agent 自己又在工作的算工作中），原因是 Server 的原值；草稿和已结束的不列；`projects` 列项目 id、名字和目录。`issues --project P` 和 Issue 读命令先取项目列表；id 优先，名字和 id 均忽略大小写。省略选项时按目录边界取最长匹配，同一路径有多个项目或重名时列出候选 id，无匹配时列出全部。在项目以外的 worktree 用 `--project`。
6. 项目内的读请求沿用 `/agent/v1`，用 Bearer 令牌和 `X-Vibench-Project`。`issues` 默认隐藏 `done`、`cancelled`，`--all` 全列，`--status s1,s2` 只列指定状态。`issue N` 给项目内序号，其他 Issue 读命令带 `--issue N`，都支持 `--json`。
7. `vibench skill` 在处理登录和会话凭据前就能离线运行。会话内直接输出正文，包括读命令表、跨 Issue 查询、JSON、写评论、带图建草稿，以及 Reporter 去哪里看回报用法。会话外输出可安装的 Markdown（带 frontmatter），首段提醒会话里的 Agent 运行 `<cli> skill`、不要登录。随后说明登录、转告验证码、选项目、按序号读 Issue、附图创建与评论。批准和改权限都去本机浏览器入口或手机托管 Web 的账号页，不从 Server 地址拼网址。客户端命令表省略 `plan download`。两种输出都在 `src/skill.ts`，编译版示例使用二进制自身的路径，源码模式使用 `vibench`。

会话环境过滤的风险：如果 Codex 的 `shell_environment_policy` 滤掉全部四个标记，CLI 会进入客户端模式。机器上已有登录凭据时，带齐序号和项目的读取可能用客户端身份成功。缺少 Issue 序号或无法选定项目时，错误里会提示检查这项配置，并列出四个变量名。

接口契约见 [Server API](server-api.md)「命令行客户端」。真实的批准、读取、撤销见[验证走查的各步](verification-steps.md)「会话外的命令行」。

## 创建 Issue

`issue create --title T` 配合 `--description TEXT` 或 `--description-file FILE` 使用。正文保留首尾空白和换行。工作区默认 `main`，也可指定 `--workspace worktree`；额外验收要求用 `--requirements TEXT`。每个 `--depends-on N` 是本项目的 Issue 序号，CLI 经同一身份的 `/agent/v1/issues/N` 读出 ID 后传入创建请求。

- `src/attachments.ts` 先检查所有 `--attach FILE` 和描述里的 `![[名字]]`。图片上限 20 张，每张 16 MiB；按参数顺序清洗基础文件名，重名在扩展名前加 `-2`、`-3`。占位符使用最终名字。宽高取自 PNG、JPEG、GIF 或 WebP 文件头。校验通过才上传内存中已检查的字节，检查失败或某次上传失败都会终止创建。
- `src/create-issue.ts` 从 `GET /api/issue-choices` 取上次的初始和后续会话设置，缺省时交给 Server 取默认。工作区默认主分支，设备沿用项目默认。每张图单独 POST 原始字节到 `/api/attachments`，query 携带名字和宽高，超时 120 秒。按原顺序把 `upload.id` 列在创建正文中。若上传遇到 429 `upload_limit`，CLI 显示文件名和 Server 的暂存配额说明，提示额度释放后重试，并在发出创建请求前退出。
- 客户端创建路径用选中的项目 ID。做事会话调用 `POST /api/projects/current/issues`，请求带会话头、Bearer 和 API／隧道版本头。`--project` 和 `--start` 在会话里本地拒绝。子设备入口返回空 404 时，提示子设备上的会话不能建 Issue。Reporter 的 403 和会话超额的 429 沿用 Server 的理由。
- 默认建草稿。客户端加 `--start` 会先经 `GET /api/cli/whoami` 确认「读 + 创建 + 启动」权限，上传前就能提示用户到账号页修改权限。Server 收到创建请求时仍按当时的权限判定。201 的文本输出列出项目、序号、标题和草稿、排队或启动状态；客户端模式还写明创建前由 `whoami` 查到的客户端名。有 `startError` 时保留已建 Issue，另起一行显示原因，退出 0；`--json` 输出完整 `StartResult`。客户端创建、上传或评论被拒时，403 提示到账号页修改权限。

## 请求与输出

- **三个环境变量**：`VIBENCH_URL`、`VIBENCH_SESSION`、`VIBENCH_SESSION_AUTH`，由设备启动进程时根据保存的会话配置和凭据注入（[Dispatcher 协议](dispatcher-protocol.md)）。读不到时报「这个命令只能在 Vibench 启动的会话里使用」，并提到 Codex 的 `shell_environment_policy`（它启用默认过滤时会滤掉名字里带 KEY、SECRET、TOKEN 的变量，所以三个名字都避开了）。
- **直连的实测**（Bun 1.4.2）：claude 给它运行的命令设了 `HTTP(S)_PROXY`、`NO_PROXY` 为空，Bun 的 `fetch` 会照着走代理。`fetch` 传 `proxy: undefined` 或 `proxy: ''`、运行时删掉代理变量，都**仍然走代理**；运行时设 `NO_PROXY` 才生效，HTTP 和 HTTPS 都是。所以 `main.ts` 在发任何请求之前调用 `bypassProxy()`，把 `NO_PROXY`、`no_proxy` 设为 `*`；升级时的下载也在这之后。探测脚本和结果在 `tmp/2026-10-23-session-naming/m2-c/proxy-probe*`（不进仓库，只在作者的开发机上），升级 Bun 后重跑确认。
- **地址带路径时保留**：请求的地址是 `VIBENCH_URL` 去掉末尾的 `/` 再接 `/agent/v1/...`（`client.ts` 的 `endpoint`），和安装脚本拼 `/dispatcher/download` 的做法一样。
- **超时**：上传 120 秒，其他请求 15 秒，参数读不懂时问版本 3 秒（`client.ts` 的三个常量）。
- **错误的几种**：不在会话里、连不上 Server、序号或版本不存在、凭据不对（`invalid_agent_credential`）、Server 版本较旧、15 秒没有回应。业务错误保留 Server 的原文和错误码。
- **`--json`** 不经过 `render.ts`，原样打印 Server 给的数据，去掉外面那层 `{ issue }` 之类，列表去掉外层；`report` 保留 `{ report, message }` 整个响应；`plan download` 输出本地写入结果 `{ path, version, written }`。
- **按项目内序号读取**：`issues` 按序号列同项目 Issue；`issue [N]`、`sessions --issue N`、`session <n> --issue N [--messages N | --transcript]`、`plan --issue N [--version N]` 读指定 Issue。指定序号只走 `/agent/v1/issues/N…`，不回退旧路径，避免旧 Server 静默返回自己。`issue_not_found` 按 Server 原文报错，缺接口才提示 Server 版本较旧。
- **会话的精简版和完整对话**（Issue #104，回溯前面的会话用）：`session <n>` 在 `First message:` 之后显示 `Turns: N`；回合数大于 1 时再显示 `Last turn (turn N):`（最后一个回合里发给 Agent 的那条消息，Server 代发的照 `--messages` 的写法标 `origin`）和 `Agent's reply:`，还没有回复时写 `No reply in this turn yet.`；只有一个回合时只显示回复，不重复第一条消息。旧 Server 不发 `turns`、`lastTurn`，这几段都不显示。`session <n> --transcript [--turns N|N-M|N-] [--tools]` 请求 `…/sessions/<n>/transcript`（key `turns`）：每个回合 `Turn N` 下面依次是发给 Agent 的消息和 Agent 的文字（原样，用户写的不裁剪），末尾一行 `Tool calls: Bash 12, Read 5`（次数多的在前，没有调用就不写）；加 `--tools` 改为按顺序逐个列出 `[时间] tool 名字: 摘要`，连续的工具调用之间不隔空行。`--turns` 的过滤放在这条路由的 `adapt` 里（`main.ts` 的 `selectTurns`），所以 `--json` 也只输出选中的回合，形状不变；起点超过总回合数报错（退出 1，写明一共几个回合），终点超出就截到最后一个回合。总回合数取 Server 给的原始数据（`render` 的 `answered`），标题才能写 `turns 2-3 of 3`。`--tools`、`--turns` 不带 `--transcript`，`--transcript` 和 `--messages` 同时给，`--turns` 写不成 `N`、`N-M`、`N-` 都是用法错误，退出 2、不发请求（`args.ts`）。旧 Server 没有这条路由，返回「接口不存在」的 404，现有的 `refusal` 报「Server 版本较旧」，不另外处理（`test/commands.test.ts`）。
- **shell 的 `#`**：序号写 `12`；带 `#12` 时必须引用（例如 `issue '#12'`），否则 shell 可能把它当注释。文本输出带 Issue 序号与 ID，会话明确写 `Session #n`；读 sessions、session、plan 概况和 show 的文本前先打印所属 Issue 的一行（多一次 `issue` 请求），JSON 不加。
- **`issue` 的附件段**：Description 之后、额外验收要求之前，每个附件一行 `- 名字 (类型, N bytes): 路径`，这台设备上没有副本时路径换成 `unavailable: 原因`。路径由 Server 在这次请求里投递后给出（Server API「附件的投递」）。没有附件、或者旧 Server 不带 `attachments` 时不打印这一段。
- **会话结论**：`session <n>` 显示最近回报的时间和「Reporter 的结论」，补开发进度（Development）、是否验证（Verification）、验证结论（Verdict），结论原样输出；旧 Server 缺省 `report` 或返回 null 时不增加该段，只有旧 conclusion/at 时不补造三个事实字段。`issue` 仍读 `extraRequirements ?? acceptanceCriteria` 兼容旧 Server。

## Plan 的概况、正文与下载

会话里的三个命令都请求同一个 plan 接口，支持 `--version N`、`--issue N` 和 `--json`；没有 plan 或版本不存在时保留 Server 的错误说明。

| 命令 | 输出 |
|---|---|
| `plan [--version N]` | 版本、状态、字数、行数和各版批注、整体意见与决定；不显示正文或文件路径，末尾提示 show 和 download |
| `plan show [--version N]` | 版本标题后接完整正文，保留首尾空白，只补缺少的末尾换行；JSON 是接口的 AgentPlan |
| `plan download [--version N] [--force]` | 在本机写文件，输出版本、字数、路径；没有写入时标 already there；JSON 是 `{ path, version, written }` |

客户端可以查看概况，用 `plan show --issue N` 读全文。概况只提示这个读法。客户端身份的 plan 响应中 `downloadPath` 为 null；命令行在解析参数时就拒绝 `plan download`（包括带 `--force`），不会读取登录文件、请求 Server 或写文件。

读命令表由 `@vibench/prompts` 的 `READ_COMMANDS` 提供，供 CLI 的 `skill` 和 `--help` 使用。会话内的 `skill` 列默认条目，CLI 完整帮助的 `readUsage` 优先使用条目的 `help`。`plan download` 的默认条目不提 `--force`，完整帮助保留该选项；参数错误继续提示查 `--help`，下载被拦时仍提示加 `--force`。

下载位置只取 Server 的 `downloadPath`：调用会话所在设备的 `<Vibench 根目录>/issues/<被读 Issue ID>/plan.md`。CLI 不从环境变量另算，缺根目录时退出 1 并提示用 `plan show`。目录不存在时创建；本地内容与目标版本一致就不写；本地 SHA-256 属于 `versions[].sha256` 中任何一版就允许覆盖；否则退出 1、保留文件，并提示 `--force` 会丢弃未提交改动。`--force` 只适用于 `plan download`，其他命令使用它是参数错误（退出 2）。

字数用 JavaScript 字符串长度；行数按换行分隔，末尾换行不额外算空行。下载正文以 UTF-8 原样写入，不补换行。

## 回报

`vibench report [--development done|unfinished|none] --verification done|none --conclusion <text>`，只向 `/agent/v1/reports` 交一次。完整用法以 `src/args.ts` 的 `USAGE` 为准，Server 一侧的校验见 Server API「`/agent/v1`」。

- **参数**：做事会话需要 `--development`，验证和 Code Review 会话不能带；会话角色由 Server 判定。另有 `--verdict pass|fail|needs_user`、可重复的 `--confirm`、`--report <file.md>`、`--review-report <file.md>`、`--plan <file.md>`（最多一个，只用于不开 plan mode 的规划会话，由 Server 判定）、可重复的 `--evidence <path>` 和 `--artifact <path>`、`--title <标题>`、`--summary <path>`、`--session-title <标题>`、可重复的 `--name <path>=<name>`。做了验证必须有 verdict 和报告或证据；`needs_user` 必须列出待确认项；产物必须有标题（`--title`，页面上是这一批产物的名字）。总结只传绝对路径，不上传字节。`--name` 对应的路径在 `args.ts` 里按当前目录解析成绝对路径。
- **先检查再上传**（`src/report-form.ts`）：参数错误退出 2；文件错误一次列出、退出 1，两者都不交回报。参数错误时编译出的二进制只问一次版本（见「自我升级」），文件错误不发请求。沿用 Server 当前的文件规则：证据和产物各最多 20 个，每个最多 50 MiB；报告和 plan 是 `.md`，最多 1 MiB；证据和产物不限制扩展名，未知类型按 `application/octet-stream` 上传。证据与产物分开检查同名，同一清单不接受重复路径。报告固定名为 `verification-report.md`、`review-report.md`，`--name` 只能改证据和产物名，三个保留显示名仍不能用于证据或产物；`--name` 的名字也不能是 `.` 或 `..`（0.30.0，退出 2）：URL 会把它们当成路径段规整掉（`%2e` 也是），按名字读不回来。plan 保留文件名，不新增保留显示名，不能用 `--name` 改名；它的路径也参与跨角色的重复检查。
- **multipart**：JSON `manifest` 引用 `AgentReportManifest`，文件按 `report`、`reviewReport`、`plan`、`evidence`、`artifacts` 顺序准备，小文件以重复 `content` part 上传，filename 是绝对路径；不超过 1 MiB 的文件上传完整内容，较大的只交元信息。SHA-256 流式计算，小文件哈希与 part 使用同一份字节，准备期间文件变化则拒绝。
- **回报成功不等于生效**：文本原样显示 Server 的 `message`，只补末尾换行。主动再次运行可以修正回报，CLI 不自动重发。缺接口时报「Server 版本较旧」。
- **POST 升级后不重跑**：读命令升级后用原参数重新执行；`report` 和 `comment` 升级后仍显示本次响应，新版本从下次命令生效。`binary.test.ts` 对两条命令都守着只 POST 一次。例外是参数读不懂时的升级：那时还一个请求都没发，`report`、`comment` 也用原参数重跑，由新版本交这一次（同一个文件守着）。
- **停用命令**：`handoff`、`review submit`、`artifact upload` 在读取凭据或文件前退出（`args.ts` 解析成 `retired`）。`artifact upload` 是停用的写命令，不当作读 `artifact`。
- 测试：`test/reports.test.ts` 用临时文件验证上传边界，结束时清理；`test/report-form.test.ts`。

## 读验证、Code Review、产物、材料树和动态的命令

提交（submission）是什么见 [术语表](glossary.md)「提交与文件」。

| 命令 | 内容 |
|---|---|
| `submission verification [--number N]` | 一次验证（不带 `--number` 是最新一次，作废的也算）：首行 `verification #N of M`，结论、确认项、会话来源（merge session）、作废时间、报告路径和全文、验证方案的路径（`Verification plan:`，只有 Reporter 之前的验证有；Server 给 null 或旧 Server 不发时不显示）、证据路径，末尾 `Submissions:` 按序号列出全部验证 |
| `submission review [--number N]` | 一次 Code Review；不显示 verdict 或确认项 |
| `artifacts` | 每个产物的最新版、总版本数、所在的那批产物（`Submission:`）、会话与路径 |
| `artifact [--version N] [--] <name>` | 指定产物及其历史版本；带空格的名字需引用，以 `-` 开头或叫 `upload` 的名字前面写 `--` |
| `activity [--last N]` | 最近的动态原始快照，默认 50、最多 200，旧到新，值用 JSON 表示 |
| `tree [--full] [--type T]` | 0.28.0 起。Issue 现在的材料：`GET {prefix}/tree`，`--full` 带 `full=1`，`--type` 带 `type=T`。文本是 `@vibench/prompts` 的 `renderIssueTree`（和会话说明里的树是同一个函数）加一个换行，不另加 Issue 标题行；`--json` 打印 `tree` |

- 六个命令都支持 `--issue N` 和 `--json`。`--full` 是只属于 `tree` 的开关（不带值，`--full=1` 是不认识的选项）；`--type` 只属于 `tree`，只能是 `attachment`、`plan`、`artifact`、`verification`、`review` 之一、只给一次，本地检查，退出码 2，不发请求。客户端读 `tree` 要带 `--issue N`。`--full` 里产物文件写交上来时的文件名和 `(vN)`，按会话说明的指引用 `artifact --version N -- <name>` 读那一版；迁移改过产物名的旧文件写 `(vN, read as <产物名>)`，读时用产物名。plan 各版不论是否 `--full` 都是一行 `vN (状态)`，不带路径，正文用 `plan show --version N` 读。测试在 `test/tree.test.ts`：其中一条把输出和 `composeSessionNote` 拿同一份数据拼出的树块逐字比较，假 Server 的产物路由按版本给出不同的路径。Server 一侧 `apps/server/test/issue-tree.test.ts` 比较会话说明和 `GET …/tree` 的渲染；`apps/server/test/issue-tree-cli.test.ts` 在真实测试 Server 上用 Bun 运行 `src/main.ts`，比较默认输出和存下的会话说明，并把 `--full` 列出的每一版按指引读回、核对投递给假 Dispatcher 的字节。只改 CLI 时 `pnpm test --changed` 不跑后者，要在 `apps/server` 里 `pnpm test test/issue-tree-cli.test.ts`。
- **`--` 之后都是名字**（0.29.0）：`parseArgs` 和客户端的 `parseClientArgs` 都认，`--` 之后的参数都是位置参数（`artifact --version 1 -- --full`、`artifact -- upload`、`artifact -- -h`）。`--help`、`-h`、`--json` 和客户端的 `--project`、`--server` 等只看 `--` 之前。没有 `--` 时行为不变：`artifact upload …` 仍是停用命令，`artifact -draft.md` 仍是不认识的选项。旧命令行不认识 `--`，报用法错误，走「参数读不懂时先问版本」。`--` 之后多出来的词以 `-` 开头时，报错补一句「选项要写在 -- 之前」（0.30.0）。会话外的 skill 把 `--issue N` 写在命令名之后（`artifact --issue N [--version <N>] [--] <name>`），并写明 `--project`、`--json` 也在 `--` 之前；`READ_OTHER_ISSUE` 说 `--issue N` 放在 `--` 之前。`test/skill.test.ts` 用 skill 生成的命令文本本身填上实参，核对 `upload`、`--full` 读的是指定的 Issue。
- `--number N` 只用于 submission，是第几次（序号），不是版本；`--version N` 只用于 plan、artifact 这两种真有版本的东西；单独 `--version` 仍打印 CLI 版本。`--last` 仅用于 activity，CLI 拒绝 1–200 外的值。
- 没有提交或产物时文本输出说明（`No submissions.`、`No artifacts.`）、JSON 为 null 或空列表，退出 0；指定的序号或版本不存在时报 Server 原文，缺接口才提示 Server 版本较旧。
- **文件投递沿用附件的路径协议**：Server 用 `attachment.stat` / `attachment.write` 把快照写到调用者设备；证据、报告、产物按文件 id 分目录（`<attachment_root>/<issueId>/<fileId>/<name>`；还没有 `/submissions` 的旧 Server 用版本 id），描述附件继续用 item id，不能改旧路径或让已有副本失效。客户端不自己下载或写文件。大文件在同一设备且 hash、大小未变时给原路径，否则每个文件显示 unavailable，不让其余输出失败。Server 一侧见 Server API「读命令的文件投递」。

## 评论的命令

| 命令 | 内容 |
|---|---|
| `comments [--issue N]` | `GET {prefix}/comments`，旧到新。一条一段：`<时间> <作者>[, when cancelling / when shelving]:`，下一行起是原文（末尾没有换行才补一个），段间空一行。没有评论输出 `No comments.` |
| `comment --issue N --text <text>` | `POST /agent/v1/issues/N/comments`，JSON 正文 `{ text }`，文字原样不裁剪；会话内成功输出 `Comment added to #N.`，`--json` 打印 `{ comment }` 里的那条 |

- 作者：`you`、`客户端「名字」`，或 `agent in #12, session #3 "执行"`；会话已删（`sessionIndex` 为 null）时写 `agent in #12, session "执行"`。例：`2026-11-09T01:00:00Z agent in #12, session #3 "执行":`。
- `vibench issue` 的 `comments` 大于 0 时多一行 `Comments: N — vibench comments --issue N`；0 或旧 Server 没有这个字段时不显示。
- `--text` 只属于 `comment`，`--issue` 对 `comment` 必填。以 `--` 开头的文字要写成 `--text=...`（参数解析的现有规则：下一个以 `--` 开头的词不算值）。检查在 `args.ts` 的 `parseComment`，错误退出码 2。
- 客户端评论沿用同一路径，凭 Bearer 令牌和项目头写入。项目目录外用 `--project` 指定项目。写评论需要「读 + 创建」或以上权限。成功时文本输出列出所选项目、Issue 序号和这条评论的 `author.name`；`--json` 原样打印评论对象。
- Server 的错误原样报：`invalid_request`（空白或超过 8192 字符，本地只查空白）、`comment_not_allowed`（不是做事类会话，例如 Reporter）、`issue_not_found`。
- 旧 Server 没有这两条路由，回它自己的 404 `not_found`，报「Server 版本较旧」，不用 `legacy.ts`。旧命令行不认识 `comment`、`comments`、`--text` 时走「自我升级」的「参数读不懂时先问版本」。
- 测试：`test/commands.test.ts`（输出、正文、本地拒绝）、`test/reads.test.ts`（旧 Server、空列表）、`test/args.test.ts`；假 Server 记下 POST 的评论（`comments`），可用 `commentRefusal` 换成错误回答。

## 对旧 Server 的兼容

命令行可能比它连的 Server 新：不归它替换的二进制和没有 `VIBENCH_DEVICE_HOME` 的老会话（见「自我升级」）。读命令保持兼容旧 Server；旧写命令无论 Server 版本都在本地停用。

- **缺接口**：旧 Server 没有的接口返回它自己的 404（`not_found`，「接口不存在」，`client.ts` 的 `missingRoute`），CLI 报「Server 版本较旧」。Server 的业务 404 不用这句话，所以两者分得开。
- **改名的读接口回退一层**（0.12.0 起，代码集中在 `src/legacy.ts`）：命令或接口改名时，新命令行先请求新路由；收到「接口不存在」才改请求旧路由，再把旧字段名换成新的，文本和 `--json` 都按新形状输出。只退一步：旧路由也不存在就报「Server 版本较旧」；旧 Server 自己的业务错误（例如「没有第 9 版」）原样报，不再试别的。旧命令名留作隐藏别名（`parseArgs` 认它，`USAGE` 不写），因为进行中的会话说明和保存过的提示词里写的是旧命令。
- **现在用到回退的**：`submission` 在新路由 `/submissions/:kind?number=` 「接口不存在」时改请求 `/records/:kind?version=`（提交之前、API 27 的 Server），`round` 当 `number`、`batches` 当 `submissions`；`artifacts`、`artifact` 的版本缺 `submissionTitle` 时读 `batchTitle`。现在的 Server 没有 `/records`：0.12 之前的命令行连上它收到 404，按自我升级换成新版本再重跑。
- **`record` 是隐藏别名**：`record verification|review [--version N]` 解析成 `submission verification|review [--number N]`，请求和输出完全相同，`--help` 里没有它（`test/reads.test.ts` 守着）。别名和 `src/legacy.ts` 定在 2026-11-17 删掉（`kb/next-up.md`）。
- **`tree` 和验证方案**（0.28.0，API 72）：旧 Server 没有 `/tree`，回它自己的 404，报「Server 版本较旧」，不用 `legacy.ts`。`legacy.ts` 的 `fromRecord` 给回退到 `/records` 的结果补 `verificationPlan: null`（plan「CLI 入口」），`--json` 总有这个键（`test/reads.test.ts` 守着）。直接读 `/submissions` 的 API 72 之前的 Server 不带这个字段，原样打印；文本输出不显示那一节，和 null 相同（`test/tree.test.ts` 守着）。
- **共享安装的兼容测试**：`test/reads.test.ts` 的旧 Server 关闭新路由、session 不带事实，仍验证 issue、plan、session、Reporter report；不得因新命令而为旧命令增加强制的新接口依赖。

## 版本从哪里来

- 二进制的版本是它旁边的 `<二进制>.version`（0.16.0 起，P3a spec T3，`src/version.ts`）。不带 `--version` 打的本地发布包是 `<被构建的提交里 package.json 的 version>-local.<UTC yyyymmddHHMM>`（`deploy/release/build.ts`）。
- Server 给的版本（每个 `/agent/v1` 响应和 `/cli/download` 的 `X-Vibench-Cli-Version`）：dev 的 Server 运行时读 `apps/cli/package.json`；安装版的 Server 读 `VIBENCH_VERSION`，启动器从发布包的 `release.json` 取（`src/admin/config.ts` 的 `serverEnv`）。
- Dispatcher 的 `apps/dispatcher/src/version.ts` 是同一套规则，各写一份。

## 自我升级

`src/update.ts`，入口在 `main.ts` 的 `upgrade` 和 `readArguments`。

- **只在编译出的二进制里做**（`import.meta.dirname` 以 `/$bunfs/` 开头，`version.ts` 的 `COMPILED`），源码模式不升级。编译后 `process.argv` 是 `["bun", "/$bunfs/root/vibench", ...参数]`，`process.execPath` 是二进制本身的路径。Bun 1.4.2 有 `process.execve`，类型上是可选的。
- **跟主机同版本**（0.16.0 起，P3a spec T2，`differs`）：响应头 `X-Vibench-Cli-Version` 是一个版本、并且和自己的不同就替换，升和降都算（回滚、换通道之后主机的版本会变小）。0.15.x 的命令行只认纯数字 `x.y.z`、只升不降，看到带预发布号的版本不升级、照旧能用。
- **只替换本会话所在设备的命令行**（0.16.0 起，KI-94，`ownership`）：Dispatcher 给每个会话设 `VIBENCH_DEVICE_HOME`（它自己的根目录，`apps/dispatcher/src/agents/environment.ts`）。只有这个二进制就是 `<VIBENCH_DEVICE_HOME>/bin/vibench` 时才替换（比较目录项：两边的目录按真实路径展开，文件名照原样；不展开文件本身，macOS 对有多个硬链接的文件做 realpath 可能给出其中任何一个名字）。
  - 是别的根目录的命令行（dev 或 stack 的会话手写了 live 的 `~/.vibench/bin/vibench`），或者不在任何根目录的 `bin/` 下：读命令照常，不替换，Server 版本不同时在标准错误写一行「`<路径>` 不是这个会话所在设备的命令行（`<设备的命令行>`），不替换它（Server 的版本是 X）；请用会话说明里的路径」，退出码照常。
  - 会话里没有 `VIBENCH_DEVICE_HOME`（启动它的 Dispatcher 比 0.16.0 的命令行旧）：同样不替换，什么都不说。理由：没有这个变量就分不出二进制属于哪个根目录，替换是改别人的文件，宁可不做；主设备上命令行由升级或安装和 Dispatcher 一起换，Dispatcher 一重启会话就都有这个变量；子设备的旧 Dispatcher 只在协议版本变了时自我更新，在那之前它的会话里命令行停在当时的版本、读命令照常。
  - 这两种情况下参数读不懂时也不问版本（不替换就问了也没用），照原样报用法错误。
  - 拦的是替换这一步：防误操作，不是权限边界（`env` 改一下变量就能绕过）。0.16.0 之前的二进制没有这条规则，它被手写路径运行时仍按旧规则只升不降。
- **下载、核对、替换**（`installUpdate`）：下载 `/cli/download/<平台>`（规则在 `@vibench/protocol/device-download`，见 `kb/docs/dispatcher-protocol.md`「版本预检与自动升级」；整个下载另有 120 秒的上限，因为 Agent 的命令在等它），核对 `X-Vibench-Sha256`，在同一目录写临时文件、`chmod 0755`，把下载响应头 `X-Vibench-Cli-Version` 写成 `<临时文件>.version`，运行它的 `--version`：必须**等于** Agent 接口响应头里的版本才替换（Server 的两个回答不一致、或者旧二进制不读版本文件而编译时的版本不对，都不替换）。先 `rename` 二进制，再 `rename` 版本文件到 `<二进制>.version`（中途崩溃只会让版本文件偏旧，下次多下载一次，不会偏新）。下载响应没有版本头（0.16.0 之前的 Server）时，只要二进制自己报的版本等于 Agent 接口的头也装上，版本文件写成这个版本，盖掉旧的。读命令再以 `process.execve` 用原参数重新执行（丢弃本次响应）；`report` 不重新执行，保留本次响应。
- **退避**：每次尝试先在二进制旁边记下 `.vibench-update.json`（Server 的版本号和时间），没装上就留着：同一个 Server 版本 10 分钟内不再下载（约 75 MB，0.33.0 起含 Server，0.33.1 起是字节码），重新执行的二进制也不会再下载。装上了就删掉它；它只是退避记录，可以手动删。
- **失败不影响命令**：继续用旧版本输出结果，在标准错误里说一句，退出码照常。sha256 对不上时这句带上收到的字节数、算出的哈希和 Server 给的哈希（0.18.0 起，KI-125），用来分辨下载被截断还是内容不同。
- **参数读不懂时先问版本**（0.15.0 起，KI-100，`readArguments`）：新命令、新选项在旧版本里是用法错误，不发请求就退出，以前要等 Agent 碰巧跑一个读命令才升级。现在编译出的二进制解析参数失败（任何退出码 2 的用法错误）、三个会话变量都在、并且归本会话替换时，先 `GET /agent/v1/issues`，只读响应头 `X-Vibench-Cli-Version`（Server 的每个 `/agent/v1` 响应都带，401、404 也带，状态码不看），限时 3 秒（`client.ts` 的 `VERSION_CHECK_TIMEOUT_MS`）。版本不同就照上面替换，以原参数重新执行，`report` 也重跑：解析失败时还没发过请求，所以只交一次。新版本仍读不懂时它自己再问一次：它已经是 Server 的版本，不会再下载，所以最多重跑一次。源码模式、没有会话变量、不归本会话替换、Server 的版本和自己相同、连不上或 3 秒没回应：照原样报用法错误，取版本的失败不另说。`--help` 和停用命令不经过这里。只对 0.15.0 及以后的版本有效：更旧的版本仍要先跑一次别的命令才会升级。
- **测试**：`test/update.test.ts`；编译产物的在 `test/binary.test.ts`，其中「arguments only a newer version knows」里较新的版本是测试里复制源码、教它认识 `next-command` 和 `--next-option` 后编译的。升级不核对签名（下载的是主机装的那份）。

- **代理**：请求主机一律不走代理；主机回跳转时，去 GitHub 的那几跳用启动时环境里的代理和 `NO_PROXY`（`client.ts` 的 `throughProxy`），完了再恢复不走代理。

## 只能当设备的机器

不是 Apple 芯片 Mac 的机器（现在是 Intel Mac 和 Linux）只能作为设备接入。`main.ts` 最先问 `src/host-refusal.ts`：管理命令和隐藏入口在那里一律退出 1，说明主机要装在哪、这台机器怎么接入，不加载 `src/admin/`。会话里的命令和客户端命令照常。`--help` 不列被拒绝的命令。测试在 `test/platforms.test.ts`，用 preload 换掉 `process.platform`。

## 手动安装

- `pnpm install-local` 先编译，再把 `dist/vibench` 装到 Vibench 根目录的 `bin/vibench`，打印装上的版本。根目录取 `VIBENCH_HOME`（绝对路径或 `~/` 开头），没设时是 `~/.vibench.dev`，即 dev 会话用的那份；会替换已有文件。
- 根目录是正式的 `~/.vibench`（经符号链接指过去也算）就拒绝，退出码 1，什么都不写：那一份归安装版的 `install.sh` 和 `vibench upgrade` 管。
- **版本文件跟着源走**：源旁边有 `<源>.version` 就一起装上，没有就删掉目标旁边旧的那份（自我升级留下的），装上的二进制报的就是源报的版本。
- **安装逻辑**是 `scripts/install.ts` 的 `installLocal(source, { home })`：先过 `@vibench/home` 的守卫（`assertHomeAllowed`），正式目录始终拒绝，再原子替换开发用的二进制。
- `install.ts` 独立核对源程序的语义化版本；版本文件与二进制一起安装。
- **测试**（`test/install.test.ts`、`binary.test.ts` 的 `install-local`）：`installLocal` 的单元测试把临时目录当作正式目录传进去（`production`）；进程级测试指向真实的正式目录时用不存在的源文件，守卫坏了也写不进去。

## 管理命令

0.17.0 加入（P3a spec T4、C3–C5、D1）。名单在 `src/admin/commands.ts`：`setup`、`status`、`open`、`diagnostics`、`upgrade`、`rollback`、`pair-link`、`user`、`relay`、`direct`、`logs`、`service`、`config`、`uninstall`、`dir`、`service-run`（launchd 用），运维 `import-issues`、`stop-session`、`remove-verification`、`import-dev`、`sync-dev`。

`src/admin/` 各文件：`home.ts`（根目录）、`config.ts`（`config.toml`）、`manifest.ts`、`launchd.ts`（plist、`launchctl`）、`launcher.ts`（`service-run`）是地基；`context.ts`（`AdminContext`）、`io.ts`（问答、确认）、`package.ts`（解包、核对）、`devices.ts`（包旁边的设备程序）、`state.ts`（`run/state.json`、`run/upgrade.json`、`current`/`previous`、锁）、`upgrade.ts`（停服务以后的升级事务、回滚、恢复、清理）、`prepare.ts`（解包、核对、演练、磁盘）、`download.ts`、`obtain.ts`（下载并检查成一份可以装的）、`staged.ts`（`versions/.ready/` 和 `.incoming-*`）、`progress.ts`（`run/update.json`）、`updater.ts`（后台更新程序）、`update-entry.ts`（隐藏入口 `__update`）、`upgrade-command.ts`（终端和会话里的 `upgrade`）、`device-store.ts`（本机设备库的副本和换回）、`underway.ts`（`service-run` 看到升级标记时等、开始恢复还是照常启动）、`recovery.ts`（另起进程恢复、能不能启动的核对）、`signature.ts`、`portless.ts`、`services.ts`（起停和健康检查）、`node-admin.ts`、`owner.ts`（owner socket）、`setup.ts`、`status.ts`、`open.ts`（在浏览器里打开本机网页，`setup` 也用它）、`unattended.ts`、`ops.ts`（user、relay、logs、service、运维）、`config-command.ts`（含 D1 的 `devices.bind` 检查）、`uninstall.ts`。

- **会话内的管理命令**（C5）：`main.ts` 动态加载管理命令之前用 `allowedInSession` 检查完整参数。只允许帮助、`status [--json]` 和 `sessionUpgradeSource` 认出的显式升级。升级由 `sessionUpgrade` 交给后台更新程序，它注册不上时另起一个独立进程组执行（`detachedUpgrade`），详见 [升级与回滚](deployment.md#升级与回滚)。`test/admin/refusal.test.ts`、`binary.test.ts` 守着。
- **互斥和中断**：`withLock` 的锁，pid 已不在的自动接管。`run/upgrade.json` 在时照常的只读命令（`cli.ts` 的 `readsOnly`）是 `status`、`open`、`logs`、`dir`、`config get|list`、`relay status`、`direct status`、`service status`、`pair-link`。
- **谁拿着锁**（`packages/home` 的 `lockHolder`，`withLock`、`service-run` 和 Server 共用）：锁文件里的 pid 活着、并且那个进程不比锁文件晚启动，才算有人拿着。断电重启后旧 pid 可能已经是别的进程。
- **中断后的恢复**（[transaction.md](../plans/2026-12-23-in-app-update/transaction.md) T5、T7–T9）：判断都在 `underway.ts` 的 `ChangeWatch`。
  - 标记在、锁有人拿、阶段是 `starting`：给 Server 传 `VIBENCH_HELD_BY`、`VIBENCH_LOCAL_DISPATCHER_ID`，它在标记删掉之前不开门。其他阶段：等。
  - 标记在、锁没人拿：`service-run server` 用 `recoverInBackground` 叫后台更新程序来退回；要退回的版本没有它（`__update probe` 不认识）时，`recovery.ts` 另起一个进程组运行 `upgrade --recover`（`bootout` 停掉 `service-run` 时杀不到它）。一次运行最多起一次。`service-run dispatcher` 只等。
  - 恢复进程拿到锁以后自己判断要不要退回。次数、失败时间和原因在标记的 `recovery` 里：被杀可以再试，最多 3 次；换不回来就写 `failedAt`，此后不再自动试，`service-run` 照常启动，启动前用 `startProblem` 核对库不比程序新。
  - 恢复进程的环境是白名单（`recovery.ts` 的 `ENV`），`VIBENCH_LAUNCHCTL` 必须在里面：漏掉它，临时主机的恢复会在认主之前报错停下。
- **后台更新程序**（[updater.md](../plans/2026-12-23-in-app-update/updater.md)，`updater.ts`）：
  - `__update start download|restart --expect <版本>` 登记任务后就退出，打印一行 JSON；`__update cancel` 同样；`__update run <做什么> <编号>` 只由 launchd 运行。`__update get release`、`get devices <版本> <平台>` 替 Server 取公开版本的两个小文件，不拿锁、不写文件，更新进行中也能运行；回答里只有走法的名字和退出码，不带 curl 的原话，因为代理地址写错时原话里可能有密码。会话里都拒绝。根目录一定由 `VIBENCH_HOME` 给。
  - **联网的走法只有 `download.ts` 的 `routesTo` 一份**：检查、下载、终端升级都用它，新加一处联网也从它取。有没有这个文件看 HTTP 状态码，不看 curl 的退出码：HTTP/2 的 404 退出码是 56，HTTP/1.1 的是 22，代理自己答 404 时状态码是 0。
  - 要做什么写在 `run/update.json` 的 `request` 里，不经命令行参数，因为里面可能有带密码的代理地址。`request` 只有 CLI 读。
  - 任务运行 `versions/<旧>/bin/vibench`：`bin/` 中途会被换掉，被杀后重新启动的必须是同一份程序。
  - **做完一律以 0 退出**，失败也是：plist 是 `KeepAlive.SuccessfulExit=false`，只有被杀才会重新启动。重新启动时看到 `run/update.json` 里已经有 `pid`，就只收拾现场。
  - **能不能取消只有一个分界**：`decide()` 用 `link(2)` 抢 `run/update-<编号>.decided`，更新程序和取消谁先写谁算，所以两边同时来也不会各做一半。
  - 任务退出后仍登记在 launchd 里（已加载、没有运行），下一次 `start` 和卸载时 `bootout`。
  - 子进程和 plist 的环境只有 `HOME`、`PATH`、`VIBENCH_HOME`，临时主机另有 `VIBENCH_LAUNCHCTL`；漏掉它就会去找真的 launchd。
- **进度的写入顺序**：`run/state.json` → 进度写 `succeeded` → 清标记。标记一清 Server 就开门，网页连上时要已经读得到结果。换回时等旧版本确认正常才写 `failed`；换不回去时先写好 `stuck` 再启动服务。
- **给用户看的失败原因只有一份**（`packages/home` 的 `failureMessage`），和 `pages.md`「没成功」那张表逐条对照，`test/admin/updater.test.ts` 守着。
- **`revert` 最后才换程序**：设备库 → Server 库 → 程序。中途停下时留着的是新程序，两个库它都认识。升级和回滚都先写标记再动文件，任何一步被杀，从头再做一遍结果相同。
- **退回不认冒号的旧版时换回配置文件的写法**（`config-notation.ts`）：旧版认不认，看它的 `server/drizzle/` 里有没有 `coordinator_config_colon` 这条迁移。两处都在标记还在、旧版还没开门的时候做，被杀了下一次恢复会接着做：回滚在 `finish` 里、记进历史之后，`recoverLocked` 里「已经做完」的那一支也做；恢复在 `revert` 里、换回程序之后、删新版目录之前。不能早于换程序：中途失败会接着用新版，它记着文件已经换完，不会再换。项目的名单在换回库之前用新版的 db-tools 读。读文件另起 `/bin/cat`，5 秒没读到就不等了，系统的授权弹窗没人点时不会卡住。换不了只列出来，不影响结果。
- **碰库的事交给版本自己的程序**（T4、T5，不在管理命令的进程里开库）：快照、迁移条数、迁移演练经 `dbTools(ctx, <版本目录>)`，当前版本和新包各跑各的。版本目录没有 `node/`（0.33.0 起的包，[Server 迁到 Bun](../plans/2026-12-07-runtime-layering/server-on-bun.md)）就跑它的 `bin/vibench __db-tools <子命令和参数>`；有就用它的 Node 跑 `server/cli/db-tools.mjs`，两者参数、输出和退出码相同，环境都只有 `HOME PATH TMPDIR`。`user`、`relay`、运维命令是当前版本的 `bin/vibench __server-cli <脚本>`（`node-admin.ts` 的 `runServerScript`；带 `node/` 的版本仍是它的 `server/cli/*.mjs`），环境和 `service-run` 给 Server 的相同。带 Node 的两条分支留到可回滚的版本里不再有带 `node/` 的。
- **新包里不能有任何 `node/` 条目**：旧版本的 `vibench` 见到 `<版本目录>/node` 就用它跑 db-tools（0.32.3 过渡版的分流规则）。
- **测试用的坏包**：`build.json` 带 `testOnly` 的包只在 `VIBENCH_ALLOW_TEST_PACKAGE=1` 时接受，并打印醒目的警告。
- **包的核对是 `deploy/release/manifest.ts` 的副本**（`package.ts` 的 `parseBuild`、`parseRelease`、`contentIdOf`、`checkTree`）：`binary.test.ts` 只复制 `src/` 去编译，引不到 `deploy/`。改了那边的格式要同步改这边，`test/admin/package.test.ts` 最后一条核对两边一致。`devices.ts` 对 `devices.json` 的检查同样是 `deploy/release/devices.ts` 的副本，由 `test/admin/devices.test.ts` 核对；它不认平台名单，新平台的包旧命令行也能带进来。

### 卸载

`cli.ts` 先检查参数，再按实际二进制位置定位安装，单独分派到 `uninstall.ts`。会话内只允许帮助。预览和取消都不调用 `withLock`，避免创建 `run/`。普通卸载和旧清数据模式沿用原来的确认方式。彻底卸载逐项询问可选操作，最后在真实终端输入 `uninstall`。有中断升级标记时可预览，执行前须先恢复。退出码 0 表示预览或卸载完成，1 包括拒绝、取消和部分失败。

- `uninstall-root.ts` 核对账号、规范路径、二进制、主机版本链接和两份清单。独立子设备要有 Dispatcher 配置和匹配的自启任务文件。按顶层条目清理，链接只删链接，遇到挂载点停止。保留数据时先复制配置，最后按实际文件报告。管理锁用 Darwin 的 `O_EXLOCK`，兼容旧版的 pid 检查，释放前比对设备号和 inode。
- `uninstall-services.ts` 同时核对 plist 和 `launchctl print` 的路径、程序、参数、HOME 与安装根。锁内复核，先等 Dispatcher 退出，再等 Server 退出。等待输入、审批和后台任务中的会话与其他会话一样会中止。超时即失败，晚到的退出不触发删除。重试时重新检查。子设备只卸载 Dispatcher，避免持久禁用导致其安装脚本无法再次 bootstrap。
- `uninstall-shared.ts` 只清理与安装脚本完全匹配的一组相邻行和 Dispatcher 写入的完整受限 SSH 行。终端文件指向仓库时，展示目标并取得单独同意，保留链接。按真实路径去重，改写前复核文件身份和内容，保留权限和扩展属性。全局偏好、所有主机的本地登录和 App 系统授权独立选择。登录清理与 `login.ts` 共用排他锁。选中动作失败保留程序，已完成的动作不回滚。
- `test/admin/uninstall*.test.ts` 用安装脚本原片段做 PATH 对照，固定种子核对无关字节不变。编译版由 `binary.test.ts` 在隔离 HOME 和假 launchctl 下测，检查替身也必须使用专用目录。

### 私下诊断

`vibench diagnostics [--events]` 在 Agent 会话外运行。检查后只复制两条标记之间的文本，和网页摘要一起交给维护者。命令不写文件、不上传、不操作剪贴板。摘要可能暴露使用时间、设备数和授权状况，不适合公开。

- `runAdmin` 在通用参数解析和升级中断警告之前分派。只接受可选的一个 `--events`，用法错误和完全取不到摘要都退出 1，标准错误只给固定提示。部分结果退出 0。整个输出含提示最多 8 KiB，超出时整行舍弃并注明。
- `admin/diagnostics.ts` 使用 `adminHome`，允许 `current` 丢失。逐项读取发布版本的三段数字、升级或回滚阶段、两项服务的加载和运行状态与自动重启次数。只查一次本机 owner socket 的 `server_status`（1.5 秒），从返回值取监听、本机在线和就绪状态、其他设备在线数，以及完全磁盘访问、辅助功能和屏幕录制三项中的缺失项。不会请求设备重新检查授权。未知状态不算拒绝，未完成的升级标记也可能来自正在进行的升级。
- `admin/diagnostic-events.ts` 仅在显式选择后读取 `logs/server.log`、`logs/dispatcher.log`。每份只读末尾 256 KiB，排除符号链接与特殊文件，核对打开前后文件身份，不追轮转文件。舍弃边界残行、超过 16 KiB 的行和无效时间，按启动器外层 UTC 时间取最近 10 分钟。日志不足、读取失败和没识别到事件分别说明。
- 两个写入方的警告都带启动器的 `ERR` 前缀。Server 只认 JSON 顶层 `warn` 的设备连接超时和无对应请求的结果。Dispatcher 只认内层时间、`WARN`、完整消息和可选 JSON 字段，归为设备握手超时、设备连接断开、连接已断导致结果未送出。以距生成时间的分钟数、服务、类别合并计数，只留最近 20 组。主机事件可能来自其他项目，不能据此判断某条消息的送达结果。

### Server 的入口（`__server`、`__db-tools`、`__server-cli`）

0.33.0 起 Server 编进 `bin/vibench`（[server-on-bun](../plans/2026-12-07-runtime-layering/server-on-bun.md) B6 的 C；Dispatcher 仍是 `bin/vibench-dispatcher`），包里没有 Node。四个隐藏入口不进任何用法，只给 `service-run`、升级、`install.sh` 和发布用（`src/entries.ts`）：

| 入口 | 跑什么 | 谁调用 |
|---|---|---|
| `__server` | `apps/server/src/main.ts` | `service-run server`（`launcher.ts` 的 `childCommand`：`current/bin/vibench __server`） |
| `__db-tools <子命令> …` | `apps/server/src/cli/db-tools.ts`，约定见 rl-p4-bridge（私有归档 2026-12-07-rl-p4-bridge.md）「`__db-tools` 约定」 | `dbTools`、`install.sh` 读迁移数 |
| `__server-cli <脚本> …` | `apps/server/src/cli/<脚本>.ts`：`relay`、`direct`、`set-user`、`session-stop`、`verification-remove`、`dev-to-live`、`smoke` | `ops.ts`、`direct.ts`，`smoke` 给 `deploy/release/verify.ts` |
| `__service-plist <server\|dispatcher>` | 不是 Server 的：打印这个版本的 plist，根目录、`HOME`、`PATH` 取环境变量 | `launchdServices.start` 写 plist 时，运行 `bin/vibench` 的这个入口；失败就用自己的写法 |

- **会话里拒绝**：`main.ts` 最先看第一个参数，是隐藏入口且在会话里（`inSession`）就以 `SESSION_REFUSAL` 退出 1，带 `--help` 也一样，不加载 Server 的任何代码。`test/entries.test.ts` 守着。
- **入口只做自己参数里的事**：不解析根目录、不读 `config.toml`、不套生产根目录守卫（升级时它从 `versions/.incoming-<pid>/bin/vibench` 运行）。`process.argv` 去掉入口自己的词后交给 Server 的模块，模块照原样读 `process.argv.slice(2)`；例外是 `__db-tools migrate-check` 先看系统版本，低于 macOS 15 就按 db-tools 的失败格式报 `macos_unsupported`，旧版的 `vibench upgrade` 靠它在停服务之前拒绝（`deployment.md`「系统要求」）；`verification-remove`、`dev-to-live` 只在 `import.meta.main` 时自己运行，这里调它们导出的函数。`__db-tools migrate-check` 不给 `--migrations` 时，默认目录在二进制里不存在，报 `usage`。
- **`import 'reflect-metadata'` 必须是 `main.ts` 的第一条语句**（M12）：拿掉它，编译出的 `__server` 启动就报 `tsyringe requires a reflect polyfill`（实测，`@simplewebauthn/server` → `@peculiar/x509` → `tsyringe`）。
- **`import('…' as string)`**：Bun 照样打包这个模块，tsc 不跟进去。Server 的源码由它自己的 tsconfig（Node 的类型）检查，命令行的 tsconfig 是 Bun 的类型，跟进去会报 6 处只是类型环境不同的错。测试里引 Server 的模块也用路径变量，不写字面量。
- **测试用的坏包在编译时注入**：`package.json` 的 `build` 带 `--define VIBENCH_TEST_BREAK=null`，`build:test-break` 带 `"server-start"`，此外完全相同（`test/build.test.ts` 守着）。打包器把 `null` 时的分支整段裁掉，正式的 `bin/vibench` 里没有这段代码，也不能被环境变量打开；从源码运行时这个名字没有定义，同样不走。
- **不读运行目录的 `.env`、`bunfig.toml`**：Bun 编出的程序默认会读（实测会把运行目录 `.env` 里的变量放进 `process.env`），`build` 带 `--no-compile-autoload-dotenv --no-compile-autoload-bunfig`。Server 在根目录运行，Agent 在项目目录里运行读命令，都不该被那里的文件改环境。
- **字节码**（0.33.1 起，`build` 带 `--bytecode --format=esm`；`--format=esm` 是因为有顶层 `await`，不写时编译报错）：Server 合进来后，不带字节码的读命令启动约 46 ms（只有命令行时约 17 ms），多出来的是启动时解析整个包，不是 `reflect-metadata`；带字节码约 11.5 ms（`--version`、`skill`、`help`、会话里的 `issue` 各 50 次交替跑的中位数）。代价是 `bin/vibench` 从 65.6 MB 到 74.9 MB，发布包下载多 4.9 MB。`binary.test.ts` 照 `build` 的选项编译，自我升级和重新执行都在字节码的二进制上测。Dispatcher 没加，理由见 `私有归档·2026-12-07-rl-p4-release.md`「补：字节码」。

### 升级核对签名

0.19.0 起（P19，`signature.ts`）。规则表见部署说明「升级与回滚」。

- 预检在「已有同名版本」之后、运行新包的 `bin/vibench --version` **之前**，经 `ctx.system.signature(file)`（`codesign --verify --strict` 加 `codesign -dv --verbose=2`）读现在的 `<根目录>/bin/vibench` 和新包的两个程序。
- 比真实签名，不比 `build.json.signing`（那只是声明）；新包的两个程序校验不过、或者和自己的 `build.json.signing` 不一致（`null` 就必须是 ad-hoc），任何变量都不放行。
- 新包有团队时两个标识必须是 `dev.vibench.cli`、`dev.vibench.dispatcher`（designated requirement 里有标识），不论现在装的是什么。
- `VIBENCH_ALLOW_SIGNER_CHANGE=1` 只放行「签名者变了」（换团队、换成 ad-hoc、标识不对、读不出现在的签名），照 `VIBENCH_ALLOW_TEST_PACKAGE` 不写进 `--help`；`--force` 不放行。报错文字是 [live-switch spec](../plans/2026-11-13-release-install/live-switch.md)「3. P19：`vibench upgrade` 核对签名」定稿的，改之前读它。
- `rollback` 只在上一个版本的 `bin/vibench` 团队不同时提示一行（`rollbackNotice`），`upgrade --recover` 不看签名。
- `parseSignature` 是 `deploy/release/sign.ts` 的 `readSignature` 的副本（`src/` 不能 import `deploy/`），`test/admin/signature.test.ts` 用同一个假 codesign（`deploy/test/fake-codesign`）和真实的 `/usr/bin/true` 核对两边一致。
- 测试里 `fixedSystem()` 默认对每个文件答「有效的 ad-hoc」，所以假包的升级照常通过（打印「新旧都没签名」）；要别的签名就传 `signature: (file) => …`，新包的文件路径里有 `/versions/.incoming-`。真实 codesign 对假包的 shell 脚本会说 `code object is not signed at all`。

### Tailscale 直连

`direct on` 和 `direct off` 持有安装版管理锁。`direct status` 是只读命令。三条命令经当前版本的 `__server-cli direct` 操作 Server 的 owner socket，Server 离线时由它读取或清理已保存的配置。

`on` 先检查待用路径和端口，再用 Tailscale IP 建立 HTTPS 连接验证证书，Host 和 SNI 仍用主机的 `ts.net` 名字。这绕过了本机 DNS，并保留证书校验。收到任意 HTTP 状态码后才把地址交给 Server。失败时只尝试撤掉本次添加的转发。离开中转时先取已保存的地址，离开成功后才清理转发。

`test/admin/direct.test.ts` 让解释器运行同一份 `support/direct-tools.mjs`，并给每条用例提供各自的临时状态文件。它记录传给 Tailscale 和 Server 脚本的参数。证书重试注入请求、单调时钟和等待函数，DNS 也用替身。样本里的机器名、tailnet 和 IP 均为测试值。

### Portless

0.19.0 起（P20，`portless.ts`）。`portless alias` 遇到同名的 alias 会悄悄覆盖，所以 `setup`、启动器、`config set portless.name` 都先读 `portless list`（`NO_COLOR=1`）。

- Portless 0.15.8 没有机器可读的输出，`parseRoutes` 按行认 `https://<主机名>[:端口]  ->  localhost:<端口>  (alias|pid N)`，`No active routes.` 是空表，一行也认不出就返回 null（不猜）；升级 Portless 后核对 `test/admin/portless.test.ts` 的样本。
- `setup` 的默认名是 `vibench`（`DEFAULT_PORTLESS_NAME`）；被别的端口占着就问换个名字，`--yes` 跳过；查不了就跳过。都记 `run/setup.json`，不再问。
- 启动器（`prepareServer` 的 `registerPortless`）：查和登记共 3 秒（`PORTLESS_TIMEOUT_MS`）；被占、查不了都不登记，原因写进 `logs/server.log`，Server 照常启动。探针是 `Probes.portless(args, env, timeoutMs)`，没装时返回 null。
- `config set portless.name` 被占时照样设，只提示；`config import-live-env` 另写 live 的两个固定值 `portless.name = vibench-live`、`server.secure_cookie = true`。
- **Portless 的路由跟着 `HOME`**（`~/.portless`）：临时 `HOME` 里的 `portless list` 是空表。测试一律用假的：启动器的进程级测试用 `support/fake-tool`（`FAKE_PORTLESS_LIST` 是 `list` 的输出），`setup`、`config` 用 `fixedSystem` 的 `runs`，键是 `/usr/bin/env NO_COLOR=1 <portless> list`。

### `config.toml`

- 逐键规格在 `config.ts` 的 `KEYS`；值一律严格检查，错误一次报全且不带值。
- 不认识的键原样保留、只警告（回滚后旧版本照常启动），`config set` 拒绝不认识的键。
- 写入先检查再原子替换，0600。
- `list` 遮住 `secrets.*`、名字含 KEY/TOKEN/SECRET/PASSWORD/AUTH/CREDENTIAL 的 `agent_env`、URL 里的密码。
- Server 自己有默认值的键（`login_*`、`command_timeout_ms`、`auto_resume`、`idle_timeout_minutes`、`host.name`）不写进文件，只在设了时传。
- `dispatcher.claude_proxy` 是 `config` 命令里的伪键，读写 `dispatcher.toml`：不能 unset（要直连就设 `none`，写明是有意不用代理），没设时 `list` 显示「（没有设置，不走代理）」。同样的伪键还有 `dispatcher.agy_proxy`、`dispatcher.pi_proxy`、`dispatcher.codex_path`、`dispatcher.agy_path`、`dispatcher.pi_path`（`config-command.ts` 的 `dispatcherKeys`），这几个可以 unset。三个路径只检查写法（绝对路径或以 `~/` 开头），不检查文件；没设时 `list` 写自动查找的顺序（`pathFallbacks`）。

### `service-run` 与 LaunchAgent

- **`service-run`**（`launcher.ts`）：Server 是当前版本自己的（`childCommand`）：`current/bin/vibench __server`，带 `node/` 的版本是 `current/node/bin/node current/server/main.mjs`；Dispatcher 是 `bin/vibench-dispatcher --config dispatcher.toml`。退避规则同旧 live 形态（连续短命时 5、10、20…封顶 300 秒）；Dispatcher 等 `/healthz`（最多 `service.health_seconds`）和配了的 Claude 代理（最多 `service.proxy_wait_seconds`），超时都照常启动；环境是白名单（Server：`HOME USER LOGNAME PATH TMPDIR LANG LC_*` 加 `serverEnv()`；Dispatcher 再加 `SHELL SSH_AUTH_SOCK`、`agent_env`、非默认根目录时的 `VIBENCH_HOME`）；日志 `<ISO 时间> 行`、标准错误加 `ERR`、自己的话加 `vibench:`，10 MB 轮转、留 3 份旧的；SIGTERM/SIGINT 只转给子进程，ExitTimeOut 前 3 秒还没退就 SIGKILL；主动停止清掉退避。
- **LaunchAgent**：`launchdServices.start` 在 `bootstrap` 之前建 `logs/`（plist 的 `StandardOutPath` 在里面，`install.sh` 不建它；C6 用真会起进程的假 launchctl 查出来的）。plist 的 PATH 只有 `setup` 和 `service enable` 取当前终端的，`start` 和升级保留已有的。
- **真的 `launchctl` 只给账号自己的 `HOME` 用**（`launchd.ts` 的 `launchctlProgram`）：有 `VIBENCH_LAUNCHCTL` 就用它；没有，而 `HOME` 不是 `/usr/bin/id -P` 给的主目录，就抛错。launchd 的标签每个账号只有一份，不分 `HOME` 和根目录。Bun 的 `homedir()`、`userInfo().homedir` 都跟着 `HOME` 走，不能用来判断。
- **停、启之前先认主**（`services.ts` 的 `foreignJob`）：`launchctl print` 里的 plist 路径和程序都要属于这个根目录和 `HOME`。`launchdServices` 的 `start`、`stop`、`disable` 在写任何东西之前核对，`upgrade`、`rollback`、恢复一开始用 `requireOwnJobs` 核对两个。`status`、`service status`、`diagnostics` 遇到别的安装的任务，说明它是谁的，不当作自己的。
- 原因：2026-12-24 一个临时主机的自动恢复漏了替身，用真的 `launchctl` 停了 live。
- **健康检查用 `node:http`，不用 `fetch`**：Bun 的 `fetch` 对 127.0.0.1 也走代理变量（见「请求与输出」）。owner socket 用 `fetch` 的 `unix` 选项，`runAdmin` 先 `bypassProxy()`。

### 管理命令的测试

在 `test/admin/`，不碰真实 launchd、`~/.vibench`、`~/.vibench.dev`。

- `support/fake-package.ts` 造假发布包：真实的目录和两份清单，Server、db-tools、各脚本是 `support/package/` 里的 Node 小程序，两个二进制是 shell 脚本，库是 JSON。`node: false` 造不带 `node/` 的版本目录，它的 `bin/vibench` 替身把每次 `__db-tools` 记进 `FakePackage.calls`，`__server-cli <脚本>` 转给 `ops.mjs`（记下 `program`）。替身 `db-tools.mjs` 的输出形状由 `test/entries.test.ts` 对着真实的 `__db-tools` 核对。
- `support/context.ts` 的 `testContext()` 给临时根目录、预先写好的回答、假 `launchctl`、固定的 Mac 事实（`fixedSystem`），服务是真的 `service-run` 进程（`processServices`）；`support/host.ts` 的 `installedHost()` 是 setup 之后的样子。
- `VIBENCH_LAUNCHCTL` 指向 `support/fake-tool` 的符号链接，另起的进程也要给它，漏了会报错而不是去用真的；要测 plist 和 launchctl 的调用顺序时用真的 `launchdServices` 加这个假 launchctl，要测服务真的起来时用 `processServices`。
- 假包的程序经解释器运行（`testRuntime`）：每个新的可执行文件第一次运行都要等 XProtect 扫描。
- owner socket 的路径不能超过 104 字节，`installedHost()` 的根目录要短。
- **升级、回滚、恢复的新用例写在 `support/instant.ts` 的主机上**：服务、`launchctl` 和 db-tools 都在测试进程里，一条约 0.1 秒，起真的进程要几秒。`instantInstalled()` 的参数和 `installedHost()` 一样；`instantHost()` 复制一份装好的根目录，给要走遍每个中断点的测试用。要看跑的是哪个版本的 db-tools、或者它说了什么，加 `ownDbTools: true`。
- 主机的目录用 `support/instant.ts` 的 `hostFolders()` 取，每条用例结束就删：攒到文件末尾一次删几千个文件，磁盘忙时会超过钩子的 5 秒。只给逐个跑的文件用，并行的用例还在用自己的目录。
- 真的 `service-run` 只留三条：成功升级、Server 起不来后退回（`upgrade.test.ts`）、中断后恢复（`rollback.test.ts`）。它们在两种主机上各跑一次，核对替身和真的一致；服务的环境变量只有真的那边能看。
- 只要 launchd 里列着任务、不用真的跑起来时，用 `support/listed-launchd.ts`：假 `launchctl` 每次 `bootstrap` 要起十来个进程。两者的回答由 `launchd.test.ts` 核对。
- 真进程的用例并行跑，失败用 `failureOf()` 取，不写 `expect(还没结束的 promise).rejects`：Bun 会丢掉别的用例的子进程通知（`apps/dispatcher/AGENTS.md`）。
- 进程级信号测试经 `support/service-run-entry.ts`；在真实 launchd 上做探针只能用 `dev.vibench.p3a-probe.*` 标签，用完 bootout 并删 plist。
- Bun 在 `$HOME/Library/Caches/bun` 写转译缓存，要数临时 HOME 里有什么，就给子进程设 `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`（`refusal.test.ts`）。
