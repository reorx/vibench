---
created: 2026-11-04
updated: 2026-12-30
tags:
  - server
  - prompts
  - claude
  - codex
---

# Server 发给 Agent 的文字

写给要改「发给 Agent 什么」的人：哪些文字是用户写的、必须原样送达，哪些是 Server 拼的，拼的规则在哪里。文字和拼法都在 `@vibench/prompts`（`packages/prompts`，规则见包里的 `AGENTS.md`）；Server 只取值、做判断、调包的入口。发出去的逐字样子看快照 `packages/prompts/test/messages/`，本文不抄原文。接口和数据结构见 `kb/docs/server-api.md`，可编辑提示词的变量见其中「提示词」。

`vibench skill` 是 CLI 在本机生成的文字，实现在 `apps/cli/src/skill.ts`。正文由 CLI 维护，读命令表复用 `@vibench/prompts` 的 `READ_COMMANDS`。Vibench 启动的 Claude 也会加载用户级 skill，因此客户端 skill 的第一段指引会话内的 Agent 运行 `<cli> skill` 看会话用法。会话内执行时只输出会话用法。

## 原则

- **用户写的原样发送**：description、消息、回答、批注、整体想法、额外验收要求都不改写，也不裁剪首尾空白。plan 原文同样不改。附件的占位符会换成路径，见「附件」。Router 换会话时，简报中的历史消息可折叠或压成一行，见「用户的话原样」。
- **Server 拼的范围是固定的**：只有下面列出的几处，文字只在 `@vibench/prompts` 里写一份，Server、Storybook 的假 Server、e2e 和 Dispatcher 的真实 claude 测试都调它的入口，不另写。新增一处之前，先确认它不能由用户自己写，再照 `packages/prompts/AGENTS.md`「新增一种会话」加。
- **代发的消息标 `origin`**：时间线上不显示成用户说的话（类型 `MessageOrigin`，`packages/http/src/sessions.ts`）。第一条消息的 `origin` 由 `composeLaunch` 和文字一起给出，Server 不另判断。合并、rebase 的第一条可以在弹层里只为这一次改（Issue #100）：改过的全文原样发出，`origin` 不变，「改过」由 `composeLaunch` 一起给出（`edited`），存在时间线条目上。
- **弹层的预览分段**：合并、Rebase 的预览和会话模板的草稿除了全文还给出分段（`renderSegments`，与 `renderPrompt` 同一次扫描），Web 的编辑器靠它把代入的值显示成变量标签；段拼起来就是全文。
- **存在会话上，恢复和重试发原文**：首条消息（文字、图片、`origin`）和系统说明（worktree 说明、会话说明）都在会话创建时由 `composeLaunch` 定下，存在会话上；重试和恢复发存的原文，不再调入口，之后改提示词只影响新会话。worktree 说明同样：新会话按当时 worktree 的路径和分支生成，旧会话重试、恢复沿用存的那份。
- **Claude 和 Codex 用同一套规则**：同一件事用哪段文字，由 `composeReply` 按 `agent`、`native`（Agent 自己发起的请求，不是 Reporter 交的 plan）和 `detached`（Agent 已不在等这次请求）选；回复的形状（同意、驳回、消息、请求的错误）在 Server 的 `agents/claude/`、`agents/codex/`。

## 入口

`packages/prompts/src/index.ts` 按五组列出全部入口（Server 用前四组），各种会话的拼法在 `src/sessions/` 下各一个模块。Server 从数据库取值、组成入口的输入，都在 `apps/server/src/domain/prompt-inputs.ts`。

| 组 | 入口 | 拼什么 | Server 里谁调用 |
|---|---|---|---|
| 1. 会话的开始 | `composeLaunch({ message, system })` | 首条消息（`text`、`images`、`origin`；渲染出来的另有 `segments`，合并、rebase 带了用户的改动时有 `edited`）、会话说明、接好的系统说明。`message.kind` 是 `initial`、`execute`、`merge`、`rebase`、`review`、`verification`、`reporter`、`manual` 之一 | 启动、执行 plan、新建会话、自动接力、合并、rebase（`sessions/launch.ts`、`sessions/service.ts`），Reporter（`reporter.ts`），新建 Issue 和合并弹层、提示词页的预览（`issues.ts`、`prompts.ts`） |
| 2. 系统说明 | `composePlacementNote`、`composeSessionNote`、`systemAppend` | worktree 说明、会话说明、两段怎么接 | `worktrees.ts`、`sub-device.ts`，重试、恢复时接存着的两段（`sessions/launch.ts`） |
| 3. 会话进行中 | `composeReply` | 回答、发回 plan、拒绝权限、拒绝 Codex 的请求、`Continue.`、额度重置后继续 | `agents/claude/`、`agents/codex/`、`question-answer.ts`、`plan-review.ts`、`sessions/recovery.ts`、`sessions/service.ts` |
| 4. 会话模板的草稿 | `composeDraft` | 新建会话时填进输入框的文字（用户改完才发） | `session-templates.ts` |

拒绝请求的那几句另经协议交给设备：welcome 的 `sessionsConfig.declineWords`（`agents/decline-words.ts` 用 `composeReply` 拼，Codex「不支持的请求」留 `{name}` 给设备填），给设备上的会话拒绝请求时用，和 Server 自己拒绝时逐字相同。

另有提示词页用的 `CATALOG`、`TEMPLATE_VARIABLES`、`renderPrompt`、`checkPrompt`，和 Server 在文字之外也用到的规则（`isBlank`、`shownTitle`、Reporter 读多少条回复和工具调用）。

第五组是 Coordinator 发给 Router 和 Worker 的文字（`src/coordinator/`），由 `packages/coordinator` 和 Server 提供的项目背景、Issue 工具共同使用，见下面「Coordinator 发给 Router 的文字」。

## Rebase 提示词

worktree 卡片上点「Rebase」开的 rebase 会话（Issue #77，`kb/docs/server-api.md`「Rebase 与快进」），第一条消息按合并提示词的写法：变量和合并完全相同，`phase` 是 `rebase`。默认文本：待在 worktree 里，不 `cd` 进项目目录也不改它；先提交未提交的改动；`git rebase {{target}}`，冲突按两边的意图解决，拿不准就问用户；有冲突时用 `vibench issue`、`vibench plan`、`vibench submission verification` 了解原需求，只验证冲突涉及的功能，文档、锁文件、生成文件的冲突可以说明理由跳过；按仓库说明跑冲突涉及部分的检查，修好 rebase 弄坏的地方；不合并、不强推、不删分支或 worktree、不碰别的 worktree；最后汇报是否成功、新的基点（`git merge-base {{target}} {{branch}}`）、冲突的文件和跑过的检查；之后这条会话继续在 worktree 里、在任务分支上工作。rebase 会话没有 Reporter。预览和启动的一致性见 `apps/server/test/rebase-session.test.ts`。

## 拼进用户消息的

Coordinator 的 `user.message` 有 `refs` 时，`composePointedMessage` 先放正文，再按顺序放每项指向，段间空一行。没有正文时直接从第一项开始。每项首行的 `[System: …]` 标明程序提供的上下文。回复写 entry 编号和发言人，下面引用一行，和列表里的单行写法相同（`entryLine`，最多 160 个码点）：首句，用户的回答写每一题选了什么，只有附件的写文件名（快照 `pointed-reply.txt`、`pointed-own.txt`）。批注写 Artifact 版本，写在附带的 Markdown 上时后面接它在那一版里的路径（`[System: annotation on A3-2, plan/index.md, selected text below]`），下面用旧版 plan 审阅的 `quoteBlock` 排引文，下一行放批注原话。没有引文的是整体意见，写明是对整个文件的。意见带的图跟在它的原话后面，一张一行，写法和正文里的图相同（`[Image #2: /…/a.png]`），编号从正文接着数；没写字的只有图；没送到设备上的写成它的占位符。意见用掉的图不再列进 `Attachments not referenced above`（快照 `pointed-images.txt`）。对验收页或方案页一项的意见写版本、项的编号和标题（`[System: comment on C5 of A9-2, “标题”]`）。标注（API 195）写版本、标的是什么、网页当时多宽和截图，下一行是原话：网页写元素的字和选择器（`[System: comment on a spot of A8-1, “保存” (div.foot > button.save), page 1004 px wide, screenshot [Image #1: /…/A8-1-spot-1.png]]`），图写在哪一项的哪张图（`in the now picture of C1`）、哪个附带文件或 `in the picture`。没截成写 `no screenshot`，标在图上的再写占宽高的百分之几到几，因为没有别的能说明位置。元素的字、选择器和文件路径来自文件，压成一行再放进来（快照 `pointed-spots.txt`）。结果的 `read` 单独写 `[System: the user read A9-2 and had no comments]`。`review` 里的 LGTM 和搁置接在正文后、各项指向之前，各一行 `[System: …]`（快照 `review-verdicts.txt`）。`handled`（用户报告一个 Flag 已处理）只和正文一起出现，正文后面接一行写明是哪个 Flag 和它的标题（快照 `flag-handled.txt`），用户没写附言时正文是 `HANDLED_DEFAULT_NOTE`，发送时已经存进消息，用户在 Thread 里看到的也是它。正文和批注保留首尾空白，附件只在正文里按原规则处理。没有指向时不加任何文字。Router 转给 Worker 时要说清指向，逐字转引引文和原话。逐字快照见 `packages/coordinator/test/messages/pointed-*.txt`。

从 API 221 起，标注落在原型内层的网页上时，选择器里用 ` >>> ` 区分各层，如 `iframe#view >>> button#title`，宽度是内层的宽度。

用户写的部分原样保留，Server 只负责把几块拼成 Agent 认得的结构（`composeReply`，`src/sessions/replies.ts`）。下表中提示词测试的路径相对 `packages/prompts/test/`。

| 场景 | 发出的内容 | `origin` | 测试 |
|---|---|---|---|
| Antigravity 提问 | 选择和自填用原生表单，取消只传 `action: cancel`。带整体想法时先打断再发消息，恢复后用消息回答并提醒不要重复提问 | `question_answer`（消息） | `agy-requests.test.ts` |
| Antigravity 规划批注 | 作为消息发回，开头请它根据反馈重新提交计划，再附整体意见和批注 | `plan_review` | `sessions/replies.ts` |
| 用户取消进程持有的提问 | `question_cancelled` 说明用户未作答并列出题目原文。Claude 用 deny，Codex 用 JSON-RPC 错误 -32000，共用文字。detached 提问不发给 Agent | — | `replies.test.ts` |
| 回答提问时写了整体想法（Agent 在等） | Claude：整体想法和每一题的回答拼成驳回理由，没答的题标出来（PRD 5.5）。Codex：先打断，再作为一条消息发出同样的内容 | Codex 的消息为 `question_answer` | `messages/answer.txt` |
| 回答提问，没写整体想法（Agent 在等） | 不是文字：每题的答案进 Agent 自己的回答结构（Claude 的 `updatedInput`、Codex 按题目 ID 的答案） | — | 同上 |
| 发送 plan 的批注（Claude 在等） | 整体意见和各条批注（引用块加评论）拼成驳回理由（PRD 5.6） | — | `messages/revision.txt` |
| 发回非原生的 plan（Reporter 交的；Codex 的 plan 请求都是非原生的） | 同样的批注内容作为一条普通消息，**不加** Server 的说明。所以 Codex 发回 plan 从不带说明，`detached` 也一样 | `plan_review` | `replies.test.ts` |
| 回答或批注一个 Agent 已不在等的请求（Dispatcher 重启过，请求标着 `detached`） | 一条普通消息：开头一句 Server 的说明，后面与上面的拼法相同。Claude 的提问和原生 plan、Codex 的提问是这样；Codex 的 plan 见上一行 | `question_answer`、`plan_review` | `replies.test.ts` |
| 拒绝一次权限请求（plan mode 里写文件等） | 终端里拒绝时的原句；写了理由时是终端带反馈的前缀接上理由原文（`server-api.md`「权限请求」） | — | `replies.test.ts` |
| Codex 发来 Vibench 不支持的请求 | 请求的错误：不支持哪种请求，或认不出的提问（题目格式、秘密提问、选项格式、重复的题目 ID） | — | `replies.test.ts` |

## 附件

Issue 有附件时，启动的第一条消息用投递到设备上的副本拼成（`src/blocks/attachments.ts`，经 `src/sessions/initial.ts`；[附件的计划](../plans/2026-11-04-issue-attachments.md) 决策 6）。除了下面两处，描述照原文，首尾空白不动；没有附件时第一条消息就是描述原文。测试见 `packages/prompts/test/initial.test.ts`。

- **占位符换成路径**：描述里对得上附件名字的 `![[名字]]`（区分大小写，`@vibench/connection/attachments` 的 `findPlaceholders`）换成带路径的引用：原生附上的图片（见 `kb/docs/server-api.md`「附件的投递」）按第一次出现的顺序编号，同一张图出现几次都用同一个编号，图片只附一次，顺序与编号一致；其余的图片（太大、太宽、量不出宽高）和不是图片的文件不编号。对不上的 `![[…]]` 原样留着。
- **没引用的附件列在末尾**：描述里没出现的附件，按添加的顺序在一句说明之后每个一行，写法同上，原生图片接着编号。

原生附上的图片随第一条 `sessions.send` 的 `images` 一起发：Claude 是文字前面的 image 块（base64），Codex 是文字后面的 `localImage`。文字和图片存在会话上（`prompt`、`promptImages`），重试原样再发。同一个 Issue 之后的会话（新建、执行 plan、合并、接力、验证）的第一条消息不带附件，它们用 `vibench issue` 查附件的路径。

**文字附件的内容**（`attachedTexts`，[规划](../plans/2026-12-25-long-paste/index.md)）：`isolated` 的 Router 没有读文件的工具，它收到用户的话时，占位符照旧换成路径，整条消息之后再逐个附上文字附件的内容：

```
[System: text of paste-20261225-173308.txt, included because you cannot open files]
…内容…
[System: end of paste-20261225-173308.txt]
```

- **谁收到**：要收这一批的 Router 会话是 `isolated` 时带，看那条会话开的时候的设置，不看之后改的；它用 `read` 重读这条话时也带。Worker、`in-project` 的 Router、引用原话（`quote`）、换会话的简报都只有路径。
- **带多少**：一条话的文字附件合计不超过 16 KB 时附全文；超过时每个附件附开头 2 KB 和结尾 6 KB，中间一行 `[… N chars omitted, a Worker can read the whole file at its path …]`。切在整行上，一行太长才切在行内，不切断字形。
- **哪些算文字**：`text/plain`、`text/markdown`、`application/json`、`text/csv`、`text/x-diff`，内容要是 UTF-8、没有零字节。别的只有路径。

## Server 代发的整条消息

| 场景 | 发出的内容 | `origin` | 模块 | 测试 |
|---|---|---|---|---|
| 规划初始会话，关闭 plan mode | 账号的规划提示词渲染；描述先按附件规则换路径，再原样代入 | `planning` | `sessions/initial.ts` | `messages/initial.txt` |
| 设计初始会话（带不带设计 skill、用哪个 Agent 都一样） | 账号的设计提示词渲染；描述同上；`{{pageFormat}}` 按会话代入（见「初始会话与执行提示词」） | `design` | `sessions/initial.ts` | `initial.test.ts` |
| 执行 plan（新会话的第一条） | 执行提示词渲染：默认的开头与终端执行 plan 时逐字相同（PRD 5.6），plan 原文之后一句指向规划会话的记录；之后是 Vibench 加的一段，要它结束时交代跑了什么检查和结果、没验证什么、工作在哪个提交。规划记录没有路径时省略指向记录的那一句 | `execute` | `sessions/execute.ts` | `messages/execute.txt` |
| Dispatcher 重启后自动恢复正在工作的会话 | `Continue.` | `auto_resume` | `sessions/replies.ts` | `replies.test.ts` |
| Claude 额度用完后到点自动继续，或用户点【继续】 | Claude Code 自动继续用的原句 | `usage_limit_auto`、`usage_limit_manual` | `sessions/replies.ts` | `replies.test.ts` |
| Claude 主回合结束后，后台任务等满时限（默认 20 分钟），停掉之前 | 固定英文：哪些任务在回合结束后还在跑、已被停掉（每条一行，取任务描述的第一行），请查看当前状态、尽快结束本回合。不发给孤儿（直接停，不发消息） | `background_timeout` | `sessions/replies.ts`、`blocks/background.ts` | `replies.test.ts` |
| 自动开启的 Code Review 会话的第一条 | 提示词页「Code Review」渲染，填入被回报会话的变量，包括最近一次已生效的回报结论 | `review` | `sessions/review.ts` | `follow-ups.test.ts` |
| 自动开启的验证会话的第一条 | 提示词页「验证」渲染，同上 | `verification` | `sessions/verification.ts` | `follow-ups.test.ts` |
| 合并会话的第一条 | 提示词页「合并」渲染，与合并弹层里的预览逐字相同（同一个入口）。用户在弹层里只为这一次改过时，发的是改过的全文，一字不改（`MergeInput.edit`），条目带 `edited: true` | `merge` | `sessions/merge.ts` | `follow-ups.test.ts` |
| rebase 会话的第一条 | 提示词页「Rebase」渲染，与 Rebase 弹层里的预览逐字相同（同一个入口）。改过的同合并 | `rebase` | `sessions/rebase.ts` | `follow-ups.test.ts` |
| Reporter（不在做事会话列表里） | 提示词页「Reporter」渲染：Issue、plan 版本号、会话类型、首条消息、本回合用户消息原文、最近回复和工具调用、做事会话的 git 改动、命令行路径及回报用法。只整理事实，不执行工作、不判断代码正确性；用命令行交结构化回报 | — | `sessions/reporter.ts` | `reporter/` |

Reporter 只给这些会话运行（`reporter.ts` 的 `reportable`）：做事会话里不开 plan mode 的启动、执行、新建、Code Review、验证会话，以及 To Merge 里的合并会话（Issue 有 `toMergeAt`）；别处开的合并会话没有 Reporter。没有工具调用的回合不运行 Reporter，直接出回合结束关注；首回合无工具时标题暂不补，等之后有工具调用的回合。Reporter 首次失败自动重跑一次，离线或暂停时等待恢复；重试仍失败才通知用户。

Reporter 的用户消息、回复和工具调用使用同一回合边界：最近一条 `turn_end` 之前、往前第一条不带 `backgroundPending` 的 `turn_end` 之后（没有就从会话开头算）；回复和工具调用各取最近几条（数量是包里的 `LOCATOR_REPLIES`、`LOCATOR_TOOLS`，Server 找总结也只看这几条回复）。用户消息保留原文，范围外的旧工作和下一条输入不混进来。Issue、plan、首条消息和记录历史只作背景；默认提示词明确要求本回合没有开发时为 `none`，聊天不沿用之前的开发或验证结论。只产出给人看的文档、调研报告、设计稿、mockup 或打包文件，没有改项目代码或配置，也为 `none`；写文件、打包或提交这些交付物本身不算开发。明确要求交付的 ZIP 和无扩展名文件可以作为产物，过程中的压缩包不交。

做事会话（start、execute、manual）的 `{{turnChanges}}` 列出回合时间窗口、其间的提交和当前未提交文件。先对照本回合记录确认归属，再按项目代码或配置的改动判开发。设备查不到时写原因，Reporter 继续按记录判断。工具调用超过 40 次时，`{{recentTools}}` 写实际总数、显示条数和读完整记录的命令；判没有开发前必须读完这一回合。自定义模板引用这两个变量就能取得相应内容。

Reporter 的 `hasSessionTitle` 变量明确表示是否已有标题（`true` / `false`），不受 `sessionTitle` 回退成 Goal 或首条消息的影响。默认提示词要求无标题时用 `--session-title` 补一句描述会话工作的标题（最多 80 个字符，语言与会话回复一致），没有总结文件也要补；已有标题时省略此参数。

会话有 Goal 时（API 74，用户新建会话时写的），`Session:` 那行之后多一行 `Session goal: {{sessionGoal}}`（Goal 原文，没有是 `None.`），讲 `--session-title` 的那段多一句：Goal 不是 `None.` 时依据 Goal 写标题，抓住用户要做的，比 Goal 更短更清楚。标题只在会话还没有时写，所以有 Goal 的会话第一次回报后得到 Title，之后各处显示它。

Reporter 按本回合是否有效检查开发目标、留下证据文件判定自我验证，不看会话称它为验证、测试还是走查。只要改了界面行为或外观，就要在真实页面或 Storybook 故事里实际看过并留截图；缺少任一项都不算，浏览器测试和日志也不能替代。仅在没有界面改动时，可以调用改动的接口或命令，也可以运行覆盖改动行为的测试（包括单元测试），留下日志或报告；typecheck、构建和不覆盖改动的全量回归不算。只说测过、没有证据文件也不算。满足相应证据要求后，部分检查也算做了验证，未检查项列为待确认。截图和检查日志用 `--evidence`，验证报告用 `--report`；它们不作为产物提交。

提示词都可以在提示词页改；没改过时用包里的默认值（`src/defaults/`，提示词页按 `CATALOG` 列出）。

## 初始会话与执行提示词

初始会话按 initialKind 取名和用途：planning、design、default。规划开启 plan mode 时发描述原文；关闭时按规划提示词渲染、origin=planning。默认会话关闭 plan mode，发描述原文。设计会话一律按设计提示词渲染、origin=design，带不带设计 skill、用哪个 Agent 都一样；使用 Claude 且开启设计 skill 时另把该会话运行快照的 Artifact 提为 design_skills（on 保持全开）。重试仍使用已保存的首条消息、origin 和快照。新建 Issue 的预览和启动调的是同一个入口（`composeLaunch` 的 `initial`），所以两者逐字相同。

设计提示词的 `{{pageFormat}}`（页面怎么写）是包里拼的文字，两种取值在 `src/blocks/design-page.ts`，提示词页改不了，用户不想要可以删掉变量自己写。带不带设计 skill 是 Server 的判断（`claude-runtime.ts` 的 `designSkillsOn`：Claude 且开着设计 skill），结果作为参数传进入口：

- **带设计 skill**：一句话，用 `artifact-design` skill 写页面、不发布，保存的文件由 Vibench 像发布后的页面那样展示。页面规范和设计指导都在 skill 正文里，这里不复述。
- **不带 skill 或用 Codex**：页面规范的正文：一版一个自带全部内容的 `.html`（图片也行），只写页面片段，外部资源只用白名单，其余内联、图片用 `data:`，手机宽度可用，浅色深色都可读。白名单必须和查看器放行的一致：`packages/prompts/test/design-page.test.ts` 核对它包含 `@vibench/connection/artifact-page` 的 `PAGE_SCRIPT_SOURCES`、`PAGE_STYLE_SOURCES` 的每一个。

账号保存过的设计提示词没有这个变量时什么都不代入：不点名 skill，也没有页面规范。

规划和设计提示词必须带 `{{issueDescription}}`，执行必须带 `{{plan}}`。执行提示词的 `{{planTranscriptNote}}` 在有规划记录路径时是前导空行、固定说明和路径，没有路径时为空；`{{planTranscript}}` 单独给路径；另外可用 issueId、issueNumber、issueTitle。默认渲染到记录那一句为止与终端执行 plan 时的消息逐字相同，之后多一个空行和 `blocks/execution.ts` 的 `FINISH_REPORT`（结束时交代验了什么，不是终端的原话，2026-11-24 起，`kb/plans/2026-11-24-verification-habits-in-prompts.md`）；有路径和无路径都由 `packages/prompts/test/execution.test.ts` 对着录音核对开头。不走 plan 的初始会话和手动新建的会话不经过执行提示词，没有这一段。

## 合并提示词

默认合并首条消息按六步执行：提交剩余改动、rebase、只对冲突影响的功能验证、仓库规定的检查、满足检查和验证要求后合并、汇报结果和证据。冲突时通过会话说明中的 CLI 绝对路径执行 `issue`、`plan show`、`submission verification`，查看之前的需求、报告和证据；先核对那次验证是否作废。无冲突不重复验证；仅文档、锁文件或生成文件冲突且不影响行为时可说明理由跳过验证。

检查或验证失败必须停下，不合并；只剩真人确认项时可以合并，汇报需列出这些项。仍然不 cd 进项目目录，目标分支移动就重新 rebase，不动主目录里的其他改动，不强推、不删分支或 worktree。完整默认文本由 `apps/server/test/fixtures/worktree/merge-prompt.txt` 逐字验证。

Reporter 的默认提示词把 merge 标为 merge session，并要求结论记录冲突文件与验证范围（只有 To Merge 里的合并会话有 Reporter，见上面）。仓库检查本身回报 verification=none；解决冲突后的行为验证回报 verification=done，携带结论、报告和关键截图。Reporter 可用 `submission verification` 对照之前的验证，但不沿用旧结论；最终是否并入由 Server 的 git 观测判断。

账号保存过的合并或 Reporter 提示词不会被默认值覆盖；既有会话仍保留创建时的原文。自定义 Reporter 若没有合并规则，需要用户自行合入该段；`{{reportUsage}}` 提供回报规则和按需查阅其他读命令的入口。

## 额外验收要求

开启 plan mode 的规划和默认初始会话发 description 原文，不拼额外验收要求。按规划或设计提示词生成时（设计会话一律如此），描述与额外验收要求各自原样代入对应变量。它作为变量 `{{extraRequirements}}`，原样代进用到它的提示词，由这些提示词带给 Agent：

| 提示词 | 怎么到 Agent | 没填时 |
|---|---|---|
| 设计 | 设计初始会话的首条消息；新建会话「设计」模板的草稿 | 空 |
| 规划 | 关闭 plan mode 的初始规划首条消息及规划模板草稿 | 空 |
| Code Review | Code Review 会话的第一条消息 | `None.` |
| 验证 | 验证会话的第一条消息 | `None.` |
| Reporter | Reporter 的第一条消息，作为判断原会话做了什么的背景 | `None.` |
| 返工（内置的会话模板） | 新建会话时填进输入框，用户改完再发；这次要修的问题写在末尾的 `Goal:` 段 | 空 |

没填时用什么由包决定（`None.` 是 `src/render.ts` 的 `NONE`），Server 和假 Server 都不另加。合并提示词和用户自己的会话模板也能用这个变量，默认的合并提示词没有用它。带不带以提示词现在的内容为准：用户改提示词时删掉了这个变量，Agent 就看不到额外验收要求。

## 用户新建的会话

会话列表里新建的会话，第一条消息就是用户在框里留下的文字，原样发出，不带 `origin`（`composeLaunch` 的 `manual`）。会话模板只用来起草（`composeDraft`，`src/sessions/drafts.ts`）：规划模板预填初始 Agent 配置、purpose=planning、plan mode 默认开、草稿留空，由用户写规划要求；关闭时用规划提示词渲染草稿，用户改过后保留其文字；设计模板预填初始 Agent 配置、purpose=design、不用 plan mode，草稿是设计提示词渲染的结果，`{{pageFormat}}` 按这条会话的 Agent 和设计 skill 开关代入，开关或 Agent 变了、草稿没改过就换成另一份，渲染时 Server 一次给出两份；返工及自建模板按 Issue 填变量，验证 / Code Review 模板以主会话为 requester 填对应提示词的变量。用户可以改草稿，发送的是框里最后留下的原文，同样不带 `origin`；即使 `kind` 让会话的 `source` 成为 `verification` / `review`，第一条消息仍不带 `origin`。手动开的这两种会话因此不占本轮自动接力次数，也不开始新的一轮。

### Goal（API 74）

新建会话时用户写一句 Goal，Web 把它作为 `Goal: …` 段接在第一条消息末尾（Web 的表单负责，Server 只收 Goal 和全文两个字段，不改写全文）。五个内置提示词（规划、设计、返工、验证、Code Review）在开头的说明之后有同一句话（`src/defaults/template.ts` 的 `GOAL_SCOPE`）：消息以 `Goal:` 段结尾时，它是用户为这条会话写的，定下范围，照它做、不多做，Issue 描述、plan 和之前的材料只是背景。初始会话和自动接力的消息没有 `Goal:` 段，这句话不起作用，但照样在（

返工的第 2 步改成先读末尾的 Goal 和最近一次验证的报告；Goal 没点明问题时自己从最近一次验证和主会话的 Reporter 结论判断；正文最后不再有 `Problems:` 行，到 `{{lastVerificationReport}}` 为止。

返工的次数与先复现（2026-11-24，API 76，`kb/plans/2026-11-24-verification-habits-in-prompts.md`）：第一行末尾写这是第几次返工（`{{reworkNumber}}`：这个 Issue 里用返工模板开的会话数加上正要开的这一条，按 `domain/session-names.ts` 的 `nameType` 认，和名字的编号是同一批；API 74 之前、没有 `templateId` 的会话认不出，不计）。第 2 步要求先复现每个问题、找到原因再改，能用测试表现的先写失败的测试；固定跟一段第三次起的规则：先写出前几次各改了什么、为什么问题还在，找到它们漏掉的原因才继续，否则不再试修，报告卡在哪、要用户决定什么。模板没有条件，这段每次都在，由 Agent 按次数判断；结尾的报告多写怎么复现的。

**标题回退**：会话没有 title 时，会话说明「前面的会话」、这条会话的 `sessionTitle`、命令行的会话列表和 `vibench session`、Reporter 的 `sessionTitle`、返工模板的 `mainSessionTitle` 都显示 Goal 的前 100 个字符（换行显示成空格，超出加 `…`），没有 Goal 才用第一条消息第一个非空行；两处认的换行相同：CRLF、LF、单独的 CR、U+2028、U+2029（`blocks/session-note.ts` 的 `shownTitle` 和 `LINE_BREAKS`）。用户新建的会话不再从请求存 title。

## 系统说明（不是消息）

这几段追加在 Agent 的系统说明里，时间线上看不到。发出时worktree 说明在前，会话说明在后，用空行接起来（`systemAppend`，`src/sessions/system.ts`）。快照见 `packages/prompts/test/messages/system.txt`。

- **worktree 说明**（`composePlacementNote` 的 `worktree`，`src/blocks/worktree.ts`）：worktree Issue 的会话，说明 worktree 与项目目录、分支和回收规则。每条新会话按 worktree 当时的路径和分支生成，旧会话重试、恢复沿用存的那份。
- **会话说明**（`composeSessionNote`）：所属 Issue 的序号、ID 和标题，所在项目的名字和一条规则（Issue 说的是别的项目时不去那里做，停下来问用户是不是建错了项目），会话序号、前面的会话及记录文件、读取 Issue、plan、会话、验证和 Code Review 的提交、产物、动态和评论的命令行用法。由 `session_note` 渲染，保存在 `sessionNote`，恢复沿用。开头给出命令行路径。本项目的 Issue 相关操作都用这个命令行，点名的命令直接用。只有需要其他命令时才查 `<cli> skill` 的用法或 `<cli> --help` 的完整选项。
  - **回溯**（Issue #104）：前面的会话列表之后有一段规则：用户常接着前面的会话说话而不重述（「继续」「用方案 B」「把 review 提的改了」），动手前先看这条消息自己说不说得通；说不通、或要靠之前问过、定过、做过的事，先回头看，顺序是 Issue 现在的情况、最近一条会话的第一条消息和结尾、不够再读它的完整对话；消息指向别的 Issue 时同样。规则在模板里（提示词页能改），用到的命令点名在 `{{cliUsage}}` 里：`issue`、`sessions`、`session <n>`、`session <n> --transcript`（`--tools`、`--turns N-M`），读另一个 Issue 加 `--issue N`，Agent 不用先跑 `skill`。命令行不能用时，说明里补一句：回溯只能读上面列出的记录文件。
  - **材料树**（2026-11-23，API 72）：回溯那段之后、命令行用法之前，一句引导加 `{{issueMaterials}}`：会话创建时 Issue 的材料按类型分组成树（附件、plan 各版、各批产物、各次验证、各次 Code Review），末层只写数量，没有材料时是一行说明。引导说明这是让 Agent 找得到、不是指令，按任务需要读；树里没有文件内容、plan 正文和 plan 的文件路径。拼装在 `src/blocks/issue-tree.ts` 的 `renderIssueTree`，`vibench tree` 打印同一个函数的结果，同一份数据上两者一字不差。`{{cliUsage}}` 里点名 `tree`（`--type`、`--full`、`--issue N`）和每种材料的读命令。树随会话说明在创建时存下，重试、恢复沿用；自定义模板不写这个变量就没有树。展开时产物写交上来时的文件名和版本号，迁移改过名的产物另写 `read as <产物名>`；读命令写成 `artifact --version N -- <name>`。测试见 `packages/prompts/test/issue-tree.test.ts`。
  - 工作影响到本项目别的 Issue 时，用 `comment --issue N --text <text>` 主动去那边留评论，写清楚变了什么、对那个 Issue 意味着什么。
  - `issue create` 的用法列出标题、描述、附件参数和图片帮助入口。用户要求时建草稿；做事中发现范围外的事，先在回复里提出，等用户同意再建，建完告诉用户序号。
  - Issue 有评论时，后面再加一句条数、最近一条的时间（调用方给的 ISO 时间）和「开工前先用 `comments` 读」（`FollowUpUsage.comments`，Server 在 `followUpUsage` 里算）；**程序主动发给 Agent 的说明和消息不附评论原文**。Agent 自己调用 `vibench comments` 或 Coordinator 的 `read_issue` 时，评论按时间顺序原样返回，Coordinator 超限时改用设备快照。别的会话写的内容不进系统说明，免得比用户的消息分量还重。普通、Code Review、验证和合并会话的说明里没有交产物、接力、交方案或交结论的写命令。
  - 开启 plan mode 的会话保留「plan 由 Vibench 保存，用户没要求时不要在 plan 里加存进项目的步骤」的提醒。能交 plan 的会话（没开 plan mode 的初始会话和新建会话），只要 Issue 已有 plan，末尾就另有一行：先按最新一版的状态写它在哪儿——执行过的写「用户已批准、在第 n 条会话执行」（执行会话还没建好时不写序号），并让它用 `plan show` 读；等审阅的写在等审阅；其余只写版本号。再写只有用户要求时才改 plan：用 `plan download` 下载后修改，并在可以审阅时结束回合，由 Vibench 交成下一版。「执行过」不说做完了：分期的 plan 可能只执行了一期（桌面 App 项目 #4：用户让新会话接着做二期，旧的那一行只给出修订的做法，Agent 把二期重写成了 plan V2）。不带来源路径，不要求原文件在工作目录内（Server 在 `prompt-inputs.ts` 的 `followUpUsage` 判断带不带、取状态和执行会话的序号），只在会话创建时写。旧会话恢复时沿用已保存的说明。

完整读命令表 `READ_COMMANDS` 只供 CLI 的 `skill` 和 `--help` 使用。会话内的 `skill` 使用默认条目，完整帮助优先用条目的 `help`，含 `plan download` 的 `--force`。下载被未交改动拦住时，报错也会说明如何强制覆盖。

plan 的正文以 Vibench 保存的版本为准：Reporter、验证和返工的 `{{planVersion}}` 显示最新版本号（如 `version 2`），不提供来源文件路径；没有 plan 时 Reporter 和验证显示 `None.`，模板草稿为空。旧变量 `{{planPath}}` 不再接受，自定义提示词再次保存时会提示变量不存在。验证、返工、Code Review、合并和 rebase 读全文使用 `plan show`，批注和决定仍用 `plan` 查询；执行会话首条消息所含的 plan 全文不变。用户原文及 Reporter 用来整理事实的回复、工具记录可能提到文件路径，不改写这些原文。

默认验证提示词按已确认 plan 的验证一节限定范围；没有 plan 或验证一节时检查本次改动及受影响的功能。只有用户明确要求才完整走查，项目文档只说明步骤，不扩大范围。验证会话先检查做事会话最后的回复、总结及截图、日志和报告；证据覆盖检查项且与最终代码对得上时沿用（包括最终代码上跑过的测试），只补没有证据、覆盖不到或与代码不符的项。只能依赖自己看过的证据，报告写明哪些项沿用了做事会话的证据。只判用户看得到的行为：构建、重启、恢复、归档与提交失败写入报告，不改变验证结论；真人、真机、账号等无法完成的检查列为待确认。结果保存在 tmp，结束时回复目录和结论，由 Reporter 整理。Code Review 同样写报告并回复路径，不用旧写命令。

## 命令拒绝时的说明

Dispatcher 的 MCP 中继（`apps/dispatcher/src/agents/mcp-relay.ts`）在两种情形自己回工具调用：转给 Server 后 60 秒没回，回 `The operation timed out.`；Server 一次停机满 10 分钟，回 `ECONNREFUSED: Unable to connect. Is the computer able to access the url?`。两句都是 claude 自己在同样情形下给 Agent 的原文（没有中继时由 claude 计时、由连接被拒产生），中继照抄，只是计时搬到了中继里；文字留在中继的文件里、测试逐字钉住，不进 `@vibench/prompts`，因为它们是工具调用的应答，不是 Server 拼的消息。不要改写：改了就是改了 Agent 在这两种情形看到的话。

七个旧写接口在认证后、不读请求体，统一返回 410 `command_retired`，文字为「这条命令已停用，直接结束回合，Vibench 会整理这一回合的结果」。这是工具的命令响应，不作为用户消息写进时间线，文字留在 Server 的 HTTP 层，不在包里。

默认 Reporter 提示词要求交回报时直接运行一条以 CLI 绝对路径开头的命令，文件路径写全，参数按需引用；不用 shell 变量、赋值、分号、`&&`、管道、命令替换或包装命令。复合命令遭拒时改成这条直接命令再交，不请求许可，不放宽权限。

Reporter 的 reportUsage（`src/blocks/report-usage.ts`）按会话来源限制 development/review-report。能交 plan 的会话（没开 plan mode 的初始会话和新建会话，Server 的 `report-decision.ts` 的 `canSubmitPlan`；kb/plans/2026-11-11-plan-as-issue-data.md）额外列出 `[--plan <path>]`。回报命令与查用法的提示之间（前后各一个空行）接一段说明：**说明 = 用途补充 + 交 plan 规则**，两部分互不相干、按条件依次接上、用空格连接，按 `ReportHint`（`{ purpose, plan, planRoots? }`）拼（kb/plans/2026-11-12-agent-prompts-package/reporter-plan-rule.md）。文字以这几个常量为准，这里不抄原文：

- **交 plan 规则**（`PLAN_RULE`）：能交 plan 的会话都接同一条，不分用途。六项：这一回合写好或改好了一份 Markdown plan；回合结束时它已经可以请用户审阅；这一回合没改项目代码或配置；交 plan 的回合 development 为 none；只讨论、只提问、plan 没写完都不交；plan 文件只用 `--plan` 交，不再用 `--artifact` 交。不能交 plan 的会话（执行、Code Review、验证、合并会话，开着 plan mode 的会话）没有这条，也没有 `[--plan <path>]`。
- **plan 的目录例外**：能交 plan 且设备信息可用时，规则后列出本次实际允许的目录：设备的 `<Vibench 根目录>/issues/<本 Issue ID>/` 与 `<HOME>/.claude/plans/`。缺失的信息不猜测，根目录沿用设备的 HOME 回退规则；没有可用目录就不加这句。默认 Reporter 的「路径须在工作目录里」也注明 plan 按此规则例外。报告、证据、产物和总结不享有这些例外。
- **用途补充**，接在规则前面：
  - 设计会话：`DESIGN_FILES`，这一回合写或改的设计稿用 `--artifact` 交，按回复里列出的顺序，没有 `<html>`、`<head>` 的页面片段也算（免得片段被当成不该交的源码），development 为 none。它只讲设计稿，同一回合写的 plan 由规则管。设计会话总能交 plan，所以这句总和规则一起出现；代码不依赖这一点，不能交时只接这一句。
  - 规划会话，能交 plan 时：`PLANNING_PLAN_FILE`，要交的 plan 是首条消息让它写的那个文件。开着 plan mode 时什么都不接。
  - 其他会话：没有补充。

以后加用途只加一句补充，改规则只改 `PLAN_RULE`。提示词再清楚，Reporter 仍可能照「设计稿交产物」把 plan 也列进 `--artifact`，所以 Server 兜底拒收同一个文件既交成 plan 又交成产物的回报（422，说明 plan 只能作为 `--plan` 交，见 `kb/docs/server-api.md`「Reporter 回报的数据规则」），Reporter 按默认提示词的「If rejected…」改正重交。

自定义 Reporter 提示词引用 `{{reportUsage}}` 也能收到这些说明。回报命令还列出 `[--name <path>=<name>]...`，供 CLI 为文件指定显示名。回报命令里产物的标题写作 `[--title <title>]`；默认 Reporter 提示词要求产物提交带 `--title`：它是这次产物提交的名字，页面上是这一批的标题。末尾一句提示 Reporter 只有需要正文没点名的读命令时，才用 `<cli> skill` 查用法或 `<cli> --help` 查全部命令和选项。

Reporter 交上回报只表示暂存，响应为「已收下。Reporter 正常结束回合后生效；要改就再交一次，以最后一次为准。」普通会话调用回报接口返回 403 `not_reporter`；已经关闭或被替换的 Reporter 返回 409 `report_closed`。这几句同样是 Server 的 HTTP 响应，不在包里。

## Coordinator 发给 Router 的文字

`/broadcast_model` 只认发给 Router 的用户原文开头的小写命令，要求不能为空。按每条消息编号在该批拼入 `broadcastInstructions`，使用一次按需工具 `broadcast_models` 并等待本人在页面点击。普通批次、历史简报和工具清单不带用法。工具名兼作清单占位。旧会话如找不到该工具，先手动换一处会话即可。副本启用后，启动说明要求新 Worker 省略单次模型和权限覆盖。

用户要看一个文件（批准 plan 或设计稿、判断截图）时，Router 在同一回合用 `request_review` 请，不发问题。方案和未标类型文件用 LGTM 认可那一版。结果用已读，连同要用户看的项一起认可。需要等用户看完再合入或接着做时，保持 Task 未完成。同一次请看没有别的文件在等且 Task 仍在做时，已读叫醒 Router，其他时候随下一批一起读，不在回复里补一句确认。意见原样转给该处理的 Worker，搁置既不算认可也不再问。带 preference 时，需要审阅的方案和设计都通过、没有别的事等用户决定，Router 就在同一回合安排实施，即使用户只提到规划或设计。用户明确说先停在这里，或还在评估要不要做时，先不实施。发布、删除、花钱这类收不回来的事，动手前仍用 `ask_user`。例外只有一种：用户自己说过要发布，又给了这件事的 LGTM 或点了已读，别的也做完，就直接发，发完告诉他；没有东西请他看过的，发布前照旧先问。规则是 `coordinator/router.ts` 的 `APPROVAL`，工具说明在 `work-tools.ts`，Worker 一侧是 `submit_artifact` 的 `for_user`。

**怎么说一件事做完了**是 `coordinator/router.ts` 的 `CHANGE_REPORT`，单独一段，有没有验收页、还在不在验都一样：最多两句，写对用户有什么不同、发布没有、页的编号。没有人能验到而用户该知道的再加一句，只说没试过什么。提交号、查过什么和谁查的都不写，除非出了问题或用户问。

**没有要用户判断的，不为了结掉 Task 去找他**：写在讲独立检查的那一段里，交给 `verify` 或 `review` 检查，任务本身是检查的，它的 Worker 的报告就是认可。配置里没有独立检查角色的没有这一段。排在用户的 guidelines 前面，guidelines 写明接受实现者证据的照它的来。`set_task_status` 引错记录时的拒绝（`refusals.ts` 的 `invalid_approval`）说的是同一件事。

**请用户审阅的文字**在 `coordinator/reviews.ts`，只写事实：

- `reviewRequested`、`reviewWithdrawn`：两个工具的返回。用户会看到比点名更新的版本，或文件原来被搁置时写明。
- `reviewReminder`：结批后的 `review_reminder` 记录，按三种原因各写一句，最后请 Router 需要时调 `request_review`，否则照常继续（快照 `review-reminder.txt`）。旧的 `approval_reminder` 用 `approvalReminder` 读，不再产生。
- `NOT_OPENED`：Router 用 `list`、`read` 看文件时，交给用户看、他没打开过的写「not opened by the user」。打开过的、他对这一版给过 LGTM、点过已读或写过意见的、升级之前交的都不写：走查里两样写在一起，Worker 就把用户批准过的事又拿去问他。`OPENED`：`read` 的文件这一版他打开过，写「opened by the user」；升级之前交的不写。走查里只是少了上面那一句，Router 就答不出用户看过没有。
- `submittedReviewLines`：Worker 回合记录里，文件下面写要用户看什么，以及它已在等、被搁置或用户提过意见。
- `stillWaiting`、`submittedAfter`：用户的处理和回答后面各接一行 `[System: …]`，写明还有哪些文件和题在等用户、用户看过之后又交了哪一版。没有就不写。
- `reviewLine`、`reviewStateText`、`shelvedText`、`pointedSummary`：Status、列表、静默记录和单行摘要里的写法。

**验收页和方案页的文字**在 `coordinator/acceptance-page.ts`（规则见 [foundation/10](coordinator/foundation/10-components.md#验收页)）。两种页不同的地方是一张表 `PAGE_KINDS`，相同的上限在 `PAGE_LIMITS`，校验和说明读同一份：

- `pageGuides`：给 Worker 的写法，在 `workerAppend` 里，按行为给，不看 role 的名字。验收页的给不是只读、也不能建 Task 的，开了独立检查的再接一段：拿页和产品对，页写错了改了再交，做错了就报告。方案页的给不是只读、也不做独立检查的（`submitsPlanPages`），能建 Task 的也有；每份 spec 随方案一起交。兼收两种写法时，语言、裁图和不写 Task 号只交代一次。验收页按三十秒写，方案按一分钟写给没跟过工作的技术读者。
- 方案先对比效果。关键流程或架构画一张 PNG，核对现有名称，标明拟新增的名称，未命名的只说职责。纯文案或样式跳过。图用 `after.image` 放在相关选择上，已有必要配图或没有选择时用第一条可用的附加 `planned` 项。标题和说明也要讲清机制。修订沿用编号、保留未决项，对照上次请看的版本写变化。
- 批准过的方案页每一项都要交代，和 spec 矛盾就停下来问：两句都在验收页的写法里。
- `artifactParam.kind` 说明普通文件必填 `plan`、`result` 或 `other`，两种页省略。漏写、给页传了类型、`follows` 没指向本 Coordinator 的方案页版本，分别说明原因并退回。
- `pageFormatText`：两种文件的格式、样例和上限，在 `submit_artifact` 的说明末尾。它和 `PAGE_GUIDE` 都提醒验收页用 `follows` 指明依据的方案页版本。文件列表和记录带类型，验收页的记录还写明方案版本和用户是否批准。
- `pageRefused`、`pageSubmitted`：不收时逐条写明哪一项的哪一处要怎么改。收下时写各种结论有几项，用户提过意见的项不在新版里时点名。上一版里要用户看、他没有在页上提到也没给 LGTM 或点已读的项，新版里没有了或不再要他看，也点名一次，请 Worker 照原来的编号留着；用不上了可以不留，不拦提交。最后点名没打开看过的图和没出现过的原文。图到回合结束还没看，页上会标。原文只提醒交页的 Worker，自己的说明不用找出处，引文要对着原始输出核实，命令里提到这份页的文件名时输出不算。
- `planIncluded`：方案页收下时，写明 spec 和它引用的几个文件一起收了，没收进来的逐项列原因。
- `pageLines`：Worker 回合记录里，文件下面是整页的文字：开头、各项的编号、结论、标题和说明，图和原文只写有没有。最后一句只列出没打开看过的图，和用户在页上看到的一样。方案页最后多一行 spec 在设备上的路径。
- `notMentioned`、`listedNotDone`：用户提意见时列出要他看却没提到的项。LGTM 或已读后列出页上没做到的项，不再列没提到的项。
- `PAGE_REPORT`：给 Router，只讲和页有关的：提起之前怎么读这一页、写多了退回去改一次、什么时候请用户看。请用户看的两种情形：页上有要他判断的；他没批准过这件事的方案或设计，这一页是他第一次看到结果（2026-12-25 用户定的）。请了也照常标 `done`，不等他答。其余只在回复里给编号。怎么跟用户说是 `CHANGE_REPORT`。
- `PLAN_REPORT`：接在它后面。要批准的方案页都请用户看，没有要他判断的也请。允许解释过的技术名，单看标题和说明应能理解图里的机制，不清楚时请改一次。把批准的版本号和 spec 的路径交给实现的 Worker。

快照是 `packages/coordinator/test/messages/acceptance-page.txt`，写法在 `worker-words.txt`。改写法之后要让 claude 和 codex 各照着试写一遍，做法见[规划](../plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md)「试写的结果」。

`deckCoordinatorBackground` 在 Router 启动和 Worker 第一次输入时读取项目最近的 git 观测。非 git 项目在设备名之后追加以下说明。

> The project directory is not a git repository. Do not create a repository or use worktrees in it.

工作报告的系统说明在 `coordinator/router.ts` 和 `coordinator/worker.ts`。Router 交给 Worker 导出，升级前启动的 Worker 要换新。Worker 默认只用命令行导出的公开文件，不自己加标题。只有用户明确要求才导出完整版，外发这一份也要用户明确要求。逐字快照由 Coordinator 包的 `messages`、`in-project`、`worker-text`、`round-4-words` 测试覆盖。

`packages/prompts/src/coordinator/recap.ts` 提供 `/recap` 当批附文、工具说明、材料和拒绝文字。附文在原话后面，时间取请求时 Server 当地时间和偏移，另给上一次请求编号。Thread 和按编号 `read` 保留原话。换会话重试时当批仍有附文。历史简报略去单独的命令和生成过程，用户提到卡片时 Router 用 `read` 的 `id=/recap` 取最近写成的一张，按显示顺序编号。`get_recap_materials` 给对象现状、遗留问题和消息摘要，Router 按需 `read`，调 `write_recap` 交卡片，再用一句话结束。

`packages/prompts/src/coordinator/overview-card.ts` 提供 `/overview` 的当批附文、工具说明、材料、补写要求和回读文字。Router 用 `get_overview_materials` 读取最多 20000 字的材料，沿用上一张的工作线顺序，保留已完成工作线的位置，新线放最后。`write_overview` 收三段文本，首次有遗漏或重复时存稿并要求局部补写一次。用户提及时 Router 用 `read` 的 `id=/overview` 回读最新卡片及 Task 写时和现在的状态。

`preference.ts` 生成首次使用和文件错误的引导。两份都缺时，Router 先调 `initial_instructions`，只问一题，等用户选择保存、调整或仅本次使用。读取失败时先说明文件、行号和当前来源。`read_status` 在 Status 前列出非空 Guidelines 和 Preference（配置文件、临时改动、Router 设置、Worker 默认模型、各 role 的说明、模型和行为限制）。Guidelines 原文也在系统说明最后，优先于一般说明和工具描述。用户给这个 Coordinator 单独定的几条（`own-guidelines.ts`）接在它后面，带编号，写明和前面的 guidelines、说明或工具描述不同时照这几条做；`read_status` 和简报里也紧跟在 Guidelines 之后；一条都没有就什么都不多说。Worker 看不到它们。用户说了「以后都这样」才让 Router 加，用他的原话；只要这一次的不加；没说清只对这个 Coordinator 还是对全部时先问。项目文件的信任边界同项目里的 CLAUDE.md。需要独立模型时选列表中首个不同于实现者的可用模型。

Server 经 `@vibench/prompts` 的 `coordinator/issues.ts` 提供项目名、项目目录和设备名，说明 `#N` 是本项目里的 Vibench Issue。两种模式的 Router 和所有 Worker开新会话时分别把这段背景接在系统提示词和追加说明之后。换会话重新取，恢复沿用快照。旧会话不补背景，MCP 每次按当前工具表提供说明。`read_issue` 的说明提醒先读评论，返回的目录给出可直接传给 `read_issue_file` 的路径。两个工具都提醒 Router 把设备路径转给 Worker。超限时，`read_issue` 给出全部评论的路径和能放下的最新评论，属性和目录也过大时给整份 Issue 的路径。`read_issue_file` 对过大的文本、HTML 和图片给设备路径。措辞快照见 `packages/coordinator/test/messages/issue-read.txt`。

Router 和 Worker先读 Issue 和评论。判断本轮工作要收尾时，对每个做过或受影响的 Issue 用 `comment_issue` 交代做了什么、结果和停在哪里，未完成也要交代。时机由 Agent 判断，结束 Coordinator 不代写评论。发现新工作可直接用 `create_issue` 建本项目的 Issue，报出序号。只有 Worker 可附设备文件。新建不启动执行，也不自动带入当前 Coordinator。Issue 会话中命令行建草稿的约定另见上文。

`list_issues` 用 `status` 筛选 open、done、dropped。`read_issue` 给出状态、评论、关联工作和材料目录。`set_issue_state` 可直接修改本项目内的 Issue，未带入的也可以。关闭只撤排队，已启动的执行继续工作。工具提示见 `deckCoordinatorBackground`、`deckIssueToolText`、`deckIssueList` 和 `deckIssue`，逐字快照见 `packages/coordinator/test/messages/issue-write.txt` 和 `issue-read.txt`。

Deck 开工的首条 `user.message` 由 `composeDeckStart` 拼出。按标签顺序自动写一句 `Work on #12, #34.`，不带标题和描述。用户原文长度非零时再接两个换行和全部原文，包括首尾空白。无标签时只发原文。Thread 的 `deckStart` 按 UTF-16 记录自动句结束位置和原文起点，全文和截断预览共用，不能从用户写的编号反推标签。

`packages/coordinator` 发给它的 Router（主会话）的全部文字，都是 `@vibench/prompts` 第五组（`src/coordinator/`）的纯函数；Coordinator 包只取值、截断、给时间和 batch 标签的后缀。逐字快照在 `packages/coordinator/test/messages/`（在那个包里 `pnpm test test/messages.test.ts`，只有改措辞才在命令前加 `VIBENCH_UPDATE_SNAPSHOTS=1` 重录）。规则见 `kb/plans/coordinator/coordinator-loop.md`「Composer」。

`initial_instructions` 按 `ROUTER_AGENTS` 列出支持的主会话。配置示例用 `coordinator:`，旧键 `router:` 仍可读，工具 `set_preference` 仍收 `router`。仅文件可写 `context_limit`、`checks` 和 `quota_alerts`，范围和默认值见 `initial-instructions.txt`。`read_status` 的 Preference 末尾列出额度提醒的规则和用户写的要求，开头写明收到提醒才照做，每条只管对应的 Agent。

- **当回合提问**：Router 同一回合用 `ask_user` 的 `release` 原样放行 Worker 提的题，按 Worker 分组，每组最多 6 题，回复里省去题目。已有 Decision 或回答定了的，用 `cancel_question` 写明原因取消。没人提的才自己写。批次结束时仍待发的题列在一条 `proposal_reminder` 中，不会为同一批再次提醒（快照 `proposal-reminder.txt`）。即使用户可以晚些回答，或已暂停派发新工作，也照常提问。
- **用户取消问题**。一次确认写一条 `user_cancelled_questions`，由系统发给 Router，`expects` 为 `act`。只列用户选中的题号，附非空原因原文。Router 停止等这些答案，取消不批准选项，也不撤销 Task。忙时排队，空闲时唤醒。
- **Decision**：用户用自己的话明确做出、后续工作需要遵守的选择，由 Router 记下。来源有三种：聊天、与 Worker 直聊、答题时的整组补充（说了题目没问的事）。关联用户消息、带补充的那次回答或 Worker 可见的转述。聊天或补充改变了哪道题的答案，也关联那道题。Question 自己保留答案，用户在单道题里自己写的回答也算答案。只有答案改变或结束已有 Decision 时才新记一条，说明变化，关联题号和旧 Decision。`record_decision` 的 `links` 有题号或 `user.answer` 的 entry 时，还要有下面任一种，否则拒绝（`decision_answer`），提示里写明该关联什么：`D` 编号、`user.message` 的 entry、带整组补充（`content.note`）的 `user.answer` entry。程序不判断内容。系统提示词只在新会话生效，不改历史记录。
- **查用户的选择**：Router 把答案和题号交给需要它的 Worker。所有 Worker都能用 `list` 的 `questions` 列出本 Coordinator 的题，用 `read Q<n>` 看题目、选项、状态和答案。列表里答过的题在状态、替哪个 Worker 问的、题目之后写 `answer:`（选项名，自己写的回答取第一句，都截到一行）。那次回答有整组补充就写 `with a note`，有 Decision 关联它就写 `see D38, D40`。跳过的题只有后两样，其余状态的题都没有。`read Q<n>` 里，参与同一次提交的题（包括没答的）都带上整组补充 `groupNote`，有 Decision 关联时带 `decisions`。两处的编号只表示有关联，不说明是推翻还是引用。Status 里只列待发和待答的题，不写这些。Worker 能提题，放行和取消由 Router 决定。
- **用户的话原样**：Thread 上用户的话进 batch 时不改写、不截断、不裁剪首尾空白，`{{…}}`、`$&` 照原样（`packages/prompts/test/verbatim.property.test.ts` 守着）。到点的提醒也保留全文。Router 换会话时，仅简报中的历史用户消息和 Router 回复超过 1000 字节或 20 行才折叠。`foldText` 留开头两行（最多 200 字节）和结尾（最多 600 字节、10 行），避开附件路径，中间用 `[… N chars omitted …]` 标出省略的码点数。回答按每题的用户原文和整组补充分开折叠，题目与选项保留。可截断的长内容（例如 Router 的回复）超过上限（默认 6000 个码点）时留开头四分之一和结尾，中间写明省略了多少字（`chars`）。
- **entry 引用**用 `E:129`，`#129` 留给 Issue。历史调用在列表、回读、换会话简报和重试清单中展示时，只转换 `record_decision.links`、`set_task_status.approval_entry`、`read.id` 和 `list.before` 的旧引用。重试仍发送已保存的批次原文。
- **batch 正文边界**：建批时在所有已渲染的正文中检查标签，选择正文中没有的标签名。Router 回读已入批的 Worker 回合时按实际入批条目的顺序和头部核对边界。第一条记录的头部决定整批按旧编号 `#n` 还是新编号 `E:n` 定位，正文中出现同号的 Issue 不影响判断。旧批的正文若无法唯一定位，`read E:n` 在 `reply` 段原样给出 Thread 保存的完整回复。历史批次的截断结果和 Task 附注只能从可定位的留存正文中恢复。
- **`origin` 只标在送给会话的输入上**：Thread 上的 entry 不标 `origin`，每条自己记着谁说的（`from`）。发给 Router 会话的 batch（含重试时的全文）经会话包送出，输入标 `origin: 'coordinator_batch'`（`packages/coordinator/src/control/router-harness.ts` 的 `send`）。

| 场景 | 发出的内容 | 入口 | 测试 |
|---|---|---|---|
| 标注这道题 | 提交时逐题接在答案后。「不该问我」请 Router 按这次的选择处理同类题并说明结果，开 autopilot 仍走 `ask_user`。发布、花钱、删除、以用户名义说话和用户指定的事继续问。每条本题偏好以 `They also noted for the deputy: ` 引出原文。原因、评价和补标不发。 | `questionAnswersText` | `deputy-data.test.ts` |
| 一组 Question 的回答 | 同一次提交写一条 batch entry，每题一段，带短 ID、所选项和用户原文。跳过的题写 `(No answer provided)`。整组补充 `note` 全为空白时省略，否则在最后一题后空一行，写 `Group note:`，下一行接补充原文。逐题文字和整组补充的正文都保留首尾空白、换行及全文。`list entries`、Status 和简报的单行摘要在逐题答案后附上整组补充的首句，整行最多 160 个 Unicode 码点，超长时以 `…` 收尾。Router 换会话时，简报里的历史回答还在题号后带上题目，压成一行时每个题目最多占 80 个码点，例如 `Q18 · 何时发布桌面版？ · 现在发布`。历史题目找不到时仍显示题号和答案 | `questionAnswersText`、`questionAnswersSummary` | `group-answer.txt`、`brief.test.ts` |
| Router 的会话开始 | 做什么由用户定，Router 定派给谁、先后和记录什么。两种模式都按 `open_worker` 的 role 说明选人。方案已定或用户说清结果的一处小改可直接实现。用户要求设计时先开 `design`，要求分析或规划时先开 `plan`，其余未定的改动要求和 bug 先交 `plan`。用户要求的设计或规划、需要用户选择的方案都先请用户确认，其余继续。方案拆成多个 Task 时由 `plan` 建，只有一个时 Router 自己建。没定下来的工作，Router 只交给 Worker 用户原话（用 `quote` 引用，不抄写也不改写）、带出处的事实、已定的限制和安排其他工作需要知道的事。新工作开新 Worker 时用 `new_task_title` 和 `new_task_content` 一次建好 Task。同一批里先派活，再在同一步标完成、记决定。第一轮写 Status 和第一次派活放在同一步。用户的回答也用 `quote` 转给要用它的 Worker。猜测不写进 Task、给 Worker 的话或 Status。用户问到时才说，并标明是猜测。只在用户要截图时才在 Task 里要求截图。做完的 Task 先当自己没跟过，读一遍它的验收页，写多了就退回改一次，再用一两句告诉用户。要批准的规划都请用户看它的方案页，批准后把批准的版本号和 spec 的路径交给实现的 Worker。告诉用户规划或设计稿已写好，或请用户审阅文件时，给出 Artifact 编号。Worker 只给了路径就先让它提交。系统提示词说明如何按 Task 派活、验证、处理返工和归档（结果符合预期才归档，常规开发由 Router 在测试通过后判断，用户要求开的 Worker 留到用户认可结果，做规划或出建议的可以多留一阵），怎样在同一回合照工具回执做下一步，以及 batch 的格式和回合回复的语言。只连 Coordinator 的 MCP。10b（B5）加一段：被提醒某个 Worker 停滞或单轮过长时先看它多久没有输出、在做哪一步，再定接着等、给它发话、判断它卡住了就打断（G4）、问用户还是归档，只凭一次提醒不归档（回合里的长命令可以一直没有输出）；`waiting_system` 的 Worker 在等设备、或回合记录写着 `Waiting until` 某个时间时会自己接着做，不换掉它；回合记录写着 `Needs attention`（额度的手动等待）的不会自己接着做，按那里写的原因处理或问用户（两个词和回合记录共用 `worker.ts` 的 `MANUAL_WAIT`、`TIMED_WAIT`）；只有 Worker 手上没有未完成的 Task，Router 才收到普通空闲提醒，每段一次。Router 和用户都不再需要它就归档。整批只有系统记录时只说对用户有什么变化，没有变化时一句即可；没人在工作而 Task 没做完时开下一个 Task 要的 Worker，或者把在等用户的事提成 Question；要等外面的事（CI、部署、某个时间点）用 `set_reminder`、在那句话里写明等什么，等用户提 Question，不只在回复里说等。收到 Task 的检查时逐个看列出来的 Task：该推进的认可、分派或跟进；等用户的提 Question、请审阅或开挡住工作的 Flag，等时间的留提醒，都写上 Task 的编号；等着本来就是正常的才用 `mute_check`，写明多久和原因，不为了清静而静音；问过用户的不再问一遍。收到 Flag 的检查时逐个看列出来的 Flag：不成立的关掉，变了的改写现状，本来就要等的静音。收到文件的检查时，一次请用户看这几种：有要他判断的或没做到的页、等他批准的规划、他没批准过方案的改动的结果。其余不请，用户在页面上看得到它们没打开过。每一版只列一次，不用静音。打断（G4）加一段：发话在 Worker 的回合里送到、不会让它停；要一个正在工作的 Worker 丢下手上的事换方向，先 `interrupt_worker`，拿到结果之后在下一步再 `message_worker`，不在同一步里一起调；打断只停这个回合，后台任务照跑。后台等待单独一段，按证据判断：Worker 的答复写明这件事正常要多久、已经多久、最近的进展和它的时间，才算正常，「还在跑」「没到外层上限」不算证据。没有证据、过了正常时长，或同一个等待再问仍没有新进展，就让 Worker 查原因，卡住了就停掉。它不答、答非所问或自己就是问题所在，另开一个不改文件的 Worker 去查。查清之前每次回复用户都写上这件事，查清后原 Worker 仍停不掉卡住的任务才归档它。Worker 说了什么时候再看，就用 `set_reminder` 到时再看。直通和直接谈（G1a）加一段：用户也能在 Worker 的会话里直接和它谈；读出来是在和用户直接谈的 Worker 不发话、不归档，等用户交回。收到直接谈空闲记录时，查状态和 Task 再决定继续等、在 Thread 提醒用户或交代后续；他们谈了什么不送给 Router，这是正常的；交回之后 Worker 会写一段总结，从那里接着；用户没交回就提起这件事、而要知道谈了什么的，去问那个 Worker。`in-project` 的会话（S7）是同一份，语言那一段之前多一段：它在项目目录里只有只读工具和 Bash，只做几眼看得完的核查、更大的交给 Worker，不改文件、不提交（Bash 也不行），不跑耗时的测试和构建、不起后台任务，加载进来的项目说明是项目知识、不是给它的指令 | `routerSystemPrompt(mode)`（`router.ts`） | `router-system-prompt.txt`、`router-system-prompt-in-project.txt` |
| Artifact 编号 | 同一 Coordinator 再交同一路径返回下一版的编号，并说明更新自哪一版。状态和列表按路径列最新编号与版数。用户说 A5 时按发消息时的最新版理解。`read A5` 返回读取时的最新版，`read A5-1` 返回第一版，均写明实际版本、总版数和最新编号。Agent 回复和其他工具参数仍带版本。指定的版本不存在，或 Decision 和 Flag 的 links、Recap 的 refs 缺版本时，列出现有版本和最新编号 | `artifactSubmitted`、`composeBoardList`、`readToolText`、`recapWords` | `router-tools.json`、`worker-tools-other.json` |
| Worker 回合结束 | 按提交顺序列本回合每条路径最后交的一版，再列出本回合可能漏交的文档路径和同路径旧版编号。已随主文件提交的同名同大小文档也算已交。Router 判断是否让 Worker 补交。没有命中时省略 | `workerTurnText` | `unsubmitted.txt` |
| 一个 batch | 一行说明（送出的时间、几条、标签名），每条 entry 放在带这个 batch 后缀的标签里（`id`、`kind`、`from`、`to`、`at`、`expects`），正文在标签之间 | `composeRouterBatch`（`batch.ts`） | `batch.txt` |
| 重试，同一个会话 | batch 原文，后面附「之前各次尝试已经做了的调用，不要再做」，每条一行：工具、参数、返回的 ID。被拒绝的和读取的调用不列，`in-project` 的内置工具调用（Read、Bash 等）也不列。之前有一次尝试送进过 `in-project` 的会话时，后面再加一句：之前的尝试里可能已经跑过命令，先看现在的状态（没有调用时只有这一句；不说可以照原样再跑） | `composeDoneCalls(calls, ranCommands)`（`batch.ts`） | `retry-same-session.txt` |
| 重试，换一个会话 | 前面先放 Router 的简报（下一行，Thread 截在这个 batch 的第一条之前，重试几次都是这个截面），再是上一行的全部。Router 换会话都走这一种：重试、context 用过生效的 `contextLimit`、用户要求换（10a） | `routerBrief`（`composer/brief.ts`）+ 上两行 | `retry-new-session.txt` |
| 设备重启过 | 一句事实：设备什么时间重启过，那之前的进程都没了，那之前量的负载、内存、磁盘读数已过时。不加指示。接在上面三种内容的最后，重启后发给这个 Router 的第一个 batch 带，它重试几次都带，之后的 batch 不带。只在那次尝试的全文里，存下来的 batch 原文不含它。只比设备在 hello 里报的开机编号（`boot.id`），不比时间；时间照设备自己的时钟写。睡眠唤醒、断线重连、只重启 Dispatcher 或 Server 时编号不变，旧 Dispatcher 不报编号，都不说。设备不在线时写好、还没送出的 batch，在设备重连报到时补上这一句；已经送出的不改，由下一个 batch 说 | `deviceRestarted`（`batch.ts`）；`withRestart`（`composer/attempt.ts`）、`deviceConnected`（`control/delivery.ts`） | `device-restarted.txt`、`device-restart.test.ts`、`device-restart.property.test.ts` |
| 换了一条会话的 Router 的第一条输入（简报，10a） | 每节以 `## 名称` 开头，和 `read_status`、Worker 简报相同。开场说明后依次是非空 Guidelines、Preference（配置文件、临时改动、role 名和说明）、Status（Title、Goal、Summary、Next 各一行，接最近 20 条 Decision 的全文和信息板）和这个 batch 之前的 Thread。简报不列设备模型，配置重新加载只记一行。记录以序号开头，来源写 `USER`、`USER to @名字`、`@名字`、`SYSTEM` 或 `ROUTER`，多行正文每行缩进两格。Router 调用直接写 `工具(参数)`，新编号接 `→ T12`，拒绝接 `rejected`。略去 `set_task_status`、`read`、`read_status`、`list`、`initial_instructions`，保留 `write_status`。连续内置调用合并。Worker 的调用、`worker_idle`、只给用户看的记录和作废的话不放。最近若干条（`briefRecentEntries`，默认 30）、用户消息和回答、有完整上下文的 Worker 回复优先保留正文。Worker 回复只附异常结果、错误、额度限制和未提交的文档。其他记录压成一行，缩短时以 ` …` 结尾，可用 `read E:n` 回读。超过预算（`briefBudgetChars`，默认 4 万码点）时先删较早的 Router 工具调用（含合并的内置调用），再删其他较早的单行记录。依次压成一行的有完整上下文 Worker 较早的回复、最近记录中的非用户记录（暂留最新一段全文，含用户记录在内合计不超过扣除 Status 后预算的一半）、较早的用户消息和回答。仍超时，先压暂留的非用户记录，再删非用户记录，再压最近的用户消息和回答，最后才删用户记录。省略时标明条数、编号有空缺、可用 `list` 查。每步从最早的开始，够用即停，Status 不动。后面接 batch 和已经做了的调用（上一行） | `composeBrief`、`routerBriefHead`、`routerBriefHistoryTitle`、`threadEntry`（`thread.ts`）、`briefBuiltinLine`、`briefOmitted`（`brief.ts`） | `brief-router.txt` |
| 工具的说明 | 基础和工作层工具的说明，参数的 JSON Schema 由 zod 生成。`open_worker` 列出会话开始时的 role、模型和限制，变更以 `read_status` 为准。**设备上能用 Pi 时**，它的 `agent`、`model` 的说明换成提到 Pi 的（用户没说 Pi 的型号，哪怕 Router 自己和别的 Worker 都用 Pi，也是 Claude Code、Codex 或 Antigravity 的），`initial_instructions` 的配置说明多几句写法，`read_status`、`initial_instructions` 和拒绝消息里的模型列表多一行 Pi，写明只有用户或配置点名才用、Pi 用自己的登录，其他 Agent 的额度提醒只有明说时才限制它。列每个系列最新的，最多 40 个；没装或没登录时一个字也不多。`ask_user` 一次放行或新写 1 至 6 题，`questions` 和 `release` 二选一，`for_worker` 仅用于整组新题。新写和提的题里写了设备上的绝对路径（工作目录、用户主目录之下，或 `~/`）时，照常收下，返回里提醒用户在答题面板里打不开它。对 Router 说先让 Worker 交成 Artifact，再取消仍待答的题，用带版本的编号代替路径重新问；对 Worker 说在这一回合交（`devicePathReminder`，快照 `question-device-paths.txt`） | `ROUTER_TOOL_TEXT`（`tools.ts`）、`openRoleHelp`、`workToolsText`（`work-tools.ts`）、`modelList`、`initialInstructions`（`preference.ts`） | `router-tools.json`、`pi-words.txt`、`pi-many-models.txt` |
| `open_worker` 给 Pi 的模型用不了 | 写明原因和该怎么写。没带 `pi/` 又不是完整写法的名字，哪怕这个 role 平时用 Pi 也拒绝，并给出两种写法：用户说了 Pi 就写 `pi/…`，只说了型号就写 `agent`。写明的供应商用不了时，提醒换一家花的是另一个账号的钱，先问用户 | `workRefusalText`（`refusals.ts`） | `pi-refusals.txt` |
| 按编号引用原话 | Router 的 `open_worker`、`message_worker`、`create_task` 用 `quote` 给条目编号。`open_worker` 的 `quote` 引到消息里，`new_task_quote` 引到新 Task 正文里。Server 把原文接在正文后面，每条之间空一行，开头写谁说的和编号：`User (E:12): …`、`Worker guide (E:15): …`。能引用本 Coordinator 里用户的话、回答（带题目）和 Worker 的回复，别的拒绝并写原因，看不到的和不存在的答得一样。原文一字不改、不截断，附件换成设备上的路径。引用了条目时正文可以留空。存下来的调用是展开后的正文，换会话和界面照平常的调用读 | `withQuotes`（`quotes.ts`）；`not_found`、`not_quotable`（`refusals.ts`） | `one-call.test.ts`、`quote.property.test.ts`、`verbatim.property.test.ts` |
| 工具的返回 | 写了 Status 的哪几段、记下的 Decision 的 ID、Status 全文、列表与记录。`list entries` 和 `read_status` 的最近记录共用简报的单行写法，保留所有调用，开头说明来源和 `E:12` 的用法。Status（`read_status`、Router 简报和有完整上下文的 Worker 简报里都是同一份）列最近 20 条 Decision，旧的在前，每条放 `chose` 的全文、不放 `why`，第二行起缩进两格，所以顶格的 `D<编号>` 一定是新的一条。更早的只写还有几条，用 `list decisions` 看，那里每条仍只有第一句。Status 保留全部未完成 Task，done 和 dropped 合计按状态变更时间取最新 20 个，同时间编号大的在前。超出时给出总数，`list tasks` 仍可看全部。Router 回读已入批的 Worker 回合时使用留存批次中的正文。`read_status` 的 Task 行和 `read T<n>` 按当前状态提示认可之后结束过的实施回合 | `composeStatusWritten`、`composeDecisionRecorded`、`composeRouterList`、`composeRouterRecord`、`threadEntry`、`taskApprovalWarning` | `tool-replies*.txt`、`recent-decisions.txt`、`worker-duplicate-name.txt` |
| 找之前说过的事（Router 和有完整上下文的 Worker，T33） | `search` 的返回以命中总数和各人的条数开头，只有条目的行以数字开头。命中的行写时间、谁、命中处前后约 120 个码点；操作写成 `工具(文字) → 编号`。带 `context` 时命中的行前有 `> `，不相连的两段之间一行 `--`，其余行和 `list entries` 同一种写法。最多 60 行，总长不超过长内容的截断上限，放不下就少给几条并写明接着取的 `before`。`project` 先列每个 Coordinator 有几条，再从本 Coordinator 开始各给最近三条。读别的 Coordinator 时开头写明是谁的 Thread、编号要带 `coordinator`。给有完整上下文的 Worker 的说明不说「ROUTER is you」 | `composeSearch`、`composeProjectSearch`（`search.ts`）、`threadKey`、`fromCoordinator`（`thread.ts`） | `looking-back.txt`、`worker-tools-guide.json` |
| 同项目的别的 Coordinator（名单） | `list` 的 `coordinators` 给 Router 和所有 Worker：别的开着的每个一行，写 ID、标题、目标（压成一行，最多 160 个码点）、正在做的 Task（最多五个，写明谁在做）、最近动静和有什么在等用户（没回答的 Question、等审阅的文件、现在能处理的 Flag、停下来等人的 Router）。不含自己，最近有动静的在前。`archived` 时接上最近结束的 20 个，只写目标和结束时间。开头一句说明 Task 编号是对方的。`read` 一个 Coordinator 的 ID 返回它的 Status、没完成的 Task、在干活或手上有没完成 Task 的 Worker 和它们的 worktree，只给 Router 和有完整上下文的 Worker，别的 Worker 被拒绝并让它去问 Router。deputy 判题期间两样都拿不到，因为内容是现在的。「最近动静」只算 Router 看得到的条目，不算系统记录，所以接管期间的私聊和定时检查都不会改它。Router 的系统提示词有一句说可以用它看 | `composeRoster`、`userWaitsText`（`roster.ts`）、`composeToolRejection` 的 `coordinator_record` | `looking-back.txt`、`rejections.txt`、`router-system-prompt.txt`、`router-tools.json`、`roster.test.ts`、`direct-leak.test.ts` |
| 自己的 guidelines（API 201） | 用户在设置里改了，给一条 `info`，不叫醒 Router，随下一批一起给，整条不截断：改完后的整个列表，写明从现在起照它做、代替以前的列表、和配置文件不同时也照它，已经派出去的不追改。去掉最后一条时说现在一条都没有。简报里只说改过，列表在上面。`set_preference` 的 `guideline` 返回同一个列表，要它在回复里说加、改或去掉了什么；拒绝时写明有几条、差在哪里 | `guidelinesChangedText`、`ownGuidelinesResult`、`guidelineRefusalText`、`ownGuidelinesPrompt`（`own-guidelines.ts`） | `own-guidelines.txt` |
| autopilot（API 232） | Router 始终知道在哪里切换和只有用户能切换。开着时所有要用户定的都走 `ask_user` 并带推荐项，代定和自己定的都不写 Decision。少问我等用户决定代价大的事，开发不问把开发工作做完，推到底时线上操作先备份、演练、写退回办法再问。花钱、永久删除、用用户名义说话和用户点名保留的事始终等用户。换档用 `autopilot_switched` 发新规则。 |
| 代答与开工 | `question_decided` 写出代定、留下和退回补充的题。补齐后用 `again` 重问。开发不问以上 `request_review` 的方案、设计稿由 deputy 先看，`file_reviewed` 列出要用 `ask_user` 的 `from_review` 问的项，其余立即开工，Task 仍为 submitted。自动休息结束有进展才交 `autopilot_report` 清单，Router 依次说没把握的、线上操作和退回办法、先开工的、其他代定的。 |
| 配置与模型 | `set_preference` 返回改动和丢弃项，重新加载通知列出丢弃项，两者都带 Guidelines 和详细 Preference。只改一条自己的 guideline 时只返回那个列表。`read_status` 和 `initial_instructions`按 Agent 列出模型和 effort，未知写 `unknown`，不可用写 `unavailable` | `preferenceResult`、`preferenceChanged`、`roleList`、`modelList`（`preference.ts`） | `preference-wiring.test.ts`、`thread.property.test.ts` |
| 别名跟随新的模型目录 | `models_changed`，供 Router 参考。每个指向变了的别名一行：现在指向哪个、原来是哪个（原来用不了写 `not usable`）。每个不能再用的项一行：原因，原来用着它的 Router、Worker 默认或 role 现在用哪一项，只作备选的不列谁。最后一句说明只影响新开的 Worker 和 Router 的下一条会话，换会话的简报里省略这句 | `modelsChanged`（`preference.ts`） | `models-changed.txt` |
| 工具调用被拒绝 | 为什么：没有这个 Coordinator、已结束、会话已被换掉、没有这个工具、参数不对（逐项）、第一次写 Status 缺了哪几段、什么都没给、第一次之后又给标题、ID 不存在、工具出错 | `composeToolRejection` | `rejections.txt` |
| 静音检查 | `mute_check` 说明什么时候该静音、什么会让它提前结束。成功返回静音到什么时候，要的时长超过上限时写明用的是上限；`minutes` 填 0 返回重新开始检查。Task 或 Flag 已经结束时拒绝，写明什么都没静音。Router 读 Task 和 Flag 时，静音没到期就带上到什么时候和原因。`open_flag`、`update_flag` 要开挡住工作的 Flag 而 `links` 里没有 Task 时拒绝，说明写哪里、不挡 Task 就把 `blocking` 设成 false | `ROUTER_TOOL_TEXT`、`muteCheckReceipt`、`composeToolRejection`、`refusals.ts` 的 `flag_task` | `router-tools.json` |
| Router 的提醒（10b） | `set_reminder` 说明到点会叫醒 Router，成功返回短 ID 和原定时间。`cancel_reminder` 成功返回短 ID，拒绝时区分不存在、已触发、已取消。Router 的 `list reminders`、`read_status` 和简报的 Status 按到点时间显示待触发的提醒。每条给短 ID、原定时间和原文。Status 只在有待触发的提醒时显示这段。`read R<n>` 可读任意状态。到点的提醒合成一条 `reminder_due` 并写出每条的短 ID、原定时间和原文；batch、`read E:序号` 和简报的整条记录都保留每条提醒的全文（Coordinator 包 `composer/batch.ts` 的 `entryBody`） | `ROUTER_TOOL_TEXT`、`readToolText`、`reminderSetText`、`reminderCancelledText`、`composeToolRejection`、`composeReminderList`、`reminderDueText` | `router-tools.json`、`reminder-tools.txt`、`clock-records.txt` |
| 谁在等 Flag | `open_flag` 和 `update_flag` 用 `can_act_now` 说用户能不能动手，在 `impact` 写放着会怎样。等修复或外部事件时填 false，能动手时带最新步骤改成 true。不按急不急或有没有 Task 在等来定。工具返回会提醒漏说的两种情况。 |
| 用户搁置 Flag | 附言之后说明用户搁置了哪个 Flag、哪些 Task 仍在等它。没有附言跟下一批送。Router 继续做不依赖它的事，到附言约定的时间或条件满足再叫用户。取消已读的搁置另记一条。列表、Status、检查和派活的返回都说明哪些任务仍受阻。 |
| 用户报告 Flag 已处理 | 系统提示词接在「用户或 Worker 确认做完了就关 Flag」后面：报告的意思是要做的都做了、没有不对的，除非附言另说；照附言做。查得到的自己看或请 Worker 查，同一回合调 `update_flag` 并带 `checking`。只有用户看得到、听得到或在别处做的验证不了，附言说先验证也一样：以他的报告为结果，当场关掉，回复里说明哪部分是照他说的，不请他确认，也不问结果。还有用户要做的，把影响和现状改成那些，这会重新找他。`checking` 的说明写明知道结果之前每次更新都要带，不用在只有用户看得到的事上。没有报告过的带 `checking` 被拒绝。Router 和 Worker 列出 Flag 时，读到过报告的多写 `reported as handled by the user` 或 `reported as handled, being verified`，单条读取给 `reported`；报告还在排队的不写。`flag_reminder` 写明哪几个 Flag 报告了却没处理、可以怎么处理、不处理会重新找用户 | `routerSystemPrompt`、`ROUTER_TOOL_TEXT`、`refusals.ts` 的 `flag_not_reported`、`flags.ts` 的 `handledLabel`、`reportedText`、`flagReminder` | `router-system-prompt.txt`、`router-tools.json`、`flag-handled.txt` |
| 时钟的系统记录（10b） | 只陈述事实，不给建议（怎么做在系统提示词里，B5）。`task_check`、`flag_check` 和 `file_check` 例外：末尾写着怎么处理，前两种还写 `mute_check` 怎么用，这是用户定的（E:5466、E:5015）。多久由 Coordinator 包拿记录的时间减 `since` 算好传进来，写成整分钟、过一小时写几小时几分。`worker_stalled`：哪道线、多久（太久没有输出写「no output for」；这一轮太久写「has been running for」，不说停了；以前记下的、只剩后台任务的写明，现在不再记这种）、第几次提醒（第二次起）、第几条会话、最近一次输出的时间、在做哪一步（接管期间省略，交回后工具摘要仍提及私聊附件名时也省略）、用掉的 token（估的或读不出写 `unknown`）、手上没做完的 Task。`worker_wait_check`：让哪个 Worker 检查后台任务、第几次、最老的任务跑了多久、第几条会话、手上的 Task 和各个任务。它是 `info`，不叫醒 Router，随下一批一起给。`conversation_idle`：哪个 Worker 被接管后在等用户、从何时起、等了多久、手上有哪些 Task。`worker_idle` 说明空闲多久、从什么时候开始。手上没有未完成的 Task 时记 `act`，叫醒 Router。还有 Task 时只在 Thread 显示，批次、简报和工具都不给 Router 这条记录。`quiet`：没有人在工作或等待、没有 `open` 的 Question、没有提醒、也没有在路上的，而还有 Task 没做完；第几次（第二次起，说上一次之后什么都没动）、没做完的 Task 和状态、各个 `active` 的 Worker 和 state。`task_check`：每个没人在做的 Task 一行，写编号、状态、为什么算没人在做（哪个 Worker 空闲、出错停下、在等后台任务而没应系统的检查；没有在用的 Worker；没分派过，依赖都做完了也写上）、多久、以前提过几次。`flag_check`：每个该看一眼的 Flag 一行，写编号、开了多久、多久没更新（从没更新过的写明）、它写明的 Task 是不是都结束了（列出各个 Task 和状态）。这两种检查里，静音过的项还写明累计静音次数和上次原因，提醒 Router 再静音前先核实原因是否仍成立。只数本条记录之前成功的静音，取消静音不算。`file_check`：每个用户没打开过、也没人请他看的文件一行，写编号、哪种文件、交它时的 Task 和现在的状态、有几项要用户判断（验收页没有也写明）、没做到和没验到几项、用户处理过的旧版、交了多久；末尾说该让用户看的用 `request_review`，每个文件只列一次。满两天的时长写几天。换会话时简报的历史不带这三种，清单以当时为准。`worker_stalled` 在回合里的（不是只剩后台任务的）末尾多一句它的回合可以用 `interrupt_worker` 打断（G4，spec 指定加在这里；这几种记录里只有这一句说的是现在能做什么，不只是事实）。Router 的 `list workers` 和 `read <名字>` 对停滞的 Worker 写 `stalled: no output since …`，只剩后台任务时从回合结束就写 `waiting for background tasks since …`。这两处读取、Worker 回合记录、停滞提醒和等待检查都列出后台任务的描述、从启动算起的时长和开始时间。前台超时转入的另作说明，主动放后台或缺少启动事件的不标。最多列五条，余下报数量。后台命令各多两行：`Command:` 是命令的第一行，`Output:` 是输出文件最后一次变长在多久以前（`last … ago`）、启动以来没有（`none since start`）或不知道（`unknown`，还没看过或文件找不到），后面跟文件路径。接管期间或收过私聊附件时只留时间、超时标记和输出情况，描述、命令、路径都省略，旧记录没有详情时沿用原文。`list workers` 和 `read <名字>` 还给每个有进程采样的 Worker 一行 `Process:`（进程号、进程数、CPU、内存、多久以前采的），没有采样就不写，`read_status` 不带这一行。回合中过总时长线另在列表写 `turn running since …`，单条读取给 `longTurnSince` | `workerStalledText`、`workerWaitCheckText`、`workerIdleText`、`conversationIdleText`、`quietText`、`taskCheckText`、`flagCheckText`、`fileCheckText`、`spanText`（`clocks.ts`）；`composer/clocks.ts` 的 `clockRecordText` 接进 `entryText` | `clock-records.txt` |
| 额度用完后自动换模型 | 新会话的首条输入沿用 `coordinator_batch`，含简报、已生效的工具调用和原请求，图片随原请求送一次。切换记录不叫醒 Router。按编号读时说明上个模型用尽额度，另一模型接手了同一请求。 |
| 额度提醒（API 189） | 三种，都是 `info`，不叫醒 Router，随下一批一起给，整条不截断。`quota_alert`：哪个 Agent 的哪一种 7 天额度、还剩多少、用户的线、什么时候重置；说明只管该 Agent 的 Worker（Claude 只管订阅，Codex 提醒另列共用同一 ChatGPT 套餐的例外），规则里没写 Agent 的模型名指这家。若规则挡住用户点名的模型，当轮调 `ask_user`，不自行等到重置。再开 Worker 之前照用户的要求办，改设置之前先把原来的值和改成什么写进 Status；最后是用户写的 `instructions`，逐字不改。`quota_recovered`：哪种额度恢复了、哪一条提醒（`E:n`）的要求不再适用，别的提醒仍然有效。`quota_alerts_switched`：只有关掉时还有提醒没恢复才给，列出不再适用的各条。后两种都让它照 Status 只改回为那次提醒改的，并写明不要用 `reload`：会连别的临时设置一起丢掉。这几种和 `task_check` 一样写了怎么做，是用户批准的方案（`kb/plans/2026-12-23-quota-alert.md`） | `quotaAlertText`、`quotaRecoveredText`、`quotaAlertsOffText`（`clocks.ts`） | `clock-records.txt` |
| worktree（API 204） | Router 的系统提示词和 Worker 的常驻说明各有一段：默认用 `create_worktree` 新建、`use_worktree` 登记使用。换仓库用 `repo` 指明同设备上的绝对路径，项目不是 Git 仓库时必须给。只有用户或 Router 明确指定或允许这次直接用 Git，能写的 Worker 才可用 `git worktree add`。Router 转达已有授权时说清仓库，不必再问。直接创建不会自动登记或回收。Router 归档 Worker，已合入且干净的约 1 小时后系统回收，不再要的才用 `remove_worktree`。会话开在 worktree 里的 Worker 另有一段：路径、分支、从哪条分支开出来；在这条分支上提交、不换分支；项目目录在哪，只在 Task 或 Router 说要合并时改它；没进 git 的文件不在里面；删掉时只有 `tmp/` 存回项目。`create_worktree`、`use_worktree` 给 Worker 的返回带同样的几条。拒绝时写明是谁建的、谁在用、下一步调什么。删除等了 45 秒还没答复时提示用 `list` 查看，设备断线或最终超时时提示用同名再删一次。三种系统记录只陈述事实，`worktree_idle` 例外，末尾写着怎么处理：合入、问用户或删掉 | `worktreeAppend`、`WORKTREE_TOOLS`、`WORKTREE_GUIDANCE`、`worktreeToolText`、`worktreeRefusalText`、`worktreeRecycledText`、`worktreeIdleText`、`worktreeRestoreFailedText`（`worktree.ts`） | `worktree-prompts.txt`、`worktree-tools-worker.json`、`worktree-records.txt`、`router-tools.json` |
| 用户直接对 Worker 说的话（G1a） | 开头 `@名字` 或 `to` 给的话原样送给那个 Worker（不带 `origin`），Thread 上是给 Router 参考的 `user.message`，回合照常叫醒 Router、指回这句话。在会话里说话时，未接管的同样给 Router 参考，Router 把它当用户补充，不要复述。接管时原话私密，自动取消它的待发题和替它问的待答题。接管期间列表和读取标 `taken over by the user`，Router 发话、打断、归档均拒绝 `worker_taken_over`。只有会话发话引起的正常或被打断回合也隐藏。混合回合注明用户发过私密消息，省略原话和编号。Worker 有更早的输入等着交付时，Router 向它发话会收到 `worker_input_pending`，请它等 Worker 下次有更新再决定是否重发 | `DIRECT_TALK_TEXT`、`questionsCancelledText`、`QUESTIONS_CANCELLED_REASON`、`USER_TALKED_TEXT`（`direct.ts`）；`workRefusalText`、`routerSystemPrompt` | `worker-failure-words.txt`、`direct-talk.txt`、`router-system-prompt*.txt` |
| 重新启用（G3） | 用户重新启用归档 Worker 时，`worker_reactivated` 进入下一个 batch 供 Router 参考，只带 Worker 名字 | `workerReactivatedText`（`direct.ts`） | `reactivate.test.ts` |
| 手动归档 Worker | 用户归档会立即唤醒 Router。消息说明谁归档了哪个 Worker，列出尚未结束的 Task 及与它有关的待发或待答 Question 的短 ID。接管期间的私聊保持私密。 | `workerArchivedText`（`direct.ts`） | `manual-archive.test.ts` |
| 要求换 Router 会话（走查修复 A2，API 113） | 用户要求换 Router 会话、要等下一批才生效时（`switchRouterSession` 的 `next`，第一次），Thread 上记一条只给用户看的 `switch_requested`（`expects` 为空）：不送 Router、不进简报。Router 和有完整上下文的 Worker 用工具翻 Thread 读到它时是一句英文：用户要了一条新的 Router 会话，下一批送出时换 | `switchRequestedText`（`worker.ts`） | `worker-words.txt` |
| 交回（G2） | `taken_over` 和 `handed_back` 给 Router 参考。直接交回时写明没有总结。带总结时，该 Worker 的总结回合叫醒 Router，`links` 指回这条记录。Router 能读到记录和总结，直接谈的原话继续留在 Worker 会话里 | `handedBackText`（`direct.ts`） | `hand-back.txt` |
| 打断（G4） | `interrupt_worker` 的说明：打断一个正在工作的 Worker 的这个回合，后台任务照跑；要换方向先调它、拿到结果再 `message_worker`，不在同一步里一起调。成功返回已经要求打断、回合怎么结束看它的回合记录、需要的话用 `message_worker` 发新的话。两种拒绝（提交了的拒绝，记成被拒绝的调用、不进重试时「已经做了的调用」）：只剩后台任务（没有回合可打断，可发话让 Worker 检查或停掉它们）；没在工作（没有回合可打断，还在启动或恢复的，已经发的话启动之后照常送到）。用户打断时 Thread 上一条给 Router 参考的 `interrupt_requested`：用户要求打断某个 Worker 的这个回合，回合怎么结束看它的回合记录。被打断的回合本身照原来的写法（`interrupted`，参考用） | `workToolsText.interrupt_worker`、`workerInterrupted`（`work-tools.ts`）；`workRefusalText` 的 `worker_background_only`、`worker_not_working`（`refusals.ts`）；`interruptRequestedText`（`direct.ts`）；`routerSystemPrompt` | `interrupt.txt`、`router-tools.json`、`router-system-prompt*.txt` |
| 用户打断了 Router（API 192） | `router_interrupted` 随下一批给 Router，不分「打断」和「立刻发送」：用户在它做完之前停下了它的回合；以用户接着说的为准，后面的话补充或代替 `E:n` 里要的，之后没说话就不要接着做 `E:n`；哪些调用已经生效（编号、工具、发给谁或返回的编号），哪条因为后面的话不对了就去改；跑过 `in-project` 的会话时说命令可能已经跑过，先看现在的样子；那一回合里还没处理的 `E:n`。没有的部分整句不写。它写了怎么做，是用户批准的方案。打断之后这一批的写调用被拒绝，写明用户停下了这个回合，什么都不要再做、现在就结束 | `routerInterruptedText`（`direct.ts`）；`composer/interrupted.ts`；`composeToolRejection` 的 `interrupted` | `router-interrupted.txt`、`rejections.txt` |
| 带附件的用户的话（Router 从 API 92 起，Worker 从 API 101 起） | 发给 Router 的当批消息中，满足原生附图条件的图片随输入发给 Claude，`![[名字]]` 展开为 `[Image #N: 设备上的路径]`。整批按首次引用连续编号，未引用的附件按上传顺序列在各自消息末尾。重复引用共用一个编号和图片。无编号的 `[Image: 路径]` 和 `[File: 路径]` 只给路径。用户的其余原文不变。Router 直接看图，需要 Worker 处理时原样转交路径。打不开文件的 Router 还会在消息末尾收到文字附件的内容，见「附件」里「文字附件的内容」。发给 Worker 的话只展开路径，保留 `@名字`，`via: session` 的消息和图片对 Router 隐藏。投递失败时整句不发，Thread 记一条 `attachment_delivery_failed` 给用户看 | `composePrompt`、`attachedTexts`（`blocks/attachments.ts`）、`routerSystemPrompt` | `router-system-prompt*.txt`、`attachments.test.ts`、`attached-texts.test.ts`、`messages/attached-texts.txt`、`direct-leak.test.ts` |

## 工作报告的公开标题

点改写时，Server 用 Reporter 的模型配置单独开只读会话（`report-labels`），不进 Thread。`packages/prompts/src/coordinator/report-labels.ts` 的 `reportLabelsPrompt` 只接收待处理的总标题、Task 标题和去重的角色名，分别用 C、T 加任务编号、R 加顺序号标识。每条一行，换行替换为空格。要求用原语言写 24 字以内的公开标题，拿不准在编号后加问号。缺行时在同一会话只重发缺项，最多两次。回复按行解析，不加工具。

## 相关文件

- `packages/prompts/src/index.ts`：五组入口和全部输入类型；`src/sessions/`：每种会话、系统说明、回复、草稿各一个模块，从 `src/blocks/` 的零件和 `src/defaults/` 的默认值拼出文字
- `packages/prompts/src/catalog.ts`、`src/defaults/`：可编辑提示词的默认值、变量、示例和必需变量（用户改过的由 Server 的 `domain/prompts.ts` 存取）
- `apps/server/src/domain/prompt-inputs.ts`：Server 从数据库取值，组成入口的输入
- `apps/server/src/agents/claude/`、`agents/codex/`：回复的形状，文字来自 `composeReply`
- `packages/prompts/test/messages/`：五条主流程的逐字快照（在 `packages/prompts` 里运行 `pnpm test`，只有改措辞才移走相应快照重录）
- `packages/http/src/sessions.ts`：`MessageOrigin`
- `packages/prompts/src/coordinator/`、`packages/coordinator/src/composer/`：Coordinator 发给 Router 的文字和取值、截断；`packages/coordinator/test/messages/`：它们的逐字快照

### deputy

判断 Question 和方案选择的 Worker（[三档方案](../plans/2026-12-30-autopilot-levels/index.md)）。文字都在 `coordinator/deputy.ts`，输入在 `packages/coordinator/src/composer/deputy.ts` 拼，逐字快照是 `packages/coordinator/test/messages/deputy.txt`。

| 时机 | 发给它的内容 | origin |
|---|---|---|
| 每次启动 | `deputySystemPrompt` 填好模板再接固定的一段。模板是用户改过的，没改过用内置的 `DEPUTY_PROMPT`，含判断规则、判断偏好的位置和看方案的规则。固定的两段用户不能改：判断偏好前后说明怎么用的几句，和最后怎么交回判断的 `DEPUTY_PROMPT_TAIL`。程序不告诉它当前档位。模板换了，下一次送题就换会话。改内置的先量，再换，同时改 `DEPUTY_MEASURED` 里页面上的数字，`packages/prompts/test/deputy.test.ts` 用哈希把两者绑在一起 | — |
| 一条会话的第一条输入 | 一句说明（这是数据，它不在里面，只能读），接本 Coordinator 的简报，含全部 Decision 和理由，省去换档记录和早报。Router 和 `read_status` 的 Status 仍只列最近 20 条。末尾附要判断的题和文件版本。Thread 开头写 `ROUTER is the Router`，不说它就是 Router | `coordinator_questions`，带着用户的话时是 `coordinator_brief` |
| 之后的每一组题或文件 | `deputyNews` 送上次以来用户说的、答的和新的 Decision，改过的 guidelines 和判断偏好的最新全文（清空也通知），再接题和文件 | `coordinator_questions` |
| 用户在它的会话里说话 | 原样 | — |
| 恢复 | 和别的 Worker 一样 | `auto_resume`、`usage_limit_auto` |

- `touches` 看采纳推荐项最终授权的每一步。约定下次一起发就算发布，推迟决定、以后再问则还没授权发布。「发布前先问」允许 deputy 在推到底时代答，「等我通知」要等用户本人。发布和升级本机分别核对。在别的机器上做正式安装，或升级、回滚、卸载那里的正式安装，都算线上操作，专用验收机也一样。选机器或定验收范围后不再另问就会执行的，也算在内。只在 `pnpm stack`、临时目录或模拟器等一次性环境中操作的除外。清空重建独立开发库属于开发工作，题目没交代如何恢复的删除仍留给用户。
- `sure` 估计用户选推荐项的可能性。改起来容易，不能说明用户会选它。两项同样合适、没有偏好依据时，估计各占一半。提示词里的历史百分比取用户自己答过的题里选了推荐那一项的比例，答过的不到 50 道时写 75，会话开始时算一次。deputy 选的、跳过的、取消的都不算。
- 模板只填一遍。`{{rate}}` 是上面的百分比，删掉就不告诉它。`{{preferences}}` 是判断偏好，没有偏好时连同后面的空行去掉，模板里删掉它时偏好接在模板末尾。别的 `{{…}}` 和用户写的字原样发。
- 只有两个写工具。`answer_questions` 每题交 `why`、`touches`、`sure`，线上操作缺准备再带 `missing`。依据 Decision 要在理由里写编号。`review_file` 每版交一次，只列 `needs_user` 里属于 `live` 或 `yours` 的项，不提意见，不批准。
- 试答沿用代答的提示词。判断时只能读到这组的提问。试答成功的工具回执写 `recorded for comparison only`，不把它的回答给 Router。若判断偏好版本已变，`answer_questions` 以 `Not recorded` 指明需要重判的题，附新增原文，替换或删除时给当前全文。试答略过本题产生的更新。
- Router 仅在用户要求时用 `set_preference` 的 `deputy_preferences`，先传空对象读全文。仅传 `new` 原样追加，传 `old` 精确定位唯一一段替换或删除。最多 10,000 字。只记用户如何选、哪些要等用户，做事规矩仍用 `guideline`。
- 它的回合、它会话里说的话，Router 和别的 Worker 都读不到，工具和简报里没有它。

### 顺便问（`/btw`）

文字在 `packages/prompts/src/coordinator/btw.ts`，快照在 `packages/coordinator/test/messages/btw.txt`。

| 时机 | 文字 | origin |
|---|---|---|
| Worker 启动 | `btwInstructions` 追加只读要求、查 Thread 的方法、遇到修改请求时给一段能转发给 Coordinator 的话 | — |
| 第一次发问 | `btwFirstInput` 先写 `## The user's question`，防止开头的斜杠被当作命令。随后是去掉命令和分隔空白的问题原文、引用和附件。会话里接着问沿用普通输入 | `coordinator_btw` |
| Router 下一批 | `btwForRouter` 只带答完的问答，说明供参考、无需行动。回答截断时给出可用 `read` 取全文的回答编号 | `coordinator_batch` |

### Coordinator 的 Worker

能执行命令、启动时带 `cliEnv` 的 Worker 在命令行说明后还会收到一段提示。工具报未登录或未配置时，先在 `VIBENCH_TERMINAL_ONLY` 里查变量名，找到了就用 `"$SHELL" -lic` 单独重跑那条命令，再决定要不要请用户登录。逐字快照见 Coordinator 包的 `test/messages/worker-words.txt`。旧版 Issue 的会话模板不变。

Worker 调用 `submit_artifact` 成功时，工具说明写明 HTML 和 Markdown 引用的同目录或子目录文件会一起保存。接着一句写明 HTML 在只放行脚本的沙箱里显示：`fetch`、`localStorage`、开新窗口、读写内层 iframe 的 window 或 document 都会失败，数据写在页面里，给内层 iframe 的写进 `srcdoc` 或用 `postMessage`。改查看器的沙箱时一起核对这一句。再一句请它把页面里画的电脑屏幕在窄屏上保持 1280 宽、放在能滚的容器里：用户常在手机上看，跟着变窄就看不了。返回在版本提示后写明另带的文件数，逐项列出没收下的路径和原因。没有引用时返回原文。验收页和方案页的格式也在工具说明里，它们的返回见上文「验收页和方案页的文字」。`read` 和 `list artifacts` 列出相对路径。文字由 `packages/prompts/src/coordinator/artifacts.ts` 的 `artifactSubmitted` 拼出，逐字测试在 prompts 和 coordinator 的 `test/artifacts.test.ts`。

| 时机 | 发给 Agent 的内容 | origin |
|---|---|---|
| 每次启动 | 在系统提示词后追加名字和可选 role 的方法。所有 Worker 写的规划和设计稿都要提交，包括尚未准备好供用户审阅的草稿，只给路径不够。规划交成方案页，只读的和做独立检查的照旧交文件。报告等其他文件只在用户需要打开时提交。有页面或文档可以看结果时，不另交截图。还没做完、用户看了才能定的截图（样子、文字）写进一个 Markdown 文件，每张一句看什么，只交这一个文件，独立检查的 Worker 没有这一句，仍只交说明问题的截图。其余截图留在工作目录，回复里写路径。做完的结果用户看得见时交一份验收页，要交规划时交一份方案页，这两段按行为给，不看 role 的名字（谁有哪一段见「验收页和方案页的文字」），role 自己的 `instructions` 照常另给。要求守住 Task 与收到的话划定的范围，丢了上下文时重读 Task，回复时报告越界和所需的用户回应。所有 Worker 都要给后台等待设时限：先想正常要多久，让等待输出进展、略超过这个时间就自己结束并报告；带着没完的等待结束回合时，写明在等什么、正常多久、已经多久、最近的进展和时间、什么时候再看（和 Router 判断等待要的几样对应）；要等结果的东西不用 `&`、`nohup`、`setsid` 起。`plan` 调查并交方案，不动手实现。有写 plan 的 skill 就用，否则在 spec 里交代目标、决定、疑问、做法、步骤和验证。能写 Task 时再给拆解方法，写清共用路径归属，不单建验证 Task，由 Router 派。只读 Worker 有专用目录时可以把长答复写成目录下的 Markdown 文件，提交 Artifact 并回复 ID，别处不写（D300）。不改项目文件的限制不妨碍在 Issue 上留评论 | 启动参数 |
| 第一条输入 | 名字和可选 role 的方法、其他 active Worker 的名字、role、Task 短 ID 和目录，再给可选 Task 的全文、Router 原话和可用工具 | `coordinator_first_input` |
| Worker 常驻说明 | 每回合最后回复送 Router，需要用户选择时先用 `propose_questions` 提题，再在回复里说明哪些工作在等答案。只有用户能做的事直接写清动作和原因。按开关说明中途通知和互发渠道，交代接管期间回复用户的私密性和主动发消息的可见性。首条输入与简报不重复 | `workerAppend` |
| Worker 中途通知 | `notify_router` 默认关。需要 Router 现在处理、自己能继续时才用，立即记 `act` 并叫醒 Router。进度记 Task note。历史通知保留 `info`，简报省略回话指令 | `coordinator_batch` |
| Worker 互发消息 | 默认开。`message_worker` 在原文前标明发送方及回话方式。Router 的系统说明要求只转达未送到的内容，已送达的互发消息随下一批供参考 | `coordinator_worker` |
| 后续发话 | Router 跟进当前 Task 时省略 `task`。即使重复传了编号，确认上次分派已送到同一会话且任务明确时也只送原话。首派、切回其他 Task、重新启用后重派、独立验证以及无法确认时，带编号的话后附一行编号、标题和按需 `read` 的提示。分派判定见 `coordinator/foundation/09-task.md` | `coordinator_router` |
| 交回（G2） | 仅在用户要求总结时，请 Worker 就接管期间 Router 没看到的部分写一份独立可读的总结，包括讨论内容、结论、哪些是用户的决定、未决事项和下一步。固定原文由 `WORKER_HANDBACK`（`worker.ts`）提供，逐字快照是 `hand-back-instruction.txt`。换会话时指令跟在简报后面，整条输入标 `coordinator_brief` | `coordinator_handback` |
| 换了一条会话（简报，10a） | 开头和第一条输入一样（名字、role 的方法、其他 active Worker），不算预算、不压；再一段说明（新会话、上下文从数据重建）。有完整上下文的 Worker：发给过它的话、Worker 的 Status、`open` 的 Flag、没做完的 Task、Decisions、做完和放弃了的 Task、它之前各条会话的回复（最近若干条整条，更早的每条一行）。别的 Worker：手上的 Task、发给过它的话、上一条回复。Task 和 Flag 用 `read` 读到的样子、不截；发给过它的话里没送到的标 `delivered="no"`，开它时的那条不压，接着原样送的和这一次要送的不列。超过预算时按 spec 的先后压（有完整上下文的 Worker：做完的 Task 成一行 → 去掉更早的回复 → 发给过它的话成一行再去掉 → Decisions 成一行再去掉；别的：发给过它的话成一行再去掉 → 上一条回复按上限截）。后面接一句 `## Messages for you not handled yet, oldest first`，再是旧会话上没送到的话和这一次要送的东西，各按当初交出去的原文、用 `---` 隔开（`workerSwitchInput`）；没送到的是上一次的简报时，它后面跟着的 Router 的话按 `message_worker` 的拼法重拼（原话逐字，Task 只附编号、当前标题和 `read` 提示），用户的话和交回指令原样重拼，因为只剩那一整段原文；什么都没有时只接一句 `Continue your work from where it stopped.`（`WORKER_SWITCH_CONTINUE`）。Router 和用户的原文不改 | `coordinator_brief` |
| 等待检查 | 回合已结束、最老的后台任务跑满 20 分钟时第一次，之后每 30 分钟一次。写明第几次，列出各个任务和已运行时间（最多五个，余下报数量），启动以来没有输出的写明 `no output since it started`（命令和路径它自己知道，不写），要求逐个去看，在回复里写清在等什么、正常要多久、已经多久、还在推进的证据和它的时间、什么时候再看；拿不出进展就现在查原因。它是给 Worker 的要求，不是记录，所以可以提要求。任务的描述原样给它自己看，Thread 上那条记录照隐私规则省略。会话丢了换新会话时不带过去。文字是 `workerWaitCheck`（`clocks.ts`），逐字快照 `worker-wait-check.txt` | `coordinator_wait_check` |
| 恢复 | 继续工作；丢了后台任务时带数量，会话包替换 `{count}` | `auto_resume` |
| 额度到点 | 复用额度恢复文字 | `usage_limit_auto` |
| 给 Router 的回复和事件 | Worker 需要用户选择时先用 `propose_questions`，每次 1 到 6 题，回复里说明哪些工作在等。接管期间工具拒绝，提示直接在回复里问。回合记录列出题号、题目、选项名和建议。回复后面附这一回合交的 Artifact（`Artifacts:` 下每个一行 `A3-1 标题: 路径`，有同组文件时编号后加 `(+4 files)`，没有 Artifact 就不写）；回复、回合与会话、手上 Task 的状态、引用、context、后台任务数量和详情与目录的 git 事实。实施者在认可后结束回合时提示为后续改动建 Task 并验证。普通 Worker 的长回复截断，有完整上下文的 Worker 的保留全文。`lost`、`halted` 只报告没有历史证据的已交出指令；`failed` 分别列出未送达、已进历史和历史未知的指令。历史未知且仍需要的指令提示重发，已进历史的只需发话让 Worker 继续。没启动起来、回不来的（10a 起）不再说会话不能用，说再给它发话会开一条带简报的新会话；换了会话的记录（`session_switched`，只有因为死了而换的送给 Router）说谁从第几条换到第几条、为什么、旧的上下文没了（`sessionSwitchedText`，`worker.ts`） | `coordinator_batch` |

`open_worker` 的 role 说明从当前配置生成，运行时再按最新名单校验。Worker 收到保存的 description、instructions 和行为说明。旧登记由 `roles.ts` 提供六种原有说明。

Worker 连着失败到线时（10a，D281），`workerEventText` 保留失败原因和输入送达事实，追加连续失败次数与停止自动拉起的说明。`message_worker` 被拒绝时，`refusals.ts` 的 `worker_failing` 带次数和最近原因，请 Router 用 `ask_user` 告诉用户并询问下一步，停止发话，并说明用户直接对它说一句它就会回来、之后可以再给它发话（G4 补，G1b 起人的话清零），由用户决定是否另开 Worker 做同一件事。会话上的出错退出或死亡已经看得到、而它前面还有回合的记录没进 Thread 时，次数还定不下来，`worker_settling` 请 Router 等那条记录到了再决定要不要重发。这条会话之后第一条要 Router 处理或回复的记录（回合、出错退出、到线的失败，或死了换会话的 `session_switched`）里加一行 `Not sent: E:7, E:9 (refused while this record was on its way). Decide now whether to send again.`，只加一次（KI-158）。逐字快照在 `worker-failure-words.txt`。

Task 首次设为 `done` 时可以随认可一起记最后一条 note。之后用同一认可重放结算且省略 note，直接返回成功。改状态、替换认可、追加 note 或 drop 时，工具要求为后续改动建立依赖原 Task 的新 Task（D285）。
