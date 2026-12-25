这个目录用来放所有我们与 coordinator 设计相关的文档。

本文件用来记录整体的目前状态和进度。

我们的每一个会话都会在这里留下记录，第一个会话的名字叫做 brainstorm-1。

在我们展开任何工作前，记得先读 [我认为什么是 vibench](../what-is-vibench.md), 了解它的定义，把握这个产品的核心与灵魂。再去和我一起进行思考和设计。

## 术语用英文

讨论和写文档时，系统里的概念、字段、状态的取值一律优先用英文原文（Proposal、Task 的 status `submitted`），需要时在后面补中文（「Proposal（提议）」），不要只写中文译名。只写中文很难把概念讨论清楚（用户 2026-11-26）。定下来的英文术语在 `foundation/00-terms.md`。

## 两个改过名的词

brainstorm-9 改了两个词（2026-11-30）。`foundation/`、`prd.md`、`ui/` 和两张画布已经用新的；brainstorm-1 到 8 的记录、下面「现在的状态」里 brainstorm-9 之前的各段还是旧的，读的时候对应过来。画布上 Worker 的名字也换了一套（`lead` → `search-split`、`exec-a` → `search-index` 等），早先的记录里提到的是旧名字：

| 原来 | 现在 |
|---|---|
| `leader` role、Leader | `advisor` 给 Router 答疑，只读项目，可以同时有几个 |
| Purpose | `charter`：负责什么、不能碰什么、什么算做完，第一行一句话。**2026-12-03 又去掉了**（D282）：Worker 只有名字和 role，工作写在 Task 和 Router 的话里 |

## 文件

- `brief-1.md`：brainstorm-1 的议题、材料清单和已确定的前提。
- `requirements/`：原始需求。`foreman-deprecated.md` 是 Foreman 时期的想法，名字和「派到 Issue」的做法已被替代；`long-running.md` 是比 Coordinator 更远的方向。
- `brainstorm-1.md`：第一次会话的记录。需求、架构目标、术语、模块、MCP 端口的工具和 Trigger、Server 与 Agent loop 的边界，以及各项判断和决定（第 10 节）。
- `brief-2.md`：brainstorm-2 开始时用户提的三件事：多 Agent 的理念、固定种类的 Worker 和 Leader、Thread 的定义与协议。
- `brainstorm-2.md`：第二次会话的记录。Router 的定义和 DeepSeek 文章里的依据（第 2.1 节）、Leader、Worker 的种类、Thread 协议，决定 D12 到 D26（第 4 节）。**它改掉了 brainstorm-1 的一部分，清单在它的第 5 节，两处不一致时以它为准。**
- `brief-3.md`：brainstorm-3 的议题和执行要求（一次一个小议题，先核对思路再写一份短文档）。
- `brainstorm-3.md`：第三次会话的记录。十三个议题的讨论和决定 D27 到 D91，末尾有「给新 PRD 的输入」。两条设计纲领在 D42（Agent 之间的约束是轻量的）和 D53（Agent 自己会做的事不建抽象，要让用户看得见时才做成功能）。
- `foundation/`：**Coordinator 设计的基石，和别的文档不一致时以它为准。** brainstorm-3 的产出，brainstorm-4 改过八处，brainstorm-9 改了十二份（清单在 `brainstorm-9.md` 末尾）。`01-overview.md` 里有六条设计的纲领（第六条「界面就是效率」是 brainstorm-11 加的），做任何设计前先对一遍。一个议题一份：
  - `00-terms.md`：术语表。
  - 系统架构：`01-overview.md`（全景、谁做什么、设计的纲领）、`02-modules.md`（模块拆分）、`03-sessions.md`（会话包）、`04-mcp.md`（MCP 端口）、`05-composer.md`（Composer）、`06-workspace.md`（工作区）。
  - 数据模型：`07-coordinator-worker.md`（Coordinator、Worker 和 session）、`08-thread.md`（Thread 的 entry、短 ID、Question）、`09-task.md`（Task）、`10-components.md`（六个 component：Status、Tasks、Decisions、Flags、Questions、Artifacts）。
  - 数据流：`11-main-loop.md`（主循环、Worker 在回合中、`@名字`）、`12-sessions-clock-faults.md`（换 session 和简报、五种时钟、故障）。
  - Deck 和 Bot（brainstorm-12 加的，Deck 已上线，Bot 待设计）：`13-deck.md`（主界面：对象和关系、轻的 Issue、三栏、开工、导航）、`14-bot.md`（每个 Project 的长期 Agent：Trigger、Routine、Inbox、conversation，机制没定的清单在末尾）。
- `brief-4.md`：brainstorm-4 的议题和执行要求，用户的布局草图（`assets/brief-4-sketch.png`），五张界面参考图各画了什么。
- `brainstorm-4.md`：第四次会话的记录。八个议题的讨论和决定 D92 到 D134，开头有界面参考和 foundation 的对照，末尾有「对 foundation 的改动」（八处，都已写回 foundation）。
- `prd.md`：**Coordinator 的 PRD，brainstorm-4 的产出，第一版定稿；brainstorm-5 到 8 改过界面的部分，brainstorm-9 改了机制的部分（5.2、5.3、5.9 重写）。** 界面设计的 brief、Tech Design 的输入、验收标准的出处。只写用户看到什么、能做什么，机制链到 `foundation/`。5.9「各角色的工作方式」是写提示词的依据，第 11 节是留给界面设计的问题。
- `brief-5.md`：brainstorm-5 的议题、用户给的设计风格（原话），开始前确认的四件事。
- `brainstorm-5.md`：第五次会话的记录。D135 到 D147：三版设计稿、选 B、在 B 上改的三轮；末尾「这一轮的结论」写明下一轮继承哪些决定。
- `assets/brainstorm-5-reference-b.html`、`.png`：brainstorm-5 的参考设计（B 第三版）。**做下一轮设计时不打开、不参考它的样式**（D147）。
- `brief-6.md`：brainstorm-6 的议题、用户的设计思路（原话）、三张参考图上有什么、开始前确认的五件事。
- `brainstorm-6.md`：第六次会话的记录。D148 到 D157：之前的设计一律不延续，以参考图为纲领；左 component、中 Router、右 Workers；Workers 用层级导航和放大，不要 tab；第一版定为参考设计（D156），画的时候自己定的细节（D157）；末尾「对 PRD 的改动」。
- `assets/brainstorm-6-reference.html`、`.png`：brainstorm-6 的参考设计（D156），浏览器直接打开。视觉的出处；布局和交互已被 brainstorm-7 的画布和 `ui/` 取代，两者不一致时以画布为准。
- `design/`：参考设计的源文件：`v1/` 是工作页（`page.html`、`style.css`、`app.js`），`shared/` 是假数据（`data.js`，故事的时刻三）和模拟（`model.js`）。`python3 build.py v1` 拼成一个自带全部 CSS、JS 的页面，输出到 `design/dist/`（不进仓库）。
- `brainstorm-7.md`：第七次会话的记录（进行中）。D158 起：改用 Design 类型的画布；首页；收起成窄条；`title ⌄` 移到中间栏；放大时 Worker 的 session 在中间。第二轮 D165 到 D169：Workers 栏一个宽度；左栏头部是只有图标的面包屑；窄条只有当前位置的图标；窄条上 hover 浮出；界面文档放在 `ui/`。
- `design/canvas/project/`：brainstorm-7 的画布（https://claude.ai/artifact/KYrUTwrL1VMgYBdVkN4QGz ）的源文件，Artifact Design 类型的格式：`canvas.json` 是画框的位置，`coord.css` 是共用样式，`Work.dc.html` 是能点的工作页，别的页面画框 import 它。brainstorm-10 起 Thread 也在这里画（`coord.css`「Thread」一节，类名带 `th-`），最下面「记录」一排是从 Thread 画布原样搬来的几框，引用 `thread.css`。改了就把改动的文件发布到同一个 url，`root` 是 `design/canvas`。
- `brainstorm-8.md`：第八次会话的记录（已结束）。Thread 上有几种东西、原来的画法矛盾在哪；D170 到 D173：一块按真实的先后画（一批 → 动作 → 回复），Worker 的动作每个一行、开和发话分开，其余工具调用合成一行，一批要看得出是一组；D174 到 D178：选 A，图标和文案（创建、发给、来自），折叠模式；D179：名字前是 state 图标，头部加开关；D180 到 D184：状态图标，idle 虚线圆、archived 实心灰圆，Task 换成圆角方形（submitted 和 todo 一样），另留一套 Task 不带图标的画法作参考。末尾「这一轮的结论」写明下一轮继承什么。第一轮提交时编号是 D165 到 D168，和 brainstorm-7 撞了，已改。
- `design/thread/project/`：brainstorm-8 的画布（https://claude.ai/artifact/6yBDPfh6Vj1zzr6aVetD3k ）的源文件：`thread.css` 是共用样式；`Main` 是 A（能点，展开和折叠），`Folded` import 它、从折叠开始，`Icons` 是 idle 和 archived 图标的对照，`Shapes` 是 Worker 和 Task 的图标，`TaskAlt` 是 Task 的两套画法，`Lifeline` 是没选的 C，`Follow` 是往上翻了之后的「有新内容」提示（brainstorm-9 之后加的）。**brainstorm-10 起冻结**（D256）：几框都搬到了上面的画布，这里留作 brainstorm-8 的记录，不再改、不再发布。
- `ui/`：**每一页画成了什么样**，一页一份，引用画布上的画框（Deck 是 `04-deck.md`，用自己的画布）；`ui/README.md` 有画框和文档的对照、还没画的。界面的细节和 PRD 不一致时以它和画布为准。改了画布，同一个提交里改它。
- `brainstorm-9.md`：第九次会话的记录（已结束）。逐条消化两份反思笔记的 25 个条目，D185 到 D208；末尾「这一轮的结论」有改了名的词、对既有文档的改动、按建议写而用户没有另外表态的几处。
- `tech-design-1.md`：第十次会话的记录（进行中）。实测的结果、现有代码里会改变设计的事实、工具定下的几条、六轮 review 采纳和没采纳的（第 7 到 12 节）、实现报回来的 spec 出入（第 13 节）、用户在 Worker 的 session 里连着谈（第 15 节）、D209 到 D249。**第 9 节之前用的是旧期号**，对照表在第 9 节开头。
- `brainstorm-10.md`：第十一次会话的记录（已结束，和 tech-design-1 并行，编号 D250 到 D265）。过 brainstorm-9 之后画的第一版：Thread 上的 git 事实只在有变化时出现、Task 操作挪到块间（D250 到 D253）；把 Thread 搬到工作页、冻结 Thread 画布（D254 到 D256）；默认 Model、session 的 git 事实、工具调用的卡片（D257 到 D259）；补画新建后空的、Router 停下了、End 和 end 之后、停滞的 Worker（D260 到 D262）；PRD 第 11 节剩下的五问（D263）；放大时的面包屑、琥珀色边框，灰纸是默认关的 tweak（D264、D265，用户在画布上留言要的）。用户中途说之后不用他定，我定的都标着「按建议，用户没有表态」，末尾「这一轮的结论」列着最值得他看的几处。
- `kb/plans/coordinator/`：**Tech Design 在这里**（D209）。`index.md` 是总 plan：分十三期、跨期的关键决策 K1 到 K29、两处要守住的通用性；每期一份 spec；`spikes/` 是实测的脚本和结果。
- `brainstorm-11.md`：第十二次会话的记录（已结束，编号 D266 到 D276）。用户提的纲领「界面就是效率」和一个场景（Worker 交了两版设计稿，用户在答题卡上看不到文件）；把 Artifact 提到第一版：`submit_artifact`、快照、答题卡上推出来的材料、查看器、回复里提到的文件可以点开。只写回了文档，没有画。末尾列着按建议写、用户没有表态的几处。
- `brief-12.md`：brainstorm-12 的议题、用户的原话、整理和开始前确认的六件事。**这一轮的范围比 Coordinator 大**：产品的重心从 Issue 和 Project Management 换成 Project 和 Coordinator，Workbench 让位给新的主界面（开始时叫 Project Space，后来改名 Deck）。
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
- 写法上，`advisor`（原 Leader）是 Worker 下的一个 role，不和 Worker 并列（D50）。
- 第一期的 PRD（原 `plan.md`）已删（2026-11-26，D89）：它按 brainstorm-2 写成，大半已被 brainstorm-3 改掉。旧稿在 git 历史里（`7ec1ecfc` 的 `kb/docs/coordinator/plan.md`）。

## 现在的状态（2026-12-16）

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

每次会话当时的结论按时间排在 `history.md`：早的不少已被后来的改掉，只用来查来由，机制以 `foundation/` 为准。

## 接下来的任务

### Deck 和 Bot

先读 `brainstorm-12.md`「这一轮的结论」「Neon 的 review 之后」和 `kb/plans/2026-12-09-deck/index.md`。Deck 与解耦均已发布。接着做 Bot 时读 [Bot 独立计划](../../plans/2026-12-14-bot.md)。

- **界面设计**：用户选定工作页主题 A（`brainstorm-14.md`、`ui/04-deck.md`），不提供主题切换。常用项目、折叠和断点按 `kb/plans/2026-12-09-deck/deck.md` 的 P4、P5。信号楼主题保留在 `brainstorm-15.md` 和 `ui/04-deck-signal.md`。以后改 Deck 的内容或交互，两张画布都要改。
- **Bot 的机制设计一轮**：要回答的问题在 `foundation/14-bot.md` 末尾。做法照 brainstorm，一次一个议题。
- **`../what-is-vibench.md`**：两个核心的载体换了，多出「发现」。由我起草、用户定稿，草稿在 `brainstorm-12.md` 末尾的「附」里，用户还没有看过。
- **独立的桌面 App**（brainstorm-13，进行中，2026-12-09 用户休息时暂停）：先读 `brainstorm-13.md` 末尾的「停在哪，下次从哪接着」。议题 1 过完了，议题 2 过了「几个窗口」（D393），**下次从议题 2 的「全局快捷键」接着**，然后是菜单栏图标、议题 3 到 8，都过完写 plan。这一轮的做法：一条消息只讲一件事，用他打开 App 时会看到什么来讲，不用实现上的词（议题 1 第一版一次讲了三件，他说没看懂）。议题 1、2、4 过完之后才让 Opus 画 Deck（D384）；D393 之后 Deck 可以照一个页面来画。实现排在 Deck 和 Bot 之后，这一轮不排期。

### Tech Design

先读 `kb/plans/coordinator/index.md` 和 `tech-design-1.md` 第 9 到 12 节。做法是用户定的（2026-12-01，D235 改过）：每一期分别让 Neon 和 Astra review（herdr 里各开一个），主会话汇总、对着代码核实、自己决定采纳什么，**不用每轮和用户确认**；改完在总结里告诉他定了什么、哪几处是读他的意思定的。brief 的写法照 `tmp/2026-11-30-coordinator-tech-design/review5-brief-p11.md`。没做 Tech Design 的几期由主会话自己写，写完同样让这两个 review。

用户对这一轮另有两条长期有效的要求：Claude 暂停只做「此时停下」，不让它伸进别的规则（D233）；只在主设备上做和验，不考虑第二台机器（D234）。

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

**给开发协调者的话**（用户 2026-12-03）：协调者已经交接出去，不用 herdr 直接发。要它知道或去做的事统一写进 `tmp/2026-12-02-orca-research/relay-to-dev.md`，一件事一个二级标题，按时间往下加，由用户转。之前发过的在 `relay-to-backend.md`，不再往那里加。

派 reviewer 用 `tmp/2026-11-30-coordinator-tech-design/scripts/start-reviewer.sh <名字> <neon|astra> <brief> <报告>`，等它做完用 herdr skill 的 `wait-settled.sh`。

三份勘察报告和各轮 review 的报告在 `tmp/2026-11-30-coordinator-tech-design/`（不进仓库），没有了就对着代码重新查。

### 和 Orca 的对比：讨论和决定

**第二轮结束了（2026-12-03）。** 先读 `vs-orca/README.md`：「已经从这里拿走的」列着各轮定的 D 编号（D279 到 D297），末尾一段写着各份「要讨论的」停在哪。没有还等用户回答的。以后再拿出来的：

- `01` 的两种模式（Worker 明确报告还是回合结束就叫醒）：用户暂不参考 Orca。第 8 期走查有了「叫醒来自做了一半、只回一句的回合」的数，再拿出来，八问在 `01` 末尾。
- `03` 的「以什么为中心」：暂缓（用户），不把 Question 挂到 Task 上；Task 多了 notes 之后在界面上怎么呈现，以后整理界面时一起想。
- `04` 第 6 条（Look around）和 Bot 的记忆分层：留给 long running（D289）。
- 有新的 Orca 版本或新问题时，照 brainstorm 的做法一条一条和用户过，定了的写成 D 编号记进 `tech-design-1.md`，写回 `foundation/`、`prd.md`、spec，给开发的话写进 `relay-to-dev.md`。

### Artifact：Tech Design 和画布

先读 `brainstorm-11.md`。两件事，先做哪件由用户定：

- **Tech Design**：在 `kb/plans/coordinator/` 加一期，排在第 12 期之前（`index.md`「分期」下面留了说明，期号还没定）。要定的列在 `brainstorm-11.md`「留下的」。它要在第 6 期的 `worker.call`、`worker.turn_end` 和第 11 期的读模型上加东西，都是往上加，不改已经做了的。
- **画布**：要画的列在 `ui/README.md`「还没画的」第一条。画之前先和用户过一遍 `brainstorm-11.md` 末尾列的四处。

### 和用户过一遍 brainstorm-10 里我定的

用户休息前说不用他定，议题 5 到 8 都是我定的。等他回来，先给他看 `brainstorm-10.md`「这一轮的结论」里列的四处（默认 Model、Router 停下了的错误放在哪、end 之后 Worker 的 state、首页不能直接答），再请他在画布上走一遍 ⑤ 到 ⑨。按意见改画布，同一个提交里改 `ui/`。

### brainstorm-7：在画布上迭代

先读 `brainstorm-7.md` 和 `ui/README.md`。改画布就改 `design/canvas/project/` 里的文件，发布到同一个 url；需要单独看的交互另做一张画框；同一个提交里改 `ui/` 里对应的那一份。

### 在参考设计上迭代，补其他页面

用户要接着迭代这一版，并补其他页面的细节（2026-11-26）。首页已在 brainstorm-7 画了，现在在画布上做。

- **先读** `ui/README.md`、`brainstorm-7.md`、`prd.md` 5.4 到 5.8，打开画布。视觉的出处是 `brainstorm-6.md`（D156、D157）和 `assets/brainstorm-6-reference.html`；三张参考图在 `tmp/2026-11-26-coordinator-ui-r3/refs/`（不进仓库），各画了什么见 `brief-6.md`。
- 新页面画在画布上（`design/canvas/project/`），和 `Work.dc.html` 共用假数据。`design/v1/` 是 brainstorm-6 的原稿，不再改。稿子由主会话自己画，不交给 subagent。
- PRD 里有、还没画的列在 `ui/README.md`「还没画的」，必须有的页面都画了，剩下手机一轮和几个小交互。先做哪个由用户定。
- **不参考之前的设计**：不打开 `assets/brainstorm-5-reference-b.*`、`brief-5.md` 的风格描述、`tmp/2026-11-26-coordinator-ui-r2/`，也不参考 `apps/web` 的样式和部件。

### 之后再排的

- Router 和 Worker 的工具的 schema（有哪几组见 `foundation/04-mcp.md`）；各角色的提示词，依据是 `prd.md` 5.9。
- 标「未核实」的几处实测，清单在 `prd.md` 第 12 节。挡着 Tech Design 的几项已经测掉（`tech-design-1.md`），剩下的大多要有提示词之后才测得了。
- 消化 `research-automations-and-fleet.md`：做法照 brainstorm-9，一条一条和用户讨论，结果分融入、备选、否决，做完移进 `archive/`。
- 验证用真实的项目和任务：用户之后会给一个目录，在那里按提示词开一次 Coordinator 的对话来测（D134）。

### 其他几个可选任务

不要读，除非明确让你读
- [A1 拿真实的协调记录对一遍接口](next-a1.md)
- [A2 Router 试验台](next-a2.md)
- [A3 Server 勘察](next-a3.md)

