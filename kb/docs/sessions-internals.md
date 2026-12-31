---
created: 2026-12-27
updated: 2026-12-27
tags:
  - sessions
---

# Sessions 包的实现与测试

包内路径相对 `packages/sessions/`，跨模块路径相对仓库根。改动前先读[会话包规则](../../packages/sessions/AGENTS.md)，尤其是依赖边界、设备迁移与副本规则。

## 结构

| 位置 | 内容 |
|---|---|
| `src/items.ts` | `ItemData` 和相关类型、`DerivedView`、`ViewContext`，原来是 Server 的 `domain/session-view.ts` |
| `src/context-usage.ts` | `mergeContextUsage`：把一个事件里报出的 context 占用合进会话的观测 |
| `src/adapters/interface.ts` | `ViewAdapter`、`QuotaObservation`、`FileTraces`、`CallReader` |
| `src/seen.ts`、`adapters/*/calls.ts` | `seen(sessionIds, look)`：几条会话的 Agent 打开过哪些图、各在什么时候，哪几段文字没有在工具的结果里出现过。给「它没看过」这种会让用户当真的话用，所以没把握就不说：少一条会话、代理的副本不全、把活交给过别的 Agent，返回 `undefined`；有结果截断过，就没有「没出现过」。每种 Agent 哪些工具打开文件、写文件、派出别的 Agent，写在各自的 `calls.ts`（`CallReader`），接新的 Agent 或工具改名时改它。最大的会话约 0.2 秒 |
| `src/step-details.ts` | 会话停下几天后，清掉它每一步的完整输入和输出，每次一小批。设备同步和代理各用它清自己的表，最后两边一样。`makesCommit` 认出的命令留着，Server 的工作报告用同一个函数认提交，改它要两边一起想。清掉的找不回来，改规则先跑 `test/step-details.test.ts` 和 `test/proxy-steps.test.ts` |
| `src/adapters/quota.ts` | Claude 和 Codex 共用的原生额度字段读取 |
| `src/adapters/summary.ts` | Claude、agy 和 Pi 共用的工具摘要压成一行 |
| `src/adapters/agy/` | `view.ts`、`turns.ts`、`adapter.ts`、`decline.ts`。回合的始末和 `inputIds` 来自驱动的 `vibench/*` 消息，归属不用推断；回复是回合里最后一段正文；编辑的增减行数到结束才知道，由 `ToolResultPatch.summary` 换掉摘要；没有请求，`agyDecline` 走到就抛错；还不读额度 |
| `src/adapters/pi/` | 文件和 agy 的一样，另有 `calls.ts`。回合的始末、结局和 `inputIds` 来自驱动的 `vibench/*` 消息；回复是回合里最后一条有文字的回答。失败的回答（`stopReason: 'error'`）整条不显示，Pi 会丢掉它重新请求；被打断的只留文字，里面的调用没有执行过。重试的原因先看原文开头的 HTTP 状态码，没有才认几个词。Pi 没有请求，也不读额度 |
| `src/adapters/claude/`、`codex/` | `view.ts`（原生消息读成 item；claude 自己的空回合不产生 `turn_end`，`claude-code-behavior.md` D7）、`requests.ts`（原生请求读成数据，Claude 另有 `questions.ts`、`plans.ts`）、`decline.ts`（拒绝请求的格式；选理由在上一层的 `adapters/decline.ts`）、`quota.ts`、`adapter.ts`（这个 Agent 的 `ViewAdapter`）、`turns.ts`（`TurnReader`：提到和回合处理了的输入、回复的片段、MCP 服务状态）、`index.ts`（子路径入口） |

### 接口与同步

| 位置 | 内容 |
|---|---|
| `src/sessions.ts` | `createSessions`：把下面这些接起来；`SessionsApi`、`SessionsDevice` 两个接口 |
| `src/reads.ts` | 读的函数（会话的状态，`states(ids)` 一次读多条，`get` 是它的单个版本，推导只有 `toStates` 一份，代理的 `statesOf` 在它之上加命令和同步状态，两者对得上由 `test/states.property.test.ts` 守着；`among` 把一组值放进一个参数，几个值都是同一条语句；当前回合、输入、输入的原文、item 的分页和一条 item、打断的结果），都收 `ReadTables`。`inputText(sessionId, inputId)` 按输入 ID 读当初交出去的原文（Coordinator 换会话时原样带过去，`kb/plans/coordinator/clocks-and-recovery.md` S1），不裁剪不改写。`said(sessionIds, words)` 找 Agent 写的话（`assistant_text`）里几个词都有的，不排序。副本表有给它的索引 `as_replica_items_said`，查询的写法要和索引一致，`test/said.test.ts` 看查询计划 |
| `src/remote/` | Server 一侧（第 5 期步骤 8），由 `index.ts` 转出：`schema.ts`（副本表 `as_replica_sessions`、`as_replica_items` 用和包一样的列，另有 `as_replica_sync`（设备盖不到的归属，D28）、`as_replica_outbox`、`as_commands`、`as_device_stores`；Server 的迁移步骤 11 才列它们）、`check.ts`（设备推来的行按列的定义逐列核对）、`proxy.ts`（`createSessionsProxy(host)`：在副本表和 `as_commands` 上实现 `SessionsApi`，另有网关的入口 `onHello`、`onReady`、`onFrame`、`onDisconnect`；协议错误抛 `ReplicaRejected`，网关断开连接）。代理自己的规则（命令的答复怎么分类、停止、等待的交接、对账之后核对命令、读的时候算上路上的命令）都按 spec 问题 1 到 3。第 6 期（`issue-on-sessions.md` A6）加了六条命令 `answer`、`compact`、`release`、`configure`、`add_request`、`forget`：按命令种类分的地方（`lastWord`、`stop()` 的取消、等待的交接 `CARRY_WAIT`、`refuse()`、`confirm()`、整条重推的重置）逐处认了它们，见 spec「逻辑变动」6A 表后面那一段；`dead`、`lost`、`legacy` 的会话在入口（`usable`）挡住，`send`、`interrupt` 也一样（审阅 rl-p6-rev3 B3）：会把会话带回来的抛 `session_dead`，`interrupt` 返回 `not_running`，`release`、`configure` 什么也不做，都不写 `as_commands`；读的时候 `dead` 也看同步行（只升不降）；`forget` 删掉这条会话在代理里的全部行、只留一条没有同步行的 `sessions.forget`，答复后删掉它自己，重连时按设备扫在途的命令；`pendingInputs`、`command`、`lastCommand` 读输入和命令的结果；`inputText` 先读副本的 item，没有再读还留着的 `send` 命令（没到设备的，和设备丢了会话时 `recovery_failed` 列上的；命令 30 天后清掉，之后读不到）；`get().replaying` 在设备连着、这次连接还没说 `sessions.synced` 时为真（副本可能还是断线前的），断线时为假（那时 `blocked` 说话）；Server 要的 policy 连同 `autoInput` 另存在 `as_replica_sync.policy`（`WantedPolicy`，`open`、`configure` 写），整条重推之后和副本的不一样就重排一条整份的 `configure`（I34） |
| `src/device/` | 设备一侧：`schema.ts`（设备库自己的表和触发器）、`migrations.ts`（生成的 `DEVICE_MIGRATIONS`）、`boot.ts`（`markBoot`：开库后、别的写入之前记启动标记；`storeIdOf`）、`sync.ts`（`createDeviceSync`：执行 `sessions.*` 命令（`as_applied` 按键去重；命中时 `open`、`send`、`answer` 带着代理报过的等待，照样接手）、连上时的对账、推副本和事件、收确认、按会话要 Claude API 凭证、30 天清理，另给出设备 host 的那几个函数 `sync.host`）。`detach`（welcome 说不认识，D25；或 `sessions.forget`，第 6 期 I31）停掉进程、标 detached、记 `detachedAt`（再标一次不挪）、当场删凭据；任何别的命令把它带回来时两样一起清掉；`detachedAt` 满 30 天，`cleanUp` 把它从各表删掉（`as_outbox_uid` 按 `as_outbox` 的子查询先删，`as_runs` 归 runner 不删）。`sessions.forget` 对设备上没有的会话答复成功，不记 `as_applied`、`local.ts`（`attachLocal`：本地设备的入口）、`testing.ts`（假设备 `FakeSessionsDevice`）。由 `index.ts`、`testing.ts` 转出 |
| `drizzle/`、`drizzle.config.ts`、`scripts/device-migrations.ts` | 设备库的迁移和生成 `src/device/migrations.ts` 的脚本 |
| `src/host.ts`、`runner.ts`、`schema.ts`、`types.ts` | host 和 `SessionRunner` 的接口；四张表；对外的类型 |
| `src/runner-commands.ts`、`runner-events.ts` | 设备内部的调用和事件（B10 从协议包搬来）。`runner-commands.ts`：`session.start`、`send`、`compact`、`interrupt`、`stop`、`stop_task`、`answer` 的载荷（每条 refine 都在；启动载荷用 `permissions`（`full`、`read`、`read_with_cli`）和 `cli`，原来的 `role`、`reporterCli` 没了），和本地 runner 校验调用用的 `localCommandSchema`（带 `{ kind: 'command', id, name, payload }` 的信封）、`LOCAL_COMMAND_NAMES`、`LocalCommandPayload<Name>`。`runner-events.ts`：driver 产出的事件 `eventSchema`、`SessionEvent`、`EventOf`、`SessionEndReason`、`REQUEST_CANCEL_REASONS`、`eventEnvelopeSchema`。两个文件由 `runner.ts` 和 `index.ts` 转出；调用名不改，Server 的测试靠它们在假设备里看会话 |
| `fixtures/{valid,invalid}/` | 上面这些调用和事件的示例消息（原在协议包的 `fixtures/`，文件名不变；`event.session.*`、`command.session.*`，和 `result.session.*` 里 Dispatcher、Server 的假设备还在播的几份）。包导出为 `@vibench/sessions/fixtures/*`；`test/runner.test.ts` 逐份校验。`test/fixtures/` 是另一回事：录下来的原生消息序列 |

### 运行与恢复

| 位置 | 内容 |
|---|---|
| `src/context.ts` | 各部分共用的状态（每条会话的道、补发、要收掉的进程）和小工具 |
| `src/control.ts`、`input.ts` | 开、打断、停、`configure`（改 policy 里点到的几项和 `autoInput`；`quota: 'manual'` 把正在等的额度改成手动，原因 `cancelled`，不写事件）；送输入（调用方的事务）；`replaceInput` 换掉还排着的输入的文字，已经交出去的不动、返回 false（代理那边：`send` 命令一次都没发过才换）。停对已经结束的会话也有效：取消它自动的事，排着的输入记失败。用户的输入清掉 `backgroundStop` |
| `src/lane.ts` | 发命令的道：按库里的状态发启动、输入、打断、停、拒绝（问请求的会话里是允许权限），处理命令的结果。只对 Issue 的会话（`policy.statusItems`，决定 28）：每次打断的结果写 `interrupt_answered`（Server 的打断和先打断再发的回答等它）；打断被拒时，等着它的那条回答消息跟着失败、不发；进程对输入或打断答 `session_not_found` 时会话结束、不自动恢复（`endSession` 的 `stayDown`）。启动中和压缩回执之前也算有回合可打断（`reads.ts interruptOutcome`） |
| `src/requests.ts`、`adapters/allow.ts` | 问请求的会话（`launch.requests: 'ask'`，第 6 期 spec 问题 2「请求」）：提问和 plan 等使用者，写 `request`、`request_closed`；权限由设备允许（格式在 `allow.ts`）；`answer`（进程还拿着就原生回答，否则改发消息；同一条请求有回答在路上或不确定时拒绝，抛 `RequestDeliveryUnresolved`）；进程没了时 detached；`asking`（进程手里等使用者的原生请求数）；`cancelRequest` 取消提问，进程不再持有时只记账；新提问取代没有提交在途的 detached 提问；后续输入只让 detached 的权限请求过期（`expireContinued`，送达时、恢复的会话开始工作时、设备重启后各做一次）；Codex 在 plan mode 下完成的回合里写的 plan 变成非原生的 plan 请求（`agentPlans`，搬自 Server 的 `agent-plans.ts`）；`addRequest`（Reporter 的 plan）。拒绝请求的会话（默认，Coordinator 的）除 `addRequest` 外一处都不走这里 |
| `src/compaction.ts` | 手动压缩（第 6 期 spec 问题 2「压缩」，A4a）：`compact`（照旧模块的检查；已经结束、不在工作、留着 Agent 会话的先带回来，走恢复队列，不带自动送话）、道里发 `compact`（runner 的 `compact` 是可选的，没有就当 `capability_unavailable`）和它的结果（收下才算回合在进行；别的结果一律结束压缩，和旧模块一样）、压缩条目（`recordCompaction`、`failRunningCompaction`，搬自 Server 的 `compaction.ts`，摘要读设备上的 `as_events`）。压缩中 `send` 抛 `session_compacting`；压缩的回合的 `turn_ended` 带 `compact: true`，为压缩带回来的启动 `started`/`recovered` 带 `compact: true`；压缩中进程没了不算在工作 |
| `src/continuation.ts` | 只对 detached 权限请求判定后续输入的送达证据，见 `test/requests-continued.test.ts` |
| `src/ingest.ts`、`attribution.ts`、`end.ts` | 一个事件入库；输入的送达和归属；结束和启动失败。`end.ts` 的 `afterEnd` 是「进程没了之后」那张表：停了、有排着的输入、在工作时丢了或被暂停停掉，各自怎么办。原来由 Server 写的条目（第 6 期 I25，A4a）也在这几处，只对 `policy.statusItems` 为真的会话（Issue 的）写，Coordinator 的会话不写（它的 Worker 时间线把任何 `session_interrupted` 都显示成「进程中断了」，审阅 rl-p6-rev2 B1）：打断时写 `interrupt`（`control.ts`，被拒时记上原因；原生的结束之前来了输入，它原位变成这个回合的 `turn_end`）；不在工作时丢了，适配层写的 `session_interrupted` 补上 `reason: 'paused'`；释放生效时 `session_ended` 换成带 `pausedBy`、`idleMinutes` 的那条（`releasedItem`）；包自己判定的结束（对账、设备说没有这条会话）由 `endSession` 自己写这一条；会话安定时去掉回合结束时写的 `backgroundPending`。压缩条目同样只对它们写 |
| `src/gates.ts`、`recovery.ts` | 启动和输入要过的门（`serverHeld`：离不开 Server 的会话在 Server 够不着时不启动、不送输入，不记等待）；恢复的队列（每台设备一次一条，`advance` → `consider` → `claim`）、自动送话的「接着做」、`recovery_failed` |
| `src/wait.ts`、`quota.ts` | 设备够不着的等待（超过 `offlineGraceMs` 才报 `waiting`；`adoptWait` 接手代理报过的等待，`resumed` 用带来的编号）；额度用完之后的等待和到点「继续」（`planWait` 从 Server 搬来）。等待改手动只改 `usage` 一列（`manualUsage`）：`configure` 的 `cancelled`；Claude 暂停时 `afterHalt` 为 `'wait'` 的会话由 tick 改成 `halted`（`haltedWaits`），`'resume'` 的只被门挡着 |
| `src/idle.ts` | 释放：安静够 `idleTimeoutMs` 的会话（`cause: 'idle'`，`minutes` 是时限的分钟数）或使用者调 `release`（`cause: 'manual'`，不看空闲多久）打上 `release` 标记、发停止，结束算 `released`。能不能释放只看 `releaseBlocker`（第 6 期 spec 问题 2「空闲释放」那张表）：在等使用者回答不算在工作；有后台任务、正在压缩、没有 Agent 会话 ID、输入或回答送达不明、有没 detached 的权限在等时不释放 |
| `src/tasks.ts` | 回合结束后的后台任务（搬自 Server 的 `background-watch.ts`、`agents/claude/background-tasks.ts`，任务列表读设备的 `as_events`）：只对 `policy.tasks` 非空的 Claude 会话。孤儿立刻停（最多 `ORPHAN_STOP_ATTEMPTS` 次，第一次停成写一条 `background_stopped`）；其余等满 `timeoutMs`：送 `policy.tasks.message`（包自己的话，`queueInput`），写 `backgroundStop` 和条目，这条话不再排着或发送中之后道里逐个 `stopTask`（runner 的 `stopTask` 可选）。在等额度、打断或压缩中、设备够不着或 Claude 暂停、有请求等使用者时等待的起点往后挪。尝试次数和待停的任务只在内存里，和旧模块一样。任务详情（`taskDetails`，不管有没有 `policy.tasks`）：有哪些任务只看列表，命令和输出文件从 `task_started` 和 Bash 的结果里补，三种消息先后不定（`claude-code-behavior.md` D8）。`watchOutputs` 在 `tick` 里经 runner 的 `statPath` 看 `local_bash` 的输出文件，每个任务最多一分钟一次，只取大小和时间，变了才写会话行 |
| `src/outbox.ts`、`turn.ts`、`busy.ts` | 事件的写入、交付和认领；回合结束后查 git、到点放行；在工作、安静下来、结束时的快照 |
| `src/reconcile.ts` | hello 对账、welcome 之后放行、补发追上、Server 重启后的整理（撤掉所有 `release` 标记）、启动超时 |
| `src/files.ts` | 设备上的文件，不碰库、不看会话：`deliverFiles`（把一组附件放到 `<附件根>/<scope>/<id>/<名字>`）、`statFile`、`readFile`（分块读、算 sha256、前后两次 stat 对不上重读一次）。参数叫 `scope`，和协议 `attachment.stat`、`attachment.write` 的字段同名（协议 v26 起），Server 的 `domain/agent-sessions.ts`（`filesOf`）原样转过去 |
| `src/store.ts`、`credential.ts`、`testing.ts` | item 的读写和对外形状；MCP 凭据（纯 TS 的 HMAC-SHA256）；`./testing` 入口 |

Server 那边的对应：`src/agents/` 和 `src/domain/issue-sessions/` 读它（旧会话模块和 `session-view.ts` 在第 6 期 B9 删了）；`db/schema.ts`、`domain/question-answer.ts`、`domain/plan-review.ts` 从这里引入类型再转出。

## Host 与时钟

**host 的选项**：`autoResume()`（`VIBENCH_AUTO_RESUME`，默认开）、`idleTimeoutMs()`（`VIBENCH_IDLE_TIMEOUT_MINUTES`，包里默认 0 即不释放，Server 照配置给），这两个是函数、每次用时问（设备上是最新的 welcome 给的）；`offlineGraceMs`（默认 30 s）、`random`（额度到点的抖动）。

设备上才用的（第 5 期 spec「SessionsHost 的变化」）：`serverReachable()`（D18 的门，缺省为真）、`claudeApiReady(sessionId)`（只在 API 会话启动之前问，假就不启动，host 去要、要到了叫醒会话）、`mcpCredential(sessionId)`（有就用它，没有才用 `secret` 现算；`secret` 设备上不给）、`cliCredential(sessionId)`（`launch.cliEnv` 的会话启动时放进 `VIBENCH_SESSION_AUTH`，没有就启动失败 `cli_credential_missing`）；`serverUrl` 只有带 MCP 或 `cliEnv` 的会话要，设备上没连上时用 `as_meta` 里上一次 welcome 给的；`resolveClaudeApi` 多收会话 ID，`recordQuota` 只收事件的 `sessionId`、`seq`、`ts`，`credentialBalance` 多收会话 ID（设备把观测记在这条会话的 `as_reports` 里）。设备上这几样和 `serverUrl`、拒绝请求的两样、`replayGraceMs: 0` 都由设备侧同步给（`createDeviceSync(...).host`，展开进 host），`reconcile` 收的 hello 只要设备 ID 和进程列表（`SessionsHello`，`attachLocal` 替本地设备拼）。`onEvent('*')` 收所有没有自己处理函数的 owner 的事件；`consume` 在处理函数之外（晚些、在自己的事务里）调时，提交后接着交这条会话的下一条，不等 tick。

**`tick`** 每秒一次，在一个事务里依次做：到点放行、安静下来、启动超时、空闲释放、额度到点继续、报设备够不着；之后叫醒没结束的会话、推进有 `recovering` 的设备的队列、交付事件。

## 测试工具

恢复的测试照 spec 的验收标准一条一个文件（`after-end`、`claim`、`restart-recovery`、`idle`、`quota`、`offline`、`halt`、`stop-ended`、`waits`、`own-words`），审阅 cb-p4-rv 的返工各有一个（`handed`、`kill-wait`、`idle-continuing`、`halt-queue`、`stop-own`、`yield-offline`）。动作之后先 `await r.settle()` 再 `r.tick(ms)`：不 settle 的话时钟先走，提交后那一眼记下的时刻就晚了。

会话本身的测试用 `test/support/host.ts` 的 `rig()`：内存库、假时钟（`tick(ms)`）、`FakeRunner` 和一台连着的设备，使用者 `u` 在自己的事务里认领每个事件。`test/support/play.ts` 按 `test/fixtures/` 里录下的原生消息序列回放（命令的回执放在录下来的位置）；期望值对着样本手写，不用被测的函数算。

### 代理与设备

**代理的测试**（第 5 期步骤 8）用 `test/support/proxy.ts` 的 `ProxyWorld`：Server 的内存库上的代理，经一条内存链路（命令在微任务上答复，能断线、丢答复、扣住答复，帧能丢）连着步骤 6 的假设备；`restartServer`、`restartDevice` 可以换成更早的副本（`copyOf`）。

`proxy-parity` 是对照测试（同一份脚本直接对包和对代理跑，逐步比较使用者看到的）；`proxy-faults-links`、`proxy-faults-rollback` 是固定种子的故障测试，脚本和断言在 `test/support/proxy-faults.ts`（第一组只有链路、丢答复、丢确认和 Server 重启在任意时刻，设备重启和停止在两遍的同一个安静时刻，使用者拿到的每件事（一次运行、一个回合、一句输入、一次等待）只一次；第二组加两边的库回退）；默认的种子数让每个文件在 5 秒内，改了代理之后用 `VIBENCH_PROXY_SEEDS=60` 跑一次深的。

`proxy-rules`、`proxy-credentials` 是规则一条一个例子，`proxy-commands` 是第 6 期六条命令的规则（入口、停止的取消、等待、对账后的核对、`forget`、policy 的核对、spec 第 2、3、4 张表），`proxy-review` 是审阅 rl-p5-s8-rev 的复现一条一个；`proxy-diverged` 是 KI-152 的兜底（两边的库都回退到同编号的两段历史，部分帧的 ord 或输入 ID 撞上副本里别的 item 时，只把那条会话标丢失，不抛异常；不撞的悄悄分叉认不出，用例钉着种子 1045）；设备上的 `forget` 和 30 天删除在 `device-forget`。链路上的帧、命令和答复都过一遍 JSON 和协议的 zod 定义。改了代理或包的写库路径，以上测试都跑。
