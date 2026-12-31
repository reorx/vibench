---
title: 派第一件活
summary: 怎么跟 Coordinator 说，它干活时你看到什么，它问你时怎么答，离开再回来怎么接上
order: 3
group: 上手
---

<!-- 意图：读者走完了设置向导（第 6 步已经跑过一次 Coordinator），现在要派一件真的活。只讲用户看到什么、点什么；为什么这样设计链到「它是怎么运转的」。界面上的词用显示名，左栏的分区名是英文（Status、Flags、Questions、Tasks、Decisions、Artifacts），照写。 -->

<!-- 意图：开头一句话说这页回答什么。 -->
从首页一句话开工，到它干完收尾，这页告诉你每一步会在哪里看到什么、要做什么。

## 一句话开工

<!-- 意图：开工就是在首页写一句话。说清楚写什么样的话效果好：说目标和你在意的地方，不用拆步骤。 -->
<!-- 事实：首页（Deck）的开工框提示「写一句话，回车开一个 Coordinator」；按钮「开工 ↵」；「记成 Issue ⌘↵」是另一回事，只记下来不开工（facts: U-deck-1） -->
<!-- 事实：没选 Project 时提示「写一句话，回车开一个 Coordinator（先选 Project）」；按钮「选 Project」，下拉标题「开在哪个 Project 里」（apps/web/src/features/deck/StartComposer.tsx:48,52,167） -->
<!-- 事实：选 Coordinator 用的模型：开工框的「选项」→「模型」（facts: U-deck-2） -->
<!-- 事实：Coordinator 默认看不到你的项目；要它自己读代码，开工框「高级」里选「可以读项目」（facts: H3） -->
打开首页（Deck），在开工框里先点「选 Project」选定项目，写一句话说明你要做的事，回车或点「开工 ↵」就会开起一个 Coordinator。旁边的「记成 Issue ⌘↵」是另一回事——只把想法先记下来，不会马上开工。

开工时不用替它拆步骤，说清楚目标、约束和你真正在意的地方就好。

开工框里点「选项」可以指定这次 Coordinator 用什么「模型」，也可以把「读项目」改成「可以读」（Coordinator 默认不直接读项目文件）。平时一般不用动，直接开工就行。

## 它会怎么做

<!-- 意图：让读者对接下来几分钟有预期：它不会马上改代码，常常先出方案、或先问你。只讲看得到的，机制链到 how-it-works。 -->
<!-- 事实：工作页三栏：左边 Status、Flags、Tasks、Decisions、Artifacts；中间是你和 Coordinator 的对话（时间线）；右边 Workers。手机上默认显示时间线，顶部有「进展」条，右上角「查看全局」打开左栏面板（ThreadColumn.tsx:487-550、MobileWork.tsx:20-167） -->
<!-- 事实：需求没定的，Coordinator 先派一个 Worker 出方案，再来问你；能并行的拆成几个 Task 派给不同的 Worker（foundation 01-overview.md「谁做什么」） -->
<!-- 事实：每个 Worker 按角色用各自的模型，角色和模型见设置向导第 3 步（facts: H4、U-roles） -->
进了工作页，桌面端分成三栏：

- **左栏**：单独记着这件事的结构化信息，最多包含 `Status`、`Flags`、`Questions`、`Tasks`、`Artifacts`、`Decisions` 六个面板（`Status` 在最前、`Decisions` 在最后，有未关闭的 Flag 时 `Flags` 排在第二，有了提问才有 `Questions`）。
- **中间**：时间线，按先后记着你说的话、Coordinator 做的每个动作，以及 Worker 交回来的结果。
- **右栏**：`Workers`，列出正在干活或待命的各个 Worker。

左、中、右三栏每个面板和按钮的完整说明，见[Coordinator 界面](coordinator-ui.md)。

手机上默认显示中间的时间线，顶部有「进展」条，点右上角「查看全局」可打开左栏面板。

Coordinator 不会一上来就改代码。需求还没定清楚的事，它会先派规划角色的 Worker 出方案，整理好问题来问你；定下之后，把能并行的活拆成几个 Task，分给不同角色的 Worker 同时推进，每个 Worker 按角色用设置向导第 3 步排好的模型。想了解它为什么这样分工，看[它是怎么运转的](how-it-works.md)。

## 它问你时

<!-- 意图：这是用户最常做的事，写清楚在哪里收到、怎么答、答错了怎么办。 -->
<!-- 事实：要你定的事攒成一组题。首页「等你处理」里出现；时间线上是「Coordinator 问了 {N} 个问题」+「去回答」；输入框上方写「等你回答」（facts: U-deck-3、U-answer） -->
<!-- 事实：答题面板：方案、设计稿摆在题目旁边；选了不会马上发出；按钮「跳过这题」「核对答案」「提交」；还有题没答就提交，Coordinator 会看到「没回答」（facts: U-answer） -->
<!-- 事实：手机上会收到通知，点开就能答（链到 phone.md；facts: U-phone-1） -->
需要你定夺的事会攒成一组题一起发过来。你会在这三个地方看到：首页的「等你处理」、时间线上的「Coordinator 问了 N 个问题」（带「去回答」按钮），以及输入框上方的提问条。提问条在 Coordinator 自己提问时显示「Coordinator 问：」或「Coordinator 问了 N 个问题：」加第一题；代某个 Worker 提问时，开头显示那个 Worker 的名字。在手机上配对并在「通知」页点「开启系统通知」后，手机也会收到通知；iPhone 需使用主屏幕 App，见[在手机上用](phone.md)。Mac 上只要开着 Vibench 的页面，也会弹通知、响一声，见[通知和提示音](notifications.md)。

点「去回答」打开答题面板：相关的方案和设计稿就摆在题目旁边，边看边想。选中选项不会马上发出，可以逐题答完，拿不准的可以先点「跳过这题」（提交后 Coordinator 会看到「没回答」）。选完或跳过最后一题会自动进入核对页并出现「提交」，中途想提前看核对页也可以点「核对答案」，核对无误后点「提交」。如果有整段补充意见，也可以直接在输入框里说。

## 它请你审阅文件时

<!-- 事实：见 coordinator-ui.md「审阅文件」 -->
方案、设计稿这类要你同意才往下做的文件，Coordinator 会请你审阅。从首页的「等你处理」、时间线上的审阅卡片（例如「请你批准 1 份方案」）、输入框上方的「需要你审阅」或手机通知，都能打开。

看完以后选一个：同意就点「LGTM」；想改就点「写意见」，Markdown 文件还可以选中一段正文，只针对那一段写；现在没空看就点「搁置」，等它的工作会先停着，别的照常进行。选好后点「Send」才会发给 Coordinator；一次请你看几个文件时，可以逐份处理完再一次发。详见[Coordinator 界面 · 审阅文件](coordinator-ui.md#审阅文件)。

## 想插手某个 Worker

<!-- 意图：用户不只能通过 Coordinator 说话，也能直接找干活的那个。 -->
<!-- 事实：消息开头的 @ 列出 Worker，选中后发给它；「对 Coordinator 说，或用 @名字 对某个 Worker 说」只是读屏名称，界面上看不到（ThreadColumn.tsx） -->
<!-- 事实：点开右栏的 Worker 能看它的会话；「接管」后它只听你的，Coordinator 看不到这段对话；聊完「交回」，可以选「写总结再交回」或「直接交回」（facts: U-takeover） -->
平时只跟 Coordinator 对话就行；想直接找干活的那个 Worker，有两种办法：

- **在输入框里 `@` 它**：在消息开头输入 `@`，从列出的 Worker 里选一个，后面写的话就会直接发给它。
- **接管它的会话**：在右栏点开那个 Worker 看它的会话，点「接管」。接管期间它只听你的，页面会提示「你已接管，Coordinator 看不到这段对话」。聊完点「交回」：选「写总结再交回」，Coordinator 才知道你们刚才聊了什么；不需要它知道就选「直接交回」。

## 离开再回来

<!-- 意图：一件活常常跨几个小时、几天。回来时不用翻记录。 -->
<!-- 事实：Recap：总结你上次发消息之后的事；Overview：看所有工作现在各到哪了、在等谁；窄屏收进「命令」菜单；也可以在输入框发 /recap、/overview（facts: U-recap） -->
<!-- 事实：Coordinator 的对话长了会换一条新会话接着做，进度不丢（facts: H5；链到 how-it-works.md） -->
<!-- 事实：安静太久的会话会先释放进程，你再说话时自动恢复，可能要多等几秒（facts: H7；界面上没有专门的字样，按现象写，不用「空闲释放」这个词） -->
一件事常常跨几个小时甚至几天。回来时不用从头翻记录：点 **Recap**，它会把你上次发消息之后发生的事整理成一页；想看所有工作现在各到哪了、在等谁，点 **Overview**。窄屏下这两个按钮收在「命令」菜单里，也可以直接在输入框里发 `/recap` 或 `/overview`。

对话长了，Coordinator 会自动换一条新会话接着做，进度不丢（原理见[它是怎么运转的](how-it-works.md#进度记在对话外面)）。如果隔了很久回来发消息，第一句回复可能慢几秒——安静太久的会话会先停掉进程省资源，你再说话时自动恢复，详见术语表[会话自己停了](glossary.md#会话自己停了)。

## 换模型、改规矩

<!-- 意图：配置不用自己去改文件，跟 Coordinator 说就行。G2 的提醒放这里。 -->
<!-- 贯穿：G2 -->
<!-- 事实：每个角色用什么模型写在 ~/.agents/coordinator.yaml（项目里的 .agents/coordinator.yaml 整份替换它）；直接跟 Coordinator 说，它会派 Worker 去改（facts: P1b、U-defaults-1） -->
<!-- 事实：配置在会话开始时定下，改了只影响之后新开的会话（AGENTS.md「Agent 配置按会话快照」） -->
<!-- 事实：内置配置里 Coordinator 默认用 Claude（facts: G2-default） -->
每个角色用什么模型写在 `~/.agents/coordinator.yaml` 里；如果项目里有 `.agents/coordinator.yaml`，会整份替换它。想换某个角色的模型，或者改文件里写的规矩（Guidelines），不用自己编辑文件，直接跟 Coordinator 说，它会派 Worker 去改。模型在会话开始时定下，改完只影响之后新开的会话。

<!-- 事实：写法是 [agent/]model[:effort]（packages/prompts/src/coordinator/model-text.ts）；Pi 的模型只认 pi/ 开头的写法（preference/resolve.ts）；几家服务商同名时这一条用不上（preference/pi-names.ts 的 ambiguous_provider） -->
<!-- 事实：斜线后面写 effort 不认，更新时旧写法自动换成冒号（model-text.ts 的 toColon） -->
模型的写法是 `模型:effort`，需要指定用哪一家时在前面加 `claude/`、`codex/` 或 `agy/`。**用 Pi 的模型必须以 `pi/` 开头**：

| 写法 | 指什么 |
|---|---|
| `opus:high` | Claude Code、Codex、Antigravity 里叫 opus 的模型，effort 为 high |
| `codex/sol:high` | 指定用 Codex 的 sol |
| `pi/opus:high` | Pi 里的 opus |
| `pi/anthropic/opus:high` | Pi 里 anthropic 这家服务商的 opus |

Pi 里有几家服务商都提供同一个名字时，要像最后一行那样写上服务商，否则这一条用不上。effort 写在冒号后面，写成 `opus/high` 不认；以前按斜线写的配置在更新时会自动改成冒号，提交进项目的那份记得提交。

<!-- 事实：只管一个 Coordinator 的规矩由它自己记下，不改文件，1.5.0 起（kb/plans/2026-12-24-autopilot/guidelines.md） -->
只想给眼前这个 Coordinator 定规矩，也直接说，比如「以后这个 Coordinator 里，界面改动先给我看截图」。它会记下来照着做，不改配置文件，别的 Coordinator 不受影响。记下的几条可以在[标题菜单](coordinator-ui.md#顶栏与标题菜单)里查看、修改和去掉。

内置配置里 Coordinator 默认用 Claude；如果你想把 Coordinator 自己换到别家，记得先看[为什么 Coordinator 优先用 Claude](how-it-works.md#为什么-coordinator-优先用-claude)。

## 做完了

<!-- 意图：告诉读者一件事怎么收尾，以及一个 Coordinator 能跟多久。 -->
<!-- 事实：标题菜单 → End，确认「End 这个 Coordinator？」；结束后只能看，不能说话；Reopen 能接着做（facts: U-end） -->
<!-- 事实：一个 Coordinator 跟着一个目标，可以跨几天（foundation 01-overview.md「定位」） -->
一个 Coordinator 跟着一个目标走，可以跨几天。这件事做完后，点标题菜单里的 **End**，确认「End 这个 Coordinator？」。结束后只能看，不能再说话；以后想接着做，点 **Reopen** 就能恢复。桌面端也可以直接在首页结束它：把鼠标移到对应那一行，点 `⋯` →「结束」。新的目标，回首页开一个新的 Coordinator。
