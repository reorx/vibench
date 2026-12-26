---
created: 2026-11-27
updated: 2026-12-16
tags:
  - coordinator
  - ui
---

# 01 Coordinator 首页

> **入口现状（2026-12-16）**　下文记录原画框。`/coordinators` 会转到根地址 `/`。桌面上是 [Deck 的「全部」](../../web/home-and-projects.md#桌面首页-deck)，列表、等你处理和开工都在中栏，左栏可以筛选 Issue，这次用的配置和能改的几项在开工框的[「选项」](../../web/home-and-projects.md#同一个输入框开工或记事)里。工作页的 [Home](02-work.md) 返回 Deck。
>
> 窄屏的 `/` 是收件箱、列表和新建。桌面用 `/?new=1` 仍能打开原页，点「新建 Coordinator」选项目，再进空工作页。这个入口的「高级」能改读项目、Coordinator 的模型、Worker 中途通知和 Worker 互发消息，没改的按配置文件。

> 有新版 Vibench 时，手机列表最上面有更新的卡片，菜单按钮左边有「1.4.0 等重启」这样的提示，见 [更新 Vibench 的几处提示](../../web/home-and-projects.md#更新-vibench-的几处提示)。

画框：① 首页（`Main.dc.html`）、新建：选项目和「高级」（`New.dc.html`），⑤ 新建后空的 Coordinator（`Empty.dc.html`）点 Home 回来也是首页。要有什么见 PRD 5.4「入口：Coordinator 首页」。

**桌面上已被 Deck 取代**（D357，`04-deck.md`）：这一页的列表和「等你处理」都在 Deck 上。

Coordinator 自己的首页，管两件事：所有 Coordinator 的列表和新建；所有 Coordinator 里等你处理的事。只有左栏和中间栏，没有 Workers 栏（D159）。

## 怎么到这里

- 工作页左栏头部的 Home 图标。左栏收起时要先展开。
- 现有导航里到首页的入口留给界面那一期（`kb/plans/coordinator/web.md`）的 Tech Design，对着 `apps/web` 现在的导航定（D263），没画。

## 左栏：所有 Coordinator

- 头部只有一个 Home 图标，是当前位置，不能点；右边是收起按钮。首页没有选中的 Coordinator，所以没有 component（D166）。
- 最上面一行「新建 Coordinator」。点了这一行有底色，下面浮出选项目的菜单（PRD 5.8「新建」，画框「新建：选项目和「高级」」）：
  - 一行灰字「选一个项目，进到一个空的 Coordinator」，下面一个项目一行：文件夹图标、项目名；项目分布在不止一台设备上时右边灰字写设备名，只有一台就不写，目录不写在行上（悬停可见）；不能选的那一行灰字写原因。名字和灰字都不换行，放不下就截断，项目多了菜单自己滚动（2026-12-04 按 DEV 反馈改，画布还画着设备和目录）。点一个进到一个空的 Coordinator（`02-work.md`「新建后空的」，画框 ⑤）。回到首页，它排在列表最前，第二行写「项目 · 还没开始」。
  - 一条分隔线，下面是「高级」，右边一个 ⌄，默认收着，收着就用默认。展开后两样（D187、D194）：
    - Router 的模式：`isolated`（默认）、`in-project` 两段，下面一行灰字说选中的那个是什么。
    - 两个开关都能选按配置文件。Worker 中途通知默认不接收，Worker 互发消息默认允许。
    - 最下面灰字：实验功能创建后不能改；Router 的模式之后在 `title ⌄` 的菜单里还能换，下一条 Router session 生效。
    - 模型不在这里选：在进到的空页面上、输入框上方（D304，`02-work.md`「新建后空的」）。
  - 画框的属性 `advanced` 关掉就是「高级」收着的样子。
- 下面是 `open` 的 Coordinator，一行一个，最近有活动的在上：
  - 左边一个图标，取最要你注意的那一样：有事等你是琥珀色的 `waiting_user`，Router 停下了是红色的 `error`，有 Worker 在工作是 `working`，都没有是 `idle`。
  - 第一行 `title`。
  - 第二行「项目 · N 个在工作」，后面接着「等你 N」（琥珀色，有 `open` 的 Question 的组数加 `blocking` 的 Flag 数，已报告处理的 Flag 不算）或「Router 停下了」（红色）。deputy 还在看的题不算等你。再后面是灰字：deputy 定了而你还没看的写「deputy 定了 4 题」，开着 autopilot 的写「autopilot」；通知静音着的写「静音到 19:27」或「一直静音」，`title` 后面有一个划掉的铃铛（见 `kb/docs/web/notifications.md`「静音一个 Coordinator」）；`ended` 的都不写（2026-12-25）。
  - 右边是最近一次活动在多久以前，超过一天写「昨天」或日期。
- `ended` 的折成一行「已 end · N」，点了展开。展开后的 `title` 是灰的，第二行写哪天 end 的。刚 end 的挪进这里，也从「等你处理」里拿掉（画框 ⑧ 回首页能看到）。
- 点一行进到那个 Coordinator 的工作页（`02-work.md`）。

## 中间栏：等你处理

- 头部「等你处理 · N」，N 是下面一共几条。
- 按 Coordinator 分组，组的标题是 `title`，后面灰字写项目；点组的标题进到那个 Coordinator。有新事的组在上。
- 每条一行：
  - 一组 Question 是一条（D301），不是每题一条。一次请你审阅的几个文件也是一条（2026-12-22，画布没画）。
  - 图标：Question 是琥珀色的 `waiting_user`，请你审阅的是琥珀色的文件，`blocking` 的 Flag 是琥珀色的旗子，Router 停下了是红色的 `error`。
  - 第一行：短 ID（灰）和标题。一组 Question 写 ID 范围（`Q1–Q3`）和「问了 3 个问题：第一题的问题」，只有一题的照旧写那一题（画布没画）。已取消的题不算，范围、题数和第一题都只看还在等的（#177）。请你审阅的写第一个文件的编号和标题，「A3-1 搜索接口的 plan，另有 2 个文件」。Router 停下了没有 ID，写「Router 停下了」。
  - 第二行：Question 写谁问的、影响（一组取第一道还在等的题的）；请你审阅的写「要你看：…」；Flag 写「挡着工作」和在等什么；Router 停下了写原因和能怎么办（进去换一条 session 再试）。
  - 右边是等了多久，琥珀色。
- 10a 起 Router 要不要人管只看 Server 给的 `attention` 里有没有 `router` 那一项（`routerNeedsUser`：用完了自动重试的停下，或等额度要人来管）：还在自动重试的停下不标红、不算进等你处理；等额度要人来管写「Router 在等额度」。第二行是工作页输入框上面那一条的说明，里面已经写了该点什么（`lib/coordinator-home.ts`）。新建菜单的「高级」现在只有「Router 能不能读项目」一样，选了「可以读项目」收着时标题写「高级 · Router 可以读项目」。
- 点一条直达：Question 进到工作页并打开这一组的答题面板（D302）；请你审阅的直接打开查看器，关掉后是工作页；Flag 进到工作页，左栏定位到它；Router 停下了进到那个 Coordinator 的工作页，Thread 滚到停下的那一块（画框 ⑥ 回首页，「Issue 全文搜索」也列在这里）。
- 一条都没有时，中间写「没有在等你的事」。
- 在首页不能直接答 Question，点进去答（D263）：答题面板要和 Thread 里前后的经过一起看，也只有一个地方答。
- Question 等得再久也只是这一条的时间变长，不会因为等待多出一条 `blocking` 的 Flag（D198）。画框里「Issue 全文搜索」只有 `Q2`；挡着工作的 Flag 的例子是「Dispatcher 进程登记重构」的 `F2`。

## 收起左栏

左栏收成窄条，窄条里只有 Home 一个图标（`00-layout.md`「收起成窄条」）。首页的 component 不存在，所以没有浮窗。
