---
created: 2026-11-26
updated: 2026-12-23
tags:
  - coordinator
  - foundation
  - glossary
---

# 00 术语

概念、字段、状态的取值一律用英文原文，中文只作注解。

## 概念

| English | 中文 | 一句话 |
|---|---|---|
| Coordinator | | 一件长线工作的容器；整个功能的名字。被当作服务调用时叫 Coordinator Server |
| Router | | 控制层：用户的入口，全局的序点。有两种模式，见「取值」 |
| Worker | | 工作层：为一件事开的 Agent |
| role | | Worker 在分工里干哪类活。名单、说明和行为由 coordinator.yaml 定，也可以不带。见 `07-coordinator-worker.md`「role」 |
| coordinator.yaml | 配置文件 | 定 Router 的设置、Worker 的默认模型、各 role 和 guidelines。项目的 `.agents/coordinator.yaml` 整份替换主机的 `~/.agents/coordinator.yaml`，都没有就用内置的 |
| guidelines | | coordinator.yaml 里用户写给 Router 的要求，原样放在系统提示词最后，和前面的说明冲突时以它为准 |
| 自己的 guidelines | | 用户给一个 Coordinator 单独定的几条，一条一条加减，不在文件里，接在 coordinator.yaml 的 guidelines 后面，冲突时以它为准。跟着这个 Coordinator，重新读取、换会话、End 再 Reopen 都还在 |
| full_context | | 自定义 role 可以让 Worker 读整个 Thread（仍受接管和提醒的可见性限制）。旧的 `advisor` 依靠这个字段，配置文件里已有的 role 继续有效 |
| autopilot | | 每个 Coordinator 有「关」「少问我」「开发不问」「推到底」四档。默认关，按主机时段自动切换，用户可临时换档。开着时先让 deputy 判断题，开发不问以上也让它看方案和设计稿 |
| deputy | | 判断 Question 和方案选择的 Worker，一个 Coordinator 一个。开着 autopilot 时可代答，关着时可试答。只读项目，判断题时读 Thread 到这一组提问为止，不接 Router 和别的 Worker 的活。见 `10-components.md`「deputy 先看」 |
| plan | | 调查需求和问题、写计划、按需拆 Task 的 Worker。默认能建 Task，不动手实现 |
| name | 名字 | Worker 的标识，也是界面上那个简短的称呼。说它管哪一块，不重复 role。在 Coordinator 里永久唯一 |
| message | 话 | Router 写给 Worker 的那一段：这一次要它做什么。原样送，开 Worker 和给它发话时都必须有 |
| input | 输入 | 真正送进一条 session 的东西：Composer 把话和程序附的部分（第一条输入的几项、Task 的内容）拼在一起，或者一个 batch。会话包按条认它（`inputId`） |
| Thread | | Coordinator 的时间线：Router 的全部输入、动作和返回，加几种只给用户看、不送给 Router 的 entry |
| entry | 条目 | Thread 上的一条 |
| batch | 批 | 一次送给 Router 的几条 entry |
| 直通 | | 用户的话原样送进一个 Worker 的 session，不经 Router 加工。两个入口：在 Router 的输入框里写 `@名字`（回复照常叫醒 Router）；在那个 Worker 的 session 里说（未接管时 Router 看得到，接管期间原话私密） |
| take over | 接管 | 用户明确接手一个 Worker。Router 等待交回，不能发话、打断或归档它。 |
| hand back | 交回 | 用户结束接管，可请 Worker 给 Router 写总结，或直接交回。 |
| Task | 任务 | 能交给 Worker 的一件事。内容建了不改，只能 `dropped` |
| assignment | 交出记录 | Router 把一个 Task 交给一个 Worker 时程序记的一笔。Task 和 Worker 的关系只有它，多对多 |
| note | （Task 的）进度 | Task 上只往后加的一条进度：谁写的、什么时候、一句话。Router 和手上有这个 Task 的 Worker 能加。最新的一条就是 Task 的现状（D292） |
| component | 组件 | Coordinator 运作中数据层面的一块：Status、Tasks、Decisions、Flags、Questions、Artifacts |
| Panel | 面板 | UI 的词：一个 component 在界面上的展示。设计界面时才用 |
| Status | 现状 | 恢复工作时第一个看的：Router 写的 `goal`、`summary`、`next`，加现算的全貌 |
| Decision | 决议 | Router 记下后续工作要遵守的用户决定（在聊天、直聊或答题的整组补充里说的），以及改变或结束旧决定的 Question 答案。deputy 替用户答的不算，见 `10-components.md` |
| Flag | 提请注意的事 | Router 认为用户迟早要知道的事，或只有用户能执行的操作。`blocking` 的那些是瓶颈。Router 写 |
| Question | 提问 | Worker 或 Router 写的问题。由 Router 用 `ask_user` 原样放行或新写，能按题取消 |
| 标注这道题 | | 用户随题留下的标记、原因、对试答的评价和记过的偏好，存放在 Question 的 `feedback` 里 |
| 试答 | | deputy 只说会选什么，题仍等用户答。用户可以主动看，也可以每题都让它看，答完再对照 |
| Question group | 一组提问 | Router 一次 `ask_user` 放行或新写的 1 到 6 个 Question（D301）。这几题是一起问的：替同一个 Worker 问，或都不替；一起通知、一起看、一次提交，Router 为这一组只醒一次。组不是新的 component，没有自己的状态：每题仍有自己的短 ID 和 `status`，取消也按题。一个 Question 也可以是一组里唯一的一题。界面上叫答题面板（组的作答）和组卡（Thread 上代表它）|
| features | 实验功能 | Coordinator 上的一组开关：拿不准但先采纳的功能。包括 `notify_router` 和 `worker_messages`，启动时和中途都能改。不叫 flag：Flag 是 component 的名字 |
| Artifact | 产物 | Worker 用 `submit_artifact` 交上来的、要给用户看的一个文件：plan、报告、设计稿、截图、diff。component 之一，交的时候存一份快照，交了不改。和 Issue 的产物是两套数据，互不相干 |
| 回复里提到的文件 | | Worker 的回复里写到的路径，回合结束时在设备上确实是一个文件的。界面上可以点开，看到的是文件现在的样子。它不是 Artifact：没有 ID，没有快照 |
| host、host interface | 宿主、宿主接口 | 运行这个包的系统；包要它实现的接口 |
| SessionRunner | 跑 session 的一方 | 会话包的 host interface：真正把 session 跑起来的那一方。会话包向它发命令（启动、送输入、打断、停），它报回事件。什么时候启动、恢复、重试由会话包决定，它只执行。在 Vibench 里由 Server 的网关加 Dispatcher 实现。不叫 driver：Dispatcher 里的 Driver 指驱动一个 harness 的那一层，在它的下游 |
| Composer | 拼装 | Coordinator 包里负责「拼」的一块：启动参数、第一条输入、batch。所有由程序送进 session 的东西都出自它 |
| session、session item | 会话、会话的条目 | Agent 的一次运行；它的对话记录里的一条 |

## 取值

| 属于 | 取值 |
|---|---|
| Coordinator 的状态 | `open`（进行中）、`ended`（已结束）。动作叫 end、reopen |
| Router 的模式 | `isolated`（在项目之外，没有内置工具）、`in-project`（在项目里，只读加 Bash）。默认 `isolated` |
| Worker 的状态 | `active`（活跃）、`archived`（归档） |
| Worker 的 state | 现算的，回答「球在谁手里」：`working`（Worker）、`waiting_user`（用户：替它问的 Question 还 `open`，它交的文件在等用户审阅，或者用户已接管）、`waiting_system`（系统，比如等额度）、`idle`（没人）、`error`（坏了） |
| `stalled` | 停滞。只用于 `working`：回合中太久没有动静才标停滞。单轮超过 60 分钟另提醒 Router。只剩后台任务时仍按两道线提醒 Router，但界面写「等后台任务」，不写「停滞」 |
| Task 的 `status` | `todo`、`doing`、`submitted`、`done`、`dropped` |
| Flag 的 `status` | `open`、`closed` |
| Question 的 `status` | `proposed`（还没发给你）、`open`（等用户回答）、`answered`、`skipped`（用户提交这一组时没答，界面写「没回答」，D303）、`cancelled`（Router 取消了；或者用户接管了提问的 Worker 并在它的会话里说了话，程序取消的） |
| Flag 的 `blocking` | 另一个字段，布尔值：是不是正挡着当前的工作。和 `status` 无关 |
| Task 的 ready | 现算的，不是 `status`：`todo` 且 `depends_on` 都已 `submitted` 或 `done` |
| entry 的 `expects` | `reply`（要回应）、`act`（要处理）、`info`（参考）。前两种叫醒 Router。没有 `expects` 的不送给 Router |
| 直通的 `via` | `router`（在 Router 的输入框里写 `@名字`）、`session`（在那个 Worker 的 session 里说的） |
| entry 的 `kind` | `user.message`、`user.answer`（一组 Question 的回答，一次提交一条）、`worker.turn_end`、`worker.message`、`worker.call`、`system.event`、`router.call`、`router.turn_end`。`worker.call` 不送给 Router；用户在 Worker 的 session 里说的话和只由它引起的回合也不送 |

## 不用的词

种类（用 role）、代和执行体（说「第几条 session」）、Proposal 和提议（去掉了）、租户、`marker`、`server`（来源写 `system`）、Files（叫 Artifacts）、Blocker（并进了 Flag）、Leader 和 `leader`（改名 `advisor`）、Purpose 和 `charter`（去掉了，工作写在 Task 和话里，D282）、Prompt 指 Router 写的话（叫 `message`；prompt 在这里指程序写的固定文字，`packages/prompts` 和追加的系统提示词，D284）、Worker 的 `ask`、`report` 工具（提问只有 Router 的 `ask_user`；Task 的 `status` 由 Router 改，Worker 的进度写成 Task 的 note，D292）、`worker.note` 和 `worker.signal`（entry 的种类叫 `worker.message`；note 只指 Task 上的进度）、Task 的 `role`（交给哪个 role 的 Worker 由 Router 判断）、Worker 的 `title`（用 name）。

## Deck 和 Bot

`../brainstorm-12.md` 定的，定义在 `13-deck.md`、`14-bot.md`。Deck 和轻的 Issue 已于 2026-12-14 上线。Bot 以及它的 conversation、Trigger、Source、Routine、Topic、Inbox 还没有实现。

| English | 中文 | 一句话 |
|---|---|---|
| Deck | | Vibench 的首页和主界面：三栏，左记录（Issue）、中执行（Coordinator）、右发现（Bot）。界面上不显示这个名字。开始时叫 Project Space |
| Project | 项目 | Deck 上可选的一个选择：不选是全部，选了只看它 |
| Issue | | 轻的记录：一件事或一个问题。和 Coordinator 是两种单位，经关系表关联，互不约束 |
| `planned` | 准备做 | Issue 上的布尔标记：确定要做、准备去做 |
| 看板 | | 旁路的功能：基于 Issue 的主数据，有自己的表、逻辑和页面 |
| Issue 执行会话 | | 旁路的功能：在 Issue 上直接启动 Agent 会话的那一整套（阶段、plan 审阅、独立验证、To Merge、排队）。长期留着，不再加东西 |
| Bot | | 一个 Project 的长期 Agent，是它的入口，比 Coordinator 高一层。最多一个，明确打开才运行。内部是 Router 加 Worker |
| conversation | 对话 | Bot 的 Thread 在界面上的样子：只有用户发的和 Bot 发回的消息 |
| Trigger | | 叫醒 Bot 的一件事：用户的话、到点、外面的事件、Vibench 自己的事件。Coordinator 里它叫 entry |
| Source | 来源 | 接进来的一路事件：时钟、repo 和 CI、一个 tag 下的讨论、一个频道 |
| Routine | | 一个触发（到点，或某个来源里符合条件的事件）加一条用自然语言写的策略 |
| Topic | | 同一个 PR、同一个讨论串下的连续事件。后续事件归到同一条 Inbox，或直接送给正在处理它的 Worker 或 Coordinator |
| Inbox | | Bot 交给用户处理的事。不是 Issue：处理完了才可能变成 Issue |

| 属于 | 取值 |
|---|---|
| Issue 的 `status` | `open`、`done`（做完了）、`dropped`（不做了）。说一个 Issue「关掉了」，指它是 `done` 或 `dropped`。「在做」不是状态，由它和 Coordinator 的关系推出来 |
| Issue 的来源 | 用户记的、Agent 创建的 |
