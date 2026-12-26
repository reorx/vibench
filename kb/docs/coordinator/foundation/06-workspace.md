---
created: 2026-11-26
updated: 2026-12-25
tags:
  - coordinator
  - foundation
---

# 06 工作区

## 不做假设

Coordinator 不规定 Worker 在哪个目录里工作。主目录、某个已有的 worktree、新开的 worktree，都允许，由 Router 在编排时按情况定。

## 目录

- Coordinator 有一个**默认目录**：一台设备上的一个目录，创建时由 host 给。包只认设备和目录，不知道「项目」；Server 把项目对应到目录。
- 开 Worker 时目录三选一：什么都不给就用默认目录；`cwd` 指定别的目录；`worktree`、`new_worktree` 开在一个 worktree 里。之后不变，换会话和恢复都沿用；只有 Project 换了文件夹时跟着改，在旧目录里跑过的会话下一条输入时换成新的，带着简报接着做。
- Router 在哪里运行看它的模式：`isolated` 在项目之外的空目录，由 Dispatcher 在 Vibench 根目录下准备；`in-project` 在默认目录。
- 几个 Worker 改同一个目录靠分工：各自动哪里写在 Task 的内容里（不做成字段，D283），Worker 提交时限定路径。新 Worker 的第一条输入里列着别的 Worker 各自手上的 Task 的短 ID，要看边界就读那几个 Task，见 `05-composer.md`。可能改到同一处的，后开的那个用 `new_worktree` 开。
- Worker 每次 turn end 带一小段 git 的事实（分支、HEAD、有没有没提交的改动），见 `03-sessions.md`。Router 判断「交了没有」时有事实可依，不只听 Worker 怎么说。

## worktree

用工具建，有记录，到期回收（[方案](../../../plans/2026-12-25-coordinator-worktrees.md)，2026-12-25 起）。

**是独立的记录，不绑在 Coordinator、Worker 或 Task 上。** 键是设备、仓库目录和名字：同一个项目的 Coordinator 共用一批名字，谁都能用、Router 都能删。谁建的、谁用过、为哪个 Task 建的另记（`crd_worktrees`、`crd_worktree_uses`）。

- **位置和名字归系统**：名字按这块工作起，以小写字母开头，只有小写字母、数字和连字符，最长 32 个字符，不能叫 `router`、`user`、`system`。目录是 `<worktree 根目录>/<仓库目录名>/<名字>`，分支是 `vibench/<名字>`，从项目目录当前的分支开出来（`base` 可以换）。Issue 的 worktree 在同一层目录，名字是序号，所以不会撞。
- **`create_worktree`**（Router 和 Worker）一个工具管三件事，返回里写明是哪一种：
  - 没有的，新建。
  - 盘上有、没有记录的（手动照规则建的，或者上次建好了回执丢了），记下来，不新建。不照规则建的用 `existing: { path, branch }` 认领。
  - 已经回收、或目录不见了的，在原路径接回来。分支还在就用原来的，不在就从目标分支新开。
  - 有记录、没回收的，拒绝，写明是谁建的。
- **`use_worktree`**（Worker）登记在用一个已有的，拿到路径和分支。它的会话目录不变，按路径去那里工作。
- **会话开在里面**：`open_worker` 的 `new_worktree` 当场建一个，`worktree` 用已有的，第二个 Worker 可以开进同一个。`cwd` 直接给本项目现有 worktree 的路径也一样。只有这种 Worker 的系统说明里有路径、分支和规矩，它在界面的 Worker 信息卡上写着「worktree」。
- **`remove_worktree`**（只有 Router）：不管哪个 Coordinator 建的都能删。拒绝的情况：有没归档的 Worker 会话开在里面（按同一设备上的目录认，含子目录、其他项目和之前只给 `cwd` 的会话），别的开着的 Coordinator 有没归档的 Worker 在用，有没提交的改动（用户说可以丢才带 `discard_uncommitted`）。没合入的分支留着，`tmp/` 复制到项目的 `tmp/<日期>-<名字>/`。45 秒还没答复就告诉 Router 正在删，仍挡住新的使用者。Server 等设备最多 10 分钟，结果写回记录，断线或超时可同名重试。
- **归档不删**：`archive_worker` 的返回写明它留下哪些 worktree、各自合入了没有。这就是 D204 定的契约：不悄悄丢代码，也不留下没人管的。
- **到期回收**：没人用满 7 天（`coordinator.yaml` 的 `worktrees.recycle_after`）、已合入、没有没提交的改动，系统就删掉。有东西没合入或没提交的不动，告诉 Router 一次。规则见 `12-sessions-clock-faults.md`「时钟」第 11 种。
- **重新启用和重新打开前先接回来**：会话的记录按目录找，所以一定在原路径。只给了 `cwd` 的按设备和目录找，优先用还没回收的。用户对归档的 Worker 说话时接不回来，这句话不送，写明原因。Coordinator 重新打开时接不回来的不挡，记一条 `worktree_restore_failed` 告诉 Router。

状态以 git 为准：记录里只有建的时候的事实和最近一次观测（建和接回来时、用着它的 Worker 每个回合结束时、到期回收前各看一次），没有状态机。列出和归档时写的都是最近那一次，带着时间。设备侧用的是 Issue 那边的 `worktree.create`、`worktree.status`、`worktree.remove`，协议没有改。项目目录不是 git 仓库时，这些工具都不出现。

不做的：不拦 Agent 自己运行 `git worktree add` 或用 Claude Code 自带的 `EnterWorktree`，只在说明里请它用我们的工具。不装依赖，不复制 `.env`：说明里写着没进 git 的文件不在里面，需要就自己复制或安装。合并没有排队，几个 Worker 同时往项目目录合并靠 Router 错开。界面没有 worktree 的列表，只在 Worker 信息卡和存储页看得到。

## 和 Issue 的关系

工作区上互不相干。开工时可以带上 Issue，但那只是记录（`13-deck.md`「准则」），Coordinator 不持有目录、不排队、不挡 Issue。同一个目录里 Issue 和 Coordinator 同时改代码，系统不拦，由用户错开。这是有意的简化。
