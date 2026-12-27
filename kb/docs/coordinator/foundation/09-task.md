---
created: 2026-11-26
updated: 2026-12-22
tags:
  - coordinator
  - foundation
  - data-model
---

# 09 Task

Task 是计划的结构：一开始定的方向。它不追着实际的工作走。

## 字段

| 字段 | 说明 | 谁写 | 建了之后 |
|---|---|---|---|
| ID、标题 | `T3`。标题可以简略 | 建它的人 | 不改 |
| 内容 | 已定的工作写清做什么、不能碰什么、什么算做完。未定的工作写用户原话、带出处的事实、已定限制和安排其他工作需要知道的事 | 建它的人 | 不改 |
| `parent`、`depends_on` | 上级 Task；依赖哪些 Task | 建它的人 | 不改 |
| `status` | 见下 | Router；两处例外见下 | 照常更新 |
| notes | 一条条的进度：谁写的、什么时候、一句话。最新的一条就是这个 Task 的现状。见下面「notes」 | Router；手上有这个 Task 的 Worker | 只往后加，不改不删 |
| `workers` | 交给了哪些 Worker。现算的，来自 assignment | 程序 | |

**内容和进展分开。** 内容谁建谁写；`status` 由 Router 改；notes 由 Router 和做它的 Worker 往后加。不指定由哪个 Worker 做：交给谁、要不要新开一个，是 Router 的事。

## 谁能建

- **Router**，两种模式下都可以。
- **开了 Task 开关的 Worker**。默认看 role 的 `can_write_tasks`，内置配置里只有 `plan` 开，Router 创建 Worker 时可用 `can_write_tasks` 打开或关闭，保存后不再变。见 `04-mcp.md`。

开了开关的 Worker 多两个 Task 工具：建、标 `dropped`。它不改 `status`。往自己手上的 Task 加 note 不需要开关，每个 Worker 都能，见下面「notes」。

范围还不清楚时，先让 `plan` 调查。给它建调查 Task 时，照录用户原话，注明事实的出处和已定限制，只补充安排其他工作需要知道的事。调查步骤、重点、原因和解法留给它判断。等需要用户确认的事定了，方案拆成多个 Task 时由 `plan` 建，只有一个时由 Router 建。已定的工作按三件事写：做什么、不能碰什么、什么算做完。已有 plan 或记录写清这三件事的，指明以哪一份为准即可。补充已知的路径归属、协调对象和先后顺序，不自行添加完成标准。Worker 身上没有描述工作的字段（D282，`07-coordinator-worker.md`）。

## 内容不改，只能 `dropped`

- Task 代表一开始定的方向。中间有变动、执行的结果和预期略有出入，都不用反映回 Task 创建时的内容。
- 内容要大改：`dropped` 这个 Task，停掉对应的 Worker，重新建一个、重新开始。
- 只是微调：直接给那个 Worker 发消息。这只在 `done` 之前。
- **`done` 是终点**（D285）。`done` 之后再要改，哪怕只是微调，也建一个新 Task，`depends_on` 指向原来的，按新 Task 走 `submitted`、验证、`done`。原来那个 Task 不动，它的认可照旧成立：认可的就是那一版。这和 Orca 一样：一个 Task 的结果结算之后不再变，后续的活是新的 Task。
- 没有删除。
- **`dropped` 是级联的**：依赖它的 Task、它的下级，一起 `dropped`。需求多半已经变了，它们也要重写。已经 `done` 的不动。工具的返回里写明清掉了哪些、各在哪个 Worker 手上。程序不自动停 Worker：停掉还是改派，由 Router 定。

不为「让 Task 和实际的工作保持一致」加规则，见 `01-overview.md`「设计的纲领」第 5 条。

## status

| `status` | 谁改 | 什么时候 |
|---|---|---|
| `todo` | 建它的人 | 建 Task 时 |
| `doing` | 程序 | `todo` 的 Task 第一次被 Router 交给一个 Worker |
| `submitted` | Router | 读了 Worker 的回复，判断它交了。意思是「交了，等验证」；验证要求返工时还是 `submitted`，返工交了再标一次 |
| `done` | Router | 有人认可了，而且认可的人不是做它的那个 Worker：`verify` 或 `review` 通过、`advisor` 说算做完、用户说可以。用户的 guidelines 写明接受实现者自己的证据时，也可以凭它那条证据。Task 本身是一次检查时，做它的 Worker 的报告就是认可。没有要用户判断的，不为了标 `done` 去请用户点头，派独立的 Worker 检查。Router 只记下结论，不自己评判内容。**必须带上认可它的那条 entry 的 ID**。之后不再变（D285） |
| `dropped` | Router，或开了 Task 开关的 Worker | 不做了。级联，见上 |

- 卡住不是 `status`，用一条 `blocking` 的 Flag 关联到 Task。
- **`done` 带的那条 entry 是验证的证据**：可以是 `verify` 的回复，也可以是用户说「可以」的那句话，或者用户给文件 LGTM 的那条消息。用户认可的，证据是这个 Task 里他给过 LGTM 的每一份文件，不只是那条消息里的（`10-components.md`「请用户审阅」）。程序不解读内容，只记这个指向；界面上 `done` 的 Task 显示谁认可的，点了跳到那条 entry。验的是哪个 commit 由 `verify` 写在回复里，回复上另有程序附的 git 事实（`08-thread.md`）。那条 entry 是一个 Worker 的回复、那一回合交了 Artifact（截图、报告）时，界面在 Task 上一并列出它们：证据不另挂在 Task 上，从这条指向推出来。
- 认可是对某一版的。`done` 之前又改了，要重新验或由用户确认，`done` 带的是对最后一版的认可；`done` 之后的改动是新 Task 的事（D285）。
- **验证不是一个 Task**（D286）：它是 Task 从 `submitted` 到 `done` 的那一步。验证是同一个 Task 交给一个 `verify` 或 `review` 的 Worker（Router 带被验证的 Task ID，创建 Worker 时附全文，后续发话只附编号、标题和 `read` 提示），它的通过回复就是认可。不为验证另建 Task：验证也有「什么算做完」，但它的 `done` 要别人认可，会绕成圈。
- **「做它的 Worker」按 `independent_check` 认**：这个 Task 的 assignment 里，没开这一项的 Worker 都是。内置配置里 `verify` 和 `review` 开着。验证者也会记一笔 assignment，它不算做它的人。
- **怎么验的**取决于标为 `done` 时引用的记录。用户消息或答题记为「你认可的」。Worker 回合先看是否开启独立检查，开启就写「独立验证」。否则看这个 Worker 在该回合之前有没有接过这个 Task，有就写「实现者自己验的」，没有就写「Coordinator 标的」。归档、重新启用都不抹去过去的分派。程序只看引用来源，不分析原话是否表示同意。Task 有验收页时（`10-components.md`「验收页」），页上另说这一版有没有独立验证过：用户点了 LGTM 的 Task 记为「你认可的」，之前验没验过要看页。
- **认可之后又有改动**。做这个 Task 的 Worker 在分派和认可之后又结束过回合，Router 读 Task 和相应回合时会看到提示。用户在 Task 上能跳到这样的第一个公开回合，私下直接谈的回合不作为入口。这只能说明有后续工作，不保证改过代码，也不改变原来的认可（纲领 1、5）。

## 交给 Worker

Router 创建 Worker 或给它发话时，可以带上 Task 的 ID。

- Router 每次都给一段话，可以很短（开始做这个 Task），也可以补充要注意的事。
- **新工作开新 Worker 只调一次**：`open_worker` 的 `new_task_title` 和 `new_task_content` 建好 Task 并分派给它，同一个事务，名字重复或依赖不存在时两样都不留。不能同时给 `task`。Thread 上这次调用带新 Task 的编号，和分两次调用读起来一样。
- **用户和 Worker 的原话按编号引用**：`quote` 给条目编号，Server 接上原文。Router 不用重抄，也不会抄错。
- `open_worker` 带 ID 时附 Task 全文。`message_worker` 给已有 Worker 首派、切回另一件事、重新启用后重派或派独立验证时带 ID，只附一行编号、标题和按需 `read` 的提示。分派成功后程序记一条 assignment，`todo` 的 Task 变成 `doing`。
- **跟进当前 Task 时省略 ID。** 即使 Router 重复传了 ID，同时满足以下条件也只送原话，不再记分派。消息有非空白文字，Worker 未开启 `independent_check`，自最近一次重新启用以来最近一笔分派唯一且与本次同号，没有其他未完成的 Task，上次分派的输入已确认送达当前会话，本次也发到这个会话。缺记录或送达不确定时保留分派。每条消息照常投递，Thread 保留调用的参数（引用已展开）和链接。
- 每个 Worker 都有读 Task 的工具：想重看自己的，想看别的 Task 来思考，都可以。

## 和 Worker 的关系

Task 不是开 Worker 的前提，但派活默认先建 Task（D283）。

- **多对多。** 一个 Worker 手上可以没有、有一个或几个 Task；一个 Task 可以没有、有一个或几个 Worker（比如先后做它和 review 它的两个）。
- **每次分派记一笔。** 没有「收回」这个动作；Worker 归档后就不再算在 Task 现在的 Worker 里。
- **Task 没有 role。** 一个 Task 交给哪个 role 的 Worker，由 Router 判断。Worker 的方法跟它自己的 role 走。
- **派活默认先建 Task**（D283）：交给 Worker 的事，只要要划边界、要写明什么算做完，就先建 Task，再带着它开 Worker 或发话。不建 Task 是例外，只给一次性的小事（查一处、答一个问题、改一行）：直接开 Worker，只给一段话。几个 Worker 并行改代码时，各自动哪些路径、共用的文件归谁，一律写在 Task 里。
- 这是写在提示词里的引导，程序不检查：开 Worker 时不带 Task 照样能开。
- Router 向 `advisor` 咨询时，问题写在给它的话里，无需建 Task。验证也不另建 Task，见上面「status」（D286）。
- **没结束的 Task 不能失去最后一个做它的 Worker**（D287）：Task 是 `doing` 或 `submitted` 时，归档它最后一个做它的 Worker 被拒绝。要换人，先把 Task 交给另一个 Worker，再归档旧的；要转向，先 `dropped` 这个 Task。见 `07-coordinator-worker.md`「归档和重新启用」。

## notes

（D292 到 D294，`../tech-design-1.md` 第 22 节。）

Task 的进度是一份只往后加的记录。每条是：谁写的（一个 Worker 或 Router）、什么时候、一句话（不超过 200 字符）。建了不改、不删，写错了就再加一条。最新的一条就是这个 Task 的现状；从头读下来是它的经过。

- **Router** 用 `set_task_status` 的 `note` 加一条，可以只加 note，也可以在设成 `done` 时随认可一起记下最后一条。进入 `done` 后冻结进度记录（D285）。
- **Worker** 用 `add_task_note` 加一条。每个 Worker 都有这个工具（工具列表在 session 启动时就定了，它可能后来才拿到 Task，`04-mcp.md`），程序在调用时检查：这个 Task 交给过它（有 assignment）、它没被归档、Task 是 `doing` 或 `submitted`。不符合就拒绝，回执写明下一步。验证者手上也有 assignment，也能写。
- **什么时候写**是提示词的事：一段做完了、方向变了、要等很久（跑长测试）时写一句，不是每一步都写。
- **这是「面向用户的面板由 Router 把关」的例外**（`10-components.md`）：note 只陈述做到哪了，不判断；Router 在 Worker 的回合中途看不到进度，Worker 自己最清楚。`status` 照旧只由 Router 改。
- **读**：谁能读这个 Task，谁就能读它的 notes。Task 的 `read` 带最近 10 条，超出的写条数，加一个参数读全部；`read_status` 里每个 Task 那一行带最新一条。
- **不进 Thread**：不记 entry，不送给 Router，不叫醒它，也不附在回合结束的那一行里。note 是状态，一个回合里可能写好几次。Router 要知道就读 Task。
- **和 `notify_router` 的分工**：note 写「我做到哪了」，谁读 Task 谁看得到；`notify_router` 写「这件事 Router 要现在处理」，立即叫醒（`11-main-loop.md`）。
- 界面上：左栏 Task 的第二行和 Worker 的 session 顶部的 Task 小条显示最新一条，写明谁写的、多久之前。Workers 列表第二行不单独显示 note。

## ready

`todo` 的 Task，`depends_on` 全部 `submitted` 或 `done` 时就是 ready。它是现算的，不存。Router 改一个 Task 的 `status` 时，工具的返回里写明哪些 Task 因此 ready；开不开由 Router 定。

## Worker 动了 Task，Router 怎么知道

加 note 不在这里：它不进 Thread，Router 读 Task 时看得到（见上面「notes」）。

Worker 建或 `dropped` 一个 Task 时：

1. 程序实时往 Thread 写一条 `worker.call`。用户在界面上马上看得到。**这条不送给 Router。**
2. Worker 在这一回合最后的回复里说明：动了哪些 Task、为什么，把这一回合所有的 Task 操作汇成一份纪要。这句要求写在 Task 工具的说明里，所以被 Router 打开了开关的别的 Worker 也带着它。措辞固定用「在这一回合最后的回复里说明」，不写「汇报给 Router」「通知 Router」，免得它去调 `notify_router`。
3. 程序在它的 `worker.turn_end` 上附一行这一回合动过的 Task（ID 和动作）。Worker 漏写了纪要，Router 也不会漏掉；原因还是看它的回复。
4. Router 读到之后再去读 Task，了解发生了什么。

回复不规定格式，只要求有这些内容。
