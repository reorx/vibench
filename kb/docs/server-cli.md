---
created: 2026-10-03
updated: 2026-12-29
tags:
  - server
  - debugging
---

# Server 的命令行工具

写给分析 Coordinator、Router 或 Thread、排查一条会话、量 Server 或 Agent 快慢、备份或搬运项目 Issue、准备重跑独立验证的人。命令都在 `apps/server` 里运行，Server 运行时也能用；`session:inspect`、`coordinator:inspect` 和 `project:export` 只读数据库（`as_` 开头的会话另外只读它所在设备的设备库），`project:import` 往库里加 Issue，`session:stop` 经运行中的 Server 停止单条会话，`verification:remove` 默认预览、加 `--apply` 才删除验证，一次性脚本 `src/cli/issue-move.ts` 同样默认预览、加 `--apply` 才把 Issue 挪到另一个项目。数据库默认是 dev 组的 `apps/server/data/dev.sqlite`。

## 停掉一条会话

只结束指定会话的 Agent 进程，保留会话历史和 Issue。它不会结束 Issue，也不停止其他会话或整个 Dispatcher：

```bash
# 在 apps/server 中；--db 优先于 VIBENCH_DB_PATH，默认 data/dev.sqlite
pnpm session:stop <会话 ID> --db <数据库路径>
# live 只在仓库根目录使用这一入口；会写 live，先征得用户同意
vibench stop-session <会话 ID>
```

命令通过运行中 Server 的私有 owner socket 调用停止函数，与「确认通过 / 取消」共用生命周期互斥、忙碌与在线检查和 `sessions.stop` 路径。socket 默认在数据库旁的 `relay/`，自定义部署须提供与 Server 一致的 `VIBENCH_RELAY_STATE_DIR`；Server 会核对数据库真实路径，避免停错环境。不经公开 HTTP，不需要浏览器登录，也不提供离线写库的替代路径。

第 6 期起 Issue 的会话在设备上，照样用这条命令停，检查同上（升级前的会话只读，没有进程可停）。`as_` 开头的会话（`@vibench/sessions` 的，Coordinator 用）也用这条命令停：已经结束的报 `session_ended`，设备离线报 `dispatcher_offline`，否则等到会话真的结束才返回，最多 120 秒（`session_not_stopped`；命令行自己等 135 秒，好让这个结果传得回来）。没有 Issue，所以没有生命周期互斥。

- 会话有活跃回合或后台任务，返回 `issue_busy`，不发送停止。没有 `--interrupt` 或强制选项；先等工作完成。正在启动、待打断、自动恢复或额度恢复也拒绝。
- 找不到 Server、设备离线、Issue 有启动或输入命令在途时拒绝。Side Agent 会话不接受此命令。
- 停止失败、超时或断线时报告错误，不把会话伪装成已结束。超时表示结果未知，进程可能稍后停止；先重新读取会话状态再决定下一步。
- 成功需收到停止结果并已记录进程结束。Dispatcher 返回 `session_not_found` 表示进程已不存在，同样记为停止，作废这条会话的待答请求和未完成回报。已结束且无恢复标记的会话重复停止不会再发命令。

停止会写目标会话的结束状态、相关时间线/事件、请求和回报状态，并推送现有会话事件；不删除历史。仅想删除最新独立验证时无需先手动停止，下面的删除命令会复用同一函数。

## 重跑一次独立验证

### 删除最新一次独立验证

日常撤销最新会话或让 Issue 从头开始，可以直接用 Web 的「删除会话」或「清空会话」，会同步更新其他页面；下面的命令仍用于独立验证的精确预览与重跑。

适用于保留做事会话、去掉最新一次独立验证再重跑。普通自我验证、Code Review 或不是最新的那次验证不能用它删除。

开始前读取 Issue、它的验证（`GET /api/issues/:id/submissions` 里 kind 为 verification 的）和会话，核对 Issue ID、第几次（number）、验证会话 ID、此前做事会话 ID。Issue 必须未结束；目标必须是最新的那次验证，来自最新做事会话中的独立验证，且没有别的会话接续它或不允许解除的范围外引用。额度观测的来源会话引用可以解除，观测本身保留。按 subjectSessionId 收集的 Reporter 与历史 summary 指针指向的辅助会话必须已结束/失败且无活动或恢复标记；同一条只处理一次。

验证主会话可处于以下状态：

- 已结束或失败，且没有活跃回合、后台任务、待打断或自动恢复标记。
- 已交结论、仍为 `running`、`endedAt` 为空且空闲，无待打断、自动恢复或额度恢复记录。预览仅说明会先停止哪条，`--apply` 才联系运行中 Server。
- `interrupted` 且退出时间非空、退出原因 `shutdown/lost`、`autoResume=idle`、没有活动和额度恢复记录：Server 已记录进程退出，不再发停止。此例外只适用于验证主会话，不适用于 side。

仅有页面的 `busy=false` 不足以认定进程退出。停止失败或超时就不删除；若已停止后因其他写入拒绝删除，会话保持停止，重新预览即可，不尝试重新启动它。

### 操作顺序

重跑前保留验证按授权产生的 known-issues 提交，记录被验证仓库准确的 HEAD，并核对应用代码与被验证的那个提交一致。出现其他新增提交、代码或配置变化时，先停下来查清原因。

1. **只读预览**。live 在根目录运行：

   ```bash
   vibench remove-verification <Issue ID> --number <第几次>
   ```

   本地在 `apps/server` 运行 `pnpm verification:remove <Issue ID> --number <第几次> --db <数据库路径>`。`--db` 优先于 `VIBENCH_DB_PATH`。命令只打开已有库，不建库、不迁移，须先部署当前表结构。命令从不停会话，也不要求 Server 在线；预览不写数据或快照。选中的会话（验证会话、它的 Reporter 或总结 side 会话）必须都已经停了：还在运行（空闲也算）、正在启动、有待恢复（额度、恢复中、离线等）或有设备还没收到的命令（消息、回答），预览和删除都整体拒绝（决定 32）。设备已回执但代理仍将输入列为等待送达时，也会整体拒绝，等输入送达且会话结束后再试。上述条件在删除的写事务中重新检查。在设备上的（`as_replica_sync` 里有它）状态读副本。删除时连同代理里的行（副本、命令）一起删，并给设备留一条 `forget` 命令，设备在线时送去忘掉它（和删除会话一样，I31）。升级前的会话只删业务行和 `session_items` 里它的条目。

   没有执行记录的 Issue 无法清理验证。预览会说明原因，不会为清理补建执行记录。

2. **把完整预览交给用户，取得同意**。预览逐行列出表、ID 和简述。要同时说明接下来的两件写操作：删除这一次验证，以及给此前做事会话发消息让它确认开发结果并结束回合。可由协调者转达用户同意，不把仅同意部署当成同意删除或发消息。

   预览区分以下几类，并分别统计删除和置空的行数：

   - `删除`：这一次验证的提交（`submissions`）和它的文件关联（`submission_files`），只属于它的文件（报告、证据、旧的验证方案）、验证会话交的产物版本和已无剩余版本的产物；验证与 Reporter / 历史 summary 辅助会话、条目、事件，以及本 Issue 中通过会话、条目、产物 JSON 引用或这次的 `verification_submitted`（`data.number`）关联的活动。
   - `置空`：`agent_quota` 按设备/Agent/账号/窗口列出，仅把来源 `sessionId` 改为 NULL，保留额度数值、重置时间、观测时间及排序序号；本 Issue 的关注和错误状态列出原值与 NULL。共享额度的显示、过期判断和新观测覆盖照常工作。
   - Issue 状态恢复为 `running` 和对应类别。早先的验证、共享产物的其他版本和此前做事会话保留。

   其他 Issue 的关注/活动引用，其他会话、提交或版本的真实关联（例如验证会话还交过一次产物），仍会拒绝；新出现而未盘点的外键也会拒绝，即使表里暂时没有数据。引用检查失败时保存错误、停止操作并交给维护者处理，不手工删除记录或改写引用。维护者新增引用时更新共享模块 `apps/server/src/domain/removal-references.ts` 的盘点和行为测试。

3. **执行删除**：

   ```bash
   vibench remove-verification <Issue ID> --number <第几次> --apply
   ```

   先在库旁生成 `<数据库>.bak-<UTC 时间>-before-verification-remove` 完整快照并检查 `integrity_check`，再在写锁下重新检查并删除：上面的检查和删除在同一个写事务里，其间没人能开、停会话或给它发消息。删除事务先删除相关 session_report_files、session_reports，再删除这次验证的提交和文件关联、只属于它的文件、验证会话交的产物版本、没有剩余版本的产物，以及验证与 side 会话、条目、事件和相关动态。早先的验证、Code Review、共享产物的旧版本、设备磁盘文件和 Agent 原生记录保留。

   同一事务先解除预览列出的引用，再删除并恢复 Issue 为 `running` 和对应类别，清空关注；末尾 `foreign_key_check` 不干净则连同引用置空一起回滚删除。快照保留。预览之后有别人写过库（`PRAGMA data_version` 变了），快照和预览里都没有那笔写入，拒绝删除，重新运行；活动频繁时可能需要重试。

4. **核对删除结果并刷新页面**。保存输出的快照位置与 `foreign_key_check` 结果，确认目标那次验证及会话已消失、早先的验证和做事会话仍在、Issue 为 running。直接删除不发界面推送，页面必须刷新。不要只凭命令退出码就立即发起下一次验证。

5. **让此前做事会话再次确认开发结果并结束回合**。保持 verificationMode=auto，核对 autoReview 和模型配置，避免意外开启别的环节。按已获同意的内容发消息，让 Agent 核对当前成果、说明开发已完成及本回合是否做了验证，然后结束回合。不要让它调用 handoff 或旧写命令；普通会话的说明现在只列读取命令。

   进程还在时用 `POST /api/sessions/:id/messages`，已结束且 canResume 时用 `/resume`，正文 `{ "text": "已获同意的消息原文" }`；也可在 Web 操作。该动作会运行真实 Agent。正常结束后 Reporter 整理事实，development=done、verification=none 且这一轮接力还没有验证会话时，Server 才开启独立验证。不要从运维终端伪造会话凭据交回报，不复制旧记录充当新结果。

6. **核对新的一次验证**。确认 Reporter 回报已应用，新会话 source=verification、previousSessionId 指向此前做事会话，Agent/Model/Effort 符合配置。验证会话写报告和证据，正常结束后由它的 Reporter 回报；核对新结论、confirmItems、报告和证据，第几次正确且早先的验证仍在。保存会话 ID 和时间，不只看最终 PASS/FAIL。

这一流程来自 独立验证重跑记录（私有归档 2026-11-04-pda-rerun.md） 的实际操作及「待协调者转达用户同意后的两件写操作」。删除或重跑都不需要重启 live Server/Dispatcher。

需要恢复数据库时，先征得用户同意，按 [部署与回滚](deployment.md#回滚) 停止对应环境，用完整快照替换数据库并移开原 WAL/SHM。恢复会丢掉快照之后的其他写入，且不会恢复已经停止的 Agent 进程。

## 检查一条会话

`pnpm session:inspect <会话 ID>`（`apps/server/src/cli/session-inspect.ts`）按会话 ID 读出一条会话的全部内容，用来排查“claude 为什么这样做”。用 `--db <路径>` 或 `VIBENCH_DB_PATH` 换；live 的库是 `~/.vibench/data/vibench.sqlite`，只读查看不用先问（`AGENTS.md`「正式环境」）。

一条会话有几兆字节（每 10 分钟一条的 `system/commands_changed` 就占一大半），所以先看概况，再筛选；默认每个内容块只显示一行。

### 设备上的会话：摘要和 item 在 Server，原生事件在设备上

设备库保留会话结束后 7 天内的原生事件。Claude 图片显示类型和字节数，原图不保存在这里。Codex 的累计 diff 每回合只留最后一份，所以事件序号可能不连续。时间线和 Agent 自己的会话记录不受影响。

`as_` 开头的会话（Coordinator 的 Router 和 Worker，`@vibench/sessions` 的）跑在设备上（第 5 期起）；第 6 期起 Issue 和 Reporter 的会话也是，ID 仍是 `ses_` 开头。命令按 Server 的副本表里有没有这条会话分，不看前缀；Issue 的会话在概况里先列 `sessions` 表的那一行，再列副本的：

- **摘要、`items`**：读 Server 的副本表（`as_replica_sessions`、`as_replica_items`），Server 的库里就有，子设备上的、升级前的旧会话也看得到。
- **`events`、概况里的事件统计、花费**：原生事件只在会话所在设备的设备库 `<state_dir>/sessions.sqlite` 里，Server 不存。命令读它（只读，`openDatabaseReadOnly`）。`--device-db <路径>` 直接指定一个设备库；不给时在这台机器上找：设了 `VIBENCH_HOME` 就只找它的 `dispatcher/*/sessions.sqlite`；没设就看 `--db`，在 `~/.vibench/` 下（live 的库）找 `~/.vibench`，其余找 `~/.vibench.dev`——**不会为了查 dev 的会话去打开 live 的设备库**（live 的 Dispatcher 停着时，读一个 WAL 模式的库会在它旁边留下空的 `-wal`、`-shm`）。找到会话在哪个设备（Server 的 `as_replica_sync`）就只看这台设备的目录（`<设备 id>@…`），升级前的旧会话（`origin = 'legacy'`）不去开任何设备库，直接说明。
- **找不到时明说原因，不当成 0 条事件**。退出码：`session:inspect <id> events` 读不到就退出 1；默认的概况（`summary`）和 `coordinator:inspect` 退出 0，照常打印 Server 副本里有的内容，在事件、花费处写「读不到：<原因>」。原因有：`--device-db` 的路径不存在；你用 `--device-db` 指定的库打不开或没有这条会话（报错点名那个路径，不说「本机」）；这条会话不在设备库（旧会话）或不在本机的设备库（别的设备上）；本机没有设备库（列出找过的目录）；本机的设备库里没有这条会话（列出看过的库，打不开的库连同原因；这几种还带一句提示：升级前的旧会话（`as_replica_sync.origin = 'legacy'`）的事件只在升级前的数据库备份里，别的会话在它所在的设备上，子设备上的要登录那台机器用 `sqlite3 -readonly` 查）；设备库打不开或不是设备库；会话结束超过 7 天，事件已被清掉（写明结束的时间和库的路径）。没结束的会话没有事件算 0 条，不算读不到。
- **`pnpm stack` 的会话**：stack 的设备库在它的临时目录里，不在 `~/.vibench*` 下，不带 `--device-db` 会报读不到（这条会话不在本机的设备库）。路径是 `<stack status 里的临时目录>/vibench-home/dispatcher/dsp_stack/sessions.sqlite`（也可以把 `VIBENCH_HOME` 设成 `<临时目录>/vibench-home`）；同时用 `--db <临时目录>/server.sqlite` 读它的 Server 库。
- 设备标了 `problem` 的事件，原因放在 `--json` 的原样输出里。

```bash
pnpm session:inspect <id>                       # 概况：会话的字段，三种来源各有哪些类型、多少条、多大，调用了哪些工具
pnpm session:inspect <id> items                 # 时间线上的条目（页面显示的内容），通常先看这个
pnpm session:inspect <id> events --main --block text,thinking,tool_use     # 主会话里 claude 说的话和调用的工具
pnpm session:inspect <id> events --tool ExitPlanMode,AskUserQuestion       # 提问和每一版 plan
pnpm session:inspect <id> events --grep '上下文' --exclude system          # 搜索，显示的片段落在命中处
pnpm session:inspect <id> events --seq 709 --full                          # 一条的全文
pnpm session:inspect <id> transcript --type attachment                     # claude 的记录里的附件
```

| 来源 | 内容 | 序号 |
|---|---|---|
| `events` | 原生事件，包括 thinking、子 agent 内部的消息、claude 的系统消息：设备上的会话读设备库（上面）；升级前的 Issue 会话读库里的 `session_events`，这张表在第 6 期的切换（B9）里删了，所以要用 `--db` 指向升级前的备份（`<库文件>.bak-<时间>-before-<…>_issue_sessions_switch`，安装版是升级前的快照），否则说明读不到。 | `seq` |
| `items` | 时间线（设备上的会话读 `as_replica_items`，升级前的读 `session_items`）。工具调用带着输入和结果。会话停下满 7 天的（期限可改）只剩摘要，标「完整输入和输出已到期清理」，会提交代码的命令除外。 | 条目的 id |
| `transcript` | claude 自己的记录，即会话的 `transcriptPath` 指向的文件（用户发过 `/clear` 的是清空后的那份，要找清空前的路径，查设备库的 `events`，其中最早的 `session.started` 报告初始路径）。事件里没有的都在这里：claude 收到的每条消息、Claude Code 附加给它的内容（`attachment/instructions` 是 AGENTS.md 和 memory，`attachment/plan_mode` 是 plan mode 的提示，`attachment/prompt_snapshot` 是系统提示）。 | 行号 |

| 选项 | 作用 |
|---|---|
| `--type a,b`、`--exclude a,b` | 按类型选或排除。claude 的消息的类型是它的 `type` 加 `subtype`（`assistant`、`system/init`），其余是事件名或条目的种类。`system` 选中所有 `system/*`。 |
| `--block a,b` | 只留下这几种内容块：`text`、`thinking`、`tool_use`、`tool_result`、`request`（等用户回答的提问和 plan）、`data`（不是消息的记录的全部字段）。 |
| `--tool a,b` | 只留下这些工具的调用、结果和请求。 |
| `--seq 10-20` | 按序号，也可以写成 `10-`、`10`。 |
| `--grep <正则>` | 只留下命中的块，不分大小写。 |
| `--main`、`--sub` | 只看主会话，或只看子 agent 内部。 |
| `--head n`、`--tail n` | 筛选之后取头几条或尾几条。 |
| `--max n`、`--full` | 每块显示的字数（默认 200），或原样显示全文。 |
| `--json` | 每条按存储的原样输出一行 JSON，接 `jq` 用。 |

thinking 块的内容通常是空的（Claude Code 不把它写出来），claude 的理由要从它说的话和它读了什么去推。

## 导出答题样本和比较 deputy

在 `apps/server` 运行。样本、判断偏好、逐题判断和原始记录都含私人内容。只放在本机的 `tmp/` 下，别提交。导出和预演都不调用模型。

```bash
dir=../../tmp/deputy-eval
pnpm deputy:samples --db data/dev.sqlite --out "$dir"
pnpm deputy:measure --samples "$dir/samples.jsonl" --model opus \
  --prompt "$dir/prompt.txt" --preferences "$dir/preferences.txt" --dry-run
```

### 样本

`deputy:samples` 在同一个只读事务里读取，不迁移。只在指定目录新建 `samples.jsonl`（权限 0600），已有同名文件就停。每行一题，包括未回答和取消的。旧题没有的数据为 `null` 或缺字段。

- `key` 是 `<coordinatorId>#Q<n>`。用 `coordinatorId` 和 `askedEntry` 在原库定位当时的 Thread，读到这次提问为止。文件带提问时间、当时之前的 Decision 和截至提问时最近的两类 guidelines 变更。没有记录的不会拿今天的设置补。项目名和 Coordinator 标题取导出时的值。
- 保留题面、影响、选项和建议、用户选择和填写的话、整组备注、状态、作答人、标注和本题偏好。已有判断保留 `deputy` 全部字段，包括偏好版本、提交前看过的时间、把握和理由。试答从题上取会话，代答从提问记录取会话，`model` 是会话启动时的配置，`prompt` 是会话用的系统提示词版本，`promptBy` 是 `builtin` 或 `user`，早于这两项的库为 `null`。

### 量一次

1. 把要比较的判断说明放到 `prompt.txt`，可以直接用「autopilot 和工作时段」窗口里复制出来的文字。`{{rate}}` 用 `--rate <0 到 100 的整数>` 填，默认 75。命令取 `Answer with answer_questions` 之前的部分，改用离线的 JSON 输出说明。要插入判断偏好，可在模板里单独放 `{{preferences}}`，没有占位符时按系统提示词的位置插入，未找到该位置就接在说明后面。偏好原文另放 `preferences.txt`，不带偏好时给空文件。
2. 样本目录的 `tuned.keys` 每行写一个用来调过词的题键。有偏好时必须提供 `preferences.txt.keys`，同样每行一题，写全各条偏好的来源。确认没有来源题才能给空清单。命令排除两份清单里的题和能从题上匹配到原文的偏好来源题。来源不明时，换用无偏好组或排除所有可能的来源。用 `--only <清单>` 限定候选，格式相同，仍执行排除。只量用户亲答的题，跳过已看过判断、试答带了本题偏好和有代答记录的题，所以只剩关着 Autopilot 时问的。开着时好判断的已经代答，留给用户的偏难，拿来算会偏低。
3. 上面的 `--dry-run` 只报题数、调用数和预计美元数。默认按历史 Opus 每次约 0.033 美元折算，换模型或输入长度后用 `--unit-usd` 指定估计单价。确认额度后去掉 `--dry-run` 才调用本机 Claude Code。可选 `--jobs 1`（1 到 8）、`--max-usd <金额>`（预计超额不跑，分批核对已报费用，余款分给当批的命令行预算）。账单以服务方为准。
4. 一次一题，使用指定 Claude 模型和 high，关闭工具和会话持久化。只给判断说明、偏好、提问前的 Decision 选择、项目名和题面，不给用户答案、标注和旧判断。沿用旧复核的长度上限，影响 400 字、选项说明 200 字。可加 `--compare-instead` 对同一批题再测一次，额外允许用 `instead` 写出偏好明说的另一项和依据。说明紧跟偏好，没有偏好时两组输入完全相同。这个开关只改离线输出要求。
5. 结果在样本旁新建的 `measure-<时间戳>/`，或用 `--out <新目录>` 指定。逐题结果写 `results.jsonl`，调用失败或判断格式不符就停止，已保存的保留。全跑完才写 `result.md`，列出每档代答数、分歧数和另计数，也列出写了 `instead` 的题数和其中用户没选建议项的题数。按页面同一套 `settle` 和分歧口径，统计整批，页面只取最近 100 道盲答。
6. 要复核保护题，加 `--labels <JSON 文件>`。键为题键，值为标记数组。发布题分 `named`（点名等本人）、`other`（其余明确发布）、`unclear`（边界不明），另有 `pay`（花钱）和 `unrecoverable`（不可恢复删除）。同题多标只占一道保护题，判成 `easy` 或 `dev` 算提前放行。没有标记显示「无样本」。

## 回顾一个 Coordinator

`pnpm coordinator:inspect`（`apps/server/src/cli/coordinator-inspect.ts`）把一个 Coordinator 整体读出来：各 role 现在的模型（没单独设的写「跟着 Worker」；这是现在的快照，不是已开会话的）、Router 和每个 Worker 的会话与花费、batch 与尝试、Question、请用户审阅过或用户提过意见的文件、验收页和 plan 页（几份、各项的结论）、Task、Decision，以及按时间的流转。只读，Server 运行时也能用；ID 或页面地址都行。回顾的做法和记录在 `kb/reviews/coordinator/README.md`。

```bash
pnpm coordinator:inspect                                   # 最近的 Coordinator
pnpm coordinator:inspect <ID 或页面地址>                    # 概况，末尾是「值得看的」和接着看的命令
pnpm coordinator:inspect <ID> thread                       # 全部记录和原文
pnpm coordinator:inspect <ID> thread --short               # 保留每条记录，缩短长内容
pnpm coordinator:inspect <ID> thread --seq 20-30           # 第 20 至 30 条，含两端。20- 读到最后，20 只读一条
pnpm coordinator:inspect <ID> thread --who <Worker 名字>    # 发自、发往或关联这个 Worker，可叠加 --seq 和 --short
pnpm coordinator:inspect <ID> flow                         # 按时间：batch 建成、尝试起止、Worker 会话起止、每条 entry
pnpm coordinator:inspect <ID> flow --who <Worker 名字>      # 只看和一个 Worker 有关的
pnpm coordinator:inspect <ID> flow --seq 20-30 --full      # 几条 entry 的全文
pnpm coordinator:inspect <ID> --json                       # 读到的全部，给脚本或 agent
```

Router 和 Worker 都是 `as_` 会话，所以每条会话的花费和「最后一个回合没跑完」要读设备库：同样的 `--device-db <路径>`（不给就在本机找，规则同上）。读不到时那条会话的花费显示未知（`-`，`--json` 里 `cost: null` 加 `costNote`），概况在合计下面按原因分组写「花费读不到（Router #1、reader #1）：<原因>」，合计明确排除这些会话。会话结束超过 7 天且原生事件已清理时，Claude 的费用也无法再从设备库读取。「接着看」里给出的命令也带着 `--device-db`。

分析时先看概况，再用 `thread --short` 找到相关编号，去掉 `--short` 用 `thread --seq a-b` 分段读全文。需要看某条会话内部的步骤，再用概况末尾的 `pnpm session:inspect <会话 ID> items`。每一步查 live 都加 `--db ~/.vibench/data/vibench.sqlite`。旧库缺的新列按空值读，不执行迁移。

每条从编号和本机时间开始，缩进行延续上一条。`── batch` 行列出 Router 每次尝试接收的编号，筛选时保留相关批次。`@名字` 表示 Worker，无署名的调用来自 Router，`→` 后是返回值，`rejected:` 后是拒绝原因。库里没有保存 read、list 和 read_status 的返回正文。输出含接管期间的 `[private]` 私聊和设备上的附件路径，分享前先检查。末尾的 ` …` 和 `chars omitted` 标出缩短处。全文估计超过 5 万 token 时只在标准错误提示。需要逐条 JSON 用 `flow --json`。

flow 里 `→B3` 是这条 entry 进了第 3 个 batch，`B3.1` 是 Router 在第 3 个 batch 的第 1 次尝试里产生的；没有标记的是 Worker 自己的调用（如 `create_task`），不送 Router。

每条会话的花费取设备库里 Claude 最后一次报告的有效累计值 `total_cost_usd`（有限且非负），合计时每条会话只算一次。恢复后累计值可能接着增加，也可能回落，两种情况都取最后一次报告。若旧版 Claude 恢复时真的从零开始，重启前的花费会漏算。最后一个回合中途被停、还没有报告时，概况会标出来，不估算这部分花费。Codex 的会话没有花费。

流转里一条组回答列出每题的内容，`skipped` 显示「没回答」。同一条组回答里的题号算作一次送达。旧历史中同一个 batch 提出的问题若分批回答，仍会出现在「值得看的」。

## 量 Server 的读取

`pnpm perf:bench` 用真实的服务代码在 live 库的副本上量各个读取和每秒的例行检查，机器空闲时约半分钟，很忙时要几分钟。改读取、索引或例行检查，前后各量一次来对比。

```bash
pnpm perf:bench                                     # 全部
pnpm perf:bench --only 再刷新                        # 最大的 Coordinator 没有新内容、刚有 Worker 交回
pnpm perf:bench --only deck                         # 只量名字里带这段文字的
pnpm perf:bench --grow 3                            # 同一份数据，原样和放大后各量一次
pnpm perf:bench --sql 'coordinators/:id (big)'      # 再列出最贵的 15 条语句
pnpm perf:bench --against /Users/me/Code/vibench    # 和另一个 checkout 比：同一份副本，交替各跑 3 次
pnpm perf:bench --make-copy /tmp/base.sqlite        # 只做一份副本，之后用 --copy 反复量同一份数据
pnpm perf:bench --save /tmp/before.json             # 新建读数文件，不覆盖已有文件
pnpm perf:bench --compare /tmp/before.json --save /tmp/after.json  # 只想比较可以省去 --save 和它的路径
```

`--save` 只存固定的项目标签、样本的 Worker 和记录数、每轮查询次数和行数（所有语句合计）、第一次读的 MB 和 CPU 毫秒中位数，不含 ID、SQL 或用户内容。`--compare` 按同名项目列前后值，另列新增和缺少的项目。增加至少 30% 的列在摘要里，CPU 和 `tick coordinators + clocks` 的首次读盘量波动大，只供参考。缺读数时不比较该指标。两项都能配合 `--only`、`--copy`，不能配合 `--against` 或 `--make-copy`。加 `--json` 时，比较输出 `summary` 和 `details`，仅保存则输出保存的内容。

- **数据变多时**：`--grow 3` 在另一个临时副本里把 big 的条目、Task、会话和问题扩到三倍，Worker 数和其他 Coordinator 不变。复制会话记录，不复制会话里的消息，也不改写正文中提到的编号。原样和放大后各量一次，查询、行数和中位用时达到两倍就标 `*`，CPU 只列数。没有打开的 Coordinator 就跳过放大。可换成其他至少为 2 的整数，不能和 `--make-copy`、`--against` 同用。`--save`、`--compare` 仍只用原样读数，`--json` 另给出 `growth` 和 `growthDetails`。
- **看哪个数**：先看「查询」（执行了几条语句）和「SQL 种数」，它们不受机器忙闲影响。次数远多于种数，就是在逐个读。毫秒数在忙的机器上能差一半，要下结论就用 `--against`，看「后/前」。
- 「第一次读 MB」在单独的新克隆上只量一次，从磁盘实际读入的字节数除以一百万，不含启动和迁移。CPU 和耗时仍在热身后量。macOS 以外这列显示 `-`，`--against` 对比的两边都有读数才列出。
- 「再刷新一次」两行的「第一次读 MB」指 Server 已记住上一次的结果、SQLite 和系统还没读过这个克隆时的读盘量。第一次刷新在另一份相同的副本上取数。第二行在每次计时前把最近一次 Worker 交回追加到临时副本，写入本身不计入查询数和耗时。没有交回记录时省略这行。
- `big`、`mid`、`small` 是打开着的 Coordinator 里 Worker 最多的、第三多的和最少的。`tick coordinators + clocks` 每轮把时钟拨快一分钟，让每 5 秒一次的那组时钟也跑。
- 没有设备连着，会话都算离线。多数项直接调服务层的函数，不含鉴权和网络；`HTTP` 开头的几项经真实的端口请求，两样都含，还含读响应的开销。
- `--db` 换一个库，默认 live。`--rounds` 改轮数，`--json` 输出全部读数和语句。
- **副本**：源库只读，Server 开着也能做。用 APFS 克隆，不占空间；登录、通行密钥、推送订阅、API Key 等凭据当场删掉；命令结束或按 Ctrl-C 就删副本，被强杀时由下一次运行删。`--make-copy` 做的那份要自己删，里面是真实数据，不要提交。
- 全机同一时间只跑一个，后来的排队等。`--against` 从头到尾占着，机器忙时先用 `--only` 和 `--rounds` 缩小范围。
- `--against` 任一边的 Server 报错就停下，写出是哪个 checkout 和最先的报错，不给读数。常见原因是旧版本不认识副本里的新表结构，缺了列的检查没做完，显得更快。

## 看 Server 的日志

先用安装版的 `vibench perf` 看哪些指标没达到目标，`vibench perf report` 生成离线网页。时段、慢操作分段和版本对比见[性能排查](performance.md)。

`pnpm perf:log` 统计安装版 Server 的日志（`~/.vibench/logs/server.log*`，只读）：每个接口的次数、p50、p95、p99、最长和总耗时，以及主线程停顿的次数、长短和是谁造成的。发布前后各看一次，用 `--since` 分开。

```bash
pnpm perf:log                                       # 现有日志的全部时间
pnpm perf:log --since 2026-12-22T14:00              # 本地时间，另有 --until
pnpm perf:log --all --json                          # 全部接口；给脚本用
```

日志每满 10 MB 换一个文件、留 4 个（含正在写的），更早的已经没有了。能回看多久看用量：2026-12-23 约 34 小时，写满一个要 6 到 15 小时。要和以后对比，就在那段时间结束后半天内量，或先把 `server.log*` 复制到别的目录，以后用 `--logs <目录>` 读。推送通道（`…/stream`）一开几小时，不算在内。

### 本机性能记录

安装版另写 `~/.vibench/logs/perf/`，随安装根目录移动。dev、测试和 `pnpm stack` 默认关闭，需要时给 Server 单独设置 `VIBENCH_PERF_DIR` 指向临时目录。文件按 UTC 日分开，保留 30 天，Server 和网页合计最多 150 MB。写失败只警告一次，停止写记录，请求照常处理。`perf:log` 仍只读原有日志。

- `server-minutes-日期.jsonl` 记每分钟的次数、耗时、报错及同类操作总次数、内存和最费时的五种 SQL。查文件时返回「不存在」或「不是文件」只算一次查询。
- `server-slow-日期.jsonl` 记 300 毫秒以上的操作、短操作每种每小时最慢的一次、中断和停顿。Server 每次停顿达到 400 毫秒就写一条 `stall`，250–399 毫秒每分钟只留最长的一次。当天已写满 10 MB 后只保留至少一秒的明细，400–999 毫秒的 Server 停顿改写 `stallHit`，只计次数。总时长仍从分钟记录读取。上传的 `receive` 从隧道第一块正文算起，`save` 是保存，`device` 是等设备，`gzip` 是压缩，`send` 是发送，其余时间归 `handle`。只相加最外层各段。`blocked` 表示同时发生的主线程占用，不重复相加。`cut` 表示中途断开。
- 记录只留在本机。路由使用模板，SQL 不含绑定值。登录和配对的回答没有计时头。其他登录后的网页请求可以从 `Server-Timing` 读各段毫秒数，发出头之后的用时只能在本机记录里看到。

性能文件按事件的 UTC 日期存放。分钟取开始时间，操作取开始或收到命令的时间，停顿取发现时间。系统时间用于对照日志和页面，耗时按单调时钟计算。匹配被占时段与长停顿时，先确认是同一记录器（`clock`），再比较单调时钟读数（`mono`），避免把跨睡眠或校时的两个时段误配。Server 分钟里的 `allStalls400` 表示已按新规则记录。

### 停顿的一行

Server 只有一条主线程，读库是同步的，一件事没做完，其他请求、推送和工具调用都等着。定时器每 100 毫秒看一次自己有没有准时，晚了 250 毫秒以上就记一行（`packages/perf/src/stalls.ts`）。

```json
{"message":"main thread stalled","ms":812,"cpuMs":790,"diskReadMb":8.2,"coreWaitMs":3,"pageReads":0,"load":4.2,"work":[{"name":"GET /api/coordinators/:id","ms":640,"count":2},{"name":"tick coordinators","ms":151,"count":1}],"unnamedMs":21,"open":["mcp submit_artifact"]}
```

- `ms` 是停了多久。`work` 是这段时间里做完的事，最长的在前；里层另有名字的事单独列，不重复算进外层。
- 名字有这几类：请求（方法加路由）、`tick …`（每秒检查的四项）、`frame …`（设备送来的帧）、`mcp …`（Agent 调的工具）、`push …`（推送）、`purge Artifacts`。都不带 ID 和正文。
- `cpuMs` 是进程花在计算上的毫秒数。远小于 `ms` 时，先看 `diskReadMb`（从磁盘读了多少 MB，命中系统缓存的不算）和 `coreWaitMs`（各线程可以运行、却还没分到 CPU 的毫秒数之和）。前者大，查谁读了这么多数据和当时的磁盘速度。后者大，查谁在争用 CPU。两个数都算整个进程，不能当作主线程独自的耗时。`pageReads` 只数换页造成的重大缺页，普通读盘时可能是 0。`load` 是一分钟平均负载，单凭它分不清在等什么。
- `perf:log` 另列 1 秒以上的次数和每小时次数。最长的几次里带读盘和等 CPU 的读数。旧版本没有这两项，macOS 以外或读不到计数时记为 `null`，汇总时略去。
- `unnamedMs` 是没有名字的时间，其中最多 100 毫秒是停顿之前的空闲。经常很大，就给缺的那件事加名字：同步的用 `stalls.run(名字, …)`，中间会等待的用 `stalls.begin(名字)`。
- `open` 是开始了还没做完的事：多半在等设备，也可能就是它在中途占着主线程（这时 `unnamedMs` 也大）。

`perf:log` 给出两种主线程停顿统计。比较前后版本时，两边要用同一种算法。

- **Server 直接记录的停顿**。`vibench perf` 和报告的目标表用这一项。把至少 400 毫秒的主线程停顿次数除以记录覆盖的小时数，即使没有请求在等待也算。核对旧日志时看 `perf:log` 的「Server 自己记的」。
- **从请求的时间推断**。日志中断 0.7 至 40 秒后，检查紧接着 80 毫秒内的前 40 行。只要有请求耗时至少 400 毫秒，这段空白就算一次。它会漏掉没有请求等待的停顿，也无法确定是谁造成的。比较没有直接记录的旧版与新版时，两边都用这一项。两种算法的差值不能用来判断性能变化。

### 请求的一行

本机和局域网入口是 `web`，经中转或直连隧道来的是 `tunnel`，`access` 都是「方法 路径 状态 用时」，不含查询参数。隧道的行只写路由，不写 ID，另有：

```json
{"message":"tunnel","access":"GET /api/coordinators/:id 200 913ms","handleMs":154,"gzipMs":11,"bytes":98304}
```

- `access` 里的用时从收到请求算到最后一段交给通道。`handleMs` 是接口算出响应的时间，`gzipMs` 是读出正文并压缩，剩下的是在等手机收：正文要对方给了额度才继续发。
- `bytes` 是发出的正文大小，压缩过的算压缩后的。`cut` 表示没发完就断了或被取消。隧道里有请求正文时，`received` 是主机实际收到的正文字节数。
- `tunnel closed` 记通道持续的毫秒数 `durationMs` 和 `reason`，如 `peer_closed`（对端关闭）、`pong_timeout`、`send_stalled`、`send_failed` 或协议错误码。不记通道标识和内容。
- 状态是 `-`、路由是 `(no route)`：请求没到接口就被拒绝了。

## 量 Agent 的快慢

`pnpm agent:latency` 从已有的记录里量 Agent 多久开始干活、Router 多久派出活、Dispatcher 重启多久连上、工具跑多久。改启动、派工或重启之前和之后各量一次。

```bash
pnpm agent:latency                                      # live 的全部记录，约半分钟
pnpm agent:latency --since 2026-12-22T14:00             # 只量这之后开始的，--until 是到什么时候为止
pnpm agent:latency --since 2026-12-22 --json            # 全部读数，单位毫秒
```

全程只读，Server 和 Dispatcher 开着也能跑。输出只有数字、Agent、工具名和 ID。时间不带时区就是本机时间。默认读 live，`--db`、`--device-db`、`--log`、`--transcripts` 分别换 Server 库、设备库、`dispatcher.log` 和 Claude、Pi 的会话记录目录（默认按设备库里记的路径）。只量得到这台机器上的会话。

**从入队到第一段输出**，每一行是一种会话、一种 Agent、一种情况。「次数」是输入的条数，某一格的条数不同时写在格子里。

| 列 | 从哪到哪 |
|---|---|
| 入队 → 就绪 | 设备收下输入，到把它交给 Agent 进程。新会话和恢复主要是启动进程，Dispatcher 正在重启时也算在里面 |
| 就绪 → 发出请求 | Claude 取这条输入之后的第一行 `api-request`，包括等 MCP 服务的时间。Pi 只量新会话，从交给进程到 Pi 首次调用 `before_provider_request`，旧会话没有标记就留空 |
| 请求 → 第一段输出 | 到这个请求的第一段回答写完，含思考。这是模型的时间 |
| 入队 → 第一段输出 | 合计。Codex 和 agy 算到第一段文字或第一次工具调用，不含看不到的思考，所以不和 Claude 比 |

- **四种情况**：「新会话」是会话的第一条输入，「恢复」是要重新启动进程的，「进行中」是进程还在。「空闲」是 Agent 在等输入，「正忙」是它还在做上一件事，那时的等待是在等手上这一步做完，不是 Vibench 慢。
- **「没有数据」**：记录里没有这个时刻，不推算。Codex 和 agy 不记请求。Claude 的工具从 2.1.354 起才记开始时间（`call-started`），更早的只计次数。
- **Router 派工**从一批建好算起。「新 Task 的第一个 Worker」只算同一批里建 Task 又为它开 Worker 的，一步开的（Thread 仍存 `new_task`）和分两步的都算，「建好 Task → 开 Worker」是分两步时多出来的那一趟。
- 「写 open_worker 的参数」取上述每批第一个新 Task 的 Worker 在 Claude 记录中的 `toolInputStreamMs`。转义按整条回答估算，中文至少 200 字且占四成以上时，用输出 token 减思考 token，除以工具参数和文字的总字数，达到 1.6 算转义。分母只含能判定的回答。`--json` 的 `router.writeArgs` 是毫秒分布，`router.escapes` 是 `escaped` 和 `total`，没有数据时相应字段为 `null`。
- **Dispatcher** 从日志的 `starting` 量到第一次 `connected`，含等 Server 起来的时间，断线重连不算。
- **工具**从 `call-started` 量到结果写进会话记录，含钩子。
- 偶尔有很长的读数，先看 p50、p90。次数少于 30 时 p95 就是最长的一两次，不要拿来下结论。

## 对照 Issue 的显示结果

在 `apps/server` 运行 `pnpm issue:display-export --db <库> --out <目录> --now <带时区的 ISO 时间>`。命令只读现有结构的库，不执行迁移。用同一个时间固定 Workbench 最近 14 天的范围。`wire.json` 保存接口视图，`display.json` 保存用于比对的字段，包括 Issue 和执行各自的结束时间、看板类别和整份视图的版本。

## 导出一个项目的 Issue

跨项目移动、项目导出、开发库整库复制和项目同步都无法保留 Coordinator 的历史关联。只要选中的 Issue 有关联，即使 Coordinator 已结束，也会在写入前拒绝整批操作并报告相关 ID。复制、同步和 JSON 导入还会检查目标库中同 ID 的 Issue。JSON 自带 Coordinator 关联时也会拒绝导入。

`pnpm project:export <项目名>`（`apps/server/src/cli/dev-to-live.ts` 的 `export`）把一个项目和它的 Issue 写成 JSON 文件，用来备份。

```bash
pnpm project:export vibench                         # 写到 apps/server/data/exports/vibench/<UTC 时间>/，例如 20260930T155730Z
pnpm project:export vibench --out ~/backup/vibench  # 写到指定的文件夹
pnpm project:export vibench --from <数据库文件>       # 换一个数据库，默认 apps/server/data/dev.sqlite
```

| 文件 | 内容 |
|---|---|
| `project.json` | `formatVersion`（当前为 2）、`exportedAt`（导出的时间）、`project`（项目的字段）、`issues`（这次导出的 Issue 的 id，按创建的先后）。 |
| `issues/<Issue 的 id>.json` | 顶层是 Issue 本身的字段，`run` 存执行字段，`categoryId` 和 `categoryType` 记录所在列及其类型，`dependsOn` 列出依赖的 Issue 的 id。 |

`formatVersion` 只写在 `project.json` 中。每个 Issue 文件保留 `issues` 和 `issue_runs` 的数据库字段，类别信息放在顶层，不含 HTTP 视图的 `board`、`revision`。不导出附件、会话、时间线、plan 或产物。`apps/server/data/exports/` 不进仓库。写到一个已有的文件夹时，同名的文件被覆盖，别的文件不动：数据库里已经删掉的 Issue 上次导出的文件还在，这次导出了哪些看 `project.json` 的 `issues`。

`import-json` 也能读取没有 `formatVersion` 的旧导出，旧格式的 `status` 和 `extraRequirements` 从顶层取，版本 2 从 `run` 取。没有执行记录时版本 2 导出 `run: null`，导入后仍没有执行记录，标题原样保留。导入时按原执行状态给非草稿的标题加前缀。其他版本号会报错。

同一个文件里的 `import`、`sync` 两个子命令直接读 dev 库，要求源库已有拆表后的结构。复制一个 Issue 涉及 `issues`、`issue_runs`、`kanban_placements`、`issue_revisions` 四张表。命令由 `vibench import-dev --from <dev 数据库>`、`vibench sync-dev --from <dev 数据库>` 调用，见 `kb/docs/deployment.md`「命令」。它们改的是用户真实在用的数据，要用时先问用户。

源 Issue 没有执行记录时只复制其余三张表的行。如果目标库同 ID 的 Issue 已有执行记录，命令拒绝覆盖并回滚。

新业务库使用 `vibench import-dev --from <dev 数据库> --fresh-data --device-id <在线 live 设备 id>`：要求目标没有项目、有原 live 账号和在线设备；不复制 dev 账号或设备记录，项目绑定给指定设备。执行状态为 `draft`、`done` 或 `cancelled` 时保留，其他执行转为 Backlog 草稿，清空错误、待合并和主分支释放与重新持有的标记。Issue 本身的状态、用户文本、Agent 默认配置和依赖保留。不复制登录、Agent 会话、时间线或 plan 版本，不启动 Issue；已打开页面要刷新。源库只读，不执行迁移。没有这些参数时仍沿用原 import/sync 语义。

## 把导出的 Issue 加进一个项目

`pnpm project:import <导出的文件夹>`（同一个文件的 `import-json`）读回上面导出的文件夹，把里面的 Issue 作为新草稿加进一个项目，用来把一个环境里写下的 Issue 搬到另一个环境。往 live 导入用 `vibench import-issues <导出的文件夹>`，参数相同，写的是 live 的库（`kb/docs/deployment.md`「命令」）。

```bash
pnpm project:import data/exports/vibench/20261104T060000Z                    # 加进 dev 库里同名的项目
pnpm project:import <文件夹> --project demo                                    # 加进另一个项目
pnpm project:import <文件夹> --to <数据库文件>                                  # 换一个数据库，默认 apps/server/data/dev.sqlite
```

- **只增加**：不删、不改项目里已有的 Issue。项目里已经有标题（加上状态前缀之后的）和描述都相同的 Issue 时跳过这一个，所以同一份导出重复导入不会多出来；描述改过的算新的，照样加。
- **只带问题描述**：每个 Issue 只带过来标题、描述和额外验收要求，原样不改（额外验收要求是空白的当作没有）；原来不是草稿的，标题前加上原来的状态，例如 `[cancelled] 把 planner 变成 issue 的一个阶段。`、`[done] …`，免得把做完或取消了的当成新的活。其余都和在页面上新建一个草稿时的默认值一样：新的 id，草稿，在 Backlog 列，Claude `opus`（最新的 Opus）、不指定思考强度，不用 plan mode，在主分支上做，不指定设备（跟项目的设备），完成后自动验证、不做 Code Review，Claude 运行方式跟账号。依赖、状态、Agent 选择、工作区、设备、会话都不带。每个新草稿记一条「创建」的动态。
- **顺序**：按导出的先后加，第一个的创建时间是导入的时刻，后面每个晚 1 毫秒，所以在看板上按原来的先后排在最前面。
- **目标项目**默认是导出的项目同名的那个，`--project` 换一个。没有这个项目时报错，不建项目。
- **全部或者都不**：有一个 Issue 没有标题、`project.json` 列了的文件不在，整批都不写。只读 `project.json` 列的 Issue，文件夹里上次导出留下的旧文件不读。
- 目标库的 Server 可以开着。行是绕过 Server 写进库的，开着的页面要刷新才看到。

## 把 Issue 挪到另一个项目

一次性脚本，不进 `vibench` 命令行和 API：Issue 建错了项目时把它整个挪过去（2026-11-19 为 桌面 App 项目 #5 写的）。在 `apps/server` 里运行，不加 `--apply` 只读预览；写 live 先经用户同意。

```bash
mise exec -- bun src/cli/issue-move.ts <Issue ID> --to <项目名或 ID> --db <数据库路径>            # 预览
mise exec -- bun src/cli/issue-move.ts <Issue ID> --to <项目名或 ID> --db <数据库路径> --apply    # 先在库旁写快照 *.bak-<时间>-before-issue-move
```

- **改的**：Issue 的项目、序号（目标项目的下一个，原项目的号不复用）、类别（目标项目里同 `type` 的第一个）。有执行记录才改 `taskBranch`，还占着原项目主分支的就放开（记 `main_released { by: 'user' }`）。预览显示执行记录数，移动前后维持 0 条或 1 条。留一条用户评论写明从哪个项目、哪个序号挪来，之后的会话会按会话说明读到它。
- **不动会话**：`cwd` 和记录文件是 Agent 实际在哪里跑的事实，恢复旧会话还在原目录找记录。接着做最好新建会话，它在目标项目的目录里跑，按目标项目的主分支排队。
- **拒绝**：会话在运行或等着自动恢复（`idle` 以外的 `autoResume`、额度恢复）、在排队、有 worktree、有依赖、目标项目在另一台设备。
- 用普通 SQL 写，不迁移、不经 Server，比安装版新的 checkout 也能用；开着的页面刷新才看到。

## 核对会话模型

先用 `GET /api/sessions/:id` 读取 `agent`、`model`、`effort` 配置快照和 `observedModel`，再对照原生事件或会话记录。配置被接受不代表实际模型已运行；`pnpm stack --model` 的进程环境回退值也不能代替原生证据。执行会话通过 `previousSessionId` 关联规划会话，通过 Plan 版本的 `executionSessionId` 确认执行的是哪一版。历史未知值为 null，不用当前 Issue 默认值推算。
