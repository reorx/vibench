# CLI（`vibench`）

一个用 Bun 编译的二进制，有三种用途（0.33.0 起还装着 Server，见「Server 的入口」）：

- **会话里**：Agent 凭 Server 启动会话时注入的三个环境变量，直接调用 Server 的 `/agent/v1`，读本项目的 Issue（默认是这条会话所属的那个，也能按序号读别的）。Reporter 的 `report` 先暂存，正常结束回合后生效。做事会话可用 `comment` 给本项目任一 Issue 留评论，也可经 `/api` 用 `issue create` 建本项目草稿。
- **会话外的命令行客户端**：在主机或其他可直连主机的设备上运行 `login`，经 Web 批准后读概况、项目和任意项目的 Issue，按权限创建草稿、启动和写评论。
- **安装版运维**：安装版的管理命令（`setup`、`status`、`upgrade`、`rollback`、`service`、`config`…），代码在 `src/admin/`，会话里只放行 `status [--json]`、帮助和显式确认的发布包升级。

它装在每台设备 Vibench 根目录的 `bin/vibench`（`VIBENCH_HOME`，默认 `~/.vibench`；dev 是 `~/.vibench.dev`，`pnpm stack` 是临时目录），会话说明给出这个路径、直接使用的命令和按需查阅用法的入口。

本文只留在这个目录里做任何改动都要守的规则。其余在这几处：

- `kb/docs/cli-internals.md`（下面写作「实现说明」）：各部分的实现细节、和旧版本的兼容、测试写法。改哪一块，先读那里对应的一节。
- `kb/docs/server-api.md`「Agent 命令行」：`/agent/v1` 的接口、回报的校验、文件投递、下载。返回和回报清单的类型在 `packages/http/src/agent.ts`。
- `kb/docs/deployment.md`「Tailscale 直连」：改安装版的 `direct` 或 `relay leave` 之前读。
- `kb/docs/deployment.md`「安装版」：管理命令对用户的行为（setup、升级与回滚、后台服务、配置）。改管理命令的行为，同一个提交里改它。
- 设计：[Reporter 一期 spec](../../kb/plans/2026-11-07-reporter/reporter-handoff.md)、管理命令的 [P3a spec](../../kb/plans/2026-11-13-release-install/release-package.md)。

## 这个目录用 Bun，不用 Node

`perf` 在 `src/perf/`，会话内外都可用，独立于管理命令分发。只读本机，报告写当前目录。只输出统计和登记过的名称，不要透传原始日志、会话信息或异常。见 [性能排查](../../kb/docs/performance.md)。

和 Dispatcher 一样：开发、测试、编译都在 Bun 上，`package.json` 的脚本都经过 `mise exec --`，类型用 `@types/bun`。依赖只用 `pnpm add` 装，不要 `bun add`、`bun install`。原因见 `apps/dispatcher/AGENTS.md`「这个目录用 Bun，不用 Node」。

| 命令（在本目录） | 做什么 |
|---|---|
| `pnpm test` | 全部测试，只跑一个文件用 `pnpm test test/<文件>`。`binary.test.ts` 照 `build` 的选项（字节码、define）编译几个二进制到系统临时目录（每个约 75 MB），用完删掉；根目录的 `pnpm test --changed` 只在改到它守的文件时跑它（`scripts/test-run.ts` 的 `BINARY`）。 |
| `pnpm typecheck` | 类型检查。 |
| `pnpm build` | 编译到 `dist/vibench`，dev 的 Server 发给设备的就是它（`/cli/download/darwin-arm64`）。`build:darwin-x64`、`build:linux-x64`、`build:linux-arm64` 编译到 `dist/<平台>/vibench`，除了目标平台和 `build` 一字不差（`test/build.test.ts`）；`darwin-x64` 的签名是失效的，重新签名后才能运行。`build:test-break` 只给 `pnpm release build --test-break server-start` 用：编出的 `__server` 一启动就退出 1。 |
| `pnpm install-local` | 先编译，再装到 `<VIBENCH_HOME>/bin/vibench`，替换已有文件；没设 `VIBENCH_HOME` 时是 `~/.vibench.dev`，即 dev 会话用的那份。根目录是正式的 `~/.vibench` 就拒绝。**会写真实的 `~/.vibench.dev`，开发任务和测试不要运行它**；测试用 `bun scripts/install-local.ts <二进制>` 加临时的 `HOME` 或 `VIBENCH_HOME`。见实现说明「手动安装」。 |
| `mise exec -- bun src/main.ts <命令>` | 从源码运行。源码模式不会自我升级。 |

## 版本号

- **每次改 CLI 都要升版本号**（`package.json` 的 `version`，开发里的唯一来源，编译时打进二进制）。设备只在 Server 的版本和自己的不同时才下载，没升版本号的改动到不了已经装好的设备。
- **升了之后，Server 发的二进制也要重新编译**：dev 运行 `pnpm --filter @vibench/cli build`；安装版在打发布包时编译。忘了编译时，设备会下载到旧的二进制，并按 Server 的头把它标成新版本号（版本只看版本文件，认不出没重新编译），直到下一次升版本号并编译；不会反复下载。
- **二进制的版本是它旁边的 `<二进制>.version`**（`src/version.ts`）：一行语义化版本，可带预发布号（本地发布包是 `0.18.0-local.202611140130` 这样）。没有这个文件、或者里面不是一个版本时，用编译时打进去的那个（开发、测试、老安装）。发布包提升通道时二进制一个字节不变，只换这个文件。
- **读命令兼容旧 Server**：命令行可能比它连的 Server 新（不归它替换的二进制、老会话）。旧 Server 没有的接口返回它自己的 404（`not_found`，「接口不存在」），CLI 报「Server 版本较旧」；新增命令照这个规则处理，不为旧命令增加强制的新接口依赖。`test/reads.test.ts` 的旧 Server 守着。
- **改名的读接口回退一层**（`src/legacy.ts`）：先请求新路由，收到「接口不存在」才请求旧路由，把旧字段名换成新的，输出按新形状；只退一步，旧 Server 的业务错误原样报。旧命令名留作隐藏别名（`parseArgs` 认，`USAGE` 不写）。现在只有 `submission`（旧 `record`）和 `artifacts`/`artifact` 用到，删除排在 `kb/next-up.md`。见实现说明「对旧 Server 的兼容」。

## 代码在哪里

| 文件 | 作用 |
|---|---|
| `src/main.ts` | 入口：管理命令先分走；然后解析参数、读环境变量、请求、需要时升级并重新执行、输出。只有这里处理错误：`CliError` 原样打到标准错误，以它的退出码结束。 |
| `src/args.ts` | 参数和 `--help`（`USAGE`）。读命令那几行由 `@vibench/prompts` 的 `READ_COMMANDS`、`READ_OTHER_ISSUE` 生成，与 `skill` 共用读命令表，存在 `help` 时用其完整文字（下载的 `--force` 只在 CLI 帮助里列出，`test/args.test.ts` 守着）；写命令和限制的说明写在这里。这里不发请求、不读文件。 |
| `src/client.ts` | 三个环境变量、直连不走代理、超时、Server 的错误怎么讲给 Agent。 |
| `src/render.ts` | 给 Agent 读的纯文本；`--json` 不经过这里。 |
| `src/create-issue.ts`、`src/attachments.ts` | 两种身份共用创建流程。图片先在本地检查完，依次上传成功后才建 Issue。 |
| `src/report-form.ts` | `report` 的文件检查、类型、SHA-256 和 multipart。 |
| `src/legacy.ts` | 对旧 Server 的回退：旧路由、旧字段名。 |
| `src/version.ts`、`src/update.ts` | 版本（「版本号」）和自我升级（「自我升级」）。 |
| `src/host-refusal.ts`、`src/flock.ts` | 只能当设备的机器（Linux）上拒绝管理主机的命令；Linux 的文件锁。 |
| `src/admin/commands.ts` | 管理命令、隐藏入口的名单和会话内拒绝。小而静态，`main.ts` 静态引用的只有它。 |
| `src/entries.ts` | 隐藏入口 `__server`、`__db-tools`、`__server-cli`：跑 `apps/server` 的模块（「Server 的入口」）；`__service-plist` 打印这个版本的 plist。 |
| `src/admin/cli.ts` | 管理命令的入口（`runAdmin`）：参数、根目录、建 `AdminContext`、锁、升级中断时拒绝改动；`ADMIN_USAGE`、`OPS_USAGE`。 |
| `src/admin/direct.ts` | 安装版的 Tailscale 直连和离开中转后的转发清理。 |
| `src/admin/` 其余 | 一件事一个文件，多数看名字就知道。猜不到的：`context.ts`（`AdminContext`：路径、终端、包的运行方式、服务、Mac 的事实，测试换成假的）、`launcher.ts`（`service-run`）、`underway.ts`、`recovery.ts`（升级中断后等待和自动恢复）、`package.ts`（解包、核对）、`state.ts`（`run/state.json`、`run/upgrade.json`、`current`/`previous`、锁）、`node-admin.ts`（跑版本目录自己的 `db-tools` 和当前版本的 Server 脚本：它的 `bin/vibench`，带 `node/` 的旧版本是它的 Node）、`owner.ts`（owner socket）、`ops.ts`（user、relay、logs、service、运维命令）、`unattended.ts`（`status` 的无人值守检查）、`io.ts`（问答、确认）。 |
| `scripts/install.ts`、`install-local.ts` | 原子安装 `installLocal` 和手动安装入口。正式目录始终拒绝，由安装版的升级命令管理。 |
| `test/support/` | 假 Server（`/agent/v1` 和 `/cli/download`）、用 `@vibench/http` 类型写的示例数据、在独立进程里运行 CLI 的辅助函数。 |
| `test/admin/support/` | 假发布包（`fake-package.ts`）、`testContext()`（临时根目录、预先写好的回答、假 `launchctl`、固定的 Mac 事实，服务是真的 `service-run` 进程）、`installedHost()`（setup 之后的样子）、`instantInstalled()`（同样的主机，不起进程，新用例用它）。 |

## 会话外的命令行客户端

- 任一会话标记存在时走会话模式。客户端的登录、退出和身份查询必须在读取凭据文件前拒绝。会话内的帮助不列客户端命令。会话外的帮助先列管理这台 Mac 的命令，再列客户端命令。
- `login` 申请的是终端里的 Agent 或脚本的权限，不是网页登录。帮助和 `login` 显示验证码之前都要写明这一点，并指向重设网页密码的 `vibench user`。
- `src/login.ts` 保存每个 Server 的待批准申请或令牌。默认文件是 `~/.config/vibench/credentials.json`，权限 0600；测试子进程用临时的 `HOME` 和 `VIBENCH_CONFIG_DIR`，默认连 `http://127.0.0.1:1`。测地址回落时显式移除 `VIBENCH_SERVER`。等待超时退出 4，再运行 `login` 可续等，`--wait 0` 查一次，`--new` 领到新验证码才替换当前 Server 的待批准申请。退出调用 Server 撤销自己的令牌。
- 子设备从 tailnet 直连主机的设备入口（默认 4631）。Server 地址依次取 `--server`、`VIBENCH_SERVER`、凭据中唯一的地址、本机 `config.toml` 的回环端口（默认 4630）。首次登录子设备需指定主机地址。批准链接使用 `/account/cli/authorize?code=…`，连接回环地址时才展示本机浏览器入口，远端只展示可用的托管链接和验证码。
- `src/client-mode.ts` 选择项目。选项可指定项目名或 id，省略时按当前目录匹配最近的项目根；不唯一时列出 id。项目读取沿用会话命令的路径和输出，客户端要给 Issue 序号。缺少序号或项目不明确时，报错要提示检查会话的 `shell_environment_policy`。客户端用 `plan show` 读全文，`plan download` 要在读取凭据、发请求、写文件前拒绝。
- `vibench skill` 根据 `inSession` 离线输出 Markdown。会话内输出默认读命令、本项目的评论和草稿用法，并注明 Reporter 的职责。会话外输出带 frontmatter 的客户端 skill，首段指引会话内的 Agent 运行 `<cli> skill`。批准和改权限都指向 Web 账号页。读命令来自 `READ_COMMANDS`，编译版的命令路径来自 `process.execPath`。
- 版本头、凭据写入和命令示例见实现说明「会话外的命令行客户端」。

## 会话里的命令

工作报告由 `src/work-report.ts` 处理。Server 决定可见内容并返回完整网页，只有命令行能访问调用者指定的本地目录和浏览器，所以 `work-report export` 自己写文件。只在显式传入 `--with-internal-titles` 时请求完整版。

- **写入命令**有 `report`、`comment` 和 `issue create`，用法以 `src/args.ts` 的 `USAGE` 为准。会话角色和哪些参数能用由 Server 判定。`report` 拒绝 `--issue`；`comment` 反过来必须带 `--issue N`（写自己的 Issue 也要写序号），`--text` 必填且不能只有空白，两者在本地检查，不通过退出码 2、不发请求。
- **会话建草稿**：与客户端共用默认选择、图片检查、创建和结果输出。会话使用自己的凭据和项目路径 `current`；本地拒绝 `--project` 和 `--start`，退出 2。角色、10 个上限由 Server 检查。
- **停用命令**（`handoff`、`review submit`、`artifact upload`）：在读凭据和文件之前，以退出码 1 报「这条命令已停用，直接结束回合，Vibench 会整理这一回合的结果」。不发请求，不升级，不回退旧接口，`--help` 不提它们。
- **先检查再上传**：参数错误退出 2；文件错误一次列全、退出 1；两者都不交回报。数量、大小、扩展名、保留名的限制和 Server 的一致（实现说明「回报」），改限制时两边和 `USAGE` 一起改。
- **回报成功不等于生效**：文本原样显示 Server 的 `message`；再运行一次可以修正，CLI 不自动重发。
- **POST 升级后不重跑**：读命令升级后用原参数重新执行；`report` 和 `comment` 保留本次响应，新版本从下次命令生效。`binary.test.ts` 对两条命令都守着只 POST 一次。
- **三个环境变量**：`VIBENCH_URL`、`VIBENCH_SESSION`、`VIBENCH_SESSION_AUTH`。名字避开 KEY、SECRET、TOKEN：Codex 的 `shell_environment_policy` 默认过滤会滤掉这样的名字。凭据不要打进输出或日志。
- **直连，不走代理**：claude 给它运行的命令设了 `HTTP(S)_PROXY`，Bun 的 `fetch` 会照着走；`fetch` 传 `proxy: undefined`、运行时删掉代理变量都没用，只有运行时设 `NO_PROXY` 生效（Bun 1.4.2 实测）。所以发任何请求之前先调 `bypassProxy()`，升级的下载也在它之后。升级 Bun 后重跑探测脚本（实现说明「请求与输出」）。
- **错误**：一律写到标准错误，中文，带上能查的东西（地址、原始错误、Server 的错误码）。用法错误退出码 2，其他 1。
- **用户写的内容原样输出**：描述、额外验收要求、第一条消息、总结、plan、消息（含 `--transcript` 的完整对话和 `session <n>` 的最后一个回合）、Reporter 的结论都不改不裁，只在末尾没有换行时补一个。`--json` 原样打印 Server 给的数据，只去掉外面那层（`report` 保留整个 `{ report, message }`，`plan download` 输出 `{ path, version, written }`）。
- **按序号读别的 Issue 只走 `/agent/v1/issues/N…`**，不回退旧路径：旧 Server 会静默返回会话自己的 Issue。
- **plan 三种用法**：`plan` 只显示概况、批注和决定，`plan show` 读原样正文，`plan download [--force]` 下载可修订的副本；三者都支持 `--version`、`--issue` 和 `--json`。下载只写 Server 给的 `downloadPath`（设备根目录下 `issues/<Issue ID>/plan.md`），相同内容不写，已交成任何版本的内容可覆盖，未交的改动须 `--force`；缺根目录时拒绝下载、仍可 show。详见实现说明「Plan 的概况、正文与下载」。
- **文件由 Server 投递**（附件、报告、证据、产物）：命令行只打印 Server 给的路径或 `unavailable` 的原因，不自己下载或写文件；一个文件不可用不让其余输出失败。描述附件的目录键是 item id，旧路径和已有副本不能失效（`kb/docs/server-api.md`「读命令的文件投递」）。
- **测试不碰真实的用户目录**：不往真实的 `~/.vibench`、`~/.vibench.dev` 写；二进制编译到临时目录；在独立进程里运行 CLI 时只给测试指定的环境变量（在 Vibench 会话里跑测试也不带进外层的 `VIBENCH_*`）。要数临时 HOME 里有什么，给子进程设 `BUN_RUNTIME_TRANSPILER_CACHE_PATH=0`：Bun 在 `$HOME/Library/Caches/bun` 写转译缓存。
- **测试通过不等于二进制可用**（同 Dispatcher）：涉及路径、子进程、环境变量、升级的改动，要编译后再运行一次。`binary.test.ts` 覆盖编译产物的升级和 `install-local`。

## 自我升级

`src/update.ts`。每一步的细节、和旧版本的兼容见实现说明「自我升级」。

- **只在编译出的二进制里做**（`version.ts` 的 `COMPILED`），源码模式不升级。
- **跟主机同版本**：响应头 `X-Vibench-Cli-Version` 是一个版本、并且和自己的不同就替换，升和降都算（回滚、换通道之后主机的版本会变小）。
- **只替换本会话所在设备的命令行**（KI-94，`ownership`）：这个二进制就是 `<VIBENCH_DEVICE_HOME>/bin/vibench` 时才替换。是别的根目录的（dev 会话里手写了 live 的路径）：不替换，在标准错误说一句。会话里没有这个变量（Dispatcher 较旧）：不替换，也不说。读命令都照常。变量由 Dispatcher 设（`apps/dispatcher/src/agents/environment.ts`），名字两边各写一份。防误操作，不是权限边界。
- **核对过才替换**：核对下载的 `X-Vibench-Sha256`；在同一目录写临时文件和它的版本文件，运行它的 `--version`，必须等于 Agent 接口响应头里的版本。**先 `rename` 二进制，再 `rename` 版本文件**：中途崩溃只会让版本文件偏旧（下次多下载一次），不会偏新。
- **失败不影响命令**：继续用旧版本输出结果，在标准错误里说一句，退出码照常。没装上的那个 Server 版本 10 分钟内不再下载（二进制旁边的 `.vibench-update.json`）。
- **参数读不懂时先问版本**（KI-100）：用法错误可能是新版本才认识的命令或选项。归本会话替换的二进制先 `GET /agent/v1/issues`，只读版本头（限时 3 秒），版本不同就替换并以原参数重跑；这时还没发过请求，`report` 也重跑。其余情况照原样报用法错误。`--help` 和停用命令不经过这里。

## Server 的入口

Server 和命令行是同一个 `bin/vibench`（[server-on-bun](../../kb/plans/2026-12-07-runtime-layering/server-on-bun.md) B6 的 C），细节见实现说明「Server 的入口」。

- **隐藏入口在会话里一律拒绝**，`--help` 也不例外，在加载 Server 的任何代码之前。新增隐藏入口加进 `commands.ts` 的 `HIDDEN_ENTRIES`。
- **`import 'reflect-metadata'` 是 `main.ts` 的第一条语句**，不要挪：没有它编译出的 `__server` 起不来。
- **`src/entries.ts` 引 Server 的模块写 `import('<模块>' as string)`**：要字面量，Bun 才打包；`as string` 让 tsc 不按 Bun 的类型再检查一遍 Server。
- **测试用的坏包只在 `build:test-break` 里**：两条编译脚本只差 `--define VIBENCH_TEST_BREAK`，改其中一条要同样改另一条（`test/build.test.ts`）。
- 改了 `src/entries.ts` 或 Server 的入口模块，编译一次，逐个入口跑一遍（「测试通过不等于二进制可用」）。

## 管理命令（安装版）

名单在 `src/admin/commands.ts`：`setup`、`status`、`open`、`diagnostics`、`upgrade`、`rollback`、`pair-link`、`user`、`relay`、`direct`、`logs`、`service`、`config`、`uninstall`、`dir`、launchd 用的 `service-run`，和作者的几个运维命令。`vibench help --all` 列出全部，管理命令排在最前。普通 `--help` 在会话外先列管理这台 Mac 的 `setup`、`status`、`open`、`user` 和一行指向 `help --all`，再列客户端命令和会话里的命令；会停掉主机的命令在那一行里只写名字，用法只在完整帮助里。这几行写在 `main.ts` 的 `HOST_USAGE`，不为它静态引用 `admin/cli.ts`。会话内的普通帮助只列出 `status [--json]` 这一条管理命令。

- **会话内的管理命令**：`VIBENCH_URL`、`VIBENCH_SESSION`、`VIBENCH_SESSION_AUTH`、`VIBENCH_DEVICE_HOME` 任一存在就算会话（空值也算）。`main.ts` 先检查 `commands.ts` 的 `allowedInSession`，只接受帮助、`status [--json]` 和专门确认结束会话的发布包升级（用法见 `deployment.md`「升级与回滚」）。其余退出 1，不读文件、不发请求、不加载管理命令实现。不要用 `readsOnly` 放行，它包括配对链接和明文密钥。新增会话标记要同步改 `deploy_all.sh`。
- **会话内升级**：放行参数不写入帮助、拒绝提示或 Agent 的用法示例。`sessionUpgrade` 把升级交给后台更新程序，保留原有预检、签名和锁。会话结束后从它打印的日志路径确认结果。该检查用于防误操作，用户仍须事先同意。
- **只经动态 `import('./admin/cli.ts')` 加载**：不要在 `main.ts` 或读命令的模块里静态引用 `src/admin/`（`commands.ts` 除外），Agent 的读命令启动不能变慢。
- **错误**：底层函数不 catch，throw 带中文原因的 `Error`；只有 `cli.ts` 的 `runAdmin` 打印 `vibench：<原因>` 并返回 1。说清楚原因和下一步（哪个命令、哪个键、哪个日志）。
- **管理命令的进程不打开 SQLite**：碰库的事（快照、迁移条数、迁移演练、`user`、`relay`、运维命令）交给版本自己的程序另起一个进程（`node-admin.ts`）：快照、迁移条数、迁移演练对任何版本目录都经 `dbTools`（它的 `bin/vibench __db-tools`），`user`、`relay`、运维命令是当前版本的 `bin/vibench __server-cli <脚本>`，环境由 `config.toml` 经 `serverEnv()` 给。版本目录带 `node/` 的（0.33.0 之前的包）照旧用它的 Node 跑 `server/cli/*.mjs`。密码、邀请码只经标准输入交给它们，不进 argv。
- **会停 Dispatcher 的命令先确认**（`upgrade`、`rollback`、`uninstall`，不只针对 server 的 `service stop|restart|disable`）：说明会结束所有进行中的会话，交互确认或 `--yes`。卸载单独确认，不承诺恢复会话。`uninstall --full` 只接受真实终端输入 `uninstall`，禁止 `--yes`。所有卸载模式在检查归属和确认完毕后才取管理锁，预览和取消不写文件。详见实现说明「卸载」。
- **私下诊断**（`diagnostics`）：会话外单独分派。升级中断也只输出限定字段，标准错误不回显异常或参数。只有显式 `--events` 读取当前两份日志。改动前看实现说明「私下诊断」和 `test/admin/diagnostics.test.ts`。
- **互斥和中断**：改东西的命令在 `run/vibench.lock` 下运行（`state.ts` 的 `withLock`）。`run/upgrade.json` 在时（升级或回滚被中断），除 `upgrade --recover`、`rollback` 外会改东西的命令一律拒绝并说怎么恢复，只读的照常但先警告（哪些算只读在 `cli.ts` 的 `readsOnly`）。
- **launchd 的标签每个账号只有一份**：另一个根目录或 `HOME` 里的安装，看到的是 live 的同一对任务。所以停、启和写 plist 之前先认主（`services.ts` 的 `foreignJob`、`requireOwnJobs`），`HOME` 不是账号主目录时不用真的 `launchctl`（`launchctlProgram` 直接抛错）。新加的命令要动服务，走 `ctx.services` 或 `ctx.launchctl`，不自己起 `launchctl`。
- **升级和回滚任何一步都可能被杀**：改 `upgrade.ts`、`obtain.ts`、`staged.ts`、`updater.ts` 时先写标记再动文件，`revert` 从头再做一遍结果要相同；新的步骤用 `at(ctx, …)` 标出来，加进中断测试（`test/admin/interrupt.test.ts`、`updater.test.ts`）。
- **更新程序不能跟着被停**（`updater.ts`）：停、换、恢复都由 launchd 的 `com.vibench.updater` 做，不要在两个服务或会话的进程里做。它失败也以 0 退出，被杀才会重新启动。改它之前看实现说明「管理命令」的「后台更新程序」。规则见实现说明「管理命令」。
- **升级核对真实签名**（`signature.ts`）：在运行新包的任何程序之前，比 `codesign` 读出的签名，不信 `build.json.signing` 的声明。`VIBENCH_ALLOW_SIGNER_CHANGE=1` 只放行「签名者变了」，`--force` 不放行；新包校验不过或和自己的声明不一致，什么都不放行。规则表在 `deployment.md`「升级与回滚」；报错文字是 spec 定稿的，改之前读实现说明「升级核对签名」。
- **Portless 不覆盖别人的路由**（`portless.ts`）：`portless alias` 遇到同名的会悄悄覆盖，所以 `setup`、启动器、`config set portless.name` 都先读 `portless list`；输出认不出就当查不了（不猜），不登记，Server 照常启动。升级 Portless 后核对 `test/admin/portless.test.ts` 的样本。
- **`config.toml`**：逐键规格在 `config.ts` 的 `KEYS`。值严格检查，错误一次报全且不带值；不认识的键原样保留、只警告（回滚后旧版本照常启动）；写入先检查再原子替换，0600；`list` 遮住密钥。
- **健康检查用 `node:http`，不用 `fetch`**：Bun 的 `fetch` 对 127.0.0.1 也走代理变量。owner socket 用 `fetch` 的 `unix` 选项，`runAdmin` 先 `bypassProxy()`。
- **三处副本要同步改**（`src/` 引不到 `deploy/`，`binary.test.ts` 只复制 `src/` 去编译）：`package.ts` 的包核对和 `deploy/release/manifest.ts`；`signature.ts` 的 `parseSignature` 和 `deploy/release/sign.ts` 的 `readSignature`；`src/version.ts` 的版本格式和 `scripts/install.ts`。包和签名有测试核对两边一致（`test/admin/package.test.ts`、`test/admin/signature.test.ts`）；版本和安装分别由 `test/version.test.ts`、`test/install.test.ts` 验证。
- **不写进 `--help` 的放行变量**：`VIBENCH_ALLOW_TEST_PACKAGE=1`（接受 `build.json` 带 `testOnly` 的坏包，验证测「起不来的包自动退回」用）、`VIBENCH_ALLOW_SIGNER_CHANGE=1`。
- **测试**：不碰真实 launchd、`~/.vibench`、`~/.vibench.dev`。`launchctl` 用 `VIBENCH_LAUNCHCTL` 指向的假工具，另起的进程也要给它；替身只挡得住自己记得传的地方，在编译版的临时主机上演练升级、恢复要先问用户并放进沙箱（#191）。Portless 一律用假的（它的路由跟着 `HOME`）。假包的程序经解释器运行，不给每条用例造新的可执行文件（首次运行要等 XProtect 扫描）。owner socket 的路径不能超过 104 字节，`installedHost()` 的根目录要短。在真实 launchd 上做探针只能用 `dev.vibench.p3a-probe.*` 标签，用完 bootout 并删 plist。写法见实现说明「管理命令的测试」。
