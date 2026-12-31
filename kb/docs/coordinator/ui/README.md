---
created: 2026-11-27
updated: 2026-12-16
tags:
  - coordinator
  - ui
---

# Coordinator 的界面

一页一份，写 Coordinator 的界面画成了什么样：每一栏有什么，各种状态下怎么变，点了、hover 时怎样。每一节都标出画在画布的哪一框。

- **画布**：https://claude.ai/artifact/KYrUTwrL1VMgYBdVkN4QGz 。源文件在 `../design/canvas/project/`，怎么改、怎么发布见 `../AGENTS.md`。
- **Thread 的画布**：https://claude.ai/artifact/6yBDPfh6Vj1zzr6aVetD3k 。源文件在 `../design/thread/project/`，brainstorm-8、9 时只画中间栏的 Thread。**brainstorm-10 起冻结**（D256）：它的几框都搬到了上面的画布，Thread 只在工作页的画布上改。
- **Deck 的画布**：https://claude.ai/artifact/HJNSKBmby4aRzcRc8xZ4Dk 。源文件在 `../design/deck/`，画框的表在 `04-deck.md`。Deck 和工作页共用 `coord.css`（复制过去的），改了工作页画布的 `coord.css` 要不要同步到 Deck 看情况。
- **Deck 信号楼主题的画布**：https://claude.ai/artifact/LwRwBJXPVogpVA2Gp8uxxs 。源文件在 `../design/deck-signal/`，画框的表在 `04-deck-signal.md`。Deck 的第二个主题（D406），用 Web 的配色，内容和交互跟着 `04-deck.md`。
- **和别的文档的分工**：`../prd.md` 写必须有什么，是需求的出处；这里写画成了什么样；机制和数据在 `../foundation/`。界面的细节（位置、宽度、哪个按钮在哪）两边不一致时以这里和画布为准，要不要有一样东西以 PRD 为准。
- **为什么这样画**：决定在 `../brainstorm-6.md`（D148 到 D157）、`../brainstorm-7.md`（D158 到 D169）、`../brainstorm-8.md`（D170 起，Thread）和 `../brainstorm-10.md`（D250 起），这里只在要紧处标编号。
- **brainstorm-9 之后**：`../brainstorm-9.md`（D185 到 D208）改了词和规则，`ui/` 的文字和两张画布都已照改（2026-11-30）。Worker 的名字换成了说它管哪一块的，`../prd.md` 第 6 节的故事用同一套名字。工作页的 Thread 在 brainstorm-10 换成了 brainstorm-8 的画法（2026-12-01）。

## 文件

| 文件 | 写什么 |
|---|---|
| `00-layout.md` | 整页：电脑上现在的窄条、原画框的三栏和宽度、各栏的头部、收起成窄条、窄条上的浮窗、栏之间的跳转 |
| `01-home.md` | Coordinator 首页 |
| `02-work.md` | 工作页的左栏（五节，第五节 Artifacts 没有画布）、查看器和在里面审阅文件（没有画布，设计稿见那一节）、中间栏（Thread、组卡和答题面板、输入） |
| `03-workers.md` | Workers 栏：列表、进到一个 Worker、放大 |
| `04-deck.md` | Deck（brainstorm-14 定稿，2026-12-14 上线）：三栏、Project 格子、Issue 的三组和抽屉、输入框和选项、等你处理、总菜单、视觉的规矩；画框的表也在那里。这是工作页主题，内容和交互两个主题共用 |
| `04-deck-signal.md` | Deck 的信号楼主题（brainstorm-15，D406，没有采用）：和工作页主题样子上哪里不同（颜色、灯和方块、间距和形状）、它自己的画框、两个主题怎么用 |

## 画框

| 画框 | 源文件 | 画的是 | 写在 |
|---|---|---|---|
| ① 首页 | `Main.dc.html` | 首页，能点进「Issue 全文搜索」 | `01-home.md` |
| ② 工作页 | `Work.dc.html` | 默认的工作页。别的页面画框都 import 它，只是起始状态不同，每一框都能接着点。Thread 是 brainstorm-8 的画法（D170 起），13:05 到 15:37 共十二块，停在「上次看到这里」（14:52 那一块之前）；最后一块在处理中，下面是 `search-split` 建 T14、T15 的那一行（D251），再下面排着三条。经过：13:16 那一块是你在答题卡上回答 Q1 的气泡（D254）；15:01 起 search-api 等你回答 Q2；15:02 换了 Router 的 session，起是 `in-project`，有 Bash 和 Read 的调用；Worker 消息的行尾有 git 的事实，只在有变化时出现（D250）；15:36 那一批里有一条知会。能点：头部第一个开关隐藏或显示名字前的 state 图标，第二个切折叠，折叠后点一行就地展开；在答题卡上选 Q2 的一项有模拟。属性 `folded`、`hideIcons`、`newBelow` 换起始状态 | `02-work.md` |
| ②c 工作页 · Thread 折叠 | `ThreadFolded.dc.html` | 从折叠开始，名字前的 state 图标关着。旧画法：2026-12-16 起只收调用 | `02-work.md`「展开和折叠」 |
| ②d 工作页 · 往上翻了，有新内容 | `ThreadFollow.dc.html` | 停在「上次看到这里」，「有新内容」在「等你回答」条上方（D253）；点了滚到底 | `02-work.md`「跟随」 |
| ②b 工作页 · 进到一个 Worker | `WorkerOpen.dc.html` | Workers 栏进到 search-api 的 session：顶部 `charter` 的第一行能展开（D282 之后不要了，画布没改），回复下面是 git 的事实 | `03-workers.md` |
| ③ Workers 放大 | `Max.dc.html` | search-api 的 session 在中间栏 | `03-workers.md` |
| ④ 左栏和 Workers 栏收起 | `Rails.dc.html` | 两栏都是窄条 | `00-layout.md` |
| ⑤ 新建后空的 Coordinator | `Empty.dc.html` | 首页新建、选了项目之后：还没有 `title`，中间说现在能做什么，左栏、Workers 栏各一行灰字（D260）。属性 `coord` 是 `new` | `02-work.md`「新建后空的」 |
| ⑥ 工作页 · Router 停下了 | `Halted.dc.html` | 15:38 那一批送了三次都没有回复：那一块里是系统的三步，输入框上面一条「Router 停下了」和「换一条 session 再试」，点了接着处理（D261）。属性 `halted` | `02-work.md`「Router 停下了」 |
| ⑦ 工作页 · End 的确认 | `EndConfirm.dc.html` | `title ⌄` 里点了 End：写明哪几个 Worker 在工作、会被停下；点 End 就是 ⑧（D262）。属性 `endConfirm` | `02-work.md`「End 和 end 之后」 |
| ⑧ 工作页 · end 之后只读 | `Ended.dc.html` | 15:40 处理中的时候 end 了：Thread 上看得出停在哪，输入框换成「已经 end，只能看」和 Reopen，答题卡不能答，session 不能说话（D262）。属性 `ended` | `02-work.md`「End 和 end 之后」、`03-workers.md` |
| ⑨ 工作页 · 停滞的 Worker | `Stalled.dc.html` | fts5-check 的 ssh 15 分钟没有输出：列表上「停滞」和琥珀色的时间，停滞的提醒排在「排着」里。属性 `stalled` | `02-work.md`「停滞的 Worker」、`03-workers.md` |
| 收起时 hover 的浮窗 | `Hover.dc.html` | 两栏都收起，左边 Tasks、右边 search-api 的浮窗固定开着；属性里能换 | `00-layout.md` |
| 新建：选项目和「高级」 | `New.dc.html` | 首页点了「新建 Coordinator」，选项目的菜单开着，「高级」展开：Router 的模式、Worker 中途通知和 Worker 互发消息。属性 `advanced` 关掉是收着的样子 | `01-home.md` |
| 栏头部的几种样子 | `Heads.dc.html` | 三栏头部在各个状态下的样子，静态 | `00-layout.md` |
| 点开的菜单和卡片 | `Popovers.dc.html` | `title ⌄` 的菜单（刚换了 Router 的模式）、Worker 的 ⋯、Thread 一行的卡片（行尾只有「有未提交的改动」，卡片里是全部的 git 事实）、工具调用那一行的卡片（`in-project` 的 Bash、Read，每个调用带返回的大概，D259）、`doing` 和 `done` 的 Task 卡片（`done` 的写着谁认可的）、不挡路的 Flag 卡片、hover 时的时间，静态 | `02-work.md`、`03-workers.md` |

画布最下面一排「记录」是 brainstorm-8 时 Thread 画布上的几框，原样搬来（D256），静态，不再改：

| 画框 | 源文件 | 画的是 | 写在 |
|---|---|---|---|
| idle 和 archived 的图标 | `Icons.dc.html` | idle、archived 和 `todo` 共用空心圆的问题，archived 在圆里的三种画法（各放进一排 state、「已归档」那一组、回复里），定下的 idle 虚线圆 | `00-layout.md`「状态图标」 |
| Worker 和 Task 的图标 | `Shapes.dc.html` | Task 换成圆角方形：定下的样子、没用上的两种 submitted、遮住文字的对照、两种图标挨在一起的三处、全套和规矩 | `00-layout.md`「状态图标」 |
| Task 的两套画法 | `TaskAlt.dc.html` | 方形和留作参考的第二套（不带图标，只有三种样子），并排放进左栏 Tasks 节、Workers 栏、Task 卡片 | `00-layout.md`「状态图标」 |
| C · Router 的生命线 | `Lifeline.dc.html` | 第一轮没选的一版，留作对照。只换过名字，经过还是 brainstorm-9 之前的（`F1`、停滞） | `../brainstorm-8.md` |

这四框引用 `thread.css`（Thread 画布的样式，原样搬来）；工作页用的 Thread 样式在 `coord.css`「Thread」一节。Thread 画布上的 A · 展开、A · 折叠、A · 往上翻了，有新内容，在这张画布上就是 ②、②c、②d。

引用画框写它的标题，后面括号里带源文件名，比如「画框 ③ Workers 放大（`Max.dc.html`）」。每一框都有深色的开关（画框的属性 `dark`）。

画框里只有「Issue 全文搜索」有完整的假数据（故事的时刻三，15:40），点别的 Coordinator 出一条提示。

## 写法

- 写人看到什么、能做什么。宽度、个数这些数照画布写。
- 定了但画布上没画的，写明「没画」。
- 改了画布，同一个提交里改这里；加了画框，在上面的表里加一行。

## 还没画的

- 成组提问和答题面板（D301 到 D303，`kb/plans/2026-12-04-coordinator-questions-and-models/grouped-questions.md`，写在 `02-work.md`「组卡和答题面板」「底部」）：Thread 里的组卡（每题一行、「去回答」）、答题面板（逐题展开、收起的行、跳过、进度和提交、提交前的提示）、「等你回答」条每组一行、提交之后的回答气泡「回答 Q1–Q3」、首页「等你处理」每组一条、Worker 的 session 里的组卡和面板（放大时）。画布上还是每题一张答题卡、点 option 就发出的旧画法
- 选模型（D304，`kb/plans/2026-12-04-coordinator-questions-and-models/model-picker.md`，写在 `02-work.md`「新建后空的」和 `title ⌄` 的菜单）：⑤ 新建后空的页面输入框上方那一行、「按 role 分别选」展开的小表、`title ⌄` 菜单里的「模型」一节和灰字说明、选的模型在这台设备上用不了时的标红
- 中间栏头部下面没到点的提醒的信息条（D296，`02-work.md`「头部」）
- Task 的 notes（D292 到 D294，`../tech-design-1.md` 第 22 节）：左栏 Task 第二行换成最新一条 note、写明谁写的；Task 卡片上的 notes；Worker 的 session 顶部手上 Task 的小条（每个没结束的 Task 一条，带最新一条 note）
- 拖竖线改宽度、`@名字` 的候选、改名、附件的缩略图
- Router 出错、系统还在重送或换 session 时（停下之前）的样子：只写在 `02-work.md`「Router 停下了」
- 能点的画框里，点一行不会浮出卡片（卡片画在「点开的菜单和卡片」）
- 折叠的「记住上次的选择」
- 手机（PRD 5.4「手机」，另做一轮）
- 归档的 Worker 的输入框和「重新启用它并发送」的确认（D244）：画布上归档的还是没有输入框
- 去掉 `charter`（D282，2026-12-03）：session 顶部那一行和它的 ⌄ 展开、Worker 的悬浮卡里那一行都拿掉；Workers 列表第二行最后的兜底改成 Router 最近一次发给它的话的开头（`03-workers.md`）。画布上的 `charter` 文字还在
- Artifact（brainstorm-11，D266 到 D276，`prd.md` 5.4「查看器」、5.5、5.6、5.7）：2026-12-08 没画画布，照 `kb/plans/coordinator/artifacts-ui.md` 直接做了，样子写在 `02-work.md`：左栏第五节 Artifacts（行、按时间／按类型、同一文件之前交的）、查看器（复用 Issue 的那一个，头部三行、一组里切换、各种类型）、Worker 回复那一行**下面**的标签、答题面板的「参考文件」一行、文字里能点的 `A3`、附件方块点开。画布上都还没有，补画时照实现画。这一轮没做的（plan「不做的事」）：回复里提到的文件、Worker 的 session 里回合下面的标签、`done` 的 Task 上的证据、查看器头部的「在 Thread 里看」、窄条上的图标。`00-layout.md` 里写的「四个 component」是画布现在的样子
- [Worker 会话](03-workers.md)在输入框上方显示首次提示、管理状态、接管和两种交回。Thread 展示未接管时的消息及收件人、接管和交回记录。旧的「开始直接谈」记录保留。

brainstorm-9 之后的（2026-11-30 画完，留下的几处）：

- **有完整上下文的 Worker 的缓存过期**：故事里原来是 search-split 的 session 顶部写着「缓存已过期」，brainstorm-10 让它在 15:38 换到了第 2 条 session（session 里那条分界就是换的地方），画布上没有缓存过期、还没换的例子了。
- **`Q2` 等久了再通知你一次**（Question 的时钟，Autopilot 关着时）：只是一条通知，不进 Thread、不叫醒 Router，画布上没有画它的地方。等了多久照常写在首页、「等你回答」条和 Workers 列表上。
