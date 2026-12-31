---
created: 2026-11-15
updated: 2026-12-27
tags:
  - e2e
  - implementation
---

# 联调检查（e2e）实现说明

写给要改 `apps/e2e` 的 harness、`check-transcripts` 或托管检查设施的人：一次运行怎么搭起来、每个文件做什么、测试钩子、Codex 原生记录的形状。任何改动都要守的规则在 `apps/e2e/AGENTS.md`；本文不重复这几处：

- 每个场景守什么、要什么环境：[联调场景](e2e-scenarios.md)。
- `pnpm stack` 的子命令、环境的样子、`check-transcripts` 核对什么、托管模式：[验证环境](stack.md)。

文中的路径没写前缀的都相对 `apps/e2e/`。每个源码文件顶上的注释说明它做什么、为什么这样做，下面的表只是索引。

## 一次运行怎么搭起来

`pnpm e2e` 的共享 harness（`src/harness.ts`）和 `pnpm stack`（`src/stack.ts`）都是这几步：

1. **编译**。在 `apps/dispatcher` 里运行 `pnpm build`，把二进制复制到本次临时目录（运行中途重新编译不影响它）。CLI 编译到本次的 Vibench 根目录 `<临时目录>/vibench-home/bin/vibench`，不写 `apps/cli/dist` 或真实的 `~/.vibench`；Server 的下载入口发的是同一份（`VIBENCH_CLI_BINARY`），两边版本相同，运行中命令行不会自我升级。
2. **Server**。用临时目录里的 SQLite 文件启动（`bun apps/server/src/main.ts`，和产品一样在 Bun 上；本包自己仍在 Node 上。Bun 的路径由 `serverBun` 在仓库里用 `mise which bun` 解析：子进程的工作目录是临时目录，在那里 mise 找不到固定的版本。`set-user`、`relay` 两个 Server 命令行同样用它跑），密钥和用户密码随机生成，全部经环境变量传入，不读 `.env`。端口在第一次启动前挑一个空闲的，之后不变：被结束后再启动（`src/server.ts` 的 `killServer`、`relaunchServer`）用同一个端口、数据库、密钥和用户。
3. **Dispatcher**。启动编译出的二进制。`pnpm e2e` 的主 Dispatcher 经一个 TCP 中继（`src/proxy.ts`）连 Server，断线重连的场景靠切断中继模拟，不动两边的进程。
   - **Vibench 根目录**：每个 Dispatcher 都是 `VIBENCH_HOME=<临时目录>/vibench-home`（`src/vibench-home.ts`）。附件、worktree、ssh 目录都由它推出；`state_dir` 显式给成它下面的 `dispatcher/<设备 id>/`，只按 id 分，同一个设备 id 换了 Server 地址再启动，读回的也是它上一次留下的。Dispatcher 上报这个根目录，所以会话说明和 Reporter 拿到的都是本次的 CLI 路径。
   - **断言**：`startDispatcher` 和 `buildCli` 断言根目录在临时目录下、经链接也不是正式的 `~/.vibench`，调用方在 `env` 里给了别的就抛错；Dispatcher 自己的入口守卫另外拦着正式目录。
   - **HOME**：Dispatcher 用临时的 HOME（`agent-home/`），用户的 git、ssh 配置不进来。claude 经包装器恢复本机 HOME 和默认认证环境（用本机的登录和设置，不复制凭据）；显式配置的未登录目录仍保留。
   - **钥匙串**：`agent-home/Library/Keychains` 链接到用户的 `~/Library/Keychains`（重启时已有就不动），删临时目录只删链接。macOS 按 HOME 找默认钥匙串，codex 没有恢复 HOME 的包装器，没有这个链接时它启动的每个 Chrome 都报 -25307，并在用户桌面上弹「Keychain Not Found」。代价：codex 的命令也读得到用户的登录钥匙串，包括 git 的 `osxkeychain` 凭据（claude 本来就用本机 HOME，一直读得到）。只给截图脚本加 `--use-mock-keychain` 不够，Agent 会自己写命令启动 Chrome。
   - **命名 herdr session**（只有 stack 的 `--herdr-session`，KI-105）：herdr 把它放在用户的配置目录（`$XDG_CONFIG_HOME`，没有就是 `~/.config`），Dispatcher 的 herdr 桥按自己的 HOME 找 `<HOME>/.config/herdr/sessions/<名字>/herdr.sock`。所以 `agent-home/.config/herdr/sessions/<名字>` 链接到用户的同名目录（可以先于 session 建，重启时已有就不动），删临时目录只删链接。经链接的 socket 路径超出 macOS 的 104 字节：Dispatcher（Bun）照样连得上，接管终端时它运行的 herdr 命令行连不上，所以另给 `VIBENCH_HERDR_PATH=agent-home/herdr`，这个包装器恢复本机 HOME，再运行 Dispatcher 用本机 HOME 时会挑的 herdr（`~/.local/bin/herdr`，没有就是 `PATH` 里的）。
   - **Claude 代理**：显式给 `VIBENCH_CLAUDE_PROXY`（`src/claude-proxy.ts`）：外层的 `VIBENCH_CLAUDE_PROXY`，没有就读 dev 的 `~/.vibench.dev/dispatcher.toml` 里的 `claude_proxy`（只读，只认顶层的字符串，别的写法报错），都没有是 `none`。规则与 `apps/dispatcher/test/support/claude-proxy.ts` 相同，两个包各写一份。
4. **仓库**。每个场景在临时目录里新建一个 git 仓库并添加为项目，Agent 只在这些仓库里运行。
5. **子进程的环境**。启动子进程时去掉 `CLAUDE`、`VIBENCH_`、`VITEST` 开头的环境变量和 `NODE_ENV`、`TEST`（`src/run.ts` 的 `isForeign`），就像从终端直接启动一样。例外：外层的 `VIBENCH_CODEX_PATH` 由 `src/dispatcher.ts` 显式传给 Dispatcher（调用方在 `env` 里另给的优先）；外层的 `VIBENCH_CLAUDE_PROXY` 经第 3 步的取值传过去；设了 `VIBENCH_SKIP_CLAUDE_E2E=1` 时，Claude 路径强制指向临时目录里不存在的文件，hello 也不会隐式运行真实的 `claude --version`。

第 3、5 步由 `test/dispatcher-selection.test.ts`、`test/vibench-home.test.ts`、`test/claude-proxy.test.ts` 守着（根目录、代理、根目录不在临时目录下时抛错、命名 herdr session 的链接和包装器）。

## 托管检查的注意事项

- 配对由 harness 写进 IndexedDB，格式与 `apps/web/src/lib/tunnel/store.ts` 一致，Web 改了布局这里要跟着改。
- 中转对同一地址的设备连接默认突发 5 条、每分钟 10 条（`apps/relay/src/config.ts`）。托管文件默认用 `DEVICE_RATE_RAISED` 放宽，不然一条用例里的几次重连会被限流、按退避等上十几秒；测限流本身的用例自己给限额。
- `hosted-push.test.ts` 要完整的 Chromium（无头 shell 恒拒通知权限），新机器上先在本包运行一次 `pnpm exec playwright install chromium`。
- **通知正在显示时不要读通知**：`getNotifications()` 在 `showNotification()` 进行中到达浏览器，Chromium 会把这条通知的记录删掉，之后再也读不到（它先列出已显示的，再删掉库里不在其中的）。投递推送后只用 `push-browser.ts` 的 `shown()` 等：它先等 worker 的打点说每条推送的 `showNotification` 都返回了才读。`deliverPush` 和 `shown()` 之间不要调 `notifications()`、`clearNotifications()`、`clickNotification()`，也不要自己轮询。超时信息里的 `trace` 是 worker 的打点（`push` 收到、`show` 读完归属并调用、`shown` 返回、`read during show` 就是这种重叠）。
- 托管检查不走真实的外网：`hosted-sandbox.test.ts` 的设计稿页面要的 cdnjs 和 Google Fonts 由 `sandbox-pages.ts` 的 `serveCdns` 代答，CSP 照样由浏览器执行。真的 CDN 通不通不在检查里。
- 同一页面上的 CDP 会话不要 `detach()`：断开第二个会话会结束这个页面的 WebAuthn 虚拟验证器环境，页面之后再也登录不了（`push-browser.ts` 的 `deliverPush` 为此每页复用一个会话）。
- 托管 Web 把端口写进了产物，所以一个文件只构建一次、占一组固定端口（`src/hosted/ports.ts`）；每条用例仍有自己的中转、Server 和浏览器 context，测版本的用例自己另构建。
- `hosted-direct.test.ts` 经 Server 的 `direct set`、`direct clear` 操作每条用例自己的回环监听器。回环请求共用一个来源的 4 个匿名名额，总上限仍是 16 个。

## 代码地图

### 共用设施

| 文件 | 作用 |
|---|---|
| `src/harness.ts` | 启动 Server、中继和主 Dispatcher，编译 CLI，登录，把 Reporter 设成 Haiku 和短提示词，收尾。日志目录可用 `VIBENCH_E2E_LOGS` 换。 |
| `src/run.ts` | 临时目录、子进程（`childEnv`、`isForeign`）、仓库、停止和清理。`keepNothing`：日志也在临时目录里，被强杀时什么都不留，给用着用户数据的运行（`ui-bench`）。 |
| `src/ui-bench/` | `pnpm ui-bench`（`kb/docs/ui-bench.md`）：`main.ts` 参数和流程，`interactive.ts` 放进临时的 launchd 任务，`data.ts` 副本、选 Coordinator 和共用的锁，`side.ts` 一份代码的 Server 和页面，`slow-link.ts` 手机的网络，`page.ts` 装进页面的读数，`measure.ts` 每一步，`report.ts` 输出。 |
| `src/server.ts`、`src/dispatcher.ts` | 两个子进程怎么启动；Server 怎么强制结束、怎么在同一个端口上再启动。`startServer` 可以用别的 checkout 的 `apps/server`；运行目录里已有 `server.sqlite` 时先启动（迁移由 Server 做）再设用户。 |
| `src/vibench-home.ts`、`src/claude-proxy.ts` | 本次运行的 Vibench 根目录和它的断言；Dispatcher 的 Claude 代理怎么取。 |
| `src/cli.ts` | 把 `apps/cli` 编译进临时目录；照 `server-api.md` 另写的会话凭据和三个环境变量；以会话之外的环境（再加上给定的变量）运行命令行。`runCli` 是同步的，`runCliAsync` 给要 Server 去问主 Dispatcher 的命令用（原因见 `apps/e2e/AGENTS.md`「写检查的规则」）。 |
| `src/api.ts`、`src/types.ts` | Server 的 HTTP 接口，类型照 `kb/docs/server-api.md` 另写。`sessionRecord` 只读本次运行的 `as_replica_sessions` 和 `as_replica_outbox`，补 HTTP 未公开的原生 ID、路径、启动记录和启动配置。`createIssue` 的默认配置见 `apps/e2e/AGENTS.md`「前提」。 |
| `src/version.ts` | 从 `@vibench/connection/version` 取版本值：Api 的登录、JSON 请求和文件下载统一带版本头，PushRecorder 用版本 query。 |
| `src/stream.ts` | 记录推送通道（`PushRecorder`），用来检查 Issue 经过的状态，包括短到轮询不到的。 |
| `src/proxy.ts` | 可以切断、可以暂停的 TCP 中继。短暂阻断用 `TcpProxy.withBlocked`，等待或断言失败也会恢复连接。 |
| `src/reporter.ts` | `configureReporter`：经 HTTP 设 Side Agent 的模型和 Reporter 提示词。默认是 Haiku 加直接交 unfinished/none 的短提示词（`QUICK_REPORTER`）。 |
| `src/selection.ts` | `VIBENCH_E2E`、`VIBENCH_CODEX_E2E`、`VIBENCH_SKIP_CLAUDE_E2E` 三个开关怎么决定跑哪些真实 Agent 的场景。 |
| `src/codex.ts` | `startWithAgent` 用草稿的 `revision` 作为 `expectedRevision` 发 PATCH，再用保存结果的版本发 start。独立启动可省略版本。另提供隔离的 `CODEX_HOME`。 |
| `src/png.ts` | 纯色 PNG（`solidPng`），大的超过 1 MiB，用作按原址读取的产物；写着一个单词的 PNG（`textPng`，点阵大写字母，`FRUITS` 里挑词），S23 用它确认 Agent 看到了附件图片。 |
| `src/processes.ts`、`src/guardian.ts` | 找出和结束残留进程；中途退出时的守护进程。 |
| `src/artifacts.ts` | 运行结束时保留到日志目录里的东西。 |
| `src/wait.ts` | 轮询等待某个条件。 |
| `scripts/stack.ts`、`src/stack.ts` | `pnpm stack` 的命令行和环境本身；`up --hosted` 的中转、故障代理、主机加入和托管 Web 也在这里。 |
| `test/support/` | `reporter-scenarios.ts`（S19–S22，由 `m1.e2e.test.ts` 注册）、`prompts.ts`（没改过执行提示词的账号的 `GET /api/prompts`）。 |

### Agent 的原生记录与 check-transcripts

核对范围和规则见 [验证环境](stack.md)「check-transcripts」。

| 文件 | 作用 |
|---|---|
| `src/transcript.ts` | 读 claude 的会话记录：claude 收到的消息，包括回合中途收下的追加（`queued_command` 附件，`userInputs`）；随消息发的 image 块不算文字，`imagesOf` 数它们；另读工具结果。结束时把记录和 plan 文件移进日志目录。 |
| `src/codex-transcript.ts`、`src/codex-transcript-check.ts` | Codex 原生记录的解析（见「Codex 原生记录的形状」）；提问回答与 plan 批注的预期由 `@vibench/prompts` 按同样输入拼出。 |
| `src/transcript-check.ts` | `check-transcripts --agent <claude\|codex>` 本身：按会话的 `source` 定第一条消息应当是什么，对照所选 Agent 的原生记录。用时间线的 `toolUseId` 对应工具结果，启动与恢复以副本里的业务通知为准。 |
| `src/plan-review.ts` | 执行 plan 的第一条消息：「执行」提示词（不给就是默认的）经 `composeLaunch` 拼出，S5 和 `check-transcripts` 用它核对。 |
| `src/answers.ts` | 把提问的题目和回答换成 `composeReply` 的输入；驳回理由、回答、Dispatcher 重启之后的整条消息由各处检查用 `composeReply` 算出。 |
| `src/session-note.ts` | 会话说明的默认内容，用 `composeSessionNote` 按 Issue 和前面的会话拼出（序号由前面有几条会话得出）；S18–S22 逐字核对。 |
| `src/production-cli.ts` | KI-94：本次运行的全部 claude 记录（Issue 的会话、Reporter、Side Agent，连同 `<会话>/subagents/` 里子 Agent 的记录）、工具调用里的命令，以及正式命令行的几种写法。`check-transcripts` 的最后一项用它。 |

### 设备隧道与托管 Web

| 文件 | 作用 |
|---|---|
| `src/tunnel/harness.ts` | 起中转（可带 `relayLimits`）、代理（可指定端口）、Server（可指定它报告的 API 版本、登录寿命、推送去向、复查间隔；`checkout`、`database`、`serverEnv`、`keepNothing` 给 `ui-bench` 用），三者同时启动，再经邀请码 `relay join`，等中转认下主机。`setPassword` 在 Server 运行中经 owner socket 改密码（`set-user`；`offline` 时用别的 state dir 走命令行的离线路径），`loginLocal` 重新登录本机入口。`startRelay`、`relayAdmin`、`hostCli`、`joinRelay`、`hostConnected` 也给 stack 用。Server 的钩子由 `serverHooks` 组合进 `BUN_OPTIONS`。 |
| `src/tunnel/proxy.ts` | 中转前面的代理：记录每一帧和每段连接的关闭（谁先关），注入故障；`delayMs` 给设备和主机之间加单程延迟。生产中转没有这样的端口。 |
| `src/tunnel/device.ts` | 按共享包写的参考设备：声明哪个版本就在每个请求帧里带哪个版本；请求正文只按主机给的 credit 发；回复正文边收边补 credit，多大都能读完。 |
| `src/tunnel/soft-authenticator.ts` | WebAuthn 软认证器：记下注册选项的 `user.id`，登录回应带它作 `userHandle`。 |
| `src/tunnel/offer.ts` | 配对链接 `<origin>/#offer=<b64>` 的解析，照 `kb/docs/server-api.md`「配对链接」另写：路径、canonical base64url、五个键和顺序不对就失败。 |
| `src/hosted/harness.ts`、`src/hosted/web.ts` | 托管 Web 的构建（带页面沙箱的源，每个文件一次）、静态站、沙箱站点（`serveSandbox`）、每个文件共用的浏览器（`closeHostedFile` 收掉）、写配对与读配对（在页面里运行），浏览器和虚拟验证器（`authenticator(page, { add })` 可以晚加，`verified(false)` 像面板里取消）；`pairingLink()`、`passkeys()`；`enrolment(name, { keep })` 返回软认证器，`login(authenticator, { keep })` 用同一把钥匙另开一个登录（`keep` 时通道留着、静默）。`dispatcher()` 给托管检查起一个 Dispatcher（`dsp_hosted`）和登录好的 Api。不带 `agents` 时禁用真实 Agent，可以用 `codexStub` 提供本地替身。 |
| `src/hosted/suite.ts`、`src/hosted/ports.ts` | 托管文件顶上调一次 `hostedChecks(默认选项)`：每条用例的 harness 用完就关（失败时先给打开的页面截图），最后一条之后关掉文件共用的构建、站点和浏览器。每个文件的固定端口从 47100 起，每组三个（静态站、沙箱、代理）。同时起步的两个文件可能看中同一组，构建完才监听，后到的监听失败就换下一组重新构建（`openSlot`）。固定端口一律用 `listenOn` 监听，占不到马上报错，不会等到用例超时。 |
| `src/hosted/sandbox-pages.ts` | 页面沙箱检查打开的 HTML 页面（设计稿、恶意页面、`<meta refresh>`、`history.back()`，以及嵌在 plan 里的那一个：比预览框高、自带 CSP meta）和记录请求的「外面」。 |
| `src/hosted/plan-seed.ts` | 不跑 Agent 就得到一版引用产物的 plan：在同一事务里从 `issue_attachments` 取出并删除一个 HTML 附件，用原 ID 和文件建产物及第 1 版，补上文件路径，再插入引用这一版产物的 plan。直接写运行中 Server 的 SQLite（WAL），只写审阅页要读的列；表结构变了在插入处失败。只给内嵌预览的检查用。 |
| `src/hosted/session-seed.ts` | 只给换订阅的检查用。两条 Codex 会话经正常 HTTP 入口在不同项目启动，设备运行本地 app-server 替身并同步时间线。第二条的业务行改到第一个 Issue 下，两个进程都能继续收消息。替身处理启动和回合，设备与 Server 的命令和同步沿用真实实现。 |
| `src/hosted/push-sink.ts`、`src/hosted/push-browser.ts` | 假推送服务（记下 Server 交来的推送，按测试安排回答）；浏览器里的推送：换掉 PushManager（订阅在测试进程里，`harness.browserPush(context)`）、CDP 投递推送、worker 里的打点（收到推送、调用和返回 `showNotification`、读通知，超时时打印；`holdShowsForReads` 让读取必定撞上显示，守着 `shown()` 不提前读）、读通知、合成点击（`cold` 时记录 `openWindow` 的地址）、从 worker 给窗口发消息。 |
| `src/hosted-changes.ts` | `pnpm test:hosted --changed` 的规则：改了哪些路径要跑哪些托管文件、Web 的 `test:build`、中转的 `test:slow`。路径取第一条匹配的规则，没有规则认得的路径不跑、只列出来。 |

直连检查给 `hostedChecks` 传 `direct: true`，让构建的地址规则和 CSP 允许 `ws://127.0.0.1:*`，并给每条用例的 Server 分配空闲的回环端口。开关经 Server 的命令行走 owner socket。其余托管检查沿用发布构建的直连地址规则。

### 只在测试里用的钩子

Server 经 `BUN_OPTIONS=--preload` 加载（Bun 不认 `NODE_OPTIONS`，用错了钩子静默不生效，`test/server-runtime.test.ts` 守着），中转经 `NODE_OPTIONS=--import`，托管 Web 的构建直接引用改写函数；生产里没有任何东西加载它们。改写源码的钩子都经 `rewriteOnLoad`，它在两个运行时上各用各的加载器。括号里是 `HostedHarness.start` 的选项。

| 文件 | 改什么 |
|---|---|
| `src/hosted/rewrite-on-load.ts` | 按路径改写一个模块加载时的源码：Node 用 `registerHooks`，Bun 用 `Bun.plugin`。Bun 里一个文件只交给第一个匹配的插件，所以由它一次套上这个文件的全部改写（`config.ts` 有两个钩子要改）。 |
| `src/hosted/version-hook.ts`、`src/hosted/build-web.ts` | 让 Server / 托管 Web 报告另一个 API 版本。 |
| `src/hosted/login-ttl-hook.ts` | 登录（密码登录和通行密钥登录）只活 `VIBENCH_E2E_LOGIN_TTL_MS` 毫秒（`loginTtlMs`）。 |
| `src/hosted/verify-window-hook.ts` | 通行密钥登录的用户验证只算 `VIBENCH_E2E_VERIFY_WINDOW_MS` 毫秒，不是 5 分钟（`verifyWindowMs`），用来看敏感操作前的补验。 |
| `src/hosted/push-hook.ts` | Server 的推送交给 `VIBENCH_E2E_PUSH_SINK`（加密前的载荷、订阅和选项）；`VIBENCH_E2E_PUSH_RETRY_MS` 缩短失败后的重试。 |
| `src/hosted/request-log-hook.ts` | Server 把收到的每个 HTTP 请求和 WebSocket 升级（方法、带查询的路径、Origin，不记别的头和正文）追加到 `VIBENCH_E2E_REQUEST_LOG`，在 `tmp/hosted/<时间>/host-requests.jsonl`（`recordHostRequests: true`，`harness.tunnel.hostRequests()` 读）。 |
| `src/hosted/server-timing-hook.ts` | 缩短 Server 的复查间隔（`recheckMs`）、登出或版本不符后关闭通道的宽限（`lingerMs`）、关闭匿名直连的期限（`directAnonymousMs`）。`test/server-timing-hook.test.ts` 核对替换表达式，`test/server-runtime.test.ts` 核对 Bun 加载后的值。 |
| `src/hosted/relay-limits-hook.ts` | 中转启动时改掉 `config.ts` 的部分默认限额（`VIBENCH_E2E_RELAY_LIMITS`），让一个回环地址当作很多地址（`relayLimits`）。 |

### 测试文件

真实 Agent 的场景、`pnpm stack` 的检查和托管检查各在哪个文件、守什么，见 [联调场景](e2e-scenarios.md)。下面是 `pnpm test` 里不启动 Agent 的那些：

| 文件 | 守什么 |
|---|---|
| `test/transcript-check*.test.ts` | `check-transcripts`，记录是测试自己写的：基本规则；`-merge` worktree Issue 的合并会话；`-sources` 按 `source` 认出新建的会话和执行旧规划会话 plan 的会话；`-verification`、`-review` 验证和 Code Review 会话；`-commands` 用户发的 slash command 在 Claude 记录里的标签形式；`-queued` Claude 回合中途收下的追加；`-attachments` 带附件的首条消息和图片；`-agents` 两种 Agent 的过滤和 Codex 记录；`-production-cli` KI-94。 |
| `test/artifacts.test.ts` | 结束时移走 plan 文件的规则。 |
| `test/agent-selection.test.ts` | `createIssue` 的默认选择、`startWithAgent`、`executePlan` 的覆盖。 |
| `test/dispatcher-selection.test.ts`、`test/vibench-home.test.ts`、`test/claude-proxy.test.ts`、`test/selection.test.ts` | Dispatcher 的启动环境、根目录的断言、代理的取值、三个开关、命名 herdr session 的接线。 |
| `test/api-version.test.ts` | 起一个隔离的 Server，验证 Api 的各个助手都带版本。 |
| `test/proxy.test.ts` | 临时阻断中继（`withBlocked`）之后恢复连接，场景等待超时也恢复；用本地 HTTP 服务，不消耗 Agent 额度。 |
| `test/ui-bench.test.ts` | `ui-bench` 的慢速链路、中转延迟、选 Coordinator、排队、强杀后的清理和对比的表。 |
| `test/harness.test.ts` | 换 Dispatcher 时先等旧的离线、再等新的连上。 |
| `test/stack-repo.test.ts`、`test/stack-herdr.test.ts` | `new-repo` 的仓库忽略 `tmp/`；`--herdr-session` 传给 Dispatcher。 |
| `test/hosted-changes.test.ts`、`test/server-timing-hook.test.ts`、`test/png.test.ts` | `--changed` 的规则；计时钩子替换的表达式还在 Server 的源码里；PNG。 |
| `test/server-runtime.test.ts` | 检查起的 Server 是 Bun 进程；各个改写源码的钩子和请求记录钩子在 Bun 里确实生效。 |

## Codex 原生记录的形状

`src/codex-transcript.ts` 按实测的形状解析（0.162.1，图片 0.166.0），认不出的一律明确失败，不放过。

- **上下文不是用户输入**：`agents_md.instructions` 和 `environments.environment_context` 属于上下文，两者可合在一条 user-role 消息里。解析器只提取纯 `user.text`；用户输入与这些上下文混在同一条消息、未知 kind 或缺少 metadata 时明确失败。含 AGENTS.md 的真实仓库验证发现并补齐了这个形状（`私有归档·2026-10-21-multi-device-s.md`）。
- **带图片的用户输入**（0.166.0，附件走查 W4）：每个 `localImage` 跟在文字后面记成三段，kind 都是用户的（`user.text`、`user.image`、`user.text`）：`<image name=[Image #N] path="…">`、`input_image`、`</image>`，这三段不算文字；段数与 kind 对不上、图片不在这对标签之间时明确失败。
- **工具结果**：`function_call_output.output` 是字符串，或者（0.163.0 的 exec/wait）一组 `input_text` 文本块，按顺序拼接；空数组、其他类型的块或别的形状明确失败（`私有归档·2026-10-21-multi-device-qf.md`）。
- **执行权限**：第一回合的 `turn_context` 提供审批和沙箱设置。协作模式优先读同一条里的 `collaboration_mode.mode`，字段缺失时读同一 `turn_id` 的 `task_started` 事件里的 `collaboration_mode_kind`。
- **归档**：记录归档到日志目录的 `codex-sessions/`，不复制认证链接或账户内容。跨 Agent 执行时保留规划会话最近报告的记录路径。
