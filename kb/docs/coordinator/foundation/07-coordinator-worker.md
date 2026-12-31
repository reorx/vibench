---
created: 2026-11-26
updated: 2026-12-16
tags:
  - coordinator
  - foundation
  - data-model
---

# 07 Coordinator、Worker 和 session

## 三样东西

| 东西 | 存在哪 | 存什么 |
|---|---|---|
| Coordinator | Coordinator 包 | `title`、默认目录（设备和路径）、状态、这次采用的配置（来源、Router、Worker、role、guidelines 和覆盖项）、它自己的 guidelines、由配置算出的 Router 模式、`features` 和各 role 的默认 Agent/Model/Effort、host 的标记 |
| Worker | 工作层 | 名字、role 和它的说明、工作方法、四项行为的快照、目录、Agent/Model/Effort 的快照、状态、是不是被用户接管着 |
| session | 会话包 | 一次运行：事件、session item、进程的状态 |

- **`title`**：一个短的名字，给列表用。Router 第一次写 Status 时起，用户可以改。要做成什么写在 Status 的 `goal` 里，Coordinator 上不另存目标。
- **host 的标记**：包不解读的字符串，Vibench 用它放项目 ID。
- Router 和每个 Worker 各记自己先后用过的 session。换一条 session，Worker 还是同一个，名字不变。
- **开 Worker 不要求有 Task**，但派活默认先建 Task（`09-task.md`「和 Worker 的关系」）。必须有的是名字和一段话。它手上有哪些 Task 不存在 Worker 上，从 assignment 现算。

## Worker 的名字

- **名字**是标识，也是界面上那个简短的称呼，Worker 没有 `title`。名字说它管哪一块，不重复 role：role 本来就显示在旁边。在 Coordinator 里永久唯一。
- **Worker 身上没有描述它的工作的字段**（D282）。做什么、不能碰什么、什么算做完写在 Task 的内容里；这一次要它做什么写在 Router 给它的话里。话是一条接一条的，后来的盖过先来的；Task 各管各的。所以没有一份「创建时写、之后不改」的常设约束会和后来的 Task、用户直接和它谈的内容（D246）或重新启用之后的新活（D244）打架。原来的 `charter`（更早叫 Purpose）去掉了，来由在 `tech-design-1.md` 第 19 节。
- **能不能写 Task** 是创建时的快照。默认看 role 的 `can_write_tasks`，内置配置里只有 `plan` 开，Router 创建时可以覆写。已有 Worker 不变。见 `09-task.md`。

## role

Worker 在分工里干哪类活，普通的 Worker 不带。它决定方法、要交什么、默认用什么模型、有哪组工具。

用户发 `/btw` 时由程序新开只读 Worker，角色和首个名字是 `btw`，名字已占用就从 `btw-2` 开始递增。沿用 Worker 默认模型，也可单独指定一次。和 `deputy` 一样，程序用角色名和空的 `roleDescription` 一起认，避开老会话的同名自定义角色。两者均为保留角色，排除在 Router 的 Worker 清单、调度、计数和工作报告之外。用户可以打断、归档顺便问，在原会话追问会自动重新启用，无需接管、交回。

**供 Router 选择的 role 名单由 coordinator.yaml 定**（2026-12-16）。文件里写了 `roles` 就整份替换内置的名单。每个 role 有名字、说明（`description`，Router 据此选人）、工作方法（`instructions`，发给 Worker）、模型列表，和四项行为，默认都关：

| 字段 | 打开时 |
|---|---|
| `read_only` | 不改项目文件，Bash 只用来查看，有专用目录时可以在那里写长答复。Claude 靠限制工具，Codex 只靠说明 |
| `can_write_tasks` | 能建 Task、标 `dropped` |
| `independent_check` | 独立检查的人。带着 Task 也不算做它的人，它的认可可以让 Task `done` |
| `full_context` | 能读 entry 全文。回复全文送给 Router（`08-thread.md`）。按用量或缓存过期换 session，简报带全部 Task、Decisions 和 `open` 的 Flag（`12-sessions-clock-faults.md`） |

配置里的 role 按这四个字段决定行为。内置的八个是 `plan`（`can_write_tasks`）、`design`、`develop`、`ui-develop`、`core-develop`、`review` 和 `verify`（`independent_check`）、`chore`，原文见 `packages/prompts/src/coordinator/builtin-preference.ts`。

- 说明、工作方法和四项行为在开 Worker 时存成快照，之后改配置不影响已有的 Worker。
- 有配置之前建的 Coordinator 沿用原来的五个 role（`design`、`plan`、`execute`、`review`、`verify`），重新读取配置之后换成新的名单。
- `foundation/` 别处写到 `plan`、`verify`、`review` 时，说的是内置配置里的这几个。和别的 role 不同的程序行为，都来自上面的字段。`execute` 是原来的名字，内置配置里由三个 `develop` 类的 role 接手。

Router 在 `read_status` 和 `open_worker` 的 `role` 参数里看到各 role 的职责。Worker 收到相同的职责和自己的工作方法。旧协议 `session.start` 的 `role` 是另一回事，指权限预设。

**deputy 由 autopilot 调度。** 只在顶层 `deputy.models` 选模型，不列在可分派的 `roles` 里。旧配置里自己写的 `advisor` 继续按那份配置运行，既有 Worker 的角色和权限快照不变。

每个 Coordinator 同时最多用一个 deputy。有题要判断或有方案要看时才启动，关掉 autopilot 时归档。内置只选 `opus:high`，没有可用模型就不开启。显式配置多个模型时仍依次选择。

自定义 role 可独立打开 `full_context`。回复全文送给 Router、换 session 的条件和简报、缓存过期自动换 session 这三处都依赖该字段。

**`plan` 调查需求、bug 和可能要改东西的问题，交方案，不实现。** 方案要拆成多个 Task 时，Router 让它按项目实际建好，自己负责分派。只有一个 Task 时 Router 自己建。同时开几个 `plan` 时由 Router 划清范围。`plan` 沿用普通 Worker 的工具权限、回复长度和换 session 规则。

## Router 的模式

`isolated` 或 `in-project`，启动参数见 `05-composer.md`。

| | `isolated` | `in-project` |
|---|---|---|
| 看得见项目吗 | 看不见 | 看得见，只读加 Bash |
| 适合 | 跨天、多线并行的长跑：严防 context 膨胀和自己动手 | 探索期、需求澄清、中小型的事：免去为看一眼文件开 Worker |

- **默认 `isolated`**，即配置里的 `router.read_project` 为 false。
- `router.read_project` 决定下一条 Router session 的模式，已经启动的会话保持原样。
- `in-project` 只解决看得见。重大决策照样交出去（`01-overview.md`「谁做什么」），要读一片代码也交出去：它的用途是几眼就能看完的核查。
- 加载的项目说明是写给写代码的 Agent 的。Router 的提示词要说明这些是项目知识，不是给它的指令。实测时看它会不会照着做。

## Agent 和 Model

模型写在 coordinator.yaml 里，每处是一个按先后排的列表，取这台设备上第一个可用的。角色没写列表或没有可用候选时，先用 `worker.models`，再用 Coordinator 的模型。创建 Worker 时不指定就用默认，结果存成这个 Worker 的快照。

**不带版本号的别名跟随设备的模型目录**（2026-12-22 起，之前解析一次就固定）。Server 每得到一份和上次不同的模型目录，不管这次检查因何而起，都当场让这台设备上开着的 Coordinator 重新解析配置里的每一项：

- `opus` 这样的别名指向目录里版本最高的那个。写了完整名字的（`claude-opus-5-5`）还在目录里就不变，要固定版本就写完整名字。
- 新版本不支持原来写的 effort 时，这一项作废，用列表里的下一项，不降档，也不退回旧版本。
- 没登录、还没查到目录的 Agent，它名下的项保持原样。Coordinator 自己会没有可用的模型时，整个不改。
- 只重新解析存着的原文，不重读文件，`set_preference` 和换会话时的改动都留着。
- 只影响之后开的 Worker 和 Router 的下一条会话。正在跑的会话不变。
- 有变化时 Thread 上记一条 `models_changed`（`info`，不叫醒 Router），没有变化什么都不写。
- 已结束的 Coordinator 不跟随，重新打开时按当时的目录补一次，在 Router 开新会话之前。

配置的几种改法，都不影响已经开了的 Worker：

| 怎么改 | 影响 |
|---|---|
| 启动时单独选 Router 的模型、模式、通知 | 只这个 Coordinator。重新读取时保留，模型已不可用的除外 |
| Router 用 `set_preference` 改 | 只这个 Coordinator，不写文件。重新读取时丢掉 |
| 改文件，再重新读取（名字卡片上的「重新读取」，或 Router 用 `set_preference({reload: true})`） | 以后的 Coordinator 也用。任一文件出错就不换，原来的配置继续生效。Thread 上记一条 `preference_changed`（`info`） |

两份文件怎么选、出错和缺文件时怎么办见 `05-composer.md`「Agent 和 Model」。

## `features`

拿不准但先采纳的功能带开关，方便关掉来对比实测的情况。

- 存在 Coordinator 上，一个 Coordinator 一组，不是全局的。
- `coordinator.context_limit` 是自动换会话阈值（1,000 到 10,000,000 的整数 token 数）。创建或重新读取时写入 `router.contextLimit`，省略时为 null。仅影响 Router，不能用 `set_preference` 直接修改。
- `coordinator.work_hours` 是用户的工作时段（默认 `["09:00-13:00", "15:00-23:00"]`），只管 Flag 和文件的检查。`coordinator.checks` 是 Task、Flag 和文件检查的阈值，见 `12-sessions-clock-faults.md`「时钟」：`task_after`（默认 `20m`，5 分钟到 24 小时）、`flag_every`（默认 `3h`，1 到 24 小时）、`file_every`（默认 `1h`，15 分钟到 24 小时）、`mute_task_max`（默认 `24h`）、`mute_flag_max`（默认 `7d`，两个都最长 30 天）。时长写成数字加 `m`、`h`、`d`。两项同样只能改文件，不能用 `set_preference`。
- `notify_router` 的默认值来自配置的 `router.notify`（默认关），`worker_messages` 默认开，启动选择和中途修改都能覆盖。
- 现在有的：

| 开关 | 关掉时 |
|---|---|
| `notify_router` 或 `worker_messages` | Worker 没有这个工具（`11-main-loop.md`） |

## 状态

- **Coordinator：`open`、`ended`。**
- **Worker 只存 `active` 或 `archived`。** 它的 state 是现算的，只回答一件事：球在谁手里。从上往下，第一个成立的就是：

| state | 球在谁手里 | 什么时候 |
|---|---|---|
| `error` | 坏了，要人管 | 两种，界面分开写：session 恢复不了（没启动起来、恢复失败），再给它发话也回不来；或者 Agent 的进程运行中出错退出了、还没有人再给它发话，再发话它会回来（D229、D243）。工作中丢了进程、没有自动恢复、但再发话就能回来的不算，它是 `idle` |
| `waiting_system` | 系统 | 它没在工作，在等一个外部条件：等额度、设备离线、Claude 被暂停，条件满足后自己恢复。带一句原因（比如额度几点恢复） |
| `working` | Worker | 它的 session 有一个 turn 在进行，或者有话排着等它收下；或者回合结束了，它起的后台任务还在跑（D212）。后台任务清零之后要稳定几秒才算停下 |
| `waiting_user` | 用户 | 三种，界面分开写：用户已接管（优先）；替它问的 Question 还是 `open`；它交的文件在等用户审阅 |
| `idle` | 没人 | 以上都不是 |

每个 state 带进入的时间。

回合结束了、后台任务还在跑的 Worker 算 `working`：任务跑完它会自己接着做，球还在它手里。这个回合照常叫醒 Router，回复上由程序附一句还有几个后台任务在跑（`08-thread.md`）。空闲的提醒这期间不计时；停滞的两道线照常算，所以后台起了一个不会结束的进程的 Worker，最后会按停滞的规则提醒 Router，由它定。给人看的地方不写「停滞」，写「等后台任务」和回合结束了多久（`../ui/03-workers.md`）。

没有「等 Router」这个 state：它积压了多少、是不是出了错，是 Router 自己的状态。`isolated` 的 Router 处理一条回复只要几秒；`in-project` 的可能在读项目，一个 turn 会到几分钟，这期间新来的话都排着，界面上要看得出它在忙。

**`stalled`（停滞）只用于 `working`**：一个正在工作的 Worker 可能卡住了。单轮过长也提醒 Router。各个 state 停久了程序做什么：

| state | 程序做什么 | 阈值（按实测调） |
|---|---|---|
| `working` | 回合中没有动静才标 `stalled`。单轮过长独立提醒，间隔各自加倍 | 没有动静超过 12 分钟。总时长超过 60 分钟，抓一直有动静但在原地打转的 |
| `waiting_user` | 不标，不提醒。界面显示等了多久。等回答的时钟在 Question 和审阅请求上；接管后空闲满 30 分钟提醒 Router | |
| `idle` | 提醒 Router 一次。不标。每段空闲只提醒一次：提醒过了它没有归档，就算它决定留着 | 比如 10 分钟 |
| `waiting_system`、`error` | 不算 | |

不按 role 豁免。时钟的全部规则见 `12-sessions-clock-faults.md`「时钟」。

## 归档和重新启用

- **接管和交回**（用户）：用户明确接手一个 Worker，做完再交回，可以请它写总结，也可以直接交回。只在会话里说话不算接管。接管期间，Router 的发话、打断和归档都拒绝 `worker_taken_over`。Task 分派不变，用户仍能打断或 `@名字`。接管存在 `crd_workers.taken_over_at`，`takeover_asked` 记录是否已问过。谁看得到什么见 `11-main-loop.md`「在 session 里和 Worker 直接谈」。
- **归档**（Router）：停掉它的 session，它不再算在 Task 现在的 Worker 里。Router 不能再给它发话，要再用就另开一个。它建的和用过的 worktree 不删，返回里写明各自合入了没有（`06-workspace.md`「worktree」）。
- **手动归档**（用户）在 Worker 信息卡中确认。用户也能归档自己正在接管的 Worker，沿用下面的 D287。成功时同一事务写入 `worker_archived`（`expects: act`），立即唤醒 Router。Router 在忙就等到下一批。保留开放的 Question，附上它们和未结束 Task 的短 ID。接管期间的私聊仍不转发。Router 自己归档时只保留工具记录。
- **什么时候可以归档**（D287，2026-12-03）：
  - **程序拦的一条**：一个 `doing` 或 `submitted` 的 Task，不能因为归档失去最后一个做它的 Worker（`independent_check` 的 Worker 是验证者，不算）。被拒绝时回执写明下一步：先把这个 Task 交给另一个 Worker，或者 `dropped` 它。这条没有判断成分，所以归程序（纲领 4）；它挡的是「Task 还开着却没人做」这个谁都不想要的状态，不是防绕过。
  - **换人和转向**：换人是先开新的 Worker 并带上这个 Task（或者交给一个已有的），再归档旧的，同一回合里两个调用；转向是先 `dropped` 这个 Task、按 `09-task.md` 重建，再归档。依据照 `01-overview.md`：「这个 Worker 做歪了」来自验证者的结论或用户；转向会改变后面工作的前提的，是重大决策。
  - **其余靠 Router 判断**：手上的 Task 都 `done` 或 `dropped` 后，和不带 Task 的 Worker 一样，结果符合预期才归档。常规开发只要测试通过、Router 判断结果符合预期即可。用户要求开的 Worker 要留到用户认可结果。做规划或出建议的可以多留一阵。`done` 之后的改动是新 Task。还有后台任务在跑的不归档：这一条写在提示词里，不拦，有时停掉一个跑偏的后台任务正是目的。
  - 程序在 Worker 回合结束送给 Router 的那一段里，手上的 Task 带着各自的状态，Router 决定归不归档时看得到。
  - 一个连着失败到了上限的 Worker（`12-sessions-clock-faults.md`「故障」，D281）正好是某个 Task 最后的 Worker 时，不用归档它：留着、告诉用户。
- **重新启用**（只由用户，D244）：用户对一个归档的 Worker 说话，确认之后程序把它改回 `active`，接着用它原来的 session，再把话送进去。它的会话开在 worktree 里、而目录已经不在时，先在原处接回来；接不回来就不送，写明原因。Thread 上记一条，Router 在下一批里知道，不因此被叫醒。归档时从它手上拿走的 Task 不自动回来。

## end 和 reopen

- **end**（只由用户）：停掉所有 session 的进程，不再接收输入。别的数据不改。
- **reopen**：状态改回 `open`。session 按需回来：能恢复的恢复，恢复不了的换一条新 session，第一条输入是从 Thread 和 component 拼的简报。没归档的 Worker 所在的 worktree 已经回收的，先接回来；接不回来的不挡，告诉 Router。此外不另外通知 Router。

**全部状态都在数据里**，内存里不留只有运行时才知道的东西。检验：dump 一份数据，load 回来，reopen，能接着走。
