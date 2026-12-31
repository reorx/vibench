---
created: 2026-11-05
updated: 2026-12-31
tags:
  - glossary
---

# 术语表

本文说明 Vibench 里的名词：每个词指什么、属于哪一层、容易和哪个词混。这里只写定义和归属；什么时候变、由谁来改，这些规则在各自的文档里，每节末尾有链接。

## 先读这里

- **让用户在终端执行的命令**：默认安装写 `~/.vibench/bin/vibench upgrade` 这样的完整路径，不依赖 `PATH`。安装位置不同用实际路径，含空格时加引号。手机上允许折行，复制与显示用同一份文字。程序调用、Agent 会话内命令和已发布的更新记录不改。
- **代码是唯一来源（SSOT）**：每节都写了取值和显示名在哪段代码里，本文只是给人读的索引。两边对不上时以代码为准，再把本文改过来。
- **改了代码就改本文**：下面引用的代码位置都有注释指回本文。新增、删除或改名一个取值，或者改了它的显示名、含义，在同一个提交里更新本文。
- **一个词有三种写法**：
  - 值：存进数据库、在接口里传的，如 `running`；
  - 显示名：Web 上看到的，如「运行中」；
  - 文档里的叫法。

  表格按这个顺序列。显示名写「—」的，Web 不单独显示这个值，或者原样显示。
- **值在哪里声明**：
  - 存进数据库的在 `apps/server/src/db/schema.ts`，`packages/http` 里有同样的一份给 Web 用；
  - Server 读取时现算、不存储的，只在 `packages/http/src/` 里；
  - 显示名在 `apps/web/src/lib/` 下的各个文件里。
- 模块（Server、Dispatcher、Web、中转、CLI）和本地环境（dev、storybook、live、`pnpm stack`）的说明见根目录 `AGENTS.md`，这里不重复。

## 容易混的词

| 词 | 分别指 | 怎么区分 |
|---|---|---|
| Signal Box、信号楼 | Signal Box 是旧版界面，入口为 `/v1`。信号楼是「颜色和分类」的默认配色方案。 | 切到 Signal Box 会打开旧版首页。选「信号楼」只换配色。 |
| Router、Coordinator（界面上） | Router 是 Coordinator 里收你的话、拆 Task、派 Worker 的那个 Agent。代码、接口字段、发给 Agent 的文字和内部文档用这个名字。 | 普通界面、读屏名称、悬停提示和通知写「Coordinator」，Worker 仍写 Worker。Debug 的 Inspect context 特例保留技术身份 Router 和「Router 启动简报」。`apps/web/test/interface-words.test.ts` 检查 Web 源码。 |
| Router 启动简报 | 换 Router 会话时，批次正文前实际附上的交接内容。由留存的首条输入、对应的发送尝试和批次正文共同确认。 | 和会话创建时的「启动指令」分开。普通首次启动未附简报，证据缺失时显示「无法确认简报范围」。 |
| `coordinator:` | `coordinator.yaml` 里主会话的配置。旧键 `router:` 仍可读取，同时出现时采用 `coordinator:`。 | 界面写「Coordinator」，内部字段与 `set_preference` 参数仍叫 `router`。 |
| 供应商、`pi/…` | Pi 里提供模型的那一家，如 `anthropic`、`openai`、`openrouter`，写在 `pi/anthropic/opus` 的中间。用户在 Pi 里登录了哪几家就有哪几家。不带 `pi/` 的名字永远不指 Pi。 | 界面写「供应商」，写出它在 Pi 里的 ID。和 Provider 不是一回事：Provider 是 Claude 的认证与计费来源。`ambiguous_provider` 写「Pi 里几家供应商都有，要写明哪一家，如 pi/anthropic/opus」。 |
| `router_unsupported` | 这家 Agent 还不能用作主会话，仍可用作 Worker。 | 还不能运行 Coordinator。历史快照里的 `claude_only` 保留原文。 |
| Coordinator（新版）、一个 Coordinator | Coordinator 是新版界面，入口为 `/`，也指在项目里组织工作的一个 Coordinator。 | 旧版菜单里带「新版」小字的是界面入口。项目里可以新建多个 Coordinator。 |
| 名单 | 一个 Coordinator 用 `list` 的 `coordinators` 看到的同项目别的 Coordinator：标题、目标、正在做的 Task、最近动静和是否在等用户。 | 只给 Agent 看，页面上没有。「最近动静」不算系统记录和接管期间的私聊，和页面的 `lastActivityAt` 不是一回事。 |
| In Progress、工作中、运行中、进行中 | 类别 In Progress，也就是看板上的一列。<br>Workbench 侧栏和首页的「工作中」：Agent 在工作或在排队的 Issue，按下一步谁动分的一组，不是类别（见「Web 的界面」的「侧栏的 Tab」）。<br>执行状态 `running`，显示「运行中」。<br>会话状态 `running`，显示「运行中」，表示进程还活着，会话栏写作「进程运行中」。<br>回合进行中，即会话的 `busy`。 | 在哪一列看类别；「工作中」和类别对不上：In Progress 列里在等你的 Issue 在「轮到你」，To Merge 列里在跑合并会话的在「工作中」；Issue 走到哪一步看状态；进程在不在看会话状态；Agent 此刻是否在干活看 `busy` 和指示灯。 |
| Done、已完成 | 类别 Done 里既有 `done` 也有 `cancelled` 的 Issue；状态 `done`「已完成」表示用户确认完成，或 To Merge 的合并经 Server 查 git 和回报后自动完成。 | 项目列表里 Done 的数目包含取消的 Issue。要分完成和取消，看状态。 |
| 类别、分类（category） | 类别：看板上的列，项目数据，见「类别」。<br>待你处理的分类：关注原因的四个分组（出了问题、要你决定、停下来了、可以收尾），只在 Web，决定待你处理的颜色和筛选，见「待你处理的分类」。代码里叫 `AttentionCategory`。 | 说「类别」只指看板的列；关注原因的分组一律叫「分类」。分类不影响 Server 的任何行为。 |
| 取消、作废（cancelled） | 执行状态 `cancelled`「已取消」；活动 `cancelled`；请求的 `state: 'cancelled'`「已取消」或「已作废」；plan 版本的 `cancelled`「已作废」；额度的 `manualReason: 'cancelled'`；历史接力登记作废后，活动上写的 `{ cancelled: 'user' \| 'turn_failed' \| 'settings_changed' }`。 | Issue 的「取消」会结束执行并关闭仍打开的 Issue，其余都是某个等待失效了。 |
| 获取准入码 | 填过问卷后，用原邮箱重发有效码或换发过期未使用的码。重发不延期，换发有效期 7 天。 | 中转最多 300 台，满额暂停新申请，首次加入才占名额。 |
| waiting、等待、排队 | 执行状态 `waiting`「排队中」（在等主分支，见「主分支持有与排队」）；额度的 `usageLimit.phase: 'waiting'`；会话的 `waitingForUser`（在等用户回答提问或审阅 plan）。 | 看是哪个对象上的字段。 |
| 验收、完成 | 确认通过（用户）：Issue 在 In Review（`pending_acceptance`）时点「确认通过」（`accept`），确认 Agent 的验证结论：worktree 还有待合并的工作时进入 To Merge，主工作区或已无待合并工作时直接 `done`。<br>完成（用户）：其他时候用同一个 `accept` 直接结束 Issue，去向和确认通过一样；草稿叫「标记为完成」。<br>Agent 验证：验证会话（source `verification`）对照需求交结论。<br>自我验证：做事会话用适合本次改动的方式有效验证开发目标，留下证据文件，由它的 Reporter 交结论。 | 只有 In Review 才有「确认通过」，意思固定为「我确认这份验证结论」；其余一律叫「完成」，动态记 `accepted { direct: true }`。Agent 交的是结论（verdict），不直接结束 Issue；To Merge 也可由 Server 根据 git 观测与回报自动完成。 |
| 关注、轮到你、待你处理、待介入 | 关注（attention）是 Issue 上「轮到人处理」的标记。有关注的 Issue 这一组叫「轮到你」：Workbench 侧栏的 Tab、首页的块和读数。Issue 栏最上面那块说的是这一个 Issue 上要你处理的那件事，叫「待你处理」；外观页的「待你处理的分类」也保留原名。状态 `needs_attention`「待介入」是预留的，没启用。 | 要不要人处理只看关注，不看状态。「轮到你」是一组 Issue，「待你处理」是一个 Issue 上的那件事。 |
| 打断、中断、暂停 | 打断（interrupt）：用户让正在进行的回合停下，进程还在。<br>会话中断（`interrupted`「已中断」）：Dispatcher 重新连上时，这条会话的进程已经没了。<br>暂停连接（`paused`）：随 Dispatcher 一起中断时 Agent 没在工作，或者等你超过时限（默认 60 分钟）被 Server 释放了进程（空闲释放，`pausedBy`），Server 不自动恢复，等你下一次回答或发消息时一起恢复。<br>Claude 保护暂停（halt）：`~/.halt.claude` 存在时，这台设备上的 Claude 全部停下。 | 看是谁让它停的：用户、Dispatcher 重启，还是保护文件。 |
| 额度用完后自动换模型 | 主会话的 `session_switched`，原因为 `usage_limit`。 | 新模型接着处理原请求，保留首选设置。只有这次回合明确因额度耗尽失败才切换。 |
| 恢复、重试、继续、`Continue.` | 恢复（resume）：带着原来的上下文重新拉起会话进程，可以附一条消息。<br>重试（retry，`POST /api/issues/:id/start`）：主会话从头再发一遍它的第一条消息。<br>继续（continue）：额度用完后让 Agent 接着做，可以手动点，也可以到点自动发。<br>`Continue.`：Dispatcher 重启后自动恢复时，Server 代发的那句话。 | 恢复沿用原来的上下文；重试从头开始。 |
| 会话说明、系统说明 | 会话说明（`sessionNote`）：每条新会话按提示词渲染，告诉 Agent 这是哪个 Issue、哪条会话、怎么用 `vibench`。<br>系统说明（`systemAppend`）：worktree 的固定说明，比如路径、分支、不要改项目目录。 | 两者都接在 Agent 的系统提示后面，都不是用户消息。 |
| 版本、序号 | 版本（`version`）只指 item 的版本：plan 的 V1、V2，Agent 每交一次 plan 算一版；产物的版本，同名文件内容变了再交一次就是下一版。<br>序号（`number`）：提交的序号是一种提交在同一个 Issue 里是第几条，验证和 Code Review 的页面上写「第 N 次」，产物提交的页面不显示；Issue 的序号是它在项目里是第几个，显示 `#N`。<br>`API_VERSION`、`PROTOCOL_VERSION`：接口和协议的版本。 | 有版本的只有 plan 和产物；验证和 Code Review 只说「第 N 次」，命令行用 `--number`，不用 `--version`。提交和 Issue 的序号英文都是 `number`，看是哪个对象上的。 |
| 一轮、第 N 次 | 一轮开发：从最近的 `start`、`execute` 或 `manual` 会话开始，自动接力每轮各最多一次（见「Reporter 与回报」）。<br>第 N 次：提交的序号。 | 代码里的 round 只指一轮开发（`report-decision.ts` 的 `roundOf`）；次数一律是 `number`。一轮开发里可以有好几次验证，序号按整个 Issue 数，不按轮重新数。 |
| 工作报告 | 一个 Coordinator 从创建到现在或结束时的工作时间线和统计，可回放。 | 验证或 Code Review 的「报告」是 Reporter 提交的 Markdown 文件，和工作报告分开。 |
| 工作报告公开版、完整版 | 公开版隐藏内部标题和名字，命令行只放出用户确认过的公开标题。完整版保留内部标题、Worker 名字和提交标题。 | 完整版文件名带「含内部标题」。 |
| 回报、提交、报告 | 回报（session report）：Reporter 交的那一份，先暂存，正常结束后生效。<br>提交（submission）：回报生效时产生的结果，验证、Code Review、产物各最多一条。<br>报告：验证或 Code Review 交的 Markdown 文件，是提交里角色为 `report` 的文件。 | 回报是过程，提交是结果，两者不合并；报告只是一个文件。英文 report 同时指回报和报告（`session_reports`，`role = 'report'`）。 |
| 提交（submission）的其他意思 | 本文的提交：Agent 交上来的验证、Code Review 或一批产物。<br>提问卡片上的 `submission`：你填好、还没送到 Agent 的回答或 plan 批注（时间线条目 `RequestItem` 的字段）。<br>git 的提交（commit）：worktree、合并、交付里说的「提交」，worktree 标签上的 `↑N` `↓N`。 | 看上下文：讲验证、Code Review、产物时是 submission；讲 git、分支和合并时是 commit；讲提问和 plan 卡片时是还没送到的回答。 |
| 产物、产物提交、证据 | 产物（artifact）：要给用户看的工作产出，Issue 的 item，按名字区分、有版本。<br>产物提交（kind `artifacts`）：一个回合交的一批产物，有标题，页面上叫「一批」；里面每个文件都是某个产物的一版。<br>证据（role `evidence`）：验证或 Code Review 交的截图、日志等，是那条提交里的文件，不是 item，没有版本。<br>编译产物、构建产物：编译出的二进制和页面文件，和这里的产物无关。 | 产物在产物区，同名再交是下一版；证据只在验证记录、Code Review 记录和待处理卡片里，每次都是新文件，同名也不累加。 |
| 产物、Claude Artifact、页面片段 | 产物：Vibench 的概念，Reporter 交到 Issue 上的文件，见上一行。<br>Claude Artifact：Claude 的能力，用 Artifact 工具把页面发布到 claude.ai 的云端存储，得到一个链接。设计会话不用它的发布和存储。<br>设计 skill：Claude Code 自带的 `artifact-design`、`artifact-diagramming`，前者写的是 Claude Artifact 的页面格式和设计规范（见「初始会话与后续会话」）。<br>页面片段：设计 skill 规定的文件格式，只写页面内容，开头是 `<title>` 和 `<style>`，没有 `<!doctype>`、`<html>`、`<head>`、`<body>`，外壳由显示它的一方补。<br>页面规范：Vibench 对设计稿的要求，一版一个自带全部内容的 `.html`、写成页面片段、外部资源只用白名单里的、手机宽度可用、浅色深色都可读；取自设计 skill 的页面格式，由查看器落实（`kb/plans/2026-11-10-design-session-artifact-pages.md`「设计稿的页面规范」）。 | 「artifact」在 Vibench 里只指产物，说 Claude 的能力时写全「Claude Artifact」。是不是页面片段只看文件开头，不看谁交的：判断、外壳和白名单在 `packages/connection/src/artifact-page.ts`；本机页面经 `…/files/:fileId?view=page` 由 Server 补外壳，托管页面读进来后在 `apps/web/src/lib/tunnel/preview.ts` 补；完整的文档原样显示，下载的总是原文件。plan 里的内嵌预览用的是同一个文件的另一种拼法 `embedDocument`（同在 `artifact-page.ts`）：补外壳之外，去掉页面自带的 CSP 和 refresh meta，末尾追加量尺寸的脚本；本机经 `…?view=embed` 由 Server 拼，托管页面在发给沙箱之前拼。 |
| 送达、交付（delivery） | 消息的送达状态 `Delivery`：`pending`、`delivered`、`failed`、`unknown`。<br>Issue 和会话上的 `delivery`：历史子设备会话推到主设备的任务分支（`BranchDelivery`）。 | 英文是同一个词，类型不同。 |
| 设备、主设备、主机 | 设备：一台运行 Dispatcher 的 Mac。<br>主设备：登记项目时选的那台设备，项目的仓库在它上面。<br>主机（host）：加入了中转的那个 Server。 | 主机指的是 Server，设备指的是 Dispatcher 所在的 Mac。 |
| 进程、未归属的进程 | 进程（Agent 进程组）：Dispatcher 启动的一个 Agent 进程和它的进程组。MCP 服务这类子进程在组里；claude 的 Bash 工具给每条命令单开进程组，正在跑的命令按父子关系算进来；用 `&` 放到后台、被 1 号进程收养的命令不算（KI-129）。按 `state_dir/agent-processes/` 的登记认，pid 和启动时间一起认一个组；不按命令行认。设备页的「进程」一块给活着的会话各列一行，状态（`state`）是 `working`「工作中」或 `idle`「空闲」，空闲时在等什么（`waitingFor`）是 `question`、`plan`、`other` 或 `reply`（等你的下一条消息）。<br>未归属的进程（`unattributed`，设备页叫「不属于任何会话的进程」，设备列表叫「M 个未归属」）：登记过、还活着，却不属于这台设备上活着的会话。原因（`reason`）：`session_not_alive`「会话已经不在运行」，会话结束、暂停或删掉了而进程还在；`leftover`「退出的 Agent 留下的」，组长已经退出、没人握着的子进程，或者探测进程留下的。<br>握着（`held`）：这个 Dispatcher 现在还管着这个进程组。 | 未归属是 Server 按会话算出的观测，不是会话的状态。取值和显示名在 `packages/http/src/monitor.ts`、`apps/web/src/lib/monitor.ts`。 |
| 配对 | 配对码：把一台新 Mac 的 Dispatcher 接入 Server。<br>配对链接（`relay pair-link`）：让手机在托管 Web 上注册通行密钥。 | 前者接入设备，后者接入浏览器。 |
| 主会话、旧会话、较早的会话 | Issue 最新的那条会话是主会话；之前的都是旧会话，Web 上叫「较早的会话」。 | 只有主会话影响 执行状态和关注。 |
| 待验收、待合并 | 待验收（`pending_acceptance`）：Agent 给出了验证结论，等人确认。<br>待合并（`pending_merge`）：人已确认通过或完成，等开始合并或处理合并结果。 | 合并运行中状态可以是 running，但 `toMergeAt` 保留，类别仍是 To Merge。 |
| 目录、模型目录、项目目录 | 模型目录：设备上每个 Agent 装没装、登没登录、有哪些模型和 effort，代码和 `server-api.md` 里叫 Agent 能力目录（`GET /api/devices/:id/agents`，`AgentDirectory`），Server 按设备 + Agent 缓存 60 秒，旧了就标 `stale`。Server 得到不同的模型目录时，开着的 Coordinator 的别名跟随它（`models_changed`）。<br>项目目录：项目在主设备上登记的文件夹，添加时在 git 仓库里就取仓库根目录（`projects.path`）；worktree 的目录同理。<br>主分支排队里的「目录」（place）：项目 + 设备 + `cwd`，见「主分支持有与排队」。<br>Vibench 根目录：`VIBENCH_HOME`，默认 `~/.vibench`。 | 界面上说 Agent 的模型清单一律写「模型目录」（「刷新模型目录」「无法读取模型目录」），不单说「目录」：2026-11-14 的「设备离线或目录已过期」被读成了文件夹（ri-tcc-explore）。说文件夹时写「项目目录」「worktree 的目录」。 |
| 评论、整体意见、整体想法 | 评论（`comment` 活动）：Issue 上的备注，你可以在 Issue 栏里直接发表，也可以在取消、搁置时附上。会话或命令行客户端可用 `vibench comment` 写评论。评论记在动态里，不发给 Agent。<br>整体意见：审阅 plan 时针对整版写的意见（plan 版本的 `comment`），随发回或执行交给 Agent。<br>整体想法：回答提问时附的一段话（回答的 `comment`），随回答交给 Agent。 | 字段名都叫 comment，看挂在哪：活动上的是评论，plan 版本上的是整体意见，提问的回答上的是整体想法。 |
| Review、审阅 | Code Review 会话（source `review`，交审查报告）；类别 In Review（等你验收）；审阅 plan（批注、发回）。 | In Review 是看板上的列，跟 Code Review 没有关系。 |

## herdr Agent

herdr Agent 是 herdr 在 pane 里识别出的 Claude、Codex 等 Agent，用 `(deviceId, paneId)` 标识。它没有 Issue、Vibench 会话、时间线或配置快照，不参与首页和 Issue 栏的「待你处理」。

| 词 / 值 | 显示名 | 含义 |
|---|---|---|
| `blocked` | 在等你 | herdr 识别到提问、权限请求或 plan 审阅，等待人操作 |
| `done` | 已完成 | Agent 做完了一件事，用户还没在 herdr 里看过；不是 Issue 确认通过 |
| `working` | 工作中 | herdr 判断 Agent 正在工作 |
| `idle` | 空闲 | herdr 判断 Agent 空闲 |
| `unknown` | 未知 | herdr 的状态未知，或 Server 不认识这个状态 |
| 接 herdr 的设备 | — | Dispatcher 配置打开了 herdr 的 Mac，只接自己机器的默认 session；离线仍记得接过 |
| 接管 | 已接管（终端 `live`） | 当前主机持有 pane 的远程 control，同主机的多个 viewer 共享；不是 Agent 的工作状态 |
| 释放 | 已释放（终端 `released`） | 远程 control 不再持有 pane，桌面恢复原尺寸；Agent 继续运行，仍可重新接管 |

herdr 的「在等你」按 Agent 计数，与 Issue 的关注「待你处理」分开。状态由 herdr 判断，Vibench 不根据输出再猜；「已完成」也只在 herdr 里看过才清除。

取值与视图：`packages/http/src/herdr.ts`；Agent 显示名：`apps/web/src/features/herdr/labels.ts`，终端显示名：`apps/web/src/features/herdr/terminal/TerminalPanel.tsx`；页面规则见 [herdr](web/herdr.md)。

## 项目与 Issue

| 词 | 值 | 说明 |
|---|---|---|
| 项目 | `projects` | 登记在主设备上的文件夹。在 git 仓库里添加时取仓库根目录。`projects.git` 记录最近一次观测，只有 git 项目的 Issue 能单独开会话。 |
| 已删除的（Project） | `projects.deletedAt` | 从列表里去掉、记录还留着的项目，在项目页最下面，能恢复。它的 Issue 和 Coordinator 按地址仍能打开看。界面上写「删除」「恢复」，不写归档。 |
| 最近用过 | `fs.recentFolders`，`FolderPlacesResponse.recent` | 选文件夹的窗口里的第一项：这台设备上用 Claude Code、Codex 开过、还不是 Project 的文件夹。 |
| 系统选择器 | `dialog.chooseFolder` | 系统自带的选文件夹窗口，弹在设备自己的屏幕上。界面上不写 macOS 或访达，也不叫「系统浏览器」。 |
| 换文件夹 | `PATCH /api/projects/:id` 的 `path` | 告诉 Vibench 一个 Project 的文件夹现在在哪。只改 Vibench 的记录，不搬文件。 |
| 项目（页面） | `/projects` | 新版里看全部项目、排先后、改名、删除和恢复的页面。旧版的叫项目列表。 |
| 非 git 项目 | `projects.git = false` | 项目目录不是 git 仓库根目录。可以开 Coordinator，也可以把 Issue 交给它做。 |
| Issue | `issues` | 项目里的一件事，有序号、标题、描述、附件、依赖和自己的状态。 |
| Issue 执行会话 | `issue-sessions/`、`IssueRun` | 围绕一件事启动和管理会话的整套功能，包括执行设置、工作区、排队、关注和各条会话。草稿也有执行设置。 |
| 执行会话 | `source: execute` | 特指执行某一版 plan 时新开的那条会话。 |
| 序号 | `issues.number`，显示 `#N` | 项目内从 1 递增，创建草稿时分配，不变、不重复使用；内部关联仍用 Issue ID。 |
| 草稿 | 状态 `draft` | 还没启动过的 Issue。 |
| 额外验收要求 | `extraRequirements` | 描述之外，验证时还要满足的要求。原文会附在给 Agent 的验证说明里。 |
| 依赖 | `issue_dependencies` | 这个 Issue 依赖同一个项目里的哪些 Issue，不能成环。目前只记录和显示，启动时不检查（KI-16.2）。 |
| 工作区 | `main`「主工作区」/ `worktree`「独立工作区」 | `main` 直接在项目目录里做；`worktree` 第一次启动时建一个独立的 git worktree，只能在主设备上运行。见下面「worktree 与交付」。显示名在 `apps/web/src/lib/activities.ts`。 |
| plan mode | `planMode` | 先规划：Agent 交出 plan，你审阅之后再执行。 |

代码：`schema.ts` 的 `projects`、`issues`、`WORKSPACES`；接口类型在 `packages/http/src/issues.ts`。规则见 `kb/docs/server-api.md`「项目」「Issue」。

### 类别（category）

类别就是看板上的列，由看板按项目管理。`kanban_placements` 保存每个 Issue 的位置，接口用 `board.categoryId` 表示。每列的 `name` 可以改，行为只看固定的 `type`。看板隐藏 `done` 类型的列。

| type | 默认 name | 说明 | 选列条件 |
|---|---|---|---|
| `backlog` | Backlog | 还没决定什么时候做 | Issue 打开且执行未进行，新建时进第一个 backlog |
| `todo` | To Do | 决定要做，等着启动 | Issue 打开且执行未进行 |
| `in_progress` | In Progress | 已经启动，Agent 在工作或在等你 | `waiting`、`running`、`needs_attention`、`error`、`usage_limited` |
| `in_review` | In Review | 验证结论等你确认 | `pending_acceptance` |
| `to_merge` | To Merge | 等着合回目标分支 | 执行进行中且有 `toMergeAt` 标记；等待时 `pending_merge`，合并期间沿用 `running` / `error` / `usage_limited` |
| `done` | Done | 已结束 | Issue 已关且执行未进行 |

类别跟着 Issue 状态、执行状态和待合并标记变。执行还在进行时（除 `draft`、`done`、`cancelled` 外），有 `toMergeAt` 标记或处于 `pending_merge` 就保持 To Merge，否则按执行状态选类别。执行没在进行时，已关的 Issue 进 Done，开着的可以在 Backlog 或 To Do。两边的状态变化都会在同一事务里调整类别。草稿可以在 Backlog 和 To Do 之间拖动，拖进 In Progress 就是启动它。

代码：`schema.ts` 的 `CATEGORY_TYPES`；默认值是 `apps/server/src/domain/kanban/categories.ts` 的 `DEFAULT_CATEGORIES`（只在新建项目时写入一次，之后以表里的数据为准）；状态、待合并标记和类别的对应关系见 `kanban/follow.ts` 的 `typesAllowedFor`。规则见 `server-api.md`「Issue」。

### 工作流状态

Issue 栏的工作流状态把类别和结束结果合成一个牌子：Backlog / To Do（草稿，`faint` 牌）、In Progress（已启动，`ink` 牌）、In Review（pending_acceptance，`ink`）、To Merge（有待合并标记，`ink`）、Done（done，`ink`）、Cancelled（cancelled，`faint`）。牌子的 tone 见 `components/signals.tsx` 的 `PlateTone`：`ink` 是纸面墨边，`faint` 是淡字细边，都不填黑。前六项取项目类别的 name；Cancelled 是 Web 固定名，不是类别。运行故障、等待额度由灯（Issue 概况里当前会话的那盏）和 Issue 信息「会话」一行的说法说明，不写在工作流状态牌上。项目内 Issue 列表的筛选把七项分成两组：「常用」是 Backlog、To Do、In Progress、In Review、To Merge，「已结束」是 Done、Cancelled（`apps/web/src/lib/issue-list.ts` 的 `COMMON`、`ENDED`）；默认看「常用」。

Issue 栏头部（桌面布局；手机布局的头部没有牌子）和 Issue 信息的「状态」一行都能点牌子修改；项目内的 Issue 列表只读。七项的可选操作、原因和确认用词以 `apps/web/src/lib/workflow-state.ts` 为准。除 Backlog ↔ To Do 换列外，改工作流状态都先用底部弹层确认。

### 侧栏、首页与开工

| 界面上的词 | 值 | 说明 |
|---|---|---|
| 侧栏 | `features/sidebar/` | 电脑上每一页左边的那一条，所有项目共用。工作页里说「左栏」指这个 Coordinator 的信息，不是侧栏。 |
| 首页 | `/`，手机上是 `/deck` | 输入框、所有项目的 Issue 和统计。代码里仍叫 Deck，界面上不写。 |
| 名称 | `DeckStartInput.title` | 开工时给 Coordinator 起的名字。空着时，只带一个 Issue 就用它的标题，其他情况由 Coordinator 起。 |
| 自动填上今天的日期 | `StartSettings.dateName` | 账号设置，默认开。用浏览器当地的月和日，如 01-05。同项目重名时依次加 -1、-2。通知会在日期名前加项目名。 |
| Coordinators、待处理 | `tab`：`coordinators`、`waits` | 侧栏的两个标签，手机上在屏幕底下。「待处理」列的就是「等你处理」的事，标签上省去两个字。 |
| 固定 | `list_layouts.pinned` | 用户挑出来放在侧栏和手机列表最上面的 Coordinator，存在账号上。Workers 栏里的叫「置顶」，两个词分开用。 |
| 等你处理、正在工作、空闲 | `phase.kind`：`waiting`、`working`、`idle` | 侧栏给 Coordinator 分组和排先后用的状态。「正在工作」只看 Worker，Coordinator 自己在处理消息不算。 |
| 最近结束 | `state: ended` | 近 7 天结束的 Coordinator。 |
| 窄条 | `lib/work-rails.ts` | 工作页两边收起时的样子，48 宽。界面上不出现这个词，按钮写「展开左栏」「展开 Workers」。 |

首页和项目自己的页面汇总 Issue 和工作量。「开工」一次创建 Coordinator 并提交首条消息。开工时选中的同项目 Issue 称为「带入」的 Issue，按选择顺序关联。用户在原话里写的 #N、工作中另建的 Issue 和工具读写的对象都不会自动加入。结束和重新打开 Coordinator 保留关联。

**你最近说话的在上**是 ⌘L 里进行中的 Coordinator 的先后。按 `lastUserAt` 排，发消息、答题、发审阅意见、处理或搁置 Flag、新建和重新打开都算。最近活动（`lastActivityAt`）仍包括 Agent 的动静。

**cmd bar** 是按 ⌘L、⌘K 或 ⌘P 打开的那一个弹窗，分别列出 Coordinator、等你处理的事和项目，选中就过去。界面上不出现这个名字，只写列的是什么。菜单里的「快捷键」列出它们和切换器的键。规则见 `kb/docs/web/home-and-projects.md`「快捷键和 cmd bar」。

**切换器**是按住 ⌘ 连按 E（App 窗口里也可以按住 Ctrl 连按 Tab）出来的列表，界面上写「切换到最近看过的 Coordinator」。「看过」指它的页面在眼前显示过，和「你最近说话的」是两种先后。规则见 `kb/docs/web/home-and-projects.md`「切换器」。

「在做」指打开且有关联的进行中 Coordinator 的 Issue。「准备做」是独立的计划标记。打开列表按在做、准备做、其余分段，每个 Issue 只列一次。关闭包括已完成和已放弃。「最近关闭」是过去 24 小时关闭且当前仍关闭的 Issue。

### Issue 本身的状态（state）

`IssueState` 存在 `issues.state`，取值为 `open`（打开）、`done`（已完成）、`dropped`（已放弃）。`planned` 表示「准备做」，默认为假。开工、结束 Coordinator 和切换 Issue 状态都保留这个标记。Issue 可以在执行期间独立关闭或重新打开。关闭时撤掉当时的排队，已启动的会话可以继续工作。

旧页面显示的状态由两者合出：执行还在进行（不是草稿、已完成、已取消）就照执行，没在进行就照 Issue 的状态（`open` 显示为草稿，`done` 为已完成，`dropped` 为已取消）。工作流状态牌、状态牌、灯旁的字、Workbench 的 Tab（「已结束」的 14 天按 Issue 的 `endedAt` 算）和依赖项旁的状态都用它；能做什么（发消息、启动、会话是否只读）照旧看执行状态。Web 的实现是 `apps/web/src/lib/workflow-state.ts` 的 `displayStatus`。

### Issue 执行状态（run.status）

`IssueStatus` 存在 `issue_runs.status`。`run.endedAt` 记录执行结束的时间，`endedAt` 记录 Issue 关闭的时间。

| 值 | 显示名 | 什么时候 |
|---|---|---|
| `draft` | 草稿 | 创建了，还没启动。 |
| `waiting` | 排队中 | 在等主分支：执行 plan、直接启动、新建改代码的会话或合并被别的 Issue 挡住，排进了队列。等价于有一个待准入的条目；准入后回到 `running`，取消排队回到入队前。 |
| `running` | 运行中 | 已启动、还没结束。回合结束、进程退出之后仍然是 `running`；Agent 此刻是否在干活看会话的 `busy`。 |
| `needs_attention` | 待介入 | 预留，现在不会出现。要人处理的情况由关注表达。 |
| `pending_acceptance` | 待验收 | Agent 验证交了「通过」或「待你确认」、回合正常结束，等你点「确认通过」。你接着发消息，就回到 `running`。 |
| `pending_merge` | 待合并 | worktree Issue 已由人确认通过或完成，等你开始合并或处理合并结果；合并运行期间沿用 `running` / `error` / `usage_limited`，`toMergeAt` 标记保留。 |
| `error` | 出错 | 启动失败、会话异常结束，或者一个回合以错误结束。`errorText` 是原始错误。 |
| `usage_limited` | 等待额度 | 主会话的 Claude 报告额度用完了。 |
| `done` | 已完成 | 你确认完成，或 To Merge 的合并经 Server 查 git 和回报后自动完成。 |
| `cancelled` | 已取消 | 你取消了这个 Issue。 |

代码：`schema.ts` 的 `ISSUE_STATUSES`；`packages/http/src/issues.ts` 的 `IssueStatus`；显示名和说明在 `apps/web/src/lib/labels.ts` 的 `ISSUE_STATUS`、`issueStatusDescription`。规则见 `server-api.md`「现在会出现的状态」。

### 结束、重新打开与搁置

- **结束执行**时 `run.status` 进入 `done` 或 `cancelled`。如果 Issue 仍打开，同时把它关为 `done` 或 `dropped`。已经关闭的保留原状态和结束时间。结束执行还会做以下操作。
  - 写 `endedAt`；
  - 停掉所有会话进程；
  - 作废还在等的提问（plan 不作废，仍等你审阅：重新打开后可以接着审阅和执行）；
  - 回收 worktree。

  会话记录照样能读。Workbench 的「已结束」Tab 会保留最近 14 天结束的 Issue。
- **重新打开（reopen）**：有会话的结束 Issue 回到 `running` 和 In Progress，关注设为 `reopened`；没有 Agent 会话 ID 时回到 `error`。从没有会话的回到 `draft` 和第一个 Backlog，不置关注。重新打开不会启动 Agent。草稿也可以直接结束为完成或取消。
- **搁置（shelve）**：只清除关注，留下原来的原因作为标签（`shelvedReason`），不改状态和类别，显示成「已搁置 · …」。下一次成功的操作或者新的停止会去掉标签。搁置的 Issue 在 Workbench 的「暂缓」里，首页上在「最近动过的 Issue」里（见「侧栏的 Tab」）。Web 上搁置先在确认弹层里确认（和取消同一个弹层）。
- **Coordinator 作者**（API 109）：评论的 `author`、创建和外部改状态动态的 `by` 都保存写入时的 Coordinator 标题和 Worker 名字。页面上，Router 写的显示「Coordinator『标题』」，Worker 写的显示「Coordinator『标题』的 Worker 名字」。没有标题时写「Coordinator」或「Coordinator 的 Worker 名字」（`apps/web/src/lib/coordinator-author.ts`）。给 Agent 读的和命令行里，Router 写的仍写「Coordinator『标题』的 Router」。改名不影响旧动态。
- **评论（comment）**：Issue 上的备注，存成 `comment` 活动，原样保存，显示在动态里。可从 Issue 栏的「写评论」直接发表，也可随取消、搁置一起提交（操作失败就不记）。做事会话或有创建权限的命令行客户端用 `vibench comment --issue N` 写。Router 和 Worker 用 `comment_issue` 写。不置关注、不发通知，程序不主动发原文给 Agent；之后新会话的会话说明只提示条数和最近一条的时间，Agent 用 `vibench comments` 读。评论属于 Issue，清空会话回到草稿时留着。

规则见 `server-api.md`「结束、重新打开与搁置」。

### 关注（attention）

关注表示「现在轮到人处理」，和状态互相独立，只有主会话能让它出现或消失。Web 里有关注的 Issue 这一组叫「轮到你」（Workbench 侧栏的 Tab、首页的块和读数），Issue 栏最上面那块叫「待你处理」。

| 原因（reason） | 显示 | 什么时候出现 |
|---|---|---|
| `question` | Agent 有问题要问你 | 有一个阻塞的提问 |
| `plan` | plan 等你审阅 | 有一份等你审阅的 plan |
| `error` | 出错了 | 启动失败、回合出错、进程异常结束 |
| `usage_limit` | 额度用完了 | Claude 的回合因为额度用完而结束 |
| `turn_end` | 回合结束，Agent 停下来了 | 回合正常结束，会话空闲，没有后台任务 |
| `interrupted` | 你打断了会话 | 被你打断的回合结束了 |
| `resume_needed` | 会话中断了，需要恢复 | 会话丢了，又没有自动恢复，或者自动恢复的预检没过；`note` 说明为什么 |
| `reopened` | 你重新打开了它 | 结束的 Issue 被重新打开 |
| `verification_passed` | 验证通过了，等你确认 | 验证会话交了「通过」，Issue 同时进入 `pending_acceptance` |
| `verification_failed` | 验证没通过 | 验证会话交了「不通过」 |
| `verification_missing` | 验证会话没有给出结论 | 验证会话的回合结束了，却没交结论 |
| `verification_needs_user` | 待你确认 | Reporter 回报待确认项，Issue 进入 `pending_acceptance`；卡片列出「还有 N 项要你确认」，摘要没有数量时写「有项目待你确认」 |
| `development_done` | 开发完成，等你看 | 开发完成但没有验证结论，且不再自动开会话 |
| `review_missing` | Code Review 没有交报告 | Code Review 会话的回合结束了，却没交报告 |
| `merge_ready` | 等你合并 | worktree Issue 确认通过或完成后进入 To Merge；不发推送或系统通知 |
| `merge_incomplete` | 合并没有完成 | git 未确认已并入且干净，或缺少足够新的观测 |
| `merge_verification_failed` | 合并后验证没通过 | 合并回合的验证结论是 fail |
| `merge_needs_user` | 已合并，还有项目要你确认 | git 确认已并入且干净，但验证还有待确认项 |
| `queue_failed` | 排队的任务没能开始 | 排队的条目准入时遇到不是暂时的错误，或启动的预检没过；状态已恢复到入队前；待你处理里按排队的事给「执行 Plan」「Merge」「重新启动」或「新建会话」，再被挡住时照常排队 |

`resume_needed` 的 `note` 有三种固定的值：
- `recently_resumed`：5 分钟内已经自动恢复过；
- `auto_resume_off`：自动恢复没有开启；
- `session_lost`：Dispatcher 找不到这个会话的进程。

其余的值是**自动恢复失败**：设备自动恢复失败，note 是失败的 code（例如 `agent_not_authenticated`、`worktree_missing`），原文在 Issue 的 `errorText`。Web 写「自动恢复失败：…」：设备自己的错误（隐私授权、意外错误、超时、离线、检查 Agent 没得到答复 `agent_check_unanswered`）按设备说，带会话所在设备的名字（「自动恢复失败：Atlas 在等你允许 vibench 访问「iCloud 云盘」」，`lib/device-error.ts`），其他有专门说法的 code 用启动失败时的说法（`lib/labels.ts` 的 `startErrorReason`），没有的用原文第一行；待你处理里另列原文和 code（KI-85）。

**后台任务超时不是关注原因**：主回合结束后后台任务等满时限（默认 20 分钟）被 Server 停掉，是会话上的一条记录（`Session.backgroundStop`：何时、等了几分钟、停了哪些任务），回合照常结算。用户对这条会话的下一次输入送到之前，待你处理的卡片最上方有一条提醒色的**后台任务超时提示**，写明停掉的任务、提醒 Agent 交回的结论可能受影响；不管卡片是什么原因都显示。文字在 `apps/web/src/lib/labels.ts` 的 `backgroundStopNotice`。

`ATTENTION_ACTIONS` 是能清除关注的用户操作，只在 Server 内部用。

关注带着引起它的回报（`attention.reportId`，Reporter 的一次回报）：回报生效时拉起的、合并结算留下的、后续会话没开成时补的关注都有；没调用工具的回合、Reporter 失败、出错、提问这些不经回报的关注没有（null）。待你处理只在它等于主会话最近一次生效的回报（`session.report.id`）时显示那次回报的结论、报告、证据和产物，所以不会把上一回合的回报当成这一回合的。

代码：`schema.ts` 的 `ATTENTION_REASONS`、`RESUME_NEEDED_NOTES`（三种固定的 note）、`ATTENTION_ACTIONS`、`ATTENTION_OUTCOMES`；显示名在 `apps/web/src/lib/attention.ts`（note 的说法是 `notResumedText`，自动恢复失败的拆分是 `resumeRefusal`）。规则见 `server-api.md`「需要关注」。

#### 待你处理的分类

Web 把关注原因分成四类，每类一种信号色：待你处理的框和方形色标、指回它的小块和那一行都用所属分类的颜色，首页和 Workbench 的「轮到你」也按分类筛选。在等你的 Issue 和它的主会话的灯也用所属分类的颜色（2026-11-11 用户调整，见下）。分类只在 Web，Server 的行为只看原因。

| 分类 | id | 默认颜色 | 默认包含的原因 |
|---|---|---|---|
| 出了问题 | `fault` | 红 | `error`、`resume_needed`、`verification_failed`、`merge_incomplete`、`merge_verification_failed`、`queue_failed` |
| 要你决定 | `decide` | 琥珀 | `question`、`plan`、`verification_needs_user`、`merge_needs_user` |
| 停下来了 | `stopped` | 黄 | `turn_end`、`interrupted`、`reopened`、`usage_limit`、`verification_missing`、`review_missing` |
| 可以收尾 | `wrapup` | 绿 | `verification_passed`、`development_done`、`merge_ready` |

- 每个原因只属于一类。Web 不认识的原因不属于任何一类：用中性灰，不能按它筛选，但算进「全部」。
- 组件不自己判断分类，一律经 `useCategoryOf()` 取：用户在外观页改了一个原因的归属（存在账号上），也只在那里生效。上表是默认归属。
- 新增一个原因时，同一个提交里在 `DEFAULT_REASON_CATEGORY` 给它定分类（类型检查会要求），并改上表。
- **灯跟着分类**：Issue 有关注时，项目列表、看板、首页「工作中」、侧栏卡片、Issue 概况和 Issue 信息里的当前会话、会话列表里主会话那一行、输入框上方的会话状态和手机底部那一条，灯都是原因所属分类的颜色（默认回合结束、等待额度黄，提问、plan 琥珀，出错红，可以收尾绿），用户改了归属就跟着变；旁边的字不变。Agent 在工作（灯在呼吸）时仍是工作中的灯，手机底部那一条这时也和会话那一行一样写「Agent 在工作」，不写「等你回复」。没有关注时：工作中蓝，草稿和空闲（进程还在、没有事在等你，例如搁置之后）白，进程已结束、会话中断、已取消熄灭。Web 不认识的原因用「等你」的灯，不用中性灰（会和熄灭分不开）。数在等你的有几个的灯（「轮到你」Tab、首页读数、在等你）和时间线里提问、plan、权限本身的灯仍是「等你」。代码：`attentionLamp`（`lib/attention.ts`）、`issueLamp`（`components/issue-state.tsx`）、`sessionRowLamp`、`mainSessionStanding`（`lib/session-card.ts`）。

代码：`apps/web/src/lib/attention.ts` 的 `ATTENTION_CATEGORIES`、`DEFAULT_REASON_CATEGORY`、`attentionCategory`、`categorySlot`；`apps/web/src/app/signal-scheme.ts` 的 `useCategoryOf`；颜色见 `apps/web/DESIGN.md`「Signal colours」。

### 活动（activity）

活动是 Issue 跨会话的历史，Issue 栏里叫「动态」。每条活动保存发生那一刻的快照，不回填旧数据。

API 109 增加三种归 Issue 自己的动态。清空执行会话时保留，Coordinator 的标题按当时记录显示，链接用 ID。

| 值 | 显示名 | 含义 |
|---|---|---|
| `coordinator_started` | Coordinator 开始工作 | 开工时首次开始处理这个 Issue，或重新打开同一个 Coordinator 后再次开始（`reopened` 为真）。 |
| `coordinator_ended` | Coordinator 已结束 | 关联的 Coordinator 结束了，Issue 状态不变。 |
| `state_changed` | Issue 状态变更 | 用户或 Coordinator 的 Router、Worker 从外部将 Issue 标为已完成、已放弃或重新打开。记录 `from`、`to` 和作者 `by`，执行状态独立。 |

其余动态按来源分组。

- **Issue**：`created`、`issue_created`、`edited`、`accepted`、`cancelled`、`reopened`、`shelved`、`comment`「评论」。`accepted` 带 `stage` 时分两种：`to_merge`「确认通过，进入 To Merge 等待合并」是你点的；`merged`「合并成功，已完成」是 Server 查到已合并后结束的，动态里算系统做的。不带 `stage` 是普通的确认通过。带 `direct: true` 的是「完成」：结束时不在 In Review，没有验证结论（API 56 起），标题写「完成」，句子写「完成了 Issue」，`to_merge` 写「完成，进入 To Merge 等待合并」；`merged` 不带它。之前记的都没有 `direct`，照旧显示确认通过，不补造。
- **会话**：`session_started`、`session_interrupted`、`error`、`interrupt`、`user_message`、`agent_reply`
- **提问和 plan**：`question`、`plan_version`、`plan_executed`、`plan_deleted`「删除了 plan（共 N 版）」（你在审阅页删掉整个 plan，快照里是 `itemId`、`versions`；plan 自己的 `plan_version`、`plan_executed` 随之删掉）、`plan_version_deleted`「删除了 plan 的 Vn」（你只删了一版，快照里是 `itemId`、`versionId`、`version`；这一版的 `plan_version`、`plan_executed` 随之删掉，其余版本不变）
- **额度**：`usage_limit`、`usage_limit_continued`、`usage_limit_auto_cancelled`
- **接力**：`review_requested`、`review_submitted`、`verification_requested`、`verification_plan_uploaded`、`verification_submitted`。`review_submitted`、`verification_submitted` 的快照里 `number` 是第几次；`review_requested`、`verification_requested`、`verification_plan_uploaded` 只有 Reporter 之前的历史数据。
- **主分支**：`queued`「排队」（快照是 `kind`、`version`、`auto` 和客户端请求启动时的 `by`；自动合并排进来的算系统做的）、`dequeued`「离开队列」（`outcome`：`started` 开始了、`failed` 没能开始、`cancelled` 你取消、`dropped` 状态离开排队时丢掉；「立即开始」带 `bypass`）、`main_released`「释放主分支」（`by`：`verification` 是 Agent 验证通过放开的，算系统做的；`user` 是你释放的）、`main_reclaimed`「重新占用主分支」。
- **worktree**：`worktree_fast_forwarded`「快进到目标分支」，没有自己提交的任务分支被快进（快照是 `target`、`from`、`to`、`commits`）。
- **产物**：`artifacts_submitted`「交了产物」，会话交了一批产物（一条产物提交），快照里是 `submissionId`、`title`、`count`；`artifacts_deleted`「删除了一批产物「标题」（N 个文件）」，你删掉了这样一批，快照同上，那批的 `artifacts_submitted` 随之删掉。`agent_reply` 只有摘要，不记产物；一次回报交了哪些提交看会话的 `report.submissions`。

`comment` 的快照是原文 `text`、作者 `author`（`user`、客户端的 id 和名字、Coordinator 作者快照，或写它的会话的快照：所属 Issue 的 id 和序号、会话 id 和 name）和随操作写的 `action`（`cancelled` 或 `shelved` 那条活动）。直接发表的用户评论单独成卡片，开头是「你 写了评论」。随操作写的评论并进那条操作，「你 取消了 Issue」「你 搁置了 Issue」下面的卡片是评论原文。会话写的单独成卡片，开头是「Agent 会话「执行」留了评论」（同一个 Issue）或「Agent #12 的会话「执行」留了评论」（别的 Issue），能打开那条会话。命令行客户端写的开头是「Agent 客户端「名字」留了评论」。操作那条已经被清空删掉的，写「你 在取消时写了评论」「你 在搁置时写了评论」。

代码：`schema.ts` 的 `ACTIVITY_KINDS`；`packages/http/src/activities.ts`；措辞在 `apps/web/src/lib/activities.ts`。规则见 `server-api.md`「会话活动」。

### Issue 的 item 与版本

item 是挂在 Issue 上、带类型、分版本的东西。

| 类型 | 叫法 | 说明 |
|---|---|---|
| `plan` | plan | 一个 Issue 只有一个，属于 Issue，不属于交它的会话。开启 plan mode 时由 Agent 交；没开 plan mode 的初始会话和新建会话（执行、Code Review、验证、合并会话除外）由 Reporter 交文件快照，两种来源共用连续版本号。正文以 Vibench 保存的版本为准；Agent 用 `plan show` 读全文，用 `plan download` 取一份修订，来源文件路径只作来源记录。删除会话不删它的版本；可以在审阅页整份删掉，之后再交的从 V1 开始。 |
| `artifact` | 产物 | 要给用户看的工作产出，按名字区分；同名且内容变化时新增版本。每一版同时是某条产物提交里的文件。Reporter 之前验证会话交的文件有的存成了产物：它们是产物的一版，同时是那次验证提交里的文件。 |

「排队中」「等待重传」仍是上传中（`uploading`），「已缩小」是上传完成（`done`）的照片可以改传原图时的提示。

附件是 Issue 描述里的文件。从 `issue.attachments` 读取，保留原来的 ID。`IssueItemType` 和 item 列表只含 plan 和产物。每个附件在 `issue_attachments` 里有一行，直接指向文件。

验证和 Code Review 的报告、证据不是 item，是提交里的文件，见「提交与文件」。

plan 和产物之间另有两个词（`kb/plans/2026-11-14-plan-artifact-links/`）：

| 词 | 值 | 说明 |
|---|---|---|
| 产物引用 | plan 正文里的链接或行内代码路径 | 能对上这个 Issue 某一个产物的那些：按 plan 文件所在的目录解析，或是产物路径以 `/` 接上的末尾一段。只认这个 Issue 的产物，附件、别的文件、别的 Issue 的产物都不算。Web 在审阅 plan 时认，画成产物标签（`apps/web/src/lib/plan-artifacts.ts` 的 `artifactTarget`）；Server 不解析 plan。 |
| plan 说的那一版 | plan 版本上的 `artifactVersions` | 一版 plan 交上来的那一刻，每个产物的最新版本，同一次回报交的也算；Server 记在这版 plan 上，之后不改。点产物引用打开的是它。它已不是最新版叫「已有新版」（「plan 引用的是第 1 版，已有第 3 版」）；它被删了，或这版 plan 没有记录（上线前交的），退回最新版，前一种写「plan 引用的版本已删除，打开的是最新版」。说法在 `boundNotice`。 |

Reporter 交的请求与版本带 `via: reporter`，显示「由 Reporter 从 <文件路径> 交上」（`apps/web/src/lib/plan-review.ts` 的 `planSource`）；Agent 交的不带来源字段，不按文件路径猜测。

plan 版本的状态存在版本上：用户的决定（`decision`：`revise` 发回、`execute` 执行），或者没做决定就结束了（`endedAs`：`cancelled`、`closed`），都没有就是在等你审阅。不再从请求算，所以交它的会话删掉了，版本照样知道自己的状态：

| 值 | 显示 | 含义 |
|---|---|---|
| `pending` | 等你审阅 | 还在等你 |
| `revised` | 已发送 | 批注发给了 Agent |
| `executed` | 已执行 | 已经另起执行会话去做 |
| `cancelled` | 已作废 | 交上了更新的一版。只有这一种来源；回合被打断、会话结束、Issue 结束都不作废它。迁移前的数据保留原值（当时打断、进程结束也会作废） |
| `closed` | 已回答 | 回答送到时 Server 正在重启，内容没有保存下来；产物的版本也是这个状态 |

代码：`schema.ts` 的 `ISSUE_ITEM_TYPES`、`PLAN_DECISIONS`、`PLAN_ENDINGS`；`domain/views.ts` 的 `versionState`；`packages/http/src/items.ts` 的 `VersionState`；显示名在 `apps/web/src/lib/plan-review.ts` 的 `PLATE`。规则见 `server-api.md`「Issue 的 item」。

### 提交与文件

提交（submission）是一条会话在一个回合里、为一种目的交上来的东西。只有生效的回报会写提交，一份回报每种最多一条，提交的 `reportId` 指回它（Reporter 之前的提交没有）。

| 种类 `kind` | 显示名 | 内容 |
|---|---|---|
| `verification` | 验证 | 结论（verdict）、结论说明、待确认项、报告、证据。Reporter 之前的验证有的作废了（`invalidatedAt` 不为空），标「未生效」，仍留在列表里；回报生效时写的验证不会作废。 |
| `review` | Code Review | 结论说明、报告、证据，没有 verdict。 |
| `artifacts` | 产物；页面上叫「一批」 | 标题（Agent 用 `--title` 给的这一批的名字）和这一批变了的产物文件。 |

序号（`number`）在同一个 Issue、同一种类里从 1 数：验证和 Code Review 的页面写「第 N 次」，`vibench submission verification|review --number N` 按它取；产物提交的序号页面不显示。页面上的「验证记录」「Code Review 记录」只是两个区块的标题，指那一种的提交列表。

文件（file）是存下来的一个文件：不超过 1 MiB 存字节，更大的只记所在设备和路径。它本身没有类型，是什么由指向它的地方决定：被提交指向时看角色，产物的版本和 Issue 的附件各自用 `fileId` 引用文件。

| 角色 `role` | 叫法 | 说明 |
|---|---|---|
| `report` | 报告 | 验证或 Code Review 的 Markdown 报告，固定名 `verification-report.md`、`review-report.md`。 |
| `evidence` | 证据 | 验证或 Code Review 交的截图、日志等，每次都是新文件，不按名字累加。两种记录里都标「证据」，没有时写「这一次只交了报告，没有证据。」或「这一次没有证据。」 |
| `artifact` | 产物 | 产物提交里的文件，同时是那个产物 item 的一版（`FileRef.artifact`）。 |
| `verification_plan` | 验证方案 | Reporter 之前单独交的验证方案，只有旧的验证有。 |

**材料树**（`AgentIssueTree`）：一个 Issue 的描述附件、plan 各版、各批产物、各次验证和 Code Review 按类型分组成的一棵树，只有名字、序号、状态和文件数，不含内容。会话说明里的 `{{issueMaterials}}` 是会话创建时的那棵，`vibench tree` 读现在的；两者由 `@vibench/prompts` 的 `renderIssueTree` 拼出，规则见 `server-api.md`「Agent 命令行」。树里的「without a submission」是没有产物提交带来的旧产物版本；「read as」后面是迁移改过名的产物现在的名字，读它时用这个名字。

代码：`schema.ts` 的 `SUBMISSION_KINDS`、`SUBMISSION_FILE_ROLES`、`submissions`、`submissionFiles`、`files`；`packages/http/src/submissions.ts` 的 `SubmissionKind`、`FileRole`、`FileRef`；「第 N 次」、两个区块和「证据」在 `apps/web/src/features/submissions/SubmissionSection.tsx`，产物的「共 N 批」在 `features/artifacts/ArtifactsSection.tsx`、`AllArtifactsDialog.tsx`。规则见 `server-api.md`「Issue 的 item」「提交」。

## 会话

会话是 Agent 的一次运行（Claude Code 会话、Codex thread 或 Antigravity 会话），属于一个 Issue，运行在一台设备上。以下几种情况会另起一条会话，最新的那条成为主会话：
- 执行 plan；
- 合并；
- 接力；
- 用户新建。

| 词 | 值 | 说明 |
|---|---|---|
| 主会话 / 旧会话 | — | 最新的一条是主会话，只有它影响 执行状态和关注。旧会话（Web 上叫「较早的会话」）也能发消息、打断、恢复、回答。 |
| role | `coding` / `side` | `coding` 是做事的会话；`side` 是 Reporter 等辅助会话，不接受用户命令；自身事件不直接影响 Issue，由回报应用推进业务。 |
| 来源（source） | 见下表 | 这条会话为什么被创建。来源决定创建入口；用途另看 purpose，二者都不从 name 推断。 |
| 用途（purpose） | `planning` / `design` / `default` / null | 初始会话按 initialKind 保存；手动规划为 planning，其他和历史会话为 null。它描述会话做什么，不表示从哪个入口创建。 |
| name | — | 创建时定下的短名字，比如 `planning`、`design`、`default`、`execution`、`merge`，或者用户自己起的。原样显示，以后不改。新建会话不填时由 Server 起（自动 Name，API 74）：模板的类型名（空白 `manual`，内置 `planning`、`design`、`rework`、`verification`、`review`，自建模板用它的 sessionName），同一 Issue 里第一条用它，之后 `-1`、`-2`…，按这一类型已有几条会话编号，撞名就顺延，最长 24 个字符；自动开的验证、Code Review 和手动开的一起编号。类型看会话的模板；请求的模板和 kind、purpose 必须一致，所以手动的验证、Code Review 按实际种类编号。规则在 `domain/session-names.ts`，见 `server-api.md`「name、title、source 与回合数」。 |
| title | — | 一行说明这条会话在做什么，用户可以改。新建的会话由 Reporter 第一次回报时依据 Goal 写。没有 title 时显示 Goal 的前 100 个字符（一行），再没有才用第一条消息第一个非空行（标题回退，Web 和 Agent 端相同；换行认 CRLF、LF、CR、U+2028、U+2029）。 |
| Goal | `goal` | 新建会话时用户写的这条会话要做什么，原样保存、不能改，最多 2000 个字符；Web 把它作为 `Goal:` 段接在第一条消息末尾，内置提示词让 Agent 按它定范围。其余会话和 API 74 之前的会话没有。 |
| 回合（turn） | `turn_end` 条目 | 从发一条消息（或 Agent 自己开始）到 Agent 交回结果。结果（`outcome`）有四种：`completed`、`interrupted`、`error`、`usage_limit`。`turns` 数结束条目；会话栏和展开的会话卡片按有消息或步骤的块编号，单独的压缩或空结束不占号。 |
| 在工作（busy） | `busy` | 回合进行中，或者后台任务数不为零。 |
| 后台任务 | `backgroundTasks` | Agent 放到后台运行的任务数。 |
| 在等你 | `waitingForUser` | `question`、`plan`、`other` 或 null，由还在等的请求算出来。 |
| 可恢复 | `canResume` | 进程不在了，但有 Agent 的会话 ID，可以带着上下文恢复。已结束的 Issue 上永远是 false。 |
| 暂停连接 | `paused` | 随 Dispatcher 中断时 Agent 没在工作，或者空闲释放了进程，Server 不自动恢复。 |
| 升级前的会话 | `readOnly: 'legacy'` | 第 6 期升级前创建的 Issue 会话，时间线仍可查看。要继续时新建会话，已有 plan 可以执行。 |
| 只读的会话 | `readOnly`：`legacy` / `dead` / null | 非空时这条会话只能看，写的入口回 409 `session_read_only`；`legacy` 是升级前的 Issue 会话，`dead` 是设备上已经没有它（会话库丢了，或设备拒绝打开）。Web 状态行写「只能查看」，要接着做就新建会话；它里面还在等的提问和权限请求也只能看，牌子写「只能查看」。它交的 plan 版本带 `sessionReadOnly`，不能发回、可以执行。 |
| 还没上时间线的输入 | `pendingInputs`，`state`：`waiting` / `failed` | Server 收下、还没成为时间线条目的输入。Web 在时间线末尾显示：`waiting`「等待设备接收」，`failed`「未送达」（`apps/web/src/lib/labels.ts` 的 `pendingInputLabel`）。 |
| 空闲释放 | `pausedBy`：`idle` / `manual`；`idleSince`、`release`（只在 Server） | 会话等你超过时限（`VIBENCH_IDLE_TIMEOUT_MINUTES`，默认 60），Server 停掉进程，转成暂停连接；`manual` 是在设备页的进程清单里点【释放】手动释放的。时间线写「空闲超过 N 分钟/小时，进程已释放」。 |
| 自动恢复 | `autoResume`：`continue` / `idle` | Dispatcher 重启时会给会话打上标记：`continue` 表示当时在工作，回来后自动恢复并代发 `Continue.`；`idle` 表示当时没在工作，就保持暂停连接。 |
| 会话说明 | `sessionNote` | 见上面「容易混的词」。 |
| 系统说明 | `systemAppend` | 见上面「容易混的词」。 |
| 总结 | `summary`、`summaryStatus` | 会话自己写的总结文件（比如 私有会话归档 下的），由 Side Agent 找出来，Vibench 只读不写。`summaryStatus` 有四种：`locating` 在找、`found` 找到了、`not_found` 没有、`failed` 出错。 |
| context 占用 | `contextUsage` | Agent 的 context 用了多少，按 Agent 自己终端上的算法换算成百分比。 |
| 会话详情 | `ContextMakeup`、`SessionDetail` | 从 Coordinator 标题菜单或 Worker 卡片的「当前会话」点开的弹窗：Agent、模型、Effort，和 context 花在哪。界面上的几类：系统说明、工具说明、项目和你的说明（开工前就占着的），收到的消息、它自己写的、工具返回的内容、压缩后的摘要（干活时积累的）。和 Debug 的 Inspect context（逐条看记录）是两样东西。 |
| 时间线条目（item） | `session_items` | 从原始事件推出来、可以直接渲染的会话记录：`user_message`、`assistant_text`、`tool_call`、`request`、`turn_end`、`session_started`、`session_ended`、`interrupt`、`session_interrupted`、`unrenderable_event`、`compaction`（压缩上下文）、`context_cleared`（`/clear` 清空了 claude 的上下文，不算回合的内容），以及不从事件推出、由 Server 停后台任务时写的 `background_stopped`（`reason` 为 `orphan`：已结束的子 agent 留下的；`timeout`：主回合结束后等满时限）。它和会话就绪、打断一样不算回合的内容。页面上那一行的文字（「停掉了已结束的子 agent 留下的后台任务：…」「后台任务在回合结束后等了 N 分钟，已停止：…」）在 `apps/web/src/lib/labels.ts` 的 `backgroundStoppedLine`。`turn_end` 带 `backgroundPending: true` 表示回合结束时还有后台任务在跑。 |
| 原始事件 | 设备库 `as_events` | 驱动产生的原生事件。设备库里 Claude 图片只留类型和字节数，Codex 每回合只留最后一份累计 diff。排查时在会话所在设备读取；升级前的 Issue 会话只能从升级前备份读。 |
| 代发（origin） | `MessageOrigin` | 不是用户逐字写的消息，标明由谁拼出来：`auto_resume`、`question_answer`、`plan_review`、`usage_limit_auto`、`usage_limit_manual`、`background_timeout`（后台任务等满时限、停掉之前告诉 Agent）、`merge`、`rebase`、`review`、`verification`、`planning`、`design`、`execute`。后三项分别显示「按规划 / 设计 / 执行提示词生成的消息」；关闭 plan mode 的初始规划使用 planning；开启时仍发原文。回合卡标题下和动态里的那一句（如「Server 代发了后台任务超时被停止的消息」）在 `apps/web/src/lib/activities.ts` 的 `messageOriginNote`，时间线上那一行按送达情况的说法（如「后台任务超时被停止，已让 Agent 收尾」）在 `apps/web/src/lib/labels.ts` 的 `serverMessageLine`。 |

Coordinator 的代发项包括 `coordinator_batch`（送给 Router 的 batch）、`coordinator_router`（Router 发给 Worker 的消息）和 `coordinator_first_input`（Worker 的第一条输入）。前两项在页面上写「发给 Coordinator 的一批话」「Coordinator 发来的话」。 输入来源 `coordinator_worker` 显示「另一个 Worker 发来的话」。交给 deputy 判断的题是 `coordinator_questions`，显示「交给它判断的 Question」。

会话来源：

| source | 是什么会话 |
|---|---|
| `start` | Issue 的第一条会话，重试时沿用。用途由 purpose 区分规划、设计、默认。 |
| `execute` | 执行会话：执行一版 plan，`previousSessionId` 指向规划会话。 |
| `merge` | 合并会话：把 worktree 的任务分支合回目标分支。 |
| `rebase` | rebase 会话：把 worktree 的任务分支 rebase 到目标分支上，之后在 worktree 里接着做。只动 worktree，不占主分支，不跑 Reporter。 |
| `manual` | 用户未指定 kind 新建的普通会话，包括「返工」「规划」「设计」模板；规划模板仍是 manual，purpose 为 planning，设计模板仍是 manual，purpose 为 design。 |
| `review` | Code Review 会话，由回报触发自动接力，或用户以 kind `review` 手动新建。 |
| `verification` | 验证会话，由回报触发自动接力，或用户以 kind `verification` 手动新建。 |
| `report` | Reporter：回合结束后代主会话整理事实、交回报的辅助会话（role `side`），见「Reporter 与回报」。 |
| `summary` | 历史找总结辅助会话；新回报使用 report。 |

会话状态（这是进程的状态，不是 Issue 的状态）：

| 值 | 显示名 | 含义 |
|---|---|---|
| `starting` | 启动中 | 已向设备提交启动，Agent 尚未就绪 |
| `running` | 运行中 | 进程活着 |
| `interrupted` | 已中断 | Dispatcher 重新连上时，这条会话的进程已经没了 |
| `ended` | 已结束 | 进程正常结束 |
| `failed` | 已失败 | 进程没启动起来，或者以错误结束 |

进程结束的原因（`endReason`）有四种：
- `exited`：进程已退出；
- `stopped`：进程已停止；
- `failed`：进程异常结束；
- `shutdown`：Dispatcher 退出时结束了进程。

代码：`schema.ts` 的 `sessions`、`SESSION_STATUSES`、`SESSION_SOURCES`、`SESSION_PURPOSES`、`SUMMARY_STATUSES`、`AUTO_RESUME_MODES`；`packages/http/src/sessions.ts`（`Session`、`TurnOutcome`、`WaitingForUser`、`MessageOrigin`、`Delivery`）；显示名在 `apps/web/src/lib/labels.ts` 的 `SESSION_STATUS`、`END_REASON`。规则见 `server-api.md`「会话」「Dispatcher 重启之后」。

### 会话上的操作

| 操作 | 说明 |
|---|---|
| 发消息 | 原样发给 Agent。消息有送达状态 `Delivery`。 |
| 打断（interrupt） | 让正在进行的回合停下，进程还在。 |
| 恢复（resume） | 进程不在时，带着原来的上下文重新拉起，可以附一条消息。 |
| 重试（retry） | 主会话从头再发一遍它的第一条消息，沿用原来的配置快照。 |
| 继续（continue） | 额度用完后让 Agent 接着做。 |
| 新建会话 | 在已启动的 Issue 上另起一条，接替成为主会话。可以从会话模板开始。 |
| 停止（stop） | 结束会话的进程。确认通过、完成和取消会停掉 Issue 的所有会话。 |
| 删除会话 | 从最新的主会话往回删一条，连同它的时间线、提交和只属于这些提交的文件。它交的 plan 版本留着（不再指向会话，不能发回，可以执行）。剩下最新的那条接任主会话，删光就回到草稿；执行会话删掉后，它执行的那版 plan 重新等审阅。 |
| 清空会话 | 一次删掉 Issue 的全部会话，Issue 回到草稿；描述、附件、配置、worktree 和分支保留。删除和清空都只删 Vibench 的记录，不删 Agent 本地的会话记录。 |
| 压缩上下文 | Agent 将已有对话压成摘要后继续同一会话。时间线条目 `compaction` 记录进度、完成或失败，Claude 可展开摘要。 |
| 上下文已清空 | 不是清空会话：用户在会话里发 `/clear`，claude 换到一个新的会话 ID、另写一份记录，Vibench 的会话还是同一条。时间线上那一行是条目 `context_cleared`；会话的 `agentSessionId`、`transcriptPath` 跟着换成清空后的，恢复和提示词都用它。 |

## 提问与 plan（请求）

请求是 Agent 停下来等用户的东西，提问、plan 和权限请求用同一套。请求的状态：

| 值 | 显示 | 含义 |
|---|---|---|
| `pending` | 等你审阅 / 等你回答 | 还在等 |
| `answered` | 已回答 | 回答已经送到 Agent |
| `cancelled` | 已取消、已作废 | `closedReason: user` 表示你取消了提问，显示「已取消」。其他显示「已作废」，包括 `superseded`（被新提问取代）、`continued`（权限请求或历史提问随后续输入作废）和 Agent 撤回。Issue 动态从会话请求读取关闭原因，尚未读到请求时暂写「已关闭」。释放进程只把提问和原生 plan 标为 `detached`，仍可处理。plan 在新版提交或整份删除时作废 |

| 词 | 说明 |
|---|---|
| Coordinator 的 Question（`Q<n>`） | Worker 或 Router 写题并给出选项、影响和建议，只有 Router 能放行。用户的回答先送给 Router。状态为 `proposed`（还没发给你）、`open`、`answered`、`skipped`（提交时没答，显示「没回答」）、`cancelled`。替 Worker 问的题仍打开且 Worker 空闲时，状态显示 `waiting_user`。要用户看一个文件不发题，见「等你审阅」。 |
| 一组 Question（Question group） | Router 一次 `ask_user` 放行或新写的 1 到 6 个 Question，替同一个 Worker 问或都不替。每题仍有自己的短 ID 和状态，取消按题。一组记一次通知意图，用户一次提交写一条 `user.answer`，Router 醒一次（D301）。 |
| 顺便问（`/btw`） | 每次发问单开一个只读 Worker，角色 `btw`。回答只供 Coordinator 下次参考。可以在原会话「接着问」，空闲 10 分钟自动归档。没有回答就结束的记录是 `btw_failed`。首次输入来源是 `coordinator_btw`。 |
| autopilot 档位 | `off` 关、`low` 少问我、`mid` 开发不问、`high` 推到底。左下角和手机菜单里用一颗胶囊表示：左半截的方向盘开着时变绿，右半截三道线，三档依次绿一道、两道、三道，推到底时右半截底色也是浅绿。界面上说「自动」是跟随时段，「手动」是用户自己开关的。`by` 是 `schedule`（跟随主机时段）或 `user`（手动到指定时间）。 |
| 标注这道题 | 用户除了回答，还可在题上留下标记、原因、偏好或对试答的评价。总写全，和文件上的「标注」区分。 |
| 不该问我 | 以后同类选择由这个 Coordinator 按用户这次选的方向定，并说明定了什么。发布、花钱、删除、以用户名义说话或点名等用户的仍要问。 |
| 偏好 | 「你的判断偏好」里的一段。可用于所有项目，也可写明只用于当前项目。 |
| 系统提示词 | deputy 照着归类、估把握的整份英文说明，页面写「deputy 的系统提示词」。Vibench 内置一份，用户能改，也能恢复内置的。和「判断偏好」分开：偏好写用户自己怎么选，会插进这份说明里。 |
| 试答 | deputy 看一道题，说会怎么选，仍等用户答。`looking` 是正在试答，`look` 记用户主动要求（`asked`）或每题都看（`always`）。 |
| deputy 看过的 Question（`deputy`） | autopilot 开着时，要问用户的题先给 deputy 看。题的 `status` 不加新值，另有 `deputy.state`：`judging`「deputy 在看」（还是 `open`，不算在等你）、`decided`「deputy 选了 A：…」（`answered`，`answeredBy` 是 `deputy`，旁边有「改」；你改过的写「你改成了 B：…」）、`left`「留给你定：〈理由〉」（没有理由的是没判断出来，写「deputy 没看成，等你定」）、`returned`「deputy 退回：〈缺什么〉」（`missing` 写明缺什么，补上后另问一题，`again` 记原题号）。`decided` 而 `sure` 低于 70 的加「没把握」。输入框上面和列表里写「deputy 替你定了 N 题」，首页和 Deck 的行上写「deputy 定了 N 题」。文字在 `apps/web/src/lib/coordinator-question.ts`。 |
| autopilot 的系统记录 | `question_decided`：Thread 上写「deputy 替你选了 Q1；Q2、Q3 留给你」，退回的接「退回 Q3：〈缺什么〉」。没有代定和退回时不送 Router。`autopilot_switched` 记档位、来源和到期时间，写在「Autopilot」名下。`file_reviewed` 记先开工的文件和留给用户的选择，写「deputy 看了 A3-1：C4 留给你，其余先开工」，文件那一行写「16:20 已先开工」。`autopilot_report` 记早上的清单，`deputy_preferences_changed` 记 Router 改动的判断偏好。 |
| 考题、练习题、必过题 | 评测 deputy 用的三种题。考题：任何一版提示词都没见过，一批只考一次，考完变练习题。练习题：考过或调词用过，只拿来比，不出达标结论。必过题：从练习题里挑的该等用户的题，改词先跑。见 `deputy-eval.md`。 |
| 看过 deputy 定了什么 | 汇总的 `deputySeenSeq` 是这个用户看到哪一条，`deputyUnseen` 是之后又定了几道、还没被改的，页面写「deputy 定了 N 题」。打开列表就记下，每个用户各记各的。 |
| 答题面板、组卡 | 答题面板在 Thread 栏或 Workers 栏下部浮出，逐题展开，允许跳过，选完后整组提交（D302、D303）。组卡出现在 Thread 的提问处或 Worker 会话中，每题一行写状态；组里有题可答时，点卡打开答题面板。 |
| 提问（question） | Agent 问用户的问题，可以一次问几题。阻塞的提问会让关注变成 `question`。 |
| 提问前的回复 | 同一回合里，Agent 在提问之前写的最后一段话。从请求往前找，遇到用户消息或更早的请求就停。 |
| plan | Agent 在 plan mode 里交出的计划，或 Reporter 从会话写的 plan 文件交上的快照，每交一次是一版。plan 属于 Issue：会话结束、被删，它照样在等你审阅。 |
| 权限请求（permission） | Agent 要用一个需要用户同意的工具（目前是 plan mode 里写文件）。Server 自动允许每一个（`decision.auto`）；自动允许没送到时用户「允许」或「拒绝」这一次调用。决定存在 `decision` 上。卡片的牌子：「已自动允许」「等你决定」「已允许」「已拒绝」，`detached` 的显示「已作废」（那次调用已随进程没了，不能再决定），只读的会话里还在等的显示「只能查看」。 |
| detached | 提出这个请求的进程随 Dispatcher 重启没了，但请求仍然可以回答，Server 会把回答作为消息转给 Agent。 |
| 批注（annotation）/ 整体意见（comment） | 审阅 plan 时，针对原文某一段写的意见 / 针对整版写的意见。发出之前是草稿。 |
| 发回（revise） | 把批注发给 Agent，让它改 plan。 |
| 执行（execute） | 采纳这一版 plan，另起执行会话去做。 |

提问的牌子和关闭说明见 `apps/web/src/lib/question.ts` 的 `cardView`，plan 见 `lib/plan-review.ts` 的 `REQUEST_PLATE`，权限请求见 `lib/permission.ts`。类型见 `packages/http/src/sessions.ts` 的 `RequestState`、`RequestItem` 和 `packages/http/src/requests.ts` 的 `PermissionDecision`。规则见 `server-api.md`「回答提问」「取消提问」「权限请求」「审阅 plan」。

### 工具调用的状态

Agent 用一次工具调用发起请求（`AskUserQuestion`、`ExitPlanMode`），请求条目的 `toolUseId` 指向它。时间线上一次工具调用的状态（`ToolCallState`）：

| 值 | 显示 | 含义 |
|---|---|---|
| `running` | 运行中 | 还没有结果，回合还在进行 |
| `done` | 完成 | 有结果 |
| `error` | 出错（Worker 的步骤写「失败」） | 结果是出错的。用户打断时的出错、带整体想法回答提问时的驳回不算，分别是未完成、完成 |
| `unfinished` | 未完成 | 没有结果：回合、进程或会话结束了，或者被用户打断 |

Web 另外推出几种显示，不是存下来的值：Agent 正用这次调用等你时显示「等你回答」；**用户处理过的提问和 plan，那次调用没有结果时**（执行 plan 停掉了规划会话；`detached` 的请求回答了）不写「未完成」，写你做了什么，用请求和 plan 版本已有的显示名：「已回答」（提问回答了，或 plan 的版本还没读到、回答没保存下来）、「已发送」（plan 的版本 `revised`）、「已执行」（版本 `executed`）。权限请求不算。请求改回等待中时显示跟着回去。

代码：`packages/http/src/sessions.ts` 的 `ToolCallState`；推导和显示名在 `apps/web/src/lib/timeline.ts` 的 `handledCalls`、`toolCallState`、`callStateLabel`。规则见 `server-api.md`「会话视图」。

## Reporter 与回报

做事会话的开发进度只看刚结束的回合。Reporter 对照这段时间的提交、当前未提交文件和本回合记录，确认哪些改动属于它。只改文档、调研或设计仍记为没有开发。

Reporter 是代主会话整理事实的辅助会话（source `report`，role `side`）；旧找总结会话的 `summary` 来源保留供历史显示。回报把开发进度、验证结论、证据和产物分开保存，先暂存，Reporter 正常结束且主会话仍有效时才生效；生效时产生提交（见「提交与文件」），最多一条验证、一条 Code Review、一条产物。被替换的暂存不产生提交，也不建文件和产物版本。

| 词 | 值 / 操作 | 说明 |
|---|---|---|
| 回报（session report） | `session_reports`；`vibench report` | Reporter 用 `vibench report` 交的一份：开发进度、是否验证、结论、报告、证据、产物、总结。先暂存（`staged`），Reporter 正常结束且主会话仍有效时生效（`applied`）并产生提交；被同一 Reporter 后交的替换是 `superseded`；Reporter 失败、主会话有了新输入、被接替或 Issue 结束时作废为 `void`。这两种都不产生提交。 |
| 回报的判定与后续 | `TurnReport`；`lib/turn-report.ts` | 每个结束条目取自己最近一份生效的回报。开发显示「做了开发 / 开发没做完 / 没做开发」，验证显示「做了验证 / 没做验证」，有结论时加「通过 / 不通过 / 待你确认 N 项」。标签和结论折起最多三行；展开显示文件、待确认项和「之后」，后续会话的编号与会话列表一致。整理中或失败按本次尝试的结束条目显示。 |
| 整理中 | `session.report.status === 'reporting'` | Reporter 正在整理主会话这一回合的结果，会话行和 Issue 状态提示显示「整理中」，重新回报按钮显示「整理中…」。这是回报状态，不是主会话在工作（`busy`），也不是 `run.status` 或会话的 `status`。 |
| 重新回报 | `POST /api/sessions/:sessionId/report` | 对主会话最近一回合重新运行 Reporter，可能更新结论或开启后续会话；不是重新执行开发任务，也不只是重读总结文件。只在未结束 Issue 的主会话空闲、没有等用户、没有整理、非 plan mode 且来源不是 report/summary 时可点；merge 仅在 To Merge 支持。 |

取值在 `packages/http/src/sessions.ts` 的 `Session.report`；「整理中」显示在 `apps/web/src/lib/session-card.ts` 的 `sessionLamp`、`lib/issue-header.ts` 的 `headerState` 和 `components/issue-state.tsx`；按钮显示名在 `apps/web/src/features/workbench/SessionSummary.tsx` 的 `ReportAgain`，可用条件在 `lib/reporter.ts` 的 `canReport`，请求在 `lib/api/client.ts` 的 `reportSession`。

验证档位 `verificationMode` 是 `auto`（自动，默认）或 `off`（不验证），只决定是否自动开验证会话；已经做过验证的结论照常处理。结论 `needs_user` 表示还有明确列出的项目需要人确认，与 `pass` 一样进入待验收，`fail` 保持进行中。

档位取值在 `packages/http/src/issues.ts`，界面勾选框在 `apps/web/src/features/issue/FollowUpList.tsx`（勾上为 auto，取消为 off）；结论的显示名（「通过」「不通过」「待你确认」）在 `lib/labels.ts` 的 `VERDICT_NAMES`，结论标记和动态都引用它，标记的颜色在 `features/submissions/verdict.tsx`；关注标签和「开发完成，等你看」在 `lib/attention.ts`，确认项数量在 `features/workbench/PendingAction.tsx` 的 `ReporterNote`。

一轮开发从最近的 `start`、`execute` 或 `manual` 会话开始；只把首条消息带对应系统 `origin` 的 Review、验证会话算作自动开启。同一轮最多自动开一次各类会话。手动开的 Review、验证会话没有该 `origin`，不占自动次数，也不开始新的一轮。

代码：`apps/server/src/domain/issue-sessions/report-decision.ts`、`reports.ts` 和 `schema.ts`。生命周期和调度见 reporter.ts、sessions/service.ts；设计见 [Reporter 一期 spec](../plans/2026-11-07-reporter/reporter-handoff.md)。

## 初始会话与后续会话

**初始会话**是 Issue 启动时的第一条会话，初始类型 `initialKind` 三选一。新建默认选「规划」；启动后类型、模型和开法只读。

| 值 | 显示名 | 首条消息与开法 |
|---|---|---|
| `planning` | 规划；Issue 上是「规划 · plan mode」 | 发描述原文，以 plan mode 规划，交 plan 后等审阅。当前 plan mode 固定开。 |
| `design` | 设计；Claude 开 skill 时是「设计 · 设计 skill」 | 按「设计」提示词生成，描述原样代入；Claude 开设计 skill 时提示词点名 artifact-design，关 skill 或用 Codex 时写明页面规范。 |
| `default` | 默认 | 发描述原文，由 Agent 决定怎么做，不开启 plan mode。这里的「默认」是类型名，新 Issue 默认选中的是上次新建 Issue 时选的类型，还没新建过时是规划。 |

**设计 skill**是设计会话专用的 Claude 开法，带上 artifact-design、artifact-diagramming。`designSkills` 默认开；只把这条会话的 Artifact 快照从 off 提到 design_skills，已有 on 不降级。Issue 设置不变，后开的会话重新按 Issue 的运行方式合成。新建会话的「设计」模板也有这个开关，默认和 Issue 一致，开出的会话照同样的规则提档。带不带它都用设计提示词，差别只在提示词的 `{{pageFormat}}`；Codex 没有设计 skill，提示词里写明页面规范。附件路径替换照常进行。

**后续会话**是界面上原「会话接力」的名称：执行、Code Review、验证、合并四行，不编号。执行固定勾上，标「有 plan 时由你开始」；Code Review 默认不勾，验证默认勾上；合并标「跟随工作区」，主分支不用合并。自动接力只指 Reporter 后开启 Review / 验证，并不包含用户启动执行或合并。

**执行的配置**由 Issue 的 executeAgent / executeModel / executeEffort 保存，三项全空表示跟随提示词页的执行默认；那里也没设时用内置默认：Claude Code、最新的 Opus（存成 `opus`，开会话时取设备上版本最高的那个）、xhigh（这个模型不支持 xhigh 时取最高档，没有 effort 时为空）。它与初始 agent / model / effort 无关，也是空白、返工、自建模板新会话的默认。其他后续会话各自自选优先，再取各自提示词页默认，再落到执行的结果。已启动 Issue 可改执行配置，只影响之后的新会话。

**规划会话**可以从初始会话创建，也可以从新建会话的「规划」模板创建：后者 source 是 manual、purpose 是 planning，预填初始模型配置，plan mode 固定开，草稿留空，由用户填写规划要求。**设计会话**同样有两种来源：初始会话，或新建会话的「设计」模板（source 是 manual、purpose 是 design，预填初始模型配置，不用 plan mode，草稿是渲染好的「设计」提示词，不带 origin）；两种来源的会话，目录占用、Reporter 回报规则相同。会话名不能作为用途判断依据。已有会话的名字与 purpose 不回填；旧 Issue 按 planMode 迁为规划或默认，execute 三项复制升级前的模型配置。

取值：`apps/server/src/db/schema.ts` 的 `INITIAL_KINDS`、`SESSION_PURPOSES`；`packages/http/src/issues.ts` 的 `InitialKind`。显示名：`apps/web/src/lib/initial-session.ts` 的 `INITIAL_KIND_NAMES`、`initialSessionLabel`、`configTitle`、`PLAN_MODE_NOTE`、`PLAN_MODE_LACKING_NOTE`；后续行名在 `lib/follow-ups.ts` 的 `FOLLOW_UP_NAMES`，组名和标签在 `features/issue/FollowUpList.tsx`。执行取值在 Server `domain/issue-sessions/follow-ups.ts` 的 `followUpSelection` / `BUILT_IN_EXECUTION`，Web `lib/follow-ups.ts` 的 `executeSelection`。规则见 [初始会话与后续会话](web/follow-ups.md)、[Agent 配置](web/agent-config.md)。

## 自动接力与验证

| 词 | 值 | 说明 |
|---|---|---|
| 接力（follow-up） | `FollowUpKind`：`review` / `verification` | Reporter 正常结束后，Server 按已生效回报和当前设置开启下一环；一轮各最多一次。显示名是「Code Review」「验证」。 |
| Agent 默认种类 | `AgentDefaultKind`：`execute` / `review` / `verification` / `merge` | 提示词页的默认 Agent；执行和合并由人启动，不属于自动接力的 `FollowUpKind`。 |
| 待启动的后续会话 | 回报的 followUp / followUpAt | 已生效回报记录下一环，事务认领后创建会话；重启可恢复未认领任务。没有用户申请或取消登记。 |
| Code Review | source `review` | 审查改动，交审查报告。勾选开关是 `autoReview`。 |
| 验证会话 | source `verification` | 对照需求、plan 和额外验收要求做验证，写报告和证据后结束回合，由 Reporter 交结论。设置为 verificationMode（auto/off）。 |
| 自我验证 | 做事会话已执行验证 | Reporter 记录事实与结论，不受 verificationMode 是否自动影响。没有单独的 self_verification 提示词。 |
| 结论（verdict） | `pass` / `fail` / `needs_user` | 通过 / 不通过 / 待你确认。Reporter 正常结束后生效；通过和待确认进入 pending_acceptance，不通过保持 running，关注为对应 verification_*。「待你确认」只在 Issue 还等这次验证时当请求显示；处理过或被更新的验证取代后，会话列表不再标它，卡片、会话栏和验证记录里改成灰色（`kb/docs/web/follow-ups.md`「结论和报告」）。 |
| 第 N 次 | 提交的 `number` | 一次验证或 Code Review 交上来的结论、报告和证据是一条提交，页面上写「第 N 次」。验证和 Code Review 各自计数，见「提交与文件」。 |
| 返工 | 内置会话模板 | 不接受验证结论时（没通过、待你确认，或通过了但你不认可），开一条带上验证报告的新会话（source `manual`）。待你处理的「返工」按钮打开折叠的新建会话弹层：只写要改什么（可不填，不填由 Agent 按最近一次验证和 Reporter 的回报自己判断）。 |
| 确认通过（用户） | `accept`，Issue 在 In Review 时 | 确认 Agent 的验证结论。worktree Issue 还有待合并的工作时进入 To Merge；主工作区或已无待合并工作时进入 `done`。 |
| 完成（用户） | `accept`，其他时候 | 直接结束 Issue，去向同上；动态记 `accepted { direct: true }`。头部只在「开发完成，等你看」和 To Merge 里「已合并，还有项目要你确认」时露出（手机布局下排「⋯」第一项），Agent 只是停下来（回合结束）时收在「⋯」里。 |

代码：`packages/http/src/follow-ups.ts`、`verification.ts`、`submissions.ts`；`schema.ts` 的 `VERIFICATION_VERDICTS`、`SUBMISSION_KINDS`；接力的显示名在 `apps/web/src/lib/follow-ups.ts` 的 `FOLLOW_UP_NAMES`，结论的在 `apps/web/src/lib/labels.ts` 的 `VERDICT_NAMES`（`verdictLabel`）。规则见 `server-api.md`「接力与 Agent 验证」「提交」。

## 额度

| 词 | 值 | 说明 |
|---|---|---|
| 额度用完 | 状态 `usage_limited`，关注 `usage_limit` | 主会话的 Claude 明确报告额度用完了。旧会话撞到额度只记在它自己的时间线上。 |
| 额度等待 | `usageLimit.phase`：`waiting` / `continuing` | 在等额度重置 / 正在发继续消息。 |
| 自动继续 | `continueAt` | 重置时间在 24 小时以内时，到点后大约一分钟，Server 代发继续消息。 |
| 要手动继续的原因 | `manualReason` | `beyond_horizon`：重置在 24 小时以后<br>`reset_unknown`：不知道重置时间<br>`rearm_cap`：连续撞到额度<br>`cancelled`：你取消了自动继续<br>`halted`：Claude 保护暂停期间不自动继续 |
| 额度窗口 | `window` | `five_hour`「5 小时额度」、`seven_day`「7 天额度」。 |
| 设备的额度 | `agent_quota` | 每台设备上每个 Agent 最近一次已知的额度。接口给已用的百分比，页面一律写**剩余**。 |
| 快用完 / 用完了 | 页面算的，没有枚举 | 剩 10% 以下或 Claude 自己警告 / 一点不剩。没有数字时不说这两个词，写「Claude 没有报告」「已经重置，Claude 下次回复后更新」或「用量未知」。 |
| 7 天 · Fable | `seven_day_overage_included` | Fable 单独的 7 天额度。名字是从数据推断的：它只随 Fable 的会话出现。 |
| 额度提醒 | `coordinator.yaml` 的 `quota_alerts`；快照的 `quotaAlerts`；系统记录 `quota_alert` | 某种 7 天额度剩得比用户设的线还少时，告诉这台设备上的 Coordinator，并把用户在规则里写的要求（`instructions`）原样交给它。一条规则是 `{ agent, below, instructions }`。同一条规则对同一种额度，恢复之前只提醒一次。供 Coordinator 参考（`info`），不叫醒它。Thread 上写「额度提醒：Claude 的 7 天额度还剩 4%（低于 5%），12 月 25 日 09:00 重置。已把配置里的要求告诉 Coordinator」，下面是要求的原文。规则见 `coordinator/foundation/12-sessions-clock-faults.md`「时钟」。 |
| 额度恢复 | 系统记录 `quota_recovered` | 提醒过的那种额度重置了，或者剩余回到线以上：之前的要求不再适用，让 Coordinator 把为它做的改动改回去。界面写「Claude 的 7 天额度已重置，已告诉 Coordinator 可以恢复原来的模型」。 |
| 额度提醒的开关 | `features.quota_alerts`；系统记录 `quota_alerts_switched` | 每个 Coordinator 一个，管它的全部规则，默认开。在首页那一行的「…」菜单和工作页的标题菜单里，写「关闭额度提醒」「打开额度提醒」，Thread 上写「你关闭了额度提醒」「你打开了额度提醒」。关的时候还有提醒没恢复，就同时告诉 Coordinator 那些要求不再适用；别的情况只在 Thread 上显示。 |

代码：`packages/http/src/sessions.ts` 的 `UsageLimitView`；显示名在 `apps/web/src/lib/usage-limit.ts`，设备的额度在 `apps/web/src/lib/devices.ts` 的 `quotaView`。规则见 `server-api.md`「额度用完之后」「设备 Agent 最近一次已知额度」。

## worktree 与交付

| 词 | 值 | 说明 |
|---|---|---|
| worktree Issue | 工作区 `worktree` | 在独立 git worktree 里做的 Issue，只能在主设备上运行。 |
| 任务分支 | `issues.taskBranch` | 新 Issue 是 `vibench/<序号>`；冲突时保存实际后缀（`-2` 至 `-20`）。旧已开始 Issue 保留原分支。worktree 的 `branch` 是已创建记录。 |
| 目标分支 | `target` | 建 worktree 时项目目录所在的分支，工作最后合回这里。 |
| 观测（observation） | `observation` | 最近一次查 git 的结果：领先、落后多少，分叉点（`mergeBase`），有没有改动、有没有冲突、是否已合并。以 git 为准，Server 不维护状态机。 |
| 基点 | `baseCommit` | 任务分支自己的工作从哪个提交开始：建 worktree 或重建时的起点，快进或 rebase 到目标分支之后跟着换。区分「还没有新提交」和「已合并」，也是 Code Review 看改动的起点。 |
| 落后 | `behind` | 目标分支上有、任务分支没有的提交数。worktree 标签上写 `↓N`，详情卡和 worktree 那块写「main 有 N 个新提交，这个分支还没有」；落后 10 个以上时 Issue 栏顶部提示先快进或 rebase。界面不再写「领先 N」「落后 N」：这个分支自己的提交写 `↑N`「这个分支有 N 个提交，main 还没有」；「等你合并」那一行写字不写符号：「把 vibench/12 合并到 main · 3 个提交 · 2 处未提交的改动」。 |
| worktree 标签 | `WorktreeBadge`、`worktreeTag` | 列表、看板卡片、Workbench 侧栏上 worktree Issue 的标签：分支图标加 `↑多 ↓少`，有没提交的改动加 `*`；会冲突琥珀色，目录丢失、回收失败红色，还没创建虚线，已回收淡色。不是状态牌。 |
| worktree 详情卡 | `WorktreeDetail`、`worktreeDetail` | 悬停或点 worktree 标签打开的卡片：worktree 的状态、分支、提交差异、没提交的改动、冲突和上次查看的时间。只用来看，操作在 Issue 页的 worktree 那块。 |
| 快进、Rebase | `worktree/fast-forward`；rebase 会话 | 让任务分支跟上目标分支。没有自己的提交、也没有未提交改动时 Dispatcher 直接快进（`git merge --ff-only`），不开会话；否则开一条 rebase 会话由 Agent 做。 |
| worktree 的状态 | `WorktreeState` | `active` 使用中<br>`missing` 目录丢失<br>`recycling` 回收中<br>`recycled` 已回收<br>`recycle_failed` 回收失败<br>由 Server 读取时现算，不存储。`missing` 就是 Issue 的「故障」：这个目录里的会话都不能继续，被外部删掉的由用户手动恢复后点「重新检查」，Vibench 回收过的由它在重新打开后重建。 |
| 合并 | 合并会话 | 由合并会话里的 Agent 按提示词去做，成功与否看 git。To Merge 中合并后，Server 确认任务分支已并入、worktree 干净且验证（若有）通过，自动完成并回收 worktree；没有待合并标记的中途合并不自动完成。 |
| 回收 / 重建 | `recycledAt` | Issue 结束后删掉 worktree 目录，并保留 `tmp/` 的拷贝；重新打开后在原路径重建。 |
| Coordinator 的 worktree | `crd_worktrees`、`CoordinatorWorkerWorktree` | Router 或 Worker 用工具建的 worktree，按设备、仓库目录和名字记，不属于某个 Worker 或 Task。可指定同设备上的其他仓库。用过的合入后，通常闲置 1 小时回收，未用过或被占用的按 `recycle_after`。目录和分支由系统定（`vibench/<名字>`，名字以字母开头，Issue 的是序号）。`state` 只有 `active`、`missing`、`recycled`，显示名同上。规则见 `kb/docs/coordinator/foundation/06-workspace.md`「worktree」。 |
| 认领 | `adopted` | 把已经在盘上、没有记录的 worktree 记下来，不新建。 |
| 接回来 | `restored` | 已回收、或目录不见了的 worktree 在原路径重新建出来。界面写「接回来」，不写「重建」。 |
| 交付（delivery） | `BranchDelivery` | 历史子设备会话推到主设备的任务分支：分支、提交、提交时间。 |

代码：`schema.ts` 的 `issueWorktrees`；`packages/http/src/worktrees.ts`；显示名在 `apps/web/src/lib/worktree.ts` 的 `STATE_LABEL`。规则见 `server-api.md`「worktree Issue 的 worktree」「推送到主设备的分支」。

### 主分支持有与排队

主分支 Issue 在项目目录里改代码，排队的是 Issue，不是会话。规则见 `server-api.md`「主分支持有与排队」。

| 词 | 值 | 说明 |
|---|---|---|
| 目录（place） | 项目 + 设备 + `cwd` | 判断谁和谁抢同一份工作区的单位。合并的目录是主设备的项目目录。 |
| 改代码的会话 | `Session.writesCode` | 创建时定下的快照：执行 plan、直接执行、验证、合并是；规划、设计、Code Review、Reporter、plan mode 不是；手动新建由「改代码（占用主分支）」开关决定，默认开。 |
| 持有、占用主分支 | `Issue.run.mainHold` | 从第一条改代码的会话启动起持有，停下来等人（包括等你验收）、出错、额度用完、搁置都不放开；结束、Agent 验证通过或你释放时放开。worktree Issue 只在合并期间持有项目目录。`mainHold.deviceId`、`cwd` 是它占着的那处目录。列表上的占用标签写「⧗ 占用」，Issue 概况和 Issue 信息里写「⧗ 占用主分支 · 3 小时」，都不写有几个在等它。 |
| 排队、排队中 | `Issue.run.queue`；状态 `waiting` | 被挡住的执行 plan、直接启动、新建改代码的会话、合并进队列，先来先到。`blockers` 是挡着它的：持有者，然后是排在它前面的。Web 写「排队中 · 第 2 位 · 等 #12、#15」。 |
| 排队标签、占用标签 | `QueueBadge`、`HoldBadge` | 项目的列表上和 Issue 概况里，排队中的 Issue 是「⧗ 排队 [2]」（概况里「⧗ 排队中 · 第 2 位」），占着主分支的是加粗、墨色边框的「⧗ 占用」（概况里「⧗ 占用主分支 · 3 小时」）。顺位只数排队的 Issue，从 1 起；占用者没有号。点开是排队卡片；Issue 信息的工作区里只是同样的样子（`inert`），不能点，卡片的那几行直接列在下面。看板卡片和 Workbench 侧栏卡片上没有。 |
| 排队条 | `QueueStrip`、`stripBlocks` | 项目页工具行上整个项目的排队：占用者实心方块在前，排队的空心方块按顺位，没人占用时第一块虚线，排队的超过 5 个写「+N」，几处目录分段。点开是排队卡片。 |
| 排队卡片 | `QueueCard`、`projectQueue` | 排队标签、占用标签、排队条打开的卡片：整个项目每处目录的占用者（灯、状态、占用多久）和排队的 Issue（顺位、要做的事、等了多久），每一行能点进那个 Issue；从占用者自己的标签打开时底部能释放主分支。由项目的 Issue 列表推出，跟着推送变。 |
| 准入 | `dequeued { outcome: 'started' }` | 目录空出来、设备在线时，Server 自动做队首要做的事，和直接去做的结果一样。暂时的错误留着下次再试，其他错误标失败、关注 `queue_failed`。 |
| 释放主分支 | `POST /main-branch/release`；`mainReleasedAt` | 你手动放开目录，Issue 的状态不变，队首随后开始。Agent 在工作或 Reporter 在整理时不能释放。 |
| 重新占用 | `mainReclaimedAt`；`main_reclaimed` | 放开后，它改代码的会话又开始工作（发消息、回答、恢复、重试都不排队）就重新持有，可能和期间开始的 Issue 同时写。输入框上方会先提醒。 |
| 立即开始 | `POST /queue/now` | 不等了，马上做排队的事，和持有者同时写这个目录。 |
| 取消排队 | `DELETE /queue` | 回到入队前的状态、类别和关注。 |
| 仍然执行 / 仍然开始 / 仍然合并 | `acknowledgeMainBusy` | 被挡住时不排队，直接做，和持有者同时写。 |
| 自动合并 | `Issue.run.autoMerge` | worktree Issue 合并那一行的「进 To Merge 后自动合并」：你点确认通过或完成、Issue 进 To Merge 时自动排队合并，不置 `merge_ready`。Issue 信息里写「合并：自动」或「合并：点 Merge 开始」。 |

规则代码：`apps/server/src/domain/issue-sessions/main-branch.ts`（持有）、`domain/issue-sessions/queue.ts`、`domain/issue-sessions/queue-pump.ts`（准入）；`packages/http/src/issues.ts` 的 `IssueQueue`、`MainHold`、`BranchHolder`；Web 的措辞在 `apps/web/src/lib/main-branch.ts`，状态名在 `lib/labels.ts`。

## Agent 配置与提示词

| 词 | 值 | 说明 |
|---|---|---|
| Agent | `claude` / `codex` / `agy` / `pi` | 显示为 Claude Code / Codex / Antigravity / Pi（`apps/web/src/lib/labels.ts` 的 `agentLabel`）。`pi` 只给 Coordinator 和它的 Worker 用，Issue 的会话不能用。 |
| Provider | `subscription` / `api` | Claude 的认证与计费来源。显示为「Claude 订阅」和「Claude API」。Codex 的 Provider 为 `null`。历史 Claude 会话的 `null` 显示「未记录」，运行沿用订阅。 |
| Claude API 凭证 | `ClaudeApiCredentialsView` | 账号保存的一份 Claude API Key。视图只显示脱敏预览、保存时间、是否无法读取和余额不足时间。 |
| Claude API 需要受保护的 Dispatcher 连接 | `claude_api_transport_unprotected` | 当前连接需要经本机 owner socket 或子设备 TLS 入口。API Key 发送前即拒绝，可按部署文档核对配置。 |
| Claude API 余额不足 | `balanceLowAt` | 这份凭证最近一次被报告余额不足的时间，对应凭证状态显示。 |
| Claude 认证来源不一致 | `authMismatch`、`auth_mismatch` | 会话记录的认证来源与预期 Provider 不符时使用。来源为 `none` 时写「未报告 API Key」，不推断具体的登录方式。 |
| Model / Effort | `model`、`effort` | 选定的模型和推理强度。`observedModel` 是 Agent 实际报告用的模型，两者分开显示。 |
| 配置快照 | 会话上的 `agent`、`model`、`effort`、`claudeRuntime` | 创建会话时定下，重试和恢复都沿用。之后再改 Issue 或账号的设置，只影响新会话。 |
| Agent presets | `agent_presets` | 账号保存的常用 Agent / Model / Effort 组合。 |
| Claude 运行方式 | `claudeRuntime`、`claudeRuntimeOverride` | Claude 会话怎么运行。账号在 Agents 页设一份，Issue 可以覆盖其中几项。 |
| 提示词 | `PromptKey` | 提示词页里用户能改的几段文字：<br>`planning` 规划<br>`design` 设计<br>`execute` 执行<br>`merge` 合并<br>`rebase` Rebase<br>`session_note` 会话说明<br>`rework` 返工<br>`reporter` Reporter<br>`review` Code Review<br>`verification` 验证<br>不改就用代码里的默认值。 |
| 会话模板 | `session_templates` | 新建会话时可以选的模板。内置「规划」「设计」「返工」「验证」「Code Review」分别使用 `planning`、`design`、`rework`、`verification`、`review` 提示词；用户自建模板才存入表。 |
| Reporter 配置 | `side_agent_settings` | 回报用的模型配置，只能是 Claude，默认跟随最新的 Sonnet（存成 `sonnet`）；HTTP 类型与设置 URL 保留 SideAgent 名字。 |
| 变量标签 | `PromptSegment` 的 `{ variable, value }` | 合并、Rebase、新建会话弹层的编辑框里，Server 代入的一段值收成一个标签（「标签：名称 \| 值」决定显示变量名还是值的开头）；提示词页的编辑框里，写对了的 `{{变量名}}` 也显示成标签，写错的标红色波浪线。标签只是显示，发出去的永远是全文。 |
| 展开改写 | — | 点变量标签，在提示里按「展开改写」：那一段就地变回文字，可以改。改过的底色变成琥珀色、标「已改 · 还原」；同一个变量别处还是原值时，编辑框下面提示「其余 N 处也改」。 |
| 你改过 | 时间线条目 `user_message` 的 `edited` | 合并、Rebase 的第一条消息这一次被用户改过（请求带 `prompt`，和 Server 拼的不一样）。时间线那一行和回合卡标题后面的小标签；重试沿用。只改这一次，提示词页的模板不变。 |

代码：`packages/http/src/prompts.ts`、`claude-runtime.ts`；`schema.ts` 的 `agentPresets`、`prompts`、`sessionTemplates`、`sideAgentSettings`。规则见 `server-api.md`「Agent、Model 与 Effort」「Claude 运行方式」「提示词」，以及 `kb/docs/agent-messages.md`。

## 设备

| 词 | 值 | 说明 |
|---|---|---|
| 设备 | `devices` | 一台运行 Dispatcher 的机器：Mac，或 Linux。Intel 芯片的 Mac 和 Linux 是试用。id 来自 Dispatcher 的 hello，例如 `dsp_…`。 |
| 平台 | `darwin-arm64`、`darwin-x64`、`linux-x64`、`linux-arm64` | 设备的系统和芯片，写法同 Node 的 `platform`-`arch`。出现在下载地址和发布文件名里。主机只能是 `darwin-arm64`。 |
| 设备程序 | — | 设备上要装的两个文件：Dispatcher 和命令行 `vibench`，每个平台各一份。Apple 芯片 Mac 的在主安装包里，别的平台的在 GitHub Release 上，SHA-256 由主机给出。 |
| 设备侧 | — | Dispatcher 进程和它启动的 Agent，和 Server 相对。指代码运行在哪一边，不是某一台设备；主设备上的 Server 不属于设备侧。能放什么见根目录 `AGENTS.md`「设备侧不出现业务的名字」。 |
| 允许借用 | `Device.updateProxyAllowed` | 这台设备升级时，直连 GitHub 不通才借用它的 Claude 代理。许可长期有效，随时可取消。`upgrade.downloadFailed` 的 direct 表示直连失败，proxy 表示借用也失败。 |
| 主设备 / 子设备 | `Project.deviceId` | 主设备是登记项目的设备，Issue 会话只在这里执行。其他设备相对该项目是子设备，仍可运行 Coordinator。 |
| 配对码 | `pairing_codes` | 把新设备的 Dispatcher 接入 Server 用的一次性码。 |
| 访问授权 / 访问闸门 | `device_access`；`ssh-gate` | 子设备只能经过闸门，用 SSH 读写主设备上的仓库，包括 clone、fetch、只读拷贝，以及推送 `vibench/` 分支。 |
| 检查清单 | `checkReport` | 设备的环境检查结果，每一项是 `pass`、`missing`、`fail` 或 `na`。 |
| Claude 保护暂停 | `claudeGuard.state`：`clear` / `stopping` / `halted` | `~/.halt.claude` 存在时，Dispatcher 停掉并拦住这台设备上的 Claude，Web 显示「正在停止 Claude」或「Claude 已暂停」。 |
| 隐私授权（macOS TCC） | 错误码 `privacy_pending`「在等你允许」/ `privacy_denied`「没有权限」 | macOS 对 iCloud 云盘、桌面、文稿、下载、云存储、外接卷这些受保护的位置要逐个程序授权。launchd 下运行的 `vibench` 第一次读到那里（例如指向 iCloud 云盘的 `~/.claude/settings.json`）时，系统在那台 Mac 的屏幕上弹框，有人点之前读文件的调用一直不返回，Agent 卡到期限。Dispatcher 在期限前用子进程探一下 Agent 的配置、会话的工作目录或项目的仓库，弹框在等就报 `privacy_pending`，被拒绝就报 `privacy_denied`，`detail` 每行一处位置。授权在「系统设置 → 隐私与安全性 → 文件与文件夹」里改。 |
| 协议版本 | `PROTOCOL_VERSION` | Server 与 Dispatcher 之间协议的版本。 |

代码：`schema.ts` 的 `devices`、`deviceAccess`、`pairingCodes`；平台在 `packages/protocol/src/platforms.ts`；`packages/http/src/common.ts` 的 `Device`；隐私授权的错误码在 `packages/protocol/src/common.ts` 的 `ERROR_CODES`，判断在 `apps/dispatcher/src/privacy.ts`。规则见 `kb/docs/multi-device.md`、`kb/docs/claude-safety.md`、`server-api.md`「设备」「错误」，`dispatcher-protocol.md`「隐私授权的错误码」。

## 存储

值见 `packages/http/src/storage.ts`，归类在 `apps/server/src/domain/storage.ts`。存储样本是按 Server 当地日期保存的设备统计，单位是字节。

| 值 | 显示名 | 范围 |
|---|---|---|
| `backup` | 备份 | 升级、迁移、手工备份和回滚副本 |
| `worktree` | worktree | 为 Issue 和 Coordinator 建的工作目录。Issue 的写编号和标题，Coordinator 的写 worktree 的名字和谁建的 |
| `session` | 会话 | 设备库、Server 副本和旧版会话 |
| `program` | 程序 | 安装版本和命令 |
| `file` | 文件 | Artifact、附件、产物和发到设备的附件 |
| `other` | 其他数据 | 空闲页、日志、剩余的表和未单列的目录及文件 |

Agent 自己的会话记录只统计设备库中有的会话，单独显示，不计入以上六类。

## 设备上的会话

Coordinator 的会话（Router 和 Worker，ID 以 `as_` 开头）从第 5 期起跑在设备上：一条会话的全部事实和规则在它所在设备的库里，Server 只有它的副本。Issue 的会话这一期仍走原来的路（第 6 期搬）。规则见 `kb/plans/2026-12-07-runtime-layering/sessions-on-device.md`，实现见 `kb/docs/dispatcher-internals.md`「设备自己运行的会话（v27）」、`kb/docs/server-internals.md`「`@vibench/sessions` 的会话」。

| 词 | 值 | 说明 |
|---|---|---|
| 设备库 | `<state_dir>/sessions.sqlite`（`as_sessions`、`as_items`、`as_events`、`as_outbox` 和旁表 `as_sync`、`as_changes`、`as_applied`、`as_secrets`、`as_runs`、`as_meta` 等） | 设备自己的库，`as_` 会话的正本，也是它们的事件日志。每个库有一个 `storeId`（存 `as_meta`，hello 里报）。原生事件只留在这里，会话结束 7 天后清掉；Server 不存。和 Issue 的会话用的事件日志（`<state_dir>/sessions/*.jsonl`）不是一回事。 |
| 副本 | `as_replica_sessions`、`as_replica_items`（Server 的库） | 设备库里 `as_sessions`、`as_items` 的行，设备推上来、整行覆盖，列和设备库一样。Server 读会话的状态和 item 都读它，用会话包自己的读代码算；会晚设备一点。不是备份：内容都来自设备，Server 自己只做一件事，按和设备相同的规则清掉旧步骤的输入和输出。 |
| 归属 | `as_replica_sync`（Server 的库） | Server 自己记的、设备盖不到的：会话开在哪台设备、用不用 Claude API 凭证和用谁的、有没有被见过死了或丢了、副本和事件各到第几号。`origin`：`pending`（Server 开了，设备还没推）/ `device` / `legacy`（升级前的旧会话）。 |
| 待送的命令 | `as_commands`（Server 的库），种类 `open` / `send` / `interrupt` / `stop`；状态 `pending` / `sent` / `done` / `failed` | Coordinator 在自己的事务里写下的、要交给设备的命令。每条会话一次一条，按键幂等（开会话按会话 ID、送输入按输入 ID，`interrupt`、`stop` 按代理生成的 `commandId`）。设备离线就一直排着，答复丢了就退避重送。和协议里的 `command`（`session.*` 那一族，发了不重发）不同。 |
| 输入 ID | `inputId`（uuid） | 引用一条输入的键，由 Server 的代理在 `send` 时生成，随命令下发、设备库里唯一。`send` 的返回值、事件和快照里指输入的地方都用它；item 编号只用来引用时间线上的条目。同一个输入 ID 送几次，Agent 只收一次。 |
| 对账 | `welcome.sync`、`sessions.synced` | 每次连上，两边对一遍：会话有没有、副本的游标、事件收到第几号；设备推完积压、都确认了才发 `sessions.synced`，Server 才开始送命令。两边的库都可能回到过去（Server 恢复快照、设备掉电），靠对账发现并补齐。 |
| 本地 runner | `apps/dispatcher/src/local-runner.ts` | 设备上会话包的 `SessionRunner`：把四条命令交给 Dispatcher 里第二个 `SessionManager`（和 Issue 的那个并列，同一份进程登记）。不是 Server 网关那条 runner。 |
| 设备上的记录丢了 | 错误码 `device_store_lost`；`ended`（`lost`）加 `recovery_failed`（不可重试） | Server 发现这台设备的 `storeId` 变了（库被换、被挪开重建，或 `server_url` 改了换了目录）：这台设备上还没死的会话没有设备上的正本了，副本记成已结束、`dead`，Coordinator 照「会话是死的」走。 |
| Server 够得着 | 设备侧同步的 `serverReachable`；不上报 | 设备连上、对完账之后为真，断线即假。**只挡启动和送输入**：离不开 Server 的会话（带指向 Server 的 MCP 服务，或用 Claude API 凭证；Coordinator 的会话都是）Server 不在时不启动、输入排着，留在恢复队列里，不记等待、不发事件、不记成失败；停止、打断、空闲释放不受影响。和「设备在线」（Server 看设备，超过 30 秒记 `device_offline` 等待）是两个方向。 |
| 升级前的旧会话 | `as_replica_sync.origin = 'legacy'` | 第 5 期上线前的 Coordinator 会话：原样搬进副本表，只读、已结束、`dead`；还挂着它们的开着的 Coordinator 在 Server 启动时被结束（`coordinator_ended` 的 `cause: 'system_upgrade'`），可以 Reopen，Router 换新会话。 |
| 启动标记 | `as_sync.boot_seq` | 设备库每次打开、在别的写入之前记下每条会话当时的变更序号；连上对账时用它认出「设备库回到了过去」（整机掉电、从备份恢复），整条重推副本。 |
| MCP 中继 | `apps/dispatcher/src/agents/mcp-relay.ts`（协议 v28） | Dispatcher 里转发会话的 MCP 调用的那一层：Agent 拿到的是它在 `127.0.0.1` 上的地址，每条会话一个路径，只转到 Server 给的地址。Server 连不上时把调用扣着等它回来，一次停机最多 10 分钟。不叫「中转」，那是 `relay.vibench.dev`。 |
| 设备侧的协议版本规则 | `PROTOCOL_VERSION` | 设备上的会话包对 Server 可见的行为变了就加协议版本（D26），不只是线上格式变了。 |

代码：`packages/sessions/src/remote/schema.ts`（Server 的表）、`src/device/schema.ts`（设备库的旁表）；协议的消息在 `packages/protocol` 的 `sessions.*`，见 `kb/docs/dispatcher-protocol.md`「协议 v26」「协议 v27」。

## 命令行客户端

在 Vibench 会话外使用、由账号批准的 `vibench` 命令行称为**命令行客户端**。账号页用客户端名字区分每次登录。终端和批准页上供人核对的短码称为「验证码」。

| 权限值 | 显示名 | 能做什么 |
|---|---|---|
| `read` | 只读 | 看概况、项目和 Issue |
| `write` | 读 + 创建 | 在只读基础上创建草稿 Issue、写评论 |
| `start` | 读 + 创建 + 启动 | 在创建 Issue 时还能启动会话 |

权限定义在 `packages/http/src/cli-clients.ts` 与 Server 的 `db/schema.ts`，Web 的显示名在 `apps/web/src/lib/cli-clients.ts` 的 `CLI_PERMISSIONS`。API 61 开放创建、创建时启动和评论。

| 动态 | 显示名与快照 |
|---|---|
| 评论作者 `comment.data.author` | 客户端用 `{ type: 'client', clientId, name }`，动态归在 Agent 一侧，显示「Agent 客户端「名字」留了评论」。 |
| 创建来源 `created.data.by` | 归在 Agent 一侧：客户端显示「Agent 客户端「名字」创建了 Issue」；会话显示「Agent #N 的会话「会话名」创建了 Issue」，能打开那条会话。省略 `by` 时沿用原「创建」记录（「你 创建了 Issue」）。 |
| 启动或排队的发起者 `session_started.data.by` / `queued.data.by` | 客户端请求启动时，直接启动或排队的动态归在 Agent 一侧，显示客户端当时的名字：「Agent 客户端「名字」启动了会话 N · 会话名」「Agent 客户端「名字」排队等主分支：启动」。快照与客户端的创建来源相同。 |
| 在原 Issue 上建了 Issue（`issue_created`） | 标题「建了 Issue」，显示「Agent 会话「会话名」建了 #M」，下一行是新 Issue 的标题，链接到新 Issue。新旧两侧都使用创建时的快照，撤销客户端、改名或删除会话后仍保留。 |

## 设置向导

新装以后在网页上把 Vibench 设到能用的七步，地址 `/welcome`。代码里是 `SetupGuide`、`setup_guide`，状态见 `packages/http/src/setup-guide.ts`。第一次登录自动打开；点「以后再说」后，从首页的卡片「设置还差 N 步」或菜单里的「设置向导」回来。

| 步骤（`SetupStepId`） | 界面上的名字 | 做到了是指 |
|---|---|---|
| `permissions` | 系统授权 | 建议打开的几项都已允许。可以跳过 |
| `agents` | Agent | 至少一家能运行 Coordinator 的 Agent 已登录。Claude 看订阅，只有 API Key 不算 |
| `defaults` | 默认配置 | 点过「就用这些」，并且 `~/.agents/coordinator.yaml` 没有被删 |
| `phone` | 手机 | 主机加入了中转，并且有一把能登录的通行密钥。可以跳过 |
| `project` | 第一个 Project | 这台 Mac 上有 Project |
| `first_run` | 跑第一个 Coordinator | 它派的 Worker 交了结果，Coordinator 也回了话 |
| `app` | 安装 App | 这台 Mac 的网页已经安装成浏览器的 App（PWA）。可以跳过 |

- 每一步的状态（`SetupStepStatus`：`todo` 没做、`done` 已完成、`skipped` 已跳过）**每次读的时候按事实现算**，不保存。保存的只有用户的决定：跳过了哪几步、什么时候关掉，等等。
- 七步都不是 `todo` 就记下完成时间（`completedAt`）。完成只算一次，之后 Agent 掉登录、删掉 Project 都不再出现。
- 界面和文档里都叫「安装 App」，不叫「装成 App」。说的是把网页装进程序坞或主屏幕，不是另一个原生软件，内容和网页一样。向导完成后，从菜单的「连接方式」还能装。
- 「这台 Mac」是 Server 所在的设备，子设备不进向导。
- `vibench setup` 是终端里的安装，只管账号、端口和后台服务，最后打开浏览器接到设置向导。两个不要混着叫。

## 稳定版

- 稳定版是向用户公开发布的版本，分常规版和修复版。
- 常规版（如 1.1.0）可以改变接口，手机网页和 Mac 需要配套更新。
- 修复版（如 1.0.1）只修正问题，接口、协议和表结构保持不变。

## 更新这份安装

界面上叫「更新」「重启更新」「等重启」，不写「升级」「安装」。命令叫 `vibench upgrade`，文档和代码里两个词指同一件事。值见 `packages/http/src/version.ts`，方案见 `kb/plans/2026-12-23-in-app-update/index.md`。

- **下载更新**：下载并检查一个新版本，不停服务。做完后叫「已下载」，放着等用户，不会自己换上。
- **等重启**：已下载、还没重启的那段时间，页面上一直有这个提示，关不掉。
- **重启更新**：再查一遍下载好的，停两个服务，换上新版本，确认正常。会中断进行中的会话。
- **换回**：新版本没能正常启动，自动回到原来的版本。和用户自己运行的回滚（`vibench rollback`）不是一回事。
- **更新程序**：做这些事的后台任务（`com.vibench.updater`），做完就退出。
- **跳过的版本** `skipped`：一次更新好几版时，装着的那一版和新版之间的各版。界面上不叫「跳过」，写「1.4.0 和中间的 2 版更新了什么」。
- **等设备的程序** `waiting`：新版已经公开，接着的 Linux 或 Intel Mac 设备用的程序还没好，先不提示更新，满 24 小时照常提示。

| 阶段 `step` | 意思 |
|---|---|
| `downloading` | 正在下载 |
| `checking` | 正在检查下载好的，能取消 |
| `restarting` | 正在停服务、换版本，不能取消了 |
| `confirming` | 新版本已经启动，等它确认正常 |
| `reverting` | 正在换回 |

| 结果 `failure.outcome` | 意思 |
|---|---|
| `unchanged` | 没有停过服务，什么都没变 |
| `reverted` | 已经换回原来的版本 |
| `down` | 换回了，但原来的版本也没有起来 |
| `stuck` | 换不回去，新版本在运行，要人在终端里选 |

| 不能从网页开始 `blocked.code` | 意思 |
|---|---|
| `not_installed` | 不是安装版（开发环境） |
| `own_build` | 自己编译的版本 |
| `busy` | 正在更新，或另一个管理命令在运行 |
| `needs_earlier_version` | 要先更新到中间的版本 |
| `macos_too_old` | 这台 Mac 的系统太旧 |
| `unfinished` | 上次的更新没有收拾好 |

## 反馈与建议

总菜单的「反馈与建议」先问想反馈什么：**反馈问题或提问**，或者**提功能建议**。别处的「反馈问题」直接到报问题的窗口。

- **建议模板**用于在 GitHub 上提功能建议，只有三个问题，标题以「功能建议：」开头。链接里就带着它，不含版本、账号和任何运行时的数据。
- **公开模板**用于 GitHub Issues。只带网页类型、接口版本和复现问题的填写项，托管网页另列隧道版本。
- **诊断摘要**用于邮件私下排查。用户预览并选择要复制的部分，网页和 Mac 终端均不代发。
- **最近异常**指登录后当前标签页最近 10 分钟内的请求失败、连接异常和恢复，最多 20 条。**结果未确认**表示写请求可能已经生效，先查现状再决定是否重试。等额度和 Worker 停滞属于工作状态，不能从请求失败推断。

## Discord 社区

Vibench 的 Discord 服务器，用来通知新版本、交流用法、反馈问题。界面上在总菜单（「反馈与建议」上面）和第一个 Coordinator 跑通以后的向导横条里。各处都链接 `https://vibench.dev/discord`，由官网跳到当前的邀请，不直接写 `discord.gg` 的地址。代码里是 `COMMUNITY_URL`。

## 中转与托管 Web

| 词 | 说明 |
|---|---|
| 中转（relay） | `relay.vibench.dev`：负责主机名单、连接准入和配对，原样转发加密帧，不解密。和设备上的「MCP 中继」不是一回事。 |
| 准入码 | 主机加入中转的凭证。官方中转通过调查申请，发到本人邮箱，一个邮箱限一台主机。7 天有效期只限首次使用。中转认出同一台 Mac 时，原码可以重新加入，取代旧登记，不另占名额。换机须联系维护者撤旧再发。已登记的主机重连无需填码，手机仍须通过配对链接登记通行密钥。 |
| 托管 Web | `app.vibench.dev`：同一套 Web 代码，经中转或直连连到主机。 |
| 配套的网页 | 和 Mac 的接口版本、隧道版本都相同的那个网页构建。静态站给每一对版本留最后一个，手机总是用和自己的 Mac 配套的，不一定是最新的。界面上只说「和 Mac 配套的网页」。 |
| 主机（host） | 加入了中转的 Server，有 `hostId`。`membership` 有三种：`unjoined` 没加入、`joined` 已加入、`revoked` 被撤销；控制连接 `connection` 有四种：`stopped`、`connecting`、`connected`、`error`。 |
| 设备通道 / 隧道 | 托管 Web 经中转或直连到主机的一条连接，里面跑 Noise NK 加密的隧道帧。 |
| 连接方式 | 托管页面到主机走哪条路：经中转，或直连。每台设备、每次配对记一次，第一次自动试，之后在连接页切换。代码里是 `path`（`'relay' \| 'direct'`）。 |
| 直连 | 经用户自己的 Tailscale 网络直接连主机，不经中转；同一种加密隧道，外层不同。连不上时状态是「直连连不上」（`direct_unreachable`），不退回中转。 |
| 直连地址 | 主机开启直连后给出的地址：`wss://<机器>.<tailnet>.ts.net/vibench/<主机 ID 前 8 位>`。页面只认构建允许的形状。 |
| 本机入口 | 直接访问 Server；浏览器用密码登录，命令行客户端用经批准的令牌，其他设备上的客户端可直连子设备入口。 |
| 局域网入口 | 在主机上用 `server.web_bind` 额外监听的本机网页地址。其他设备用 `http://IP:网页端口` 和密码登录，权限与本机入口相同。 |
| 连接区 | 新版菜单「存储」下方的「连接方式」（本机访问、直连或经中转），异常时显示「连接状态」和原因。Signal Box 菜单在第一行显示连接信息。两版都有状态灯和托管时的延迟，点进连接页。 |
| 连接页 | `/connection`：连接方式、主机、状态、延迟、这次打开以来的断线、推送通道和版本。本机入口只有推送通道和版本。下面都有「安装 App」和「在手机或另一台电脑上用」，和设置向导第 7 步是同样的两块。 |
| 通行密钥（passkey） | 设备通道上唯一的登录方式。要先用配对链接注册。 |
| 补验 | 做敏感操作前，要求 5 分钟内做过一次用户验证。 |

代码：`apps/server/src/relay/`、`apps/server/src/auth/`、`packages/connection`。规则见 `kb/docs/deployment.md`「主机加入中转」、`server-api.md`「登录」「设备隧道」。

## Coordinator

**广播模型**（`/broadcast_model`）在发起处经本人确认，把当时的全局配置整份复制到所有开着的 Coordinator。临时调整只替换副本中点名的模型列表，恢复则重新复制当前全局配置。两种操作都不改文件。已有 Worker 沿用原登记，新 Worker 采用副本中的角色和权限。

**Recap** 是用户在 Coordinator 发 `/recap` 后由 Router 写的分段回顾。范围从所选记录到请求前，默认从上一条手动消息开始。

**Overview** 是用户发 `/overview` 后 Router 按工作线整理的全局进展卡片。程序按写入时的记录补齐 Task 的事实。代码中卡片叫 `overviewCard`，概况读取 `CoordinatorOverviewRead` 指页面用到的各部分数据。

**搜索消息**是在一个 Coordinator 的全部历史里找一句话的入口。它有三个范围：**我的消息**（`mine`，用户说的话和回答）、**发给我的**（`received`，Coordinator 的回复、Worker 的交回和回合中发给 Coordinator 的消息）、**全部消息**（`all`，再加上 Worker 互发的消息、直接谈的话、各种操作里写的字和 Worker 在自己会话里写的中间文字）。规则见 `kb/docs/coordinator/ui/02-work.md`「搜索消息」。

一件长线工作的容器（`packages/coordinator`，总 plan `kb/plans/coordinator/index.md`）。概念（Router、Worker、Thread、entry、batch、Status、Decision 等）的定义在 `kb/docs/coordinator/foundation/00-terms.md`，取值一律用英文原文，这里只列第 5 期起存进库的取值和界面上的说法。

| 词 | 值 | 说明 |
|---|---|---|
| Coordinator 的状态 | `status`：`open` / `ended` | 结束了的不再看一眼、不接工具调用。 |
| 程序结束的原因 | `coordinator_ended` 记录的 `cause`：`system_upgrade` / 没有 | 只在程序自己结束 Coordinator 时带。`system_upgrade`：系统升级，Thread 上写「系统升级，这个 Coordinator 已结束，可以 Reopen」。用户点的 End 没有这个字段，写「这个 Coordinator end 了」。 |
| Router 的模式 | `router_mode`：`isolated` / `in-project` | `isolated`：Router 在自己的空目录里，只连 Coordinator 的 MCP。`in-project`：Router 在项目目录启动，加载项目配置，可调用只读工具和 Bash。设置决定第一条会话与用户要求换的会话，自动换沿用旧会话的模式。界面上问「Coordinator 能不能读项目」，`isolated` 叫「不读项目」，`in-project` 叫「可以读项目」；配置条写「读项目：不读 / 可以」。 |
| 标题是谁起的 | `title_set_by`：`router` / `user` | 用户起过名，Router 第一次写 Status 给的标题就不用。 |
| Router 的状态 | `router_state`：`idle` / `processing` / `waiting` / `stopped` | 空闲 / 一个 batch 送进去了、回合还没结束 / 在等额度或设备，够得着了、到了点自己接着送 / 没处理完停下了：程序自己重试（10a，每个 batch 两次），标了「程序已经放弃」之后要人来决定（重试）。 |
| Router 在等什么 | `router_reason.code`（`waiting` 时）：`usage_limit` / `device_offline` / `claude_halted` | 额度用完 / 设备不在线 / 设备上 Claude 被暂停。等设备时重试被拒绝。额度要手动继续的原因同上面「额度」的 `manualReason`（`reset_unknown`、`beyond_horizon`、`rearm_cap`）。 |
| Router 为什么停了 | `router_reason.code`（`stopped` 时） | `turn_error` 回合出错、`interrupted` 回合被打断（不是用户在页面上打断的，那种不算停下，见「打断 Router」）、`session_lost` 进程没了、`session_halted` 回合中被 Claude 暂停停掉、`session_failed` 会话出错结束、`session_stopped` 有人停了会话、`recovery_failed` 会话没能回来、`start_failed` 没启动起来（含 MCP 没连上、给不出目录）、`input_failed` 输入没送到、`turn_timeout` 输入交给 Agent 之后回合太久没有结束（10a，界面说「这一轮太久没有结束」）、`uncertain` 不知道输入到没到、`end` 结束 Coordinator（用户点 End，或程序结束它）时截断了正在处理的尝试。 |
| 程序已经放弃 | `router_reason.final`（`stopped` 时，10a） | 程序对这个 batch 自己重试了两次还不行，不再自动试，要人重试或换会话；人动过一次就清掉。次数记在 `crd_batches.auto_retries`。除了 `end`，停下的原因都自动重试（第一次照重试的表，第二次换一条会话）；`uncertain` 先等一段宽限。等额度到点接着送不算重试。 |
| 要告诉用户的事 | `crd_notices.event`：`question` / `review`（API 178）/ `question_reminder` / `router_stopped`（10a）/ `reply` / `flag`（11b） | 在让它成立的那个事务里记下意图，Server 提交之后交给开着的页面弹出（API 208），页面没弹的经 Web Push 发出（11b）。`question`：提了一组 Question，`ref` 是组里第一个的短 ID（`Q` 加数字）。`review`：请用户审阅几个文件，`ref` 是那条 `request_review`（`E:` 加 `seq`）。`question_reminder`：「还在等你」，同一主机进行中且未静音的 Coordinator 的待答题和待审阅文件合成一条，只在工作时段发，`ref` 是等得最久的那一个，一组题的首题短 ID 或审阅请求的 `E:` 加 `seq`，`occurrence` 在全机递增。涉及多个 Coordinator 时 `across` 带处数和排在前两位的名称与件数，点开去「待处理」。`router_stopped`：Router 变成要人来管（程序已经放弃，或者等额度而要人来继续），`ref` 是记下那次停下或等待的系统记录（`E:` 加 `seq`）。`reply`：一次回复值得告诉用户（`why`：`answer` 回的是用户的话或回答 / `settled` 回完了事情都停下来了 / `worker` 直接谈的 Worker 回完了一轮），`ref` 是那条回复的 entry；这条回复所在的那次尝试里 Router 提了 Question 的不记（用户 2026-12-14 定的「同一回合」，那一条 `question` 就够了；同一个 batch 前一次出错的尝试提的不算）。`flag`：一个 Flag 开着、挡住了进展（新开就挡，或者改成挡；用户报告已处理之后又要他做的，再记一次），`ref` 是它的短 ID。同一件事（`event`、`ref`、`occurrence`）只有一行。 |
| 通知了结 | `crd_notices.settled_as`：`delivered` / `seen` / `obsolete` / `expired` / `no_targets`（11b）/ `off`（API 209）/ `muted`（API 213） | 一条通知不再发了的原因：至少有一个订阅发成了，或者有一个开着的页面弹了它 / 提问或回复后用户在这个 Coordinator 工作页操作、发言或答题，按看到了处理（与已读位置无关）/ 发出之前那件事已经不成立（答了、取消了、Flag 不挡了或已报告处理、Router 又动了、Coordinator end 了）/ 过了时效（回复一小时，别的一天；记下 2 分钟后才第一次轮到投递的也算）/ 没有页面弹它，而且一个能发的订阅都没有，或者每个都没发成 / 没有账号开着这一类（「通知类型」），再打开也不补发 / 这个 Coordinator 的通知被用户静音了（「通知静音」），到期或取消以后也不补发。了结的一周后连同投递行删掉（每个 Coordinator 编号最大的那条留着，编号不重用）。 |
| entry 的种类 | `kind`：`user.message` / `user.answer` / `system.event` / `router.call` / `router.turn_end`，Worker 的见下面「Worker 的 entry」 | 用户的话 / 用户对一组 Question 的回答 / 系统记录（含 Router 等待或停下，以及 `coordinator_ended` 和 `coordinator_reopened`）/ Router 的一次工具调用（含被拒绝的）/ Router 一个回合的回复。 |
| 换会话 | 系统记录 `session_switched`（10a）；`reason`：`dead` / `moved` / `requested` / `tokens` / `cache_expired` / `recap` / `interrupted` | 一个 Worker 或 Router 换了一条新会话，名字不变：原来那条死了（回不来、没启动起来）/ Project 换了文件夹，原来那条在旧的目录里 / 用户要求换 / Router 或收到派活、`@名字` 的有完整上下文的 Worker 用量过线（会话内直接谈和交回总结除外） / 有完整上下文的 Worker 的缓存过期而且用掉的 token 过了低线 / 旧 Router 会话没有回顾工具 / 用户打断的那一轮没能停下。`who` 是 `router` 或 Worker 的名字，`from`、`to` 是旧的和新的第几条。Worker 的旧会话在 `crd_worker_sessions.ended_reason` 记同一个取值，归档结束的为空。因为死了而换的给 Router 参考（`info`），别的只给用户看。用户要求换 Router 会话、要等下一批才生效时，先记一条只给用户看的系统记录 `switch_requested`（`who: 'router'`，走查修复 A2），Thread 上写「你要求给 Coordinator 换一条会话」，还没生效时接「· 下一批话生效」；有完整上下文的 Worker 的要求不记。 |
| 时钟的系统记录 | 系统记录 `reminder_due` / `worker_stalled` / `worker_wait_check` / `worker_idle` / `conversation_idle` / `quiet` / `task_check` / `flag_check` / `file_check`；`worker_stalled` 的 `line`：`silent` / `turn` | 程序按时间记下九种系统记录。多数要 Router 处理（`act`）。例外有两种：`worker_wait_check` 供 Router 参考（`info`，不叫醒它）；手上有未完成 Task 的 Worker 的 `worker_idle` 只在 Thread 上显示（`expects: null`，不发给 Router）。依次是：Router 留的提醒到点了 / Worker 停滞或单轮过长 / 已让 Worker 检查后台任务（见「等待检查」）/ 一个 Worker 空闲太久 / 直接谈的 Worker 等用户太久 / 还有 Task 没做完而没人在工作 / 某几个 Task 没人在做（见「Task 的检查」）/ 某几个开着的 Flag 该看一眼了（见「Flag 的检查」）/ 交给用户的某几个文件他没打开过，也没人请他看（见「文件的检查」）。额度的两种（`quota_alert`、`quota_recovered`）见「额度提醒」「额度恢复」。多久了不存，读的时候拿记录的时间减内容里的 `since`。Thread 上写成：「提醒到点：〈那句话〉」（放不下就折行；几个或有几行的是「N 个提醒到点」或「提醒到点」，每个的全文写在下面）/「〈名字〉 停滞：N 分钟没有输出」或「〈名字〉 这一轮已经跑了 N 分钟，M 分钟前还有输出」，有在做的那一步就接「，在做 〈那一步〉」；以前记下的、回合结束了只剩后台任务的，写「〈名字〉 在等后台任务，回合已结束 N 分钟」/「已让 〈名字〉 检查后台任务（第 N 次，最老的已运行 M 分钟）」/「〈名字〉 空闲 N 分钟」/「〈名字〉 等你继续直接谈，已空闲 N 分钟」/「没人在工作，还有 N 个 Task 没做完」/「Task 检查：T201、T238 超过 20 分钟没人在做，已让 Coordinator 看一下」（时间取几个里最短的）/「Flag 检查：F1 在工作时段里有 3 小时没更新，F2 关联的 Task 都结束了，已让 Coordinator 看一下」（两种都占的只写后一种，只有一种时只写那一半）（B8）。记录太长、预览截过（`truncated`）时个数只是读到的，写「至少 N 个提醒到点」「至少还有 N 个 Task」。 |
| 停滞 | Worker 读取里的 `stalled`：`{ line, since }` 或空（10b） | 工作中的 Worker 超过 12 分钟没有动静才标 `silent`（输出、查看命令、收下话、回合开始或结束都算动静）。单轮超过 60 分钟另给 `longTurnSince`，独立提醒 Router。回合结束、只剩后台任务时不算停滞，也不提醒 Router，由「等待检查」代替。这时 `stalled` 只有一种值：最老的后台任务过了第一次检查的时间（20 分钟）就是 `turn`，`since` 是那个任务的开始时间，只用来给「等后台任务」的时间变色。现算、不存，全貌、Router 的 `list workers` / `read <名字>` 和时钟用同一个判断（`workers/stall.ts`）。设备够不着、还在补发旧事件时不判断（空）；等额度的是 `waiting_system`，不算停滞。界面：Workers 栏那一行第二行开头写「停滞」、右边的时间琥珀色；Worker 的会话头部在 state 后面写「停滞 · N 分钟没有输出」；仅单轮过长用普通颜色写「这一轮已经跑了 N 分钟」，N 从 `since` 算到现在；停滞的是当前会话，看换掉的会话时写成「会话 2（当前）停滞 · …」。只剩后台任务的 Worker 即使 `stalled` 有值，界面也不写「停滞」，见「等后台任务」。 |
| 等后台任务 | Web 现算（`lib/coordinator-work.ts` 的 `backgroundWait`），不是 state | Worker 在工作（`working`）、没有进行中的回合、后台任务数大于 0。有没有回合看读取里的 `interruptible`，不比时间：上一轮结束和这一轮开始可能记在同一毫秒。回合一结束就显示，时间从 `lastTurnEndedAt` 算到现在。界面：Workers 栏第二行和会话头部写「等后台任务 · 12 分钟」，手机的标签只写「等后台任务」。最老的后台任务跑满 20 分钟（`stalled.line` 为 `turn`）后，时间改写它跑了多久（从 `stalled.since` 算）并变成琥珀色，不写「停滞」；每答复一次检查回合就结束一次，从回合结束算会一直归零。满 1 小时写成「1 小时 12 分」。 |
| 等待检查 | 系统记录 `worker_wait_check`，代发消息的 `origin` 是 `coordinator_wait_check` | Claude 的 Worker 回合已结束、还有后台任务时，系统按最老的那个任务跑了多久，直接发消息让它逐个去看，并拿出还在推进的证据。跑满 20 分钟第一次，之后每 30 分钟一次；缓存寿命不超过 30 分钟的会话间隔加倍。Worker 自己开的回合不影响时间和次数。上一次检查时已经在跑的任务接着算次数，之后才开始的从第 1 次算。回合中、被接管、设备离线、等额度时不发，之后仍该发就补一次。用词是「检查后台任务」，不叫提醒，也不叫停滞。 |
| Task 的检查 | 系统记录 `task_check`；`coordinator.yaml` 的 `checks.task_after` | 每个没做完的 Task 单独计时。没人在做，也没有挡住工作的 Flag（关联或写明编号，正在验证的不算）、待答的 Question、等审阅或已搁置的文件、没到点的提醒说明它在等什么，满 20 分钟就记一条叫 Router 看，之后间隔加倍。Router 在忙别的也照记。界面写「Task 检查」。规则见 `coordinator/foundation/12-sessions-clock-faults.md`「时钟」。 |
| Flag 的检查 | 系统记录 `flag_check`；`coordinator.yaml` 的 `checks.flag_every` | 工作时段里每满 3 小时看一遍开着的 Flag，把这么久没更新的、关联的 Task 都结束了的列成一条叫 Router 看，一个都没有就不记。3 小时从上一次看算起，不论那次记没记。界面写「Flag 检查」。规则见 `coordinator/foundation/12-sessions-clock-faults.md`「时钟」。 |
| 文件的检查 | 系统记录 `file_check`；`coordinator.yaml` 的 `checks.file_every`；`crd_artifacts.check_listed_at` | 工作时段里每满 1 小时看一遍交给用户的文件，把他没打开过、也没人请他看的列成一条叫 Router 看，一个都没有就不记。每一版只列一次，所以不能静音。和 Flag 的检查各走各的。界面写「文件检查」。规则见 `coordinator/foundation/12-sessions-clock-faults.md`「时钟」。 |
| 工作时段 | 主机设置里的 `day`，检查用的 `workHours` | 默认 09:00–13:00、15:00–23:00，按 Server 所在时区。`rest: null` 是工作，其余是休息时的自动档位。只有工作时段查 Flag 和文件。工作时段可以跨午夜。在「autopilot 和工作时段」页改。 |
| 静音（检查） | 工具 `mute_check`；读取里的 `checkMute`：`{ until, reason }` 或空 | Router 认为一个 Task 或 Flag 等着是正常的，让系统在一段时间内不查它，写明原因。Task 最长 24 小时，Flag 最长 7 天，配置文件可改。Task 换状态或它的 Worker 开了新回合、Flag 被更新或关闭就提前失效。界面在详情里写「检查已静音到 〈时间〉：〈原因〉」，过了就不写。和不提醒用户的「通知静音」是两回事。文件的检查不能静音。 |
| 通知静音 | `crd_coordinators.notice_mute`；读取里的 `noticeMute`：`{ until, since }` 或空（API 213） | 用户让一个 Coordinator 在一段时间里不提醒他：六类通知都不弹、不响、不推送，所有设备一样。`until` 是到什么时候，空是一直到取消；`since` 是什么时候设的，页面靠它认出选的是哪一项。过了期的值照原样留着，读的人自己和现在比（`isNoticeMuted`）。静音期间不计入全机的「还在等你」，其他通知当场按 `muted` 了结，以后不补发；还没处理的问题和文件由到期后的下一次「还在等你」提醒。Coordinator 不知道自己被静音，Thread 上没有记录，「等你处理」照样列、照样计数。界面上动作写「静音通知」「取消静音」，状态写「静音到 19:27」「一直静音」。和 Router 用的「静音（检查）」是两回事。 |
| 正在重连、正在重试 | 会话读取里的 `retrying`：`{ cause, since }` 或空；`cause`：`unreachable` / `overloaded` / `error` | Codex 或 Pi 在回合里得不到模型的回应，正自己反复重试。仍算工作中，只是换字：`unreachable`（断网、代理不通、取不到路由）写「连不上 ChatGPT，正在重连」，`overloaded` 写「模型满载，正在重试」，`error` 和不认识的写「ChatGPT 出错，正在重试」。Pi 接的供应商很多，把 ChatGPT 换成「模型服务」。后面接「· 3 分钟」，从 Agent 第一次报告重试算起。地方窄时只写「正在重连」或「正在重试」。界面：代替 Thread 的「处理中」、Worker 会话末尾的「工作中」和 Workers 栏第二行的当前步骤；手机标签和旧版 Issue 的会话列表、主会话栏写短的（`apps/web/src/lib/retrying.ts`）。比「停滞」优先，右边的时间仍按停滞变色。模型一有回应、回合结束或进程没了就清空，不留记录。Claude、Antigravity 不报，总是空。不显示第几次，Codex 的次数会从头数，等网络时又没有次数。 |
| 在会话里说话 | `user.message` 的 `via: 'session'`、请求中的 `takenOver` | 未接管时原话作为 `info` 给 Router，正常回复叫醒它。接管期间原话私密，记录回合时仍在接管且只有会话发话引起的正常或被打断回合也私密。旧 `opens` 只供回读。 |
| 接管 Worker | `takeOver`、`taken_over`、`takeover`、`takeoverAsked` | 用户明确接管，Router 不能发话、打断或归档。空着时是 `waiting_user` / `conversation`。首次会话发话或接管后记为已问过。`@名字` 不改变接管。 |
| 重新启用 | `reactivate`、系统记录 `worker_reactivated` | 用户明确指定归档 Worker 并确认发送时恢复它的登记。旧任务分配留作历史，重新分配后才算在手上。界面：在归档 Worker 的会话里说话，输入框上方先问「重新启用〈名字〉并发送这句话？」，按「重新启用它并发送」才带 `reactivate` 发出。 |
| 手动归档 Worker | 系统记录 `worker_archived`，拒绝 `coordinator_worker_last_implementer` | 用户在 Worker 信息卡里确认归档。停止会话并保留记录，清除置顶和接管，取消未送达的输入。Thread 显示「你归档了〈名字〉」，立即唤醒 Router。若会让进行中或待验收的 Task 失去最后一名执行者，提示先安排接手或结束 Task。 |
| 交回 | `handBack`、`handed_back`、`coordinator_handback`、`nothing_to_hand_back` | 用户结束接管。直接交回只记 `summary: false`，不发输入。带总结时给 Worker 送总结指令，回复叫醒 Router。未接管时拒绝交回。 |
| 程序取消 Question | 系统记录 `questions_cancelled`；Question 的 `cancelled_by`：`router` / `system`（G1a） | 用户接管了 Worker、又在它的会话里说话时，与它有关的 `proposed` 和 `open` 的 Question 由程序取消（`system`，原因是一句固定的话），有取消的记一条给 Router 参考（`info`）的 `questions_cancelled`，带 Worker 和这几个短 ID。只点接管、没接管时在会话里说话、`@名字` 都不取消。界面：卡上那一题写「你直接对〈名字〉说了话，程序取消了这个问题」，那句固定原因是写给 Agent 的、不上页面；Router 取消的照它写的原因（`lib/coordinator-question.ts` 的 `cancelWords`）。 |
| 用户取消 Question | `cancelled_by` 为 `user`，系统记录 `user_cancelled_questions` | 在「核对答案」点「取消问题」，可选一题或多题并共用一个原因。「你已取消」表示这些题无需再答。其余题继续等待，保留原有草稿。 |
| 置顶（Worker） | `pinnedAt` | 显示在 Workers 列表最上面，先置顶的在上。归档时清空，归档期间不能置顶。所有账号共用，不影响 Router。 |
| Worker 的实际 Effort | `observedEffort` | 当前会话最近一次启动时 Agent 回报的推理强度。没有回报时信息栏省略，卡片写「Effort 未知」。登记的 `effort` 仍表示启动时指定的档位。 |
| Worker 的颜色 | `color` | 名字的字色。默认（`null`）、蓝（`blue`）、青（`teal`）、绿（`green`）、紫（`violet`）、品红（`magenta`）。所有账号共用，状态图标保持原色。 |
| 打断 Worker | 系统记录 `interrupt_requested`；Worker 读取里的 `interruptible`；拒绝 `worker_not_working`（HTTP 为 `coordinator_worker_not_working`） | 打断一个 Worker 现在的回合，进程还在、后台任务照跑。用户打断：会话包说有回合可打断才发命令，记一条给 Router 参考（`info`）的 `interrupt_requested`（带 Worker），不叫醒 Router；只剩后台任务、没在工作（还在启动、已经结束）、归档的拒绝（`worker_not_working`，说明是哪一种），什么都不记。Router 的 `interrupt_worker` 同一个判断，没打断成的记成被拒绝的调用。记的是「要求打断」：回合怎么结束看它自己的记录，被打断的是 `interrupted`（参考用），抢在打断之前结束的照常 `completed`。所以 Thread 上那一行写「你请求打断〈名字〉」，不写「你打断了」；结果在 Worker 会话里那个回合结束的地方。`interruptible`：现在打断会不会发命令，和打断是同一个判断，归档的、没有会话的是假。 |
| 打断 Router | 系统记录 `router_interrupted`；Router 读取里的 `interrupting`、`holdUntil`；拒绝 `router_not_processing`（HTTP 为 `coordinator_router_not_processing`） | 用户停下 Router 正在处理的那一批（API 192）。那一批以 `interrupted` 结束，不重试；排着用户的话就马上送下一批，没有就先等用户说话，最多 5 分钟（`holdUntil`）。界面上的「打断」和「立刻发送」是同一个命令，都不提 Router：等它停下时写「正在停下」，停下后那一块末尾写「你打断了这一轮」。规则见 `coordinator/foundation/08-thread.md`「打断 Router」。 |
| 提醒的短 ID | `R<n>`（例 `R3`） | 每个 Coordinator 从 1 开始编号。已触发或取消的提醒保留原编号，Router 仍可按 ID 读取。 |
| 提醒的状态 | `crd_reminders.status`：`pending` / `fired` / `cancelled`（10b） | 待触发 / 已写入到点记录 / Router 已取消。时钟和取消只结算 `pending` 的提醒，以先结算的一方为准。 |
| Router 的内置工具调用 | `router.call` 的内容带 `builtin: true`（10a） | `in-project` 的 Router 自己用 Read、Grep、Bash 等的一次调用，从它的会话记下来，不经 Coordinator 的工具，没有返回值，重试时不算「已经做了的调用」。 |
| 待发的消息（outbox） | Web 的 `lib/coordinator-outbox.ts`；`sendId` 存在 `crd_entries.send_id` | 用户按下发送、主机还没存下的话，画在会话末尾，自动再发或等用户重试。`sendId` 是页面给每一条起的编号，Server 靠它只存一次（API 185）。和排着的话不同：排着的已经存下，在等 Router 或 Worker 收。 |
| entry 要 Router 做什么 | `expects`：`reply` / `act` / `info`，空 | 回答 / 去做 / 只供参考；空的不送给 Router。只有 `info` 的不单独建 batch。 |
| batch 的状态 | `state`：`processing` / `done` / `interrupted` | 在处理 / 回复了 / 用户打断了，不重试（API 192）。一次只有一个 `processing`。 |
| Thread 的块摘要 | HTTP 的 `block` / `blocks` | 按 batch 的 `n` 标识，汇总 Thread 内属于该 batch 的输入、输出和尝试。 |
| 一次尝试怎么送 | `via`：`deliver` / `replace` | 送进现在的会话 / 换一个新会话（前面先放一份 Status）。 |
| 一次尝试的结果 | `outcome`：`replied` / `failed` / `uncertain` / `interrupted`，空 | 回复了 / 没完成（`reason` 同「Router 为什么停了」，另有 `usage_limit`；还没结果就被重试取代的是 `failed`、`reason` 为 `retried`）/ 不知道输入到没到 / 用户打断了这一批（API 192）；空是还开着。 |
| Decision 的 ID | `D1`、`D2`… | 每个 Coordinator 从 1 起。记的是用户在聊天、直接谈或答题的整组补充里做出、后续要遵守的决定。Question 的答案只在改变或结束已有 Decision 时才另记一条。 |
| entry 的 ID | `E:n`（例 `E:129`），`n` 是 `seq` | 每个 Coordinator 从 1 起。Router 简报、`list entries` 和 `read_status` 的最近记录在行首只写数字，工具参数仍用 `E:n`。只给 Agent 读写，界面上不显示。`#n` 只指 Vibench 的 Issue。旧记录里的 `#n` 在列表和回读时转成 `E:n`。 |
| Worker 的 role | `role`，可省略 | 用户在 coordinator.yaml 里定义的分工。说明、工作方法与四项行为在创建 Worker 时保存。`readOnly` 只读，`canWriteTasks` 能建和撤销 Task，`independentCheck` 独立检查，`fullContext` 完整上下文。 |
| Coordinator 的配置 | `preference` | 项目文件、主机全局文件或内置配置之一，加上启动和会话中的临时改动。`preference_changed` 记录重新读取的结果。 |
| 只在这个 Coordinator 的 Guidelines | `ownGuidelines`；系统记录 `guidelines_changed` | 用户给一个 Coordinator 单独定的规则，一条一行，最多 20 条、4,000 字。不在配置文件里，和文件的 Guidelines 冲突时以它为准。用户在标题菜单的设置里加、改、去掉，也能对 Coordinator 说。Thread 上写「Guidelines 加了 1 条：…」「Guidelines 改了第 2 条：…」「Guidelines 去掉了 1 条：…」，改的那条下面写「原来是：…」。 |
| Coordinator 的模型快照 | `defaults` | Router、Worker 和单独指定列表的 role 各取第一个可用模型。未写列表的 role 跟着 Worker。模型目录变化时重新解析。 |
| Agent 的版本与更新 | `AgentVersion`、`update.state` 为 `idle` / `running` / `failed` | 设备上每个 Agent 命令行的当前版本和最新版本，以及用户点了之后在设备上运行它自己的更新命令。`failed` 也包括结果不明（断线、等待超时），由 `error.code` 区分。`GET /api/devices/:id/agents/versions`。 |
| 别名、别名跟随 | `models_changed` 的 `moved`、`skipped` | 别名是 coordinator.yaml 里不带版本号的模型名，如 `opus`、`sonnet:high`、`pi/opus`，指向模型目录里版本最高的那个。`moved` 是指向变了的别名（`from` 为空表示原来用不了），`skipped` 是原来能用、现在作废的项，`usedBy` 写原来用着它的 `router`、`default`（Worker 默认）或 role 名，只作备选时为空。 |
| 自动换会话阈值 | `router.session.contextSwitch` | 只对当前 Coordinator 会话生效。实测用量严格超过 `tokens`，空闲时下次投递才按用量换会话。`overrideTokens` 为空表示跟随本 Coordinator 的默认值。按会话覆盖、配置快照（文件 `context_limit`，代码 `contextLimit`）、主机 `contextLimit`、内置 300,000 token 的顺序取值。编辑期间会话、阈值或窗口条件不再匹配时返回 `router_threshold_changed`。 |
| Worker 的登记与运行 | `active` / `archived`；state 为 `error`、`waiting_system`、`working`、`waiting_user`、`idle` | Worker 登记的是永久名字和 role 等快照，工作边界写在 Task 里。state 和进入时间从会话的事实计算。 |
| Coordinator 的进程归属 | `DeviceProcess.coordinator` 的 `who` 是 `router` 或 Worker 名字 | `sessionId` 是 `as_` 会话 ID。`title` 来自 Status，第一次写入前为空。 |
| Task | `T1`、`T2`…；`todo`、`doing`、`submitted`、`done`、`dropped` | assignment 是一次交付，同一个 Task 可交给实施者和验证者。ready 表示 todo 且依赖均已 submitted 或 done。done 后的改动另建 Task，依赖原 Task。 |
| Task 的认可来源 | `approval.kind` | `independent`「独立验证」，`user`「你认可的」，`self`「实现者自己验的」，其余无法归类的认可用 `coordinator`「Coordinator 标的」。Worker 的名字跟在来源后面。 |
| Flag | `F1`、`F2`…；`open` / `closed` | blocking 表示当前挡着工作。等用户决定用 Question，等用户动手用 Flag，在 `state` 写明步骤，`can_act_now` 表示现在能不能做，与急不急无关。blocking 的必须在 `links` 里写明挡着哪个 Task。 |
| 等你处理（Flag） | `canActSince` | 正在等你动手的 Flag。还开着、现在能做、没搁置、没报告已处理的都算。等待时间从能做时算起。 |
| 已搁置（Flag） | `shelved` | 你想先放一放。旗子变灰，移出「等你处理」，依赖它的 Task 仍被挡住。取消搁置或 Coordinator 再请你做时回来。 |
| 已报告处理、正在验证 | 读取里 Flag 的 `reported`：`{ entry, at, checking }` 或空；`user.message` 的 `handled` | 用户在 Flag 上点了「已处理」，发了一条说明是哪个 Flag 的消息，Coordinator 还没给结果。不是 `status`：Flag 仍是 `open`，仍挡着它的 Task，只是不再等用户，不计入「等你」。`checking` 为真是 Router 标明正在验证（`update_flag` 的 `checking`）。Router 关掉、写明用户还要做什么、两个回合都没处理，或用户取消了那条消息，就没有了。见 `coordinator/foundation/10-components.md`「Flag」。 |
| 提醒确认 Flag | 系统记录 `flag_reminder` | Router 读了用户的报告，那个回合结束时既没关、没改、也没标明正在验证，提醒它一次（`act`）。下一个回合还没处理就当作没报过。界面写「F13 你报告了已处理，已提醒 Coordinator 确认」。 |
| Worker 的 entry | `worker.call`、`worker.message`、`worker.turn_end` | `worker.call` 记录 Worker 的写调用：建 Task 和标 `dropped`、`submit_artifact`、建 Issue、评论 Issue、改 Issue 状态。用户在 Thread 上看得到；不送给 Router，它用 `search` 搜得到、按编号读得到。`worker.message` 包括两种消息，见下两行。`worker.turn_end` 带最终回复与本回合的 Task 变动、交的 Artifact。 |
| Worker 互发消息 | `message_worker` | 同一 Coordinator 内 Worker 直接协调，Thread 标明收发双方，`info` 不叫醒 Router。 |
| Worker 中途通知 | `notify_router` | Worker 继续工作时请 Router 立即处理，`act` 叫醒 Router。历史 `info` 保留。 |
| Coordinator 的 Artifact | `A1-1`、`A1-2`…（`crd_artifacts.n`、`version`） | Worker 用 `submit_artifact` 交的文件。同一个 Coordinator 内，同一路径再次提交会增加版本，换 Worker 也一样。每版是独立快照。同一会话同一回合重复提交，只有最新一版的内容、标题和 `kind` 都相同时才复用。Agent 回复和工具参数写全版本，只有 `read` 可省略版本。`read A1` 取读取时的最新版。旧程序字段里的 `A1` 固定为第一版。网页左栏和用户文字里的 `A1` 指当时的最新版。Issue 的文件仍叫「产物」。 |
| 报告类型：方案、结果 | `submit_artifact.kind`、`crd_artifacts.kind` | 界面上就写「方案」「结果」。方案（`plan`）等用户决定怎么做，含设计稿、原型和待发的稿。结果（`result`）是做完或查到的，含调查报告。两种页由程序认，其他文件由 Worker 选，附带材料填 `other`。读取时附带材料和升级前没写类型的普通文件都没有类型。这两个词有两层意思：类型，和那种类型里逐项写的那一页。要单指那一页时写「方案页」「结果页」。 |
| 结果依据的方案 | 结果页的 `follows`、读取里的 `followedBy` | 结果页可写明照哪一版方案页做的，界面上写「照你批准的方案 A4-3 做的」。读方案时也能找到照它做的结果，写「做完的结果 A5-1」。 |
| 要你看什么 | `submit_artifact` 的 `for_user`；`crd_artifacts.for_user` | Worker 交文件时写给用户的一行，原样显示。只有事情在等用户看它时才写。没人请用户看的文件，写过的也照样显示。结果页和方案页的这一行由程序从 `needs_user` 的项取。 |
| 结果页（以前叫「验收页」，别的文档里还这样写；界面上写「结果」） | 名字以 `.acceptance.json` 结尾的 Artifact；`crd_artifacts.page`，程序核对的结果在 `page_checks` | 一件事做完，用户打开就能判断的一页：开头一两句，下面是几项结果。只有用户看得见变化时才有，没有不算缺。和 Issue 的「验收、完成」不同，那是用户点的「确认通过」。 |
| 方案页（以前叫「plan 页」，别的文档里还这样写；界面上写「方案」） | 名字以 `.plan.json` 结尾的 Artifact；`crd_artifacts.page` 里带 `plan` 的；接口上 `kind: plan` | 用户审阅的简版叫「方案」，附带的详细 Markdown 文档叫「spec」。方案说明要解决什么，做完以后什么样，替他定了什么，哪里没把握，什么不做。和结果页是同一种页。spec 跟着收进同一版的 `plan/`。和 Issue 的 plan 审阅不同，那边审的是 plan 全文。 |
| 类型、格式 | `artifactType`、`artifactFormat`（`lib/coordinator-artifacts.ts`） | 左栏 Artifacts 的两种筛选。类型说文件对用户是什么：方案、结果、其他（没写类型的）。格式说文件本身是什么：逐项页（方案页和结果页）、网页（HTML）、文档（Markdown）、图片、diff、文本、其他。不叫「文件类型」，免得两个都叫类型。 |
| 页上的一项 | `items[]`，编号 `C1`；`result` | 一项一个结论。结果页：`done` 做到了，`not_done` 没做到，`not_checked` 没验到，`needs_user` 要用户判断。方案页：`planned` 打算做，`needs_user` 替用户定了、他可能想改，`unsure` 没把握，`left_out` 这次不做。改了再交时编号不变，意见按编号对上。 |
| 以前、现在、做完以后 | `before`、`now`、`after` | 一项上可看的，各是一张图或一段产品显示的原文。以前是改动前的样子，不是同一流程的上一步。结果页用 `now`，方案页用 `after`，两种页的 `before` 意思相同。 |
| 你上次说 | 读一页的 `said` | 用户对之前各版写过的意见，原样带到新版上，直到用户在更新的一版上又写了意见，或点了已读，或给了没有附意见的 LGTM。对附带文件里一段说的，带着文件的路径和那一段当时的原文。 |
| 等你审阅 | `crd_reviews.state = waiting`；`request_review`；关注 `kind: review`；`waitingFor: review` | Router 请用户看一个文件，用户还没处理。跟着文件走，之后交的新版接着等。和 Question 一样计入所有「等你」。 |
| 已读（文件） | `read` | 用户看完结果，没有意见，认可这一版，包括标为「要你看」的项。能作为 Task 完成的依据。「没看过」指从没打开过，打开不会自动标为已读。 |
| LGTM | `lgtm` | 用户认可方案或未标类型文件的这一版，可作 Task 完成的依据。不代表同意发布、删除这类收不回来的事。Issue 的 plan 审阅没有它，那边是「执行」。 |
| 提过意见 | `comments`；`refs` | 用户在文件上写过意见，没人请用户看的也算。一条意见对着选中的一段（批注，主文件或跟着收进来的 Markdown 上的）、文件上的一处（标注）、结果页或方案页上的一项，或整个文件（整体意见，没有引文）。可以带图片（`images`），只有图没有字也算一条。 |
| 标注 | `spot`（一处）；代码里叫 mark | 答题时的「标注这道题」另见 Question。这里指在网页或图上点一处、拖一个框，对那一处写的意见，自动带截图。和批注分开说：**批注**是选中一段文字写的，**标注**是在页面或图上标出来的。 |
| 已搁置（文件） | `shelved` | 用户现在不看这个文件：不算认可，不再计入「等你」，Router 不再问，用户重新提起才再请。和 Issue 的搁置不同，那边 Agent 再次停下来等用户时会重新提醒。 |
| 没看过 | 读取里的 `unopened`；`crd_artifacts.opened_at` 为空 | 交给用户看的文件（方案、结果，或写了「要你看什么」的），最新一版他没在查看器里打开过，内容还没清理。打开那一版就不算了，交了新版又从头算。升级到有这项记录之前交的都算看过。只有打开过没有，不给用户看时间。不计入「等你」，不通知。给 Agent 的文字写 not opened by the user。 |
| 撤回审阅 | `withdrawn`；`withdraw_review` | 用户不用看了，Router 收回请求并写明原因。 |
| 回复里提到的文件 | `replyFiles`，编号 `n`（`crd_reply_files`） | Worker 的回复里写到、回合结束后查到是文件的路径；读的是设备上现在的样子，不是快照。`artifact` 和 `artifactVersion` 指回合结束前同一路径最近交过的那一版。内部字段 `unsubmitted` 标记本回合写过且可能漏交的文档，只提醒 Router 判断是否需要补交。 |
| 消息等待投递 | `placement.held`：`attachments` / `worker` / `dropped` / 空 | `attachments` 表示文件还在送到设备；`worker` 表示这句等同一个 Worker 的先前输入或会话记录；`dropped` 表示这句不会再发；空表示已放行。`heldDetail.kind` 是 `retrying`（会重试）、`attachments_failed`（文件送不过去）、`worker_archived`（轮到这句之前 Worker 已归档）或 `cancelled`（用户在送出之前取消了，界面写「已取消 N 条消息」，Router 和 Worker 看不到）。 |

代码：`packages/coordinator/src/types.ts`（取值）和 `src/schema.ts`（表）。规则见 `kb/plans/coordinator/coordinator-loop.md`「回报之后控制层做什么」「重试」，发给 Router 的文字见 `agent-messages.md`「Coordinator 发给 Router 的文字」。

## 系统授权（macOS，API 140）

设备向 Server 报告的 macOS 隐私与安全性授权状态及网页请求结果。设备侧只报系统事实，建议分组与文案只在 Server / Web。

| 类型 / 词 | 值 | 显示名 / 含义 |
|---|---|---|
| 授权 ID（`DevicePermissionId`） | `full_disk_access` / `accessibility` / `screen_recording` / `automation_finder`、`automation_system_events` / `local_network` / `developer_tools` | 完全磁盘访问 / 辅助功能 / 屏幕录制 / 控制其他 App（网页将访达与 System Events 合并为一行 `automation`） / 本地网络 / 开发者工具。前 3 项为建议打开（Server `SUGGESTED_PERMISSIONS` 与 Web `SUGGESTED` 保持一致）。 |
| 授权状态（`DevicePermissionStatus`） | `granted` / `denied` / `not_determined` / `unknown` | 已允许 / 拒绝过 / 没打开（或未问过） / 查不到（开发者工具系统不让查；本地网络读不到系统的记录时；自动化目标未运行时合并为没打开）。 |
| 请求模式（`DevicePermissionRequestMode`） | `ask`（默认） / `settings` | 先弹系统授权框（或打开对应设置页） / 直接打开系统设置对应页（「没看到框？」和拒绝过时用）。 |
| 请求结果（`DevicePermissionOutcome`） | `already_granted` / `prompted` / `settings_opened` / `screen_locked` / `unavailable` | 已允许（立即复查） / 已弹框 / 已打开系统设置 / 设备锁着屏 / 本地网络无局域网网关。已弹框和已打开系统设置之后，查得到的项进入等待，查不到的项（报告里是 `unknown`）直接记成点过了。 |
| 授权主体（`holder`） | `{ name, path, bundleId }` | macOS 把授权记在谁名下：安装版是 `Vibench`（`dev.vibench.host`），终端启动的 dev 环境是终端名；不是 `dev.vibench.host` 时本地网络显示「不适用」。 |
| 网页行状态（`PermissionState`） | `off` / `wait` / `on` / `late` / `locked` / `unavailable` / `denied` / `na` / `unknown` / `asked` | 没打开 / 等你打开（或等你点「允许」，每 2 秒复查，最多 2 分钟，查到刚被拒绝就结束） / 已允许 / 没等到 / 锁着屏 / 没连局域网 / 拒绝过 / 不适用 / 查不到 / 点过了（查不到的项点完就是它，不等待）。 |

代码：`packages/http/src/permissions.ts`、`apps/server/src/domain/setup-guide/steps.ts`、`apps/web/src/lib/permissions.ts`、`apps/web/src/features/devices/PermissionRows.tsx`。规则见 `kb/docs/server-api.md`「设备系统授权（API 140）」、`kb/plans/2026-12-17-onboarding/permissions.md`。

## Web 的界面

| 词 | 说明 |
|---|---|
| Workbench | 桌面的三栏页面：侧栏、Issue 栏、会话栏。 |
| 钉住（dock） | 把正在填写的 Issue 留在最右侧窄条，展开为表单或详情窗口，主页面可继续浏览。包含尚未创建的 Issue，保存在浏览器里；不等于 Server 的 `draft` 草稿状态，也不等于 Workbench 的 `pinned`（会话栏选择哪条会话）。代码在 `features/form-dock/`、`lib/form-dock.ts`。 |
| 速记面板 | 1024 像素以下点顶栏右边的 ＋ 升起的底部面板：标题那一行右边是项目下拉框，下面只有标题、描述和附件，其余照上次新建 Issue 的选择，只能存为草稿。写的内容存成钉住的条目（尚未创建的新建项），不是另一种草稿。1024 像素起同一个 ＋ 打开钉住窗口。代码在 `features/issue-form/QuickIssueSheet.tsx`、`lib/quick-issue.ts`。 |
| 项目下拉框 | 新建 Issue 时选项目的下拉框，在速记面板、钉住窗口和新建 Issue 页标题那一行的右边，前面写「项目」。列表按项目最近一次新建 Issue 的时间排（「按最近新建 Issue 排序」），没建过的在最后（「还没建过 Issue」）；页面上的项目标「当前」，有写了没存的新建项的标「有没存的」。草稿的修改页同一位置只读显示项目。代码在 `features/issue-form/ProjectPicker.tsx`。 |
| 侧栏的 Tab | 四个 Tab，按下一步该谁动分：<br>「轮到你」（Your turn）：有关注的 Issue，Agent 停下来等你<br>「工作中」（Working）：Agent 在工作的 Issue，和排队等主分支的 Issue；回合刚结束、还没挂上关注的那一会儿也在这里<br>「暂缓」（On hold）：草稿，和你搁置的 Issue，每个项目里搁置的在前（最近搁置的在上）<br>「已结束」（Ended）：最近 14 天完成或取消的 Issue<br>搁置之后 Agent 自己又干起活来（例如后台任务结束，claude 自己开了新回合）：Issue 还带着「已搁置」，这时在「工作中」，Agent 停下来后回到「暂缓」或「轮到你」。搁置着的提问回合不算在工作，仍在「暂缓」。<br>Tab 不是类别：In Progress 列里在等你的在「轮到你」，To Merge 列里在跑合并会话的在「工作中」。<br>定义在 `apps/web/src/features/workbench/workbench-context.ts` 的 `TABS`，分组是 `lib/workbench.ts` 的 `tabOf`。地址里以前的 `?tab=active`、`?tab=todo` 分别进「工作中」「暂缓」。 |
| Issue 页 / 会话页 / 审阅页 | Issue 页用的是和 Workbench 同一套 Issue 栏与会话栏。会话页是窄屏上铺满的会话栏。审阅页是窄屏上审阅 plan 的单独页面。 |
| 待你处理 | Issue 栏最上面的区块，显示这个 Issue 上要你处理的那件事（关注）。首页列出所有有关注的 Issue 的那一块叫「轮到你」。 |
| Issue 概况 | Issue 栏内容最上面、第一个区块上面的一行字（`IssueBrief`）：工作区（worktree 标签，或占用、排队标签，或「主分支」）、「无描述」「已搁置」、当前会话（灯、`#N 名字`、共几条）、最近一次更新（草稿写创建时间，已结束写完成或取消的日子）。不在头部，跟着内容滚走。 |
| 区块导航 | Issue 栏头部左边的按钮，写着正在读的区块（图标、名字，桌面上还有附注：会话几条、等了多久等），随滚动更新；读到待你处理时写原因、用它分类的颜色，worktree 目录不见了时是红色的「目录丢失」。点开是这个 Issue 现有区块的目录（桌面下拉，手机底部弹层），点一项滚到那一块。代码在 `features/workbench/block-nav.tsx`、`lib/issue-blocks.ts`。 |
| Issue 信息 | 描述、配置、依赖、plan 等 Issue 是什么，最上面一块写状态、工作区、会话、时间。同一份内容在 Issue 栏的「Issue 信息」那块、桌面头部 ⓘ 的下拉和手机 ⓘ 的底部抽屉三处（`IssueInfo`）。 |
| 动态 | Issue 栏里活动的列表。 |
| 看板 / 项目列表 | 按类别分列；看板不显示 Done。 |
| 指示灯 / 状态牌 | 指示灯表示 Agent 是否在工作、是否在等你；Issue 栏和项目内 Issue 列表的牌子写工作流状态，其余位置仍按自己的状态显示。 |
| 外观（appearance） | 存在账号上的配色：一个方案、在方案上改过的颜色、改过归属的原因，手机和电脑共用。明暗（自动、浅色、深色）不算在里面，按设备存。在外观页（`/appearance`，菜单里的「颜色和分类」）里改。 |
| 方案（preset） | 一整套默认颜色：信号楼（`signal`，默认）、色弱友好（`colorblind`，不靠红绿区分）、高对比（`contrast`，颜色同信号楼，画得更重）。代码在 `apps/web/src/lib/signal-scheme.ts` 的 `PRESETS`。 |
| 项（slot） | 一种能换颜色的含义：Agent 的灯 4 项、待你处理的分类 4 项、工作流状态 7 项、验证结论 3 项。代码按项取颜色，不写颜色（`apps/web/DESIGN.md`「The Meaning Stays Rule」）；取值在 `signal-scheme.ts` 的 `DEFAULT_SCHEME`，外观页上的名字在 `apps/web/src/lib/appearance-page.ts` 的 `SLOT_NAME`。 |
| 已改 / 已微调 | 已改：一项的颜色和当前方案里的不同，写在这一项的颜色按钮上。已微调：当前方案上至少有一项已改，写在方案卡片上；只改了归属不算。都由 `signal-scheme.ts` 的 `changedColors` 算。 |
| 样张 | 外观页在 1024 像素起右边的预览，用真实组件画会话的灯、待你处理、工作流牌子和验证结论，跟着改动变。 |

规则见 `kb/docs/web/workbench.md`、`kb/docs/web/home-and-projects.md`。
