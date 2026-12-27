# Vibench Server

Web 的 API、全部数据、全部业务逻辑。Hono + SQLite（`node:sqlite`；在 Bun 上是 Bun 的兼容实现，用系统的 SQLite）+ Drizzle。

本文只留在这个目录里做任何改动都要守的规则，其余在这几处：

- 仓库根目录的 `AGENTS.md`：职责边界（Server 不碰用户的机器）、Agent 配置按会话快照、改接口加 `API_VERSION`、测试规则。
- `kb/docs/server-api.md`（下面写作「接口文档」）：接口、错误码、推送，Issue、会话和提交的状态与业务规则。**改了接口或业务规则（`src/http/`、`src/domain/`），同一个提交里改它**：Web 的假 Server 和 e2e 的检查都照它手写。
- `kb/docs/server-internals.md`（下面写作「实现说明」）：每个文件做什么、安装版多出的环境变量和入口，会话删除、文件层、中转与隧道、Web Push 的实现规则。改哪一块，先读那里对应的一节。
- `kb/docs/dispatcher-protocol.md`：与 Dispatcher 的连接和协议。`kb/docs/agent-messages.md`：发给 Agent 的文字有哪几处。
- `kb/docs/server-cli.md`：排查一条会话（`pnpm session:inspect`）、量读取和例行检查的查询数与耗时（`pnpm perf:bench`）、统计 live 日志里各接口的耗时和主线程停顿（`pnpm perf:log`）、量 Agent 启动、派工和工具的耗时（`pnpm agent:latency`）、导出和导入项目的 Issue（`pnpm project:export`、`pnpm project:import`）、停掉一条会话（`pnpm session:stop`）、重跑一次独立验证（`pnpm verification:remove`）。
- `kb/docs/deployment.md`：live 的发布和排查、主机加入中转。

## 运行与测试

开发、测试和本目录的脚本运行在 Bun 上（版本在根目录 `mise.toml`，脚本经 `mise exec` 取），见 `kb/plans/2026-12-07-runtime-layering/server-on-bun.md`。平时用根目录 `AGENTS.md` 里 `dev` 组的 `server`：配置写在 `process-compose.yaml` 里，不读这里的 `.env`，数据库是 `data/dev.sqlite`，手动启动或重启时加载代码和执行迁移。Bun 在本目录不自己读 `.env`（`bunfig.toml` 的 `env = false`），只有写了 `--env-file` 的脚本读。

| 命令（在本目录） | 做什么 |
|---|---|
| `pnpm test [test/<文件>]` | 行为测试（`bun test`）：每个文件一个隔离的环境，默认用一半的核（`VIBENCH_TEST_WORKERS` 改），单条超时 10 秒。不要直接敲 `bun test`。 |
| `pnpm typecheck` | 类型检查。 |
| `pnpm db:generate` | 改了 `src/db/schema.ts` 之后生成迁移。主 checkout 里不要直接运行，先读「迁移」。 |
| `pnpm migration:drill <库> <目录>` | 在库的拷贝上演练待执行的迁移（`VACUUM INTO` 拷进目录，照 Server 打开它），打印耗时、大小、各迁移 `vibench:logs` 改了几行、外键和完整性检查、每张表的行数变化。不碰原库。 |
| `pnpm dev` / `pnpm start` | 单独运行（前者改动后自动重启）。先 `cp .env.example .env`，至少填 `VIBENCH_DISPATCHER_SECRET`；再 `pnpm user:set <用户名>` 创建用户或改密码（加 `--rename` 可给已有的用户改名，`--show` 查看用户名），密码在终端里输入，至少 8 位。全部配置项在 `src/config.ts`。 |

安装版的 Server 编在 `bin/vibench` 里（`apps/cli/src/entries.ts` 的隐藏入口），由 `vibench service-run server` 以 `__server` 启动，只给环境变量，不读 `.env`。它多出的变量（`VIBENCH_AGENT_KEY`、`VIBENCH_VERSION`、`VIBENCH_RESOURCE_DIR`、`VIBENCH_MIGRATION_BACKUP`、`VIBENCH_DEVICE_BIND`）和给 `vibench`、构建用的两个入口（`src/cli/db-tools.ts`、`src/cli/smoke.ts`）见实现说明「启动与安装版」。`src/cli/` 下由 `bin/vibench __server-cli` 运行的脚本（`entries.ts` 的 `SERVER_SCRIPTS`）改名、改参数或改成只在 `import.meta.main` 时运行，要同时改 `entries.ts`。

## 代码在哪里

| 位置 | 内容 |
|---|---|
| `src/main.ts`、`runtime.ts`、`config.ts` | 入口；把各个服务接在一起（测试用同一个 `createRuntime`）；全部环境变量。 |
| `src/gateway/` | Dispatcher 网关：握手、心跳、命令与答复的配对。 |
| `src/domain/issues/` | Issue 本身的状态、正文、附件、依赖、评论、动态和整份视图的版本。 |
| `src/domain/issue-sessions/` | Issue 执行会话。`runs.ts` 管执行记录，`service.ts` 是命令和读取的入口，`events.ts` 与 `reactions/` 处理设备事实。主分支持有、排队、worktree、关注、Reporter、plan、产物和删除也在这里。 |
| `src/domain/kanban/` | 类别、看板位置和移动。`follow.ts` 在状态变化时选列。 |
| `src/domain/issue-views/` | 合成 Issue、动态、Workbench 和 Agent 命令行的读取结果及推送。 |
| `src/domain/` | `issue-service.ts` 协调入口，`issue-subscriptions.ts` 登记订阅。其余包括项目、设备、文件、提示词、Agent 配置和 Web Push。`views.ts` 映射共用的 HTTP 结构，`queries.ts` 提供共用查询。 |
| `src/agents/` | Agent 抽象层：`interface.ts` 定义纯函数的 Adapter，`registry.ts` 注册 Claude、Codex、Antigravity 和 Pi，各自的目录里编码回答（Pi 不提问、没有规划模式，`pi/` 只有读的一半）。读原始消息和原生请求、读额度的一半（`ViewAdapter`）在 `@vibench/sessions`（`packages/sessions/src/adapters/`），这里原来的文件只转出；Codex 被拒请求的理由文字在这里绑上（`codex/requests.ts`）。 |
| `src/http/` | 给 Web 的接口（`app.ts`）和请求的校验（`schemas.ts`），版本闸门，Agent 命令行的 `/agent/v1`（`agent.ts`），给设备的下载和安装脚本，浏览器入口和子设备入口。 |
| `src/auth/` | 密码与通行密钥登录、配对链接、撤销，经 owner socket 做的事（`owner-commands.ts`）。 |
| `src/relay/` | 主机中转：注册、后台的 control WS、owner socket。`data.ts` 管中转配对和数据连接，`direct.ts` 管独立的直连监听器和按来源分配的匿名名额。两种入口共用 `device-channel.ts` 的设备隧道。 |
| `src/db/`、`drizzle/` | 表的定义（`schema.ts`），打开数据库和执行迁移（`client.ts`），drizzle 的语句按 SQL 文本复用（`statements.ts`，所以测试里数查询要数执行，用 `test/support/statements.ts` 的 `executedDuring`，数 `prepare` 会漏）；迁移文件。 |
| `src/cli/` | 上面那些 `pnpm` 脚本，和安装版用的 `db-tools.ts`、`smoke.ts`。 |
| `test/support/` | `harness.ts` 起测试用的 Server，`fake-dispatcher.ts` 是假 Dispatcher，用协议包里的示例消息与 Server 对话；`fake-machine.ts` 是它那台机器上的会话（会话包的 `FakeSessionsDevice` 加设备库）。测试的临时目录用 `harness.ts` 的 `removeAfter` 登记，不在测试文件自己的 `afterEach` 里删：那样会在 Server 关掉之前删掉它的库（`packages/test-kit/AGENTS.md`）。 |

多数文件开头的注释写着它做什么；逐个文件的索引在实现说明「代码地图」。

## 必须遵守

接口：

- **输出的类型在 `packages/http`**（`@vibench/http`），与 Web 共用。`src/domain/views.ts` 和 `src/domain/issue-views/` 把表的行映射成它：`SessionView` 等是 `Required<…>`，要求每个字段都发；映射里的 `satisfies` 要求只发契约已知的值。存储的结构（行、`ItemData`）不进契约：行在这里，`ItemData` 在 `@vibench/sessions`，`domain/session-view.ts` 转出。改输出的字段先改这个包（单独提交），再改映射。
- **版本闸门**：`/api` 在鉴权、续期和解析正文之前核对 API 和 tunnel 版本，缺版本也拒绝；所有响应（包括文件和错误）带版本头，SSE 的第一条 ready 带版本；匿名的 `/api/version` 永久固定四个字段。改接口先读接口文档「Web 接口版本」，同步 `src/http/api-contract.ts` 的路由清单，再按根 `AGENTS.md` 加 `API_VERSION`、追加指纹。测试经 `test/support/harness.ts` 自动带版本，要测缺版本用原生 `fetch`。
- Coordinator 的标题、额度提醒的开关、autopilot 和通知静音可以在一次 `PATCH` 里改，依次调包的 `rename`、`setQuotaAlerts`、`setAutopilot` 和 `setNoticeMute`。自己的 guidelines 另走 `PUT …/guidelines`，整个列表一次交，核对和上限都在包里。换会话、打断和交回的接口只转接包的命令。`messages` 由包判断发给谁。全貌直接读取 Coordinator 包的 Worker 观测（含停滞、直接谈和能否打断）和 `reminders(id)`。见接口文档「Coordinator 的 HTTP 接口」。
- **正文一律经 `readBody`**（`src/http/body.ts`：按块读，超出上限 413），不用 `c.req.text()`。不要在 `/api/*` 上挂 Hono 的 `bodyLimit`：它会换掉 `c.req.raw`，隧道的可信上下文（挂在原来的 Request 上）就丢了，设备通道的请求会被当成本机入口。
- **请求从哪个入口来只看隧道的可信上下文**，不读请求头：任何请求头都造不出它。本机入口的 cookie 只认密码登录，设备通道只认当前身份的通行密钥登录。命令行可以从主机或其他设备直接申请、轮询，用 Web 批准的令牌访问白名单。主端口和浏览器入口的 `/api` 也接受做事会话的 `X-Vibench-Session` 加 Bearer 凭据，用于读取 Issue 选项、上传附件和在本项目建草稿。中转隧道拒绝申请和轮询，过滤命令行凭据。子设备入口上的 `/api` 只开放客户端所需的方法与路径，带 cookie 或会话头都返回 404。批准和账号管理仍走 Web 登录。见接口文档「命令行客户端」。
- **版本号取 `config.version`**，没有才在请求时读 checkout 的 `package.json`，不要 import 它：bundle 会把它烤进去。bundle 里 `import.meta.dirname` 也不再是源码目录，迁移和发给设备的二进制靠 `VIBENCH_RESOURCE_DIR` 找。

业务逻辑：

- **一条会话自己的规则不写在 Server**：一条会话怎么运行、怎么从原生消息里认出发生了什么，只进 `packages/sessions`（设备侧执行）；`domain/issue-sessions/` 只做看别的会话或业务数据才能做的事。新功能需要的规则会话包接不住时，先停下来问用户。原因见 `kb/plans/2026-12-07-runtime-layering/index.md`。
- **会话的状态和条目只经 `domain/issue-sessions/` 读**：状态用 `factsOf`（直接写 SQL 的脚本用 `storedFactsOf`），条目的表用 `itemTable`，不读 `sessions` 的状态列和 `sessionItems`；按编号找条目或它的活动带上会话 ID。
- **Coordinator 的会话（`as_` 开头）跑在设备上，Server 只有它们的代理**（第 5 期起）：读副本（`as_replica_*`）、写待送的命令（`as_commands`），不存它们的原生事件，不直接改会话的行。新的会话规则进 `packages/sessions`（设备侧执行），不在 Server 里写；`as_replica_sync` 里的归属（会话在哪台设备、用不用 API 凭证、用谁的）只由 Server 写，设备推来的行盖不掉它。带 Claude API Key 的帧只经受保护的连接发（`gateway.sendClaudeApiKey`），不进日志。排查它们的原生事件读设备库（`pnpm session:inspect --device-db`，`kb/docs/server-cli.md`）。改了会话包对外的行为，跑 `test/agent-sessions.test.ts`、`issue-session-launch.test.ts`、`restart-auto-resume.test.ts`。
- **发给 Agent 的文字都在 `@vibench/prompts`**（`packages/prompts`）：这里取值、做判断（`domain/prompt-inputs.ts`），再交给包去拼，不在这里另写。
- **用户填的内容只判断、不改动**：是不是只有空白一律用 `src/domain/text.ts` 的 `isBlank`，通过的原样保存、原样发送，不裁剪首尾空白。
- **业务层不认原生工具名**：原始消息和原生请求的读取在 `@vibench/sessions` 的适配层，回答的编码在 `src/agents/claude/`、`src/agents/codex/`，`domain/issue-sessions/` 只处理统一视图、配置快照和交互。新增 Agent 实现不在业务层加原生工具名的判断。
- **Issue 和执行分别更新状态**。Issue 状态只经 `issues/core.ts` 的 `closeIssue`、`reopenIssue` 写，执行状态只经 `issue-sessions/runs.ts` 的 `setRunStatus` 写。
- **更新这份安装的事都在 CLI 里**：`domain/updates.ts` 只启动 `vibench __update` 和读它写的文件，不下载、不换文件、不停服务，也不给它 Server 的环境变量。安装版查新版本也由它联网取文件（`domain/public-files.ts`），Server 不自己试代理。见实现说明「从网页更新」。
- **`issues/` 不引用 `issue-sessions/`、`kanban/`、`issue-views/` 或它们的表**。其他模块要响应 Issue 变动，向 `issues/changes.ts` 登记。写入入口加载 `domain/issue-subscriptions.ts`，在同一事务内先处理关闭时撤队，再调整看板，最后合成推送。模块依赖和写入边界由 `test/issue-boundaries.test.ts` 检查。
- **Web Push**：新增通知字段先改 `packages/http/src/push.ts`（`PushNoticeContent`；外壳 `PushNotice` 的三个字段永远不改），不要在 Server 复制 Web 的通知文案。订阅归谁只由 HTTP 层的 `pushOwner` 按入口和登录给出，不读正文。见实现说明「Web Push」。
- **主机中转**（`src/relay/`）：中转和注册的故障不得影响本机启动。`noise-key.json` 坏了只报 `configuration_error`，从不自动换（设备固定了公钥）。进入 API 的唯一入口是 `ingress.ts` 的 `createTunnelDispatch`。状态目录 `data/relay/` 里有私钥，已被 `.gitignore` 忽略，不要提交；测试用独立的 state dir，不碰 live。改生命周期或管理命令之前读 `kb/docs/deployment.md`「主机加入中转」和实现说明「主机中转与 owner socket」「设备隧道」。

代码与测试：

- **新加定时跑的检查、设备或 Agent 触发的入口，给它一个名字**。用 `runtime.ts` 里的 `stalls.run('tick …', …)`，中间会等待的用 `stalls.begin`。主线程停顿的日志靠它写明是谁（`packages/perf/src/stalls.ts`）。名字不带 ID 和用户的文字。HTTP 接口、设备的帧和 MCP 工具已经统一加好。
- **性能记录只登记代码常量**。新增工作名、固定的 warn/error 消息和错误码要在 `src/logger.ts` 登记，路由模板和协议里的命令、错误码自动登记。查询只传 SQL 模板，值用参数绑定。表示「没有」的正常答复和 `fs.stat` 一起登记在 `packages/perf/src/recorder.ts`。
- **程序采样**和对象计数只经 owner socket 操作，复用 `serverPerformance` 的采样器和文件预算。只取函数、文件、行号、占比和对象分类数量，不取堆快照。操作见 [录制和内存](../../kb/docs/performance.md#录制和内存)。
- 读 `crd_entries` 时，按 `seq` 排序或取最小值又带别的条件，SQLite 可能按主键翻整条 Thread。写完用 `EXPLAIN QUERY PLAN` 核对实际用到的索引和列。
- Signal Box 以后只给主流程加测试。

- **新开的 `node:http` 监听器包一层 `http/end-after-drain.ts` 的 `endAfterDrain`**：Bun 在 `end()` 时就开始计 keep-alive 计时，到时断开，整块交出的大正文给慢的客户端会被截断。大文件的响应用流（例子 `http/binary-download.ts`），不整块读进内存。流在第一次读时才打开文件、没读完被丢下也要关得上：Bun 回收没关的 `FileHandle` 时抛未捕获的错误，Server 直接退出（一次 HEAD 就触发过，rl-p5-dl2）。
- **产品代码不用 `spawnSync`、`execSync`、`execFileSync`**（`src/cli/` 除外）：同步等待会堵住 Server 的主线程。Bun 1.4.2 上它还偶尔不返回，占满一个核，自己的超时也救不了（1.4.3 起已修，规则照旧）。用异步的 `execFile`，时限用 JS 侧的定时器，例子 `relay/machine.ts`。由 `test/no-sync-spawn.test.ts` 检查，原因见 `kb/plans/2026-12-22-spawnsync-hang.md`。
- **`ws` 一律从 `ws-npm` 引入**（npm 的 `ws` 的包别名），不从 `ws`：Bun 把 `ws` 换成自己的实现，`maxPayload`、`handshakeTimeout`、`createConnection` 不生效，超长的帧照收（server-on-bun B12、M5，1.4.2 及以前实测）。1.4.4 重写了自带的 `ws`，发布说明说这几项已生效，没有重测，规则照旧。测试里的假中转、假 Dispatcher 和 `vi.mock` 同样用 `ws-npm`。
- **关库之后这个文件还要被别人用（拷走、交给别的进程、删目录），关之前切 `PRAGMA journal_mode = DELETE`**：WAL 库关好后没有 `-wal`，别人直接只读打不开（见下一条）。Bun 1.4.4 起 `node:sqlite` 的 `close()` 当场关好；之前在还有预编译语句（drizzle 会留着）时推迟到垃圾回收，回收那一刻才写回主文件、删 `-wal` 和 `-shm`，同时开这个库的别的进程偶发 `database is locked`。只用在这个连接独占的库上（测试建的库、快照、迁移演练的副本）；正在运行的 Server 的库切不了，退回 `PRAGMA wal_checkpoint(TRUNCATE)`（例子 `db/tools.ts` 的 `clearDeviceToken`）。切成 `DELETE` 的库再用 `openDatabase` 打开会切回 WAL，那一步要独占（server-on-bun M4）。
- **只读开库用 `db/client.ts` 的 `openDatabaseReadOnly`**，不直接 `new DatabaseSync(path, { readOnly: true })`：Bun 只读打不开没有 `-wal` 的 WAL 库，Server 停下后的库、刚切成 WAL 又关掉的库都是这样（M15）。测试和 `src/cli/` 的脚本也一样：Bun 1.4.4 之前关库常常留下 `-wal`，直接只读打开碰巧能用，现在必定失败。
- **只用可以直接擦除的 TypeScript 语法**（不用构造函数参数属性、enum）：Node 直接运行 `.ts` 文件，`tsconfig.json` 的 `erasableSyntaxOnly` 会检查。
- **假 Dispatcher 不靠等待**：要命令在途用 `hold()`（检查完 `release()`），要超时之后的结果用 `timeOut()` 或 `release(timedOut(name))`，Server 拿到的和真的超时一样，不用等满 500 ms 的命令超时。`ignore()` 只留给测超时本身和手动回复的用例。
- **会话都在设备上，测试这样写**：`sessions.*` 开在假设备上的会话，它的 runner 收到的 `session.start`、`session.send` 等（设备内部的调用，不上线，类型在 `@vibench/sessions`；假 Dispatcher 用 `ScriptedName`、`ScriptedOf` 同时认线上的命令和它们）进 `commands`、走同一套脚本（`on`、`hold`、`replyWith`），`emit` 交给设备上的会话包，`waitForAck` 等的是副本和事件被确认。往一条会话塞事件只用 `emit` 或 `deliver`；不在设备上的会话 `deliver` 直接报错，线上没有 `event` 了（网关收到当作不合协议）。`send` 只写线上，留给测网关本身。`session.*` 的示例消息在 `packages/sessions/fixtures/`，`test/support/fixtures.ts` 先找协议包再找它。同一个测试里同一个设备 ID 是同一台机器（连接换了、Server 换了，会话还在）；要「Dispatcher 进程重启过」传 `restarted: true`，设备的定时器用 `dispatcher.tick(...)`。接口答复（确认通过、释放等）不等设备的副本：答了之后要读会话的，先用 `support/engine.ts` 的 `caughtUp` 等它追上，直接读在忙的时候会读到旧的。

## 迁移

Server 启动时执行 `drizzle/` 下还没执行过的迁移（`src/db/client.ts` 的 `openDatabase`）。数据库里有进行到一半的会话，所以有三层保护，测试在 `test/migration.test.ts`：

1. **先备份**：有待执行的迁移时，先用 `VACUUM INTO` 在数据库文件旁边写一份完整的快照，名字是 `<数据库文件>.bak-<UTC 时间>-before-<第一份待执行的迁移>`。检查备份完好（`integrity_check`，每张表的行数）之后才迁移；备份失败就不迁移，Server 不启动。日志里有 `database backed up before migrating` 和备份的路径。备份不会自动删除。例外只有两个（`OpenOptions.backup: false`，日志是 `migrating without a backup of its own`）：安装版升级时的那次启动（`VIBENCH_MIGRATION_BACKUP=off`，升级事务刚做过并核对过自己的快照），和 `db-tools migrate-check`（迁移的是用完就删的拷贝）。
2. **关掉外键**：drizzle-kit 改约束时会生成重建表的迁移，外键开着时 `DROP TABLE` 会连带删掉 `ON DELETE CASCADE` 的子表里的行，所以迁移时外键是关着的。迁移 SQL 里的 `PRAGMA foreign_keys` 在事务里不起作用，不要依赖它。
3. **不对就整个撤销**：待执行的迁移在一个事务里执行。结束时 `PRAGMA foreign_key_check` 有结果、或者任何一张表的行数比迁移前少，整个撤销，Server 不启动，错误里写明原因和备份的路径；之后每次启动都会同样拒绝。本来就要删行的迁移在语句里写明表名：`-- vibench:removes-rows logins, passkeys`（放在那条语句的开头），只有写明的表可以变少，例子是 `drizzle/20261102080941_pairing_hosts`。外键在迁移时是关着的，删父表的行要自己删掉子表里引用它的行。

写迁移：

- 20261212084508_coordinator_mobile 之前的迁移只保留 SQL。Drizzle Kit 从最新的完整结构快照生成下一次迁移，新生成的 `snapshot.json` 和 `migration.sql` 一起提交。核对更早的结构或处理跨越清理边界的分支时，从清理前的 Git 版本取回需要的快照到临时副本。

- **不要在主 checkout 里直接 `pnpm db:generate`**：它直接写进 `drizzle/`，dev 组的 Server 下次启动时会执行其中待跑的迁移。先对拷贝生成：把 `drizzle/` 和改好的 `schema.ts` 拷到 `tmp/` 下，写一个 `out` 指向拷贝的 `drizzle.config.ts`，`pnpm exec drizzle-kit generate --config <它>`。迁移写好、测试通过、对 `data/dev.sqlite` 的拷贝演练过之后，先把迁移目录放进 `drizzle/`，再换上新的 `schema.ts`。演练脚本的例子见 `私有归档·2026-09-30-plan-review-server.md`。
- 在 git worktree 里可以直接 `pnpm db:generate`：dev 组的 Server 运行的是主 checkout。
- **表的定义来自三个文件**：`drizzle.config.ts` 的 `schema` 同时列出 Server 的 `src/db/schema.ts`、会话包的代理的 `../../packages/sessions/src/remote/schema.ts`（`as_replica_*`、`as_commands`、`as_device_stores`；设备库的表在 Dispatcher，见会话包的 `AGENTS.md`）和 Coordinator 包的 `../../packages/coordinator/src/schema.ts`（`crd_`）。对拷贝生成时，临时配置的 `schema` 也列出这三个文件的绝对路径，避免 drizzle-kit 将包的表视为删除。Coordinator 的 `crd_workers.tasks_after` 记录最近一次重新启用的 entry，旧行是 NULL，保留原有分配的语义。包的表在各自的包里改，迁移在这里生成，`test/sessions-schema.test.ts` 核对 K23。
- drizzle-kit 生成的 SQL 要读一遍，它可能多出没用的语句、漏掉索引的变化。重建表的迁移里 `INSERT INTO __new_… SELECT` 要列全旧表的每一列。
- **最低的 SQLite 是 3.43.2**（macOS 15 自带，Bun 用系统的），本机的更新，写错了在本机照样能跑。聚合函数里不写 `ORDER BY`（3.44 才有），用先排好序的子查询，要分组就用帧写全的窗口函数。`test/migration-sql.test.ts` 扫两个包的迁移，只认得它列出的写法。
- 要搬数据的迁移，在生成的语句后面手工加 SQL，用 `--> statement-breakpoint` 隔开每一条。例子是 `drizzle/20260930144657_plan_as_issue_item`：建表之后把时间线上已有的 plan 回填成 item 和版本，id 在 SQL 里生成（`'ii_' || upper(hex(randomblob(13)))`）。搬完用 CHECK 表核对行数、对不上就整个撤销的例子是 `drizzle/20261110022655_file_layer` 和手写的 `drizzle/20261110044802_submissions`。
- 回填的每一种情况在 `test/migration.test.ts` 里写测试；迁移在 live 执行过之后删掉这些回填测试，那里只常留迁移机制本身的测试。

**恢复到迁移之前**：

1. 停掉 Server（dev 组：`process-compose process stop server`）。
2. 把数据库文件和它的 `-wal`、`-shm` 挪开留着，用备份替换：

   ```bash
   cd apps/server/data
   mkdir -p failed && mv dev.sqlite dev.sqlite-wal dev.sqlite-shm failed/ 2>/dev/null
   cp dev.sqlite.bak-<时间>-before-<迁移名> dev.sqlite
   ```

3. 把代码退回迁移之前（至少把那个迁移目录移出 `drizzle/`），否则 Server 一启动又会执行它。
4. 启动 Server（`process-compose process start server`）。
