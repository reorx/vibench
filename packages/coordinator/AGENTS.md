# Coordinator（协调者包）

Server 经 `@vibench/coordinator` 创建 Coordinator、转发用户消息、读取 Thread。总 plan `kb/plans/coordinator/index.md` 第 5 期（`kb/plans/coordinator/coordinator-loop.md`）涵盖主循环、Thread、batch、Router 与会话包接缝、重试、Status、Decision、五个工具和 host 读取。第 6 期加工作层（Worker、Task、Flag）、MCP 转接及读取，第 7 期接入 Server。

## 规则

- **加一块复用的读取**：用 `src/kept.ts` 的 `kept`，声明这块和它调用的所有读取用到的表、条目种类和可变列。按编号读正文要声明 `e:content`。新表在同文件补监听规则。只记由这些行决定的值，时钟、设备连接和用户身份另算。事务和没给 `host.writes` 的调用从头读。测试默认开 `checkKept`，会重读比对、核对 SQL 和冻结结果。用 `test/kept.property.test.ts` 覆盖改变它的命令。
- **跨 Coordinator 的操作必须逐次在网页确认**。工具的 `scope` 必填，只影响本处用 `local`。全局工具（包括以后增加的消息广播）只给 Router，必须用 `global`、`sideEffect: true` 和只读 `preview`，由 `callToolAsync` 核验指令、等待本人确认并复核。不得在处理函数自行放行或保存许可。

`/overview` 的工具在 `src/tools/overview-tools.ts`，解析、查漏和补写在 `src/components/overview-text.ts`，快照、引用和回读在 `src/components/overview-card.ts`。Router 简报的 `commandTraces` 同时处理 Recap 和 Overview。不要把卡片的 `overviewCard` 与页面概况读取混用。

- **四块只往下依赖**（`kb/docs/coordinator/foundation/02-modules.md`）：控制层（`src/control/`、`src/tools/`、10b 的时钟 `src/clocks/`）→ 工作层（第 6 期）→ Composer（`src/composer/`）→ Components（`src/components/`）。Composer 和 Components 不引用控制层。
- **不引用 `apps/` 的任何文件**：包外只引用 `@vibench/protocol`、`@vibench/prompts`、`@vibench/sessions`、`zod` 和不带驱动的 `drizzle-orm`，只用静态导入。仅 `preference/` 还允许 `js-yaml`。数据库连接由 host 给，和会话包是同一个（一次工具调用和它排的输入一起提交）。`test/boundaries.test.ts` 守着。
- **取消的话等于没说过**（`kb/docs/coordinator/foundation/08-thread.md`「取消还没送出的话」）：记成 `held: 'dropped'`、`heldDetail.kind: 'cancelled'`。新增任何按内容或按有无读 `user.message` 的地方，用 `src/entries.ts` 的 `cancelled`、`notCancelled` 排除它。`test/cancel.property.test.ts` 守着两条：每句话要么恰好送出一次、要么被取消，取消的文字不出现在任何输入和读取里。
- **Router 的运行是一条缝**（K18）：控制层只经 `src/control/router.ts` 的 `RouterRun`（`deliver`、`replace`、`stop`、`retire`、`overdue`、`replyOnItsWay`、`usable`、`isCurrent`、`describe`、`currentTurn`、`rewrite`；`describe` 给第几条、模式、`usedTokens`（估的是空）、`idle`、`inTurn`，`replace` 的新会话按尝试上的 `mode` 开）用 Router，回报经 `RouterReports` 回来。会话包只在 `router-harness.ts` 里出现（`src/control/`、`src/tools/` 别处不许引用它，边界测试守着）；测试里的另一个实现是 `test/support/scripted-router.ts`。同一个故事在两边要得出一样的 Thread、Status、Decision（`test/both.test.ts`）。
- **工具是一张表**（K17）：Agent 要写长文字的参数放在最外层，不放进对象或数组，避免 Claude 逐字转义中文。`src/tools/table.ts` 的 `ToolDef`（名字、zod 参数、说明、有没有副作用、给谁、处理函数）。少用的工具在定义上标 `onDemand: true`，有 `ToolSearch` 的 Claude 才按需取说明，权限与调用路径不变；改之前读 `kb/docs/session-context/index.md`。`callTool` 在一个事务里先认调用者、记 `router.call` 拿到 `seq`，再查参数，处理函数在 savepoint 里跑：抛 `ToolRejection` 或出错都只回滚它自己写的，调用本身记成被拒绝。读取类的调用只记返回了哪些 ID，不记全文。当前 Worker 的 Task 写调用记 `worker.call`，开关关闭时记 `rejected`，成功时 `links` 包含 Worker 名和实际改动的 Task。Worker 的读取和 `add_task_note` 都不记。后者在调用时检查活跃身份、分派与 Task 状态，只追加进度，提交后通知读者。工作层用 `WorkRuleError` 给出原因与事实，工具边界用 prompts 渲染。Router 省写的参数（`quote`、`new_task`）由处理函数补全，经 `ToolOutput.args` 存成补全后的样子：引用展开进正文，新建的 Task 编号写进 `task`。简报、换会话和界面因此只认一种写法。被拒绝的调用存原样的参数。加工具在表里加一项，不另开入口；Worker 不常用的功能优先走 `vibench` CLI 加技能，不加进本表（见根 `AGENTS.md`）。加减工具、改了说明或参数，重跑 `kb/docs/session-context/index.md`「重新量」的命令，把新的 token 数一起提交。要等设备的工具（如 `submit_artifact`）另有 `prepare`：在事务外等，`callToolAsync`（`mcp()` 用它，一批 JSON-RPC 一条一条执行）再在事务里重查调用者、记录；`callTool` 遇到它直接报错。`turn` 在等之前取。
- **设备上的文件只经 `ctx.files`**（`DeviceFiles`：`deliverFiles`、`statFile`、`readFile`，由 `index.ts` 用会话包包一层，测试经 `CoordinatorsOptions.deviceFiles` 换成 `test/support/files.ts` 的假的）：附件、`submit_artifact`、回复里提到的文件都走它；路径的解析是纯函数（`src/files/paths.ts`），不引用 `node:path`。字节归 host（`host.files`）。
- **事务里只写数据、登记「看一眼」**（K11）：事务的回调不 `await`。记 entry 的写经 `appendEntry`，它登记 `ctx.kick`（提交之后的微任务里 `pump`）；没有要决定的事的写（新建、Router 换状态）只登记 `ctx.changed`（给 `onChange`）。要做什么由那一眼按库里的状态决定，回滚了的写看不到。
- **读多个 Worker 的地方一次读完再逐个算**：`src/reads.ts` 的 `workerSources` 每种数据只查一次，`workers/sessions.ts`、`workers/stall.ts` 的规则（`sessionWorkerState`、`inputFailStreak`、`nextSwitch`、`replyInFlight`、`stallReading`）收读好的会话登记和状态，自己不查库。新加的字段照这样写，不在逐个 Worker 的循环里查。`nextSwitch` 收库里的原始行：读出来的 Worker 的 `failStreak` 已经加上还没记账的失败，再传进去会算两遍。查询数由 `apps/server/test/coordinator-queries.test.ts` 守着。
- **会话包的事件先认领再处理**（`src/events.ts`）：每个事件一个事务，`consume` 返回 false 就是处理过了，什么都不做；处理里出错整个回滚，事件会再交一次。
- **写 `crd_` 表只经 `src/store.ts`**：每张表一组函数，别处不直接 `insert`、`update`、`delete`（第 11 期在这一层对应界面）。表只在 `src/schema.ts` 定义（K23），测试从它建表（`test/support/db.ts`），`test/schema.test.ts` 检查以 Coordinator ID 开头的主键（共享 worktree 表例外，见下）。
- **发给 Agent 的文字都在 `@vibench/prompts` 的第五组**（`src/coordinator/`）：本包只取值、截断、给时间和 batch 标签的首选后缀，不写一句英文给 Agent。batch 和 `read` 保留用户原话。Router 换会话的简报用 `BRIEF_FOLD` 折叠历史用户消息和 Router 回复，`threadEntry` 给多行正文加缩进，超出预算再按顺序压缩。Worker 简报仍用标签。有完整上下文的 Worker 的回复保留全文，各角色的回合错误和 Worker 状态里的诊断文字按读取者的上限截断。重试沿用已存的 batch 原文。Router 回读已入批的 Worker 回合时，正文能唯一定位就原样读回，否则返回 Thread 里的原始回复。建 batch 时同一事务在 `crd_batches.through_entry` 记下此刻 Thread 的最大 seq。assignment 只追加，仍需现拼正文的回读（如有完整上下文的 Worker）以这个 seq 为上界，以当时这个 Worker 最近一次重新启用的 seq 为下界（不含）。逐字快照在 `test/messages/`，改了措辞在本包 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/messages.test.ts`（`-u` 在 `bun test` 下对这些快照无效），看过 diff 再提交；别的文件里的快照同样这样录，新快照也要这样录才会生成。
- **接管期间用户在 Worker 会话里说的话对 Router 不存在**（`coordinator-interactions.md`「对 Router 隐藏」）：给 Router 或 Worker 的工具读 `crd_entries` 的地方（工具、Status、`links` 里的编号、认可的 entry、Artifact 的回合）一律经 `src/entries.ts` 的 `hiddenFromRouter` / `visibleToRouter`，按编号读隐藏的和读不存在的答得一样。读 entry 的工具用在它们之上的三个：`visibleTo(reader)`（有完整上下文的 Worker 另外看不到提醒）、`listedTo`（`list` 列哪些）、`readableBy`（按编号读得到哪些，含 `worker.call`，Q52）。同一套也管同项目的别的 Coordinator。新加一处读取先对那张表，再往 `test/direct-leak.test.ts` 加场景（取数和断言在 `test/support/leak.ts`）。每个测试结束时 `test/support/hidden.ts` 查一遍：隐藏的只能是接管期间的私密话、记录时已接管且仅由会话发话引起的正常或中断回合、同一会话的私密续跑、私密输入的失败记录、用户取消的话，手上有未完成 Task 的 Worker 只在 Thread 上显示的空闲记录，以及没有提醒在生效时开关额度提醒的记录。
- **worktree 按设备、仓库目录和名字记**（`src/worktrees/`，表 `crd_worktrees`、`crd_worktree_uses`）：主键不以 Coordinator 的 ID 开头，同项目的 Coordinator 共用。设备只经 `host.worktrees`（`validate`、`create`、`status`、`remove`），没给它时工具不出现。项目目录不是 git 仓库时必须给 `repo`。建、删、接回来在工具的 `prepare` 或命令的事务之前做，事务里只写记录。`records.ts` 把同设备上目录在里面的 Worker 也算进 `opened`（含子目录、跨项目、旧会话），`usage.ts` 是「没人用」的纯函数，`recycle.ts` 是 CLI 扫描与定期回收（`tick` 的末尾，同时只跑一轮），`restore.ts` 是重新启用和重新打开前接回来，`lines.ts` 把一条记录读成给 Agent 或页面的样子。`moved.ts` 是 Project 换了文件夹以后改这里记的目录（Coordinator、Worker、worktree），会话的不改，对不上的在下一条输入时换新（`reason: 'moved'`）。规则见 `kb/docs/coordinator/foundation/06-workspace.md`「worktree」。
- **只用可以直接擦除的 TypeScript 语法**（不用构造函数参数属性、enum）：Server 在 Bun 上运行，`tsconfig.json` 仍启用 `erasableSyntaxOnly`。

`submit_artifact` 的 `prepare` 经 `src/files/artifact-bundle.ts` 按引用顺序读主文件目录内的文件，再扫一层。主文件和成员共用 `artifactReadMs`、`artifactBundleMaxBytes` 和 `artifactBundleMaxFiles`。同回合复用时比较主文件和整组哈希、标题和 `kind`。`handler` 在同一事务写主文件、成员字节和两张表。清理后保留 `crd_artifact_files` 清单，按相对路径读取只用 `artifactFileId` 查指定版本。

Artifact 编号在 `src/components/artifacts.ts` 统一解析。回合、材料、证据和 links 里存的 A5 固定是第 1 版。文字里的 A5 指当时的最新版。给 Agent 展示时，有新版的第一版写 A5-1。旧库缺版本列的读模型按第 1 版处理。

## 入口（`src/index.ts`）

Server 从 `src/index.ts` 调 `createCoordinators(host, { router?, tools?, clocks? })`，`clocks` 供测试替换时钟。改接口、模型配置或调用方前读[入口](../../kb/docs/coordinator-internals.md#入口)，包括消息、事件、状态和 host 约定。

## 结构

改实现前读[结构](../../kb/docs/coordinator-internals.md#结构)里对应的文件和行为约束。控制与时钟看 `src/control/`、`src/clocks/`，工具与组件看 `src/tools/`、`src/components/`，附件与交付看 `src/files/`，消息与 Worker 看 `src/composer/`、`src/workers/`。

## 开发

在本目录：`pnpm test [test/<文件>]`、`pnpm typecheck`。测试只跑 `bun test`（`bunfig.toml`，按文件隔离），从 `@vibench/test-kit` 引入。测试不起 Server，不起真实的 claude。

回顾 dev 或 live 上真实跑过的 Coordinator（模型、花费、Question、流转）：在 `apps/server` 里 `pnpm coordinator:inspect <ID 或页面地址>` 看概况，再加 `thread --short` 看全貌、`thread --seq a-b` 读原文，可用 `--who <名字>` 筛选。见 `kb/docs/server-cli.md`，做法和历次记录在 `kb/reviews/coordinator/README.md`。

两套测试环境在 `test/support/world.ts`：

- **接缝**（`seam()`）：真的会话包、`@vibench/sessions/testing` 的假 runner 和设备，文件库，能 `restart()`（关掉两个包、重新打开同一个库、`recover()`）；扮 Router 的帮手是 `started`、`inputs`、`call`、`turn`，另有 `inject`（造一个会话包事件）、`hold` / `release`（积压事件）、`breakWrites`（让写库出错）。
- **脚本**（`scripted()`）：不给会话包，Router 由 `ScriptedRouter` 按脚本回答（`play({ calls, end })`、`waiting`、`resumed`、`unusable`），内存库，`reopen()` 换一个新的包实例。

动作之后先 `await w.settle()` 再 `w.tick(ms)`，不然时钟先走。时间只用假时钟。

按主题选测试前读[用例索引](../../kb/docs/coordinator-internals.md#用例索引)，含时钟、接管、打断和恢复。property test 固定种子，用 `VIBENCH_PROPERTY_RUNS=5000` 换种子探索，写法见 `packages/connection/AGENTS.md`。
