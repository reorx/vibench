---
created: 2026-12-26
updated: 2026-12-27
tags:
  - coordinator
  - context
  - tools
  - cli
---

# 会话带着什么：工具、说明和命令行

写给要给 Router 或 Worker 加工具、改工具说明，或者想知道一条会话的上下文花在哪的人：会话一打开就带着哪些东西，各占多少 token，一个能力该做成常驻工具、按需工具还是命令行。工具的行为和规则见 [MCP 端口](../coordinator/foundation/04-mcp.md)，文字怎么拼见 [Server 发给 Agent 的文字](../agent-messages.md)。

常驻的说明每次请求都要带上。Router 的一次请求平均约 19 万 token，Worker 约 22 万（2026-12-22 到 26 日，Opus 5.6），开工前就占着的分别约占一成和两成，其余是会话里越积越多的对话。所以精简工具能省的有限，会话多长才换一条影响更大。

## 工具怎么到 Agent 手里

| 方式 | 说明文字什么时候进上下文 | 现在谁在用 |
|---|---|---|
| 常驻 | 会话打开时，之后每次请求都带 | Claude Router 的 26 个工具和普通 Claude Worker 的 13 个工具 |
| 按需 | 先只有名字，Agent 用 `ToolSearch` 取一次，说明接在对话后面，不影响前面的缓存 | Claude Router 的 11 个工具、普通 Claude Worker 的 3 个工具（能写 Task 时 4 个），以及 Claude Code 的 `TaskStop`、`Monitor` 等 |
| 命令行 | 提示词里一句怎么运行，细节在 `--help` 或技能里 | Coordinator 的 Worker 导出工作报告；Issue 会话读写 Issue |
| 随命令附带 | 用户发命令的那一次，接在他的话后面 | `/recap`（约 490 token）、`/overview`（约 300 token）的写法，以及 `/broadcast_model` 的参数和确认步骤 |

每种 Agent 不一样：

- **Claude**：Dispatcher 给每个 MCP 服务写 `alwaysLoad: true`。工具定义的 `onDemand: true` 会在 `tools/list` 里变成 `_meta: { "anthropic/alwaysLoad": false }`，优先于服务设置。Claude Code 2.1.285 之前或会话没有 `ToolSearch` 时，工具照旧常驻。两种 Router 都显式加了 `ToolSearch`，全开内置工具的 Worker 本来就有。有完整上下文的 Worker 和 deputy 的启动名单不变。
- **Claude Worker 的内置工具**：全开时排除 `Workflow`、`ScheduleWakeup`、`ListAgents`。不能运行 Claude Code 的 workflow，用 `/loop` 要写明间隔。子 Agent、后台命令和 `Monitor` 仍可用。旧版 Issue 会话和升级前的会话沿用自己的启动选项。
- **Codex**：Vibench 的工具本来就是按需的，开头的工具说明里没有它们，Agent 在代码里查 `ALL_TOOLS` 再调用。
- **Antigravity**：没有量过占用。Antigravity 1.6.4 和 Codex 0.180.0 在真实会话里都能收到带上述标记的清单，Router 能丢 Task，Worker 能新建和关闭 Issue。
- **Pi**：Vibench 的工具由它的扩展在第一句话之前登记，全部常驻，上面的标记不起作用。没有量过占用。

### 按需加载试过的结果

2026-12-26 用假的工具服务、真实的提示词试了 41 次（Opus 5.6 和 Sonnet 5.6）：发 `/recap`、`/overview`，改配置，没有 `coordinator.yaml` 时的第一次使用，丢 Task，撤回审阅，改 Issue 状态，读 Issue 材料，Worker 把顺带发现的问题记成 Issue。每次都自己取到了要用的工具并用对，只多一步 `ToolSearch`，约一两秒。真实的 Claude Worker 里，也有一半左右的会话用它取过 `TaskStop` 这类工具。

- 要 Agent 自己想起来用的，只试了 Worker 建 Issue：按需和常驻都是 6 / 6。`propose_questions`、`notify_router`、`add_task_note` 没有试，早先的观察是藏起来以后更容易被忽略。
- 全部常驻时开的会话，恢复后变成按需，3 次都直接就能调，不用先取。
- Claude Code 2.1.354、Sonnet 5.6 的真实 Worker 在 `/compact` 后用 `ToolSearch` 取回 `set_issue_state`，成功重开 Issue。升级前的 Router 和 Worker 按原启动选项恢复后，也分别关掉和新建了 Issue。

哪些工具要改成按需、怎么改，见[方案](../../plans/2026-12-26-on-demand-tools/index.md)。

## 现在各占多少

下面这一段由脚本生成，不手改。`AGENTS.md`、用户的说明和技能取自维护者的机器和本项目，换一个用户或项目就不同。

<!-- measure: start -->
量于 2026-12-30，代码 `b0dc9ea8c+本地改动`，Claude Code 2.1.358，按 `claude-opus-5-6` 数。使用次数从 2026-12-23 起。

### 开工前就占着的

| 部分 | Router | Worker | plan 的 Worker | /btw 的 Worker |
|---|---:|---:|---:|---:|
| 系统提示词（Worker 含 Claude Code 自己的和 Vibench 追加的） | 6,553 | 6,264 | 6,264 | 3,229 |
| Vibench 常驻工具的说明 | 10,060 | 4,673 | 5,031 | 3,346 |
| 按需工具的名字（空会话的消息增量） | 177 | 46 | 60 | — |
| Claude Code 的内置工具 | 821 | 5,774 | 5,774 | 5,190 |
| 项目的 `AGENTS.md` | — | 6,932 | 6,932 | 6,932 |
| 用户的说明和记忆 | — | 8,667 | 8,667 | 8,667 |
| skill 和子 Agent 的列表 | — | 5,507 | 5,507 | 5,731 |
| 用户自己接的 MCP 服务 | — | 2,531 | 2,543 | 2,525 |
| **合计** | **17,611** | **40,394** | **40,778** | **35,620** |

Vibench 追加给 Worker 的说明占其中 3,314。

同一份配置下，改回全部常驻并恢复原来的内置工具，Router 是 21,615，Worker 是 45,275。现在分别少 4,004 和 4,881。在项目里开的 Router 少 4,299。按需工具的说明只在取用时计入，下面列出取一次的 token。

### Router 的 37 个工具（26 个常驻、11 个按需）

| 工具 | 加载 | token | 用过的会话 | 调用次数 |
|---|---:|---:|---:|---:|
| `write_recap` 写 Recap 卡片 | 按需 | 1,713 | 3%（3）| 4 |
| `open_worker` 开 Worker | 常驻 | 1,574 | 93%（101）| 971 |
| `set_preference` 改这个 Coordinator 的配置 | 按需 | 1,172 | 28%（31）| 49 |
| `ask_user` 向用户提问 | 常驻 | 739 | 81%（88）| 421 |
| `search` 搜 Thread | 常驻 | 649 | 60%（65）| 313 |
| `create_worktree` 建 worktree | 常驻 | 616 | 12%（13）| 51 |
| `list` 列出各类记录 | 常驻 | 498 | 72%（79）| 228 |
| `message_worker` 给 Worker 发话 | 常驻 | 474 | 89%（97）| 2,160 |
| `read` 按编号读记录 | 常驻 | 448 | 92%（100）| 1,166 |
| `record_decision` 记决定 | 常驻 | 405 | 71%（77）| 311 |
| `create_task` 建 Task | 常驻 | 404 | 73%（80）| 392 |
| `update_flag` 更新 Flag | 常驻 | 395 | 78%（85）| 485 |
| `open_flag` 开 Flag | 常驻 | 387 | 61%（66）| 168 |
| `request_review` 请用户审阅文件 | 常驻 | 386 | 79%（86）| 528 |
| `write_overview` 写 Overview 卡片 | 按需 | 386 | 6%（6）| 6 |
| `mute_check` 静音检查 | 常驻 | 364 | 74%（81）| 440 |
| `set_task_status` 改 Task 状态、加记录 | 常驻 | 352 | 91%（99）| 3,311 |
| `set_issue_state` 关掉或重开 Issue | 按需 | 341 | 13%（14）| 22 |
| `remove_worktree` 删 worktree | 常驻 | 309 | 29%（32）| 183 |
| `write_status` 写标题、目标和进展 | 常驻 | 300 | 97%（106）| 1,899 |
| `broadcast_models` 确认后把全局配置副本应用到所有开着的 Coordinator | 按需 | 297 | 2%（2）| 3 |
| `get_recap_materials` `/recap` 取材料 | 按需 | 283 | 3%（3）| 4 |
| `comment_issue` 给 Issue 留评论 | 常驻 | 250 | 44%（48）| 130 |
| `read_issue_file` 读 Issue 的材料 | 按需 | 236 | 2%（2）| 2 |
| `withdraw_review` 撤回审阅 | 按需 | 230 | 13%（14）| 22 |
| `read_issue` 读 Issue | 常驻 | 218 | 37%（40）| 123 |
| `interrupt_worker` 打断 Worker | 常驻 | 213 | 12%（13）| 17 |
| `create_issue` 新建 Issue | 常驻 | 209 | 43%（47）| 81 |
| `set_reminder` 设提醒 | 常驻 | 197 | 73%（80）| 393 |
| `archive_worker` 归档 Worker | 常驻 | 168 | 91%（99）| 945 |
| `drop_task` 丢弃 Task | 按需 | 166 | 17%（19）| 30 |
| `list_issues` 列出 Issue | 常驻 | 157 | 43%（47）| 52 |
| `cancel_question` 取消问题 | 常驻 | 145 | 32%（35）| 67 |
| `read_status` 读 Status | 常驻 | 110 | 81%（88）| 123 |
| `initial_instructions` 看配置文件的写法和可用模型 | 按需 | 102 | 8%（9）| 9 |
| `cancel_reminder` 取消提醒 | 常驻 | 93 | 63%（69）| 253 |
| `get_overview_materials` `/overview` 取材料 | 按需 | 76 | 6%（7）| 7 |

### Worker 的 18 个 Vibench 工具（14 个常驻、4 个按需）

`create_task`、`drop_task` 只有能写 Task 的 Worker（默认是 `plan`）有。

| 工具 | 加载 | token | 用过的会话 | 调用次数 |
|---|---:|---:|---:|---:|
| `submit_artifact` 交文件 | 常驻 | 1,563 | 74%（365）| 885 |
| `create_worktree` 建 worktree | 常驻 | 596 | 7%（37）| 44 |
| `propose_questions` 提议问题 | 常驻 | 402 | 13%（65）| 92 |
| `message_worker` 给 Worker 发话 | 常驻 | 346 | 58%（287）| 2,117 |
| `create_task` 建 Task | 常驻 | 325 | 10%（51）| 311 |
| `set_issue_state` 关掉或重开 Issue | 按需 | 318 | 2%（12）| 30 |
| `read` 按编号读记录 | 常驻 | 277 | 94%（468）| 2,859 |
| `notify_router` 回合中叫醒 Router | 常驻 | 256 | 23%（116）| 235 |
| `create_issue` 新建 Issue | 按需 | 254 | 3%（17）| 20 |
| `comment_issue` 给 Issue 留评论 | 常驻 | 233 | 35%（173）| 544 |
| `read_issue_file` 读 Issue 的材料 | 按需 | 220 | 0%（1）| 4 |
| `use_worktree` 登记使用 worktree | 常驻 | 219 | 5%（27）| 31 |
| `read_issue` 读 Issue | 常驻 | 203 | 37%（182）| 532 |
| `list` 列出各类记录 | 常驻 | 202 | 53%（265）| 849 |
| `add_task_note` 给手上的 Task 记进度 | 常驻 | 189 | 91%（453）| 2,493 |
| `drop_task` 丢弃 Task | 按需 | 180 | 2%（9）| 17 |
| `list_issues` 列出 Issue | 常驻 | 146 | 36%（178）| 246 |
| `read_status` 读 Status | 常驻 | 74 | 74%（368）| 615 |

### /btw 的 7 个 Vibench 工具（7 个常驻、0 个按需）

| 工具 | 加载 | token |
|---|---:|---:|
| `list` | 常驻 | 430 |
| `list_issues` | 常驻 | 145 |
| `read` | 常驻 | 350 |
| `read_issue` | 常驻 | 201 |
| `read_status` | 常驻 | 73 |
| `search` | 常驻 | 599 |
| `submit_artifact` | 常驻 | 1,548 |

### Worker 的内置工具（Claude）

说明文字随同场的其他工具变化，这里是去掉它能省下的。`Bash`、`Skill`、`ToolSearch` 去掉以后别的说明会变长，不列。

| 工具 | token | 用过的会话 | 调用次数 |
|---|---:|---:|---:|
| `Agent` | 1,757 | 32%（158）| 327 |
| `Read` | 743 | 94%（467）| 10,492 |
| `Edit` | 348 | 31%（152）| 1,003 |
| `Write` | 236 | 93%（462）| 5,812 |
<!-- measure: end -->

## Recap、Overview 和命令行

**`/recap` 和 `/overview` 不用命令行。** 两个都由 Router 用自己的工具完成：

1. 用户发 `/recap` 或 `/overview`，Server 在这句话后面附上写法，一起交给 Router。
2. Router 用 `get_recap_materials` 或 `get_overview_materials` 取材料，需要时用 `read`、`list` 看原文。
3. Router 用 `write_recap` 或 `write_overview` 写成卡片。网页直接从 Server 读卡片和历史，以后 Router 用 `read` 的 `/recap`、`/overview` 读回最近一张。

这四个工具现在都按需加载。Claude Router 先用 `ToolSearch` 取说明，再读材料或写卡片。

`vibench overview` 只是同名：它列出各项目里哪些 Issue 在等用户，给用户自己终端里登录过的 Agent 用，和 `/overview` 卡片没有关系。

现在用到 `vibench` 命令行的地方：

| 谁 | 用来做什么 |
|---|---|
| Router | 不用 |
| Coordinator 的 Worker | 只有 `work-report`（读和导出工作报告）。用它读写 Issue 会被拒绝，提示改用 Issue 工具（D368） |
| Issue 的会话（旧版界面） | 读 Issue、计划、历次会话和产物，留评论，建 Issue |
| Issue 会话后面整理回报的 Reporter | 读同样的内容，用 `report` 交回报 |
| 用户自己终端里的 Agent | 登录后用 `overview`、`projects`、`issues`、`issue`、`comment` 等 |

## 新能力放哪

按顺序问：

1. **Agent 要自己想起来用，或者多数会话都用？** 做成常驻工具。
2. **必须和 Thread 一起记录、受权限拦截，或者 Router 要用，但很少用到？** 做成按需工具，在对应的 `ToolDef` 上加 `onDemand: true`。同名工具给 Router 和 Worker 用的频率差得多时可以分别标，例如 `create_issue` 只在 Worker 里按需。
3. **只有 Worker 用，是查询、导出、诊断？** 做成命令行，提示词里一句话指过去（根目录 `AGENTS.md` 的规矩）。

写说明时：

- 只和一个命令有关的规则，放进随命令附带的文字，不写进工具说明。
- 参数里同一段结构重复几遍，说明就重复计几遍。`write_recap` 有六处相同的条目，占了它一半左右。

## 提示词和 `AGENTS.md` 的换代瘦身

`packages/prompts/src/coordinator/` 和各模块 `AGENTS.md` 里的条款分两类对待：

- **生产保证类（长期保留）**：工具契约、不可越权红线、Plan / Acceptance Page 交付格式、隐私与信息来源边界、对外公开审批。这类条款服务于可靠性和审计，不随模型升级删除。
- **模型补丁类（随模型升级重审）**：为了防某代模型偷懒、瞎猜、漏步骤而补上的散文叮嘱。新加这类段落时，在代码注释或文档里顺手写明它防的是哪代模型的什么毛病。

每当主力模型大版本换代时，连同下文的重新测量做一次删减评审：

1. 新模型不写也能稳定做对的补丁段落，删掉。
2. 已经靠工具报错文案或脚本现场打印兜住的，不再留在常驻系统提示词里。

## 重新量

```bash
# 在仓库根目录，约一分钟；--write 更新上面那一段，--since 改使用次数从哪天算起（默认 7 天前）
mise exec -- bun kb/docs/session-context/measure.ts --write
```

什么时候跑：加减工具，改工具的说明或参数，改 Router 或 Worker 的提示词，升级 Claude Code，或主力模型大版本换代（顺带按上一节审删过期补丁）。更新后的数字和改动放在同一个提交里，上面几节的说法跟着变的也一起改。脚本里 `WHAT` 是每个工具的用途，新工具没写会显示「？」。

它读取 live 最近的隔离 Router 和普通 Worker 的提示词与运行方式，搭配当前代码生成的工具表和 `claudeTools`。对照组去掉工具标记和 `claudeTools`。项目内 Router 用代码生成的启动选项。每组都用真实的 claude 与 `getContextUsage` 计数。它只读 live 的库和会话记录，不发消息，不调用模型。

读数时注意：

- token 按 Opus 5.6 数，换一代模型会变。
- 使用次数只算 Claude 的 Worker。刚上线的工具次数少，不等于没人用。worktree 的几个工具 2026-12-25 晚才上线。
- 尚未发布的提示词不会体现在从 live 读取的文字里。按需工具的名字也占空间，用当前设置和对照组在没有任何输入时的消息差值估算。
