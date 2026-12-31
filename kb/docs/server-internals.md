---
created: 2026-11-15
updated: 2026-12-30
tags:
  - server
  - implementation
---

# Server 实现说明

写给要改 `apps/server` 某一块的人：每个文件做什么、安装版多出的变量和入口、几块代码各自的实现规则和测试写法。任何改动都要守的规则和迁移的写法在 `apps/server/AGENTS.md`；本文不重复这几处，只说代码在哪里：

- 接口、错误码、推送，Issue、会话和提交的状态与数据结构：[Server 接口](server-api.md)。
- 与 Dispatcher 的约定：[Dispatcher 协议](dispatcher-protocol.md)。
- 发给 Agent 的文字有哪几处：[agent-messages](agent-messages.md)。
- 命令行工具怎么用：[server-cli](server-cli.md)。

文中的路径没写前缀的都相对 `apps/server/`，表里的文件名相对那张表标题里的目录。多数源码文件顶上的注释说明它做什么、为什么这样做，下面的表只是索引。

## 启动与安装版

`src/main.ts` 读配置（`src/config.ts` 的 `loadConfig`，全部环境变量都在这个文件里）、建运行时（`src/runtime.ts` 的 `createRuntime`：把数据库、网关、各个服务、中转和定时检查接在一起），再调 `startRuntime`：依次走旧会话、会话包和 Coordinator 的恢复，然后监听。测试用同一个 `createRuntime`，经 `RuntimeOptions` 换掉出站请求和时限。

安装版（`kb/plans/2026-11-13-release-install/release-package.md`）由 `vibench service-run server` 启动当前版本的 `bin/vibench __server`（0.33.0 起 Server 编进 `bin/vibench`，见 `kb/docs/cli-internals.md`「Server 的入口」；之前的包是它的 Node 跑 bundle `server/main.mjs`），只给环境变量，不读 `.env`（编译时关掉了 Bun 对运行目录 `.env` 的自动读取）。比 dev 多的几个变量：

| 变量 | 作用 |
|---|---|
| `VIBENCH_AGENT_KEY` | Agent 命令行凭据的密钥（`domain/agent-access.ts`）。安装版只设它，不设 `VIBENCH_DISPATCHER_SECRET`，Dispatcher 只认设备令牌；没设时用 `VIBENCH_DISPATCHER_SECRET`（dev、stack、e2e）。两个都没有不启动。 |
| `VIBENCH_ANTHROPIC_PROXY` | Server 请求 Anthropic 时使用的 HTTP(S) 代理。未设则用 `VIBENCH_PUSH_PROXY`（安装版由 `server.push_proxy` 提供）。两项皆未设时直连。 |
| `VIBENCH_VERSION` | 安装的版本（semver），发给设备的 Dispatcher 和命令行都报它（`X-Vibench-Version`、`X-Vibench-Cli-Version`），owner socket 的 `server_status` 也报它。没设时各读 checkout 里的 `package.json`。 |
| `VIBENCH_RESOURCE_DIR` | 包里 Server 的资源目录（`current/server`），必须是绝对路径。迁移在它的 `drizzle/` 下（`db/client.ts` 的 `migrationsDir`，`runtime.ts` 按 `config.resourceDir` 传）；发给设备的两个二进制默认是 `<它>/../bin/vibench`、`<它>/../bin/vibench-dispatcher`，显式的 `VIBENCH_CLI_BINARY`、`VIBENCH_DISPATCHER_BINARY` 优先。编译进二进制后 `import.meta.dirname` 是 `/$bunfs/root`，没有它就找不到迁移。旁边的 `<它>/../devices.json` 列着和这个版本一起发布的别的平台的设备程序（`http/device-programs.ts`）。 |
| `VIBENCH_MIGRATION_BACKUP` | `off`：迁移前不做 `.bak-*` 副本（`apps/server/AGENTS.md`「迁移」第 1 条）。只有升级时的那次启动设它。 |
| `VIBENCH_HELD_BY`、`VIBENCH_LOCAL_DISPATCHER_ID` | 升级标记 `run/upgrade.json` 的绝对路径，和本机 Dispatcher 的 ID。只有启动器在升级时设，见下面「升级还没确认时不开门」。 |
| `VIBENCH_WEB_BIND` | 仅在同时配置 `VIBENCH_WEB_DIST` 和 `VIBENCH_WEB_PORT` 时增加局域网入口。与 CLI 共用 `@vibench/connection/web-bind` 校验具体的局域网或 tailnet IPv4 地址。 |
| `VIBENCH_DEVICE_BINARIES_DIR` | 别的平台的设备程序在本机的目录，绝对路径，下面是 `<平台>/vibench-dispatcher` 和 `<平台>/vibench`。目录不在或里面没有这个平台，就只靠 `devices.json` 跳转。安装版的启动器总是设成 `<根目录>/device-binaries/<版本>`，`pnpm stack up --linux` 也用它。 |
| `VIBENCH_INSTALL_ROOT` | 这个 Server 所在的安装目录，只有启动器设。有它才能从网页更新，见下文「从网页更新」。 |
| `VIBENCH_DEVICE_DOWNLOAD_BASE` | 稳定版跳转去取设备程序的地址，默认是 GitHub Release，必须是 HTTPS 或回环地址。只给测试和发布演练改。 |
| `VIBENCH_DEVICE_BIND`、`VIBENCH_DEVICE_PORT` | 子设备入口（`http/device-entry.ts`）：设了 IP 才在它上面监听，端口默认 4631。规则见 server-api「子设备入口」。 |

**升级还没确认时不开门**（`src/held.ts` 的 `HeldDoors`，`kb/plans/2026-12-23-in-app-update/transaction.md` T5、T6）：`VIBENCH_HELD_BY` 指的文件在启动时还在，Server 就只做到「能检查」：owner socket、浏览器入口、主端口照常监听，中转、直连、局域网、子设备入口都不开，定时工作（会话、Coordinator、通知、清理文件、检查更新）也不开始。这时可能还要退回旧版本，写进库的都会丢，删掉的文件回不来。每 250 毫秒看一次，文件没了就按平时的顺序打开其余的，不用重启。没有这个变量时启动顺序和以前完全一样，`test/startup-order.test.ts` 守着。

**把旧写法的 `coordinator.yaml` 换成冒号**（`src/domain/config-notation.ts` 的 `ConfigNotation`，`kb/plans/2026-12-25-pi-support/notation.md`）：开门以后第一件事，等主设备连上就做，只有安装版做（`config.version` 有值）：dev 和 live 读同一份全局配置，dev 先换了，live 的旧版就读不出来。

- 名单是全局那一份，加上主设备上没有删除的 Project 的。Project 的先发 `repo.validate`，只看它报不报授权的错，免得读文件时卡在系统弹窗上。读用 `fs.readBytes`，写用 `fs.replace`，中间被人改过就重新读，最多三次。
- 表 `coordinator_config_rewrite` 只有一行，`remaining` 记做到哪里：`null` 还没换，`[]` 换完了、以后不再看，否则是没写进去的 `{ path, error }`，下次启动只试这几个。后来加的 Project 不换。
- 读配置的（`host.configReady`）遇到正在换就等它，最多 10 秒，再照常读。
- 库里存的设置（`crd_coordinators.preference`）由迁移 `coordinator_config_colon` 换，更新失败时跟着库一起恢复。命令行回滚时也看这个迁移在不在旧版的包里，来判断旧版认不认冒号，所以不要改它的名字。

- HTTP：`http/held-gate.ts` 在所有路由之前，规则见 server-api「Web 接口版本」的「正在更新」。
- Dispatcher：`gateway.ts` 收到 `hello` 时先问 `admits`，不是 `VIBENCH_LOCAL_DISPATCHER_ID` 就用 1013 断开。不能只看是不是回环连接：子设备可能经转发进来，来源也是 127.0.0.1。
- 这时从 owner socket 加入中转或 `on` 只写进注册文件，开门时才连；`direct_set` 报 `direct_unavailable`。

**有没有新版**由 `src/domain/update-check.ts` 查，要不要等其他平台的设备程序由 `src/domain/update-waiting.ts` 判断，规则见[接口说明](server-api.md)「稳定版更新」。清单和设备程序的 JSON 由 `src/domain/public-files.ts` 取：安装版运行 `vibench __update get`（代理的顺序只写在命令行里），没有安装目录时直接 `fetch`。时限到了或 Server 关闭时，结束自己启动的那个命令行进程。

**从网页更新**（`src/domain/updates.ts`，[updater.md](../plans/2026-12-23-in-app-update/updater.md)）：Server 只做两件事，运行 `<安装目录>/bin/vibench __update start|cancel`（`src/domain/updater-command.ts`），和读 `run/update.json`、`versions/.ready/ready.json`、`run/upgrade.json`、管理锁。它不下载、不换文件、不停服务。

- `VIBENCH_INSTALL_ROOT` 由启动器给，没有它（开发环境、`pnpm stack`）时是 `not_installed`。`config.install.env` 是子进程的全部环境，Server 的密钥和其他 `VIBENCH_*` 不在里面。
- 文件不用监视：进行中或有人拿着锁时每 0.5 秒读一次，平时每 2 秒一次。更新程序用改名替换文件，监视容易漏。变了才推 `update.changed`，`impact` 变了不推。
- 动作排成一队，一个做完再做下一个，每个开始时重新看一遍现场。同时来的重复请求因此只做一次。
- 「正在进行」而管理锁连续 15 秒没人拿，显示为意外停止（`goneRun`），不改文件。

包里另有两个给 `vibench` 和构建脚本用的入口，参数写在各自文件开头。安装版经 `bin/vibench` 的隐藏入口运行它们（`__db-tools`、`__server-cli smoke`；`relay`、`set-user`、`session-stop`、`verification-remove`、`dev-to-live` 同样经 `__server-cli <名>`）；在 checkout 里和 `src/cli/` 的其他脚本一样用 `mise exec -- bun src/cli/<名>.ts` 运行。`dev-to-live`、`verification-remove` 只在作为主模块时自己运行，隐藏入口调它们导出的 `devToLive`、`verificationRemove`：

- `src/cli/db-tools.ts`（逻辑在 `src/db/tools.ts`）：库的快照、完整性、迁移条数、一台设备上全部项目的目录（`project-paths`，回滚时换配置文件的写法用）、把设备库里一个 Agent 的会话记成已结束（`end-device-sessions`，退回不认识它的版本之前用，要先停下 Dispatcher）、在拷贝上试迁移（`migrate-check`；在二进制里必须给 `--migrations`，默认目录不存在时报 `usage`），以及 live 切换回退用的 `clear-device-token`：Server 停着时清掉领养给设备设的令牌，让旧形态的共享密钥重新能连。它要拿到 Server 的 owner 锁，锁的目录默认是库所在 `data/` 旁边的 `relay/`，别的布局用 `--state-dir`。
- `src/cli/smoke.ts`（逻辑在 `src/smoke.ts`）：构建时对解出的包跑一次，用包自己的 `bin/vibench` 和迁移建空库、启动、应答（含 Web 的首页和一个静态文件），拦住打包弄坏的东西。

## 代码地图

### `src/` 顶层与 `src/gateway/`、`src/db/`

| 文件 | 作用 |
|---|---|
| `main.ts`、`runtime.ts`、`config.ts` | 见上面「启动与安装版」。 |
| `bus.ts` | `WebEventBus`：事务提交后给 Web 的推送事件（类型是 `@vibench/http` 的 `PushEvent`）。 |
| `packages/perf/src/stalls.ts` | 主线程停顿的记录：定时器晚到就记一行，写明期间谁跑了多久。怎么读见 [server-cli](server-cli.md)「看 Server 的日志」。 |
| `packages/perf/src/sampler.ts` | 设置了 `VIBENCH_PERF_DIR` 才启用采样。Bun 进程内的 inspector 每 10 秒换一段，停顿检查先取证再换段，至少 1 秒的停顿列出最多 10 段程序。采样不可用或设置 `VIBENCH_PERF_SAMPLER=off` 时写 `stack: null`。 |
| `relay/rpc.ts`、`relay/host.ts`、`auth/owner-commands.ts` | 仅 owner socket 接收 `perf_record` 和 `perf_memory`，绕过变更设置的串行队列。录制复用采样器，独占 5 到 120 秒，停机取消等待，写完已取得的记录。对象计数取自 `heapStats`，不取堆快照。见 [录制和内存](performance.md#录制和内存)。 |
| `runtime.ts`、`logger.ts`、`packages/perf/` | 安装版每分钟汇总请求、命令、工作、报错、SQL 和资源用量。每小时看一次库和最长 Thread，满 6 小时后等一个没有请求的分钟再数堆中对象。停机等正在处理的请求结束，写完最后一段和小时样本。 |
| `http/app.ts`、`http/web-entry.ts`、`relay/{ingress,http-tunnel}.ts` | 请求从第一个中间件到发完或断开。用异步上下文归集 `db/statements.ts` 的查询和 `gateway/gateway.ts` 的命令。隧道上传从第一块正文算接收时间。登录后的普通 API 回答用 `Server-Timing` 传固定段名和毫秒数，隧道压缩后追加 `gzip`。发送用时只进本机记录。 |
| `errors.ts`、`ids.ts`、`logger.ts` | `AppError`（要让 Web 看到的错误，别的一律 500）、带前缀的 ULID（`newId`）、日志。 |
| `gateway/gateway.ts` | Dispatcher 网关（`DispatcherGateway`）：握手、心跳、命令与答复的配对（没有原始事件和确认，B10 删了）；设备上的会话发来的消息交给 `onSessionsMessage`，回答经 `sendSessionsMessage`（类型上发不了带 Key 的那种）。 |
| `db/schema.ts`、`db/client.ts` | 表的定义；打开数据库、执行迁移（`openDatabase`）；只读打开（`openDatabaseReadOnly`，Bun 下也打得开没有 `-wal` 的 WAL 库）。迁移文件在 `drizzle/`。经 drizzle 执行的语句由 `db/statements.ts` 按 SQL 文本复用，同一段只预编译一次；`db.$client` 是连接本身，不经过它。WebSocket 的服务端和连中转的客户端都用 npm 的 `ws`，经包别名 `ws-npm` 引入：`maxPayload` 在帧进内存之前挡住超长帧，以 1009 关闭（Bun 换上的内置实现不认它）。 |
| `db/tools.ts` | 安装版对库做的事（见上）。 |

### `@vibench/sessions` 的会话 `src/domain/agent-sessions.ts`

Issue、Reporter 和 Coordinator 的设备会话（ID 前缀 `as_`）由包 `@vibench/sessions` 管（`packages/sessions/AGENTS.md`）。会话在设备上运行（Dispatcher 的设备库，`kb/plans/2026-12-07-runtime-layering/sessions-on-device.md`），Server 这边是它们的**代理**（`createSessionsProxy`，`packages/sessions/src/remote/`）：实现包向上的同一个接口（`SessionsApi`），读的是设备推上来的副本，写的是待送的命令。第 6 期起 Issue 和 Reporter 的会话也走它（owner `issue`、`reporter`，下面「Issue 会话」）；旧的会话模块（`domain/sessions/`）和 Server 存原生事件的 `session_events` 在 B9 删了。

Server 的库里和它们有关的表（`packages/sessions/src/remote/schema.ts`，迁移在 `drizzle/20261209054930_sessions_replica`）：

| 表 | 内容 |
|---|---|
| `as_replica_sessions`、`as_replica_items` | 副本：设备库里 `as_sessions`、`as_items` 的行，列和设备库一样（D11），设备推来整行覆盖。读出来的状态和 item 由包自己的读代码算，不另写一份。 |
| `as_replica_sync` | 设备盖不到的、Server 自己记的：会话开在哪台设备、用不用 Claude API 凭证和用谁的、Server 是否见过它死了或丢了、副本和事件各到第几号（`replicaSeq`、`eventId`）、设备离线的等待。`origin` 为 `legacy` 的是升级前的旧会话（没有设备上的正本，只读，`dead`）。 |
| `as_replica_outbox` | 使用者（Coordinator）认领的事件：设备推来的和代理自己写的（设备离线超过宽限、设备上的记录丢了、命令被拒）排在一起，按设备给的 `uid` 去重。 |
| `as_commands` | 待送的命令（`open`、`send`、`interrupt`、`stop`）：每条会话一次一条，状态 `pending` / `sent` / `done` / `failed`，`confirmed` 表示副本已经显示了它的结果。`sent`（发了、没等到答复）的在 Server 启动时改回 `pending`，设备按键去重。已答复的命令在会话结束 30 天后清掉。 |
| `as_device_stores` | 每台设备上一次报的设备库 ID：变了就说明设备库被换过，这台设备上还没死的会话记成「设备上的记录丢了」。 |

Server 上没有这些会话的原生事件，也没有原来的 `as_sessions`、`as_items`、`as_events`、`as_outbox`（迁移删了）。排查原生事件读设备库（`kb/docs/server-cli.md`）。定时规则（回合安定、空闲释放、额度到点、恢复、Claude 暂停）都在设备上，Server 的 `tick` 只管设备离线的宽限、命令的重送和清理。`AgentSessions`（`domain/agent-sessions.ts`）是代理的 host：`link` 把四条 `sessions.*` 命令经网关的 `sendCommand` 发出去，答复用 `sendSessionsMessage`，带 Claude API Key 的答复用 `sendClaudeApiKey`（连接不受保护时不发，回 `claude_api_transport_unprotected`，记一条 `security:` 警告，Key 和这一帧不进日志）；`files` 是接在网关上的文件命令（附件、读设备上的文件）；`recordQuota` 记哪个设备的额度变了，处理完一帧后推一次 `device.updated`（抛错时不推）。

网关的钩子怎么分流（都在 `runtime.ts`）：

| 钩子 | 做法 |
|---|---|
| `onSessionsMessage` | 设备发来的 `sessions.replica`、`sessions.event`、`sessions.synced`、`sessions.claude_api.request` 全交 `AgentSessions.onFrame`。协议错误（别的设备的会话、对不上的行、跑在副本前面的事件）抛 `ReplicaRejected`，网关断开连接。 |
| `onHello` | 代理的 `onHello` 给 welcome 的 `sync`（每条会话两边各到哪里、`known`）；`sessionsConfig`（`serverUrl`、空闲时限、自动恢复开关、拒绝请求的文字）也在这里给。 |
| `onReady` | welcome 发出之后调代理的 `onReady`。命令等设备发来 `sessions.synced` 才开始送。 |
| `onDisconnect` | 通知代理：这台设备不再算「已对完账」，命令停送，在途的当作没答复（重连、`sessions.synced` 之后按键重送）。 |
| `beforeCommand` | `guardCommand`：Claude 暂停时 Server 不发 `agent.inspect`、`agent.version`、`agent.update`（对 Claude）。会话的命令不再上线，门在设备上的会话包里（`claudeBlocked`）。 |
| owner socket 的 `stop_session`（`pnpm session:stop`） | `as_` 会话走 `AgentSessions.stop`：已经结束的报 `session_ended`（和旧模块不同；包里的 `stop` 自己仍是幂等的）；设备离线报 `dispatcher_offline`；否则在事务里调代理的 `stop`，事务成功后才开始等，等到副本显示会话真的结束才返回，最多 120 s（`STOP_WAIT_MS`），超时报 `session_not_stopped`。命令行和管理 socket 等 135 s（`STOP_SESSION_TIMEOUT_MS`），比 Server 长，这个超时才传得到命令行。分流按代理记的 owner（`issue-sessions/events.ts` 的 `issuesOwner`：`issue`、`reporter` 是 Issue 这边的，别的 owner 是会话包自己的），不按 ID 前缀；Issue 的会话在设备上时走 `IssueSessionService.stopSession`。 |

其余接线：

- **启动**（`startRuntime`）：先对 Issue 的会话和代理各做一次 `recoverAfterRestart`（代理把 `sent` 的命令改回 `pending`），再调 `CoordinatorService.endUpgraded`，然后才 `coordinators.recover()` 和监听。`endUpgraded`（`domain/coordinators.ts`）结束每个还挂着升级前旧会话（代理的 `legacy()`，即 `as_replica_sync.origin = 'legacy'`）的开着的 Coordinator：Router 当前的会话或任何没归档的 Worker 的当前会话是 legacy 就走现有的 `end`，Thread 上那条 `coordinator_ended` 带 `cause: 'system_upgrade'`；每个 Coordinator 只结束一次（Thread 上已有带这个原因的 `coordinator_ended` 就跳过：重开之后没归档的 Worker 还挂着旧会话，不能每次启动都再结束）。
- **额度**：设备的 host 在同一个事务里把观测写进 `as_reports`，随一批副本的最后一帧推上来；代理在落游标的事务里调 `recordQuota`（`agent_quota` 的 `session_id` 指向 `sessions` 表：Issue 和 Reporter 的会话那里有行就写，Coordinator 的没有就留空）并去重。这个变了，`onFrame` 处理完推一次 `device.updated`。余额观测同样随副本带上来，提交之后才调 `markBalanceLow`、`clearBalanceLow`（它们会当场推给 Web）。
- **被拒的请求**（总 plan 的 K12）：格式在 `@vibench/sessions` 的适配层（`adapters/decline.ts` 和 `claude/`、`codex/` 各自的 `decline.ts`），文字是 `@vibench/prompts` 的 `composeReply`，Server 在 welcome 的 `sessionsConfig.declineWords` 里下发给设备，设备按它拼（`test/decline-response.test.ts` 对照两边每一句）。
- **设备页**：`runningSessions` 是代理的 `runningCount`；旧表里升级前留下的行（只读）不算。进程分类按代理记的 owner 分：会话包自己的（Coordinator 的）活会话照下面「进程监控」处理，其余 owner 的活会话进程组不列出、不算未归属、不能从设备页结束；Issue 和 Reporter 的会话按 `sessions` 表联到 Issue，状态由 `factsOf` 从副本读。会话结束后进程还在的，照常算未归属。
- **Coordinator 读会话**：`coordinator-views.ts` 读代理（Router 的 Agent、Model、Effort 来自 `sessions.get()`，Worker 的随 `workerViews` 一次读出），不再查表。详情、列表、`coordinator.updated` 和 Thread 一页的查询数与 Worker、任务、条目的数量无关（`test/coordinator-queries.test.ts`）：列表和推送的摘要都走 `coordinatorSummaries`，条目的归属和文件由 `entryReads` 按页读一次。
- **会话没有看得见的变化就不推送**：设备的每一帧都经代理的 `onChange` 通知一次，`SessionChange.session` 说会话这一行有没有变，`lastSeq` 和 `updatedAt` 不算（`remote/proxy.ts` 的 `COUNTERS`，写的是不算的列，新加的列默认算变化）。它是 `false`、又没有条目时，`coordinator-push.ts` 不算摘要也不推，`issue-sessions/push.ts` 不推会话。对账完成（`sessions.synced`）时没有帧能说明「正在补发」结束了，代理给这台设备没结束的会话各通知一次。
- **定时器和重启**：`main.ts` 和测试的 `startFileTestServer` 走同一个 `startRuntime`。监听后每秒先调代理的 `tick`，然后调 Coordinator 的 `tick`（`RuntimeOptions.agentSessions.tickMs`，测试可给 0、自己调）。`close` 先停定时器，按 Coordinator、代理的顺序关闭。Server 重启不影响设备上的会话：Dispatcher 和进程都不动，设备重连后对账、补推，Coordinator 再往下处理。
- **Server 停着时**：设备上的 Coordinator 会话照常工作；需要 Server 的（启动、送输入）排着等，Server 回来自己接着做。有一处不能靠这套机制：Server 不在超过约半分钟，正在工作的会话里 claude 会把 Server 上的 MCP 工具摘掉、回来也不再连上（实测 30 秒内能自己恢复，120 秒不行），所以发布和排查时单独重启 Server 不要停超过约 20 秒（`kb/known-issues.md` KI-147，`kb/docs/deployment.md`「设备库」）。
- **测试**：`test/agent-sessions.test.ts`（新旧并存、重连、额度、设备页、应急停会话、拒绝、定时器、Server 重启）；`test/sessions-schema.test.ts`（包的表和迁移一致，K23）；`test/coordinator-router-retry.test.ts`、`coordinator-upgrade.test.ts`、`device-sessions.test.ts`（网关出口检查、兜底）。测试里的假 Dispatcher（`test/support/fake-dispatcher.ts`）带一台假机器（`fake-machine.ts`：会话包的 `FakeSessionsDevice` 加设备库），会答 `sessions.*`；往一条会话塞事件只用它的 `emit` 或 `deliver`，写法见 `apps/server/AGENTS.md`。对着真实 claude、codex 的检查是 `src/cli/sessions-real.ts`。

### Issue 会话 `src/domain/issue-sessions/`

第 6 期的目录（`kb/plans/2026-12-07-runtime-layering/issue-on-sessions.md`）：Issue 的会话的全部命令、读取和事件。一条会话在 `as_replica_sync` 里有行就是设备上的（会话包跑在设备上），状态和条目都读副本；没有就是升级前的（B9 的迁移把它们写定了），读 `sessions`、`session_items`，只读（`readOnly: 'legacy'`，写接口 409 `session_read_only`）。选路的开关（`VIBENCH_ISSUE_ENGINE`）在 B9 删了。

| 文件 | 作用 |
|---|---|
| `facts.ts` | `factsOf(tx, 会话行)`：这条会话现在的状态、进程、回合数、观测和是否只读；`withFacts` 把它叠回行上给 `toSessionView`；`storedFactsOf` 给直接写 SQL 的一次性脚本。新路的会话从副本算成旧列的样子：结束原因 `failed` 读成 `failed`，`stopped` 和自己退出（`lost` 且原生原因 `exited`）读成 `ended`，其余（丢了、暂停、释放）读成 `interrupted`；`autoResume` 是 `continue`（设备会自己带回来）或 `idle`，恢复没成就是 null；只读只看 `dead`（设备上没这条会话了），`path_not_found` 那种不算；`updatedAt` 取业务行和副本行里晚的那个；设备还没推上来时是 `starting`。 |
| `items.ts` | `itemTable`、`itemTablesOf`：条目在哪张表（`as_replica_items` 或 `session_items`，共有的列同名）；读条目和请求的入口（照旧 `service.ts` 的读法，不带读之前的修复）。副本的用户消息把 `delivery`、`origin` 存在列上：整行读出来先过 `itemRow`（`queued`、`sending` 读成 `pending`，`issueItemVersionId` 是 null），只取 `data` 的查询用 `itemData`，SQL 里问送达和来源用 `deliveryOf`、`originOf`。会话、条目、请求的 HTTP 读走这里（`asRead`）：plan 叠上版本；`dead` 会话还在等的提问和权限请求读成 `cancelled`（`isDead`），`waiting.ts` 也不再等它们，关注让给出错或由 `recovery_failed` 收掉。 |
| `events.ts`、`reactions/` | 订阅代理的 `onEvent('issue')`：每个事件一个事务，先 `consume` 再做反应（每种事件一个文件），提交后推送，再按 `After` 叫 Reporter、看 git、结算合并。会话按事件的 `sessionId` 找业务行，不信事件里的 owner；Issue 已结束或正在结束（`IssueSessionService.isEnding`）只补历史；不是主会话不改 Issue 的状态和关注。反应抛错这条事件留着、这条会话后面的事件跟着等，按 1 秒起翻倍到 60 秒再试，别的会话照常。`input_failed`、`input_unknown`、`waiting`、`resumed` 不改 Issue，靠推送。 |
| `push.ts` | 订阅 `onChange`，owner 是 `issue` 的：推条目（plan 叠上版本）和 `session.updated`（会话变了才推）。只给界面，丢了下一页再读。 |
| `wait.ts` | `settleWithin`：HTTP 写接口等副本里出现结果（I17），副本变化和该会话的业务事件处理完成后都检查结果，另按 `pollMs` 轮询（命令被答复不一定改会话），到时限给 `undefined`。计时器可注入。 |
| `plans.ts` | plan 的状态只看版本：`planRequestView` 按 `(sessionId, requestId)` 把版本叠到请求条目上，用户删掉的版本记在 `removed_plan_requests`（还在等的读成 `cancelled`，已回答的照旧 `answered`；版本还没建的不算删掉）；`versionOfRequest`。版本和它的请求条目只按这一对关联，`session_items.issueItemVersionId` 只剩旧模块在读。设备上的会话：`request` 事件经 `addRequestedVersion` 建版本、取消更早的版本（`reactions/request.ts`），进程看到别处给的回答时 `request_closed` 把版本记成 `closed`；`planStillWaits` 给 `waiting.ts` 判断这个请求还算不算在等（设备的时间线不改，靠版本叠上去）。Reporter 交的 plan 在 `issue-sessions/reports.ts` 里经 `addRequest` 进设备的时间线，版本和活动先写，条目编号等 `request` 事件到了再补到活动上，设备不在线时活动照样能读。 |
| `service.ts`、`launch.ts`、`lifecycle.ts`、`removal.ts`、`removal-scope.ts`、`guards.ts`、`in-flight.ts`、`writes.ts` | 用户命令的入口（`IssueSessionService`）：启动、重试、新建会话、执行 plan、合并、rebase、接力的 Review 和验证、排队准入和取消、结束、重新打开、删除。检查和回答照旧模块一个个对过去（`test/support/differences.ts` 列着有意不同的地方）。开会话（`launch.ts`）在一个事务里写业务行（状态列留缺省）、`open`（带 `owner: 'issue'` 和策略）、`send` 第一条消息、出队、记活动；然后等设备的结果最多 `commandTimeoutMs`（I17），没等到回 `startError: null`，结果靠推送。停用 `stop` 再等它结束，最多 120 秒，到时 409 `issue_busy`、什么都不改。主会话只读时重试另开一条，快照、第一条消息和图片照抄旧的。策略（自动恢复、额度后继续、后台任务时限）只给没结束的 Issue 的主会话：被接替、Issue 结束时 `configure` 成 null，重新打开时还回去。删除：先停（设备不在线不等），再一个事务删业务行，`proxy.forget` 设备上的那些。准入的那次启动在设备上失败：排队项放回、记失败，Issue 回到排队前，关注是 `queue_failed`；之后同一次启动的失败只补历史（`reactions/start-failed.ts`）。设备不在时不开接力、不结算合并，设备就绪（`onReady`）再做。`removal-scope.ts`：删除会话的范围和引用盘点；`writes.ts`：写业务行并生成推送。 |
| `commands.ts`、`pending.ts` | 一条会话的命令（`IssueSessionCommands`，`IssueSessionService` 转过去）：发消息、恢复、打断、回答提问、权限请求、发回 plan、压缩、手动释放、额度后继续和取消自动继续。入口的检查和文字照旧模块（`requireAlive`、`requireReachable` 的顺序），另加只读（`session_read_only`）和压缩中（`compacting` 非空或 `compact` 命令还没答复，`session_compacting`，不写命令）。一个事务写命令和业务记录（活动、主分支收回、Issue 在排队时回答主会话的请求就接着进行并出队，B-5），然后按 I17 的表等：发消息等它上时间线，到时 201 `{item: null, pending: true, inputId, session}`；回答等请求的原始条目答复或它变成的输入上时间线，到时 200 带 `answerDelivery: 'pending'` 的条目；打断、释放等命令答复；压缩等 `compacting` 出现；恢复、额度后继续像启动。设备拒绝：会话包的拒绝照旧模块的文字（`session_not_idle` 是「会话现在不能压缩上下文」，释放的原因逐条译回旧模块的「会话现在不能释放：…」），别的照设备的错误码。权限请求入口就查进程在跑（C-2），等的时候请求被取消是 404 意味的 409 `request_not_found`；新路上设备自己允许权限，用户实际碰不到。手动释放在 Issue 有命令正在提交时拒绝（C-4，自动释放在设备上，不看它）。恢复要带一句话（会话包靠输入带回会话），不带是 409 `session_not_resumable`。`pending.ts`：会话视图的 `pendingInputs` 从代理读（`useProxyInputs` 在 `runtime.ts` 接上）。 |

条目的编号在两条会话之间可以相同：按编号找条目、找它的活动时带上会话 ID。

### 业务 `src/domain/`

Issue、项目与关注：

| 文件 | 作用 |
|---|---|
| `issues/core.ts`、`issues/changes.ts` | Issue 读取、依赖、序号和版本。写入方调用 `issueChanged`，创建时初始化 `issue_revisions.revision`，之后每次变动都推进版本，单纯刷新除外。`issues.updatedAt` 只在 Issue 本身变化时更新。内部启动版本 `startRevision` 为空时取同一行的 `revision`。只切换 `planned` 时用同名变更种类，在同一条更新里保留之前的有效启动版本。其他推进版本的写入同时推进两者。旧编辑和保存接启动的入口仍核对公开版本。 |
| `issue-subscriptions.ts`、`issue-sessions/guards.ts` | 在事务中依次处理关闭时撤队、看板跟随、合成推送。执行状态变化也会通知看板。模块边界由 `test/issue-boundaries.test.ts` 检查。 |
| `issues/records.ts` | 轻建与旧草稿共用编号、附件、会话配额和创建动态。Deck 局部编辑在这里取得实际变更字段。 |
| `deck/issue-writes.ts`、`deck/relations.ts` | 调用方在同一事务传入身份、时间和准入检查，提交后发布返回的事件。开工按选择顺序写 `coordinator_issues`，保存首条消息序号和两个 UTF-16 偏移。结束和重开只追加动态。 |
| `deck/reads.ts`、`deck/scope.ts` | 每次读取使用一个时间和一个读事务。项目格子和统计共用聚合，等待事件和关系分别读取，避免重复计数。 |
| `deck/issue-reads.ts`、`deck/coordinator-reads.ts` | 按排序段、时间和 ID 翻页，按项目校验两向关联。Coordinator 与原首页共用问题组、阻塞 Flag 和 Router 判断。每批最多 500 个 ID，`issue-sessions/replica-work.ts` 批量读副本和待送输入，Worker 状态和失败上限由 Coordinator 包判断。 |
| `coordinator-views.ts` | 按选择顺序读首条标签。只有匹配 `firstSeq` 的用户消息在预览和全文中带 `deckStart`，正文截短不改变偏移或标签。 |
| `issue-views/issue.ts` | 合成 Issue、`run`、`board` 和 `revision`，用于单条、列表和 `issue.updated`。建草稿时初始化版本，命令行与 Agent 创建后再推送。 |
| `issue-sessions/runs.ts`、`issue-sessions/drafts.ts` | 执行设置、状态、关注、搁置和主分支标记都在 `issue_runs`。单条用 `runOf`，列表批量读。无执行行时由 `defaultRun` 补齐草稿，第一次改动执行时在写事务里复用同一组默认值。主分支占用和离线脚本只认真实执行行。 |
| `issue-service.ts`、`projects.ts` | `IssueService.update` 收到 `expectedRevision` 时先在写事务内核对完整版本，接续启动的 `startIssue` 在读初始快照时核对。版本冲突抛出 `issue_edit_conflict`。项目操作由 `ProjectService` 负责。 |
| `kanban/categories.ts`、`kanban/follow.ts` | 类别的种子、移动、计数和状态变动时的选列规则。每个 Issue 在 `kanban_placements` 有一行，`previousCategoryId` 记住启动前的列，供取消排队时恢复。 |
| `issue-sessions/attention.ts`、`issue-sessions/attention-spans.ts`、`waiting.ts`、`issue-views/workbench.ts` | 关注的升起和清除、动态上的关注区间、会话在等用户什么、Workbench 列表。 |
| `issues/activities.ts`、`issue-sessions/activities.ts`、`issue-views/activities.ts` | Issue 本身写 `issue_activities`，执行写 `issue_run_activities`，编辑和确认按 `activityOwner` 分。两边在事务内经 `issues/timeline.ts` 取递增的 `position`，写完调 `activityChanged`。合成读取按时间和 `position` 合并 Web 列表，Agent 按时间和 ID 取最近的动态。 |
| `issues/comments.ts` | Issue 评论：规则（不能只有空白、不超过 8192 个字符）、记成 `comment` 活动、按 Issue 读出。取消（`issue-sessions/lifecycle.ts` 的 `finishIssueEnd`）、搁置（`issue-service.ts`）、命令行（`IssueSessionService.comment`）和会话说明的条数（`prompt-inputs.ts`）都调它。 |
| `issue-sessions/main-branch.ts`、`issue-sessions/queue.ts` | 谁持有主分支上的位置；排队表的读写（什么时候准入在 `issue-sessions/queue-pump.ts`）。准入时把条目和最后一条 `queued` 动态的 ID 一起读出，占用、启动出队和失败恢复都要核对该 ID。单独关闭 Issue 的命令在写事务内把 `issueSessions.isAdmitting` 传给 `closeIssue`，只有同一条仍在等待且已占用时才拒绝从开变关。 |
| `issue-sessions/worktrees.ts` | worktree Issue 的 worktree：第一次启动时建、回合结束后查看、结束后回收、重新打开时重建，以及 worktree 会话的系统说明。 |
| `merge-result.ts` | 合并的结论：只有新的 git 观测能让合并算完成。 |
| `issue-sessions/issue-choices.ts`、`appearance.ts` | 上次新建 Issue 的选择；账号的外观设置。 |
| `list-layout.ts` | 账号固定的 Coordinator 和项目的先后。 |
| `queries.ts` | 几个服务共用的读取和小的写入。`requireUserSession` 挡住 Reporter 的会话，`ownerUserId` 是这台 Server 的主人。 |
| `views.ts` | 把表的行映射成 `@vibench/http` 的类型。 |
| `text.ts`、`first-sentence.ts` | `isBlank`：用户填的内容是不是只有空白；截取第一句。 |

item、提交与文件：

| 文件 | 作用 |
|---|---|
| `issue-sessions/issue-items.ts` | Issue 的 item 和版本：plan 的版本怎么来、怎么读、请求变化后怎么更新和推送。plan 的每一版都经 `addPlanVersion` 建，建时记下这一刻每个产物的最新版本（`artifactVersions`，同一次回报的产物已经建好，所以在内）。产物也是 item（按名字累加版本），产物的每一版经 `fileId` 指向文件层里的一个文件。对 plan 做的事只找 `type` 为 `plan` 的 item。 |
| `issue-sessions/plan-review.ts`、`issue-sessions/plan-removal.ts` | 批注的规则；删掉 plan 的一版或整个 plan。删除时把这些版本的请求记进 `removed_plan_requests`；旧表只读、设备上的会话不改时间线，都靠这个记号读成删掉了，版本删完再推送条目。 |
| `issue-sessions/submissions.ts` | 提交：一条会话在一个回合里为一件事交上来的东西（验证、Code Review、一次产物）。只有生效的 Reporter 回报经 `issue-sessions/reports.ts` 的 `submit` 写它，文件按角色挂在 `submission_files` 上（报告、证据只是提交里的文件，不是 item）。另有读取（`submissionsOf`、`latestSubmissionsOf`，后者也给会话最近一次生效的回报和它写的提交）和交文件之前的校验与限额（`checkSubmittedFiles`、`checkArtifactTitle`）。 |
| `files.ts`、`file-serving.ts` | 文件层和文件读取，见下面「文件层」。 |
| `issues/attachments.ts`、`attachment-delivery.ts` | 附件先单独上传。保存 Issue 时写入 `issue_attachments`，用 `fileId` 引用文件。启动会话时把附件送到会话所在的设备。 |

Reporter 与回报（Agent 的写入统一经过 Reporter 回报）：

| 文件 | 作用 |
|---|---|
| `issue-sessions/reporter.ts` | 回合结束后的 Reporter 生命周期：启动、取消、超时、恢复、重新回报及总结读取。回合结束后要不要开始回报是 `afterIdleTurn`。Reporter 的会话经会话包开在主会话的设备上（第 6 期）：owner `reporter`（`REPORTER_OWNER`），`permissions: 'read_with_cli'`、`cliEnv`、固定的运行方式、`afterHalt: 'wait'`，开和第一条输入（Reporter 的提示词）在同一个事务里写；它的事件经代理的 `onEvent('reporter')` 先 `consume` 再走 `sideChanged`，停经代理的 `stop`。Server 重启后 `recoverAfterRestart` 不碰设备上的（不在设备连上之前开、不用掉那一次重试），设备就绪（`onReady`，Claude 暂停解除时也调）时补开还没开出的 Reporter、对已开的重看一遍； |
| `issue-sessions/reporter-summary.ts` | 核对总结路径是否由原会话提及。 |
| `issue-sessions/reports.ts`、`issue-sessions/report-input.ts` | 暂存并应用回报；暂存之前在会话的设备上检查回报里的文件。 |
| `issue-sessions/report-decision.ts` | 回报结论对应的关注和后续会话。后续会话由 `issue-sessions/service.ts` 按持久化的回报认领。 |
| `issue-sessions/follow-ups.ts`、`follow-up-agent-settings.ts` | 后续会话（执行、合并和各种接力）用哪个 Agent 配置：没有自己的设置时沿用 Issue 的执行配置。 |

提示词、Agent 配置与会话视图：

| 文件 | 作用 |
|---|---|
| `prompts.ts` | 用户在提示词页可以改的提示词（默认内容、变量和示例在 `@vibench/prompts` 的 `CATALOG`，这里存用户改过的、按 Issue 预览），和 Reporter 用什么模型（`ReporterSettingsService`）。 |
| `prompt-inputs.ts` | 从库里取值，组成 `@vibench/prompts` 各入口的输入（首条消息、会话说明、Reporter、会话模板的变量）。拼文字、接系统说明都在包里，启动、预览和模板调同一个入口。 |
| `session-templates.ts` | 会话模板：内置「返工」「验证」「Code Review」用对应的提示词，后两者以主会话作 requester，返回 kind、标题和 Agent 配置；用户自己的模板存在 `session_templates` 表里，按 Issue 渲染出新会话的 name 和第一条消息的草稿。 |
| `claude-runtime.ts` | Claude 运行方式：内置默认（`BUILT_IN_CLAUDE_RUNTIME`）、账号设置（`ClaudeRuntimeSettingsService`）、Issue 覆盖只记差异（`diffOverride`），以及新 Claude 会话创建时合成的快照。规则见 server-api「Claude 运行方式」。 |
| `agent-selection.ts`、`agent-presets.ts`、`agent-directory.ts`、`agent-quota.ts` | 执行时换 Agent 或 Model 的取值；账号的 Agent presets；设备上 Agent 的能力目录：`list` 的 `known` 先用好答案、在后台再查，`live` 等现场结果，`canGoBy` 判断一项能不能拿来启动，`isWhole` 判断 claude 的模型列表会不会偏短。记下的回答里可用的模型或 effort 和上一份不同时（Server 启动后第一份也算）调 `onCatalogChange`，`runtime.ts` 把它接到 `CoordinatorService.followCatalog(deviceId)`；设备 Agent 最近一次已知的额度。 |
| `agent-versions.ts` | 设备上每个 Agent 的版本、最新版本和正在进行的更新，只在内存里。更新成功后经 `AgentDirectory.recheck` 重查模型目录，别名由此跟随；会话数取自 `monitor.ts` 的 `runningSessions`。规则见接口文档「Agent 的版本与更新」。 |
| `claude-guard.ts` | Claude 保护暂停：`claudeIsBlocked`、`assertClaudeAllowed`，和 `agent.inspect`、`agent.version`、`agent.update` 写进 WS 之前的最后一道同步检查（`guardCommand`）。 |

| `agent-access.ts`、`issue-views/agent-api.ts` | Agent 的命令行 `vibench`：会话的凭据、Agent 拿到的 Server 地址、每次开会话时带给 Agent 的环境变量（会话说明里的用法由包的 `cliUsage` 拼）；`/agent/v1` 给它的数据，默认读凭据所属会话的 Issue，也能按项目内序号读同项目其他 Issue；写操作只作用于自己，评论除外（可以写同项目的任意 Issue）。 |
| `session-view.ts` | 转出 `@vibench/sessions` 的条目类型：事件变成的时间线条目，`ItemData` 是 Server 存的样子，`views.ts` 按契约发出去。 |
| `question-answer.ts` | 检查用户对提问的回答。旧客户端和旧回答用的数字题号只在这里（`answersById`）换成题目 id。 |

设备与其他：

| 文件 | 作用 |
|---|---|
| `devices.ts`、`device-checks.ts`、`device-access.ts`、`pairing.ts` | 设备和它的 Vibench 根目录；检查清单；设备访问授权（改动串行执行）；Dispatcher 的配对码。 |
| `herdr.ts`、`herdr-status.ts`、`herdr-terminals.ts` | herdr 的 Agent 目录和通知、连接状态、终端。 |
| `monitor.ts` | 设备的进程与资源，见下面「设备的进程监控」。 |
| `push.ts`、`page-alerts.ts`、`notification-settings.ts`、`notification-sounds.ts` | Web Push；开着的页面自己弹的通知；哪些类型要、用哪个提示音；用户录的提示音。见下面「Web Push」。 |
| `removal-references.ts` | 删除时的引用盘点，见下面「会话删除」。 |

### `src/http/`

| 文件 | 作用 |
|---|---|
| `app.ts`、`schemas.ts` | 给 Web 的接口；请求的校验。 |
| `version.ts`、`api-contract.ts` | 版本闸门（`versionGate`）；路由清单（`API_ROUTES`）和各版本登记的契约常量（例如要补验的敏感操作 `API_PASSKEY_VERIFICATION`）。 |
| `body.ts` | 读正文（`readBody`、`readBodyText`）：按块读，没登录 64 KiB、已登录 16 MiB，超出 413（`BODY_LIMITS`）。 |
| `agent.ts` | Agent 命令行的 `/agent/v1`：认会话的凭据，不用登录，Reporter 回报的 multipart 也在这里读。 |
| `file-headers.ts` | 下载文件时的安全响应头（HTML、SVG 允许隔离的脚本）。 |
| `dispatcher-download.ts`、`cli-download.ts`、`dispatcher-install.ts` | 给设备的下载和安装脚本。版本取 `config.version`，没有才在请求时读 checkout 的 `package.json`。 |
| `binary-download.ts` | 两个下载共用：先流式算 SHA-256，正文再从同一个文件分块读出来发，不整块读进内存；文件在这之间被换掉或改写，正文出错，不交出和校验和不符的字节。文件在第一次读正文时才打开（流的 `highWaterMark: 0`：Bun 在造 Response 时就会 pull 一次），读完、出错、取消时关；读了一半被丢下的流，回收时由 `FinalizationRegistry` 关。HEAD 只给头，不造流（rl-p5-dl2：没关的 FileHandle 被 Bun 回收时抛未捕获的错误，Server 退出）。 |
| `end-after-drain.ts` | 所有 `node:http` 监听器（主端口、子设备入口、回环和局域网浏览器入口）的响应都包一层：已写的正文没发完时 `end()` 等它发完。Bun 的 `node:http` 在 `end()` 时就开始计 keep-alive 计时（默认 5 秒），到时直接断开，整块交出的大正文在慢链路上被截断（rl-p5-dl）。 |
| `web-entry.ts` | `runtime.ts` 用回环监听后的实际端口和配置的 Portless 名称构造地址表。局域网监听器同端口，独立的表多一行配置的 IP。各自的表，供页面、资源、API 共用。原始 Host 必须唯一且匹配，绝对请求目标的源也要一致。用 WeakMap 把预期 Origin 和是否匹配局域网 IP 绑到交给 Hono 的 Request，`relay-join.ts` 按它检查同源。CLI 批准链接始终用回环表的数字地址。 |
| `device-entry.ts` | 子设备入口按规范化后的路径检查白名单。它和局域网入口共用 `EntryListener`，监听失败记原因、每 10 秒重试，不拦 Server 启动。owner socket 的 `server_status` 分别在 `listeners.devices` 和 `listeners.lan` 报告状态。 |
| `loopback.ts` | `fromThisMachine`：请求是不是来自本机，网关和 `/dispatcher/pair` 共用。 |

### `src/auth/`

| 文件 | 作用 |
|---|---|
| `service.ts` | `AuthService`：登录的建立、认证（`authenticate` 的入口参数决定认哪种登录）、补验（`requireRecentPasskeyVerification`）、撤销（`revoked`、`revokePasskeyLogins`）。 |
| `password.ts`、`throttle.ts`、`challenges.ts` | 密码的哈希参数；按 TCP 对端是否回环分开计算密码登录失败的锁定；一次性 challenge。 |
| `pairing.ts` | 能不能配对、配对链接的格式、`/api/relay/status` 的视图。 |
| `passkeys.ts` | 通行密钥的注册、登录（查不到的钥匙分本机删掉的和别的主机的）、补验（`verify`）和删除。user handle 的算法在 `@vibench/connection/passkey`。 |
| `owner-commands.ts` | 经 owner socket 做的事：`runHostCommand` 是配对链接和设密码（离线的命令行也用它），`runServerCommand` 是只有运行中的 Server 才做的 `pair_code`（主机自己的 Dispatcher 配对、领养已有设备）和 `server_status`。 |
| `ingress.ts` | 托管 Web 的 RP（`rpOf`），只从配置来。 |

规则（本机入口只认密码登录、设备通道只认当前身份的通行密钥登录、30 天、5 分钟内的补验、撤销）见 server-api「登录」各小节。

### `src/cli/`

| 文件 | 命令 |
|---|---|
| `set-user.ts` | `pnpm user:set`：创建用户或改密码。`--rename` 给已有的用户改名并设新密码，不带它而名字不同就报 `user_exists`；`--show` 打印一行 `{"username": …}`，还没有用户时是 `null`，不读标准输入。 |
| `relay.ts`、`passkey-link.ts` | `pnpm relay join\|status\|on\|off\|leave\|pair-link`；`pnpm passkey:link` 是 `pair-link` 的旧名。 |
| `owner.ts` | 改密码和生成配对链接先找运行中 Server 的 owner socket，没有才在 owner 锁下自己做。 |
| `session-inspect.ts`、`dev-to-live.ts`、`verification-remove.ts` | `pnpm session:inspect`、`pnpm project:export` / `project:import`、`pnpm verification:remove`。 |
| `issue-display-export.ts` | `pnpm issue:display-export` 从库里读出 Issue 和 Workbench，用固定时间对照显示结果。 |
| `perf-bench.ts`、`perf-copy.ts`、`perf-log.ts` | `pnpm perf:bench`：在库的克隆上量各读取和例行检查（`perf-copy.ts` 做副本、清凭据、收尾时删）。`pnpm perf:log`：统计 Server 日志里各接口的耗时和主线程停顿。用法见 server-cli。 |
| `migration-drill.ts` | `pnpm migration:drill <库> <目录>`：把一个库拷进目录（`VACUUM INTO`，原库只读）、对拷贝跑迁移，打印外键和完整性检查、大小、每条带 `-- vibench:logs` 的语句改了几行。B9 的切换迁移对 live 的演练用它（`tmp/2026-12-07-runtime-layering/rl-p6-b9/drill/results.md`）。 |
| `session-stop.ts`、`stop-session.ts` | `pnpm session:stop`。停会话只经运行中的 Server，与确认通过、取消共用停止路径，没有离线回退。`verification:remove` 不停会话（决定 32），选中的会话没停就拒绝，要先用它停。 |
| `db-tools.ts`、`smoke.ts` | 安装版用的，见「启动与安装版」。 |
| `sessions-real.ts` | `@vibench/sessions` 对着真实 claude、codex 的检查（`mise exec -- bun src/cli/sessions-real.ts [claude] [codex] [agy] [pi]`，参数和前提写在文件开头）：进程里起 Server、临时库和 `VIBENCH_HOME`，把 Dispatcher 编译进临时目录再起，MCP 服务挂在 Server 自己的地址上；送一句、用 MCP 的 `sleep` 撑住回合时再送一句、打断、停（`base`）；另有三个恢复场景（`kill`、`restart`、`agent`：会话在 `sleep` 里干活时杀脚本自己的 Dispatcher、正常重启它、按它在沙箱里的登记杀这条会话的 Agent 进程组）和 `resend`（一条空闲的会话连发三次输入，每次在下一次 `sessions.send` 的一个时机断开设备的连接：命令写出去之前、写出去之后答复之前、答复之后副本到之前；重连后查原生记录里这句话只有一次、设备库和副本里各一条 item、`input()` 是已送达；切断的逻辑在 `sessions-real-resend.ts`），`--scenarios` 选跑哪些，默认全跑。另有第 6 期 A7 的八个 Issue 会话场景，只跑 claude，逻辑在 `sessions-real-issue.ts`（会话都带 `policy.statusItems`、`retryStart`，像 Issue 的会话那样开）：`ask`（提问，原生回答；Dispatcher 被杀、提问 detached 后用消息回答）、`plan`（plan mode 交 plan，带批注发回，再交；停止后 plan 留着）、`compact`（压缩：`compacting` 起止、压缩条目、`turn_ended` 带 `compact`；压缩中的输入被设备拒绝为 `session_compacting`，压缩完成后重发能送到）、`tasks`（子 agent 留下的后台孤儿被停，`sleep 3607` 不在了）、`retry`（启动失败：每次失败各有一条 `start_failed`，下一次 send 启动成功；跑过回合的会话停掉后带 `fresh` 再送，Agent 不记得）、`forget`（设备库里标 detached、`as_secrets` 没了）、`cli`（`read_with_cli` 会话运行 `launch.cli` 指的替身命令行，Server 收到的是它的会话凭据；真的 `vibench` 现在不认包的会话，要等 B 步）、`image`（第一条消息带的图，Agent 说出左红右蓝）。值的部分（图片、回答、判定）由 `test/sessions-real-issue.test.ts` 守着。花用户自己的额度，只在改了包或接线时跑。读录下结果的几项检查（每个回合收了哪几条输入、输入自己的记录、MCP 请求）是 `sessions-real-checks.ts` 里的纯函数，存下的记录（输出目录的 `<agent>.inputs.json`、`events.jsonl`、`mcp.jsonl`）可以拿来重跑；`test/sessions-real-checks.test.ts` 用一次真实运行录下的值和改坏的变体守着它们，改了检查或期望值先跑它。只跑 codex 时不需要 Claude 代理。 |

用法见 [server-cli](server-cli.md)。

### `src/agents/`

`interface.ts` 定义纯函数的 Adapter，`registry.ts` 注册 Claude 和 Codex，`decline-words.ts` 拼给设备的拒绝请求的文字（welcome 的 `declineWords`）。回答怎么编码（`adapter.ts`，Claude 另有 `questions.ts` 的 `composeDecision`、`permissions.ts`）在 `agents/claude/`、`agents/codex/`。读的一半在 `@vibench/sessions`（`packages/sessions/src/adapters/`，Coordinator 第 2 期搬过去）：原始消息怎么变成视图（`view.ts`）、原生请求怎么读（`requests.ts`，Claude 另有 `questions.ts`、`plans.ts`）、额度（`quota.ts`，两边共用的原生字段读取在 `adapters/quota.ts`）；`AgentAdapter` 继承包里的 `ViewAdapter`。拒绝请求的格式也在包里（`decline.ts`），两个 `adapter.ts` 的 `declineRequest` 调它。这里的 `view.ts`、`requests.ts`、`quota.ts`、`plans.ts` 只转出包的子路径 `@vibench/sessions/claude`、`/codex`，Codex 的 `requests.ts`、`view.ts` 另把 `@vibench/prompts` 里被拒请求的理由文字绑进去。Server 上还在用的是回答的编码（`issue-sessions/commands.ts` 发回答时调）和视图的转出；读原生消息、后台任务这些一条会话自己的规则都在设备上的会话包里。

### `test/support/`

| 文件 | 作用 |
|---|---|
| `harness.ts` | 起一个测试用的 Server，请求自动带 API 和 tunnel 版本。命令超时是 500 ms。 |
| `insert-issue.ts`、`issue-state.ts` | 为测试写入 Issue、执行、看板位置和版本。`changeState` 独立改变 Issue 状态，`history` 读活动。 |
| `issue-bench.ts`、`legacy-db.ts` | 前者提供可控制超时和设备事件的会话测试环境，后者还原旧库并对照升级前的接口输出。 |
| `fake-dispatcher.ts` | 假 Dispatcher，用协议包里的示例消息（`fixtures.ts` 读）与 Server 对话。和真的一样，收到 welcome 后把 hello 里的保护快照（`claude.guard`）再发一次。要命令在途用 `hold()`（检查完 `release()`），要超时之后的结果用 `timeOut()` 或 `release(timedOut(name))`：Server 拿到的和真的超时一样，不用等满命令超时。`ignore()` 只留给测超时本身和手动回复的用例。 |
| `preflight.ts` | 把下一次对设备 Agent 的预检扣住，直到 `release()`。 |
| `immediate-reporter.ts`、`applied-report.ts`、`report-fixture.ts` | 与 Reporter 无关的测试默认用的 Reporter（回合结束立即回报未完成）；给下游测试种一条已生效的回报。 |
| `restart.ts`、`queue.ts`、`worktrees.ts`、`plans.ts`、`questions.ts` | Server 和 Dispatcher 重启、主分支排队、worktree 命令的应答、执行 plan 的首条消息、真实提问的样本。 |
| `host.ts`、`passkeys.ts`、`soft-authenticator.ts` | 中转和通行密钥的测试：临时状态目录和写好的注册（`stateDir`、`joinedHost`）、已加入中转的 Server（`hostedServer`）、软件实现的 P-256 验证器。 |
| `tunnel-client.ts`、`stream.ts` | 不经 Noise 和中转、从进程内的设备通道入口调真实 app；像浏览器的 EventSource 一样读推送。 |
| `wait.ts` | 轮询直到条件成立。 |
| `engine.ts`、`differences.ts` | 设备引擎上驱动假设备的帮手（`startsOnDevice`、`startedBy`、`settlesThere`、`given`、`replicated` 等）；B8b 定下的「允许的差别」名单（`ALLOWED_DIFFERENCES`），B9 之后只剩设备引擎，名单留作文档，用例经 `byEngine`、`deviceOnly` 点名它们。 |
| `legacy-db.ts` | 升级前的库的素材（`fixtures/legacy-sessions.sqlite.gz`）和旧模块在它上面答的 HTTP（`legacy-sessions.http.json`），给 `test/switch-migration.test.ts` 对照迁移之后的读。 |
| `device-issue.ts` | 第 6 期新路的 Issue 会话（B5 之前的替身）：一个事务里写业务行、在代理上 `open`（owner `issue`），假设备上启动；`inject` 把设备会报的事件直接放进副本的事件表再交出去，给假进程不好造的事件（恢复没成、为压缩的启动）。测试在 `test/issue-session-events.test.ts`。 |

## 设备的进程监控

接口和分类规则见 server-api「设备的进程与资源」，协议见 dispatcher-protocol「协议 v18：进程监控」。

- `domain/monitor.ts` 的 `MonitorDirectory`，照 `HerdrDirectory` 的样子：网关的 `onMonitorState` 调 `recordState`，存每台设备的最新一份（只在内存，Server 重启后接口给 null，等下一份）并写 `device_samples`（`at` 取整到分钟，`onConflictDoUpdate` 覆盖同一分钟）；`onDisconnect` 调 `disconnect`，只标 `stale`，不清；`devices.removed` 时 `remove`。接线都在 `runtime.ts`，`close` 时停定时器。
- 分类（`classify`）每次读的时候在一个事务里做，按 `sessionId` 联 `sessions` → `issues` → `projects`，状态用一期的 `agentAtWork`、`sessions.idleSince` 和 `waitingForSessions`，不另写一份。写 `device_samples` 时的三类数量也用它算。
- `Device.processes` 经 `devices.ts` 的 `processes` 钩子取 `summary`，`views.ts` 里没有 Directory 的地方给 null。
- 代理有、owner 不是 Issue 这边的会话（`issuesOwner`）从会话包查存活状态和设备。能查到 Coordinator 归属的活会话只有当前持有的组进清单，未持有的旧组按未归属处理。其他 owner 的活会话进程组由会话包管理（见上「`@vibench/sessions` 的会话」）。Issue 和 Reporter 的会话不管在哪条路上都按 `sessions` 联表。
- `history` 读 7 天里的行，按桶在内存里聚合（数量取最大、负载和内存取平均），`gaps` 是相邻两行之间超过 2 分钟（`GAP_MS`）的空档。`startPurgeTicks` 每小时删一次 7 天（`MONITOR_KEEP_MS`）前的行，`setInterval` 加 `unref`，在 `listen` 里启动。
- `end` 和手动释放之后，对应的行立即从内存的最新一份里拿掉（`forget`、`forgetSession`），页面重读时不再看见它，不等下一次采样。
- 测试 `test/monitor.test.ts`：用 `s.runtime.monitor.received()` 等网关处理完一份采样；第二个项目的会话用文件里的 `another()` 建。时间用测试 Server 的假时钟（`s.clock.advance`），不睡。

## 会话删除

接口和删除范围见 server-api「删除会话与清空会话」。

- `issue_attention_spans` 的 `activityId` 可以指向任一动态表。列表和推送取动态与区间中较新的 `updatedAt`，写任一方都从该值推进。删除会话、plan、提交或独立验证时，随执行动态删除相应区间。清空会话保留没有会话的执行编辑，同时清掉 Issue 的结束、重新打开动态及其区间。
- `domain/issue-sessions/removal.ts` 先停进程（设备不在线不等），再用一个事务删业务行并调代理的 `forget`（设备上的副本、命令随删，给设备留一条 `forget`）；升级前的会话只删业务行和 `session_items` 里它的条目。删除范围在 `removal-scope.ts`；命令行的独立验证删除（`cli/verification-remove.ts`）共用 `domain/removal-references.ts` 的引用盘点，它开头的表逐条写着每个引用怎么处理。
- 删除按 `subjectSessionId` 带上 Reporter 的会话，兼容历史的 summary 指针并去重。顺序：`session_report_files`、`session_reports` → 提交（`submission_files`、`submissions`）→ 产物的版本 → 会话；plan 的版本留着，只把 `sessionId`、`requestId` 置空；它们的 `artifactVersions` 不动，指向删掉的产物版本的 id 留着（Web 据此认出原版本已删除）。删完清掉没人指向的文件（`deleteUnreferencedFiles`）。
- 盘点里的外键清单是人工定的策略，不用自动发现代替；不认识的外键即使当前没有行也拒绝执行。`test/session-removal.test.ts`（「外键盘点覆盖 schema 与迁移库的每一条引用」）和 `test/verification-remove.test.ts` 是防漏检查。

## 文件层

- `domain/files.ts`：每个文件是 `files` 的一行，有自己的 id、所属 Issue、交上来时的名字和在设备上的路径。文件本身没有类型，由指向它的附件、产物版本或提交里的角色决定用途。有文件的版本 `filePath` 为空，位置在版本的 `file.path`。`insertFile` 写、`fileOf` 读、`fileRefs` 给 Web 的样子、`fileText` 读存了字节的文本文件。
- 删掉版本或提交之后一律调 `deleteUnreferencedFiles`，清掉这个 Issue 下没有附件、版本或提交指向的文件：删会话、草稿删附件都是；命令行重跑独立验证按同一条规则列进预览。
- `domain/file-serving.ts` 的 `FileServer` 按 `{ issueId, fileId }` 下载文件和查状态：按文件 id 取设备和路径，文件必须属于地址里的 Issue；小文件读库里的快照，大文件经 Dispatcher 分块读，取消流时不预取下一块。`?view=page` 的片段边读边发（开头一块判断，之后接着流）；`?view=embed` 和 `?view=mark` 要先拿到整篇才能去 meta、追加脚本，所以在 10 MiB 以内一块接一块读完（`whole`、`chunk`，每块都核对路径、偏移、大小和修改时间）再回，304 不读块。
- 提交与读取的限额和错误码见 server-api「提交」「Reporter 回报的数据规则」。

## Issue 类别与 Workbench

- 每个项目种入六个类别。`name` 是显示名，`type` 固定为 backlog / todo / in_progress / in_review / to_merge / done，行为只看 `type`。新建草稿进入第一个 backlog。类别接口和拖拽启动规则见 server-api。
- `issues/core.ts` 的 `closeIssue` 和 `reopenIssue` 只改 Issue 并记本体动态。`issue-subscriptions.ts` 按顺序登记执行、看板、合成读取。状态变动在同一事务内先处理撤队，再按 Issue 状态、执行状态和待合并标记调整类别，最后拼出推送。执行状态经 `issue-sessions/runs.ts` 的 `setRunStatus` 写入，写完也同步调整类别。一次操作同时改变两边时，由 Issue 推进一次版本，等执行处理完关注再推送完整视图。
- Workbench 的关注、搁置和结束时间全部可空；活动保存跨会话的快照，不回填历史。读取时补上的 `subject` 不入库，但它的源数据变化与活动的 `updatedAt` 在同一事务里推进，并推完整的活动。
- 只有最新会话影响关注，失败或晚到的回执不能清除新的等待；生命周期锁和在途命令计数阻止结束与启动、输入交错，执行结束后的迟到事件只能补历史。
- 生命周期、完整活动和 Workbench 查询都在 Server。规则见 server-api「需要关注」「结束、重新打开与搁置」「Workbench 列表」「会话活动」。

## 主机中转与 owner socket

命令、状态字段、持久化和恢复规则见 [部署文档「主机加入中转」](deployment.md#主机加入中转)；owner socket 的调用方式和 `pair_code`、`server_status` 见 server-api「主机自己的 Dispatcher 与领养（安装版）」。

**启动顺序**：`listen()` 先等 `HostRelay.start()` 开好 owner socket，再开浏览器、局域网、子设备和主端口。反过来的话，本机 Dispatcher 会在主端口已开、socket 还没有的空档里改走 TCP，直到下次断线，期间用 Claude API Key 的会话被拒；发布构建的冒烟也会偶尔连不上（#164）。`start()` 不等硬件标识：读标识和第一次连中转排在命令队列的最前面，所以端口不会晚开，刚启动时到的命令最多等 500 毫秒。socket 开不成只记 `state_error`，端口照常打开。

| `src/relay/` | 作用 |
|---|---|
| `state.ts`、`join.ts` | 主机注册和开关的持久化；兑换准入码（只试一次，回包丢失时用户可手动再提交原码）。 |
| `machine.ts` | 从 `ioreg` 读取 `IOPlatformUUID`，按中转主机名计算指纹。异步读取，最多等 500 毫秒，不用同步起进程：Bun 1.4.2 的 `spawnSync` 偶尔不返回，会卡死整个 Server（1.4.3 起已修，`kb/plans/2026-12-22-spawnsync-hang.md`）。`HostRelay` 启动后连中转、加入和 `on` 都等它读完，读到后不再读，读不到下次再试。测试默认用假标识（`test/support/fake-hardware.ts`）。网页和离线终端加入、后台连接和重连均在 WS 升级头 `X-Vibench-Machine` 发送，读不到就省略。`registration.json` 不存指纹。旧中转会忽略这个头。 |
| `host.ts`、`connector.ts` | `HostRelay`：状态和钩子（`setHooks`）；后台的 control WS 和重连。 |
| `management.ts`、`rpc.ts` | 命令行的边界（socket 不通才试离线的 owner 锁）；owner socket 的命令模式和错误码。 |
| `identity.ts` | 主机的 Noise 静态密钥 `noise-key.json`。 |
| `data.ts`、`device-channel.ts`、`http-tunnel.ts`、`budget.ts` | 中转的数据连接、设备通道、HTTP 流与 credit、一条通道的队列预算。每个请求结束时 `http-tunnel.ts` 记一行 `tunnel` 日志。 |
| `ingress.ts` | 进入 API 的唯一入口（`createTunnelDispatch`）和通道的登录状态（`ChannelAuth`）。 |
| `streams.ts` | `StreamRegistry`：按登录登记全部推送和已绑定的通道；按连接 ID 和登录换一条推送连接订阅的会话。`createEventStream`：推送连接的队列、ping 和关闭。 |

- `direct_set { url }` 只在运行中的 Server 执行。它校验登记身份、托管源、端口和挂载路径，监听成功后用 `writeAtomic` 写入 `direct.json`（`schema: 1`、`url`、`enabledAt`）。监听失败返回 `direct_listen_failed`。重复设置同一地址保留原连接和开启时间。
- `direct_clear` 删除配置并关闭全部直连通道。`direct_status` 返回 `enabled`、`url`、`port`、`listening`、`devices`、`error`、`stale`。两条命令在离线时可拿 owner 锁执行，离线状态标 `stale: true`。Server 启动时从文件恢复直连，端口被占用或文件损坏时只记录直连故障。`relay off` 保留直连，`leave --yes` 同时清除直连。
- 支持同机重入的中转在首次加入或认证成功时记录指纹。原机用原码重新加入会取代旧登记，旧连接收到 `host_revoked` 后停止重连。存量主机须先升级并连上一次，再清理身份。
- 在线管理只经状态目录里的私有 Unix socket；Server 与离线的命令行用同一把 OS 排他锁。
- socket 除了中转命令还接 `pair_link`、`get_user`、`set_user`、`stop_session`、`pair_code`、`server_status`（`HostRelay.setHooks`）。`pair_link` 和 `set_user` 离线时命令行用同一份 `auth/owner-commands.ts`；`get_user` 离线时只读打开库，没有库就回答 `null`，不建库也不迁移；后三个只有运行中的 Server 做。
- `leave` 和 `join` 之后由钩子结束全部通行密钥登录（离线的命令行有 `VIBENCH_DB_PATH` 时也是）；Server 启动时再删一次不属于当前 RP 和主机 ID 的（`AuthService.revokePasskeyLogins`，安全审阅第 12 条）。

## 设备隧道

规则见 server-api「设备隧道」和「登录」的「撤销」。

- `DirectEntry` 只监听 `127.0.0.1` 的 `VIBENCH_DIRECT_PORT`（0 供测试自动分配，未配置时无法开启）。HTTP 头上限 8192 字节，HTTP 请求、读头和空闲时限均为 5 秒，TCP 连接上限 2048。WebSocket 关闭压缩和自动 pong，单条二进制消息最多 65535 字节。直连与中转各有 16 个匿名和 16 个已登录名额。直连升级时，匿名通道总计最多 16 条，每个来源最多 4 条，任一名额已满就返回 429。来源取 `tailscale serve` 用连接对端 IP 覆盖写入的 `X-Forwarded-For`；没有这个头的连接共用一份名额。升级后 3 秒内开始 Noise 握手，5 秒内完成版本发现；匿名满 60 秒以 4408 关闭，绑定后取消匿名计时，登出时沿用设备通道的 5 秒宽限以送达 204，通道关闭时释放原有登录名额。
- 每次 `host_ready` 由 connector 新建一个 `RelayData`（`data.ts`），这一代的设备通道只属于它，控制连接一断就全部结束。
- `DataConnection` 向中转发 `attach`，收到匹配的 `paired` 后启动握手期限，把后续二进制记录交给 `DeviceChannel`。登录绑定成功时，它向中转报 `device_state`。
- `DeviceChannel` 负责 Noise NK 握手、版本发现、登录绑定、HTTP 流、发送队列和心跳。外层提供连接 ID、记录发送、积压字节数和断开连接的方法。
- `noise-key.json` 与 `registration.json` 分开，只在 Server 在线启动时读取或首次生成；坏了就让 connector 报 `configuration_error`。
- 可信上下文挂在 Request 对象上；`ChannelAuth` 管一条通道一生只绑定一个通行密钥登录。
- 撤销：`AuthService.revoked` 在删通行密钥、退出、改密码、leave 的事务提交后同步关闭登记在 `StreamRegistry` 里的推送和通道，到期由定时器关闭，续期推后。登记后立即复查登录，之后每隔 `streamPingMs` 按登录复查一次（绕过撤销钩子的改库，安全审阅第 13 条）。
- 路径只认规范的百分号编码，SSE 的名额按解码后的路由数（`tunnelRoute`，第 14 条）；上传按 `http/body.ts` 的 `BODY_LIMITS` 封顶授信（第 3 条）。
- 测试：`test/tunnel-*.test.ts` 在进程内测，`test/support/tunnel-client.ts` 不经 Noise 直接调真实 app。

## Claude API 凭证

`domain/claude-api-credentials.ts` 用 `config.agentKey` 经 HKDF-SHA256 派生独立密钥，以 AES-256-GCM 加密 `claude_api_credentials` 中的 Key，认证数据绑定账号 ID。凭证保存在 `userId` 主键下，删账号会级联移除该行。包含认证数据的密文版本是 `v1`，更新主机密钥后旧数据仍可查，但无法解密。`balanceHealthyAt` 记录已确认的成功时间，避免迟到的旧告警恢复已清除的状态。

`resolveKey(userId)` 只供运行时调用。成功时给出 Key 和该次保存的 `credentialVersion`，消费者可在探测和回合处理时用版本核对当前凭证。同一账号的 SSE 由 `WebEventBus` 按登录归属投递。用 `RuntimeOptions.anthropicFetch` 注入测试替身；真实出站由 `domain/anthropic-http.ts` 创建固定地址的请求并管理代理连接（`node:https` 加 `https-proxy-agent`，原因见 `claude-safety.md`「Server 到 Anthropic」）。

## Web Push

接口、归属、重试和信封见 server-api「Web Push 通知」。

- `domain/push.ts` 订阅提交后的 `WebEventBus`，为新的关注发 Web Push。订阅和 VAPID 密钥存在数据库里，去重标记在 Issue 上。
- 订阅归谁只由 HTTP 层的 `pushOwner` 按入口和登录给出（本机入口 local，设备通道 hosted + 通行密钥 + 当前主机 ID），不读正文；同一 endpoint 换了归属就 409。
- 每次发送（首次、测试、重试）只带订阅 id 和授权版本，发送前重读这一行，核对 hosted 的主机 ID 和钥匙仍是当前的；结果只写同一授权版本的行。
- 所有类型都在 `PushService.post` 发送。Apple 端点的声明式外壳由 `@vibench/connection/push` 的 `declarativePush` 生成。本机订阅取 `config.webOrigin`，托管订阅取 `rpOf(config)?.origin`，缺地址就直接发信封。不要从请求头或 endpoint 推导网页源。`@vibench/connection/notice-entry` 的 `entryOf` 从信封生成点击入口，Web 也用它的目标解析规则。Server 不拼业务文案。
- 推送服务返回 404 或 410 时，`push delivery failed` 还记录发送时的 `subscriptionId`、`createdAt` 和 `lastSuccessAt`。Apple 可能在订阅失效后继续接受几次推送，最后一次接受不代表设备收到，`goneAt` 只说明何时得知失效。
- 删通行密钥在 `auth/passkeys.ts` 的同一事务里删它开的订阅，`Revocation.pushSubscriptionIds` 让 runtime 取消重试；leave、join 经 `hostChanged` 删旧主机 ID 的订阅。
- 测试用 `RuntimeOptions.pushSender` 替换出站请求，`runtime.push` 是同一个服务。`test/push-hosted.test.ts` 是归属、撤权竞态和信封。
- **从后台回来时找回通知**（`domain/coordinator-notices.ts`）：`sentNotices` 用 `push.idOf(userId, endpoint)` 限定订阅，按投递的 `settledAt` 取最近 24 小时内最后 100 条 `sent`，包括页面认领的。联查 `crd_notices` 和订阅的主机，用 `entryOf` 拼入口，不读项目名和标题。页面自行打开时，`openedOnReturn` 核对账号、订阅、编号、投递状态和时间后写一条 `opened notice on return`。日志的 `ts` 是收到报告的时间，另记 `sentAt`、`noticeId`、`subscriptionId`，不含 endpoint 和通知文字。它只能说明页面推断并打开了该通知，无法区分点开和划掉。
- **Coordinator 通知的调度**（`domain/coordinator-notices.ts`，11b）：包的 `onChange` 之后和每次 `tick` 扫一遍没了结的 `crd_notices`。每条先问包的 `notices.check`（还成立没有、过没过时效），不成立就了结。提问和回复还看同一 Coordinator 的工作页操作、发言和回答。通知后的动作使通知按 `seen` 了结，停止后续重试。`hold` 时先不建投递行，下一轮再看，已经开始投递的照常重试。开始投递时先问 `NotificationSettingsService.wantedBy(event)` 哪些账号开着这一类，一个都没有就了结成 `off`；有的话按 `push.targets(账号)` 给它们当时的每个订阅建一行 `coordinator_notice_deliveries`，同时向它们开着的页面发 `notice` 事件。到点的行先认领（`claimed_until` 写成一分钟后，只认领没人认领或认领已过期的），再交给 `push.sendCoordinator`；发送不在扫的时候等，所以一次卡住的发送不挡别的行，认领过期后别的扫可以再认领它。结果只记在 `claimed_until` 还是自己写的那个值的行上：认领过期后才回来的结果什么都不改。`sendCoordinator` 发之前重读订阅（行没了、授权版本变了、不是当前的：`skipped`），结果是 `sent`、`skipped`、`rejected`（别的 4xx）或 `retryable`（没有回答、429、5xx、Server 正在关）。所有行都不是 `pending` 时了结：有一个 `sent` 或被页面弹过就是 `delivered`，否则 `no_targets`。`retryable` 只在 30 秒后再试一次，第二次还是就记成 `rejected`；到点 2 分钟后还没发的行记成 `skipped`。`tick` 每 10 分钟删一次了结满一周的通知和它们的投递行：两张表在同一个事务里删（包的 `notices.purge` 收一个回调，Server 在里面删投递行），中途停下两边都不删；每个 Coordinator 编号最大的那条通知不删，包按「最大编号加一」给新通知编号，所以一个编号不会再用第二次，旧的投递行和推送里的 `noticeId` 不会被新通知认成自己的。投递行按写入的先后读（`rowid`），发送的先后就是订阅建立的先后。
- **开着的页面**（`domain/page-alerts.ts`，规则见 server-api「页面提醒」）：`PageAlerts` 只在内存里记三样：哪条推送连接背后的页面负责提醒、每条通知什么时候发的事件、它被哪个订阅的浏览器认领了。`covers` 的订阅建行时 `nextAttemptAt` 晚 3 秒，每秒的 `tick` 到点再扫，不另挂定时器。扫的时候先把不用发的行记账（页面弹过：`sent`；晚了：`skipped`），再发剩下的。认领成功就 `kick`，通知马上了结。连接断开时 `StreamRegistry` 的清理调 `drop`。
- 失效的订阅留在表里（`goneAt`），`current(row)` 对它返回 false。读 `push_subscriptions` 的地方不能把「有这一行」当成「能发」，要经 `push.targets(账号)` 或 `PushSubscriptionView.requiresReenable`。
- 截短在 `push.ts` 的 `fitCoordinatorNotice`：对着托管的信封量 UTF-8 字节，标题截到 80 个码点，再二分找 `text` 能留下的最多码点（`test/push-coordinator.property.test.ts` 是固定种子的 property test）。
- 测试：`test/coordinator-notices.test.ts` 用真的 `PushService`、受控的发送函数（能扣住一次发送）和假时钟；`runtime.coordinatorNotices.idle()` 等到没有在途的发送，`halt()` / `resume()` 停下和恢复扫描。崩溃用 harness 的 `crash()`：停定时器、关 HTTP 和库、不等在途的发送、从清理里摘掉，`runtime.close({ crash: true })` 让在途发送的结果不再记账。
