# Coordinator 设计

开始任何工作前先读[我认为什么是 vibench](../what-is-vibench.md)，把握产品定义和核心，再和用户一起设计。每次会话都在此目录留记录，从 brainstorm-1 开始。

## 术语用英文

讨论和写文档时，系统里的概念、字段、状态的取值一律优先用英文原文（Proposal、Task 的 status `submitted`），需要时在后面补中文（「Proposal（提议）」），不要只写中文译名。只写中文很难把概念讨论清楚（用户 2026-11-26）。定下来的英文术语在 `foundation/00-terms.md`。

## 两个改过名的词

brainstorm-9 改了两个词（2026-11-30）。`foundation/`、`prd.md`、`ui/` 和两张画布已经用新的；brainstorm-1 到 8 的记录、`history.md` 里 brainstorm-9 之前的各段还是旧的，读的时候对应过来。画布上 Worker 的名字也换了一套（`lead` → `search-split`、`exec-a` → `search-index` 等），早先的记录里提到的是旧名字：

| 原来 | 现在 |
|---|---|
| `leader` role、Leader | `advisor` 给 Router 答疑，只读项目，可以同时有几个 |
| Purpose | `charter`：负责什么、不能碰什么、什么算做完，第一行一句话。**2026-12-03 又去掉了**（D282）：Worker 只有名字和 role，工作写在 Task 和 Router 的话里 |

- 写法上，`advisor`（原 Leader）是 Worker 下的一个 role，不和 Worker 并列（D50）。

## 文件

- `foundation/`：**Coordinator 设计的基石，和别的文档不一致时以它为准。** brainstorm-3 的产出，brainstorm-4 改过八处，brainstorm-9 改了十二份（清单在 `brainstorm-9.md` 末尾）。`01-overview.md` 里有六条设计的纲领（第六条「界面就是效率」是 brainstorm-11 加的），做任何设计前先对一遍。一个议题一份：
  - `00-terms.md`：术语表。
  - 系统架构：`01-overview.md`（全景、谁做什么、设计的纲领）、`02-modules.md`（模块拆分）、`03-sessions.md`（会话包）、`04-mcp.md`（MCP 端口）、`05-composer.md`（Composer）、`06-workspace.md`（工作区）。
  - 数据模型：`07-coordinator-worker.md`（Coordinator、Worker 和 session）、`08-thread.md`（Thread 的 entry、短 ID、Question）、`09-task.md`（Task）、`10-components.md`（六个 component：Status、Tasks、Decisions、Flags、Questions、Artifacts）。
  - 数据流：`11-main-loop.md`（主循环、Worker 在回合中、`@名字`）、`12-sessions-clock-faults.md`（换 session 和简报、五种时钟、故障）。
  - Deck 和 Bot（brainstorm-12 加的，Deck 已上线，Bot 待设计）：`13-deck.md`（主界面：对象和关系、轻的 Issue、三栏、开工、导航）、`14-bot.md`（每个 Project 的长期 Agent：Trigger、Routine、Inbox、conversation，机制没定的清单在末尾）。

- `prd.md`：**Coordinator 的 PRD，brainstorm-4 的产出，第一版定稿；brainstorm-5 到 8 改过界面的部分，brainstorm-9 改了机制的部分（5.2、5.3、5.9 重写）。** 界面设计的 brief、Tech Design 的输入、验收标准的出处。只写用户看到什么、能做什么，机制链到 `foundation/`。5.9「各角色的工作方式」是写提示词的依据，第 11 节是留给界面设计的问题。
- `ui/`：**每一页画成了什么样**，一页一份，引用画布上的画框（Deck 是 `04-deck.md`，用自己的画布）；`ui/README.md` 有画框和文档的对照、还没画的。界面的细节和 PRD 不一致时以它和画布为准。改了画布，同一个提交里改它。
- `kb/plans/coordinator/`：**Tech Design 在这里**（D209）。`index.md` 是总 plan：分十三期、跨期的关键决策 K1 到 K29、两处要守住的通用性；每期一份 spec；`spikes/` 是实测的脚本和结果。

查 brief、决定、调研或真实项目回顾，以及改画布前，先看[文件索引](design-index.md#文件)。`design/thread/project/` 自 D256 冻结，不再改动或发布，Thread 改在 `design/canvas/project/` 画。加功能或改方向前先看 `alternatives.md`，其中备选不算当前设计。`archive/` 不再更新。设计迭代禁用的旧稿见下文。

## 现在的状态（2026-12-16）

接续设计前查[机制变更](design-index.md#机制变更)，含 Decision、规划、配置、接管、界面分流、短 ID、时钟、Deck、D298–D306 与 D420。发布状态以各条记录日期为界。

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

接着做前先查 [Tech Design 进展与交接](design-index.md#tech-design-进展与交接)，包括未处理的第 21 条、实现反馈、给开发协调者的交接方式、reviewer 命令与报告。先看 `tmp/2026-12-01-coordinator-backend/relay-to-design.md` 有没有新增反馈。

**给开发协调者的话**（用户 2026-12-03）：协调者已经交接出去，不用 herdr 直接发。要它知道或去做的事统一写进 `tmp/2026-12-02-orca-research/relay-to-dev.md`，一件事一个二级标题，按时间往下加，由用户转。之前发过的在 `relay-to-backend.md`，不再往那里加。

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
