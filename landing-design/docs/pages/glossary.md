---
title: 术语表
summary: 界面上这个词是什么意思
order: 13
group: 查阅
---

<!-- 意图：读者在界面上看到一个词，来这里查。只收界面上真有的词，按上手时最先碰到的先后排，不按字母。每条一两句：它是什么、你在哪里看到它；容易混的词点出区别。内部字段名、状态取值不上站。 -->
<!-- 贯穿：G5 -->
<!-- 事实：全文只说 Coordinator 和 Worker，不收内部称呼（kb/docs/glossary.md「容易混的词」：用户看得到的文字一律写 Coordinator） -->
<!-- 意图：解释全部重写成用户的话；来源是 kb/docs/glossary.md 和 foundation/00-terms.md，但不照抄。 -->

界面上的词在这里查，按你上手时碰到的先后排。

## 和你对话、替你干活的

### Coordinator
<!-- 事实：你只跟它对话。它把一件事拆成 Task、派给 Worker、盯住进度，要你拿主意时来问你；一个 Coordinator 跟着一个目标走，可以跨几天，做完了结束它（foundation 01-overview.md「定位」；README 开头） -->
<!-- 事实：它本身是一条你订阅的 Claude Code、Codex 或 Antigravity 会话（G1，链到 how-it-works.md） -->
你只跟它对话。它负责把一件事拆成 Task、派给 Worker、盯住进度，要你拿主意时来问你；一个 Coordinator 跟着一个目标走，可以跨几天，做完了结束它。它本身是一条 Claude Code、Codex、Antigravity 或 Pi 的会话，详见[它是怎么运转的](how-it-works.md)。

### Worker
<!-- 事实：Coordinator 为一块活开的一个 Agent，有自己的名字，名字说它在做什么；详述见 coordinator-ui.md（foundation 00-terms.md Worker、name） -->
Coordinator 为一块具体活开的一个 Agent，有自己的名字说明它在做什么，列在工作页右栏的 `Workers` 里。怎么查看它的会话、接管和打断，见[Coordinator 界面 · 右侧栏](coordinator-ui.md#右侧栏workers-列表与会话)。

### 角色
<!-- 事实：Worker 干哪类活：规划、设计、写代码、写界面、验证、杂活等；每个角色可以用不同的模型。中文说明以向导第 3 步的表为准（facts: U-roles） -->
<!-- 事实：角色和模型写在配置文件里，见下面「配置文件」 -->
指 Worker 干哪类活，比如规划（`plan`）、设计（`design`）、写代码（`develop`）、写界面（`ui-develop`）、验证（`verify`）、杂活（`chore`）等，完整列表见[第一次设置第 3 步](setup.md#第-3-步默认配置)。每个角色可以用不同的模型，写在下面说的「配置文件」里。

### harness
<!-- 贯穿：G1 -->
<!-- 事实：Claude Code、Codex、Antigravity 这类 Agent 的命令行程序；Vibench 里每个 Coordinator 和 Worker 都是一条 harness 会话，用你自己的订阅（foundation 01-overview.md「两层」） -->
Claude Code、Codex、Antigravity、Pi 这类 Agent 的命令行程序。Vibench 里每个 Coordinator 和 Worker 都是一条 harness 会话，用你自己的订阅额度或 API Key。

## 一件活里的东西

<!-- 意图：Coordinator 工作页上看到的几样。左栏的分区名是英文：Status、Flags、Questions、Tasks、Decisions、Artifacts；中间的对话没有可见的标题（facts: U-work-1）。词条名用界面上的英文分区名，括号里给中文说法。 -->

### Task
<!-- 事实：能交给 Worker 的一件事，编号 T1、T2……；建好以后内容不改，要改就另建一个；面板与状态详述见 coordinator-ui.md（foundation 00-terms.md Task） -->
能交给 Worker 的一件具体工作，编号 `T1`、`T2`……，建好以后内容不改，要改就另建一个。列表、五种状态和详情页说明见[Coordinator 界面 · Tasks](coordinator-ui.md#tasks任务清单)。

### 提问、答题面板
<!-- 事实：Coordinator 要你定的事，编号 Q1、Q2……，一次攒成一组问；答题面板操作见 coordinator-ui.md（foundation 00-terms.md Question group；D302、D303） -->
Coordinator 要你定夺的事，编号 `Q1`、`Q2`……，会攒成一组一次问完；答题面板是你集中回答这组问题的地方。问过的问题都列在左栏的 `Questions` 里，答完以后也能回来看。提问条和答题面板的用法见[Coordinator 界面 · 提问条与答题面板](coordinator-ui.md#提问条与答题面板)。

### Decision（决定）
<!-- 事实：你在对话里定下、之后要照着做的事，编号 D1、D2……（foundation 00-terms.md Decision；facts: U-work-1） -->
已经定下来、之后要照着做的决定，编号 `D1`、`D2`……，见[Coordinator 界面 · Decisions](coordinator-ui.md#decisions决定)。

### Flag（提请注意的事）
<!-- 事实：Coordinator 觉得你迟早要知道的事，或只有你能做的操作，编号 F1……（foundation 00-terms.md Flag；facts: U-work-1） -->
Coordinator 觉得你迟早要知道的事，或者只能由你动手做的操作，编号 `F1`、`F2`……，挡着工作的会标出来。详情和阻塞显示见[Coordinator 界面 · Flags](coordinator-ui.md#flags提请注意的事)。

### Artifact
<!-- 事实：Worker 交上来给你看的文件，编号带版本如 A3-1，交了就不改，再交是下一版（foundation 00-terms.md Artifact；kb/docs/glossary.md「Coordinator」Artifact 一行） -->
Worker 交上来给你看的文件（方案、报告、设计稿、截图等），编号带版本（如 `A3-1`），交了就不改，再交就是下一版。分组和文件查看器见[Coordinator 界面 · Artifacts](coordinator-ui.md#artifacts交上来的文件)。

### 审阅、LGTM、搁置
<!-- 事实：coordinator-ui.md「审阅文件」；LGTM 是 Looks Good To Me 的缩写 -->
Coordinator 请你看一份文件，等你表态。`LGTM`（Looks Good To Me）表示同意，可以照着做；也可以写意见让它改；「搁置」表示先不看，不算同意，等这份文件的工作会先停着。见[Coordinator 界面 · 审阅文件](coordinator-ui.md#审阅文件)。

### 方案、结果
<!-- 事实：apps/web/src/lib/report-kinds.ts；coordinator-ui.md「Artifacts」「结果页和方案页」 -->
交给你看的文件分两种。方案是还没开始做、等你点头的事；结果是已经做完、给你看的事。一件你能看到效果的 Task 做完，Worker 交的那一页叫结果页：现在有什么不同，哪些没做到、没验到，哪些要你看。见[Coordinator 界面 · 结果页和方案页](coordinator-ui.md#结果页和方案页)。

### Status（现状）
<!-- 事实：这个 Coordinator 的目标、做到哪了、接下来做什么，由 Coordinator 写（foundation 00-terms.md Status；facts: U-work-1） -->
这个 Coordinator 的目标、当前进展和下一步，由 Coordinator 维护，位于左栏最上方。见[Coordinator 界面 · Status](coordinator-ui.md#status现状)。

### 时间线
<!-- 事实：工作页中间那一栏：你说的话、Coordinator 做的每个动作、Worker 交回来的结果，按先后排在一起（foundation 00-terms.md Thread）。界面上没有可见的标题，不用 Thread 这个词（facts: U-work-1） -->
工作页中间那一栏，按先后记着你说的话、Coordinator 做的每个动作，以及 Worker 交回来的结果。详述见[Coordinator 界面 · 时间线内容](coordinator-ui.md#时间线内容)。

### Recap
<!-- 事实：把你上次说话以后发生的事整理成一页，每条能点回原记录（kb/docs/glossary.md「Coordinator」Recap；facts: U-recap） -->
把你上次发消息之后发生的事整理成一页，要你处理的排在最前面，每条都能点回原记录。怎么触发见[Coordinator 界面 · 状态条与底部输入框](coordinator-ui.md#状态条与底部输入框)。

### Overview
<!-- 事实：看所有工作现在各到哪了、在等谁，只在你要的时候出现，发 /overview 或点 Overview 按钮（kb/docs/glossary.md「Coordinator」Overview；facts: U-recap） -->
<!-- 意图：和 Recap 区分：Recap 按时间回顾「你不在时发生了什么」，Overview 按工作线看「整件事到哪了」 -->
按工作线汇总所有任务现在各到哪了、在等谁的快照卡片。和 Recap 的区别在于：Recap 按时间回顾「你不在时发生了什么」，Overview 按工作线看「整件事现在到哪了」。见[Coordinator 界面 · 时间线内容](coordinator-ui.md#时间线内容)。

### 接管、交回
<!-- 事实：明确接手一个 Worker，这期间 Coordinator 不发话不打断；聊完交回（kb/docs/glossary.md「Coordinator」接管 Worker、交回；facts: U-takeover） -->
由你直接接手一个 Worker 对话，接管期间 Coordinator 看不到这段对话，也不会给它发话或打断它；聊完再交回给 Coordinator。操作见[Coordinator 界面 · 单个 Worker 的会话](coordinator-ui.md#单个-worker-的会话)。

### End、Reopen
<!-- 事实：标题菜单里的 End 结束一个 Coordinator，结束后只能看、不能说话；Reopen 让它接着做（facts: U-end） -->
结束一个 Coordinator（结束后只能看、不能说话）和重新打开让它接着做的两个动作，在[Coordinator 界面 · 顶栏与标题菜单](coordinator-ui.md#顶栏与标题菜单)里。

## 首页和项目

### Deck
<!-- 事实：Vibench 的首页：所有项目里谁在等你、哪几件在做，一眼看全（README「核心特性」；foundation 13-deck.md） -->
<!-- 事实：「等你处理」是首页上的一块，列出要你处理的事（facts: U-deck-3） -->
<!-- 事实：开工框在首页：写一句话，回车开一个 Coordinator（facts: U-deck-1） -->
Vibench 的首页，把所有项目里「等你处理」的事、正在做的 Coordinator 和顶部的开工框（写一句话回车开工）收在一页里，一眼看全。

### Project
<!-- 事实：1.1.0 向导第 5 步支持普通文件夹。 -->
你 Mac 上的一个文件夹，可以是 git 仓库，也可以是普通文件夹。把它添加为项目，就能在里面开 Coordinator。

### Issue
<!-- 事实：轻的记录：突然想到的事先按 ⌘↵ 记下来，以后挑一条开工（README「核心特性」）；Coordinator 也会自己建 Issue、写评论（foundation 13-deck.md） -->
轻量的记录：突然想到的事可以在首页开工框按 `⌘↵` 先记下来，以后再挑一条开工；Coordinator 在工作过程中也会自己建 Issue、写评论。

## 设备和连接

### 主机、设备
<!-- 事实：设备是一台运行 Vibench 后台服务的机器，Mac 或 Linux（试用，kb/docs/multi-device.md）；主机是装了 Vibench、你登录的那台 Mac（kb/docs/glossary.md「容易混的词」设备、主设备、主机；只写用户需要的一层，不讲后台程序各自的名字） -->
主机是装了 Vibench、你登录的那台 Mac；设备是一台运行 Vibench 后台服务的机器，可以是 Mac，也可以是 Linux 机器（Intel 芯片的 Mac 和 Linux 目前还在试用）。只用一台 Mac 时，主机和设备就是同一台。从右上角菜单进「设备」可以查看状态，Mac 还可以查看系统授权。

### 账号
<!-- 事实：vibench setup 第 1 步在终端里设，存在这台 Mac 的库里，一台 Mac 一个账号（apps/cli/src/admin/setup.ts 的 account；apps/server/src/auth/service.ts 的 setUserHash；facts: C-setup-1、P4） -->
登录 Vibench 网页用的用户名和密码，安装时在 Mac 的终端里设。它只保存在那台 Mac 上，一台 Mac 一个账号，不是云端账号，换一台 Mac 要另设一组。忘了可以在终端里查用户名、重设密码，见[忘了用户名或密码](troubleshooting.md#忘了用户名或密码)。

### 中转
<!-- 事实：relay.vibench.dev，手机连回 Mac 时经过它；它只原样转发加密的数据，看不到内容（kb/docs/glossary.md「中转与托管 Web」；facts: P3） -->
`relay.vibench.dev`，手机连回 Mac 时经过的服务器。它只原样转发端到端加密后的数据，看不到内容，详见[隐私与数据](privacy.md#中转看得到什么)。

### 准入码

让 Mac 加入官方中转的凭证，首次使用须在 7 天内。在[调查页](/survey)填写调查、勾选同意说明并留下邮箱后，系统会安排把与邮箱绑定的准入码发到这个邮箱，也请留意垃圾邮件。拿到后在 Mac 设置向导第 4 步或「登录 → 连接新设备」里粘贴加入，也可以在终端运行 `~/.vibench/bin/vibench relay join`。一个邮箱限一台 Mac，仅限本人使用；请保密、不要转发。同一台 Mac 可用原码重新加入，取代旧登记，不另占名额。已加入的 Mac 重连时无需填码，换机需联系维护者撤旧再发，手机另行扫码配对。详见[在手机上用](phone.md)。

### 排队

官方中转满额时，调查页收到的申请和遇满的有效准入码会进入同一条队列。前 300 位申请者在第一枚准入码的 7 天内优先递补，之后按先后。轮到时发邮件，名额为你保留 48 小时。在调查页「查看申请」里验证邮箱可以看到名次。详见[在手机上用](phone.md)。

### 邀请码

1.1.0 里的旧叫法，由维护者人工发放。仍然有效的旧邀请码可以直接填进「粘贴准入码」使用；此前提交的旧申请仍由维护者人工核对，不会自动补发。

### 通行密钥
<!-- 事实：手机登录 Vibench 的方式，扫码配对时在手机上登记；Mac 上的浏览器用你设的密码登录（kb/docs/glossary.md「中转与托管 Web」通行密钥、本机入口；facts: P4） -->
手机登录 Vibench 的方式，扫码配对时在手机上登记；Mac 上的浏览器用你在终端里设的用户名和密码登录。

### 命令行客户端
<!-- 事实：会话外使用、由账号批准的 vibench 命令行；vibench login 打印验证码和批准链接，不问用户名和密码（kb/docs/glossary.md「命令行客户端」；apps/cli/src/client-args.ts、login.ts） -->
<!-- 事实：权限只读、读 + 创建、读 + 创建 + 启动，在「登录」页改名、改权限、撤销（apps/web/src/lib/cli-clients.ts；features/account/CliClientSection.tsx） -->
在终端里让 Agent 或脚本读写 Vibench 的 `vibench` 命令行，比如看项目和 Issue、新建 Issue。运行 `~/.vibench/bin/vibench login` 会打印验证码和链接，在 Vibench 网页上批准后才能用；已批准的列在「登录」页，可以改权限或撤销。它不是用来登录网页的，也不问用户名和密码；只用网页和手机时不需要它。

## 设置和运行

### 设置向导
<!-- 事实：装好后在浏览器里走的七步：系统授权、Agent、默认配置、手机、第一个 Project、跑第一个 Coordinator、安装 App；和终端里的 vibench setup 不是一回事（kb/docs/glossary.md「设置向导」；facts: U-setup-1） -->
<!-- 事实：没走完时菜单里有「设置向导」，首页有「设置还差 N 步」的卡片（facts: U-setup-5、U-setup-6） -->
装完 Vibench 后在浏览器里走的七步（系统授权、Agent、默认配置、手机、第一个 Project、跑第一个 Coordinator、安装 App），和终端里的 `~/.vibench/bin/vibench setup` 不是一回事。没走完时，首页有「设置还差 N 步」的卡片，菜单里有「设置向导」。

### 系统授权
<!-- 事实：macOS「隐私与安全性」里给 Vibench 的权限：完全磁盘访问、辅助功能、屏幕录制、控制其他 App、本地网络、开发者工具；记在 Vibench 名下（kb/docs/glossary.md「系统授权」；facts: U-perm-1…U-perm-7） -->
macOS「隐私与安全性」里给 Vibench（`Vibench.app`）的权限，包括完全磁盘访问、辅助功能、屏幕录制、控制其他 App、本地网络和开发者工具，详见[第一次设置第 1 步](setup.md#第-1-步系统授权)。

### 配置文件
<!-- 事实：~/.agents/coordinator.yaml，写着 Coordinator 和各角色用什么模型；项目里的 .agents/coordinator.yaml 会整份替换它；都没有就用内置配置；删掉就回到内置配置；想改直接跟 Coordinator 说（foundation 00-terms.md coordinator.yaml；facts: P1b、U-defaults-2、U-defaults-3） -->
`~/.agents/coordinator.yaml`，写着 Coordinator 和各角色用什么模型；项目里的 `.agents/coordinator.yaml` 会整份替换它。都没有就用内置配置，删掉也会回到内置配置；平时想改，直接跟 Coordinator 说就行。只给一个 Coordinator 定的规矩不写在这里，在它的[标题菜单](coordinator-ui.md#顶栏与标题菜单)里加。

### 额度
<!-- 事实：你那家订阅的用量限制；页面上写剩余；用完时 Claude、Codex 会等恢复后自己接着做，Antigravity 会停下来，要你点「重试」（kb/docs/glossary.md「额度」；facts: G2-2、U-quota；一律写按钮上的「重试」，已定 J2） -->
你那家 Agent 订阅的用量限制，页面上会显示剩余（Pi 没有）。用完时 Claude Code 和 Codex 会等恢复后自动接着做；Antigravity 自动重试两次后停下来，等你回来点「重试」或「换一条会话再试」（手机端在可以换会话时只保留「换一条会话再试」）。

### 会话自己停了
<!-- 意图：已定（J5）：这一条按用户看到的现象立词头，不用「空闲释放」当词头，也不当成界面词。要解决的困惑是「会话怎么自己停了」，用户会误以为出了故障。解释里说清这是正常的、回复就会恢复。 -->
<!-- 事实：任何一条会话（Coordinator 或 Worker）安静超过 60 分钟（可改、可关），Vibench 先停掉它的进程省资源；在跑后台任务、在等额度的不停；你再说话时自动恢复，接着原来的上下文，第一句回复可能慢几秒（kb/docs/glossary.md「容易混的词」打断、中断、暂停；facts: H7） -->
<!-- 事实：新版界面上没有「已释放」之类的字样（facts: U-idle） -->
任何一条会话（Coordinator 或 Worker）安静超过 60 分钟（时限可改、可关），Vibench 会先停掉它的进程省资源；正在跑后台任务或在等额度的不会停。新版界面上没有专门字样提示，这不是故障——你再发消息时它会自动恢复并接着原来的上下文，第一句回复可能慢几秒，详见[出问题怎么办](troubleshooting.md#回复以后很久才有动静)。

### 稳定版
<!-- 事实：稳定版是公开发布的版本，每发一版最后一位加一（kb/docs/deployment.md「准备」的「版本号」）；手机总是用配套的网页（phone.md「Mac 升级前后」） -->
公开发布在 GitHub Releases 上的版本，你装的和更新到的都是它。每发一版，最后一位数字通常加一。手机网页会自己换成和 Mac 配套的那一版，见[升级](upgrade.md)。
