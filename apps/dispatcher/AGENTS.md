# Dispatcher

运行在用户机器上的程序：连接 Server，执行它下发的命令，通过 Claude Agent SDK、Codex app-server、agy 的 ACP 或 Pi 的 RPC 驱动 Agent。会话（`as_` 开头）由会话包跑在设备库上，事件进设备库、由设备侧同步推给 Server，不再有原始事件经连接上报。交付物是一个用 Bun 编译的单个二进制文件。

本文只留在这个目录里做任何改动都要守的规则。某一块的实现细节、测试写法和真实检查写进实现说明，这里最多留一句规则和节名。其余在这几处：

- 仓库根目录的 `AGENTS.md`：职责边界（设备侧不出现业务的名字）、改协议的顺序、测试规则。
- `kb/docs/dispatcher-protocol.md`（下面写作「协议文档」）：和 Server 的约定。改命令、事件、错误码之前读。
- `kb/docs/dispatcher-internals.md`（下面写作「实现说明」）：各部分的实现细节、测试写法和真实检查。改哪一块，先读那里对应的一节。
- [RELIABILITY.md](RELIABILITY.md)：设备库的保证：事件怎样才算收下、怎样到 Server、退出的等待、库打不开或运行中写不了时怎样只停设备会话这一半。库写失败不能静默退回内存。

## 这个目录用 Bun，不用 Node

最终要用 Bun 编译成二进制，开发和测试必须在同一个运行时里进行。

| 做什么 | 用 | 不要用 |
|---|---|---|
| 运行 | `bun run src/main.ts` | `node`、`tsx` |
| 测试 | `bun test`，测试里从 `bun:test` 引入 | `vitest` |
| 编译 | `bun build --compile` | — |
| 类型 | `@types/bun`，`tsconfig.json` 里 `"types": ["bun"]` | `@types/node` |
| 装依赖 | 在本目录运行 `pnpm add` | `bun add`、`bun install` |

- 装依赖是唯一的例外：整个仓库共用一份 `pnpm-lock.yaml`，用 Bun 装会多出一份 `bun.lock`。Bun 可以直接使用 pnpm 装好的 `node_modules`。
- **命令前面加 `mise exec --`**（`package.json` 的脚本都已经带了）：`~/.bun/bin` 里有一个旧版 Bun，直接写 `bun` 可能用错版本。

## 代码在哪里

| 文件 | 作用 |
|---|---|
| `src/main.ts`、`signals.ts` | 入口：`ssh-gate`、`--help`、`--version` 先处理，再过根目录守卫，然后分到 `service`、`pair` 或运行。SIGTERM、SIGINT 走 `shutdown`。 |
| `src/home.ts`、`config.ts`、`version.ts` | 根目录与守卫（布局在 `@vibench/home`）；配置（TOML 加环境变量，环境变量优先，格式见 `dispatcher.example.toml`）；版本号（二进制旁边的 `.version` 文件，没有就用编译时的）。 |
| `src/dispatcher.ts` | 把连接、设备的会话和命令处理接在一起：hello、命令分发、停机。旧版留下的 `sessions/*.jsonl` 不读、不发、不删（手工清理，`kb/next-up.md`）。 |
| `src/performance.ts` | 设备性能记录。启动各段、命令和按需录制见实现说明「设备性能记录」。记录只用固定名称，不传入命令正文、路径或错误原文。 |
| `src/connection.ts` | WebSocket：握手、存活检查、断线重连、致命错误。各关闭码的处理见协议文档「建立连接」。 |
| `src/event-log.ts` | 给会话事件编 seq、打时间，马上交给出口（本地 runner 接会话包）。不存、不重发、不上连接。 |
| `src/orphans.ts`、`monitor.ts` | Agent 进程组的登记（`<state_dir>/agent-processes/<pid>.json`）、对账和按组结束，启动时清理上一个进程留下的；`ProcessMonitor` 定时采样登记过的进程组和整机资源，发 `monitor.state`。 |
| `src/session-manager.ts` | 本地 runner 的会话调用（`session.start` 等，名字是设备内部的，定义在 `@vibench/sessions`），把驱动的事件翻译成会话事件。只依赖 `src/agents/interface.ts` 的接口。 |
| `src/session-store.ts`、`local-runner.ts`、`device-sessions.ts` | 设备自己运行的会话（`sessions.*`）：设备库 `<state_dir>/sessions.sqlite` 的打开、迁移、坏库挪开；本地 runner（唯一的 `SessionManager`，`as_runs`）；会话包和设备侧同步接到连接上。启动顺序和写库失败（D22）见实现说明「设备自己运行的会话（v27）」。 |
| `src/process-table.ts` | 进程表：macOS 用 `ps`，Linux 读 `/proc`；进程的身份怎么比（`sameProcess`）。 |
| `src/privacy.ts` | macOS 隐私授权（TCC）的探测和打开 Agent 的期限。 |
| `src/agents/` | `interface.ts`（Driver 接口）、`registry.ts`（按 Agent ID 选 Driver；会话快照由 Server 传入，不从进程环境替代用户选择）、`environment.ts`（Agent 和 git 进程的环境）、`priority.ts`（Agent 跑的命令、codex 和 agy 降一档优先级，见实现说明「进程的优先级」）、`kill-guard.ts` 和 `kill-guard.sh`（会话里的 `pkill`、`killall`）、`own-program.ts`（往 `state_dir` 写给 Agent 用的小程序）、`mcp.ts`（会话的 MCP 服务：允许的主机、NO_PROXY 的主机、凭据变量的检查）、`mcp-relay.ts`（MCP 中继：Server 连不上时扣住会话的 MCP 调用）、`stdio-process.ts`（Codex、agy 和 Pi 共用的进程起停与分帧）、`stdio-rpc.ts`（它上面 Codex 和 agy 共用的 JSON-RPC）、`maintenance.ts` 和 `releases.ts`（四家共用的版本检查与更新）、`run-command.ts`（跑一条命令到结束）、`process-group.ts`（按组结束进程）。 |
| `src/agents/claude/` | `sdk-driver.ts` 是唯一引用 Agent SDK 的模块；`process.ts`、`guard.ts`、`proxy.ts` 管进程组、halt 门禁和代理；`runtime.ts` 翻译 `claudeRuntime`；`inspect.ts` 是 `agent.inspect`；`transcript.ts` 算会话记录的位置。 |
| `src/agents/codex/` | `driver.ts`、`inspect.ts`、`handshake.ts`、`contracts.ts`、`transport.ts`，见下面「Codex」。 |
| `src/agents/agy/` | `driver.ts`、`handshake.ts`、`process.ts`、`turns.ts`、`updates.ts`、`models.ts`、`inspect.ts`，见下面「agy」。 |
| `src/agents/pi/` | `driver.ts`、`process.ts`、`rpc.ts`、`turns.ts`、`updates.ts`、`extension.ts`、`vibench.ts`（在 Pi 里运行的扩展）、`models.ts`、`inspect.ts`，见下面「Pi」。 |
| `src/commands/` | `repo.*`、`fs.*`（列文件夹的在 `folders.ts`）、`dialog.*`、`attachment.*`、`worktree.*`、`access.*`、`device.check`、`process.end`。运行 git 一律经 `src/git.ts`。 |
| `src/pair.ts`、`identity.ts`、`service.ts`、`systemd.ts`、`self-update.ts`、`download.ts`、`ssh-gate.ts` | 配对、设备身份（SSH 密钥）、`service install`（launchd，Linux 上是 `systemd.ts`）、自动升级、下载校验、SSH 访问闸门。 |
| `src/herdr/` | herdr 桥（`socket.ts`、`normalize.ts`、`bridge.ts`）和 control 终端（`terminal.ts`、`pane-size.ts`）。 |
| `test/support/` | 假 Server（读协议的示例消息）、假驱动、假 SDK、假 codex、假 agy、假 Pi、假 herdr；`pi-stubs.ts` 是给真实的 Pi 用的替身模型、替身工具和临时的 HOME。 |

- **命令**（在本目录）：`pnpm test`（只跑一个文件用 `pnpm test test/<文件>`）、`pnpm typecheck`、`pnpm build`（编译到 `dist/vibench-dispatcher`）、`pnpm build:<平台>`（`darwin-x64`、`linux-x64`、`linux-arm64`，编译到 `dist/<平台>/`；`darwin-x64` 的签名是失效的，重新签名后才能运行）。
- **真实检查不在 `pnpm test` 里**：真实 claude 的驱动测试、编译后的全流程、长挂起和运行方式探针，命令、用时和输出位置在实现说明「真实 claude 的检查」；Codex、Reporter、herdr 的在各自的节。`scripts/e2e-real.ts` 和 `scripts/long-hold.ts` 用 `sessions.*`、会话副本和业务通知核对编译出的二进制，纳入类型检查。
- **真实检查沿用配置的代理**：代理来自 `test/support/claude-proxy.ts`（外层 `VIBENCH_CLAUDE_PROXY` → `~/.vibench.dev/dispatcher.toml` 的 `claude_proxy`，只读 → `none`），新写的也从这里取，不直接用缺省值 `none`。

## 容易踩的坑

- **测试通过不等于二进制可用**。涉及文件路径、子进程、环境变量的改动，要编译后再运行一次验证。编译后 `import.meta.dirname` 是 `/$bunfs/root`，不要用它去定位磁盘上的文件。
- **Dispatcher 也在 Linux 上运行**（试用，`kb/docs/multi-device.md`）。用到 `launchctl`、`sysctl`、`ps` 的选项、`/usr/bin` 下只有 macOS 才有的程序或 macOS 的行为时，写清楚 Linux 上怎么办：换一种读法，或者明说没有。按系统分支的函数把 `platform` 做成参数，测试在 Mac 上就能走 Linux 的分支。
- **启动 Dispatcher 的测试和脚本都要指定 `VIBENCH_HOME`**，指到临时目录里（单元测试在 `Config` / `loadConfig` 里传 `vibenchHome`，不传就是类型错误）。`state_dir`、SSH 密钥、附件、worktree 的默认位置都在它下面。
- **守卫是默认拒绝**：根目录解析成正式目录 `~/.vibench` 时，只有已安装的服务（二进制就是 `<根目录>/bin/vibench-dispatcher`）能启动，其余在写任何东西之前以 1 退出，标准错误是 `ERROR refusing to use … as the Vibench home …`。新写的开发脚本被拦就是忘了设 `VIBENCH_HOME`。
- **两个 Dispatcher 不能共用一个 `state_dir`**：设备库 `sessions.sqlite` 一个目录一个库，启动时各自按登记结束对方的进程组、各自补 `lost`。默认目录带着 Server 的主机和端口，就是因为本机 dev 和 live 的 Dispatcher id 相同（都是 `dsp_<主机名>`）。改了 `server_url` 的主机或端口就换了一个新目录、新设备库，Server 会把这台设备上的会话记成「设备上的记录丢了」：改之前先把 `sessions.sqlite*` 挪过去（`kb/docs/multi-device.md`）。
- **测试不写真实位置**：配对、密钥、安装的测试用临时 HOME、临时根目录和假的 launchctl。worktree 的测试在系统临时目录里用真实 git 建仓库，不在真实项目、`~/.vibench.dev/worktrees` 或 `~/.vibench/worktrees` 下建：dev 和 live 的 Dispatcher 在用它们。
- **Bun 的 WebSocket 客户端**：`pong` 事件存在但不在类型里；升级请求得到任何非 101 的 HTTP 响应（包括 401）时只能看到关闭码 1006、原因是空的（Bun 1.4.4 之前是 1002），看不到状态码，「Expected 101 status code」只在 `error` 事件里。所以 Server 对密钥错误改为接受升级后以 4401 关闭。
- **Bun 1.4 的 `toMatchObject` 带 `expect.any()` 这类非对称匹配器时，会把匹配器写回被比较的对象**：断言之后再读那个字段，读到的是匹配器（序列化成 `{}`）。之后还要用的值先取出来再断言，或者用 `toEqual(expect.objectContaining(...))`，它不改对象。
- **测试里不要对还没结束的 promise 写 `expect(promise).rejects` 或 `.resolves`，加了 `await` 也一样**：Bun 会就地再转一次事件循环，外面那一批里还没处理的通知全部丢掉。别的子进程的退出和输出永远等不到（并行的用例卡满时限），进行中的 WebSocket 把收到的关闭码报成 1006。先 `await` 拿到错误再断言，例如 `expect(await run().catch((e) => e.message)).toBe(…)`。
- **测试主体直接起 `node:child_process` 的子进程并等它的 `exit`，用 `test/support/event-loop.ts` 的 `test`**，不用 `bun:test` 的：`bun test` 从事件循环外面调用测试主体，机器忙时子进程在 `spawn()` 返回之前就结束，`exit` 会在挂上监听之前发出去，用例卡满时限。产品代码总在循环里面，没有这个问题；`Bun.spawn` 的 `exited` 也没有。
- **测试里不要给 `process.env` 设 `HTTP(S)_PROXY` 这类代理变量**：Bun 的 `fetch` 在同一进程里会继续用它们，`finally` 里还原了也一样，后面跑的测试连本机假 Server 都报 ConnectionRefused。要测继承来的代理被清掉，直接调用 `claudeEnvironment(proxy, 继承的环境)` 断言。
- **`Bun.spawn` 不传 `env` 时用的是进程启动时的环境**：测试里改 `process.env` 对它不生效，改动前的代码也会照样通过。要测子进程拿到的环境，把命令放到一个带着这些变量启动的子进程里运行（`test/support/git-command.ts`）。
- **起子进程的测试不让进程快慢决定结果**：不每条用例复制一份新的可执行文件（首次运行要过全机串行的 XProtect 扫描），用例不针对的时限设成够不到的长度，等具体的事件而不是固定的时间。做法见实现说明「herdr control（v14）」。
- **Agent SDK 的坑**（claude 的路径、系统提示词、`system/init` 和 `started` 的时序等）在实现说明「Claude 驱动（Agent SDK）」，改 `sdk-driver.ts` 或它的测试之前读。

## 各部分的规则

每条后面括号里是实现说明的节名，协议上的说法在协议文档同版本的一节。

- **Claude 代理和 halt**：所有 Claude 进程（含 inspect、版本查询）必须经过 `agents/claude/process.ts`，每次 query 和输入检查共享 `ClaudeGuard`。不要绕过 `claudeEnvironment` 的代理覆盖，不把 halt 降级成普通 interrupt：halt 必须结束空闲进程和工具进程组。停止意图先落盘，`halted` 不得被同时发生的 shutdown/stop 覆盖。代理只从 `Config.claudeProxy` 取（缺省值 `none` 只在 `loadConfig` 里给），新加用到代理的地方不自己兜底。配置与恢复规则见 `kb/docs/claude-safety.md`。
- **Agent 和 git 进程的环境（v9）**：启动 claude、codex 进程（会话和探测都算）一律用 `src/agents/environment.ts` 的 `agentEnvironment(env)`，不直接用 `process.env`：它去掉继承来的全部 `VIBENCH_*`（其中的 `VIBENCH_DISPATCHER_TOKEN` 能推出任何会话的 CLI 凭据），再加本地 runner 为本次打开生成的 env。Dispatcher 自己跑的 git 也用它（git 会运行仓库里 Agent 能改的 hook 和 `core.fsmonitor`），新加运行 git 的地方走 `src/git.ts`。去掉是按前缀，所以 Dispatcher 新加的配置环境变量必须以 `VIBENCH_` 开头。env 里有会话的凭据：不把 payload 或进程环境写进日志，测试读子进程环境时只取要断言的变量。（「会话的环境变量与 Claude 运行方式」）
- **Agent 的版本与更新（v47）**：更新只运行各家自己的 `update`。测试一律用替身命令行，对真实命令行运行 `update` 会同时影响 dev、live 和用户的终端，先问用户。断线不结束更新，停机才结束（实现说明「Agent 的版本与更新（v47）」）。
- **Claude 运行方式（v11）**由 `runtime.ts` 翻译。SDK 的 `settings` 只有最后一个生效。运行方式的键、认证覆盖和代理 env 合成一个对象，代理 env 在最后。进程环境的增删在 `claudeEnvironment` 之前做，删用 `delete`。
- **Claude 认证（v25）**由 `auth.ts` 处理。启动、恢复和探测走相同的认证覆盖与暂停门禁。每次 API 调用的 helper 只引用本次启动的私有凭证文件。启动失败、取消和退出均清理该文件，重启在连接前回收残留目录。帧诊断、SDK 事件和错误不得带 Key。见 `kb/docs/claude-safety.md`。
- **隐私授权与期限**：主线程不碰受保护的位置（iCloud 云盘、桌面、文稿、下载、`~/Library/CloudStorage`、`/Volumes`），授权框没人点时那里的 `open()` 一直不返回。新加碰用户路径的同步调用（`statSync` 之类）之前，先想它会不会落在那里；会的话照 `privacy.ts` 先起子进程探测。只读的 git 查询用 `gitQuery`（有时限、不取可选锁），改仓库的用不限时的 `git`：杀到一半会留下半个 worktree 或锁文件。没归类的异常只发 `internal_error` 和 `message`，堆栈进日志，不进 `detail`。（「隐私授权与期限」）
- **会话的启动选项（v23）**：MCP 服务的主机只放回环和 `server_url` 的主机，由 `SessionManager` 在做任何事之前查，主机名单不由 Server 给。凭据的值只在会话的 env 里，交给 Agent 的配置和进程参数里只有变量名（agy 没有变量替换，值从 stdin 传给它，不进参数和日志）。NO_PROXY 只放会话自己的 MCP 主机，三处环境都传，别处照旧清空。`ensureCwd` 只在根目录之下建，不收带 `..` 段的路径，跟着链接解析、建完再比一次；会拒绝的检查都放在建目录之前。没有新字段时两个驱动的选项和 v22 逐项相同；Codex 做不到的字段由驱动的 `assertSupported` 在建目录之前拒绝。`session.send` 的 `inputId` 只当 Claude 输入的 uuid 用，不解释、不存。`session.started` 的 `mcpServers` 只转述 SDK 的 `mcpServerStatus()`，只有带 MCP 服务的 Claude 会话查，只等这条会话自己的服务，连查询在内最多 5 秒，类型引用会话包的本地事件；必需服务是否连上由会话包判断。被取消的启动不报 `started`。改翻译或驱动的 `send` 后跑 `scripts/mcp-real.ts`。（「会话的启动选项（v23）」）
- **MCP 中继（v28）**：带 MCP 服务的会话一律经中继，主机检查仍对 Server 给的原地址。中继对 Agent 永远给一个应答，不主动断开、不回 5xx（两次就会被 claude 摘掉工具）；只有请求没发出去（TCP 探测连不上、连接被拒）才扣、才重试，发出去的不重发。它自己回的两句文字是 claude 原文，不改。会话结束时注销，扣着的丢掉，不要只靠连接断开。（「MCP 中继（v28）」）
- **Reporter（v15）**：只支持 Claude，Codex 在创建或恢复进程前以 `capability_unavailable` 拒绝。不加载用户设置，Bash 只按固定的 CLI/git 规则放行；`READ_WITH_CLI_GIT_RULES`（`permissions: 'read_with_cli'`）是协议对应的安全配置，改动须升协议版本。改权限前读协议文档「协议 v15：Reporter」和 `kb/docs/claude-code-behavior.md` J 节，改完跑 `test/reporter.test.ts` 和真实探针 `scripts/reporter-probe.ts`。（「Reporter（v15）」）
- **进程登记与结束（v18）**：发信号只对本 `state_dir` 里登记过、pid 和启动时间都对得上的进程组，不按命令行找、不扫全机；组长不在的还要用登记的 `seenAt` 证明是原来那一组，证明不了就不动。新加启动 Agent 进程的地方（探测进程也算）要经 `RecordProcess` 登记。读登记一律先列记录、后取进程表。哪个进程不属于会话由 Server 判断，Dispatcher 只报 `sessionId` 和 `held`。测试的替身进程组用 `detached` 的 `sleep`，登记目录用临时目录。（「进程登记与监控（v18）」）
- **会话里的 `pkill`、`killall`**：会话的 `PATH` 最前面是守卫脚本，匹配到不是本会话启动的进程就一个都不停。Codex 的命令另外要在 thread 的配置里设 `PATH`，值只能用 app-server 自己答的，否则 `apply_patch` 会找不到。拿不准的一律拦下，不放行；测试和试验的匹配模式只用自己临时目录里的标记。（「会话里按名字结束进程的守卫」）
- **设备自己运行的会话（v27，`sessions.*`）**：所有会话（`as_` 开头，Issue 的和 Coordinator 的）在这里用会话包跑在设备库 `<state_dir>/sessions.sqlite` 上，库是它们唯一的事件日志（`EventLog` 只编号、不存）；没有别的路径：协议里没有 `session.*` 命令、`event`、`ack`。库打不开、迁移失败、触发器不全或运行中写库失败时（D22）Dispatcher 照常运行，只是不带会话包（`sessions.*` 回 `store_unavailable`、hello 报 `unavailable`），不要让它变成整个进程起不来；库损坏时只把 `sessions.sqlite`、`-wal`、`-shm` 三个文件各自改名加 `.corrupt-<UTC>`，不用通配符、不删。开库后在别的写入之前先 `markBoot`；启动的顺序固定（清孤儿 → 开库 → 会话包和同步 → 补 `as_runs` 的 `session.ended` → `attachLocal` → tick → 连 Server），补 `session.ended` 必须在整理之前，否则正在送的输入会变成 `input_unknown`。关库一律 `close(true)`。设备库、备份和坏库的权限都是 0600，MCP 凭据（`as_secrets`）、Claude API Key 不进日志；不要在 Dispatcher 里写认识 Issue、Coordinator 的代码，设备库里的表名 `as_` 只是会话包的前缀。**设备侧会话包对 Server 可见的行为变了，就把 `PROTOCOL_VERSION` 加 1**（D26）：子设备只在协议版本不一致时自动升级。（「设备自己运行的会话（v27）」）
- **只做机械动作的命令**：停后台任务（v16）不检查 task id，停哪条由 Server 决定；附件（v12）只按命令写副本，不记录、不清理、不判断该给 Agent 哪些；`fs.*`（v10、v53）只读文件、列文件夹，不判断产物业务，也不判断哪个是 Project；`fs.create`、`fs.replace` 写什么、什么时候写由 Server 决定；`device.check` 只读状态，不安装或修改配置；`repo.status/prepare` 只做 git 读取和目录准备。
- **worktree（v8）**：只调用 git，不依赖 Worktrunk，不存任何 worktree 状态。比较路径一律先 `realpathSync`（macOS 的临时目录在符号链接 `/var` 下，git 报告的是 `/private/var`），返回给 Server 的 `path` 不做 realpath。`git worktree remove` 不加 `--force` 也会删掉被忽略的文件，所以 `tmp/` 必须在删除之前复制。普通目录先整体移到 `<worktreeRoot>/.removing/` 再去掉 git 登记，成功后和启动时串行清理，只动这里自己生成的目录，不能动还可能回滚的目录。（「worktree 与子设备目录」）
- **配对、安装与自动升级**：`pair` 不覆盖其他 Server 的或不完整的配置，`--replace` 只换四个身份键、其余每一行原样保留。`service install` 仅由编译二进制执行；bootout 成功不代表 job 已消失，要等 `launchctl print` 退出码 113 再 bootstrap。自升级先换二进制再写 `.version`，源码模式拒绝自替换。（「配对、设备身份与自动升级」「安装（service install）」）
- **SSH 访问闸门**：`access.*` 先写临时文件再替换，只修改带精确 `vibench:<id>` 标记的 authorized_keys 行。闸门里 Git 与 `/usr/bin/rsync` 按绝对路径执行，不依赖 sshd 的 PATH，不经 shell 解释 `SSH_ORIGINAL_COMMAND`；`ssh-gate` 不过根目录守卫。真实 ssh 的验证先备份真实 authorized_keys，不绕过用户授权。（「设备检查与 SSH 访问闸门」）
- **herdr（v13 桥、v14 control）**：默认关闭，`herdr = true` / `VIBENCH_HERDR=true` 才创建桥，同机通常只给 live 打开。绝不读取继承的 `HERDR_*`。只搬运快照和帧，不解释 Agent 状态、不改写输入。真实验证和探针只用自己的命名 session，每条 CLI 命令带 `--session`，结束后停掉它并核对无残留进程，不碰用户默认 session。停桥（`stopHerdr`）是错误边界：control 收尾失败只记一行，照常结束会话。herdr 升级后重跑 `scripts/herdr-probe.ts`。（「herdr 桥（v13）」「herdr control（v14）」）

## Codex

- **按契约准入**：CLI 版本只用于诊断，不设数字门槛，不维护逐版本白名单。`contracts.ts` 校验实际消费的核心响应和生命周期字段，允许附加字段；契约不兼容就明确失败，不自动换模型、模式或 thread。
- **送达未知不重发**：发送回执不完整是 `send_unknown`，不自动重发输入。
- 每个会话一个 app-server；恢复用原 thread，不创建替代 thread。`driver.ts` 只执行原生操作，解释原生事件、生成 Plan 版本和决定恢复都在 Server。
- 新建和恢复 thread 都按名字禁用 `herdr`、`herdr-coordinator` 两个 skill，不可配置。恢复必须重传：原生 thread 不跨 app-server 保留这个覆盖。
- `systemAppend` 不能改写用户 prompt；Codex 只在新 thread 注入，恢复时忽略新参数。
- 坏的关键通知先以 `vibench/protocolError` 保存原文，再关闭进程并上报失败；未知的无关通知原样转发。
- 首期不支持 Codex side、secret、审批和 MCP elicitation；`reporter` 和 `session.stop_task` 返回 `capability_unavailable`。
- 四个文件的分工、`agent.inspect`、打开时的核对和手动真实实验见实现说明「Codex」。

## agy

- **默认直连**：不跟随 `claude_proxy`，不继承代理变量，只认 `agy_proxy`。新加起 agy 进程的地方都经 `agents/agy/process.ts`，它还去掉会让 agy 改成按量计费的 API key 变量。
- **用用户自己的 `~/.gemini`**：不读凭据，不调 `authenticate`，不改它的配置，不清理它的历史。
- **回合由驱动认**（`turns.ts`）：agy 不说回合的始末。改发送、打断、压缩的次序之前先读实现说明「agy」。
- **送达未知不重发**，恢复用原会话，失败不新建。
- 做不到的选项（plan mode、只读权限等）在 `assertSupported` 里以 `capability_unavailable` 拒绝，不悄悄忽略。
- 真实 agy 花用户的订阅额度：实验用 `gemini-4-neon-low`、临时的 `--gemini-dir` 和 cwd，数着次数，不改 HOME。

## Pi

- **默认直连**：不跟随 `claude_proxy`，不继承代理变量，只认 `pi_proxy`。新加起 Pi 进程的地方都经 `agents/pi/process.ts`。
- **用用户自己的 `~/.pi/agent`**：不打开 `auth.json`，不改它的配置，不清理它的历史。
- **打开以后先核对再发消息**：型号、档位不对时 Pi 会悄悄换成别的。改启动参数、报到或核对之前先读实现说明「Pi」。
- **`vibench.ts` 在 Pi 里运行**：以文字形式带进二进制，只能引用 `node:` 模块，不引用仓库里的别的文件。
- 回合由驱动认（`turns.ts`），送达未知不重发，做不到的选项以 `capability_unavailable` 拒绝。
- **测试和试验里真实的 `pi` 只对着替身模型、在临时的 HOME 里跑**（`test/support/pi-stubs.ts`），不对用户的 Pi 运行 `pi update`。升级 Pi 以后跑 `scripts/pi-surface.ts`。
