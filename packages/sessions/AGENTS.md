# Sessions（会话包）

`@vibench/sessions` 负责单条 Agent 会话的启动、输入与回合结束。Issue 和 Coordinator 会话都在设备库运行，Server 经 `src/remote/` 代理。`kb/plans/coordinator/index.md` 第 2 期 `adapter-move.md` 从 Server 迁入适配层，第 3 期 `sessions-package.md` 管会话，第 4 期 `sessions-recovery.md` 管进程恢复、空闲释放、额度、设备离线和 Claude 暂停。

## 规则

- **Server 代理复用会话状态**：`src/remote/proxy.ts` 的 `readFacts` 只记库里能查到的事实。加读取时同时更新监听规则和 `checkKept` 的表清单。尤其注意条目的种类，输入和待答请求都会影响状态。同步连接状态每次重算。临时触发器只在 Server 的写连接上建，和设备库里的同步触发器分开。

- **不引用 `apps/` 的任何文件，也不引用 `@vibench/prompts`**：包外只引用 `@vibench/protocol`、`@vibench/http`、`zod`（只给 `runner-commands.ts`、`runner-events.ts` 的 schema 用）和 `drizzle-orm`，相对导入不出 `src/`；只用静态导入（不用 `import()`、`import.meta`、`require`、副作用导入）。数据库只经 `drizzle-orm`，连接由 host 给：只许 `drizzle-orm` 和 `drizzle-orm/sqlite-core` 两个入口（定义表、类型、拼查询），驱动的入口（`drizzle-orm/node-sqlite` 之类，类型也算）会自己开连接，不许。`test/boundaries.test.ts` 守着这几条：先抹掉注释、字符串和正则再查，查法本身的负例也在里面。
- **`@vibench/http` 不引用本包**：本包建在契约上，反过来不行，类型也不行。`packages/http/test/boundaries.test.ts` 守着。
- **要发给 Agent 的文字由 host 给**：包里不拼文字（总 plan 的 K15），需要时收一个函数或现成的文字。现在只有一处：Codex 的请求 Vibench 回答不了时，时间线上显示、回给 Codex 的理由（`codexViewAdapter({ declined })`、`codexDeriveView(declined)`），Server 给的是 `@vibench/prompts` 的 `composeReply({ kind: 'declined', … })`。理由的种类 `CodexDeclined` 在这里和 `@vibench/prompts` 各有一份：这里多出一种，Server 绑定文字的那一行（`apps/server/src/agents/codex/requests.ts`）类型检查就过不去；两边要一起改。
- **不抛 Server 的错误**：不用 `AppError`，要抛错时用包自己的错误类型。
- **适配层的输出就是 Server 存的数据**：`deriveView` 产生的 item 原样存进 Server 的库、推给 Web。改它的输出等于改了库里的数据和 Web 看到的东西，按 `apps/server/AGENTS.md` 的规则来，Server 的测试要跟着过。
- **只用可以直接擦除的 TypeScript 语法**（不用构造函数参数属性、enum）：Server 在 Bun 上运行，`tsconfig.json` 的 `erasableSyntaxOnly` 会检查。
- **带事务的函数只写数据**（总 plan 的 K11）：`open`、`send`、`interrupt`、`stop` 在调用方的事务里写库，用 `ctx.soon` 登记提交之后的「看一眼」（`queueMicrotask`），发什么命令由那一眼按库里的状态决定。包里任何事务的回调都不 `await`，命令的结果回来时另开事务、有条件地改（「还是 `sending` 才改」这种）。
- **在调用之后才跑的步骤走 `context.ts` 的 `answered` / `deferred`**：runner 的答复（`.then` 里写库）、git 的答复、`queueMicrotask`、改动的监听和事件的处理函数抛的错，host 给了 `onFailure` 就交给它（设备上只停这一半，D22），不扔进事件循环（会带走整个 Dispatcher）、不写进日志（drizzle 的错带着 SQL 的参数）；没给时照旧。新加这类步骤照样包；设备侧同步的 microtask 用它自己的 `deferred`（`DeviceSyncOptions.onFailure`）。
- **回来只有一条路**（第 4 期的 K26）：会话标上 `recovering`，由它所在设备的恢复队列（`recovery.ts`）一条一条认领、发启动。哪一处想让会话回来（结束时、送输入、额度到点、Server 重启后）都只标记，不自己发启动；发启动和输入之前都过 `gates.ts` 的门（设备在线、Dispatcher 不在退出、Claude 没暂停、welcome 已发、补发追上）。
- **启动没发出去就失败的路径，放在给启动编号之后**（A5 的交接）：失败事件的去重键带着运行编号（`run:<n>`、`end:<n>`），在 `runSeq + 1` 之前就失败，键会和上一次运行的重复，这次失败被当成同一件事丢掉。新加这类判断（缺凭据、缺地址、门不放行之外的拒绝）时照 `lane.ts` 里缺 `serverUrl` 的那一处放。
- **一次运行交出去、没归属的输入，运行结束后就不是候选了**（审阅 cb-p4-rv R1，spec 待补）：结束的几处（`endSession`、`failStart`、`recoveryFailed`）调 `attribution.ts` 的 `closeHanded`，把它们记成归属不明，名单在 `ended.lastEnd.handed`。其中有对话历史证据的另列在 `inHistory`。Claude 按 `user` 回显，Codex 只认主线程有回合号的 `item/completed` 里的 `userMessage.clientId`，Pi 按 `vibench/inputsRecorded`。关闭这些候选后，恢复回合可以正常 `settled`。
- **两样等待分开存**（K27）：额度的计划在 `usage`（`quota.ts`），设备够不着在 `offline`（`wait.ts`）；读的时候给最要紧的一个，事件各报各的。Claude 暂停只是门，不单独存。
- **表只在 `src/schema.ts` 定义**（K23）：改了表就在 `apps/server` 生成迁移（先读 `apps/server/AGENTS.md`「迁移」），`apps/server/test/sessions-schema.test.ts` 核对两边一样；包的测试从 schema 直接建表（`test/support/db.ts`）。`as_sessions`、`as_items` 的列由 `sessionColumns()`、`itemColumns()` 给出，Server 的副本表用同一组列（运行时分层第 5 期 spec D11）。
- **设备库另有自己的迁移**（第 5 期 spec「数据变动」）：只在设备上的表在 `src/device/schema.ts`，Server 的迁移不列它。改了 `src/schema.ts` 或 `src/device/schema.ts`，除了 Server 的迁移，还要在本目录 `pnpm db:generate`（写进 `drizzle/`），手工补上要的触发器，再 `pnpm gen:migrations` 写出 `src/device/migrations.ts`（`DEVICE_MIGRATIONS`，Dispatcher 的二进制带着它，不读文件）。`test/device-store.test.ts` 核对：空库跑完迁移之后表、索引、触发器和测试设施建的逐条相同，生成的模块和 `drizzle/` 一致。
- **给 `as_sessions`、`as_items` 加列：加在 `sessionColumns()`、`itemColumns()` 的末尾**。设备库的迁移是 `ALTER TABLE ADD COLUMN`（不重建表，触发器不丢），新列只能排在老列之后；`test/device-store.test.ts` 比对「迁移出来的」和「测试设施建的」时，建表语句只忽略换行和缩进，列的顺序、类型、缺省值都要一样。
- **触发器不在 drizzle-kit 的快照里**：`as_sync`、`as_changes`、`as_outbox_uid` 靠 `as_sessions`、`as_items`、`as_outbox` 上的触发器（`DEVICE_TRIGGERS`）维护，副本推什么全看它们。**设备库的迁移重建这三张表中的任何一张（SQLite 改列多半要重建），要在同一个迁移里把它的触发器重建一遍**，否则副本从那以后静悄悄地旧着；Dispatcher 开库后按 `DEVICE_TRIGGER_NAMES` 核对。触发器只写旁表、不带冲突子句（外层语句的 `OR IGNORE` 会盖掉它）。包的测试的 `rig()` 建的是设备库（带触发器）。
- **输入按输入 ID 指称**（第 5 期 spec D10）：`send` 返回输入 ID（字符串，就是 `as_items.input_uuid`，可以由调用方给 `inputId`，同一个 ID 送两次只有一条），事件和快照里指输入的地方（`turn_ended` 的三个名单、`lastEnd` 的四个名单、`input_failed`/`input_unknown`、`waiting`、`recovery_failed`、`start_failed`）都是它，`input(sessionId, inputId)` 按它读。item 编号只在包里面用（`recover.own`、`usage.input`、去重键 `item:<编号>`），要从 item 得到输入 ID 用 `context.ts` 的 `inputIdOf`。`open` 给了 `id` 而这条会话已经有了，直接返回，不再开一条。
- **设备侧对 Server 可见的行为变了，就加协议版本**（第 5 期 spec D26）：设备上的会话包是这些会话规则的所在，子设备只在 `PROTOCOL_VERSION` 不一致时才自动升级。改了会影响 Server 看到的东西的规则（事件的内容和时机、对账、命令的执行、凭证的流程）而协议没变，子设备会停在旧行为上。改之前在 `packages/protocol` 加版本（照根 `AGENTS.md` 的顺序，协议单独提交）。
- **副本由对照测试守着，改了写库的路径就要跑它们**（清理旧步骤的 `step-details.ts` 也是）：设备库的哪些行改过由触发器记下，推给 Server 的就是这些行。新加一张表要想它进不进副本（进：`sessionColumns()`/`itemColumns()` 的同一组列，并在 `DEVICE_TRIGGERS` 里加触发器；不进：只在设备的旁表）；改了 `store.ts`、`ingest.ts`、`attribution.ts`、`context.ts` 里任何写 `as_sessions`、`as_items`、`as_outbox` 的地方，跑 `test/replica-triggers.test.ts`（11 份录制回放之后，按 `as_changes` 覆盖写成的拷贝和设备库逐行相同；随机断线重推）、`test/device-store.test.ts`（迁移后的表和触发器）、`test/proxy-parity.test.ts`（同一份脚本直接对包和对代理跑）和两个 `proxy-faults-*` 故障测试，再跑 `apps/server` 的 `test/agent-sessions.test.ts`。
- **读的函数收表**：`src/reads.ts` 的读取都收一个 `ReadTables`（会话表和 item 表），设备读自己的表（`OWN_TABLES`），Server 以后读副本表；别的表对不对得上由 `readTables()` 在运行时按列核对一次。

## 入口

| 入口 | 给谁 | 内容 |
|---|---|---|
| `@vibench/sessions`（`src/index.ts`） | 包的使用者 | `createSessions(host)` 和 `Sessions`（= `SessionsApi` 给业务用的命令和读取，第 6 期起含请求和 `compact`、`release`、`configure`，代理同样实现 + `SessionsDevice` 给网关的设备入口）、`SessionsHost`、`SessionRunner`、事件和读取的类型（`src/types.ts`）、四张表；`planWait` 和 `UsageLimitWait`（额度用完之后的等待，旧会话模块的 `domain/sessions/usage-limit.ts` 从这里转出）；item 的类型（`ItemData` 和它用到的 `RequestBody`、提问和回答、plan 的审阅、额度和 context 的观测）；`ViewAdapter`、`DerivedView`、`ViewContext`；`claudeViewAdapter`、`codexViewAdapter({ declined })`；`claudeTurnReader`、`codexTurnReader`；`mergeContextUsage`；Server 一侧的代理 `createSessionsProxy`、`ReplicaRejected` 和它的表（`src/remote/`） |
| `@vibench/sessions/testing` | 使用者的测试 | 假设备 `FakeSessionsDevice`（第 5 期步骤 6：真的设备侧同步加会话包加 `FakeRunner`，接在调用方给的库上，经一条按顺序的内存链路连 `SessionsServerEnd`，`dropUp`、`dropDown` 丢帧，`disconnect` 丢掉路上的；重启就是在同一个库上新建一个）；假的 `SessionRunner`（`FakeRunner`：记命令、按种类扣住或指定结果）和设备（`FakeDevice`：上下线、hello、补发，日志跨 Server 重启；`crash()` 是 Dispatcher 被杀、下次连上补报 lost，`shutdown()` 是正常退出、当场报 shutdown，`fail(id)` 是一条会话的进程被杀，`halt()`、`unhalt()` 是 Claude 暂停与解除，暂停和退出途中按 Dispatcher 的样子拒绝启动和输入）；`claude`、`codex` 两组原生消息的帮手；`restart`（关掉旧的、同一个库造新的）；`twice`（同一个事件交两次） |
| `@vibench/sessions/claude`、`/codex`、`/agy`、`/pi` | Server 原处的转出文件 | 各 Agent 读的函数一个一个出（`deriveView`、`readRequest`、`readQuota`、`fileTraces` 等），Server 的 `src/agents/claude/`、`codex/` 原来的位置照旧导出它们，旧会话模块和测试的 import 不用改 |

`ViewAdapter` 是 Server 的 `AgentAdapter` 里产生 item 的那一半（`deriveView`、`readQuota`）；`AgentAdapter` 继承它，加上回答提问、改 plan、决定权限、后台任务，这些留在 Server（要用 `@vibench/prompts`、`AppError` 和数据库）。拒绝请求的**格式**在包里（`adapters/decline.ts` 和 `claude/`、`codex/` 各自的 `decline.ts`，入口导出 `declineResponse`、`codexDeclinedText`），文字由 host 给：Server 用 `@vibench/prompts` 拼，设备用 welcome 的 `declineWords`（第 5 期 spec D21）。

## 结构

改动前读[结构](../../kb/docs/sessions-internals.md#结构)中对应条目，含适配层、`src/remote/` 代理、`src/device/` 设备同步、命令、运行与恢复的实现约束。接入宿主或修改 `tick` 前另读 [Host 与时钟](../../kb/docs/sessions-internals.md#host-与时钟)。

## 开发

在本目录：`pnpm test [test/<文件>]`、`pnpm typecheck`。测试只跑 `bun test`（`bunfig.toml`，按文件隔离），从 `@vibench/test-kit` 引入。测试不起 Server。

写测试先读[测试工具](../../kb/docs/sessions-internals.md#测试工具)。`rig()` 用假时钟，动作后先 `await r.settle()` 再 `r.tick(ms)`。改代理或写库路径跑文中列出的对照、故障和规则测试，改代理再用 `VIBENCH_PROXY_SEEDS=60` 深测。

**Server 的接线**在 `apps/server/src/domain/agent-sessions.ts`（代理的 host、经网关的四条命令和文件命令、应急停会话），钩子怎么分流见 `kb/docs/server-internals.md`「`@vibench/sessions` 的会话」；**设备的接线**在 `apps/dispatcher/src/device-sessions.ts`、`local-runner.ts`（`kb/docs/dispatcher-internals.md`「设备自己运行的会话（v27）」）。改了包对外的行为（事件、命令、对账、`describe`、`runningCount`），在 `apps/server` 里跑 `test/agent-sessions.test.ts` 和 `test/usage-limit.test.ts`。对着真实 claude、codex 的检查是 `apps/server/src/cli/sessions-real.ts`（花额度，只在改了会话的流程、Dispatcher 或升级了 Agent 之后跑）：`--scenarios` 选 `base`（送输入、回合中途、打断、停）、三个恢复场景 `kill`、`restart`、`agent`（杀脚本自己的 Dispatcher、正常重启它、按登记杀一条会话的 Agent 进程组）和 `resend`（连发三次输入，各在 `sessions.send` 的一个时机断开设备的连接，查输入只收到一次），默认全跑。

适配层读每种原生消息的行为测试现在还在 Server（`apps/server/test/` 的 `session-view`、`codex-adapter`、`agent-adapter`、`context-usage`、`question-answer`、`plan-review` 等）：这些文件同时测着留在 Server 的那一半，第 2 期不拆。改这里的代码，同时在 `apps/server` 里跑它们。本包的 `test/adapters.test.ts` 只测包自己的入口（两个 `ViewAdapter`、Codex 拒绝理由的文字由 host 给）。
