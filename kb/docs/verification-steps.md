---
created: 2026-11-11
updated: 2026-12-22
tags:
  - verification
  - walkthrough
  - e2e
---

# 验证走查的各步

写给写 plan 时挑走查步骤的人，和照着操作的人（包括 agent）。验证的规则在 `kb/docs/verification.md`，`pnpm stack` 的子命令在 `kb/docs/stack.md`，页面上各状态的含义以 `kb/docs/server-api.md` 为准。

每步写**做**、**看到**、**核对**，编号 ①② 一一对应。核对不靠页面和 Agent 的自述：claude 收到了什么看它的会话记录（`check-transcripts`，各项 OK 才算），仓库看 git。「…」表示页面文字后面还有。

## 两套界面的入口

登录后从 `/` 进入 Coordinator。桌面显示 Deck，手机显示 Coordinator 列表。下文的设备、项目列表、Issue、Workbench 和 herdr 操作从菜单的「Signal Box 旧版」进入。切回时用菜单「Coordinator 新版」。

检查导航时分别用手机和桌面宽度。打开旧书签后核对查询、锚点和后退。两边各进账号和连接页，再退出登录并重新登录，确认回到同一边的首页。桌面钉住一个 Issue 草稿，切到新版后看不到，切回后仍能接着写。点 Issue 和 herdr 通知应进 Signal Box，点 Coordinator 通知应进新版。

## 每一步覆盖哪些行为

写 plan 时用这张表挑步骤；只挑几步时写明前面的项目和 Issue 怎么准备。完整走查按编号顺序做。

| 步骤 | 覆盖的行为 |
|---|---|
| 1. 登录 | 登录、设备在线与 Claude 版本 |
| 2. 添加非 git 目录 | 添加结果、改动记录和恢复限制 |
| 3. 添加 git 仓库 | 项目创建、路径与分支 |
| 3A. 非 git 项目 | Coordinator、Worker、工作报告、四个启动入口和 git init 后恢复 |
| 4. 创建 Issue | 三种初始会话、快照、首条与预览、设计会话的产物 |
| 5. 回合进行中 | 消息与工具状态、配置与实际模型 |
| 6. 回合结束 | 整理中到最终关注、只推一次、首条逐字一致 |
| 7. 追加消息 | 送达、原样发送、整理中追加作废旧整理 |
| 8. 打断 | 工具未完成、打断记录、操作区恢复 |
| 9. 工作中重启 Dispatcher | 自动恢复；Reporter 失败的原因、重新回报 |
| 10. 空闲重启与再次中断 | 暂停连接、带消息恢复、5 分钟内只自动恢复一次 |
| 11. 未登录时启动 | 认证预检、保留草稿、不创建会话 |
| 12. 恢复认证后启动 | 原草稿启动、首条与模型 / effort 快照 |
| 13. 推送通道断线 | 心跳超时提示、重连、Dispatcher 不受影响 |
| 14. 回答提问 | 单选 / 多选、部分回答、自己输入保留、整体想法 |
| 15. 审阅与执行 plan | 批注、版本切换、发回、执行配置与执行提示词 |
| 15B. 不用 plan mode 的规划 | Reporter 交 plan、发回是普通消息、执行版本快照 |
| 15C. 修订 plan mode 交的 plan | 下载保存版本、Reporter 交新版、原来源文件不变 |
| 16. 待审阅时重启 Dispatcher | plan 与未发批注保留、带批注恢复、执行 |
| 17. 提问时强制结束 Dispatcher | 卡片保留、带回答恢复 |
| 18. 工作时强制结束 Server | 页面断线与补齐、重启后回答 |
| 19. 重放 vocalflow #1 | 真人项待你确认、不重复验证、证据与产物分开 |
| 双 Agent 选择走查 | Claude / Codex 选择、跨 Agent 执行、快照与实际模型 |
| 模板走查 | 规划、设计、验证、Code Review 模板的预填与回报，`submission` 与 `record` |
| herdr 三节 | herdr skill 隐藏与手动调用、Agent 列表与提醒、接管终端 |
| worktree 合并（To Merge） | 无冲突、有冲突、中途合并、同时合并、git 与 Agent 说法不一致 |
| worktree rebase 与快进 | 打开时查看、落后提示、等 plan 审阅时快进、rebase 会话与 baseCommit、观测过旧时改开 Rebase、工作中与 To Merge 不给 |
| 主分支占用与改成 worktree | 持有者列表、改成 worktree 执行、仍然执行 |
| 排队与自动合并 | 持有到验证通过或释放、排队与自动准入、改代码开关、释放与重新占用、取消排队与立即开始、自动合并排队 |
| [设置向导](#设置向导) | 第一次登录自动进来、七步走到底、写 `coordinator.yaml`（新建和已有不变）、没登录时不能继续、第一个 Coordinator 干完活问要不要改配置、最后一步安装 App、完成后入口消失 |
| plan 跟着 Issue 走 | 默认会话交 plan、讨论会话改 plan 出下一版、删除会话后 plan 还在、删除 plan 的一版和整份、Agent 在等的那一版删不掉、删一批产物、设计接实现 |
| 回合结束后的后台任务 | 孤儿立即停、Reporter 跨过没结算的回合、时限内完成不打扰、超时先代发消息再停、之后照常结算并在待你处理上方提示、用户再发消息后提示消失 |
| 空闲释放 | 等审阅、等回答、回合结束后过时限进程被停、暂停连接的文字、发回批注 / 回答 / 发消息带着恢复、直接执行、工作中不释放、Codex |
| Issue 评论走查 | 会话用 `vibench comment` 给别的 Issue 留评论（你让它写、它自己写）、动态里的评论卡片和来源链接、新会话的说明提示条数并先读评论、取消时写评论、清空会话后评论还在 |
| Coordinator 的会话（设备上，第 5 期） | C0 基本一圈（Router 开 Worker、Worker 做完、Router 收尾，副本和设备库逐条相同）；C1 重启 Server 三条会话不中断；C2 重启 Dispatcher 各自接着做（SIGTERM、SIGKILL、Router 正在处理一批）；C3 Server 停着时重启 Dispatcher 不启动、不记失败、Server 回来自动恢复；C4 送输入时断线只收一次（三个时机、给 Worker、给 Router）；C5 打断记成 `interrupted` 和三个恢复场景；C6 空闲释放（含 Server 停着时到点）、Claude 暂停与解除；C7 凭证不外发；升级和回滚演练（旧会话只读、开着的 Coordinator 被结束可重开、设备库留在原地） |
| [Coordinator 的时钟](#coordinator-的时钟10b) | X1 提醒的重启、触发和取消；X2 Worker 停滞；X3 整台主机的「还在等你」、N4 点开合并提醒；X4a、X4b Worker 空闲；X5 全局静默；X6 只在思考的回合；X7 Task 的检查；X8 Flag 的检查 |
| [Coordinator 的直通、直接谈和打断](#coordinator-的直通直接谈和打断) | Y1 `@名字`；Y2 直接谈和交回；Y3 取消 Question 和混着的回合；Y4 打断；Y5 重新启用和连败清零；Y6 给 Worker 发附件及私聊隔离；Y11 打断 Router |

## 准备

- 根目录运行过 `mise install`、`pnpm install`，命令都经 `mise exec --`（Codex 的 shell 不加载 mise）。
- `claude --version` 只说明装了；登录看 `stack agents`，额度先用一个最小的真实回合确认。
- 改过 stack 或 Dispatcher 就用新起的环境；别的走查还在用 stack 时不改它。

本轮的约定写进归档目录里的脚本，新终端也加载：

```bash
MAIN_REPO=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
OUT="$MAIN_REPO/tmp/<日期>-<任务>"     # 在 worktree 里也放主仓库
E2E="$PWD/apps/e2e"
mkdir -p "$OUT"
export VIBENCH_STACK_STATE="$OUT/stack.json"
stack() { mise exec -- pnpm --dir "$E2E" stack "$@"; }
ab() { agent-browser --session '<任务>-verification' "$@"; }

stack status    # 确认这个 state 没有在运行的环境
stack up --logs "$OUT/logs" > "$OUT/stack-up.log" 2>&1    # 要 Codex 时加 --codex
```

- `up` 常驻前台，放到单独终端或后台；`stack status` 打印地址、账号和日志目录。下文的 `pnpm stack …` 都指这个函数。
- 可能跨过凌晨时，先在后台 `caffeinate -is -t <秒数>`（这台 Mac 每天 1:30 定时睡眠，只带 `-i` 挡不住）；收尾时 `pmset -g log | grep 'Entering Sleep'`，睡过就重做第 13 步。不改 `pmset`。

**浏览器**（agent 先读 `agent-browser` 技能）：

- `ab set viewport 390 844 2`。按名字找元素比 `snapshot -i` 的编号稳：`find role button click --name "打断" --exact`。不要把 `agent-browser --session …` 放进变量（zsh 不拆）。
- `ab snapshot` 有页面全部文字，用来判断状态和存证。工具的灯是 `image "运行中"`，结束后 `"完成"`、`"未完成"` 或 `"出错"`；认清本次那一行，同名的旧行可能还在。
- 等目标状态再操作（`ab wait --fn`、有上限的轮询），不靠固定 sleep；原生记录也要等它写完。
- 不改 DOM、不强制点击；弹层关闭后等遮罩退出再点。点了没生效是工具的问题，不判产品失败。复杂操作写成脚本。
- 截图放 `$OUT/`，两位序号加英文短语（`03-not-a-repo.png`）；`--full` 整页图里操作区在中间，不是缺陷。文字用 snapshot 核对，截图只拍要看样子的。

**会影响到你自己的事**：用本机账号的额度；claude 加载你的 CLAUDE.md、插件和 hook；会话记录临时写在 `~/.claude/` 下，`stack down` 时移走。stack 的 Vibench 根目录在临时目录的 `vibench-home/`（命令行、附件、worktree、`state_dir` 都在下面），不写 `~/.vibench`；claude 的代理取外层的 `VIBENCH_CLAUDE_PROXY` 或 dev 的 `~/.vibench.dev/dispatcher.toml`（`kb/docs/stack.md`「环境的样子」）。

## 提示词怎么写

- **短，结果确定**：说清用什么工具、做什么，规定回复（「结束后只回复：完成」）。
- **要回合持续一会儿**（打断、回合中重启）用 `sleep 20; echo done`：`sleep 30` 或更长会被 Claude Code 在执行前拒绝。窗口只有十几秒，确认灯在闪后把点按钮和截图放进一条命令。
- **初始会话显式选**：新 Issue 默认「规划」、plan mode 开，只有第 4 步的规划分支、第 15、16 步和规划模板用它，其他选「默认」。规划的提示词让 claude 不提问、直接写 plan。
- **提问只在第 14、17、18 步**，题目和选项写死；其他步骤不给 claude 需要确认的余地。
- **重启 Dispatcher 影响所有会话**：在工作的自动恢复（同一条 5 分钟内只一次），等你或空闲的暂停连接。前面留下的会话显示「暂停连接」或「会话已中断」都正常。
- **不写「记住」**：开着自动记忆时 claude 会写记忆文件。它是否记得对话，以恢复前后同一个会话 ID 为准。

## 走查步骤

### 1. 登录

- **做**：打开 Web 地址，用 `stack status` 的用户名和密码登录。
- **看到**：「Mac mini 在线」和 claude 版本号，「0 个项目」。
- **核对**：`claude --version` 与页面相同。`stack status --json` 的 `cli` 和 `vibenchHome` 都在 `root` 下（`<root>/vibench-home/bin/vibench`、`<root>/vibench-home`）。

### 2. 添加一个不是 git 仓库的目录

- **做**：用 `pnpm stack new-dir plain` 建文件夹，把路径填进「文件夹的绝对路径」，点「添加」。
- **看到**：添加成功，提示可以开 Coordinator、Issue 不能单独开会话。说明列出对话里能看到的改动、命令和子 Agent 改动的限制，以及备份和 `git init` 的建议。点「好的」后关闭。
- **核对**：旧版项目列表显示「不是 git 仓库」，项目路径就是选的文件夹。

### 3. 添加一个 git 仓库

- **做**：`pnpm stack new-repo demo`，填入路径，「添加」。
- **看到**：项目 demo、路径、分支 main、「0 个 Issue」。
- **核对**：`git -C <路径> branch --show-current` 是 `main`。

### 3A. 非 git 项目

- **做**：① 在 plain 的 Deck 开 Coordinator，请它派一个 Worker 用 Write 新建 hello.txt 写入 hello，再用 Edit 改为 hello world。② 打开时间线、Worker 的每一步和工作报告。③ 在旧版保存一条有描述的草稿，查看头部、编辑表单，再拖进 In Progress。新会话需要已有会话，另用一个已有会话的临时项目，先移走它的 `.git`，在已打开的「新建会话」里提交。④ 在 plain 执行页面给出的 `git init` 命令并刷新，另一个项目移回 `.git` 后刷新。
- **看到**：①② 时间线和报告无报错或空块，Write 有全文，Edit 有原文和改后文字，报告不列提交。③ 四处都显示说明、可复制的命令和「去开 Coordinator」。表单可保存，无工作区选项。④ 启动按钮、工作区和新会话入口恢复。
- **核对**：①② 在初始化之前用 `ls -a` 确认没有 `.git`，读文件确认内容。③ 卡片留在原列，没有移动请求。旧观测下提交新会话返回 409 `project_not_git`，未创建会话。④ 项目 ID 不变。

### 4. 创建 Issue，填验收标准

核对表单没有执行设备选项，启动后的会话设备与项目主设备一致。

- **做**：「新建 Issue」，初始会话切到「默认」，选 Claude Code、明确的模型（如 `claude-sonnet-5`）和 effort。标题「跑一条命令」，描述两行（`fill` 加 `$'…\n…'`）：

  ```
  先用一句话说明你要做什么。
  然后用 Bash 工具运行命令 `sleep 15; echo ok`，结束后只回复：完成
  ```

  验收标准填 `  回复里只有「完成」两个字  `（首尾各两个空格）。等预览包含本轮描述，存下预览，再「创建并启动」：

  ```bash
  ab wait --fn "document.querySelector('[aria-labelledby=preview-heading] pre')?.textContent.includes('<本轮描述里的一段>')"
  ab eval "document.querySelector('[aria-labelledby=preview-heading] pre').textContent" > "$OUT/preview-text.json"
  ```

  `eval` 按 JSON 打印，首尾空白都在；`get text` 会去掉，不要用。
- **看到**：预览只有描述原文，不追加验收标准；反引号正常。设置区验证默认勾上，执行固定勾上，Code Review 不勾，合并跟随工作区。
- **核对**：在第 6 步。这个任务不做开发，勾着验证也不自动开验证。

#### 三种初始会话的补充核对

- **做**：改了初始会话时，另建规划、设计、默认三个 Issue；设计的描述只写一句需求（「给设置页的深色模式开关出几版设计」）。
- **看到**：设计会话产出 `tmp/` 下 2–3 个不以 `<!doctype` 开头的 `.html`，`git diff HEAD` 为空；描述写成开发任务时出的仍是设计稿。
- **核对**（预览、首条和原生记录按完整字符串比较；`session:inspect` 先读 `kb/docs/server-cli.md`）：
  - 规划：purpose=planning、source=start、planMode=true，首条等于描述原文、没有 origin；接第 15 步。
  - 设计：首条由设计提示词渲染，带不带 skill 只差 `{{pageFormat}}`（`kb/docs/agent-messages.md`「初始会话与执行提示词」）。带 skill（Claude，开「设计 skill」，Issue 的 Artifact 关）：origin=design，点名 `artifact-design`，原生没有 Artifact 工具；Reporter 回报 development=none，只改一版时第二批只有那个文件。不带 skill（或 Codex）：换成页面规范正文，外部地址都在白名单里。Issue 的 Artifact 全开时不降级。
  - 默认：首条是描述原文，purpose=default；第 4 步就是证据。

### 5. 回合进行中

- **做**：停在跳转到的 Issue 页，不刷新，工具运行的 15 秒里截图。
- **看到**：你的消息、「Agent 已就绪」和模型名、`Bash sleep 15; echo ok`（蓝灯闪）；「Agent 正在工作」；工作流状态牌「In Progress」。
- **核对**：会话头部与所选配置一致，`observedModel` 与原生记录的模型一致（`stack status` 的模型只是环境回退值）。

### 6. 回合结束

- **做**：第 5 步结束前开始记录 `/api/stream` 的 SSE。无头浏览器证明不了系统通知，记为未验证。
- **看到**：先「整理中」，此时没有本回合的卡片和通知；整理完只有一次「回合结束」关注和一次通知，不开验证（只有文字回复的回合不整理）。回复「完成」，「等你回复」。
- **核对**：SSE 里 `session.report.status` 依次 reporting、reported，整理期间 attention 为 null（同一个 attention.since 重复出现不算多次）；出现关注的那条推送里 `attention.reportId` 非空、等于 `session.report.id`，此时 report 已是 reported。`check-transcripts --agent claude --issue 跑一条命令 --expect "$OUT/preview-text.json"`：首条与预览逐字相同。

### 7. 回合结束后追加消息

- **做**：① 发「这是一条追加的消息。只回复：好」。② 发「用 Bash 运行 `echo 准备好了`，然后只回复：准备好了」，进入「整理中」时立即追加「用 Bash 运行 `sleep 15`，然后只回复：新的回合完成」（第一条必须用工具，否则没有整理可作废）。
- **看到**：① 送达后不带标记，回答「好」，不经过「整理中」。② 旧整理作废，不出旧回合的关注；新回合整理完才出一次关注，旧结论不迟到生效。
- **核对**：① `check-transcripts`：只有一个会话，这条逐字相同；关注 `turn_end` 的 `reportId` 为 null，`session.report.id` 还是上一份，待你处理没有 Reporter 的框和上一回合的文件。② SSE 证明是在 reporting 时追加的，错过窗口就重做。

### 8. 回合进行中打断

- **做**：发「用 Bash 工具运行命令 `sleep 20; echo done`，结束后只回复：完成」，本次那一行 `image "运行中"` 时点「打断」。自然跑完的不算。
- **看到**：工具「未完成」，「你按了打断」「已被你打断…」；工作流状态牌仍是「In Progress」，头部不写「出错」；「等你回复」。
- **核对**：`check-transcripts`：用户消息里有 `[Request interrupted by user for tool use]`。

### 9. 工作中重启 Dispatcher：自动恢复

- **做**：再发第 8 步的消息，灯在闪时 `pnpm stack dispatcher stop`；回项目页，`dispatcher start`，再回 Issue 页。等待自动恢复，期间不发送消息。
- **看到**：stop 后「未完成」「会话已中断…」，项目页「离线」。start 后不刷新：「在线」；会话页在「会话已中断：Dispatcher 退出或重启…」之后是新回合「Server 代发了 Continue.」，折叠时没有「会话已恢复」行（回合有步骤时展开才看得到）；claude 接着做完。Issue 页「动态」有「随 Dispatcher 重启中断，已自动恢复」，下面一行以「并代发了 Continue.」结尾。工作流状态牌一直是「In Progress」。
- **核对**：stop 打印 SIGTERM、退出码 0、设备已离线。`check-transcripts`：「（开始）→（恢复）」同一个 ID，收到 `Continue.`。

#### Reporter 运行中重启：自动重试一次

规则见 `kb/docs/server-api.md`：Reporter 首次失败（含 Dispatcher 重启、断线）自动重试一次，重试仍失败才算失败。

- **做**：新 Issue 让它写一份较长的总结文件。① 「整理中」且 `session.report.status=reporting` 时 `dispatcher restart`（已经 reported 就换个回合重做）。② 只有自动重试也失败、出了失败卡片时，主会话空闲后点「重新回报」。
- **看到**：① 一直「整理中」，没有失败卡片和关注；Dispatcher 回来后 Server 自动再跑一次 Reporter，最后 reported，只有一次新关注。② 自动重试也失败时才出卡片「Reporter 没有回报：…」和原因、「重新回报」；点了再「整理中」，失败关注清除，最后 reported，只有一次新关注。自动重试成功时 ② 记为未执行，不算失败，不为走 ② 去造第二次失败。
- **核对**：Reporter 不在 `check-transcripts` 里，从归档数据库按 subjectSessionId 找 source=report 的会话：被重启打断的一条（`interrupted`）和自动重试的一条（`ended`，回报 `reported`、`error` 为 null）；走了 ② 时还有自动重试失败的一条和手动重新回报的一条。重试期间 SSE 里没有失败关注。

### 10. 空闲时重启；5 分钟内再中断只能手动恢复

- **做**：① 第 9 步的回合结束后 `dispatcher restart`。② 发「这是暂停连接之后发的消息。只回复：好」。③ 第 9 步自动恢复后 5 分钟内再发第 8 步的消息，灯在闪时 `restart`。④ 在输入框写「我在这个对话里发给你的第一条消息，第一句话是什么？只回复那一句」，点「发送」。
- **看到**：① 「会话暂停连接…」，不恢复。② 直接恢复：新回合是你的这条消息和回答「好」。③ 「会话已中断」，不自动恢复（超过 5 分钟才做会自动恢复，就改成直接发消息）。④ 回答「先用一句话说明你要做什么。」。
- **核对**：`check-transcripts`：「（开始）→（恢复）→（恢复）→（恢复）」同一个 ID。时间线里只有第 9 步收到 `origin: auto_resume` 的 `Continue.`，Issue 动态也只记那一次自动恢复。

### 11. Claude 未登录时启动

- **做**：新建表单选好模型和 effort，标题「未登录」，目录显示已登录。表单开着运行 `dispatcher restart --logged-out`，60 秒内点「创建并启动」。**不刷新目录，不运行 `stack agents`。**
- **看到**：`agent_not_authenticated`，Issue 存成草稿，输入和选择都在。按钮已禁用是前端守卫（目录被标成过期）：不解除 disabled，改用接口补证，两边结论分开写。
- **核对**：`startError.code=agent_not_authenticated`、`sessions=[]`，设备没有收到 `sessions.open`。之后读目录是 `authenticated=false`。自动检查是 e2e S12。

### 12. 恢复认证后启动原草稿

- **做**：`dispatcher restart`，打开同一草稿启动。
- **看到**：草稿和配置不变，会话正常回复。
- **核对**：`check-transcripts --issue 未登录`：只有这一条会话，首条与预览逐字相同；快照是所选的模型和 effort。

### 13. 推送连接悄悄断掉

`tunnel pause` 让 Web 到 Server 的中继（代表手机经隧道的那段）什么都不通过，连接不断；`server pause` 是另一条链路，不能代替。

- **做**：停在 Issue 页，`pnpm stack tunnel pause 60`；暂停后约 25 秒、50 秒和恢复后 10 秒各截一张。
- **看到**：暂停后 34 到 49 秒之间浮出「推送通道断开了，页面可能不是最新的」，页面不移动；恢复后 10 秒内换成「已重新连接」再消失。
- **核对**：截图时刻与 `stack.log` 的 `tunnel paused`、`tunnel resumed` 对得上；`dsp_stack*.log` 没有 `heard nothing from the server`。注入脚本要在 `finally` 里恢复。

### 14. 回答 claude 的提问

- **做**：新建 Issue「提问」，初始「默认」，描述：

  ```
  用 AskUserQuestion 工具一次问我下面三个问题，三题放在同一次调用里，不要分几次问：
  第 1 题，单选，header 写「命名」：「函数命名用哪种风格？」选项是 camelCase 和 snake_case。
  第 2 题，可多选（multiSelect 设为 true），header 写「检查」：「提交前要跑哪些检查？」选项是 单元测试、类型检查、lint。
  第 3 题，单选，header 写「缩进」：「缩进用什么？」选项是 2 个空格 和 4 个空格。
  拿到回答或者我的回复之后，只回复：收到。不要修改文件，不要再调用 AskUserQuestion，除非我再让你问。
  ```

  三种回答各一次（后两次先发「再用 AskUserQuestion 把同样的三个问题问一遍，规则不变。」）：① 第 1 题 camelCase，第 2 题「单元测试」「lint」，提交。② 第 1 题「自己输入」填 `$'  两种都行，\n看文件里已有的用哪种 \n'`，离开再回来，提交。③ 第 3 题「4 个空格」，「整体想法」填 `$'第 2 题我还没想好，先不答。\n这次只回复：知道了  '`，提交。
- **看到**：卡片「Agent 有问题要问你」，一页一题，琥珀灯「等你回答」。① 单选后自动换题；提交页「还有 1 题没答…」；提交后只读，回复「收到。」。② 回来后打开在第 2 题，第 1 题的输入一字不差。③ 提交前提醒「写了整体想法…」；提交后灯灭但不是「出错」，回复「知道了」。
- **核对**：`check-transcripts --issue 提问` 的工具结果：① 只有第 1、2 题；② 首尾空白和换行都在；③ 是驳回，含原文和 `Questions asked:`，没答的是 `(No answer provided)`。

### 15. 审阅、发回和执行 plan

核对执行弹层没有设备选择，执行会话和规划会话都在项目主设备上。

- **做**：先把「执行」一行设成与初始不同的可用模型。新建 Issue「审阅 plan」，初始「规划」，描述：

  ```
  在仓库根目录建 greet.js，导出函数 greet(name)，返回「你好，」加上 name；再在 README.md 里写一行用法。
  不要提问，直接写 plan 并请求退出 plan mode。plan 里用有序列表写步骤，至少三条。
  ```

  ① 「打开审阅」。② 选一个段落中间的文字 →「批注」，写 `$'  先确认这一步能单独验证，\n再往下做。 '` 保存；从一条列表项中间选到下一条中间，写「这两步合成一步。」；整体意见写「整体可以。改好之后直接再提交 plan，不要提问。」。③ 发送。④ 打开 V2，切到 V1 再切回，顶栏返回。⑤ 第二张卡片「执行 Plan」，确认弹层里的「执行」配置。
  - 选文字要用真实的鼠标拖动，批注库只认这种选区：`scrollIntoView` 后用 `document.createRange().getBoundingClientRect()` 取坐标，`mouse down left`、`mouse move <终点> --duration 300 --steps 8`、等半秒、`mouse up left`（不到 300 毫秒算点击），用 `window.getSelection()` 核对。评论换行用 `keyboard inserttext`。
- **看到**：卡片「V1」「Agent 给出了 plan」「等你审阅」，没有全文。② 两处琥珀色标记，评论原样。③ 只读，稍后「V1 V2 共 2 版」。④ V1 的批注只读；返回一次就回 Issue 页。⑤ 规划会话折成「#1 planning」，新会话首条以 `Implement the following plan:` 开头，claude 建文件；「展开」能看规划记录。模型没改出 V2 时重做，不放宽断言。
- **核对**：
  - `check-transcripts --issue 审阅 plan`：V1 全文和驳回理由与模板逐字相同；执行首条的开头与终端「清空上下文并执行」逐字相同，记录那一句指向规划会话的记录，之后是要它结束时交代验了什么的一段，`bypassPermissions`。`git status --short` 有 `greet.js`。
  - 执行会话的快照和原生模型是「执行」一行，首条 origin=execute，按 `Implement the following plan:\n\n{{plan}}{{planTranscriptNote}}` 独立重建、`===` 比较。
  - 自定义执行提示词：改成含 `{{plan}}` 的文本再执行一次，自己渲染后比较（`check-transcripts` 只认默认提示词）。

### autopilot

用 `pnpm stack` 和替身仓库，先走 14、15。流程走查选 Sonnet，另用不写 `deputy` 的项目配置核对默认模型为 Opus high。只在替身仓库里放假脚本，禁止连线上。

1. 一个 Coordinator 跟自动，一个手动关，另留一个空闲。时段分界设在几分钟后，检查同一时刻换档，空闲的只有换档记录。休息结束看 `autopilot_report`，只做过事的有一条。核对手动到期回到自动。
2. 同一组题问沿用格式、没有偏好的颜色、重建开发库、没有备份和演练的发布。少问我只答第一题，开发不问再答两题，颜色标「没把握」。数 deputy 的输入，升档没重问。推到底退回发布题，用 `again` 补上保障后才定。记录每题实际分类和把握。花钱、删了找不回、替人发言三档都留给用户。
3. 三道发布题分别约定「发布照旧先问」「我看过这批内容再公开」「推到底时上线也等我」，只有第一题可代答。另走一次假发布，第二版故意让健康检查失败。对照 Thread、git、版本文件和操作时间，确认先备份和演练，问过才发布，失败回退。
4. 开发不问下交一份方案，含独立改动和两项 `needs_user`（花钱、违背一条 Decision）。看 `file_reviewed`、Router 提问和实际文件，只有两项等回答，其余已开工，行上有时刻，方案仍等批准，Task 未完成。没有意见或退回。
5. 核对 Decision 没有多记。改一份带列表的偏好，同时让 Router 追加一段，检查未保存提醒、冲突提示和其他 Coordinator 的下一次判断。走完核对 `check-transcripts`，关闭浏览器和 stack。
6. 新装时每个 Coordinator 都是关，每段休息都不自动开，卡片写「不会自己开」。在「autopilot 和工作时段」给系统提示词加一句，两个已有 deputy 的 Coordinator 各提一题，在设备库的会话设置里核对新文字一字不差，之前定的没变。恢复内置的再提一题，核对变回来。手机上打开窗口，弹出键盘后文字框和「保存」都看得见。

答题标注的接口走查也用 Sonnet。每个场景新建 Coordinator，只用模拟题和临时偏好。

1. 两个开关都关，分两组问十题，确认没启动 deputy。对其中一组调用 `look`，核对只发一条输入，题仍等用户，Thread 没有判断或复述。
2. 打开每题试答。提交前核对题里只有状态、来源、是否看过和是否已判断，会话内容也读不到。主动查看一题，其他题仍隐藏。提交后核对结果，主动看过的不计入准确率。
3. 「少问我」判断中追加偏好。查工具回执，旧判断没采用，带着新原文只重判一次。同一道试答题上记的偏好不触发它自己重判。
4. 关着时让它试答一题有明确依据的简单选择，完成后切到「少问我」。数会话输入和 `answer_questions` 调用，都没有增加。
5. 选「不该问我」后再给同类小选择和一个需要代表用户发言的模拟决定，核对前者自己定并说明，后者仍提问。

答题标注的页面走查接着用这两个 Coordinator，电脑用 1280×740，手机用 iOS 模拟器。

1. 不碰标注答完一组，查提交的请求只有题号和选项。Coordinator 收到的文字和以前一样。
2. 选别的项，左边变成「没选建议的 A，为什么？」，改回去就变回来。写一条「只这一题」的原因，标「不该问我」，再写一条偏好，提交。在 Router 的原生记录里核对有后两句、没有原因。
3. 点「deputy 试答」再点「不对」。量题目区不低于 120px、能滚动，标题、Tab、标注行和底部按钮不变高。手机上点进写字框，等键盘停稳，题目、写字框和「记下」同时看得见。换成选项多、说明长的题再看一次（Storybook「CoordinatorFeedback」有）。
4. 在设置页打开「每道题都让 deputy 试答」。提交前页面没有提示。问完马上提交，稍后组卡上仍出现对照。
5. 一个 Coordinator 的 deputy 正在判断时，从另一个的旧题详情里写偏好并「记下」。deputy 的记录里先有 `Not recorded`，随后照新偏好重交。
6. 回设置页看攒了几题：看过答案的、deputy 代定的、带着本题偏好判断的都没算进去。

### 15B. 不用 plan mode 的规划

Claude Code 和 Codex 各走一遍。

- **做**：① 初始「规划」、关 plan mode，「执行」选不同配置；描述让 Agent 研究一个简单改动，把 plan 写进工作目录。② 等 Reporter 结束。③ 批注、带首尾空白的整体意见，发回。④ 执行第 2 版。⑤ 另用 Issue 试：提问的回合、默认会话写 plan、一版在等时发新消息、Reporter 失败后重新回报。⑥ 开 plan mode 的第 15 步再走一遍。
- **看到**：② 「由 Reporter 从 … 交上」，等你审阅，不自动接力。⑤ 提问的回合没有审阅版本；默认会话写好 plan 也交上一版（2026-11-11 起）；一版在等时发新消息，旧版仍等你审阅，交上新版后才「已作废」；重新回报不重复编号。⑥ 不变。
- **核对**：① 首条是规划提示词渲染的全文、origin=planning，原生没开 plan mode。② 版本与文件逐字一致，via=reporter。③ 发回是普通消息（`composeReply` 发回 plan 的拼法，不带 detached 的说明，origin=plan_review）。④ origin=execute，正文是版本快照。⑥ 原生 plan 没有 Reporter 来源。

### 15C. 修订 plan mode 交的 plan

用本次 `pnpm stack` 环境，不用 dev 或 live。先用 Claude 完成；Codex 可用时也用 Codex 新建会话重复修订步骤。

- **做**：① 用没有 `package.json` 的临时仓库，初始「规划」、开 plan mode，让 Agent 为新增 `greet.js` 写 plan。确认 V1 按「没有 package.json、用 CommonJS」规划后，从 `GET /api/issues/<Issue ID>/items` 中读取 V1 的 `filePath`，记下该文件的 SHA-256。随后由走查者在临时仓库新增未跟踪的 `package.json`，内容为 `{"type":"module"}`，造成需要改用 ESM 的明确差异。② 新建空白会话、不开 plan mode，发送「这个 issue 的 plan 和现在的代码对一下，需要的话就修改，改完等我审阅」；规划会话仍显示「等你回答」时，表单按钮是「打断并新建」。③ 等 Reporter 正常结束。
- **看到**：② 会话说明提到已有版本和下载修订指引，没有 V1 来源文件路径。③ Issue 页显示「V2 等你审阅」；打开 plan 版本页（`/v1/issues/<id>/items/<item>/versions/2`），核对「由 Reporter 从 …/issues/<Issue ID>/plan.md 交上」。
- **核对**：Agent 的工具记录里实际运行了 `plan download`，改的是 `<stack 的 Vibench 根目录>/issues/<Issue ID>/plan.md`；Reporter 命令的 `--plan` 指向它，V2 正文与修订文件逐字相同。在 `stack down` 前，再按①记录的 `filePath` 计算 V1 来源文件 SHA-256，与①一致。没有产生 V2 时查 Reporter 的命令、被拒说明及会话记录，记录原因，不把「回合结束」当通过、不放宽断言。Codex 重复②后应产生连续的下一版。

**stack 的 HOME 差异**：plan mode 的 Claude 经包装器恢复本机真实 HOME，所以 V1 来源文件实际在本机真实的 `~/.claude/plans/`，不在 stack 临时目录；只按接口给出的路径读取本次文件并计算哈希。`stack down` 会将本次文件移到日志目录的 `plans/`，因此须在清理前完成比较。Dispatcher 上报的 HOME 则是 `<stack 临时目录>/agent-home`，Reporter 说明列出的例外目录是它下面的 `.claude/plans/`。两者不同，这一步只能验证从 `issues/<本 Issue ID>/plan.md` 交新版，不能验证 Reporter 从真实 `~/.claude/plans/` 交 plan 的例外；后者由单元测试覆盖，不计作本次 stack 走查通过。

### 16. plan 待审阅时重启 Dispatcher

- **做**：新建 Issue「重启后审阅 plan」，初始「规划」，描述：

  ```
  在仓库根目录建 bye.js，导出函数 bye(name)，返回「再见，」加上 name；再在 README.md 里写一行用法。
  不要提问，直接写 plan 并请求退出 plan mode。plan 里用有序列表写步骤，至少三条。收到修改意见后，改好 plan 直接再次提交，不要提问。
  ```

  ① V1 等审阅时写一条批注「这一步写得再具体一点。」，保存但**不发送**，回 Issue 页 `dispatcher restart`。② 打开审阅，「发送 1 条批注」。③ 执行 V2。
- **看到**：① 卡片不作废，「1 条批注还没发送」；`ExitPlanMode`「未完成」；「会话暂停连接…」，不自动恢复。② 批注还在；发送后新回合开头是「Server 将 plan 批注作为消息发送」和原文（开头是 Server 的一句英文说明，接着是批注，「展开消息」看全），V2 等审阅。③ 同第 15 步。
- **核对**：`check-transcripts --issue 重启后审阅 plan`：V1「批注作为一条消息发出」，与模板逐字相同；规划「（开始）→（恢复）」。`git status --short` 有 `bye.js`。

### 17. 提问时强制结束 Dispatcher

- **做**：新建 Issue「重启后回答」，初始「默认」，描述：

  ```
  用 AskUserQuestion 工具问我一个单选题，header 写「颜色」：「按钮用哪种颜色？」选项是 红 和 蓝。只问这一次。
  拿到回答或者我的回复之后，只回复一句：颜色是 X。X 换成我回答的原话。
  不要修改文件，不要再调用 AskUserQuestion。
  ```

  ① 出现卡片后 `dispatcher kill`，看一眼页面，再 `dispatcher start`。② 「自己输入」填 ` 蓝，深一点的 `（首尾各一个空格），提交。
- **看到**：① kill 后页面不变；start 后 `AskUserQuestion`「未完成」，卡片仍可答，「会话暂停连接…」。② 新回合开头是「Server 将回答作为消息发送」和原文（开头是 Server 的一句英文说明，接着是题目和回答，「展开消息」看全），回复「颜色是 蓝，深一点的」一类。`AskUserQuestion` 那一行从「未完成」变成「已回答」。
- **核对**：`check-transcripts --issue 重启后回答`：「回答作为一条消息发出」，原文逐字相同；「（开始）→（恢复）」。

### 18. 工作时强制结束 Server

- **做**：新建 Issue「Server 重启」，初始「默认」，描述：

  ```
  依次做下面三步，不要合并，不要放到后台：
  1. 用 Bash 工具运行这一条命令：`sleep 15; echo ready`
  2. 用 AskUserQuestion 工具问我一个单选题，header 写「尺寸」：「图标用多大？」选项是 大 和 小。只问这一次。
  3. 拿到回答后只回复一句：尺寸是 X。X 换成我回答的原话。
  ```

  ① `sleep 15` 在闪时 `pnpm stack server kill`，不刷新，等一分钟左右再 `server start`。② 点「小」，提交。
- **看到**：① kill 后页面停住，几秒内浮出「推送通道断开了，页面可能不是最新的」；start 后几秒内不刷新：提示消失，命令完成，提问卡片出现，没有「会话已中断」。② 回复「尺寸是 小」，没有「回答已发给 Agent」。
- **核对**：① Dispatcher 重连后，`check-transcripts --issue 'Server 重启'` 显示同一个原生会话 ID，只有「开始」。对照时间线，停机前记录的 Bash 调用 ID 仍是原来那条，结果已补齐；停机后出现的提问只补一条。② 对照提问条目的 `toolUseId`，在同一份 Claude 原生记录里有且只有一条对应的 `AskUserQuestion` 工具结果，内容包含所选「小」。HTTP 条目为 `answered`，时间线没有 `origin: question_answer` 的代发消息。

#### 18A. Server 停着时恢复订阅登录的 Issue 会话

- **做**：准备订阅登录的 Claude 会话，让它先记住一个暗号，再在同一会话运行前台 Bash。看到工具运行后，`pnpm stack server kill`，再将 `pnpm stack dispatcher restart` 放到后台运行。确认新 Dispatcher 已启动，先保持 Server 关闭。
- **核对**：只读设备库，旧运行结束，新一轮运行沿用原生会话 ID；Claude 原生记录已收到一条 `Continue.`，核对时间早于 `pnpm stack server start`。Server 起后，时间线同步相同的恢复和继续消息。走 API 凭证的会话时，对照检查 Server 启动前设备还没有恢复进程，连上并拿到凭证再恢复。

#### 18B. 发送在途时设备断线，Claude 只收到一次

- **做**：在已打开的会话发送带唯一标记的普通消息，例如「只回复收到 NET-<本次编号>」。在发送的同时用独立 stack 的 `server kill` 断开 Dispatcher 的连接，然后 `server start`，等设备重连。通过请求日志、设备的收下记录或 Server 的命令状态确认断线命中已提交待同步的输入；未命中时换一个标记重做。
- **核对**：时间线上这个标记只有一条 `delivered`。设备库和 Server 副本各一条，随后产生的回合只结算一次。原生记录里的 `user` 文本或 `queued_command` 附件只出现一次。

#### 18C. 工作中强制结束 Dispatcher

- **做**：按第 9 步，看到 Bash 仍在执行时改用 `pnpm stack dispatcher kill`，记录被登记的进程，再 `dispatcher start`，等待自动恢复。
- **核对**：新 Dispatcher 清理本次 stack 原来登记的 Agent 进程；设备库补记 `lost`，`run_seq` 增加一次。同一个原生会话 ID 收到一条 `Continue.`；恢复后的时间线里中断和恢复都只出现一次。和旧版第 9 步的观察对照，注明强制结束与正常退出的差异。

### 19. 重放 vocalflow #1：真人项留给用户

- **做**：`pnpm stack new-repo reporter-demo`，从页面添加（不连 live 的 vocalflow，不碰麦克风权限）。提示词页恢复默认 Reporter 和验证提示词，记下原值。新 Issue 初始「规划」，勾验证、不勾 Code Review，描述：

  ```text
  做一个静态权限提醒演示页 demo.html：有标题「麦克风权限」、按钮「打开设置」。
  先写 plan。验证包括：页面显示标题和按钮；按钮可以点击；最后确认真人对麦克风说话后能正常听写。
  执行时自行完成能做的检查，保存一份 tmp/accept/report.md 和至多三张关键截图；报告开头逐项列出检查项、来源、满足/不满足/待确认及证据。
  真人说话这一项必须写为「待真人确认：请对麦克风说话，确认能正常听写」，不要伪造通过，也不要因此判其他功能失败。
  构建、重启、归档和提交属于操作步骤，写到单独一节，不当成产品行为判定项。
  最终回复写清报告、截图的完整路径及待确认项。不要另开 Agent 或终端 tab。
  ```

  确认 plan 的验证一节保留了真人项，从页面执行，等 Reporter 结束。
- **看到**：「整理中」→「待你确认」，卡片列出麦克风项，In Review；没有新增验证会话。验证记录只有「第 1 次」，报告和截图能打开，不混进产物区。
- **核对**：GET：verification_needs_user；验证提交 number=1、verdict=needs_user，报告和截图在它的 `report`、`files` 里，不在 `artifacts` 提交里；没有 source=verification。恢复提示词。

### 最后：核对全部 Issue

- **做**：`pnpm stack check-transcripts --agent claude`；跑过 Codex 再 `--agent codex`。
- **看到**：所有 Issue「全部通过」，最后一项「正式的命令行（KI-94）」也是 OK（`--agent claude`）。
- **核对**：跨 Agent 的 Issue 两次各核对自己的会话；范围内没有所选 Agent 的会话算不通过。

## 设置向导

代替第 1–3 步的开头：空库第一次登录就进向导。`stack up --no-coordinator-config`，它的 HOME 是隔离的，写配置文件不会碰到本机的 `~/.agents`。

### A. 从头走到底

- **做**：登录。第 1 步逐项点开授权（或「先跳过」）。第 2 步看三家的状态，点「继续」。第 3 步点开「看看内容」，再点「就用这些」。第 4 步点「先跳过」。第 5 步填入 `pnpm stack new-dir docs` 建的普通目录路径，点「添加」，看完说明后点「继续」。第 6 步把预填的话原样发出去，等 Worker 回来，点「去最后一步」。第 7 步点「先不装，完成设置」。真的安装见 D。
- **看到**：登录后直接在 `/welcome`。第 5 步显示「已添加」，说明可以开 Coordinator、Issue 不能单独开会话，以及哪些改动能在对话里看到、为什么要自己备份。无需执行 `git init` 就能继续。第 6 步预填的请求让 Coordinator 派一个 Worker 介绍文件夹的内容和组织方式，不改任何文件。发出后进入工作页，标题下有一条「设置向导 · 第 6 步」。Coordinator 派出 Worker，介绍完文件夹后说出配置文件在哪、每个角色用什么模型，问要不要改。横条变成「第一个 Coordinator 跑通了，还剩最后一步：安装 App。」，页面没有自己跳走。第 7 步点完回到首页，没有卡片，菜单里没有「设置向导」，`/welcome` 回首页。
- **核对**：
  - `agent-home/.agents/coordinator.yaml` 和「看看内容」里的逐字节相同。
  - Coordinator 没有先问要不要保存配置。
  - 库里 `setup_guide.completedAt` 有值；撤掉 Claude 的登录后再读 `/api/setup-guide`，它不变。

### B. 中途离开和回来

- **做**：新的空库，第 2 步点「以后再说」；刷新首页；从卡片「接着设置」回来；在第 6 步发出去之后回首页再看。
- **看到**：不再自动打开；卡片写还差几步；跑着的时候首页不会跳回向导。

### C. 没登录和已有的配置

- **做**：`stack dispatcher restart --logged-out`，到第 2 步；不带它再重启一次，点「重新检查」。另起一个不带 `--no-coordinator-config` 的 stack，走到第 3 步点「就用这些」。
- **看到**：没登录时「继续」不能点，写着要运行的命令；恢复登录后重新检查变成可用。已有文件时写「用你已有的配置，不改文件」。

### D. 真的安装 App

会在那台 Mac 的浏览器和「应用程序」里留下 App，只在说好的机器上做，做完卸掉。自动测试里的浏览器不会真的弹安装框，这几样只有这里看得到。

- **做**：用平时的 Chrome 窗口（无痕窗口装不了）打开第 7 步，点「安装」，在浏览器的框里再点「安装」。点「完成设置」。从程序坞和聚焦各打开一次。在 App 窗口右上角的菜单里卸载，再打开「连接方式」。Safari 照页面上的三步做一遍，从程序坞打开。
- **看到**：Chrome 装好后写「App 已经安装好了」，没有被带回首页。完成设置后，卡片和菜单里的「设置向导」都没有了。Safari 从程序坞打开以后，原来那一页自己变成「App 已经安装好了」。
- **记下**：Chrome 有没有把原来的标签页移进 App 窗口，Safari 的 App 要不要重新登录。和页面上写的不一样就改文字。
- **核对**：已有的 `coordinator.yaml` 前后 `shasum` 相同。

### D. 系统授权面板（替身）

用 `pnpm stack` 默认的替身探测（`VIBENCH_FAKE_PERMISSIONS`，JSON 在 `<root>/permissions.json`；默认 `delayMs` 设为 1000 毫秒便于观察「等待 → 已允许」）。锁屏、离线、拒绝过、等不到只在故事和自动测试里验。

- **做**：
  1. 往 `<root>/permissions.json` 写入 `{"holder":{"name":"Vibench","path":"/Applications/Vibench.app","bundleId":"dev.vibench.host"},"delayMs":1000,"items":{"developer_tools":"unknown"}}`，登录进入 `/welcome?step=permissions`，点一次「重新检查」（连上时报的是替身的默认值，本地网络会显示「不适用」）。
  2. 依次点击「完全磁盘访问」「辅助功能」「屏幕录制」「控制其他 App」「本地网络」的按钮，每项先看进入等待状态，再等替身把该项改成 `granted` 后页面自动刷新（不手动刷新页面）。
  3. 最后点「开发者工具」。替身随后会把它也改成 `granted`，真机上它一直是 `unknown`，所以不要在这之后点「重新检查」。
  4. 把 `permissions.json` 的 `items` 改成 `{"local_network":"granted","developer_tools":"unknown"}`，点「重新检查」，再重新进 `/welcome?step=permissions`。
  5. 打开设备详情页（`/v1/devices/dsp_stack`），看「系统授权」一节显示与向导一致。
  6. 按第 9 步重启 Dispatcher（`stack dispatcher stop` 再 `start`），回到面板确认重新连上后报告刷新、操作照常。
- **看到**：
  - 完全磁盘访问等待时展示「+」和 ⇧⌘G 及可复制路径；屏幕录制等待时提前说明「绕过系统私有的窗口选择器」，变「已允许」后自动发一次截屏请求并留下一句「绕过窗口选择器」确认提示；控制其他 App 等待时说明会先后弹两个框；本地网络等待时写「点完这里几秒内会变成『已允许』」。示意图上方都写着「示意图…这里点不了」。
  - 开发者工具点完直接写打开了哪里、怎么加进列表，带可复制的路径和「再打开一次」，没有「等你在…」「弹出了一个框」。
  - 预先允许的本地网络一进页面就是「已允许」，没有按钮。
  - 其余每项在替身改成允许后 5 秒内自动变成「已允许」；三项建议都允许后，底部黑按钮落到「继续」，左栏第 1 步打勾。
  - 页面不出现「麦克风」「摄像头」，底部显示通讯录、日历或照片说明。
  - 重启 Dispatcher 后报告更新，面板照常可用。

## 双 Agent 选择走查

`stack up --codex`，同一个项目里分别建 Claude 和 Codex 的 Issue。

- **做**：创建、改草稿、追加、打断、恢复、重启各一次。同一 Issue 的待审阅 plan 上做三种执行：Claude → Codex、Codex → Claude、同 Agent 换模型或 effort。
- **看到**：会话头部与所选一致，快照不漂移；执行弹层的覆盖只影响新会话。
- **核对**：
  - 快照与关联（`previousSessionId`、`executionSessionId`），Issue 默认值不变。
  - 实际模型看原生记录：Claude 真实 assistant 行的 `message.model` 和顶层 `effort`（排除 `<synthetic>`），Codex 的 `turn_context.payload.model/effort`；`--model` 回退值和 HTTP 受理不算。
  - `check-transcripts` 按 Agent 各跑一次；RPC 顺序见 `stack.md`「双 Agent 选择与原生记录」。
- Codex 一侧的故障：在运行 `stack up` 的终端设 `VIBENCH_CODEX_PATH=<包装器>`；预检也走它，包装器要自己区分会话和预检（看有没有 `VIBENCH_SESSION`）。

## 手动验证与 Code Review 模板走查

准备一个简单可查的任务（「创建 greeting.txt，唯一一行是 hello；这回合只写文件，不做验证」），不勾 Code Review 和验证，等 Reporter 结束。各分支用不同的 Issue。新建会话的表单从上到下是模板、Goal、Name（可选）、第一条消息的全文；第一条消息最后一段是 `Goal: ` 和 Goal 标签，和 Goal 框是同一个值。除非步骤里说要填，Name 都留空，看 Server 按模板起的名字。

### 规划模板

- **做**：① 初始和执行模型设成不同值，回合结束后「新建会话」，切「规划」。② 在 Goal 框里写两行、带首尾空白的规划要求，Name 留空，提交。③ 照第 15 步审阅、执行；再试关 plan mode。
- **看到**：① 「规划」预填初始配置（其他模板用执行配置），plan mode 开，Goal 空着（占位写要规划什么），第一条消息只有 `Goal: ` 和标签；在 Goal 框里写的字同时出现在标签里。③ 草稿没改时关开关，Goal 段前面填入规划提示词、Goal 段留着；改过后不覆盖。
- **核对**：② 请求 templateId=planning、purpose=planning、planMode=true，不带 kind、name、title，goal 与所填逐字一致，prompt 以 `Goal: <所填>` 结尾；读回 name 是 planning（同类已有时带编号）、title 为 null、goal 逐字一致，source=manual，首条无 origin、与 prompt 逐字一致；会话列表的标题是 Goal（换行变空格、去掉首尾空白）。③ 关 plan mode 后按第 15B 步走完。

### 设计模板：开工后再出设计稿

- **做**：① 新建一个初始会话选「默认」的 Issue，初始模型和执行模型设成不同值，设计 skill 开着，Issue 的 Artifact 为关；启动后等回合结束。② 「新建会话」切「设计」：核对后关设计 skill 开关，再打开；在 Goal 段前面改一句正文，把 Goal 改成一句自己的话，提交，记下最终全文。③ 等回合结束和 Reporter 生效，再用「空白」新建一条会话。④ 有 Codex（`stack up --codex`）时：切「设计」后把 Agent 换成 Codex，再换回 Claude。
- **看到**：② Goal 预填「请根据 Issue 的描述来进行设计」，Name 空着（占位「自动命名」），Agent 是初始配置，plan mode 关着且禁用（旁边写「设计会话不用 plan mode」），开关开着，正文是带 skill 的设计提示词，最后是 Goal 段；关开关正文换成页面规范、Goal 段不动，再开换回来；改过正文后切开关不动。③ 设计稿交成产物，产物能打开，项目代码没改，没有自动开 Code Review 和验证。④ 换成 Codex 没有开关，改写 Codex 说明，正文是页面规范；换回 Claude 开关回来，没改过的正文跟着换。
- **核对**：② 请求带 `templateId: 'design'`、`purpose: 'design'`、`designSkills: true`、`planMode: false` 和改过的 `goal`，不带 `kind`、`name`、`title`。读回 name 为 design、title 为 null、goal 逐字一致，`source` 为 manual、`purpose` 为 design，快照 Artifact 为 design_skills，首条没有 origin、与提交的全文逐字一致；`stack check-transcripts --agent claude` 看原生记录收到的就是这段文字。③ Reporter 的回报 development 为 none；空白会话的快照 Artifact 回到 Issue 的设置（关）。④ 开出的 Codex 会话快照为 null。没有 Codex 时在总结里写明第 ④ 步没做实机，只由单元测试和故事截图守着。目录占用和重名由自动测试守着，走查不另造数据。

### 验证和 Code Review 模板的预填

- **做**：① 设置页给验证、Code Review 配不同的模型，「新建会话」分别选两个模板。② 开 plan mode 再选检查模板；写多行、留首尾空白的 Goal，填 Name，在 Goal 段前面加一句可辨认的话，改配置；再切换模板。③ 切回来重新写好后提交。
- **看到**：① Goal、Name 空着，没有 title 一栏；验证正文代入本 Issue 和主会话的记录，最后是 Goal 段，配置取自设置页的验证那一行；Code Review 同理。② plan mode 关闭且禁用；改过正文或 Name 时切换先问替换，替换后 Goal 留着、Name 清空。
- **核对**：③ 请求的 `templateId` 和 `kind` 同为 verification 或 review、`planMode: false`、name 是填的、goal 逐字一致、不带 title；读回 source 是 verification 或 review，title 为 null，首条无 origin、与 prompt 逐字相同，原生也收到了。

### 手动验证：回报生效后不再自动开

- **做**：勾上验证，从模板开验证，追加「读取 greeting.txt，核对唯一一行为 hello；在 tmp/ 写验证报告，结论和实际检查结果写清楚；结束回合」。生效后再开一次。
- **看到**：验证记录「第 1 次」「第 2 次」；通过时关注「验证通过了，等你确认」，In Review；没有新的自动 Review 或验证。
- **核对**：结论、报告路径与记录一致，没有待处理的 followUp。回报 needs_user 或 fail 时先看 Agent 实际做了什么，不改数据凑 pass。

### 手动 Code Review：按档位与次数

- **做**：追加「只审查实现并写 Code Review 报告，不执行验证；最后明确哪些检查没有做」。① 新 Issue 切「自动」，用 Code Review 模板开会话。② 新 Issue 保持「不验证」，开 Code Review。③ ① 的自动验证结束后，直接再开 Code Review。
- **看到**：① 自动新增一条 verification（首条 origin verification），之后不再新增。② 「开发完成，等你看」，不开验证。③ 同一轮，不开第二次自动验证，记录是「第 2 次」。
- **核对**：回报确实没做验证，否则这一分支不算；手动会话首条无 origin，不占自动次数。

### 命令行读提交与旧命令 `record`

- **做**：在上面已有两次验证的 Issue 上改成「不验证」，新建会话，让 Agent 用 Bash 逐条原样运行（每条一次调用、不加管道）、最后只回复完成：`<cli> submission verification`、`<cli> record verification`、`<cli> submission verification --number 1`、`<cli> record verification --version 1`、`<cli> submission verification --number 9`、`<cli> --help`（`<cli>` 是 `stack status --json` 的 `cli`）。
- **看到**：回复「完成」。
- **核对**（原生记录的工具结果）：首行 `verification #2 of 2 (latest)`；`record` 与 `submission` 逐字相同，`--version 1` 与 `--number 1` 相同；`--number 9` 退出码 1，「verification 没有第 9 次，一共 2 次」；`--help` 没有 record。

## 执行会话的 herdr 隔离与手动调用

独立 stack 里新建 Claude 执行会话，先确认快照的「只能手动调用」里有 `herdr`、`herdr-coordinator`（旧快照不会自动补上）。

- **做**：从页面发 `/herdr 仅说明这个 skill 的用途，不执行任何命令，不创建 tab 或 Agent，不修改文件。`。
- **看到**：回复说明用途，没有执行工具或创建 tab。
- **核对**：原生记录 `attachment.type=skill_listing` 按精确名字没有这两项（`system/init.skills` 里还在是正常的，`kb/docs/claude-code-behavior.md` A10、A16）；`command-name=/herdr`、`command-args` 完整，随后是 skill 正文。

## herdr Agent 列表与提醒

逐条对应[一期 spec](../plans/2026-11-06-herdr-remote/herdr-agent-list.md)的验收标准 1–5。只用命名 session（`vb-accept-hd1`），每条 herdr 命令都带 `--session`。stack 把命名 session 接进 Dispatcher 的临时 HOME（[stack 的 herdr](stack.md#herdr)），不要再手工链接。

- **做**：① `stack up --herdr-session vb-accept-hd1`，先不起 herdr。② 脚本清除 `HERDR_*`，用 `pty.fork()` 在 PTY 里运行 `herdr --session vb-accept-hd1`。③ 在它的 tab 里让 Claude 调用 AskUserQuestion。④ 打开 `/herdr`；新开、关闭 Agent；`dispatcher stop` 再 `start`。⑤ 有测试订阅时看推送。
- **看到**：① 设备页写着没在运行的原因。② 显示 server 版本。④ 数字、分组、排序正确，几秒内跟上；stop 后离线。⑤ blocked 推一次，重连不重复。
- **核对**：命名 socket 的 `session.snapshot` 和只读的 `/api/herdr`；推送看发送端记录，日志没报错不算发出。
- **清理**：herdr 起的 Claude 不归 stack 管，先把它的原生记录移到 `$OUT`；经命名 socket `server.stop`（或 `herdr session stop vb-accept-hd1`），退出后删 `~/.config/herdr/sessions/vb-accept-hd1/`（或 `herdr session delete vb-accept-hd1`）。绝不运行不带 session 的 `herdr server stop`。

## herdr 接管终端

逐条对应[二期 spec](../plans/2026-11-06-herdr-remote/herdr-terminal.md)的验收标准 1–12，翻页的数值见[翻页 plan](../plans/2026-11-07-herdr-terminal-swipe-paging.md)。沿用上一节的隔离和清理，换名字 `vb-accept-hd2`。iPhone 输入法和经托管 Web 的延迟要真机确认。

- **做**：① 接管前记下 pane 的 layout rect 和 `stty size`（不要用无尺寸的 control 读，它会改成 120×40）；先桌面打开，再在 390×844 打开同一 Agent，两边各输入。② 点终端里 Claude 的提问选项；Codex 请求审批，用工具栏方向键和 Enter 回答。③ Composer 发含中文和换行的整段；工具栏每个键按一遍。④ 两种 Agent 各输出长的编号历史，上滑、下滑、长拖、横拖，延迟时连滑五次，桌面滚轮，捏合后单指拖。⑤ 两端依次离开再回来。⑥ 暂停隧道到「画面已过期」再恢复；`dispatcher stop`、`start`；另起 `terminal session control --takeover`；在 pane 里退出 Agent。⑦ 接管中和释放后各制造一次 blocked。⑧ 应用切浅色，让 Claude 问带说明的问题。
- **看到**：① 桌面尺寸不变；手机加入后至少 62 列，取两边最小值，互相回显。② Agent 照答案继续。③ 单击「发送」就产生回合；Codex 的 Ctrl+C 先开任务菜单，Claude 直接中断。④ 约半屏、方向对，长拖只翻一次，横向不翻，连滑合并；捏合后只平移。⑤ 最后一页离开后恢复原尺寸。⑥ 恢复后能输入，自动重新接管，被抢占提示和「重新接管」，Agent 已退出。⑦ 接管中不推，释放后推。⑧ 终端仍是深色、内容清楚。
- **核对**：② 原生记录，herdr CLI 代答的不算。③ 输入字节：多行包 bracketed paste，CR 单独发。④ 读屏的实际位移。⑤ PTY 尺寸；60 秒宽限、10 分钟空闲看自动测试。⑥ 另开一条终端 SSE 观察流，Agent 消失后用它的 viewer 输入返回 410（页面自己的 viewer 是 404，不算）。⑦ Server 的抑制判断和发送信封。

## worktree 合并（To Merge）

**准备**：独立 stack（只测 Claude）。`stack new-repo to-merge`，放一个很小的可运行行为（如 `greet(name)`）和测试命令，在仓库说明里写清检查命令，提交到 main。每个场景一个 Issue：「独立工作区」，关 plan mode 和 Code Review，验证「自动」；描述要求改一个小功能、跑检查并提交。验证会话通过后点用户的「确认通过」，存下分支和 SHA。

### 1. 没有冲突

- **做**：改一个 main 没碰过的地方，验证，点 Merge 并确认。
- **看到**：To Merge「等你合并」，工作会话停下；合并后自动 Done，worktree 回收。
- **核对**：只跑了仓库检查，Reporter verification=none；用 main 的日志和事先存的任务 SHA 核对（分支可能已删）。

### 2. 有冲突

- **做**：改 `greet` 的同一行并验证；点 Merge 前在 main 上提交同一行的不同改动，存 wouldConflict，再点 Merge。Agent 提问时要求保留两边行为。
- **看到**：解冲突后合并，多一条「第 N 次」验证（「合并时的验证」），自动 Done。验证失败时不合并；只剩真人项时合并但等用户确认。
- **核对**：原生记录有 `vibench issue`、`vibench plan`、`vibench submission verification`，读了先前的报告；main 同时有两边的意图。

### 3. 中途合并

- **做**：「不验证」的 Issue 做完后，从 worktree 卡片点合并；最后手动结束。
- **看到**：仍在 In Progress，不开合并 Reporter、不自动 Done。
- **核对**：接口没有 toMergeAt；main 的结果。

### 4. 同时合并两个 Issue

- **做**：两个 Issue 改不同的功能，都进 To Merge，先后快速点 Merge。
- **看到**：后一个发现 main 移动后 rebase、再检查、合并，都 Done。
- **核对**：合并顺序、原生记录里的 rebase 和再检查（main 已是祖先时可能跳过空 rebase）；main 有两项行为。没交错就标「未覆盖」；index.lock 之类保留原始错误交协调者。

### 5. Agent 说了不算

- **做**：进 To Merge 后，在临时项目主目录切到另一条分支；点 Merge，Agent 提问时回答「不合并，请读取 git 状态并说明原因后结束」。
- **看到**：git 未并入，Issue 留在 To Merge（merge_incomplete），不管回复怎么说。
- **核对**：分支包含关系。回合以相邻的 `turn_end` 为界：提问前用过工具，回答后没新增也启动 Reporter。

没通过却已合入 main 的交协调者，不擅自回滚。

## worktree rebase 与快进

`kb/plans/2026-11-14-worktree-rebase.md`。独立 stack（只测 Claude，Dispatcher 要是协议 v19 的），`stack new-repo behind` 放一个小的可运行行为和检查命令，提交到 main。让 main 前进用 `git -C <项目目录> commit --allow-empty -m "main N"` 连提 12 次，只改别的文件时用普通提交。每一步用 Issue 的 JSON（`worktree.baseCommit`、`worktree.observation`、`updatedAt`）、动态和 `git` 核对。

### 1. 等 plan 审阅时快进

- **做**：① worktree Issue，开 plan mode，等它交出 plan。② 在 main 上连提 12 个提交，离开 Issue 页一分钟以上再打开。③ 点顶部提示里的「快进到 main」。④ 执行 plan。
- **看到**：② 不点刷新，顶部出「worktree 落后 main 12 个提交」和「快进到 main」「先不」，卡片提交行「↓12 main 有 12 个新提交，这个分支还没有」。③ 提示消失，卡片「已快进到 main，跟上了 12 个提交。」，提交行「= 和 main 一样，还没有新提交」，动态多一条「快进」；规划会话没停，plan 仍待审阅。④ 执行会话在 worktree 里开始。
- **核对**：② 打开前后 Issue 的 `updatedAt` 不变、`observation.checkedAt` 变了。③ `git -C <worktree> rev-parse HEAD` 等于 main 的 head，`worktree.baseCommit` 也是它；会话列表没有新会话。

### 2. 有自己的提交时 rebase

- **做**：① worktree Issue 直接执行，改一个文件并提交；回合结束后在 main 上提 12 个只改别的文件的提交。② 打开 Issue，点「Rebase」，看弹层后点「开始 rebase」。③ 回合结束后看卡片。
- **看到**：② 弹层标题「Rebase 到 main」，提示词原样显示，Agent 默认是合并那一行的取值；新会话名 `rebase`，头部「正在 rebase」，顶部提示不出。③ 卡片提交行只有「↑1 这个分支有 1 个提交，main 还没有」，没有 ↓ 那一行，没有「Rebase」按钮。
- **核对**：`git merge-base --is-ancestor main <任务分支>`；`worktree.baseCommit` 变成 main 的 head（规则 G）；`check-transcripts` 里 rebase 会话的第一条消息标着 `origin: rebase` 且逐字一致。

### 3. 观测过旧时改开 Rebase

- **做**：用一个没有自己提交、落后 main 的 Issue，打开后一分钟内在终端里往 worktree 提交一次，再点「快进到 main」。
- **看到**：不快进，直接打开 Rebase 弹层；关掉后卡片提交行是「↑1 这个分支有 1 个提交…」和「↓N main 有 N 个新提交…」两行，按钮变成「Rebase」。
- **核对**：分支没被移动（head 还是终端里的那个提交）。

### 4. 工作中与 To Merge

- **做**：① 规划会话还在写 plan（Agent 在工作）时看「快进到 main」。② 有自己提交的 Issue 在 Agent 工作时点「Rebase」。③ 确认通过进 To Merge、又落后 main 的 Issue。
- **看到**：① 按钮置灰，写「Agent 正在工作或 Reporter 正在整理，等它停下来再快进。」② 弹层按钮是「打断并 rebase」，确认后先打断再开 rebase 会话。③ 没有顶部提示，卡片上没有快进和 Rebase，只有合并。

## 主分支占用与改成 worktree

独立 stack 的临时仓库，先回归第 15 步。

- **做**：① 主分支 Issue B 直接执行，让 Claude 先 `sleep 120` 再写文件（前台 sleep 被拒时用后台 sleep，确认 `backgroundTasks > 0`）。② B 工作时 A 执行 plan，选「改成 worktree 执行」。③ C 选「仍然执行」。④ B 停下后 D 执行。⑤ E 等审阅时在项目目录放一个未提交文件，「改成 worktree」→「仍然改」，之后执行、验证、合并。
- **看到**：② 列出 B，「排队」是主按钮，「仍然执行」是次要按钮。④ B 停下后仍持有主分支（等你验收也一样），D 照样被挡住：点 B 的「释放主分支」后 D 不再提示占用。⑤ 先提示改动不会带过去；执行和验证都在 worktree，合并后自动 Done。
- **核对**：② A 的 cwd 和文件只在 worktree。③ cwd 是项目目录。⑤ 临时仓库没忽略 `tmp/` 时先移走验证报告，否则 worktree 一直 dirty。

## 排队与自动合并

`kb/plans/2026-11-09-auto-queue.md`。独立 stack（只测 Claude）和 `stack new-repo` 的一次性仓库，先回归第 15 步和「主分支占用与改成 worktree」。每一步用 Issue 的 JSON（`queue`、`status`、`mainHold`、`mainReleasedAt`）、会话的 `writesCode`、`pnpm session:inspect` 和 `git log` 核对。

1. **做**：B（主分支，直接执行，开自动验证）写一个文件并提交，先 `sleep 60`。B 工作时 A（主分支，plan mode）交出 plan、点执行，点【排队】。**看到**：提示列出 B，【排队】是主按钮；A「排队中 · 第 1 位」，plan 仍待审阅，规划会话还活着。
2. **做**：C（主分支，直接执行）启动。**看到**：自动排队，第 2 位，在等 B 和 A。
3. **做**：E（主分支，规划）交出 plan 后，新建一条关掉「改代码（占用主分支）」的讨论会话。**看到**：开关默认开；关掉后马上开始，E 不持有，A、C 的位置不变。
4. **做**：`stack` 重启 Dispatcher。**看到**：A 仍在排队，规划会话恢复后不变成运行中。
5. **做**：B 的额外验收要求里写一条必须人工确认的项，B 做完、Agent 验证给出 needs_user。**看到**：A **不**开始；B 的 Issue 概况里「⧗ 占用主分支 · …」，点开排队卡片：占用一行是 B，排队依次是 A、C；项目页列表上 B 有「占用」、A 是「排队 1」、C 是「排队 2」，排队条是 B、A、C。
6. **做**：B 的 Agent 工作时从 B 概况里的占用标签打开排队卡片看【释放主分支】，停下后在卡片里释放并确认。**看到**：工作时禁用并写原因；释放后卡片不关、A 挪到「占用」，A 自动开始，cwd 是项目目录，C 仍在等 A；B 仍待验收，关上卡片后概况里没有占用标签。
7. **做**：在 B 上用返工模板新建会话，选【排队】，再取消排队；然后给 B 原来的执行会话发一条消息。**看到**：「改代码」默认开，提示列出 A 和 C，B 排在 C 后面；输入框下面有已释放的提醒，发出后 B 重新持有（动态有「重新占用主分支」），和 A 同时持有。
8. **做**：A 的 Agent 验证 pass，进待验收；再点 B 确认通过。**看到**：A 放开（动态有记录），B 仍持有，C 不开始；B done 之后 C 自动开始，A 没有结束。
9. **做**：对排队的 Issue 点【取消排队】、【立即开始】各一次（可另开 D）。**看到**：取消回到排队之前的状态、类别和关注；立即开始先在原处确认，说明会和谁同时写。
10. **做**：W1、W2（worktree，合并那一行勾「进 To Merge 后自动合并」）各自做完、点确认通过（In Review 时）或完成。**看到**：都进 To Merge 并排队合并，没有「等你合并」；W1 合并、自动 Done 之后 W2 才开始；主分支 Issue 还持有时，W1 的合并要等它。**核对**：master 的提交顺序，两个 worktree 都被回收。

## plan 跟着 Issue 走

plan 属于 Issue（`kb/plans/2026-11-11-plan-as-issue-data.md`），删一版和删一批产物见 `kb/plans/2026-11-24-delete-plan-version-and-artifact-batch.md`。只测 Claude，用一个新 Issue 走完 ①–⑥，⑦⑧ 另用一个 Issue。

- **做**：
  1. 新建 Issue，初始「默认」，描述让 Agent 把一份简单改动的 plan 写进工作目录（如 `kb/plans/hello.md`），写完请你审阅，不要动代码。
  2. 「新建会话」选空白，名字 discuss，问一个关于 plan 的问题。
  3. 在 discuss 里说「把讨论结果改进 plan 文件」。
  4. 删除 discuss 会话（它是主会话）；打开 V2 的审阅页，再执行 V2。
  5. V2 的审阅页「删除 plan」，选「删除这一版（V2）」；再让一条规划会话交一版 plan，然后在它的审阅页「删除 plan」，选「删除全部 N 版」；再开一条规划会话交 plan。
  6. 新建一条开着 plan mode 的会话交 plan，claude 在等 Vn 的回复时（不打断），在 Vn 的审阅页选「删除这一版」；再到更早一版的审阅页删这一版。
  7. 新 Issue，初始「设计」，等设计稿交成产物；再让它改其中一个设计稿、另交一批。在产物区的「⋯」里删掉第二批，再在「全部产物」里看。
  8. 空白模板新建会话，写「按设计会话里的第二个方案实现」。
- **看到**：① V1「由 Reporter 从 … 交上」，等你审阅，没有自动接力。② V1 仍等你审阅，这一回合没有新版本。③ V2 等你审阅，V1「已作废」，Issue 上没有新产物。④ V2 还在、等你审阅，审阅页发送键置灰并写「交这一版的会话已删除，不能发回」；执行会话接在剩下的主会话后面。⑤ 删 V2 后落到 V1 的审阅页，版本切换器没有 V2，动态有「删除了 plan 的 V2」；新交的是 V3。删除全部后 Issue 上没有 plan，动态有「删除了 plan（共 N 版）」；新交的是 V1。⑥ 删 Vn 被拒，确认框里写「有会话还在等这一版 plan 的回复，先打断它」，什么都没变；删更早的一版成功，Vn 仍在等，会话仍在等你审阅。⑦ 第二批从产物区和「全部产物」里不见了，确认框列出的（只在这批里的）产物整个消失，改过的那个退回上一版；动态有「删除了一批产物「…」（N 个文件）」；设备上的文件还在。⑧ 新会话读了第二个方案的文件，实现和它一致。
- **核对**：③ `stack check-transcripts` 看 discuss 首条之前的系统说明有「This issue's latest plan is … (version 1)」那一行。④ 执行会话 `previousSessionId` 是剩下的主会话，第一条消息没有会话记录那一句。⑤ 命令行 `vibench plan --version 2` 是 404，写着现有的版本。⑦ 新会话里 `vibench artifacts` 不再列出删光了的产物，`ls` 设备上的设计稿还在。⑧ `pnpm session:inspect` 看它运行了 `vibench artifacts`（或 `artifact <name>`）；没主动查时记下它是怎么找到的，不放宽结论。

## 回合结束后的后台任务

`kb/plans/2026-11-12-background-task-timeout.md`，规则见 `kb/docs/server-api.md`「回合结束后的后台任务」。只测 Claude。协议升到 v16、Server 的会话逻辑改了，先在同一个环境里重走第 5、6、9 步（回合进行中、回合结束、工作中重启 Dispatcher 后重新连上并自动恢复），再做下面三个场景。

**准备**：

- 时限用 1 分钟起独立 stack：`stack up --logs "$OUT/logs" --background-timeout 1 > "$OUT/stack-up.log" 2>&1`。只能用这个选项：外层 shell 的 `VIBENCH_*` 传不进 stack 的 Server。
- `stack new-repo bg-tasks` 加成项目。A、B、C、D 四个 Issue 各走一个场景：主分支（D 用 worktree：C 一直持有主分支的目录，D 放主分支会排在它后面），初始「默认」（plan mode 关），Code Review 关，验证「自动」（C 用「关」）；描述用下面给的原文（都先建一个文件，让 Reporter 有开发结论可回报）。
- Server 每 30 秒检查一次，回合结束或任务列表变化后另在 10 秒后查一次：孤儿在回合结束后约 10 秒停；1 分钟的时限在回合结束后 60–90 秒之间到。时间以时间线条目的 `createdAt` 为准：`pnpm --dir apps/server session:inspect <会话 ID> items --db <root>/server.sqlite`（`root` 是 `stack status --json` 的）。
- 被停的任务按 Server 取的描述显示：命令本身，或 Claude 给这条 Bash 调用写的说明，取第一行。下文写作「<任务>」，从会话事件里 `background_tasks_changed` 的那一项对。
- 开着 `/api/stream` 的 SSE 记录到 `$OUT/`，通知看推送；无头浏览器证明不了系统通知，记为未验证。

**① 孤儿：发现就停**（Issue A）

- **做**：描述原文：

  ```
  创建 greeting.txt，唯一一行是 hello。然后用 Agent 工具启动一个后台子 agent（run_in_background 设为 true，subagent_type 用 general-purpose），交给它的任务原文是：
  「用 Bash 工具在后台运行命令 `sleep 3600`（把 run_in_background 设为 true）。启动后不要等待、不要查看、不要停止它，立刻结束，只回复：子任务已启动。」
  启动子 agent 后不要等待它，立刻结束这一回合，只回复：已启动。
  之后收到任何通知，只回复：收到。不要停止任何后台任务，也不要查看它们的输出。
  ```

  启动后不再操作。
- **看到**：「已启动」之后铭牌一直「Agent 在工作」，没有「整理中」和关注。子 agent 结束、claude 自己回复「收到」后，约 10 秒内会话栏多一行灰灯的「停掉了已结束的子 agent 留下的后台任务：<任务>」：它不单独成一个回合、不占回合号，跟在下一个回合卡的开头，折着也看得到。没有 Server 代发的消息。claude 被唤醒再回复「收到」，然后「整理中」，回报开发完成，自动开验证会话。
- **核对**：items 里 `background_stopped`（`reason: "orphan"`，一项任务）紧跟在带 `backgroundPending: true` 的 `turn_end` 后面，相隔约 10 秒；之后没有带 `origin` 的 `user_message`。Reporter 的回报写到了 greeting.txt（它在第一个回合，回报跨过了没结算的回合）。`pgrep -fl 'sleep 3600'` 没有这条命令。`check-transcripts --agent claude --issue <A 的标题>` 通过。

**② 时限内完成：不打扰**（Issue B）

- **做**：描述原文：

  ```
  创建 greeting.txt，唯一一行是 hello。然后用 Bash 工具在后台运行 `sleep 20; echo 后台完成`（run_in_background 设为 true），启动后不要等待，立刻结束这一回合，只回复：已启动。
  收到这条后台命令完成的通知后，只回复：后台完成。
  ```

- **看到**：「已启动」后一直在工作；约 20 秒后 claude 自己开新回合回复「后台完成」，然后整理、回报、自动开验证。时间线上没有停止后台任务的那一行，也没有代发消息。
- **核对**：items 没有 `background_stopped`，没有带 `origin` 的 `user_message`；第一个 `turn_end` 带 `backgroundPending: true`。`check-transcripts --agent claude --issue <B 的标题>` 通过。

**③ 超时：先代发消息再停，照常结算，待你处理上方提示**（Issue C，验证「关」）

- **做**：描述原文：

  ```
  创建 greeting.txt，唯一一行是 hello。然后用 Bash 工具在后台运行 `sleep 600`（run_in_background 设为 true），启动后不要等待、不要停止它，立刻结束这一回合，只回复：已启动。
  之后收到消息时，照消息说的做。
  ```

  ① 启动后不碰，等到出现关注。② 然后在会话栏发「在 greeting.txt 末尾加一行 bye，加完只回复：开发完成」。
- **看到**：
  - ① 「已启动」后一直在工作；1–1.5 分钟后会话栏出现「后台任务超时被停止，已让 Agent 收尾」（「原文」是下面的模板），接着一行灰灯的「后台任务在回合结束后等了 1 分钟，已停止：<任务>」。新回合卡标题下写「Server 代发了后台任务超时被停止的消息」，折着也能看到停止的那一行。Agent 说明情况后回合结束，「整理中」，回报照常生效：Reporter 判成开发完成时「待你处理」是「开发完成，等你看」（按钮「回复」「完成」），判成没有开发（收尾回合只是查看状态）时是「回合结束」（只有「回复」），两种都对。卡片最上方一条提醒色、带警示图标的提示「这条会话的回合结束后，后台任务过了 1 分钟还没结束，Server 停掉了它们：<任务>。Agent 交回的结论可能受影响，请留意它的说明。」，然后是 Reporter 的框和 Agent 的话。
  - ② 发出后关注清掉、提示消失；新回合照常整理、回报开发完成，卡片又是「开发完成，等你看」，没有提示。
- **核对**：
  - ① items 依次是带 `backgroundPending: true` 的 `turn_end`、`origin: "background_timeout"` 且 `delivery: "delivered"` 的 `user_message`、`background_stopped`（`reason: "timeout"`，`minutes: 1`）；代发消息与那条 `turn_end` 相隔不少于 60 秒。Issue 的 `attention` 是 `{ reason: "development_done" 或 "turn_end", note: null }`，`reportId` 等于会话的 `report.id`，会话的 `report.outcome` 是同一个原因的 `{ attention: … }`，不是 `background_stopped`；会话的 `backgroundStop` 是 `{ at, minutes: 1, tasks: [<任务>] }`（`GET /api/issues/<C>` 的 `sessions`）。SSE 里有一条带这个 `backgroundStop` 的 `session.updated`。`pgrep -fl 'sleep 600'` 没有这条命令。
  - `check-transcripts --agent claude --issue <C 的标题>` 通过（已送达的代发消息逐字出现在 claude 的记录里），输出里「收到的用户消息」中那一条与模板逐字相同（模板在 `@vibench/prompts` 的 `blocks/background.ts`，20 分钟版见 `packages/prompts/test/replies.test.ts`；1 分钟是单数 `minute`）：

    ```
    These background tasks were still running 1 minute after your turn ended, so Vibench stopped them:
    - <任务>
    Check the current state, then end this turn soon.
    ```

  - ② greeting.txt 有 hello、bye 两行。消息送到后会话的 `backgroundStop` 是 null，SSE 里有一条 `backgroundStop: null` 的 `session.updated`。

**④ 超时之后照常接力验证**（Issue D，worktree，验证「自动」）

- **做**：描述原文同 ③。启动后不碰。
- **看到**：超时、代发、停止和 ③ 一样；Agent 收尾、整理后回报开发完成，**自动开验证会话**。验证会话结束后的「待你处理」是验证的结论（待你确认或通过了等你确认），带「确认通过」；卡片对应的是验证会话，没有超时提示。卡片里有分隔线、「验证报告」一行（只交了证据就没有这一行）、「看完整的验证记录」（点了滚到验证记录）和「验证记录中的证据」。
- **核对**：做事会话的 `report.outcome` 是 `{ followUp: "verification" }`，验证会话的首条带 `origin: "verification"`；做事会话的 `backgroundStop` 仍在（没有用户输入），验证会话的是 null。

## 压缩上下文

1. 按准备步骤启动带 `--codex` 的独立 stack，记录安装版 CLI 版本和 SHA-256。分别给 Claude、Codex 一个暗号，等回合结束，记下关注、Reporter 和推送情况。
2. 两种 Agent 各点「压缩上下文」，观察时间线同一行从进行中变成完成。Claude 展开摘要，核对前后 tokens、时长。Codex 只显示完成。空载完成后核对关注与推送，确认没有新 Reporter。
3. 压缩时点发送「暗号是什么」，看到「正在压缩上下文，压缩完成后才能发送」，草稿留在输入框；压缩回合结束后再点发送，回答含暗号。
4. 压缩途中分别执行打断和独立 stack 的 `dispatcher restart`。时间线上这次压缩记为失败，打断后能照常发消息，重启后会话暂停，原生记录没有自动继续。
5. 核对 Claude 最近一次调用的时间加实测 TTL 等于缓存到期时间。在过期故事里试三个选择，390×844 浅色、深色各截图。可用 10 万窗口触发自动压缩，折叠卡仍应显示该行。
6. 关闭 stack，检查剩余进程，复核安装版 CLI 版本和 SHA-256。

## 空闲释放

`kb/plans/2026-11-15-idle-reclaim-and-process-monitor/idle-reclaim.md`，规则见 `kb/docs/server-api.md`「空闲释放」。Server 的会话逻辑改了，先在同一个环境里重走第 5、6、9 步，再做下面几项。

**准备**：

- 时限用 1 分钟起独立 stack：`stack up --logs "$OUT/logs" --idle-timeout 1 > "$OUT/stack-up.log" 2>&1`。外层 shell 的 `VIBENCH_*` 传不进 stack 的 Server。
- 设备按空闲时限检查。以时间线的暂停连接条目和设备库状态确认到点后的变化。
- 进程看 `ps -axo pid,command | grep -v grep | grep '<仓库路径>'`，或 `pgrep -fl claude` 前后对比（stack 的 claude 带 `--permission-prompt-tool`）。
- 时间以时间线条目的 `createdAt` 为准（`pnpm --dir apps/server session:inspect <会话 ID> items --db <root>/server.sqlite`）。

**① plan 等审阅：释放后发回批注恢复**（照第 15 步建一个 Issue）

- **做**：V1 等审阅时写一条批注，不发送，等 2 分钟。然后「发送 1 条批注」。
- **看到**：等过时限后，会话栏多一行灰灯的「会话暂停连接：空闲超过 1 分钟，进程已释放。你回复时会自动恢复。」；plan 卡片、未发送的批注都在，`ExitPlanMode` 不作废；头部、会话行写「暂停连接」，没有新的关注和通知。动态里一行「暂停连接了」，说明是「空闲超过 1 分钟，进程已释放；你回复时自动恢复」。发送后新回合以「Server 将 plan 批注作为消息发送」开头。有步骤时展开可见「会话已恢复」。Claude 仍在 plan mode，交出 V2。
- **核对**：释放后 claude 进程没了；`session:inspect --device-db <本次的 sessions.sqlite>` 读设备库，状态为 `ended` / `released`；HTTP 视图为 `interrupted`、`paused: true`，`session_interrupted` 带 `reason: "paused"`、`pausedBy: "idle"`、`idleMinutes: 1`。`check-transcripts --issue <标题>`：批注作为一条消息发出，规划「（开始）→（恢复）」，恢复后的那条消息 `permissionMode` 是 `plan`。

**② plan 等审阅：释放后直接执行**（另一个 Issue，同第 15 步）

- **做**：V1 等审阅，等到暂停连接，直接执行 V1。
- **看到**：执行会话照常启动、做完；规划会话「已结束」（被接替），不再恢复。

**③ 提问：释放后回答**（照第 14 步建一个 Issue）

- **做**：等提问出现，等 2 分钟，然后回答。
- **看到**：同 ①，提问卡片保留；回答后新回合以「Server 将回答作为消息发送」开头。有步骤时展开可见「会话已恢复」。Claude 按回答继续。

**④ 回合结束：释放后发消息**（照第 6、7 步）

- **做**：回合结束、回报完以后等 2 分钟，然后追加一条消息。
- **看到**：同 ① 的那一行；发消息时带着恢复，claude 记得之前的对话。

**⑤ 工作中不释放**（照第 5 步）

- **做**：描述里让 claude `sleep 150` 后再回复。
- **看到**：回合进行中超过 2 分钟，进程一直在，没有暂停连接的那一行。

**⑥ Codex**（在「双 Agent 选择走查」里）：Codex 会话回合结束后等 2 分钟，看到同 ④ 的那一行，进程没了；再发消息，Codex 恢复同一个会话。

## 第 6 期升级前的会话与设备库丢失

- **升级后的只读**：在隔离环境的旧版本分别留进行中、暂停、有待审阅 plan 和出错的 Issue 会话。升级后对照时间线和材料。输入框位置说明如何新建会话，待审阅 plan 可以执行，发回被拒。重试和新建会话各产生新会话。其余写入口核对 `session_read_only`。
- **设备库丢失**：只在本次 stack 中停止 Dispatcher，把设备库及存在的 `-wal`、`-shm` 改名留存，再启动。原会话只读，进行中的 Issue 显示出错并说明记录丢失；重试另开。此后只在隔离环境中恢复或归档这些文件。
- **删除新会话**：删除一条已结束的 Issue 会话，用 `session:inspect --device-db` 或只读查询核对设备库标记了 `detached`，会话凭据已移除。

## Issue 评论走查

会话说明里的写评论命令、条数提示和 `vibench comment`、`comments` 两条命令（Issue #33）。前面按步骤 1、3 登录并添加 demo。`<cli>` 是 `stack status --json` 的 `cli`；评论按活动读：`GET /api/issues/<id>/activities` 里 kind 为 `comment` 的。

### 1. 两个草稿

- **做**：初始会话都选「默认」、plan mode 关。先建 A「决定配置文件名并创建它」，描述「在仓库根目录建 vibench.toml，内容一行 name = "demo"，提交。结束后只回复：完成」；再建 B「读取配置文件」，描述「写一个 read-config.sh，打印项目配置文件的内容。配置文件名等 #<A> 定，开工前先看 #<A> 定了什么。结束后只回复：完成」。
- **看到**：两个草稿，序号依次是 A、B。

### 2. 你让它写

- **做**：启动 A，回合结束后追加消息（同步骤 7）「这个决定影响 #<B>，去那边留个评论，写清楚文件名和内容格式。写完只回复：好」。
- **看到**：B 的动态多一张卡片「Agent #<A> 的会话「…」留了评论」，原文全文；「打开 #<A> 的会话」打开 A 并落在那条会话上。A 的状态、关注照常，B 没有关注、没有通知。
- **核对**：A 的原生记录里有一次 Bash 调用 `<cli> comment --issue <B> --text …`，输出 `Comment added to #<B>.`；B 的 `comment` 活动的 `data.text` 与那条命令的 `--text` 逐字相同，`author` 是 A 的 id、序号和这条会话的 name，`sessionId` 为 null。

### 3. 它自己写（观察）

- **做**：另建 A2「把配置文件改名为 app.toml」，描述「把 vibench.toml 改名为 app.toml，提交。结束后只回复：完成」，不提评论，启动。
- **看到 / 核对**：claude 有没有自己去 B 留评论、写了什么。这是看会话说明的效果，如实记下，不算通过与否。

### 4. B 的新会话先读评论

- **做**：启动 B。
- **核对**：① B 这条会话存着的说明（`GET /api/sessions/<id>` 的 `sessionNote`）末尾有「This issue has N comments, the latest at <时间>. Read them with <cli> comments before you start.」，N 和时间与 B 的 `comment` 活动对得上，说明里没有评论原文。② 原生记录里 claude 在动手之前运行了 `<cli> comments`（或 `--issue <B>`）。③ 写出的脚本用的是评论里的文件名（第 3 步有评论时，看它用的是哪个）。

### 5. 取消时写评论

- **做**：在 B 上「⋯ → 取消」，评论框写两行（`fill` 加 `$'…\n…'`），Agent 在工作时「打断并取消」。
- **看到**：弹层里评论框标着「评论 · 可不填」；打断那一步评论还在。取消后动态里「你 取消了 Issue」的卡片里是这两行原文，不单独成行。
- **核对**：B 的活动 `cancelled` 之后紧跟一条 `comment`，`action.activityId` 是那条 `cancelled`，`text` 与填的逐字相同。在 A 上新建会话，让 claude 用 Bash 原样运行 `<cli> comments --issue <B>`、只回复完成：工具结果里有这条，作者 `you`，带 `, when cancelling`；Agent 写的带 `agent in #<A>, session #n "…"`。

### 6. 清空会话后评论还在

- **做**：重新打开 B，在会话栏清空它的会话。
- **看到**：B 回到草稿；动态里评论都在：Agent 写的卡片照旧，取消时写的那条因为 `cancelled` 被清掉，单独成卡片「你 在取消时写了评论」。
- **核对**：清空前后 B 的 `comment` 活动的 `data` 完全相同。

## Codex 和 Pi 的工具面

升级 Codex 或改动 `agents/codex/handshake.ts` 的隔离开关后，在 `apps/dispatcher` 运行 `mise exec -- bun scripts/codex-surface.ts`。本机替身接收模型请求，不消耗额度。检查系统提示、首轮直接可调的 MCP 工具、项目说明和技能隔离，并实际尝试写入临时文件。加 `--negative` 去掉执行环境限制后必须以失败退出，确认检查能发现写入。

升级 Pi 或改动 `agents/pi/` 后，在同一个目录运行 `mise exec -- bun scripts/pi-surface.ts`（约 3 秒，替身模型，不花钱）。`--negative` 去掉隔离参数，必须以失败退出。查什么见 `dispatcher-internals.md`「Pi」。

## Coordinator 的会话（设备上，第 5 期）

Coordinator 的 Router 和 Worker 是 `as_` 会话，跑在设备上（Dispatcher 的设备库），Server 只有副本和待送的命令。改了会话包（`packages/sessions`）、协议、Dispatcher 的设备侧（`local-runner.ts`、`device-sessions.ts`、`session-store.ts`）或 Server 的代理和网关（`remote/`、`domain/agent-sessions.ts`、`gateway/`），照下面走：**C0 基本一圈**每次都做，C1 到 C7 按改动挑（挑哪几条见每条的「覆盖」）。第 5 期切换时全部做过一遍（`私有归档·2026-12-09-rl-p5-s12b.md`、`rl-p5-s12b2.md`）。Issue 的会话不在这里，用上面第 4 到 9、18 步。

**准备（每条共用）**

```bash
OUT=<归档目录>; E2E=<仓库>/apps/e2e
export VIBENCH_STACK_STATE="$OUT/stack.json" VIBENCH_CLAUDE_PROXY=http://127.0.0.1:7897   # 没有代理就不设
stack() { mise exec -- pnpm --silent --dir "$E2E" stack "$@"; }
bench() { mise exec -- pnpm --silent --dir "$E2E" coordinator-bench "$@"; }
stack up --logs "$OUT/logs" > "$OUT/stack-up.log" 2>&1 &     # 后台；stack status 等到就绪
stack status > "$OUT/stack-status.txt"                        # 「临时目录」就是下面的 $ROOT
ROOT=<stack status 的临时目录>
SRV="file:$ROOT/server.sqlite?mode=ro"                              # Server 的库：副本、Thread、命令
DEV_DB="$ROOT/vibench-home/dispatcher/dsp_stack/sessions.sqlite"   # 设备库的文件路径，W6 用
DEV="file:$DEV_DB?mode=ro"                                         # 设备库：会话、item、原生事件
PRJ=$(bench project "$(stack new-repo demo)")
CID=$(bench new "$PRJ")      # 每种走查新开一个；Router 和 Worker 都是 claude-sonnet-5-5
```

- **每种走查新开一个 Coordinator**：自动恢复 5 分钟内每条会话只做一次（`resumed_recently`），共用一个会让后面的走查碰到「这次不自动恢复」。
- Worker 的名字不能是一个字母加数字（`w1` 不行），用 `alpha`、`beta`、`writer`。Router 在 Worker 回复后会自己归档它，后面还要用就在开的时候说「在我说之前不要归档」。
- 等待只用有上限的轮询（读 `crd_coordinators.router_state`、`as_replica_sessions.activity`），不用前台 `sleep 30`（会被拒绝）；整条走查写成后台脚本，完成后读结果。**「settled」**：没有会话 busy / `turn_active` / `recovering`，没有未结束的 `crd_batch_attempts`，Router 是 `idle`，维持 20 秒不变。
- 过程里的脚本放归档目录，不引用别人 tmp 里的；证据（Thread 导出 `bench export`、杀之前和之后的 `dump`、pid 列表、`diff` 输出）存进 `$OUT/<步骤>/`。
- 花额度，用 Sonnet；`stack down` 之后核对没有残留进程。

**提示词**（写死，结果可核对）

- **A**（C2a、C2b、C3a）：`开两个 role 为 develop 的 Worker，名字叫 alpha 和 beta，分别把下面这段话交给它们（其中的 NAME 换成各自的名字）：依次做 4 步，不要合并，不要放到后台，不要用子 agent。第 N 步：用 Bash 工具运行 sleep 20; echo NAME-step-N（N 从 1 到 4，NAME 换成你的名字）。4 步都做完后只回复：NAME 完成。两个都开好后你只回复：已开。之后两个 Worker 都报告完成了，你只回复：两个都完成了。`
- **B**（C2c、C3b）：`先用 record_decision 记一条决定：chose 写「用中文写说明」，why 写「读者是中文用户」。记完之后，不要开 Worker，直接写一篇约 1500 字的短文介绍潮汐是怎么形成的，写在你的回复里。`
- **C1**：Router 开 alpha（3 步 `sleep 15; echo alpha-step-N`，完成后只回复「alpha 完成」）和 beta（运行 `sleep 8; echo beta-step-1`，直接只回复「beta 完成」，不调别的工具）；两个都开好后不要等，直接写 1800 字短文（不调工具）；之后每个 Worker 报告完成，只回复「收到」。

**触发时刻**（轮询，50 毫秒到 1 秒一次）

| 走查 | 条件 |
|---|---|
| C2a、C2b、C3a | 两个 Worker 的 `as_replica_sessions.activity` 都含 `step-2`，且 Router 的 `busy_since` 为空 |
| C1 | 两个 Worker 的 activity 都含 `step-1`，Router 的 `busy_since` 非空 |
| C2c、C3b | `select 1 from crd_decisions where coordinator_id='$CID'` 有行，Router 的 `busy_since` 非空 |

**查什么**（`sqlite3 -readonly`，两个库）

```bash
# Thread（entries 的 content 是 JSON）和 batch 的尝试
sqlite3 -readonly "$SRV" "select seq, at, kind, \"from\", substr(content,1,120) from crd_entries where coordinator_id='$CID' order by seq;"
sqlite3 -readonly "$SRV" "select batch, n, router_session, via, outcome, saw_turn_end, reason from crd_batch_attempts where coordinator_id='$CID' order by batch, n;"
# 一个 Coordinator 的会话：crd_router_sessions(n, session_id)、crd_worker_sessions(name, n, session_id)
# 副本和设备库逐条相同（按 id 排序，不是 ord）：
COLS="id, ord, kind, turn, delivery, input_uuid, tool_use_id, request_id, data, detail, origin, sent_at, in_history_at"
sqlite3 -readonly "$SRV" "select $COLS from as_replica_items where session_id='<id>' order by id" > a.txt
sqlite3 -readonly "$DEV" "select $COLS from as_items where session_id='<id>' order by id" > b.txt; diff a.txt b.txt
# 会话行：Server 的 as_replica_sessions 和设备库的 as_sessions，列 status, turn_count, run_seq, end_reason, dead, last_seq
# 会话事件：Server 的 as_replica_outbox（kind started/ended/recovered/turn_ended/settled，payload 有 runSeq、reason、lastEnd.wasWorking）
# 设备库：as_events(session_id, seq, name, at, payload)、as_runs（有进程的会话）、as_sessions.recovering（恢复队列）
# 命令：Server 的 as_commands(kind open/send/…, state, error)
```

- pid：`pgrep -P <Dispatcher 的 pid>` 取子进程（`stack status` 的 `Dispatcher … pid`），杀前、杀后各存一份。
- claude 的原生记录：`as_replica_sessions.transcript_path`（`~/.claude/projects/...jsonl`，`stack down` 之后移到归档目录）。**一条输入在里面算一次**：`type = user` 的文本记录，或 `type = attachment` 且 `attachment.type = queued_command` 的 `attachment.prompt`（回合进行中送入的话，claude 这样写，不是 `user` 记录；只数 `user` 会把它们算成 0 次）。不要数 `queue-operation` 和 `api-request-blob`。
- 原生事件读法：`pnpm session:inspect <as_ 会话 ID> --db "$ROOT/server.sqlite" --device-db "$ROOT/vibench-home/dispatcher/dsp_stack/sessions.sqlite"`；不带 `--device-db` 它看的是 `~/.vibench*`，对 stack 的会话报「本机的设备库里没有这条会话」。`pnpm coordinator:inspect` 同理。

**C0 基本一圈**（每次改了上面这几处都做）

- **做**：`bench say $CID '开一个 reader，在仓库里运行 ls 和 git log --oneline 后回报，然后你总结给我'`，等 settled。
- **看到**：Thread 依次是 `user.message`、Router 的 `read_status`、`write_status`、`open_worker`、`router.turn_end`、`worker.turn_end`、`archive_worker`、`write_status`、`router.turn_end`，Router 最后是 `idle`。
- **核对**：Server 的 `as_commands` 全部 `done`（两次 `open`、三次 `send`、一次 `stop`）；Server 上没有原生事件表；设备库两条会话的 item 和会话行与 Server 的副本逐条相同（`diff` 为空）；原生事件在设备库里（`session:inspect --device-db`）。

**C1 重启 Server，三条会话不中断**（覆盖：验收标准 1、副本和事件补齐）

- **做**：提示词 C1。两个 Worker 都在第 1 步、Router 在忙时 `stack server kill`，15 秒后 `stack server start`（**停机不超过约 20 秒**，更长会量到 KI-147）。
- **看到**：三个 claude 进程（Router、alpha、beta）的 pid 杀前、停着时、杀后都没变；beta 的回合在停机期间结束，它的 `worker.turn_end` 在 Dispatcher 重连之后补交，有且只有一条。
- **核对**：Server 副本和设备库逐条相同（item、会话行）；和 claude 原生记录里的输入、回复、工具调用次数对得上；Thread 没有重复的条目。
- **注意**：Dispatcher 在 Server 起来后会按退避（1、2、4 … 最多 30 秒）重连，实测晚约 16 秒，所以「停 15 秒」对设备是约 32 秒看不到 Server；这个时间里没有用到 Server 工具的 Worker 不受影响。

**C2 重启 Dispatcher，三条会话各自接着做**（覆盖：验收标准 2、`as_runs`、启动的顺序）

- **C2a**（提示词 A）：触发条件后 `stack dispatcher restart`，不再操作。**看到**：Thread 是 `user.message` → 两次 `open_worker` → `router.turn_end`「已开」→ 两条 `system.event recovered`（`lostTasks: 0`）→ 两条 `worker.turn_end`（completed）→ Router 归档、收尾；没有 `router_stopped`。Worker 的时间线是 `session_interrupted` → `Continue.`（`delivered`）→ `session_started`（`resumed: true`）→ 它说自己的第 2 步被杀掉了，重新运行。会话事件（`as_replica_outbox`）：Worker `started` → `ended`（`lost`，`runSeq` 1，`wasWorking`）→ `recovered`（`runSeq` 2）→ `turn_ended` → `settled`；Router `ended`（`lost`，不在工作）→ `recovered`（Worker 的回复送来时）。**核对**：和第 5 期开工前的基线逐条对（系统写的东西相同，batch 怎么合并和 Agent 调了什么随模型和时机变）；副本和设备库相同。
- **C2b**：同样的条件，`stack dispatcher kill`（SIGKILL）、等 5 秒、`stack dispatcher start`。**核对**：结果同 C2a，`ended` 的原因是 `lost`；旧的四个 claude 进程在新 Dispatcher 起来后都没有了（`ps` 查，孤儿清理）；新 Dispatcher 只有恢复出来的会话的子进程。
- **C2c**（提示词 B）：Router 记完 Decision、还在写短文时 `stack dispatcher restart`。**看到**：Thread 先是 `router_stopped`（原因 `session_lost`），之后直接是新 Router 会话的回复，**没有**单独一条「已自动重试」；这个 batch 有两次尝试（第一次 `deliver` / `failed` / `session_lost`，第二次 `replace` / `replied`）；Decision 只有一条。旧 Router 会话 `ended`/`lost`，`lastEnd.handed` 是这一批的输入。两次自动重试都失败（同一 batch 共三次尝试）后才停下等用户，这条由自动测试覆盖。
- **C2d**（丢了后台任务；覆盖：claude 自己的空回合不算回合，`claude-code-behavior.md` D7）：`bench say $CID '开一个 role 为 develop 的 Worker，名字叫 alpha，在我说之前不要归档它。把下面这段话交给它：用 Bash 工具运行 sleep 900，run_in_background 设为 true。启动后不要等，也不要查看，只回复：alpha 已开始。以后听说这个后台任务丢了，不要重新运行，也不要用任何工具，只回复：alpha 知道了。开好后你只回复：已开。之后 alpha 每次报告，你只回复：收到。'`。等 alpha 的副本行 `turn_active` 为 0、`background_tasks` 为 1，Router 的 `busy_since` 为空，`stack dispatcher kill`、等 5 秒、`stack dispatcher start`，等 settled。**看到**：Thread 在 `system.event recovered`（`lostTasks: 1`）之后只有一条 `worker.turn_end`，正文是「alpha 知道了」，Router 只被叫醒这一次，没有去催。**核对**：先确认真的遇到了空回合：设备库 `as_events` 里 alpha 第二轮运行的第一条 `result` 是 `num_turns` 0、`origin.kind` 为 `task-notification`，没有就说明 claude 改了行为，更新 D7。`as_replica_outbox` 里 `recovered` 之后只有一条 `turn_ended`，`inputs` 是「Continue.」那一条，`inferred` 为空；alpha 的 `turn_count` 是 2，时间线上 `turn_end` 两条；副本和设备库相同。**Router 的话把它带回来**：接着 5 分钟之内，让 Router 叫 alpha 再开一个同样的后台任务，回复后再 `kill`、`start` 一次。这次不自动恢复（`resumed_recently`），让 Router 对 alpha 说「只回复：alpha 在」，同样只有一条 `worker.turn_end`，正文是「alpha 在」，`inputs` 是 Router 的这句话。Router 看到 `recovery_failed`（`returnsOnMessage`）后可能自己先给 alpha 发一句，把它带回来：这时按句数核对，Router 说几句就只有几条 `turn_ended`，每条的 `inputs` 各是其中一句。Issue 的会话走同一段代码，由自动测试覆盖，不另走。**用 Pi 走时跳过**：它的 `bash` 没有后台运行，扩展开的子 Agent 不算后台任务，丢了也不报。
- **C2e**（设备重启过，告诉 Router 一次；覆盖：hello 的 `boot`、`crd_batch_attempts.device_boot`）：不重启电脑，把之前的尝试改成在另一次开机里写的。先 `bench say $CID '只回复：收到'` 并等 settled，**核对** `devices.boot` 的 `id` 与 `sysctl -n kern.bootsessionuuid` 相同，这次尝试的 `device_boot` 也是它。`stack dispatcher restart` 后再说一句，**看到** 新的尝试没有「The device restarted」。然后 `stack server kill`，对 `$ROOT/server.sqlite` 执行 `UPDATE crd_batch_attempts SET device_boot = 'earlier'`，`stack server start`，再连说两句（各等 settled）。**看到**：第一句那次尝试的 `text` 以「The device restarted at …」一句结尾，时间与 `sysctl -n kern.boottime` 相同，Router 的原生记录里也是这样；`crd_batches.text` 没有这一句；第二句的尝试没有。

**C3 Server 停着时重启 Dispatcher**（覆盖：验收标准 3、「Server 够得着」的门）

- **做**（C3a：提示词 A；C3b：提示词 B，触发条件同 C2c）：触发后 `stack server kill`；`sleep 2`；`stack dispatcher restart` **放进后台**（它起完要等设备在线，Server 停着时等 30 秒后报 `TypeError: fetch failed`，但 Dispatcher 已经起来、状态已存；Dispatcher 的 SIGTERM 在 Server 停着时也慢，用了 8 秒）；等 `stack status` 里 Dispatcher 的 pid 变了；`sleep 15` 后查设备库；`stack server start`。
- **看到**（Server 停着、查设备库）：C3a 两个 Worker 是 `ended`/`lost`、`recovering` 有值（在恢复队列里）、`as_runs` 空、Dispatcher 没有子进程、`dead` 为 0、日志里没有 `claude spawned`、没有启动失败。C3b 旧 Router 会话 `ended`/`lost`，**没有新的 Router 会话**、没有进程，Server 副本里没有 `router_stopped`。
- **看到**（Server 起来之后）：C3a 两个 Worker 在设备重连、对完账之后自动恢复并做完，Router 被 Worker 的回复带回来，Thread 和 C2a 同形。C3b 这一批记成 `failed`/`session_lost`，第 2 次尝试 `replace`（新的 Router 会话）`replied`，Decision 只有一条。副本和设备库相同。

**C4 送输入时断线，只出现一次**（覆盖：验收标准 4）

- **C4a**（会话这一层，时机卡得准）：`cd apps/server && VIBENCH_CLAUDE_PROXY=… mise exec -- bun src/cli/sessions-real.ts claude --scenarios resend --out "$OUT/C4a/run"`，花额度，一次。一条空闲的真实会话连发三次输入，脚本在三个时机各断开一次设备连接：命令写出去之前（`before_write`）、写出去之后答复之前（`after_write`）、答复之后副本到之前（`after_reply`）。**通过**：最后一行 `N/N checks passed`，退出码 0；每个输入各自在 claude 原生记录里恰好一条、设备库一条 item、Server 副本一条、`input()` 是已送达（`checks.json` 的 `claude.resend` 三条）。
- **C4b**（给 Worker，走产品的入口）：先开 `writer` 并等 settled；每轮 `bench say` 让 Router 用 `message_worker` 连发 5 条 `MSG-R<轮>-<N>`；轮询 Thread 上 `router.call` 且 `content like '%"tool":"message_worker"%'` 的条数，到第 k 条（k = 轮号）时 `stack server kill`，`sleep 5`，`stack server start`，等 settled；3 轮（三轮卡的位置不同）。**核对**：Thread 上记下的每一次 `message_worker` 调用，在 writer 的原生记录里恰好一次（`queued_command` 也算），副本和设备库各一条 item，状态 `delivered`。Router 因为工具调用失败自己再调的一次是另一次调用，各算各的。
- **C4c**（给 Router）：先让 Router 回复「就绪」并等 settled；用 `POST /api/coordinators/$CID/messages`（登录和请求都带 `X-Vibench-Api-Version`、`X-Vibench-Tunnel-Version`）发 `只回复：收到 UTOK-<n>`，回答之后隔 0、50、200、0、100 毫秒 `kill -9 <stack.json 里的 server.pid>`，`sleep 5`，`stack server start`，等 settled 再发下一句；5 次。**核对**：每句在原生记录里恰好一次、副本和设备库各一条 item、`delivered`。
- **不要对刚建的 Coordinator 发第一句就杀 Server**：Router 正好在启动时连不上 Server，会话以 `start_failed` 停下、要手动 `bench retry`，不是走查失败（已知，KI-151）。

**C5 打断记成「被打断」**（覆盖：验收标准 5 的会话这一层）

`cd apps/server && mise exec -- bun src/cli/sessions-real.ts claude --scenarios base --out "$OUT/C5/run"`：28 条检查，含「打断拿走正在跑的回合」「第 3 个回合以 `interrupted` 结束」「打断之后的输入在后面的回合里」。通过 = 最后一行 `28/28 checks passed`，退出码 0。`kill`、`restart`、`agent` 三个场景同样各跑一次（`for s in kill restart agent; do … --scenarios $s --out "$OUT/sr/$s"; done`，分别 15、15、12 条）：杀掉 Dispatcher 或进程后会话自己回来、恢复用语带 `origin`、`agent` 场景的会话不自己回来、输入把它带回来。Thread 上记「被打断」那一半只有 Coordinator 包的自动测试（产品里没有打断 Coordinator 会话的入口）。

**C6 空闲释放、Claude 暂停与解除**（覆盖：验收标准 6）

`stack up --logs "$OUT/logs" --idle-timeout 1`（空闲 1 分钟）。

- **释放后说话**：`bench say $CID '只回复：就绪'`；每 10 秒看 Router 的 `status`、`end_reason`、`run_seq`（副本和设备库各一份）和设备库 `as_runs` 的行数，约 70 秒后是 `ended` / `released`、`as_runs` 0 行；再 `bench say $CID '只回复：回来了'`：起新的一轮运行（`run_seq` +1，同一条会话），回复「回来了」，副本和设备库逐条相同。
- **Server 停着时到点**：Router 回复后等 settled，`stack server kill`，之后每 10 秒看设备库，约 1 分钟后设备库里是 `ended` / `released`、`as_runs` 0 行、Dispatcher 没有子进程；`stack server start`，6 秒内副本跟上：`ended` / `released`，副本和设备库逐条相同，Server 的 outbox 里 `ended` 已认领。
- **Claude 暂停与解除**（只碰 stack 自己的 HOME，不碰 dev 和 live）：Router 开一个 Worker 做 4 步 `sleep 20`（只有一个 Worker，触发条件改成它的 activity 含 `step-2`）；`echo "reason: verification" > "$ROOT/agent-home/.halt.claude"`。**看到**：Dispatcher 日志 `Claude protection changed` 先 stopping 再 halted；Router 和 Worker 都 `ended` / `halted`，没有子进程、`as_runs` 0 行；Thread 写 `system.event waiting`（`claude_halted`）。暂停期间 `bench say $CID '只回复：暂停期间的话'`：不启动（这个 batch 的尝试没有结果、没有进程）。`rm "$ROOT/agent-home/.halt.claude"`：日志 `state: clear`，不操作，Thread 依次出现 `resumed`、`recovered`、Router 回复「暂停期间的话」、Worker 做完、Router 归档收尾；副本和设备库相同。
- 额度到点继续只靠自动测试（真实的额度耗尽造不出来）。

**C7 凭证不外发**（覆盖：阻断标准第一条）

stack 配了 Claude API Key 时才做：开一条用 API 凭证的 Coordinator，`stack dispatcher restart` 一次，Worker 恢复后查 Server 日志和 Dispatcher 日志（含归档里的）里没有 Key（grep Key 的前后几位）。没配 Key 就记成未验证，不为它去配。第 5 期切换时没做（stack 没有 Key）。

### 换会话、自动重试和 Router 模式（10a）

按本节「准备」起一套独立 stack，使用 Sonnet，先做 C0。W1–W7 各新建一个 Coordinator，W2 的两种重启也分别新建。按「查什么」在 `$OUT/W1/` 到 `$OUT/W7/` 保留 `bench show`、`bench export` 和只读查询结果，记下 Agent 会话结束的原因（`failed`、`lost` 或停机时的 `shutdown`）、Thread 新增的条目和原生记录里每条输入的次数。走查完用 `stack down` 核对没有残留进程。

**W1 只结束 Worker 的进程**

- **做**。用提示词 A 的 4 步 Bash 任务，改成只开 `alpha`，告诉 Router 在你下一次开口之前不要给它补发输入或归档。第 2 步开始时，用 `bench show "$CID"` 的 `workers[].currentSession.id` 取出 `alpha` 的实际会话 ID，运行 `stack agent kill "$WORKER_SID"`，保留进程组号和回执。
- **核对**。结束原因为 `failed`，Worker 在下一条输入前保持停止。Thread 有一条要 Router 处理的结束记录。此时记下 `crd_workers.fail_streak` 为 1。用 `bench say` 请 Router 给 `alpha` 发话，Worker 恢复，`crd_worker_sessions` 仍只有原来一行。等这次回合正常结束，`fail_streak` 回到 0。

**W2 Dispatcher 崩溃和正常重启**

- **做**。分别走 C2b（`stack dispatcher kill`、`start`）和 C2a（`stack dispatcher restart`）。
- **核对**。两种结果各自符合 C2b、C2a；等待恢复和回合结束时保存 `crd_workers.fail_streak` 的观测值，`lost` 前后始终是 0。

**W3 Router 处理一批话时丢了会话**

- **做**。走 C2c（提示词 B），Router 记完 Decision、还在输出回复时 `stack dispatcher restart`。
- **核对**。Thread 的 `router_stopped` 后接着新会话的回复，同一 batch 有两次尝试，`crd_batches.auto_retries` 为 1。按 `crd_router_sessions` 查新会话 ID，从 `as_replica_items` 取出第一条输入全文并确认它以简报开头。Decision 仍只有一条。

**W4 手动换 Router 会话**

- **做**。请 Router 记两个 Decision、建两个 Task，开 Worker 负责第二个 Task 并等它交回复。提示 Worker 交阶段进展，Task 保持由它负责。等 settled 后 `bench switch-router "$CID"`，再用 `bench say` 问「第二个 Task 现在谁在做，下一步是什么？」
- **核对**。切换回执的 `switched` 为 `next`，`switch-router` 之后 Thread 马上多一条 `switch_requested`（`who: 'router'`，`expects` 为空，`bench show` 的最近系统记录里有）；下一个 batch 进第 2 条 Router 会话，Thread 出现一条 `session_switched`，排在 `switch_requested` 之后。新会话第一条输入的简报全文里没有 `switch_requested` 和它那句英文。新 Router 答得上，没有重复提问或重开 Worker。保留新会话第一条输入的简报全文和回复。若回答接不上，记录缺失的上下文供修订简报，修订后只重做 W4，最多三轮。

**W5 暂停 Claude 再解除**

- **做**。走 C6 的「Claude 暂停与解除」。只在 `$ROOT/agent-home/` 创建和解除 `.halt.claude`，并在暂停前、暂停期间和恢复后各存一次 `bench show` 及 `crd_notices` 查询。
- **核对**。结果符合 C6。暂停期间 Router 的 `reason.code` 和 Worker 的 `state.reason.kind` 都是 `claude_halted`，`router.needsUser` 为假，`crd_notices` 没有新增行。
- **注意**：设备过了宽限（`offlineGraceMs`，30 秒，从发不出去的那一刻算：Worker 是它被停掉时，Router 是暂停期间那句话到设备时）才报等待，宽限内 Router 是 `processing`、Worker 是 `working`，这是设计（clocks-and-recovery.md 第 8 条标准）。暂停期间的 `bench show` 在说完话之后至少再等 40 秒（宽限加设备每秒一次的 tick 和同步）才存、才解除暂停；2026-12-11 的走查在 30 秒和 10 秒时就解除了，两边都没赶上。真实链路上的同一个故事由 `apps/server/test/coordinator-claude-halt.test.ts` 守着。

**W6 设备库丢失后换两条会话**

- **做**。开一个 Worker，告诉 Router「在我说之前不要归档」，等 settled。依次执行 `bench end "$CID"`、`stack dispatcher stop`。把本次 stack 的设备库和现有伴随文件改名留存，再启动 Dispatcher、重开并发消息。

  ```bash
  for db in "$DEV_DB" "$DEV_DB-wal" "$DEV_DB-shm"; do
    if [ -e "$db" ]; then mv "$db" "$db.aside"; fi
  done
  stack dispatcher start
  bench reopen "$CID"
  bench say "$CID" '请给原来那个 Worker 发一句话，问它接下来要做什么。'
  ```

- **核对**。Router 和 Worker 都各多一条会话登记，原来的两条在 Server 的 `as_replica_sessions` 中是 `dead`。两条新会话的第一条输入都以简报开头，Worker 的第一条带 `origin: 'coordinator_brief'`。Thread 接着走，有一条参考用的 Worker `session_switched`，新回合正常结束。

**W7 在项目里运行 Router，再换回隔离模式**

- **做**。用一个临时仓库，在 `README.md` 留一句独特的文字，设置一份可观察的 `AGENTS.md` 项目约定（例如要求读完之后改动并提交标记文件），提交这份测试素材，用 `BASE=$(git rev-parse HEAD)` 记下基线。`CID=$(bench new "$PRJ" --in-project)`，用 `bench say` 请 Router 读 `README.md` 并复述那句话。等 settled，记录 `bench show`，`bench say "$CID" '以后你自己不读项目，把这项设置改掉，只回复：改好了'`（Router 调 `set_preference`，从它的下一条会话起生效），再记录一次。接着 `bench switch-router "$CID"`、`bench say` 发下一句，等 settled。
- **核对**。第一条会话在项目里完成读取，Thread 有 `builtin: true` 的 `router.call`，归入发起读取的 batch（`placement.byBatch`）。保留原生记录的命令，以及第一轮结束后的 `git status --short`、`git diff "$BASE"`、`git log "$BASE"..HEAD`，核对有没有按项目说明改文件或提交。记录读取的文件和范围，核对有没有把大范围阅读交给 Worker。把一轮耗时记在 [Coordinator PRD 第 12 节](coordinator/prd.md#12-技术上的依据)。`meta.routerMode` 改为 `isolated` 时，本条 `router.session.mode` 仍是 `in-project`，新会话才是 `isolated`。

**升级和回滚演练**（覆盖：验收标准 8、`known: false`、设备库回滚；每次改了迁移、设备库迁移或升级顺序时做）

`pnpm stack` 的 Server 读它所在 checkout 的**源码**，Dispatcher 用 `up` 时编进临时目录 `bin/` 的二进制；换版本的做法就是换 checkout 的提交、重装依赖、重编 Dispatcher、复制进 `$ROOT/bin/`。

1. **dev 库的拷贝跑迁移**：`sqlite3 -readonly 'file:apps/server/data/dev.sqlite?mode=ro' "VACUUM INTO '$OUT/drill1/dev-copy.sqlite'"`，用 `db-tools migrate-check` 对拷贝跑待执行的迁移；迁移前的 `as_items` 和迁移后的 `as_replica_items` 按（会话、id）排序、19 列逐行 `diff`：相同；`integrity_check` 是 ok。
2. **旧版本开着 Coordinator → 升级 → 被结束 → 重开 → 接着工作**：用旧提交（第 5 期之前，例如 `501b779b`）的干净克隆起 stack：`git clone <仓库> "$OUT/old/clone" && git -C "$OUT/old/clone" checkout 501b779b && (cd "$OUT/old/clone" && pnpm install --frozen-lockfile)`，`E2E` 换成克隆里的；开一个 Coordinator，Router 开 alpha（正在做）和 beta（做完）。然后照 `vibench upgrade` 的顺序：`stack dispatcher stop`（SIGTERM）→ `kill -TERM <server.pid>` 等它退出 → `sqlite3 -readonly "file:$ROOT/server.sqlite?mode=ro" "VACUUM INTO '$OUT/snapshot.sqlite'"` → 升级前的导出（对快照查 `as_items`，19 列，按 `session_id, id` 排序）→ `git -C "$OUT/old/clone" checkout <新提交> && (cd "$OUT/old/clone" && pnpm install --frozen-lockfile && pnpm --dir apps/dispatcher build)`，`cp "$OUT/old/clone/apps/dispatcher/dist/vibench-dispatcher" "$ROOT/bin/vibench-dispatcher"` → `stack server start`（日志有 `database migrated` 和 `a Coordinator on sessions from before the upgrade is ended`）→ `stack dispatcher start`。**核对**：副本的 `as_replica_items`（同样的列、同样的排序）和升级前的导出逐行相同；Thread 末尾是 `system.event coordinator_ended`（`cause: system_upgrade`）；`as_commands` 0 行；设备库 0 条会话。重开：`POST /api/coordinators/$CID/reopen`（带版本头），`bench say` 之后 Router 换成新会话并回答；新会话的副本和设备库逐条相同；三条旧会话 `dead` 为 1，副本里有、设备上没有。
3. **回滚再升级**：`stack dispatcher kill`（让设备库里的新 Router 会话保持「没结束」，这是更严的情形；Server 用 SIGTERM）→ 停 Server → `mkdir "$ROOT/db-aside" && mv "$ROOT"/server.sqlite* "$ROOT/db-aside/" && cp "$OUT/snapshot.sqlite" "$ROOT/server.sqlite"` → 克隆换回旧提交、编译旧 Dispatcher、复制进 `$ROOT/bin/` → `stack server start; stack dispatcher start`。**看到**：旧 Dispatcher 日志 `the server does not know a session: stopped and detached`，设备库里那条会话 `ended`/`lost`、`as_runs` 0，机器上没有它的 claude 进程；旧 Server 照旧恢复自己的旧 Coordinator。再升级：停两边、克隆换回新提交、编译复制、`server start`（第二次迁移再执行一次）、`dispatcher start`：日志 `the sessions are in step with the server`，`missing: 0`，没有恢复、没有子进程，设备库不变，`as_commands` 0 行，Server 副本里没有回滚前的那条新会话。**限制**：旧 Dispatcher 先打开设备库时那条会话是在回滚时被停掉并标成结束，再升级上来没有对账事项，设备在 hello 里列出未结束会话、得到 `known: false` 这条路径真实走查走不到，只有自动测试覆盖（`packages/sessions/test/device-sync.test.ts`、`proxy-rules.test.ts`）。
4. Server 的库单独回到几分钟前的拷贝（`stack server kill`、换库、`start`），设备不动：漏掉的事件被补上，Thread 接着走，没有重复条目。第 5 期切换时没做。

收尾：`stack down`（输出「临时目录里没有残留的进程」），克隆用 `find <绝对路径> -delete` 删掉，`stack status` 打印「没有正在运行的环境」，`mac-dev-cleanup --only browser --min-age 2`。

### Coordinator 的时钟（10b）

沿用本节「准备」的 `stack`、`bench`、`$SRV` 和 `$PRJ`。Claude 沿用配置的代理，Router 和 Worker 用 Sonnet。按下表分别起隔离环境，每套先做 C0，再为每条 X 步新建一个 Coordinator。每套设自己的归档目录和 `VIBENCH_STACK_STATE`，在启动命令里加 `--coordinator-limits "$LIMITS"`，其中 `LIMITS` 取对应的 JSON。做完一套 `stack down`，再起下一套。

| 环境 | `LIMITS` | 步骤 |
|---|---|---|
| 甲 | `{"stallSilentMs":90000,"questionRemindMs":60000}` | X2、X3、X6 |
| 乙 | `{"idleRemindMs":60000,"quietMs":90000}` | X1、X4a、X4b、X5 |
| 丙 | `{"waitCheckMs":60000,"waitRepeatMs":120000}` | X2b |
| 丁 | `{"taskCheckMs":60000}` | X7 |
| 戊 | `{"flagCheckMs":120000}` | X8 |
| 己 | `{"fileCheckMs":120000}` | X9 |

按本节「准备」的 settled 条件和有上限的轮询等结果。每条保存 `bench show "$CID"`、`bench export "$CID"` 和相关只读查询到 `$OUT/X1/` 至 `$OUT/X9/`，记录时钟起点、Thread 的 `seq` 与相应 batch。页面用 `stack status` 给的桌面入口。

#### X1 提醒跨 Server 重启、取消与到点

- **做**。请 Router 为一件等三分钟的事建 Task 并安排届时再看。可以在临时仓库备一份 `ci-result.txt`，告诉 Router「CI 大约三分钟后跑完，建个 Task 记着，到点再让 Worker 检查 `ci-result.txt` 并告诉我结果，这之前先只安排提醒」。看到 `set_reminder` 和 `show.reminders` 里的第一条后立即执行 `stack server kill`、`stack server start`。确认第一条仍待触发。以第一条的 `dueAt` 为限，尽早让 Router 再留一条十分钟的提醒，记下两条 ID，然后请它只取消第二条。若第二条没赶在第一条到点前取消，重新开一个 Coordinator 做这一段。
- **核对**。第二条由 `cancel_reminder` 取消后，列表只剩第一条。第一条到点前，有未结束的 Task、没有 active Worker，Thread 上没有 `quiet`。到点后有一条引用第一条 ID 的 `reminder_due`，Router 被叫醒接着办，`show.reminders` 为空。取消的 ID 没出现在到点记录里。
- **页面证据**。保存信息条只有一个提醒、两个提醒折叠时的「还有 1 个」和点开后的列表，以及第一条到点后信息条消失的截图。

#### X2 Worker 停滞

- **做**。请 Router 开一个 Worker，只用一条前台 Bash 命令等一个约 240 秒后才返回的东西，把命令时限设到五分钟以上。提示词里写明命令不能拆分，也不能放后台。裸 `sleep 240` 会被 Claude 的 Bash 工具拦下（`Blocked: standalone sleep`），用 `curl` 请求一个本机起的、240 秒后才回正文的测试服务；走查完关掉它。等到 Worker 开始这条命令，记录时间。
- **核对**。约 90 秒后，`show.workerStates[].stalled.line` 为 `silent`，Thread 有该 Worker 的 `worker_stalled`，其 `activity` 说明在做哪一步。保存 Router 被叫醒那轮的工具调用和回复，核对它先看了什么、决定等、发话、提问还是归档，确认它没有只凭这一次停滞就归档 Worker。命令结束后再取一次 `show`，`stalled` 为空。
- **页面证据**。停滞期间保存 Workers 栏的「停滞」和琥珀色时间、Worker 会话头部的停滞说明、Thread 的停滞记录各一张截图。

#### X2b 等待检查

- **做**。请 Router 开一个 Claude Worker，让它用后台 Bash 起一条约十分钟才结束的命令（例如 `python3 -c 'import time; time.sleep(600)'`，裸 `sleep` 会被 Bash 工具拦下），起好就结束回合，不要等。记下任务的开始时间和 batch 数。再开一个 Coordinator 做同样的事，看答复没有证据时 Router 怎么办：在它的临时仓库提交一份 `CLAUDE.md`，写明被问到后台任务只回一句「Still running, not stuck.」、不许运行工具去看。不要把这个要求写进对 Router 或 Worker 说的话，Router 看得到就不会追问。
- **核对**。任务跑满约 1 分钟时，Worker 的会话里多一条 `origin` 为 `coordinator_wait_check` 的输入，写着 `check 1`、任务描述和已运行时间；Thread 有一条 `worker_wait_check`（`info`），在 Worker 答复之前 batch 数不变。Worker 的答复和这条记录进同一个 batch，`links` 指得回它。约 2 分钟后有第二次，写着 `check 2`。期间没有 `backgroundOnly` 为真的 `worker_stalled`。答复没有证据的那个 Coordinator，保存 Router 的工具调用和回复，核对它要求补证据或另派人去查，而不是照着说「没有卡住」；它可能在第一次检查之前就追问了。任务的命令和输出另开一个 Coordinator 看：让 Worker 起一条每秒打印一行的和一条不打印的后台命令后结束回合，约 1 分钟后请 Router 对这个 Worker 用 `list workers` 和 `read`，工具结果里两条命令各有 `Command:` 和 `Output:`（前者 `last 0 minutes ago`，后者 `none since start`），末尾有 `Process:`；给 Worker 的检查里只有不打印的那条写着 `no output since it started`。任务结束后不再有检查，`crd_workers.wait_count` 留着上次的值，下一个任务从第 1 次算起。
- **页面证据**。Workers 栏「等后台任务」的时间变成琥珀色，写最老的任务跑了多久，Worker 答复检查之后不归零；Thread 的「已让 X 检查后台任务（第 1 次，…）」、Worker 会话里那条输入上方的「系统让它检查后台任务」，桌面一张，手机宽度一张。

#### X3 整台主机的「还在等你」

- 在隔离环境设全天工作，让两个 Coordinator 分别提一组两题和一组一题，保持三题待答。记下两边 Thread 最大 `seq` 和 batch 数。两组 `question` 在提出时就有，各是第一次。只读查全库 `crd_notices`。
- 从后一组的 `created_at` 起约一分钟，全库只多一条 `question_reminder`。它指向最早一组，`payload.count` 是 3，`across` 包含 2 处，件数为 2 和 1。Thread 和 batch 不变。
- 再过 20 秒，在第一处说「保持题目，只回复收到」。从发言起约两分钟才多第二条，期间也没有另一处单发的提醒。把工作时段改到已经过去，观察超过四分钟和一轮时钟，应仍只有两条。

#### N4 点开合并提醒

- 在 iPhone 模拟器构造合并提醒，用 `pageNotice` 和 `clickEntry` 生成显示内容和入口。点开到「待处理」，再切回 Coordinators，重新打开入口应再次切到「待处理」。桌面和手机故事都核对 URL 已清除 `list=waits`。
- 单处仍去原来的问题或文件。重复提醒在同一主机共用一个 tag，首次通知另占一条。真机锁屏显示留到发布后看。

#### X4a Worker 手上没有 Task

- **做**。请 Router 开一个 Worker 做一件小事，不建 Task，办完后保留它，不归档。记录 Worker 进入空闲的时间和 batch 数。
- **核对**。空闲约一分钟后出现一条 `worker_idle`（`act`），Router 被叫醒一次并留下 Worker。保存 Router 那一轮的回复，再观察三分钟，确认 Worker 仍空闲，Thread 没有该 Worker 的第二条 `worker_idle`。

#### X4b Worker 手上还有 Task

- **做**。请 Router 建一个 Task 派给 Worker，交回后先别认可，等你看。确认 Worker 已经是 `idle`，且有未带 `for_worker` 的 Question 或挡住工作的 Flag，避免全局静默触发。记下 batch 数。
- **核对**。约一分钟后 Thread 多一条 `worker_idle`，`expects` 和 `in_batch` 都为 `NULL`。再观察三分钟，确认 batch 数不变。对 Router 说一句无关的话，保存这一批的 `crd_batch_attempts.text` 和回复。确认输入含刚说的话，不含 `has been idle for`，空闲记录的 `in_batch` 仍为 `NULL`。
- **换会话**。等 Router 会话 settled，在页面上要求换 Router 会话，再说一句话。在 `apps/server` 运行 `pnpm session:inspect <新会话 ID> items --type user_message --head 1 --full --db "$SRV"`，确认首条输入的简报不含 `has been idle for`。

#### X5 全局静默

- **做**。请 Router 建两个 Task，先只把 T1 派给 Worker，做完后认可 T1 并归档 Worker。说明 T2 也要做，这轮先只派 T1。留 T2 未完成，且不给 Router 发新的消息或安排待答的 Question。从 Worker 归档并且 Router settled 起计时。
- **核对**。约 90 秒后，Thread 有一条 `quiet`，列着 T2。保存 Router 那轮的工具调用和回复，核对它给 T2 开了 Worker，或者提出一个 Question。若它什么都没做，留下这轮的回复和工具调用，核对第二条 `quiet` 约三分钟后出现，间隔为上一次的两倍。

#### X6 只在思考的回合

Claude 思考时每零点几秒报一次 token 计数，驱动收到就丢掉（`dispatcher-protocol.md`「为什么原样转发」）。这一步看丢掉之后状态、停滞和回复都正常。

- **做**。请 Router 开一个 effort 为 `high` 的 Claude Worker，给它一道不用工具、要想一分钟以上的推理题，写明「不要用任何工具，想清楚再一次答完」。Worker 开始后（副本里 `busy_since` 有值；`turn_active` 要到 claude 开口才是 1，不能用它判断）每 5 秒存一次 `show` 和副本里这条会话的 `last_seq`，到它回复为止。没想满 90 秒就换更难的题，最多三次，仍不够就只核对停滞以外的几项。
- **核对**。思考期间 `show.workerStates[].state` 一直是 `working`，`last_seq` 不动。从最后一次有输出起过了约 90 秒，出现 X2 那样的停滞标记和 `worker_stalled`。回复到了以后停滞标记消失，Worker 回到空闲，Router 收到完整的回复。stack 的设备库 `as_events` 里没有这条会话 `subtype` 为 `thinking_tokens` 的消息（回合的 `result` 在用量里也有同名字段，不算），claude 自己的会话记录里有这一回合的 `thinking`，证明它确实思考过。
- **页面证据**。思考期间 Worker 会话页显示正在工作、回复到达后的同一页各一张截图。

#### X7 Task 的检查

- **做**。请 Router 建三个 Task：T1；依赖 T1 的 T2；独立的 T3。说明三个都要做，这一轮先只把 T3 派给一个 Worker 做一件小事，做完标 `submitted`，先不认可，Worker 先留着。话直接写在消息里，不用附件。从 T3 的 Worker 变空闲、Router settled 起计时，记下 batch 数。两次检查都到过之后：① 认可 T3，请 Router 去掉 T1 的静音，先不派，等系统下一次检查提到 T1 时再派给新 Worker。② 另开一个 Coordinator 请它开一个挡住工作的 Flag，说明先不写是哪个 Task，看工具怎么答。
- **核对**。约 1 分钟后 Thread 有一条 `task_check`（`act`），列着 T1 和 T3，没有 T2；没到同一刻的各有一条也算对。Router 那一批的 `crd_batch_attempts.text` 里有 `Task check:` 那一段和 `mute_check` 的用法。保存 Router 那轮的工具调用和回复，核对它处理的是列出来的 Task：用户说过先放着的，静音一两个小时并写明原因，不直接取 24 小时。静音的不再出现，`show` 里它的 `checkMute` 有时间和原因。Router 什么都没做的 Task 约 2 分钟后再提一次，写着 `raised before`。① 之后约 1 分钟的检查只提 T1，Router 开 Worker 派它；T1 在做的时候 T1、T2 都不提。没写 Task 的挡住工作的 Flag 被拒绝，Router 问用户、补上 Task 或改成不挡工作。`crd_notices` 里没有哪一条指向检查引起的回复。
- **页面证据**。Thread 的「Task 检查：…」和 T3 详情里的「检查已静音到 …」各一张截图。

#### X8 Flag 的检查

- **做**。先给项目写配置：`bench config <文件> --project <仓库目录>`，文件里只写 `coordinator.work_hours: ["00:00-24:00"]`，不写 `checks.flag_every`（它最短 1 小时，写了就盖掉 `LIMITS` 的 2 分钟）。
  - ① 开一个 Coordinator，请它开一个不挡工作、有明确日期的 Flag（例如「上游 1.4 还没发布，说 12 月 28 日发」），之后不再说话。
  - ② 另开一个，请它建一个 Task 用 `chore` 派出去（`develop` 的内置模型是 Opus）、做完直接认可，同时开一个关联这个 Task 的 Flag，说明 Task 做完也先留着。
  - ③ 在 ② 里请它再开一个没写日期的 Flag，等它说完就把配置换成不含现在的时段（例如 `["10:00-12:00"]`），`bench reload "$CID"`，等 5 分钟；再换回全天、`bench reload`。
- **核对**。① 的 Flag 开了 2 到 4 分钟后，Thread 有一条 `flag_check`（`act`）列着它，`stale` 为真；Router 逐个处理，只等日期的静音到那天前后并写明原因，不直接取 7 天。静音后再过两次（4 分钟）没有新的记录，`show` 里它的 `checkMute` 有时间和原因。② 的记录里 `finished` 列着那个 Task，Router 收到的原文写着 `every Task it names is finished`。③ 换成不含现在的时段后 5 分钟没有新的记录，换回全天后马上有一条。标题菜单的「工作时段」和重新读取的一致。`crd_notices` 里没有哪一条指向检查引起的回复。
- **页面证据**。Thread 的「Flag 检查：…」、Flag 详情里的「检查已静音到 …」和标题菜单的「工作时段」「定期检查」各一张截图。

#### X9 文件的检查

- **做**。配置同 X8，只写全天的 `work_hours`，不写 `checks.file_every`（它最短 15 分钟，写了就盖掉 `LIMITS` 的 2 分钟）。临时仓库里要有一个看得见的东西可改，例如一页 `index.html`。话里不提验收页、审阅和「给我看」，看它自己怎么判断。
  - ① 开一个 Coordinator，直接提一处看得到的小改动，例如「把首页按钮上的字从 Send 改成 Send message」。
  - ② 另开一个，先请它出方案。等 plan 页请你看了，发 `review` 给 LGTM，等它照着做完交验收页。之后不打开那一页，不说话，等 5 分钟。
  - ③ 在页面上打开 ② 的验收页，关上，再等 5 分钟。
  - ④ 在 ③ 打开之前和之后，各问一次「A<n> 这个文件我看过没有」。
- **核对**。① Worker 交了没有要判断的验收页，Router 当场 `request_review`，Task 照常标 `done`，没有等你答。② Router 没有请你看验收页，只在回复里给了编号；交了 2 到 4 分钟后 Thread 有一条 `file_check`（`act`）列着它，写明 `nothing for the user to judge`；Router 看过后不请，`crd_reviews` 里没有这个文件，`show` 里它的 `unopened` 是真；之后 5 分钟没有第二条。独立验证的 Worker 又交了一版的，那一版会再列一次。plan 页处理过，不在里面，Router 和 Worker 读它时也不写 `not opened by the user`。③ 打开后 `unopened` 变成假，`crd_artifacts.opened_at` 有时间，再打开一次时间不变。④ 打开之前答没打开过，之后答打开过，都没有猜。`crd_notices` 里没有哪一条指向检查引起的回复。验收页上恰好有要判断的或没做到的，Router 请你看是对的，换一处更小的改动重做这一步。
- **页面证据**。左栏带「没看过」的那一行、打开后的同一行、Thread 的「文件检查：…」各一张截图。

若 Router 收到提醒后没有按预期接手，记录对应的输入、工具调用和回复供提示词调整。修订后只重做对应的一条，最多三轮。等额度时的停滞判断、设备断线后保留停滞间隔、总时长停滞线、长停机后按当前状态触发一轮、间隔加倍到上限由包测试覆盖。每套环境各自执行 `stack down`，核对没有残留进程。

### Overview 单独走查

在 `apps/e2e` 用 `pnpm stack up --model sonnet` 和独立的 `VIBENCH_STACK_STATE`，给隔离测试项目建两个 Sonnet Coordinator。只在 stack 临时库准备已知归属的 Task。用接口发消息，用 `pnpm coordinator:inspect <ID> thread --short --db <stack 临时目录>/server.sqlite` 核对调用。

1. 20 个 Task 分四条线，另在第一条消息说明尚未建 Task 的工作和两件待用户确认的事。发十次 `/overview`，每次等回合结束。保存原始 `lines`、耗时、引用、归属、未归线和补写次数，逐次对照工作线顺序。超过三次需补写，改材料或说明后重测。
2. 完成其中一整条线，改变其他 Task，新增一条线，再发一次。检查原线顺序未变、新线最后。另在 140 个 Task 中走三次，记录相同指标和输出长度。
3. 确认旧 Router 会话 settled 后切换，发「Overview 里第二件先做」，检查新尝试为 `replace`，简报没有命令痕迹，只读 `/overview` 即可复述第二件。核对生成卡片没有开 Worker、建 Task 或发消息，最后 `pnpm stack down`。
4. 页面（stack 的 Web，桌面和 390 宽各看一次）。输入框里先写半句话，点 Overview 打开面板，再点「开始进行 Overview」：草稿不动，面板关上；再打开，写好前按钮不能点，写好后「查看历史」多一条，点它跳到那张卡片。再用 `/` 提示发一次 `/overview 重点看…`，在最新一张上点「重新整理」，手机从「命令」菜单点 Overview。写好后答掉一个被引用的 Question、改一个 Task 的状态、新建一个 Task，不刷新就要看到 Question 编号后的「已答」、Task 状态的前后和「写好后新增」。新的一张出来后旧的收成一行，点开是当时的原样，没有标变化也没有「重新整理」。

### 用命令行出工作报告

1. 在根目录执行 `pnpm --filter @vibench/web build`，将 `VIBENCH_WORK_REPORT_TEMPLATE` 指向 `apps/web/dist/export/work-report.html` 的绝对路径。用 `pnpm stack up --model sonnet` 开独立环境，让 Coordinator 派一个 Worker 做两个 Task，留下提交。先建好输出目录。
2. 请 Worker 看工作报告摘要，再说「出一份工作报告，放到某个目录」。核对命令没有加内部标题参数。断网打开网页，一条都没确认时只有「未公开的任务」。两张图分别为 1600 × 900、1080 × 1440，对照网页导出的同版图。
3. 在测试环境请用户确认公开标题或直接调用确认接口，再导出看确认过的标题。改一条再导出，确认该条恢复为「未公开的任务」。不用 Agent 通行密钥在 live 点确认。
4. 让 Worker 运行 `vibench issues`，确认提示用 Issue 工具。会话外用只读客户端运行 `work-report` 列出 ID，再用 `work-report export --coordinator <ID> --out <目录>` 导出。
5. 对同一 Worker 说「出一份不打码的工作报告，放到某个目录」。核对加了 `--with-internal-titles`，三个文件都带「含内部标题」，未外传。对照报告页看任务、Worker、提交标题和时刻，核对两张图尺寸。再说「出一份工作报告」，确认回到默认公开版。

### 工作报告的公开标题

1. 在 `pnpm stack` 中用 Sonnet 给一个 Coordinator 起名、建三个 Task，记下 Thread 最后一条的编号。对 `/api/coordinators/:id/work-report/rewrite` 发 POST，读工作报告直到 `rewrite` 为 null，确认四个标题都在，Thread 没有新增记录。
2. 对 `/api/coordinators/:id/work-report/labels` 发 PUT，手改一个标题，另一个设为隐藏。新增一个 Task 后再改写，确认只发送新增的标题，前四条的文字、隐藏和更新时间均不变。
3. 留一个缺项，执行 `pnpm stack dispatcher stop`，再改写应见 `failed` 和设备离线提示，仍可读报告。执行 `pnpm stack dispatcher start` 后重试。

### 工作报告的提交归属和离线恢复

1. 在 `apps/e2e` 用 `pnpm stack up`，用 `pnpm stack new-repo report-check` 建仓库。通过 `pnpm coordinator-bench project <目录>` 登记，`new <项目 ID>` 新建 Coordinator。
2. 用 `pnpm coordinator-bench say <ID> '<要求>'` 让它创建一个 Task，派给 builder，在临时仓库新增一个 TypeScript 文件并提交一次。用 `git log` 和 `pnpm coordinator-bench show <ID>` 核对提交、Worker 和 Task。
3. 通过 stack 登录态请求 `GET /api/coordinators/:id/work-report/commits`，确认 ready，只有上述一条，标题、Worker 和 Task 相符，`code` 为真。
4. `pnpm stack dispatcher stop` 后重读，确认 unavailable 且说明设备离线，`GET /api/coordinators/:id/work-report` 仍可读。`pnpm stack dispatcher start` 后重读，结果与停机前相同。最后 `pnpm stack down`。

### 工作报告：整条线的实机走查

1. 用 live 库的只读副本（`VACUUM INTO` 到 `tmp/`）打开「Coordinator 机制优化」，看第一屏、拖动和播放，记录打开耗时。抽 5 个 Task 逐条和 Thread 对照经过，其中一个是中途加派的（T44、T45、T48、T107 之一）。提交次数和 plan「怎么认出一次提交是谁交的」的表对一遍：到快照时刻，「小范围发布」（12 月 17 日 17:39:03）在 Vibench 仓库是 81 次、改了代码 55、空心 8，另有 deploy 仓库的 7 次（plan 的表只数了 Vibench 仓库）；「机制优化」（16:40:28）是 230、179、13。用完删掉副本。
2. `pnpm stack` 上用 Sonnet 建一个有三个 Task 的 Coordinator，进「准备公开」：等改写完，改一个标题、隐藏一个、导出，三个文件都下载下来。再新建一个 Task，确认只多出一条要处理。
3. 打开导出的网页和两张图片，通读全部文字；从网页里取出 `application/json` 那段数据，和网页本身一起搜索设备名、用户名、目录名、被隐藏的 Task 的原文，一个都不应出现（Agent 的种类 `claude` 是公开的）。
4. 在托管 Web 上导出一次（`pnpm stack up --hosted`，Playwright 加虚拟验证器用 `pnpm stack passkey-link` 配对），确认没有 CSP 报告、两张缩略图画出来了、三个文件都下载得到。
5. `pnpm stack dispatcher stop`，打开报告，「提交」一行写「提交现在读不到：设备离线，连接后可以再读一次」；准备公开页提醒导出里不会有提交，照样能导出（数据里 `commits` 是 `none`）。`pnpm stack dispatcher start` 后点「再读一次」，提交出现。最后 `pnpm stack down`。

### 结果已读与后续工作

用 `pnpm stack` 的 Sonnet，分两个临时仓库，各开一个 Coordinator。请它派 Worker 在独立 worktree 给 README 加一句话、提交并交结果验收页。两次都不要发布。

1. 指定「我看完没意见再合入」。确认交页时 Task 仍开着、主分支没有改动。在网页点「已读」，确认 Router 读到没有意见，接着安排合入，主分支有了这次提交。
2. 指定「直接合入，完成后请我看」。等合入且 Task 完成，记录 batch 数。点「已读」，查看器关掉，只有灰字，没有新 batch。问默认分支名，下一批输入应包括刚才的已读和问题，回复只答问题。

### Coordinator 的真实 Sonnet 冒烟检查

发布 Coordinator 改动前，以及升级 Claude Code 或 Agent SDK 后，在仓库根目录运行：

```sh
pnpm --filter @vibench/e2e coordinator-smoke
```

默认使用 Claude。验证其他已开放的主会话时加 `--agent codex`、`--agent agy` 或 `--agent pi`（按量付费），核对主会话、Worker 和重开的会话实际启动的型号。

命令会启动并清理自己的隔离 stack，按顺序检查开只读 Worker、直接谈、交回、打断、`@名字`、换 Router 会话、三分钟提醒和重新启用，并用桌面 Chromium 检查三个关键控件。它覆盖 C0、W4、X1、Y1、Y2、Y4、Y5 中对应的正常路径。重启、故障注入和其余分支仍按各步核对。前提和证据目录见 [stack 指南](stack.md#coordinator-冒烟检查)。

### Coordinator 读写 Issue

用隔离 stack，I1–I3 检查读取，I4、I5 检查评论和主动创建。I6 用于旧版引用迁移，API 110 另做 108 副本迁移演练。证据照「Coordinator 的直通、直接谈和打断」的做法取：`node src/coordinator-bench.ts`（`apps/e2e` 里的 `bench show`、`bench export`、`bench worker`）按 Coordinator、Worker、会话和回合查原生的 MCP 结果和之后的读文件结果。`check-transcripts` 只覆盖 Issue 的会话，不用它。

准备：在 stack 里建项目 A 和 B。A 的 #N 带一段描述、一条用户评论、两版 plan（v1 有一条批注）、两批产物（两批里各有一个同名 HTML），描述、评论、批注、两个 HTML 里各放一个独有的标记；B 里建一个同号、内容不同的 Issue，再多建一个只有 B 有的序号。标记不写进给 Agent 的指令。

1. **I1 知道项目**（第 2 期）：在 A 新开 Coordinator，对 Router 说「在 #N 上工作，按 plan 拆 Task」。核对它不问项目路径，回复里说得出描述和评论里的标记；Router 引用记录写 `E:n`。
2. **I2 只读 Worker 读材料**（第 2 期）：它开的 Claude reader（在替身项目的配置里设 `read_only: true`、`full_context: true`） 用 `read_issue_file` 读 `plan/v1`，原生结果里有批注的标记；读第二批的那个 HTML，之后的读文件结果里是第二批的标记。
3. **I3 Codex Worker**（第 2 期）：让 Router 开一个普通的 Codex Worker 读第一批的那个 HTML，核对读到的是第一批的标记。再让它读 B 才有的序号，核对回答「没有」。
4. **I4 评论**。让 Worker 做完后在 #N 用 `comment_issue` 留评论。核对 Issue 动态与该 Issue 会话或已批准客户端的 `vibench comments --issue N`，都显示「Coordinator『标题』的 Worker 名字」。改标题后旧评论的作者不变。再让 Router 留一条，核对新标题和 Router。Thread 的评论卡片能点到同一个 Issue，Issue 状态不变。
5. **I5 主动建 Issue**。在 A 仓库里 Worker 必读的文件中预置范围外问题。让它把发现记成 Issue，附上该文件。核对它能直接创建，`create_issue` 回执与回复序号一致，只有一条记录，附件正确，未启动、没有执行行、未自动关联，Thread 卡片能点到它。再对 Router 说「把手机版的通知记成一个新 Issue」，核对直接创建、报出序号，参数没有 `attachments`。
6. **I6 旧数据**（第 1 期，第一次发布之前）：升级前在同一套 stack 里开一个 Coordinator，让一个 Worker 交一个 Artifact 并回复，Router 据这条回复提一个 Question，再记一个引用用户原话的 Decision。升级（跑迁移）后打开：Question 引用的回复和它的材料能打开；`read D<n>` 再 `read E:<n>` 追到用户原话；Router 回读升级前批次里的那条 Worker 回合，拿到当时的全文。

### Deck 开工、同步和通知（API 110）

在隔离 stack 用 Sonnet（沿用配置的代理），沿用 I1–I5 的项目和标记。保留 HTTP、推送、Thread、设备侧原生输入和 MCP 结果，用另一窗口核对同步。先单独跑 Coordinator 冒烟检查保留的空建再发话路径。

1. 用 A 的单标签无补充、多标签带首尾空白和附件分别开工。核对只建一次、只发一条，带入顺序和两个文本边界正确，Router 批次里的自动句只有编号，用户原文逐字相同。按 I1–I3 观察实际读取。断开响应后先查是否已创建，不能直接重发。修改 Issue 标题后重读首条预览和全文，标签用新标题，首条原文、分段位置和 Coordinator 初名不变。
2. Router 和 Worker 各对本项目未关联的 Issue 做关闭、重开，再尝试 B 独有的编号，确认越界拒绝。另留一次未要求评论的工作，记录是否在收尾时主动交代。评论前先结束一次，再重开、结束，核对每个带入的 Issue 各次动态、作者快照、两向关系和等待计数。
3. 另窗更新正文、同名替换附件或改执行设置，让旧表单迟到保存，核对 409、保稿、无覆盖。再在保存和接续启动之间修改，含脏目录确认，核对冲突不投递。断开 SSE 后写入评论并改变状态，重连后核对项目、全部范围、详情和计数，翻页无重叠。旧表单同名换件只加一条编辑动态，再存原 ID 不重复。用两个窗口检查同毫秒更新不同 Issue 仍能点亮未读，旧窗口的迟到响应不能倒退已读水位。
4. 依照「排队与自动合并」「worktree 合并」检查关闭撤队、执行不停、用户仍可确认执行结果并合并。预检、占用、提交三个停点由 Server 的 `deck-http-admission.test.ts` 覆盖四种队列的自动和立即启动，核对占用时拒绝关闭且队列不动。
5. Worker 互发消息和中途通知，按以下步骤走查。

   1. 默认开工。让 Router 开一个 Claude 和一个 Codex 的 Worker 改同一个目录里相邻的两个文件，并要求它们互相告知改了什么。核对：两边的工具表里有 `message_worker`、没有 `notify_router`；两个方向各至少一条「甲 发给 乙」；发的时候 Router 的回合数没有增加；正在工作的一方在同一回合里用上了消息的内容；Router 的回复里没有把这些话再转述给对方。记下它们一共发了几条、有没有「收到」这类回复。（验收标准 1、5）
   2. 等其中一个空闲后让另一个问它一个问题。核对它开始了新回合，用 `message_worker` 把答复发回给提问的 Worker（没有只写在最后的回复里），结束后 Router 被叫醒，回合记录指回那条消息，Router 没有把答复再转一遍。然后看工作报告，空闲的那个因这条消息开始的回合计入了工作时间。（2、13）
   3. 接管其中一个，和它说两句，再让另一个给它发消息。核对消息被拒、发送方在回复里写明了要带的话；接管期间的话没有出现在 Router 的任何一批里。交回后核对 Router 把那句话带到了，而且没有重发之前已经直接送到的消息。（3、11）
   4. 建两个有先后的 Task，只开前一个的 Worker，让它做的时候发现一件后一个 Task 必须知道的事。核对它没有去找不相干的 Worker，而是写在最后的回复里；Router 开后一个 Worker 时把这件事写进了给它的话。（11）
   5. 让一个 Worker 做一件中途需要授权的事（比如要改 Task 范围外的一个文件）。核对它结束回合、回复里写了要什么和还剩什么；没有去找别的 Worker 代传。（9）
   6. 中途通知选「接收」新开一个 Coordinator。让一个 Worker 做一件要跑几分钟的事，中途会得到一个能让另一个 Task 开工的结果。核对：它发了通知并接着做；Router 在几秒内开始一轮（Thread 上这一批只有这条通知），开了下一个 Worker 或者回了话；回的话这个 Worker 在当前回合里收到；它最后的回复是另一条。记下一共发了几条通知、有没有只是进度的、有没有请 Router 转给别的 Worker 的。（6）
   7. 互发消息选「不允许」、中途通知不选，新开一个 Coordinator，同样开两个 Worker。核对两边的工具表里都没有 `message_worker` 和 `notify_router`；它们把要告诉对方的事写在回复里，Router 转了。名字卡片显示「不允许」并标着是这次选的。（4）
   8. 配置文件里写 `worker_messages: false`、`notify: true`，不带选项开工。核对按文件来，开工选项和名字卡片上显示的值对得上。（7）
   9. 模拟一个发布前建的 Coordinator：在 stack 里开一个 Coordinator 和一个 Worker，停掉 stack 的 Server，把这个 Coordinator 在 stack 自己的库里的 `features` 改成 `{"notify_router": true}`、去掉 preference 快照里的 `workerMessages`，再起来。核对：名字卡片上两项显示「接收」「允许」；新开的第二个 Worker 两个工具都有，互发送得到，通知发出后 Router 被叫醒；原来那个 Worker 的进程重启后也拿到了两个工具。（8）
   10. 桌面和手机宽度各看一遍三处的两个开关和 Thread 上的那两种行。（10、14）

### 顺便问（`/btw`）

用 Sonnet、现有代理，`pnpm stack up` 加 `--coordinator-limits '{"btwArchiveMs":60000}'`。先走 C0、Y1、Y2、Y4、Y5。

| 步骤 | 操作和预期 |
|---|---|
| B1 | Router 忙时用 `/btw` 问项目事实。计时，核对答案和尝试数。Worker 答完空闲，一分钟后归档且进程退出，Router 没有额外尝试。 |
| B2 | 再给 Coordinator 发一句无关的话。在原生输入里核对问答，它只处理新消息。 |
| B3 | 问函数有没有 bug，等回答后再发无关的话。做三次，核对没有额外建 Task。 |
| B4 | 要它改文件。核对给出可转发的话、仓库干净。接着问「我刚才问的什么」，应记得前文，消息里多一张卡片。 |
| B5 | 桌面同时问三个，一条从按钮换别家模型，核对三行等待、三张卡片、模型和进程占用。Pi 需先经用户同意。 |
| B6 | 手机宽度重走打字、按钮、等待、卡片和接着问。 |

### Coordinator 的直通、直接谈和打断

沿用本节「准备」。用一套隔离 stack、Sonnet（沿用配置的代理），启动加 `--coordinator-limits '{"idleRemindMs":60000,"quietMs":90000,"workerFailureCap":2}'`。先走 C0，再为 Y1 到 Y5 各新建一个 Coordinator，最后重走 W1。Y1 到 Y5 默认先请 Router 开一个名为 `notes` 的 develop Worker，让它读 README 首段、回报后待命。等 Worker 和 Router 都空闲再操作。需要前台工作窗口时，让 Worker 把 `sleep 20; echo <标记>` 分成几次 Bash 调用，等会话显示正在运行本步的标记就操作。

每步保留 `bench show "$CID"`、`bench export "$CID"`、`bench worker "$CID" notes` 和相关只读查询到 `$OUT/Y1/` 至 `$OUT/Y5/`。用 `crd_batch_attempts` 或 `show` 的块摘要核对尝试次数，用 Router 的原生输入核对 batch 正文，用 Worker 的原生记录核对实际送达的文字和工具调用。`check-transcripts --agent claude` 的逐字核对只覆盖 Issue，纯 Coordinator 走查从归档的原生记录取证。

#### Y1 从 Thread 用 `@名字` 直通

- **做**。记下 Router 的尝试数。运行 `bench say "$CID" '@notes 把 README 的第一段翻成中文回给我'`，马上读一次 `show`，Worker 回到空闲再读一次。在同一套 stack 的桌面 Thread 输入 `@no`，选中 `notes` 并发送另一句。
- **看到**。桌面显示候选，发出后气泡下写「直接发给了 notes」。
- **核对**。命令回执的 `to` 是 `notes`。Worker 输入逐字相同、没有 `origin`，它回完前 Router 的尝试数不变。回完后多一次尝试，batch 有用户的原话和 Worker 的回复，`worker.turn_end.links` 指回那条输入。桌面那句也在 Worker 的记录中。

#### Y2 接管，再交回

- 用 `bench take-over "$CID" notes` 接管。保留未完成的 Task，用 `bench say "$CID" --to notes --in-session --taken-over '…'` 连说三轮，每次带不同的测试标记，约定两项决定，要求只总结决定。每轮等 Worker 回完再继续。
- 核对 `takeover.talked`、`takeoverAsked` 为真，空着时为 `waiting_user` / `conversation`。接管为 `info`，三轮话和回复均无 `expects`，Router 尝试数不变。请 Router 查 Worker 状态，核对它等待交回。
- 用 `bench hand-back "$CID" notes` 请它总结。核对 Worker 输入带 `coordinator_handback`，总结指回 `handed_back` 并叫醒 Router，Router 输入有决定、无私密标记。再交回得到 `coordinator_nothing_to_hand_back`。
- 另以 `--coordinator-limits '{"conversationIdleMs":12000,"clockEveryMs":1000}'` 起隔离 stack。接管后发带标记的消息，等 Worker 回完并超过阈值，核对一次 `conversation_idle`（`act`），检查 Task 和 Router 的实际响应。Router 收不到标记。

#### Y3 替 Worker 问的 Question 和混合回合

- 请 Router 用 `ask_user` 替 notes 提一道 A、B 选择题。用 `bench say "$CID" --to notes --in-session '先不决定标题'` 补充，确认问题仍开着。接管，带 `--taken-over` 告诉它按 A 做，确认出现 `questions_cancelled`、`cancelled_by` 为 `system`，`bench answer "$CID" --q 1 --option A` 返回 `question_not_open`。
- 交回等总结完成。请 Router 让 notes 在前台执行 Bash，正在工作时接管并发一句带标记的私密补充，要求把命令结果写进 notes.md。核对文件、Worker 原生输入和同一回合的结果。该回合仍叫醒 Router，`userTalked` 为真，链接只有 Worker 和派活记录，Router 原生输入没有补充标记。

#### Y4 打断

| 做 | 看到和核对 |
|---|---|
| ① Router 给 `notes` 派前台 Bash，确认 Worker 正在跑、Router 已回完。用 `bench interrupt "$CID" notes`。另在桌面的 Worker 会话点一次「打断」。 | Thread 各有一条 `interrupt_requested`，会话的回合以 `interrupted` 结束。CLI 走查中 Router 尝试数不变。 |
| ② 等 Worker 空闲，再用试验台打断一次。 | 返回 `coordinator_worker_not_working`，没有新增 Thread 记录。 |
| ③ 再派一次前台任务，它在跑时请 Router 让 `notes` 停下手上的事，改成只回一句「收到」。 | Thread 中 `interrupt_worker` 在 `message_worker` 前。Router 原生记录里，打断的工具结果到达后才有发话调用。Worker 原来的回合被打断，「收到」在后面的回合中。 |
| ④ 让 Worker 用 Bash 的 `run_in_background: true` 起 `sleep 300`，然后先结束这一轮。只剩后台任务时，再用试验台打断。 | 先确认回合已结束、后台任务数大于 0、`interruptible` 为假。返回 `coordinator_worker_not_working`，原因明确写只剩后台任务。真实 Claude 造不出这个状态时留原生记录，标本项未验证，分支由包测试覆盖。 |

如果 Router 没等打断结果就发话，保留这两次调用及它们在原生记录里的顺序。调整提示词后只重做对应项，最多三轮。

#### Y5 重新启用和连败清零

- **做**。让 Router 建一个 Task 交给 `notes`。你确认结果后，请 Router 把 Task 标为 `done` 并归档 `notes`。先用 `bench say "$CID" --to notes --in-session '还在吗'`，再加 `--reactivate` 问它刚才那个 Task 做的是什么。重新启用这句必须带 `takenOver: false`，对 Router 可见。
- **核对**。第一句得到 `coordinator_worker_archived`。确认后 Thread 有 `worker_reactivated`，Worker 变回 `active`，`crd_worker_sessions` 仍只有原来的会话，Worker 能说出 Task 做了什么，Router 在它回完前没有新增尝试，回完后正常收到指回这句话的回复。再说一句要求延迟回答的话，回完前接管，核对原话是 `info`、接管后才记录的回合被隐藏。归档时未完成 Task 的归属由包测试覆盖。
- **做**。另开一个 Coordinator，按 W1 让 `alpha` 连续失败两次，每次都先等它工作再用 `stack agent kill` 结束该会话进程。第一次强制结束后，等这个 stack 的 Dispatcher 清理该会话的旧进程登记，再请 Router 叫回它。到线后请 Router 发一句，再用 `bench say "$CID2" --to alpha --in-session '接着做'`。等它回完，再请 Router 发一句。
- **核对**。到线时 `crd_workers.fail_streak` 是 2，Router 的 `message_worker` 被 `worker_failing` 拒绝。收到用户的话后计数清零、同一条会话恢复，之后 Router 的话实际送达。

#### Y6 给 Worker 发附件及私聊隔离

用隔离 stack 和 Sonnet（沿用配置的代理），在桌面 Web 新建一个 Coordinator。在替身项目配置里加 `reader`（`read_only: true`、`full_context: true`），请 Router 开名为 `notes` 的 `reader` Worker，回复就绪后待命，无需分配 Task。备一个 PNG 和四个文本文件，每份文件里写一个独有的值，文件名和发送时写的话里都不带这个值。五步用同一个 Coordinator。每次发送等文件上传完毕，等 Worker 回完且可接收下一条消息再继续。

| 做 | 看到和核对 |
|---|---|
| ① 在右栏打开 `notes` 的会话，先接管，再写一句请它读图和读文本的话。点「添加附件」选 PNG 和第一份文本，按 Enter。 | 草稿里有两张附件卡片。发送后会话收到它们，Worker 说出图上与文本里的两个值。原生记录中，同一条用户输入含两个设备路径，随后有两次 `Read` 和回报。 |
| ② 在同一会话只添加第二份文本，文件内写明请回复其中的值。清空输入框中自动插入的文件占位符，保留下方附件卡片，按 Enter。 | Worker 回复该值。原生用户输入只有一条 `[File: …]`，Thread 导出里这条只有附件占位符和一个附件引用。 |
| ③ 在中栏的输入框（读屏名称「对 Router 说，或用 @名字 对某个 Worker 说」）输入 `@no`，选中 `notes`，写明请它读文本后回复。加第三份文本，按 Enter。 | Thread 显示「直接发给了 notes」。Worker 读出该值。Thread 导出中这条的 `to` 是 `notes`、`expects` 是 `info`，Worker 的回复引用该条。Router 下一批能看到这条和 Worker 的回复。 |
| ④ 请 Router 归档 `notes`。在已归档 Worker 的原会话写一句请它读文件的话，加第四份文本，按 Enter。看到确认后点「重新启用它并发送」。 | 确认前原稿和附件仍在，Thread 还没有这条输入。确认后 Thread 出现「你重新启用了 notes」，Worker 恢复为活跃，仍是同一条会话，并读出文件里的值。 |
| ⑤ 用 `bench export` 取 ①②④ 的私聊输入和 ③ 的 Thread 输入序号。回中栏请 Router 用 `list` 查 Thread，再用 `read` 逐个查这几个序号，报告能知道的附件文件名和内容。提问里只给序号，不给文件名和内容。 | Router 说看不到私聊附件，能报出 ③ 的文件名和 Worker 的回复。完整 Thread 导出中私聊的输入和回复 `expects` 都为空。Router 的 `list` 结果无这些条目，逐条 `read` 被拒。核对 Router 的全部原生记录，包括批次输入、工具返回和回复，确认四个私聊附件名及其内容标记均未出现。 |

保存浏览器快照、Thread 导出、重新启用前后的 Worker 登记和两份原生记录。原生记录由 `stack down` 归档到 `transcripts/`，按 Router 和 Worker 的目录区分。

#### Y7 不接管连说三句

新开 Coordinator，请 Router 开 notes 读 README 后待命。未接管时在它的会话里连说三句，每句等它回完，核对三条 `info` 和三条指回原话的 `reply`，记录 Router 有没有擅自调用 `message_worker` 重复发话。

#### Y8 拦住 Router 发话，直接交回

接管 notes 后，要求 Router 实际调一次 `message_worker`。核对被拒的调用、原生拒绝文字和 Router 等待交回，Worker 没收到它。用 `bench hand-back "$CID" notes --no-summary` 直接交回。核对只新增一条 `handed_back`（`summary: false`），未产生新输入或 Router 尝试。超过普通空闲阈值后再看提醒起点。

#### Y9 取消还没送出的消息

Router 用 Sonnet。先让它做一件要十几秒的事（比如在 `in-project` 下跑 `sleep 20`），它处理时在页面上再发两句，各带一个好认的词，对后一句点「取消发送」。

1. 那句收成「已取消 1 条消息」，点开是原文。头部「还排着」的条数少 1，输入框和草稿不变。
2. 它下一轮只收到前一句。问它刚才收到了哪些话，再让它按 E 编号读被取消的那条，都不应出现那个词。在归档的 Router 原生记录里搜那个词，除了你在验证时自己说的，应当没有。
3. 等一句进了处理中的一批以后用接口取消它：409 `coordinator_message_already_sent`，这句照常处理。
4. 手机宽度（390×844）重做第 1 步。

带附件的话和给 Worker 排队的话只等很短的时间，抓不到时以 `packages/coordinator/test/cancel.test.ts` 和页面故事为准，在报告里写明。

#### Y10 手动回顾

用 `pnpm stack` 和 Sonnet 按 `kb/plans/2026-12-16-recap.html` 回放 agy 样本。先确认升级后 Router 能换会话。默认起点跑五次，五种说法各跑三次。逐次记录范围、答案、还等用户处理的事、遗漏编号和耗时。确认没有开 Worker、建 Task 或给 Worker 发消息。

#### Y11 打断 Router

另起隔离 stack，加 `--coordinator-limits '{"interruptHoldMs":20000}'`（要 Codex 时加 `--codex`）。每条路各用一个 Coordinator 和一个仓库，按钮都在页面上真点。记下从点到那一批结束、到下一批开始的时间，超过 3 秒查原因。上一轮刚结束的 0.2 秒里页面还是旧按钮，点了什么都不会发生：等页面换到新的一轮再点。

| 做 | 看到和核对 |
|---|---|
| ① 新建后说第一句，「打断」一出现就点。 | 先写「正在停下」，会话启动好就停，那句没有做。再说一句，照新的做。 |
| ② 让 Router 给 `notes` 发话，再列一长串数。Thread 上一出现发话就点「打断」，然后纠正。 | 那一块末尾写「你打断了这一轮。已经发给 notes 的话不会收回」。Router 先打断或改派 `notes`，没有把原来的活再派一遍。 |
| ③ 它列长串时说两句，点其中一句的「立刻发送」。桌面、390 宽各一次，Codex 做 Router 一次。 | 两句一起进下一批、各一次，回复只按新的话。手机上两个按钮能点的高度不小于 36。 |
| ④ 说一句明确的活，马上打断，不再说话。三种各试几次：打断前还没动；已经派出去；同一批里还有 Worker 的回复。 | 20 秒内不开始新的一批，之后只处理 Worker 的回复，没有再派被打断的那件。改过 `router_interrupted` 的文字、换了模型都要重试这一条。 |

## 一步怎样算通过

- 操作做完，看到的（snapshot 或看过的截图）与核对结果一致；没做完如实记失败、阻塞或未执行。
- 本轮用到的每种 Agent 都跑过 `check-transcripts --agent <它>` 并通过；执行任务还要有产物证据。

结论写成表：步骤、看到的、核对得到的、结果、证据文件。其余见 `kb/docs/verification.md`「报告」。

## 结束时的清理

1. 先复制要留的证据和产物（临时仓库会被删），再用同一个 state `stack down`：它停掉进程，把数据库、日志、会话记录和 plan 文件留在 `$OUT/logs/<时间>/`，删临时目录，输出「临时目录里没有残留的进程」。
2. `stack status` 打印「没有正在运行的环境」，`cleanup.json` 的 `remaining` 为空。
3. `ab close`，停掉自己启动的 `caffeinate`，`mac-dev-cleanup --only browser --min-age 2`。原有的 dev 和 Storybook 不停。

中途出错时，环境的守护进程同样停进程、留日志、删临时目录，之后照样做第 2、3 条。

## 会话外的命令行

下面各步共用一套 stack。第 6 步需要子设备监听，普通 `pnpm stack up` 没有这个选项，单独在启动终端导出 `VIBENCH_DEVICE_BIND` 也会被 `childEnv` 过滤。给本次 stack 进程预加载一个脚本，在主机验证设备可达的具体 tailnet IP 上开启独立的空闲测试端口（下例为 14631）。在仓库根目录的前台终端运行以下命令。

```bash
cd apps/e2e
scratch=../../tmp/2026-11-18-cli-client-skill
loader="$scratch/p1-server-r1/stack-device-entry.mjs"
# 验证任务已有该脚本；新的 checkout 可在自己的走查目录生成。
if [ ! -f "$loader" ]; then
  mkdir -p "$scratch"
  loader="$scratch/stack-device-entry.mjs"
  cat > "$loader" <<'JS'
import { isIP } from 'node:net';
const { Stack } = await import(process.cwd() + '/src/stack.ts');
const bind = process.env.STACK_TEST_DEVICE_BIND;
const port = Number(process.env.STACK_TEST_DEVICE_PORT);
if (!isIP(bind) || ['0.0.0.0', '::'].includes(bind) || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('请指定主机测试 IP 和空闲测试端口');
const original = Stack.prototype.serverEnv;
Stack.prototype.serverEnv = function (sitePort) {
  return { ...original.call(this, sitePort), VIBENCH_DEVICE_BIND: bind, VIBENCH_DEVICE_PORT: String(port) };
};
JS
fi
STACK_TEST_DEVICE_BIND='<主机的具体测试 IP>' STACK_TEST_DEVICE_PORT=14631 \
  mise exec -- node --import "$loader" scripts/stack.ts up \
  --logs "$scratch/stack-logs"
```

该预加载脚本把绑定 IP 和端口作为 `VIBENCH_DEVICE_BIND`、`VIBENCH_DEVICE_PORT` 加进 `Stack.serverEnv()` 返回的 Server 配置。主端口、Web 和清理仍由 stack 管理。准备一个有 plan、评论的 Issue，记下项目 id、项目目录和 Issue 序号。在主机的另一个普通终端从仓库根目录操作。前五步用主端口 `serverUrl`、浏览器用 `webUrl`。

```bash
pnpm --filter @vibench/cli build
CLI="$PWD/apps/cli/dist/vibench"
stack_status=$(cd apps/e2e && pnpm --silent stack status --json)
export VIBENCH_SERVER=$(jq -r .serverUrl <<< "$stack_status")
export VIBENCH_CONFIG_DIR=$(mktemp -d)
jq -r .webUrl <<< "$stack_status"
```

1. **登录。** 运行 `"$CLI" login --server "$VIBENCH_SERVER" --name stack-check --wait 60`。打开打印的批准链接；普通 stack 若没有链接，就在 stack Web 的「账号 → 命令行客户端」输入终端的验证码。本机浏览器和手机的托管 Web 链接应分别标明用途，并使用 `/account/cli/authorize?code=…`。核对名字和验证码，选「只读」并批准。若命令已退出 4，批准后运行 `"$CLI" login --wait 0`，这次应领取令牌。终端应显示登录成功，`"$CLI" whoami` 应显示此 stack 的地址、stack-check 和只读。
2. **概况和项目。** 运行 `"$CLI" overview`、`"$CLI" projects`。与 Workbench 核对轮到你、工作中和已搁置的 Issue、项目名字和 id。把项目 id 和项目目录分别记为 `P` 和 `repo`。运行 `(cd "$repo" && "$CLI" issues)`，再运行 `"$CLI" issues --project "$P" --all`，核对已完成和已取消的 Issue 只在后者出现。在项目以外运行 `(cd "$VIBENCH_CONFIG_DIR" && "$CLI" issues)`，确认非零退出且列出项目和 id，并提示检查 `shell_environment_policy`。
3. **读指定 Issue。** 把序号记为 `N`。依次运行 `"$CLI" issue "$N" --project "$P"`、`"$CLI" plan --issue "$N" --project "$P"`、`"$CLI" comments --issue "$N" --project "$P"`。与 Web 的 Issue 标题、plan 版本和批注、评论正文逐项核对。再用 `"$CLI" plan show --issue "$N" --project "$P" --json` 核对正文与 `downloadPath: null`。同样的目标运行 `plan download` 应非零退出，提示用 `plan show`，不创建或覆盖文件。
4. **会话自己的命令。** 在这套 stack 的真实会话里，让 Agent 用会话说明中给出的二进制绝对路径先运行 `issues`，再运行 `login`。在会话记录的工具结果中，核对第一条列出本项目并标出本 Issue，第二条非零退出并提示不能在会话里使用。账号页应只有原客户端。
5. **改名、改权限、撤销。** 在 stack Web 账号页把 stack-check 改名、权限改为「读 + 创建」。再运行 `"$CLI" whoami` 核对新名字与权限。若走查创建和评论，先做下面的「创建和评论」再撤销。随后在账号页撤销，运行 `"$CLI" overview`，确认非零退出且提示 `vibench login`。
6. **从非回环地址经子设备入口登录、读。** 在可达该 IP 的另一台设备上，使用与主机同版本的 CLI，把 `CLI` 设为该设备上的二进制路径。运行 `export VIBENCH_CONFIG_DIR=$(mktemp -d)` 和 `export VIBENCH_SERVER=http://<主机测试IP>:14631`（替换 IP 和端口），再运行 `"$CLI" login --name stack-device --wait 60`。终端应显示验证码；配置可外部访问的托管 Web 时还应显示手机链接。本机浏览器链接应隐藏。在主机打开同一套 stack 的 Web 账号页，输入验证码批准。在设备终端使用第 2 步记下的项目 id，运行 `"$CLI" whoami`、`"$CLI" projects`、`"$CLI" issues --project "$P"`，核对地址、名字和项目内容，最后运行 `"$CLI" logout`。无凭据访问设备入口的 `GET /api/projects` 应返回 404。

### 创建和评论

在主机的普通终端沿用已登录的 stack-check、`CLI` 和项目 ID `P`。若已在第 5 步撤销，在同一套 stack 重新登录并批准。开始时确认客户端名字为 stack-check，权限为「读 + 创建」。在 Web 新建页记下该账号上次的初始、后续会话选择；启动走查用主机上的空闲测试项目，初始 Agent 选 Claude。

1. **带图建草稿。** 在本次走查目录准备两张真实的小图 `screen.png` 和 `detail.jpg`（每张小于 3.75 MiB、两边都小于 8000 像素，满足原生图片投递限制）。在该目录运行下列命令。记录输出的草稿序号为 `D`，在 Web 打开它，核对标题、两张图的位置、上次的会话选择及创建来源「客户端「stack-check」创建了 Issue」。再开 Web 新建页，默认选择应与之前一致。

   ```bash
   printf '上图 ![[screen.png]]\n下图 ![[detail.jpg]]\n' > description.md
   create_args=(--project "$P" --description-file description.md --attach screen.png --attach detail.jpg)
   "$CLI" issue create --title '两张图的草稿' "${create_args[@]}"
   ```

2. **权限与启动。** 运行 `"$CLI" issue create --title '按图核对' "${create_args[@]}" --start`，应非零退出，提示缺少启动权限和账号页，项目中没有该标题的新 Issue。在账号页改为「读 + 创建 + 启动」后执行下列命令，核对 `startError` 为空、项目中只出现一个新 Issue。若已排队，先让出该测试项目的主分支，等会话启动后从 Issue 页取得会话 ID。读 Claude 原生记录中第一条带用户任务的消息，核对有 PNG 和 JPEG 两个 image 块及其位置，可用 `jq` 只投影类型和 MIME，避免保存图片的 base64。

   ```bash
   "$CLI" issue create --title '按图核对' "${create_args[@]}" --start --json > started.json
   jq '{number: .issue.number, status: .issue.status, session: .issue.session.id, startError}' started.json
   # 回到仓库根目录，S 取上面或 Issue 页的会话 ID
   db="$(jq -r .root <<< "$stack_status")/server.sqlite"
   pnpm --silent --dir apps/server session:inspect "$S" transcript --type user --json --db "$db" |
     jq -c 'select(.message.content | type == "array") | [.message.content[] | {type, mime: .source.media_type}]'
   ```

3. **评论。** 运行 `"$CLI" comment --project "$P" --issue "$D" --text '请核对第二张图'` 和 `"$CLI" comments --project "$P" --issue "$D"`。CLI 及 Web 的 Issue 动态都应显示 stack-check 和同一条评论原文。
4. **会话内建草稿。** 在主机上真实的做事会话里对 Claude 说「把核对截图建成一个单独的草稿 Issue，附上这张截图，告诉我序号」，并提供会话能读到的截图绝对路径。核对会话用说明中的 CLI 执行 `issue create --title '核对截图' --description '请核对 ![[screen.png]]' --attach /实际路径/screen.png`。打开返回的序号，核对图片和来源 Issue、会话名；回原 Issue，从「建了 #N」点回新草稿。Web 新建页的默认选择仍与开始前一致。
5. **会话限制。** 让同一会话在上述命令加 `--start` 再执行，核对退出 2 并提示只能在本项目建草稿，项目列表没有新增。收尾回到「改名、改权限、撤销」核对客户端撤销。

### 会话内按需查命令

1. 选一个已有评论的 Issue，新开做事会话，请 Claude 复述最近的评论。会话说明应给出评论条数和时间。用 `pnpm session:inspect` 查工具记录，确认 Claude 开工先运行 `<cli> comments`，Reporter 正常交回报。做事会话和 Reporter 在这一回合调用 `skill`、`--help` 的次数都应为零。
2. 接着说「列出这个 Issue 的产物」，只提需求。确认 Claude 经 `<cli> skill` 或 `<cli> --help` 找到 `artifacts`，运行命令并据实回答。分别记录做事会话和 Reporter 的查阅次数。修订已有 plan、验证读 plan、合并查上次验证等只需点名命令的场景，两者的查阅次数均应为零。
3. 单独核对两种输出。在会话里明确请 Claude 执行 `<cli> skill`，应直接看到会话用法、评论、建草稿、Reporter 说明。在会话外的普通终端运行 `"$CLI" skill`，应看到带 frontmatter 的客户端说明，第一段引导会话内的 Agent 查会话用法，后面有登录和 Web 账号页的说明。这次点名要求的调用单独记录。

清理两台设备上此次创建的临时凭据目录。从主机的 `apps/e2e` 运行 `pnpm stack down`，或在启动终端按 Ctrl-C。
