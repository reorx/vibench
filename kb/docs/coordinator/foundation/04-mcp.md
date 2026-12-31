---
created: 2026-11-26
updated: 2026-12-26
tags:
  - coordinator
  - foundation
  - mcp
---

# 04 MCP 端口

Agent 找 Coordinator 的唯一入口。一个 MCP 服务，管所有的 Coordinator，挂在 Server 的 HTTP 上。

## 地址

只有两种，对应两层：

```
<Server>/mcp/<Coordinator ID>/router
<Server>/mcp/<Coordinator ID>/worker?role=<role>&name=<name>
```

- 地址在启动会话时交给 Agent。它的每次调用因此都落在这一个 Coordinator 里。
- **Router 和每个 Worker 都连。**
- **请求头里带一个凭据**（`tech-design-1.md` D211）：由这条 session 的 ID 推出，启动会话时和地址一起交给 Agent，Server 不用存。
- **是谁在调，按凭据里的 session ID 查登记**（D220）：它是这个 Coordinator 的 Router 现在的那条 session，还是哪个 `active` 的 Worker 现在的那条。给它哪些工具按登记的 role 和开关派发。
- 地址说的是「哪个 Coordinator、Router 还是哪个 Worker」，用来把请求送到地方，也和查到的身份核对：对不上（Router 的地址配了一个 Worker 的 session、名字不同、不是这个 Coordinator 的 session）就拒绝，写明原因。地址里的 `role` 只是给人看的，和登记的不一致时以登记为准，不拒绝。
- 换掉的旧 session、归档了的 Worker 的 session 再来调用，同样被拒绝，Thread 上不留记录。工具执行的事务内再核对一次当前登记。

## 工具列表

服务按凭据对应的 session 的登记返回工具清单。启动 session 时只传 MCP 的地址和凭据。下面是 Coordinator 包的工具，另有 [host 提供的 Issue 工具](#host-提供的-issue-工具)。每个工具占多少 token、常驻还是按需，见 [会话带着什么](../../session-context/index.md)。

| 给谁 | 工具 |
|---|---|
| Router | 开 Worker、给 Worker 发话、打断、归档；`ask_user`（一次放行或新写 1 到 6 题，成一组，D301）和按题取消；`request_review`（请用户审阅 1 到 10 个文件）和 `withdraw_review`；写 Status、Decisions、Flags；建 Task、标 `dropped`、改 Task 的 `status`、加 note；留提醒（`set_reminder`、`cancel_reminder`，D295）；静音一个 Task 或 Flag 的检查（`mute_check`）；建和删 worktree（`create_worktree`、`remove_worktree`，`open_worker` 的 `new_worktree`、`worktree`，见 `06-workspace.md`「worktree」）；看和改这次的配置（`initial_instructions`、`set_preference`），确认后广播全局副本（`broadcast_models`）；读各个 component、Worker 和更早的 entry；按字找 entry（`search`） |
| deputy | 只用 `answer_questions`、`review_file` 交判断，用 `read_status`、`list`、`read`、`search` 查本 Coordinator 的记录 |
| 普通 Worker | 读 Status、Tasks、Decisions、Flags、Questions、Artifacts；`propose_questions`（一次 1 到 6 题，接管中拒绝）；`submit_artifact`（`for_user` 写要用户看什么，可省）；`add_task_note`（只能加在交给过它、还没结束的 Task 上，调用时程序检查，D293）；`create_worktree`、`use_worktree`（没有删除的，删是 Router 的事） |
| 开了 Task 开关的 Worker | 另加：建 Task、标 `dropped`。默认看 role 的 `can_write_tasks`，内置配置里只有 `plan` 开，Router 创建 Worker 时可以覆写 |
| `full_context` 为真的 Worker | 另加读 entry：`search`、`list` 的 `entries`、读一条的全文。提醒是 Router 自己的，它读不到。供自定义 role 使用 |
| 普通 Worker，`notify_router` 开着时 | `notify_router({message})` 在回合中叫醒 Router，和 Task 开关无关 |

- **发话和打断是两个工具。** 要打断之后改派，就调两次；程序保证话在打断之后送到。
- 给一个正在工作的 Worker 发话，话在回合中送达，它不停（`03-sessions.md`）。
- **用户接管着的 Worker**，Router 发话、打断、归档都被拒绝（`worker_taken_over`）。私密的话和回合，Router 和 Worker 的读取工具都读不到。见 `11-main-loop.md`「在 session 里和 Worker 直接谈」。
- **读取分两级**：列一个 component 时每条一行，要看哪条再按短 ID 读全文。
- **找之前说过的事一步一步来**（Q32 至 Q34）：`search` 给几个词，每条命中一行，带前后的字；用 `from`、`since`、`until` 收窄；`context` 或 `list` 的 `around` 看一条的前后；`read` 读全文。只搜 Thread，不搜 Worker 会话里的过程。
- **三个读取能读同项目的另一个 Coordinator**，包括已经 End 的（Q33）：`search`、`list` 的 `entries`、`read` 带 `coordinator`。`search` 的 `project` 先看哪几个里有。只能读，隐藏规则和读自己的一样；别的项目的和不存在的答得一样。调用记在自己的 Thread 上，`links` 不放别人的编号。
- **worktree 的几个工具只在项目目录是 git 仓库时出现。** `list` 的 `worktrees` 列这台设备这个仓库目录下的全部，别的 Coordinator 建的写明它的标题。`read` 一个 Task 或 Worker 时带上相关的。Router 的 `read_status` 只列没人用、等它处理的。
- **工具列表在 session 启动时取。** `open_worker` 接受字符串 role，按最新配置拒绝 `unknown_role`。角色没有可用候选时，按 Worker 默认和 Coordinator 的顺序选择模型。关闭 `notify_router` 后老会话仍看得到工具，调用会被拒绝。
- 全局工具只接受独立的、有返回编号的 Router 调用。预检和本人在网页上的确认共用 45 秒，复核最迟到第 55 秒。原请求中断、拒绝、超时、范围或配置变化均不执行。成功的同一指令重放只读回执。模型广播仅对本批有效的 `/broadcast_model` 指令开放，整次在同一事务写入各处配置与会话切换请求。
- 只有 Router 能调 `initial_instructions` 查看路径、诊断、示例、内置 YAML 和设备模型。`set_preference` 接受单独的 `reload: true` 或配置补丁。补丁按名字更新 role，新名字要写 description。整次校验通过才提交。两者都不写文件。

## host 提供的 Issue 工具

Server 给 Router 和所有 Worker同一组工具。编号 `#N` 只在当前 Project 里找，范围包括开工时没带的 Issue。建、评论、关掉或重新打开都无需用户确认。

| 工具 | 用途 |
|---|---|
| `list_issues` | 按 Issue 自身状态列出。`status` 是可选数组，只收 `open`、`done`、`dropped`，省略看全部。执行关注单列 |
| `read_issue` | 按编号读描述、依赖、评论、简要历史和材料目录。接手时能看前一次工作留下的记录，不带入其他 Coordinator 的 Thread |
| `read_issue_file` | 按材料目录里的路径读文件。内容过大或需要查看器时返回设备路径，Router 可以交给 Worker 读 |
| `comment_issue` | 留下工作结果和停在哪，保留 Issue 状态 |
| `create_issue` | 用非空标题和描述建 `open` 的 Issue，返回新编号。每条 session 最多建 10 个。只有 Worker 能附文件。创建不启动执行，也不追加开工关联 |
| `set_issue_state` | 传项目内编号 `issue` 和目标 `state`。做完用 `done`，不做用 `dropped`，重新打开用 `open`。相同值不重复记动态 |

关掉 Issue 会撤掉尚未开始准入的排队。正在准入时这次关闭会被拒绝，需要重读。已经开始的执行照常继续。重新打开 Issue 不启动执行。评论的时机由 Agent 判断，关掉前没有必须先评论的检查。见 [Issue 和执行的关系](../../web/workbench.md#issue-和执行的关系)。

## 调用的规则

- **不记连接。** 每次调用只靠地址和凭据认人，只用请求和响应，服务不主动往下推。Server 重启后，下一次调用照常成功；Server 停着时的调用返回一段连接错误，Agent 看得到（两种 harness 都实测过，见「实测」）。
- **在事务外准备文件。** 交 Artifact、读 Issue 材料、生成大段内容的快照、带文件建 Issue 或建、删 worktree 时，可能要等设备。准备好后在写事务里复核调用者。工具拒绝请求时，已做的 Issue 改动会回滚。应记入 Thread 的调用仍会标明被拒绝。
- **调用在入口处记进 Thread**，各个工具不用自己记：
  - Router 的每次调用记成 `router.call`：工具、参数、返回。
  - Worker 的写操作（建 Task、标 `dropped`、交 Artifact、建 Issue、评论、改 Issue 状态、建和登记使用 worktree）记成 `worker.call`。它不送给 Router，简报、Status 和 `list entries` 也不列。Router 和有完整上下文的 Worker 要找时能用 `search` 搜到、按编号读到（2026-12-22 用户同意，Q52；之前只给用户看）：它写下的 Task、Artifact、Issue 评论，Router 本来就读得到。接管期间的也一样。被拒绝的那次没有写下东西，对它们不存在。`add_task_note` 不记，见 [Task 的 notes](09-task.md)。
  - `notify_router` 成功记 `worker.message`（`act`）。Worker 的 `message_worker` 只接受 `name` 和 `message`，成功记 `worker.message`（`info`），拒绝不留消息。两者不另记 `worker.call`。
  - Worker 的读取不记。

## 实测

2026-11-30 用 claude 2.1.332 和 codex-cli 0.172.0 测过，记录在 `../tech-design-1.md` 第 1 节：

- 两种 harness 都连得上不记连接的 HTTP MCP 服务，Codex 的 Worker 也可以；地址里的 `role`、`name` 每次请求都带着。
- 服务重启后不用重连，下一次调用直接成功。
- Claude 的普通 Worker 里 MCP 的工具默认藏在工具搜索后面，Coordinator 的工具要配成一直加载。
- Dispatcher 现在给 claude 的代理环境下，claude 连不上本机的服务。定了（D210）：起带 MCP 的 claude 时，只把 MCP 地址的主机放进 `NO_PROXY`。
- 两种 harness 都能在每个请求上带凭据头，并且都能从环境变量里取它的值（claude 展开配置里的 `${变量}`，Codex 有专门的配置项），所以凭据不出现在进程的参数里。
- Dispatcher 只接受回环和它自己连 Server 用的主机的 MCP 地址：这个字段会在代理上开口子，开给谁不能由 Server 说了算。

没测的：子设备上的会话连 Server。

## 不做的

不为防 Agent 越权另加机制：Agent 之间的约束是轻量的（`01-overview.md`「设计的纲领」）。上面按 session ID 认人不是为了防它：换掉的旧 session 的调用不能算数，本来就要查这条 session 是不是现在的那一条；身份既然从这里知道了，地址再当身份就可能和它矛盾，所以地址降成核对。凭据挡的是网络上别的东西：`/mcp` 在子设备入口上也开着，而 Router 的工具能开 Worker、给它发话。

Agent 没收到返回又调了一次，按两次调用处理。建 Issue 有单独的回执，同一项目、session、回合内，标题、描述、附件名和内容都相同时返回原编号，避免重复创建。

工具定义和测试见 [Server 的 Issue 工具](../../../../apps/server/src/domain/coordinator-issues.ts)、[Issue 工具测试](../../../../apps/server/test/coordinator-issues.test.ts) 和 [回合中通知测试](../../../../packages/coordinator/test/notify-router.test.ts)。
