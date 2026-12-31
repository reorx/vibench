# Coordinator 设计资料与历次决定

从 [设计入口](AGENTS.md) 按需查阅。日期、发布状态、阶段与交接均按当时记录，后续调整以 `foundation/` 为准。

## 文件

- `requirements/` 收原始需求。`foreman-deprecated.md` 的 Foreman 名称和「派到 Issue」已废弃，`long-running.md` 讨论 Coordinator 之后的方向。
- 第 1 次，`brief-1.md` 列议题、材料及前提。`brainstorm-1.md` 记需求、架构目标、术语、模块、MCP 工具与 Trigger、Server 与 Agent loop 边界，第 10 节列判断和决定。
- 第 2 次，`brief-2.md` 记用户的多 Agent 理念、固定种类的 Worker 与 Leader、Thread 定义和协议。`brainstorm-2.md` 第 2.1 节给 Router 定义与 DeepSeek 依据，另有 Leader、Worker 种类及 Thread 协议。第 4 节 D12–D26，**第 5 节列对第 1 次的修订，冲突以第 2 次为准**。
- 第 3 次，`brief-3.md` 要求一次一个小议题，先核对思路再写短文。`brainstorm-3.md` 记 13 题与 D27–D91，末尾「给新 PRD 的输入」。D42 要求 Agent 间轻量约束，D53 规定 Agent 自己能做的不建抽象，用户需看见时才做成功能。

- 第 4 次，`brief-4.md` 列议题、执行要求、用户布局草图（`assets/brief-4-sketch.png`）及五张参考图内容。`brainstorm-4.md` 记 8 题与 D92–D134，开头对照参考和 foundation，末尾八处改动已写回 foundation。

- 第 5 次，`brief-5.md` 列议题、用户风格原话与事先确认的四件事。`brainstorm-5.md` 记 D135–D147，三版选 B 后改三轮，末尾「这一轮的结论」列继承项。B 第三版 `assets/brainstorm-5-reference-b.html`、`.png` **下一轮不打开、不参考样式**（D147）。
- 第 6 次，`brief-6.md` 列议题、设计原话、三张参考图内容和事先确认的五件事。`brainstorm-6.md` 记 D148–D157，舍弃旧设计，以参考图为纲领。左 component、中 Router、右 Workers，Workers 用层级导航和放大，不用 tab。D156 选首版，D157 记自定细节，末尾列 PRD 改动。
- `assets/brainstorm-6-reference.html`、`.png`：brainstorm-6 的参考设计（D156），浏览器直接打开。视觉的出处；布局和交互已被 brainstorm-7 的画布和 `ui/` 取代，两者不一致时以画布为准。
- `design/`：参考设计的源文件：`v1/` 是工作页（`page.html`、`style.css`、`app.js`），`shared/` 是假数据（`data.js`，故事的时刻三）和模拟（`model.js`）。`python3 build.py v1` 拼成一个自带全部 CSS、JS 的页面，输出到 `design/dist/`（不进仓库）。
- 第 7 次，`brainstorm-7.md`（进行中）。D158 起改用 Design 画布，画首页、收窄条、`title ⌄` 移中栏、放大时中栏放 Worker session。第二轮 D165–D169 固定 Workers 栏宽度，左栏头部用图标面包屑，窄条只露当前位置图标、hover 浮出。界面文档见 `ui/`。
- `design/canvas/project/`：brainstorm-7 的画布（https://claude.ai/artifact/KYrUTwrL1VMgYBdVkN4QGz ）的源文件，Artifact Design 类型的格式：`canvas.json` 是画框的位置，`coord.css` 是共用样式，`Work.dc.html` 是能点的工作页，别的页面画框 import 它。brainstorm-10 起 Thread 也在这里画（`coord.css`「Thread」一节，类名带 `th-`），最下面「记录」一排是从 Thread 画布原样搬来的几框，引用 `thread.css`。改了就把改动的文件发布到同一个 url，`root` 是 `design/canvas`。
- 第 8 次，`brainstorm-8.md`（结束）。Thread 内容与旧画法冲突。D170–D173 按一批 → 动作 → 回复的实际顺序分块，批次成组，Worker 动作逐行，开和发话分开，其他工具合一行。D174–D178 选 A、图标、文案（创建、发给、来自）及折叠。D179 名字前放 state 图标、头部加开关。D180–D184 设 idle 虚线圆、archived 实心灰圆、Task 圆角方形（submitted 同 todo），保留无图标备选。继承项见末尾「这一轮的结论」。首轮原编号 D165–D168 与第 7 次冲突，已改。
- `design/thread/project/`：brainstorm-8 的画布（https://claude.ai/artifact/6yBDPfh6Vj1zzr6aVetD3k ）的源文件：`thread.css` 是共用样式；`Main` 是 A（能点，展开和折叠），`Folded` import 它、从折叠开始，`Icons` 是 idle 和 archived 图标的对照，`Shapes` 是 Worker 和 Task 的图标，`TaskAlt` 是 Task 的两套画法，`Lifeline` 是没选的 C，`Follow` 是往上翻了之后的「有新内容」提示（brainstorm-9 之后加的）。**brainstorm-10 起冻结**（D256）：几框都搬到了上面的画布，这里留作 brainstorm-8 的记录，不再改、不再发布。

- 第 9 次，`brainstorm-9.md`（结束，D185–D208）。逐条处理两份反思的 25 项，末尾「这一轮的结论」列改名、文档变更和按建议写但用户未表态的项。
- 第 10 次，`tech-design-1.md`（进行中，D209–D249）。实测、影响设计的代码事实和工具决定。第 7–12 节记六轮 review 取舍，13 节记实现与 spec 差异，15 节记用户在 Worker session 连谈。**第 9 节前沿用旧期号，对照表在该节开头。**
- 第 11 次，`brainstorm-10.md`（结束，与 tech-design-1 并行）。修订第 9 次后首稿。D250–D253 仅展示变化的 git 事实、Task 操作移至块间。D254–D256 将 Thread 搬入工作页，冻结原画布。D257–D259 默认 Model、session 的 git 事实和工具卡。D260–D262 补新建空页、Router 停下、End 及之后、停滞 Worker。D263 回答 PRD 第 11 节余下五问。D264、D265 按用户画布留言加放大面包屑、琥珀边框，灰纸 tweak 默认关。用户中途交由我定的标「按建议，用户没有表态」，重点见末尾「这一轮的结论」。

- 第 12 次，`brainstorm-11.md`（结束，D266–D276）。用户提出「界面就是效率」，Worker 交两版稿却无法在答题卡看到。首版纳入 Artifact（`submit_artifact`、快照、答题卡材料、查看器和回复里的文件链接），仅写回文档，未画。末尾列建议已写、用户未表态处。
- `brief-12.md` 记议题、用户原话、整理和事先确认的六项。**范围超出 Coordinator**，产品从 Issue 和 Project Management 转向 Project 和 Coordinator，Deck（曾称 Project Space）取代 Workbench 主界面。
- `brainstorm-12.md`：第十三次会话的记录（十个议题都过完了，编号 D307 到 D367；之后处理 Neon 的 review 并和用户分五组过了一遍，D368 到 D380，没有还等他的）。末尾「这一轮的结论」写着方向、改掉了以前的什么、按建议写而用户没有表态的几处、留给画的那一轮和 Bot 那一轮的。产出是 `foundation/13-deck.md`、`14-bot.md` 和 `kb/plans/2026-12-09-deck/`（D367）。
- `brief-13.md`：独立的桌面 App 的 brief（2026-12-09，已确认）：用户的原话、整理、查到的事实（Web 的两种构建和 PWA、安装版没有带界面的进程、仓库里没有桌面壳）、开始前确认的五处和他的回答、八个议题的清单。
- `brainstorm-13.md`：第十四次会话的记录（进行中，停在议题 2 中间，编号 D381 到 D393）。末尾「停在哪，下次从哪接着」有已经定了的一张表、还没讨论的清单和留给技术设计的几件事。定下的：一个 App、两种连法（主机上连本机，别的 Mac 上经隧道连主机）；比标签页多做五样（菜单栏图标、全局快捷键、几个窗口、管服务、安装的入口）；同一套 Web 代码，先按 Electron 设想，界面打在 App 里；界面和外壳分开更新；第一次打开时选主机，一次只连一台；本机用密码，远处用带着授权的配对链接；点 Coordinator 默认在当前窗口里打开、可以另开新窗口；初期只做 macOS；实现排在 Deck 和 Bot 之后。
- `brainstorm-14.md`：第十五次会话的记录（已结束，2026-12-10，编号 D394 到 D405）：Deck 的界面。三版里选了 A（Issue 的抽屉），在 A 上改了八轮：输入框和列表对齐、Project 格子是图标加数字、Issue 一行分三组（正在进行、准备做、其余，改了 D375）、文字的层级（结构比内容重，灰只用三档）、分组能折叠、「等你处理」第二行只写 Coordinator、额度不单独显示、右上角是总菜单。末尾有按建议写的几处和留下的。
- `design/deck/`：**Deck 的画布**（https://claude.ai/artifact/HJNSKBmby4aRzcRc8xZ4Dk ）的源文件。A 是定稿，B、C 冻结留作对照。`python3 build.py` 拼成 `project/` 里的画框，`preview.html` 在本地渲染画框、截图检查。怎么改、怎么发布见它的 `README.md`；画成什么样在 `ui/04-deck.md`。
- `brainstorm-15.md`：第十六次会话的记录（已结束，2026-12-10，和 brainstorm-14 并行，编号 D406 到 D408）：按现在 Web 的风格画 Deck，三版里选了 A，学 Orca 的间距、只借信号楼的配色，右栏和工作页主题对齐；最后用户定了它作为 Deck 的第二个主题（信号楼主题）和工作页主题并存，用哪个或做成能切换的开工前定（D406）。为了能切换，内容和交互照 D394 到 D405 对齐了，列在 D406 下面。
- `design/deck-signal/`：**Deck 信号楼主题的画布**（https://claude.ai/artifact/LwRwBJXPVogpVA2Gp8uxxs ）的源文件：`Main.dc.html` 能点，另五框 import 它换起始状态，样式在 `signal.css`；第二排六框是同样的状态换成直角（`shape="square"`，照 Web 主界面的形状，2026-12-10 用户要的对比，圆角还是直角还没定）。和 `design/deck/` 互不引用。怎么改、怎么发布见它的 `README.md`；样子哪里不同在 `ui/04-deck-signal.md`。
- `vs-orca/`：**和 Orca（`orca.dev`，开源的 Agent IDE）逐个方面的对比**（2026-12-02，2026-12-03 补了第二轮）。一个方面一份：Worker 怎么通知协调者（含两边的提示词）、消息投递、Task 工具（含决策门和 `task-update --note`，两边的 Task 不是一个东西）、Bot 和 long running（Bot、Item、Run 三层，Run 和 Coordinator 的关系）。每份末尾列着要讨论的问题和它们怎么定的；第二轮之后停在哪写在 README 末尾。
- `alternatives.md`：**备选的想法**：讨论过、有价值、现在不做的。每条写了是什么、为什么现在不做、什么情况下再拿出来、做的时候要注意什么。它们不是当前的设计。要加功能或改方向时先来这里看。
- `archive/`：消化过的调研和反思笔记，不再更新。`archive/README.md` 按融入、备选、否决列了每个想法和对应的决定；每份笔记的各节下面标着它怎么定的。现在有 `2026-11-29-architecture-refinements.md`（对运行机制和角色分工的反思）、`research-antigravity-swarm.md`（对照 Google Antigravity 的 Swarm）。
- `research-automations-and-fleet.md`：外部调研笔记（2026-11-27），**还没有消化**，对比 Anthropic *Building effective agent automations* 博客与 `@ctatedev` 的 Agent Fleet 实践，记录 4 个值得吸收的改进方向（Router 重试副作用账本、双脑拆分反思、确定性事实核验与消除静默故障、跨周 Memory 分层/简报扩展性/硬护栏）及 2 项刻意不采纳的取舍（独立沙箱、放弃本地 harness）。
- `kb/reviews/coordinator/`：**真实项目里跑过的 Coordinator 的回顾**（2026-12-04 起）。`README.md` 是做法、历次回顾的索引和还没补上的可观测性缺口；工具是 `apps/server` 的 `pnpm coordinator:inspect`。

- 第一期的 PRD（原 `plan.md`）已删（2026-11-26，D89）：它按 brainstorm-2 写成，大半已被 brainstorm-3 改掉。旧稿在 git 历史里（`7ec1ecfc` 的 `kb/docs/coordinator/plan.md`）。

## 机制变更

**最近两天的机制变化**，都写进了 `foundation/`：

- **Decision 收窄**（2026-12-15）：不把 Question 的答案抄成 Decision，Worker 能读 Questions。哪些该记见 `10-components.md`「Decision」。
- **先规划再实现**（2026-12-15）：未定的需求和原因不明的 bug 先交 `plan`，`advisor` 只给 Router 答疑。见 `07-coordinator-worker.md`「role」。
- **coordinator.yaml**（2026-12-16，已上线）：role 的名单、模型、四项行为和 guidelines 由文件定，项目的整份替换主机的，能中途修改和重新读取。程序只认行为字段，不认 role 的名字。见 `07-coordinator-worker.md`「role」「Agent 和 Model」，计划在 `kb/plans/2026-12-15-coordinator-config.md`。
- **接管和交回**（2026-12-16，API 119，合入 master，未发布）：在 Worker 的会话里说话默认给 Router 参考，用户明确接管后才私密，交回可以带总结或直接交回。见 `11-main-loop.md`「在 session 里和 Worker 直接谈」，界面见 `ui/03-workers.md`，计划在 `kb/plans/2026-12-16-worker-takeover.md`。
- **新旧两套界面分开**（2026-12-16，合入 master，未发布）：新版在 `/`，旧版 Signal Box 在 `/v1`。见 `13-deck.md`，计划在 `kb/plans/2026-12-16-ui-split.md`。

`issue-access` 第 1 期（D413）已把 Thread entry 的短 ID 和历史引用改为 `E:129`（API 105），`#129` 留给 Issue，旧批次按原文回读。第 2 期已接入项目背景，Router 和所有 Worker 可用 `list_issues`、`read_issue`、`read_issue_file` 读取本项目的 Issue 和材料。第 3 期后端（API 106）已接入 `comment_issue` 和 `create_issue`，记录 Coordinator 作者，只有 Worker 能带附件。Deck 上线时又加了 `set_issue_state`。

**10a（换会话、简报、自动故障处理、额度、Router 模式）和 10b 的五种时钟做完**（2026-12-11），已上线。通知从 API 111 起经 Web Push 发出（2026-12-14）。总 plan `kb/plans/coordinator/index.md`「接手须知」。

**brainstorm-12（2026-12-09）：产品转向以 Coordinator 为执行体的主界面 Deck。** 十个议题都过完了，D307 到 D367 在 `brainstorm-12.md`；之后 Neon 做了一遍 review，结果和用户分五组过完了（D368 到 D380，同一份记录的「Neon 的 review 之后」，没有还等他的）。定下的写进了 `foundation/13-deck.md`、`14-bot.md` 和 `00-terms.md`「Deck 和 Bot」。Deck 与 Issue 解耦已于 2026-12-14 上线。Bot 的 PRD 已移入[独立计划](../../plans/2026-12-14-bot.md)，机制待设计。要点：以 Project 为核心、执行体是 Coordinator；Issue 是轻的记录（`open`、`done`、`dropped`，加 `planned`），和 Coordinator 弱关联、零约束（D338，一张只用于记录的关系表），Coordinator 自己建和关 Issue、在 Issue 上写评论交代；看板和「Issue 执行会话」各自解耦成旁路的功能，后者长期留着（D362）；Deck 是 Vibench 的首页，三栏（左记录、中执行、右发现），Project 是上面可选的选择；Bot 是每个 Project 的长期 Agent（就是 long running 那一层），明确打开才运行，没有全局的，内部是 Router 加 Worker，由 Trigger 驱动（Source、两级过滤、Routine、Topic、提前行动），交给用户的事进 Inbox，界面上是 conversation；只做桌面。它取代了 `prd.md` 第 7 节的「接进现有的页面」，Coordinator 首页（`ui/01-home.md`）已在桌面被 Deck 取代。`what-is-vibench.md` 等 plan 定了再改。

**2026-12-04 回顾真实项目之后的九个决定**（用户，回顾记录 `kb/reviews/coordinator/2026-12-04-tinyhost-version-download.md`）：

- **D298 Worker 的名字说它在做什么**：`open_worker` 的 `name` 说明改成「说 Worker 做什么（如 `export-planning`、`cli-pull`），不带 role」。起因是 Router 把做规划的 advisor 叫成 `app-download-advisor`。
- **D299 的模型来源已更新**。项目 coordinator.yaml 整份替换主机全局配置，未写字段取内置值，不读 Issue 的默认设置。
- **D300（[2026-12-15 的调整](../../plans/2026-12-15-router-roles-and-planning-first.md)）** 原先由 `advisor` 写 plan。现在它只给 Router 答疑，保留 `Write`（`read_bash_write`），长答复可在 `<VIBENCH_HOME>/coordinators/<ID>/plans/` 里写成 Markdown，提交 Artifact 并回复 ID，别处不写。目录限制靠提示词（D42）。`plan` 按项目惯例写计划，负责调查和拆 Task。

- **D301 一次提一组 Question**：`ask_user` 一次接受 1 到 6 题（2026-12-21 调整，由 `questions[]` 新写，或由 `release[]` 原样放行同一 Worker 的待发题），这几题是一组（Question group）：替同一个 Worker 问，或都不替；每题仍是一个 Question，有自己的短 ID 和 `status`，`cancel_question` 仍按题取消；一组只通知一次。用户把一组一起提交，回答是一条 `user.answer` 进 Router，Router 为这一组只醒一次。起因是真实走查里三个问题答了三次，Router 多跑了三个回合。
- **D302 答题面板，只在面板里答**：「等你回答」条每组一行，点了在 Router 栏下部浮出约三分之一高的答题面板，逐题展开、选中不发出、最后一次提交。Thread 里提问的位置是一张组卡，不再是能作答的答题卡，点了打开面板；Worker 的 session 里同样。
- **D303 可以跳过**：没答的题不挡提交，Router 收到时那题写着没有回答；跳过的题离开等待，Thread 上标「没回答」，要不要再问由 Router 定。
- **D304 的选择器已替换**。开工只覆盖 Router 各项。名字卡片展示配置并提供重新读取。

- **D305 Question 的时钟**：每组提问立即记一条通知，何时发见 D420。autopilot 开着时题先由 deputy 看，看完才记，只记留给用户的（[规划](../../plans/2026-12-24-autopilot/deputy.md)），取代原先「到点叫 Router 自己定」。2026-12-18 起，再通知改为每个 Coordinator 一条，从最近一次提问算起，用户有动作时顺延，全部题都不再 `open` 才停。见 [调整方案](../../plans/2026-12-18-idle-reminder.md) 和 `foundation/12-sessions-clock-faults.md`。
- **D306 跟着 Worker**。没有写列表的 role 才跟随。列表全不可用时先问用户。包括 advisor 在内的 Worker 均可使用 Codex。
- **D420 工作页操作与通知**（Q204）。D239 的「不做有人开着页面就不发」保留，提问和回复从记下就发改为等 5 秒，前一分钟内有动作则等到通知后 60 秒。通知之后在同一 Coordinator 工作页操作、说话或答题才算看到。落库一次、尽力投递、可能重复的承诺不变。见[调整方案第三节](../../plans/2026-12-18-idle-reminder.md)。

D301 到 D305 的 plan 在 `kb/plans/2026-12-04-coordinator-questions-and-models/`（PRD 和 Tech Design 都写了，先做选模型），界面已实现，画布没有补画，写在 `ui/` 里标了「画布没画」。其中选模型的部分已由 coordinator.yaml 取代。

## Tech Design 进展与交接

**做到哪了（2026-12-01）：**

1. **第 1 到 11 期的 spec 都是第五轮之后的版本，两路 reviewer 都过了。** 第 3、4 期、第 9、10 期和第 11 期不再过文档 review（D232、D236、D241），实施时用接缝的测试验：第 3、4 期的第一步是把第 1 期真实检查录下的原生消息收成样本、配上手写的期望。
2. **第 11 期 `http-and-push.md` 两路都 review 过、改完了**，分 11a、11b 两步合入。Neon 这一路的 brief 和报告是 `tmp/2026-11-30-coordinator-tech-design/review5b-brief-p11.md`、`review5b-p11-neon.md`，采纳和没采纳的在 `tech-design-1.md` 第 11 节。Tech Design 这边剩下的只有第 12 期。
3. 第 12 期等画布定稿。
4. 第 5、6、7、8 期在第六轮由两个 Claude 再 review 过（只查别的期的改动造成的影响），改完了。
5. **要转告实现那条会话的**（它的记录在 `tmp/2026-12-01-coordinator-backend/`，协调者在另一个 herdr workspace）：第 3、4 期在它开工之前又改了一次，以 spec 现在的版本为准；不同在哪写在 `tech-design-1.md` 第 11 节末尾（Neon review 第 11 期之后第 3 期又加了三样小的，也在那里）。给它的说明写成了一份 `tmp/2026-11-30-coordinator-tech-design/relay-to-backend.md`，用户转给它，或者让主会话用 herdr 发。它报的两处 spec 欠账（host interface 的 `codexDeclined`、第 1 期验收标准 3 的措辞）已经改了。
6. 用户已经确认的（2026-12-01）：D233 里「解除之后自己接着走」、D242、D243；D216 的前一半他改成了 D244。D213、D217（分期）和 D215（暂停后点继续）早被后来的决定盖掉了。D214、D218（Router 的 batch 重试时附上已经做了的调用、看没看到回合结束决定换不换会话）和 D216 的后一半（`record_decision` 第一版都记成用户定的）之后也问了，他都照原样确认。D213 到 D218 没有还等他的了。
7. 术语检查有 6 行未分类，挡着实现那条会话的 `pnpm test --changed`：5 行在这个目录的旧记录和画布里（`brainstorm-8.md`、两个 `Shapes.dc.html`、`archive/` 的一份），1 行在 `kb/known-issues.md`，都是单独出现的那个词（该写「验收标准」）。两个画布文件一个已冻结、一个改了要重新发布，所以没有顺手改；已经告诉用户。
8. 实现那条会话把 spec 和实际对不上的地方记在 `tmp/2026-12-01-coordinator-backend/relay-to-design.md`，回到这个任务时先看它有没有新的。第 3 期报的六处都处理了（`tech-design-1.md` 第 13 节）：Codex 的 `turn/completed` 带一份 item 的摘要；MCP 的调用比原生消息先到；claude 打断工具调用时发 `notifications/cancelled`；回执之后杀进程的实测（中途送的那句恢复后看不到，第 6 期那条记录留在 `act`、文字写成确定的）；打断按调用去重（`interrupt_seq`）；等补发时 `settled` 不到期。第 4 期报的六条（7 到 12）也处理了：实现自己定的回写进 `sessions-recovery.md`；我定了三条：`agent_timeout`、`privacy_pending` 落在恢复的启动上可以重试，等额度时不空闲释放，包自己送的话在哪都不列。第一、三条要实现各改一处，写在给它的说明里（已改，`12c1be3a`）。第 13 条（包自己的话有三处窄窗口还会露出来）定了不在会话包里收口：第 6 期对事件上列着的输入一律先找 entry，找不到的不算；那句话没送到时照常报是有意留的。实现不用改代码。第 14 到 18 条（第 5、6 期）都是 spec 照实现回写，没有要定的，也处理了。
9. **回复之后事情都停下来了也通知用户**（D245，用户，`tech-design-1.md` 第 14 节）：程序判断，落在 `prd.md` 5.8 和第 11 期的 `reply` 通知上，没有加新的种类。同时提的另一个办法（给 Router 一个 `notify_user` 工具，途中值得打断用户时用）用户定了不做，记在 `alternatives.md` 第 10 条。
10. **在 Worker 的 session 里直接谈和交回**（D246 到 D249，`tech-design-1.md` 第 15 节，K29）：第 9、10、11 期的 spec 已经改了，都是还没实现的期；给实现那条会话的说明加在了 `relay-to-backend.md` 末尾。D249 和落法里我定的几处，等用户看过。
11. **进程没了时开启回合的那句不叫醒 Router**（D277，用户，`tech-design-1.md` 第 16 节）：实现报的第 19 条，第 7 期验收标准 4 和第 6 期的 `handed` 规则冲突。会话包的适配层（`TurnReader`）多报一样 `inHistory`，claude 看 user 回显，codex 不报；第 6 期只为没进历史的记 `act`。claude 和 codex 的不同只在适配层的实现里，这是用户的要求。要改已经签收的第 3、4、6 期，spec 里加了没打勾的步骤；说明加在 `relay-to-backend.md` 末尾，已经发给实现那条会话的协调者。协调者回复：①② 在做，③ 等第 8 期提示词定稿再派。
12. **设备页里 Coordinator 的那一行推到第 12 期**（用户，实现报的第 20 条）：`coordinator-wiring.md` 改成只做 Server 一侧，界面的部分并进 `web.md`「从第 7 期挪来的」。
13. **Coordinator 的默认 Model 要能调**（D278，用户，`tech-design-1.md` 第 17 节，实现报的第 22 条）：自动化测试里真实的 claude 一律用 Sonnet（用户 2026-12-02）。Worker 按 role 取账号已有的默认（执行、Code Review、验证），不加接口；Router 先固定 Sonnet，第 12 期在新建的「高级」里能选；Router 显式写的 Model 只靠提示词约束，走查里盯着。第 7 期加了没打勾的步骤，第 8 期的走查等它做完。
14. 实现报的第 21 条（`prd.md` 5.9 可以补三点）还没处理，不急。
15. **从 Orca 借来的三条**（D279 到 D281，用户 2026-12-02，`tech-design-1.md` 第 18 节）：不回客套话、工具的返回带下一步，落在第 8 期；Worker 连着失败就要人来管，落在第 10 期。说明加在 `relay-to-backend.md` 末尾，已经发给 `coordinator-main`。
16. **Worker 不再有 `charter`、派活默认先建 Task**（D282 到 D284，用户 2026-12-03，`tech-design-1.md` 第 19 节）：第 6、7 期删列和 HTTP 契约已审，API 80，和第 8 期的提示词同版走查。第 10、11 期按现有 spec 实施。
17. **第 8 期第 4 轮已走完**（D285 到 D288，`tech-design-1.md` 第 20 节）：程序的归档拒绝和认可提示经固定回放。实机两遍各 16/17，重名独立试验 3/3，第 10 条因已结清 Worker 仍空闲未过。改归档、Task 验证或相关提示词前读 `prompt-walkthrough.md` 的逐项结果和取证路径。
18. **Task 的 notes**（D292 到 D294，用户 2026-12-03，`tech-design-1.md` 第 22 节）：第 6 期加了一步（`crd_task_notes`、`add_task_note`、`set_task_status` 的 `note` 改成加一条、读取），第 8 期加了一步（不挡第 4 轮），第 9、10、11、12 期的 spec 跟着改了。说明在 `relay-to-dev.md`，还没转。

**实现进展（2026-12-04）。** 第 7 期的 Claude Worker 恢复与第 8 期判据 8、10、17 的定向复验已通过，完整剧本两遍各 16/17 的原始记录见 [prompt-walkthrough.md](prompt-walkthrough.md)。第 9 期接通 API 82，完成文字续话、三栏和只读会话、重试、结束重开、断线补读。桌面[验证记录](../../plans/coordinator/first-ui.md#2026-12-04-桌面验证记录)使用隔离栈，最终源码为 `545e9b90`。
19. **提醒和 Question 的写法**（D295 到 D297，用户 2026-12-03，`tech-design-1.md` 第 23 节）：都在还没实现的第 9 到 12 期，只改了 spec，没有代码要动。说明在 `relay-to-dev.md`，还没转。

当前给开发协调者的转交方式见[设计入口](AGENTS.md#tech-design)。

派 reviewer 用 `tmp/2026-11-30-coordinator-tech-design/scripts/start-reviewer.sh <名字> <neon|astra> <brief> <报告>`，等它做完用 herdr skill 的 `wait-settled.sh`。

三份勘察报告和各轮 review 的报告在 `tmp/2026-11-30-coordinator-tech-design/`（不进仓库），没有了就对着代码重新查。
