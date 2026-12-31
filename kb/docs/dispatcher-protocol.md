---
created: 2026-09-28
updated: 2026-12-29
tags:
  - protocol
  - server
  - dispatcher
---

# Server 与 Dispatcher 之间的协议

写给开发 Server 或 Dispatcher 的人。回答三个问题：两边怎么建立连接，互相发什么，出问题时各自该怎么处理。

字段的定义不在本文里，以 `packages/protocol/src/` 的代码和 `packages/protocol/fixtures/` 的示例消息为准。

## 总览

Dispatcher 主动连接 Server 的 WebSocket 地址 `/dispatcher/ws`。消息是 JSON 文本，一帧一条。

一共 16 种消息，用 `kind` 字段区分：

| kind | 方向 | 作用 |
|---|---|---|
| `hello` | Dispatcher → Server | 连接后的第一条消息。报告自己是谁、设备库的状态和库里 Server 可能要追的会话（`sync`）。 |
| `welcome` | Server → Dispatcher | 对 hello 的回应。告诉设备 Server 对每个会话已经看到了哪里（`sync`），和会话的配置（`sessionsConfig`）。 |
| `command` | Server → Dispatcher | 让 Dispatcher 做一件事。 |
| `result` | Dispatcher → Server | 对一条 command 的答复，`id` 与该 command 相同。 |
| `claude.guard` | Dispatcher → Server | 当前设备的 Claude 保护状态，与会话的事件独立。 |
| `herdr.state` | Dispatcher → Server | 当前设备的 herdr 连接情况和完整 Agent 目录，与会话的事件独立。 |
| `monitor.state` | Dispatcher → Server | 每 30 秒一份：这个 Dispatcher 登记过的 Agent 进程组和整机资源，与会话事件独立（v18）。 |
| `herdr.terminal.frame` | Dispatcher → Server | 某条 control 流的整屏或增量 ANSI 帧，不持久化。 |
| `herdr.terminal.closed` | Dispatcher → Server | 某条 control 流关闭，保留原始原因。 |
| `sessions.replica` | Dispatcher → Server | 设备上的会话改过的行，分帧（v26，下面七种同）。 |
| `sessions.event` | Dispatcher → Server | 设备上的会话 outbox 里的一条事件。 |
| `sessions.synced` | Dispatcher → Server | 连上后的对账做完、积压推完。 |
| `sessions.claude_api.request` | Dispatcher → Server | 一条会话马上要启动，要 Claude API 凭证。 |
| `sessions.replica.ack` | Server → Dispatcher | 确认一批副本，或说明没有收。 |
| `sessions.event.ack` | Server → Dispatcher | 确认一条事件。 |
| `sessions.claude_api` | Server → Dispatcher | 凭证，或不给的原因。 |

分工的原则来自 PRD：Dispatcher 只执行和上报，不做判断。所有会话（Issue 的、Coordinator 的）都由设备自己运行（`sessions.*`，见「协议 v26」「协议 v29」）：一条会话自己就能做完的事（认出回合结束、输入归属、恢复、空闲释放）在设备上做，Server 收到的是「发生了什么」（`turn_ended`、`settled`、`ended`、`recovered`……）加副本，不是原生消息；要看别的会话或业务数据的事仍留在 Server。边界见根 `AGENTS.md`「设备侧不出现业务的名字」。

线上没有 `session.*` 命令、`event` 和 `ack`：它们在 B10 删了（见「协议 v29」）。设备自己的 runner 调 Agent 驱动用的 `session.start` 一族和驱动产生的 `session.*` 事件还在，是设备内部的调用和事件，见「设备本地的调用和事件」。


## 协议 v59：设备重启后只提醒重发未确认的 Codex 指令

Codex 主线程的 `item/completed` 带有回合号和 `userMessage.clientId` 时，设备把这条输入记为已进对话历史。进程在回合中途结束，`ended.lastEnd.inHistory` 会列出这些尚未归属回合的输入。恢复时，Router 只收到其余输入的重发提醒。仅有 `item/started`、缺少编号或来自子线程的消息都不能确认。

消息结构不变。按 D26 升版本，让子设备一起更新这条判断。

## 协议 v58：Pi，改已有的文件

**`agent` 多一个取值 `pi`**（Pi，`pi --mode rpc`），能出现的地方和 `agy` 一样。它的 `agent.inspect` 里，模型的 `id` 是 `供应商/型号`（`anthropic/claude-opus-5-6`），不推理的模型 `efforts` 为空，`account.label` 是登录了的供应商。

**`fs.replace`** 把一个已有文件的内容整个换掉。payload 是绝对路径 `path`、`sha256` 和 UTF-8 文本 `content`（最多 64 KiB，按字节算，和 `fs.create` 一样），成功时返回空对象。

- **`sha256` 是改之前读到的那份内容的**，按文件的原始字节算。和现在的内容对不上就返回 `file_changed`（新错误码），什么也不写。用 `fs.readBytes` 读：`fs.read` 会去掉开头的 BOM，拿它的 `content` 算出来的对不上，写回去也会丢掉 BOM。
- **不新建**：没有这个文件，或者是断掉的符号链接，是 `path_not_found`；不是普通文件是 `not_a_file`。
- **要么全换掉，要么没动**：在旁边写好一份临时文件再改名过去。写到一半失败时原文件完好，临时文件删掉。
- 路径是符号链接时换的是它最终指向的文件，链接还在。权限位不变，扩展属性和硬链接不保留。
- 用户设成只读的文件不换，和目录写不进去一样是 `internal_error`，`message` 是系统的原话（`EACCES`）。
- 落在受保护的位置时先看能不能打开，和 `fs.create` 一样是 `privacy_pending` 或 `privacy_denied`。
- 等答复超时或断线时，文件可能已经换好。Server 重读一次再下结论。

## 协议 v57：查询会话的 context 用量

`sessions.context` 只收 `sessionId`。设备只读本地记录，按请求开始时的事件序号计算。和 `sessions.inspect` 一样走短命令，不启动或恢复会话，不存结果。发布时子设备一起升级。

所有成功答复都有 `state`、`usedTokens`、`windowTokens`，没有读数的字段为 null。

| state | 含义 |
|---|---|
| `available` | 有明细。总数等于 `start.tokens + input + output + summary` 加每种工具的 `tokens` |
| `missing` | 这个设备上找不到这条会话 |
| `expired` | 会话还在，结束至少七天，原始记录已清理 |
| `empty` | 尚无用量读数，含清空后尚未再次请求 |
| `compacted` | 刚压缩，尚无新的实测读数 |
| `unsupported` | 设备不认识这个 Agent 的用量明细，保留已有总数 |

只有 `available` 返回分类。`start.parts` 是开工前的估算，空数组表示只有合计。每项有 `kind`（`system`、`tools` 或 `instructions`）、`name`、`tokens` 和 `loaded`。按需加载的项为 false，不计入合计。`input`、`output`、`summary` 分别是收到的消息、模型自己写的和压缩留下的摘要。`tools` 按返回内容的 token 数降序，每种列出名字、次数和总数，`largest` 最多列出三次调用的摘要和用量。设备库不可用走命令错误 `store_unavailable`。

## 协议 v56：设备用时和按需录制

每条命令的成功和失败答复都能带 `tookMs`，表示设备执行用了多少毫秒，允许小数。Server 从请求到答复的总时间里分出这一段，剩下的往返和排队记在 `road`。两边各用自己的单调时钟，设备用时最多算到总时间。没带这个字段就整段记为等待设备。网页收到的 `Server-Timing` 里 `device` 仍是总时间。

`~/.vibench/bin/vibench perf record --device` 和 `~/.vibench/bin/vibench perf memory --device` 经 owner socket 让 Server 转给本机 Dispatcher。`--device` 后可跟设备 ID，指定其他设备。其他设备的对象数量不与本机历史比较。两条命令都要求 v56，发布时子设备一起升级。

| 命令 | 参数 | 成功答复 |
|---|---|---|
| `perf.record` | `seconds` 是 5 到 120 的整数，命令行默认 30 | `file` 和 `stack`，最多十条，依次是函数名、程序文件名、行号和百分比 |
| `perf.memory` | 空对象 | 按对象类型汇总的 `objects` 数量，可带 `file` |

`file` 只给设备 `logs/perf/` 里的文件名。录制内容留在设备上。断开或超时后 Server 不重发，晚到的答复不再交给调用方。

## 协议 v55：按会话选择 Claude 内置工具

`sessions.open` 的 `options.launch.claudeTools` 可选，只用于拥有全部权限且不在 plan mode 的 Claude 会话。设备保存这份启动选项，每次启动和恢复原样交给本地 `session.start`。旧会话没有这一项，启动方式不变。

- `search?: boolean` 为真时，显式的内置工具名单加上 `ToolSearch`。`all` 已经包含它。
- `without?: string[]` 追加到禁用名单，最多 20 个以大写字母开头的英文字母串，不接受权限规则或 MCP 工具名。

旧 Dispatcher 会忽略这项选择，所以升到 v55，发布时子设备一起升级。哪些工具按需加载由 MCP 的 `tools/list` 决定，见[会话带着什么](session-context/index.md)。

## 协议 v54：进程组里最占 CPU 的命令

`monitor.state` 的每个进程组多两个可空的字段，给设备页写出每个会话在跑什么：

- **`busyCommand`** 是这次采样间隔里 CPU 时间增加最多的成员的命令行。先把名字以 token、password、secret、key 等结尾的参数和环境变量的值换成 `***`，再截到 200 字。原来的 `command`（组长的命令行）不变，也不遮。
- **`busyStartedAt`** 是那个成员的启动时间。
- 增加最多的也不到间隔的 5%，或者这一组是第一次采样时，两个都是 null。

算法和 `cpuPercent` 相同，间隔里已经退出的成员不算，所以很快跑完的命令看不到。旧的 Dispatcher 不报这两个字段，Server 当作 null。升版本是为了让子设备跟着更新。

## 协议 v53：选文件夹

七条新命令，给网页上选文件夹的窗口和「换文件夹」用。设备只说磁盘上有什么，哪个文件夹是 Project、删除过没有、范围是不是太大，都由 Server 判断。

- **`fs.places`** 给起点：家目录，桌面、文稿、下载（家目录里有这个名字才给），macOS 上再加 `/Volumes` 里的外接磁盘。只看名字，不打开它们，所以不会引出授权框。
- **`fs.folders`** 列一个文件夹里的文件夹，也列指向文件夹的符号链接，按名字排，最多 2000 个，多了 `truncated` 为 true。macOS 上不列 `.app` 这类包。`hidden` 不给时，点开头的和系统标了隐藏的不列。`git` 说里面有没有 `.git`；下一级本身在受保护的位置时不去看，给 null（那里的符号链接照列）。
- **`fs.recentFolders`** 是用户用 Claude Code、Codex 开过的文件夹，读两家自己的记录，读不出来就当没有。归到仓库根目录、去重，不在了的、worktree、临时目录、Vibench 自己的目录和家目录不列。在受保护位置里的照列，不去看它还在不在。最近的在前，最多 50 个。
- **`fs.createFolder`** 在 `parent` 下新建一个。已经有东西是 `file_exists`。
- **`dialog.chooseFolder`** 在这台设备的屏幕上打开系统自己的选择窗口，**用户选完才答复**：选了是路径，取消、被 `dialog.close` 关掉、满 10 分钟都是 `path: null`。一台设备同时只开一个，再开是 `dialog_open`（新错误码）。连接断开时窗口跟着关。只有 macOS 有，别的系统是 `capability_unavailable`。
- **`dialog.close`** 按 `id` 关掉窗口，已经关了的也算成功。
- **`worktree.repair`** 在主仓库挪了地方以后运行 `git worktree repair`。`paths` 是跟着它一起挪走的 worktree 现在的位置，仓库里没有记录它们去了哪，要由 Server 给。

`fs.folders`、`fs.createFolder`、`repo.validate` 和 `worktree.repair` 落在受保护的位置时，先看能不能打开，等着人回答是 `privacy_pending`，被拒是 `privacy_denied`（「隐私授权的错误码」）。用户一边看网页一边去点「允许」，网页会每几秒再问一次，所以这里的探针不会到期就结束，再问时接着等同一个，授权框只弹一次。

## 协议 v52：旧步骤的输入和输出到期清理

`welcome.sessionsConfig` 多一个 `stepDetailDays`：会话停下满这么多天，设备就清掉它每一步的完整输入和输出，0 表示不清。值来自 Server 的 `VIBENCH_STEP_DETAIL_RETENTION_DAYS`（默认 7）。设备存进 `as_meta`（键 `step_detail_days`），没连上时沿用上一次的，从来没收到过就不清。

清过的步骤 `detail` 是 `{"cleared":true}`，其余各列不变，照样经 `sessions.replica` 推给 Server。Server 按同一条规则清自己的副本，两边不互相等，最后一样。规则见[实现说明](dispatcher-internals.md)「到期清理」。

## 协议 v51：ChatGPT 应用自带的 codex

没有新消息，结果的结构不变，两处行为变了：

- **找 codex 多一步**：没有设 `codex_path`、PATH 里也没有时，用 ChatGPT 应用自带的那份。以前这样的设备报没安装。
- **新错误码 `agent_update_unsupported`**：命令行在某个应用的包里，由那个应用更新，不能用它自己的 `update`。`agent.version` 的结果里它和 `latest: null` 一起出现，不联网；`agent.update` 直接以它失败，不运行任何命令。`message` 写明应用的名字：`codex comes with ChatGPT.app, which updates it`，页面从里面取名字。

设备上怎么找、怎么判断，见[实现说明](dispatcher-internals.md)「Codex」和「Agent 的版本与更新（v47）」。Server 看得到这两处变化，所以按 D26 升版本，让子设备跟着更新。

## 协议 v50：后台任务的命令和输出

后台任务详情（v38）的每一项多五个可选字段，会话行的 `backgroundTaskDetails` 和 `turn_ended` 里的同名数组都有。没有新消息，不加列，两边都不用迁移。

| 字段 | 内容 |
|---|---|
| `taskType` | claude 的 `task_type`，`local_bash` 是后台命令，`local_agent` 是子 agent |
| `command` | 后台命令的第一个非空行，最多 200 个字符 |
| `outputPath` | claude 写命令输出的文件，设备上的绝对路径 |
| `outputBytes` | 上次看时文件的大小，0 表示启动以来没有输出。还没看过或文件找不到时缺省 |
| `outputAt` | 上次看时文件的修改时间（ISO），文件是空的就缺省 |

- 命令和路径从会话的消息里认，消息的样子见 [Claude Code 的实测行为](claude-code-behavior.md) D8。认不出就缺省，不按路径规则猜。
- 输出文件由设备上的会话包在定时检查里看，只对 `local_bash`，每个任务最多一分钟一次，大小或时间变了才改会话行。只读大小和时间，不读内容。
- 旧的 Dispatcher 不带这些字段，Server 照样显示原来的几项。按 D26 升版本，子设备才会跟着更新。

## 协议 v49：claude 自己的空回合不算回合

消息都没有变，变的是设备上会话包的行为：会话恢复时如果丢了后台任务，claude 会先自己跑一个空回合，它不再产生 `turn_ended`，也不占一个回合号（[Claude Code 的实测行为](claude-code-behavior.md) D7）。旧的 Dispatcher 仍会多交回一次空的，所以按 D26 升版本，让子设备跟着更新。

## 协议 v48：模型连不上时的重试

`sessions.replica` 的会话行多一列 `retrying`：Agent 得不到模型的回应、自己在重试时，是 `{ cause, since }`，别的时候是 `null`。`cause` 是 `unreachable`（没连上）、`overloaded`（模型满载）或 `error`（模型那边返回了错误），`since` 是模型上一次有动静之后第一次报告重试的时间。现在只有 Codex 和 Pi 的会话会有值，怎么读见[实现说明](dispatcher-internals.md)「Codex」「Pi」。没有新消息。Server 按列逐项核对推来的行，v47 设备的行缺这一列会被拒，所以按 D26 升版本。

## 协议 v47：Agent 的版本与更新

两条新命令，都只带 `{ agent }`，和 `agent.inspect` 一样按 Agent 分给驱动。

| 命令 | 结果 | 设备上做什么 |
|---|---|---|
| `agent.version` | `{ agent, current, latest, error? }` | 运行 `--version`，同时向发布地址问最新版本。什么都不安装，期限 20 秒。 |
| `agent.update` | `{ agent, before, after, output }` | 运行这个 Agent 自己的 `update`，前后各读一次版本，期限 9 分 30 秒。 |

- `current` 为 null 表示没安装，这时 `latest` 也是 null，不起进程、不联网。
- `latest` 为 null 而 `current` 有值时，`error` 说明原因：`agent_latest_unsupported` 是 Homebrew 或 npm 装的，版本由包管理器决定；`agent_latest_unreachable` 是没问到或答复里认不出版本；v51 起还有 `agent_update_unsupported`。`error` 只说最新版本，命令本身仍是成功。
- `latest` 可能比 `current` 旧（Claude Code 的 stable 频道落后于已经装上的版本），要按版本比较，不能只看是否相同。
- `output` 是更新命令输出的末尾，标准输出和标准错误按到达顺序合在一起，去掉颜色和被覆盖的进度行，最多 4096 字节。`before` 和 `after` 相同表示已经是最新。
- 失败时输出末尾在错误的 `detail` 里：退出码不是 0 或更新后命令行跑不起来是 `agent_update_failed`，到期是 `agent_timeout`，更新途中 Dispatcher 停止是 `shutting_down`。没安装是 `agent_not_found`。
- 同一个 Agent 同时只运行一个更新，第二条命令回 `agent_update_running`。
- **断线不结束更新**：更新在设备上跑完，结果丢掉，不补发。版本检查和 `agent.inspect` 一样随断线取消。
- Claude 保护暂停时两条命令都回 `claude_halted`，更新途中暂停会结束更新进程。

各家的更新命令怎么表现、最新版本从哪问，见[实测行为](claude-code-behavior.md)「命令行的版本与更新」，实现规则见[实现说明](dispatcher-internals.md)「Agent 的版本与更新（v47）」。

## 协议 v46：本地网络查得到状态

消息的结构和取值不变，变的是 `local_network` 的含义。以前它恒为 `unknown`。

- `permission.check` 的 `local_network` 现在四种状态都可能：用户选过「允许」是 `granted`，选过「不允许」是 `denied`，还没选过是 `not_determined`。授权主体没有 bundle id、系统的记录读不到、格式不认识或几条记录互相矛盾时是 `unknown`。
- `permission.request` 对 `local_network` 和别的项一样先看状态：已允许回 `already_granted`，拒绝过就打开设置页、回 `settings_opened`。没选过和 `unknown` 照旧连一次局域网网关引出弹框，回 `prompted`，没有网关回 `unavailable`。
- `developer_tools` 仍恒为 `unknown`。

从哪读、怎么认见[实现说明](dispatcher-internals.md)「系统授权探测」。

## 协议 v44：验证项目目录

Dispatcher 在握手时上报家目录的真实路径，Server 可以直接和项目目录比较。

`repo.validate` 返回 `{ dir, gitRoot, currentBranch }`，移除原结果的 `path`。`dir` 是所选目录的真实路径，`gitRoot` 是所在仓库根目录的真实路径。普通文件夹后两项都是 `null`，分离 HEAD 时分支为 `null`。目录不存在仍报 `path_not_found`。`repo.status`、`repo.changes` 和 `worktree.*` 仍要求 git，普通目录报 `not_a_git_repo`。其他 git 探测错误报 `git_failed`。旧版握手按版本不符拒绝（4426）。

## 协议 v43：按写成时间读本地提交

`repo.commits { path, since, until, max }` 只读本地分支，按作者时间取闭区间，同一哈希一次。时间为 UTC ISO 字符串，`max` 为正整数。返回 `{ commits: { commit, authoredAt, title, code, own }[], more }`，`more` 是超过上限的条数。Git 记录的作者时间只精确到秒，和提交者时间可能不同。

- `own` 表示作者邮箱与仓库的 `git config user.email` 一致，未设置时为假。邮箱和文件名不传出设备。
- 合并和第一父提交比较。只改了 `.md`、`.mdx`、`.rst`、`.adoc` 或没有改动时 `code` 为假，其他为真。
- 普通目录和空仓库返回空列表。目录不存在返回 `path_not_found`，Git 读取失败返回 `git_failed`。原有 `repo.changes` 保持按提交者时间读 HEAD。

## 协议 v42：macOS 授权

- `permission.check` 发 `{}`，不弹框。返回 `{holder:{name,path,bundleId}, screenLocked, items:[{id,status}]}`，没有 bundle id 时为 null。七个 id 是 full_disk_access、accessibility、screen_recording、automation_system_events、automation_finder、local_network、developer_tools。状态是 granted、denied、not_determined 或 unknown。developer_tools 无法预检，恒为 unknown。local_network 从 v46 起查得到（见上文）。探测失败时各项 unknown，主体路径为空。
- `permission.request` 发 `{id,mode?}`，默认 ask，settings 直接去系统设置。返回 `{outcome}`，取值 already_granted、prompted、settings_opened、screen_locked、unavailable（无局域网网关）。prompted 只表示发起，结果要再 check。超时也可能已经弹框，不自动重发。
- `vibench-dispatcher permission-probe` 不带其他参数。stdin 写不超过 4096 字节的 JSON 后关闭，查询写 `{"op":"check"}`，请求写 `{"op":"request","id":"accessibility","mode":"ask"}`。非法输入无输出并退出 64。stdout 首行是对应命令的结果 JSON。查询限 5 秒，请求打印 prompted 后可继续等待，最多 120 秒。共用 `@vibench/protocol` 的 `permissionProbeInput`、`permissionCheckResult`、`permissionRequestResult`（packages/protocol/src/commands.ts）。
- owner socket 发 `{"command":"permission_check"}` 现查本机，返回 `{report,sessions:{working,waiting}}`。report 在查询结果上加 ISO 时间 checkedAt。离线或超时报错。CLI 从 `apps/cli/src/admin/owner.ts` 调 `permissionCheck(relayDir)`。server_status 只读本机 devices[].permissions 缓存。
- Dispatcher 的 `VIBENCH_PERMISSION_PROBE` 可指定相同约定的可执行程序。stack 和 e2e 默认使用 `apps/dispatcher/test/support/fake-permission-probe.ts`。stack 启动前用 `VIBENCH_FAKE_PERMISSIONS` 指向 JSON 文件，默认在运行目录的 permissions.json。例如 `{"holder":{"name":"Test","path":"/Test.app","bundleId":null},"items":{"accessibility":"denied"},"screenLocked":false,"delayMs":500}`。请求后延迟指定毫秒写回 granted。可设 outcome 或把 crash、timeout、invalid 之一设为 true 模拟故障。正式入口不读取替身变量。

## 协议 v41：移除 `repo.prepare`

过去在子设备上启动 Issue 时，Server 用这条命令让子设备从主设备克隆仓库或复用已有副本。Issue 现在只在项目主设备上执行，已没有调用方。升级不会删除已有副本，也不改变 SSH 访问授权。

Server 和 Dispatcher 必须使用相同的协议版本。v40 与 v41 混用时，Server 在握手阶段以 4426 关闭连接。启用自动更新的编译版 Dispatcher 会按现有流程尝试更新，其余设备需手动对齐版本。

## 协议 v40：新建文件

`fs.create` 在设备上新建一个文件，payload 是绝对路径 `path` 和 UTF-8 文本 `content`（最多 64 KiB，按字节算）。成功时返回空对象。

- **只新建，不改已有的**：路径上已经有东西就返回 `file_exists`，什么也不写。断掉的符号链接也算有。
- 上级目录不存在时一起建。内容原样写入。
- 等答复超时或断线时，文件可能已经写好。Server 重读一次再下结论。

只有设置向导的「就用这些」在用，写 `~/.agents/coordinator.yaml`。写什么内容由 Server 决定，见 [Server API](server-api.md)「设置向导」。

## 协议 v39：Codex 会话

Codex 每条输入都可带图片，沿用每条最多 20 张的限制。启动和恢复支持替换系统提示、限制工具、禁用项目说明和技能、只连接指定 MCP。必需的 MCP 服务连不上时，启动失败并返回 `mcp_not_connected`，可以重试。开启 `read_bash` 后保留项目说明和命令执行能力，只读要求由提示词约束。

`turn/start` 和 `turn/steer` 传 `clientUserMessageId`。设备只认主线程 `userMessage.clientId`，按原生回合号归属，旧消息没有编号才推断。遇到 `usageLimitExceeded` 时用最近一次已耗尽窗口的重置时间安排继续。没有时间或超过 24 小时交给用户。

## 协议 v38：后台任务详情

`sessions.replica` 的会话行新增 `backgroundTaskDetails`，与非 ambient 任务数 `backgroundTasks` 一起更新，进程结束时清空。每项有 `taskId`、`description`（首个非空行，最多 200 个字符）、`startedAt`（ISO 时间）和 `timedOut`。开始时间取列表的 `start_time`，缺失时沿用原值或用 `task_started` 的时间，两者都没有就从首次列出算起。只有启动事件明确写着 `is_backgrounded: false` 才标为前台超时转入。设备和 Server 迁移只加列，已有行默认空数组。

`sessions.event` 的 `turn_ended` 有任务详情时带上同名数组。旧事件可缺省。

## 协议 v37：存储统计

`storage.measure` 的 payload 是空对象。Dispatcher 返回根目录 `root`、磁盘总量和可用字节、`entries` 和 `store`。目录只报路径、字节数和失败原因，外置目录用 `source` 标识。按磁盘块计，符号链接不跟随，硬链接只算一次。data、backups、versions 各列下一层，dispatcher、worktrees 各列下两层。配置和身份文件只看大小。

设备库单独只读查询页数、空闲页数和每条会话的事件及时间线内容字节数。只为这些会话查 Agent 自己的记录。Claude 取记录文件和同名目录，Codex 没记路径时按会话 ID 查找，agy 按 ID 合计 conversations 下的数据库（含 WAL 和 SHM）与 brain 下的目录。查不到时 `agentBytes` 为 null。不会写回路径，Agent 会话 ID 和原始记录路径不出设备。

一项限 60 秒，整次限 90 秒，同时来的请求共用一次计算。单项失败只标记该项（timeout、denied 或 unavailable），设备库读取失败时 `store` 为 null 并有 `storeError`。Server 等待 120 秒。示例见 `command.storage.measure.json` 和 `result.storage.measure.json`。

## 协议 v36：Antigravity 的规划、提问和额度

设备能在规划模式下启动和恢复 agy，处理交互式提问并上报 Gemini 额度。消息结构没变，升版本让旧设备先升级。

## 协议 v35：会话的最近动静和当前步骤

`sessions.replica` 的字段不变。Codex 主线程的 `item/commandExecution/terminalInteraction` 更新 `lastOutputAt`。工具完成时，`activity` 优先显示本轮仍在运行、最晚开始的调用，全部结束时保留最后完成的调用。旧设备会让 Server 误判停滞，按 D26 同步升级。


## 协议 v34：agy 是第三种 Agent

`agentIdSchema` 多了 `agy`（Google 的 Antigravity CLI），`agent.inspect`、`sessions.open`、副本和 `monitor.state` 都会出现它，消息结构不变。升版本是因为旧设备不认识这个值，会拒掉整条消息。`agent.inspect` 的结果里 `account` 为 null（agy 没有不花额度又能拿到账号的命令），`models` 只有 ID 以 `gemini-` 开头的模型族，档位放在各自的 `efforts`。这一版 Server 的 HTTP 接口还不接受选 agy。

agy 的会话做不到的选项，设备在建目录之前以 `capability_unavailable` 拒绝：`permissions` 不是 `full`、`cli`、`builtinTools` 不是 `all`、`loadSettings: false`、`mcpStrict`、`systemPrompt`。图片和 Claude 一样，每次输入都能带。

## 协议 v33：实际用的 effort

`sessions.replica` 的会话行多一列 `observedEffort`：Agent 说它实际用的 effort，会话每次启动时记一次，不知道时是 `null`。配置没写 effort 时，用哪一档由 Agent 定，只有问它才知道。Claude 的来自 `getSettings()` 的 `applied.effort`，Codex 的来自打开 thread 的答复，agy（v34 起）的是模型 ID 末尾的那一档。设备在报「已启动」之前问，最多等 1 秒，问不到照常启动。消息本身不变。Server 按列逐项核对推来的行，v32 设备的行缺这一列会被拒，所以按 D26 升版本。

## 协议 v32：Claude 会话中途附图

Claude 会话的每次 `sessions.send` 都能带 `images`，后续输入沿用原会话，无需 `fresh`。Codex 在 v32 至 v38 只接受首条输入或 `fresh` 的图片，v39 起每条都能附图。消息字段和每条最多 20 张的限制不变。v31 设备会拒绝 Claude 后续输入的图片，返回 `images_refused`。按 D26 升版本，Server 和本机 Dispatcher 一起发布，子设备随协议版本更新。

## 协议 v31：工具调用摘要

设备在新写入的 Codex `fileChange` 工具调用摘要里记录文件名，有完整差异时附上总增减行数，例如 `query.ts, test.ts +4 −2`。`imageView` 摘要记录图片文件名。Claude Bash 摘要用分号保留独立命令间的换行，续行不加分号，详情保留原文。摘要随会话副本同步到 Server。消息结构不变，按兼容规则 D26 升版本，让子设备也更新生成摘要的逻辑。旧数据保留原样。

## 协议 v30：取消提问

新增 `sessions.cancel_request`，需要两端同时升级。载荷含 `sessionId`、`requestId`、`inputId`（UUID，幂等键）和 `native`。进程持有提问时必须提供原生结果，Claude 用 `{ behavior: "deny", message }`，Codex 用 `{ $error: { code: -32000, message } }`。回调已丢失时允许 null，只记账，不发消息或恢复。命令受理不代表送达，以副本和关闭事件为准。

`request_closed` 的 `reason` 新增 `user`（用户取消，原生送达时 input 是取消的 inputId，只记账为 null）和 `superseded`（新提问取代同一会话的 detached 提问，input 为 null）。提交在途或送达未知时保留旧提问。后续输入只让 detached 权限请求作废。

## 协议 v29：Issue 的会话在设备上

整期（[第 6 期 spec](../plans/2026-12-07-runtime-layering/issue-on-sessions.md)「接口变动」）只加这一次版本，分两步改：A1 加下面这些（六条新命令、新字段），B10 删旧的、改名。示例见 `fixtures/valid/` 的 `command.sessions.{answer,compact,release,configure,add_request,forget,open.*,send.images}`、`result.sessions.*`、`sessions.event.{request,request_closed,input_delivered,*.compact}`。

**B10 删的和改名的**（协议还是 29，没有再加版本）：

- 删命令 `session.start`、`session.send`、`session.compact`、`session.interrupt`、`session.stop`、`session.stop_task`、`session.answer` 和它们的 result；删消息 `event`、`ack`；删 `hello.sessions`、`welcome.sessions`；`monitor.state` 的 `dispatcher.pendingEventBytes` 一并删（没有事件文件了）。它们的示例消息和测试跟着删（设备还要用的搬进 `packages/sessions/fixtures/`）。
- `project.validate|status|prepare|changes` 改名 `repo.validate|status|prepare|changes`，payload 和 result 不变；示例消息 `command.repo.*`、`result.repo.*`。
- 被 `session.*` 用的几块（`claudeAuth`、`claudeRuntime`、`mcpServers`、`sessionImage`、`resume` 等）仍在协议包里，`sessions.*` 还在用。
- 设备自己的 runner 调驱动的那七个调用和驱动产生的事件搬进了 `@vibench/sessions`，名字不变，见「设备本地的调用和事件」。

**A1 到 B10 之间的状态**（历史）：A1 时协议和 zod 已经有、行为还没有；A5 起 Dispatcher 把 `forget` 以外的五条交给设备库执行，A6 之后六条都由网关发出、设备库执行；B9 起 Server 的业务全走设备上的会话；B10 把原始事件那条路整条拆掉。

新命令，答复和 `sessions.send` 一样（成功是空的 payload，拒绝是错误码），每条带让重发什么都不做的键：

| 命令 | payload | 键 |
|---|---|---|
| `sessions.answer` | `sessionId`、`requestId`、`inputId`（uuid）、`native`（JSON 对象或 `null`：请求没有原生形式）、`message: { text, origin, interrupt } | null`（进程手里已经没有这个请求时改发的那句话；只能由进程决定的请求，即权限请求，为 `null`）、`submission`（用户交的内容，原样存在条目上）、`wait?` | `inputId` |
| `sessions.compact` | `sessionId`、`commandId` | `commandId` |
| `sessions.release` | `sessionId`、`commandId` | `commandId` |
| `sessions.configure` | `sessionId`、`commandId`、`policy?`（`autoInput?`、`afterHalt?: 'resume' \| 'wait'`、`tasks?: { timeoutMs, message: { text, origin } } \| null`，各自可缺，没说的不动）、`quota?: 'manual' \| 'end'`（当前的额度等待改成不自动继续，或结束）、`requests?: 'withdraw'`（还在等的请求照用户停下的规则撤回；`'end'` 和它是进 To Merge 用的，B8b 决定 26） | `commandId` |
| `sessions.add_request` | `sessionId`、`requestId`、`request`（`@vibench/http` 的 `RequestBody`，会话包检查） | `request:<requestId>` |
| `sessions.forget` | `sessionId`、`commandId` | `commandId` |

改动的命令（都是可选的新字段，缺省等于 v28 的行为）：

- `sessions.open`：`options.launch` 加 `planMode`、`requests`（`'decline'` 缺省 / `'ask'`）、`permissions`（`'full'` 缺省 / `'read'` / `'read_with_cli'`）、`cli`（绝对路径，`read_with_cli` 必带）、`cliEnv`、`retryStart`；`options.policy`（`afterHalt`、`tasks`、`statusItems`；`autoInput` 仍在 `options.autoInput`。`statusItems` 为真时会话包自己写打断标记、暂停连接、没人报的结束、压缩这几种时间线条目，缺省不写，Coordinator 的会话就是缺省）；顶层加 `cliCredential`（和 `credential` 并排）。校验：`permissions` 不是 `'full'` 或 `planMode` 为真时，不许带 v23 的启动选项（`mcpServers`、`mcpStrict`、`builtinTools`、`loadSettings`、`interactive`、`systemPrompt`、`ensureCwd`）；`requests: 'ask'` 不能和 `interactive: false` 一起给。
- `sessions.send`：加 `images`（同 `session.start`，最多 20 张）和 `fresh`（已经结束的会话丢掉 Agent 那边的会话从头再来）。
- 本地调用 `session.send`：加 `images`（设备上的本地 runner 把会话包的每次调用都过一遍 `localCommandSchema`，不声明的字段会被去掉）。

事件：`sessions.event` 的 `event` 和 `payload` 协议不管类型（`packages/sessions` 的 `OutboxKind` 定义），v29 多的是三种事件 `request`、`request_closed`、`input_delivered`，以及 `turn_ended` 的 `compact`（布尔）、`started` 和 `recovered` 的可选 `compact`（这次启动是为压缩把结束的会话带回来的）。示例消息给出了它们的内容，字段的定义见 spec「问题 2」；其中 `request` 事件里请求的种类叫 `requestKind`（spec 的表里写作 `kind`，叫 `kind` 会被事件的种类盖掉）。

**为什么升版本**：命令和字段变了，旧版的 Dispatcher 会把新字段丢掉、不认新命令；子设备只在版本不同时才自动升级。

## 设备本地的调用和事件（原 `session.*`、`event`）

B10 把这些从协议里拿走了，设备上的会话包还在用：会话包的 `SessionRunner` 调设备的 Agent 驱动，驱动把发生的事告诉会话包。名字没有改，所以下面标着版本号的小节（v9 到 v24 的 `session.start` 选项、v15 的 Reporter、v16 的 `session.stop_task`、v17 的 `session.agent_session_changed` 等）、「命令」「会话事件」「会话的一生」「提问与 plan 审阅」「plan mode」讲的行为仍然是设备上驱动的约定，只是不再经过 WebSocket；这些小节里的「Server」读作「会话包」，「命令」读作「本地调用」。

| 是什么 | 在哪里定义 | 谁用 |
|---|---|---|
| 调用 `session.start`、`session.send`、`session.compact`、`session.interrupt`、`session.stop`、`session.stop_task`、`session.answer` | `packages/sessions/src/runner-commands.ts`（`localCommandSchema`、各 payload；信封是 `{ kind: 'command', id, name, payload }`，和线上的命令同形） | 会话包的 runner 发出；Dispatcher 的 `apps/dispatcher/src/local-runner.ts` 用 `localCommandSchema` 检查再交给 `SessionManager` |
| 驱动的事件 `session.started` 等 | `packages/sessions/src/runner-events.ts`（`eventSchema`、`SessionEvent`、`EventEnvelope`） | 驱动产生，经 `device-sessions.ts` 交给会话包 |
| 示例消息 | `packages/sessions/fixtures/{valid,invalid}/`（`command.session.*`、`event.session.*`、`result.session.*`），包里导出为 `@vibench/sessions/fixtures/*` | 会话包和 Dispatcher 的测试；Server 的假 Dispatcher（`apps/server/test/support/fixtures.ts`）先找协议包，没有再找这里 |

- **调用的答复**：成功都是空，失败是错误码；不再有 result 的 zod 定义，`result.session.*` 示例只是脚本数据。
- **改名**：`session.start` 的 `role` 改成 `permissions`（`coding` → `full`，`side` → `read`，`reporter` → `read_with_cli`，取值和 `sessions.open` 的 `launch.permissions` 相同），`reporterCli` 改成 `cli`。校验同前：`read_with_cli` 必带 `cli`（绝对路径），v23 的启动选项只给 `permissions: 'full'` 且不带 `planMode`、`cli`。Dispatcher 里 Reporter 的 git 规则叫 `READ_WITH_CLI_GIT_RULES`、`READ_WITH_CLI_GIT_DENY_RULES`，内容没变。
- **改协议还是改本地调用**：本地调用不用升 `PROTOCOL_VERSION`，但设备上的行为变了、Server 看得到时仍按「兼容规则」第一条升版本。
- **Server 的测试**：假 Dispatcher 把设备上会话的 runner 调用记在 `commands` 里（`commandsNamed('session.start')`），用同一套脚本回答；一帧线上的 `event` 现在是不合协议的消息，网关以 4400 关闭连接（`apps/server/test/gateway.test.ts`）。

## 协议 v28：设备上的 MCP 中继

消息和 v27 一样，没有一条改；变的是设备的行为（D26），加版本是为了让子设备随这次发布自动升级（`tmp/2026-12-07-runtime-layering/rl-ki-decide/decision.md` 决定 4）。

- **带 MCP 服务的会话**（`session.start` 的 `mcpServers`、设备会话的 `launch.mcpServers`）：Dispatcher 交给 Agent 的是它自己的 MCP 中继在 `127.0.0.1` 上的地址，中继只转到 Server 给的地址。主机的检查照旧对 Server 给的地址做。
- **Server 连不上时**：调用扣着，回来后转过去；一次停机满 10 分钟之后立刻回错误，直到 Server 回来。Server 这边看到的是这次调用晚到，不是失败；Server 在处理当中死掉的调用不重发。被打断的、还扣着没转出去的调用不会到 Server。
- **Agent 的时限**：Claude 的服务配置带 `timeout: 690000`，Codex 带 `tool_timeout_sec=690`（这两项不在协议里，是 Dispatcher 加的）。
- 实现见 `kb/docs/dispatcher-internals.md`「MCP 中继（v28）」。v27 的设备没有中继，Server 单独停超过约 20 秒时它上面的会话可能永久失去工具（KI-147）。

## 协议 v27：Dispatcher 运行设备上的会话

消息和 v26 一样，没有一条改；变的是设备的行为（spec D26：设备侧的会话包对 Server 可见的行为变了，就加版本；子设备只在版本不一致时自动升级）。

- **hello**：`sessionsStore` 是设备库 `<state_dir>/sessions.sqlite` 的状态。能用时 `{ id, state: 'ready' }`，`sync` 列出库里 Server 可能要追的会话。用不了时 `{ state: 'unavailable', reason }`，`sync: []`。`reason` 以一个词开头：`cannot open the store`、`store_ahead`（库被更新的版本迁移过，回滚之后）、`migration_failed`、`backup_failed`、`triggers_missing`、`start_failed`、`write_failed`（运行中写库失败，见下）、`not_started`、`closed`。坏库被挪开、新建一个，不算用不了。
- **welcome 之后**：设备推完积压、都确认了，发一条 `sessions.synced`。每次连上都发。
- **四条 `sessions.*` 命令**由设备库执行，不过 Claude 的门禁：它们只写意图，门在会话包里。设备库用不了时回 `store_unavailable`。
- **运行中写库失败**：只停设备自己的会话（进程结束，库保持原样），断开连接，下一个 hello 报 `write_failed`。Issue 的会话照常。
- **畸形的 `sessions.claude_api`**：只记 kind 和遮过 Key 的 `requestId`，不回答。
- **Server 一侧**：Server 用 v27 的同一次发布切换（第 5 期步骤 11）：`createSessionsProxy` 经网关发四条 `sessions.*`，收下面的三种上行消息。切换之前的 Server 照 v26 的兜底回答、不发 `sessions.*`（见下一节）；两个版本只会在回滚或分步发布时碰到（`kb/docs/deployment.md`「设备库」）。

### Server 对设备上的会话的做法（v27）

方案和逐条规则在[第 5 期 spec](../plans/2026-12-07-runtime-layering/sessions-on-device.md)问题 1 到 3、7，实现在 `packages/sessions/src/remote/proxy.ts`。这里只写两边要共同守的几条：

- **谁写什么**：设备是会话的正本，副本表（`as_replica_*`）由设备推来的行整行覆盖。Server 自己决定的只有三样，另存在 `as_replica_sync`、设备盖不到：会话开在哪台设备、用不用 Claude API 凭证和用谁的、Server 有没有见过它死了。设备推来别的设备的会话，Server 当作协议错误断开连接（`ReplicaRejected`）。
- **连上之后的次序**：`hello`（带 `sessionsStore.id`、`sync`）→ Server 对账、回 `welcome`（带 `sync`）→ 设备按 `welcome.sync` 推副本和事件的积压 → 设备发 `sessions.synced` → Server 才开始往这台设备送排着的命令。所以断线期间攒在设备上的事件总比之后的命令先到。`sessionsStore.id` 变了（设备库被换过）Server 把这台设备上还没死的会话记成「设备上的记录丢了」（错误码 `device_store_lost`）。
- **四条命令**每条会话一次一条、按键幂等（见上面表的最后一列）。答复为 `dispatcher_offline`、`command_timeout`、`dispatcher_disconnected`、`shutting_down`、`store_unavailable` 的，Server 当作没送到，退避重送（1、2、4 … 最多 30 秒，重新连上时立即）；`session_not_found` 当作设备上的记录丢了；其余的码（`session_dead`、`session_ended`、`stop_requested`、`invalid_command`、`internal_error`、`capability_unavailable`，以及以后新加的）都是明确拒绝，不再重送。设备收到重复的键就回第一次的结果，不再执行。所以「命令不重发」（见「命令」一节）只对 `session.*` 成立。
- **副本**：`sessions.replica` 按会话 ID 加编号覆盖写。每一批带 `base`，对不上 Server 的 `replicaSeq` 就回 `stale`（带 Server 现在的 `replicaSeq`、`seenSeq`、`eventId`），这一批不落库，设备照给的游标整条重推。Server 只对一批里的最后一帧（`last: true`）回 `sessions.replica.ack`。
- **事件**：`sessions.event` 逐条推，Server 存进自己的事件表就回 `sessions.event.ack`（按设备给的 `uid` 去重）；使用者（Coordinator）之后在自己的事务里认领。副本的游标在事件之前：事件带的 `replicaSeq` 比副本的新，是协议错误。
- **Claude API 凭证**：`sessions.claude_api.request` 带会话 ID。Server 核对这条会话是它开在这台设备上、用的是 API 凭证、没被记成丢了或死了，才按它记的用户取 Key；不过就回 `not_allowed`、不带 Key、记一行日志（设备和会话 ID）。Key 只经受保护的连接发出（和 `agent.inspect` 的 `claudeAuth` 同一个条件），不受保护时回 `claude_api_transport_unprotected`，这一帧不进日志。设备拿到只放内存，用掉就丢，30 秒没用掉也丢（`kb/docs/claude-safety.md`）。
- **没有原始事件**：切换之后会话不再走 `event`；B10 起协议里没有这种消息，网关收到当作不合协议（4400）。旧版 Dispatcher 留在磁盘上的事件文件，Dispatcher 不读、不发、不删，以后手工清理（`kb/next-up.md`）。

## 协议 v26：设备上的会话

会话包和 driver 要在设备上一起运行（[第 5 期 spec](../plans/2026-12-07-runtime-layering/sessions-on-device.md)）。v26 把 Server 和设备之间的这套消息定了下来；示例见 `fixtures/valid/` 的 `*sessions.*`、`hello.sessions-store.json`、`welcome.sessions*.json`。当时 Issue 的会话还走 `session.*` 和 `event`，B10 起这两条路都没有了。

**v26 时两边做到哪一步**（历史：v27 起 Dispatcher 执行这些命令，Server 在步骤 11 起发它们，见上）：消息已经定义，会话还没有搬。Dispatcher 在 hello 里报 `sessionsStore: { state: 'unavailable', reason: 'not_implemented' }`、`sync: []`，对四条 `sessions.*` 命令回 `capability_unavailable`，收到另外三种下行消息只记一行日志。Server 的 welcome 给 `sync: []` 和真实的 `sessionsConfig`，不发 `sessions.*`；对四种上行消息固定回答（`domain/device-sessions.ts`，步骤 11 删掉）：`sessions.synced` 收下不处理；`sessions.replica`（每一帧）、`sessions.event` 回带 `unknown: true` 的确认，不落库；`sessions.claude_api.request` 回 `not_allowed`。

命令（各有 result）。每条带一个让重发什么都不做的键：

| 命令 | payload | 成功时返回 | 键 |
|---|---|---|---|
| `sessions.open` | `sessionId`、`options`（会话包 `OpenOptions` 的线上形状）、`credential`（MCP 凭据）、`stop?`（开了就停）、`wait?` | 无 | `sessionId` |
| `sessions.send` | `sessionId`、`inputId`（uuid）、`text`、`origin?`、`wait?` | 无 | `inputId` |
| `sessions.interrupt` | `sessionId`、`commandId`（uuid） | `{ result: 'turn' \| 'background_only' \| 'idle' \| 'not_running' }` | `commandId` |
| `sessions.stop` | `sessionId`、`commandId`（uuid） | 无 | `commandId` |

- `options.launch.mcpServers` 给的是 Server 上的路径（`{ name, path, required? }`），不是地址：每次启动时设备拿 welcome 的 `serverUrl` 拼。
- `wait: { since, waitSeq }` 是设备离线期间 Server 报过的等待，交给设备接手；Server 的编号是负数。
- `options` 里协议没列的字段会被丢掉：会话包给 `OpenOptions` 加字段时，这里要跟着加并升版本。
- 新的错误码：`session_dead`、`session_ended`、`stop_requested`、`store_unavailable`（设备库用不了，什么都没做）；`not_allowed` 只用在 `sessions.claude_api` 的 `error` 里。

消息：

| 消息 | 内容 |
|---|---|
| `sessions.replica` | `sessionId`、`base`（这一批接着第几号）、`seq`（推到第几号）、`full?`（整条重推）、`after?`、`items[]`（`as_items` 的整行）、`last`；`last` 为真时另带 `session`（`as_sessions` 的整行）、`reports[]`（`rev`、`kind`: `quota` / `balance`、`payload`）；整条重推的最后一帧另带 `eventId`、`rolledBack?` |
| `sessions.replica.ack` | `sessionId`、`seq`、`unknown?`、`stale?`（`{ replicaSeq, seenSeq, eventId }`：`base` 对不上，这一帧没有收） |
| `sessions.event` | `sessionId`、`id`（设备上的编号）、`uid`（去重用的随机值）、`owner`、`event`（种类）、`payload`、`at`、`replicaSeq` |
| `sessions.event.ack` | `sessionId`、`id`、`unknown?` |
| `sessions.synced` | `missing[]`（welcome 里有、设备上没有的会话） |
| `sessions.claude_api.request` | `requestId`、`sessionId` |
| `sessions.claude_api` | `requestId`；成功带 `claudeAuth`（`api_key`）和 `version`，失败带 `error`。Key 在帧的顶层，这种帧不进日志 |

- **协议只定信封**。副本的行是 drizzle 读出来的对象原样序列化（键是驼峰的，JSON 列是解析后的值，布尔列是布尔），协议只认 `items[].id`，其余列原样通过、不在协议包里重抄；`session`、事件和观测的 `payload` 同样是任意 JSON 对象。逐列的核对由收的一方做。
- 跨字段的规则（`full` 的每一帧带 `after`、最后一帧带 `eventId`；`sessionsStore` 为 `ready` 时带 `id`）只在 zod 里，不在 JSON Schema 里。

握手多出的字段（都是必填）：

| 在哪 | 字段 | 内容 |
|---|---|---|
| hello | `sessionsStore` | `{ id?, state: 'ready' \| 'unavailable', reason? }`。`id` 区分一个设备库和另一个，库不可用时没有 |
| hello | `sync` | `[{ sessionId, changeSeq }]`：设备库里 Server 可能要追的会话 |
| welcome | `sync` | `[{ sessionId, known, replicaSeq, seenSeq, eventId }]` |
| welcome | `sessionsConfig` | `{ serverUrl?, idleTimeoutMs, autoResume, stepDetailDays, declineWords }`。`serverUrl`、`idleTimeoutMs`、`autoResume`、`stepDetailDays`（v52）设备放内存，每次连上换成最新的，v29 起另存进 `as_meta`（`server_url`、`idle_timeout_ms`、`auto_resume`、`step_detail_days`），这次运行还没连上时用上一次的（不带 `serverUrl` 的 welcome 不改存下的地址）；`declineWords` 另存进设备库的 `as_meta`（键 `decline_words`），因为拒绝请求可能发生在这次运行的第一条 welcome 之前。`serverUrl` 和 `session.start` 的环境用的是同一个值，设备够不到 Server 的地址时不给 |

`declineWords` 是拒绝请求时的几句话（`DeclineWords`）：`claude` 一句，`codex` 按原因五句，其中 `unsupported_request` 里的 `{name}` 换成请求的名字。设备侧不引用 `@vibench/prompts`，由 Server 拼好下发。

**`attachment.stat`、`attachment.write` 的 `issueId` 改名 `scope`**，值和设备上的目录不变，已有的副本不动。

**为什么升版本**：新增了命令和消息，握手多了必填字段，附件命令的字段改了名。

## 协议 v25 的 Claude 认证

`agent.inspect`（线上）和设备本地的 `session.start` 都接受 Claude 专用的可选字段 `claudeAuth`；会话的凭证走 `sessions.claude_api` 帧到设备，只放内存。省略与 `{ mode: 'subscription' }` 等效。API 模式传 `{ mode: 'api_key', apiKey }`。Codex 带这两种值都会被拒绝。`agent.inspect` 的示例在 `packages/protocol/fixtures/valid/`，`session.start` 的示例在 `packages/sessions/fixtures/valid/`。

两种模式都经过设备的 Claude 暂停门禁。Dispatcher 按命令设置认证与代理，Server 决定 Provider 和发送凭证的链路。`agent.inspect.authenticated` 表示 SDK 报告的来源符合该模式。API 模式返回账号标签 `API Key`，Key 是否有效仍需实际请求验证。Claude 的 `system/init` 来源字段随会话消息上报，`apiKeySource: 'none'` 也可出现在未登录的 Claude 中。凭证的生命周期和日志边界见 [Claude 安全调用](claude-safety.md#dispatcher-的认证覆盖与临时凭证)。

设备的临时凭证目录无法使用时，API 模式的 `session.start`（本地调用）和 `agent.inspect` 均返回 `capability_unavailable`。订阅和 Codex 仍使用同一条 Dispatcher 连接。

## 协议 v24：只读加 Bash 再加 Write

`builtinTools` 多一个取值 `read_bash_write`：`read_bash` 的四个工具再加 `Write`，给需要写长答复且有专用目录的只读 Worker（D300）。写到哪里由提示词约定（Coordinator 在设备上的 `plans/` 目录），Dispatcher 不限制路径：它本来就有 Bash。示例见 `fixtures/valid/command.session.start.read-bash-write.json`。旧的 Dispatcher 会拒绝这个取值，所以升了版本。

## 协议 v23：启动会话的选项、输入的 ID、MCP 服务的状态

v23 给 `session.start` 加了七个可选字段，Coordinator 用它们开出 Issue 用不到的几种会话：只连 MCP、没有内置工具的 Router，只读加 Bash 的顾问，关掉提问和 plan mode 的 Worker（[第 1 期 spec](../plans/coordinator/session-start-options.md)）。每个字段只管一件事，和 `role` 无关；都不给时和 v22 完全一样。示例见 `fixtures/valid/command.session.start.{mcp,isolated,read-bash}.json`。

| 字段 | 取值 | 不给时 | Claude | Codex |
|---|---|---|---|---|
| `mcpServers` | 数组，每项 `{ name, url, bearerTokenEnv?, required? }` | 不连 | `mcpServers: { [name]: { type: 'http', url, alwaysLoad: true, headers } }`；有 `bearerTokenEnv` 时 `headers` 是 `{ Authorization: 'Bearer ${<变量名>}' }`，字面这样写，claude 读配置时自己从环境里展开 | 起 app-server 时每个服务多一个 `-c mcp_servers.<name>.url="…"`，有 `bearerTokenEnv` 时再加 `-c mcp_servers.<name>.bearer_token_env_var="…"` |
| `mcpStrict` | 布尔 | 假 | 真：`strictMcpConfig: true`，只连 `mcpServers` 里的 | v39 起只连指定服务 |
| `builtinTools` | `all` / `read_bash` / `read_bash_write`（v24） / `none` | `all` | `none`：`tools: []`；`read_bash`：`tools: ['Read', 'Grep', 'Glob', 'Bash']`；`read_bash_write`：再加 `Write`；`all` 不传 | v39 起支持 `none` 和 `read_bash`，仍拒绝 `read_bash_write` |
| `loadSettings` | 布尔 | 真 | 假：`settingSources: []`，不读用户和项目的设置、CLAUDE.md、hooks、插件、skills | v39 起可关项目说明和技能，个人说明仍保留 |
| `interactive` | 布尔 | 真 | 假：不传 `canUseTool`，`disallowedTools` 加 `AskUserQuestion`、`EnterPlanMode`、`ExitPlanMode`（和运行方式给的合在一起）；实测还少了 `SendToProject`、`SendToProjectContext`（[Claude 行为](claude-code-behavior.md) N11） | 什么都不做：Codex 只在 plan mode 里有提问的工具，这些会话不进 plan mode |
| `systemPrompt` | 非空字符串 | Claude Code 的预设 | 整段系统提示词，取代预设 | v39 起用 `baseInstructions` 替换 |
| `ensureCwd` | 布尔 | 假 | 真：`cwd` 不存在就建，两种 Agent 一样，见下 | 同左 |

- **协议里校验的**，不合时整条命令是 `invalid_command`，不起进程：
  - 七个字段只给 `role: 'coding'`，和 `planMode: true`、`reporterCli` 互斥；`systemPrompt` 和 `systemAppend` 互斥。
  - `name` 只含小写字母、数字、下划线，一条命令里不重复：它是 Agent 配置里的键，也拼进 Codex 的 `-c`。`url` 只能是 http 或 https。
  - `bearerTokenEnv` 是 `env` 里一个变量的名字，`env` 里没有这个变量不合协议。
  - 这几条跨字段的规则（`refine`）不在生成的 JSON Schema 里，以 zod 为准，见「两边如何保持一致」。
- **凭据的值不进参数**：值只在 `env` 里，随它进 Agent 进程的环境；交给 harness 的只有变量的名字。SDK 会把 Claude 的 MCP 配置放进 claude 的 `--mcp-config` 参数，所以 `headers` 里写的是 `${变量名}`；Codex 用它自己的 `bearer_token_env_var`。`ps` 和设备页的进程命令行里都看不到值。Server 用的变量是 `VIBENCH_MCP_TOKEN`。
- **只连 Server 自己的服务，由 Dispatcher 检查**：`SessionManager.start` 一开始就看每个 `url` 的主机，只接受回环（`127.0.0.1`、`::1`、`localhost`）和 Dispatcher 连 Server 用的主机（`server_url` 的主机），两种 Agent 都查。别的报 `invalid_command`，不起进程。这个字段会在 Claude 的代理上开口子（下一条），开给谁不能由 Server 说了算，和 v9 的 `env` 只许 `VIBENCH_` 开头是同一条约定。子设备上 Server 给的地址和 `server_url` 不是同一个主机时会被拒绝，见 spec「风险与待定」。
- **`bearerTokenEnv` 不能是 `VIBENCH_DEVICE_HOME`**：Dispatcher 会把它换成自己的根目录，凭据就错了，报 `invalid_command`，和主机一起在一开始查。
- **代理**：带 `mcpServers` 的 Claude 会话把各个 `url` 的主机名（不带端口）放进 `NO_PROXY` 和 `no_proxy`，进程环境、`settings.env`、`spawn` 时的环境三处都放；代理变量照旧，模型的请求照旧走代理。没有 `mcpServers` 时 `NO_PROXY` 照旧清空。见 [Claude 安全调用](claude-safety.md)「指定代理」。
- **Codex** 在建目录和起 app-server 之前拒绝不支持的 `read_bash_write`。
- **建目录**（`ensureCwd: true`）：在检查目录存在之前做，隐私位置的检查照旧在它前面。
  1. `cwd` 里有 `..` 段就拒绝：解析时 `..` 是按名字折叠的，文件系统却是从链接指向的地方往上一级，`<根目录>/链接/../x` 检查时在根目录里，建出来却在外面。没有 `..` 时检查的、建的和 Agent 启动用的是同一个路径。
  2. 把 `cwd` 和 Dispatcher 的根目录（`VIBENCH_HOME`）都解析掉链接（`@vibench/home` 的 `realPath`：已有的部分跟着链接走，还没有的部分照原样接上）。解析后的 `cwd` 必须在根目录之下，根目录本身不算；还没有的那几段里不能有链接，断掉的链接也算。不满足就报 `invalid_command`，什么都不建。
  3. `mkdir -p`，已经存在的不动；建完再解析一次、再比一次。
  - Server 拼这个路径时用的是那台设备在 hello 里报的 `vibenchHome`，不是 Server 自己的根目录。
- **恢复**：Dispatcher 不存会话的配置，Server 恢复时把这些字段原样再传一遍，和 `env`、`claudeRuntime` 一样。Codex 恢复时起的是新进程，`-c` 跟着再给一遍（实测恢复后工具照常可用）。
- **启动那一刻服务连不上**：claude 不等，照常启动，这个服务是 `failed`，工具列表里没有它，之后不保证自己连回来；`session.start` 照样成功，Dispatcher 不重连，只在 `session.started` 上报每个服务的状态（下面「MCP 服务的状态」，[Claude 行为](claude-code-behavior.md) N4）。Server 发 `session.start` 时它自己的 MCP 服务要已经在听。
- **为什么升版本**：和 v9、v11 一样，只加了可选字段，但旧 Dispatcher 会悄悄丢掉它们：会话带着全部工具和用户的设置起来，连不上 MCP；`inputId` 被丢掉时 claude 的消息上是 Dispatcher 自己生成的 uuid，Server 对不上。

### 输入的 ID（`session.send.inputId`）

Server 送进会话的一条输入后来被哪个回合收下了，原来只能看 `session.send` 的回执，回执在 Server 重启时会丢。v23 让 `session.send` 带一个可选的 `inputId`，示例见 `fixtures/valid/command.session.send.input-id.json`。

- **取值**：Server 生成的 uuid（标准的 8-4-4-4-12 写法），不是 uuid 的整条命令 `invalid_command`。不带时和 v22 一样。
- **Claude**：驱动拿它当这条输入交给 SDK 的 `uuid`，不再自己生成。claude 报回的 user 回显（`uuid`）和 `command_lifecycle`（`command_uuid`）上带着它，这些原生消息照常作为 `session.message` 上报。所以 会话包从事件里就认得出这条输入被收下了，不靠回执：回执丢了，事件还会重发。回执的规则不变（下面「命令」的表），只是按这个 ID 对。同一个 ID 还在等回执时又来一条，以 `invalid_command` 拒绝，不送进 claude。
- **Codex**：v39 起由驱动传入 `clientUserMessageId`，见上文。
- **`session.start` 的 `prompt` 不带 ID**：要对上第一条输入，就不带 `prompt` 启动，再用带 ID 的 `session.send` 送。
- Dispatcher 不解释它，也不存它。哪种消息上带着它、在回合的哪个位置，以及一上来就出错的回合有没有回显，见 [Claude 行为](claude-code-behavior.md) N8、N9。

### MCP 服务的状态（`session.started.mcpServers`）

带 MCP 的会话不带 `prompt` 启动，claude 要到第一条输入才发 `system/init`，在那之前没有任何消息说 MCP 服务连上没有。Server 要在送第一条输入之前知道：没有工具时模型会把调用编成文字（N4）。所以 v23 的 `session.started` 多一个可选字段 `mcpServers`，示例见 `fixtures/valid/event.session.started.mcp.json`。

- **取值**：数组，每项 `{ name, status }`，是 claude 自己的列表（用户自己配的服务也在里面），`status` 原样是 SDK 给的字符串（`connected`、`failed`、`pending`、`needs-auth`、`disabled`，以后多出来的也照转）。
- **什么时候带**：只有带 `mcpServers` 的 Claude 会话，新建和恢复都带。驱动在初始化完成之后、上报启动之前调一次 SDK 的 `mcpServerStatus()`。这条会话自己的服务（`session.start` 的 `mcpServers` 里列的）还有 `pending` 的，就隔一会儿再查，直到都有了结果。5 秒管住整个等待，一次查得慢的也算在里面：到时报最后一次查到的，`pending` 照报；第一次查询 5 秒内都没回，这次启动失败（`spawn_failed`）。用户自己的服务是不是 `pending` 不等。启动在上报之前被取消（期限到了、停机），不报 `session.started`，启动失败。
- **不带的**：没有 `mcpServers` 的会话不查，事件和以前一样；Codex 的会话不带，app-server 没有对应的查询。
- Claude 由设备会话根据服务状态判定必需的服务是否连上。v39 起 `required` 也传到驱动，Codex 启动失败的 `mcp_not_connected` 在会话启动阶段可重试。实测的结果见 [Claude 行为](claude-code-behavior.md) N10。

### 测试

`packages/protocol/test/protocol.test.ts` 的「session.start options (v23)」「session.send inputId (v23)」「session.started mcpServers (v23)」；`apps/dispatcher/test/mcp-status.test.ts`（什么时候查、`pending` 等多久）；`apps/dispatcher/test/session-options.test.ts`（两个驱动的翻译、Codex 的拒绝、不带新字段时选项不变）、`test/session-manager.test.ts`（主机、建目录）、`test/claude-guard.test.ts`（`NO_PROXY` 的三处）、`test/codex-transport.test.ts`（`-c` 到了子进程的参数里）；真实 claude 和 codex 的检查是 `apps/dispatcher/scripts/mcp-real.ts`，经协议对编译出的二进制的是 `scripts/e2e-real.ts` 的 v23 一段（`kb/docs/dispatcher-internals.md`「真实 claude 的检查」）。

## 协议 v22：herdr 终端原生滚动

`herdr.terminal.write` 的 `inputs` 增加 `{ type: 'scroll', direction: 'up' | 'down', lines: 1, column, row }`，行列从 0 开始。Dispatcher 依次写成 `terminal.scroll` NDJSON，由 herdr 按 pane 当前模式分派。逐行发送让启用鼠标的程序每步收到一个滚轮事件。

## 协议 v21：查询回合的 git 改动

`repo.changes { path, since, until, maxCommits, maxFiles }` 在设备上只读查询 HEAD 历史，按提交者时间取闭区间。返回 `commits`（新的在前，每项含 commit、committedAt、subject、files、moreFiles）、`moreCommits`、`uncommitted`、`moreUncommitted`。文件项含 status 和仓库相对路径，未跟踪目录列到文件；省略数量分别按提交、每个提交的文件、未提交文件计算。空仓库也返回当前改动。路径不存在或非仓库分别返回 `path_not_found`、`not_a_git_repo`。示例见 `fixtures/valid/{command,result}.repo.changes.json`。

## 协议 v20：压缩上下文

`session.compact` 的参数是 `{ sessionId }`，成功回执为 `{}`，表示已接受。Claude 将 `/compact` 放入 SDK 输入流。Codex 调用 `thread/compact/start { threadId }`，用 `turn/started` 的 ID 打断压缩，后续输入等 `turn/completed` 后再发。压缩进度和结果沿用原始会话事件。

## 协议 v19：worktree 快进与 mergeBase

从 v19 起，worktree Issue 可以把任务分支跟上目标分支（[Issue #77 的 plan](../plans/2026-11-14-worktree-rebase.md)）：分支还没有自己的提交时由 Dispatcher 直接快进，有提交时由一条 rebase 会话做（那是 Agent 的事，协议不管）。

- **`worktree.fast_forward`**（Server → Dispatcher）：payload 与 `worktree.status` 相同，`{ repoPath, path, branch, target }`。Dispatcher 依次检查，都通过后在 worktree 里执行 `git merge --ff-only <target 的提交>`，回 `{ before, head, commits }`（分支原来和现在的提交，前进了几个提交；已经是最新时两个提交相等、`commits` 为 0）：
  1. `path` 不在：`path_not_found`。
  2. 不是这个仓库的 worktree，或者检出的不是 `refs/heads/<branch>`：`path_occupied`。
  3. 有未提交的改动（同 `dirty`）：`worktree_dirty`，`detail` 是 `git status --porcelain` 的前 20 行。
  4. 分支上有 `target` 没有的提交（head 不是 target 的祖先）：`not_fast_forward`（新错误码）。
  - 能不能快进、要不要快进由 Server 决定，Dispatcher 只做检查和机械操作，不记录。
- **`mergeBase`**：`worktree.status` 的观测结果新增 `mergeBase`，即 `git merge-base <target> <branch>`。任一分支不在、或者两者没有共同祖先时为 null。Server 靠它在任务分支被 rebase 到新的目标分支之后更新 `baseCommit`（`kb/docs/server-api.md`「worktree Issue 的 worktree」）。
- 为什么升版本：新命令旧 Dispatcher 会回 `invalid_command`，`mergeBase` 是必填字段，旧 Dispatcher 的观测解析不了。版本不一致照旧走 4426 和自动升级。

定义与示例：`packages/protocol/src/commands.ts`、`fixtures/valid/command.worktree.fast_forward.json`、`fixtures/valid/result.worktree.fast_forward.*.json`、`fixtures/valid/result.worktree.status.*.json`。Dispatcher 的实现：`src/commands/worktree.ts`；测试 `apps/dispatcher/test/worktree.test.ts`、`packages/protocol/test/protocol.test.ts`。

## 协议 v18：进程监控

v18 新增消息 `monitor.state` 和命令 `process.end`，设备页靠它们显示 Agent 进程、整机资源和变化曲线，并结束不属于任何会话的进程（方案见 `kb/plans/2026-11-15-idle-reclaim-and-process-monitor/process-monitor.md`）。

- **登记**：Dispatcher 每启动一个 Agent 进程（会话的 claude、Codex app-server，以及 `claude --version`、`agent.inspect`、账号检查这类探测进程），就在 `<state_dir>/agent-processes/<pid>.json` 记一份 `{ pid, startedAt, agent, sessionId? }`。Agent 都以 `detached` 启动，pid 就是它的进程组编号；`startedAt` 是 `ps` 报的启动时间，和 pid 一起认一个进程组，防 pid 被复用。驱动报了进程号之后补上 `sessionId`，探测进程没有。整组都没了才删记录。哪些进程是自己的只看这份登记，不按命令行找、不扫全机，所以 dev 和 live（`state_dir` 不同）互不相干。
- **成员**：pgid 等于登记的 pid 的进程，加上它们按 ppid 找到的后代。组长不在时要能证明还是原来那一组：原来的组全部退出后，这个号可以被别的程序拿去建组（系统只保证组里还有进程时不重发）。登记里记着最后一次看到这组活着的时间（`seenAt`，只在本地登记文件里），组里有一个成员的启动早于它，这组就从没空过、还是原来那一组；证明不了的删掉登记、不碰进程。claude 的 Bash 工具给每条命令单开进程组，命令跑着时靠「后代」这一条算进来；用 `&`、`nohup … &` 放到后台的命令在 shell 退出后被 1 号进程收养，两条都不满足，登记、清单和清理都看不到它（`kb/docs/claude-code-behavior.md` G7、`kb/known-issues.md` KI-129）。
- **`monitor.state`**（Dispatcher → Server）：每 30 秒一份完整快照，不带 seq、不落盘、不需要确认；离线时只更新最新一份，连上后在 ready 时补发。每次都发，不去重，Server 靠它画曲线。内容：
  - `dispatcher`：pid、启动时间、内存（B10 前还有 `state_dir/sessions` 下事件文件的总大小 `pendingEventBytes`，事件文件没有了，字段删了）；
  - `machine`：核数、1/5/15 分钟负载；内存总量和已用（活动监视器的「App 内存 + 联动内存 + 已压缩」，由 `sysctl` 和 `vm_stat` 算，不用 `os.freemem()`；不含文件缓存，所以比 `top` 的 used 小，Atlas 上差 3 GB 左右，见 `kb/docs/dispatcher-internals.md`「进程登记与监控（v18）」）、内存压力（`kern.memorystatus_vm_pressure_level`），这两项读不到时是 null；Vibench 根目录所在卷的容量和剩余；
  - `processes`：还有成员活着的每份登记：pid、startedAt、agent、`sessionId`、`held`（这个 Dispatcher 现在是否握着它：会话在它的运行表里，或组长的父进程是它自己）、`leaderAlive`、成员数、合计内存、合计 CPU（两次采样之间累计 CPU 时间之差除以间隔，100 是一个核，第一次是 null）、组长的命令行（组长不在时取最老的成员，截到 200 字）。还被握着的探测进程不报，它们只活几十秒。
- **`process.end`**（Server → Dispatcher）：`{ pid, startedAt }`，结束一个没人握着的登记过的进程组，成功回 `{}`。没有这份登记、整组已经没了，或者组长不在、证明不了还是原来那一组，回 `process_not_found`；这个 Dispatcher 还握着它（应该用 `sessions.stop`），或组长的父进程不是 1 号进程（还有别的 Dispatcher 握着），回 `process_held`。结束的做法和重启时的清理相同：对整组和每个成员发 SIGTERM，3 秒后对剩下的（包括这期间新出现的成员）发 SIGKILL，确认整组没了才删记录。
- **属不属于会话由 Server 判断**：Dispatcher 只报 `sessionId` 和 `held`。Server 把会话对到数据库，会话还活着的是清单里的一行，其余是未归属的进程；结束未归属的进程时，`held` 的发 `sessions.stop`（带 `commandId`），其余发 `process.end`（`kb/docs/server-api.md`「设备的进程与资源」）。
- 加消息必须加版本：网关对解析不了的非事件帧以 4400 断开，协议也没有能力协商。版本不一致照旧走 4426 和自动升级，所以 Server 不会遇到在线却不上报的 Dispatcher，只会遇到刚连上、还没收到第一份的。
- **看不到的进程**：自己另起会话（`setsid`）或自己守护化的进程离开了进程组，登记和清理都找不到它们（`kb/known-issues.md` KI-129）。

定义与示例：`packages/protocol/src/monitor.ts`、`fixtures/valid/monitor.state*.json`、`fixtures/valid/command.process.end.json`、`fixtures/valid/result.process.end*.json`。Dispatcher 的实现：`src/orphans.ts`（登记、对账、按组结束）、`src/monitor.ts`（`ProcessMonitor`）、`src/commands/process.ts`；测试 `apps/dispatcher/test/{orphans,monitor,process-end}.test.ts`、`packages/protocol/test/monitor.test.ts`。

## 协议 v17：claude 换了会话 ID

v17 新增事件 `session.agent_session_changed`，payload `{ agentSessionId, transcriptPath? }`：claude 在同一个进程里换到了另一个会话（用户发了 `/clear`，见 [Claude 行为 M6](claude-code-behavior.md)），之后的消息都带这个 `session_id`，它另写一份记录。

- **什么时候发**：Dispatcher 看到一条消息的 `session_id`（非空字符串）和自己记着的不同，就先发这条事件，再转发那条消息。不看 `conversation_reset`，不管是什么引起的：`conversation_reset` 自己带的还是旧 ID，新 ID 从紧接着的消息才出现（实测第一条是 `hook_started SessionStart:clear`）。
- `transcriptPath` 的规则和 `session.started` 相同，算不出时不带。
- Dispatcher 磁盘上和 `hello` 里的 claude 会话 ID 跟着换，重启后读回的是换后的。
- Server 只把会话的 `agentSessionId`、`transcriptPath` 换成新的，不当作重新启动（不改状态、不加时间线条目、不算启动确认）。之后恢复、Reporter 和各提示词都用清空后的对话（`kb/docs/server-api.md`「Dispatcher 重启之后」）。「上下文已清空」那一行由 Server 从 `conversation_reset` 推出，不靠这条事件。
- 事件先落盘再发、按 seq 入库，丢不了也不会排在新 ID 的消息之后。剩下的窗口是 claude 已经换了、第一条带新 ID 的消息还没到 Dispatcher 时进程就被杀：这时恢复仍回到清空前的对话，毫秒级，接受。
- Codex 没有这条路径：`threadId` 打开时定下，`/clear` 对 app-server 是普通文字，压缩也不换 thread。

定义与示例：`packages/protocol/src/events.ts`、`fixtures/valid/event.session.agent_session_changed.json`、`fixtures/valid/event.session.message.conversation-reset.json`；测试：`apps/dispatcher/test/agent-session-change.test.ts`、`apps/server/test/clear-follows-claude-session.test.ts`。

## 隐私授权的错误码（仍是 v17）

macOS 的隐私授权（TCC）会让 Dispatcher 和它启动的 Agent 在受保护的位置上卡住：iCloud 云盘（`~/Library/Mobile Documents`）、其他云存储（`~/Library/CloudStorage`）、桌面、文稿、下载、`/Volumes` 下的卷。授权框弹出后没人点时，`open()` 一直不返回，不报错；被拒绝时报 `EPERM`。2026-11-14 Atlas 上的 Agent 配置（`~/.claude/settings.json`、`~/.codex/config.toml`）是指向 iCloud 云盘的符号链接，launchd 下第一次读它弹了授权框，锁屏没人点，之后所有项目的模型目录都在 25 秒后失败，Web 只能说「设备离线或目录已过期」（`tmp/2026-11-13-release-install/ri-tcc-explore.md`）。

只有 Dispatcher 看得到 OS 的状态，所以由它把这类失败从超时里分出来，`ERROR_CODES` 加两个取值：

| code | 意思 |
|---|---|
| `privacy_pending` | 有一个受保护的位置在 3 秒内打不开：多半是授权框在等人点（也可能是 iCloud 还在下载这个文件）。 |
| `privacy_denied` | 有一个受保护的位置被 macOS 拒绝（`Operation not permitted`）。 |

- **什么时候发**：`agent.inspect` 超过 25 秒期限、`session.start` 打开 Agent（create / resume 到可以接收输入）超过 25 秒期限；`session.start` 的工作目录、`repo.validate`、`repo.status`、`repo.changes`、`worktree.*` 的仓库和 worktree 路径落在受保护的位置时，在碰它之前先看一眼，打不开就当场失败（约 3 秒），不启动 Agent、不跑 git。两个都有时报 `privacy_pending`。受保护的位置都打得开（或者根本不涉及）时，超时照旧是 `agent_timeout`，打开超时的 Agent 进程已经结束。只读的 git 查询另有 20 秒时限，到时是 `git_failed`（`git <命令> did not answer within 20 s in <路径>`），不再留下挂着的 git 进程。
- **看哪些位置**：Agent 启动就读的配置：Claude 是配置目录（`CLAUDE_CONFIG_DIR`，默认 `~/.claude`）下的 `settings.json`、`CLAUDE.md`、`agents`、`commands`、`hooks`、`skills` 和 `~/.claude.json`；Codex 是 `CODEX_HOME`（默认 `~/.codex`）下的 `config.toml`、`AGENTS.md`；会话再加工作目录。逐级跟符号链接，只在受保护的位置之外 `lstat`/`readlink`，落进受保护的位置就停下，由子进程去打开它（文件读 1 个字节，目录列一次），3 秒没返回就结束它。主线程从不碰受保护的位置。
- **detail**：一行一个位置，`<位置>, <waiting for permission | denied>: <入口> -> <目标>`；入口本身就在受保护的位置时只写一个路径。`message` 是英文的概括（`macOS is waiting for permission to access iCloud Drive`）。
- **为什么不升版本**：只是给 `ERROR_CODES` 补已知取值，接收方本来就要容忍不认识的错误码（「兼容规则」第 3 条）。旧 Server 收到它们照常当作失败，原文照常转给 Web。

同一次改动的两条兜底（不改协议）：Claude 驱动的 inspect 被取消（期限到、断线、shutdown）报 `agent_timeout`，和 Codex 一致，以前是 SDK 的原始错误，落成 `internal_error`；`internal_error`（没归类的异常）不再带 `detail`，以前带着 Dispatcher 的 JS 堆栈，Web 当作「原始错误文本」显示出来，现在堆栈只进 Dispatcher 的日志。Server 对旧 Dispatcher 发来的 `internal_error` 也去掉 `detail`（`kb/docs/server-api.md`）。

定义与示例：`packages/protocol/src/common.ts`、`fixtures/valid/result.agent.inspect.privacy-pending.json`、`result.session.start.privacy-denied.json`；判断在 `apps/dispatcher/src/privacy.ts`。

## 协议 v16：停后台任务

v16 新增命令 `session.stop_task`，payload `{ sessionId, taskId }`，成功回执 `{}`。Server 用它停掉 Claude 会话在回合结束后还挂着的后台任务（孤儿命令、等太久的任务，见 `kb/plans/2026-11-12-background-task-timeout.md`）。停哪条、什么时候停由 Server 决定，Dispatcher 只调用 SDK 的 `Query.stopTask(taskId)`，进程保留。

- `taskId` 是 claude 在 `task_started`、`background_tasks_changed` 里报告的 `task_id`。Dispatcher 不检查它在不在：claude 对不存在的 id 也静默成功，所以成功不代表停掉了东西，以之后的消息为准。
- 停掉之后 claude 发的消息照常作为 `session.message` 上报：被停任务的 `task_updated`（`killed`）、`task_notification`（`status` 为 `stopped`）、不含它的 `background_tasks_changed`，与 result 几乎同时到达，可能更早。之后 claude 可能自己开回合：停后台子 agent 后主线程开一个；停子 agent 留下的命令，先唤醒它的主人，再由主线程开一个；停主线程自己的命令则不开。实测见 [Claude 行为 D5、D6](claude-code-behavior.md#d-后台任务)。
- 和 `session.stop` 一样不受 Claude 保护拦截：停止只会减少工作。会话不在这个 Dispatcher 上或已经结束时返回 `session_not_found`；Codex 会话返回 `capability_unavailable`，Codex 没有跨回合的后台任务。
- Dispatcher 不设 SDK 的 `perTaskStopAffordance`，打断仍连后台任务一起停掉，与 v15 相同。
- 旧 Dispatcher 收到这条命令只会回 `invalid_command`；仍按「兼容规则」升版本，版本不一致时 4426 拒绝。

定义与示例：`packages/protocol/src/commands.ts`、`fixtures/valid/command.session.stop_task.json`；测试：`apps/dispatcher/test/stop-task.test.ts`、`test/session-manager.test.ts`、`test/dispatcher.test.ts`；真实 claude：`test/sdk-driver.real.test.ts` 的 D5、D6。

## 协议 v15：Reporter

v15 起，`session.start` 新增 `reporter` 角色，必填 `reporterCli`（设备上命令行的绝对路径）；仍保留 `coding` 和 `side`。Server 与 Dispatcher 必须一起升级，版本不一致按 4426 拒绝，避免旧 Dispatcher 丢失 Reporter 的命令权限。

Reporter 只支持 Claude。Server 发送它自己的会话凭据 `env` 和固定的 `claudeRuntime`：Artifact、claude.ai skill/插件同步、git 指令均关闭，`manualOnlySkills: []`。CLI 路径由 Server 给，Dispatcher 不另行推导。

Dispatcher 不加载用户、项目或 local 设置，只暴露 Read/Grep/Glob/Bash，使用 `dontAsk` 和严格 MCP 配置。Bash 允许给定 CLI；status、log、diff、show、rev-parse、ls-files 各允许无参数和任意参数形式，以支持 SHA、提交范围和路径查询。branch 保留精确白名单：无参数、`--show-current`、`--list`、`-a`、`-r`、`-v`、`-vv`、`-avv`，不能追加参数。另用 `Bash(git *--output*)`、`Bash(git *--ext-diff*)`、`Bash(git *--textconv*)` deny 规则优先拦截显式危险参数；实测等号、空格、中间位置和引号写法均拒绝，不弹请求。完整规则以 `REPORTER_GIT_RULES` 和 `REPORTER_GIT_DENY_RULES` 为准。它限制命令形式，不能隔离仓库既有 Git 配置或 Git 自身的副作用。v15 发布前已修正；发布后改规则须升协议版本。Claude 自身内置 skill/插件仍可能列出，它们不等同于用户插件；实测边界见 [Claude 行为 J 节](claude-code-behavior.md#j-只读会话side-agent-与-reporter)。

Reporter 仍发送普通的 `session.started`、`session.message`、`session.ended`，不增加业务事件。正常回合的原始 `result` 不等于进程退出，Server 收尾后发 `session.stop`。未带 CLI 或给相对路径是 `invalid_command`；Codex 返回 `capability_unavailable`，不启动进程。Claude 启动失败、暂停和运行中退出沿用现有错误与结束原因；5 分钟超时、回报是否生效由 Server 决定。

定义与示例：`packages/protocol/src/commands.ts`、`fixtures/valid/command.session.start.reporter.json`；权限选项与拒绝行为测试：`apps/dispatcher/test/reporter.test.ts`；真实探针：`apps/dispatcher/scripts/reporter-probe.ts`。

## 协议 v14：herdr 终端

v14 加入 herdr 终端。Server 决定接管归属、尺寸、回放和释放；Dispatcher 只管理 herdr control 子进程并转发输入和画面。Server 与 Dispatcher 必须一起升级，版本不一致按 4426 拒绝。

| 命令 | payload | 成功回执 |
|---|---|---|
| `herdr.terminal.open` | `{ streamId, paneId, cols?, rows?, takeover }` | 第一行 stdout 是帧后返回 `{}`；先收到 closed 则失败。 |
| `herdr.terminal.write` | `{ streamId, inputs }` | 按顺序写入每行 stdin 后返回 `{}`，不代表 Agent 已处理。 |
| `herdr.terminal.close` | `{ streamId }` | 释放并结束 control 后返回 `{}`。 |

- **打开时总带尺寸**：协议保留可选 `cols/rows`，Server 发 open 时总带两者。原尺寸取快照 Agent 的 `size`，由 Dispatcher 根据 layout rect 的宽减 1、高不变填入。无尺寸 control 会把 PTY 改为 120×40，不能用其首帧推断原尺寸。
- **输入不解释、不改写**：v14 的 `HerdrTerminalInput` 有 `input {text}`、`resize {cols, rows}`、`mouse {action, button, column, row, modifiers?}`，v22 加入 `scroll`。每项写成一行 `terminal.<type>` NDJSON；mouse 的行列从 0 开始。多行由 Web 包 bracketed paste，提交的 `\r` 是下一项、下一行，不加固定等待。Web 的 SGR 滚轮字节（上 `\x1b[<64;列;行M`，下 65，行列从 1 开始）放进 input.text。
- **帧与关闭不进 outbox**：`herdr.terminal.frame` 带 `streamId, seq, full, width, height, encoding: 'ansi', bytes`；bytes 为 base64，尺寸为正整数，seq 是 control 自己的非负整数，与会话 seq 无关。`herdr.terminal.closed` 只带 `streamId, reason`，reason 原样保留，未知原因也接受。两条消息不确认、不落盘，发不出去就丢掉。断线时 Dispatcher 结束 control，重连由 Server 重新 open，旧 streamId 的迟到消息由 Server 忽略。
- **错误与关闭原因**：未启用 herdr 返回 `herdr_disabled`。open 先收到 closed，reason 含 `already has an attached client` 时返回 `herdr_terminal_busy`，其余为 `herdr_terminal_failed`，detail 保留原文。`detached` 是释放，`terminal attach taken over` 是被抢走；进程意外退出而未报 closed 时补 `exited`。命令沿用不重发规则，输入超时不能推断未送达。
- **整屏与恢复**：同尺寸 resize 也触发 full 帧，Server 缓存超限时用它重新取整屏。close 先 release、关 stdin，2 秒后仍在就依次 TERM/KILL 进程组。herdr 0.9.5 释放 Agent pane 时可能将 123 列恢复成 layout 的 124 列；Dispatcher 打开前记录原生 PTY，正常 detached 且 control 已退出后核对同一 shell 和 TTY，只在行数不变、恰好多出一列时补偿到记录值。已正确恢复、尺寸另有变化、被抢走或意外退出时不补偿，不发送额外 control resize。Dispatcher 启动仍须结束父进程已不存在的孤儿 control。

定义：`packages/protocol/src/herdr.ts`；示例：`fixtures/{valid,invalid}/*herdr.terminal*.json`；测试：`test/herdr-terminal.test.ts`。两份帧样例来自真实 45×30 Claude control：整屏仅将工作目录标签换成等宽空格，增量原样保留。探针证据与归属规则见 [herdr 第二期 spec](../plans/2026-11-06-herdr-remote/herdr-terminal.md)。

## 协议 v13：herdr 状态

v13 加入 herdr 状态。herdr Agent 是设备上 herdr 识别出的 Agent，与 Vibench 的 Issue、会话和事件日志独立。新增的 `herdr.state` 消息要求 Server 与 Dispatcher 一起升级；版本不一致仍按 4426 拒绝。

- **hello 的 `herdr` 可选**：设备打开接 herdr 时上报 `{ state, reason?, detail?, serverVersion?, binaryVersion?, protocol? }`；没有打开就不带这个字段。`state` 为 `connected` 或 `unavailable`。不可用的已知原因是 `not_installed`、`not_running`、`unsupported`、`error`；原因码容忍未知值，`detail` 保留错误原文。
- **`herdr.state` 是整份快照**：包含连接情况 `status`、全部 `workspaces`、`tabs`、`agents`。Agent 用设备身份和 `paneId` 一起定位，带上所属 workspace、tab、种类、状态，以及已知的名字、标题、工作目录和状态序号。herdr 不可用时 Agent 列表为空。
- **恢复靠快照**：这条设备级消息没有 `sessionId` 或事件 `seq`，不进 outbox，不落盘、不确认。重复发送是安全的；Dispatcher 在连接 ready 后补发最新快照，断线期间丢失的中间状态不重放。
- **只报告事实**：Agent 种类和状态是任意字符串，未知值不能令 Dispatcher 断线；状态归一化和是否推送由 Server 判断。`stateChangeSeq`、`completionSeq` 可选，保留 herdr 原值。Dispatcher 报告 server 和二进制的原始版本，是否待重启由 Server 比较，不维护版本白名单。
- **pane 尺寸可选**：`size: { cols, rows }` 预留原尺寸，均为正整数；列表阶段不要求上报。后续终端接管复用此字段。

定义与示例：`packages/protocol/src/herdr.ts`、`fixtures/valid/hello.herdr.json`、`fixtures/valid/herdr.state*.json`。行为测试见 `packages/protocol/test/herdr.test.ts`；方案见 [herdr 第一期 spec](../plans/2026-11-06-herdr-remote/herdr-agent-list.md)。

## 协议 v12：附件

v12 支持 Issue 附件（[附件的计划](../plans/2026-11-04-issue-attachments.md)）：字节在 Server，启动会话前 Server 把副本写到运行会话的设备上，再让 Agent 原生看到其中的图片。示例见 `fixtures/valid/*attachment.*.json` 和 `command.session.start.images.json`。

- **`attachment.stat { scope, itemId, name, sha256, size }`** → `{ path, present }`（`scope` 在 v26 之前叫 `issueId`，下同）：
  - `path` 是 `<attachment_root>/<scope>/<itemId>/<name>` 的绝对路径。`attachment_root` 是 Dispatcher 的配置，默认 `<根目录>/attachments`（根目录即 `VIBENCH_HOME`，默认 `~/.vibench`，见下面 hello 的 `vibenchHome`）。
  - `present` 表示那里已经有一个普通文件，大小和 SHA-256 都与请求相同。只读不写，不建目录。
- **`attachment.write { scope, itemId, name, sha256, size, offset, base64 }`** → `{ path, complete }`：
  - 每块最多 `ATTACHMENT_CHUNK_MAX`（等于 `FS_READ_BYTES_MAX`，4 MiB）原始字节，`offset + 块长` 不能超过 `size`，协议入口就拒绝。
  - 写到 `<path>.part` 的 `offset` 处。`offset` 为 0 时先删掉旧的 `.part`、建好目录；其余块的 `offset` 必须正好接在 `.part` 的末尾，否则 `invalid_command`。
  - 写到 `size` 的那一块是最后一块：校验大小和 SHA-256，对就改名成 `path`（盖掉已有的），`complete: true`；不对就删掉 `.part`，返回 `checksum_mismatch`。空文件是一块空的 `base64`。
- **路径不出 root**：`scope`、`itemId`、`name` 都必须是一段路径（不空、不是 `.` 或 `..`、没有 `/` 和 NUL、不超过 255 字符），协议入口就校验；Dispatcher 拼好路径后再确认它在 root 里面。
- **副本不是业务数据**：数据以 Server 为准，Dispatcher 只按命令写、不记录、不清理。同一个附件重写一次，路径不变。
- **`session.start.images: { path, mime }[]`**（最多 20 个，`mime` 只能是 PNG、JPEG、GIF、WebP）：随 `prompt` 一起原生交给 Agent 的图片，按数组的顺序。只能和 `prompt` 一起出现。
  - 哪些图片原生附上、顺序如何、文字里怎么指向它们，都由 Server 决定，Dispatcher 只做格式翻译：Claude 是排在文字前面的 `image` 块（读文件转 base64），Codex 是排在文字后面的 `localImage`。
  - 读不到文件时 `session.start` 失败，`path_not_found`。
  - 没有 `images` 时首条输入和 v11 逐字相同：Claude 的 `content` 仍是字符串，Codex 仍只有一个 `text`。
- **为什么升版本**：新增了两条命令；而且旧 Dispatcher 会悄悄丢掉 `images`，Agent 看不到图片却不报错。
- **测试**：`packages/protocol/test/attachments.test.ts`；`apps/dispatcher/test/attachments.test.ts`（分块、续写、校验不符、越界的名字、已存在）；Claude 和 Codex 构造的输入见各自驱动的测试。

## 协议 v11：Claude 运行方式

v11 给 `session.start` 加了可选的 `claudeRuntime`：这条 Claude 会话的运行方式快照（[Claude 运行方式的计划](../plans/2026-11-03-claude-runtime-settings.md)）。示例见 `fixtures/valid/command.session.start.claude-runtime.json`。

- **字段**：5 个都必填，Server 每次发完整的一份。

  | 字段 | 取值 | 含义 |
  |---|---|---|
  | `artifact` | `off` / `design_skills` / `on` | Artifact：关 / 只要设计 skill / 全开 |
  | `claudeAiSkills` | 布尔 | claude.ai 同步的 skill（`anthropic-skills:*`） |
  | `claudeAiPlugins` | 布尔 | claude.ai 同步的插件 |
  | `gitInstructions` | 布尔 | Claude Code 自带的 git 规则、git 署名提醒和首条消息里的 git 快照 |
  | `manualOnlySkills` | skill 名字的数组，最多 100 个 | 只能手动调用：模型看不到，`/名字` 仍能执行。名字符合 `CLAUDE_SKILL_NAME_PATTERN`（可带 `plugin:` 前缀），不超过 128 字符。协议里就校验，因为 Dispatcher 把名字写成 settings 的键 |

- **只给 Claude**：`agent` 不是 `claude` 时带了这个字段，整条命令不合协议，返回 `invalid_command`。Codex 驱动不读它。Server 不给 Side 会话发。
- **没有这个字段时**：Dispatcher 省略由 `claudeRuntime` 派生的选项。v25 的认证覆盖独立生效。
- **分工**：
  - Server 按「内置默认 ← 账号设置 ← Issue 覆盖」合成，在会话创建时存成快照；重试、恢复（包括 Dispatcher 重启后的自动恢复）原样再发。规则见 `kb/docs/server-api.md`。
  - Dispatcher 不保存、不合成、不判断，只把每次 `session.start` 带来的这一份翻译成 Claude Code 的启动选项。
  - 协议只有这 5 个固定字段，不透传任意 settings。和 v9 的 env 只能是 `VIBENCH_` 一样：Server 不能借它给设备上的 claude 加 hook、改代理。
- **翻译规则**（`apps/dispatcher/src/agents/claude/runtime.ts` 的 `claudeRuntimeOptions`）：

  | 字段 | flag settings（SDK 的 `settings`，即 `--settings`） | 进程环境 | `disallowedTools` |
  |---|---|---|---|
  | `claudeAiSkills`、`claudeAiPlugins` | 为 false 时写 `syncClaudeAiSkills: false`、`syncClaudeAiPlugins: false`；为 true 时不写，claude 只认 false | — | — |
  | `gitInstructions` | 总是写 `includeGitInstructions`，flag 层盖过 user 层 | — | — |
  | `manualOnlySkills` | 不空时写 `skillOverrides: { <名字>: 'user-invocable-only' }` | — | — |
  | `artifact: off` | — | 设 `CLAUDE_CODE_DISABLE_ARTIFACT=1`，删掉 `CLAUDE_CODE_ARTIFACT` | — |
  | `artifact: on` | — | 设 `CLAUDE_CODE_ARTIFACT=1`，删掉 `CLAUDE_CODE_DISABLE_ARTIFACT` | — |
  | `artifact: design_skills` | `skillOverrides` 另加 `artifact-capabilities: 'user-invocable-only'`，清单为空时也加 | 同 `on` | `Artifact`、`ArtifactCheck`、`ArtifactComments`、`ArtifactData` |

  `design_skills` 的结果：会话里有 `artifact-design`、`artifact-diagramming` 两个 skill，没有 Artifact 工具。`artifact-capabilities` 讲的全是已发布页面的能力，没有工具时没用，所以设为只能手动调用。
- **几条硬规则**：
  - **Artifact 的开和关都显式写进程环境**。SDK 会话默认关，但 Dispatcher 可能继承 `CLAUDE_CODE_DISABLE_ARTIFACT=1`（例如从 `cl` 起的 shell），它会让「开」失效。
    - 只写进程环境，不写 settings 的 env：那里出现 `CLAUDE_CODE_DISABLE_ARTIFACT` 本身就算关。
    - 删除用 `delete`，不设成 `undefined`。SDK 收到 `env` 时不合并 `process.env`，删掉的不会被补回来。
  - **代理不能被盖掉**（[Claude 安全调用](claude-safety.md)的硬要求）。
    - 只有最后一个 `--settings` 生效，所以运行方式的键和代理 env 放进同一个对象，代理 env 写在最后。
    - 进程环境的增删在 `claudeEnvironment` 设代理变量之前做，而且只涉及上面两个 Artifact 变量。
  - **继承的 `CLAUDE_CODE_ENTRYPOINT=cli` 不处理**：claude 在 SDK 会话里会把它改写成 `sdk-cli`，仍按 SDK 入口对待，结果不变。
  - **设备上 Claude 自己的配置关掉的，这里打不开**：user settings 里的 `syncClaudeAi*: false`、`skillOverrides`、`enableArtifact: false` 仍然生效。例外是 `includeGitInstructions`，flag 层的 true 盖过 user 层的 false。
- **为什么升版本**：和 v9 一样。只加可选字段本不必升，但旧 Dispatcher 会悄悄丢掉 `claudeRuntime`，会话照旧带着同步的 skill，Artifact 的开关也不由设置决定，失效又难以察觉。升到 v11 后旧 Dispatcher 握手时被 4426 拒绝，开了 auto_update 的自动升级。以后给 `artifact` 加取值同样要升版本（「兼容规则」）。
- **测试**：
  - `packages/protocol/test/protocol.test.ts` 的「session.start claudeRuntime (v11)」；
  - `apps/dispatcher/test/claude-runtime.test.ts`：翻译规则和三档；继承来的 `CLAUDE_CODE_ENTRYPOINT=cli`、`CLAUDE_CODE_DISABLE_ARTIFACT=1` 不改变结果；代理 env 和运行方式在同一个 `settings` 里、代理在最后；经真实 SDK 起的进程里删掉的变量不回来、不是字符串 `"undefined"`；没有快照时选项不变；
  - `dispatcher.test.ts`：快照交给驱动，Codex 带它或 `artifact` 取值未知返回 `invalid_command`；
  - 对真实 claude 的效果用 `apps/dispatcher/scripts/claude-runtime-probe.ts` 核对，不调用模型，升级 Claude Code 或 Agent SDK 后重跑（`kb/docs/claude-code-behavior.md` A11–A17）。

## 协议 v10：文件元数据与分块读取

v10 新增 `fs.stat` 和 `fs.readBytes`，供 Server 读取设备上的文件。Dispatcher 只报告文件事实、读取字节和计算哈希；文件能否展示、是否改过、从哪台设备读取由 Server 决定。

- `fs.stat` 接受绝对路径和可选的 `hash`。返回整个文件的字节数和 UTC 修改时间；只有 `hash: true` 时才流式读取整个文件，附上小写十六进制 SHA-256。省略或设为 false 时不读取内容、不返回哈希。
- `fs.readBytes` 接受绝对路径、非负整数 `offset` 和正整数 `length`。每次最多读 `FS_READ_BYTES_MAX`（4 MiB），返回 base64 字节、请求的 offset、整个文件的大小和修改时间。末块可以短于 length；`offset + 实际读取字节数 >= size` 时 `eof` 为 true。在文件末尾或之后读取，返回空 base64 和 `eof: true`，空文件同样如此。
- 两个命令都只读普通文件，路径不存在返回 `path_not_found`，目录或其他非普通文件返回 `not_a_file`。路径不限制在项目目录内；Web 访问范围必须由 Server 根据已提交的文件记录控制。
- 元数据是每次命令开始时的观测，多次命令不组成文件快照。读取期间文件仍可能被修改；Server 负责检查各块的大小、修改时间等信息并处理变化。
- 4 MiB 原始字节编码后约 5.4 MiB，低于 16 MiB 帧上限。超长 length 在协议入口拒绝，不会先读整个文件再裁剪。
- 原来的 UTF-8 `fs.read` 保持不变。新增命令需要升级协议，避免旧 Dispatcher 忽略新参数后悄悄返回文本。

字段与示例见 `packages/protocol/src/commands.ts` 和 `fixtures/{valid,invalid}/*fs.*.json`；测试见 `packages/protocol/test/fs.test.ts`、`apps/dispatcher/test/fs-bytes.test.ts` 和 `apps/dispatcher/test/dispatcher.test.ts`。设计见[自我验证计划](../plans/2026-10-26-self-acceptance.md)。

## 协议 v9：会话的环境变量

v9 为 `session.start` 加了可选的 `env`：Server 交给 Agent 进程的环境变量，供命令行工具 `vibench` 使用（[M2 spec](../plans/2026-10-23-session-naming-and-acceptance/agent-cli-and-summary.md)）。示例见 `fixtures/valid/command.session.start.env.json`。

- **用途**：Server 在启动、恢复、重试会话时放进 `VIBENCH_URL`（Server 的地址）、`VIBENCH_SESSION`（会话 ID）和 `VIBENCH_SESSION_AUTH`（这条会话的凭据）。Agent 运行的命令继承这些变量，CLI 凭它们直接调用 Server，不经过 Dispatcher。放哪些变量、取什么值都由 Server 决定，Dispatcher 不解释、不保存，也不写进日志。
- **只能是 `VIBENCH_` 开头的名字**（`^VIBENCH_[A-Z_]+$`），值是字符串。有别的名字（`PATH`、`HTTP_PROXY`、`NODE_OPTIONS`、小写的 `vibench_url` 等）时整条命令不合协议，Dispatcher 返回 `invalid_command`，不启动 Agent。所以 Server 不能借 env 改掉 PATH、Claude 的代理或 Dispatcher 设的其他变量。
- **加在 Dispatcher 自己的环境上，但先去掉其中全部的 `VIBENCH_*`**：
  - Dispatcher 启动的每个 claude、codex 进程（会话和探测）都用 `apps/dispatcher/src/agents/environment.ts` 的 `agentEnvironment` 组装环境：Dispatcher 自己的环境去掉所有 `VIBENCH_` 开头的变量，再加 env。PATH、HOME 等照旧继承。
  - 四种 Agent 还会在设备上补齐终端里的路径和语言设置。缺少的变量只给名字，放在 `VIBENCH_TERMINAL_ONLY` 里（Codex 省略）。这些变量不经协议传递，见[会话里的终端变量](dispatcher-internals.md#会话里的终端变量)。
  - 原因：这些变量是给 Dispatcher 自己的配置。dev、stack 和 e2e 通过环境变量交给 Dispatcher 的 `VIBENCH_DISPATCHER_TOKEN` 就是 Server 的 `dispatcherSecret`，拿到它就能推出任何一条会话的 CLI 凭据。在一条 Vibench 会话里启动的另一套 Dispatcher，还会带着外层会话的 `VIBENCH_SESSION` 和 `VIBENCH_SESSION_AUTH`。所以 Agent 看到的 `VIBENCH_*` 正好是 env 带来的那些，不带 env 时一个也没有。
  - Claude：合并进 SDK 的 `env`，然后才由 `claudeEnvironment` 设代理变量，所以 env 盖不掉代理（Dispatcher 内部即使拿到代理变量也一样，见 [Claude 安全调用](claude-safety.md)）。Bash 等工具的子进程继承 claude 的环境。
  - Codex：每个会话的 app-server 进程在 `spawn` 时合并进去。shell 工具拿到的环境再按用户的 `shell_environment_policy` 处理：默认不过滤，配了 `inherit = core`、`include_only` 或 `ignore_default_excludes = false` 时这些变量可能被滤掉，由 CLI 在读不到变量时说明。
  - 每次 `session.start` 只用它自己带的 env。恢复（`resume`）和重新启动起的是新进程，Server 要再带一次，Dispatcher 不沿用上一个进程的。
  - 不是会话的进程不带 env，同样去掉了继承来的 `VIBENCH_*`：`agent.inspect` 的探测、启动时为 `hello` 查 claude 版本。
  - Dispatcher 自己运行的 git 也用 `agentEnvironment()`（不加 env）。原因：`git status` 会运行仓库 `.git/config` 里配的 `core.fsmonitor`，`git worktree add` 会运行 hook，这些 Agent 都能写。git 需要的 HOME、PATH、SSH_AUTH_SOCK、`GIT_*` 照常继承。`device.check` 的工具探测在 HOME 下运行，不进项目仓库，仍用 Dispatcher 的完整环境。
- **为什么升版本**：按「兼容规则」，只加可选字段不必升版本。但旧的 Dispatcher 会悄悄丢掉 env，CLI 失效，原因又不容易查出来。升到 v9 后旧 Dispatcher 在握手时被 4426 拒绝，开了 auto_update 的编译产物随之自动升级（「版本预检与自动升级」）。
- **测试**：`packages/protocol/test/protocol.test.ts` 的「session.start env (v9)」；`apps/dispatcher/test/session-env.test.ts`（Claude 和 Codex 的进程环境，新建和恢复，代理不变；Dispatcher 环境里有 `VIBENCH_DISPATCHER_TOKEN` 和外层会话的变量时，会话进程只有 env 的三个，不带 env 的会话和 inspect 一个都没有；`loadConfig` 实际读的每个配置变量都以 `VIBENCH_` 开头、都到不了 claude 和 codex，用户自己的 `PATH`、`HOME`、`CLAUDE_CONFIG_DIR` 照常继承，Claude 的认证变量按 v25 覆盖）；`git-env.test.ts`（Dispatcher 带着这些变量启动时，git 运行的 fsmonitor 和 hook 都看不到它们，HOME、SSH_AUTH_SOCK、`GIT_*` 照常）；`dispatcher.test.ts`（env 交给驱动，非 `VIBENCH_` 的名字返回 `invalid_command`）。

## 协议 v8：worktree

v8 重写了从未被 Server 用过的 `worktree.create`、`worktree.remove`，新增 `worktree.status`，供 worktree Issue 使用（[worktree Issue 的 plan](../plans/2026-10-22-worktree-issues.md)）。三个命令只发给项目的主设备，全部由 Dispatcher 直接调用 git 完成，不依赖 Worktrunk。API 204 起 Coordinator 的 worktree 工具也用这三个命令，协议没有改（[方案](../plans/2026-12-25-coordinator-worktrees.md)）。字段以 `packages/protocol/src/commands.ts` 和 `fixtures/valid/*.worktree.*.json` 为准。

| 命令 | payload | result |
|---|---|---|
| `worktree.create` | `{ repoPath, branch, mode: 'new' \| 'restore', base?, path? }` | `{ path, branch, target, baseCommit, createdBranch }` |
| `worktree.status` | `{ repoPath, path, branch, target, checkOccupancy? }` | `WorktreeObservation`：`{ exists, branchExists, head, ahead, behind, mergeBase, dirty, wouldConflict, integrated, occupied? }`（`mergeBase` 自 v19） |
| `worktree.remove` | `{ repoPath, path, branch, target, force?, deleteMergedBranch, preserveTmpTo?, unlessOccupied?, requireMerged? }` | `{ branchDeleted, preserved }` |
| `worktree.fast_forward`（v19） | `{ repoPath, path, branch, target }` | `{ before, head, commits }` |

`worktree.create`：

- `target` 是 `base`；省略 `base` 时是 `repoPath` 当前所在的分支。项目目录是 detached HEAD、`base` 不是本地分支、或者这个分支还没有提交时，报 `worktree_no_target`。
- `path` 省略时是 `<worktree_root>/<仓库根目录的目录名>/<分支名最后一段>`，例如 `~/.vibench/worktrees/demo/12` 或 `…/12-2`。`worktree_root` 是 Dispatcher 的配置（默认 `<根目录>/worktrees`）。Dispatcher 不做 realpath，Server 应原样保存返回的 `path`，之后的命令和会话的 `cwd` 都用它。
- 先 `git worktree prune`，清掉手动删除的目录留下的记录，否则在原路径重建会被 git 拒绝。
- `mode: 'new'`：分支已存在报 `worktree_branch_exists`；否则从 `target` 新建分支。
- `mode: 'restore'`（重建用，Server 传原来的 `path` 和 `base: target`）：分支在就检出它（`createdBranch: false`），不在就从 `target` 当前的位置新建同名分支（`createdBranch: true`）。原路径已经是这个仓库、这个分支的 worktree 时直接返回成功，所以重复的重建请求不会失败。
- 路径上已有任何东西（文件、目录、坏链接）报 `worktree_path_exists`，不建分支。
- `baseCommit` 是新 worktree 的 HEAD：新建分支时是 `target` 的提交，restore 用已有分支时是该分支的提交。
- 分支名用 `git check-ref-format` 检查，以 `-` 开头也算不合法，返回 `invalid_command`。仓库不存在 `path_not_found`，不是 git 仓库 `not_a_git_repo`。git 的其他失败（例如分支已在别的 worktree 检出）是 `git_failed`，`detail` 为 stderr 原文。

`worktree.status`（只读）：

回收预览显式传 `checkOccupancy`，核对目录与检出分支，跳过写合并对象的 `merge-tree`（`wouldConflict` 为 null）。传 true 时返回 `occupied`，空闲为 null，占用时给进程号和程序名，检查失败给原因。

- `exists`：`path` 是目录，并且是这个仓库的 worktree 根目录（`rev-parse --show-toplevel` 和 `--git-common-dir` 都对得上）。普通目录、仓库的子目录、别的仓库都算 false。
- `dirty`：worktree 里 `git status --porcelain` 的条目数（重命名算一条），包括未跟踪的文件，不包括被忽略的文件。目录不存在时为 null。
- 分支相关的字段在任务分支和目标分支都存在时有值，**与目录在不在无关**；两个分支有一个不存在，下面这些都为 null，命令照常成功（`branchExists` 仍如实报告任务分支）：
  - `head`：分支最后一次提交 `{ commit, subject, committedAt }`。
  - `ahead` / `behind`：`git rev-list --left-right --count <target>...<branch>`，分别是分支有而 target 没有、target 有而分支没有的提交数。
  - `wouldConflict`：`git merge-tree --write-tree --quiet <target> <branch>` 退出码为 1。
  - `integrated`：`git merge-base --is-ancestor <branch> <target>`。刚建好、还没有提交的 worktree 也是 true，Server 和 Web 用 `head.commit ≠ baseCommit` 区分"已合并"和"还没有提交"。
- 两个分支都存在时，`merge-tree` 退出 0 为不冲突、1 为冲突，其他退出码按 `git_failed`。`merge-tree` 对解析不了的名字也以 1 退出，和"有冲突"无法区分，所以先确认两个分支都在，并把它们解析成提交 ID 再调用（R 的实测也发现了这一点，见 `kb/notes/2026-10-22-worktree-spike.md`）。
- 结果里没有查看时间，由 Server 收到结果时记录（`checkedAt`）。

`worktree.remove`：

定期回收和命令行清理传 `requireMerged`，设备在复制 `tmp/` 前后复查分支和合入，未合入报 `worktree_unmerged`。未满长时限还传 `unlessOccupied`，检查改动后、复制前用 macOS `lsof` 或 Linux `/proc` 查进程工作目录，含子目录。占用或无法确认时拒绝，报 `worktree_occupied`，`detail` 带原因。旧设备会忽略这些可选字段。若目录还在、设备没有返回 `occupied`，自动和手动清理都等到原有的长时限。

1. `path` 上有东西但不是这个仓库的 worktree：报 `path_occupied`，不复制、不删除。
2. 目录存在且没有 `force`：有未提交的改动（同 `dirty`）报 `worktree_dirty`，`detail` 是 `git status --porcelain` 的前 20 行，`tmp/` 也不复制。
3. 有 `preserveTmpTo` 并且 `<path>/tmp` 是目录时，递归复制过去，目标里已有的同名文件不覆盖，缺的父目录自动创建，`preserved` 为该路径；否则 `preserved` 为 null，也不创建目标目录。被忽略的其他文件（`node_modules/`、`.env`）不复制，随目录删除。复制失败时以 `internal_error` 失败，目录不删。
4. 异步复制过 `tmp/` 且没有 `force` 时再检查一次改动。把目录整体挪到 `<worktreeRoot>/.removing/`，再用 `git worktree remove [--force] <path>` 去掉登记，git 拒绝就挪回。上锁、未强制且有已初始化子模块、跨盘不能挪动时，直接让 git 按原方式处理。目录本来就不在时用 `git worktree prune`，这时若 `preserveTmpTo` 已经是目录，仍返回该路径。
5. `deleteMergedBranch` 为真、并且分支的 head 是 `target` 的祖先时，`git branch -D <branch>`。git 拒绝删除（例如分支在项目目录里被检出）时不报错，结果写分支保留。
6. 后台清理挪走的目录，启动时也清理上次遗留的目录。Server 等这条命令最多 10 分钟。
- `branchDeleted` 表示命令结束时分支已经不存在，包括分支本来就不在的情况。

新错误码 `worktree_no_target`、`worktree_branch_exists`、`worktree_path_exists`、`worktree_dirty` 加进了 `ERROR_CODES`。

本机 git 要求：`merge-tree --write-tree` 需要 git 2.38 及以上，`--quiet` 更晚才有，本机 2.54 上验证过。

## 协议 v7：设备身份与配对

v7 起，hello.dispatcher 可选上报 hostname、home、sshPublicKey、claudeProxy、autoUpdate；代理只报告 none 或去掉凭据及路径的 scheme://host:port。缺省字段保留兼容性，不据此推断已授权。hostname 来自 os.hostname()，独立于可编辑的设备显示名，Server 用它和 HOME 生成 SSH 地址建议；不据此自动授权或写入 SSH 地址。

hello.dispatcher 后来又加了可选的 `vibenchHome`（协议仍是 v17）：设备的 Vibench 根目录（`VIBENCH_HOME`，默认 `~/.vibench`），绝对路径，`~/` 由 Dispatcher 展开后再报。Server 拼给 Agent 的命令行路径、子设备说明里的 SSH 配置路径都按它算（`@vibench/home` 的 `vibenchPaths`）；缺省时（旧 Dispatcher）退回 `home + /.vibench`，连 `home` 也没有就写 `~/.vibench`。不升版本的理由见 `kb/plans/2026-11-13-release-install/vibench-home.md`「方案」：旧 Dispatcher 不发、新 Server 兜底；新 Dispatcher 连旧 Server 时字段被忽略。示例 `fixtures/valid/hello.vibench-home.json`。

hello.dispatcher 的 `boot` 也可选（协议仍是 v49，写法同 `vibenchHome`）：`{ id, at }`，说这是设备的哪一次开机。`id` 是系统给每次开机的编号（macOS 的 `kern.bootsessionuuid`），睡眠唤醒、改系统时间、只重启 Dispatcher 都不变；`at` 是开机时间（`kern.boottime`），按设备自己的时钟，改系统时间会跟着变。所以判断重启过没有只比 `id`，`at` 只用来给人和 Agent 看。旧 Dispatcher 和读不到的系统不带，Server 就当不知道。Server 存在 `devices.boot`，用处见 [agent-messages.md](agent-messages.md)「Coordinator 发给 Router 的文字」。示例 `fixtures/valid/hello.boot.json`。

Web 登录后生成 15 分钟有效的一次性配对码；Dispatcher 用 POST /dispatcher/pair 兑换随机设备 id 和 32 字节长期凭据。Server 只保存码和凭据的 SHA-256。请求头仍为 Bearer，gateway 的 authenticateDevice hook 查凭据所属设备，hello 的 id 必须与它一致。已移除的设备、冒用其他 id 均以 4401 关闭；移除也会立即断开现有连接。设备名称不参与身份判断。

共享密钥（Server 的 `VIBENCH_DISPATCHER_SECRET`）只在设了它的 Server 上有效：dev、`pnpm stack`、e2e 和单元测试，以及还没换成安装版的 live worktree。在这些 Server 上，它接受原设备及未登记的旧配置 id，但不能冒用已配对设备（有令牌的）的 id，所以被领养的设备之后也只能用令牌（`pair_code` 带 `adoptDeviceId`，见 [server-api.md](server-api.md)「主机自己的 Dispatcher 与领养（安装版）」）。安装版的 Server 不设共享密钥，只有派生 Agent 凭据的 `VIBENCH_AGENT_KEY`；主机自己的 Dispatcher 也经回环配对，所有连接都用设备令牌。

配对配置以 0600 写入 `<根目录>/dispatcher.toml`，Dispatcher 默认也从这里读。根目录是默认的 `~/.vibench` 时，旧位置 `~/.config/vibench/dispatcher.toml` 仍算数：新位置没有文件就读它（带警告），pair 看到它是同一 Server 的完整配置也直接成功，`service install` 把它原样挪到新位置；设了别的 `VIBENCH_HOME` 时从不读旧位置。同一 Server 的有效本地凭据配置重复 pair 直接成功，不再次兑换；其他 Server 或不完整配置明确报错，不覆盖。设备移除后保留历史行及会话，重新接入需清理旧配置并重新配对。

## 协议 v6：Claude 保护状态

v6 的 hello 必须包含 `claudeGuard: { state, reason, changedAt }`；`state` 为 `clear | stopping | halted`。变化时 Dispatcher 独立发送 `claude.guard` 消息，ready 后再发当前快照。ready 前的变化发不出去，靠这份快照补上；Server 把与上一份相同的快照当作没有变化。Server 与 Dispatcher 必须一起升级。

`reason` 是暂停文件原文（读不到为“无法读取”，空文件为“内容为空”）；它只用于展示，不决定放行。`stopping` 表示已阻止输入、正在结束进程；只有确认清理完成才报告 `halted`。进程清理失败继续保持 `stopping` 和阻断。断线期间本机保护继续工作，重连通过 hello 补齐最新状态。

保护只影响 Claude。请求取消和会话结束增加 `halted` 原因；命令拒绝使用 `claude_halted`。这些会话事件仍然落盘、确认、重发；停止意图在结束进程前写盘，崩溃后的补报保留 `halted`，不会变成可自动恢复的 `lost`。保护状态快照不占会话 seq。

文件消失只解除门禁，受影响会话等待用户手动恢复。配置、进程停止和文件语义见 [Claude 安全调用](claude-safety.md)。

## 协议 v5：能力探测与双 Agent

v5 新增 `agent.inspect { agent: "claude" | "codex" }`。结果包含安装状态、CLI 版本（已知时）、认证状态和模型目录：每个模型的明确 ID、显示名、是否默认、支持的 efforts 和可确定的默认 effort。未安装 / 未登录也能返回诊断，探测异常返回标准错误。实例见 `command.agent.inspect.json` 与 `result.agent.inspect*.json`。Server 和 Dispatcher 需一起升级，握手版本不匹配明确断开。

Codex 的 `session.message` 直接装原生 JSON-RPC 通知，`session.request` 保存原生 method / params，并用不透明 requestId 对应 native string / number RPC ID；不把 native ID 泄漏成上层行为。Plan 是 Server 从成功回合中的 completed plan item 生成的请求（native=false），不发回 Codex 的 session.answer。序号、落盘和重发规则沿用现有机制。

新错误码涵盖未认证、版本不支持、模型不可用、effort 不支持、能力不支持、超时、断连和协议错误。缺少输入受理响应仍使用 `send_unknown`，不会自动重发。

Codex CLI 的版本号只用于诊断，不作为启动白名单。Dispatcher 检查实际使用的原生响应与关键生命周期字段，允许附加字段；选择 Plan 模式时才检查模式目录，普通模式不依赖该可选探测。关键契约不兼容会明确失败，不自动换模型、模式或恢复 thread，也不重发送达未知的输入。原生坏生命周期消息以诊断事件保留原文，不被 Server 当作成功终态。此处是 Codex 原生接口的兼容策略，与 Server/Dispatcher 必须一致的网络协议版本不同。

Codex 会话默认隐藏 `herdr` 和 `herdr-coordinator`，避免模型按全局规则把验证交到 Vibench 外的 tab。这个固定策略不经网络协议，也没有账号设置；新建和恢复时都由 Dispatcher 给原生 thread 传 `skills.config`。真实探针（0.166.0）确认：新建接受并隐藏；换一个 app-server 恢复时不重传会重新可见，重传则接受并隐藏；不存在的 skill 名也被接受，不需要预查目录。`skills/list` 即使带 `threadId` 仍列出启用项，不能用它判定 thread 的模型可见列表；探针以模型读到的当前 skill 清单为准。命令与原始证据见 rpt-herdr 总结（私有归档 2026-11-07-rpt-herdr.md）。

## 协议 v4：Agent 中性边界（沿用）

- session.start 必须带 agent；可选 model、effort；恢复句柄是 resume: { agent, agentSessionId }，agent 必须一致。prompt 可省略，表示只打开。
- session.started 用 agentSessionId。session.request 用 name，session.answer 用 response；session.message.message 是任意 JSON 对象，不要求 type。
- 生产注册 Claude 和 Codex，按会话快照选择 Driver。新会话由 Server 解析明确的 model / effort；历史会话未知值仍可省略，恢复不套用 Issue 默认值。hello.claude 保持原样，双 Agent 能力用 agent.inspect 查询。
- Claude send 回执限时 25 秒；没有回执或退出前丢了回执报 send_unknown。命令超时、断连同样不能推断未送达。
- 两端必须使用相同网络版本，旧网络版本按版本不一致拒绝。Dispatcher 读取 v3 旧磁盘事件时重命名 started/request 的字段和 header 的会话 ID，保留 seq、原始消息、请求输入，之后补 lost 并重发。不会清空旧 outbox。
- 新会话没有接受过输入便关闭时，Claude 不保存可恢复记录；恢复明确失败。

`apps/dispatcher/src/agents/interface.ts` 定义 Driver 行为；原始事件的解释在 `@vibench/sessions` 的 `ViewAdapter`（`packages/sessions/src/adapters/interface.ts`），Server 的 `apps/server/src/agents/interface.ts` 继承它，加上交互编码。
`agent-contract.test.ts`、`agent-adapter.test.ts`、`agent-business.test.ts` 分别守住 Driver、原生 fixtures 和跨实现业务流程。
`open-send.real.test.ts` 守住首条输入前关闭/恢复失败和停止时工具进程退出。

## 建立连接

1. Dispatcher 发起连接，请求头带 `Authorization: Bearer <凭据>`：配对得到的设备令牌，或者（只在设了 `VIBENCH_DISPATCHER_SECRET` 的 Server 上，见上文「协议 v7」）共享密钥。凭据不对时，Server 照样接受 WebSocket 升级，但不读任何消息，立即以 4401 关闭。这样做是因为 Bun 的 WebSocket 客户端拿不到 HTTP 状态码，HTTP 401 和"Server 没启动"在它看来一样。不是 WebSocket 的升级请求（`Upgrade` 不是 `websocket`）仍然得到 HTTP 401。
2. Dispatcher 发 `hello`。`HELLO_TIMEOUT_MS`（10 秒）内没发，Server 以 4408 关闭连接。
3. Server 回 `welcome`。协议版本不一致时 Server 以 4426 关闭连接。
4. 收到 `welcome` 之后，两边才可以发 command、result 和 `sessions.*` 的消息。

安装版的本机 Dispatcher 启用 Claude API 时，启动器将 WebSocket 指到权限受控的 owner Unix socket。上述设备认证、消息、关闭码和保活规则沿用。连接资格由 Server 在接入时判定。owner socket 未能升级时沿原地址回连，主端口 TCP 仍可处理订阅、Codex 和其他常规命令。

关闭码见 `packages/protocol/src/messages.ts` 的 `CLOSE_CODES`。Dispatcher 收到关闭码后的做法：

| 关闭码 | 含义 | Dispatcher 怎么做 |
|---|---|---|
| 4401 | 密钥或设备身份无效、设备已移除 | 报错退出。重连结果不会变。 |
| 4426 | 协议版本不一致 | auto_update 为 true 的编译产物尝试自动升级后非零退出；其余报错退出。 |
| 4409 | 同一个 Dispatcher id 出现了新连接，旧连接被顶替 | 当前连接收到：说明另一个进程用了同一个 id，报错退出，不重连，否则两个进程会互相顶替下去。自己已经放弃的旧连接收到：忽略。 |
| 4400 | 消息不合协议 | 握手阶段（收到 `welcome` 之前）收到：报错退出，因为重发同一条 `hello` 结果不会变。之后收到：按普通断线重连。 |
| 4408 | 没有按时发 `hello` | 重连。 |
| 1013 | 主机刚换了新版本、还没确认正常，只收它自己的 Dispatcher。在比较协议版本之前就断开：子设备收到 4426 会换自己的程序，而主机可能马上退回旧版本 | 重连（和其他断线一样，不在 `CLOSE_CODES` 里，新旧 Dispatcher 都这样做）。 |
| 其他（包括 1006） | 断线 | 重连。 |

连接保持：

- Dispatcher 每 20 秒发一次 WebSocket ping。Server 60 秒收不到任何数据就断开。经过代理或隧道时空闲连接会被掐断，所以 ping 不能省。
- Server 因超时断开时直接掐断连接，不发关闭帧（对方已经没有响应，做不了关闭握手），也就没有关闭码，Dispatcher 看到的是 1006。
- 按 Server 的时钟已经 60 秒没收到数据的连接，在超时断开之前就按离线算：不往上面发命令（`dispatcher_offline`），设备显示离线，收到下一个 ping 或新连接后恢复。电脑睡醒时时钟已经跳过了睡眠的时间，Server 的计时器却可能稍后才触发，Dispatcher 那一端往往已经在重连；2026-11-12 #55 的额度自动继续就是在醒来那一刻发到了旧连接上，转成了出错。
- 断线后 Dispatcher 自动重连，间隔从 1 秒开始翻倍，最长 30 秒。
- 同一个 Dispatcher id 出现新连接时，Server 以 4409 关闭旧连接。

## 命令

| 命令 | 作用 | 成功时返回 |
|---|---|---|
| `repo.validate` | 检查路径是否为已有目录。 | 目录真实路径、所在仓库根目录和当前分支，后两者可空。 |
| `sessions.context` | v57，只收 `sessionId`。 | 返回用量和分类或没有分类的原因，见「协议 v57」。 |
| `sessions.inspect` | v45，只读指定设备会话已保留的事件。from/to 是含端点的序号范围，index 为块序号，offset 为 UTF-16 偏移，可按 toolId 限定或传 query 查字面位置。 | 最多 64 个事件、100 块的摘要或单块正文分段，含来源序号、缺失状态和续读位置。只走短命令，不进操作账本，不启动会话。 |
| `storage.measure` | 只读统计设备存储（v37）。 | 目录、磁盘、设备库和会话占用。 |
| `process.end` | 结束一个登记过、没人握着的 Agent 进程组（v18）。 | 无。 |
| `sessions.open`、`sessions.send`、`sessions.interrupt`、`sessions.stop` | 设备上的会话（v26，见「协议 v26」）。 | `interrupt` 返回打断了什么，其余无。 |
| `sessions.answer`、`sessions.cancel_request`、`sessions.compact`、`sessions.release`、`sessions.configure`、`sessions.add_request`、`sessions.forget` | Issue 的会话要的七条（见「协议 v29」「协议 v30」）。 | 无。 |
| `fs.read` | 读一个文本文件。 | 内容、大小、是否被截断、修改时间。 |
| `fs.create` | 新建一个文本文件，已有的不动（v40）。 | 无。 |
| `fs.replace` | 换掉一个已有文本文件的内容，在这之间被人改过就不换（v58）。 | 无。 |
| `fs.stat` | 读取普通文件的元数据，可选算 SHA-256。 | 路径、大小、修改时间，可选哈希。 |
| `fs.readBytes` | 从 offset 开始读最多 4 MiB 字节。 | 路径、offset、大小、修改时间、base64、eof。 |
| `fs.places` | 选文件夹从哪开始（v53）。 | 家目录、桌面、文稿、下载、外接磁盘。 |
| `fs.folders` | 列一个文件夹里的文件夹（v53）。 | 名字、是不是 git 仓库、有没有列全。 |
| `fs.recentFolders` | 用 Claude Code、Codex 开过的文件夹（v53）。 | 路径、哪一家、最近一次的时间。 |
| `fs.createFolder` | 新建一个文件夹，已有的不动（v53）。 | 路径。 |
| `dialog.chooseFolder` | 在设备的屏幕上打开系统的选择窗口，选完才答复（v53）。 | 选中的路径，取消是 null。 |
| `dialog.close` | 关掉那个窗口（v53）。 | 无。 |
| `attachment.stat` | 查看附件副本是否已在设备上（v12）。 | 路径、是否已在且相同。 |
| `attachment.write` | 分块写入附件副本，最后一块校验后改名（v12）。 | 路径、是否已写完。 |
| `worktree.create` | 创建或在原路径重建 worktree 和任务分支。 | 路径、分支、目标分支、起点提交、是否新建了分支。 |
| `worktree.status` | 用 git 查看 worktree 和任务分支。 | 目录和分支在不在、最后一次提交、领先/落后、未提交改动、会不会冲突、是否已并入。 |
| `worktree.remove` | 复制 `tmp/` 后删除 worktree 目录，已并入的分支一并删除。 | 分支是否已不存在、`tmp/` 复制到了哪里。 |
| `worktree.fast_forward` | 把没有自己提交、没有未提交改动的任务分支快进到目标分支（v19）。 | 快进前后的提交。 |
| `worktree.repair` | 主仓库挪了地方以后，让它和它的 worktree 重新对上（v53）。 | 无。 |

`session.start`、`session.send` 等七个调用不在这张表里：B10 起它们不上线，是设备本地 runner 的调用，见「设备本地的调用和事件」。

规则：

- 每条 command 对应一条 result。
- result 成功表示"已受理"，不表示"已做完"。例如本地调用 `session.start` 成功说明会话已打开，有 prompt 时首条输入也已受理，之后的一切通过事件上报。
- 下列本地调用各有明确的 result 时机，会话包的 runner 可以依赖下面的顺序：

  | 命令 | result 何时发出 | 会话包可以依赖 |
  |---|---|---|
  | `session.start` | Driver 完成 create / resume，存在 prompt 时再等 send 受理。 | started 不代表首条消息送达。 |
  | `session.send` | Claude 发出同 UUID（有 `inputId` 时就是它）的 `command_lifecycle`（非 `cancelled`）或 user 回显，先到哪个就确认受理；排进队列也算。 | 不等待回合结束。 |
  | `session.stop` | 进程退出、`session.ended` 发出之后。claude 的标准输入被关闭，空闲的 claude 随即自己退出；约 2 秒后还没退出的（例如正在跑工具）才被强制结束。启动途中（`session.start` 还没返回）收到的，等进程起来再停：这时 `session.start` 照常成功、不发 `prompt`；启动失败、没留下进程的，`session.stop` 返回 `session_not_found`。 | 成功时 `session.ended` 已经发出。 |
  | `session.interrupt` | claude 确认打断之后。 | 成功时被撤回请求的 `session.request_cancelled` 已经发出。 |
  | `session.stop_task` | claude 答复停止请求之后，task id 不存在也成功。 | 不代表任务已停：看 `status` 为 `stopped` 的 `task_notification`，它可能比 result 先到。 |

  所以等待 result 的时限不要短于 30 秒（`sessions.*` 的命令时限由 Server 的代理管，见「Server 对设备上的会话的做法」）。
- 启动途中（`session.start` 还没返回，含探工作目录）收到的 `session.send`、`session.compact`、`session.interrupt`、`session.answer`、`session.stop_task`，Dispatcher 等整个启动做完（首条 `prompt` 已受理或送失败）再执行，不会抢在首条 `prompt` 前面。等到的是这样的结果时不执行：启动途中会话被停、或启动失败，返回 `session_not_found`；Claude 被暂停返回 `claude_halted`；Dispatcher 在退出返回 `shutting_down`。这类命令的 result 要多等一段启动时间。
- 事件可以比 result 先到。例如 `session.started` 可能在 `session.start` 的 result 之前到达。驱动不保证这两者的顺序，会话包两种顺序都要能处理。
- 命令不重发，也不排队（`sessions.*` 例外，v26 起四条、v29 起十条：它们带幂等的键，Server 的代理自己排队、按键重送，见「Server 对设备上的会话的做法」）。连接断开时还没收到 result 的命令，API 返回错误；消息送达标 unknown，不自动重发；Dispatcher 不在线时 Server 直接失败。要不要重试由 Server 的业务逻辑决定。
- Server 等 result 超时后，Dispatcher 可能只是答复得慢，命令其实已经执行了。`sessions.*` 不会因此出问题：同一个键（输入 ID、`commandId`）送几次，设备只执行一次。其余命令不去重，要不要重试由 Server 的业务判断。
- 失败的 result 带 `error.code`。已知的取值见 `ERROR_CODES`，接收方要能容忍不认识的取值。`error.detail` 是原始错误文本（git 的 stderr、OS 的报错），用于原样展示给用户；`internal_error` 不带 `detail`，Dispatcher 的堆栈不是给用户看的原始错误，只进它的日志（见「隐私授权的错误码」）。
- Dispatcher 收到不认识的命令时，返回 `invalid_command`，不关闭连接。

## 会话事件

> B10 起这些事件不上线：驱动产生它们，交给设备上的会话包（`apps/dispatcher/src/device-sessions.ts`），会话包把它们变成设备库里的行和 `sessions.event`。定义在 `packages/sessions/src/runner-events.ts`（`eventSchema`），名字、内容没有变。下面「Server 需要知道的几件事」的主语现在是会话包的 `ViewAdapter`，不是 Server 的网关。

| 事件 | 含义 |
|---|---|
| `session.started` | claude 进程已就绪。见下面"session.started"。 |
| `session.agent_session_changed` | claude 换到了另一个会话 ID（`/clear`），排在第一条带新 ID 的消息之前。见"协议 v17"。 |
| `session.message` | claude 输出的一条消息。API 模式先过滤自由内容内与凭证匹配的明文及 JSON 转义，并保留解析所需的 SDK 结构。 |
| `session.request` | claude 在等用户回答（提问、请求退出 plan mode）。收到 `session.answer` 之前它一直等着。 |
| `session.request_cancelled` | 一个等待中的请求作废了，例如回合被打断。 |
| `session.ended` | 进程已结束。此后这个会话不再有事件。 |

### session.started

- 每次启动（新会话、恢复、重新启动）的第一条事件一定是 `session.started`，会话包用它划定运行的开始。用户配置了 SessionStart hook 时，claude 会先输出 hook 的消息，Dispatcher 把它们暂存，排在 `session.started` 之后发出。
- 新会话由 Claude Driver 预先生成 UUID，通过 SDK 的 sessionId 指定；初始化完成后报告 agentSessionId。create / resume 只打开，不发送文本。
- 恢复时 agentSessionId 是 resume.agentSessionId，失败不会新建替代会话。新建和恢复的 started 都不再带 permissionMode；模型未知时省略 model。实际模型、权限模式由 Server 的 Claude Adapter 从原始 system/init 读出，更新会话观测和同一条启动记录。
- `mcpServers`（v23）：带 MCP 的 Claude 会话里每个 MCP 服务连上没有，见「协议 v23」的「MCP 服务的状态」。
- `transcriptPath`：claude 自己的会话记录文件的绝对路径，`<配置目录>/projects/<目录名>/<agentSessionId>.jsonl`。Dispatcher 按规则算出（配置目录是 claude 运行时的 `CLAUDE_CONFIG_DIR`，没有就 `~/.claude`；目录名是 `cwd` 把字母和数字以外的字符都换成 `-`，见 `kb/docs/claude-code-behavior.md` 的 H1），不去读这个文件，报告时它可能还不存在。配置目录不是绝对路径时不带。Server 在同一台设备上执行 plan 时把它写进新会话的第一条消息（见"提问与 plan 审阅"）。2026-09-30 新增的可选字段，更早的 Dispatcher 不带。

### 为什么原样转发

`session.message` 里的 `message` 就是 claude 以 stream-json 格式输出的那一条，Dispatcher 不解析、不裁剪。原因有两个：上下文压缩和卡片判断都是 Server 的职责；claude 升级后多出来的字段不需要改 Dispatcher 就能到达 Server。

**只有一种不转发**：`system` / `thinking_tokens`，claude 思考时每零点几秒报一次的估算 token 数。没有界面用它，而每条都要在设备和 Server 各写一次库、推一次。驱动照常从它认出新的会话 ID，然后丢掉（`sdk-driver.ts` 的 `onMessage`）。旧版本的设备仍会发，Server 照收，见 `server-internals.md`。

关于这些消息，Server 需要知道的几件事：

- **生命周期或用户消息回显用于受理确认。** Claude Driver 开启 replay-user-messages，给每条输入独立 UUID，同 UUID 的 `command_lifecycle`（非 `cancelled`）或 user 回显先到就确认 send；回合进行中排进队列也算受理，不等第一条回复。不按 init 能力开关判断：第一条 queued 可以比 init 早。没有生命周期信号的旧版仍等回显。Server 在发出命令时自己记录用户消息。事件流里 `type` 为 `user` 的纯文字消息，Server 不放进时间线；带 `tool_result` 的照常处理。
- **`system/init` 每个回合出现一次**，不只在会话开始时，不能用来判断会话刚启动。要判断启动，看 `session.started`。
- **回合结束**没有单独的事件，Server 看到 `type` 为 `result` 的消息就知道这一回合结束了。回合结束后进程继续存活，等待下一条 `session.send`。
- **回合结束不等于会话停下来了。** claude 可能把一部分工作交给后台任务，先结束当前回合，等后台任务完成后自己开始下一个回合。Server 判断会话真的在等用户，要同时满足两条：收到了 `result`；最近一条 `type` 为 `system`、`subtype` 为 `background_tasks_changed` 的消息里任务列表为空。任务列表的字段名是 `tasks`，是一个数组，每条消息给出的是当时的全部任务，不是增量。示例见 `fixtures/valid/event.session.message.background-tasks.json`。按 SDK 的类型说明，`ambient` 为 true 的任务不算在工作（例如监视器），判断是否空闲时不计入。停掉某一个后台任务用 `session.stop_task`（v16）。
- **回合以错误结束但进程还在**：`result` 消息的 `is_error` 为 true，`subtype` 不一定是错误（未登录时就是 `success`），错误文本在 `result` 字段里。见下面"启动失败"。

`session.request_cancelled` 的 `reason` 是字符串，已知的取值列在 `events.ts` 的 `REQUEST_CANCEL_REASONS`。接收方要容忍不认识的取值。

| reason | 含义 |
|---|---|
| `interrupted` | 回合被 `session.interrupt` 打断。 |
| `stopped` | 会话被 `session.stop` 结束。 |
| `session_ended` | 进程自己结束了（崩溃或正常退出）。 |
| `withdrawn` | claude 自己撤回了请求，不是因为上面几种情况。 |
| `shutdown` | Dispatcher 要退出，结束了这个会话。Server 没有要求过。Dispatcher 报告的是"claude 那边等回答的回调没了"这个事实；Server 不因此让请求作废，见"Dispatcher 重启"。 |

`session.ended` 的 `reason` 是枚举（`events.ts` 的 `sessionEndReasonSchema`），和上面不同：接收方遇到不认识的取值，整条事件就不合协议。所以新增取值要升协议版本，见"兼容规则"。

| reason | 含义 | Server 怎么看 |
|---|---|---|
| `exited` | 进程自己以退出码 0 结束。 | 已结束 |
| `stopped` | 进程被 `session.stop` 结束。只有 Server 要求时才出现。 | 已结束 |
| `failed` | 进程起不来，或者以错误结束。见"启动失败"。 | 失败，按出错处理 |
| `shutdown` | Dispatcher 自己要退出，所以结束了这个进程，Server 没有要求过。协议版本 2 新增。 | 已中断，可以恢复，不算出错 |
| `lost` | 进程随 Dispatcher 一起没了（Dispatcher 崩溃或被强制结束），当时什么也没来得及上报。由重启后的 Dispatcher 补报，排在它从磁盘读回、重发的事件之后，不带 `exitCode`。协议版本 3 新增。见"Dispatcher 重启"。 | 已中断，可以恢复，不算出错 |

### 顺序与不丢失

> B10 前这里写的是原始事件那条路：每个会话一个事件文件、`event` 与 `ack`、`hello.sessions` 与 `welcome.sessions` 的补发。B10 把整条路删了（Dispatcher 的 `event-store.ts`、`durable-sync.ts`、事件文件的落盘与重发都没有了；Server 的网关不再收 `event`、不再发 `ack`）。

- 驱动产生的事件带 `seq`，由驱动分配，从 1 开始递增。一次运行之内逐条加 1；恢复或重新启动时可能跳号（见"会话的一生"），跳号是合法的。会话包按 `seq` 去重。
- 事件交给设备上的会话包，和会话的数据在同一个事务里写进设备库（`<state_dir>/sessions.sqlite`）；要上报的写进 outbox，按编号和 `uid` 作为 `sessions.event` 推给 Server，Server 存下就回 `sessions.event.ack`。重连后按 `welcome.sync` 从没确认的地方接着推。次序、去重和协议错误见「协议 v27」「Server 对设备上的会话的做法」。
- 设备库的保证（落盘的顺序、写失败怎么办、outbox 的窗口）见 [Dispatcher 可靠性说明](../../apps/dispatcher/RELIABILITY.md) 和 `packages/sessions/AGENTS.md`。
- 不合协议的事件（驱动自己出了错）由会话包记下原文，不影响连接；线上不合协议的消息仍然以 4400 关闭连接。
- 旧版 Dispatcher 留在 `<state_dir>/sessions/` 的 `.jsonl` 事件文件：新版不读、不发、不删，以后手工清理（`kb/next-up.md`）。

### Dispatcher 重启

Agent 是 Dispatcher 的子进程，重启后不存在"接回原来的进程"。

- **正常退出**（SIGTERM 或 SIGINT，例如 launchd 重启、升级、关机）：Dispatcher 结束每个 Agent 进程，等待中的请求和会话以 `shutdown` 收尾；会话包把这些事件写进设备库，连接还在时在断开之前等 Server 确认，最多等 5 秒，等不到也照样退出。
- **崩溃或被强制结束**：进程没了，什么也来不及上报。重启后设备自己发现进程不在了，在设备库里补记结束（`lost`）并恢复，不靠 Server 推断；见 `kb/docs/dispatcher-internals.md`「设备自己运行的会话（v27）」。
- 开始退出后，新的 `sessions.open`、`sessions.send` 和 `agent.inspect` 返回 `shutting_down`。
- **启动时先收上一个进程留下的 Agent 进程**：按 `agent-processes/` 的登记（见「协议 v18」），握着它的 Dispatcher 已经不在了的进程组（组长在时父进程是 1 号进程，组长不在时整组都算），连同按 ppid 找到的后代一起结束，确认整组没了才删登记。组长的父进程还活着的不碰（还有别的 Dispatcher 握着它），pid 已被别的进程占用的只删登记。用 `&` 放到后台的命令不在组里，收不到（`kb/docs/claude-code-behavior.md` G7、`kb/known-issues.md` KI-129）。B10 起不再读事件日志里旧的进程号。
- 设备按保存的策略恢复随 Dispatcher 中断的会话，Server 重连后收取结果（`kb/docs/server-api.md`「Dispatcher 重启之后」）；等待中的请求不作废，只打 `detached` 标记，用户的回答之后作为一条普通消息送过去。

`state_dir` 默认是 `<根目录>/dispatcher/<Dispatcher id>@<Server 的主机和端口>/`，可以用配置项 `state_dir` 或 `VIBENCH_STATE_DIR` 改。目录名里带着 Server 的地址：设备库、登记文件是"这个 Dispatcher 对这个 Server"的状态，同一台机器上 id 相同、连不同 Server 的两个 Dispatcher（本机的 dev 和 live 都叫 `dsp_<主机名>`）不能共用一个目录。换了 `server_url` 就是一个新的空目录。

## 会话的一生

> 下面是设备本地 runner 对驱动的调用（`session.*`，不上线）。「Server」指会话包和业务层合起来的那一侧：Issue 的业务经 `sessions.*` 命令让会话包去做。

```
session.start ──> session.started ──> session.message …
                                        │
                     session.request <──┤   claude 等用户回答
                     session.answer  ──>│
                                        │
                     message(result) <──┘   回合结束，进程等待
                     session.send    ──>    下一回合
                          …
session.stop  ──> session.ended
```

- **恢复**：用 `session.start` 并带上 `resume.agentSessionId`，`sessionId` 沿用原来的。同时带上 `firstSeq`（设备库中最大的 seq 加 1），这样同一个会话的事件序号始终连续。如果 Dispatcher 自己记得的序号更大，以更大的为准。
- **打开时可以不发消息**：新建和恢复都可以省略 `prompt`，之后通过 `session.send` 发送。
- **重新启动**：用同一个 `sessionId` 再发一次 `session.start`，带 `prompt` 和 `firstSeq`，不带 `resume.agentSessionId`。claude 从头开始一个新会话，Server 那边仍是同一个会话，事件序号接着之前的。用于出错后重试。本地调用的示例在 `packages/sessions/fixtures/valid/`。
  - Dispatcher 按 `firstSeq` 编号；自己记得的序号更大时以更大的为准，与恢复相同。
  - 会话已经结束时，Dispatcher 不返回 `session_exists`，设备库保留本次会话的已有记录，待确认的副本和通知会继续补传。
  - 会话的进程还在时，Dispatcher 仍然返回 `session_exists`。会话包要先调 `session.stop`，等它成功（此时 `session.ended` 已经发出）再重新启动。`session.stop` 返回 `session_not_found` 说明进程已经不在了，当作已经停了，继续启动。
- **打断**：结束当前回合，进程保留。等待中的请求会收到 `session.request_cancelled`。被打断的回合以一条 `subtype` 为 `error_during_execution` 的 `result` 消息结束，它不代表出错。Server 在**发出** `session.interrupt` 之前就记下"刚打断过"，据此区分"用户打断"和"真的出错"；这条 `result` 可能比命令的答复先到（实测只差几毫秒），两种顺序 Server 都要得到同样的结果。
  - 打断时有工具正在运行，claude 会先给它一条 `is_error` 为 true 的 `tool_result`（内容是 "The user doesn't want to proceed with this tool use…"），再发一条文字为 `[Request interrupted by user for tool use]` 的用户消息，最后才是 `result`。这条工具结果也是打断造成的，不是工具出错。实测见 `私有归档·2026-09-29-m1-wrapup.md`（Claude Code 2.1.283）。
  - 会话空闲时（上一个回合已经结束，或者不带 prompt 恢复后还没有过回合）打断，`session.interrupt` 立即成功，之后**没有** `result` 消息，下一个回合照常以自己的 `result` 结束。所以 Server 只在回合进行中打断时记下"刚打断过"。实测见 `apps/dispatcher/test/sdk-driver.real.test.ts`（Claude Code 2.1.283）。
  - Dispatcher 不判断会话是否空闲，两种情况都照样调用 claude 的打断。
- **给已结束的进程发消息**：本地 runner 回 `session_not_found`。在线协议的 `sessions.send` 由会话包处理，会话可恢复时按当前原生 ID 打开再送入。
- **启动失败**：进程起不来（例如找不到 claude）时，`session.start` 的 result 直接失败。进程起来之后的错误有两种形式，Server 都要按出错处理：

  | 形式 | 进程 | 错误文本在哪里 | 例子 |
  |---|---|---|---|
  | `is_error` 为 true 的 `result` 消息 | 还在，等待下一条消息 | 消息的 `result` 字段 | 未登录。claude 不退出，`subtype` 仍是 `success`，`result` 为 `Not logged in · Please run /login`，标准错误输出为空。本地事件示例在 `packages/sessions/fixtures/valid/`。 |
  | `reason` 为 `failed` 的 `session.ended` | 已退出 | `error.detail`（claude 的标准错误输出），没有时看 `error.message` | claude 崩溃、非零退出。 |

  用户打断造成的那条 `result`（见"打断"）不算出错。进程还在时，重试之前要先停掉它，见"重新启动"。

## 提问与 plan 审阅

claude 需要用户回答时，本地 runner 把 `session.request` 交给会话包，内容是工具名和工具输入。API 模式保留解析所需的固定工具名及参数字段，过滤自由内容中的凭证。Server 用同步的请求条目生成卡片。原生回调还在时，Server 以 `sessions.answer` 提交决定，会话包调用本地 runner 的 `session.answer`，Claude Driver 校验 `response` 后交给 SDK。Claude 的 response.behavior 有两种：

| response.behavior | 含义 | 用在哪里 |
|---|---|---|
| `allow` 加 `updatedInput` | 同意，并把修改后的输入交还给工具。 | 回答提问（答案写在输入里）。 |
| `deny` 加 `message` | 拒绝，`message` 会交给 claude。 | 回答提问时用户写了整体想法（整体想法加各题的回答）；把 plan 的批注发回给 claude（整体意见加各条批注，`@vibench/prompts` 的 `composeReply`），claude 在同一个回合里改 plan、再次请求退出 plan mode。 |

这个结构与 Claude Agent SDK 的权限回调返回值相同。回答的具体内容由 Server 拼好，Dispatcher 只转交。回答提问的内容怎么拼，见 `apps/server/src/agents/claude/questions.ts`（文字在 `@vibench/prompts`）；claude 收到的全文见 `kb/docs/claude-code-behavior.md` 的 E13–E15。

`session.answer` 成功表示回答已经交给 claude 的回调。claude 据此产生的工具结果随后由驱动交给会话包，回调答复与工具结果的顺序可能不同。设备上的回调已失效时，会话包按有效期处理 detached 请求；仍可回答的提问、仍可发回的 plan 可用消息继续。

**执行 plan** 照终端的 "Yes, clear context and bypass permissions"：Server 经 `sessions.stop` 结束还在运行的规划进程，再用 `sessions.open` 和 `sessions.send` 给同一个 Issue 另起一个会话（新的 `sessionId`，`planMode` 为 false，`prompt` 是 plan 全文加一句指向规划会话的 `transcriptPath` 的话，到这里与终端逐字相同，之后是 Vibench 加的一段结尾要求）。没有规划会话记录路径时省略该句。SDK 的权限回调只能返回 `allow` 或 `deny`，没有"清空上下文"的办法，终端也是由界面另起会话的（`kb/docs/claude-code-behavior.md` 的 E17）。停止时等待中的 `ExitPlanMode` 请求以 `stopped` 作废；Server 在停止之前已经把它记为已回答，已回答的请求不会被作废。

在同一个会话里批准 plan 协议仍然支持：`allow` 带 `updatedPermissions` 把权限模式设回最大权限（本地示例见 `packages/sessions/fixtures/valid/`），不带的话 claude 批准后退回默认权限模式，每个工具调用都来请求许可（E8、E9）。Vibench 现在不用它。

最大权限下，只有提问和退出 plan mode 会产生 `session.request`，其他工具调用不会。

plan 文件的路径在退出 plan mode 请求的 `input.planFilePath` 里，plan 全文在 `input.plan` 里。

等待中的请求由设备保留。空闲释放或中断使原生回调消失时，仍有效的提问和 plan 转为 `detached`。claude 那边实测等 1 小时、4 小时后再回答，会话正常继续，其间 Dispatcher 的连接没有断过（`kb/docs/claude-code-behavior.md` 的 E12）。这两次机器都没有睡眠；睡眠之后只在 dev 组里观察到一次正常，没有测试守着，见 `kb/known-issues.md`「技术验证：机器睡眠后，等待回答的会话只观察到一次正常，没有测试守着」。

## plan mode

`sessions.open` 的 `options.launch.planMode` 决定如何打开会话，首条消息经 `sessions.send` 原样提交。

`planMode` 为 true 时，Dispatcher 用启动参数让 claude 进入 plan mode。首条消息里不加 `/plan ` 前缀：实测通过程序发送这个前缀会得到"此环境不支持 /plan"，会话直接结束。

恢复会话时，每条会话按自己启动时的 `planMode` 恢复：

| 会话 | `planMode` | 会话以什么权限启动 |
|---|---|---|
| 规划会话（勾选 plan mode 启动的） | true | plan mode |
| 执行 plan 的会话 | false | 最大权限 |

执行 plan 是另起的新会话，规划会话随之结束，Dispatcher 重启后也不再自动恢复。它成为旧会话，用户回去接着问时 Server 照常恢复它（`resume`，仍是 plan mode），见 `kb/docs/server-api.md` 的「主会话与旧会话」。修改代码的阶段一律以最大权限运行，见 PRD 5.2。

## 读文件与 worktree

- `fs.read` 接受任意绝对路径，不限制在项目目录内，因为 plan 文件在用户主目录下 claude 自己的目录里。默认最多读 1 MiB，超出的部分截掉并标记 `truncated`。只支持 UTF-8 文本。
- worktree 的三个命令见上面「协议 v8：worktree」。分工是：
  - Dispatcher 只执行 git 和文件复制，报告 git 的事实，不判断该不该合并、该不该回收，不存任何 worktree 的状态。
  - Server 决定什么时候建、查、删，任务分支叫什么，`tmp/` 复制到项目目录的哪里（`preserveTmpTo`），以及要不要连已并入的分支一起删；领先、改动、是否已合并等显示和提醒都由 Server 根据 `worktree.status` 的结果和自己记下的 `baseCommit` 推出。
  - worktree 放在哪个目录默认由 Dispatcher 决定（Server 不了解那台机器的目录结构），创建后在 result 里返回路径，Server 记下它，重建时再原样传回。
- Dispatcher 不串行化这些命令。同一个 Issue 的建、查、删由 Server 按 Issue 排队；Coordinator 的按 worktree 排队；不同 Issue 同时操作同一个仓库时，靠 git 自己的锁。

## 兼容规则

- 设备侧的会话包对 Server 可见的行为变了，也把 `PROTOCOL_VERSION` 加 1（第 5 期 spec D26）：子设备只在版本不一致时自动升级。
- 接收方忽略不认识的字段。因此新增可选字段不需要升版本。例外是 v9 的 `session.start.env`、v11 的 `session.start.claudeRuntime`、v12 的 `session.start.images` 和 v23 的七个启动选项、`session.send.inputId` 与 `session.started.mcpServers`：旧的一方忽略它们不会报错，功能却悄悄失效，所以照样升了版本，见「协议 v9：会话的环境变量」「协议 v11：Claude 运行方式」「协议 v12：附件」「协议 v23：启动会话的选项、输入的 ID、MCP 服务的状态」。
- v25 的 `claudeAuth` 也要求两端的协议版本一致。旧 Dispatcher 忽略该字段会使用设备自身的认证，可能把调用算到另一个账单来源。
- 新增命令或事件、改变已有字段的含义、把可选改成必填、给枚举字段增加取值，需要把 `PROTOCOL_VERSION` 加 1。枚举字段（例如 `session.ended` 的 `reason`）的接收方不容忍不认识的取值，旧版本的一方会把整条消息当作不合协议。版本 2 是因为 `session.ended` 增加了 `shutdown`，版本 3 是因为它增加了 `lost`。
- 新增关闭码、给字符串字段补充已知取值（`ERROR_CODES`、`REQUEST_CANCEL_REASONS`）不需要升版本：接收方本来就要容忍不认识的取值，不认识的关闭码按普通断线处理。

## 两边如何保持一致

Server 和 Dispatcher 都用 TypeScript，都直接引用 `@vibench/protocol`，协议的定义只有一份：

| 内容 | 位置 | 谁用 |
|---|---|---|
| zod 定义 | `packages/protocol/src/` | 两边直接引用，发出和收到的消息都用它校验。 |
| 示例消息 | `packages/protocol/fixtures/valid/`、`invalid/`；设备本地的调用和事件在 `packages/sessions/fixtures/` | 协议包自己的测试；两边的假对端也用它们当脚本。 |
| JSON Schema | `packages/protocol/schema/protocol.schema.json` | 由 zod 定义生成，给非 TypeScript 的工具看。目前没有使用者。不含跨字段的规则（zod 的 `refine`，例如 `sessions.open` 的 v23 启动选项只给 `permissions: 'full'`），两者结论不同时以 zod 为准。 |

修改协议的顺序：先改示例消息和测试，再改 zod 定义，最后运行 `pnpm gen:schema`。

## 相关文件

- `packages/protocol/src/commands.ts`：命令和结果
- `packages/sessions/src/runner-events.ts`、`runner-commands.ts`：设备本地的事件和调用（B10 前在协议包里）
- `packages/protocol/src/messages.ts`：握手、连接参数、关闭码和各种消息的联合
- `packages/protocol/test/protocol.test.ts`：协议的行为测试
- `kb/plans/2026-09-28-mvp-prd.md`：第 3 节是两个模块的职责划分
- `kb/notes/2026-09-28-tech-verification.md`：上面关于 claude 行为的说法的实测依据。打断（包括空闲时打断）、恢复、未登录、后台任务的实测在 `apps/dispatcher/test/sdk-driver.real.test.ts`；追加消息（同一个进程里的第二条消息能接上前文）的实测在 `apps/e2e/test/m1.e2e.test.ts` 的"补充 1"。每条行为由哪个测试守着，见 `kb/docs/claude-code-behavior.md`

## 设备检查与账号（v7）

`agent.inspect` 的结果可带 `account?: { label: string, plan?: string } | null`。只传账号标签和套餐，不传凭据；未知账号用 null。Codex 的 API key 登录可以 authenticated=true 而 account=null。套餐是原始字符串，没有固定枚举。

`device.check` 请求为 `{ masters: [{ deviceId, repos: string[] }] }`，repos 是主设备的绝对仓库路径。masters 只含已授权给这台设备的主设备：未授权或撤销中的主设备不在子设备的 Vibench SSH config 里，ssh 会把别名当主机名去解析，得到像网络故障的错误。结果为 `{ items: [{ id, status, detail? }] }`；status 为 pass、missing、fail、na。时间由 Server 收到结果时记录，不由 Dispatcher 决定就绪状态。

工具项为 git、git_identity、rsync、mise、uv、claude_proxy、remote_login。工具执行及 TCP 探测各限 3 秒，配置 none 的代理返回 na。remote_login 探测本机 22 端口；Linux 上探测 sshd 配置里写的端口（`/etc/ssh/sshd_config` 和 `sshd_config.d/*.conf`，读不了的文件跳过，没写就是 22），有一个连得上就算通过。端口连得上只证明 TCP 可达，不证明 SSH 认证或文件权限可用。Server 每次 welcome 发出后自动运行，单次命令超时为 60 秒；重新检查并发合并，重连废弃旧连接在途结果。

主设备项保留 `master:<deviceId>:ssh` 与 `master:<deviceId>:repo:<absolutePath>`。Server 填入其他项目主设备及其仓库。Dispatcher 使用独立 SSH config 探测 ping，并以 git ls-remote 检查每个仓库；空仓库返回成功也算可读。每个探测限 3 秒。

## 访问授权（v7）

- access.authorize {deviceId, publicKey, roots} 发给主设备，成功返回 {hostKeys}；Server 使用 60 秒超时。Dispatcher 安装闸门二进制（`<根目录>/bin/vibench-dispatcher`）、写 roots 和 git 绝对路径（`<根目录>/ssh-gate/allow.json`）、生成 pre-receive hook，再写 restricted authorized_keys，强制命令是 `<闸门二进制> ssh-gate --device <id> --vibench-home <根目录>`（路径经 shell 单引号转义）。没有 `--vibench-home` 的旧授权行按 `~/.vibench` 找白名单。返回 ssh-keygen 能解析的非 DSA 主机公钥。
- access.revoke {deviceId} 删除精确匹配 vibench:<id> 的授权行；重复撤销安全。
- access.sync {roots} 原子替换允许目录及 git 绝对路径；新增项目及主设备重连同步。
- access.configure {masters:[{deviceId,sshTarget,hostKeys}]} 完整重写子设备 `<根目录>/ssh/config` 和 known_hosts。别名 vibench-<id>，HostKeyAlias 固定身份，StrictHostKeyChecking yes；不用用户的 SSH config。空数组清空 Vibench 别名。

闸门只允许 ping、登记仓库的 upload-pack/receive-pack、只读 rsync。Git 接收强制禁止删除、非快进和当前检出分支写入；hook 只接受 refs/heads/vibench/。Git 无法识别客户端是否写了 -f，只能拒绝实际的非快进更新。此 hook 覆盖仓库自己的接收 hooks。rsync 精确白名单来自 R 的 openrsync/3.5.1 样本；L/k/s、protect-args/secluded-args、写方向及未知组合全部拒绝。单引号/反斜杠分词后按 argv 执行，无 shell 求值；所有源路径按 HOME 展开后 realpath 检查，Git 要求等于 root，rsync 要求位于 root 内。拒绝写入 gate.log。

Server 在发授权前保存 revoking 清理意图，只有成功回执后变 authorized；回执丢失也能在主设备重连时撤销。已有授权重复调用不替换 pinned hostKeys。撤销立即使业务就绪判断失效，离线主设备的清理下次重连执行；authorized_keys 只阻止新连接，不终止已有 SSH 传输。

## 版本预检与自动升级

Server 在当前 hello 结构校验之前读取 JSON 的 kind 和整数 protocolVersion，因此旧结构仍能收到 4426。关闭原因是 `server speaks protocol version <整数>`。只有 hello.dispatcher 带 `downloadFailed`（直连失败 `direct` 或借用失败 `proxy`）且主机上已允许这台设备借用 Claude 代理，才追加 `; claude_proxy allowed`。该字段在版本检查前读取，形式固定，双方共用 `versionMismatchReason` 和 `parseVersionMismatch`。旧设备得到原文，新设备连旧主机时没有许可。预检只接受 `claudeProxy` 的 HTTP(S) origin 或 `none`。写入升级记录前仍校验设备凭据与 id 归属、移除状态；只更新已登记设备，不靠未校验的旧 hello 创建设备。重复 hello 不走升级路径。

自动升级只在 auto_update=true 且运行编译产物时启用。Dispatcher 从自身 server_url 对应的 /dispatcher/download/<平台> 下载（平台名是 Node 的 `platform`-`arch`，名单是 `@vibench/protocol` 的 `DEVICE_PLATFORMS`：`darwin-arm64`、`darwin-x64`、`linux-x64`、`linux-arm64`），响应协议头必须与关闭原因的期望版本相同，SHA-256 必须与内容相同。Server 可以回跳转（稳定版主机上别的平台的程序在 GitHub Release）：版本、协议和 SHA-256 只认 Server 自己那次回答的头，跳转目标给的同名头不算；每一跳都要是 HTTPS（回环地址可以用 HTTP），最多 5 跳。连续 30 秒没有收到数据就算失败。校验后在 execPath 同目录写临时文件、chmod 0700、rename 原子替换；停止持有的 Agent 后以非零退出，launchd（Linux 上是 systemd）再启动。下载、校验或替换失败保留旧产物，state_dir/self-update-backoff.json 限制 10 分钟内不再下载，包括进程重启。例外是这段时间内已直连发布站失败、收到带许可的 4426 且配有 Claude 代理，可以借用一次。源码模式不替换 Bun 可执行文件。

设备首次不匹配记录 upgradeFrom/upgradeSince，后续失败不重置时间；兼容 hello 清除记录。Web 读取时，未启用 autoUpdate 的设备直接呈现 incomplete（需手动更新），启用的设备按 10 分钟边界呈现 upgrading/incomplete，详见 [Server API](server-api.md)。Server 下载头代表 checkout 的版本，因此部署必须同步编译产物；SHA-256 是传输完整性检查，信任仍来自正确的 Server 地址和安全网络。


## 仓库状态与系统说明（v7）

- `repo.status {path, branch?}` 返回 `{currentBranch, head, dirty, branchHead}`；分离 HEAD 时 currentBranch 为 null，空仓库 head 为 null；dirty 是 porcelain 状态中的路径数（重命名只算一项）。指定分支存在时 branchHead 为 `{commit, committedAt}`，否则 null。只读取，不修改仓库。
- `session.start.systemAppend?: string` 是 Server 保存的系统说明快照，独立于 prompt。SessionManager 传给 Driver；Claude 创建/恢复均用 preset append。Codex 仅 thread/start 传 developerInstructions，thread/resume 不传：R 实测新恢复说明不生效，原 thread 会保留首次说明。不把说明降级成用户消息。
